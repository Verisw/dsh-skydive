/**
 * Host-side owner of the macOS global-hotkey helper. The helper is a tiny
 * Carbon process compiled lazily from native/skydive-hotkey.swift; it appends
 * one line per keypress to a log file in ~/.dsh/skydive. This service polls
 * that file in the host process (never throttled by renderer backgrounding),
 * exposes revisioned events to HTTP/SSE routes, and kills the helper when the
 * plugin stops.
 */
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_HOTKEYS, formatHotkeyCombo, normalizeHotkeyCombo } from './hotkey-keys.js'

const execFileAsync = promisify(execFile)

export const HOTKEY_SHORTCUTS = DEFAULT_HOTKEYS

export function createHotkeyService({
  platform = process.platform,
  dataDir = path.join(os.homedir(), '.dsh', 'skydive'),
  sourcePath = fileURLToPath(new URL('../native/skydive-hotkey.swift', import.meta.url)),
  binDir = path.join(dataDir, 'bin'),
  swiftc = '/usr/bin/swiftc',
  spawnImpl = spawn,
  fsImpl = fs,
  logger = console,
  autoStart = true,
  pollMs = 140,
  hotkeys = {},
} = {}) {
  const binary = path.join(binDir, 'skydive-hotkey')
  const logPath = path.join(dataDir, 'hotkey-events.log')
  const listeners = new Set()
  let child = null
  let disposed = false
  let compilePromise = null
  let startPromise = null
  let pollTimer = null
  let readOffset = 0
  let pendingText = ''
  let lines = []
  let totalEvents = 0
  let currentHotkeys = {
    continuous: normalizeHotkeyCombo(hotkeys.continuous || DEFAULT_HOTKEYS.continuous),
    single: normalizeHotkeyCombo(hotkeys.single || DEFAULT_HOTKEYS.single),
    stop: normalizeHotkeyCombo(hotkeys.stop || DEFAULT_HOTKEYS.stop),
  }
  let status = {
    ready: false,
    active: false,
    message: platform === 'darwin' ? '正在启动全局快捷键…' : '全局快捷键当前只支持 macOS',
    shortcuts: { ...currentHotkeys },
  }

  function setStatus(next) {
    status = { ...status, ...next, shortcuts: { ...currentHotkeys } }
  }

  function emit(event, revision) {
    for (const listener of [...listeners]) {
      try { listener({ type: event, revision }) } catch { /* listener failure */ }
    }
  }

  function readEvents(notify = true) {
    try {
      const stat = fsImpl.statSync(logPath)
      if (stat.size < readOffset) {
        readOffset = 0
        pendingText = ''
        lines = []
        totalEvents = 0
      }
      if (stat.size === readOffset) return
      const length = stat.size - readOffset
      const buffer = Buffer.alloc(length)
      const fd = fsImpl.openSync(logPath, 'r')
      try { fsImpl.readSync(fd, buffer, 0, length, readOffset) } finally { fsImpl.closeSync(fd) }
      readOffset = stat.size
      const text = pendingText + buffer.toString('utf8')
      const parts = text.split('\n')
      pendingText = parts.pop() ?? ''
      for (const raw of parts) {
        const name = raw.trim()
        if (name !== 'continuous' && name !== 'single' && name !== 'stop') continue
        lines.push(name)
        if (lines.length > 50) lines = lines.slice(-50)
        totalEvents += 1
        if (notify) emit(name, totalEvents)
      }
    } catch { /* no log yet */ }
  }

  async function ensureBinary() {
    if (platform !== 'darwin') throw new Error('全局快捷键当前只支持 macOS')
    try {
      const src = fsImpl.statSync(sourcePath).mtimeMs
      const out = fsImpl.statSync(binary).mtimeMs
      if (out >= src) return binary
    } catch { /* compile below */ }
    if (compilePromise) return compilePromise
    compilePromise = (async () => {
      fsImpl.mkdirSync(binDir, { recursive: true, mode: 0o700 })
      const tmp = `${binary}.${process.pid}.${Date.now()}.tmp`
      try {
        await execFileAsync(swiftc, ['-O', '-o', tmp, sourcePath], {
          timeout: 90000,
          killSignal: 'SIGKILL',
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
        })
        fsImpl.renameSync(tmp, binary)
        try { fsImpl.chmodSync(binary, 0o755) } catch { /* ignore */ }
        return binary
      } catch (error) {
        try { fsImpl.rmSync(tmp, { force: true }) } catch { /* ignore */ }
        const detail = String(error?.stderr || error?.message || error).trim().slice(0, 400)
        throw new Error(detail || 'swiftc 不可用')
      } finally {
        compilePromise = null
      }
    })()
    return compilePromise
  }

  async function start() {
    if (disposed || platform !== 'darwin') return
    if (startPromise) return startPromise
    startPromise = (async () => {
      try {
        if (pollTimer) {
          clearInterval(pollTimer)
          pollTimer = null
        }
        if (child) {
          const previous = child
          child = null
          try { previous.kill('SIGTERM') } catch { /* ignore */ }
        }
        setStatus({ ready: false, active: false, message: '正在编译/启动全局快捷键助手…' })
        const binaryPath = await ensureBinary()
        if (disposed) return
        fsImpl.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
        try { fsImpl.writeFileSync(logPath, '', { mode: 0o600 }) } catch { /* ignore */ }
        readOffset = 0
        pendingText = ''
        lines = []
        totalEvents = 0
        const proc = spawnImpl(binaryPath, [logPath, currentHotkeys.continuous, currentHotkeys.single, currentHotkeys.stop], { stdio: ['ignore', 'pipe', 'pipe'] })
        child = proc
        let stderr = ''
        let stdout = ''
        const onReady = () => {
          if (disposed || child !== proc || status.ready) return
          setStatus({ ready: true, active: true, message: `全局快捷键已就绪：${formatHotkeyCombo(currentHotkeys.continuous)} 持续跟航 · ${formatHotkeyCombo(currentHotkeys.single)} 单次说话 · ${formatHotkeyCombo(currentHotkeys.stop)} 停止任务` })
          logger?.info?.(`dsh-skydive: global hotkeys ready (${currentHotkeys.continuous} continuous, ${currentHotkeys.single} single, ${currentHotkeys.stop} stop)`)
        }
        proc.stdout?.on('data', (chunk) => {
          stdout += String(chunk)
          if (stdout.includes('ready')) onReady()
        })
        proc.stderr?.on('data', (chunk) => {
          stderr = (stderr + String(chunk)).slice(-600)
        })
        proc.on('error', (error) => {
          if (child === proc) child = null
          if (!disposed) setStatus({ ready: false, active: false, message: `全局快捷键启动失败：${String(error?.message || error).slice(0, 200)}` })
        })
        proc.on('exit', (code, signal) => {
          if (child === proc) child = null
          if (!disposed) {
            const detail = stderr.trim() || `退出码 ${code ?? signal ?? '未知'}`
            setStatus({ ready: false, active: false, message: `全局快捷键不可用：${detail.slice(0, 220)}` })
            logger?.warn?.(`dsh-skydive: global hotkey helper exited: ${detail.slice(0, 200)}`)
          }
        })
        await new Promise((resolve) => {
          const deadline = Date.now() + 4000
          const timer = setInterval(() => {
            if (status.ready || child !== proc || Date.now() > deadline) {
              clearInterval(timer)
              if (!status.ready && child === proc) {
                setStatus({ ready: false, active: false, message: `全局快捷键启动超时：${stderr.trim().slice(0, 160) || '系统可能暂不支持 Carbon 热键'}` })
              }
              resolve()
            }
          }, 40)
        })
        if (child === proc && !disposed) {
          pollTimer = setInterval(() => readEvents(true), pollMs)
          pollTimer.unref?.()
          readEvents(false)
        }
      } catch (error) {
        setStatus({ ready: false, active: false, message: `全局快捷键不可用：${String(error?.message || error).slice(0, 220)}` })
        logger?.warn?.(`dsh-skydive: global hotkey unavailable: ${String(error?.message || error).slice(0, 200)}`)
      } finally {
        startPromise = null
      }
    })()
    return startPromise
  }

  function snapshot() {
    readEvents(false)
    const revision = totalEvents
    return {
      ready: status.ready,
      active: status.active,
      message: status.message,
      shortcuts: { ...currentHotkeys },
      revision,
      events: lines.slice(-12),
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  async function updateHotkeys(next = {}) {
    const normalized = {
      continuous: normalizeHotkeyCombo(next.continuous ?? currentHotkeys.continuous),
      single: normalizeHotkeyCombo(next.single ?? currentHotkeys.single),
      stop: normalizeHotkeyCombo(next.stop ?? currentHotkeys.stop),
    }
    if (new Set(Object.values(normalized)).size < 3) {
      throw new Error('全局快捷键需要设置为三个不同的组合')
    }
    if (normalized.continuous === currentHotkeys.continuous
      && normalized.single === currentHotkeys.single
      && normalized.stop === currentHotkeys.stop) {
      return snapshot()
    }
    currentHotkeys = normalized
    setStatus({ ready: false, active: false, message: '正在应用新的全局快捷键…' })
    if (platform === 'darwin' && !disposed) await start()
    return snapshot()
  }

  function dispose() {
    disposed = true
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    listeners.clear()
    if (child) {
      const proc = child
      child = null
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
    }
  }

  if (autoStart) {
    const starting = start()
    if (typeof starting?.catch === 'function') starting.catch(() => {})
  }

  return { start, snapshot, subscribe, updateHotkeys, dispose, logPath, binary }
}
