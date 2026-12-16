import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeepSeekStreamService, DEEPSEEK_MODEL, DEEPSEEK_PROVIDER, LOCAL_ACTION_TOOL, PILOT_SYSTEM_PROMPT } from '../lib/deepseek-stream.js'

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
      capture: async () => ({
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mediaType: 'image/jpeg', width: 1440, height: 900, bytes: 4, capturedAt: ++captures,
      }),
    },
    getAttachments: () => ({ saveImage: async () => ref }),
  })
  const events = []
  const deltas = []
  const executed = []
  const result = await service.act('帮我打开计算器', {
    withScreen: true,
    onEvent: event => events.push(event),
    onDelta: (delta, full) => deltas.push([delta, full]),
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
  assert.equal(requests[1].tools, undefined)
  assert.match(requests[1].system, /汇报动作结果/)
  assert.match(requests[1].messages[0].content[0].text, /已执行本机动作：\n- 打开计算器 → 秒开 计算器 啦～/)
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
  assert.match(requests[1].messages[0].content[0].text, /- 静音 → 已静音～\n- 打开桌面 → 秒开 桌面 啦～/)
  assert.deepEqual(requests[0].tools, [LOCAL_ACTION_TOOL])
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
