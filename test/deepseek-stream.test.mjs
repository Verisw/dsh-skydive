import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeepSeekStreamService, DESKTOP_ACTION_TOOL, DEEPSEEK_MODEL, DEEPSEEK_PROVIDER, LOCAL_ACTION_TOOL, PILOT_SYSTEM_PROMPT, parseExactLabelCommand, resolveExactLabelTarget } from '../lib/deepseek-stream.js'

test('DeepSeek streaming service calls ctx.llm.stream with compact low-reasoning request and emits deltas', async () => {
  let tick = 0
  const now = () => ++tick
  let captured = null
  const llm = {
    stream(options) {
      captured = options
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'reasoning-delta', index: 1, text: '想想' }
        yield { type: 'text-delta', index: 0, text: '你' }
        yield { type: 'text-delta', index: 0, text: '好。' }
        yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const service = createDeepSeekStreamService({ llm, now })
  assert.equal(service.available(), true)
  const deltas = []
  const result = await service.stream('  问题  ', { onDelta: (delta, full) => deltas.push([delta, full]) })
  assert.equal(result.ok, true)
  assert.equal(result.text, '你好。')
  assert.deepEqual(deltas, [['你', '你'], ['好。', '你好。']])
  assert.equal(result.model, DEEPSEEK_MODEL)
  assert.equal(result.provider, DEEPSEEK_PROVIDER)
  assert.equal(result.reasoningEffort, 'low')
  assert.equal(result.firstTokenMs, 1)
  assert.equal(result.elapsedMs, 2)
  assert.equal(result.reasoningChars, 2)
  assert.deepEqual(result.usage, { inputTokens: 5, outputTokens: 2, totalTokens: 7 })
  assert.equal(result.finish, 'stop')
  assert.equal(captured.provider, DEEPSEEK_PROVIDER)
  assert.equal(captured.model, DEEPSEEK_MODEL)
  assert.equal(captured.reasoningEffort, 'low')
  assert.equal(captured.system, PILOT_SYSTEM_PROMPT)
  assert.match(captured.system, /鲸鱼娘快答/)
  assert.equal(captured.maxTokens, 512)
  assert.equal(captured.temperature, 0.2)
  assert.deepEqual(captured.messages, [{ role: 'user', content: [{ type: 'text', text: '问题' }] }])
  const snapshot = service.snapshot()
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.elapsedMs, 2)
})

test('DeepSeek streaming service reports terminal errors, aborts and thrown failures without partial text', async () => {
  const errorLlm = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: '半句' }
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'slow down' } } }
      })()
    },
  }
  const errored = await createDeepSeekStreamService({ llm: errorLlm }).stream('hi')
  assert.deepEqual([errored.ok, errored.code, errored.message], [false, 'RATE_LIMIT', 'slow down'])
  assert.equal(errored.text, undefined)

  const controller = new AbortController()
  controller.abort()
  const aborted = await createDeepSeekStreamService({ llm: errorLlm }).stream('hi', { signal: controller.signal })
  assert.equal(aborted.ok, false)
  assert.equal(aborted.code, 'aborted')

  const throwingLlm = { stream() { return { [Symbol.asyncIterator]() { return { next: async () => { throw Object.assign(new Error('network down'), { code: 'TRANSPORT' }) } } } } } }
  const failed = await createDeepSeekStreamService({ llm: throwingLlm }).stream('hi')
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'TRANSPORT')
  assert.equal(failed.message, 'network down')
})

test('DeepSeek streaming service handles missing service, empty input and empty response safely', async () => {
  const missing = createDeepSeekStreamService({ llm: null })
  assert.equal(missing.available(), false)
  const unavailable = await missing.stream('你好')
  assert.deepEqual([unavailable.ok, unavailable.code], [false, 'llm-unavailable'])
  assert.equal((await missing.stream('   ')).code, 'empty-input')

  const emptyLlm = {
    stream() {
      return (async function* () {
        yield { type: 'reasoning-delta', index: 0, text: '只有思考' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const empty = await createDeepSeekStreamService({ llm: emptyLlm }).stream('你好')
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'empty-response')
})

test('DeepSeek streaming service supports lazy DSH service lookup and effort override', async () => {
  let effort = null
  const service = createDeepSeekStreamService({
    getLlm: () => ({
      stream(options) {
        effort = options.reasoningEffort
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: 'ok' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }),
    defaultReasoningEffort: 'low',
  })
  assert.equal(service.available(), true)
  const result = await service.stream('ping', { reasoningEffort: 'off' })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'ok')
  assert.equal(result.reasoningEffort, 'off')
  assert.equal(effort, 'off')
  const invalid = await service.stream('ping', { reasoningEffort: 'turbo' })
  assert.equal(invalid.reasoningEffort, 'low')
})

test('DeepSeek vision stream captures the screen, saves a durable attachment and attaches the image', async () => {
  let captured = null
  let saved = null
  const ref = { id: 'att-screen-1', mediaType: 'image/jpeg', bytes: 4, width: 1280, height: 800 }
  const service = createDeepSeekStreamService({
    getLlm: () => ({
      stream(options) {
        captured = options
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '看到桌面。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }),
    capture: {
      capture: async () => ({
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        mediaType: 'image/jpeg', width: 1280, height: 800, bytes: 4, capturedAt: 42,
      }),
    },
    getAttachments: () => ({
      async saveImage(input) {
        saved = input
        return ref
      },
    }),
  })
  assert.equal(service.visionAvailable(), true)
  const result = await service.streamWithScreen('屏幕上是什么？')
  assert.equal(result.ok, true)
  assert.equal(result.text, '看到桌面。')
  assert.deepEqual(result.screen, { width: 1280, height: 800, bytes: 4, capturedAt: 42 })
  assert.equal(saved.mediaType, 'image/jpeg')
  assert.equal(saved.name, 'skydive-screen.jpg')
  assert.equal(Buffer.from(saved.data).toString('hex'), 'ffd8ffd9')
  assert.deepEqual(captured.messages[0].content, [
    { type: 'text', text: '屏幕上是什么？' },
    { type: 'image', attachment: ref },
  ])

  const noVision = createDeepSeekStreamService({ llm: { stream() {} } })
  assert.equal(noVision.visionAvailable(), false)
  const unavailable = await noVision.streamWithScreen('看看屏幕')
  assert.deepEqual([unavailable.ok, unavailable.code], [false, 'vision-unavailable'])

  const captureFailure = createDeepSeekStreamService({
    llm: { stream() {} },
    capture: { capture: async () => { throw Object.assign(new Error('no screen'), { code: 'capture-failed' }) } },
    getAttachments: () => ({ async saveImage() { return ref } }),
  })
  const failed = await captureFailure.streamWithScreen('看看屏幕')
  assert.deepEqual([failed.ok, failed.code, failed.message], [false, 'capture-failed', 'no screen'])
})

test('DeepSeek streaming service assembles streamed tool-call deltas and passes tool schemas', async () => {
  let captured = null
  const llm = {
    stream(options) {
      captured = options
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utter' }
        yield { type: 'tool-call-delta', index: 0, id: 'call-1', argumentsDelta: 'ance":"打开计算器"}' }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const result = await createDeepSeekStreamService({ llm }).stream('打开计算器', { tools: [LOCAL_ACTION_TOOL] })
  assert.equal(result.ok, true)
  assert.equal(result.text, '')
  assert.equal(result.finish, 'tool-calls')
  assert.deepEqual(result.toolCalls, [{ id: 'call-1', name: 'skydive_local_action', arguments: '{"utterance":"打开计算器"}' }])
  assert.deepEqual(captured.tools, [LOCAL_ACTION_TOOL])
  assert.equal(LOCAL_ACTION_TOOL.parameters.additionalProperties, false)
})

test('DeepSeek act loop executes an allowlisted local action then streams a screen report', async () => {
  const requests = []
  const llm = {
    stream(options) {
      requests.push(options)
      if (requests.length === 1) {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterance":"打开计算器"}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: '已经打开计算器，' }
        yield { type: 'text-delta', index: 0, text: '船长。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  let captures = 0
  const ref = { id: 'att-screen', mediaType: 'image/jpeg' }
  const service = createDeepSeekStreamService({
    llm,
    capture: {
      capture: async () => {
        const capturedAt = ++captures
        return { buffer: Buffer.from([0xff, 0xd8, 0xff, capturedAt & 0xff]), mediaType: 'image/jpeg', width: 1440, height: 900, bytes: 4, capturedAt }
      },
    },
    getAttachments: () => ({ saveImage: async () => ref }),
    getOcr: () => ({
      recognizeBuffer: async () => ({
        ok: true, width: 1440, height: 900, count: 1,
        lines: [{ text: '计算器', pixelX: 20, pixelY: 30, pixelWidth: 40, pixelHeight: 16 }],
      }),
    }),
  })
  const events = []
  const deltas = []
  const executed = []
  const result = await service.act('帮我打开计算器', {
    withScreen: true,
    onEvent: event => events.push(event),
    onDelta: (delta, full) => deltas.push([delta, full]),
    stateReader: async () => ({
      ok: true, appName: 'Finder', bundleId: 'com.apple.finder', windowTitle: 'Downloads',
      axElements: [
        { role: 'AXButton', title: 'Send', x: 10, y: 20, width: 80, height: 30 },
        { role: 'AXMenuBarItem', title: 'File', x: 0, y: 0, width: 40, height: 20 },
      ],
    }),
    quickParser: utterance => utterance === '打开计算器' ? { kind: 'open-app', target: 'Calculator', message: '秒开 计算器 啦～' } : null,
    quickRunner: async action => { executed.push(action); return { ok: true, kind: action.kind, message: action.message } },
  })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'action')
  assert.equal(result.text, '已经打开计算器，船长。')
  assert.deepEqual(result.action, { utterance: '打开计算器', result: '秒开 计算器 啦～' })
  assert.deepEqual(result.actions, [{ utterance: '打开计算器', result: '秒开 计算器 啦～' }])
  assert.deepEqual(executed, [{ kind: 'open-app', target: 'Calculator', message: '秒开 计算器 啦～' }])
  assert.deepEqual(events, [{ type: 'action', index: 1, total: 1, utterance: '打开计算器' }])
  assert.deepEqual(deltas, [['已经打开计算器，', '已经打开计算器，'], ['船长。', '已经打开计算器，船长。']])
  assert.equal(result.screen.capturedAt, 2)
  assert.equal(captures, 2)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].tools[0].name, LOCAL_ACTION_TOOL.name)
  assert.equal(requests[0].tools[1].name, DESKTOP_ACTION_TOOL.name)
  assert.match(requests[0].messages[0].content[0].text, /本地状态卡：当前前台：Finder \(com\.apple\.finder\)；窗口：Downloads/)
  assert.match(requests[0].messages[0].content[0].text, /可交互控件：E1:Button「Send」@\(10,20,80×30\)/)
  assert.equal(requests[0].messages[0].content[0].text.includes('File'), false)
  assert.match(requests[0].messages[0].content[0].text, /本地 OCR 状态卡（坐标 \[x,y,w×h\] 为截图像素）：\n\(20,30,40×16\) 计算器/)
  assert.deepEqual(result.ocr, { width: 1440, height: 900, count: 1 })
  assert.deepEqual(requests[1].tools, [LOCAL_ACTION_TOOL, DESKTOP_ACTION_TOOL])
  assert.match(requests[1].system, /skydive_desktop_action/)
  assert.match(requests[1].messages[0].content[0].text, /已执行步骤：\n1\. 打开计算器 → 秒开 计算器 啦～/)
  assert.deepEqual(requests[1].messages[0].content[1], { type: 'image', attachment: ref })
})

test('DeepSeek act loop replies without tool calls and rejects unsupported or malformed tool calls', async () => {
  const replyService = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '这个动作需要完整桌面领航，请用发送按钮交给 DSH 桌面执行。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const replyDeltas = []
  const reply = await replyService.act('帮我拖拽窗口', { withScreen: false, onDelta: delta => replyDeltas.push(delta) })
  assert.equal(reply.ok, true)
  assert.equal(reply.kind, 'reply')
  assert.equal(reply.handoff, true)
  assert.equal(reply.handoffReason, 'dsh-agent')
  assert.equal(replyDeltas.length, 1)

  const toolService = (argsText) => createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: argsText }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  let quickCalls = 0
  const unsupported = await toolService('{"utterance":"帮我写一封邮件"}').act('帮我写一封邮件', {
    withScreen: false,
    quickParser: () => null,
    quickRunner: async () => { quickCalls++; return { ok: true } },
  })
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.code, 'unsupported-action')
  assert.equal(quickCalls, 0)

  const malformed = await toolService('{not json').act('打开计算器', { withScreen: false })
  assert.equal(malformed.ok, false)
  assert.equal(malformed.code, 'invalid-action-arguments')
})

test('DeepSeek act loop validates and executes a batch of up to four local actions in order', async () => {
  const requests = []
  const llm = {
    stream(options) {
      requests.push(options)
      if (requests.length === 1) {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'call-batch', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterances":["静音","打开桌面"]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: '已经静音并打开了桌面。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const order = []
  const events = []
  const service = createDeepSeekStreamService({ llm })
  const result = await service.act('静音并打开桌面', {
    withScreen: false,
    onEvent: event => events.push(event),
    quickParser: utterance => utterance === '静音'
      ? { kind: 'set-muted', muted: true, message: '已静音～' }
      : utterance === '打开桌面' ? { kind: 'open-path', target: '/Users/demo/Desktop', message: '秒开 桌面 啦～' } : null,
    quickRunner: async action => {
      order.push(action.kind)
      if (action.kind === 'set-muted') return { ok: true, kind: action.kind, message: '已静音～' }
      await new Promise(resolve => setTimeout(resolve, 15))
      return { ok: true, kind: action.kind, message: '秒开 桌面 啦～' }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'action')
  assert.deepEqual(order, ['set-muted', 'open-path'])
  assert.deepEqual(events, [
    { type: 'action', index: 1, total: 2, utterance: '静音' },
    { type: 'action', index: 2, total: 2, utterance: '打开桌面' },
  ])
  assert.deepEqual(result.actions, [
    { utterance: '静音', result: '已静音～' },
    { utterance: '打开桌面', result: '秒开 桌面 啦～' },
  ])
  assert.deepEqual(result.action, result.actions[0])
  assert.match(requests[1].messages[0].content[0].text, /已执行步骤：\n1\. 静音 → 已静音～\n2\. 打开桌面 → 秒开 桌面 啦～/)
  assert.deepEqual(requests[0].tools, [LOCAL_ACTION_TOOL, DESKTOP_ACTION_TOOL])
  assert.equal(requests[0].tools[0].parameters.properties.utterances.maxItems, 4)

  const limited = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'c', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterances":["a","b","c","d","e"]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  let ran = 0
  const rejected = await limited.act('五个动作', {
    withScreen: false,
    quickParser: () => ({ kind: 'noop', message: 'x' }),
    quickRunner: async () => { ran++; return { ok: true, message: 'x' } },
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'too-many-actions')
  assert.equal(ran, 0)
})

test('DeepSeek act loop executes native desktop actions across multiple screenshot rounds', async () => {
  const requests = []
  const llm = {
    stream(options) {
      requests.push(options)
      if (requests.length === 1) {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'click-1', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"click","x":100,"y":200}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      }
      if (requests.length === 2) {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'type-1', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"type","text":"你好"}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: '已点击并输入。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  let captures = 0
  const ref = { id: 'att-screen', mediaType: 'image/jpeg' }
  const desktopCalls = []
  const events = []
  const service = createDeepSeekStreamService({
    llm,
    capture: {
      capture: async () => {
        const capturedAt = ++captures
        return { buffer: Buffer.from([0xff, 0xd8, 0xff, capturedAt & 0xff]), mediaType: 'image/jpeg', width: 1440, height: 900, bytes: 4, capturedAt }
      },
    },
    getAttachments: () => ({ saveImage: async () => ref }),
  })
  const result = await service.act('点击按钮并输入你好', {
    withScreen: true,
    onEvent: event => events.push(event),
    desktopRunner: async action => {
      desktopCalls.push(action)
      return { ok: true, message: action.kind === 'click' ? '已点击' : '已输入' }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'action')
  assert.equal(result.text, '已点击并输入。')
  assert.deepEqual(desktopCalls, [{ kind: 'click', x: 100, y: 200 }, { kind: 'type', text: '你好' }])
  assert.deepEqual(events, [
    { type: 'desktop-action', index: 1, total: 1, action: { kind: 'click', x: 100, y: 200 }, description: '左键点击 (100, 200)' },
    { type: 'desktop-action', index: 2, total: 1, action: { kind: 'type', text: '你好' }, description: '输入文字「你好」' },
  ])
  assert.deepEqual(result.actions, [
    { utterance: '左键点击 (100, 200)', result: '已点击' },
    { utterance: '输入文字「你好」', result: '已输入' },
  ])
  assert.equal(result.executed[1].type, 'desktop')
  assert.equal(result.executed[1].index, 2)
  assert.equal(captures, 3)
  assert.equal(result.screen.capturedAt, 3)
  assert.equal(requests.length, 3)
  for (const request of requests) {
    assert.deepEqual(request.tools, [LOCAL_ACTION_TOOL, DESKTOP_ACTION_TOOL])
    assert.deepEqual(request.messages[0].content[1], { type: 'image', attachment: ref })
  }
  assert.match(requests[1].messages[0].content[0].text, /已执行步骤：\n1\. 左键点击 \(100, 200\) → 已点击/)
  assert.match(requests[2].messages[0].content[0].text, /2\. 输入文字「你好」 → 已输入/)

  const fallbackEvents = []
  const fallbackDeltas = []
  const cappedService = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'click-2', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"click","x":5,"y":6}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  const capped = await cappedService.act('点一下', {
    withScreen: false,
    maxRounds: 1,
    onEvent: event => fallbackEvents.push(event),
    onDelta: delta => fallbackDeltas.push(delta),
    desktopRunner: async () => ({ ok: true, message: '已点击' }),
  })
  assert.equal(capped.ok, true)
  assert.match(capped.text, /已执行：左键点击 \(5, 6\) → 已点击（已达到快引擎轮次上限，后续步骤可由 DSH 继续）/)
  assert.equal(capped.handoff, true)
  assert.equal(capped.handoffReason, 'rounds-exhausted')
  assert.equal(capped.handoffRecommended, true)
  assert.equal(fallbackDeltas.length, 1)
  assert.equal(fallbackEvents.length, 1)
})

test('DeepSeek act loop rejects disallowed desktop actions before executing any action in the round', async () => {
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'tool-call-delta', index: 0, id: 'local-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterance":"静音"}' }
        yield { type: 'tool-call-delta', index: 1, id: 'desk-1', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"key","keyCode":12,"modifiers":["cmd"]}' }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  let localRuns = 0
  let desktopRuns = 0
  const result = await createDeepSeekStreamService({ llm }).act('静音并退出应用', {
    withScreen: false,
    quickParser: () => ({ kind: 'set-muted', message: '已静音～' }),
    quickRunner: async () => { localRuns++; return { ok: true, message: '已静音～' } },
    desktopRunner: async () => { desktopRuns++; return { ok: true, message: 'done' } },
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'invalid-desktop-action')
  assert.equal(localRuns, 0)
  assert.equal(desktopRuns, 0)
  assert.deepEqual(result.executed, [])
})

test('DeepSeek pilot telemetry aggregates tokens/latency, enforces token budget and detects handoff replies', async () => {
  let tick = 0
  const now = () => ++tick
  let failNext = false
  const llm = {
    stream() {
      if (failNext) {
        return (async function* () {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'slow' } } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'ok' }
        yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150, cacheReadTokens: 10 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const service = createDeepSeekStreamService({ llm, now })
  await service.stream('one')
  await service.stream('two')
  failNext = true
  const failed = await service.stream('three')
  assert.equal(failed.ok, false)
  const stats = service.telemetry()
  assert.equal(stats.calls, 3)
  assert.equal(stats.ok, 2)
  assert.equal(stats.errors, 1)
  assert.equal(stats.inputTokens, 200)
  assert.equal(stats.outputTokens, 100)
  assert.equal(stats.totalTokens, 300)
  assert.equal(stats.cacheReadTokens, 20)
  assert.equal(typeof stats.avgFirstTokenMs, 'number')
  assert.deepEqual(stats.lastError, { code: 'TIMEOUT', message: 'slow' })
  assert.equal(service.snapshot().stats.calls, 3)

  let budgetRequests = 0
  const budgetService = createDeepSeekStreamService({
    llm: {
      stream() {
        budgetRequests += 1
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterance":"静音"}' }
          yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 30, totalTokens: 110 } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  const budgetDeltas = []
  const budgeted = await budgetService.act('静音', {
    withScreen: false,
    maxTotalTokens: 100,
    quickParser: () => ({ kind: 'set-muted', message: '已静音～' }),
    quickRunner: async () => ({ ok: true, message: '已静音～' }),
    onDelta: delta => budgetDeltas.push(delta),
  })
  assert.equal(budgeted.ok, true)
  assert.equal(budgeted.budgetExceeded, true)
  assert.equal(budgeted.handoff, true)
  assert.equal(budgeted.handoffReason, 'budget-exceeded')
  assert.equal(budgeted.handoffRecommended, true)
  assert.match(budgeted.text, /后续步骤交给 DSH 继续/)
  assert.equal(budgetRequests, 1, 'budget stop must avoid the next model call')
  assert.match(budgeted.text, /已执行：静音 → 已静音～/)
  assert.match(budgeted.text, /已达到本次 token 预算 100/)
  assert.equal(budgeted.actions.length, 1)
  assert.equal(budgeted.usage.totalTokens, 110)
  assert.equal(budgetDeltas.length, 1)

  const handoffService = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '这个动作需要完整桌面领航，请用发送按钮交给 DSH 桌面执行。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const handoff = await handoffService.act('拖拽窗口', { withScreen: false })
  assert.equal(handoff.kind, 'reply')
  assert.equal(handoff.handoff, true)
  assert.equal(handoff.handoffReason, 'dsh-agent')
  assert.equal(handoff.handoffRecommended, true)
})

test('DeepSeek vision capture reuses attachment and OCR when screenshot bytes are unchanged', async () => {
  let buffer = Buffer.from([1, 2, 3, 4])
  let captureCount = 0
  let saveCount = 0
  let ocrCount = 0
  const service = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: 'ok' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
    capture: {
      capture: async () => ({ buffer, mediaType: 'image/jpeg', width: 100, height: 80, bytes: buffer.length, capturedAt: ++captureCount }),
    },
    getAttachments: () => ({
      saveImage: async () => { saveCount += 1; return { id: `att-${saveCount}`, mediaType: 'image/jpeg' } },
    }),
    getOcr: () => ({
      recognizeBuffer: async () => {
        ocrCount += 1
        return { ok: true, width: 100, height: 80, count: 1, lines: [{ text: 'hello', pixelX: 1, pixelY: 2, pixelWidth: 3, pixelHeight: 4 }] }
      },
    }),
  })
  const first = await service.streamWithScreen('one')
  const second = await service.streamWithScreen('two')
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(captureCount, 2)
  assert.equal(saveCount, 1)
  assert.equal(ocrCount, 1)
  assert.deepEqual(service.telemetry().capture, { captures: 2, cacheHits: 1, ocrRuns: 1, prewarms: 0 })

  buffer = Buffer.from([9, 9, 9, 9])
  const third = await service.streamWithScreen('three')
  assert.equal(third.ok, true)
  assert.equal(captureCount, 3)
  assert.equal(saveCount, 2)
  assert.equal(ocrCount, 2)
  assert.deepEqual(service.telemetry().capture, { captures: 3, cacheHits: 1, ocrRuns: 2, prewarms: 0 })
})

test('DeepSeek act keeps screenshots by default and omits repeated ones only when explicitly enabled with rich local context', async () => {
  const buffer = Buffer.from([1, 2, 3, 4])
  async function runScenario({ rich, omit }) {
    const requests = []
    let captures = 0
    let ocrCalls = 0
    const service = createDeepSeekStreamService({
      llm: {
        stream(options) {
          requests.push(options)
          if (requests.length === 1) {
            return (async function* () {
              yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterance":"静音"}' }
              yield { type: 'finish', reason: { kind: 'tool-calls' } }
            })()
          }
          return (async function* () {
            yield { type: 'text-delta', index: 0, text: '已静音，任务完成。' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      },
      capture: {
        capture: async () => ({ buffer, mediaType: 'image/jpeg', width: 100, height: 80, bytes: buffer.length, capturedAt: ++captures }),
      },
      getAttachments: () => ({ saveImage: async () => ({ id: 'att-1', mediaType: 'image/jpeg' }) }),
      getOcr: rich
        ? () => ({
            recognizeBuffer: async () => {
              ocrCalls += 1
              return { ok: true, width: 100, height: 80, count: 6, lines: Array.from({ length: 6 }, (_, i) => ({ text: `line ${i}`, pixelX: 0, pixelY: i * 10, pixelWidth: 50, pixelHeight: 8 })) }
            },
          })
        : undefined,
    })
    const result = await service.act('静音', {
      withScreen: true,
      omitUnchangedScreenshot: omit,
      quickParser: () => ({ kind: 'mute' }),
      quickRunner: async () => ({ ok: true, message: '已静音' }),
      stateReader: async () => ({
        ok: true, appName: 'Test',
        axElements: rich
          ? [
              { role: 'AXButton', title: 'A', x: 0, y: 0, width: 10, height: 10 },
              { role: 'AXButton', title: 'B', x: 0, y: 20, width: 10, height: 10 },
              { role: 'AXButton', title: 'C', x: 0, y: 40, width: 10, height: 10 },
            ]
          : [],
      }),
    })
    return { result, requests, captures, ocrCalls, stats: service.telemetry() }
  }

  const defaultRich = await runScenario({ rich: true, omit: false })
  assert.equal(defaultRich.result.ok, true)
  assert.equal(defaultRich.requests[1].messages[0].content.length, 2, 'default behavior keeps full screenshots every round for visual quality')
  assert.equal(defaultRich.requests[1].messages[0].content[1].type, 'image')
  assert.match(defaultRich.requests[1].messages[0].content[0].text, /最新屏幕截图已附上/)
  assert.equal(defaultRich.stats.imageOmittedRounds, 0)
  assert.equal(defaultRich.ocrCalls, 1, 'frame cache still avoids duplicate OCR')

  const rich = await runScenario({ rich: true, omit: true })
  assert.equal(rich.result.ok, true)
  assert.equal(rich.requests.length, 2)
  assert.equal(rich.requests[0].messages[0].content.length, 2, 'first round always attaches the screenshot')
  assert.equal(rich.requests[1].messages[0].content.length, 1, 'explicit opt-in omits repeated image on unchanged rich context')
  assert.equal(rich.requests[1].messages[0].content[0].type, 'text')
  assert.match(rich.requests[1].messages[0].content[0].text, /本轮屏幕与上一轮完全相同，未重复附截图/)
  assert.equal(rich.stats.imageOmittedRounds, 1)
  assert.equal(rich.stats.capture.cacheHits, 1)
  assert.equal(rich.ocrCalls, 1)

  const poor = await runScenario({ rich: false, omit: true })
  assert.equal(poor.result.ok, true)
  assert.equal(poor.requests[1].messages[0].content.length, 2, 'text-poor unchanged screen keeps the image even with opt-in')
  assert.equal(poor.requests[1].messages[0].content[1].type, 'image')
  assert.equal(poor.stats.imageOmittedRounds, 0)
})

test('DeepSeek pilot conversation memory carries prior turns, stays bounded, records act once and clears', async () => {
  let calls = 0
  const requests = []
  const service = createDeepSeekStreamService({
    llm: {
      stream(options) {
        requests.push(options)
        const n = ++calls
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: `回复${n}` }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  await service.stream('打开计算器')
  await service.stream('把它关掉')
  const secondText = requests[1].messages[0].content[0].text
  assert.match(secondText, /最近对话上下文/)
  assert.match(secondText, /用户：打开计算器/)
  assert.match(secondText, /助手：回复1/)
  assert.equal(service.historyLength(), 4)
  assert.deepEqual(service.history().map(item => item.role), ['user', 'assistant', 'user', 'assistant'])

  await service.stream('独立问题', { history: [] })
  assert.equal(service.historyLength(), 4, 'explicit history override must not mutate stored memory')
  assert.equal(requests[2].messages[0].content[0].text.includes('打开计算器'), false)

  service.clearHistory()
  assert.equal(service.historyLength(), 0)
  for (let i = 0; i < 10; i += 1) await service.stream(`q${i}`)
  assert.equal(service.historyLength(), 16)
  assert.equal(service.history()[0].content, 'q2')
  assert.equal(service.history().at(-1).content, '回复13')

  let actCalls = 0
  const actService = createDeepSeekStreamService({
    llm: {
      stream() {
        actCalls += 1
        if (actCalls === 1) {
          return (async function* () {
            yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: LOCAL_ACTION_TOOL.name, argumentsDelta: '{"utterance":"静音"}' }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
          })()
        }
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '已执行：静音' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const acted = await actService.act('静音', {
    withScreen: false,
    quickParser: () => ({ kind: 'mute' }),
    quickRunner: async () => ({ ok: true, message: '已静音' }),
  })
  assert.equal(acted.ok, true)
  assert.equal(actCalls, 2)
  assert.equal(actService.historyLength(), 2, 'act records one user/assistant turn, not each tool round')
  assert.equal(actService.history()[0].content, '静音')
  assert.match(actService.history()[1].content, /已执行：静音/)
})

test('DeepSeek desktop tool supports AX press and located scroll with strict validation', async () => {
  let requests = 0
  const actions = []
  const service = createDeepSeekStreamService({
    llm: {
      stream() {
        requests += 1
        if (requests === 1) {
          return (async function* () {
            yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"press","title":"发送","role":"AXButton"}' }
            yield { type: 'tool-call-delta', index: 1, id: 'call-2', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"scroll","deltaY":120,"deltaX":0,"x":100,"y":200}' }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
          })()
        }
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '已完成。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const result = await service.act('点击发送并滚动', {
    withScreen: false,
    desktopRunner: async action => {
      actions.push(action)
      return { ok: true, message: '完成' }
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'action')
  assert.equal(actions.length, 2)
  assert.deepEqual(actions[0], { kind: 'press', title: '发送', role: 'AXButton' })
  assert.deepEqual(actions[1], { kind: 'scroll', deltaY: 120, deltaX: 0, x: 100, y: 200 })
  assert.match(result.executed[0].utterance, /AX 触发 Button「发送」/)
  assert.match(result.executed[1].utterance, /滚动 120/)

  let desktopRuns = 0
  const invalidService = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'call-3', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"press"}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  const invalid = await invalidService.act('触发空控件', {
    withScreen: false,
    desktopRunner: async () => { desktopRuns += 1; return { ok: true } },
  })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'invalid-desktop-action')
  assert.equal(desktopRuns, 0)
})

test('DeepSeek deducts duplicate desktop calls in one round and validates press count', async () => {
  let requests = 0
  const runs = []
  const service = createDeepSeekStreamService({
    llm: {
      stream() {
        requests += 1
        if (requests === 1) {
          return (async function* () {
            yield { type: 'tool-call-delta', index: 0, id: 'c1', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"type","text":"完成-42"}' }
            yield { type: 'tool-call-delta', index: 1, id: 'c2', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"type","text":"完成-42"}' }
            yield { type: 'tool-call-delta', index: 2, id: 'c3', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"press","title":"任务按钮","role":"AXButton","count":2}' }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
          })()
        }
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '完成。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const result = await service.act('完成任务', {
    withScreen: false,
    desktopRunner: async action => { runs.push(action); return { ok: true, message: '完成' } },
  })
  assert.equal(result.ok, true)
  assert.equal(runs.length, 2, 'identical duplicate desktop action is dropped before execution')
  assert.deepEqual(runs[0], { kind: 'type', text: '完成-42' })
  assert.equal(runs[1].kind, 'press')
  assert.equal(runs[1].count, 2)
  assert.equal(result.executed.length, 2)

  let badRuns = 0
  const badService = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'c4', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"press","title":"发送","count":4}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  const bad = await badService.act('按四次', { withScreen: false, desktopRunner: async () => { badRuns += 1; return { ok: true } } })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'invalid-desktop-action')
  assert.equal(badRuns, 0)
})

test('DeepSeek stream reports max-tokens when reasoning consumes the whole output budget', async () => {
  const service = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'reasoning-delta', index: 0, text: 'thinking without emitting visible text' }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        })()
      },
    },
  })
  const result = await service.stream('复杂任务')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'max-tokens')
  assert.match(result.message, /最大输出 token/)
})

test('Exact-label command parsing and resolution stay deterministic and skip risky labels', () => {
  assert.deepEqual(parseExactLabelCommand('请帮我点击「任务按钮」两次'), { label: '任务按钮', count: 2, candidates: ['任务按钮', '任务'] })
  assert.deepEqual(parseExactLabelCommand('点一下计算器'), { label: '计算器', count: 1, candidates: ['计算器'] })
  assert.deepEqual(parseExactLabelCommand('按下“发送”'), null)
  assert.deepEqual(parseExactLabelCommand('点击删除按钮'), null)
  assert.deepEqual(parseExactLabelCommand('打开计算器'), null)
  assert.deepEqual(parseExactLabelCommand('点一下'), null)
  const unique = resolveExactLabelTarget(parseExactLabelCommand('点击任务按钮'), [
    { role: 'AXButton', title: '任务按钮', x: 10, y: 20, width: 80, height: 30, enabled: true },
    { role: 'AXButton', title: '其他按钮', x: 100, y: 20, width: 80, height: 30, enabled: true },
  ])
  assert.equal(unique.source, 'ax')
  assert.equal(unique.label, '任务按钮')
  const ambiguous = resolveExactLabelTarget(parseExactLabelCommand('点击任务按钮'), [
    { role: 'AXButton', title: '任务按钮', x: 10, y: 20, width: 80, height: 30 },
    { role: 'AXButton', title: '任务按钮', x: 100, y: 20, width: 80, height: 30 },
  ])
  assert.equal(ambiguous.ambiguous, true)
  assert.equal(ambiguous.count, 2)
})

test('DeepSeek act uses a unique AX label directly with zero model calls and press count', async () => {
  let llmCalls = 0
  const desktopRuns = []
  const events = []
  const service = createDeepSeekStreamService({
    llm: { stream() { llmCalls += 1; throw new Error('model should not be called') } },
  })
  const state = {
    ok: true,
    appName: 'SkydiveTaskProbe',
    bundleId: 'local.skydive.taskprobe',
    axElements: [
      { role: 'AXButton', title: '任务按钮', description: '任务按钮', x: 700, y: 160, width: 180, height: 40, enabled: true },
      { role: 'AXTextField', description: '任务输入框', x: 740, y: 480, width: 440, height: 36, enabled: true },
    ],
  }
  const result = await service.act('请帮我点击「任务按钮」两次', {
    withScreen: false,
    stateReader: async () => state,
    onEvent: event => events.push(event),
    desktopRunner: async action => { desktopRuns.push(action); return { ok: true, message: '已触发' } },
  })
  assert.equal(result.ok, true)
  assert.equal(result.fastPath, 'exact-label')
  assert.equal(llmCalls, 0)
  assert.equal(desktopRuns.length, 1)
  assert.deepEqual(desktopRuns[0], { kind: 'press', count: 2, role: 'AXButton', title: '任务按钮' })
  assert.match(result.text, /AX 触发 Button「任务按钮」 ×2/)
  assert.equal(result.usage.totalTokens, 0)
  assert.equal(result.target.source, 'ax')
  assert.equal(result.target.count, 2)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'desktop-action')
  assert.equal(events[0].fastPath, 'exact-label')
  assert.equal(service.telemetry().fastPathHits, 1)
  assert.equal(service.telemetry().calls, 0)
  assert.equal(service.historyLength(), 2)
  assert.equal(typeof result.timings.totalMs, 'number')
})

test('Ambiguous or risky exact-label requests fall back to the model', async () => {
  let llmCalls = 0
  const desktopRuns = []
  const service = createDeepSeekStreamService({
    llm: {
      stream() {
        llmCalls += 1
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '需要你确认具体目标。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const ambiguousState = {
    ok: true, appName: 'Demo',
    axElements: [
      { role: 'AXButton', title: '同名', x: 10, y: 20, width: 60, height: 24 },
      { role: 'AXButton', title: '同名', x: 200, y: 20, width: 60, height: 24 },
    ],
  }
  const amb = await service.act('点击同名', { withScreen: false, stateReader: async () => ambiguousState, desktopRunner: async action => { desktopRuns.push(action); return { ok: true, message: '完成' } } })
  assert.equal(amb.ok, true)
  assert.equal(amb.fastPath, undefined)
  assert.equal(llmCalls, 1)
  assert.equal(desktopRuns.length, 0)
  const risky = await service.act('点击删除', {
    withScreen: false,
    stateReader: async () => ({ ok: true, appName: 'Demo', axElements: [{ role: 'AXButton', title: '删除', x: 10, y: 20, width: 60, height: 24 }] }),
    desktopRunner: async action => { desktopRuns.push(action); return { ok: true, message: '完成' } },
  })
  assert.equal(risky.ok, true)
  assert.equal(llmCalls, 2)
  assert.equal(desktopRuns.length, 0)
})

test('OCR label fallback resolves a unique text coordinate and prewarm reuses the captured frame', async () => {
  let llmCalls = 0
  const desktopRuns = []
  let ocrRuns = 0
  const buffer = Buffer.from([1, 2, 3, 4])
  const service = createDeepSeekStreamService({
    llm: { stream() { llmCalls += 1; throw new Error('model should not be called') } },
    capture: { capture: async () => ({ buffer, width: 100, height: 80, bytes: buffer.length, capturedAt: 1 }) },
    getAttachments: () => ({ saveImage: async () => ({ id: 'att-1', mediaType: 'image/jpeg' }) }),
    getOcr: () => ({
      recognizeBuffer: async () => {
        ocrRuns += 1
        return { ok: true, width: 100, height: 80, count: 2, lines: [
          { text: '计算器', pixelX: 20, pixelY: 30, pixelWidth: 40, pixelHeight: 16 },
          { text: '其他文字', pixelX: 0, pixelY: 0, pixelWidth: 20, pixelHeight: 10 },
        ] }
      },
    }),
  })
  const warm = await service.prewarm({ withScreen: true })
  assert.equal(warm.ok, true)
  assert.equal(warm.cached, false)
  assert.equal(warm.screen.width, 100)
  const result = await service.act('点击计算器', {
    withScreen: true,
    stateReader: async () => ({ ok: true, appName: 'Demo', axElements: [] }),
    desktopRunner: async action => { desktopRuns.push(action); return { ok: true, message: '已点击' } },
  })
  assert.equal(result.ok, true)
  assert.equal(result.fastPath, 'exact-label')
  assert.equal(result.target.source, 'ocr')
  assert.equal(llmCalls, 0)
  assert.equal(ocrRuns, 1)
  assert.deepEqual(desktopRuns[0], { kind: 'click', x: 40, y: 38, button: 'left', count: 1 })
  assert.deepEqual(service.telemetry().capture, { captures: 2, cacheHits: 1, ocrRuns: 1, prewarms: 1 })
})

test('DeepSeek model can act by semantic E# targetId and receives refreshed state cards', async () => {
  let requests = 0
  const prompts = []
  const actions = []
  let stateReads = 0
  const service = createDeepSeekStreamService({
    llm: {
      stream(options) {
        prompts.push(options.messages[0].content[0].text)
        requests += 1
        if (requests === 1) {
          return (async function* () {
            yield { type: 'tool-call-delta', index: 0, id: 'c1', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"press","targetId":"E1"}' }
            yield { type: 'tool-call-delta', index: 1, id: 'c2', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"click","targetId":"E2"}' }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
          })()
        }
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: '处理好了。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const state = {
    ok: true, appName: 'SkydiveTaskProbe',
    axElements: [
      { role: 'AXButton', title: '任务按钮', description: '任务按钮', x: 700, y: 160, width: 180, height: 40, enabled: true },
      { role: 'AXTextField', description: '任务输入框', x: 740, y: 480, width: 440, height: 36, enabled: true },
    ],
  }
  const result = await service.act('完成界面任务', {
    withScreen: false,
    stateReader: async () => { stateReads += 1; return state },
    desktopRunner: async action => { actions.push(action); return { ok: true, message: '完成' } },
  })
  assert.equal(result.ok, true)
  assert.equal(requests, 2)
  assert.equal(stateReads, 2, 'state card is refreshed after each action round')
  assert.match(prompts[0], /可交互控件：E1:Button「任务按钮」/)
  assert.match(prompts[0], /E2:TextField「任务输入框」/)
  assert.match(prompts[0], /语义目标：状态卡中的 E#/)
  assert.equal(actions.length, 2)
  assert.deepEqual(actions[0], { kind: 'press', title: '任务按钮', role: 'AXButton' })
  assert.equal(actions[0].targetId, undefined)
  assert.deepEqual(actions[1], { kind: 'click', x: 960, y: 498, button: 'left', count: 1 })
  assert.equal(result.executed[0].action.title, '任务按钮')
  assert.equal(typeof result.timings.modelMs, 'number')

  let badRuns = 0
  const badService = createDeepSeekStreamService({
    llm: {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'c3', name: DESKTOP_ACTION_TOOL.name, argumentsDelta: '{"kind":"click","targetId":"E9"}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      },
    },
  })
  const bad = await badService.act('点未知控件', {
    withScreen: false,
    stateReader: async () => state,
    desktopRunner: async () => { badRuns += 1; return { ok: true } },
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'invalid-desktop-action')
  assert.match(bad.message, /E9 不在当前状态卡中/)
  assert.equal(badRuns, 0)
})
