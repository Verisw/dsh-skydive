import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { buildSkydivePrompt } from '../lib/prompt.js'
import {
  bytesToBase64, describeVoiceError, encodeWave, inspectVoiceCatalog,
  VOICE_MAX_SECONDS_DEFAULT, VOICE_SAMPLE_RATE, voiceLanguageHint,
} from '../lib/voice-audio.js'
import { VoiceSegmenter } from '../lib/voice-vad.js'

const h = React.createElement

export const inject = ['slots', 'uiSession', 'sessions']

const DEFAULT_SETTINGS = {
  captureEnabled: true,
  frameIntervalMs: 900,
  mouseSpeed: 'normal',
  customInstructions: '',
  voiceAutoSend: false,
  voiceLang: 'zh-CN',
}

const SPEED_LABEL = { slow: '慢', normal: '标准', fast: '快' }
const MOOD_STATUS = {
  idle: '待命中',
  listening: '倾听中',
  working: '领航中',
  done: '已完成',
  paused: '已停舵',
  error: '卡住了',
}
const MOOD_LABEL = {
  working: '正在干活',
  thinking: '正在琢磨',
  done: '办妥啦',
  paused: '已停舵',
  error: '卡住了',
  idle: '待命',
  listening: '在听呢',
}
const WORK_LINES = [
  '正在看屏幕，找到目标就动手～',
  '别急，鲸鱼娘正在一步一步来～',
  '这一步马上就好，船长稍等…',
  '我盯着呢，界面一动我就继续～',
]
const ANNOTATION_COLORS = {
  cyan: '#55e7ff',
  amber: '#ffd166',
  pink: '#ff8bcb',
  green: '#7dffb8',
  violet: '#bca4ff',
}

function cx(...parts) {
  return parts.filter(Boolean).join(' ')
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

function copy(obj) {
  return JSON.parse(JSON.stringify(obj))
}

function readStorage(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key)
    return raw === null ? fallback : JSON.parse(raw)
  } catch {
    return fallback
  }
}

function writeStorage(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode */ }
}

async function safeJson(response) {
  try { return await response.json() } catch { return { ok: false, message: `HTTP ${response.status}` } }
}

function normalizeRemoteEnvelope(raw) {
  if (raw && typeof raw === 'object' && typeof raw.ok === 'boolean') {
    if (raw.ok) return { ok: true, value: raw.value }
    return { ok: false, error: raw.error || { message: '语音服务返回了未知错误' } }
  }
  return { ok: true, value: raw }
}

class MicrophoneCapture {
  constructor({ maxDurationSeconds, onInterrupt }) {
    this.maxDurationSeconds = maxDurationSeconds
    this.onInterrupt = onInterrupt
    this.recorder = null
    this.stream = null
    this.chunks = []
    this.cancelled = false
    this.stopping = false
    this.timer = null
  }

  clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  async start() {
    const devices = navigator.mediaDevices
    if (!devices || typeof devices.getUserMedia !== 'function') {
      throw new Error('当前 DSH 前端不支持麦克风采集。')
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('当前 DSH 前端不支持录音编码。')
    }
    const stream = await devices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: false,
    })
    if (this.cancelled) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    this.stream = stream
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (!this.cancelled && !this.stopping) this.onInterrupt?.()
      }, { once: true })
    }
    const recorder = new MediaRecorder(stream)
    this.recorder = recorder
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data)
    }
    recorder.start()
  }

  disposeStream() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop() } catch { /* ignore */ }
      }
      this.stream = null
    }
  }

  cancel() {
    this.cancelled = true
    this.stopping = true
    this.clearTimer()
    const recorder = this.recorder
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop() } catch { /* ignore */ }
    }
    this.disposeStream()
  }

  async stop() {
    this.clearTimer()
    const recorder = this.recorder
    if (!recorder) throw new Error('麦克风还没准备好，再点一次试试～')
    this.stopping = true
    await new Promise((resolve, reject) => {
      const done = () => resolve()
      const fail = () => reject(new Error('录音过程中出错了，再点一次麦克风试试～'))
      if (recorder.state === 'inactive') {
        done()
        return
      }
      recorder.addEventListener('stop', done, { once: true })
      recorder.addEventListener('error', fail, { once: true })
      try { recorder.stop() } catch (error) { reject(error) }
    }).finally(() => this.disposeStream())
    const blob = new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' })
    if (blob.size === 0) throw new Error('没有录到声音，船长再试一次～')
    return await blobToWave(blob, this.maxDurationSeconds)
  }
}

/**
 * Long-lived microphone capture for continuous follow mode. A muted Web Audio
 * graph feeds mono PCM frames to the pure VoiceSegmenter; each complete
 * utterance is emitted as samples and encoded to canonical 16 kHz WAV by the
 * caller. Audio callbacks and the VAD are sample-driven, not timer-driven, so
 * the microphone keeps segmenting while the DSH window is in the background.
 */
class ContinuousVoiceSession {
  constructor({ maxDurationSeconds, onUtterance, onInterrupt }) {
    this.maxDurationSeconds = maxDurationSeconds
    this.onUtterance = onUtterance
    this.onInterrupt = onInterrupt
    this.stream = null
    this.context = null
    this.source = null
    this.node = null
    this.gain = null
    this.cancelled = false
    this.started = false
    this.segmenter = null
  }

  resample(input, fromRate, toRate) {
    if (fromRate === toRate) return Float32Array.from(input)
    const ratio = fromRate / toRate
    const outLength = Math.max(1, Math.floor(input.length / ratio))
    const out = new Float32Array(outLength)
    for (let i = 0; i < outLength; i += 1) {
      const pos = i * ratio
      const index = Math.floor(pos)
      const fraction = pos - index
      const a = input[Math.min(index, input.length - 1)]
      const b = input[Math.min(index + 1, input.length - 1)]
      out[i] = a + (b - a) * fraction
    }
    return out
  }

  async start() {
    const devices = navigator.mediaDevices
    if (!devices || typeof devices.getUserMedia !== 'function') {
      throw new Error('当前 DSH 前端不支持麦克风采集。')
    }
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) throw new Error('当前 DSH 前端不支持实时音频分析。')
    const stream = await devices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
    if (this.cancelled) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    this.stream = stream
    let context
    try {
      context = new AC({ sampleRate: 16000 })
    } catch {
      context = new AC()
    }
    this.context = context
    try {
      const source = context.createMediaStreamSource(stream)
      const node = context.createScriptProcessor(1024, 1, 1)
      const gain = context.createGain()
      gain.gain.value = 0
      source.connect(node)
      node.connect(gain)
      gain.connect(context.destination)
      this.source = source
      this.node = node
      this.gain = gain
      this.segmenter = new VoiceSegmenter({
        sampleRate: 16000,
        maxUtteranceSeconds: Math.max(2, Math.min(20, this.maxDurationSeconds || 20)),
      })
      node.onaudioprocess = (event) => {
        if (this.cancelled) return
        const input = event.inputBuffer.getChannelData(0)
        const frame16 = this.resample(input, context.sampleRate, 16000)
        const utterance = this.segmenter.push(frame16)
        if (utterance) this.onUtterance?.(utterance)
      }
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => {
          if (!this.cancelled) this.onInterrupt?.()
        }, { once: true })
      }
      if (context.state === 'suspended') {
        try { await context.resume() } catch { /* audio callback may still start */ }
      }
      this.started = true
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  async stop() {
    this.cancelled = true
    this.started = false
    try { if (this.node) this.node.onaudioprocess = null } catch { /* ignore */ }
    try { this.source?.disconnect() } catch { /* ignore */ }
    try { this.node?.disconnect() } catch { /* ignore */ }
    try { this.gain?.disconnect() } catch { /* ignore */ }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop() } catch { /* ignore */ }
      }
      this.stream = null
    }
    try { this.segmenter?.reset() } catch { /* ignore */ }
    const context = this.context
    this.context = null
    if (context) {
      try { await context.close() } catch { /* ignore */ }
    }
  }
}

function mapMicrophoneError(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return '麦克风权限还没允许，点系统弹窗里的“允许”再叫我～'
  }
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') {
    return '没找到可用的麦克风，船长检查一下输入设备～'
  }
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') {
    return '麦克风被别的应用占用了，关掉占用它的程序再点我～'
  }
  const message = String(error?.message || error || '未知错误')
  return message.includes('麦克风') || message.includes('录音') || message.includes('录到')
    ? message
    : `麦克风启动失败：${message}`
}

async function blobToWave(blob, maxDurationSeconds) {
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC || typeof OfflineAudioContext === 'undefined') {
    throw new Error('当前 DSH 前端不支持录音转码。')
  }
  const context = new AC()
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer())
    const seconds = Math.min(decoded.duration, maxDurationSeconds || VOICE_MAX_SECONDS_DEFAULT)
    const frames = Math.max(1, Math.floor(seconds * VOICE_SAMPLE_RATE))
    const offline = new OfflineAudioContext(1, frames, VOICE_SAMPLE_RATE)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start()
    const rendered = await offline.startRendering()
    return encodeWave(rendered.getChannelData(0))
  } finally {
    try { await context.close() } catch { /* ignore */ }
  }
}

/**
 * Expose the active Session identity/turn state and owner HTTP write calls to
 * the slot component. The component never receives ctx.
 */
function createFace(ctx) {
  const bindingSource = ctx.uiSession.adapter.current
  const list = ctx.sessions.list

  const currentId = {
    getSnapshot() {
      return bindingSource.getSnapshot().key ?? null
    },
    subscribe(listener) {
      return bindingSource.subscribe(listener)
    },
  }

  const running = {
    getSnapshot() {
      const id = currentId.getSnapshot()
      return id ? list.getSnapshot().byId[id]?.running === true : false
    },
    subscribe(listener) {
      const offCurrent = currentId.subscribe(listener)
      const offList = list.subscribe(listener)
      return () => {
        offCurrent?.()
        offList?.()
      }
    },
  }

  async function prompt(text, mode) {
    const id = currentId.getSnapshot()
    if (!id) return { ok: false, message: '当前没有选中的会话，先打开一个对话或新建会话。' }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch('/api/skydive/command', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          sessionId: id,
          text,
          mode: mode === 'steer' ? 'steer' : 'queue',
        }),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) {
        return { ok: false, message: data.message || `发送失败（HTTP ${response.status}）` }
      }
      return { ok: true, value: { accepted: true } }
    } catch (error) {
      const message = error?.name === 'AbortError' ? '发送超时，请稍后再试一次。' : String(error?.message || error)
      return { ok: false, message }
    } finally {
      clearTimeout(timeout)
    }
  }

  async function cancel() {
    const id = currentId.getSnapshot()
    if (!id) return { ok: true }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    try {
      const response = await fetch('/api/skydive/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ sessionId: id }),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) {
        return { ok: false, message: data.message || `停止失败（HTTP ${response.status}）` }
      }
      return { ok: true, value: { accepted: true } }
    } catch (error) {
      const message = error?.name === 'AbortError' ? '停止信号超时。' : String(error?.message || error)
      return { ok: false, message }
    } finally {
      clearTimeout(timeout)
    }
  }

  function getSpeechRemote() {
    try {
      const viaGet = typeof ctx.get === 'function' ? ctx.get('remote.speech') : undefined
      if (viaGet) return viaGet
    } catch { /* optional service lookup */ }
    try {
      return ctx.remote?.speech
    } catch {
      return undefined
    }
  }

  const voice = {
    get available() {
      const speech = getSpeechRemote()
      return Boolean(speech && typeof speech.catalog === 'function' && typeof speech.transcribe === 'function')
    },
    async catalog() {
      const speech = getSpeechRemote()
      if (!speech || typeof speech.catalog !== 'function') {
        return { ok: false, error: { code: 'speech/unavailable', message: 'DSH 官方语音输入未启用' } }
      }
      try {
        return normalizeRemoteEnvelope(await speech.catalog())
      } catch (error) {
        return { ok: false, error: { code: 'speech/client-transport', message: String(error?.message || error) } }
      }
    },
    async transcribe(request, signal) {
      const speech = getSpeechRemote()
      if (!speech || typeof speech.transcribe !== 'function') {
        return { ok: false, error: { code: 'speech/unavailable', message: 'DSH 官方语音输入未启用' } }
      }
      try {
        return normalizeRemoteEnvelope(await speech.transcribe(request, signal))
      } catch (error) {
        if (signal?.aborted) return { ok: false, error: { code: 'aborted', message: '已取消' } }
        return { ok: false, error: { code: 'speech/client-transport', message: String(error?.message || error) } }
      }
    },
  }

  return {
    prompt,
    cancel,
    voice,
    hooks: { currentId, running },
  }
}

export function apply(ctx) {
  const face = createFace(ctx)
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'dsh-skydive-whale',
    inject: () => face,
  }, WhaleSkydive))
}

function Icon({ name, size = 18 }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }
  if (name === 'mic') {
    return h('svg', common,
      h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3 }),
      h('path', { d: 'M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7' }),
    )
  }
  if (name === 'send') {
    return h('svg', common,
      h('path', { d: 'M4.5 11.6 20 4l-6.1 16-3.1-6.8L4.5 11.6Z' }),
      h('path', { d: 'm10.8 13.2 3.8-3.8' }),
    )
  }
  if (name === 'stop') {
    return h('svg', common, h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.2, fill: 'currentColor', stroke: 'none' }))
  }
  if (name === 'settings') {
    return h('svg', common,
      h('path', { d: 'M4 7h9M17 7h3M4 17h3M11 17h9' }),
      h('circle', { cx: 15, cy: 7, r: 2 }),
      h('circle', { cx: 9, cy: 17, r: 2 }),
    )
  }
  if (name === 'eye') {
    return h('svg', common,
      h('path', { d: 'M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z' }),
      h('circle', { cx: 12, cy: 12, r: 2.6 }),
    )
  }
  if (name === 'eyeOff') {
    return h('svg', common,
      h('path', { d: 'M3 3l18 18M10.6 6.2c.5-.1.9-.2 1.4-.2 6.1 0 9.5 6 9.5 6a17 17 0 0 1-3 3.6M6.2 7.3A17 17 0 0 0 2.5 12s3.4 6 9.5 6c1.4 0 2.7-.3 3.9-.8' }),
    )
  }
  if (name === 'chevronUp') return h('svg', common, h('path', { d: 'm6 15 6-6 6 6' }))
  if (name === 'chevronDown') return h('svg', common, h('path', { d: 'm6 9 6 6 6-6' }))
  if (name === 'close') return h('svg', common, h('path', { d: 'M6 6l12 12M18 6 6 18' }))
  if (name === 'sparkle') {
    return h('svg', common,
      h('path', { d: 'M12 3.5c.5 4.5 2.5 6.5 7 7-4.5.5-6.5 2.5-7 7-.5-4.5-2.5-6.5-7-7 4.5-.5 6.5-2.5 7-7Z' }),
      h('path', { d: 'M19 16.5c.2 1.6.9 2.3 2.5 2.5-1.6.2-2.3.9-2.5 2.5-.2-1.6-.9-2.3-2.5-2.5 1.6-.2 2.3-.9 2.5-2.5Z' }),
    )
  }
  if (name === 'spinner') {
    return h('svg', { ...common, className: 'sd-spin' }, h('path', { d: 'M12 3a9 9 0 1 0 9 9', opacity: 0.95 }))
  }
  if (name === 'wave') {
    return h('svg', common,
      h('path', { d: 'M3 12c2.2 0 2.2-5 4.5-5s2.3 10 4.5 10 2.2-8 4.5-8 2.3 3 4.5 3' }),
    )
  }
  return h('svg', common, h('circle', { cx: 12, cy: 12, r: 7 }))
}

function WhaleMark() {
  return h('svg', { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
    h('path', { d: 'M3 15.5c3.7-.2 5.4-3.2 6.5-8.2.8 4.2 3.6 4.1 6.3 1.8.8 3.8 2.6 5.2 5.2 3.5-1.1 4.5-4.3 6.8-9.2 6.8-4.3 0-7.3-1.4-8.8-3.9Z', fill: 'currentColor', opacity: 0.93 }),
    h('circle', { cx: 7.6, cy: 14.6, r: 0.9, fill: '#10234e' }),
    h('path', { d: 'M7.5 8.7c.6-2.8 2-4.6 4.5-5.4', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', opacity: 0.7 }),
  )
}

/**
 * Original vector mascot drawn for this plugin. No external images or copied
 * art are required; every pose is driven by the mood class.
 */
function WhaleMascot({ mood = 'idle' }) {
  const happy = mood === 'done'
  const error = mood === 'error'
  const working = mood === 'working' || mood === 'thinking'
  return h('svg', {
    className: `sd-whale sd-mood-${mood}`,
    viewBox: '0 0 240 252',
    role: 'img',
    'aria-label': `鲸鱼娘（${MOOD_LABEL[mood] || '待命'}）`,
  },
  h('defs', null,
    h('linearGradient', { id: 'sdHair', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#8eb7ff' }),
      h('stop', { offset: 0.55, stopColor: '#547de6' }),
      h('stop', { offset: 1, stopColor: '#304fae' }),
    ),
    h('linearGradient', { id: 'sdSkin', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#fff4e9' }),
      h('stop', { offset: 1, stopColor: '#ffd8c4' }),
    ),
    h('linearGradient', { id: 'sdTail', x1: 0, y1: 0, x2: 1, y2: 1 },
      h('stop', { offset: 0, stopColor: '#9fe9ff' }),
      h('stop', { offset: 1, stopColor: '#3d72d9' }),
    ),
    h('linearGradient', { id: 'sdDress', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#314b8d' }),
      h('stop', { offset: 1, stopColor: '#182954' }),
    ),
    h('linearGradient', { id: 'sdEye', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#bff5ff' }),
      h('stop', { offset: 0.55, stopColor: '#4d94ff' }),
      h('stop', { offset: 1, stopColor: '#2646aa' }),
    ),
  ),
  h('ellipse', { cx: 120, cy: 239, rx: 77, ry: 8, fill: '#06142f', opacity: 0.34 }),
  h('g', { className: 'sd-character' },
    // whale tail behind the body
    h('g', { className: 'sd-tail' },
      h('path', {
        d: 'M157 198c23 2 38-10 48-31 4-9 15-14 22-5 4 6-1 16-9 24 11-5 21-2 19 9-3 15-27 27-55 29-12 1-21 0-29-4Z',
        fill: 'url(#sdTail)', stroke: '#1a346c', strokeWidth: 3, strokeLinejoin: 'round',
      }),
      h('path', { d: 'M202 177c6-3 14-4 19 1M218 194c5-2 11-6 14-11', fill: 'none', stroke: '#c4f2ff', strokeWidth: 2, strokeLinecap: 'round', opacity: 0.7 }),
    ),
    // back hair
    h('path', {
      d: 'M61 111c-16-35 6-71 46-80 42-10 79 15 82 55 1 24-3 46 12 71-8 17-26 25-48 25H86c-18-12-24-43-25-71Z',
      fill: 'url(#sdHair)', stroke: '#1b3262', strokeWidth: 3.2, strokeLinejoin: 'round',
    }),
    // side fins / little ear fins
    h('path', { d: 'M83 110c-17-10-29 0-41 15 13 4 27 2 38-7Z', fill: 'url(#sdHair)', stroke: '#1b3262', strokeWidth: 3, strokeLinejoin: 'round' }),
    h('path', { d: 'M160 110c16-10 28 0 40 15-13 4-26 2-37-7Z', fill: 'url(#sdHair)', stroke: '#1b3262', strokeWidth: 3, strokeLinejoin: 'round' }),
    // dress / body
    h('path', { d: 'M87 167c20-11 47-11 68 0l18 60c-33 13-72 13-105 0Z', fill: 'url(#sdDress)', stroke: '#162957', strokeWidth: 3.2, strokeLinejoin: 'round' }),
    h('path', { d: 'M98 166c7 9 17 15 23 18 7-3 17-9 24-18', fill: '#f7fbff', stroke: '#c7dcff', strokeWidth: 2 }),
    // bow
    h('path', { d: 'M112 185c-10-9-20-10-23-2 2 11 13 14 24 7Z', fill: '#6fa4ff', stroke: '#d9efff', strokeWidth: 2 }),
    h('path', { d: 'M128 185c10-9 20-10 23-2-2 11-13 14-24 7Z', fill: '#6fa4ff', stroke: '#d9efff', strokeWidth: 2 }),
    h('rect', { x: 114, y: 182, width: 12, height: 12, rx: 4, fill: '#d7f4ff', stroke: '#3c69cb', strokeWidth: 2 }),
    // little hands holding a compass wheel
    h('g', { className: 'sd-wheel' },
      h('circle', { cx: 121, cy: 222, r: 19, fill: '#0e2350', stroke: '#9be8ff', strokeWidth: 3 }),
      h('circle', { cx: 121, cy: 222, r: 11, fill: '#f4fbff', stroke: '#4575db', strokeWidth: 2 }),
      h('path', { d: 'M121 203v38M102 222h38M108 209l26 26M134 209l-26 26', stroke: '#a9d4ff', strokeWidth: 2.2, strokeLinecap: 'round' }),
      h('path', { d: 'm121 215 4 7-4 7-4-7Z', fill: '#ff8fcb' }),
    ),
    h('circle', { cx: 93, cy: 212, r: 8, fill: 'url(#sdSkin)', stroke: '#1b3262', strokeWidth: 2.5 }),
    h('circle', { cx: 149, cy: 212, r: 8, fill: 'url(#sdSkin)', stroke: '#1b3262', strokeWidth: 2.5 }),
    // head / face
    h('ellipse', { cx: 122, cy: 101, rx: 45, ry: 41, fill: 'url(#sdSkin)', stroke: '#1b3262', strokeWidth: 3.2 }),
    // cheeks
    h('ellipse', { cx: 88, cy: 121, rx: 9, ry: 5, fill: '#ff9fb5', opacity: 0.5 }),
    h('ellipse', { cx: 156, cy: 121, rx: 9, ry: 5, fill: '#ff9fb5', opacity: 0.5 }),
    // bangs
    h('path', {
      d: 'M74 100c-3-35 20-56 51-56 33 0 54 22 49 57-8-14-19-22-31-24-8 15-24 18-37 6-9 13-21 18-32 17Z',
      fill: 'url(#sdHair)', stroke: '#1b3262', strokeWidth: 3.2, strokeLinejoin: 'round',
    }),
    h('path', { d: 'M80 95c-8 17-7 38-2 55 5-12 7-27 6-41M167 95c8 18 7 40 1 56-5-13-6-28-5-42', fill: 'url(#sdHair)', stroke: '#1b3262', strokeWidth: 3, strokeLinecap: 'round' }),
    // white sailor cap with tiny tail emblem
    h('path', { d: 'M78 65c15-25 71-30 89-1-22-11-65-12-89 1Z', fill: '#f9fcff', stroke: '#1b3262', strokeWidth: 3, strokeLinejoin: 'round' }),
    h('path', { d: 'M89 51c4-19 43-26 64-6-22-5-46-2-64 6Z', fill: '#5b86ef', stroke: '#1b3262', strokeWidth: 3, strokeLinejoin: 'round' }),
    h('path', { d: 'M111 39c3-6 9-7 13-2 3-5 10-4 11 2-5 4-13 5-24 0Z', fill: '#aef1ff', stroke: '#1b3262', strokeWidth: 1.8, strokeLinejoin: 'round' }),
    // headset band and cups
    h('path', { d: 'M69 94c2-31 24-50 53-50 30 0 50 19 53 50', fill: 'none', stroke: '#b9f1ff', strokeWidth: 4.5, strokeLinecap: 'round', opacity: 0.95 }),
    h('rect', { x: 57, y: 91, width: 15, height: 25, rx: 7.5, fill: '#f4fbff', stroke: '#3158aa', strokeWidth: 2.5 }),
    h('rect', { x: 172, y: 91, width: 15, height: 25, rx: 7.5, fill: '#f4fbff', stroke: '#3158aa', strokeWidth: 2.5 }),
    h('path', { d: 'M180 115c0 11-7 17-17 20', fill: 'none', stroke: '#b9f1ff', strokeWidth: 3, strokeLinecap: 'round' }),
    h('circle', { className: 'sd-mic-dot', cx: 161, cy: 136, r: 5, fill: '#55e7ff', stroke: '#1b3262', strokeWidth: 2 }),
    // listening rings
    h('g', { className: 'sd-voice' },
      h('circle', { className: 'sd-voice-ring sd-ring-a', cx: 55, cy: 105, r: 23, fill: 'none', stroke: '#74ecff', strokeWidth: 2 }),
      h('circle', { className: 'sd-voice-ring sd-ring-b', cx: 55, cy: 105, r: 23, fill: 'none', stroke: '#74ecff', strokeWidth: 2 }),
    ),
    // eyes
    happy
      ? h('g', { fill: 'none', stroke: '#152b5a', strokeWidth: 4, strokeLinecap: 'round' },
        h('path', { d: 'M87 111c6-10 16-10 22 0' }),
        h('path', { d: 'M135 111c6-10 16-10 22 0' }),
      )
      : error
        ? h('g', { fill: 'none', stroke: '#152b5a', strokeWidth: 4, strokeLinecap: 'round' },
          h('path', { d: 'm88 101 20 20m0-20-20 20' }),
          h('path', { d: 'm136 101 20 20m0-20-20 20' }),
        )
        : h('g', null,
          h('ellipse', { cx: 99, cy: 108, rx: 11.5, ry: 14, fill: 'url(#sdEye)', stroke: '#152b5a', strokeWidth: 3 }),
          h('ellipse', { cx: 145, cy: 108, rx: 11.5, ry: 14, fill: 'url(#sdEye)', stroke: '#152b5a', strokeWidth: 3 }),
          h('circle', { cx: 95, cy: 102, r: 4.2, fill: '#fff' }),
          h('circle', { cx: 141, cy: 102, r: 4.2, fill: '#fff' }),
          h('circle', { cx: 103, cy: 114, r: 2.1, fill: '#c9f8ff' }),
          h('circle', { cx: 149, cy: 114, r: 2.1, fill: '#c9f8ff' }),
          working ? h('g', { fill: 'none', stroke: '#152b5a', strokeWidth: 2.8, strokeLinecap: 'round' },
            h('path', { d: 'M87 88c7-4 14-4 20 0' }),
            h('path', { d: 'M137 88c7-4 14-4 20 0' }),
          ) : null,
        ),
    // mouth
    mood === 'listening'
      ? h('circle', { cx: 122, cy: 128, r: 4.4, fill: '#d76a83', stroke: '#a44b68', strokeWidth: 1.5 })
      : happy
        ? h('path', { d: 'M109 124c7 16 20 16 27 0Z', fill: '#ff829e', stroke: '#8f3d56', strokeWidth: 2, strokeLinejoin: 'round' })
        : error
          ? h('path', { d: 'M111 130c4-5 8 5 12 0s8 5 12 0', fill: 'none', stroke: '#8f3d56', strokeWidth: 2.4, strokeLinecap: 'round' })
          : h('path', { d: 'M114 127c5 6 11 6 17 0', fill: 'none', stroke: '#8f3d56', strokeWidth: 2.6, strokeLinecap: 'round' }),
    // sweat droplet while working, sparkles when done
    h('path', { className: 'sd-sweat', d: 'M190 70c5 8 7 11 2 15-6 3-10-3-2-15Z', fill: '#9fefff', opacity: 0.95 }),
  ),
  h('g', { className: 'sd-sparkles' },
    h('path', { className: 'sd-sparkle sd-sp1', d: 'M37 55c1 8 5 12 13 13-8 1-12 5-13 13-1-8-5-12-13-13 8-1 12-5 13-13Z', fill: '#ffe58a' }),
    h('path', { className: 'sd-sparkle sd-sp2', d: 'M208 48c1 7 4 10 11 11-7 1-10 4-11 11-1-7-4-10-11-11 7-1 10-4 11-11Z', fill: '#9ef3ff' }),
    h('path', { className: 'sd-sparkle sd-sp3', d: 'M29 166c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10Z', fill: '#ffa4d9' }),
  ),
  )
}

const WHALE_AVATAR_URL = '/dsh-whale/image.png'

/**
 * Prefer the character already chosen in the installed dsh-whale-widget
 * plugin (its /dsh-whale/image.png endpoint, including user-selected custom
 * roles). The artwork stays inside that plugin and is not copied into this
 * repository. If the widget is absent, fall back to the original built-in SVG.
 */
function WhaleAvatar({ mood = 'idle', variant = 'hero' }) {
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  return h('span', {
    className: cx('sd-avatar', `sd-avatar-${variant}`, `sd-mood-${mood}`, loaded && 'is-image-ready', failed && 'is-fallback'),
    'data-testid': `skydive-avatar-${variant}`,
  },
  h('span', { className: 'sd-avatar-aura', 'aria-hidden': true }),
  !failed
    ? h('img', {
      className: cx('sd-avatar-img', loaded && 'is-loaded'),
      src: WHALE_AVATAR_URL,
      alt: '鲸鱼娘',
      draggable: false,
      onLoad: () => setLoaded(true),
      onError: () => setFailed(true),
    })
    : h('span', { className: 'sd-avatar-fallback' }, h(WhaleMascot, { mood })),
  !failed && !loaded ? h('span', { className: 'sd-avatar-loading', 'aria-hidden': true }) : null,
  h('span', { className: 'sd-avatar-pulse', 'aria-hidden': true }),
  h('span', { className: 'sd-avatar-orbit', 'aria-hidden': true }, h('i')),
  h('span', { className: 'sd-avatar-sparkles sd-sparkles', 'aria-hidden': true },
    h('i', { className: 'sd-avatar-spark sd-avatar-sp1' }, '✦'),
    h('i', { className: 'sd-avatar-spark sd-avatar-sp2' }, '✧'),
    h('i', { className: 'sd-avatar-spark sd-avatar-sp3' }, '✦'),
  ),
  )
}

function AnnotationLayer({ annotations, width, height }) {
  if (!Array.isArray(annotations) || annotations.length === 0) return null
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9
  const vbW = 1000
  const vbH = 1000 / ratio
  const X = x => x * vbW
  const Y = y => y * vbH

  return h('svg', {
    className: 'sd-annotations',
    viewBox: `0 0 ${vbW} ${vbH}`,
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': true,
  }, annotations.map((a, index) => {
    const color = ANNOTATION_COLORS[a.color] || ANNOTATION_COLORS.cyan
    const x = X(a.x)
    const y = Y(a.y)
    const r = Math.max(10, (a.radius || 0.05) * vbW)
    const alpha = Math.max(0, 0.84 - index * 0.06)
    const style = { opacity: alpha }

    if (a.kind === 'circle') {
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-circle' },
        h('circle', { cx: x, cy: y, r: r, fill: color, opacity: 0.08 }),
        h('circle', { cx: x, cy: y, r: r, fill: 'none', stroke: color, strokeWidth: 4.5, strokeDasharray: '14 9', strokeLinecap: 'round' }),
        h('circle', { cx: x, cy: y, r: r + 11, fill: 'none', stroke: color, strokeWidth: 1.6, opacity: 0.45 }),
      )
    }
    if (a.kind === 'dot') {
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-dot' },
        h('circle', { cx: x, cy: y, r: r * 2.4, fill: color, opacity: 0.16 }),
        h('circle', { cx: x, cy: y, r: r, fill: color, stroke: '#06142f', strokeWidth: 2.5 }),
      )
    }
    if (a.kind === 'rectangle') {
      const x2 = X(a.x2 ?? a.x + 0.12)
      const y2 = Y(a.y2 ?? a.y + 0.07)
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-rect' },
        h('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.abs(x2 - x), height: Math.abs(y2 - y), rx: 12, fill: color, fillOpacity: 0.08, stroke: color, strokeWidth: 4.5, strokeDasharray: '16 8', strokeLinejoin: 'round' }),
      )
    }
    if (a.kind === 'arrow') {
      const x2 = X(a.x2 ?? a.x + 0.12)
      const y2 = Y(a.y2 ?? a.y + 0.07)
      const angle = Math.atan2(y2 - y, x2 - x)
      const len = 26
      const spread = 0.48
      const bx = x2 - Math.cos(angle) * len
      const by = y2 - Math.sin(angle) * len
      const p1 = `${bx + Math.sin(angle) * len * spread},${by - Math.cos(angle) * len * spread}`
      const p2 = `${bx - Math.sin(angle) * len * spread},${by + Math.cos(angle) * len * spread}`
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-arrow' },
        h('line', { x1: x, y1: y, x2: x2, y2: y2, stroke: '#06142f', strokeWidth: 9, strokeLinecap: 'round', opacity: 0.45 }),
        h('line', { x1: x, y1: y, x2: x2, y2: y2, stroke: color, strokeWidth: 5, strokeLinecap: 'round' }),
        h('polygon', { points: `${x2},${y2} ${p1} ${p2}`, fill: color, stroke: '#06142f', strokeWidth: 1.2 }),
      )
    }
    if (a.kind === 'note') {
      const text = String(a.text || '看这里')
      const shown = text.length > 26 ? `${text.slice(0, 25)}…` : text
      const boxW = clamp(shown.length * 22 + 42, 130, 640)
      const boxH = 54
      let lx = x + r + 24
      if (lx + boxW > vbW - 12) lx = x - r - 24 - boxW
      lx = clamp(lx, 12, vbW - boxW - 12)
      const ly = clamp(y - 30 - boxH, 12, vbH - boxH - 12)
      const lcy = ly + boxH / 2
      const lcx = lx < x ? lx + boxW : lx
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-note' },
        h('line', { x1: x, y1: y, x2: lcx, y2: lcy, stroke: color, strokeWidth: 3.5, strokeDasharray: '8 7', strokeLinecap: 'round' }),
        h('circle', { cx: x, cy: y, r: r * 0.72, fill: 'none', stroke: color, strokeWidth: 4 }),
        h('circle', { cx: x, cy: y, r: 6, fill: color }),
        h('rect', { x: lx, y: ly, width: boxW, height: boxH, rx: 16, fill: 'rgba(4,14,34,0.92)', stroke: color, strokeWidth: 3 }),
        h('text', { x: lx + 20, y: ly + 35, fill: '#f2fbff', fontSize: 24, fontWeight: 650, fontFamily: '-apple-system,"PingFang SC","Hiragino Sans GB",sans-serif' }, shown),
      )
    }
    return null
  }))
}

const STYLES = `
.sd-layer, .sd-layer * { box-sizing: border-box; }
.sd-layer {
  --sd-text: #edf7ff; --sd-muted: #9cb2d4; --sd-cyan: #5fe8ff; --sd-blue: #6d9bff;
  --sd-pink: #ff98d0; --sd-amber: #ffd166; --sd-line: rgba(124, 204, 255, .24);
  position: fixed; z-index: 68; pointer-events: none;
  color: var(--sd-text);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.35; font-size: 13px; text-align: left;
  -webkit-font-smoothing: antialiased;
}
.sd-layer button, .sd-layer input, .sd-layer textarea, .sd-layer select { font: inherit; }
.sd-layer button { -webkit-tap-highlight-color: transparent; }
.sd-layer button:focus-visible, .sd-layer textarea:focus-visible, .sd-layer select:focus-visible, .sd-layer input:focus-visible {
  outline: 2px solid rgba(95, 232, 255, .85); outline-offset: 2px;
}
.sd-layer > * { pointer-events: auto; }
.sd-layer.is-dragging { user-select: none; }

.sd-pill {
  display: flex; align-items: center; gap: 10px; padding: 5px 16px 5px 5px;
  border-radius: 999px; border: 1px solid rgba(160, 223, 255, .58);
  background: linear-gradient(145deg, rgba(36, 72, 137, .97), rgba(12, 29, 67, .97));
  color: var(--sd-text); cursor: pointer; text-align: left;
  box-shadow: 0 10px 34px rgba(0, 8, 24, .45), inset 0 1px 0 rgba(255, 255, 255, .16);
  backdrop-filter: blur(16px) saturate(1.3); -webkit-backdrop-filter: blur(16px) saturate(1.3);
  max-width: calc(100vw - 24px); transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
}
.sd-pill:hover { transform: translateY(-1px); border-color: rgba(130, 226, 255, .68); box-shadow: 0 14px 40px rgba(0, 14, 42, .5), 0 0 22px rgba(76, 192, 255, .18); }
.sd-pill:active { transform: translateY(0) scale(.985); }
.sd-pill-avatar { width: 54px; height: 54px; border-radius: 50%; flex: none; display: grid; place-items: center; overflow: hidden;
  background: radial-gradient(circle at 50% 34%, #c9efff 0%, #7cb4ff 48%, #3159b4 100%);
  border: 2px solid rgba(213, 243, 255, .82);
  box-shadow: 0 0 0 2px rgba(86, 157, 255, .28), 0 4px 12px rgba(2, 12, 40, .35);
}
.sd-pill-avatar .sd-avatar { width: 100%; height: 100%; }
.sd-pill-avatar .sd-avatar-img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 24%; border-radius: 50%; filter: none; }
.sd-pill-avatar .sd-avatar-aura, .sd-pill-avatar .sd-avatar-pulse, .sd-pill-avatar .sd-avatar-orbit, .sd-pill-avatar .sd-avatar-sparkles, .sd-pill-avatar .sd-avatar-loading { display: none; }
.sd-pill-avatar .sd-avatar-fallback .sd-whale { width: 52px; height: 52px; margin-top: 5px; filter: none; }
.sd-pill-copy { display: flex; flex-direction: column; min-width: 0; }
.sd-pill-title { font-size: 12.5px; font-weight: 760; letter-spacing: .02em; display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.sd-pill-title em { font-style: normal; font-size: 10px; font-weight: 650; color: #80ddff; background: rgba(82, 191, 255, .16); border: 1px solid rgba(113, 212, 255, .22); border-radius: 999px; padding: 1px 6px; }
.sd-pill-line { font-size: 11.5px; color: #b7cdec; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
.sd-pill.is-working { border-color: rgba(101, 223, 255, .65); animation: sd-pill-glow 2.4s ease-in-out infinite; }
.sd-pill.is-listening { border-color: rgba(255, 145, 200, .7); }
.sd-pill-dot { width: 7px; height: 7px; border-radius: 50%; background: #7fe8ff; box-shadow: 0 0 9px rgba(96, 227, 255, .8); flex: none; }
.sd-pill.is-working .sd-pill-dot { background: #ffdc7c; box-shadow: 0 0 10px rgba(255, 208, 104, .9); animation: sd-dot-pulse 1.1s ease-in-out infinite; }
.sd-pill.is-listening .sd-pill-dot { background: #ff95cf; box-shadow: 0 0 10px rgba(255, 130, 200, .85); animation: sd-dot-pulse .9s ease-in-out infinite; }
.sd-pill.is-done .sd-pill-dot { background: #8affc1; box-shadow: 0 0 9px rgba(116, 255, 185, .8); }
.sd-pill.is-error .sd-pill-dot { background: #ff8b8b; box-shadow: 0 0 9px rgba(255, 116, 116, .8); }

.sd-card {
  width: min(760px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto;
  border-radius: 26px; border: 1px solid rgba(119, 201, 255, .34);
  background:
    radial-gradient(120% 90% at 0% 0%, rgba(50, 111, 255, .26), transparent 57%),
    radial-gradient(85% 80% at 100% 100%, rgba(255, 126, 202, .13), transparent 62%),
    linear-gradient(160deg, rgba(11, 27, 62, .965), rgba(6, 16, 38, .975));
  box-shadow: 0 26px 90px rgba(0, 6, 24, .56), 0 0 0 1px rgba(5, 14, 34, .5), inset 0 1px 0 rgba(255, 255, 255, .09);
  backdrop-filter: blur(24px) saturate(1.35); -webkit-backdrop-filter: blur(24px) saturate(1.35);
  scrollbar-width: thin; scrollbar-color: rgba(126, 198, 255, .35) transparent;
  animation: sd-card-in .22s cubic-bezier(.2, .85, .3, 1);
}
.sd-card::-webkit-scrollbar { width: 6px; }
.sd-card::-webkit-scrollbar-thumb { background: rgba(126, 198, 255, .3); border-radius: 99px; }
.sd-card.is-working { border-color: rgba(111, 223, 255, .52); box-shadow: 0 26px 90px rgba(0, 6, 24, .58), 0 0 42px rgba(62, 154, 255, .14), inset 0 1px 0 rgba(255, 255, 255, .1); }

.sd-head { display: flex; align-items: center; gap: 10px; padding: 11px 13px 8px 14px; cursor: grab; touch-action: none; }
.sd-layer.is-dragging .sd-head { cursor: grabbing; }
.sd-brand { display: flex; align-items: center; gap: 9px; min-width: 0; flex: 1; }
.sd-brand-mark { width: 32px; height: 32px; border-radius: 11px; display: grid; place-items: center; color: #04152f; background: linear-gradient(145deg, #a4f2ff, #5c9dff 58%, #8e9cff); box-shadow: 0 4px 16px rgba(79, 185, 255, .35), inset 0 1px 0 rgba(255, 255, 255, .65); flex: none; }
.sd-brand-text { min-width: 0; }
.sd-brand-title { font-size: 15px; font-weight: 780; letter-spacing: .01em; display: flex; align-items: baseline; gap: 6px; }
.sd-brand-title small { font-size: 11px; font-weight: 560; color: #97c8ff; letter-spacing: .08em; text-transform: uppercase; }
.sd-brand-sub { font-size: 10.5px; color: var(--sd-muted); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sd-head-actions { display: flex; align-items: center; gap: 4px; flex: none; }
.sd-status { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: #c8e6ff; padding: 4px 9px; border-radius: 999px; border: 1px solid rgba(129, 206, 255, .22); background: rgba(255, 255, 255, .055); margin-right: 4px; white-space: nowrap; }
.sd-status-dot { width: 6px; height: 6px; border-radius: 50%; background: #7de7ff; }
.sd-phase-listening .sd-status-dot { background: #ff9ad2; animation: sd-dot-pulse .9s infinite; }
.sd-phase-working .sd-status-dot { background: #ffda7a; animation: sd-dot-pulse 1.05s infinite; }
.sd-phase-done .sd-status-dot { background: #8affc3; }
.sd-phase-paused .sd-status-dot { background: #c4d2e8; }
.sd-phase-error .sd-status-dot { background: #ff8f8f; }
.sd-icon-btn { width: 31px; height: 31px; padding: 0; display: inline-grid; place-items: center; border-radius: 10px; border: 1px solid transparent; background: transparent; color: #a9c4e8; cursor: pointer; transition: background .15s ease, color .15s ease, border-color .15s ease; }
.sd-icon-btn:hover { background: rgba(125, 196, 255, .13); color: #eefaff; border-color: rgba(150, 214, 255, .16); }
.sd-icon-btn.is-active { background: rgba(88, 177, 255, .17); color: #a7edff; border-color: rgba(121, 216, 255, .25); }

.sd-stage { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 11px; padding: 0 13px; align-items: stretch; }
.sd-side { display: flex; flex-direction: column; align-items: center; gap: 9px; padding: 11px 9px 10px; min-height: 304px; border-radius: 24px; border: 1px solid rgba(173, 225, 255, .36); background:
  radial-gradient(92% 62% at 50% 27%, rgba(165, 225, 255, .36), transparent 72%),
  linear-gradient(168deg, rgba(101, 160, 255, .25), rgba(29, 53, 117, .48));
  position: relative; overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .18), 0 10px 28px rgba(2, 10, 36, .22);
}
.sd-side::before { content: ""; position: absolute; width: 176px; height: 176px; left: -72px; top: -72px; border-radius: 50%; background: radial-gradient(circle, rgba(117, 208, 255, .35), transparent 68%); pointer-events: none; }
.sd-side::after { content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit; background:
  radial-gradient(circle at 16% 28%, rgba(255, 255, 255, .5) 0 1px, transparent 2px),
  radial-gradient(circle at 83% 18%, rgba(189, 238, 255, .55) 0 1.5px, transparent 2.5px),
  radial-gradient(circle at 88% 62%, rgba(255, 255, 255, .35) 0 1px, transparent 2px),
  radial-gradient(circle at 12% 72%, rgba(182, 233, 255, .38) 0 1px, transparent 2px);
  opacity: .8;
}
.sd-avatar { position: relative; width: 166px; height: 168px; display: grid; place-items: center; flex: none; z-index: 1; isolation: isolate; }
.sd-avatar-aura { position: absolute; z-index: 0; width: 154px; height: 154px; top: 6px; left: 6px; border-radius: 50%;
  background: radial-gradient(circle at 50% 45%, rgba(229, 248, 255, .62) 0%, rgba(143, 207, 255, .28) 42%, rgba(83, 144, 255, .08) 64%, transparent 72%);
  border: 1px solid rgba(226, 246, 255, .38);
  box-shadow: inset 0 0 28px rgba(255, 255, 255, .25), 0 0 28px rgba(87, 167, 255, .25);
}
.sd-avatar-aura::after { content: ""; position: absolute; inset: 11px; border-radius: 50%; border: 1px dashed rgba(232, 248, 255, .42); }
.sd-avatar-img { position: relative; z-index: 2; width: 166px; height: 168px; object-fit: contain; object-position: 50% 56%; pointer-events: none; user-select: none; -webkit-user-drag: none;
  opacity: 0; transform: translateY(6px) scale(.93);
  transition: opacity .26s ease, transform .38s cubic-bezier(.2, .9, .3, 1.25);
  filter: drop-shadow(0 10px 14px rgba(3, 13, 44, .45)) drop-shadow(0 0 10px rgba(173, 224, 255, .32));
}
.sd-avatar-img.is-loaded { opacity: 1; transform: translateY(0) scale(1); }
.sd-avatar-loading { position: absolute; z-index: 2; width: 84px; height: 84px; border-radius: 50%; border: 2px solid rgba(223, 246, 255, .26); border-top-color: rgba(229, 248, 255, .9); animation: sd-spin 1.1s linear infinite; }
.sd-avatar-fallback { position: relative; z-index: 2; width: 160px; height: 164px; display: grid; place-items: center; }
.sd-avatar-fallback .sd-whale { width: 158px; height: 164px; overflow: visible; filter: drop-shadow(0 10px 18px rgba(4, 14, 42, .36)); }
.sd-avatar-pulse { position: absolute; z-index: 1; width: 150px; height: 150px; border-radius: 50%; border: 2px solid rgba(255, 163, 220, .78); opacity: 0; pointer-events: none; }
.sd-avatar-pulse::after { content: ""; position: absolute; inset: -7px; border-radius: 50%; border: 1.5px solid rgba(140, 232, 255, .62); opacity: 0; }
.sd-avatar-orbit { position: absolute; z-index: 3; width: 164px; height: 164px; top: 2px; left: 1px; border-radius: 50%; border: 1px dashed rgba(137, 233, 255, .52); opacity: 0; pointer-events: none; }
.sd-avatar-orbit i { position: absolute; top: -4px; left: 50%; width: 8px; height: 8px; margin-left: -4px; border-radius: 50%; background: #c7fbff; box-shadow: 0 0 11px rgba(114, 234, 255, .95); }
.sd-avatar-sparkles { position: absolute; inset: 0; z-index: 4; pointer-events: none; }
.sd-avatar-spark { position: absolute; font-style: normal; line-height: 1; color: #fff2a8; text-shadow: 0 0 9px rgba(255, 230, 137, .9); opacity: 0; }
.sd-avatar-sp1 { left: 3px; top: 32px; font-size: 20px; color: #fff0a2; }
.sd-avatar-sp2 { right: 5px; top: 25px; font-size: 17px; color: #b3f5ff; text-shadow: 0 0 9px rgba(127, 232, 255, .95); }
.sd-avatar-sp3 { right: 15px; bottom: 20px; font-size: 14px; color: #ffb8e3; text-shadow: 0 0 9px rgba(255, 155, 219, .9); }
.sd-avatar:not(.is-fallback) .sd-avatar-img { animation-fill-mode: both; }
.sd-mood-idle > .sd-avatar-img.is-loaded { animation: sd-avatar-float 4.2s ease-in-out infinite; }
.sd-mood-working > .sd-avatar-img.is-loaded, .sd-mood-thinking > .sd-avatar-img.is-loaded { animation: sd-avatar-work .95s ease-in-out infinite; }
.sd-mood-listening > .sd-avatar-img.is-loaded { animation: sd-avatar-listen 1.15s ease-in-out infinite; }
.sd-mood-done > .sd-avatar-img.is-loaded { animation: sd-avatar-cheer .8s cubic-bezier(.25, 1.3, .4, 1) 1; }
.sd-mood-paused > .sd-avatar-img { filter: saturate(.62) brightness(.84) drop-shadow(0 8px 12px rgba(4, 12, 42, .42)); transform: translateY(2px) scale(.97); }
.sd-mood-error > .sd-avatar-img { filter: saturate(.7) drop-shadow(0 8px 14px rgba(255, 80, 100, .24)); animation: sd-avatar-shake .32s linear 2; }
.sd-mood-done > .sd-avatar-sparkles { opacity: 1; }
.sd-mood-done .sd-avatar-spark { opacity: 1; animation: sd-avatar-twinkle 1.5s ease-in-out infinite; }
.sd-mood-done .sd-avatar-sp2 { animation-delay: .22s; }
.sd-mood-done .sd-avatar-sp3 { animation-delay: .46s; }
.sd-mood-working > .sd-avatar-orbit, .sd-mood-thinking > .sd-avatar-orbit { opacity: 1; animation: sd-spin 5.5s linear infinite; }
.sd-mood-listening > .sd-avatar-pulse { animation: sd-avatar-ring 1.5s ease-out infinite; }
.sd-mood-listening > .sd-avatar-pulse::after { animation: sd-avatar-ring 1.5s .42s ease-out infinite; }
.sd-bubble { position: relative; z-index: 1; width: 100%; min-height: 58px; padding: 10px 11px; border-radius: 16px; border: 1px solid rgba(199, 233, 255, .95); background: linear-gradient(165deg, #ffffff 0%, #edf8ff 100%); color: #1d3767; font-size: 12.3px; line-height: 1.58; font-weight: 560; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; box-shadow: 0 8px 20px rgba(1, 10, 36, .25), inset 0 1px 0 #fff; }
.sd-bubble::before { content: ""; position: absolute; top: -7px; left: 20px; width: 12px; height: 12px; background: #ffffff; border-left: 1px solid rgba(199, 233, 255, .95); border-top: 1px solid rgba(199, 233, 255, .95); transform: rotate(45deg); border-top-left-radius: 3px; }
.sd-bubble.is-pop { animation: sd-bubble-pop .3s ease; }
.sd-listening-line { z-index: 1; display: inline-flex; align-items: center; gap: 3px; height: 15px; color: #ffb2db; font-size: 10.5px; letter-spacing: .04em; }
.sd-listening-line i { display: block; width: 2.5px; border-radius: 99px; background: #ff9bd3; animation: sd-wave 0.8s ease-in-out infinite; }
.sd-listening-line i:nth-child(1) { height: 7px; animation-delay: -.2s; }
.sd-listening-line i:nth-child(2) { height: 12px; animation-delay: -.1s; }
.sd-listening-line i:nth-child(3) { height: 8px; }
.sd-listening-line i:nth-child(4) { height: 5px; animation-delay: -.25s; }
.sd-listening-line span { margin-left: 4px; }
.sd-interim { z-index: 1; width: 100%; font-size: 10.5px; color: #9fc8f4; background: rgba(4, 12, 28, .38); border-radius: 8px; padding: 4px 7px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-wheel { transform-origin: 121px 222px; }
.sd-mood-idle .sd-wheel { animation: sd-wheel-idle 8s linear infinite; }
.sd-mood-done .sd-wheel { animation: sd-wheel-spin 1.1s cubic-bezier(.2, .8, .3, 1) 1; }
.sd-character { transform-origin: 120px 242px; animation: sd-bob 3.8s ease-in-out infinite; }
.sd-mood-working .sd-character, .sd-mood-thinking .sd-character { animation: sd-work-bob .75s ease-in-out infinite; }
.sd-mood-listening .sd-character { animation: sd-listen-bob 1.35s ease-in-out infinite; }
.sd-mood-done .sd-character { animation: sd-done-hop .6s cubic-bezier(.25, 1.2, .4, 1) 1; }
.sd-tail { transform-origin: 165px 201px; animation: sd-tail 2.7s ease-in-out infinite; }
.sd-mood-working .sd-tail, .sd-mood-thinking .sd-tail { animation-duration: .9s; }
.sd-mood-listening .sd-tail { animation-duration: 1.25s; }
.sd-mood-paused .sd-tail, .sd-mood-error .sd-tail { animation: none; transform: rotate(-10deg); }
.sd-voice-ring { opacity: 0; transform-box: fill-box; transform-origin: center; }
.sd-mood-listening .sd-voice-ring { opacity: 1; animation: sd-voice-ring 1.45s ease-out infinite; }
.sd-mood-listening .sd-ring-b { animation-delay: .55s; }
.sd-sparkles { opacity: 0; transition: opacity .2s ease; }
.sd-mood-done .sd-sparkles { opacity: 1; }
.sd-mood-done .sd-sparkle { transform-box: fill-box; transform-origin: center; animation: sd-twinkle 1.5s ease-in-out infinite; }
.sd-mood-done .sd-sp2 { animation-delay: .25s; }
.sd-mood-done .sd-sp3 { animation-delay: .5s; }
.sd-sweat { opacity: 0; transform-box: fill-box; transform-origin: top center; }
.sd-mood-working .sd-sweat, .sd-mood-thinking .sd-sweat { opacity: 1; animation: sd-sweat 1.2s ease-in-out infinite; }
.sd-mic-dot { filter: drop-shadow(0 0 4px rgba(85, 231, 255, .8)); }
.sd-mood-listening .sd-mic-dot { fill: #ff9bd3; filter: drop-shadow(0 0 6px rgba(255, 130, 200, .9)); }

.sd-preview-wrap { min-width: 0; display: flex; flex-direction: column; }
.sd-preview { position: relative; width: 100%; flex: none; min-height: 190px; border-radius: 18px; overflow: hidden; background: #030b19; border: 1px solid rgba(120, 201, 255, .25); box-shadow: inset 0 2px 18px rgba(0, 0, 0, .42), 0 7px 26px rgba(0, 6, 24, .25); isolation: isolate; }
.sd-preview img { display: block; width: 100%; height: 100%; object-fit: contain; user-select: none; -webkit-user-drag: none; }
.sd-annotations { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; z-index: 2; }
.sd-annotation { filter: drop-shadow(0 2px 5px rgba(0, 0, 0, .45)); }
.sd-ann-circle circle:nth-child(2), .sd-ann-rect rect, .sd-ann-arrow line:nth-child(2), .sd-ann-note line { stroke-dashoffset: 0; animation: sd-draw 0.55s ease-out both; }
.sd-preview-label { position: absolute; z-index: 3; top: 9px; left: 9px; display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border-radius: 999px; background: rgba(3, 11, 27, .74); border: 1px solid rgba(130, 207, 255, .2); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); color: #dff6ff; font-size: 10.5px; font-weight: 600; pointer-events: none; }
.sd-preview-label em { font-style: normal; color: #88a8d2; font-weight: 500; margin-left: 2px; }
.sd-live-dot { width: 6px; height: 6px; border-radius: 50%; background: #6ff0ff; box-shadow: 0 0 8px rgba(95, 232, 255, .85); animation: sd-dot-pulse 1.8s ease-in-out infinite; }
.sd-scanline { position: absolute; z-index: 2; left: 0; right: 0; top: 0; height: 2px; background: linear-gradient(90deg, transparent, rgba(102, 233, 255, .92), transparent); box-shadow: 0 0 14px rgba(80, 222, 255, .7); animation: sd-scan 2.8s linear infinite; pointer-events: none; opacity: .72; }
.sd-preview-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 5px 3px 0; color: #7f98bf; font-size: 10.5px; min-height: 19px; }
.sd-preview-foot span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sd-preview-foot .sd-foot-annotations { color: #a9dfff; }
.sd-preview.is-listening { border-color: rgba(255, 145, 205, .45); }

.sd-placeholder { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 20px 26px; text-align: center; color: #b7cbea; background: radial-gradient(90% 80% at 50% 30%, rgba(49, 97, 188, .32), transparent 75%), linear-gradient(145deg, #07152e, #040b19); }
.sd-placeholder strong { font-size: 12.8px; font-weight: 620; color: #d6ebff; }
.sd-placeholder span { font-size: 11px; line-height: 1.6; max-width: 370px; color: #8fa9ce; }
.sd-placeholder .sd-ph-orb { width: 42px; height: 42px; border-radius: 16px; display: grid; place-items: center; color: #a5eaff; background: rgba(88, 167, 255, .13); border: 1px solid rgba(132, 209, 255, .22); }
.sd-placeholder button { margin-top: 2px; padding: 5px 12px; border-radius: 10px; border: 1px solid rgba(131, 211, 255, .32); background: rgba(102, 184, 255, .15); color: #dcf5ff; cursor: pointer; font-size: 11px; }
.sd-placeholder button:hover { background: rgba(102, 184, 255, .25); }
.sd-placeholder.is-error .sd-ph-orb { color: #ffd08a; background: rgba(255, 178, 82, .11); border-color: rgba(255, 195, 110, .25); }
.sd-placeholder.is-disabled .sd-ph-orb { color: #a6bbda; background: rgba(160, 187, 222, .09); }

.sd-composer { display: flex; align-items: flex-end; gap: 7px; margin: 10px 13px 0; padding: 6px; border-radius: 18px; border: 1px solid rgba(122, 201, 255, .26); background: rgba(3, 11, 27, .61); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .035); transition: border-color .18s ease, box-shadow .18s ease; }
.sd-composer:focus-within { border-color: rgba(102, 221, 255, .62); box-shadow: 0 0 0 3px rgba(69, 165, 255, .09), inset 0 1px 0 rgba(255, 255, 255, .04); }
.sd-mic-btn { flex: none; width: 37px; height: 37px; border-radius: 12px; border: 1px solid rgba(125, 200, 255, .22); background: rgba(255, 255, 255, .055); color: #b7dbff; display: grid; place-items: center; cursor: pointer; transition: all .16s ease; }
.sd-mic-btn:hover { background: rgba(99, 180, 255, .17); color: #f1fbff; }
.sd-mic-btn.is-listening { color: #2a0c21; background: linear-gradient(145deg, #ffc1e4, #ff88c9); border-color: rgba(255, 202, 232, .8); box-shadow: 0 0 0 4px rgba(255, 122, 198, .13), 0 0 18px rgba(255, 120, 196, .36); animation: sd-mic-pulse 1.2s ease-in-out infinite; }
.sd-composer textarea { flex: 1; min-width: 0; height: 37px; max-height: 104px; resize: none; border: 0; outline: none; background: transparent; color: #eef8ff; padding: 8px 5px 7px; line-height: 1.45; font-size: 13.5px; letter-spacing: .005em; scrollbar-width: thin; }
.sd-composer textarea::placeholder { color: #7188ad; }
.sd-send-btn { flex: none; height: 37px; min-width: 64px; padding: 0 13px; border: 0; border-radius: 12px; background: linear-gradient(135deg, #96efff 0%, #6eb4ff 52%, #8e9dff 100%); color: #04142f; font-weight: 760; font-size: 12.5px; cursor: pointer; box-shadow: 0 5px 18px rgba(82, 163, 255, .25), inset 0 1px 0 rgba(255, 255, 255, .55); display: inline-flex; align-items: center; justify-content: center; gap: 5px; transition: transform .14s ease, filter .14s ease, opacity .14s ease; }
.sd-send-btn:hover:not(:disabled) { filter: brightness(1.08); transform: translateY(-1px); }
.sd-send-btn:active:not(:disabled) { transform: translateY(0) scale(.98); }
.sd-send-btn:disabled { opacity: .42; cursor: default; box-shadow: none; }
.sd-stop-btn { flex: none; width: 37px; height: 37px; display: grid; place-items: center; padding: 0; border-radius: 12px; border: 1px solid rgba(255, 143, 143, .36); background: rgba(255, 105, 105, .12); color: #ffb1b1; cursor: pointer; transition: all .15s ease; }
.sd-stop-btn:hover { background: rgba(255, 105, 105, .24); border-color: rgba(255, 157, 157, .65); color: #fff; }

.sd-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 15px 11px; color: #8fa8cd; font-size: 11px; }
.sd-chip { display: inline-flex; align-items: center; gap: 4px; padding: 4px 9px; border-radius: 999px; border: 1px solid rgba(137, 204, 255, .16); background: rgba(255, 255, 255, .045); color: #b8d3f3; font-size: 11px; line-height: 1.25; cursor: pointer; transition: all .14s ease; white-space: nowrap; }
.sd-chip:hover:not(:disabled) { background: rgba(113, 190, 255, .14); border-color: rgba(137, 211, 255, .32); color: #effaff; }
.sd-chip:disabled { opacity: .35; cursor: default; }
.sd-chip.is-on { color: #8ceeff; border-color: rgba(95, 232, 255, .38); background: rgba(80, 206, 255, .11); }
.sd-chip.is-continuous { color: #ffd5ee; border-color: rgba(255, 157, 215, .58); background: rgba(255, 122, 198, .16); box-shadow: 0 0 0 3px rgba(255, 122, 198, .07); }
.sd-chip.is-continuous:hover:not(:disabled) { background: rgba(255, 122, 198, .24); border-color: rgba(255, 186, 226, .72); color: #fff3fb; }
.sd-chip.is-danger { color: #ffb6c8; border-color: rgba(255, 142, 168, .24); }
.sd-chip.is-danger:hover:not(:disabled) { background: rgba(255, 104, 145, .17); border-color: rgba(255, 159, 183, .42); color: #fff; }
.sd-speed { display: inline-flex; align-items: center; gap: 3px; margin-left: 1px; }
.sd-speed-label { color: #8299bd; margin-right: 2px; }
.sd-speed button { border: 0; background: transparent; color: #8ea7cd; font-size: 10.5px; padding: 3px 7px; border-radius: 999px; cursor: pointer; }
.sd-speed button:hover { color: #e7f7ff; background: rgba(120, 187, 255, .11); }
.sd-speed button.is-active { color: #06142e; background: linear-gradient(145deg, #a7edff, #7caaff); font-weight: 700; }
.sd-kbd { margin-left: auto; color: #6f87ac; font-size: 10px; letter-spacing: .01em; white-space: nowrap; }
.sd-errorbar { margin: 0 15px 10px; padding: 7px 10px; border-radius: 10px; color: #ffd2d2; background: rgba(255, 91, 108, .11); border: 1px solid rgba(255, 131, 146, .24); font-size: 11px; }

.sd-settings { margin: 9px 13px 0; padding: 11px 12px 10px; border-radius: 17px; border: 1px solid rgba(132, 207, 255, .2); background: rgba(3, 11, 28, .48); animation: sd-settings-in .18s ease; }
.sd-settings-title { font-size: 11.5px; font-weight: 720; color: #c6e9ff; letter-spacing: .03em; margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
.sd-settings-title span { flex: 1; height: 1px; background: linear-gradient(90deg, rgba(126, 204, 255, .22), transparent); }
.sd-settings label.sd-field-label { display: flex; flex-direction: column; gap: 4px; font-size: 10.5px; color: #91aad1; }
.sd-settings textarea, .sd-settings select { width: 100%; border-radius: 10px; border: 1px solid rgba(127, 201, 255, .19); background: rgba(4, 14, 34, .74); color: #e1f2ff; padding: 6px 8px; outline: none; font-size: 11.5px; line-height: 1.5; }
.sd-settings textarea { resize: vertical; min-height: 42px; max-height: 110px; }
.sd-settings textarea:focus, .sd-settings select:focus { border-color: rgba(103, 220, 255, .58); }
.sd-settings-grid { display: grid; grid-template-columns: 1.05fr .9fr .9fr; gap: 8px; margin-top: 8px; align-items: end; }
.sd-check { display: inline-flex; align-items: center; gap: 7px; margin-top: 9px; color: #c7def8; font-size: 11px; cursor: pointer; }
.sd-check input { accent-color: #6edcff; width: 14px; height: 14px; margin: 0; }
.sd-settings-actions { display: flex; align-items: center; gap: 7px; margin-top: 9px; }
.sd-settings-actions button { padding: 5px 11px; font-size: 11px; border-radius: 9px; cursor: pointer; border: 1px solid rgba(130, 207, 255, .24); background: rgba(105, 180, 255, .12); color: #dcf5ff; }
.sd-settings-actions button:hover { background: rgba(105, 180, 255, .22); }
.sd-settings-actions button.sd-primary { border-color: transparent; background: linear-gradient(135deg, #91ecff, #7aa8ff); color: #04142d; font-weight: 700; }
.sd-settings-note { margin: 7px 0 0; font-size: 10px; color: #748db3; line-height: 1.5; }

@keyframes sd-bob { 0%,100% { transform: translateY(0) rotate(-.4deg); } 50% { transform: translateY(-4px) rotate(.5deg); } }
@keyframes sd-work-bob { 0%,100% { transform: translateY(0) rotate(-1deg); } 50% { transform: translateY(-3px) rotate(1deg); } }
@keyframes sd-listen-bob { 0%,100% { transform: translateY(0) rotate(-1.4deg); } 50% { transform: translateY(-3px) rotate(1.4deg); } }
@keyframes sd-done-hop { 0% { transform: translateY(6px) scale(.97); } 55% { transform: translateY(-15px) scale(1.02); } 100% { transform: translateY(0) scale(1); } }
@keyframes sd-tail { 0%,100% { transform: rotate(-7deg); } 50% { transform: rotate(8deg); } }
@keyframes sd-wheel-idle { to { transform: rotate(360deg); } }
@keyframes sd-wheel-spin { to { transform: rotate(360deg); } }
@keyframes sd-voice-ring { 0% { opacity: .85; transform: scale(.7); } 100% { opacity: 0; transform: scale(1.65); } }
@keyframes sd-twinkle { 0%,100% { transform: scale(.65) rotate(0deg); opacity: .55; } 50% { transform: scale(1.1) rotate(20deg); opacity: 1; } }
@keyframes sd-sweat { 0%,100% { transform: translateY(-2px) scale(.9); opacity: .55; } 50% { transform: translateY(3px) scale(1.04); opacity: 1; } }
@keyframes sd-bubble-pop { 0% { transform: translateY(2px) scale(.985); opacity: .6; } 100% { transform: translateY(0) scale(1); opacity: 1; } }
@keyframes sd-avatar-float { 0%,100% { transform: translateY(0) rotate(-1deg) scale(1); } 50% { transform: translateY(-4px) rotate(1deg) scale(1.015); } }
@keyframes sd-avatar-work { 0%,100% { transform: translateY(0) rotate(-1.4deg) scale(1.01); } 50% { transform: translateY(-3px) rotate(1.4deg) scale(1.025); } }
@keyframes sd-avatar-listen { 0%,100% { transform: translateY(0) rotate(-1.8deg) scale(1.01); } 50% { transform: translateY(-4px) rotate(1.8deg) scale(1.04); } }
@keyframes sd-avatar-cheer { 0% { transform: translateY(5px) scale(.96) rotate(-2deg); } 45% { transform: translateY(-13px) scale(1.06) rotate(3deg); } 72% { transform: translateY(1px) scale(1.01) rotate(-1deg); } 100% { transform: translateY(0) scale(1) rotate(0); } }
@keyframes sd-avatar-shake { 0%,100% { transform: translateX(0) rotate(0); } 25% { transform: translateX(-4px) rotate(-2deg); } 75% { transform: translateX(4px) rotate(2deg); } }
@keyframes sd-avatar-ring { 0% { transform: scale(.84); opacity: .82; } 100% { transform: scale(1.2); opacity: 0; } }
@keyframes sd-avatar-twinkle { 0%,100% { transform: scale(.6) rotate(-8deg); opacity: .45; } 50% { transform: scale(1.12) rotate(12deg); opacity: 1; } }
@keyframes sd-dot-pulse { 0%,100% { opacity: .55; transform: scale(.84); } 50% { opacity: 1; transform: scale(1.12); } }
@keyframes sd-mic-pulse { 0%,100% { box-shadow: 0 0 0 4px rgba(255, 122, 198, .13), 0 0 15px rgba(255, 120, 196, .3); } 50% { box-shadow: 0 0 0 6px rgba(255, 122, 198, .08), 0 0 23px rgba(255, 120, 196, .48); } }
@keyframes sd-pill-glow { 0%,100% { box-shadow: 0 10px 34px rgba(0, 8, 24, .42), 0 0 0 rgba(65, 182, 255, 0); } 50% { box-shadow: 0 10px 36px rgba(0, 8, 24, .46), 0 0 24px rgba(65, 182, 255, .22); } }
@keyframes sd-wave { 0%,100% { transform: scaleY(.55); opacity: .65; } 50% { transform: scaleY(1); opacity: 1; } }
@keyframes sd-draw { from { stroke-dashoffset: 36; opacity: .2; } to { stroke-dashoffset: 0; opacity: 1; } }
@keyframes sd-scan { 0% { top: 0%; opacity: 0; } 8% { opacity: .68; } 88% { opacity: .68; } 100% { top: 100%; opacity: 0; } }
@keyframes sd-card-in { from { opacity: 0; transform: translateY(-7px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes sd-settings-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
@keyframes sd-spin { to { transform: rotate(360deg); } }
.sd-spin { animation: sd-spin .9s linear infinite; }

@media (max-width: 660px) {
  .sd-stage { grid-template-columns: 1fr; }
  .sd-side { flex-direction: row; min-height: 0; align-items: center; padding: 8px 10px; gap: 9px; }
  .sd-avatar-hero { width: 88px; height: 92px; }
  .sd-avatar-hero .sd-avatar-img { width: 88px; height: 92px; }
  .sd-avatar-hero .sd-avatar-aura { width: 80px; height: 80px; top: 5px; left: 4px; }
  .sd-avatar-hero .sd-avatar-fallback { width: 86px; height: 90px; }
  .sd-avatar-hero .sd-avatar-fallback .sd-whale { width: 86px; height: 90px; }
  .sd-avatar-sparkles { display: none; }
  .sd-bubble { flex: 1; min-height: 0; font-size: 11.5px; }
  .sd-bubble::before { top: 25px; left: -6px; background: #ffffff; border-left: 1px solid rgba(199, 233, 255, .95); border-top: 1px solid rgba(199, 233, 255, .95); }
  .sd-interim { display: none; }
  .sd-kbd { display: none; }
  .sd-settings-grid { grid-template-columns: 1fr; }
  .sd-brand-sub { display: none; }
  .sd-status { display: none; }
  .sd-head { padding-left: 12px; }
  .sd-toolbar { padding-bottom: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  .sd-layer *, .sd-layer *::before, .sd-layer *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; scroll-behavior: auto !important; }
}
`

function WhaleSkydive(props) {
  const currentId = props.useCurrentId(v => v)
  const running = Boolean(props.useRunning(v => v))

  const [expanded, setExpanded] = useState(() => readStorage('dsh.skydive.expanded', false))
  const [position, setPosition] = useState(() => readStorage('dsh.skydive.position', null))
  const [dragging, setDragging] = useState(false)
  const [host, setHost] = useState(null)
  const [hostError, setHostError] = useState('')
  const [phase, setPhase] = useState('idle')
  const [bubble, setBubble] = useState('船长，今天想让鲸鱼娘帮你做什么？')
  const [bubblePop, setBubblePop] = useState(0)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [listening, setListening] = useState(false)
  const [voiceSupported, setVoiceSupported] = useState(true)
  const [voiceTranscribing, setVoiceTranscribing] = useState(false)
  const [continuous, setContinuous] = useState(false)
  const [hotkeyInfo, setHotkeyInfo] = useState(null)
  const [showSettings, setShowSettings] = useState(false)
  const [settingsDraft, setSettingsDraft] = useState({ ...DEFAULT_SETTINGS })
  const [frameUrl, setFrameUrl] = useState('')
  const [frameMeta, setFrameMeta] = useState({ width: 1920, height: 1080 })
  const [previewError, setPreviewError] = useState('')
  const [frameRetry, setFrameRetry] = useState(0)
  const [taskActive, setTaskActive] = useState(false)

  const cardRef = useRef(null)
  const textareaRef = useRef(null)
  const dragRef = useRef(null)
  const positionRef = useRef(position)
  const phaseRef = useRef(phase)
  const runningRef = useRef(running)
  const expandedRef = useRef(expanded)
  const hostRef = useRef(host)
  const draftRef = useRef(draft)
  const listeningRef = useRef(listening)
  const sendingRef = useRef(false)
  const propsRef = useRef(props)
  const sendRef = useRef(null)
  const stopRef = useRef(null)
  const lastEscRef = useRef(0)
  const lastWhaleSeenRef = useRef(0)
  const prevRunningRef = useRef(false)
  const skydiveActiveRef = useRef(false)
  const doneByWhaleRef = useRef(false)
  const sentAtRef = useRef(0)
  const frameUrlRef = useRef('')
  const frameAbortRef = useRef(null)
  const recRef = useRef(null)
  const voiceCancelledRef = useRef(false)
  const voiceTranscribingRef = useRef(false)
  const voiceAbortRef = useRef(null)
  const voiceFinishRef = useRef(null)
  const voiceStartingRef = useRef(false)
  const continuousRef = useRef(false)
  const continuousSessionRef = useRef(null)
  const continuousQueueRef = useRef([])
  const continuousBusyRef = useRef(false)
  const continuousPumpRef = useRef(null)
  const continuousToggleRef = useRef(null)
  const continuousStopRef = useRef(null)
  const continuousAbortRef = useRef(null)
  const startVoiceRef = useRef(null)
  const singleToggleRef = useRef(null)
  const lastPreviewErrorRef = useRef('')
  const workCycleRef = useRef(0)
  const whaleHydratedRef = useRef(false)
  const lastSessionIdRef = useRef(currentId)

  positionRef.current = position
  phaseRef.current = phase
  runningRef.current = running
  expandedRef.current = expanded
  hostRef.current = host
  draftRef.current = draft
  listeningRef.current = listening
  continuousRef.current = continuous
  propsRef.current = props

  const setTaskActiveState = useCallback((value) => {
    skydiveActiveRef.current = Boolean(value)
    setTaskActive(Boolean(value))
  }, [])
  const active = Boolean(sending || taskActive)
  const mood = (listening || (continuous && ['idle', 'done', 'paused'].includes(phase)))
    ? 'listening'
    : (phase === 'starting' ? 'working' : phase)
  const captureEnabled = host?.settings?.captureEnabled !== false

  // Switching the selected DSH Session should not carry a prior Session's
  // pilot phase/active badge into the new Session.
  useEffect(() => {
    if (lastSessionIdRef.current === currentId) return
    lastSessionIdRef.current = currentId
    if (continuousRef.current) void continuousStopRef.current?.('session-switched')
    setTaskActiveState(false)
    doneByWhaleRef.current = true
    setPhase('idle')
    setBubble('船长，今天想让鲸鱼娘帮你做什么？')
    setBubblePop(n => n + 1)
  }, [currentId, setTaskActiveState])

  const say = useCallback((text, nextPhase) => {
    if (typeof text === 'string') setBubble(text)
    setBubblePop(n => n + 1)
    if (nextPhase) setPhase(nextPhase)
  }, [])

  const clearFrame = useCallback(() => {
    if (frameAbortRef.current) {
      try { frameAbortRef.current.abort() } catch { /* ignore */ }
      frameAbortRef.current = null
    }
    if (frameUrlRef.current) {
      URL.revokeObjectURL(frameUrlRef.current)
      frameUrlRef.current = ''
    }
    setFrameUrl('')
  }, [])

  const replaceFrame = useCallback((url) => {
    const old = frameUrlRef.current
    frameUrlRef.current = url
    setFrameUrl(url)
    if (old && old !== url) {
      try { URL.revokeObjectURL(old) } catch { /* ignore */ }
    }
  }, [])

  // Keep the stage synced with host-side settings, annotations and whale speech.
  useEffect(() => {
    let stopped = false
    let timer
    async function poll() {
      try {
        const response = await fetch('/api/skydive/state', { cache: 'no-store' })
        const data = await safeJson(response)
        if (stopped) return
        if (!response.ok || !data.ok) throw new Error(data.message || `HTTP ${response.status}`)
        setHost(data)
        setHostError('')
      } catch (error) {
        if (!stopped) setHostError(String(error?.message || error))
      } finally {
        if (!stopped) timer = setTimeout(poll, expandedRef.current ? 900 : 1900)
      }
    }
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [])

  // Apply agent-authored skydive_say updates, without overriding listening.
  useEffect(() => {
    const w = host?.whale
    if (!w) return
    if (!w.updatedAt) {
      whaleHydratedRef.current = true
      return
    }
    if (!whaleHydratedRef.current) {
      // Ignore stale speech that existed before this HUD mounted; after a
      // reload it can belong to a cancelled task or another Session.
      whaleHydratedRef.current = true
      lastWhaleSeenRef.current = w.updatedAt
      return
    }
    if (w.updatedAt === lastWhaleSeenRef.current) return
    lastWhaleSeenRef.current = w.updatedAt
    if (!w.text) return
    if (w.mood === 'done') {
      doneByWhaleRef.current = true
      setTaskActiveState(false)
      say(w.text, 'done')
      return
    }
    if (w.mood === 'error') {
      doneByWhaleRef.current = true
      setTaskActiveState(false)
      say(w.text, 'error')
      return
    }
    if (w.mood === 'paused') {
      doneByWhaleRef.current = true
      setTaskActiveState(false)
      say(w.text, 'paused')
      return
    }
    if (w.mood === 'idle') {
      if (!runningRef.current) {
        setTaskActiveState(false)
        say(w.text, 'idle')
      }
      return
    }
    if (listeningRef.current) return
    if (w.mood === 'working' || w.mood === 'thinking') {
      // A stale "working" line from a previously cancelled task must not revive
      // the pilot state after a panel reload when the session is no longer running.
      if (!runningRef.current) return
      setTaskActiveState(true)
      say(w.text, 'working')
      return
    }
    setTaskActiveState(true)
    say(w.text)
  }, [host?.whale?.updatedAt, host?.whale?.mood, host?.whale?.text, say, setTaskActiveState])

  // Finish detection: once a Skydive turn has run and settles, celebrate.
  useEffect(() => {
    const was = prevRunningRef.current
    prevRunningRef.current = running
    if (running) {
      if (skydiveActiveRef.current && !listeningRef.current && ['starting', 'idle', 'paused'].includes(phaseRef.current)) {
        setPhase('working')
        if (phaseRef.current === 'idle') say('领航开始，鲸鱼娘开工啦～', 'working')
      }
      return
    }
    if (was && skydiveActiveRef.current) {
      if (!doneByWhaleRef.current && !listeningRef.current && ['working', 'starting'].includes(phaseRef.current)) {
        setTaskActiveState(false)
        say('办妥啦，船长！还要鲸鱼娘做点什么？', 'done')
      }
    }
  }, [running, say, setTaskActiveState])

  // Gently rotate working lines only until the agent sends its own update.
  useEffect(() => {
    if (phase !== 'working' || listening) return undefined
    const timer = setInterval(() => {
      if (phaseRef.current !== 'working') return
      if (lastWhaleSeenRef.current >= sentAtRef.current || sentAtRef.current === 0) return
      workCycleRef.current = (workCycleRef.current + 1) % WORK_LINES.length
      setBubble(WORK_LINES[workCycleRef.current])
      setBubblePop(n => n + 1)
    }, 6000)
    return () => clearInterval(timer)
  }, [phase, listening])

  // Live preview: only while expanded and allowed, at the configured cadence.
  useEffect(() => {
    if (!expanded || !captureEnabled) {
      if (frameAbortRef.current) {
        try { frameAbortRef.current.abort() } catch { /* ignore */ }
        frameAbortRef.current = null
      }
      if (!captureEnabled) clearFrame()
      return undefined
    }
    let stopped = false
    let timer
    const interval = clamp(Number(host?.settings?.frameIntervalMs) || 900, 500, 5000)
    async function tick() {
      if (stopped) return
      if (document.hidden) {
        timer = setTimeout(tick, Math.max(900, interval))
        return
      }
      const controller = new AbortController()
      frameAbortRef.current = controller
      try {
        const response = await fetch(`/api/skydive/frame?t=${Date.now()}`, {
          cache: 'no-store', signal: controller.signal,
        })
        if (stopped) return
        if (!response.ok) {
          let message = '鲸鱼娘暂时看不到屏幕。'
          try {
            const data = await response.json()
            if (data?.message) message = data.message
          } catch { /* use default */ }
          clearFrame()
          setPreviewError(message)
          if (lastPreviewErrorRef.current !== message) {
            lastPreviewErrorRef.current = message
            if (!listeningRef.current && ['idle', 'done', 'error'].includes(phaseRef.current)) {
              setBubble('哎呀，鲸鱼娘看不到屏幕了…检查一下录屏权限？')
              setBubblePop(n => n + 1)
            }
          }
        } else {
          const blob = await response.blob()
          if (stopped) return
          const width = Number(response.headers.get('x-skydive-width')) || 1920
          const height = Number(response.headers.get('x-skydive-height')) || 1080
          const recovered = Boolean(lastPreviewErrorRef.current)
          replaceFrame(URL.createObjectURL(blob))
          setFrameMeta({ width, height })
          setPreviewError('')
          lastPreviewErrorRef.current = ''
          if (recovered && !listeningRef.current && phaseRef.current === 'idle') {
            setBubble('画面回来啦，鲸鱼娘又能看见屏幕了～')
            setBubblePop(n => n + 1)
          }
        }
      } catch (error) {
        if (!stopped && error?.name !== 'AbortError') {
          setPreviewError('实时预览连接中断，鲸鱼娘正在重试…')
        }
      } finally {
        if (!stopped) timer = setTimeout(tick, interval)
      }
    }
    tick()
    return () => {
      stopped = true
      clearTimeout(timer)
      if (frameAbortRef.current) {
        try { frameAbortRef.current.abort() } catch { /* ignore */ }
        frameAbortRef.current = null
      }
    }
  }, [expanded, captureEnabled, host?.settings?.frameIntervalMs, frameRetry, clearFrame, replaceFrame])

  useEffect(() => {
    return () => {
      clearFrame()
      voiceCancelledRef.current = true
      try { voiceAbortRef.current?.abort?.() } catch { /* ignore */ }
      try { continuousAbortRef.current?.abort?.() } catch { /* ignore */ }
      const continuousSession = continuousSessionRef.current
      continuousSessionRef.current = null
      continuousRef.current = false
      try { void continuousSession?.stop?.() } catch { /* ignore */ }
      const active = recRef.current
      recRef.current = null
      try { active?.cancel?.() } catch { /* ignore */ }
    }
  }, [clearFrame])

  useEffect(() => {
    writeStorage('dsh.skydive.expanded', expanded)
    if (expanded) {
      const timer = setTimeout(() => {
        try { textareaRef.current?.focus({ preventScroll: true }) } catch { /* ignore */ }
      }, 80)
      return () => clearTimeout(timer)
    }
    return undefined
  }, [expanded])

  useEffect(() => {
    if (showSettings && host) setSettingsDraft({ ...DEFAULT_SETTINGS, ...host.settings })
  }, [showSettings])

  useEffect(() => {
    setVoiceSupported(Boolean(props.voice?.available))
  }, [props.voice])

  useEffect(() => {
    function onResize() {
      if (!positionRef.current || !cardRef.current) return
      const rect = cardRef.current.getBoundingClientRect()
      const next = {
        x: clamp(positionRef.current.x, 6, Math.max(6, window.innerWidth - rect.width - 6)),
        y: clamp(positionRef.current.y, 6, Math.max(6, window.innerHeight - Math.min(rect.height, window.innerHeight - 12) - 6)),
      }
      if (next.x !== positionRef.current.x || next.y !== positionRef.current.y) {
        positionRef.current = next
        setPosition(next)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [expanded])

  const stopTask = useCallback(async (takeover = false) => {
    const wasActive = Boolean(skydiveActiveRef.current || phaseRef.current === 'working' || phaseRef.current === 'starting')
    setTaskActiveState(false)
    doneByWhaleRef.current = true
    setPhase(takeover ? 'paused' : 'idle')
    say(takeover ? '船长接管啦～鲸鱼娘先停手，需要我再叫我。' : '已停舵，船长！')
    if (!wasActive) return
    const result = await propsRef.current.cancel()
    if (!result?.ok) say(`停舵信号没送达：${result?.message || '未知错误'}`, 'error')
  }, [say, setTaskActiveState])
  stopRef.current = stopTask

  const sendCommand = useCallback(async (raw, options = {}) => {
    const text = String(raw ?? draftRef.current).trim()
    if (!text) return false
    if (sendingRef.current) {
      if (!options.fromContinuous) return false
      const started = Date.now()
      while (sendingRef.current && Date.now() - started < 8000) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      if (sendingRef.current) return false
    }
    if (!hostRef.current) {
      say(hostError || '鲸鱼娘还在系安全带，等插件后端就绪再告诉我一次～')
      return false
    }
    sendingRef.current = true
    setSending(true)
    const steering = Boolean(runningRef.current)
    const prompt = buildSkydivePrompt(text, hostRef.current.settings, { running: steering })
    const result = await propsRef.current.prompt(prompt, steering ? 'steer' : 'queue')
    sendingRef.current = false
    setSending(false)
    if (!result?.ok) {
      doneByWhaleRef.current = true
      say(`指令没送到：${result?.message || '会话没有接受'}`, 'error')
      return false
    }
    sentAtRef.current = Date.now()
    lastWhaleSeenRef.current = hostRef.current?.whale?.updatedAt || 0
    doneByWhaleRef.current = false
    setTaskActiveState(true)
    if (options.keepDraft !== true) {
      setDraft('')
      if (textareaRef.current) textareaRef.current.style.height = '37px'
    }
    const reply = options.fromContinuous && continuousRef.current
      ? (steering ? '收到转舵！鲸鱼娘继续听着下一句～' : '收到啦！鲸鱼娘继续听着下一句～')
      : (steering ? '收到转舵！鲸鱼娘马上调整航向～' : '好嘞船长！鲸鱼娘这就去办～')
    say(reply, 'working')
    return true
  }, [hostError, say, setTaskActiveState])
  sendRef.current = sendCommand

  const toggleExpanded = useCallback(() => {
    setExpanded(v => !v)
  }, [])

  // Keyboard: in-app Ctrl+Space toggles; double Esc while expanded means stop/takeover.
  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === 'Escape') {
        const target = event.target
        const typing = target instanceof HTMLElement && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)
        if (!expandedRef.current) {
          lastEscRef.current = 0
          return
        }
        const now = Date.now()
        if (now - lastEscRef.current <= 1000) {
          lastEscRef.current = 0
          event.preventDefault()
          if (typing) target.blur()
          if (skydiveActiveRef.current || ['working', 'starting'].includes(phaseRef.current)) {
            void stopRef.current?.(true)
          }
        } else {
          lastEscRef.current = now
          if (typing) {
            event.preventDefault()
            target.blur()
          }
        }
        return
      }
      const ctrlSpace = event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
      const shiftedSpace = event.shiftKey && !event.altKey && (event.metaKey || event.ctrlKey)
      if (event.code === 'Space' && (ctrlSpace || shiftedSpace)) {
        event.preventDefault()
        if (!event.repeat) setExpanded(v => !v)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const onHeaderPointerDown = useCallback((event) => {
    if (event.button !== 0 || event.target.closest('button,a,input,textarea,select')) return
    const rect = cardRef.current?.getBoundingClientRect()
    if (!rect) return
    dragRef.current = {
      pointerId: event.pointerId,
      dx: event.clientX - rect.left,
      dy: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    }
    setDragging(true)
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
  }, [])

  const onHeaderPointerMove = useCallback((event) => {
    const drag = dragRef.current
    if (!drag) return
    const next = {
      x: Math.round(clamp(event.clientX - drag.dx, 6, Math.max(6, window.innerWidth - drag.width - 6))),
      y: Math.round(clamp(event.clientY - drag.dy, 6, Math.max(6, window.innerHeight - Math.min(drag.height, window.innerHeight - 12) - 6))),
    }
    positionRef.current = next
    setPosition(next)
  }, [])

  const onHeaderPointerUp = useCallback((event) => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
    if (positionRef.current) writeStorage('dsh.skydive.position', positionRef.current)
  }, [])

  const updateConfig = useCallback(async (patch, toastText) => {
    try {
      const response = await fetch('/api/skydive/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) throw new Error(data.message || `HTTP ${response.status}`)
      setHost(data)
      setHostError('')
      if (toastText) {
        const keep = ['working', 'starting', 'listening'].includes(phaseRef.current)
        say(toastText, keep ? undefined : 'idle')
      }
      return true
    } catch (error) {
      say(`设置没存上：${String(error?.message || error)}`, 'error')
      return false
    }
  }, [say])

  const clearAnnotations = useCallback(async () => {
    try {
      const response = await fetch('/api/skydive/clear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ annotationsOnly: true }),
      })
      const data = await safeJson(response)
      if (response.ok && data.ok) {
        setHost(data)
        const keep = ['working', 'starting', 'listening'].includes(phaseRef.current)
        say('擦干净啦，船长～', keep ? undefined : phaseRef.current === 'done' ? 'done' : 'idle')
      }
    } catch { /* ignore */ }
  }, [say])

  const finishVoice = useCallback(async () => {
    const active = recRef.current
    if (!active) return
    recRef.current = null
    active.clearTimer()
    setListening(false)
    setVoiceTranscribing(true)
    voiceTranscribingRef.current = true
    voiceCancelledRef.current = false
    say('好，让鲸鱼娘把船长的话写下来～')
    const abort = new AbortController()
    voiceAbortRef.current = abort
    try {
      const bytes = await active.stop()
      if (voiceCancelledRef.current) return
      if (bytes.byteLength > active.maxAudioBytes) {
        say('这一段太长了，船长说短一点，鲸鱼娘再听～', 'idle')
        return
      }
      const result = await propsRef.current.voice.transcribe({
        audioBase64: bytesToBase64(bytes),
        providerId: active.selection.providerId,
        language: active.languageHint,
      }, abort.signal)
      if (voiceCancelledRef.current) return
      if (!result?.ok) {
        say(`语音识别没成功：${describeVoiceError(result?.error)}`, 'idle')
        return
      }
      const text = String(result.value?.text || '').trim()
      if (!text) {
        say('没听清船长说了什么，再点麦克风说一次？', 'idle')
        return
      }
      const base = draftRef.current.replace(/\s+$/, '')
      const composed = base ? `${base} ${text}` : text
      if (hostRef.current?.settings?.voiceAutoSend === true) {
        setDraft('')
        sendRef.current?.(composed)
      } else {
        setDraft(composed)
        say('听到啦，已经写进输入框，船长看看对不对～', 'idle')
        setTimeout(() => {
          try { textareaRef.current?.focus({ preventScroll: true }) } catch { /* ignore */ }
        }, 60)
      }
    } catch (error) {
      if (!voiceCancelledRef.current) say(`语音识别没成功：${describeVoiceError(error)}`, 'idle')
    } finally {
      if (voiceAbortRef.current === abort) voiceAbortRef.current = null
      voiceTranscribingRef.current = false
      setVoiceTranscribing(false)
      voiceCancelledRef.current = false
      if (phaseRef.current === 'listening') setPhase('idle')
    }
  }, [say])
  voiceFinishRef.current = finishVoice

  const startVoice = useCallback(async () => {
    if (continuousRef.current) {
      await continuousStopRef.current?.('user')
      return
    }
    if (recRef.current) {
      await voiceFinishRef.current?.()
      return
    }
    if (voiceTranscribingRef.current) {
      say('上一句还在识别，船长稍等一下～', 'idle')
      return
    }
    if (voiceStartingRef.current) {
      say('鲸鱼娘还在等麦克风权限，船长先点“允许”～', 'idle')
      return
    }
    const voice = propsRef.current.voice
    if (!voice?.available) {
      setVoiceSupported(false)
      say('DSH 的官方语音输入还没启用。请到「插件」里打开「语音输入」，再点麦克风～', 'idle')
      return
    }
    voiceStartingRef.current = true
    voiceCancelledRef.current = false
    let active = null
    try {
      const catalogResult = await voice.catalog()
      if (voiceCancelledRef.current) return
      if (!catalogResult?.ok) {
        say(`语音输入还没就绪：${describeVoiceError(catalogResult?.error)}`, 'idle')
        return
      }
      const info = inspectVoiceCatalog(catalogResult.value)
      if (!info.ok) {
        say(info.message, 'idle')
        return
      }
      const languageHint = voiceLanguageHint(hostRef.current?.settings?.voiceLang || 'zh-CN', info.provider.languages)
      setListening(true)
      setPhase('listening')
      say('鲸鱼娘在听，船长请说，说完再点一下麦克风～')
      active = new MicrophoneCapture({
        maxDurationSeconds: info.maxDurationSeconds,
        onInterrupt() {
          if (recRef.current !== active) return
          recRef.current = null
          active.clearTimer()
          active.cancel()
          setListening(false)
          if (phaseRef.current === 'listening') setPhase('idle')
          say('麦克风中断了，船长再点一次试试～', 'idle')
        },
      })
      active.selection = info.selection
      active.languageHint = languageHint
      active.maxAudioBytes = info.maxAudioBytes
      await active.start()
      if (voiceCancelledRef.current) {
        active.cancel()
        return
      }
      recRef.current = active
      active.timer = setTimeout(() => {
        if (recRef.current === active) void voiceFinishRef.current?.()
      }, info.maxDurationSeconds * 1000)
    } catch (error) {
      recRef.current = null
      try { active?.cancel?.() } catch { /* ignore */ }
      setListening(false)
      if (phaseRef.current === 'listening') setPhase('idle')
      say(mapMicrophoneError(error), 'idle')
    } finally {
      voiceStartingRef.current = false
    }
  }, [say])
  startVoiceRef.current = startVoice

  const pumpContinuous = useCallback(async () => {
    if (continuousBusyRef.current) return
    continuousBusyRef.current = true
    try {
      while (continuousQueueRef.current.length > 0) {
        if (!continuousRef.current) break
        const job = continuousQueueRef.current.shift()
        const abort = new AbortController()
        continuousAbortRef.current = abort
        let result
        try {
          result = await propsRef.current.voice.transcribe({
            audioBase64: bytesToBase64(job.wav),
            providerId: job.providerId,
            language: job.languageHint,
          }, abort.signal)
        } catch (error) {
          if (!continuousRef.current || abort.signal.aborted) break
          say(`语音识别没成功：${describeVoiceError(error)}`, 'working')
          continue
        } finally {
          if (continuousAbortRef.current === abort) continuousAbortRef.current = null
        }
        if (!continuousRef.current || abort.signal.aborted) break
        if (!result?.ok) {
          say(`语音识别没成功：${describeVoiceError(result?.error)}`, 'working')
          continue
        }
        const text = String(result.value?.text || '').trim()
        if (!text) continue
        const preview = text.length > 26 ? `${text.slice(0, 26)}…` : text
        say(`听到“${preview}”，鲸鱼娘马上跟上～`, 'working')
        await sendRef.current?.(text, { keepDraft: true, fromContinuous: true })
      }
    } finally {
      continuousBusyRef.current = false
      continuousAbortRef.current = null
    }
  }, [say])
  continuousPumpRef.current = pumpContinuous

  const startContinuous = useCallback(async () => {
    if (continuousRef.current) return
    if (voiceStartingRef.current) {
      say('鲸鱼娘还在准备麦克风，船长稍等一下～', 'idle')
      return
    }
    if (recRef.current || voiceTranscribingRef.current) {
      say('先把这一次说话结束，再开持续跟航～', 'idle')
      return
    }
    const voice = propsRef.current.voice
    if (!voice?.available) {
      setVoiceSupported(false)
      say('DSH 的官方语音输入还没启用。请到「插件」里打开「语音输入」，再开持续跟航～', 'idle')
      return
    }
    voiceStartingRef.current = true
    let session = null
    try {
      const catalogResult = await voice.catalog()
      if (!catalogResult?.ok) {
        say(`语音输入还没就绪：${describeVoiceError(catalogResult?.error)}`, 'idle')
        return
      }
      const info = inspectVoiceCatalog(catalogResult.value)
      if (!info.ok) {
        say(info.message, 'idle')
        return
      }
      const languageHint = voiceLanguageHint(hostRef.current?.settings?.voiceLang || 'zh-CN', info.provider.languages)
      continuousQueueRef.current = []
      session = new ContinuousVoiceSession({
        maxDurationSeconds: info.maxDurationSeconds,
        onUtterance(utterance) {
          if (!continuousRef.current || continuousSessionRef.current !== session) return
          const wav = encodeWave(utterance.samples)
          if (wav.byteLength > info.maxAudioBytes) {
            say('刚那句太长了，船长说短一点～', 'working')
            return
          }
          const queue = continuousQueueRef.current
          if (queue.length >= 3) queue.shift()
          queue.push({ wav, providerId: info.selection.providerId, languageHint })
          void continuousPumpRef.current?.()
        },
        onInterrupt() {
          if (continuousSessionRef.current === session) void continuousStopRef.current?.('interrupted')
        },
      })
      continuousRef.current = true
      continuousSessionRef.current = session
      setContinuous(true)
      setPhase('listening')
      say('持续跟航已开启！船长随时说，说完一句鲸鱼娘自动跟上；再按 ⌃⌥Space 或点“停止跟航”结束～', 'listening')
      await session.start()
      if (continuousSessionRef.current !== session) {
        await session.stop()
        return
      }
    } catch (error) {
      if (continuousSessionRef.current === session) continuousSessionRef.current = null
      continuousRef.current = false
      setContinuous(false)
      if (session) { try { await session.stop() } catch { /* ignore */ } }
      if (phaseRef.current === 'listening') setPhase('idle')
      say(mapMicrophoneError(error), 'idle')
    } finally {
      voiceStartingRef.current = false
    }
  }, [say])

  const stopContinuous = useCallback(async (reason = 'user') => {
    const wasActive = Boolean(continuousRef.current || continuousSessionRef.current)
    if (!wasActive) return
    continuousRef.current = false
    const session = continuousSessionRef.current
    continuousSessionRef.current = null
    setContinuous(false)
    continuousQueueRef.current = []
    try { continuousAbortRef.current?.abort?.() } catch { /* ignore */ }
    continuousAbortRef.current = null
    try { await session?.stop?.() } catch { /* ignore */ }
    if (reason === 'session-switched') return
    if (reason === 'interrupted') {
      say('麦克风中断了，持续跟航已停止；再按 ⌃⌥Space 可重新开启～', 'idle')
    } else {
      say('持续跟航已停止，鲸鱼娘恢复待命～想继续就再按 ⌃⌥Space。', skydiveActiveRef.current ? undefined : 'idle')
    }
    if (!skydiveActiveRef.current && ['listening', 'paused'].includes(phaseRef.current)) setPhase('idle')
  }, [say])
  continuousStopRef.current = stopContinuous

  const toggleContinuous = useCallback(async () => {
    if (continuousRef.current) await stopContinuous('user')
    else await startContinuous()
  }, [startContinuous, stopContinuous])
  continuousToggleRef.current = toggleContinuous

  const toggleSingle = useCallback(async () => {
    if (continuousRef.current) {
      say('正在持续跟航，直接说一句就会自动跟上；要结束请按 ⌃⌥Space～', 'listening')
      return
    }
    if (recRef.current) {
      await voiceFinishRef.current?.()
      return
    }
    if (voiceTranscribingRef.current) {
      say('上一句还在识别，船长稍等一下～', 'idle')
      return
    }
    await startVoiceRef.current?.()
  }, [say])
  singleToggleRef.current = toggleSingle

  // System-wide hotkeys are delivered by the native helper over SSE, with a
  // slow polling fallback. EventSource stays responsive when DSH is unfocused
  // or minimized, where renderer timers may be throttled.
  useEffect(() => {
    let source = null
    let lastRevision = null
    const applySnapshot = (data, processEvents) => {
      if (!data || typeof data !== 'object') return
      setHotkeyInfo({
        ready: Boolean(data.ready),
        message: String(data.message || ''),
        shortcuts: data.shortcuts || {},
      })
      const revision = Number(data.revision)
      if (!Number.isFinite(revision) || revision < 0) return
      if (!processEvents || lastRevision === null || revision < lastRevision) {
        lastRevision = revision
        return
      }
      if (revision === lastRevision) return
      const events = Array.isArray(data.events) ? data.events : []
      const delta = Math.min(revision - lastRevision, events.length)
      const fresh = delta > 0 ? events.slice(-delta) : []
      lastRevision = revision
      for (const type of fresh) {
        if (type === 'continuous') void continuousToggleRef.current?.()
        else if (type === 'single') void singleToggleRef.current?.()
      }
    }
    const onEvent = (event) => {
      let data
      try { data = JSON.parse(event.data) } catch { return }
      if (!data || !data.type) return
      const revision = Number(data.revision)
      if (!Number.isFinite(revision)) return
      if (lastRevision === null) { lastRevision = revision; return }
      if (revision <= lastRevision) return
      lastRevision = revision
      if (data.type === 'continuous') void continuousToggleRef.current?.()
      else if (data.type === 'single') void singleToggleRef.current?.()
    }
    async function pollHotkey() {
      try {
        const response = await fetch('/api/skydive/hotkey', { cache: 'no-store' })
        const data = await safeJson(response)
        if (response.ok && data.ok) applySnapshot(data, true)
      } catch { /* host route unavailable before plugin reload */ }
    }
    try {
      if (typeof EventSource !== 'undefined') {
        source = new EventSource('/api/skydive/hotkey/events')
        source.addEventListener('hello', (event) => {
          let data
          try { data = JSON.parse(event.data) } catch { return }
          if (data && data.ok === false) return
          if (data && Object.prototype.hasOwnProperty.call(data, 'events')) applySnapshot(data, false)
        })
        source.addEventListener('hotkey', onEvent)
      }
    } catch { source = null }
    const pollTimer = setInterval(pollHotkey, 1500)
    void pollHotkey()
    return () => {
      clearInterval(pollTimer)
      try { source?.close() } catch { /* ignore */ }
    }
  }, [])

  const onComposerKeyDown = useCallback((event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
      event.preventDefault()
      void sendRef.current?.()
    }
  }, [])

  const onComposerInput = useCallback((event) => {
    setDraft(event.target.value)
    const el = event.target
    el.style.height = '37px'
    el.style.height = `${Math.min(104, Math.max(37, el.scrollHeight))}px`
  }, [])

  const onPreviewPointerDown = useCallback((event) => {
    if (event.target.closest?.('button')) return
    if (skydiveActiveRef.current || ['working', 'starting'].includes(phaseRef.current)) {
      event.preventDefault()
      void stopRef.current?.(true)
    }
  }, [])

  const savePreferences = useCallback(async () => {
    const ok = await updateConfig({
      customInstructions: settingsDraft.customInstructions,
      mouseSpeed: settingsDraft.mouseSpeed,
      frameIntervalMs: Number(settingsDraft.frameIntervalMs),
      voiceLang: settingsDraft.voiceLang,
      voiceAutoSend: Boolean(settingsDraft.voiceAutoSend),
    }, '记住啦，船长！以后就按这个习惯来～')
    if (ok) setShowSettings(false)
  }, [settingsDraft, updateConfig])

  const style = position
    ? { left: `${position.x}px`, top: `${position.y}px` }
    : { left: '50%', top: '12px', transform: 'translateX(-50%)' }

  const statusText = continuous && !listening ? '持续跟航中' : listening ? MOOD_STATUS.listening : (MOOD_STATUS[mood] || MOOD_STATUS.idle)
  const activeStatus = active || listening || continuous
  const annotations = host?.annotations || []
  const previewAspect = `${frameMeta.width} / ${frameMeta.height}`
  const title = host ? `船长指令请说给我听 · 当前会话${currentId ? '' : '未选择'}` : '正在连接鲸鱼娘领航后端…'

  const pillLine = continuous
    ? (active ? bubble : '持续跟航中 · 说一句就自动跟上')
    : active
      ? bubble
      : mood === 'done'
        ? '办妥啦，点我看看成果～'
        : mood === 'error'
          ? '刚刚卡住了，点我看看怎么回事'
          : '鲸鱼娘随叫随到，点我开合～'

  const previewBody = !host
    ? h('div', { className: 'sd-placeholder' },
      h('div', { className: 'sd-ph-orb' }, h(Icon, { name: 'spinner', size: 22 })),
      h('strong', null, '鲸鱼娘正在系安全带…'),
      h('span', null, hostError ? `插件后端连接失败：${hostError}` : '正在连接本机 Skydive 后端'),
    )
    : !captureEnabled
      ? h('div', { className: 'sd-placeholder is-disabled' },
        h('div', { className: 'sd-ph-orb' }, h(Icon, { name: 'eyeOff', size: 21 })),
        h('strong', null, '看屏已关，鲸鱼娘闭着眼待命'),
        h('span', null, '点底部“看屏”开关，才会开始抓取本机主屏幕；关闭期间不会读取或保存任何画面。'),
      )
      : previewError
        ? h('div', { className: 'sd-placeholder is-error' },
          h('div', { className: 'sd-ph-orb' }, h(Icon, { name: 'eyeOff', size: 21 })),
          h('strong', null, '鲸鱼娘暂时看不到屏幕'),
          h('span', null, previewError),
          h('button', { type: 'button', onClick: () => { setPreviewError(''); setFrameRetry(n => n + 1) } }, '再试一次'),
        )
        : frameUrl
          ? h(React.Fragment, null,
            h('img', { src: frameUrl, alt: '鲸鱼娘看到的实时屏幕预览', draggable: false }),
            h(AnnotationLayer, { annotations, width: frameMeta.width, height: frameMeta.height }),
          )
          : h('div', { className: 'sd-placeholder' },
            h('div', { className: 'sd-ph-orb' }, h(Icon, { name: 'spinner', size: 22 })),
            h('strong', null, '鲸鱼娘睁开眼看看屏幕…'),
            h('span', null, '第一帧正在从本机屏幕传来'),
          )

  const overlay = h('div', {
    className: cx('sd-layer', dragging && 'is-dragging'),
    style,
    'data-dsh-skydive-root': 'true',
  },
  h('style', { id: 'dsh-skydive-whale-style' }, STYLES),
  expanded
    ? h('section', {
      ref: cardRef,
      className: cx('sd-card', `sd-phase-${mood}`, active && 'is-working'),
      'aria-label': 'Skydive 鲸鱼娘领航',
      'data-dsh-skydive': 'expanded',
      'data-testid': 'skydive-card',
    },
    h('header', {
      className: 'sd-head',
      onPointerDown: onHeaderPointerDown,
      onPointerMove: onHeaderPointerMove,
      onPointerUp: onHeaderPointerUp,
      onPointerCancel: onHeaderPointerUp,
      title: '按住这里拖动鲸鱼娘的小船',
    },
    h('div', { className: 'sd-brand' },
      h('div', { className: 'sd-brand-mark' }, h(WhaleMark)),
      h('div', { className: 'sd-brand-text' },
        h('div', { className: 'sd-brand-title' }, 'Skydive', h('small', null, 'Whale Pilot')),
        h('div', { className: 'sd-brand-sub', title }, '鲸鱼娘领航 · 你说，我来动手'),
      ),
    ),
    h('div', { className: 'sd-head-actions' },
      h('span', { className: 'sd-status' }, h('span', { className: 'sd-status-dot' }), statusText),
      h('button', {
        type: 'button', className: cx('sd-icon-btn', showSettings && 'is-active'),
        'data-testid': 'skydive-settings-toggle',
        'aria-label': '鲸鱼娘领航偏好设置', title: '偏好设置',
        onClick: () => setShowSettings(v => !v),
        onPointerDown: e => e.stopPropagation(),
      }, h(Icon, { name: 'settings', size: 17 })),
      h('button', {
        type: 'button', className: 'sd-icon-btn',
        'data-testid': 'skydive-collapse',
        'aria-label': '收起鲸鱼娘领航', title: '收起（Ctrl+Space 再打开）',
        onClick: () => setExpanded(false),
        onPointerDown: e => e.stopPropagation(),
      }, h(Icon, { name: 'chevronUp', size: 18 })),
    ),
    ),
    h('div', { className: 'sd-stage' },
      h('aside', { className: 'sd-side' },
        h(WhaleAvatar, { mood, variant: 'hero' }),
        h('div', { className: cx('sd-bubble', bubblePop > 0 && 'is-pop'), key: bubblePop, role: 'status', 'aria-live': 'polite' }, bubble),
        (listening || voiceTranscribing || continuous)
          ? h('div', { className: 'sd-listening-line', 'aria-live': 'polite' },
            h('i'), h('i'), h('i'), h('i'),
            h('span', null, voiceTranscribing ? '鲸鱼娘正在识别…' : continuous ? '持续跟航中 · 请说，船长' : '请说，船长'),
          )
          : null,
      ),
      h('div', { className: 'sd-preview-wrap' },
        h('div', {
          className: cx('sd-preview', listening && 'is-listening'),
          style: { aspectRatio: previewAspect },
          'data-testid': 'skydive-preview',
          onPointerDown: onPreviewPointerDown,
          title: active ? '点一下预览即接管并停止鲸鱼娘' : '鲸鱼娘实时看到的屏幕',
        },
        previewBody,
        frameUrl
          ? h('div', { className: 'sd-preview-label' },
            h('span', { className: 'sd-live-dot' }),
            '看屏中',
            h('em', null, '本机内存中转'),
          )
          : null,
        active ? h('div', { className: 'sd-scanline', 'aria-hidden': true }) : null,
        ),
        h('div', { className: 'sd-preview-foot' },
          h('span', null, active ? '点预览可接管 · Esc×2 停舵' : '轻声说一句，鲸鱼娘就动手'),
          annotations.length > 0
            ? h('span', { className: 'sd-foot-annotations' }, `鲸鱼娘标了 ${annotations.length} 处`)
            : h('span', null, '画面只在本机内存中转，不落盘'),
        ),
      ),
    ),
    showSettings
      ? h('div', { className: 'sd-settings', 'aria-label': '领航偏好设置', 'data-testid': 'skydive-settings' },
        h('div', { className: 'sd-settings-title' }, '领航偏好', h('span')),
        h('label', { className: 'sd-field-label' },
          '船长自定义规则（每次发令都会一起交给鲸鱼娘）',
          h('textarea', {
            value: settingsDraft.customInstructions,
            maxLength: 600,
            rows: 2,
            placeholder: '例如：优先用 Apple Mail；点任何东西前先告诉我；不要动我的浏览器标签页…',
            onChange: e => setSettingsDraft(v => ({ ...v, customInstructions: e.target.value })),
          }),
        ),
        h('div', { className: 'sd-settings-grid' },
          h('label', { className: 'sd-field-label' }, '鼠标速度',
            h('select', {
              value: settingsDraft.mouseSpeed,
              onChange: e => setSettingsDraft(v => ({ ...v, mouseSpeed: e.target.value })),
            },
            h('option', { value: 'slow' }, '慢 · 好跟'),
            h('option', { value: 'normal' }, '标准'),
            h('option', { value: 'fast' }, '快'),
            ),
          ),
          h('label', { className: 'sd-field-label' }, '看屏刷新',
            h('select', {
              value: settingsDraft.frameIntervalMs,
              onChange: e => setSettingsDraft(v => ({ ...v, frameIntervalMs: Number(e.target.value) })),
            },
            h('option', { value: 600 }, '0.6 秒 · 灵敏'),
            h('option', { value: 900 }, '0.9 秒 · 标准'),
            h('option', { value: 1500 }, '1.5 秒 · 省电'),
            h('option', { value: 2500 }, '2.5 秒 · 更省'),
            ),
          ),
          h('label', { className: 'sd-field-label' }, '语音语言',
            h('select', {
              value: settingsDraft.voiceLang,
              onChange: e => setSettingsDraft(v => ({ ...v, voiceLang: e.target.value })),
            },
            h('option', { value: 'zh-CN' }, '普通话'),
            h('option', { value: 'en-US' }, 'English (US)'),
            h('option', { value: 'ja-JP' }, '日本語'),
            ),
          ),
        ),
        h('label', { className: 'sd-check' },
          h('input', {
            type: 'checkbox',
            checked: Boolean(settingsDraft.voiceAutoSend),
            onChange: e => setSettingsDraft(v => ({ ...v, voiceAutoSend: e.target.checked })),
          }),
          '语音说完自动发令（关掉时，识别到的文字先放进输入框给你改）',
        ),
        h('div', { className: 'sd-settings-actions' },
          h('button', { type: 'button', className: 'sd-primary', 'data-testid': 'skydive-save-settings', onClick: savePreferences }, '保存偏好'),
          h('button', { type: 'button', onClick: () => setShowSettings(false) }, '收起'),
        ),
        h('p', { className: 'sd-settings-note' },
          '语音使用 DSH 官方「语音输入」服务（DeepSeek 云端或本地 SenseVoice）；先点主输入框旁的官方麦克风完成登录或模型准备即可。鼠标速度会写进鲸鱼娘的操作提示；实时预览在当前窗口尺寸下约 1 fps，仅本机内存中转。',
        ),
        h('p', { className: 'sd-settings-note', 'data-testid': 'skydive-hotkey-status' },
          hotkeyInfo?.message
            ? `全局快捷键：${hotkeyInfo.message}`
            : '全局快捷键：正在连接 ⌃⌥Space（持续跟航）/ ⌃⌥M（单次说话）…',
        ),
      )
      : null,
    h('div', { className: 'sd-composer', 'data-testid': 'skydive-composer' },
      h('button', {
        type: 'button',
        className: cx('sd-mic-btn', (listening || voiceTranscribing || continuous) && 'is-listening'),
        'data-testid': 'skydive-mic',
        'aria-label': continuous ? '停止持续跟航' : listening ? '说完了，开始识别' : voiceTranscribing ? '鲸鱼娘正在识别语音' : '语音告诉鲸鱼娘',
        title: continuous
          ? '持续跟航中：点一下结束（或按全局 ⌃⌥Space）'
          : voiceSupported
            ? (listening ? '点一下结束录音并识别' : voiceTranscribing ? '鲸鱼娘正在识别…' : '点一下用麦克风说话（DSH 语音识别）')
            : '请先在插件页启用 DSH 官方「语音输入」',
        onClick: () => void startVoice(),
      }, h(Icon, { name: (listening || voiceTranscribing || continuous) ? 'wave' : 'mic', size: 19 })),
      h('textarea', {
        ref: textareaRef,
        'data-testid': 'skydive-input',
        value: draft,
        rows: 1,
        maxLength: 4000,
        placeholder: active ? '补充一句，鲸鱼娘立刻转舵…（Enter 发送）' : '告诉鲸鱼娘要做什么…（Enter 发令，Shift+Enter 换行）',
        onChange: onComposerInput,
        onKeyDown: onComposerKeyDown,
        'aria-label': '给鲸鱼娘的指令',
      }),
      h('button', {
        type: 'button',
        className: 'sd-send-btn',
        'data-testid': 'skydive-send',
        disabled: !draft.trim() || sending || !host,
        title: running ? (active ? '作为 steer 立即转向' : '作为 steer 插话到当前运行中的会话') : '作为新一轮任务发给当前会话',
        onClick: () => void sendRef.current?.(),
      }, sending ? h(Icon, { name: 'spinner', size: 16 }) : (running ? (active ? '转舵' : '插话') : '发令')),
      active
        ? h('button', {
          type: 'button', className: 'sd-stop-btn', title: '停止鲸鱼娘当前任务（不关闭面板）',
          'data-testid': 'skydive-stop',
          'aria-label': '停止鲸鱼娘当前任务',
          onClick: () => void stopRef.current?.(false),
        }, h(Icon, { name: 'stop', size: 16 }))
        : null,
    ),
    h('div', { className: 'sd-toolbar' },
      h('button', {
        type: 'button',
        className: cx('sd-chip', captureEnabled ? 'is-on' : ''),
        'data-testid': 'skydive-capture-toggle',
        disabled: !host,
        title: captureEnabled ? '点一下让鲸鱼娘闭眼（停止抓屏）' : '点一下允许抓屏预览',
        onClick: () => void updateConfig({ captureEnabled: !captureEnabled }, captureEnabled ? '好，鲸鱼娘先把眼睛闭上～' : '睁眼啦，鲸鱼娘会好好看屏幕！'),
      }, h(Icon, { name: captureEnabled ? 'eye' : 'eyeOff', size: 13 }), captureEnabled ? '看屏中' : '看屏已关'),
      h('div', { className: 'sd-speed', title: '鼠标速度偏好（写入鲸鱼娘提示）' },
        h('span', { className: 'sd-speed-label' }, '鼠标'),
        ['slow', 'normal', 'fast'].map(value => h('button', {
          key: value, type: 'button',
          'data-testid': `skydive-speed-${value}`,
          className: host?.settings?.mouseSpeed === value ? 'is-active' : '',
          disabled: !host,
          onClick: () => void updateConfig({ mouseSpeed: value }, `鼠标速度调成“${SPEED_LABEL[value]}”啦～`),
        }, SPEED_LABEL[value])),
      ),
      h('button', {
        type: 'button',
        className: cx('sd-chip', 'sd-continuous-chip', continuous && 'is-on is-continuous'),
        'data-testid': 'skydive-continuous-toggle',
        disabled: !host,
        title: continuous
          ? '停止持续跟航（全局快捷键 ⌃⌥Space）'
          : '开启持续跟航：自动分段收音，每句自动发令/转舵（全局快捷键 ⌃⌥Space）',
        onClick: () => void toggleContinuous(),
      }, continuous ? '停止跟航' : '持续跟航'),
      h('button', {
        type: 'button', className: 'sd-chip is-danger', disabled: !active,
        'data-testid': 'skydive-takeover',
        title: '接管并暂停（也可以点预览，或连按两次 Esc）',
        onClick: () => void stopRef.current?.(true),
      }, '接管'),
      h('button', {
        type: 'button', className: 'sd-chip', disabled: annotations.length === 0,
        'data-testid': 'skydive-clear-annotations',
        title: '移除鲸鱼娘在预览上的标注',
        onClick: () => void clearAnnotations(),
      }, '清标注'),
      h('span', { className: 'sd-kbd' }, '⌃Space 开合 · ⌃⌥Space 持续跟航'),
    ),
    hostError ? h('div', { className: 'sd-errorbar' }, `鲸鱼娘领航后端未连接：${hostError}`) : null,
    )
    : h('button', {
      type: 'button',
      className: cx('sd-pill', `sd-phase-${mood}`, active && 'is-working', (listening || continuous) && 'is-listening', `is-${mood}`),
      onClick: toggleExpanded,
      'aria-label': '打开 Skydive 鲸鱼娘领航',
      title: '打开 Skydive · Ctrl+Space（或 Cmd+Shift+Space）',
      'data-dsh-skydive': 'pill',
      'data-testid': 'skydive-pill',
    },
    h('span', { className: 'sd-pill-avatar' }, h(WhaleAvatar, { mood, variant: 'pill' })),
    h('span', { className: 'sd-pill-copy' },
      h('span', { className: 'sd-pill-title' },
        h('span', { className: 'sd-pill-dot' }),
        '鲸鱼娘领航',
        h('em', null, 'Skydive'),
      ),
      h('span', { className: 'sd-pill-line' }, pillLine),
    ),
    ),
  )

  if (typeof document === 'undefined' || !document.body) return null
  return createPortal(overlay, document.body)
}

export default { apply, inject }
