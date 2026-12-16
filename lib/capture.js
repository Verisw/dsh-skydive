import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export class CaptureError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'CaptureError'
    this.code = code
  }
}

/**
 * Read pixel dimensions from a JPEG's SOF segment without decoding pixels.
 * @param {Buffer} buffer
 * @returns {{width:number,height:number}|null}
 */
export function parseJpegSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null
  let offset = 2
  while (offset + 3 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1
      continue
    }
    let marker = buffer[offset + 1]
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1
      marker = buffer[offset + 1]
    }
    offset += 2
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > buffer.length) return null
    const length = buffer.readUInt16BE(offset)
    if (length < 2 || offset + length > buffer.length) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      if (length < 7) return null
      const height = buffer.readUInt16BE(offset + 3)
      const width = buffer.readUInt16BE(offset + 5)
      if (width > 0 && height > 0) return { width, height }
      return null
    }
    offset += length
  }
  return null
}

/**
 * Capture the main display as a single JPEG. On macOS the preferred backend is
 * a tiny ScreenCaptureKit helper compiled lazily from native/skydive-capture.swift
 * (it keeps working when the legacy `screencapture` CLI stalls on sleeping
 * displays). If Swift tooling is unavailable, fall back to `screencapture`.
 * Every temporary file lives in a private mkdtemp directory and is deleted
 * immediately after the bytes are read.
 */
export function createScreenCapture({
  platform = process.platform,
  bin = '/usr/sbin/screencapture',
  run = execFileAsync,
  fsImpl = fs,
  tmpRoot = os.tmpdir(),
  now = () => Date.now(),
  minIntervalMs = 250,
  strategy = 'auto',
  sourcePath = fileURLToPath(new URL('../native/skydive-capture.swift', import.meta.url)),
  cacheDir = path.join(os.homedir(), '.dsh', 'skydive', 'bin'),
  swiftc = '/usr/bin/swiftc',
} = {}) {
  let last = null
  let compilePromise = null

  function nativeBinary() {
    return path.join(cacheDir, 'skydive-capture')
  }

  async function ensureNative() {
    const binary = nativeBinary()
    try {
      const src = fsImpl.statSync(sourcePath).mtimeMs
      const out = fsImpl.statSync(binary).mtimeMs
      if (out >= src) return binary
    } catch { /* build below */ }
    if (compilePromise) return compilePromise
    compilePromise = (async () => {
      fsImpl.mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
      const tmp = `${binary}.${process.pid}.${Date.now()}.tmp`
      try {
        await run(swiftc, ['-O', '-parse-as-library', '-o', tmp, sourcePath], {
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
        const detail = String(error?.stderr || error?.message || error).trim().slice(0, 500)
        throw new CaptureError('native-helper-unavailable', `无法编译 macOS 截图助手：${detail || 'swiftc 不可用'}`)
      } finally {
        compilePromise = null
      }
    })()
    return compilePromise
  }

  async function withTempFile(task) {
    let dir
    try {
      dir = fsImpl.mkdtempSync(path.join(tmpRoot, 'dsh-skydive-'))
      const file = path.join(dir, 'frame.jpg')
      await task(file)
      let bytes
      try {
        bytes = fsImpl.readFileSync(file)
      } catch {
        throw new CaptureError('capture-empty', '系统没有返回屏幕画面，请检查“屏幕与系统音频录制”权限。')
      }
      if (!bytes || bytes.length < 4) {
        throw new CaptureError('capture-empty', '系统返回了空画面，请检查屏幕录制权限。')
      }
      const size = parseJpegSize(bytes)
      if (!size) {
        throw new CaptureError('capture-invalid', '屏幕截图不是有效的 JPEG，可能是屏幕录制权限未生效。')
      }
      return {
        buffer: bytes,
        mimeType: 'image/jpeg',
        width: size.width,
        height: size.height,
        bytes: bytes.length,
        capturedAt: now(),
      }
    } finally {
      if (dir) {
        try { fsImpl.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
      }
    }
  }

  async function captureWithScreencapture() {
    return withTempFile(async (file) => {
      try {
        await run(bin, ['-x', '-t', 'jpg', '-m', file], {
          timeout: 1800,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        })
      } catch (error) {
        const detail = String(error?.stderr || error?.message || error).trim().slice(0, 400)
        throw new CaptureError('capture-failed', `抓取屏幕失败：${detail || 'screencapture 返回错误'}`)
      }
    })
  }

  async function captureWithNative() {
    const binary = await ensureNative()
    const ownApplication = path.basename(process.execPath)
    return withTempFile(async (file) => {
      try {
        await run(binary, [file, ownApplication], {
          timeout: 6000,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        })
      } catch (error) {
        const detail = String(error?.stderr || error?.message || error).trim().slice(0, 500)
        throw new CaptureError('capture-failed', `抓取屏幕失败：${detail || 'ScreenCaptureKit 返回错误'}`)
      }
    })
  }

  async function captureFresh() {
    if (platform !== 'darwin') {
      throw new CaptureError('unsupported-platform', 'Skydive 实时预览当前只支持 macOS 桌面。')
    }
    if (strategy !== 'screencapture' && fsImpl.existsSync(sourcePath)) {
      try {
        return await captureWithNative()
      } catch (error) {
        if (strategy === 'native') throw error
        // A locked/display-less session is reported immediately by
        // ScreenCaptureKit; the legacy CLI would only wait on the same
        // sleeping display, so do not add its timeout to the failure latency.
        if (/no display available/i.test(error.message)) throw error
        // Old macOS or missing Swift toolchain: try the legacy CLI, but keep
        // the native error in case that path fails too.
        try {
          return await captureWithScreencapture()
        } catch (fallback) {
          throw new CaptureError('capture-failed', `${error.message}；备用截图也失败：${fallback.message}`)
        }
      }
    }
    return captureWithScreencapture()
  }

  async function capture({ maxAgeMs = minIntervalMs } = {}) {
    if (last && now() - last.capturedAt < maxAgeMs) return last
    last = await captureFresh()
    return last
  }

  return {
    capture,
    captureFresh,
    clearCache() { last = null },
    backend: strategy,
  }
}
