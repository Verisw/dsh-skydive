import React, { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { apply } from '../../src/client.jsx'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const h = React.createElement

async function makeFrameBlob() {
  const canvas = document.createElement('canvas')
  canvas.width = 1920
  canvas.height = 1080
  const c = canvas.getContext('2d')
  const rr = (x, y, w, h, r) => {
    c.beginPath()
    c.roundRect(x, y, w, h, r)
  }
  const bg = c.createLinearGradient(0, 0, 1920, 1080)
  bg.addColorStop(0, '#0b2039')
  bg.addColorStop(0.55, '#102746')
  bg.addColorStop(1, '#251b45')
  c.fillStyle = bg
  c.fillRect(0, 0, 1920, 1080)

  for (const [x, y, rad, alpha] of [[360, 260, 500, 0.18], [1560, 780, 520, 0.14], [1050, 110, 420, 0.09]]) {
    const g = c.createRadialGradient(x, y, 0, x, y, rad)
    g.addColorStop(0, `rgba(86, 193, 255, ${alpha})`)
    g.addColorStop(1, 'rgba(86, 193, 255, 0)')
    c.fillStyle = g
    c.fillRect(0, 0, 1920, 1080)
  }

  c.fillStyle = 'rgba(4, 12, 28, 0.72)'
  c.fillRect(0, 0, 1920, 72)
  c.fillStyle = '#75e7ff'
  c.beginPath()
  c.arc(64, 36, 18, 0, Math.PI * 2)
  c.fill()
  c.fillStyle = '#e9f8ff'
  c.font = '600 26px -apple-system, "PingFang SC", sans-serif'
  c.fillText('演示桌面', 98, 45)
  c.fillStyle = '#8fb1d8'
  c.font = '500 23px -apple-system, "PingFang SC", sans-serif'
  c.fillText('Skydive 演示屏幕 · 没有真实个人数据', 226, 44)
  c.fillStyle = '#ff9fd4'
  c.beginPath()
  c.arc(1830, 36, 12, 0, Math.PI * 2)
  c.fill()

  function windowCard(x, y, w, h, title, accent) {
    c.shadowColor = 'rgba(0, 0, 0, 0.4)'
    c.shadowBlur = 44
    c.shadowOffsetY = 18
    c.fillStyle = '#12243f'
    rr(x, y, w, h, 28)
    c.fill()
    c.shadowColor = 'transparent'
    c.strokeStyle = 'rgba(135, 204, 255, 0.22)'
    c.lineWidth = 3
    rr(x, y, w, h, 28)
    c.stroke()
    for (let i = 0; i < 3; i += 1) {
      c.fillStyle = ['#ff8f9f', '#ffd47f', '#84e7ba'][i]
      c.beginPath()
      c.arc(x + 38 + i * 30, y + 35, 8, 0, Math.PI * 2)
      c.fill()
    }
    c.fillStyle = '#e9f7ff'
    c.font = '700 34px -apple-system, "PingFang SC", sans-serif'
    c.fillText(title, x + 148, y + 47)
    c.fillStyle = accent
    rr(x + w - 112, y + 18, 82, 36, 18)
    c.fill()
  }

  windowCard(140, 142, 900, 760, '系统设置', '#58d5ff')
  c.fillStyle = '#8caad1'
  c.font = '500 27px -apple-system, "PingFang SC", sans-serif'
  c.fillText('通用', 200, 252)
  c.fillStyle = 'rgba(90, 192, 255, 0.16)'
  rr(176, 278, 276, 68, 18)
  c.fill()
  c.fillStyle = '#f2fbff'
  c.fillText('外观', 204, 322)
  c.fillStyle = '#8caad1'
  c.fillText('辅助功能', 204, 406)
  c.fillText('显示器', 204, 482)
  c.fillText('声音', 204, 558)

  c.strokeStyle = 'rgba(130, 201, 255, 0.16)'
  c.lineWidth = 2
  c.beginPath()
  c.moveTo(496, 168)
  c.lineTo(496, 862)
  c.stroke()

  c.fillStyle = '#ecf8ff'
  c.font = '700 42px -apple-system, "PingFang SC", sans-serif'
  c.fillText('外观', 550, 232)
  c.fillStyle = '#8caad1'
  c.font = '500 25px -apple-system, "PingFang SC", sans-serif'
  c.fillText('选择浅色或深色界面', 550, 280)

  c.fillStyle = '#6f8fb8'
  c.font = '600 23px -apple-system, "PingFang SC", sans-serif'
  c.fillText('外观模式', 550, 356)

  c.fillStyle = '#dcecff'
  rr(550, 386, 190, 142, 22)
  c.fill()
  c.fillStyle = '#4e6d9a'
  c.font = '600 23px -apple-system, "PingFang SC", sans-serif'
  c.fillText('浅色', 608, 566)

  c.fillStyle = '#0a1527'
  rr(762, 386, 190, 142, 22)
  c.fill()
  c.strokeStyle = '#63e4ff'
  c.lineWidth = 5
  rr(762, 386, 190, 142, 22)
  c.stroke()
  c.fillStyle = '#78e9ff'
  c.font = '700 23px -apple-system, "PingFang SC", sans-serif'
  c.fillText('深色', 824, 566)

  c.fillStyle = '#4e92ee'
  rr(1040, 408, 290, 92, 26)
  c.fill()
  c.fillStyle = '#ffffff'
  c.font = '700 30px -apple-system, "PingFang SC", sans-serif'
  c.fillText('切换为深色', 1090, 465)

  c.fillStyle = '#89a6cb'
  c.font = '500 24px -apple-system, "PingFang SC", sans-serif'
  c.fillText('切换到深色外观？鲸鱼娘会先停一下等你点头。', 550, 690)

  windowCard(1110, 250, 640, 470, '备忘录', '#ff9dd4')
  c.fillStyle = 'rgba(255, 255, 255, 0.055)'
  rr(1150, 334, 560, 280, 22)
  c.fill()
  c.fillStyle = '#d9ecff'
  c.font = '600 30px -apple-system, "PingFang SC", sans-serif'
  c.fillText('周五复盘', 1192, 392)
  c.fillStyle = '#8ea9cd'
  c.font = '500 25px -apple-system, "PingFang SC", sans-serif'
  c.fillText('· 把外观切到深色', 1192, 450)
  c.fillText('· 整理航海日志', 1192, 500)
  c.fillText('· 给船长汇报结果', 1192, 550)

  return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.78))
}

async function boot() {
  const frameBlob = await makeFrameBlob()
  let running = false
  let autoRunMs = 0
  let runTimer = null
  let clock = 0
  let voiceFailure = null
  let voiceTranscript = '把设置打开'
  let hotkeyRevision = 0
  let workletNodes = 0
  const hotkeyEvents = []
  const hotkeySources = []
  const historyCommands = []
  let historySeq = 1
  const events = []
  let geminiConfigured = false
  let geminiModel = 'gemini-3.8-live'
  let geminiVoice = ''
  let realtimeActiveFixture = false
  let realtimeTexts = 0
  const listeners = new Set()
  const state = {
    revision: 1,
    settings: {
      captureEnabled: true,
      frameIntervalMs: 900,
      mouseSpeed: 'normal',
      customInstructions: '',
      voiceAutoSend: false,
      voiceLang: 'zh-CN',
      privacyMode: false,
      hotkeyContinuous: 'Control+Option+Space',
      hotkeySingle: 'Control+Option+M',
      hotkeyStop: 'Shift+Command+Period',
    },
    annotations: [],
    whale: { text: '', mood: 'idle', updatedAt: 0 },
    capture: { ok: true, error: '', message: '', width: 1920, height: 1080, capturedAt: 1 },
    capabilities: { platform: 'darwin', screenCapture: true, maxAnnotations: 16 },
  }
  const emit = () => { for (const listener of [...listeners]) listener() }

  const json = (value, status = 200) => new Response(JSON.stringify({ ok: true, ...value }), {
    status, headers: { 'content-type': 'application/json; charset=utf-8' },
  })

  window.fetch = async (input, init = {}) => {
    const path = String(input).split('?')[0]
    if (path === '/api/skydive/hotkey') {
      return json({
        ready: true,
        active: true,
        message: '模拟全局快捷键：⌃⌥Space 持续跟航 · ⌃⌥M 单次说话',
        shortcuts: { continuous: 'Control+Option+Space', single: 'Control+Option+M' },
        revision: hotkeyRevision,
        events: hotkeyEvents.slice(-12),
      })
    }
    if (path === '/api/skydive/command') {
      const body = JSON.parse(init.body || '{}')
      const mode = body.mode === 'steer' ? 'steer' : 'queue'
      if (body.displayText === '打开计算器' || body.displayText === '打开辅助功能设置') {
        const quick = body.displayText === '打开计算器'
          ? { kind: 'open-app', message: '秒开 计算器 啦～' }
          : { kind: 'open-url', message: '秒开 辅助功能设置 啦～' }
        const stamp = Date.now()
        historyCommands.push({
          id: `cmd-${historySeq++}`,
          sessionId: body.sessionId,
          text: body.displayText,
          mode,
          status: 'sent',
          quick: true,
          createdAt: stamp,
          updatedAt: stamp,
        })
        if (historyCommands.length > 40) historyCommands.shift()
        return json({ accepted: true, mode, quick })
      }
      events.push({ type: 'prompt', sessionId: body.sessionId, mode, text: body.text })
      const displayText = typeof body.displayText === 'string' && body.displayText.trim() ? body.displayText.trim() : body.text
      const stamp = Date.now()
      historyCommands.push({
        id: `cmd-${historySeq++}`,
        sessionId: body.sessionId,
        text: String(displayText).trim().slice(0, 300),
        mode,
        status: 'sent',
        createdAt: stamp,
        updatedAt: stamp,
      })
      if (historyCommands.length > 40) historyCommands.shift()
      running = true
      emit()
      if (autoRunMs > 0) {
        clearTimeout(runTimer)
        runTimer = setTimeout(() => {
          running = false
          emit()
        }, autoRunMs)
      }
      return json({ accepted: true, mode: body.mode })
    }
    if (path === '/api/skydive/cancel') {
      const body = JSON.parse(init.body || '{}')
      events.push({ type: 'cancel', sessionId: body.sessionId })
      for (let i = historyCommands.length - 1; i >= 0; i -= 1) {
        if (historyCommands[i].sessionId === body.sessionId && historyCommands[i].status === 'sent') {
          historyCommands[i] = { ...historyCommands[i], status: 'cancelled', updatedAt: Date.now() }
          break
        }
      }
      running = false
      clearTimeout(runTimer)
      emit()
      return json({ accepted: true, cancelled: true })
    }
    if (path === '/api/skydive/state') return json(state)
    if (path === '/api/skydive/history') {
      if (init.method === 'POST') historyCommands.length = 0
      return json({ limit: 40, commands: historyCommands.map(entry => ({ ...entry })) })
    }
    if (path === '/api/skydive/realtime/status') {
      return json({ configured: geminiConfigured, available: geminiConfigured, active: realtimeActiveFixture, ready: false, model: geminiModel, defaultModel: geminiModel, voice: geminiVoice })
    }
    if (path === '/api/skydive/realtime/start') {
      const body = JSON.parse(init.body || '{}')
      if (!geminiConfigured) return json({ ok: false, code: 'gemini-key-missing', message: '请点击右上角设置填写 Gemini API Key。' }, 503)
      realtimeActiveFixture = true
      events.push({ type: 'realtime-start', sessionId: body.sessionId, withScreen: body.withScreen, greet: body.greet })
      return json({ ok: true, active: true, ready: false, model: geminiModel, sessionId: body.sessionId || null })
    }
    if (path === '/api/skydive/realtime/events') {
      const encoder = new TextEncoder()
      let timer = null
      let closed = false
      let controllerRef = null
      const stream = new ReadableStream({
        start(controller) {
          controllerRef = controller
          const send = (value) => {
            if (closed) return
            try { controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`)) } catch { /* closed */ }
          }
          window.__fixture.realtimeSend = send
          const close = () => {
            if (closed) return
            closed = true
            if (timer) clearTimeout(timer)
            try { init.signal?.removeEventListener('abort', close) } catch { /* ignore */ }
            try { controller.close() } catch { /* ignore */ }
          }
          window.__fixture.realtimeClose = close
          try { init.signal?.addEventListener('abort', close, { once: true }) } catch { /* ignore */ }
          send({ type: 'snapshot', active: false, at: 1 })
          send({ type: 'starting', model: 'gemini-3.8-live' })
          timer = setTimeout(() => {
            send({ type: 'ready', model: 'gemini-3.8-live' })
            send({ type: 'user-transcript', text: '帮我点击任务按钮' })
            send({ type: 'assistant-transcript', text: '好的，鲸鱼娘在听～' })
            send({ type: 'turn-complete', turns: 1 })
          }, 30)
        },
        cancel() {
          closed = true
          if (timer) clearTimeout(timer)
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } })
    }
    if (path === '/api/skydive/realtime/audio') {
      const body = JSON.parse(init.body || '{}')
      const bytes = Math.floor((String(body.audioBase64 || '').length * 3) / 4)
      events.push({ type: 'realtime-audio', bytes })
      return json({ ok: true })
    }
    if (path === '/api/skydive/realtime/config') {
      const body = JSON.parse(init.body || '{}')
      if (typeof body.apiKey === 'string' || typeof body.model === 'string' || typeof body.voice === 'string') {
        if (body.apiKey && body.apiKey.trim()) geminiConfigured = true
        if (typeof body.model === 'string' && body.model.trim()) geminiModel = body.model.trim()
        if (typeof body.voice === 'string') geminiVoice = body.voice.trim()
        events.push({ type: 'gemini-config', keyLength: typeof body.apiKey === 'string' ? body.apiKey.trim().length : 0, model: geminiModel, voice: geminiVoice })
        return json({ ok: true, configured: geminiConfigured, model: geminiModel, voice: geminiVoice, message: 'Gemini 配置已保存。', status: { configured: geminiConfigured, model: geminiModel, defaultModel: geminiModel, voice: geminiVoice } })
      }
      events.push({ type: 'realtime-config', withScreen: body.withScreen !== false })
      return json({ ok: true, withScreen: body.withScreen !== false })
    }
    if (path === '/api/skydive/realtime/text') {
      const body = JSON.parse(init.body || '{}')
      realtimeTexts += 1
      events.push({ type: 'realtime-text', text: body.text })
      return json({ ok: true })
    }
    if (path === '/api/skydive/realtime/stop') {
      realtimeActiveFixture = false
      events.push({ type: 'realtime-stop' })
      return json({ ok: true, active: false, ready: false })
    }
    if (path === '/api/skydive/pilot/history') {
      events.push({ type: 'pilot-history-clear' })
      return json({ ok: true, cleared: true, historyLength: 0 })
    }
    if (path === '/api/skydive/pilot/prewarm') {
      const body = JSON.parse(init.body || '{}')
      events.push({ type: 'pilot-prewarm', withScreen: body.withScreen !== false })
      return json({ ok: true, cached: false, stateWarm: true })
    }
    if (path === '/api/skydive/pilot/stream') {
      if ((init.method || 'GET') === 'GET') {
        return json({
          available: true,
          provider: 'deepseek-official',
          model: 'deepseek-flash',
          reasoningEffort: 'low',
          historyLength: 2,
          last: {
            ok: true, elapsedMs: 42, firstTokenMs: 9, model: 'deepseek-flash', provider: 'deepseek-official', reasoningEffort: 'low',
            stats: { calls: 3, ok: 3, errors: 0, inputTokens: 100, outputTokens: 40, totalTokens: 140, avgFirstTokenMs: 11, capture: { captures: 3, cacheHits: 1, ocrRuns: 2 }, lastError: null },
          },
        })
      }
      const body = JSON.parse(init.body || '{}')
      const mode = body.mode === 'act' ? 'act' : 'answer'
      events.push({ type: 'pilot', text: body.text, withScreen: body.withScreen === true, mode })
      const screen = body.withScreen === true ? { width: 1920, height: 1080, bytes: 12345, capturedAt: 1 } : null
      const handoffText = '这个动作需要完整桌面领航，请用发送按钮交给 DSH 桌面执行。'
      const handoff = mode !== 'act' && String(body.text || '').includes('拖拽')
      const complexHandoff = mode === 'act' && String(body.text || '').includes('复杂交接')
      const chunks = handoff
        ? [
            { type: 'start', provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', vision: body.withScreen === true, mode: 'answer' },
            { type: 'delta', delta: handoffText, length: handoffText.length },
            { type: 'done', kind: 'reply', handoff: true, handoffReason: 'dsh-agent', text: handoffText, elapsedMs: 20, firstTokenMs: 8, reasoningChars: 0, usage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 }, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', finish: 'stop', screen },
          ]
        : complexHandoff
        ? [
            { type: 'start', provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', vision: body.withScreen === true, mode: 'act' },
            { type: 'delta', delta: '已完成前两步，', length: 7 },
            { type: 'action', utterance: 'AX 触发 Button「任务按钮」 ×2' },
            { type: 'done', kind: 'action', action: { utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }, actions: [{ utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }], executed: [{ index: 1, type: 'desktop', utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }, { index: 2, type: 'desktop', utterance: '输入文字「完成-42」', result: '完成' }], handoff: true, handoffReason: 'rounds-exhausted', handoffRecommended: true, budgetExceeded: false, text: '已完成前两步，这个任务需要完整桌面领航继续处理。', elapsedMs: 30, firstTokenMs: 10, reasoningChars: 0, usage: { inputTokens: 15, outputTokens: 8, totalTokens: 23 }, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', finish: 'stop', screen },
          ]
        : mode === 'act'
        ? [
            { type: 'start', provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', vision: body.withScreen === true, mode: 'act' },
            { type: 'action', utterance: '打开计算器' },
            { type: 'delta', delta: '已帮船长打开计算器！', length: 10 },
            { type: 'delta', delta: '窗口已经出现了。', length: 8 },
            { type: 'done', kind: 'action', action: { utterance: '打开计算器', result: '秒开 计算器 啦～' }, actions: [{ utterance: '打开计算器', result: '秒开 计算器 啦～' }], text: '已帮船长打开计算器！窗口已经出现了。', elapsedMs: 55, firstTokenMs: 12, reasoningChars: 0, usage: { inputTokens: 20, outputTokens: 9, totalTokens: 29 }, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', finish: 'stop', screen },
          ]
        : [
            { type: 'start', provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', vision: body.withScreen === true, mode: 'answer' },
            { type: 'delta', delta: '你好，', length: 4 },
            { type: 'delta', delta: '船长！', length: 7 },
            { type: 'done', text: '你好，船长！', elapsedMs: 42, firstTokenMs: 9, reasoningChars: 0, usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 }, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', finish: 'stop', screen },
          ]
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(`${JSON.stringify(chunk)}\n`))
          controller.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } })
    }
    if (path === '/api/skydive/screen-state') {
      return json({
        ok: true,
        state: {
          appName: 'DeepSeek Harness',
          bundleId: 'com.deepseek.dsh',
          trusted: false,
          focusedRole: '',
          apps: [{ name: 'DeepSeek Harness', bundleId: 'com.deepseek.dsh' }],
        },
      })
    }
    if (path === '/api/skydive/pilot/speak') {
      const body = JSON.parse(init.body || '{}')
      events.push({ type: 'tts', text: body.text })
      const pcm = new Uint8Array(480)
      const data = btoa(String.fromCharCode(...pcm))
      const chunks = [
        { type: 'tts-start', providerId: 'deepseek-tts', providerName: 'DeepSeek TTS', voice: 'stella', sampleRate: 24000, encoding: 'pcm-s16le', channels: 1 },
        { type: 'audio', data },
        { type: 'tts-done' },
      ]
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(`${JSON.stringify(chunk)}\n`))
          controller.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } })
    }
    if (path === '/api/skydive/config') {
      const patch = JSON.parse(init.body || '{}')
      Object.assign(state.settings, patch)
      if (patch.privacyMode === true) state.settings.captureEnabled = false
      state.revision += 1
      return json(state)
    }
    if (path === '/api/skydive/clear') {
      let body = {}
      try { body = JSON.parse(init.body || '{}') } catch { /* empty */ }
      if (typeof body.annotationId === 'string' && body.annotationId.length > 0) {
        state.annotations = state.annotations.filter(a => a.id !== body.annotationId)
      } else if (body.annotationsOnly === true) {
        state.annotations = []
      } else {
        state.annotations = []
        state.whale = { text: '', mood: 'idle', updatedAt: 0 }
      }
      state.revision += 1
      return json(state)
    }
    if (path === '/api/skydive/frame') {
      if (!state.settings.captureEnabled) {
        return new Response(JSON.stringify({ ok: false, code: 'capture-disabled', message: '看屏已关闭，鲸鱼娘暂时看不到屏幕。' }), {
          status: 409, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(frameBlob, {
        status: 200,
        headers: {
          'content-type': 'image/jpeg', 'x-skydive-width': '1920', 'x-skydive-height': '1080',
        },
      })
    }
    throw new Error(`unexpected fetch: ${path}`)
  }

  const listStore = {
    getSnapshot: () => ({ ids: ['demo-session'], byId: { 'demo-session': { id: 'demo-session', displayTitle: '鲸鱼娘演示会话', running } }, phase: 'ready', projectionsBySession: {} }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  }
  const bindingStore = {
    getSnapshot: () => ({ key: 'demo-session', props: { sessionId: 'demo-session' }, hooks: {} }),
    subscribe() { return () => {} },
  }

  class FixtureEventSource {
    constructor(url) {
      this.url = String(url)
      this.closed = false
      this.listeners = new Map()
      hotkeySources.push(this)
      if (this.url.includes('/api/skydive/hotkey/events')) {
        setTimeout(() => {
          if (this.closed) return
          this.dispatch('hello', {
            ok: true,
            ready: true,
            active: true,
            message: '模拟全局快捷键：⌃⌥Space 持续跟航 · ⌃⌥M 单次说话 · ⇧⌘. 停止任务',
            shortcuts: { continuous: 'Control+Option+Space', single: 'Control+Option+M', stop: 'Shift+Command+Period' },
            revision: hotkeyRevision,
            events: hotkeyEvents.slice(-12),
          })
        }, 10)
      }
    }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(listener)
    }
    dispatch(type, data) {
      const event = { data: JSON.stringify(data) }
      for (const listener of this.listeners.get(type) || []) listener(event)
    }
    close() { this.closed = true }
  }
  window.EventSource = FixtureEventSource

  let capturedDef = null
  let CapturedComponent = null
  let cuaPreferences = { enabled: true, blockAnimations: false, blockPreview: false, blockSystemInput: false }
  const cuaPreferenceListeners = new Set()
  const cuaPreferenceEvents = []
  const cuaForm = {
    getSnapshot() { return { value: { ...cuaPreferences } } },
    async set(field, value) {
      cuaPreferences = { ...cuaPreferences, [field]: Boolean(value) }
      cuaPreferenceEvents.push({ type: 'cua-preference', field, value: Boolean(value) })
      for (const listener of [...cuaPreferenceListeners]) listener()
      return true
    },
    subscribe(listener) {
      cuaPreferenceListeners.add(listener)
      return () => cuaPreferenceListeners.delete(listener)
    },
  }
  const ctx = {
    uiSession: { adapter: { current: bindingStore } },
    sessions: { list: listStore },
    remote: {
      speech: {
        async catalog() {
          return {
            ok: true,
            value: {
              maxAudioBytes: 4 * 1024 * 1024,
              maxDurationSeconds: 120,
              providers: [
                { id: 'deepseek-asr', name: 'DeepSeek', location: 'cloud', languages: ['auto'], preparation: { phase: 'ready' } },
                { id: 'sensevoice-local', name: 'SenseVoiceSmall', location: 'host-local', languages: ['auto', 'zh', 'en', 'yue', 'ja', 'ko'], preparation: { phase: 'standby' } },
              ],
              selection: { mode: 'auto', providerId: 'deepseek-asr', language: 'auto' },
            },
          }
        },
        async transcribe(request, signal) {
          events.push({ type: 'transcribe', ...request })
          if (signal?.aborted) return { ok: false, error: { code: 'aborted', message: '已取消' } }
          if (voiceFailure) return { ok: false, error: voiceFailure }
          return { ok: true, value: { text: voiceTranscript, audioSeconds: 1.1, inferenceSeconds: 0.2 } }
        },
      },
    },
    get(name) {
      if (name === 'pluginNavigation') {
        return { openItem(id) { events.push({ type: 'open-cua-settings', id }) } }
      }
      if (name === 'configForms') {
        return { get(id) { return id === 'ui-cua' ? cuaForm : null } }
      }
      return undefined
    },
    slots: {
      inject(_name, callback) { callback(); return () => {} },
      register(definition, component) {
        capturedDef = definition
        CapturedComponent = component
        return () => {}
      },
    },
  }

  if (typeof AudioWorkletNode !== 'undefined') {
    const NativeAudioWorkletNode = AudioWorkletNode
    window.AudioWorkletNode = class extends NativeAudioWorkletNode {
      constructor(context, name, options) {
        super(context, name, options)
        if (name === 'skydive-pcm-capture') workletNodes += 1
      }
    }
  }
  apply(ctx)
  const face = capturedDef.inject()

  function useSource(source, selector) {
    return useSyncExternalStore(source.subscribe, () => {
      const value = source.getSnapshot()
      return selector ? selector(value) : value
    })
  }

  function Harness() {
    const props = {
      ...face,
      useCurrentId: selector => useSource(face.hooks.currentId, selector),
      useRunning: selector => useSource(face.hooks.running, selector),
    }
    return h(CapturedComponent, props)
  }

  window.__fixture = {
    state,
    events,
    get workletNodes() { return workletNodes },
    get cuaPreferenceEvents() { return cuaPreferenceEvents },
    get running() { return running },
    setAutoRunMs(value) {
      autoRunMs = Number(value) || 0
      if (autoRunMs === 0) clearTimeout(runTimer)
    },
    setRunning(value) {
      running = Boolean(value)
      emit()
    },
    setVoiceFailure(value) {
      voiceFailure = value || null
    },
    setVoiceTranscript(value) {
      voiceTranscript = typeof value === 'string' && value.trim() ? value.trim() : '把设置打开'
    },
    emitHotkey(type) {
      if (type !== 'continuous' && type !== 'single' && type !== 'stop') return
      hotkeyRevision += 1
      hotkeyEvents.push(type)
      if (hotkeyEvents.length > 50) hotkeyEvents.shift()
      for (const source of hotkeySources) {
        if (!source.closed) source.dispatch('hotkey', { type, revision: hotkeyRevision })
      }
    },
    addWhale(text, mood = 'working') {
      state.whale = { text, mood, updatedAt: ++clock }
      state.revision += 1
    },
    setAnnotations(annotations) {
      state.annotations = JSON.parse(JSON.stringify(annotations || []))
      state.revision += 1
    },
  }

  createRoot(document.getElementById('root')).render(h(Harness))
  await sleep(80)
  window.__fixtureReady = true
}

boot().catch(error => {
  console.error(error)
  window.__fixtureError = String(error?.stack || error)
})
