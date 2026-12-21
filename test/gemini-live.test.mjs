import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGeminiSetupMessage, createDshDelegate, createGeminiLiveService,
  GEMINI_LIVE_DEFAULT_MODEL, GEMINI_TOOL_DECLARATIONS, validateRealtimeDesktopAction,
} from '../lib/gemini-live.js'

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))

class FakeWebSocket {
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.closed = null
    FakeWebSocket.instances.push(this)
  }
  send(raw) {
    if (this.readyState !== 1) throw new Error('socket not open')
    this.sent.push(JSON.parse(raw))
  }
  close(code = 1000, reason = '') {
    this.closed = { code, reason }
    this.readyState = 3
    queueMicrotask(() => this.onclose?.({ code, reason }))
  }
  open() { this.readyState = 1; this.onopen?.({}) }
  message(value) { this.onmessage?.({ data: JSON.stringify(value) }) }
}

function makeService(overrides = {}) {
  const events = []
  const actions = []
  const quickActions = []
  const annotations = []
  const delegates = []
  const service = createGeminiLiveService({
    getApiKey: () => 'test-gemini-key',
    WebSocketImpl: FakeWebSocket,
    now: () => 123456,
    frameIntervalMs: 20,
    frameHeartbeatMs: 4000,
    greet: false,
    desktopRunner: async action => { actions.push(action); return { ok: true, message: '动作完成' } },
    quickParser: utterance => utterance === '静音' ? { kind: 'mute' } : null,
    quickRunner: async action => { quickActions.push(action); return { ok: true, message: '已静音' } },
    addAnnotation: async args => { const annotation = { id: `sd-${annotations.length + 1}`, ...args }; annotations.push(annotation); return annotation },
    delegate: async opts => { delegates.push(opts); return { ok: true, taskId: 'task-1', message: '已交给 DSH Computer Use 执行' } },
    ...overrides,
  })
  service.subscribe(event => events.push(event))
  return { service, events, actions, quickActions, annotations, delegates }
}

test('Gemini Live setup declares native audio, transcription and realtime tools', () => {
  const setup = buildGeminiSetupMessage({ model: 'gemini-3.8-live', voice: 'Puck' }).setup
  assert.equal(setup.model, 'models/gemini-3.8-live')
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO'])
  assert.ok(setup.inputAudioTranscription)
  assert.ok(setup.outputAudioTranscription)
  assert.equal(setup.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck')
  assert.deepEqual(setup.tools[0].functionDeclarations.map(item => item.name), GEMINI_TOOL_DECLARATIONS.map(item => item.name))
  assert.equal(GEMINI_LIVE_DEFAULT_MODEL, 'gemini-3.8-live')
  assert.match(setup.systemInstruction.parts[0].text, /dsh_computer_use/)
  assert.match(setup.systemInstruction.parts[0].text, /skydive_desktop_action/)
})

test('Gemini Live connection queues audio until setupComplete, then streams audio, text, transcripts and usage', async () => {
  FakeWebSocket.instances = []
  const { service, events } = makeService()
  const started = service.start({ sessionId: 'session-1', withScreen: false, greet: false })
  assert.equal(started.ok, true)
  assert.equal(FakeWebSocket.instances.length, 1)
  const ws = FakeWebSocket.instances[0]
  assert.match(ws.url, /BidiGenerateContent\?key=test-gemini-key/)
  ws.open()
  assert.equal(ws.sent[0].setup.model, 'models/gemini-3.8-live')
  assert.equal(service.status().ready, false)
  service.pushAudio('QUFBQQ==')
  assert.equal(ws.sent.filter(item => item.realtimeInput).length, 0)
  ws.message({ setupComplete: {} })
  await tick()
  assert.equal(service.status().ready, true)
  assert.equal(ws.sent.filter(item => item.realtimeInput?.audio).length, 1)
  assert.deepEqual(events.map(item => item.type), ['starting', 'ready'])
  service.pushAudio('QkJCQg==')
  assert.equal(ws.sent.at(-1).realtimeInput.audio.mimeType, 'audio/pcm;rate=16000')
  assert.equal(ws.sent.at(-1).realtimeInput.audio.data, 'QkJCQg==')
  assert.equal(service.sendText('你好鲸鱼娘').ok, true)
  assert.equal(ws.sent.at(-1).clientContent.turns[0].parts[0].text, '你好鲸鱼娘')
  ws.message({ voiceActivity: { type: 'ACTIVITY_START' } })
  ws.message({ serverContent: { inputTranscription: { text: '点一下按钮' }, outputTranscription: { text: '好的' } } })
  ws.message({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'QUFBQQ==' } }] }, turnComplete: true }, usageMetadata: { promptTokenCount: 120, responseTokenCount: 18, totalTokenCount: 138 } })
  await tick()
  assert.equal(events.some(item => item.type === 'activity-start'), true)
  assert.equal(events.some(item => item.type === 'user-transcript' && item.text === '点一下按钮'), true)
  assert.equal(events.some(item => item.type === 'assistant-transcript' && item.text === '好的'), true)
  assert.equal(events.some(item => item.type === 'audio' && item.data === 'QUFBQQ=='), true)
  assert.equal(events.some(item => item.type === 'turn-complete' && item.turns === 1), true)
  const snap = service.snapshot()
  assert.equal(snap.userTranscript, '点一下按钮')
  assert.equal(snap.assistantTranscript, '好的')
  assert.deepEqual(snap.usage, { promptTokens: 120, responseTokens: 18, totalTokens: 138 })
  assert.ok(snap.stats.audioOutBytes > 0)
  ws.message({ serverContent: { interrupted: true } })
  await tick()
  assert.equal(events.some(item => item.type === 'interrupted'), true)
  const stopped = service.stop()
  assert.equal(stopped.active, false)
  assert.equal(ws.closed.code, 1000)
})

test('Gemini Live executes desktop, local, annotation and DSH Computer Use tools sequentially with matching ids', async () => {
  FakeWebSocket.instances = []
  const { service, events, actions, quickActions, annotations, delegates } = makeService()
  service.start({ sessionId: 'session-42', withScreen: false, greet: false })
  const ws = FakeWebSocket.instances[0]
  ws.open(); ws.message({ setupComplete: {} }); await tick()
  ws.message({ toolCall: { functionCalls: [
    { id: 'c1', name: 'skydive_desktop_action', args: { kind: 'press', title: '任务按钮', count: 2 } },
    { id: 'c2', name: 'skydive_local_action', args: { utterances: ['静音'] } },
    { id: 'c3', name: 'skydive_annotate', args: { kind: 'circle', x: 0.5, y: 0.5, radius: 0.05, color: 'cyan' } },
    { id: 'c4', name: 'dsh_computer_use', args: { task: '打开系统设置并截图', mode: 'queue' } },
    { id: 'c5', name: 'skydive_desktop_action', args: { kind: 'click' } },
  ] } })
  await tick(10)
  assert.deepEqual(actions, [{ kind: 'press', title: '任务按钮', count: 2 }])
  assert.deepEqual(quickActions, [{ kind: 'mute' }])
  assert.equal(annotations.length, 1)
  assert.deepEqual(delegates, [{ sessionId: 'session-42', task: '打开系统设置并截图', mode: 'queue' }])
  const response = ws.sent.find(item => item.toolResponse)
  assert.ok(response)
  const responses = response.toolResponse.functionResponses
  assert.deepEqual(responses.map(item => item.id), ['c1', 'c2', 'c3', 'c4', 'c5'])
  assert.equal(responses[0].name, 'skydive_desktop_action')
  assert.equal(responses[0].response.ok, true)
  assert.equal(responses[1].response.ok, true)
  assert.equal(responses[2].response.annotationId, 'sd-1')
  assert.equal(responses[3].response.taskId, 'task-1')
  assert.equal(responses[3].response.accepted, true)
  assert.equal(responses[4].response.ok, false)
  assert.equal(responses[4].response.error, 'invalid-desktop-action')
  assert.equal(events.filter(item => item.type === 'tool-result').length, 5)
  assert.equal(events.some(item => item.type === 'delegated' && item.ok === true), true)
  assert.equal(events.some(item => item.type === 'desktop-action' && item.ok === true), true)
  assert.equal(service.status().stats.toolCalls, 5)
  service.stop()
})

test('Gemini Live streams captured JPEG video frames and stops cleanly on upstream close', async () => {
  FakeWebSocket.instances = []
  const { service, events } = makeService({
    capture: { capture: async () => ({ buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mediaType: 'image/jpeg' }) },
  })
  const result = service.start({ sessionId: 's1', withScreen: true, greet: false })
  assert.equal(result.ok, true)
  const ws = FakeWebSocket.instances[0]
  ws.open(); ws.message({ setupComplete: {} }); await tick(90)
  const video = ws.sent.find(item => item.realtimeInput?.video)
  assert.ok(video, 'video frame was not sent')
  assert.equal(video.realtimeInput.video.mimeType, 'image/jpeg')
  assert.equal(Buffer.from(video.realtimeInput.video.data, 'base64').toString('hex'), 'ffd8ffd9')
  assert.ok(service.status().stats.framesSent >= 1)
  ws.readyState = 3
  ws.onclose?.({ code: 1011, reason: 'server error' })
  assert.equal(service.status().active, false)
  assert.equal(events.some(item => item.type === 'error' && item.code === 'gemini-closed'), true)
  assert.equal(events.some(item => item.type === 'stopped' && item.reason === 'upstream-closed'), true)
})

test('Gemini Live fails fast without a key and validates realtime desktop arguments', () => {
  const { service } = makeService({ getApiKey: () => '' })
  const result = service.start({ sessionId: 's', withScreen: false })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'gemini-key-missing')
  assert.equal(service.status().active, false)
  assert.equal(validateRealtimeDesktopAction({ kind: 'press', title: '发送' }).ok, true)
  assert.equal(validateRealtimeDesktopAction({ kind: 'click', x: 10, y: 20, count: 2 }).ok, true)
  assert.equal(validateRealtimeDesktopAction({ kind: 'click' }).ok, false)
  assert.equal(validateRealtimeDesktopAction({ kind: 'type', text: '' }).ok, false)
  assert.equal(validateRealtimeDesktopAction({ kind: 'key', keyCode: 36 }).ok, true)
  assert.equal(validateRealtimeDesktopAction({ kind: 'key', keyCode: 65 }).ok, false)
  assert.equal(validateRealtimeDesktopAction({ kind: 'press', title: 'x', extra: 1 }).ok, false)
})

test('DSH Computer Use delegate queues or steers the active DSH Agent with official CUA instructions', async () => {
  const calls = []
  const records = []
  const agent = {
    followup(message) { calls.push({ mode: 'followup', message }) },
    steer(message) { calls.push({ mode: 'steer', message }) },
  }
  const delegate = createDshDelegate(() => ({ get: id => id === 'session-1' ? agent : null }), { onRecord: record => records.push(record) })
  const queued = await delegate({ sessionId: 'session-1', task: '打开设置并截图', mode: 'queue' })
  assert.equal(queued.ok, true)
  assert.ok(queued.taskId)
  assert.equal(calls[0].mode, 'followup')
  assert.match(calls[0].message.content[0].text, /DSH 官方 Computer Use/)
  assert.match(calls[0].message.content[0].text, /cua_run_code \/ cua/)
  assert.match(calls[0].message.content[0].text, /打开设置并截图/)
  assert.equal(calls[0].message.role, 'user')
  const steered = await delegate({ sessionId: 'session-1', task: '改成深色模式', mode: 'steer' })
  assert.equal(steered.ok, true)
  assert.equal(calls[1].mode, 'steer')
  assert.equal(records.length, 2)
  assert.equal(records[0].mode, 'queue')
  const missing = await delegate({ sessionId: 'missing', task: '无会话' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'session-not-found')
  const empty = await delegate({ sessionId: 'session-1', task: '' })
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'empty-task')
})
