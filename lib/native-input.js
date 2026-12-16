/**
 * macOS native input/state helper bridge. The Swift helper is compiled lazily
 * from native/skydive-input.swift; commands are validated here and passed as
 * argument arrays (never a shell). Posting input requires macOS Accessibility
 * permission for the helper/DSH; without it the helper returns a structured
 * `accessibility-required` error and the caller can fall back to DSH CUA.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const DEFAULT_SOURCE = fileURLToPath(new URL('../native/skydive-input.swift', import.meta.url))
const DEFAULT_BINARY = path.join(os.homedir(), '.dsh', 'skydive', 'bin', 'skydive-input')
const MODIFIERS = new Set(['cmd', 'command', 'shift', 'alt', 'option', 'ctrl', 'control'])
let building = null

function invalid(message) {
  return { ok: false, code: 'invalid-argument', message }
}

function boundNumber(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

async function binaryIsFresh(binaryPath, sourcePath) {
  try {
    const [binary, source] = await Promise.all([stat(binaryPath), stat(sourcePath)])
    return binary.isFile() && binary.size > 0 && binary.mtimeMs >= source.mtimeMs
  } catch {
    return false
  }
}

export async function ensureInputBinary({
  swiftc = '/usr/bin/swiftc',
  sourcePath = DEFAULT_SOURCE,
  binaryPath = DEFAULT_BINARY,
  force = false,
  execImpl = execFileAsync,
} = {}) {
  if (process.env.SKYDIVE_INPUT_BINARY) return process.env.SKYDIVE_INPUT_BINARY
  if (!force && await binaryIsFresh(binaryPath, sourcePath)) return binaryPath
  if (building) return building
  building = (async () => {
    await mkdir(path.dirname(binaryPath), { recursive: true })
    const tmp = `${binaryPath}.${process.pid}.${Date.now()}.tmp`
    try {
      await execImpl(swiftc, ['-O', '-o', tmp, sourcePath], {
        timeout: 90000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, windowsHide: true,
      })
      await rename(tmp, binaryPath)
      return binaryPath
    } catch (error) {
      try { await unlink(tmp) } catch { /* ignore */ }
      const detail = String(error?.stderr || error?.message || error).trim().slice(0, 240)
      throw new Error(detail || '无法编译 macOS 原生输入助手')
    } finally {
      building = null
    }
  })()
  return building
}

export async function runInput(args, {
  execImpl = execFileAsync,
  binaryPath = null,
  swiftc,
  sourcePath,
  timeoutMs = 5000,
} = {}) {
  if (!Array.isArray(args) || args.length === 0 || args.some(arg => typeof arg !== 'string')) {
    return invalid('原生助手参数必须是非空字符串数组。')
  }
  let binary
  try {
    binary = binaryPath || await ensureInputBinary({ swiftc, sourcePath })
  } catch (error) {
    return { ok: false, code: 'helper-unavailable', message: String(error?.message || error) }
  }
  try {
    const result = await execImpl(binary, args, {
      timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true,
    })
    const raw = String(result?.stdout ?? result ?? '').trim()
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : { ok: false, code: 'helper-failed', message: '原生助手返回了无效响应。' }
    } catch {
      return { ok: false, code: 'helper-failed', message: '原生助手返回了非 JSON 响应。' }
    }
  } catch (error) {
    const raw = String(error?.stdout ?? '').trim()
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object') return parsed
      } catch { /* fall through */ }
    }
    return { ok: false, code: 'helper-failed', message: String(error?.message || error).slice(0, 240) }
  }
}

export async function moveMouse({ x, y }, options = {}) {
  if (!boundNumber(x, 0, 20000) || !boundNumber(y, 0, 20000)) return invalid('鼠标坐标超出范围。')
  return runInput(['move', String(x), String(y)], options)
}

export async function clickAt({ x, y, button = 'left', count = 1 }, options = {}) {
  if (!boundNumber(x, 0, 20000) || !boundNumber(y, 0, 20000)) return invalid('点击坐标超出范围。')
  if (button !== 'left' && button !== 'right') return invalid('仅支持 left/right 点击。')
  if (!Number.isInteger(count) || count < 1 || count > 3) return invalid('点击次数需要在 1..3。')
  return runInput(['click', String(x), String(y), button, String(count)], options)
}

export async function dragPointer({ fromX, fromY, toX, toY, durationMs = 300 }, options = {}) {
  for (const [label, value] of [['fromX', fromX], ['fromY', fromY], ['toX', toX], ['toY', toY]]) {
    if (!boundNumber(value, 0, 20000)) return invalid(`${label} 超出范围。`)
  }
  if (!Number.isInteger(durationMs) || durationMs < 40 || durationMs > 5000) return invalid('拖拽时长需要在 40..5000ms。')
  return runInput(['drag', String(fromX), String(fromY), String(toX), String(toY), String(durationMs)], options)
}

export async function scrollPointer({ deltaY, deltaX = 0, x, y }, options = {}) {
  if (!Number.isInteger(deltaY) || Math.abs(deltaY) > 5000) return invalid('deltaY 超出范围。')
  if (!Number.isInteger(deltaX) || Math.abs(deltaX) > 5000) return invalid('deltaX 超出范围。')
  const hasX = x !== undefined && x !== null
  const hasY = y !== undefined && y !== null
  if (hasX !== hasY) return invalid('scroll 的 x/y 需要同时提供。')
  if (hasX && (!boundNumber(x, 0, 20000) || !boundNumber(y, 0, 20000))) return invalid('scroll 的 x/y 超出范围。')
  return runInput(['scroll', String(deltaY), String(deltaX), ...(hasX ? [String(x), String(y)] : [])], options)
}

export async function pressElement({ title = '', role = '', identifier = '', count = 1 } = {}, options = {}) {
  const titleText = typeof title === 'string' ? title.trim() : ''
  const roleText = typeof role === 'string' ? role.trim() : ''
  const identifierText = typeof identifier === 'string' ? identifier.trim() : ''
  if (!titleText && !identifierText) return invalid('AX 动作需要 title 或 identifier。')
  if (titleText.length > 120 || roleText.length > 40 || identifierText.length > 120) return invalid('AX 控件匹配参数过长。')
  if ([titleText, roleText, identifierText].some(value => value.includes('\u0000'))) return invalid('AX 控件匹配参数不能包含 NUL。')
  if (!Number.isInteger(count) || count < 1 || count > 3) return invalid('press.count 需要在 1..3。')
  return runInput(['press', titleText, roleText, identifierText, String(count)], options)
}

export async function pressKey({ keyCode, modifiers = [] }, options = {}) {
  if (!Number.isInteger(keyCode) || keyCode < 0 || keyCode > 127) return invalid('keyCode 需要在 0..127。')
  if (!Array.isArray(modifiers) || modifiers.some(modifier => !MODIFIERS.has(modifier))) return invalid('包含不支持的修饰键。')
  return runInput(['key', String(keyCode), ...modifiers], options)
}

export async function typeText({ text }, options = {}) {
  const value = typeof text === 'string' ? text : ''
  if (!value.length || value.length > 1000 || value.includes('\u0000')) return invalid('输入文本长度需要在 1..1000 且不含 NUL。')
  return runInput(['type', value], options)
}

export async function frontmostState(options = {}) {
  return runInput(['state'], options)
}

export async function runningApps(options = {}) {
  return runInput(['windows'], options)
}

export async function accessibilityTree({ maxNodes = 120, maxDepth = 5 } = {}, options = {}) {
  if (!Number.isInteger(maxNodes) || maxNodes < 10 || maxNodes > 300) return invalid('maxNodes 需要在 10..300。')
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 8) return invalid('maxDepth 需要在 1..8。')
  return runInput(['ax', String(maxNodes), String(maxDepth)], options)
}

export async function executeDesktopAction(action, options = {}) {
  if (!action || typeof action !== 'object') return null
  if (action.kind === 'move') return moveMouse(action, options)
  if (action.kind === 'click') return clickAt(action, options)
  if (action.kind === 'drag') return dragPointer(action, options)
  if (action.kind === 'scroll') return scrollPointer(action, options)
  if (action.kind === 'press') return pressElement(action, options)
  if (action.kind === 'key') return pressKey(action, options)
  if (action.kind === 'type') return typeText(action, options)
  if (action.kind === 'state') return frontmostState(options)
  if (action.kind === 'windows') return runningApps(options)
  return null
}
