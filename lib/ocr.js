/**
 * Local macOS Vision OCR helper bridge. Compiles native/skydive-ocr.swift
 * lazily and extracts compact text lines with pixel boxes from a screenshot
 * entirely on-device. Results are best-effort context for the model; failures
 * never block screenshot streaming or desktop actions.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const DEFAULT_SOURCE = fileURLToPath(new URL('../native/skydive-ocr.swift', import.meta.url))
const DEFAULT_BINARY = path.join(os.homedir(), '.dsh', 'skydive', 'bin', 'skydive-ocr')
let building = null

async function binaryIsFresh(binaryPath, sourcePath) {
  try {
    const [binary, source] = await Promise.all([stat(binaryPath), stat(sourcePath)])
    return binary.isFile() && binary.size > 0 && binary.mtimeMs >= source.mtimeMs
  } catch {
    return false
  }
}

export async function ensureOcrBinary({
  swiftc = '/usr/bin/swiftc',
  sourcePath = DEFAULT_SOURCE,
  binaryPath = DEFAULT_BINARY,
  force = false,
  execImpl = execFileAsync,
} = {}) {
  if (process.env.SKYDIVE_OCR_BINARY) return process.env.SKYDIVE_OCR_BINARY
  if (!force && await binaryIsFresh(binaryPath, sourcePath)) return binaryPath
  if (building) return building
  building = (async () => {
    await mkdir(path.dirname(binaryPath), { recursive: true })
    const tmp = `${binaryPath}.${process.pid}.${Date.now()}.tmp`
    try {
      await execImpl(swiftc, ['-O', '-o', tmp, sourcePath], {
        timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, windowsHide: true,
      })
      await rename(tmp, binaryPath)
      return binaryPath
    } catch (error) {
      try { await unlink(tmp) } catch { /* ignore */ }
      const detail = String(error?.stderr || error?.message || error).trim().slice(0, 240)
      throw new Error(detail || '无法编译 macOS OCR 助手')
    } finally {
      building = null
    }
  })()
  return building
}

export async function recognizeImageFile(imagePath, {
  execImpl = execFileAsync,
  binaryPath = null,
  swiftc,
  sourcePath,
  timeoutMs = 12000,
} = {}) {
  if (typeof imagePath !== 'string' || !imagePath.trim()) {
    return { ok: false, code: 'invalid-argument', message: 'OCR 需要图片文件路径。' }
  }
  let binary
  try {
    binary = binaryPath || await ensureOcrBinary({ swiftc, sourcePath })
  } catch (error) {
    return { ok: false, code: 'helper-unavailable', message: String(error?.message || error) }
  }
  try {
    const result = await execImpl(binary, [imagePath], {
      timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    })
    const raw = String(result?.stdout ?? result ?? '').trim()
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') return parsed
    } catch { /* fall through */ }
    return { ok: false, code: 'ocr-failed', message: 'OCR 助手返回了无效响应。' }
  } catch (error) {
    const raw = String(error?.stdout ?? '').trim()
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object') return parsed
      } catch { /* fall through */ }
    }
    return { ok: false, code: 'ocr-failed', message: String(error?.message || error).slice(0, 240) }
  }
}

export async function recognizeImageBuffer(buffer, options = {}) {
  if (!buffer || typeof buffer.length !== 'number' || buffer.length === 0) {
    return { ok: false, code: 'invalid-argument', message: 'OCR 需要非空图片数据。' }
  }
  const tmp = path.join(os.tmpdir(), `skydive-ocr-${process.pid}-${randomUUID()}.jpg`)
  try {
    await writeFile(tmp, Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer), { mode: 0o600 })
    return await recognizeImageFile(tmp, options)
  } catch (error) {
    return { ok: false, code: 'ocr-failed', message: String(error?.message || error).slice(0, 240) }
  } finally {
    try { await unlink(tmp) } catch { /* ignore */ }
  }
}

/** Compact OCR card for prompts: (x,y,w×h) text, bounded for low token cost. */
export function formatOcrCard(result, { maxLines = 24, maxChars = 1400 } = {}) {
  if (!result || result.ok !== true || !Array.isArray(result.lines) || result.lines.length === 0) return ''
  const lines = []
  for (const line of result.lines) {
    const text = String(line?.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const box = `(${line.pixelX ?? '?'},${line.pixelY ?? '?'},${line.pixelWidth ?? '?'}×${line.pixelHeight ?? '?'})`
    lines.push(`${box} ${text}`)
    if (lines.length >= maxLines) break
  }
  return lines.join('\n').slice(0, maxChars)
}
