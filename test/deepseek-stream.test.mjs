import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeepSeekStreamService, DEEPSEEK_MODEL, DEEPSEEK_PROVIDER, PILOT_SYSTEM_PROMPT } from '../lib/deepseek-stream.js'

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
