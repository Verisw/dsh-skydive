import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createSkydiveRuntime, registerCommandRoutes, registerRealtimeRoutes, registerRoutes, registerTools,
} from '../lib/host.js'
import { CaptureError } from '../lib/capture.js'
import { createHotkeyService } from '../lib/hotkey.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-host-test-'))
}

class MockResponse {
  constructor() {
    this.statusCode = 200
    this.headers = {}
    this.chunks = []
    this.writableEnded = false
    this.destroyed = false
  }
  setHeader(name, value) { this.headers[String(name).toLowerCase()] = value }
  write(chunk) {
    if (chunk !== undefined) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    return true
  }
  end(chunk) {
    if (chunk !== undefined) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    this.writableEnded = true
  }
  get buffer() { return Buffer.concat(this.chunks) }
  get text() { return this.buffer.toString('utf8') }
  json() { return JSON.parse(this.text) }
}

function mockRequest(method, body) {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { for (const chunk of payload) yield chunk },
  }
}

function fakeWebServer() {
  const routes = new Map()
  return {
    routes,
    register(route) {
      const key = `${route.kind}:${route.path}`
      assert.equal(routes.has(key), false, `duplicate route ${key}`)
      routes.set(key, route)
      return () => routes.delete(key)
    },
    async call(pathname, { method = 'GET', body, peer = { principal: { kind: 'owner' } } } = {}) {
      const route = routes.get(`exact:${pathname}`)
      assert.ok(route, `no route for ${pathname}`)
      const res = new MockResponse()
      await route.handler(mockRequest(method, body), res, peer)
      return res
    },
  }
}

function fakeTools() {
  const map = new Map()
  return {
    map,
    register(tool) {
      assert.equal(map.has(tool.name), false, `duplicate tool ${tool.name}`)
      map.set(tool.name, tool)
      return () => map.delete(tool.name)
    },
  }
}

function makeRuntime(overrides = {}) {
  let clock = 1000
  const fakeCapture = {
    capture: async () => ({ buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mimeType: 'image/jpeg', width: 1920, height: 1080, bytes: 4, capturedAt: 777 }),
  }
  const runtime = createSkydiveRuntime({
    dataDir: overrides.dataDir || tempDir(),
    platform: 'darwin',
    now: () => ++clock,
    captureFactory: () => overrides.capture || fakeCapture,
  })
  return runtime
}

test('routes are owner-only and cover state, config, frame and clear', async () => {
  const web = fakeWebServer()
  const runtime = makeRuntime()
  const dispose = registerRoutes(web, runtime, { info() {}, warn() {} }, null, null, async () => ({
    ok: true,
    state: { appName: 'Demo', bundleId: 'com.demo', trusted: false, apps: [] },
  }))
  assert.equal(web.routes.size, 11)

  const state = await web.call('/api/skydive/state')
  assert.equal(state.statusCode, 200)
  assert.equal(state.json().ok, true)
  assert.equal(state.headers['cache-control'], 'no-store')
  assert.equal(state.json().settings.captureEnabled, true)

  const screenState = await web.call('/api/skydive/screen-state')
  assert.equal(screenState.statusCode, 200)
  assert.deepEqual(screenState.json(), { ok: true, state: { appName: 'Demo', bundleId: 'com.demo', trusted: false, apps: [] } })
  const guestState = await web.call('/api/skydive/screen-state', { peer: { principal: { kind: 'guest' } } })
  assert.equal(guestState.statusCode, 403)
  const statePost = await web.call('/api/skydive/screen-state', { method: 'POST' })
  assert.equal(statePost.statusCode, 405)
  assert.equal(statePost.headers.allow, 'GET')

  const denied = await web.call('/api/skydive/state', { peer: { principal: { kind: 'guest' } } })
  assert.equal(denied.statusCode, 403)
  assert.equal(denied.json().code, 'owner-required')

  const notAllowed = await web.call('/api/skydive/state', { method: 'POST' })
  assert.equal(notAllowed.statusCode, 405)
  assert.equal(notAllowed.headers.allow, 'GET, HEAD')

  const head = await web.call('/api/skydive/state', { method: 'HEAD' })
  assert.equal(head.statusCode, 200)
  assert.equal(head.buffer.length, 0)

  const config = await web.call('/api/skydive/config', { method: 'POST', body: { mouseSpeed: 'slow', customInstructions: '先问再做', frameIntervalMs: 1200 } })
  assert.equal(config.statusCode, 200)
  assert.equal(config.json().settings.mouseSpeed, 'slow')
  assert.equal(config.json().settings.customInstructions, '先问再做')
  assert.equal(config.json().settings.frameIntervalMs, 1200)
  assert.equal(runtime.store.settings.frameIntervalMs, 1200)

  const invalid = await web.call('/api/skydive/config', { method: 'POST', body: { mouseSpeed: 'ludicrous' } })
  assert.equal(invalid.statusCode, 400)
  assert.equal(invalid.json().code, 'invalid-config')
  assert.equal(runtime.store.settings.mouseSpeed, 'slow')

  const frame = await web.call('/api/skydive/frame')
  assert.equal(frame.statusCode, 200)
  assert.equal(frame.headers['content-type'], 'image/jpeg')
  assert.equal(frame.headers['cache-control'], 'no-store, max-age=0')
  assert.equal(frame.headers['x-skydive-width'], '1920')
  assert.equal(frame.headers['x-skydive-height'], '1080')
  assert.equal(frame.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual([...frame.buffer], [0xff, 0xd8, 0xff, 0xd9])
  assert.equal(runtime.store.snapshot().capture.ok, true)
  assert.equal(runtime.store.snapshot().capture.width, 1920)

  const avatar = await web.call('/api/skydive/avatar')
  assert.equal(avatar.statusCode, 200)
  assert.equal(avatar.headers['content-type'], 'image/jpeg')
  assert.equal(avatar.headers['x-content-type-options'], 'nosniff')
  assert.match(avatar.headers['cache-control'], /private/)
  assert.ok(avatar.buffer.length > 20000)
  assert.deepEqual([...avatar.buffer.subarray(0, 2)], [0xff, 0xd8])
  assert.equal(web.routes.get('exact:/api/skydive/avatar').auth, 'anonymous')

  await web.call('/api/skydive/config', { method: 'POST', body: { captureEnabled: false } })
  const disabled = await web.call('/api/skydive/frame')
  assert.equal(disabled.statusCode, 409)
  assert.equal(disabled.json().code, 'capture-disabled')

  runtime.store.addAnnotation({ kind: 'dot', x: 0.5, y: 0.5 })
  runtime.store.say('鲸鱼娘在干活', 'working')
  const cleared = await web.call('/api/skydive/clear', { method: 'POST', body: {} })
  assert.equal(cleared.statusCode, 200)
  assert.equal(cleared.json().annotations.length, 0)
  assert.equal(cleared.json().whale.updatedAt, 0)

  runtime.store.addAnnotation({ kind: 'dot', x: 0.5, y: 0.5 })
  const onlyAnnotations = await web.call('/api/skydive/clear', { method: 'POST', body: { annotationsOnly: true } })
  assert.equal(onlyAnnotations.json().annotations.length, 0)

  const keep = runtime.store.addAnnotation({ kind: 'dot', x: 0.2, y: 0.2 })
  const removeMe = runtime.store.addAnnotation({ kind: 'circle', x: 0.6, y: 0.6 })
  runtime.store.say('保持播报', 'working')
  const singleRemoved = await web.call('/api/skydive/clear', { method: 'POST', body: { annotationId: removeMe.id } })
  assert.equal(singleRemoved.statusCode, 200)
  assert.deepEqual(singleRemoved.json().annotations.map(a => a.id), [keep.id])
  assert.equal(singleRemoved.json().whale.text, '保持播报')

  const emptyHistory = await web.call('/api/skydive/history')
  assert.equal(emptyHistory.statusCode, 200)
  assert.deepEqual(emptyHistory.json(), { ok: true, revision: runtime.store.snapshot().revision, limit: 40, commands: [] })
  const guestHistory = await web.call('/api/skydive/history', { peer: { principal: { kind: 'guest' } } })
  assert.equal(guestHistory.statusCode, 403)
  const historyMethod = await web.call('/api/skydive/history', { method: 'DELETE' })
  assert.equal(historyMethod.statusCode, 405)
  assert.equal(historyMethod.headers.allow, 'GET, POST')
  runtime.store.recordCommand({ sessionId: 'demo-session', text: '打开设置', mode: 'queue' })
  const loadedHistory = await web.call('/api/skydive/history')
  assert.deepEqual(loadedHistory.json().commands.map(entry => [entry.text, entry.mode, entry.status]), [['打开设置', 'queue', 'sent']])
  const clearedHistory = await web.call('/api/skydive/history', { method: 'POST', body: {} })
  assert.equal(clearedHistory.statusCode, 200)
  assert.deepEqual(clearedHistory.json().commands, [])

  dispose()
  assert.equal(web.routes.size, 0)
})

test('capture failures become a structured 503 and do not throw from the route', async () => {
  const web = fakeWebServer()
  const runtime = makeRuntime({
    capture: { capture: async () => { throw new CaptureError('capture-failed', 'screen recording permission denied') } },
  })
  const dispose = registerRoutes(web, runtime, { info() {}, warn() {} })
  const response = await web.call('/api/skydive/frame')
  assert.equal(response.statusCode, 503)
  assert.equal(response.json().ok, false)
  assert.equal(response.json().code, 'capture-failed')
  assert.match(response.json().message, /permission denied/)
  assert.equal(runtime.store.snapshot().capture.ok, false)
  assert.equal(runtime.store.snapshot().capture.error, 'capture-failed')
  dispose()
})

test('command routes validate owner/session and call agent followup, steer and cancel', async () => {
  const web = fakeWebServer()
  const runtime = makeRuntime()
  const calls = []
  const agents = {
    get(id) {
      if (id !== 'demo-session') return undefined
      return {
        status: 'running',
        followup(message) { calls.push({ op: 'followup', message }) },
        steer(message) { calls.push({ op: 'steer', message }) },
        cancel(cause) { calls.push({ op: 'cancel', cause }) },
      }
    },
  }
  const quickActions = []
  const quickRunner = async (action) => {
    quickActions.push(action)
    if (action.target === 'MissingApp') return { ok: false, kind: action.kind, message: 'not found' }
    return { ok: true, kind: action.kind, message: `秒办 ${action.target || action.kind}` }
  }
  const dispose = registerCommandRoutes(web, runtime, agents, { info() {}, warn() {} }, quickRunner)
  assert.equal(web.routes.size, 2)

  const queued = await web.call('/api/skydive/command', { method: 'POST', body: { sessionId: 'demo-session', text: '  把窗口切到深色  ', displayText: '把窗口切到深色', mode: 'queue' } })
  assert.equal(queued.statusCode, 200)
  assert.deepEqual(queued.json(), { ok: true, accepted: true, mode: 'queue' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].op, 'followup')
  assert.equal(calls[0].message.role, 'user')
  assert.equal(calls[0].message.content[0].type, 'text')
  assert.equal(calls[0].message.content[0].text, '把窗口切到深色')
  assert.equal(calls[0].message.source.kind, 'user')
  assert.match(calls[0].message.id, /^[0-9a-f-]{36}$/)
  assert.equal(Object.isFrozen(calls[0].message), true)

  const steered = await web.call('/api/skydive/command', { method: 'POST', body: { sessionId: 'demo-session', text: '改成只读', mode: 'steer' } })
  assert.equal(steered.statusCode, 200)
  assert.equal(steered.json().mode, 'steer')
  assert.equal(calls[1].op, 'steer')
  assert.equal(calls[1].message.content[0].text, '改成只读')
  assert.deepEqual(runtime.store.historySnapshot().commands.map(entry => [entry.text, entry.mode, entry.status]), [
    ['把窗口切到深色', 'queue', 'sent'],
    ['改成只读', 'steer', 'sent'],
  ])

  const cancelled = await web.call('/api/skydive/cancel', { method: 'POST', body: { sessionId: 'demo-session' } })
  assert.equal(cancelled.statusCode, 200)
  assert.deepEqual(cancelled.json(), { ok: true, accepted: true, cancelled: true })
  assert.deepEqual(calls[2], { op: 'cancel', cause: { kind: 'user' } })
  assert.equal(runtime.store.historySnapshot().commands[1].status, 'cancelled')

  const callsBeforeQuick = calls.length
  const quick = await web.call('/api/skydive/command', {
    method: 'POST',
    body: { sessionId: 'demo-session', text: 'Skydive 实时桌面协作 完整提示词', displayText: '打开计算器', mode: 'queue' },
  })
  assert.equal(quick.statusCode, 200)
  assert.deepEqual(quick.json(), { ok: true, accepted: true, mode: 'queue', quick: { kind: 'open-app', message: '秒办 Calculator' } })
  assert.equal(calls.length, callsBeforeQuick, 'quick action must not wake the agent')
  assert.deepEqual(quickActions.at(-1), { kind: 'open-app', target: 'Calculator', message: '秒开 计算器 啦～' })
  assert.equal(runtime.store.historySnapshot().commands.at(-1).text, '打开计算器')
  assert.equal(runtime.store.historySnapshot().commands.at(-1).status, 'sent')

  const fallback = await web.call('/api/skydive/command', {
    method: 'POST',
    body: { sessionId: 'demo-session', text: '完整提示词回退', displayText: '打开 MissingApp', mode: 'queue' },
  })
  assert.equal(fallback.statusCode, 200)
  assert.equal(fallback.json().quick, undefined)
  assert.equal(calls.at(-1).op, 'followup')
  assert.equal(calls.at(-1).message.content[0].text, '完整提示词回退')
  assert.equal(runtime.store.historySnapshot().commands.at(-1).text, '打开 MissingApp')

  const missing = await web.call('/api/skydive/cancel', { method: 'POST', body: { sessionId: 'unknown-session' } })
  assert.deepEqual(missing.json(), { ok: true, accepted: true, cancelled: false })
  const missingCommand = await web.call('/api/skydive/command', { method: 'POST', body: { sessionId: 'unknown-session', text: 'hi' } })
  assert.equal(missingCommand.statusCode, 409)
  assert.equal(missingCommand.json().code, 'session-not-found')
  const empty = await web.call('/api/skydive/command', { method: 'POST', body: { sessionId: 'demo-session', text: '   ' } })
  assert.equal(empty.statusCode, 400)
  assert.equal(empty.json().code, 'empty-command')
  const noSession = await web.call('/api/skydive/command', { method: 'POST', body: { text: 'hi' } })
  assert.equal(noSession.statusCode, 400)
  const denied = await web.call('/api/skydive/command', { method: 'POST', body: { sessionId: 'demo-session', text: 'hi' }, peer: { principal: { kind: 'guest' } } })
  assert.equal(denied.statusCode, 403)
  const wrongMethod = await web.call('/api/skydive/command')
  assert.equal(wrongMethod.statusCode, 405)
  dispose()
  assert.equal(web.routes.size, 0)
})

test('DeepSeek pilot stream route is owner-only, streams NDJSON deltas and reports unavailable', async () => {
  const web = fakeWebServer()
  const runtime = makeRuntime()
  let available = true
  let sawSignal = false
  let historyCleared = false
  const fakePilot = {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    defaultReasoningEffort: 'low',
    historyLength: () => (historyCleared ? 0 : 4),
    clearHistory() { historyCleared = true },
    prewarm: async ({ withScreen }) => ({ ok: true, cached: false, screen: { width: 1920, height: 1080, bytes: 345000, capturedAt: 99, withScreen } }),
    snapshot: () => ({ ok: true, elapsedMs: 12, firstTokenMs: 4 }),
    available: () => available,
    visionAvailable: () => true,
    async stream(text, { onDelta, signal }) {
      sawSignal = Boolean(signal)
      onDelta('你', '你')
      onDelta('好', '你好')
      return {
        ok: true, text: '你好', elapsedMs: 12, firstTokenMs: 4, reasoningChars: 0,
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', finish: 'stop',
      }
    },
    async streamWithScreen(text, { onDelta, signal }) {
      const result = await this.stream(text, { onDelta, signal })
      result.screen = { width: 1920, height: 1080, bytes: 999, capturedAt: 77 }
      return result
    },
    async act(text, { onDelta, onEvent }) {
      if (String(text).includes('fast-label')) return { ok: true, kind: 'action', text: '已执行：AX 触发 Button「任务按钮」 ×2 → 完成', fastPath: 'exact-label', timings: { captureMs: 1, stateMs: 2, modelMs: 0, actionMs: 3, totalMs: 6 }, executed: [{ index: 1, type: 'desktop', utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }], action: { utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }, actions: [{ utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }] }
      if (String(text).includes('max-token')) return { ok: false, code: 'max-tokens', message: '模型推理耗尽最大输出 token', executed: [{ index: 1, type: 'desktop', utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }] }
      onEvent({ type: 'action', utterance: '打开计算器' })
      onDelta('已打开计算器', '已打开计算器')
      return {
        ok: true, kind: 'action', text: '已打开计算器', action: { utterance: '打开计算器', result: '秒开 计算器 啦～' },
        actions: [{ utterance: '打开计算器', result: '秒开 计算器 啦～' }],
        screen: { width: 1920, height: 1080, bytes: 999, capturedAt: 88 },
        elapsedMs: 20, firstTokenMs: 8, reasoningChars: 0,
        usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
        provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low', finish: 'stop',
      }
    },
  }
  const dispose = registerRoutes(web, runtime, { info() {}, warn() {} }, null, fakePilot)
  assert.equal(web.routes.size, 11)

  const status = await web.call('/api/skydive/pilot/stream')
  assert.equal(status.statusCode, 200)
  assert.equal(status.json().available, true)
  assert.equal(status.json().vision, true)
  assert.equal(status.json().provider, 'deepseek-official')
  assert.equal(status.json().model, 'deepseek-flash')
  assert.equal(status.json().historyLength, 4)
  const prewarmRes = await web.call('/api/skydive/pilot/prewarm', { method: 'POST', body: { withScreen: true, withState: false } })
  assert.equal(prewarmRes.statusCode, 200)
  assert.equal(prewarmRes.json().ok, true)
  assert.equal(prewarmRes.json().cached, false)
  assert.equal(prewarmRes.json().stateWarm, false)
  assert.equal(prewarmRes.json().screen.capturedAt, 99)
  assert.equal(prewarmRes.json().screen.withScreen, true)
  const prewarmGuest = await web.call('/api/skydive/pilot/prewarm', { method: 'POST', body: { withScreen: true }, peer: { principal: { kind: 'guest' } } })
  assert.equal(prewarmGuest.statusCode, 403)
  const prewarmWrongMethod = await web.call('/api/skydive/pilot/prewarm')
  assert.equal(prewarmWrongMethod.statusCode, 405)
  assert.equal(prewarmWrongMethod.headers.allow, 'POST')
  const historyStatus = await web.call('/api/skydive/pilot/history')
  assert.equal(historyStatus.statusCode, 200)
  assert.equal(historyStatus.json().historyLength, 4)
  const clearedHistory = await web.call('/api/skydive/pilot/history', { method: 'DELETE' })
  assert.equal(clearedHistory.statusCode, 200)
  assert.equal(clearedHistory.json().cleared, true)
  assert.equal(clearedHistory.json().historyLength, 0)
  assert.equal(historyCleared, true)
  const guestHistory = await web.call('/api/skydive/pilot/history', { peer: { principal: { kind: 'guest' } } })
  assert.equal(guestHistory.statusCode, 403)
  assert.equal(status.json().reasoningEffort, 'low')

  const streamed = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: '  你是谁  ' } })
  assert.equal(streamed.statusCode, 200)
  assert.match(streamed.headers['content-type'], /application\/x-ndjson/)
  const events = streamed.text.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(events.map(event => event.type), ['start', 'delta', 'delta', 'done'])
  assert.deepEqual(events.slice(1, 3).map(event => event.delta), ['你', '好'])
  assert.equal(events.at(-1).text, '你好')
  assert.equal(events.at(-1).elapsedMs, 12)
  assert.equal(events.at(-1).firstTokenMs, 4)
  assert.equal(events.at(-1).usage.outputTokens, 2)
  assert.equal(sawSignal, true, 'route must pass an AbortSignal to the stream service')

  const visionStreamed = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: '屏幕上是什么', withScreen: true } })
  assert.equal(visionStreamed.statusCode, 200)
  const visionEvents = visionStreamed.text.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(visionEvents[0].vision, true)
  assert.equal(visionEvents.at(-1).type, 'done')
  assert.deepEqual(visionEvents.at(-1).screen, { width: 1920, height: 1080, bytes: 999, capturedAt: 77 })

  const actionStreamed = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: '打开计算器', withScreen: true, mode: 'act' } })
  assert.equal(actionStreamed.statusCode, 200)
  const actionEvents = actionStreamed.text.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(actionEvents[0].mode, 'act')
  assert.equal(actionEvents[0].vision, true)
  assert.deepEqual(actionEvents.find(event => event.type === 'action'), { type: 'action', utterance: '打开计算器' })
  assert.equal(actionEvents.at(-1).type, 'done')
  assert.equal(actionEvents.at(-1).kind, 'action')
  assert.deepEqual(actionEvents.at(-1).action, { utterance: '打开计算器', result: '秒开 计算器 啦～' })
  assert.deepEqual(actionEvents.at(-1).actions, [{ utterance: '打开计算器', result: '秒开 计算器 啦～' }])
  assert.equal(actionEvents.at(-1).screen.capturedAt, 88)

  const fastLabelStreamed = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: 'fast-label task', withScreen: false, mode: 'act' } })
  assert.equal(fastLabelStreamed.statusCode, 200)
  const fastLabelEvents = fastLabelStreamed.text.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(fastLabelEvents.at(-1).type, 'done')
  assert.equal(fastLabelEvents.at(-1).fastPath, 'exact-label')
  assert.equal(fastLabelEvents.at(-1).timings.totalMs, 6)
  assert.deepEqual(fastLabelEvents.at(-1).executed, [{ index: 1, type: 'desktop', utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }])
  const handoffErrorStreamed = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: 'max-token complex task', withScreen: false, mode: 'act' } })
  assert.equal(handoffErrorStreamed.statusCode, 200)
  const handoffErrorEvents = handoffErrorStreamed.text.trim().split('\n').map(line => JSON.parse(line))
  const handoffErrorEvent = handoffErrorEvents.at(-1)
  assert.equal(handoffErrorEvent.type, 'error')
  assert.equal(handoffErrorEvent.code, 'max-tokens')
  assert.equal(handoffErrorEvent.handoff, true)
  assert.deepEqual(handoffErrorEvent.executed, [{ index: 1, type: 'desktop', utterance: 'AX 触发 Button「任务按钮」 ×2', result: '完成' }])

  const guest = await web.call('/api/skydive/pilot/stream', { peer: { principal: { kind: 'guest' } } })
  assert.equal(guest.statusCode, 403)
  const wrongMethod = await web.call('/api/skydive/pilot/stream', { method: 'DELETE' })
  assert.equal(wrongMethod.statusCode, 405)
  assert.equal(wrongMethod.headers.allow, 'GET, POST')

  const empty = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: '   ' } })
  assert.equal(empty.statusCode, 400)
  assert.equal(empty.json().code, 'empty-prompt')

  available = false
  const unavailable = await web.call('/api/skydive/pilot/stream', { method: 'POST', body: { text: '你好' } })
  assert.equal(unavailable.statusCode, 503)
  assert.equal(unavailable.json().code, 'llm-unavailable')
  const statusOff = await web.call('/api/skydive/pilot/stream')
  assert.equal(statusOff.json().available, false)

  dispose()
  assert.equal(web.routes.size, 0)
})

test('pilot speak route streams DeepSeek TTS PCM chunks as NDJSON and reports unavailable', async () => {
  const web = fakeWebServer()
  const runtime = makeRuntime()
  let resolvedVoice = null
  const fakeTts = {
    resolve(request) {
      resolvedVoice = request.voice || 'stella'
      return {
        provider: { info: { id: 'deepseek-tts', name: 'DeepSeek TTS', audio: { encoding: 'pcm-s16le', sampleRate: 16000 } } },
        text: request.text,
        voice: resolvedVoice,
      }
    },
    async *synthesize(spec) {
      assert.equal(spec.text, '你好船长')
      assert.equal(spec.voice, 'stella')
      yield new Uint8Array([1, 2, 3])
      yield new Uint8Array([4, 5])
    },
  }
  const dispose = registerRoutes(web, runtime, { info() {}, warn() {} }, null, null, null, () => fakeTts)
  assert.equal(web.routes.size, 11)

  const streamed = await web.call('/api/skydive/pilot/speak', { method: 'POST', body: { text: '  你好船长  ' } })
  assert.equal(streamed.statusCode, 200)
  assert.match(streamed.headers['content-type'], /application\/x-ndjson/)
  const events = streamed.text.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(events.map(event => event.type), ['tts-start', 'audio', 'audio', 'tts-done'])
  assert.equal(events[0].providerId, 'deepseek-tts')
  assert.equal(events[0].providerName, 'DeepSeek TTS')
  assert.equal(events[0].voice, 'stella')
  assert.equal(events[0].sampleRate, 16000)
  assert.equal(events[0].encoding, 'pcm-s16le')
  assert.deepEqual([...Buffer.from(events[1].data, 'base64')], [1, 2, 3])
  assert.deepEqual([...Buffer.from(events[2].data, 'base64')], [4, 5])
  assert.equal(resolvedVoice, 'stella')

  const guest = await web.call('/api/skydive/pilot/speak', { method: 'POST', body: { text: '你好' }, peer: { principal: { kind: 'guest' } } })
  assert.equal(guest.statusCode, 403)
  const wrongMethod = await web.call('/api/skydive/pilot/speak')
  assert.equal(wrongMethod.statusCode, 405)
  assert.equal(wrongMethod.headers.allow, 'POST')
  const empty = await web.call('/api/skydive/pilot/speak', { method: 'POST', body: { text: '   ' } })
  assert.equal(empty.statusCode, 400)
  assert.equal(empty.json().code, 'empty-text')
  const tooLong = await web.call('/api/skydive/pilot/speak', { method: 'POST', body: { text: '字'.repeat(501) } })
  assert.equal(tooLong.statusCode, 400)
  assert.equal(tooLong.json().code, 'text-too-long')
  dispose()
  assert.equal(web.routes.size, 0)

  const offWeb = fakeWebServer()
  const offDispose = registerRoutes(offWeb, runtime, { info() {}, warn() {} }, null, null, null, () => null)
  assert.equal(offWeb.routes.size, 11)
  const unavailable = await offWeb.call('/api/skydive/pilot/speak', { method: 'POST', body: { text: '你好' } })
  assert.equal(unavailable.statusCode, 503)
  assert.equal(unavailable.json().code, 'tts-unavailable')
  offDispose()
})

test('tools register, expose JSON schemas and execute against the shared store', async () => {
  const tools = fakeTools()
  const runtime = makeRuntime()
  const dispose = registerTools(tools, runtime, { info() {} })
  assert.deepEqual([...tools.map.keys()].sort(), ['skydive_annotate', 'skydive_clear', 'skydive_report', 'skydive_say'])
  for (const tool of tools.map.values()) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 20)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(typeof tool.execute, 'function')
  }
  const annotate = tools.map.get('skydive_annotate')
  const result = await annotate.execute({ kind: 'circle', x: 0.25, y: 0.5, radius: 0.05, color: 'pink' }, {})
  assert.equal(result.ok, true)
  assert.match(result.result, /circle/)
  assert.equal(runtime.store.snapshot().annotations.length, 1)
  assert.deepEqual(annotate.output.render({}, result), [{ type: 'text', text: result.result }])

  const say = tools.map.get('skydive_say')
  const said = await say.execute({ text: '找到啦～', mood: 'done' }, {})
  assert.equal(said.ok, true)
  assert.equal(runtime.store.snapshot().whale.text, '找到啦～')
  assert.equal(runtime.store.snapshot().whale.mood, 'done')

  const reports = []
  runtime.onTaskReport = async report => { reports.push(report); return { ok: true } }
  const reportTool = tools.map.get('skydive_report')
  const reported = await reportTool.execute({ taskId: 'task-1', ok: true, summary: '已在 B 站打开播放量最高的视频。' }, {})
  assert.equal(reported.ok, true)
  assert.match(reported.result, /回注/)
  assert.deepEqual(reports, [{ taskId: 'task-1', ok: true, summary: '已在 B 站打开播放量最高的视频。' }])
  runtime.onTaskReport = null
  const offline = await reportTool.execute({ summary: '任务完成' }, {})
  assert.match(offline.result, /当前没有进行中的全双工会话/)

  const clear = tools.map.get('skydive_clear')
  const cleared = await clear.execute({}, {})
  assert.match(cleared.result, /1 条/)
  assert.equal(runtime.store.snapshot().annotations.length, 0)

  await assert.rejects(() => annotate.execute({ kind: 'spiral', x: 0, y: 0 }, {}), /kind/)
  dispose()
  assert.equal(tools.map.size, 0)
})

test('hotkey routes expose status and an owner-only SSE event stream', async () => {
  const web = fakeWebServer()
  const runtime = makeRuntime()
  let listener = null
  const fakeHotkey = {
    snapshot: () => ({
      ready: true,
      active: true,
      message: '全局快捷键已就绪',
      shortcuts: { continuous: 'Control+Option+Space', single: 'Control+Option+M' },
      revision: 0,
      events: [],
    }),
    subscribe(fn) { listener = fn; return () => { if (listener === fn) listener = null } },
  }
  const dispose = registerRoutes(web, runtime, { info() {}, warn() {} }, fakeHotkey)
  assert.equal(web.routes.size, 13)

  const status = await web.call('/api/skydive/hotkey')
  assert.equal(status.statusCode, 200)
  assert.equal(status.json().ok, true)
  assert.equal(status.json().ready, true)
  assert.equal(status.json().shortcuts.continuous, 'Control+Option+Space')
  const denied = await web.call('/api/skydive/hotkey', { peer: { principal: { kind: 'guest' } } })
  assert.equal(denied.statusCode, 403)

  const route = web.routes.get('exact:/api/skydive/hotkey/events')
  assert.ok(route)
  assert.equal(route.auth, 'required')
  const writes = []
  const reqHandlers = {}
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value },
    flushHeaders() {},
    write(chunk) { writes.push(String(chunk)); return true },
    on() {},
    end() {},
  }
  const req = { method: 'GET', on(type, fn) { reqHandlers[type] = fn } }
  await route.handler(req, res, { principal: { kind: 'owner' } })
  assert.equal(res.statusCode, 200)
  assert.match(res.headers['content-type'], /text\/event-stream/)
  assert.match(writes[0], /event: hello/)
  assert.ok(listener, 'SSE handler should subscribe to hotkey events')
  listener({ type: 'continuous', revision: 1 })
  assert.match(writes.at(-1), /event: hotkey/)
  assert.match(writes.at(-1), /"type":"continuous"/)
  reqHandlers.close?.()
  assert.equal(listener, null, 'closing the request unsubscribes')
  dispose()
  assert.equal(web.routes.size, 0)
})

test('hotkey service reports unavailable platforms without spawning a helper', () => {
  const service = createHotkeyService({ platform: 'linux', autoStart: false })
  const snap = service.snapshot()
  assert.equal(snap.ready, false)
  assert.equal(snap.active, false)
  assert.match(snap.message, /macOS/)
  assert.equal(snap.shortcuts.continuous, 'Control+Option+Space')
  assert.equal(snap.shortcuts.stop, 'Shift+Command+Period')
  assert.equal(typeof service.updateHotkeys, 'function')
  service.dispose()
})

test('hotkey service normalizes updated combos and rejects conflicts', async () => {
  const service = createHotkeyService({ platform: 'linux', autoStart: false })
  const updated = await service.updateHotkeys({ continuous: 'ctrl+alt+v', single: 'Command+Shift+F8', stop: 'Command+Option+.' })
  assert.equal(updated.shortcuts.continuous, 'Control+Option+V')
  assert.equal(updated.shortcuts.single, 'Shift+Command+F8')
  assert.equal(updated.shortcuts.stop, 'Option+Command+Period')
  await assert.rejects(() => service.updateHotkeys({ continuous: 'Control+Option+V', single: 'ctrl+alt+v', stop: 'Option+Command+Period' }), /不同/)
  await assert.rejects(() => service.updateHotkeys({ continuous: 'Control+Option+V', single: 'Shift+Command+F8', stop: 'Shift+Command+F8' }), /不同/)
  assert.equal(service.snapshot().shortcuts.continuous, 'Control+Option+V')
  service.dispose()
})

test('realtime HTTP routes are owner-only and expose status/start/events/audio/text/config/stop', async () => {
  const web = fakeWebServer()
  const calls = { start: [], audio: [], text: [], withScreen: [], stop: 0 }
  const listeners = new Set()
  let state = { configured: true, available: true, active: false, ready: false, model: 'gemini-3.8-live', sessionId: null, turns: 0, usage: {}, stats: {} }
  const fake = {
    status: () => ({ ...state }),
    snapshot: () => ({ ...state }),
    start(options) {
      calls.start.push(options)
      state = { ...state, active: true, sessionId: options.sessionId, model: options.model || 'gemini-3.8-live' }
      for (const listener of listeners) listener({ type: 'starting', model: state.model })
      return { ok: true, ...state }
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    pushAudio(data) {
      calls.audio.push(data)
      return data ? { ok: true } : { ok: false, code: 'invalid-audio', message: '音频分片为空或过大。' }
    },
    sendText(text) {
      calls.text.push(text)
      return text ? { ok: true } : { ok: false, code: 'empty-text', message: '文本内容为空。' }
    },
    configure(patch) {
      calls.configure = patch
      state = { ...state, model: patch.model || state.model, voice: patch.voice || state.voice }
      return { ok: true, configured: true, model: state.model, voice: state.voice, message: 'Gemini 配置已保存。' }
    },
    setWithScreen(enabled) {
      calls.withScreen.push(enabled)
      state = { ...state, withScreen: enabled }
      return { ok: true, withScreen: enabled }
    },
    stop() {
      calls.stop += 1
      state = { ...state, active: false, ready: false }
      for (const listener of listeners) listener({ type: 'stopped', reason: 'user' })
      return { ok: true, ...state }
    },
  }
  const dispose = registerRealtimeRoutes(web, fake, {})
  assert.equal(web.routes.size, 7)
  const guest = await web.call('/api/skydive/realtime/status', { peer: { principal: { kind: 'guest' } } })
  assert.equal(guest.statusCode, 403)
  const status = await web.call('/api/skydive/realtime/status')
  assert.equal(status.statusCode, 200)
  assert.equal(status.json().configured, true)
  const wrong = await web.call('/api/skydive/realtime/start')
  assert.equal(wrong.statusCode, 405)
  assert.equal(wrong.headers.allow, 'POST')
  const start = await web.call('/api/skydive/realtime/start', { method: 'POST', body: { sessionId: 'demo-session', withScreen: false, greet: false, model: 'gemini-4-live', voice: 'Puck' } })
  assert.equal(start.statusCode, 200)
  assert.deepEqual(calls.start[0], { sessionId: 'demo-session', model: 'gemini-4-live', voice: 'Puck', withScreen: false, greet: false })
  const events = await web.call('/api/skydive/realtime/events')
  assert.equal(events.statusCode, 200)
  assert.match(events.headers['content-type'], /ndjson/)
  assert.equal(JSON.parse(events.text.trim().split('\n')[0]).type, 'snapshot')
  const audio = await web.call('/api/skydive/realtime/audio', { method: 'POST', body: { audioBase64: 'QUFBQQ==' } })
  assert.equal(audio.statusCode, 200)
  assert.equal(calls.audio.at(-1), 'QUFBQQ==')
  const emptyAudio = await web.call('/api/skydive/realtime/audio', { method: 'POST', body: {} })
  assert.equal(emptyAudio.statusCode, 409)
  const text = await web.call('/api/skydive/realtime/text', { method: 'POST', body: { text: '你好' } })
  assert.equal(text.statusCode, 200)
  assert.equal(calls.text.at(-1), '你好')
  const config = await web.call('/api/skydive/realtime/config', { method: 'POST', body: { withScreen: false } })
  assert.equal(config.statusCode, 200)
  assert.equal(calls.withScreen.at(-1), false)
  const geminiConfig = await web.call('/api/skydive/realtime/config', { method: 'POST', body: { apiKey: 'secret-key', model: 'gemini-3.8-live', voice: 'Puck' } })
  assert.equal(geminiConfig.statusCode, 200)
  assert.deepEqual(calls.configure, { apiKey: 'secret-key', model: 'gemini-3.8-live', voice: 'Puck' })
  assert.equal(geminiConfig.json().configured, true)
  assert.equal(geminiConfig.json().status.model, 'gemini-3.8-live')
  const stop = await web.call('/api/skydive/realtime/stop', { method: 'POST', body: {} })
  assert.equal(stop.statusCode, 200)
  assert.equal(calls.stop, 1)
  const lines = events.text.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(lines.at(-1).type, 'stopped')
  assert.equal(events.writableEnded, true)
  dispose()
  assert.equal(web.routes.size, 0)
})
