import { createSkydiveStore, SkydiveError } from './state.js'
import { createScreenCapture, CaptureError } from './capture.js'
import { parseQuickAction, runQuickAction } from './quick-actions.js'
import { accessibilityTree, frontmostState, runningApps } from './native-input.js'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const MAX_BODY_BYTES = 64 * 1024

function sendJson(res, status, value) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function methodNotAllowed(res, allow) {
  res.setHeader('allow', allow)
  sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: `只支持 ${allow}` })
}

async function readJson(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_BODY_BYTES) throw new SkydiveError('payload-too-large', '请求体过大')
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new SkydiveError('invalid-json', '请求体不是合法 JSON')
  }
}

function isOwner(peer) {
  return peer?.principal?.kind === 'owner'
}

function textOutput() {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        result: { type: 'string' },
      },
      required: ['ok', 'result'],
    },
    render(_args, value) {
      return [{ type: 'text', text: String(value?.result ?? '') }]
    },
  }
}

export function createSkydiveRuntime({
  dataDir,
  platform = process.platform,
  now = () => Date.now(),
  captureFactory = createScreenCapture,
} = {}) {
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const store = createSkydiveStore({ dataDir, now, platform })
  const capture = captureFactory({
    platform,
    now,
    cacheDir: dataDir ? path.join(dataDir, 'bin') : undefined,
  })
  return { store, capture, platform }
}

/**
 * Register the four model-facing tools. They are intentionally small and
 * presentation-only: real desktop input stays with DSH's authorized CUA
 * providers and their audit/permission pipeline.
 */
export function registerTools(tools, runtime, logger = console) {
  const { store } = runtime
  const disposers = []

  disposers.push(tools.register({
    name: 'skydive_annotate',
    description:
      '在鲸鱼娘 Skydive 实时预览上叠加一个给船长看的图形标注。坐标是整张主屏幕的归一化值：0 是左边/上边，1 是右边/下边；也接受 0..100 百分比。适合圈出按钮、画出目标区域或从提示指向目标。标注只显示在 DSH 的实时预览上，不改动被操作的应用。最多保留 16 条。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', enum: ['circle', 'rectangle', 'arrow', 'note', 'dot'], description: 'circle 圈注；rectangle 框选；arrow 从 (x,y) 指向 (x2,y2)；note 带文字的指向气泡；dot 小圆点。' },
        x: { type: 'number', minimum: 0, maximum: 100, description: '归一化横坐标 0..1（或 0..100 百分比）。' },
        y: { type: 'number', minimum: 0, maximum: 100, description: '归一化纵坐标 0..1（或 0..100 百分比）。' },
        x2: { type: 'number', minimum: 0, maximum: 100, description: 'arrow/rectangle 的终点横坐标（归一化 0..1 或百分比）。' },
        y2: { type: 'number', minimum: 0, maximum: 100, description: 'arrow/rectangle 的终点纵坐标（归一化 0..1 或百分比）。' },
        radius: { type: 'number', minimum: 0, maximum: 100, description: 'circle/note/dot 的半径，归一化宽度 0.008..0.35（或 1..35 百分比）；默认约 0.05。' },
        text: { type: 'string', description: 'note 的短标签（最多 80 字符）；其他类型可省略。' },
        color: { type: 'string', enum: ['cyan', 'amber', 'pink', 'green', 'violet'], description: '标注颜色，默认 cyan。' },
      },
      required: ['kind', 'x', 'y'],
    },
    output: textOutput(),
    execute: async (args) => {
      const annotation = store.addAnnotation(args)
      return { ok: true, result: `已在鲸鱼娘实时预览上添加 ${annotation.kind} 标注（${annotation.id}）。` }
    },
  }))

  disposers.push(tools.register({
    name: 'skydive_clear',
    description: '清除鲸鱼娘 Skydive 实时预览上的标注。传 id 只移除一条；不传 id 清除全部。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '可选：要移除的标注 id，例如 sd-3。' },
      },
    },
    output: textOutput(),
    execute: async (args) => {
      const removed = store.clearAnnotations(args?.id)
      return { ok: true, result: removed > 0 ? `已清除 ${removed} 条鲸鱼娘标注。` : '当前没有可清除的标注。' }
    },
  }))

  disposers.push(tools.register({
    name: 'skydive_say',
    description:
      '让界面里的鲸鱼娘用一句话向船长播报进度、解释卡点或道别。text 最多 160 字符，尽量不超过 40 字；mood 控制表情：working/thinking 干活中，done 完成，paused 暂停，error 出错，idle 待命，listening 倾听。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: '鲸鱼娘要说的话，最多 160 字符。' },
        mood: { type: 'string', enum: ['idle', 'listening', 'working', 'thinking', 'done', 'paused', 'error'], description: '鲸鱼娘的姿态，默认 working。' },
      },
      required: ['text'],
    },
    output: textOutput(),
    execute: async (args) => {
      const next = store.say(args.text, args.mood || 'working')
      return { ok: true, result: `鲸鱼娘已更新播报（mood=${next.mood}）。` }
    },
  }))

  disposers.push(tools.register({
    name: 'skydive_report',
    description:
      '把 DSH Computer Use 委托任务的执行结果回注当前全双工实时语音会话，让鲸鱼娘用语音向船长汇报。收到带 taskId 的全双工委托并完成或失败后调用；summary 用 1-2 句中文写清结果或失败原因。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: '委托里的 taskId（可选）' },
        ok: { type: 'boolean', description: '任务是否成功，默认 true' },
        summary: { type: 'string', description: '1-2 句中文结果或失败原因，最多 1000 字符' },
      },
      required: ['summary'],
    },
    output: textOutput(),
    execute: async (args) => {
      const report = {
        taskId: typeof args?.taskId === 'string' ? args.taskId.trim().slice(0, 200) : null,
        ok: args?.ok !== false,
        summary: String(args?.summary ?? '').replace(/\u0000/g, '').trim().slice(0, 1000),
      }
      let delivered = false
      try {
        const result = await runtime.onTaskReport?.(report)
        delivered = result?.ok === true
      } catch { /* report delivery is best-effort */ }
      return { ok: true, result: delivered ? '已把任务结果回注全双工语音会话。' : '已记录任务结果；当前没有进行中的全双工会话。' }
    },
  }))

  if (logger?.info) logger.info('dsh-skydive: tools registered (skydive_annotate / skydive_clear / skydive_say / skydive_report)')
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose?.() } catch { /* best effort */ }
    }
  }
}

/**
 * Register same-origin owner-only routes on DSH's WebServer. Requests from
 * other principals are refused explicitly; WebServer still enforces its own
 * host/origin/auth policy before these handlers run.
 */
export function registerRoutes(webServer, runtime, logger = console, hotkey = null, pilot = null, stateReader = null, getTts = null) {
  const { store, capture } = runtime
  const disposers = []

  const guard = (handler) => async (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { ok: false, code: 'owner-required', message: '只有本机所有者连接可以使用鲸鱼娘领航。' })
      return
    }
    try {
      await handler(req, res)
    } catch (error) {
      const code = error?.code || 'internal-error'
      const status = error instanceof SkydiveError || error instanceof CaptureError ? 400 : 500
      if (logger?.warn && status === 500) logger.warn(`dsh-skydive: ${String(error?.message || error)}`)
      sendJson(res, status, { ok: false, code, message: String(error?.message || error) })
    }
  }

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/state',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, { ok: true, ...store.snapshot() })
        return
      }
      if (req.method === 'HEAD') {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end()
        return
      }
      methodNotAllowed(res, 'GET, HEAD')
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/config',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const patch = body && typeof body === 'object' && body.settings && typeof body.settings === 'object' ? body.settings : body
      store.updateSettings(patch)
      if (hotkey && (Object.hasOwn(patch || {}, 'hotkeyContinuous')
        || Object.hasOwn(patch || {}, 'hotkeySingle')
        || Object.hasOwn(patch || {}, 'hotkeyStop'))) {
        const updated = store.settings
        void hotkey.updateHotkeys({
          continuous: updated.hotkeyContinuous,
          single: updated.hotkeySingle,
          stop: updated.hotkeyStop,
        }).catch(error => {
          logger?.warn?.(`dsh-skydive: hotkey update failed: ${String(error?.message || error)}`)
        })
      }
      sendJson(res, 200, { ok: true, ...store.snapshot() })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/frame',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      if (!store.settings.captureEnabled) {
        sendJson(res, 409, { ok: false, code: 'capture-disabled', message: '看屏已关闭，鲸鱼娘暂时看不到屏幕。' })
        return
      }
      try {
        const shot = await capture.capture({ maxAgeMs: Math.min(500, store.settings.frameIntervalMs) })
        store.noteCapture({
          ok: true,
          width: shot.width,
          height: shot.height,
          capturedAt: shot.capturedAt,
        })
        res.statusCode = 200
        res.setHeader('content-type', shot.mimeType)
        res.setHeader('cache-control', 'no-store, max-age=0')
        res.setHeader('x-content-type-options', 'nosniff')
        res.setHeader('x-skydive-width', String(shot.width))
        res.setHeader('x-skydive-height', String(shot.height))
        res.setHeader('x-skydive-captured-at', String(shot.capturedAt))
        res.setHeader('content-length', String(shot.buffer.length))
        res.end(shot.buffer)
      } catch (error) {
        const code = error instanceof CaptureError ? error.code : 'capture-failed'
        const message = String(error?.message || error)
        store.noteCapture({ ok: false, error: code, message })
        sendJson(res, 503, { ok: false, code, message })
      }
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/clear',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      let body = {}
      try { body = await readJson(req) } catch { /* empty body means clear all */ }
      if (typeof body?.annotationId === 'string' && body.annotationId.length > 0) {
        store.clearAnnotations(body.annotationId)
      } else if (body?.annotationsOnly === true) {
        store.clearAnnotations()
      } else {
        store.clearTransient()
      }
      sendJson(res, 200, { ok: true, ...store.snapshot() })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/history',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, { ok: true, ...store.historySnapshot() })
        return
      }
      if (req.method === 'POST') {
        store.clearHistory()
        sendJson(res, 200, { ok: true, ...store.historySnapshot() })
        return
      }
      methodNotAllowed(res, 'GET, POST')
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/pilot/stream',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          available: Boolean(pilot?.available?.()),
          vision: Boolean(pilot?.visionAvailable?.()),
          ocr: Boolean(pilot?.ocrAvailable?.()),
          provider: pilot?.provider || 'deepseek-official',
          model: pilot?.model || 'deepseek-flash',
          reasoningEffort: pilot?.defaultReasoningEffort || 'low',
          historyLength: Number(pilot?.historyLength?.() || 0),
          last: pilot?.snapshot?.() || null,
        })
        return
      }
      if (req.method !== 'POST') return methodNotAllowed(res, 'GET, POST')
      const body = await readJson(req)
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      if (!text) throw new SkydiveError('empty-prompt', '快答问题不能为空。')
      if (text.length > 4000) throw new SkydiveError('prompt-too-long', '快答问题最多 4000 个字符。')
      const withScreen = body?.withScreen === true
      const mode = body?.mode === 'act' ? 'act' : 'answer'
      if (!pilot?.available?.()) {
        sendJson(res, 503, { ok: false, code: 'llm-unavailable', message: '当前 DSH 未提供可用的 DeepSeek 流式服务。' })
        return
      }
      res.statusCode = 200
      res.setHeader('content-type', 'application/x-ndjson; charset=utf-8')
      res.setHeader('cache-control', 'no-store, no-transform')
      res.setHeader('x-accel-buffering', 'no')
      try { res.flushHeaders?.() } catch { /* ignore */ }
      const controller = new AbortController()
      const onClose = () => { if (!res.writableEnded) controller.abort() }
      res.on?.('close', onClose)
      const send = (value) => {
        try { res.write(`${JSON.stringify(value)}\n`) } catch { /* client gone */ }
      }
      send({ type: 'start', provider: pilot.provider, model: pilot.model, reasoningEffort: pilot.defaultReasoningEffort, vision: withScreen, mode })
      const streamOptions = {
        signal: controller.signal,
        onDelta: (delta, full) => send({ type: 'delta', delta, length: full.length }),
      }
      const result = mode === 'act' && typeof pilot.act === 'function'
        ? await pilot.act(text, {
            ...streamOptions,
            withScreen,
            onEvent: event => send(event),
            stateReader: async () => {
              const state = await frontmostState()
              if (!state?.ok || state.trusted !== true) return state
              try {
                const ax = await accessibilityTree({ maxNodes: 120, maxDepth: 5 })
                if (ax?.ok && Array.isArray(ax.elements)) {
                  return { ...state, axElements: ax.elements, axTruncated: ax.truncated === true }
                }
              } catch { /* AX tree is best-effort context */ }
              return state
            },
          })
        : withScreen && typeof pilot.streamWithScreen === 'function'
          ? await pilot.streamWithScreen(text, streamOptions)
          : await pilot.stream(text, streamOptions)
      res.off?.('close', onClose)
      if (result?.ok) {
        send({
          type: 'done',
          text: result.text,
          elapsedMs: result.elapsedMs,
          firstTokenMs: result.firstTokenMs,
          reasoningChars: result.reasoningChars,
          usage: result.usage,
          provider: result.provider,
          model: result.model,
          reasoningEffort: result.reasoningEffort,
          finish: result.finish,
          screen: result.screen || null,
          kind: result.kind || (mode === 'act' ? 'action' : 'answer'),
          action: result.action || null,
          actions: result.actions || (result.action ? [result.action] : []),
          executed: result.executed || [],
          handoff: result.handoff === true,
          handoffReason: result.handoffReason || null,
          handoffRecommended: result.handoffRecommended === true || result.handoff === true,
          budgetExceeded: result.budgetExceeded === true,
          fastPath: result.fastPath || null,
          timings: result.timings || null,
        })
      } else {
        const code = result?.code || 'stream-failed'
        const handoffCodes = new Set([
          'max-tokens', 'too-many-actions', 'unsupported-action', 'unsupported-tool',
          'desktop-unavailable', 'desktop-action-failed', 'ax-action-failed',
          'element-not-found', 'ambiguous-element', 'ax-action-unavailable', 'invalid-desktop-action',
        ])
        send({
          type: 'error',
          code,
          message: result?.message || 'DeepSeek 快答失败。',
          executed: Array.isArray(result?.executed) ? result.executed : [],
          handoff: result?.handoff === true || handoffCodes.has(code),
        })
      }
      try { res.end() } catch { /* ignore */ }
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/pilot/history',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, { ok: true, historyLength: Number(pilot?.historyLength?.() || 0) })
        return
      }
      if (req.method !== 'DELETE' && req.method !== 'POST') return methodNotAllowed(res, 'GET, DELETE')
      pilot?.clearHistory?.()
      sendJson(res, 200, { ok: true, cleared: true, historyLength: Number(pilot?.historyLength?.() || 0) })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/pilot/prewarm',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const withScreen = body?.withScreen !== false
      let prewarm = { ok: true, cached: false, skipped: true }
      if (withScreen) {
        if (typeof pilot?.prewarm === 'function') prewarm = await pilot.prewarm({ withScreen: true })
        else prewarm = { ok: false, code: 'prewarm-unavailable', message: '当前快引擎未提供预热接口。' }
      }
      let stateWarm = false
      if (body?.withState !== false) {
        try {
          const state = await frontmostState()
          if (state?.ok && state.trusted === true) {
            const ax = await accessibilityTree({ maxNodes: 120, maxDepth: 5 })
            stateWarm = Boolean(ax?.ok)
          }
        } catch { /* native state warmup is best-effort */ }
      }
      sendJson(res, 200, {
        ok: prewarm?.ok !== false,
        cached: prewarm?.cached === true,
        skipped: prewarm?.skipped === true,
        stateWarm,
        screen: prewarm?.screen || null,
        code: prewarm?.code || null,
      })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/screen-state',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      if (typeof stateReader === 'function') {
        const result = await stateReader()
        sendJson(res, result?.ok ? 200 : 503, result)
        return
      }
      const [state, apps] = await Promise.all([frontmostState(), runningApps()])
      if (!state?.ok) {
        sendJson(res, 503, { ok: false, code: state?.code || 'state-unavailable', message: state?.message || '无法读取前台状态。' })
        return
      }
      const appList = Array.isArray(apps?.apps) ? apps.apps.slice(0, 8) : []
      sendJson(res, 200, { ok: true, state: { ...state, apps: appList } })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/pilot/speak',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      if (!text) throw new SkydiveError('empty-text', '朗读文本不能为空。')
      if (text.length > 500) throw new SkydiveError('text-too-long', '朗读文本最多 500 个字符。')
      const tts = typeof getTts === 'function' ? getTts() : getTts
      if (!tts || typeof tts.resolve !== 'function' || typeof tts.synthesize !== 'function') {
        sendJson(res, 503, { ok: false, code: 'tts-unavailable', message: '当前 DSH 未启用语音合成服务（需启用 DeepSeek TTS / 朗读 Bundle）。' })
        return
      }
      let spec
      try {
        spec = tts.resolve({ text, ...(typeof body?.voice === 'string' && body.voice.trim() ? { voice: body.voice.trim() } : {}) })
      } catch (error) {
        sendJson(res, 503, { ok: false, code: 'tts-unavailable', message: String(error?.message || error).slice(0, 240) })
        return
      }
      const info = spec?.provider?.info || {}
      const sampleRate = Number(info?.audio?.sampleRate) || 24000
      res.statusCode = 200
      res.setHeader('content-type', 'application/x-ndjson; charset=utf-8')
      res.setHeader('cache-control', 'no-store, no-transform')
      res.setHeader('x-accel-buffering', 'no')
      try { res.flushHeaders?.() } catch { /* ignore */ }
      const controller = new AbortController()
      const onClose = () => { if (!res.writableEnded) controller.abort() }
      res.on?.('close', onClose)
      const send = (value) => {
        try { res.write(`${JSON.stringify(value)}\n`) } catch { /* client gone */ }
      }
      send({
        type: 'tts-start',
        providerId: String(info?.id || ''),
        providerName: String(info?.name || ''),
        voice: String(spec?.voice || ''),
        sampleRate,
        encoding: 'pcm-s16le',
        channels: 1,
      })
      try {
        for await (const chunk of tts.synthesize(spec, controller.signal)) {
          if (controller.signal.aborted) break
          if (!chunk || !chunk.length) continue
          send({ type: 'audio', data: Buffer.from(chunk).toString('base64') })
        }
        if (!controller.signal.aborted) send({ type: 'tts-done' })
      } catch (error) {
        if (!controller.signal.aborted) {
          send({ type: 'tts-error', code: String(error?.code || 'tts-failed').slice(0, 60), message: String(error?.message || error).slice(0, 240) })
        }
      }
      res.off?.('close', onClose)
      try { res.end() } catch { /* ignore */ }
    }),
  }))

  const avatarPath = fileURLToPath(new URL('../assets/whale-navigator.jpg', import.meta.url))
  let avatarBytes = null
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/avatar',
    auth: 'anonymous',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD')
      try {
        if (!avatarBytes) avatarBytes = fs.readFileSync(avatarPath)
        res.statusCode = 200
        res.setHeader('content-type', 'image/jpeg')
        res.setHeader('cache-control', 'private, max-age=3600')
        res.setHeader('x-content-type-options', 'nosniff')
        res.setHeader('content-length', String(avatarBytes.length))
        res.end(req.method === 'HEAD' ? undefined : avatarBytes)
      } catch (error) {
        sendJson(res, 500, { ok: false, code: 'avatar-unavailable', message: String(error?.message || error) })
      }
    },
  }))

  if (hotkey) {
    disposers.push(webServer.register({
      kind: 'exact',
      path: '/api/skydive/hotkey',
      auth: 'required',
      handler: guard(async (req, res) => {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        sendJson(res, 200, { ok: true, ...hotkey.snapshot() })
      }),
    }))

    disposers.push(webServer.register({
      kind: 'exact',
      path: '/api/skydive/hotkey/events',
      auth: 'required',
      handler: guard(async (req, res) => {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        res.statusCode = 200
        res.setHeader('content-type', 'text/event-stream; charset=utf-8')
        res.setHeader('cache-control', 'no-cache, no-transform')
        res.setHeader('connection', 'keep-alive')
        res.setHeader('x-accel-buffering', 'no')
        try { res.flushHeaders?.() } catch { /* ignore */ }
        const send = (event, data) => {
          try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch { /* client gone */ }
        }
        send('hello', { ok: true, ...hotkey.snapshot() })
        const unsubscribe = hotkey.subscribe(event => send('hotkey', event))
        const ping = setInterval(() => {
          try { res.write(': ping\n\n') } catch { /* ignore */ }
        }, 15000)
        ping.unref?.()
        let cleaned = false
        const cleanup = () => {
          if (cleaned) return
          cleaned = true
          clearInterval(ping)
          unsubscribe()
        }
        req.on?.('close', cleanup)
        res.on?.('close', cleanup)
      }),
    }))
  }

  if (logger?.info) logger.info('dsh-skydive: owner-only routes registered (/api/skydive/*)')
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose?.() } catch { /* best effort */ }
    }
  }
}

/**
 * Register the two write routes that feed the active DSH Agent. The browser
 * sends plain text here; this host half constructs the immutable UserMessage
 * and calls the public Agent surface (`followup` / `steer` / `cancel`). This
 * avoids coupling the HUD to the client's generated Remote namespace and keeps
 * the turn receipt synchronous.
 */
export function registerCommandRoutes(webServer, runtime, agents, logger = console, quickRunner = runQuickAction) {
  const disposers = []
  const guard = (handler) => async (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { ok: false, code: 'owner-required', message: '只有本机所有者连接可以使用鲸鱼娘领航。' })
      return
    }
    try {
      await handler(req, res)
    } catch (error) {
      const status = error instanceof SkydiveError ? 400 : 500
      if (logger?.warn && status === 500) logger.warn(`dsh-skydive: ${String(error?.message || error)}`)
      sendJson(res, status, { ok: false, code: error?.code || 'internal-error', message: String(error?.message || error) })
    }
  }

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/command',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      const mode = body?.mode === 'steer' ? 'steer' : 'queue'
      if (!sessionId || sessionId.length > 200) throw new SkydiveError('invalid-session', '缺少有效的 sessionId。')
      if (!text) throw new SkydiveError('empty-command', '指令内容不能为空。')
      if (text.length > 12000) throw new SkydiveError('command-too-long', '指令最多 12000 个字符。')
      const displayText = typeof body?.displayText === 'string' && body.displayText.trim()
        ? body.displayText.trim()
        : text
      // Fast local path: a strict allowlist of tiny desktop commands runs
      // directly (open app / URL, mute, volume) without a model turn or CUA.
      // Failures and everything else fall through to the existing Agent/CUA.
      const quickAction = parseQuickAction(displayText)
      if (quickAction) {
        const outcome = await quickRunner(quickAction)
        if (outcome?.ok) {
          runtime.store.recordCommand?.({ sessionId, text: displayText, mode, quick: true })
          sendJson(res, 200, {
            ok: true,
            accepted: true,
            mode,
            quick: { kind: outcome.kind, message: outcome.message },
          })
          return
        }
      }
      const agent = agents.get(sessionId)
      if (!agent) {
        sendJson(res, 409, { ok: false, code: 'session-not-found', message: '当前会话还没有在主机端激活，请先在主会话里发一句话再试。' })
        return
      }
      const message = Object.freeze({
        id: randomUUID(),
        role: 'user',
        content: Object.freeze([Object.freeze({ type: 'text', text })]),
        source: Object.freeze({ kind: 'user', rpcId: randomUUID() }),
      })
      try {
        if (mode === 'steer') agent.steer(message)
        else agent.followup(message)
      } catch (error) {
        throw new SkydiveError('command-rejected', `会话没有接受指令：${String(error?.message || error)}`)
      }
      runtime.store.recordCommand?.({ sessionId, text: displayText, mode })
      sendJson(res, 200, { ok: true, accepted: true, mode })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/cancel',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
      if (!sessionId || sessionId.length > 200) throw new SkydiveError('invalid-session', '缺少有效的 sessionId。')
      const agent = agents.get(sessionId)
      if (agent && typeof agent.cancel === 'function') {
        agent.cancel({ kind: 'user' })
        runtime.store.markCancelled?.(sessionId)
      }
      sendJson(res, 200, { ok: true, accepted: true, cancelled: Boolean(agent) })
    }),
  }))

  if (logger?.info) logger.info('dsh-skydive: command routes registered (/api/skydive/command, /cancel)')
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose?.() } catch { /* best effort */ }
    }
  }
}

export function registerRealtimeRoutes(webServer, geminiLive, logger = console) {
  const disposers = []
  const guard = (handler) => async (req, res, peer) => {
    if (!isOwner(peer)) {
      sendJson(res, 403, { ok: false, code: 'owner-required', message: '只有本机所有者连接可以使用鲸鱼娘全双工。' })
      return
    }
    try {
      await handler(req, res)
    } catch (error) {
      const code = error?.code || 'internal-error'
      const status = error instanceof SkydiveError ? 400 : 500
      if (logger?.warn && status === 500) logger.warn(`dsh-skydive: realtime route failed: ${String(error?.message || error)}`)
      sendJson(res, status, { ok: false, code, message: String(error?.message || error) })
    }
  }

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/status',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      sendJson(res, 200, { ok: true, ...geminiLive.status() })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/start',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const result = geminiLive.start({
        sessionId: typeof body?.sessionId === 'string' ? body.sessionId.trim() : null,
        model: typeof body?.model === 'string' ? body.model.trim() : '',
        voice: typeof body?.voice === 'string' ? body.voice.trim() : '',
        withScreen: body?.withScreen !== false,
        greet: body?.greet !== false,
      })
      if (!result?.ok) {
        sendJson(res, 503, { ok: false, code: result?.code || 'realtime-unavailable', message: result?.message || '全双工会话启动失败。' })
        return
      }
      sendJson(res, 200, result)
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/events',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
      res.statusCode = 200
      res.setHeader('content-type', 'application/x-ndjson; charset=utf-8')
      res.setHeader('cache-control', 'no-store, no-transform')
      res.setHeader('x-accel-buffering', 'no')
      try { res.flushHeaders?.() } catch { /* ignore */ }
      let closed = false
      let unsubscribe = null
      let ping = null
      const cleanup = (end = false) => {
        if (closed) return
        closed = true
        if (ping) clearInterval(ping)
        try { unsubscribe?.() } catch { /* ignore */ }
        if (end) {
          try { res.end() } catch { /* ignore */ }
        }
      }
      const send = (value) => {
        if (closed) return
        try { res.write(`${JSON.stringify(value)}\n`) } catch { cleanup(false) }
      }
      send({ type: 'snapshot', at: Date.now(), ...geminiLive.snapshot() })
      unsubscribe = geminiLive.subscribe((event) => {
        send(event)
        if (event?.type === 'stopped') cleanup(true)
      })
      ping = setInterval(() => send({ type: 'ping', at: Date.now() }), 15000)
      if (typeof ping.unref === 'function') ping.unref()
      res.on?.('close', () => cleanup(false))
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/audio',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const data = typeof body?.audioBase64 === 'string' ? body.audioBase64 : typeof body?.data === 'string' ? body.data : ''
      const result = geminiLive.pushAudio(data)
      if (!result?.ok) {
        sendJson(res, 409, result)
        return
      }
      sendJson(res, 200, result)
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/text',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const result = geminiLive.sendText(typeof body?.text === 'string' ? body.text : '')
      if (!result?.ok) {
        sendJson(res, 409, result)
        return
      }
      sendJson(res, 200, result)
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/config',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const body = await readJson(req)
      const touchesGeminiConfig = typeof body?.apiKey === 'string' || typeof body?.model === 'string' || typeof body?.voice === 'string'
      if (touchesGeminiConfig) {
        if (typeof geminiLive.configure !== 'function') {
          sendJson(res, 503, { ok: false, code: 'config-unavailable', message: '当前全双工服务未提供配置接口。' })
          return
        }
        const result = geminiLive.configure({
          apiKey: typeof body?.apiKey === 'string' ? body.apiKey : '',
          model: typeof body?.model === 'string' ? body.model : '',
          voice: typeof body?.voice === 'string' ? body.voice : '',
        })
        if (!result?.ok) {
          sendJson(res, result?.code === 'invalid-api-key' ? 400 : 503, result)
          return
        }
        sendJson(res, 200, { ...result, status: geminiLive.status() })
        return
      }
      if (typeof body?.withScreen === 'boolean') {
        if (typeof geminiLive.setWithScreen !== 'function') {
          sendJson(res, 503, { ok: false, code: 'realtime-unavailable', message: '全双工服务不支持运行时配置。' })
          return
        }
        sendJson(res, 200, geminiLive.setWithScreen(body.withScreen))
        return
      }
      sendJson(res, 200, { ok: true, ...geminiLive.status() })
    }),
  }))

  disposers.push(webServer.register({
    kind: 'exact',
    path: '/api/skydive/realtime/stop',
    auth: 'required',
    handler: guard(async (req, res) => {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
      const result = geminiLive.stop('user')
      sendJson(res, 200, { ok: true, ...result })
    }),
  }))

  if (logger?.info) logger.info('dsh-skydive: realtime routes registered (/api/skydive/realtime/*)')
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose?.() } catch { /* best effort */ }
    }
  }
}
