import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_HOTKEYS, normalizeHotkeyCombo } from './hotkey-keys.js'

export const MAX_ANNOTATIONS = 16
export const MAX_HISTORY = 40

export const DEFAULT_SETTINGS = Object.freeze({
  captureEnabled: true,
  frameIntervalMs: 900,
  mouseSpeed: 'fast',
  customInstructions: '',
  voiceAutoSend: false,
  voiceLang: 'zh-CN',
  privacyMode: false,
  hotkeyContinuous: DEFAULT_HOTKEYS.continuous,
  hotkeySingle: DEFAULT_HOTKEYS.single,
  hotkeyStop: DEFAULT_HOTKEYS.stop,
})

export const MOODS = Object.freeze(['idle', 'listening', 'working', 'thinking', 'done', 'paused', 'error'])
export const COLORS = Object.freeze(['cyan', 'amber', 'pink', 'green', 'violet'])
export const ANNOTATION_KINDS = Object.freeze(['circle', 'rectangle', 'arrow', 'note', 'dot'])

export class SkydiveError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SkydiveError'
    this.code = code
  }
}

export function resolveDshHome(env = process.env, home = os.homedir()) {
  const fromEnv = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv || path.join(home, '.dsh')
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invalid(key, detail) {
  return new SkydiveError('invalid-config', `设置项 ${key} ${detail}`)
}

/**
 * Validate a partial settings patch and merge it over a base. Unknown keys are
 * ignored so newer/older clients can safely talk to this host.
 */
export function normalizeSettings(patch, base = DEFAULT_SETTINGS) {
  if (!isPlainObject(patch)) throw invalid('patch', '必须是对象')
  const out = { ...DEFAULT_SETTINGS, ...(isPlainObject(base) ? base : {}) }

  if ('captureEnabled' in patch) {
    if (typeof patch.captureEnabled !== 'boolean') throw invalid('captureEnabled', '必须是布尔值')
    out.captureEnabled = patch.captureEnabled
  }
  if ('voiceAutoSend' in patch) {
    if (typeof patch.voiceAutoSend !== 'boolean') throw invalid('voiceAutoSend', '必须是布尔值')
    out.voiceAutoSend = patch.voiceAutoSend
  }
  if ('frameIntervalMs' in patch) {
    const n = Number(patch.frameIntervalMs)
    if (!Number.isFinite(n)) throw invalid('frameIntervalMs', '必须是数字')
    out.frameIntervalMs = Math.min(5000, Math.max(500, Math.round(n)))
  }
  if ('mouseSpeed' in patch) {
    if (!['slow', 'normal', 'fast'].includes(patch.mouseSpeed)) throw invalid('mouseSpeed', '只能是 slow、normal 或 fast')
    out.mouseSpeed = patch.mouseSpeed
  }
  if ('customInstructions' in patch) {
    if (typeof patch.customInstructions !== 'string') throw invalid('customInstructions', '必须是字符串')
    const value = patch.customInstructions.trim()
    if (value.length > 600) throw invalid('customInstructions', '最多 600 个字符')
    out.customInstructions = value
  }
  if ('voiceLang' in patch) {
    if (typeof patch.voiceLang !== 'string' || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(patch.voiceLang)) {
      throw invalid('voiceLang', '必须是 BCP-47 语言标记，如 zh-CN 或 en-US')
    }
    out.voiceLang = patch.voiceLang
  }
  if ('privacyMode' in patch) {
    if (typeof patch.privacyMode !== 'boolean') throw invalid('privacyMode', '必须是布尔值')
    out.privacyMode = patch.privacyMode
    if (patch.privacyMode) out.captureEnabled = false
  }
  if ('hotkeyContinuous' in patch) {
    try { out.hotkeyContinuous = normalizeHotkeyCombo(patch.hotkeyContinuous) } catch (error) {
      throw invalid('hotkeyContinuous', String(error?.message || error))
    }
  }
  if ('hotkeySingle' in patch) {
    try { out.hotkeySingle = normalizeHotkeyCombo(patch.hotkeySingle) } catch (error) {
      throw invalid('hotkeySingle', String(error?.message || error))
    }
  }
  if ('hotkeyStop' in patch) {
    try { out.hotkeyStop = normalizeHotkeyCombo(patch.hotkeyStop) } catch (error) {
      throw invalid('hotkeyStop', String(error?.message || error))
    }
  }

  // Re-apply the hard bounds even if the persisted base was hand-edited.
  out.frameIntervalMs = Math.min(5000, Math.max(500, Math.round(Number(out.frameIntervalMs) || DEFAULT_SETTINGS.frameIntervalMs)))
  if (!['slow', 'normal', 'fast'].includes(out.mouseSpeed)) out.mouseSpeed = DEFAULT_SETTINGS.mouseSpeed
  if (typeof out.captureEnabled !== 'boolean') out.captureEnabled = DEFAULT_SETTINGS.captureEnabled
  if (typeof out.voiceAutoSend !== 'boolean') out.voiceAutoSend = DEFAULT_SETTINGS.voiceAutoSend
  if (typeof out.privacyMode !== 'boolean') out.privacyMode = DEFAULT_SETTINGS.privacyMode
  if (typeof out.customInstructions !== 'string') out.customInstructions = ''
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(out.voiceLang || '')) out.voiceLang = DEFAULT_SETTINGS.voiceLang
  const hotkeyKeys = ['hotkeyContinuous', 'hotkeySingle', 'hotkeyStop']
  for (const key of hotkeyKeys) {
    try { out[key] = normalizeHotkeyCombo(out[key]) } catch { out[key] = DEFAULT_SETTINGS[key] }
  }
  if (new Set(hotkeyKeys.map(key => out[key])).size < hotkeyKeys.length) {
    if (hotkeyKeys.some(key => key in patch)) {
      throw invalid('hotkeys', '全局快捷键需要互不相同（持续跟航、单次说话、停止任务）')
    }
    const used = new Set()
    for (const key of hotkeyKeys) {
      if (!used.has(out[key])) {
        used.add(out[key])
        continue
      }
      const candidates = key === 'hotkeyContinuous'
        ? ['Control+Option+Space', 'Control+Option+J']
        : key === 'hotkeySingle'
          ? ['Control+Option+M', 'Control+Option+J', 'Control+Shift+F8']
          : ['Command+Shift+Period', 'Control+Shift+F8', 'Command+Option+F9']
      out[key] = candidates.find(candidate => !used.has(candidate)) || out[key]
      used.add(out[key])
    }
  }
  return out
}

function finite(value, label) {
  const n = Number(value)
  if (!Number.isFinite(n)) throw new SkydiveError('invalid-annotation', `${label} 必须是有限数字`)
  return n
}

/**
 * Accept primary coordinates in 0..1. Values in (1, 100] are accepted as
 * percentages (x=50 -> 0.5), which keeps model-authored annotations forgiving.
 */
function unit(value, label) {
  let n = finite(value, label)
  if (n > 1) {
    if (n <= 100) n /= 100
    else throw new SkydiveError('invalid-annotation', `${label} 必须在 0..1 之间（也支持 0..100 百分比）`)
  }
  if (n < 0 || n > 1) throw new SkydiveError('invalid-annotation', `${label} 必须在 0..1 之间`)
  return Math.round(n * 10000) / 10000
}

function cleanLabel(value, max) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

function cloneAnnotation(a) {
  return { ...a }
}

export function createSkydiveStore({ dataDir, now = () => Date.now(), platform = process.platform } = {}) {
  const dir = dataDir || path.join(resolveDshHome(), 'skydive')
  const settingsFile = path.join(dir, 'settings.json')
  const historyFile = path.join(dir, 'history.json')
  let settings = { ...DEFAULT_SETTINGS }
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    settings = normalizeSettings(isPlainObject(raw) ? raw : {})
  } catch {
    // A missing or corrupt file falls back to defaults; the next save repairs it.
  }

  let revision = 1
  let annotationSeq = 1
  let annotations = []
  let whale = { text: '', mood: 'idle', updatedAt: 0 }
  let capture = { ok: null, error: '', message: '', width: null, height: null, capturedAt: null }
  let history = []
  let historySeq = 1
  try {
    const raw = JSON.parse(fs.readFileSync(historyFile, 'utf8'))
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.commands) ? raw.commands : [])
    for (const item of list.slice(-MAX_HISTORY)) {
      if (!isPlainObject(item)) continue
      const text = cleanLabel(item.text, 300).replace(/\s+/g, ' ')
      if (!text) continue
      const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : now()
      const id = cleanLabel(item.id, 40) || `cmd-${historySeq}`
      history.push({
        id,
        sessionId: cleanLabel(item.sessionId, 200),
        text,
        mode: item.mode === 'steer' ? 'steer' : 'queue',
        status: item.status === 'cancelled' ? 'cancelled' : 'sent',
        quick: item.quick === true,
        createdAt,
        updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt,
      })
      const match = /^cmd-(\d+)$/.exec(id)
      if (match) historySeq = Math.max(historySeq, Number(match[1]) + 1)
    }
  } catch {
    // Missing or corrupt local history starts empty; it never affects settings.
  }

  function bump() {
    revision += 1
  }

  function persist() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const tmp = `${settingsFile}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(tmp, settingsFile)
    } catch {
      // Settings persistence is best-effort; the in-memory value still applies.
    }
  }

  function persistHistory() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const tmp = `${historyFile}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, commands: history }, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(tmp, historyFile)
    } catch {
      // History is local convenience data; the in-memory list still applies.
    }
  }

  function recordCommand(input) {
    if (!isPlainObject(input)) return null
    const text = cleanLabel(input.text, 300).replace(/\s+/g, ' ')
    if (!text) return null
    const stamp = now()
    const entry = {
      id: `cmd-${historySeq++}`,
      sessionId: cleanLabel(input.sessionId, 200),
      text,
      mode: input.mode === 'steer' ? 'steer' : 'queue',
      status: 'sent',
      quick: input.quick === true,
      createdAt: stamp,
      updatedAt: stamp,
    }
    history.push(entry)
    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY)
    persistHistory()
    bump()
    return { ...entry }
  }

  function markCancelled(sessionId) {
    const target = cleanLabel(sessionId, 200)
    if (!target) return null
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i].sessionId === target && history[i].status === 'sent') {
        history[i] = { ...history[i], status: 'cancelled', updatedAt: now() }
        persistHistory()
        bump()
        return { ...history[i] }
      }
    }
    return null
  }

  function clearHistory() {
    if (history.length === 0) return 0
    const count = history.length
    history = []
    persistHistory()
    bump()
    return count
  }

  function historySnapshot() {
    return {
      revision,
      limit: MAX_HISTORY,
      commands: history.map(entry => ({ ...entry })),
    }
  }

  function snapshot() {
    return {
      revision,
      settings: { ...settings },
      annotations: annotations.map(cloneAnnotation),
      whale: { ...whale },
      capture: { ...capture },
      historyCount: history.length,
      capabilities: {
        platform,
        screenCapture: platform === 'darwin',
        speech: 'client-web-speech-api',
        maxAnnotations: MAX_ANNOTATIONS,
        colors: [...COLORS],
        kinds: [...ANNOTATION_KINDS],
      },
    }
  }

  function updateSettings(patch) {
    const next = normalizeSettings(patch, settings)
    const changed = JSON.stringify(next) !== JSON.stringify(settings)
    settings = next
    if (changed) {
      persist()
      bump()
    }
    return { ...settings }
  }

  function addAnnotation(input) {
    if (!isPlainObject(input)) throw new SkydiveError('invalid-annotation', '标注参数必须是对象')
    const kind = String(input.kind || '')
    if (!ANNOTATION_KINDS.includes(kind)) {
      throw new SkydiveError('invalid-annotation', `kind 只能是 ${ANNOTATION_KINDS.join('、')}`)
    }
    const x = unit(input.x ?? 0.5, 'x')
    const y = unit(input.y ?? 0.5, 'y')

    let radius = input.radius === undefined ? (kind === 'dot' ? 0.022 : 0.05) : finite(input.radius, 'radius')
    if (radius >= 1 && radius <= 100) radius /= 100
    if (radius < 0.008 || radius > 0.35) throw new SkydiveError('invalid-annotation', 'radius 必须在 0.008..0.35 之间（也支持 1..35 百分比）')
    radius = Math.round(radius * 10000) / 10000

    let x2 = x + 0.12
    let y2 = y + 0.07
    if (kind === 'arrow' || kind === 'rectangle') {
      x2 = unit(input.x2 ?? x + 0.12, 'x2')
      y2 = unit(input.y2 ?? y + 0.07, 'y2')
      if (Math.hypot(x2 - x, y2 - y) < 0.005) {
        throw new SkydiveError('invalid-annotation', `${kind} 的起点和终点不能重合`)
      }
    }

    const color = input.color === undefined ? 'cyan' : String(input.color)
    if (!COLORS.includes(color)) throw new SkydiveError('invalid-annotation', `color 只能是 ${COLORS.join('、')}`)

    const text = cleanLabel(input.text ?? '', 80)
    if ((kind === 'note' || input.text !== undefined) && kind === 'note' && !text) {
      throw new SkydiveError('invalid-annotation', 'note 标注需要非空 text')
    }

    const annotation = {
      id: `sd-${annotationSeq++}`,
      kind,
      x,
      y,
      ...(kind === 'arrow' || kind === 'rectangle' ? { x2, y2 } : {}),
      radius,
      ...(text ? { text } : {}),
      color,
      createdAt: now(),
    }
    annotations.push(annotation)
    if (annotations.length > MAX_ANNOTATIONS) annotations = annotations.slice(-MAX_ANNOTATIONS)
    bump()
    return cloneAnnotation(annotation)
  }

  function clearAnnotations(id) {
    const before = annotations.length
    if (typeof id === 'string' && id.length > 0) {
      annotations = annotations.filter(a => a.id !== id)
    } else {
      annotations = []
    }
    const removed = before - annotations.length
    if (removed > 0) bump()
    return removed
  }

  function say(text, mood = 'working') {
    const cleaned = cleanLabel(text, 160)
    if (!cleaned) throw new SkydiveError('invalid-speech', 'text 不能为空')
    if (!MOODS.includes(mood)) throw new SkydiveError('invalid-speech', `mood 只能是 ${MOODS.join('、')}`)
    whale = { text: cleaned, mood, updatedAt: now() }
    bump()
    return { ...whale }
  }

  function noteCapture(info) {
    capture = {
      ok: info?.ok === true,
      error: cleanLabel(info?.error ?? '', 80),
      message: cleanLabel(info?.message ?? '', 240),
      width: Number.isFinite(info?.width) ? info.width : null,
      height: Number.isFinite(info?.height) ? info.height : null,
      capturedAt: Number.isFinite(info?.capturedAt) ? info.capturedAt : now(),
    }
  }

  function clearTransient() {
    annotations = []
    whale = { text: '', mood: 'idle', updatedAt: 0 }
    bump()
  }

  return {
    dir,
    settingsFile,
    snapshot,
    updateSettings,
    addAnnotation,
    clearAnnotations,
    say,
    noteCapture,
    clearTransient,
    recordCommand,
    markCancelled,
    clearHistory,
    historySnapshot,
    get settings() { return { ...settings } },
  }
}
