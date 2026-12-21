import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { buildSkydivePrompt } from '../lib/prompt.js'
import {
  bytesToBase64, describeVoiceError, encodeWave, inspectVoiceCatalog,
  VOICE_MAX_SECONDS_DEFAULT, VOICE_SAMPLE_RATE, voiceLanguageHint,
} from '../lib/voice-audio.js'
import { VoiceSegmenter } from '../lib/voice-vad.js'
import { DEFAULT_HOTKEYS, formatHotkeyCombo, hotkeyFromKeyboardEvent } from '../lib/hotkey-keys.js'
import whaleNavigatorUrl from '../assets/whale-navigator.jpg'

const h = React.createElement

// Runs on the audio rendering thread when the webview supports AudioWorklet;
// ScriptProcessor remains the compatibility fallback. Frames are batched to
// 1024 samples so VAD timing matches the previous callback cadence.
const PCM_CAPTURE_WORKLET = `
class SkydivePcmCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunk = new Float32Array(1024)
    this.offset = 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel || channel.length === 0) return true
    let index = 0
    while (index < channel.length) {
      const count = Math.min(channel.length - index, this.chunk.length - this.offset)
      this.chunk.set(channel.subarray(index, index + count), this.offset)
      this.offset += count
      index += count
      if (this.offset === this.chunk.length) {
        const ready = this.chunk
        this.port.postMessage(ready, [ready.buffer])
        this.chunk = new Float32Array(1024)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('skydive-pcm-capture', SkydivePcmCapture)
`

export const inject = ['slots', 'uiSession', 'sessions']

const DEFAULT_SETTINGS = {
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
}
const CUA_STATIC_DEFAULT_KEY = 'dsh.skydive.cuaStaticDefaultApplied'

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
    this.audioPipeline = 'none'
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
      let node = null
      let pipeline = 'script-processor'
      const canUseWorklet = typeof AudioWorkletNode !== 'undefined'
        && context.audioWorklet
        && typeof context.audioWorklet.addModule === 'function'
        && typeof Blob !== 'undefined'
        && typeof URL !== 'undefined'
        && typeof URL.createObjectURL === 'function'
      if (canUseWorklet) {
        let moduleUrl = null
        try {
          moduleUrl = URL.createObjectURL(new Blob([PCM_CAPTURE_WORKLET], { type: 'application/javascript' }))
          await context.audioWorklet.addModule(moduleUrl)
          node = new AudioWorkletNode(context, 'skydive-pcm-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          })
          pipeline = 'audio-worklet'
        } catch {
          node = null
          pipeline = 'script-processor'
        } finally {
          if (moduleUrl) {
            try { URL.revokeObjectURL(moduleUrl) } catch { /* ignore */ }
          }
        }
      }
      if (!node) node = context.createScriptProcessor(1024, 1, 1)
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
      const handleFrame = (input) => {
        if (this.cancelled) return
        const frame16 = this.resample(input, context.sampleRate, 16000)
        const utterance = this.segmenter.push(frame16)
        if (utterance) this.onUtterance?.(utterance)
      }
      if (pipeline === 'audio-worklet') {
        node.port.onmessage = (event) => handleFrame(event.data)
        try { node.port.start?.() } catch { /* ignore */ }
      } else {
        node.onaudioprocess = (event) => handleFrame(event.inputBuffer.getChannelData(0))
      }
      this.audioPipeline = pipeline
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
    try { if (this.node?.port) this.node.port.onmessage = null } catch { /* ignore */ }
    try { this.node?.port?.close?.() } catch { /* ignore */ }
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

class ContinuousPcmCapture {
  constructor({ onChunk }) {
    this.onChunk = onChunk
    this.stream = null
    this.context = null
    this.source = null
    this.node = null
    this.gain = null
    this.stopped = false
    this.pending = new Float32Array(0)
    this.emitSamples = 1600 // 100ms @ 16kHz mono PCM16
  }

  resample(input, inputRate, targetRate = 16000) {
    if (!input || input.length === 0) return new Float32Array(0)
    if (inputRate === targetRate) return input
    const ratio = inputRate / targetRate
    const length = Math.max(1, Math.floor(input.length / ratio))
    const output = new Float32Array(length)
    for (let i = 0; i < length; i += 1) {
      const position = i * ratio
      const index = Math.floor(position)
      const next = Math.min(input.length - 1, index + 1)
      const fraction = position - index
      output[i] = input[index] * (1 - fraction) + input[next] * fraction
    }
    return output
  }

  pushFloat(frame) {
    if (this.stopped) return
    const merged = new Float32Array(this.pending.length + frame.length)
    merged.set(this.pending)
    merged.set(frame, this.pending.length)
    this.pending = merged
    while (this.pending.length >= this.emitSamples) {
      const slice = this.pending.slice(0, this.emitSamples)
      this.pending = this.pending.slice(this.emitSamples)
      const bytes = new Uint8Array(slice.length * 2)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < slice.length; i += 1) {
        const sample = clamp(slice[i], -1, 1)
        view.setInt16(i * 2, sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767), true)
      }
      try { this.onChunk?.(bytes) } catch { /* observer */ }
    }
  }

  async start() {
    const devices = navigator.mediaDevices
    if (!devices || typeof devices.getUserMedia !== 'function') throw new Error('当前环境不支持麦克风采集。')
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) throw new Error('当前 DSH 前端不支持实时音频采集。')
    this.stopped = false
    const stream = await devices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
    if (this.stopped) {
      for (const track of stream.getTracks()) { try { track.stop() } catch { /* ignore */ } }
      return
    }
    this.stream = stream
    let context
    try { context = new AC({ sampleRate: 16000 }) } catch { context = new AC() }
    this.context = context
    try {
      const source = context.createMediaStreamSource(stream)
      let node = null
      const canUseWorklet = typeof AudioWorkletNode !== 'undefined'
        && context.audioWorklet
        && typeof context.audioWorklet.addModule === 'function'
        && typeof Blob !== 'undefined'
        && typeof URL !== 'undefined'
        && typeof URL.createObjectURL === 'function'
      if (canUseWorklet) {
        let moduleUrl = null
        try {
          moduleUrl = URL.createObjectURL(new Blob([PCM_CAPTURE_WORKLET], { type: 'application/javascript' }))
          await context.audioWorklet.addModule(moduleUrl)
          node = new AudioWorkletNode(context, 'skydive-pcm-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          })
        } catch {
          node = null
        } finally {
          if (moduleUrl) { try { URL.revokeObjectURL(moduleUrl) } catch { /* ignore */ } }
        }
      }
      if (!node) node = context.createScriptProcessor(1024, 1, 1)
      const gain = context.createGain()
      gain.gain.value = 0
      source.connect(node)
      node.connect(gain)
      gain.connect(context.destination)
      this.source = source
      this.node = node
      this.gain = gain
      const handleFrame = (input) => {
        if (this.stopped) return
        this.pushFloat(this.resample(input, context.sampleRate, 16000))
      }
      if (typeof AudioWorkletNode !== 'undefined' && node instanceof AudioWorkletNode) {
        node.port.onmessage = event => handleFrame(event.data)
        try { node.port.start?.() } catch { /* ignore */ }
      } else {
        node.onaudioprocess = event => handleFrame(event.inputBuffer.getChannelData(0))
      }
      if (context.state === 'suspended') {
        try { await context.resume() } catch { /* ignore */ }
      }
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  async stop() {
    this.stopped = true
    try { if (this.node) this.node.onaudioprocess = null } catch { /* ignore */ }
    try { if (this.node?.port) this.node.port.onmessage = null } catch { /* ignore */ }
    try { this.node?.port?.close?.() } catch { /* ignore */ }
    try { this.source?.disconnect() } catch { /* ignore */ }
    try { this.node?.disconnect() } catch { /* ignore */ }
    try { this.gain?.disconnect() } catch { /* ignore */ }
    if (this.stream) {
      for (const track of this.stream.getTracks()) { try { track.stop() } catch { /* ignore */ } }
      this.stream = null
    }
    const context = this.context
    this.context = null
    if (context) {
      try { await context.close() } catch { /* ignore */ }
    }
    this.pending = new Float32Array(0)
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

  async function prompt(text, mode, displayText) {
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
          ...(typeof displayText === 'string' && displayText.trim() ? { displayText: displayText.trim().slice(0, 1000) } : {}),
        }),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) {
        return { ok: false, message: data.message || `发送失败（HTTP ${response.status}）` }
      }
      const quick = data.quick && typeof data.quick === 'object'
        ? { kind: String(data.quick.kind || ''), message: String(data.quick.message || '') }
        : null
      return { ok: true, value: { accepted: true, quick } }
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

  function openComputerUseSettings() {
    try {
      const navigation = typeof ctx.get === 'function' ? ctx.get('pluginNavigation') : undefined
      if (navigation && typeof navigation.openItem === 'function') {
        navigation.openItem('ui-cua')
        return true
      }
    } catch { /* optional navigation service */ }
    return false
  }

  function cuaAnimationForm() {
    try {
      const forms = typeof ctx.get === 'function' ? ctx.get('configForms') : ctx.configForms
      return forms?.get?.('ui-cua') ?? null
    } catch { return null }
  }

  function readCuaAnimationBlocked() {
    try {
      const value = cuaAnimationForm()?.getSnapshot?.()?.value
      return typeof value?.blockAnimations === 'boolean' ? value.blockAnimations : null
    } catch { return null }
  }

  async function setCuaAnimationBlocked(blocked) {
    try {
      const form = cuaAnimationForm()
      if (!form || typeof form.set !== 'function') {
        return { ok: false, message: '当前 DSH 未提供自动电脑操作偏好' }
      }
      await form.set('blockAnimations', Boolean(blocked))
      return { ok: true }
    } catch (error) {
      return { ok: false, message: String(error?.message || error) }
    }
  }

  function subscribeCuaAnimation(listener) {
    try {
      const form = cuaAnimationForm()
      if (!form || typeof form.subscribe !== 'function' || typeof listener !== 'function') return () => {}
      const off = form.subscribe(() => listener())
      return typeof off === 'function' ? off : () => {}
    } catch { return () => {} }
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
    openComputerUseSettings,
    readCuaAnimationBlocked,
    setCuaAnimationBlocked,
    subscribeCuaAnimation,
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
  if (name === 'history') {
    return h('svg', common,
      h('path', { d: 'M4 12a8 8 0 1 0 2.4-5.7M4 4.2V8h3.8' }),
      h('path', { d: 'M12 7.6V12l3 1.9' }),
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

function formatHistoryTime(timestamp) {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = value => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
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
  const paused = mood === 'paused'
  const listening = mood === 'listening'
  const eye = (cx) => h('g', null,
    h('ellipse', { cx, cy: 116, rx: 12.4, ry: 15.2, fill: 'url(#sdPilotIris)', stroke: '#172950', strokeWidth: 3 }),
    h('ellipse', { cx, cy: 124, rx: 8.2, ry: 5.8, fill: '#8ff1ff', opacity: 0.52 }),
    h('ellipse', { cx: cx - 0.8, cy: 112.5, rx: 5.2, ry: 6.8, fill: '#13255e' }),
    h('circle', { cx: cx - 4.8, cy: 106.6, r: 4.4, fill: '#ffffff' }),
    h('circle', { cx: cx + 4.6, cy: 119.6, r: 2.2, fill: '#d8fcff' }),
    h('path', { d: `M${cx - 15} 109 Q${cx - 8} 96 ${cx + 9} 100`, fill: 'none', stroke: '#152650', strokeWidth: 4.6, strokeLinecap: 'round' }),
    h('path', { d: `M${cx - 12} 125 Q${cx - 3} 132.5 ${cx + 9} 127`, fill: 'none', stroke: '#254594', strokeWidth: 2, strokeLinecap: 'round', opacity: 0.55 }),
  )
  const brow = (side) => {
    const left = side === 'left'
    const x = left ? 88 : 136
    const mirror = left ? 1 : -1
    if (error) {
      return h('path', { d: `M${x} ${left ? 93 : 90} Q${x + 9 * mirror} ${left ? 87 : 85} ${x + 20 * mirror} ${left ? 91 : 88}`, fill: 'none', stroke: '#3c4d99', strokeWidth: 2.4, strokeLinecap: 'round' })
    }
    if (working) {
      return h('path', { d: `M${x} ${left ? 91 : 93} Q${x + 10 * mirror} ${left ? 95 : 97} ${x + 20 * mirror} ${left ? 95 : 93}`, fill: 'none', stroke: '#3c4d99', strokeWidth: 2.4, strokeLinecap: 'round' })
    }
    return h('path', { d: `M${x} 93 Q${x + 10 * mirror} ${left ? 89 : 91} ${x + 20 * mirror} 92`, fill: 'none', stroke: '#3c4d99', strokeWidth: 2.2, strokeLinecap: 'round' })
  }
  return h('svg', {
    className: `sd-whale sd-pilot-art sd-mood-${mood}`,
    viewBox: '0 0 240 252',
    role: 'img',
    'aria-label': `小澜 · 鲸鱼领航员（${MOOD_LABEL[mood] || '待命'}）`,
  },
  h('defs', null,
    h('linearGradient', { id: 'sdPilotHair', x1: 0, y1: 0, x2: 0.2, y2: 1 },
      h('stop', { offset: 0, stopColor: '#c4dcff' }),
      h('stop', { offset: 0.36, stopColor: '#86a5ff' }),
      h('stop', { offset: 0.76, stopColor: '#5d76e8' }),
      h('stop', { offset: 1, stopColor: '#4456c8' }),
    ),
    h('linearGradient', { id: 'sdPilotSkin', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#fff7ee' }),
      h('stop', { offset: 0.62, stopColor: '#ffecdf' }),
      h('stop', { offset: 1, stopColor: '#ffd8c8' }),
    ),
    h('linearGradient', { id: 'sdPilotCap', x1: 0, y1: 0, x2: 0.2, y2: 1 },
      h('stop', { offset: 0, stopColor: '#ffffff' }),
      h('stop', { offset: 0.6, stopColor: '#eef8ff' }),
      h('stop', { offset: 1, stopColor: '#c8e4ff' }),
    ),
    h('linearGradient', { id: 'sdPilotBand', x1: 0, y1: 0, x2: 1, y2: 1 },
      h('stop', { offset: 0, stopColor: '#3c63bb' }),
      h('stop', { offset: 1, stopColor: '#1b2f6d' }),
    ),
    h('linearGradient', { id: 'sdPilotIris', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#21357f' }),
      h('stop', { offset: 0.44, stopColor: '#2c8fe8' }),
      h('stop', { offset: 0.78, stopColor: '#64dff6' }),
      h('stop', { offset: 1, stopColor: '#bafcff' }),
    ),
    h('linearGradient', { id: 'sdPilotCoat', x1: 0, y1: 0, x2: 0.25, y2: 1 },
      h('stop', { offset: 0, stopColor: '#3f60ac' }),
      h('stop', { offset: 0.55, stopColor: '#2c468d' }),
      h('stop', { offset: 1, stopColor: '#1c2c63' }),
    ),
    h('linearGradient', { id: 'sdPilotTail', x1: 0, y1: 0, x2: 1, y2: 1 },
      h('stop', { offset: 0, stopColor: '#c8fbff' }),
      h('stop', { offset: 0.42, stopColor: '#7fcbff' }),
      h('stop', { offset: 1, stopColor: '#456ee0' }),
    ),
    h('linearGradient', { id: 'sdPilotGold', x1: 0, y1: 0, x2: 1, y2: 1 },
      h('stop', { offset: 0, stopColor: '#fff3c4' }),
      h('stop', { offset: 0.55, stopColor: '#ffd88a' }),
      h('stop', { offset: 1, stopColor: '#e9ae58' }),
    ),
    h('linearGradient', { id: 'sdPilotRibbon', x1: 0, y1: 0, x2: 1, y2: 1 },
      h('stop', { offset: 0, stopColor: '#96fff2' }),
      h('stop', { offset: 1, stopColor: '#2fb5cf' }),
    ),
    h('linearGradient', { id: 'sdPilotCup', x1: 0, y1: 0, x2: 0, y2: 1 },
      h('stop', { offset: 0, stopColor: '#ffffff' }),
      h('stop', { offset: 1, stopColor: '#b8e9ff' }),
    ),
  ),
  h('ellipse', { cx: 120, cy: 241, rx: 79, ry: 8, fill: '#06142f', opacity: 0.34 }),
  h('g', { className: 'sd-character' },
    // Whale fluke tucked behind the shoulder, with a water-droplet marking.
    h('g', { className: 'sd-tail' },
      h('path', {
        d: 'M158 214 C178 220 194 207 200 185 C204 169 216 161 225 170 C231 176 228 185 219 193 C230 190 238 198 233 209 C226 222 207 229 186 232 C174 233 165 230 158 226 Z',
        fill: 'url(#sdPilotTail)', stroke: '#1a3167', strokeWidth: 3.2, strokeLinejoin: 'round',
      }),
      h('path', { d: 'M199 199 C206 190 213 184 218 186 M208 216 C215 212 221 207 225 201', fill: 'none', stroke: '#e6fcff', strokeWidth: 2.4, strokeLinecap: 'round', opacity: 0.78 }),
      h('circle', { cx: 192, cy: 215, r: 3.4, fill: '#e9fcff', opacity: 0.72 }),
      h('circle', { cx: 201, cy: 222, r: 1.8, fill: '#e9fcff', opacity: 0.6 }),
    ),
    // Back hair silhouette with wavy ends and side volume.
    h('path', {
      d: 'M77 104 C61 93 65 66 87 51 C101 32 137 26 160 40 C181 47 191 68 180 89 C196 101 190 124 181 141 C176 156 188 170 198 183 C182 190 165 185 157 173 H86 C76 185 62 189 47 181 C59 164 61 146 59 132 C54 119 62 107 77 104 Z',
      fill: 'url(#sdPilotHair)', stroke: '#1a3065', strokeWidth: 3.2, strokeLinejoin: 'round',
    }),
    h('path', { d: 'M74 99 C62 114 68 136 61 156 M170 100 C182 116 176 137 183 155', fill: 'none', stroke: '#d5eaff', strokeWidth: 2.2, strokeLinecap: 'round', opacity: 0.46 }),
    // Sailor-navigator cape and white blouse.
    h('path', { d: 'M111 151 L111 166 Q122 174 133 166 L133 151 Z', fill: 'url(#sdPilotSkin)', stroke: '#1a3065', strokeWidth: 2.6 }),
    h('path', { d: 'M96 160 C85 164 78 181 72 214 C87 228 107 233 122 233 C139 233 158 228 170 214 C164 181 157 165 148 160 C138 167 106 167 96 160 Z', fill: 'url(#sdPilotCoat)', stroke: '#182b5d', strokeWidth: 3.2, strokeLinejoin: 'round' }),
    h('path', { d: 'M105 163 Q122 173 139 163 L134 228 Q122 232 110 228 Z', fill: '#f8fcff', stroke: '#2d4a8f', strokeWidth: 2 }),
    h('path', { d: 'M105 163 L121 186 L101 196 L87 174 Z', fill: '#3156a8', stroke: '#d6efff', strokeWidth: 2.2, strokeLinejoin: 'round' }),
    h('path', { d: 'M139 163 L123 186 L143 196 L157 174 Z', fill: '#3156a8', stroke: '#d6efff', strokeWidth: 2.2, strokeLinejoin: 'round' }),
    h('path', { d: 'M80 216 Q122 234 164 216', fill: 'none', stroke: '#c9ebff', strokeWidth: 2.8, strokeLinecap: 'round', opacity: 0.9 }),
    h('circle', { cx: 92, cy: 204, r: 3, fill: 'url(#sdPilotGold)', stroke: '#173066', strokeWidth: 1.5 }),
    h('circle', { cx: 152, cy: 204, r: 3, fill: 'url(#sdPilotGold)', stroke: '#173066', strokeWidth: 1.5 }),
    // Sea-glass ascot ribbon and gold clasp.
    h('path', { d: 'M122 185 C113 178 105 178 104 185 C106 193 114 194 122 189 Z', fill: 'url(#sdPilotRibbon)', stroke: '#1c3f76', strokeWidth: 2 }),
    h('path', { d: 'M122 185 C131 178 139 178 140 185 C138 193 130 194 122 189 Z', fill: 'url(#sdPilotRibbon)', stroke: '#1c3f76', strokeWidth: 2 }),
    h('circle', { cx: 122, cy: 186, r: 4.4, fill: 'url(#sdPilotGold)', stroke: '#173066', strokeWidth: 1.8 }),
    // Puffed sleeves, forearms and hands holding a small compass wheel.
    h('ellipse', { cx: 85, cy: 199, rx: 13, ry: 12, fill: '#f8fcff', stroke: '#1a3065', strokeWidth: 2.8 }),
    h('ellipse', { cx: 159, cy: 199, rx: 13, ry: 12, fill: '#f8fcff', stroke: '#1a3065', strokeWidth: 2.8 }),
    h('path', { d: 'M80 209 Q85 214 92 212 M164 209 Q158 214 152 212', fill: 'none', stroke: '#5576c2', strokeWidth: 2.4, strokeLinecap: 'round' }),
    h('g', { className: 'sd-wheel' },
      h('circle', { cx: 122, cy: 214, r: 20, fill: 'url(#sdPilotGold)', stroke: '#162b60', strokeWidth: 3 }),
      h('circle', { cx: 122, cy: 214, r: 14, fill: '#f8fdff', stroke: '#3e61b5', strokeWidth: 2 }),
      h('path', { d: 'M122 201v26M109 214h26', stroke: '#5c8bdd', strokeWidth: 1.8, strokeLinecap: 'round', opacity: 0.75 }),
      h('path', { d: 'M122 206 L127 214 L122 223 L117 214 Z', fill: '#ff88bd', stroke: '#8e3d70', strokeWidth: 1.3 }),
      h('circle', { cx: 122, cy: 214, r: 2.6, fill: '#fff6cc', stroke: '#f0ae55', strokeWidth: 1.2 }),
    ),
    h('circle', { cx: 99, cy: 214, r: 8, fill: 'url(#sdPilotSkin)', stroke: '#1a3065', strokeWidth: 2.5 }),
    h('circle', { cx: 145, cy: 214, r: 8, fill: 'url(#sdPilotSkin)', stroke: '#1a3065', strokeWidth: 2.5 }),
    h('path', { d: 'M94 212 Q98 217 103 214 M140 214 Q145 217 149 212', fill: 'none', stroke: '#d39d92', strokeWidth: 1.4, strokeLinecap: 'round', opacity: 0.75 }),
    // Face and ears.
    h('circle', { cx: 76, cy: 115, r: 9, fill: 'url(#sdPilotSkin)', stroke: '#1a3065', strokeWidth: 2.6 }),
    h('circle', { cx: 168, cy: 115, r: 9, fill: 'url(#sdPilotSkin)', stroke: '#1a3065', strokeWidth: 2.6 }),
    h('ellipse', { cx: 122, cy: 110, rx: 46, ry: 43, fill: 'url(#sdPilotSkin)', stroke: '#1a3065', strokeWidth: 3.2 }),
    // Cheeks: soft peach-pink blush plus tiny highlight strokes.
    h('ellipse', { cx: 89, cy: 131, rx: 10, ry: 5.2, fill: '#ff8fb1', opacity: 0.48 }),
    h('ellipse', { cx: 155, cy: 131, rx: 10, ry: 5.2, fill: '#ff8fb1', opacity: 0.48 }),
    h('path', { d: 'M85 130 l2 3 M90 129 l2 3 M152 129 l2 3 M157 130 l2 3', stroke: '#fff8f4', strokeWidth: 1.4, strokeLinecap: 'round', opacity: 0.7 }),
    // Eyebrows (mood-aware).
    brow('left'), brow('right'),
    // Eyes (mood-aware).
    happy
      ? h('g', { fill: 'none', stroke: '#162650', strokeWidth: 4.6, strokeLinecap: 'round' },
        h('path', { d: 'M86 118 Q100 103 114 117' }),
        h('path', { d: 'M130 117 Q144 103 158 118' }),
        h('path', { d: 'M86 118 l-3 2 M158 118 l3 2', strokeWidth: 3 }),
      )
      : paused
        ? h('g', { fill: 'none', stroke: '#162650', strokeWidth: 4.4, strokeLinecap: 'round' },
          h('path', { d: 'M88 114 Q100 122 113 114' }),
          h('path', { d: 'M131 114 Q144 122 157 114' }),
          h('path', { d: 'M88 114 l-3 1 M157 114 l3 1', strokeWidth: 2.8 }),
        )
        : h('g', null, eye(100), eye(144)),
    // Listening adds a tiny star glint to the eyes.
    listening
      ? h('g', { fill: '#fff8c9' },
        h('path', { d: 'M93 104 l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4 Z' }),
        h('path', { d: 'M137 104 l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4 Z' }),
      )
      : null,
    // Tears for the error state.
    error
      ? h('g', { fill: '#8feaff', stroke: '#277dcc', strokeWidth: 1.3 },
        h('path', { d: 'M85 124 C80 132 81 137 86 137 C91 137 91 131 85 124 Z' }),
        h('path', { d: 'M159 124 C154 132 155 137 160 137 C165 137 165 131 159 124 Z' }),
      )
      : null,
    // Mouth (mood-aware).
    happy
      ? h('path', { d: 'M110 133 Q122 149 134 133 Q122 137 110 133 Z', fill: '#ff8ea9', stroke: '#8f3c57', strokeWidth: 2.2, strokeLinejoin: 'round' })
      : listening
        ? h('ellipse', { cx: 122, cy: 136, rx: 4.3, ry: 5.4, fill: '#e87993', stroke: '#8f3c57', strokeWidth: 1.8 })
        : error
          ? h('path', { d: 'M114 137 Q118 132 122 137 Q126 142 130 137', fill: 'none', stroke: '#8f3c57', strokeWidth: 2.5, strokeLinecap: 'round' })
          : paused
            ? h('path', { d: 'M117 136 Q122 133 127 136', fill: 'none', stroke: '#8f3c57', strokeWidth: 2.5, strokeLinecap: 'round' })
            : working
              ? h('path', { d: 'M116 135 Q122 140 128 135', fill: 'none', stroke: '#8f3c57', strokeWidth: 2.6, strokeLinecap: 'round' })
              : h('path', { d: 'M115 134 Q122 142 129 134', fill: 'none', stroke: '#8f3c57', strokeWidth: 2.7, strokeLinecap: 'round' }),
    // Front bangs with a soft central highlight.
    h('path', {
      d: 'M77 105 C71 76 92 51 122 50 C153 50 175 75 168 105 C165 92 158 82 150 77 C146 88 138 95 127 98 C126 86 120 79 113 76 C110 87 101 94 88 99 C85 95 81 99 77 105 Z',
      fill: 'url(#sdPilotHair)', stroke: '#1a3065', strokeWidth: 3.2, strokeLinejoin: 'round',
    }),
    h('path', { d: 'M97 78 C104 68 114 64 126 64 M138 70 C148 76 155 86 158 94 M89 89 C92 86 96 84 100 84', fill: 'none', stroke: '#e4f4ff', strokeWidth: 2.2, strokeLinecap: 'round', opacity: 0.62 }),
    // Long face-framing locks curling at the ends.
    h('path', { d: 'M78 99 C65 119 73 147 61 176 C65 186 80 187 89 176 C82 156 86 132 94 113 Z', fill: 'url(#sdPilotHair)', stroke: '#1a3065', strokeWidth: 3, strokeLinejoin: 'round' }),
    h('path', { d: 'M167 99 C180 119 173 147 183 176 C179 186 164 187 156 176 C163 156 159 132 151 113 Z', fill: 'url(#sdPilotHair)', stroke: '#1a3065', strokeWidth: 3, strokeLinejoin: 'round' }),
    h('path', { d: 'M74 126 C72 140 75 152 69 166 M172 127 C174 141 171 153 177 166', fill: 'none', stroke: '#d6ebff', strokeWidth: 2, strokeLinecap: 'round', opacity: 0.55 }),
    // Little water-spout ahoge above the cap.
    h('path', { d: 'M126 24 C119 14 128 7 136 12 C142 16 137 22 132 19', fill: 'none', stroke: '#243c86', strokeWidth: 6.4, strokeLinecap: 'round' }),
    h('path', { d: 'M126 24 C119 14 128 7 136 12 C142 16 137 22 132 19', fill: 'none', stroke: '#bfe8ff', strokeWidth: 3.2, strokeLinecap: 'round' }),
    // Original white sailor beret with navy band, gold compass-star badge, and ribbon tails.
    h('path', { d: 'M76 65 C72 58 62 68 57 82 C64 78 70 77 78 78 Z', fill: 'url(#sdPilotRibbon)', stroke: '#1a3065', strokeWidth: 2.4, strokeLinejoin: 'round' }),
    h('path', { d: 'M80 70 C72 72 65 82 60 94 C68 89 75 88 84 88 Z', fill: 'url(#sdPilotRibbon)', stroke: '#1a3065', strokeWidth: 2.4, strokeLinejoin: 'round' }),
    h('path', { d: 'M74 65 C78 38 99 22 127 22 C157 21 178 40 180 63 C160 54 100 54 74 65 Z', fill: 'url(#sdPilotCap)', stroke: '#1a3065', strokeWidth: 3.2, strokeLinejoin: 'round' }),
    h('path', { d: 'M79 62 C103 51 153 51 177 62 L172 75 C150 65 104 65 86 77 Z', fill: 'url(#sdPilotBand)', stroke: '#162b5b', strokeWidth: 3, strokeLinejoin: 'round' }),
    h('path', { d: 'M93 64 C113 58 143 58 165 64', fill: 'none', stroke: '#ffe39a', strokeWidth: 2.2, strokeLinecap: 'round', opacity: 0.9 }),
    h('g', { transform: 'translate(127 65)' },
      h('path', { d: 'M0 -10 L2.8 -2.8 L10 0 L2.8 2.8 L0 10 L-2.8 2.8 L-10 0 L-2.8 -2.8 Z', fill: '#ffe39a', stroke: '#1a2f63', strokeWidth: 1.9, strokeLinejoin: 'round' }),
      h('circle', { r: 2, fill: '#72edff', stroke: '#1a2f63', strokeWidth: 1.2 }),
    ),
    h('path', { d: 'M91 44 C104 32 125 28 144 33', fill: 'none', stroke: '#ffffff', strokeWidth: 3.2, strokeLinecap: 'round', opacity: 0.78 }),
    // Navigator headset: white/cyan earcups, boom mic, and little signal rings.
    h('path', { d: 'M72 104 C72 57 97 34 126 34 C156 34 180 56 178 104', fill: 'none', stroke: '#172c60', strokeWidth: 7.4, strokeLinecap: 'round' }),
    h('path', { d: 'M72 104 C72 57 97 34 126 34 C156 34 180 56 178 104', fill: 'none', stroke: '#dff8ff', strokeWidth: 3.4, strokeLinecap: 'round' }),
    h('rect', { x: 58, y: 101, width: 17, height: 32, rx: 8.5, fill: 'url(#sdPilotCup)', stroke: '#19306a', strokeWidth: 2.8 }),
    h('rect', { x: 169, y: 101, width: 17, height: 32, rx: 8.5, fill: 'url(#sdPilotCup)', stroke: '#19306a', strokeWidth: 2.8 }),
    h('path', { d: 'M65 109 v16 M176 109 v16', stroke: '#4eccf4', strokeWidth: 2.4, strokeLinecap: 'round' }),
    h('circle', { cx: 66.5, cy: 119, r: 2.4, fill: '#ff9ed8' }),
    h('circle', { cx: 177.5, cy: 119, r: 2.4, fill: '#7cecff' }),
    h('path', { d: 'M178 132 C178 150 169 153 158 149', fill: 'none', stroke: '#19306a', strokeWidth: 5.2, strokeLinecap: 'round' }),
    h('path', { d: 'M178 132 C178 150 169 153 158 149', fill: 'none', stroke: '#c5f4ff', strokeWidth: 2.4, strokeLinecap: 'round' }),
    h('circle', { className: 'sd-mic-dot', cx: 157, cy: 149, r: 4.8, fill: '#6ceaff', stroke: '#19306a', strokeWidth: 2 }),
    h('g', { className: 'sd-voice' },
      h('circle', { className: 'sd-voice-ring sd-ring-a', cx: 157, cy: 149, r: 12, fill: 'none', stroke: '#ff9bd3', strokeWidth: 2 }),
      h('circle', { className: 'sd-voice-ring sd-ring-b', cx: 157, cy: 149, r: 12, fill: 'none', stroke: '#89f2ff', strokeWidth: 2 }),
    ),
    // Working sweat droplet.
    h('path', { className: 'sd-sweat', d: 'M188 72 C194 81 196 86 190 89 C184 91 182 85 188 72 Z', fill: '#9fefff', stroke: '#3b8bd6', strokeWidth: 1.5 }),
  ),
  )
}

/**
 * The HUD character is original, bundled vector artwork ("小澜 · 鲸鱼领航员"):
 * a blue-haired chibi sailor-navigator with a white beret, headset, sailor
 * cape, sea-glass ascot and a tiny compass wheel. It is designed for this
 * repository and never loads or copies third-party widget artwork.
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
      src: whaleNavigatorUrl,
      alt: '小澜 · 鲸鱼领航员',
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

function AnnotationLayer({ annotations, width, height, onRemove }) {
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
    const dismiss = (bx, by) => h('g', {
      className: 'sd-ann-remove',
      transform: `translate(${clamp(bx, 24, vbW - 24)} ${clamp(by, 24, vbH - 24)})`,
      'data-annotation-remove': a.id,
      'data-testid': `skydive-remove-annotation-${a.id}`,
      role: 'button',
      tabIndex: 0,
      'aria-label': '移除这条标注',
      onPointerDown: event => { event.stopPropagation() },
      onClick: event => { event.stopPropagation(); onRemove?.(a.id) },
      onKeyDown: event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        onRemove?.(a.id)
      },
    },
    h('circle', { r: 21, fill: 'rgba(4,14,34,.92)', stroke: color, strokeWidth: 2.4 }),
    h('path', { d: 'M -6.5 -6.5 L 6.5 6.5 M 6.5 -6.5 L -6.5 6.5', stroke: '#f2fbff', strokeWidth: 3, strokeLinecap: 'round' }),
    h('title', null, '移除这条标注'),
    )

    if (a.kind === 'circle') {
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-circle' },
        h('circle', { cx: x, cy: y, r: r, fill: color, opacity: 0.08 }),
        h('circle', { cx: x, cy: y, r: r, fill: 'none', stroke: color, strokeWidth: 4.5, strokeDasharray: '14 9', strokeLinecap: 'round' }),
        h('circle', { cx: x, cy: y, r: r + 11, fill: 'none', stroke: color, strokeWidth: 1.6, opacity: 0.45 }),
        dismiss(x + r * 0.78, y - r * 0.78),
      )
    }
    if (a.kind === 'dot') {
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-dot' },
        h('circle', { cx: x, cy: y, r: r * 2.4, fill: color, opacity: 0.16 }),
        h('circle', { cx: x, cy: y, r: r, fill: color, stroke: '#06142f', strokeWidth: 2.5 }),
        dismiss(x + r * 1.5, y - r * 1.5),
      )
    }
    if (a.kind === 'rectangle') {
      const x2 = X(a.x2 ?? a.x + 0.12)
      const y2 = Y(a.y2 ?? a.y + 0.07)
      return h('g', { key: a.id, style, className: 'sd-annotation sd-ann-rect' },
        h('rect', { x: Math.min(x, x2), y: Math.min(y, y2), width: Math.abs(x2 - x), height: Math.abs(y2 - y), rx: 12, fill: color, fillOpacity: 0.08, stroke: color, strokeWidth: 4.5, strokeDasharray: '16 8', strokeLinejoin: 'round' }),
        dismiss(Math.max(x, x2), Math.min(y, y2)),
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
        dismiss(x2, y2),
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
        dismiss(lx + boxW, ly),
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
.sd-pill-avatar .sd-avatar-img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 38%; border-radius: 50%; filter: none; }
.sd-pill-avatar .sd-avatar-aura, .sd-pill-avatar .sd-avatar-pulse, .sd-pill-avatar .sd-avatar-orbit, .sd-pill-avatar .sd-avatar-sparkles, .sd-pill-avatar .sd-avatar-loading { display: none; }
.sd-pill-avatar .sd-avatar-fallback .sd-whale { width: 50px; height: 50px; margin-top: 3px; overflow: visible; filter: none; }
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
.sd-avatar-img { position: relative; z-index: 2; width: 164px; height: 164px; object-fit: cover; object-position: 50% 42%; border-radius: 50%; pointer-events: none; user-select: none; -webkit-user-drag: none;
  opacity: 0; transform: translateY(6px) scale(.93);
  transition: opacity .26s ease, transform .38s cubic-bezier(.2, .9, .3, 1.25);
  border: 3px solid rgba(226, 246, 255, .78);
  box-shadow: 0 10px 24px rgba(2, 10, 34, .42), 0 0 24px rgba(121, 200, 255, .36), inset 0 0 12px rgba(255, 255, 255, .25);
}
.sd-avatar-img.is-loaded { opacity: 1; transform: translateY(0) scale(1); }
.sd-avatar-loading { position: absolute; z-index: 2; width: 84px; height: 84px; border-radius: 50%; border: 2px solid rgba(223, 246, 255, .26); border-top-color: rgba(229, 248, 255, .9); animation: sd-spin 1.1s linear infinite; }
.sd-avatar-fallback { position: relative; z-index: 2; width: 160px; height: 168px; display: grid; place-items: center; }
.sd-avatar-fallback .sd-whale { width: 158px; height: 168px; overflow: visible; filter: drop-shadow(0 10px 14px rgba(3, 13, 44, .45)) drop-shadow(0 0 10px rgba(173, 224, 255, .32)); }
.sd-avatar-pulse { position: absolute; z-index: 1; width: 150px; height: 150px; border-radius: 50%; border: 2px solid rgba(255, 163, 220, .78); opacity: 0; pointer-events: none; }
.sd-avatar-pulse::after { content: ""; position: absolute; inset: -7px; border-radius: 50%; border: 1.5px solid rgba(140, 232, 255, .62); opacity: 0; }
.sd-avatar-orbit { position: absolute; z-index: 3; width: 164px; height: 164px; top: 2px; left: 1px; border-radius: 50%; border: 1px dashed rgba(137, 233, 255, .52); opacity: 0; pointer-events: none; }
.sd-avatar-orbit i { position: absolute; top: -4px; left: 50%; width: 8px; height: 8px; margin-left: -4px; border-radius: 50%; background: #c7fbff; box-shadow: 0 0 11px rgba(114, 234, 255, .95); }
.sd-avatar-sparkles { position: absolute; inset: 0; z-index: 4; pointer-events: none; }
.sd-avatar-spark { position: absolute; font-style: normal; line-height: 1; color: #fff2a8; text-shadow: 0 0 9px rgba(255, 230, 137, .9); opacity: 0; }
.sd-avatar-sp1 { left: 3px; top: 32px; font-size: 20px; color: #fff0a2; }
.sd-avatar-sp2 { right: 5px; top: 25px; font-size: 17px; color: #b3f5ff; text-shadow: 0 0 9px rgba(127, 232, 255, .95); }
.sd-avatar-sp3 { right: 15px; bottom: 20px; font-size: 14px; color: #ffb8e3; text-shadow: 0 0 9px rgba(255, 155, 219, .9); }
.sd-mood-idle > .sd-avatar-img.is-loaded { animation: sd-avatar-float 4.2s ease-in-out infinite; }
.sd-mood-working > .sd-avatar-img.is-loaded, .sd-mood-thinking > .sd-avatar-img.is-loaded { animation: sd-avatar-work .95s ease-in-out infinite; }
.sd-mood-listening > .sd-avatar-img.is-loaded { animation: sd-avatar-listen 1.15s ease-in-out infinite; }
.sd-mood-done > .sd-avatar-img.is-loaded { animation: sd-avatar-cheer .8s cubic-bezier(.25, 1.3, .4, 1) 1; }
.sd-mood-paused > .sd-avatar-img { filter: saturate(.66) brightness(.88); transform: translateY(2px) scale(.97); }
.sd-mood-paused > .sd-whale { filter: saturate(.66) brightness(.88) drop-shadow(0 8px 12px rgba(4, 12, 42, .40)); }
.sd-mood-error > .sd-avatar-img { filter: saturate(.78); animation: sd-avatar-shake .32s linear 2; }
.sd-mood-error > .sd-whale { filter: saturate(.76) drop-shadow(0 8px 14px rgba(255, 80, 100, .24)); animation: sd-avatar-shake .32s linear 2; }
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
.sd-ann-remove { pointer-events: all; cursor: pointer; opacity: 0; transition: opacity .15s ease; outline: none; }
.sd-annotation:hover .sd-ann-remove, .sd-annotation:focus-within .sd-ann-remove, .sd-ann-remove:focus { opacity: 1; }
.sd-ann-remove:hover circle, .sd-ann-remove:focus circle { fill: rgba(30, 54, 96, .98); stroke: #ffffff; }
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
.sd-placeholder.is-privacy { background: radial-gradient(90% 80% at 50% 30%, rgba(126, 103, 255, .28), transparent 75%), linear-gradient(145deg, #0c1233, #080d22); }
.sd-placeholder.is-privacy .sd-ph-orb { color: #d7c8ff; background: rgba(143, 121, 255, .14); border-color: rgba(183, 170, 255, .3); }

.sd-realtime-panel { margin: 8px 13px 0; padding: 8px 10px; border-radius: 12px; border: 1px solid rgba(121, 255, 214, .24); background: rgba(6, 29, 33, .55); font-size: 11.5px; line-height: 1.55; color: #b7f8e8; }
.sd-realtime-head { display: flex; align-items: center; gap: 6px; color: #d9fff4; font-weight: 650; font-size: 11px; }
.sd-realtime-dot { width: 7px; height: 7px; border-radius: 50%; background: #ffd166; box-shadow: 0 0 8px rgba(255, 209, 102, .6); flex: none; }
.sd-realtime-dot.is-live { background: #72ffcf; box-shadow: 0 0 9px rgba(114, 255, 207, .75); animation: sdPulse 1.5s ease-in-out infinite; }
.sd-realtime-line { margin-top: 3px; color: #9fd9ee; overflow-wrap: anywhere; }
.sd-realtime-line.is-assistant { color: #e7fffb; }
.sd-realtime-chip.is-on { border-color: rgba(114, 255, 207, .55); background: rgba(34, 136, 117, .25); color: #d8fff5; }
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
.sd-chip.sd-privacy-chip.is-on, .sd-chip.is-privacy-on { color: #e4dcff; border-color: rgba(176, 158, 255, .6); background: rgba(128, 104, 255, .2); box-shadow: 0 0 0 3px rgba(128, 104, 255, .08); }
.sd-chip.is-disabled, .sd-mic-btn.is-disabled { opacity: .42; cursor: not-allowed; filter: saturate(.55); }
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
.sd-settings textarea, .sd-settings select, .sd-settings input.sd-input { width: 100%; box-sizing: border-box; border-radius: 10px; border: 1px solid rgba(127, 201, 255, .19); background: rgba(4, 14, 34, .74); color: #e1f2ff; padding: 6px 8px; outline: none; font-size: 11.5px; line-height: 1.5; }
.sd-settings textarea { resize: vertical; min-height: 42px; max-height: 110px; }
.sd-settings textarea:focus, .sd-settings select:focus, .sd-settings input.sd-input:focus { border-color: rgba(103, 220, 255, .58); }
.sd-gemini-config { margin: 6px 0 10px; padding: 9px 10px; border-radius: 12px; border: 1px solid rgba(114, 255, 207, .22); background: rgba(6, 29, 33, .35); }
.sd-settings-grid { display: grid; grid-template-columns: 1.05fr .9fr .9fr; gap: 8px; margin-top: 8px; align-items: end; }
.sd-check { display: inline-flex; align-items: center; gap: 7px; margin-top: 9px; color: #c7def8; font-size: 11px; cursor: pointer; }
.sd-check input { accent-color: #6edcff; width: 14px; height: 14px; margin: 0; }
.sd-settings-actions { display: flex; align-items: center; gap: 7px; margin-top: 9px; }
.sd-settings-actions button { padding: 5px 11px; font-size: 11px; border-radius: 9px; cursor: pointer; border: 1px solid rgba(130, 207, 255, .24); background: rgba(105, 180, 255, .12); color: #dcf5ff; }
.sd-settings-actions button:hover { background: rgba(105, 180, 255, .22); }
.sd-settings-actions button.sd-primary { border-color: transparent; background: linear-gradient(135deg, #91ecff, #7aa8ff); color: #04142d; font-weight: 700; }
.sd-settings-note { margin: 7px 0 0; font-size: 10px; color: #748db3; line-height: 1.5; }
.sd-history { margin: 9px 13px 0; padding: 11px 12px 10px; border-radius: 17px; border: 1px solid rgba(132, 207, 255, .2); background: rgba(3, 11, 28, .48); animation: sd-settings-in .18s ease; display: flex; flex-direction: column; gap: 7px; }
.sd-history-meta { font-size: 10px; color: #7892b8; line-height: 1.5; }
.sd-history-error { font-size: 10.5px; color: #ffb2a3; line-height: 1.5; }
.sd-history-empty { font-size: 10.5px; color: #829ac0; line-height: 1.55; padding: 4px 1px; }
.sd-history-list { display: flex; flex-direction: column; gap: 5px; max-height: 168px; overflow-y: auto; padding-right: 2px; overscroll-behavior: contain; }
.sd-history-item { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px; width: 100%; text-align: left; border: 1px solid rgba(127, 201, 255, .16); background: rgba(12, 27, 55, .62); color: #dff3ff; border-radius: 10px; padding: 6px 8px; cursor: pointer; font-size: 11px; line-height: 1.4; }
.sd-history-item:hover { background: rgba(105, 180, 255, .16); border-color: rgba(130, 216, 255, .32); }
.sd-history-mode { font-size: 9.5px; font-weight: 700; color: #9be7ff; background: rgba(80, 180, 255, .14); border-radius: 6px; padding: 2px 5px; white-space: nowrap; }
.sd-history-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-history-status { font-size: 9.5px; color: #829ac0; white-space: nowrap; }
.sd-history-status.is-cancelled { color: #ffae9c; }
.sd-guide { margin: 0 0 8px; padding: 7px 9px; border-radius: 11px; border: 1px dashed rgba(127, 201, 255, .22); background: rgba(9, 22, 46, .42); font-size: 10.5px; color: #93add2; line-height: 1.6; }
.sd-guide summary { cursor: pointer; color: #bfe8ff; font-weight: 650; }
.sd-guide ol { margin: 6px 0 0 16px; padding: 0; }
.sd-cua-speed { margin: 0 0 8px; padding: 7px 9px; border-radius: 11px; border: 1px solid rgba(130, 207, 255, .18); background: rgba(11, 29, 58, .5); }
.sd-cua-speed-title { font-size: 10.5px; font-weight: 700; color: #bfe8ff; margin-bottom: 3px; }
.sd-cua-speed .sd-check { margin-top: 0; }
.sd-pilot { margin: 9px 13px 0; padding: 11px 12px 10px; border-radius: 17px; border: 1px solid rgba(132, 207, 255, .2); background: rgba(3, 11, 28, .48); animation: sd-settings-in .18s ease; display: flex; flex-direction: column; gap: 7px; }
.sd-pilot-meta { font-size: 10px; color: #7892b8; line-height: 1.5; }
.sd-pilot-stats { font-size: 9.5px; color: #6f86a8; line-height: 1.5; }
.sd-pilot-output { white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.65; color: #e6f7ff; background: rgba(12, 27, 55, .55); border: 1px solid rgba(127, 201, 255, .16); border-radius: 10px; padding: 8px 10px; min-height: 34px; max-height: 150px; overflow-y: auto; }
.sd-pilot-row { display: flex; gap: 7px; align-items: flex-end; }
.sd-pilot-row textarea { flex: 1; min-height: 38px; max-height: 90px; resize: vertical; border-radius: 10px; border: 1px solid rgba(127, 201, 255, .19); background: rgba(4, 14, 34, .74); color: #e1f2ff; padding: 6px 8px; outline: none; font-size: 11.5px; line-height: 1.5; }
.sd-pilot-row textarea:focus { border-color: rgba(103, 220, 255, .58); }
.sd-pilot-row button { padding: 7px 12px; border-radius: 10px; cursor: pointer; border: 1px solid rgba(130, 207, 255, .24); background: rgba(105, 180, 255, .12); color: #dcf5ff; font-size: 11px; font-weight: 650; white-space: nowrap; }
.sd-pilot-row button:hover { background: rgba(105, 180, 255, .22); }
.sd-pilot-row button:disabled { opacity: .45; cursor: default; }
.sd-pilot-action { font-size: 10.5px; color: #9ce8c8; background: rgba(33, 120, 92, .16); border: 1px solid rgba(100, 225, 172, .24); border-radius: 8px; padding: 5px 8px; line-height: 1.5; word-break: break-word; }
.sd-pilot-speech { font-size: 10.5px; color: #c4ddff; background: rgba(80, 130, 210, .14); border: 1px solid rgba(126, 190, 255, .22); border-radius: 8px; padding: 5px 8px; line-height: 1.5; }
.sd-pilot-handoff { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10.5px; color: #ffdfaa; background: rgba(160, 105, 30, .18); border: 1px solid rgba(255, 196, 110, .3); border-radius: 8px; padding: 6px 8px; line-height: 1.5; }
.sd-pilot-handoff button { flex: none; border: 1px solid rgba(255, 196, 110, .45); background: rgba(255, 196, 110, .16); color: #fff0d2; border-radius: 8px; padding: 4px 9px; font-size: 10px; font-weight: 650; cursor: pointer; white-space: nowrap; }
.sd-pilot-handoff button:hover { background: rgba(255, 196, 110, .26); }
.sd-pilot-device-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10px; line-height: 1.5; }
.sd-pilot-device { color: #b9cfe9; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-trust.ok { color: #8fe7c0; }
.sd-trust.warn { color: #ffcc7a; }
.sd-link-btn { flex: none; border: 1px solid rgba(255, 204, 122, .35); background: rgba(255, 204, 122, .1); color: #ffe0a8; border-radius: 8px; padding: 3px 8px; font-size: 10px; cursor: pointer; white-space: nowrap; }
.sd-link-btn:hover { background: rgba(255, 204, 122, .18); }
.sd-hotkey-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
.sd-hotkey-grid .sd-hotkey-stop { grid-column: 1 / -1; }
.sd-hotkey-btn { width: 100%; text-align: center; padding: 7px 9px; border-radius: 10px; border: 1px solid rgba(127, 201, 255, .24); background: rgba(4, 14, 34, .74); color: #dff5ff; font-size: 12px; font-weight: 650; letter-spacing: .04em; cursor: pointer; }
.sd-hotkey-btn:hover { border-color: rgba(103, 220, 255, .6); background: rgba(22, 53, 98, .7); }
.sd-hotkey-btn.is-recording { border-color: rgba(255, 162, 217, .85); color: #ffe0f3; background: rgba(255, 122, 198, .16); box-shadow: 0 0 0 3px rgba(255, 122, 198, .09); animation: sd-mic-pulse 1.2s ease-in-out infinite; }
.sd-hotkey-notice { margin: 6px 0 0; font-size: 10.5px; color: #ffc1e3; line-height: 1.45; }
.sd-settings-auth { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; margin-top: 8px; padding-top: 8px; border-top: 1px dashed rgba(127, 201, 255, .16); }
.sd-settings-auth button { padding: 5px 10px; font-size: 10.5px; border-radius: 9px; cursor: pointer; border: 1px solid rgba(130, 207, 255, .26); background: rgba(105, 180, 255, .12); color: #dcf5ff; white-space: nowrap; }
.sd-settings-auth button:hover { background: rgba(105, 180, 255, .22); }
.sd-settings-auth span { flex: 1; min-width: 220px; font-size: 10px; line-height: 1.55; color: #7e98bf; }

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
  .sd-avatar-hero .sd-avatar-img { width: 88px; height: 88px; border-width: 2px; }
  .sd-avatar-hero .sd-avatar-fallback { width: 86px; height: 90px; }
  .sd-avatar-hero .sd-avatar-fallback .sd-whale { width: 86px; height: 90px; }
  .sd-avatar-hero .sd-avatar-aura { width: 80px; height: 80px; top: 5px; left: 4px; }
  .sd-avatar-sparkles { display: none; }
  .sd-bubble { flex: 1; min-height: 0; font-size: 11.5px; }
  .sd-bubble::before { top: 25px; left: -6px; background: #ffffff; border-left: 1px solid rgba(199, 233, 255, .95); border-top: 1px solid rgba(199, 233, 255, .95); }
  .sd-interim { display: none; }
  .sd-kbd { display: none; }
  .sd-settings-grid { grid-template-columns: 1fr; }
  .sd-hotkey-grid { grid-template-columns: 1fr; }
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
  const [recordingHotkey, setRecordingHotkey] = useState(null)
  const [hotkeyNotice, setHotkeyNotice] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [settingsDraft, setSettingsDraft] = useState({ ...DEFAULT_SETTINGS })
  const [frameUrl, setFrameUrl] = useState('')
  const [frameMeta, setFrameMeta] = useState({ width: 1920, height: 1080 })
  const [previewError, setPreviewError] = useState('')
  const [frameRetry, setFrameRetry] = useState(0)
  const [taskActive, setTaskActive] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [cuaAnimationsBlocked, setCuaAnimationsBlocked] = useState(null)
  const [cuaToggleBusy, setCuaToggleBusy] = useState(false)
  const [cuaToggleError, setCuaToggleError] = useState('')
  const [showPilot, setShowPilot] = useState(false)
  const [pilotDraft, setPilotDraft] = useState('')
  const [pilotBusy, setPilotBusy] = useState(false)
  const [pilotText, setPilotText] = useState('')
  const [pilotError, setPilotError] = useState('')
  const [pilotMeta, setPilotMeta] = useState(null)
  const [pilotStats, setPilotStats] = useState(null)
  const [pilotHistoryLength, setPilotHistoryLength] = useState(0)
  const [pilotWithScreen, setPilotWithScreen] = useState(true)
  const [pilotAction, setPilotAction] = useState('')
  const [pilotDevice, setPilotDevice] = useState(null)
  const [pilotSpeaking, setPilotSpeaking] = useState(false)
  const [pilotSpeechNote, setPilotSpeechNote] = useState('')
  const [pilotVoiceMode, setPilotVoiceMode] = useState(true)
  const [pilotHandoff, setPilotHandoff] = useState(false)
  const [realtimeActive, setRealtimeActive] = useState(false)
  const [realtimeReady, setRealtimeReady] = useState(false)
  const [realtimeNote, setRealtimeNote] = useState('')
  const [realtimeUserText, setRealtimeUserText] = useState('')
  const [realtimeAssistantText, setRealtimeAssistantText] = useState('')
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('')
  const [geminiModelDraft, setGeminiModelDraft] = useState('gemini-3.8-live')
  const [geminiVoiceDraft, setGeminiVoiceDraft] = useState('')
  const [geminiStatus, setGeminiStatus] = useState(null)
  const [geminiSaving, setGeminiSaving] = useState(false)
  const [geminiNotice, setGeminiNotice] = useState('')

  const cardRef = useRef(null)
  const textareaRef = useRef(null)
  const dragRef = useRef(null)
  const positionRef = useRef(position)
  const historyOpenRef = useRef(false)
  const pilotBusyRef = useRef(false)
  const pilotAbortRef = useRef(null)
  const pilotSpeakAbortRef = useRef(null)
  const pilotAudioCtxRef = useRef(null)
  const pilotVoiceModeRef = useRef(false)
  const pilotAskRef = useRef(null)
  const pilotSpeakRef = useRef(null)
  const pilotHandoffQuestionRef = useRef('')
  const pilotHandoffContextRef = useRef('')
  const pilotStopSpeechRef = useRef(null)
  const pilotSpeechSessionRef = useRef(null)
  const pilotSpeechQueueRef = useRef([])
  const realtimeActiveRef = useRef(false)
  const realtimeSessionRef = useRef(null)
  const realtimeStopRef = useRef(null)
  const realtimeToggleRef = useRef(null)
  const realtimeManualStopRef = useRef(false)
  const autoStartingRealtimeRef = useRef(false)
  const geminiDraftInitRef = useRef(false)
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
  const stopHotkeyRef = useRef(null)
  const continuousAbortRef = useRef(null)
  const continuousFirstPromptRef = useRef(true)
  const startVoiceRef = useRef(null)
  const singleToggleRef = useRef(null)
  const recordingHotkeyRef = useRef(null)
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
  pilotVoiceModeRef.current = pilotVoiceMode
  propsRef.current = props
  recordingHotkeyRef.current = recordingHotkey

  const setTaskActiveState = useCallback((value) => {
    skydiveActiveRef.current = Boolean(value)
    setTaskActive(Boolean(value))
  }, [])
  const active = Boolean(sending || taskActive)
  const mood = (listening || realtimeActive || (continuous && ['idle', 'done', 'paused'].includes(phase)))
    ? 'listening'
    : (phase === 'starting' ? 'working' : phase)
  const privacyMode = host?.settings?.privacyMode === true
  const captureEnabled = !privacyMode && host?.settings?.captureEnabled !== false

  // Enabling Privacy Mode immediately stops every HUD microphone stream and
  // aborts in-flight transcription work. Screen capture already stops through
  // captureEnabled becoming false (the frame polling effect clears the image).
  useEffect(() => {
    if (!privacyMode) return
    if (continuousRef.current) void continuousStopRef.current?.('privacy')
    if (realtimeActiveRef.current) void realtimeStopRef.current?.('privacy')
    const capture = recRef.current
    if (capture) {
      recRef.current = null
      voiceCancelledRef.current = true
      try { capture.cancel?.() } catch { /* ignore */ }
      setListening(false)
    }
    try { voiceAbortRef.current?.abort?.() } catch { /* ignore */ }
    if (phaseRef.current === 'listening') setPhase('idle')
  }, [privacyMode])

  // Switching the selected DSH Session should not carry a prior Session's
  // pilot phase/active badge into the new Session.
  useEffect(() => {
    if (lastSessionIdRef.current === currentId) return
    const previousSessionId = lastSessionIdRef.current
    lastSessionIdRef.current = currentId
    if (continuousRef.current) void continuousStopRef.current?.('session-switched')
    if (realtimeActiveRef.current) void realtimeStopRef.current?.('session-switched')
    if (previousSessionId !== null && previousSessionId !== currentId) {
      // Annotations belong to the session that created them; discard stale
      // desktop marks before the next session paints anything new.
      void fetch('/api/skydive/clear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ annotationsOnly: true }),
      }).then(async (response) => {
        const data = await safeJson(response)
        if (response.ok && data.ok) setHost(data)
      }).catch(() => { /* stale marks will be replaced by the next host poll */ })
    }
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
        if (!stopped) {
          // Collapsed or hidden HUDs need far fewer host-state polls; hotkeys
          // and session updates use their own SSE/subscription channels.
          const delay = typeof document !== 'undefined' && document.hidden
            ? 5000
            : (expandedRef.current ? 900 : 2500)
          timer = setTimeout(poll, delay)
        }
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

  // Default computer-use speed on: on first mount switch DSH's operation
  // animations to their static mode (border + virtual pointer stay visible,
  // animation holds/cooldowns are skipped). A local marker records that this
  // default has been applied, so an explicit opt-out is never overwritten.
  useEffect(() => {
    let cancelled = false
    let off = () => {}
    const hasMarker = () => {
      try { return localStorage.getItem(CUA_STATIC_DEFAULT_KEY) === '1' } catch { return false }
    }
    const markApplied = () => {
      try { localStorage.setItem(CUA_STATIC_DEFAULT_KEY, '1') } catch { /* ignore */ }
    }
    const attempt = () => {
      if (cancelled || hasMarker()) return
      let current = null
      try { current = props.readCuaAnimationBlocked?.() } catch { current = null }
      if (typeof current !== 'boolean') return
      if (current === true) {
        markApplied()
        setCuaAnimationsBlocked(true)
        return
      }
      void Promise.resolve(props.setCuaAnimationBlocked?.(true)).then((result) => {
        if (cancelled || !result?.ok) return
        markApplied()
        setCuaAnimationsBlocked(true)
      }).catch(() => {})
    }
    attempt()
    try { off = props.subscribeCuaAnimation?.(attempt) || off } catch { /* optional DSH config form */ }
    const timer = setInterval(() => {
      if (cancelled || hasMarker()) { clearInterval(timer); return }
      attempt()
    }, 1500)
    return () => {
      cancelled = true
      clearInterval(timer)
      try { off?.() } catch { /* ignore */ }
    }
  }, [])

  useEffect(() => {
    if (!showSettings) return
    setCuaToggleError('')
    const refresh = () => {
      try {
        const value = props.readCuaAnimationBlocked?.()
        setCuaAnimationsBlocked(typeof value === 'boolean' ? value : null)
      } catch { setCuaAnimationsBlocked(null) }
    }
    refresh()
    let off = () => {}
    try { off = props.subscribeCuaAnimation?.(refresh) || off } catch { /* optional DSH config form */ }
    return () => { try { off?.() } catch { /* ignore */ } }
  }, [showSettings])

  useEffect(() => {
    setVoiceSupported(Boolean(props.voice?.available))
  }, [props.voice])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const response = await fetch('/api/skydive/realtime/status')
        const data = await safeJson(response)
        if (cancelled || !response.ok || !data.ok) return
        setGeminiStatus(data)
        if (showSettings && !geminiDraftInitRef.current) {
          geminiDraftInitRef.current = true
          if (data.defaultModel || data.model) setGeminiModelDraft(data.defaultModel || data.model)
          if (typeof data.voice === 'string') setGeminiVoiceDraft(data.voice)
        }
      } catch { /* status is best-effort */ }
    })()
    return () => { cancelled = true }
  }, [showSettings, expanded, host?.revision, realtimeActive])

  // Full-duplex is the default operating mode: expanding the HUD with a configured key starts listening automatically.
  useEffect(() => {
    if (!expanded || !host || privacyMode) return undefined
    if (realtimeActiveRef.current || autoStartingRealtimeRef.current) return undefined
    if (realtimeManualStopRef.current) return undefined
    if (!geminiStatus?.configured) return undefined
    autoStartingRealtimeRef.current = true
    Promise.resolve(startRealtime()).finally(() => { autoStartingRealtimeRef.current = false })
    return undefined
  }, [expanded, host, privacyMode, geminiStatus?.configured, realtimeActive])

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

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError('')
    try {
      const response = await fetch('/api/skydive/history', { cache: 'no-store' })
      const data = await safeJson(response)
      if (!response.ok || !data.ok || !Array.isArray(data.commands)) {
        throw new Error(data.message || `读取最近发令失败（HTTP ${response.status}）`)
      }
      setHistory(data.commands)
    } catch (error) {
      setHistoryError(String(error?.message || error))
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  const clearHistory = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError('')
    try {
      const response = await fetch('/api/skydive/history', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) throw new Error(data.message || `清除记录失败（HTTP ${response.status}）`)
      setHistory(Array.isArray(data.commands) ? data.commands : [])
    } catch (error) {
      setHistoryError(String(error?.message || error))
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  const refreshPilotStats = useCallback(async () => {
    try {
      const response = await fetch('/api/skydive/pilot/stream')
      if (!response.ok) return
      const data = await safeJson(response)
      if (data?.last?.stats) setPilotStats(data.last.stats)
      if (typeof data?.historyLength === 'number') setPilotHistoryLength(data.historyLength)
    } catch { /* telemetry is best-effort */ }
  }, [])
  const clearPilotHistory = useCallback(async () => {
    try {
      const response = await fetch('/api/skydive/pilot/history', { method: 'DELETE' })
      if (!response.ok) return
      setPilotHistoryLength(0)
      say('已清空快引擎对话上下文～', 'done')
    } catch { /* best-effort */ }
  }, [say])
  const warmPilotContext = useCallback((withScreen = true) => {
    if (hostRef.current?.settings?.privacyMode === true) return
    try {
      void fetch('/api/skydive/pilot/prewarm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ withScreen: withScreen === true, withState: true }),
      }).catch(() => {})
    } catch { /* prewarm is best-effort */ }
  }, [])

  function stopRealtimePlayback(session) {
    if (!session) return
    for (const source of session.playbackSources || []) {
      try { source.stop() } catch { /* already ended */ }
    }
    try { session.playbackSources?.clear?.() } catch { /* ignore */ }
    session.nextPlayTime = 0
  }

  function interruptRealtimeOutput() {
    const session = realtimeSessionRef.current
    if (!session) return false
    stopRealtimePlayback(session)
    setRealtimeAssistantText('')
    setRealtimeNote('已打断，鲸鱼娘在听…')
    return true
  }

  async function playRealtimeAudioChunk(session, base64) {
    if (!session || session.stopped || !base64) return
    const AudioCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioCtor) return
    if (!session.playbackCtx) {
      try { session.playbackCtx = new AudioCtor({ sampleRate: 24000 }) } catch { session.playbackCtx = new AudioCtor() }
      try { await session.playbackCtx.resume?.() } catch { /* ignore */ }
      session.nextPlayTime = session.playbackCtx.currentTime + 0.03
    }
    const ctx = session.playbackCtx
    if (!ctx || session.stopped) return
    if (ctx.state === 'suspended') { try { void ctx.resume?.() } catch { /* ignore */ } }
    let binary
    try { binary = atob(String(base64)) } catch { return }
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const usable = bytes.length - (bytes.length % 2)
    if (usable <= 0) return
    const view = new DataView(bytes.buffer, bytes.byteOffset, usable)
    const samples = usable / 2
    const floats = new Float32Array(samples)
    for (let i = 0; i < samples; i += 1) floats[i] = view.getInt16(i * 2, true) / 32768
    const buffer = ctx.createBuffer(1, samples, 24000)
    buffer.copyToChannel(floats, 0)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    const now = ctx.currentTime
    if (session.nextPlayTime < now) session.nextPlayTime = now + 0.02
    try { source.start(session.nextPlayTime) } catch { return }
    session.nextPlayTime += buffer.duration
    session.playbackSources.add(source)
    source.onended = () => { try { session.playbackSources.delete(source) } catch { /* ignore */ } }
  }

  async function pumpRealtimeAudio(session) {
    if (!session || session.stopped || session.audioSending) return
    session.audioSending = true
    try {
      while (!session.stopped && session.audioQueue.length > 0) {
        const bytes = session.audioQueue.shift()
        const response = await fetch('/api/skydive/realtime/audio', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ audioBase64: bytesToBase64(bytes) }),
          signal: session.audioAbort.signal,
        })
        if (!response.ok) {
          let data = {}
          try { data = await safeJson(response) } catch { /* ignore */ }
          if (!session.stopped && response.status !== 409) setRealtimeNote(data.message || `音频发送失败（HTTP ${response.status}）`)
        }
      }
    } catch (error) {
      if (!session.stopped && error?.name !== 'AbortError') setRealtimeNote(`音频发送失败：${String(error?.message || error)}`)
    } finally {
      session.audioSending = false
      if (!session.stopped && session.audioQueue.length > 0) void pumpRealtimeAudio(session)
    }
  }

  function queueRealtimeAudio(session, bytes) {
    if (!session || session.stopped) return
    session.audioQueue.push(bytes)
    if (session.audioQueue.length > 8) session.audioQueue.splice(0, session.audioQueue.length - 6)
    if (!session.audioSending) void pumpRealtimeAudio(session)
  }

  async function cleanupRealtimeSession(session, { notifyServer = false, announce = false, reason = 'user' } = {}) {
    if (!session || session.stopped) return
    session.stopped = true
    if (realtimeSessionRef.current === session) realtimeSessionRef.current = null
    realtimeActiveRef.current = false
    try { session.eventsAbort?.abort?.() } catch { /* ignore */ }
    try { session.audioAbort?.abort?.() } catch { /* ignore */ }
    try { await session.mic?.stop?.() } catch { /* ignore */ }
    stopRealtimePlayback(session)
    const ctx = session.playbackCtx
    session.playbackCtx = null
    if (ctx) { try { await ctx.close?.() } catch { /* ignore */ } }
    session.audioQueue = []
    setRealtimeActive(false)
    setRealtimeReady(false)
    setRealtimeNote('')
    setRealtimeUserText('')
    setRealtimeAssistantText('')
    if (notifyServer) {
      try {
        await fetch('/api/skydive/realtime/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      } catch { /* ignore */ }
    }
    if (announce) {
      setPhase('idle')
      const text = reason === 'privacy' || reason === 'switch' || reason === 'session-switched'
        ? ''
        : (reason === 'upstream-closed' ? '全双工连接断了，点一下「全双工」可以重连～' : '全双工已停，鲸鱼娘待命～')
      if (text) say(text, 'idle')
    }
  }

  async function stopRealtime(reason = 'user') {
    if (reason === 'user') realtimeManualStopRef.current = true
    const session = realtimeSessionRef.current
    if (!session) {
      realtimeActiveRef.current = false
      setRealtimeActive(false)
      setRealtimeReady(false)
      return
    }
    await cleanupRealtimeSession(session, {
      notifyServer: true,
      announce: !['switch', 'privacy', 'session-switched'].includes(reason),
      reason,
    })
  }
  realtimeStopRef.current = stopRealtime

  function handleRealtimeEvent(session, event) {
    if (!session || session.stopped || realtimeSessionRef.current !== session || !event) return
    if (event.type === 'snapshot') {
      if (event.active) {
        setRealtimeNote(event.ready ? `全双工已连接 · ${event.model || 'Gemini Live'}` : '正在连接 Gemini Live…')
        if (event.ready) setRealtimeReady(true)
      }
      return
    }
    if (event.type === 'starting') {
      setRealtimeNote('正在连接 Gemini Live…')
    } else if (event.type === 'ready') {
      setRealtimeReady(true)
      setRealtimeNote(`全双工已连接 · ${event.model || 'Gemini Live'}`)
      setPhase('listening')
      say('全双工连上啦，船长直接说，我边听边看屏幕，随时可以打断我～', 'listening')
    } else if (event.type === 'audio') {
      void playRealtimeAudioChunk(session, event.data)
    } else if (event.type === 'interrupted') {
      stopRealtimePlayback(session)
      setRealtimeAssistantText('')
      setRealtimeNote('已打断，鲸鱼娘在听…')
    } else if (event.type === 'activity-start') {
      setRealtimeUserText('')
    } else if (event.type === 'user-transcript' && event.text) {
      setRealtimeUserText(prev => prev + event.text)
    } else if (event.type === 'assistant-transcript' && event.text) {
      setRealtimeAssistantText(prev => prev + event.text)
    } else if (event.type === 'tool-start') {
      setRealtimeNote(`鲸鱼娘正在调用 ${event.name}…`)
    } else if (event.type === 'tool-result') {
      setRealtimeNote(event.ok ? '工具已执行，继续听船长说～' : `工具失败：${event.response?.message || event.name}`)
    } else if (event.type === 'delegated') {
      setRealtimeNote(event.ok ? '已交给 DSH Computer Use，大副接手了' : `委托失败：${event.message || ''}`)
    } else if (event.type === 'turn-complete') {
      setRealtimeNote(`全双工已连接 · 第 ${event.turns || 0} 轮`)
      setPhase('listening')
    } else if (event.type === 'warning') {
      setRealtimeNote(event.message || '实时连接提醒')
    } else if (event.type === 'error') {
      setRealtimeNote(`出错：${event.message || event.code}`)
      say(`全双工出错了：${event.message || event.code}`, 'error')
    } else if (event.type === 'stopped') {
      const announce = !['user', 'privacy', 'switch', 'session-switched', 'plugin-dispose'].includes(event.reason)
      void cleanupRealtimeSession(session, { notifyServer: false, announce, reason: event.reason || 'stopped' })
    }
  }

  async function startRealtime() {
    if (privacyMode) {
      say('隐私模式已开启，麦克风和看屏都关着；先关掉隐私模式再开全双工～', 'idle')
      return
    }
    if (!hostRef.current) {
      say('鲸鱼娘领航后端还没连接，稍等一下再开全双工～', 'idle')
      return
    }
    if (realtimeActiveRef.current) return
    realtimeManualStopRef.current = false
    pilotStopSpeechRef.current?.()
    if (continuousRef.current) { try { await continuousStopRef.current?.('switch') } catch { /* ignore */ } }
    const activeRec = recRef.current
    if (activeRec) {
      recRef.current = null
      voiceCancelledRef.current = true
      try { activeRec.cancel?.() } catch { /* ignore */ }
      setListening(false)
    }
    const session = {
      stopped: false,
      eventsAbort: new AbortController(),
      audioAbort: new AbortController(),
      audioQueue: [],
      audioSending: false,
      backgroundAudio: null,
      playbackCtx: null,
      playbackSources: new Set(),
      nextPlayTime: 0,
      mic: null,
    }
    session.mic = new ContinuousPcmCapture({ onChunk: bytes => queueRealtimeAudio(session, bytes) })
    realtimeSessionRef.current = session
    realtimeActiveRef.current = true
    setRealtimeActive(true)
    setRealtimeReady(false)
    setRealtimeUserText('')
    setRealtimeAssistantText('')
    setRealtimeNote('正在连接 Gemini Live…')
    setPhase('listening')
    say('全双工连接中，鲸鱼娘马上开始听～', 'working')
    const withScreen = hostRef.current?.settings?.captureEnabled !== false && hostRef.current?.settings?.privacyMode !== true
    const eventPump = (async () => {
      const response = await fetch('/api/skydive/realtime/events', { signal: session.eventsAbort.signal })
      if (!response.ok || !response.body) {
        let data = {}
        try { data = await safeJson(response) } catch { /* ignore */ }
        throw new Error(data.message || `事件流连接失败（HTTP ${response.status}）`)
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (!session.stopped) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index = buffer.indexOf('\n')
        while (index >= 0) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          index = buffer.indexOf('\n')
          if (!line) continue
          let event
          try { event = JSON.parse(line) } catch { continue }
          handleRealtimeEvent(session, event)
        }
      }
      if (!session.stopped) throw new Error('全双工事件流已结束')
    })().catch((error) => {
      if (session.stopped || error?.name === 'AbortError') return
      setRealtimeNote(`全双工事件连接中断：${String(error?.message || error)}`)
      void cleanupRealtimeSession(session, { notifyServer: true, announce: true, reason: 'event-stream-closed' })
    })
    session.eventPump = eventPump
    try {
      const response = await fetch('/api/skydive/realtime/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: currentId || null, withScreen, greet: true }),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) throw new Error(data.message || `全双工启动失败（HTTP ${response.status}）`)
    } catch (error) {
      setRealtimeNote(String(error?.message || error))
      say(`全双工启动失败：${String(error?.message || error)}`, 'error')
      await cleanupRealtimeSession(session, { notifyServer: true, announce: false })
      setPhase('idle')
      return
    }
    try {
      await session.mic.start()
    } catch (error) {
      say(mapMicrophoneError(error), 'error')
      await cleanupRealtimeSession(session, { notifyServer: true, announce: false })
      setPhase('idle')
    }
  }

  async function toggleRealtime() {
    if (realtimeActiveRef.current) {
      await stopRealtime('user')
    } else {
      await startRealtime()
    }
  }
  realtimeToggleRef.current = toggleRealtime
  useEffect(() => {
    if (showPilot) void refreshPilotStats()
  }, [showPilot, refreshPilotStats])

  const composePilotHandoff = useCallback(() => {
    const base = pilotHandoffQuestionRef.current.trim()
    if (!base) return ''
    const context = pilotHandoffContextRef.current.trim()
    if (!context) return base
    return `${base}\n\n【快引擎已尝试或已完成的步骤（请在此基础上继续，不要重复已成功的动作）】\n${context}\n\n请继续完成原任务。`
  }, [])

  const askPilot = useCallback(async (mode = 'answer', options = {}) => {
    if (pilotBusyRef.current) {
      pilotAbortRef.current?.abort()
      return
    }
    const question = String(options.text ?? pilotDraft).trim()
    if (!question) return
    pilotStopSpeechRef.current?.()
    let finalForSpeech = ''
    let speechPending = ''
    let streamSpeechStarted = false
    let spokenDeltaSource = ''
    let handoffPending = false
    const queueSpeechPieces = raw => {
      let rest = String(raw || '').replace(/\s+/g, ' ').trim()
      if (!rest || typeof pilotSpeakRef.current !== 'function') return
      while (rest.length > 0) {
        let cut = Math.min(160, rest.length)
        if (rest.length > 160) {
          const window = rest.slice(0, 160)
          const boundary = Math.max(window.lastIndexOf('，'), window.lastIndexOf(','), window.lastIndexOf('、'), window.lastIndexOf(' '), window.lastIndexOf(':：'))
          if (boundary >= 80) cut = boundary + 1
        }
        const piece = rest.slice(0, cut)
        rest = rest.slice(piece.length)
        void pilotSpeakRef.current(piece, { append: streamSpeechStarted })
        streamSpeechStarted = true
      }
    }
    const drainSpeech = () => {
      while (speechPending) {
        const match = speechPending.match(/^[\s\S]*?(?:[。！？!?；;\n]|[.!?](?=\s|$))/)
        if (!match) break
        const sentence = match[0]
        speechPending = speechPending.slice(sentence.length)
        queueSpeechPieces(sentence)
      }
    }
    pilotHandoffQuestionRef.current = question
    pilotHandoffContextRef.current = ''
    setPilotHandoff(false)
    const controller = new AbortController()
    pilotAbortRef.current = controller
    pilotBusyRef.current = true
    setPilotBusy(true)
    setPilotText('')
    setPilotError('')
    setPilotMeta(null)
    setPilotAction('')
    try {
      const response = await fetch('/api/skydive/pilot/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: question, withScreen: options.withScreen ?? pilotWithScreen, mode }),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        let data = {}
        try { data = await safeJson(response) } catch { /* ignore */ }
        throw new Error(data.message || `快答接口不可用（HTTP ${response.status}）`)
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let acc = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index = buffer.indexOf('\n')
        while (index >= 0) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          index = buffer.indexOf('\n')
          if (!line) continue
          let event
          try { event = JSON.parse(line) } catch { continue }
          if (event.type === 'delta') {
            const deltaText = String(event.delta || '')
            acc += deltaText
            setPilotText(acc)
            if (options.autoSpeak && deltaText) {
              spokenDeltaSource += deltaText
              speechPending += deltaText
              drainSpeech()
            }
          } else if (event.type === 'action') {
            setPilotAction(`正在执行本机秒办${event.total > 1 ? ` (${event.index}/${event.total})` : ''}：${event.utterance}…`)
          } else if (event.type === 'desktop-action') {
            setPilotAction(`正在执行桌面动作${event.total > 1 ? ` (${event.index}/${event.total})` : ''}：${event.description || event.action?.kind || '操作'}…`)
          } else if (event.type === 'done') {
            const finalText = String(event.text || acc)
            if (options.autoSpeak && finalText.length > spokenDeltaSource.length && finalText.startsWith(spokenDeltaSource)) {
              const extra = finalText.slice(spokenDeltaSource.length)
              spokenDeltaSource = finalText
              speechPending += extra
              drainSpeech()
            }
            acc = finalText
            finalForSpeech = acc
            setPilotText(acc)
            setPilotMeta(event)
            const steps = Array.isArray(event.executed)
              ? event.executed.map(item => `${item.index ? `${item.index}. ` : ''}${item.utterance} → ${item.result || '完成'}`).join('\n')
              : ''
            pilotHandoffContextRef.current = [steps ? `已执行步骤：\n${steps}` : '', event.handoffReason ? `快引擎交接原因：${event.handoffReason}` : ''].filter(Boolean).join('\n')
            const needsHandoff = event.handoff === true || event.handoffRecommended === true || event.budgetExceeded === true
            setPilotHandoff(needsHandoff)
            if (needsHandoff) handoffPending = true
            if (Array.isArray(event.actions) && event.actions.length > 0) {
              setPilotAction(`已执行：${event.actions.map(item => `${item.utterance} → ${item.result || '完成'}`).join('；')}`)
            } else if (event.action?.utterance) {
              setPilotAction(`已执行：${event.action.utterance} → ${event.action.result || '完成'}`)
            }
            say(`快答完成啦，${event.elapsedMs ?? '…'}ms～`, 'done')
          } else if (event.type === 'error') {
            setPilotError(String(event.message || '快答失败'))
            const steps = Array.isArray(event.executed)
              ? event.executed.map(item => `${item.index ? `${item.index}. ` : ''}${item.utterance} → ${item.result || '完成'}`).join('\n')
              : ''
            if (steps) pilotHandoffContextRef.current = `已执行步骤：\n${steps}\n快引擎错误：${event.code || 'error'} ${event.message || ''}`.trim()
            if (event.handoff === true) {
              setPilotHandoff(true)
              handoffPending = true
            }
          }
        }
      }
    } catch (error) {
      if (error?.name !== 'AbortError') setPilotError(String(error?.message || error))
    } finally {
      pilotBusyRef.current = false
      pilotAbortRef.current = null
      setPilotBusy(false)
      void refreshPilotStats()
    }
    if (options.autoSpeak) {
      const tail = speechPending.trim()
      if (streamSpeechStarted) {
        if (tail) queueSpeechPieces(tail)
      } else if (finalForSpeech && typeof pilotSpeakRef.current === 'function') {
        void pilotSpeakRef.current(finalForSpeech)
      }
    }
    if (options.autoHandoff === true && handoffPending) {
      pilotStopSpeechRef.current?.()
      const handoffPrompt = composePilotHandoff()
      setShowPilot(false)
      try {
        const accepted = await sendRef.current?.(handoffPrompt, {
          keepDraft: true,
          includeSystemPrompt: true,
          ...(options.fromContinuous === true ? { fromContinuous: true } : {}),
        })
        if (accepted === false) {
          setPilotError('快引擎需要交接给 DSH 继续，但当前会话未接受。')
          setShowPilot(true)
        } else {
          setPilotError('')
        }
      } catch (error) {
        setPilotError(String(error?.message || error))
        setShowPilot(true)
      }
    }
    return finalForSpeech
  }, [pilotDraft, pilotWithScreen, say, refreshPilotStats, composePilotHandoff])
  pilotAskRef.current = askPilot

  const openAccessibilitySettings = useCallback(async () => {
    try {
      await fetch('/api/skydive/command', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'pilot-ui', text: '打开辅助功能设置', displayText: '打开辅助功能设置', mode: 'queue' }),
      })
    } catch { /* best effort */ }
  }, [])

  const stopPilotSpeech = useCallback(() => {
    const session = pilotSpeechSessionRef.current
    pilotSpeechSessionRef.current = null
    if (session) {
      session.cancelled = true
      try { session.controller?.abort() } catch { /* ignore */ }
    }
    try { pilotSpeakAbortRef.current?.abort?.() } catch { /* ignore */ }
    try { void pilotAudioCtxRef.current?.close?.() } catch { /* ignore */ }
    pilotSpeakAbortRef.current = null
    pilotAudioCtxRef.current = null
    pilotSpeechQueueRef.current = []
    setPilotSpeaking(false)
  }, [])
  pilotStopSpeechRef.current = stopPilotSpeech

  const handoffPilot = useCallback(async () => {
    const question = composePilotHandoff()
    if (!question) return
    setPilotHandoff(false)
    stopPilotSpeech()
    setShowPilot(false)
    try {
      await sendRef.current?.(question, { keepDraft: true, includeSystemPrompt: true })
    } catch (error) {
      setPilotError(String(error?.message || error))
      setShowPilot(true)
    }
  }, [stopPilotSpeech, composePilotHandoff])

  const speakPilot = useCallback(async (textOverride = null, options = {}) => {
    const override = typeof textOverride === 'string' ? textOverride.trim() : ''
    if (!override && pilotSpeechSessionRef.current) {
      stopPilotSpeech()
      return
    }
    const text = override || pilotText.trim()
    if (!text) return
    const append = options.append === true
    if (append && pilotSpeechSessionRef.current) {
      pilotSpeechQueueRef.current.push(text.slice(0, 500))
      return
    }
    if (!append && pilotSpeechSessionRef.current) {
      stopPilotSpeech()
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const AudioCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioCtor) {
      setPilotSpeechNote('语音合成不可用：当前环境不支持音频播放')
      return
    }
    const session = { cancelled: false, controller: null }
    pilotSpeechSessionRef.current = session
    pilotSpeechQueueRef.current = [text.slice(0, 500)]
    setPilotSpeaking(true)
    let audioCtx = null
    let nextTime = 0
    let anyAudio = false
    try {
      audioCtx = new AudioCtor()
      pilotAudioCtxRef.current = audioCtx
      try { await audioCtx.resume?.() } catch { /* ignore */ }
      nextTime = audioCtx.currentTime + 0.05
      while (!session.cancelled && pilotSpeechQueueRef.current.length > 0) {
        const chunk = String(pilotSpeechQueueRef.current.shift() || '').trim()
        if (!chunk) continue
        const controller = new AbortController()
        session.controller = controller
        pilotSpeakAbortRef.current = controller
        setPilotSpeechNote('正在合成语音…')
        try {
          const response = await fetch('/api/skydive/pilot/speak', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: chunk.slice(0, 500) }),
            signal: controller.signal,
          })
          if (!response.ok || !response.body) {
            let data = {}
            try { data = await safeJson(response) } catch { /* ignore */ }
            throw new Error(data.message || `语音合成不可用（HTTP ${response.status}）`)
          }
          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          let sampleRate = 24000
          let pending = new Uint8Array(0)
          while (true) {
            const { done: streamDone, value } = await reader.read()
            if (streamDone) break
            buffer += decoder.decode(value, { stream: true })
            let index = buffer.indexOf('\n')
            while (index >= 0) {
              const line = buffer.slice(0, index).trim()
              buffer = buffer.slice(index + 1)
              index = buffer.indexOf('\n')
              if (!line) continue
              let event
              try { event = JSON.parse(line) } catch { continue }
              if (event.type === 'tts-start') {
                sampleRate = Number(event.sampleRate) || 24000
                setPilotSpeechNote(`正在朗读（${event.providerName || event.providerId || 'TTS'} · ${event.voice || '默认音色'}）…`)
              } else if (event.type === 'audio' && event.data) {
                const binary = atob(String(event.data))
                const bytes = new Uint8Array(binary.length)
                for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
                const merged = new Uint8Array(pending.length + bytes.length)
                merged.set(pending)
                merged.set(bytes, pending.length)
                const usable = merged.length - (merged.length % 2)
                pending = merged.slice(usable)
                if (usable === 0) continue
                const samples = usable / 2
                const view = new DataView(merged.buffer, merged.byteOffset, usable)
                const floats = new Float32Array(samples)
                for (let i = 0; i < samples; i += 1) floats[i] = view.getInt16(i * 2, true) / 32768
                const audioBuffer = audioCtx.createBuffer(1, samples, sampleRate)
                audioBuffer.copyToChannel(floats, 0)
                const source = audioCtx.createBufferSource()
                source.buffer = audioBuffer
                source.connect(audioCtx.destination)
                const now = audioCtx.currentTime
                if (nextTime < now) nextTime = now + 0.02
                source.start(nextTime)
                nextTime += audioBuffer.duration
                anyAudio = true
              } else if (event.type === 'tts-done') {
                setPilotSpeechNote('正在播放语音…')
              } else if (event.type === 'tts-error') {
                setPilotSpeechNote(`语音合成失败：${event.message || event.code || '未知错误'}`)
              }
            }
          }
        } catch (error) {
          if (error?.name !== 'AbortError' && !session.cancelled) setPilotSpeechNote(`语音合成不可用：${String(error?.message || error)}`)
        } finally {
          if (pilotSpeakAbortRef.current === controller) pilotSpeakAbortRef.current = null
        }
      }
      if (!session.cancelled && anyAudio) {
        const remainingMs = Math.max(0, nextTime - audioCtx.currentTime) * 1000
        if (remainingMs > 0) await new Promise(resolve => setTimeout(resolve, Math.min(remainingMs + 100, 30000)))
        if (!session.cancelled) setPilotSpeechNote('朗读完成～')
      }
    } catch (error) {
      if (!session.cancelled) setPilotSpeechNote(`语音合成不可用：${String(error?.message || error)}`)
    } finally {
      if (pilotAudioCtxRef.current === audioCtx) {
        try { await audioCtx?.close?.() } catch { /* ignore */ }
        pilotAudioCtxRef.current = null
      }
      if (pilotSpeechSessionRef.current === session) {
        pilotSpeechSessionRef.current = null
        pilotSpeechQueueRef.current = []
        setPilotSpeaking(false)
      }
    }
  }, [pilotText, stopPilotSpeech])
  pilotSpeakRef.current = speakPilot

  useEffect(() => {
    if (!showPilot) return undefined
    let cancelled = false
    ;(async () => {
      try {
        const response = await fetch('/api/skydive/screen-state')
        const data = await safeJson(response)
        if (!cancelled && response.ok && data.ok) setPilotDevice(data.state || null)
      } catch { /* local state card is best effort */ }
    })()
    return () => { cancelled = true }
  }, [showPilot])

  useEffect(() => {
    historyOpenRef.current = showHistory
    if (showHistory) void loadHistory()
  }, [showHistory, loadHistory])

  const stopTask = useCallback(async (takeover = false) => {
    const wasActive = Boolean(skydiveActiveRef.current || phaseRef.current === 'working' || phaseRef.current === 'starting')
    setTaskActiveState(false)
    doneByWhaleRef.current = true
    setPhase(takeover ? 'paused' : 'idle')
    say(takeover ? '船长接管啦～鲸鱼娘先停手，需要我再叫我。' : '已停舵，船长！')
    if (!wasActive) return
    const result = await propsRef.current.cancel()
    if (historyOpenRef.current) void loadHistory()
    if (!result?.ok) say(`停舵信号没送达：${result?.message || '未知错误'}`, 'error')
  }, [say, setTaskActiveState, loadHistory])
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
    // Continuous follow sends the full pilot prompt once per session; later
    // utterances in the same run are plain transcripts (still steered while
    // the agent is running). Manual messages keep the complete prompt.
    const plainContinuousMessage = options.fromContinuous === true && options.includeSystemPrompt !== true
    const prompt = plainContinuousMessage
      ? text
      : buildSkydivePrompt(text, hostRef.current.settings, {
        running: steering,
        privacyMode: hostRef.current.settings?.privacyMode === true,
      })
    const result = await propsRef.current.prompt(prompt, steering ? 'steer' : 'queue', text)
    sendingRef.current = false
    setSending(false)
    if (!result?.ok) {
      doneByWhaleRef.current = true
      say(`指令没送到：${result?.message || '会话没有接受'}`, 'error')
      return false
    }
    if (result.value?.quick?.message) {
      // Local instant commands (open app / URL, mute, volume) already ran in
      // the host without waking the model or DSH Computer Use.
      sentAtRef.current = Date.now()
      doneByWhaleRef.current = true
      setTaskActiveState(false)
      if (options.keepDraft !== true) {
        setDraft('')
        if (textareaRef.current) textareaRef.current.style.height = '37px'
      }
      if (historyOpenRef.current) void loadHistory()
      say(result.value.quick.message, 'done')
      return true
    }
    sentAtRef.current = Date.now()
    if (historyOpenRef.current) void loadHistory()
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
  }, [hostError, say, setTaskActiveState, loadHistory])
  async function sendRealtimeTyped() {
    const text = draftRef.current.trim()
    if (!text) return
    if (!realtimeActiveRef.current) {
      say('先点麦克风开启 Gemini 全双工，再打字给鲸鱼娘～', 'idle')
      return
    }
    try {
      const response = await fetch('/api/skydive/realtime/text', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 4000) }),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) throw new Error(data.message || `发送失败（HTTP ${response.status}）`)
      setDraft('')
      if (textareaRef.current) textareaRef.current.style.height = '37px'
    } catch (error) {
      say(`全双工文字发送失败：${String(error?.message || error)}`, 'error')
    }
  }
  sendRef.current = sendRealtimeTyped

  const toggleExpanded = useCallback(() => {
    setExpanded(v => {
      const next = !v
      if (next) {
        realtimeManualStopRef.current = false
        autoStartingRealtimeRef.current = false
      }
      return next
    })
  }, [])

  // Keyboard: in-app Ctrl+Space toggles; double Esc while expanded means stop/takeover.
  useEffect(() => {
    function onKeyDown(event) {
      if (recordingHotkeyRef.current) return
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
      if (realtimeActiveRef.current && typeof patch?.captureEnabled === 'boolean') {
        try {
          await fetch('/api/skydive/realtime/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ withScreen: patch.captureEnabled !== false }),
          })
        } catch { /* realtime stream continues with voice */ }
      }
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

  const saveGeminiConfig = useCallback(async () => {
    setGeminiSaving(true)
    setGeminiNotice('')
    try {
      const response = await fetch('/api/skydive/realtime/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          apiKey: geminiKeyDraft.trim(),
          model: geminiModelDraft.trim(),
          voice: geminiVoiceDraft.trim(),
        }),
      })
      const data = await safeJson(response)
      if (!response.ok || !data.ok) throw new Error(data.message || `Gemini 配置保存失败（HTTP ${response.status}）`)
      setGeminiStatus(data.status || { configured: data.configured !== false, model: data.model, voice: data.voice })
      setGeminiKeyDraft('')
      if (typeof data.model === 'string') setGeminiModelDraft(data.model)
      if (typeof data.voice === 'string') setGeminiVoiceDraft(data.voice)
      setGeminiNotice(data.message || 'Gemini 配置已保存。')
      realtimeManualStopRef.current = false
      say(data.configured === false ? 'Gemini 配置已保存，记得填写 API Key 才能开启全双工～' : 'Gemini 配置已保存，点底部「全双工」就能开始～', 'idle')
    } catch (error) {
      const message = String(error?.message || error)
      setGeminiNotice(message)
      say(`Gemini 配置保存失败：${message}`, 'error')
    } finally {
      setGeminiSaving(false)
    }
  }, [geminiKeyDraft, geminiModelDraft, geminiVoiceDraft, say])

  const clearAnnotations = useCallback(async (annotationId) => {
    const targeted = typeof annotationId === 'string' && annotationId.length > 0
    try {
      const response = await fetch('/api/skydive/clear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(targeted ? { annotationId } : { annotationsOnly: true }),
      })
      const data = await safeJson(response)
      if (response.ok && data.ok) {
        setHost(data)
        const keep = ['working', 'starting', 'listening'].includes(phaseRef.current)
        say(targeted ? '已移除这条标注～' : '擦干净啦，船长～', keep ? undefined : phaseRef.current === 'done' ? 'done' : 'idle')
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
      warmPilotContext(hostRef.current?.settings?.captureEnabled !== false)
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
      if (pilotVoiceModeRef.current && typeof pilotAskRef.current === 'function') {
        setDraft('')
        const preview = composed.length > 26 ? `${composed.slice(0, 26)}…` : composed
        say(`听到“${preview}”，快引擎执行中～`, 'working')
        void pilotAskRef.current('act', {
          text: composed,
          withScreen: hostRef.current?.settings?.captureEnabled !== false,
          autoSpeak: true,
          autoHandoff: true,
        })
        return
      }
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
  }, [say, warmPilotContext])
  voiceFinishRef.current = finishVoice

  const startVoice = useCallback(async () => {
    if (hostRef.current?.settings?.privacyMode === true) {
      say('隐私模式已开启，麦克风关着；先在底部关掉隐私模式再说话～', 'idle')
      return
    }
    pilotStopSpeechRef.current?.()
    if (realtimeActiveRef.current) {
      await realtimeStopRef.current?.('switch')
      return
    }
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
          warmPilotContext(hostRef.current?.settings?.captureEnabled !== false)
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
        if (pilotVoiceModeRef.current && typeof pilotAskRef.current === 'function') {
          say(`听到“${preview}”，快引擎执行中～`, 'working')
          await pilotAskRef.current('act', {
            text,
            withScreen: hostRef.current?.settings?.captureEnabled !== false,
            autoSpeak: true,
            autoHandoff: true,
            fromContinuous: true,
            includeSystemPrompt: continuousFirstPromptRef.current,
          })
          continue
        }
        say(`听到“${preview}”，鲸鱼娘马上跟上～`, 'working')
        const includeSystemPrompt = continuousFirstPromptRef.current
        const accepted = await sendRef.current?.(text, {
          keepDraft: true,
          fromContinuous: true,
          includeSystemPrompt,
        })
        if (accepted && includeSystemPrompt) continuousFirstPromptRef.current = false
      }
    } finally {
      continuousBusyRef.current = false
      continuousAbortRef.current = null
    }
  }, [say, warmPilotContext])
  continuousPumpRef.current = pumpContinuous

  const startContinuous = useCallback(async () => {
    if (hostRef.current?.settings?.privacyMode === true) {
      say('隐私模式已开启，麦克风关着；先在底部关掉隐私模式再说话～', 'idle')
      return
    }
    if (realtimeActiveRef.current) {
      await realtimeStopRef.current?.('switch')
    }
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
      continuousFirstPromptRef.current = true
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

  const stopAllFromHotkey = useCallback(async () => {
    let acted = false
    if (realtimeActiveRef.current) {
      interruptRealtimeOutput()
      acted = true
    }
    if (continuousRef.current) {
      await continuousStopRef.current?.('user')
      acted = true
    }
    const capture = recRef.current
    if (capture) {
      recRef.current = null
      voiceCancelledRef.current = true
      try { capture.cancel?.() } catch { /* ignore */ }
      setListening(false)
      acted = true
    }
    try { voiceAbortRef.current?.abort?.() } catch { /* ignore */ }
    if (phaseRef.current === 'listening') setPhase('idle')
    if (skydiveActiveRef.current || ['working', 'starting'].includes(phaseRef.current)) {
      await stopRef.current?.(true)
      acted = true
    }
    if (!acted) say('当前没有正在进行的任务，鲸鱼娘在待命～', 'idle')
  }, [say])
  stopHotkeyRef.current = stopAllFromHotkey

  const toggleContinuous = useCallback(async () => {
    pilotStopSpeechRef.current?.()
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
        if (type === 'continuous' || type === 'single') void realtimeToggleRef.current?.()
        else if (type === 'stop') void stopHotkeyRef.current?.()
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
      if (data.type === 'continuous' || data.type === 'single') void realtimeToggleRef.current?.()
      else if (data.type === 'stop') void stopHotkeyRef.current?.()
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
    if (event.target.closest?.('button, [data-annotation-remove]')) return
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
      privacyMode: Boolean(settingsDraft.privacyMode),
      hotkeyContinuous: settingsDraft.hotkeyContinuous,
      hotkeySingle: settingsDraft.hotkeySingle,
      hotkeyStop: settingsDraft.hotkeyStop,
      ...(settingsDraft.privacyMode ? { captureEnabled: false } : {}),
    }, '记住啦，船长！以后就按这个习惯来～')
    if (ok) {
      setRecordingHotkey(null)
      setHotkeyNotice('')
      setShowSettings(false)
    }
  }, [settingsDraft, updateConfig])

  const setPrivacyMode = useCallback(async (value) => {
    if (value) {
      if (continuousRef.current) await continuousStopRef.current?.('privacy')
      const capture = recRef.current
      if (capture) {
        recRef.current = null
        voiceCancelledRef.current = true
        try { capture.cancel?.() } catch { /* ignore */ }
        setListening(false)
      }
      try { voiceAbortRef.current?.abort?.() } catch { /* ignore */ }
      await updateConfig({ privacyMode: true, captureEnabled: false }, '隐私模式已开启：看屏、预览和麦克风都关闭，只听你打字～')
    } else {
      await updateConfig({ privacyMode: false }, '隐私模式已关闭～需要看屏或说话时，再手动打开开关就行。')
    }
  }, [updateConfig])

  const style = position
    ? { left: `${position.x}px`, top: `${position.y}px` }
    : { left: '50%', top: '12px', transform: 'translateX(-50%)' }

  const statusText = continuous && !listening ? '持续跟航中' : listening ? MOOD_STATUS.listening : (MOOD_STATUS[mood] || MOOD_STATUS.idle)
  const activeStatus = active || listening || continuous || realtimeActive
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
    : privacyMode
      ? h('div', { className: 'sd-placeholder is-privacy', 'data-testid': 'skydive-privacy-shield' },
        h('div', { className: 'sd-ph-orb' }, h(Icon, { name: 'eyeOff', size: 21 })),
        h('strong', null, '隐私模式已开启'),
        h('span', null, '实时看屏、预览和麦克风都已关闭；鲸鱼娘只听你打字发令。'),
        h('button', { type: 'button', onClick: () => void setPrivacyMode(false) }, '关闭隐私模式'),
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
            h(AnnotationLayer, { annotations, width: frameMeta.width, height: frameMeta.height, onRemove: id => void clearAnnotations(id) }),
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
      false ? h('button', {
        type: 'button', className: cx('sd-icon-btn', showPilot && 'is-active'),
        'data-testid': 'skydive-pilot-toggle',
        'aria-label': 'DeepSeek 快答（流式）', title: 'DeepSeek 快答 · 直连流式',
        onClick: () => setShowPilot(v => {
          const next = !v
          if (next) { setShowSettings(false); setShowHistory(false) }
          return next
        }),
        onPointerDown: e => e.stopPropagation(),
      }, h(Icon, { name: 'sparkle', size: 17 })) : null,
      h('button', {
        type: 'button', className: cx('sd-icon-btn', showHistory && 'is-active'),
        'data-testid': 'skydive-history-toggle',
        'aria-label': '最近发令记录', title: '最近发令（仅本机文本记录）',
        onClick: () => setShowHistory(v => {
          const next = !v
          if (next) { setShowSettings(false); setShowPilot(false) }
          return next
        }),
        onPointerDown: e => e.stopPropagation(),
      }, h(Icon, { name: 'history', size: 17 })),
      h('button', {
        type: 'button', className: cx('sd-icon-btn', showSettings && 'is-active'),
        'data-testid': 'skydive-settings-toggle',
        'aria-label': '鲸鱼娘领航偏好设置', title: '偏好设置',
        onClick: () => setShowSettings(v => {
          const next = !v
          if (next) { setShowHistory(false); setShowPilot(false) }
          return next
        }),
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
        h('div', { className: 'sd-gemini-config', 'data-testid': 'skydive-gemini-config' },
          h('div', { className: 'sd-settings-title' }, 'Gemini Live 全双工', h('span')),
          h('label', { className: 'sd-field-label' },
            geminiStatus?.configured ? 'Gemini API Key（已配置，留空保持不变）' : 'Gemini API Key（必填）',
            h('input', {
              type: 'password',
              className: 'sd-input',
              'data-testid': 'skydive-gemini-key',
              value: geminiKeyDraft,
              autoComplete: 'off',
              spellCheck: false,
              placeholder: geminiStatus?.configured ? '已保存在本机，留空不修改' : '粘贴 Gemini API Key',
              onChange: e => setGeminiKeyDraft(e.target.value),
            }),
          ),
          h('div', { className: 'sd-settings-grid' },
            h('label', { className: 'sd-field-label' }, 'Gemini 模型',
              h('input', {
                className: 'sd-input',
                'data-testid': 'skydive-gemini-model',
                value: geminiModelDraft,
                placeholder: 'gemini-3.8-live',
                onChange: e => setGeminiModelDraft(e.target.value),
              }),
            ),
            h('label', { className: 'sd-field-label' }, '音色（可选）',
              h('input', {
                className: 'sd-input',
                'data-testid': 'skydive-gemini-voice',
                value: geminiVoiceDraft,
                placeholder: '默认音色',
                onChange: e => setGeminiVoiceDraft(e.target.value),
              }),
            ),
          ),
          h('div', { className: 'sd-settings-actions' },
            h('button', {
              type: 'button',
              className: 'sd-primary',
              'data-testid': 'skydive-gemini-save',
              disabled: geminiSaving,
              onClick: () => void saveGeminiConfig(),
            }, geminiSaving ? '保存中…' : '保存 Gemini 配置'),
          ),
          geminiNotice ? h('p', { className: 'sd-settings-note', role: 'status', 'data-testid': 'skydive-gemini-notice' }, geminiNotice) : null,
          h('p', { className: 'sd-settings-note' },
            'Key 只保存在本机 ~/.dsh/skydive/gemini.key（0600），不会回显到窗口或写入日志。保存后点底部「全双工」即可开始。',
          ),
        ),
        h('details', { className: 'sd-guide', 'data-testid': 'skydive-guide' },
          h('summary', null, '快速上手与自查（点开）'),
          h('ol', null,
            h('li', null, '先在右上角设置里填写 Gemini API Key 并保存；原生指针与窗口高亮由 DSH 的「显示操作动画」提供。想提升操作速度可在下方关闭「显示操作动画」，静态指针与窗口边框仍保留。'),
            h('li', null, '点底部「全双工」或麦克风即可开启 Gemini Live：持续听、看、说，随时打断；文字输入同样发送给全双工模型。'),
            h('li', null, '简单界面动作由原生助手直接执行；复杂/多步任务由 dsh_computer_use 委托 DSH Computer Use，完成后通过 skydive_report 回注语音汇报。'),
            h('li', null, '随时接管：点预览、双击 Esc、红色停止键，或在全局任意位置按停止快捷键（默认 ⇧⌘.）。'),
            h('li', null, '隐私模式关闭看屏、预览与麦克风；最近发令只在本机保存用户文本、模式与时间，不保存截图或音频。'),
            h('li', null, '「快」模式让模型在同一轮 cua_run_code 里批量完成连续可预测动作、减少播报/标注回合；打开 App/网址、静音、调音量等简单指令由本机秒办通道直接执行，不经过模型或 DSH CUA。'),
          ),
        ),
        h('div', { className: 'sd-cua-speed', 'data-testid': 'skydive-cua-speed' },
          h('div', { className: 'sd-cua-speed-title' }, '电脑操作提速'),
          typeof cuaAnimationsBlocked === 'boolean'
            ? h('label', { className: 'sd-check' },
              h('input', {
                type: 'checkbox',
                'data-testid': 'skydive-cua-animations-static',
                checked: cuaAnimationsBlocked,
                disabled: cuaToggleBusy,
                onChange: async (event) => {
                  const checked = event.target.checked
                  setCuaToggleBusy(true)
                  setCuaToggleError('')
                  try {
                    const result = await props.setCuaAnimationBlocked?.(checked)
                    if (result?.ok) {
                      try { localStorage.setItem(CUA_STATIC_DEFAULT_KEY, '1') } catch { /* ignore */ }
                      setCuaAnimationsBlocked(checked)
                    }
                    else setCuaToggleError(result?.message || '修改失败')
                  } catch (error) {
                    setCuaToggleError(String(error?.message || error))
                  } finally {
                    setCuaToggleBusy(false)
                  }
                },
              }),
              '关闭 DSH 操作动画（保留静态窗口边框与虚拟指针，减少动画等待与冷却）',
            )
            : h('div', { className: 'sd-settings-note', 'data-testid': 'skydive-cua-speed-unavailable' },
              '未检测到 DSH 自动电脑操作偏好；可在 DSH 偏好设置 → 自动电脑操作中关闭「显示操作动画」。',
            ),
          cuaToggleError ? h('p', { className: 'sd-hotkey-notice', role: 'status' }, `切换失败：${cuaToggleError}`) : null,
        ),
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
        h('div', { className: 'sd-hotkey-grid' },
          ['continuous', 'single', 'stop'].map(kind => {
            const settingKey = kind === 'continuous' ? 'hotkeyContinuous' : kind === 'single' ? 'hotkeySingle' : 'hotkeyStop'
            const otherKeys = kind === 'continuous' ? ['hotkeySingle', 'hotkeyStop'] : kind === 'single' ? ['hotkeyContinuous', 'hotkeyStop'] : ['hotkeyContinuous', 'hotkeySingle']
            const label = kind === 'continuous' ? '持续跟航全局快捷键（录制）' : kind === 'single' ? '单次说话全局快捷键（录制）' : '停止当前任务全局快捷键（录制）'
            const combo = settingsDraft[settingKey] || DEFAULT_HOTKEYS[kind]
            return h('label', { key: kind, className: cx('sd-field-label', kind === 'stop' && 'sd-hotkey-stop') },
              label,
              h('button', {
                type: 'button',
                className: cx('sd-hotkey-btn', recordingHotkey === kind && 'is-recording'),
                'data-testid': `skydive-hotkey-${kind}`,
                autoFocus: recordingHotkey === kind,
                onClick: () => {
                  setHotkeyNotice('')
                  setRecordingHotkey(current => current === kind ? null : kind)
                },
                onBlur: () => {
                  if (recordingHotkeyRef.current === kind) setRecordingHotkey(null)
                },
                onKeyDown: (event) => {
                  if (recordingHotkeyRef.current !== kind) return
                  event.preventDefault()
                  event.stopPropagation()
                  if (event.key === 'Escape') {
                    setRecordingHotkey(null)
                    setHotkeyNotice('')
                    return
                  }
                  const nextCombo = hotkeyFromKeyboardEvent(event)
                  if (!nextCombo) {
                    setHotkeyNotice('请按 Control/Option/Command 搭配字母、数字、Space、Period 或 F1–F12')
                    return
                  }
                  if (otherKeys.some(key => settingsDraft[key] === nextCombo)) {
                    setHotkeyNotice('全局快捷键需要不同的组合')
                    return
                  }
                  setSettingsDraft(value => ({ ...value, [settingKey]: nextCombo }))
                  setRecordingHotkey(null)
                  setHotkeyNotice('')
                },
              }, recordingHotkey === kind ? '请按下组合键…' : formatHotkeyCombo(combo)),
            )
          }),
        ),
        hotkeyNotice ? h('p', { className: 'sd-hotkey-notice', role: 'status' }, hotkeyNotice) : null,
        h('label', { className: 'sd-check' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'skydive-settings-privacy',
            checked: Boolean(settingsDraft.privacyMode),
            onChange: e => setSettingsDraft(v => ({ ...v, privacyMode: e.target.checked })),
          }),
          '隐私模式（保存后关闭看屏、预览和麦克风，只听打字发令）',
        ),
        h('label', { className: 'sd-check' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'skydive-settings-voice-autosend',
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
        h('p', { className: 'sd-settings-note', 'data-testid': 'skydive-native-cua-note' },
          '原生虚拟指针与窗口高亮由 DSH 自带的「自动电脑操作动画」提供（偏好设置 → 显示操作动画）；鲸鱼娘负责实时预览、语音与标注交互，不重复绘制系统指针。',
        ),
        h('p', { className: 'sd-settings-note', 'data-testid': 'skydive-hotkey-status' },
          hotkeyInfo?.message
            ? `全局快捷键：${hotkeyInfo.message}`
            : `全局快捷键：正在连接 ${formatHotkeyCombo(settingsDraft.hotkeyContinuous)}（持续跟航）/ ${formatHotkeyCombo(settingsDraft.hotkeySingle)}（单次说话）/ ${formatHotkeyCombo(settingsDraft.hotkeyStop)}（停止任务）…`,
        ),
        h('div', { className: 'sd-settings-auth' },
          h('button', {
            type: 'button',
            'data-testid': 'skydive-open-cua-settings',
            onClick: () => {
              const opened = props.openComputerUseSettings?.()
              if (!opened) say('请打开 插件 → 自动电脑操作 → 已保存的应用权限，把常用 App 设为“始终允许”～', 'idle')
            },
          }, '打开 DSH App 授权页'),
          h('span', null, 'DSH 按 App 保存「始终允许」：授权一次后跨会话生效；官方没有“所有 App 一键放行”的开关，插件保留 DSH 的授权层。'),
        ),
      )
      : null,
    showHistory
      ? h('div', { className: 'sd-history', 'aria-label': '最近发令', 'data-testid': 'skydive-history' },
        h('div', { className: 'sd-settings-title' }, '最近发令', h('span')),
        h('div', { className: 'sd-history-meta' },
          historyLoading ? '正在读取记录…' : `${history.length} / 40 条 · 仅本机保存文本、模式与时间，点一条放回输入框`,
        ),
        historyError ? h('div', { className: 'sd-history-error', role: 'status' }, `读取记录失败：${historyError}`) : null,
        (!historyLoading && !historyError && history.length === 0)
          ? h('div', { className: 'sd-history-empty' }, '还没有发令记录。发一条文字或语音指令后，这里会留下本地记录。')
          : null,
        history.length > 0
          ? h('div', { className: 'sd-history-list' },
            history.slice().reverse().map(entry => h('button', {
              type: 'button',
              key: entry.id,
              className: 'sd-history-item',
              'data-history-id': entry.id,
              title: '点击把这条指令放回输入框（不会自动发送）',
              onClick: () => {
                setDraft(entry.text)
                setShowHistory(false)
                setTimeout(() => textareaRef.current?.focus(), 0)
              },
            },
            h('span', { className: 'sd-history-mode' }, entry.quick ? '秒办' : entry.mode === 'steer' ? '转舵' : '发令'),
            h('span', { className: 'sd-history-text' }, entry.text),
            h('span', { className: cx('sd-history-status', entry.status === 'cancelled' && 'is-cancelled') },
              entry.status === 'cancelled' ? '已取消' : formatHistoryTime(entry.createdAt),
            ),
            )),
          )
          : null,
        h('div', { className: 'sd-settings-actions' },
          h('button', { type: 'button', 'data-testid': 'skydive-history-refresh', onClick: () => void loadHistory() }, '刷新'),
          h('button', { type: 'button', 'data-testid': 'skydive-history-clear', onClick: () => void clearHistory() }, '清除记录'),
          h('button', { type: 'button', onClick: () => setShowHistory(false) }, '收起'),
        ),
      )
      : null,
    false
      ? h('div', { className: 'sd-pilot', 'aria-label': 'DeepSeek 快答（流式）', 'data-testid': 'skydive-pilot-panel' },
        h('div', { className: 'sd-settings-title' }, 'DeepSeek 快答 · 流式', h('span')),
        h('div', { className: 'sd-pilot-meta', 'data-testid': 'skydive-pilot-meta' },
          pilotMeta
            ? `${pilotMeta.model || 'deepseek-flash'} · 推理 ${pilotMeta.reasoningEffort || 'low'} · 首字 ${pilotMeta.firstTokenMs ?? '…'}ms · 完成 ${pilotMeta.elapsedMs ?? '…'}ms${pilotMeta.usage?.outputTokens !== undefined ? ` · ${pilotMeta.usage.outputTokens} 输出 tokens` : ''}${pilotMeta.screen ? ` · 看屏 ${pilotMeta.screen.width}×${pilotMeta.screen.height}` : ''}`
            : '直连 ctx.llm.stream（DeepSeek，低推理强度），逐字返回，不经过 DSH Agent 回合。',
        ),
        h('div', { className: 'sd-pilot-stats', 'data-testid': 'skydive-pilot-stats' },
          pilotStats
            ? `累计 ${pilotStats.calls ?? 0} 次 · 成功 ${pilotStats.ok ?? 0} · 错误 ${pilotStats.errors ?? 0} · 平均首字 ${pilotStats.avgFirstTokenMs ?? '…'}ms${pilotStats.inputTokens !== undefined || pilotStats.outputTokens !== undefined ? ` · 输入 ${pilotStats.inputTokens ?? 0} / 输出 ${pilotStats.outputTokens ?? 0} tokens` : ''}${pilotStats.capture ? ` · 截图缓存 ${pilotStats.capture.cacheHits ?? 0}/${pilotStats.capture.captures ?? 0}` : ''}${pilotStats.lastError ? ` · 最近错误 ${pilotStats.lastError.code || 'failed'}` : ''} · 记忆 ${pilotHistoryLength} 条`
            : '累计遥测加载中…',
          h('button', {
            type: 'button', className: 'sd-link-btn sd-pilot-clear-history',
            'data-testid': 'skydive-pilot-clear-history',
            onClick: () => void clearPilotHistory(),
          }, '清空上下文'),
        ),
        pilotDevice ? h('div', { className: 'sd-pilot-device-row' },
          h('span', { className: 'sd-pilot-device', 'data-testid': 'skydive-pilot-state' },
            `前台：${pilotDevice.appName || '未知'}${pilotDevice.windowTitle ? `《${pilotDevice.windowTitle}》` : ''}`,
            pilotDevice.trusted === true
              ? h('span', { className: 'sd-trust ok' }, ' · 原生键鼠已授权')
              : h('span', { className: 'sd-trust warn' }, ' · 原生键鼠未授权（辅助功能）'),
          ),
          pilotDevice.trusted === true ? null : h('button', {
            type: 'button', className: 'sd-link-btn', 'data-testid': 'skydive-pilot-accessibility',
            onClick: () => void openAccessibilitySettings(),
          }, '打开辅助功能设置'),
        ) : null,
        h('div', { className: 'sd-pilot-output', 'data-testid': 'skydive-pilot-output' },
          pilotText || (pilotBusy ? '鲸鱼娘正在想…' : '输入问题后点「快问」，答案会逐字显示在这里。'),
        ),
        h('div', { className: 'sd-pilot-row' },
          h('textarea', {
            'data-testid': 'skydive-pilot-input',
            value: pilotDraft,
            rows: 2,
            maxLength: 2000,
            placeholder: '例如：用两句话解释什么是闭包？',
            onChange: e => setPilotDraft(e.target.value),
          }),
          h('button', {
            type: 'button',
            'data-testid': 'skydive-pilot-ask',
            disabled: !pilotBusy && !pilotDraft.trim(),
            onClick: () => void askPilot('answer'),
          }, pilotBusy ? '停止' : '快问'),
          h('button', {
            type: 'button',
            'data-testid': 'skydive-pilot-act',
            disabled: pilotBusy || !pilotDraft.trim(),
            title: '让 DeepSeek 看屏后直接执行本机快捷动作或原生桌面动作（最多 4 轮）',
            onClick: () => void askPilot('act'),
          }, '执行'),
        ),
        h('label', { className: 'sd-check' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'skydive-pilot-screen',
            checked: pilotWithScreen,
            onChange: e => setPilotWithScreen(e.target.checked),
          }),
          '看屏截图：把当前屏幕画面（不含 DSH 自身窗口）作为图片附件一起发给 DeepSeek 分析',
        ),
        h('label', { className: 'sd-check' },
          h('input', {
            type: 'checkbox',
            'data-testid': 'skydive-pilot-voice-mode',
            checked: pilotVoiceMode,
            onChange: e => setPilotVoiceMode(e.target.checked),
          }),
          '语音直连快引擎（默认实时）：单次语音与连续跟航识别的每句话直接交给「执行」动作循环并自动朗读；关闭则走原 DSH 草稿/发令',
        ),
        pilotAction ? h('div', { className: 'sd-pilot-action', 'data-testid': 'skydive-pilot-action' }, pilotAction) : null,
        pilotSpeechNote ? h('div', { className: 'sd-pilot-speech', 'data-testid': 'skydive-pilot-speech' }, pilotSpeechNote) : null,
        pilotHandoff ? h('div', { className: 'sd-pilot-handoff', 'data-testid': 'skydive-pilot-handoff-box' },
          h('span', null, '这次请求需要完整 DSH 桌面领航。'),
          h('button', {
            type: 'button', 'data-testid': 'skydive-pilot-handoff',
            onClick: () => void handoffPilot(),
          }, '交给 DSH 执行'),
        ) : null,
        pilotError ? h('div', { className: 'sd-history-error', role: 'status' }, `快答未完成：${pilotError}`) : null,
        h('div', { className: 'sd-settings-actions' },
          h('button', {
            type: 'button',
            'data-testid': 'skydive-pilot-speak',
            disabled: !pilotSpeaking && !pilotText.trim(),
            onClick: () => void speakPilot(),
          }, pilotSpeaking ? '停止朗读' : '朗读'),
          h('button', {
            type: 'button',
            onClick: () => {
              if (pilotBusyRef.current) pilotAbortRef.current?.abort()
              stopPilotSpeech()
              setShowPilot(false)
            },
          }, '收起'),
        ),
      )
      : null,
    realtimeActive
      ? h('div', { className: 'sd-realtime-panel', 'data-testid': 'skydive-realtime-panel', role: 'status' },
        h('div', { className: 'sd-realtime-head' },
          h('span', { className: cx('sd-realtime-dot', realtimeReady && 'is-live') }),
          h('span', { 'data-testid': 'skydive-realtime-status' }, realtimeNote || '正在连接 Gemini Live…'),
        ),
        realtimeUserText
          ? h('div', { className: 'sd-realtime-line', 'data-testid': 'skydive-realtime-user' }, `你：${realtimeUserText}`)
          : null,
        realtimeAssistantText
          ? h('div', { className: 'sd-realtime-line is-assistant', 'data-testid': 'skydive-realtime-assistant' }, `鲸鱼娘：${realtimeAssistantText}`)
          : null,
      )
      : null,
    h('div', { className: 'sd-composer', 'data-testid': 'skydive-composer' },
      h('button', {
        type: 'button',
        className: cx('sd-mic-btn', realtimeActive && 'is-listening', privacyMode && 'is-disabled'),
        'data-testid': 'skydive-mic',
        disabled: privacyMode,
        'aria-label': privacyMode ? '隐私模式中，麦克风已关闭' : realtimeActive ? '停止全双工' : '开启 Gemini 全双工语音',
        title: privacyMode
          ? '隐私模式中：麦克风已关闭，先在底部关掉隐私模式'
          : realtimeActive
            ? '停止 Gemini 全双工（随时可打断）'
            : '开启 Gemini Live 全双工：持续听、看、说',
        onClick: () => void toggleRealtime(),
      }, h(Icon, { name: realtimeActive ? 'wave' : 'mic', size: 19 })),
      h('textarea', {
        ref: textareaRef,
        'data-testid': 'skydive-input',
        value: draft,
        rows: 1,
        maxLength: 4000,
        placeholder: privacyMode ? '隐私模式中：看屏和麦克风已关闭' : realtimeActive ? '给全双工的鲸鱼娘打字（Enter 发送）…' : '先点麦克风开启全双工，或直接打字…（Enter）',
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
          onClick: () => { interruptRealtimeOutput(); void stopRef.current?.(false) },
        }, h(Icon, { name: 'stop', size: 16 }))
        : null,
    ),
    h('div', { className: 'sd-toolbar' },
      h('button', {
        type: 'button',
        className: cx('sd-chip', 'sd-privacy-chip', privacyMode && 'is-on', privacyMode && 'is-privacy-on'),
        'data-testid': 'skydive-privacy-toggle',
        disabled: !host,
        title: privacyMode ? '关闭隐私模式（看屏和麦克风仍保持关闭，需要时手动打开）' : '开启隐私模式：关闭实时看屏、预览和麦克风，只听打字',
        onClick: () => void setPrivacyMode(!privacyMode),
      }, h(Icon, { name: privacyMode ? 'eyeOff' : 'eye', size: 13 }), privacyMode ? '隐私模式：开' : '隐私模式'),
      h('button', {
        type: 'button',
        className: cx('sd-chip', captureEnabled ? 'is-on' : '', privacyMode && 'is-disabled'),
        'data-testid': 'skydive-capture-toggle',
        disabled: !host || privacyMode,
        title: privacyMode ? '隐私模式中：看屏已锁定关闭' : captureEnabled ? '点一下让鲸鱼娘闭眼（停止抓屏）' : '点一下允许抓屏预览',
        onClick: () => void updateConfig({ captureEnabled: !captureEnabled }, captureEnabled ? '好，鲸鱼娘先把眼睛闭上～' : '睁眼啦，鲸鱼娘会好好看屏幕！'),
      }, h(Icon, { name: captureEnabled ? 'eye' : 'eyeOff', size: 13 }), privacyMode ? '看屏已锁' : captureEnabled ? '看屏中' : '看屏已关'),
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
        className: cx('sd-chip', 'sd-realtime-chip', realtimeActive && 'is-on'),
        'data-testid': 'skydive-realtime-toggle',
        disabled: !host || privacyMode,
        title: privacyMode
          ? '隐私模式中：全双工和麦克风已关闭'
          : realtimeActive
            ? '停止全双工（Gemini Live 实时语音 + 看屏）'
            : '开启全双工：Gemini Live 持续听、看、说；随时打断，简单动作直接执行，复杂任务交给 DSH Computer Use',
        onClick: () => void toggleRealtime(),
      }, realtimeActive ? '停止全双工' : '全双工'),
      h('button', {
        type: 'button', className: 'sd-chip is-danger', disabled: !active,
        'data-testid': 'skydive-takeover',
        title: `接管并暂停（也可点预览、连按两次 Esc，或按全局 ${formatHotkeyCombo(host?.settings?.hotkeyStop || DEFAULT_HOTKEYS.stop)}）`,
        onClick: () => void stopRef.current?.(true),
      }, '接管'),
      h('button', {
        type: 'button', className: 'sd-chip', disabled: annotations.length === 0,
        'data-testid': 'skydive-clear-annotations',
        title: '移除鲸鱼娘在预览上的标注',
        onClick: () => void clearAnnotations(),
      }, '清标注'),
      h('span', { className: 'sd-kbd' }, `⌃Space 开合 · ${formatHotkeyCombo(host?.settings?.hotkeyContinuous || DEFAULT_HOTKEYS.continuous)} 全双工 · ${formatHotkeyCombo(host?.settings?.hotkeyStop || DEFAULT_HOTKEYS.stop)} 停止`),
    ),
    hostError ? h('div', { className: 'sd-errorbar' }, `鲸鱼娘领航后端未连接：${hostError}`) : null,
    )
    : h('button', {
      type: 'button',
      className: cx('sd-pill', `sd-phase-${mood}`, active && 'is-working', (listening || continuous || realtimeActive) && 'is-listening', `is-${mood}`),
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
