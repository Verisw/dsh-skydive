import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildGeminiSetupMessage, createDshDelegate, createGeminiLiveService,
  GEMINI_LIVE_DEFAULT_MODEL, GEMINI_TOOL_DECLARATIONS, parseHumanNumber, rankValueItems, readGeminiApiKey, readGeminiSettings, saveGeminiSettings, validateRealtimeDesktopAction,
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
    observer: async ({ includeOcr, includeAx, maxOcrLines } = {}) => ({
      ok: true, observationId: 'obs-test', capturedAt: 111, elapsedMs: 7,
      front: { appName: 'Google Chrome', bundleId: 'com.google.Chrome', windowTitle: '哔哩哔哩排行榜', focusedRole: 'AXGroup', focusedTitle: '', window: { x: 0, y: 0, width: 1920, height: 1080 } },
      ax: includeAx === false ? null : { ok: true, count: 1, total: 1, truncated: false, items: [{ id: 'E1', role: 'AXButton', title: '播放', description: '', identifier: '', x: 10, y: 20, width: 80, height: 30, enabled: true }] },
      ocr: includeOcr === false ? null : { width: 1920, height: 1080, count: 1, totalLines: 1, truncated: false, items: [{ id: 'O1', text: '657.2万', x: 20, y: 30, width: 60, height: 16 }], text: '657.2万' },
      options: { includeOcr, includeAx, maxOcrLines },
    }),
    addAnnotation: async args => { const annotation = { id: `sd-${annotations.length + 1}`, ...args }; annotations.push(annotation); return annotation },
    delegate: async opts => { delegates.push(opts); return { ok: true, taskId: 'task-1', message: '已交给 DSH Computer Use 执行' } },
    ...overrides,
  })
  service.subscribe(event => events.push(event))
  return { service, events, actions, quickActions, annotations, delegates }
}

test('Gemini Live setup declares native audio, transcription and realtime tools', () => {
  const setup = buildGeminiSetupMessage({ model: 'gemini-3.8-live', voice: 'Puck', enableDshFallback: true }).setup
  assert.equal(setup.model, 'models/gemini-3.8-live')
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO'])
  assert.ok(setup.inputAudioTranscription)
  assert.ok(setup.outputAudioTranscription)
  assert.equal(setup.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck')
  assert.deepEqual(setup.tools[0].functionDeclarations.map(item => item.name), GEMINI_TOOL_DECLARATIONS.map(item => item.name))
  assert.equal(GEMINI_LIVE_DEFAULT_MODEL, 'gemini-3.8-live')
  assert.match(setup.systemInstruction.parts[0].text, /dsh_computer_use/)
  assert.match(setup.systemInstruction.parts[0].text, /skydive_desktop_action/)
  const defaultSetup = buildGeminiSetupMessage({ model: 'gemini-3.8-live' }).setup
  const defaultNames = defaultSetup.tools[0].functionDeclarations.map(item => item.name)
  assert.equal(defaultNames.includes('dsh_computer_use'), false, 'DSH fallback is off by default')
  assert.ok(defaultNames.includes('skydive_observe'))
  assert.ok(defaultNames.includes('skydive_desktop_batch'))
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
  assert.match(calls[0].message.content[0].text, /skydive_report/)
  assert.ok(calls[0].message.content[0].text.includes(queued.taskId))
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

test('parseHumanNumber and rankValueItems compare Chinese/English units deterministically', () => {
  assert.equal(parseHumanNumber('657.2万'), 6572000)
  assert.equal(parseHumanNumber('735.4万次播放'), 7354000)
  assert.equal(parseHumanNumber('1.2亿'), 120000000)
  assert.equal(parseHumanNumber('12.3k'), 12300)
  assert.equal(parseHumanNumber('1,234'), 1234)
  assert.equal(parseHumanNumber('4.5M'), 4500000)
  assert.equal(parseHumanNumber('2.1w'), 21000)
  assert.equal(parseHumanNumber('暂无数据'), null)
  const ranked = rankValueItems([
    { id: 'O1', label: '你看我像啥', valueText: '657.2万' },
    { id: 'O2', label: '雨爱，但是冻雨', valueText: '735.4万' },
    { id: 'O3', label: '推广', valueText: '1.2亿' },
    { id: 'O4', label: 'bad', valueText: '--' },
  ], 'desc')
  assert.equal(ranked.ok, true)
  assert.equal(ranked.winner.id, 'O3')
  assert.deepEqual(ranked.sorted.map(item => item.id), ['O3', 'O2', 'O1'])
  assert.deepEqual(ranked.invalid.map(item => item.id), ['O4'])
  const asc = rankValueItems([{ id: 'a', valueText: '2万' }, { id: 'b', valueText: '3000' }], 'asc')
  assert.equal(asc.winner.id, 'b')
})

test('Gemini Live observe, rank and desktop batch tools reduce round trips and numeric reasoning', async () => {
  FakeWebSocket.instances = []
  const { service, events, actions } = makeService()
  service.start({ sessionId: 'session-obs', withScreen: false, greet: false })
  const ws = FakeWebSocket.instances[0]
  ws.open(); ws.message({ setupComplete: {} }); await tick()
  ws.message({ toolCall: { functionCalls: [
    { id: 'o1', name: 'skydive_observe', args: { includeOcr: true, includeAx: true, maxOcrLines: 50 } },
    { id: 'r1', name: 'skydive_rank_items', args: { items: [{ id: 'O1', label: '你看我像啥', valueText: '657.2万' }, { id: 'O2', label: '雨爱，但是冻雨', valueText: '735.4万' }], order: 'desc' } },
    { id: 'b1', name: 'skydive_desktop_batch', args: { gapMs: 0, actions: [{ kind: 'click', x: 10, y: 20 }, { kind: 'press', title: '任务按钮' }, { kind: 'type', text: '完成-42' }] } },
  ] } })
  await tick(20)
  const responses = ws.sent.find(item => item.toolResponse).toolResponse.functionResponses
  const byId = Object.fromEntries(responses.map(item => [item.id, item.response]))
  assert.equal(byId.o1.ok, true)
  assert.equal(byId.o1.front.appName, 'Google Chrome')
  assert.equal(byId.o1.ax.items[0].id, 'E1')
  assert.equal(byId.o1.ocr.items[0].id, 'O1')
  assert.deepEqual(byId.o1.summary, { axCount: 1, ocrCount: 1 })
  assert.equal(byId.r1.ok, true)
  assert.equal(byId.r1.winner.id, 'O2')
  assert.equal(byId.r1.winner.value, 7354000)
  assert.deepEqual(byId.b1.results.map(item => item.ok), [true, true, true])
  assert.equal(byId.b1.completed, 3)
  assert.deepEqual(actions, [{ kind: 'click', x: 10, y: 20 }, { kind: 'press', title: '任务按钮' }, { kind: 'type', text: '完成-42' }])
  assert.equal(events.filter(item => item.type === 'desktop-action').length, 3)
  assert.equal(events.some(item => item.type === 'observation' && item.ok), true)
  assert.equal(events.some(item => item.type === 'rank-items' && item.winner.id === 'O2'), true)
  assert.equal(service.notifyDshReport({ taskId: 'task-42', ok: true, summary: '已在 B 站打开播放量最高的视频。' }).ok, true)
  const reportMessage = ws.sent.at(-1)
  assert.equal(reportMessage.clientContent.turns[0].role, 'user')
  assert.match(reportMessage.clientContent.turns[0].parts[0].text, /task-42/)
  assert.match(reportMessage.clientContent.turns[0].parts[0].text, /播放量最高/)
  assert.equal(events.some(item => item.type === 'dsh-report' && item.taskId === 'task-42'), true)
  service.stop()
})

test('desktop batch validates all actions before starting and stops at the first execution failure', async () => {
  FakeWebSocket.instances = []
  let calls = 0
  const { service, events } = makeService({
    desktopRunner: async action => {
      calls += 1
      if (action.kind === 'type') return { ok: false, code: 'type-failed', message: '输入失败' }
      return { ok: true, message: '完成' }
    },
  })
  service.start({ sessionId: 'batch-fail', withScreen: false, greet: false })
  const ws = FakeWebSocket.instances[0]
  ws.open(); ws.message({ setupComplete: {} }); await tick()
  ws.message({ toolCall: { functionCalls: [{ id: 'v1', name: 'skydive_desktop_batch', args: { gapMs: 0, actions: [{ kind: 'click', x: 1, y: 2 }, { kind: 'click' }] } }] } })
  await tick(10)
  assert.equal(calls, 0, 'invalid batch must not execute any action')
  let response = ws.sent.at(-1).toolResponse.functionResponses[0].response
  assert.equal(response.ok, false)
  assert.match(response.message, /第 2 步/)
  ws.message({ toolCall: { functionCalls: [{ id: 'f1', name: 'skydive_desktop_batch', args: { gapMs: 0, actions: [{ kind: 'click', x: 1, y: 2 }, { kind: 'type', text: 'x' }, { kind: 'click', x: 3, y: 4 }] } }] } })
  await tick(10)
  assert.equal(calls, 2, 'third action must not run after the second fails')
  response = ws.sent.at(-1).toolResponse.functionResponses[0].response
  assert.equal(response.ok, false)
  assert.equal(response.failedAt, 2)
  assert.equal(response.completed, 1)
  assert.equal(response.results.length, 2)
  assert.ok(events.filter(item => item.type === 'desktop-action').length >= 2)
  service.stop()
})

test('Gemini settings persist API key privately and expose only model/voice/config status', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-gemini-config-'))
  const saved = saveGeminiSettings(dir, { apiKey: 'test-secret-api-key', model: 'gemini-4-live', voice: 'Puck' })
  assert.equal(saved.ok, true)
  assert.equal(saved.configured, true)
  assert.equal(saved.model, 'gemini-4-live')
  assert.equal(saved.voice, 'Puck')
  assert.equal(fs.readFileSync(path.join(dir, 'gemini.key'), 'utf8').trim(), 'test-secret-api-key')
  assert.equal(fs.statSync(path.join(dir, 'gemini.key')).mode & 0o777, 0o600)
  assert.equal(readGeminiApiKey(dir), 'test-secret-api-key')
  const settings = readGeminiSettings(dir)
  assert.equal(settings.model, 'gemini-4-live')
  assert.equal(settings.voice, 'Puck')
  assert.equal(JSON.stringify(settings).includes('test-secret-api-key'), false)
  const savedAgain = saveGeminiSettings(dir, { apiKey: '', model: 'gemini-3.8-live', voice: '' })
  assert.equal(savedAgain.configured, true)
  assert.equal(readGeminiApiKey(dir), 'test-secret-api-key', 'blank key keeps existing key')
  assert.equal(readGeminiSettings(dir).model, 'gemini-3.8-live')
  const updates = []
  const { service } = makeService({
    saveConfig: patch => { updates.push(patch); return saveGeminiSettings(dir, patch) },
    getModel: () => readGeminiSettings(dir).model,
    getVoice: () => readGeminiSettings(dir).voice,
  })
  const configured = service.configure({ apiKey: 'new-secret-key', model: 'gemini-3.8-live', voice: 'Zephyr' })
  assert.equal(configured.ok, true)
  assert.equal(configured.configured, true)
  assert.equal(updates.length, 1)
  assert.equal(service.status().defaultModel, 'gemini-3.8-live')
  assert.equal(service.status().voice, 'Zephyr')
  assert.equal(JSON.stringify(service.status()).includes('new-secret-key'), false)
  assert.equal(service.configure({ apiKey: 'bad key with space' }).ok, false)
})

test('realtime desktop actions and batches are blocked while a secure field or restricted app is focused', async () => {
  FakeWebSocket.instances = []
  const { service, actions, events } = makeService({
    getSafety: async () => ({ ok: false, code: 'secure-field', message: '当前焦点在密码/安全输入框，已暂停自动化。' }),
  })
  service.start({ sessionId: 'safe', withScreen: false, greet: false })
  const ws = FakeWebSocket.instances[0]
  ws.open(); ws.message({ setupComplete: {} }); await tick()
  ws.message({ toolCall: { functionCalls: [
    { id: 's1', name: 'skydive_desktop_action', args: { kind: 'click', x: 10, y: 20 } },
    { id: 's2', name: 'skydive_desktop_batch', args: { gapMs: 0, actions: [{ kind: 'click', x: 1, y: 2 }, { kind: 'type', text: 'x' }] } },
  ] } })
  await tick(20)
  assert.equal(actions.length, 0, 'no native action may run while protected input is focused')
  const responses = ws.sent.find(item => item.toolResponse).toolResponse.functionResponses
  assert.equal(responses[0].response.ok, false)
  assert.equal(responses[0].response.error, 'safety-blocked')
  assert.equal(responses[1].response.ok, false)
  assert.equal(responses[1].response.failedAt, 1)
  assert.equal(responses[1].response.completed, 0)
  assert.equal(events.some(item => item.type === 'tool-result' && item.ok === false), true)
  service.stop()
})

test('browser DOM bridge stays silent without CDP and observer includes web snapshot when provided', async () => {
  const { readBrowserDom } = await import('../lib/browser-dom.js')
  const { createDesktopObserver } = await import('../lib/desktop-observer.js')
  assert.equal(await readBrowserDom({ cdpUrl: '' }), null)
  assert.equal(await readBrowserDom({ cdpUrl: 'http://127.0.0.1:1' }), null)
  const observer = createDesktopObserver({
    getFrontmostState: async () => ({ ok: true, appName: 'Google Chrome', bundleId: 'com.google.Chrome', focusedRole: 'AXGroup' }),
    getBrowserDom: async () => ({ title: '哔哩哔哩排行榜', url: 'https://www.bilibili.com/v/popular/rank/all', items: [{ text: '在宿舍举办了一场校运会！ 742.8万', href: 'https://www.bilibili.com/video/BV1sYUvz7EyQ/', x: 100, y: 400, width: 600, height: 80 }] }),
  })
  const snap = await observer({})
  assert.equal(snap.ok, true)
  assert.equal(snap.web.title, '哔哩哔哩排行榜')
  assert.equal(snap.web.count, 1)
  assert.match(snap.web.items[0].href, /BV1sYUvz7EyQ/)
})
