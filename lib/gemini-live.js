import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const GEMINI_LIVE_DEFAULT_MODEL = 'gemini-3.8-live'
export const GEMINI_LIVE_WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'

const DESKTOP_KEYS = new Set([
  'kind', 'x', 'y', 'button', 'count', 'fromX', 'fromY', 'toX', 'toY', 'durationMs',
  'deltaX', 'deltaY', 'keyCode', 'modifiers', 'text', 'title', 'role', 'identifier',
])
const KEY_CODES = new Set([36, 48, 49, 51, 53, 123, 124, 125, 126])
const ANNOTATION_COLORS = new Set(['cyan', 'amber', 'pink', 'green', 'violet'])
const ANNOTATION_KINDS = new Set(['circle', 'rectangle', 'arrow', 'note', 'dot'])

export function readGeminiApiKey(dataDir = null) {
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_API_KEY']) {
    const value = String(process.env[name] || '').trim()
    if (value) return value
  }
  if (dataDir) {
    try {
      return fs.readFileSync(path.join(dataDir, 'gemini.key'), 'utf8').trim()
    } catch { /* not configured */ }
  }
  return ''
}

export function buildGeminiSetupMessage({
  model = GEMINI_LIVE_DEFAULT_MODEL,
  voice = '',
  resumeHandle = '',
} = {}) {
  const setup = {
    model: `models/${String(model || GEMINI_LIVE_DEFAULT_MODEL).replace(/^models\//, '')}`,
    generationConfig: { responseModalities: ['AUDIO'] },
    systemInstruction: { parts: [{ text: GEMINI_REALTIME_SYSTEM_PROMPT }] },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    tools: [{ functionDeclarations: GEMINI_TOOL_DECLARATIONS }],
  }
  if (voice) setup.speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: String(voice).slice(0, 40) } } }
  if (resumeHandle) setup.sessionResumption = { handle: resumeHandle }
  return { setup }
}

export const GEMINI_REALTIME_SYSTEM_PROMPT = [
  '你是「鲸鱼娘」，船长的全双工实时桌面领航副驾。',
  '你能同时看到持续更新的屏幕画面（约 1fps）并听到船长连续语音；像真人语音助手一样自然、简短、低延迟地用中文交流，通常 1-3 句。',
  '船长随时可能打断你。收到新指令就立刻切换到新目标，不要重复旧内容，不要朗读 Markdown、标题或编号列表。',
  '工具使用规则：',
  '1. skydive_desktop_action：直接执行当前 macOS 桌面的简单界面动作（点击、输入、按键、滚动、拖拽、AXPress）。简单明确的单步/少步操作优先用它；动作前先看当前画面，坐标用最新截图像素（左上角原点）。press 的 title 必须原样使用画面或控件上的完整可见文字，不要自行截短或改写；若工具返回 element-not-found / ambiguous-element 或失败，重新看画面后换精确标题或坐标重试，不要谎报完成。',
  '2. skydive_local_action：执行本机快捷短语（打开 App/网址、查询时间日期、静音、音量等白名单动作）。用户说打开某 App/网址时优先用它。',
  '3. skydive_annotate：在 HUD 预览上圈出或指向目标，坐标用整屏归一化 0..1；需要让船长看位置时调用。',
  '4. dsh_computer_use：需要 DSH 官方 Computer Use 的复杂多步任务、跨应用操作或需要完整 DSH 工具链/审批的操作，把任务交给 DSH Agent 异步执行。调用后简短告诉船长「已经交给大副去办了」，不要假装已完成。',
  '不要编造工具执行结果；失败就如实简短说明。删除、发送、支付、登录、密码等敏感动作先用一句口语确认。用户停顿后保持安静待命，不要反复问好或催促。',
].join('\n')

export const GEMINI_TOOL_DECLARATIONS = [
  {
    name: 'skydive_desktop_action',
    description: '直接对当前 macOS 桌面执行一个原生界面动作。简单界面操作优先使用；坐标是当前最新屏幕截图里的像素坐标（左上角原点）。',
    parameters: {
      type: 'OBJECT',
      properties: {
        kind: { type: 'STRING', enum: ['press', 'click', 'move', 'drag', 'scroll', 'key', 'type'] },
        title: { type: 'STRING', description: 'press 匹配的 AX 控件可见标题' },
        role: { type: 'STRING', description: 'press 可选 AX 角色（如 AXButton）' },
        identifier: { type: 'STRING', description: 'press 可选 AX identifier' },
        x: { type: 'NUMBER', description: 'click/move 的 x 或 scroll 的滚动位置 x' },
        y: { type: 'NUMBER', description: 'click/move 的 y 或 scroll 的滚动位置 y' },
        button: { type: 'STRING', enum: ['left', 'right'] },
        count: { type: 'INTEGER', description: 'click/press 次数 1-3' },
        fromX: { type: 'NUMBER' }, fromY: { type: 'NUMBER' }, toX: { type: 'NUMBER' }, toY: { type: 'NUMBER' },
        durationMs: { type: 'INTEGER' },
        deltaY: { type: 'INTEGER' }, deltaX: { type: 'INTEGER' },
        keyCode: { type: 'INTEGER', description: '按键码：36 Return, 48 Tab, 49 Space, 51 Delete, 53 Esc, 123 左, 124 右, 125 下, 126 上' },
        modifiers: { type: 'ARRAY', items: { type: 'STRING', enum: ['shift'] } },
        text: { type: 'STRING', description: '要输入的文字（type 动作）' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'skydive_local_action',
    description: '执行本机白名单快捷动作，例如「打开计算器」「打开某网址」「现在几点」「静音」「音量调到 5」；一次最多 4 条短语。',
    parameters: {
      type: 'OBJECT',
      properties: {
        utterances: { type: 'ARRAY', items: { type: 'STRING' }, description: '要执行的本机快捷短语列表（最多 4 条）' },
      },
      required: ['utterances'],
    },
  },
  {
    name: 'skydive_annotate',
    description: '在 HUD 预览上给船长叠加图形标注，不改动被操作的应用。坐标是整张主屏幕的归一化值 0..1（也接受 0..100 百分比）。',
    parameters: {
      type: 'OBJECT',
      properties: {
        kind: { type: 'STRING', enum: ['circle', 'rectangle', 'arrow', 'note', 'dot'] },
        x: { type: 'NUMBER' }, y: { type: 'NUMBER' }, x2: { type: 'NUMBER' }, y2: { type: 'NUMBER' },
        radius: { type: 'NUMBER' },
        text: { type: 'STRING', description: 'note 的短标签，最多 80 字符' },
        color: { type: 'STRING', enum: ['cyan', 'amber', 'pink', 'green', 'violet'] },
      },
      required: ['kind', 'x', 'y'],
    },
  },
  {
    name: 'dsh_computer_use',
    description: '把需要 DSH 官方 Computer Use 的复杂/多步/跨应用任务交给 DSH Agent 异步执行。任务描述要具体说明目标和期望结果。',
    parameters: {
      type: 'OBJECT',
      properties: {
        task: { type: 'STRING', description: '要交给 DSH Computer Use 的完整任务描述' },
        mode: { type: 'STRING', enum: ['queue', 'steer'], description: 'queue 作为新任务排队；steer 立即插话转向当前任务' },
      },
      required: ['task'],
    },
  },
]

export function validateRealtimeDesktopAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return { ok: false, message: '桌面动作参数必须是对象。' }
  for (const key of Object.keys(action)) {
    if (!DESKTOP_KEYS.has(key)) return { ok: false, message: `不支持的桌面动作参数：${key}` }
  }
  const isNum = (value, min = 0, max = 20000) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
  const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
  if (action.kind === 'move') {
    if (!isNum(action.x) || !isNum(action.y)) return { ok: false, message: 'move 需要有效的 x/y 坐标。' }
  } else if (action.kind === 'click') {
    if (!isNum(action.x) || !isNum(action.y)) return { ok: false, message: 'click 需要有效的 x/y 坐标。' }
    if (action.button !== undefined && action.button !== 'left' && action.button !== 'right') return { ok: false, message: 'click.button 只支持 left/right。' }
    if (action.count !== undefined && !isInt(action.count, 1, 3)) return { ok: false, message: 'click.count 需要在 1..3。' }
  } else if (action.kind === 'drag') {
    for (const key of ['fromX', 'fromY', 'toX', 'toY']) {
      if (!isNum(action[key])) return { ok: false, message: `drag 需要有效的 ${key}。` }
    }
    if (action.durationMs !== undefined && !isInt(action.durationMs, 40, 5000)) return { ok: false, message: 'drag.durationMs 需要在 40..5000。' }
  } else if (action.kind === 'scroll') {
    if (!isInt(action.deltaY, -5000, 5000)) return { ok: false, message: 'scroll 需要整数 deltaY（-5000..5000）。' }
    if (action.deltaX !== undefined && !isInt(action.deltaX, -5000, 5000)) return { ok: false, message: 'scroll.deltaX 需要在 -5000..5000。' }
    const hasX = action.x !== undefined
    const hasY = action.y !== undefined
    if (hasX !== hasY) return { ok: false, message: 'scroll.x/y 需要同时提供。' }
    if (hasX && (!isNum(action.x) || !isNum(action.y))) return { ok: false, message: 'scroll.x/y 需要有效坐标。' }
  } else if (action.kind === 'press') {
    const title = typeof action.title === 'string' ? action.title.trim() : ''
    const identifier = typeof action.identifier === 'string' ? action.identifier.trim() : ''
    const role = typeof action.role === 'string' ? action.role.trim() : ''
    if (!title && !identifier) return { ok: false, message: 'press 需要 title 或 identifier。' }
    if (title.length > 120 || identifier.length > 120 || role.length > 40) return { ok: false, message: 'press 匹配参数过长。' }
    if ([title, identifier, role].some(value => value.includes('\u0000'))) return { ok: false, message: 'press 匹配参数无效。' }
    if (action.count !== undefined && !isInt(action.count, 1, 3)) return { ok: false, message: 'press.count 需要在 1..3。' }
  } else if (action.kind === 'key') {
    if (!KEY_CODES.has(action.keyCode)) return { ok: false, message: '该 keyCode 未开放给实时桌面动作。' }
    if (action.modifiers !== undefined && (!Array.isArray(action.modifiers) || action.modifiers.some(mod => mod !== 'shift'))) return { ok: false, message: '只支持可选的 shift 修饰键。' }
  } else if (action.kind === 'type') {
    if (typeof action.text !== 'string' || !action.text.length || action.text.length > 1000 || action.text.includes('\u0000')) return { ok: false, message: 'type.text 长度需要在 1..1000 且不含 NUL。' }
  } else {
    return { ok: false, message: '不支持的桌面动作类型。' }
  }
  return { ok: true }
}

function cleanMessage(value, max = 400) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, max)
}

async function readSocketMessage(data) {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
  if (data && typeof data.text === 'function') return await data.text()
  return String(data ?? '')
}

export function createGeminiLiveService({
  getApiKey = () => '',
  WebSocketImpl = globalThis.WebSocket,
  capture = null,
  quickParser = null,
  quickRunner = null,
  desktopRunner = null,
  addAnnotation = null,
  delegate = null,
  logger = null,
  now = () => Date.now(),
  frameIntervalMs = 1000,
  frameHeartbeatMs = 4000,
  greet = true,
} = {}) {
  const listeners = new Set()
  let socket = null
  let frameTimer = null
  let frameBusy = false
  let lastFrameHash = ''
  let lastFrameAt = 0
  let frameWarned = false
  let intentionalClose = false
  let pendingAudio = []
  let messageChain = Promise.resolve()
  let resumptionHandle = ''
  let currentOptions = null
  let state = freshState()

  function freshState() {
    return {
      active: false, ready: false, model: GEMINI_LIVE_DEFAULT_MODEL, voice: '', sessionId: null,
      withScreen: true, startedAt: null, lastError: null,
      userTranscript: '', assistantTranscript: '', turns: 0,
      usage: { promptTokens: 0, responseTokens: 0, totalTokens: 0 },
      stats: { audioInChunks: 0, audioInBytes: 0, audioOutChunks: 0, audioOutBytes: 0, framesSent: 0, framesBytes: 0, toolCalls: 0 },
      toolLog: [],
    }
  }

  function emit(event) {
    const payload = { at: now(), ...event }
    for (const listener of [...listeners]) {
      try { listener(payload) } catch { /* observer */ }
    }
  }

  function configured() {
    try { return Boolean(String(getApiKey() || '').trim()) } catch { return false }
  }

  function status() {
    return {
      configured: configured(),
      available: Boolean(configured() && WebSocketImpl),
      active: state.active,
      ready: state.ready,
      model: state.model,
      voice: state.voice,
      sessionId: state.sessionId,
      withScreen: state.withScreen,
      turns: state.turns,
      usage: { ...state.usage },
      stats: { ...state.stats },
      startedAt: state.startedAt,
      lastError: state.lastError,
      defaultModel: GEMINI_LIVE_DEFAULT_MODEL,
    }
  }

  function snapshot() {
    return {
      ...status(),
      userTranscript: state.userTranscript,
      assistantTranscript: state.assistantTranscript,
      toolLog: state.toolLog.slice(-8),
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function stopFrameLoop() {
    if (frameTimer) {
      clearInterval(frameTimer)
      frameTimer = null
    }
    frameBusy = false
  }

  function startFrameLoop() {
    stopFrameLoop()
    if (!state.withScreen || !capture || typeof capture.capture !== 'function') return
    const tick = async () => {
      if (frameBusy || !state.ready || intentionalClose) return
      if (!socket || socket.readyState !== 1) return
      frameBusy = true
      try {
        const shot = await capture.capture()
        if (!shot?.buffer?.length || !socket || socket.readyState !== 1 || !state.ready) return
        const hash = createHash('sha256').update(shot.buffer).digest('hex')
        const current = now()
        const changed = hash !== lastFrameHash
        const due = current - lastFrameAt >= frameHeartbeatMs
        if (changed || due) {
          const data = Buffer.from(shot.buffer).toString('base64')
          socket.send(JSON.stringify({ realtimeInput: { video: { mimeType: shot.mediaType || 'image/jpeg', data } } }))
          lastFrameHash = hash
          lastFrameAt = current
          state.stats.framesSent += 1
          state.stats.framesBytes += shot.buffer.length
        }
      } catch (error) {
        if (!frameWarned) {
          frameWarned = true
          emit({ type: 'warning', code: 'capture-failed', message: '屏幕画面采集暂不可用，语音对话继续。' })
          if (logger?.warn) logger.warn(`dsh-skydive: realtime capture failed: ${cleanMessage(error?.message || error, 160)}`)
        }
      } finally {
        frameBusy = false
      }
    }
    frameTimer = setInterval(() => { void tick() }, Math.max(250, frameIntervalMs))
    if (typeof frameTimer.unref === 'function') frameTimer.unref()
    setTimeout(() => { void tick() }, 50).unref?.()
  }

  function sendToSocket(payload) {
    if (!socket || socket.readyState !== 1) return false
    try {
      socket.send(JSON.stringify(payload))
      return true
    } catch { return false }
  }

  function start({ sessionId = null, model = '', voice = '', withScreen = true, greet: shouldGreet = greet } = {}) {
    if (state.active) stopInternal('restart', false)
    const apiKey = String(getApiKey() || '').trim()
    if (!apiKey) return { ok: false, code: 'gemini-key-missing', message: '还没有配置 Gemini API Key，无法连接全双工实时模型。' }
    if (!WebSocketImpl) return { ok: false, code: 'realtime-unavailable', message: '当前 Node 运行环境不支持 WebSocket，无法连接 Gemini Live。' }
    resumptionHandle = ''
    pendingAudio = []
    lastFrameHash = ''
    lastFrameAt = 0
    frameWarned = false
    intentionalClose = false
    state = freshState()
    state.active = true
    state.model = String(model || process.env.SKYDIVE_GEMINI_MODEL || GEMINI_LIVE_DEFAULT_MODEL).trim()
    state.voice = String(voice || process.env.SKYDIVE_GEMINI_VOICE || '').trim()
    state.sessionId = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim().slice(0, 200) : null
    state.withScreen = withScreen !== false
    state.startedAt = now()
    currentOptions = { shouldGreet: shouldGreet !== false, resume: false }
    emit({ type: 'starting', model: state.model, withScreen: state.withScreen, sessionId: state.sessionId })
    connect(apiKey)
    return { ok: true, ...status() }
  }

  function connect(apiKey) {
    let ws
    try {
      ws = new WebSocketImpl(`${GEMINI_LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`)
    } catch (error) {
      failStart('realtime-connect-failed', cleanMessage(error?.message || error, 240) || '连接 Gemini Live 失败。')
      return
    }
    socket = ws
    try { ws.binaryType = 'arraybuffer' } catch { /* ignore */ }
    ws.onopen = () => {
      if (socket !== ws) return
      const setup = buildGeminiSetupMessage({ model: state.model, voice: state.voice, resumeHandle: currentOptions?.resume ? resumptionHandle : '' })
      try { ws.send(JSON.stringify(setup)) } catch (error) {
        failStart('gemini-setup-failed', cleanMessage(error?.message || error, 240))
      }
    }
    ws.onmessage = (event) => {
      if (socket !== ws) return
      messageChain = messageChain
        .then(() => handleUpstreamMessage(ws, event?.data ?? event))
        .catch((error) => {
          if (logger?.warn) logger.warn(`dsh-skydive: realtime message failed: ${cleanMessage(error?.message || error, 160)}`)
        })
    }
    ws.onerror = () => { /* onclose carries the actionable state */ }
    ws.onclose = (event) => handleSocketClose(ws, event)
  }

  function failStart(code, message) {
    state.lastError = { code, message }
    state.active = false
    state.ready = false
    stopFrameLoop()
    emit({ type: 'error', code, message })
    emit({ type: 'stopped', reason: code })
  }

  async function handleUpstreamMessage(ws, rawData) {
    if (socket !== ws) return
    let msg
    try {
      msg = JSON.parse(await readSocketMessage(rawData))
    } catch { return }
    if (!msg || typeof msg !== 'object') return
    if (msg.error) {
      const code = `gemini-${Number(msg.error.code) || 'error'}`
      const message = cleanMessage(msg.error.message || 'Gemini Live 返回错误。', 300)
      state.lastError = { code, message }
      emit({ type: 'error', code, message })
      return
    }
    if (msg.usageMetadata) {
      const usage = msg.usageMetadata
      if (typeof usage.promptTokenCount === 'number') state.usage.promptTokens = Math.max(state.usage.promptTokens, usage.promptTokenCount)
      if (typeof usage.responseTokenCount === 'number') state.usage.responseTokens += usage.responseTokenCount
      if (typeof usage.totalTokenCount === 'number') state.usage.totalTokens = Math.max(state.usage.totalTokens, usage.totalTokenCount)
    }
    if (msg.setupComplete) {
      state.ready = true
      frameWarned = false
      emit({ type: 'ready', model: state.model, sessionId: state.sessionId })
      while (pendingAudio.length > 0 && socket === ws && state.ready) {
        const data = pendingAudio.shift()
        sendToSocket({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data } } })
      }
      startFrameLoop()
      if (currentOptions?.shouldGreet) {
        currentOptions.shouldGreet = false
        sendToSocket({ clientContent: { turns: [{ role: 'user', parts: [{ text: '（系统提示）请用一句不超过 20 字的中文向船长问好，并说明你可以随时打断你。' }] }], turnComplete: true } })
      }
      return
    }
    if (msg.voiceActivity) {
      const activity = msg.voiceActivity.type === 'ACTIVITY_START' ? 'activity-start' : msg.voiceActivity.type === 'ACTIVITY_END' ? 'activity-end' : null
      if (activity === 'activity-start') state.userTranscript = ''
      if (activity) emit({ type: activity })
      return
    }
    if (msg.serverContent) {
      const content = msg.serverContent
      if (content.interrupted) {
        state.assistantTranscript = ''
        emit({ type: 'interrupted' })
      }
      if (content.inputTranscription?.text) {
        const text = String(content.inputTranscription.text)
        state.userTranscript += text
        emit({ type: 'user-transcript', text, delta: true })
      }
      if (content.outputTranscription?.text) {
        const text = String(content.outputTranscription.text)
        state.assistantTranscript += text
        emit({ type: 'assistant-transcript', text, delta: true })
      }
      const parts = Array.isArray(content.modelTurn?.parts) ? content.modelTurn.parts : []
      for (const part of parts) {
        if (part?.inlineData?.data) {
          const mimeType = String(part.inlineData.mimeType || 'audio/pcm;rate=24000')
          const data = String(part.inlineData.data)
          if (mimeType.startsWith('audio/')) {
            const bytes = Math.floor((data.length * 3) / 4)
            state.stats.audioOutChunks += 1
            state.stats.audioOutBytes += bytes
            emit({ type: 'audio', data, mimeType })
          }
        } else if (typeof part?.text === 'string' && part.text.trim()) {
          emit({ type: 'text', text: part.text })
        }
      }
      if (content.turnComplete) {
        state.turns += 1
        emit({ type: 'turn-complete', turns: state.turns })
      }
      return
    }
    if (msg.toolCall?.functionCalls) {
      const calls = Array.isArray(msg.toolCall.functionCalls) ? msg.toolCall.functionCalls : []
      if (calls.length === 0) return
      const results = []
      for (const call of calls) results.push(await executeToolCall(call))
      if (socket !== ws) return
      if (results.length > 0) {
        sendToSocket({ toolResponse: { functionResponses: results.map(item => ({ id: item.id, name: item.name, response: item.response })) } })
      }
      return
    }
    if (msg.toolCallCancellation) {
      emit({ type: 'tool-cancelled', ids: Array.isArray(msg.toolCallCancellation.ids) ? msg.toolCallCancellation.ids : [] })
      return
    }
    if (msg.sessionResumptionUpdate?.newHandle) {
      resumptionHandle = String(msg.sessionResumptionUpdate.newHandle)
      return
    }
    if (msg.goAway) {
      emit({ type: 'warning', code: 'gemini-go-away', message: 'Gemini Live 连接即将到期，稍后请重新开启全双工。' })
    }
  }

  async function executeToolCall(call) {
    const name = String(call?.name || '')
    const args = call?.args && typeof call.args === 'object' ? call.args : {}
    const id = call?.id
    emit({ type: 'tool-start', id, name, args })
    let response
    try {
      if (name === 'skydive_desktop_action') {
        const validation = validateRealtimeDesktopAction(args)
        if (!validation.ok) response = { ok: false, error: 'invalid-desktop-action', message: validation.message }
        else if (typeof desktopRunner !== 'function') response = { ok: false, error: 'desktop-unavailable', message: '当前没有可用的原生桌面执行器。' }
        else {
          const outcome = await desktopRunner(args)
          response = outcome?.ok
            ? { ok: true, message: cleanMessage(outcome.message || '桌面动作已完成。', 200), action: args }
            : { ok: false, error: cleanMessage(outcome?.code || 'desktop-action-failed', 60), message: cleanMessage(outcome?.message || '桌面动作执行失败。', 240), action: args }
          emit({ type: 'desktop-action', action: args, ok: response.ok, message: response.message })
        }
      } else if (name === 'skydive_local_action') {
        const rawList = Array.isArray(args.utterances) ? args.utterances : typeof args.utterance === 'string' ? [args.utterance] : []
        const utterances = rawList.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
        if (utterances.length === 0) response = { ok: false, error: 'invalid-action-arguments', message: '没有给出可执行的本机快捷短语。' }
        else if (utterances.length > 4) response = { ok: false, error: 'too-many-actions', message: '一次最多执行 4 个本机快捷动作。' }
        else if (typeof quickParser !== 'function' || typeof quickRunner !== 'function') response = { ok: false, error: 'local-action-unavailable', message: '本机快捷动作当前不可用。' }
        else {
          const parsed = []
          let invalid = null
          for (const utterance of utterances) {
            const action = quickParser(utterance)
            if (!action) { invalid = utterance; break }
            parsed.push({ utterance, action })
          }
          if (invalid) response = { ok: false, error: 'unsupported-action', message: `这个短语不在本机秒办范围：${invalid}` }
          else {
            const results = []
            for (const item of parsed) {
              const outcome = await quickRunner(item.action)
              results.push({ utterance: item.utterance, ok: outcome?.ok !== false, message: cleanMessage(outcome?.message || outcome?.quick?.message || '已完成', 160) })
            }
            response = { ok: results.every(item => item.ok), results }
            emit({ type: 'local-action', results })
          }
        }
      } else if (name === 'skydive_annotate') {
        if (!args || !ANNOTATION_KINDS.has(args.kind)) response = { ok: false, error: 'invalid-annotation', message: '不支持的标注类型。' }
        else if (args.color !== undefined && !ANNOTATION_COLORS.has(args.color)) response = { ok: false, error: 'invalid-annotation', message: '不支持的标注颜色。' }
        else if (typeof addAnnotation !== 'function') response = { ok: false, error: 'annotation-unavailable', message: '当前没有可用的标注存储。' }
        else {
          const annotation = await addAnnotation(args)
          response = { ok: true, annotationId: annotation?.id || null, message: `已在预览上添加 ${args.kind} 标注。` }
          emit({ type: 'annotation', annotation: annotation || null })
        }
      } else if (name === 'dsh_computer_use') {
        const task = cleanMessage(args.task, 2000)
        const mode = args.mode === 'steer' ? 'steer' : 'queue'
        if (!task) response = { ok: false, error: 'empty-task', message: '交给 DSH Computer Use 的任务描述不能为空。' }
        else if (typeof delegate !== 'function') response = { ok: false, error: 'dsh-unavailable', message: '当前没有连接到 DSH Agent，暂时无法委托 Computer Use。' }
        else {
          const outcome = await delegate({ sessionId: state.sessionId, task, mode })
          response = outcome?.ok
            ? { ok: true, accepted: true, taskId: outcome.taskId || null, message: cleanMessage(outcome.message || '已交给 DSH Computer Use 执行。', 200) }
            : { ok: false, error: cleanMessage(outcome?.code || 'dsh-delegate-failed', 60), message: cleanMessage(outcome?.message || '无法把任务交给 DSH Agent。', 240) }
          emit({ type: 'delegated', ok: response.ok, task, mode, taskId: response.taskId || null, message: response.message })
        }
      } else {
        response = { ok: false, error: 'unknown-tool', message: `未知工具：${name}` }
      }
    } catch (error) {
      response = { ok: false, error: cleanMessage(error?.code || 'tool-failed', 60), message: cleanMessage(error?.message || error, 240) || '工具执行失败。' }
    }
    state.stats.toolCalls += 1
    state.toolLog.push({ at: now(), name, ok: response.ok === true, message: response.message || '', taskId: response.taskId || null })
    if (state.toolLog.length > 20) state.toolLog = state.toolLog.slice(-20)
    emit({ type: 'tool-result', id, name, ok: response.ok === true, response })
    return { id, name, response }
  }

  function pushAudio(data) {
    if (!state.active) return { ok: false, code: 'no-session', message: '当前没有进行中的全双工会话。' }
    let base64
    if (Buffer.isBuffer(data)) base64 = data.toString('base64')
    else if (typeof data === 'string') base64 = data.trim()
    else return { ok: false, code: 'invalid-audio', message: '音频数据格式无效。' }
    if (!base64 || base64.length > 400000) return { ok: false, code: 'invalid-audio', message: '音频分片为空或过大。' }
    state.stats.audioInChunks += 1
    state.stats.audioInBytes += Math.floor((base64.length * 3) / 4)
    if (!state.ready || !socket || socket.readyState !== 1) {
      if (pendingAudio.length < 100) pendingAudio.push(base64)
      return { ok: true, queued: true }
    }
    const sent = sendToSocket({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: base64 } } })
    return sent ? { ok: true } : { ok: false, code: 'gemini-not-connected', message: 'Gemini Live 尚未连接。' }
  }

  function sendText(text) {
    const clean = cleanMessage(text, 4000)
    if (!clean) return { ok: false, code: 'empty-text', message: '文本内容为空。' }
    if (!state.active || !state.ready || !socket || socket.readyState !== 1) return { ok: false, code: 'no-session', message: '当前没有已连接的全双工会话。' }
    const sent = sendToSocket({ clientContent: { turns: [{ role: 'user', parts: [{ text: clean }] }], turnComplete: true } })
    return sent ? { ok: true } : { ok: false, code: 'gemini-not-connected', message: 'Gemini Live 尚未连接。' }
  }

  function setWithScreen(enabled) {
    state.withScreen = enabled !== false
    if (!state.withScreen) stopFrameLoop()
    else if (state.ready && !intentionalClose) startFrameLoop()
    return { ok: true, withScreen: state.withScreen }
  }

  function stopInternal(reason, announce = true) {
    intentionalClose = true
    stopFrameLoop()
    pendingAudio = []
    const old = socket
    socket = null
    if (old) {
      try { old.close(1000, 'client stop') } catch { /* ignore */ }
    }
    const wasActive = state.active
    state.active = false
    state.ready = false
    if (announce && wasActive) {
      emit({ type: 'stopped', reason: reason || 'user' })
    }
  }

  function stop(reason = 'user') {
    stopInternal(reason, true)
    return { ok: true, ...status() }
  }

  function handleSocketClose(ws, event) {
    if (socket !== ws) return
    socket = null
    stopFrameLoop()
    state.ready = false
    const code = event?.code ?? 0
    if (intentionalClose) {
      state.active = false
      return
    }
    const wasActive = state.active
    state.active = false
    const message = `Gemini Live 连接已断开${code ? `（${code}）` : ''}。`
    state.lastError = { code: 'gemini-closed', message }
    emit({ type: 'error', code: 'gemini-closed', message })
    if (wasActive) emit({ type: 'stopped', reason: 'upstream-closed' })
  }

  return {
    status,
    snapshot,
    start,
    stop,
    pushAudio,
    sendText,
    setWithScreen,
    subscribe,
  }
}

export function createDshDelegate(getAgents, { onRecord = null } = {}) {
  return async function delegateToDsh({ sessionId, task, mode = 'queue' }) {
    const cleanTask = cleanMessage(task, 2000)
    if (!cleanTask) return { ok: false, code: 'empty-task', message: '任务描述为空。' }
    if (!sessionId) return { ok: false, code: 'session-not-selected', message: '当前没有选中的 DSH 会话，无法调用 DSH Computer Use。' }
    let agents
    try { agents = typeof getAgents === 'function' ? getAgents() : getAgents } catch { agents = null }
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null
    if (!agent) return { ok: false, code: 'session-not-found', message: '当前会话还没有在主机端激活，请先在主会话里发一句话再试。' }
    const text = [
      '【Skydive 全双工实时领航 · DSH Computer Use 委托】',
      '请直接使用 DSH 官方 Computer Use 工具（cua_run_code / cua）操作当前桌面完成下面的任务；不要只给计划或建议。',
      '规则：先观察当前屏幕再行动；每步后核对结果；涉及删除、发送、支付、登录、密码等敏感操作先停下向船长确认；完成后用 1-2 句中文简短汇报。',
      `船长任务：${cleanTask}`,
    ].join('\n')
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
      return { ok: false, code: 'command-rejected', message: `会话没有接受委托：${cleanMessage(error?.message || error, 200)}` }
    }
    const taskId = randomUUID()
    try { onRecord?.({ sessionId, text: cleanTask, mode: mode === 'steer' ? 'steer' : 'queue', taskId }) } catch { /* observer */ }
    return { ok: true, accepted: true, taskId, message: '已交给 DSH Computer Use 执行，大副会在后台接手。' }
  }
}
