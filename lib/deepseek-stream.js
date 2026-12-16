/**
 * Plugin-owned DeepSeek streaming fast path. Calls DSH's public `ctx.llm`
 * service directly (provider adapter stays responsible for credentials and
 * transport), with low reasoning effort and a compact one-shot prompt so the
 * HUD gets token-by-token feedback without a full DSH Agent turn.
 */
import { parseQuickAction, runQuickAction } from './quick-actions.js'
import { executeDesktopAction } from './native-input.js'
import { formatOcrCard } from './ocr.js'
import { createHash } from 'node:crypto'

export const DEEPSEEK_PROVIDER = 'deepseek-official'
export const DEEPSEEK_MODEL = 'deepseek-flash'
export const PILOT_SYSTEM_PROMPT = [
  '你是「鲸鱼娘快答」：简洁、可靠的中文助手。',
  '直接回答用户的问题或给出可执行的下一步；默认 1-3 句，必要时用短列表。',
  '如果附带屏幕截图，结合当前画面回答，清楚区分你看到的界面与推测。',
  '你不直接操作桌面；不要声称已经点击、输入或完成了桌面动作。',
  '不确定的信息明确说明不确定；危险或高风险建议先提醒用户确认。',
].join('\n')

export const PILOT_ACTION_SYSTEM_PROMPT = [
  '你是「鲸鱼娘实时领航」：结合用户请求与最新屏幕截图，决定并执行下一步动作，完成后简短汇报。',
  '只有下列本机动作可以用工具 skydive_local_action 执行：打开/启动 App 或网站、打开 http(s) 网址、搜索 xxx、百度一下 xxx、谷歌一下 xxx、打开下载文件夹/桌面/文稿/应用程序/主目录、静音/取消静音、音量 0-100 或调高/调低、现在几点/今天几号/今天星期几、复制/粘贴/剪切/撤销/重做/全选/保存/回车/删除/最小化窗口/关闭窗口。',
  '若用户请求能由以上动作完成，只调用工具并在 utterances 中按顺序给出 1-4 个最接近的严格短语（单个动作也放进数组）；不要输出解释性文字。',
  '若需要应用内界面操作，可用工具 skydive_desktop_action 执行一个原生动作：press（title 控件标题，可选 role/identifier/count 1-3，每次按 count 触发 AXPress）、click（x/y/button/count）、move（x/y）、drag（fromX/fromY/toX/toY/durationMs）、scroll（deltaY/deltaX，可带 x/y 指定滚动位置）、key（keyCode 36回车 48Tab 49空格 51删除 53Esc 123左 124右 125下 126上，可带 shift）、type（text 要输入的文字）。若本地控件状态卡里已有标题唯一且支持动作的 AXButton/AXTab/AXLink/AXMenuItem 等控件，优先用 press（后台 AXPress，不移动鼠标、不依赖坐标）；匹配不唯一、找不到或 AX 动作不可用时再用 click 坐标。坐标以最新截图的实际像素为准，左上角为原点；只点击截图中明确可见的控件，不要猜坐标。',
  '可以一次返回多个工具调用，或执行后等待宿主附上最新截图继续判断；已完成的步骤不要重复。需要点击或触发同一按钮多次时，优先使用 count 参数（press/click），不要在同一轮返回重复的相同动作；输入文本前确认目标焦点并检查是否已有内容，避免重复追加；每个动作返回完成即视为成功，全部要求完成后立即用 1-2 句汇报，不再调用工具。',
  '如果请求明显复杂（跨多个应用/窗口、步骤很多、需要长文本或专业分析），先完成当前明确且安全的步骤；一旦需要更完整的 DSH 桌面领航、超出快引擎能力或无法可靠完成，直接用一句包含“需要完整桌面领航”的中文说明交接（不要编造完成）。',
  '不要执行付款、转账、删除文件、发送消息/邮件、安装软件、修改账号权限、输入密码等敏感操作；遇到这类请求只回复请用户先确认并用普通发送交给 DSH 桌面领航。',
  '你只能通过工具执行动作；不要编造工具结果，不要假设动作已经发生。',
].join('\n')

export const PILOT_REPORT_SYSTEM_PROMPT = [
  '你是「鲸鱼娘实时领航」：宿主刚刚替你执行了一个本机白名单快捷动作，并附带最新屏幕截图（如果有）。',
  '请用 1-2 句简洁中文汇报动作结果或下一步；不要说执行了列表之外的复杂操作，不要调用工具。',
].join('\n')

export const LOCAL_ACTION_TOOL = {
  name: 'skydive_local_action',
  description: '按顺序执行 1-4 个本机零 token 白名单快捷动作。utterances 中每个短语都必须严格受支持，例如「打开计算器」「搜索 DeepSeek」「音量 30%」「最小化窗口」。',
  parameters: {
    type: 'object',
    properties: {
      utterances: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: { type: 'string' },
        description: '按顺序执行的严格短语列表，例如：["静音","打开桌面"]',
      },
      utterance: {
        type: 'string',
        description: '单个严格短语的兼容写法，例如：打开 orca / 打开桌面 / 搜索 今天天气 / 复制 / 回车 / 音量调高 10',
      },
    },
    anyOf: [{ required: ['utterances'] }, { required: ['utterance'] }],
    additionalProperties: false,
  },
}

export const DESKTOP_ACTION_TOOL = {
  name: 'skydive_desktop_action',
  description: '对当前 macOS 桌面执行一个原生动作（press/click/move/drag/scroll/key/type）。状态卡里带 E1/E2… 编号的控件是当前观察到的语义目标；目标在其中时优先传 targetId（宿主解析为最新观察的控件：可点击控件转 AXPress，其余转坐标点击或定位滚动），其次是 press 的 title/role/identifier，最后才用坐标。优先用 press 后台触发 AXPress；scroll 可带 x/y 或 targetId 定位；坐标使用最新截图像素，左上角原点；仅用于用户明确要求的界面操作，敏感操作需先让用户确认。',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['press', 'click', 'move', 'drag', 'scroll', 'key', 'type'] },
      targetId: { type: 'string', pattern: '^E[0-9]{1,2}$', description: '状态卡中的控件编号（如 E1），仅用于 press/click/scroll；宿主按当前观察解析为标题/角色或控件中心坐标' },
      title: { type: 'string', maxLength: 120, description: 'press 要匹配的 AX 控件可见标题' },
      role: { type: 'string', maxLength: 40, description: 'press 可选 AX 角色过滤（如 Button/AXButton、MenuItem）' },
      identifier: { type: 'string', maxLength: 120, description: 'press 可选 AX identifier（标题不可用时）' },
      x: { type: 'number', description: 'click/move 的 x 坐标；scroll 可选滚动位置 x（像素）' },
      y: { type: 'number', description: 'click/move 的 y 坐标；scroll 可选滚动位置 y（像素）' },
      button: { type: 'string', enum: ['left', 'right'], description: 'click 按钮，默认 left' },
      count: { type: 'integer', minimum: 1, maximum: 3, description: 'click/press 次数，默认 1' },
      fromX: { type: 'number' },
      fromY: { type: 'number' },
      toX: { type: 'number' },
      toY: { type: 'number' },
      durationMs: { type: 'integer', minimum: 40, maximum: 5000 },
      deltaY: { type: 'integer', minimum: -5000, maximum: 5000 },
      deltaX: { type: 'integer', minimum: -5000, maximum: 5000 },
      keyCode: { type: 'integer', enum: [36, 48, 49, 51, 53, 123, 124, 125, 126] },
      modifiers: { type: 'array', items: { type: 'string', enum: ['shift'] }, maxItems: 1 },
      text: { type: 'string', maxLength: 1000 },
    },
    required: ['kind'],
    additionalProperties: false,
  },
}

const PILOT_KEYCODES = new Set([36, 48, 49, 51, 53, 123, 124, 125, 126])
const DESKTOP_KEYS = new Set([
  'kind', 'x', 'y', 'button', 'count', 'fromX', 'fromY', 'toX', 'toY', 'durationMs',
  'deltaX', 'deltaY', 'keyCode', 'modifiers', 'text', 'title', 'role', 'identifier', 'targetId',
])

const EFFORTS = new Set(['off', 'low', 'high', 'max'])

function cleanText(value, max) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, max)
}

const PRESSABLE_AX_ROLES = new Set(['AXButton', 'AXLink', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXTab', 'AXMenuItem'])
const RISKY_LABEL_RE = /(?:发送|提交|删除|移除|付款|支付|购买|下单|转账|确认订单|登录|登陆|注销|退出登录|改密码|重置密码|安装|授权|允许访问|清空|格式化|send|submit|delete|remove|pay|purchase|checkout|login|sign\s*in|password|install|authorize|erase|format)/i

function normalizeLabel(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

export function parseExactLabelCommand(raw) {
  let text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text || text.length > 100) return null
  text = text.replace(/[。.!！?？]+$/g, '').trim()
  let count = 1
  const countMatch = /(?:，|,)?\s*(两次|二下|2次|2下|三次|三下|3次|3下|一次|一下|1次|1下)$/.exec(text)
  if (countMatch) {
    const token = countMatch[1]
    if (/^(?:两次|二下|2次|2下)$/.test(token)) count = 2
    else if (/^(?:三次|三下|3次|3下)$/.test(token)) count = 3
    text = text.slice(0, countMatch.index).trim()
  }
  const verbMatch = /^(?:(?:请|请你|请帮我|帮我|麻烦(?:你)?)\s*)?(?:点击|点开|点一下|按下|按一下|点|按)\s*(.+)$/.exec(text)
  if (!verbMatch) return null
  let label = verbMatch[1].trim()
  for (const [open, close] of [['「', '」'], ['『', '』'], ['“', '”'], ['"', '"'], ["'", "'"], ['《', '》']]) {
    if (label.startsWith(open) && label.endsWith(close) && label.length >= open.length + close.length + 1) {
      label = label.slice(open.length, -close.length).trim()
      break
    }
  }
  label = label.replace(/[，,。.!！]+$/g, '').trim()
  if (!label || label.length > 60 || /^(?:一下|一次|两次|三次|下|开)$/.test(label)) return null
  if (RISKY_LABEL_RE.test(label)) return null
  const candidates = [label]
  const stripped = label.replace(/(?:按钮|控件)$/u, '').trim()
  if (stripped && stripped !== label && stripped.length >= 1) candidates.push(stripped)
  if (candidates.some(item => RISKY_LABEL_RE.test(item))) return null
  return { label, count, candidates }
}

function targetBoxValid(target) {
  return Number.isFinite(target?.x) && Number.isFinite(target?.y) && Number.isFinite(target?.width) && Number.isFinite(target?.height)
    && target.width > 0 && target.height > 0
}

export function resolveExactLabelTarget(command, axTargets = [], ocrLines = []) {
  if (!command) return null
  const candidates = command.candidates.map(normalizeLabel).filter(Boolean)
  for (const wanted of candidates) {
    const axSeen = new Set()
    const axMatches = []
    for (const target of axTargets) {
      if (!target || typeof target !== 'object' || target.enabled === false) continue
      const rawLabel = target.title || target.description || target.identifier || ''
      const keys = [target.title, target.description, target.identifier].map(normalizeLabel).filter(Boolean)
      if (!keys.includes(wanted)) continue
      const dedupeKey = [target.role, rawLabel, target.x, target.y, target.width, target.height].join('|')
      if (axSeen.has(dedupeKey)) continue
      axSeen.add(dedupeKey)
      const label = String(rawLabel).replace(/\s+/g, ' ').trim()
      axMatches.push({ source: 'ax', label, role: String(target.role || ''), title: target.title || '', description: target.description || '', identifier: target.identifier || '', x: target.x, y: target.y, width: target.width, height: target.height })
    }
    if (axMatches.length === 1) return axMatches[0]
    if (axMatches.length > 1) return { ambiguous: true, count: axMatches.length, source: 'ax' }
    const ocrSeen = new Set()
    const ocrMatches = []
    for (const line of Array.isArray(ocrLines) ? ocrLines : []) {
      if (!line || typeof line !== 'object') continue
      const text = String(line.text ?? '').replace(/\s+/g, ' ').trim()
      if (!text || normalizeLabel(text) !== wanted) continue
      const x = Number(line.pixelX)
      const y = Number(line.pixelY)
      const width = Number(line.pixelWidth)
      const height = Number(line.pixelHeight)
      if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue
      const key = [normalizeLabel(text), x, y, width, height].join('|')
      if (ocrSeen.has(key)) continue
      ocrSeen.add(key)
      ocrMatches.push({ source: 'ocr', label: text, role: '', x, y, width, height })
    }
    if (ocrMatches.length === 1) return ocrMatches[0]
    if (ocrMatches.length > 1) return { ambiguous: true, count: ocrMatches.length, source: 'ocr' }
  }
  return null
}

export function createDeepSeekStreamService({
  llm = null,
  getLlm = null,
  capture = null,
  getAttachments = null,
  getOcr = null,
  provider = DEEPSEEK_PROVIDER,
  model = DEEPSEEK_MODEL,
  defaultReasoningEffort = 'low',
  maxTokens = 512,
  logger = null,
  now = () => Date.now(),
} = {}) {
  const effortDefault = EFFORTS.has(defaultReasoningEffort) ? defaultReasoningEffort : 'low'
  let last = { ok: null, elapsedMs: null, firstTokenMs: null, model, provider, reasoningEffort: effortDefault, at: null }
  let lastCapture = null
  const captureStats = { captures: 0, cacheHits: 0, ocrRuns: 0, prewarms: 0 }
  const HISTORY_MAX_MESSAGES = 16
  const HISTORY_MAX_CHARS = 1200
  let conversation = []
  function normalizeHistory(items) {
    if (!Array.isArray(items)) return []
    return items
      .filter(item => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string' && item.content.trim())
      .slice(-HISTORY_MAX_MESSAGES)
      .map(item => ({ role: item.role, content: cleanText(item.content, HISTORY_MAX_CHARS) }))
  }
  function rememberTurn(userRaw, assistantRaw) {
    const user = cleanText(userRaw, HISTORY_MAX_CHARS)
    const assistant = cleanText(assistantRaw, HISTORY_MAX_CHARS)
    if (!user || !assistant) return
    conversation = [...conversation, { role: 'user', content: user }, { role: 'assistant', content: assistant }].slice(-HISTORY_MAX_MESSAGES)
  }

  function resolveLlm() {
    try {
      return typeof getLlm === 'function' ? getLlm() : llm
    } catch {
      return null
    }
  }

  function available() {
    const service = resolveLlm()
    return Boolean(service && typeof service.stream === 'function')
  }

  function resolveAttachments() {
    try {
      return typeof getAttachments === 'function' ? getAttachments() : null
    } catch {
      return null
    }
  }

  function visionAvailable() {
    const attachments = resolveAttachments()
    return Boolean(capture && typeof capture.capture === 'function'
      && attachments && typeof attachments.saveImage === 'function')
  }

  function resolveOcr() {
    try {
      return typeof getOcr === 'function' ? getOcr() : null
    } catch {
      return null
    }
  }

  function ocrAvailable() {
    const ocr = resolveOcr()
    return Boolean(ocr && typeof ocr.recognizeBuffer === 'function')
  }

  async function streamCore(raw, { signal, reasoningEffort, system = PILOT_SYSTEM_PROMPT, maxOutputTokens = maxTokens, onDelta, imageAttachment = null, tools = undefined, history = [] } = {}) {
    const input = cleanText(raw, 4000)
    if (!input) return { ok: false, code: 'empty-input', message: '快答内容为空。' }
    const service = resolveLlm()
    if (!service || typeof service.stream !== 'function') {
      return { ok: false, code: 'llm-unavailable', message: '当前 DSH 未提供可用的 LLM 流式服务。' }
    }
    const effort = EFFORTS.has(reasoningEffort) ? reasoningEffort : effortDefault
    const started = now()
    let firstTokenMs = null
    let output = ''
    let reasoningChars = 0
    let usage = null
    let finish = null
    const toolMap = new Map()
    try {
      const recentHistory = normalizeHistory(history)
      const historyBlock = recentHistory.length > 0
        ? `\n\n最近对话上下文（按时间顺序，仅用于理解指代；以本轮用户请求为准）：\n${recentHistory.map(item => `${item.role === 'user' ? '用户' : '助手'}：${item.content}`).join('\n')}`
        : ''
      const iterator = service.stream({
        provider,
        model,
        reasoningEffort: effort,
        system,
        maxTokens: maxOutputTokens,
        temperature: 0.2,
        ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
        messages: [{
          role: 'user',
          content: imageAttachment
            ? [{ type: 'text', text: `${input}${historyBlock}` }, { type: 'image', attachment: imageAttachment }]
            : [{ type: 'text', text: `${input}${historyBlock}` }],
        }],
        signal,
      })
      for await (const chunk of iterator) {
        if (signal?.aborted) break
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          if (firstTokenMs === null && chunk.text.length > 0) firstTokenMs = now() - started
          output += chunk.text
          try { onDelta?.(chunk.text, output) } catch { /* observer failure */ }
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          reasoningChars += chunk.text.length
        } else if (chunk.type === 'usage' && chunk.usage && typeof chunk.usage === 'object') {
          usage = chunk.usage
        } else if (chunk.type === 'finish') {
          finish = chunk.reason || null
        } else if (chunk.type === 'tool-call-delta' && Number.isInteger(chunk.index)) {
          const entry = toolMap.get(chunk.index) || { id: '', name: '', arguments: '' }
          if (typeof chunk.id === 'string' && chunk.id) entry.id = chunk.id
          if (typeof chunk.name === 'string' && chunk.name) entry.name = chunk.name
          if (typeof chunk.argumentsDelta === 'string') entry.arguments += chunk.argumentsDelta
          toolMap.set(chunk.index, entry)
        } else if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') {
          const block = chunk.block
          for (const [index, entry] of toolMap.entries()) {
            if ((block.id && entry.id === block.id) || (block.name && entry.name === block.name)) {
              entry.id = String(block.id || entry.id)
              entry.name = String(block.name || entry.name)
              entry.arguments = String(block.arguments ?? entry.arguments)
              toolMap.set(index, entry)
              break
            }
          }
        }
      }
      const elapsedMs = now() - started
      if (signal?.aborted) {
        last = { ok: false, elapsedMs, firstTokenMs, model, provider, reasoningEffort: effort, at: now() }
        return { ok: false, code: 'aborted', message: '快答已停止。' }
      }
      const kind = finish && typeof finish === 'object' ? finish.kind : null
      if (kind === 'error' || kind === 'aborted') {
        const failure = finish.failure && typeof finish.failure === 'object' ? finish.failure : {}
        const code = cleanText(failure.code || kind, 60) || 'model-failed'
        const message = cleanText(failure.message || (kind === 'aborted' ? '模型调用被中止。' : '模型调用失败。'), 240)
        last = { ok: false, elapsedMs, firstTokenMs, model, provider, reasoningEffort: effort, at: now() }
        return { ok: false, code, message }
      }
      const text = output.trim()
      const toolCalls = [...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(([, entry]) => ({ ...entry }))
      if (!text && toolCalls.length === 0) {
        last = { ok: false, elapsedMs, firstTokenMs, model, provider, reasoningEffort: effort, at: now() }
        if (kind === 'max-tokens') {
          return { ok: false, code: 'max-tokens', message: `模型推理耗尽本轮最大输出 token（${maxOutputTokens}），未返回可见文本或工具调用。` }
        }
        return { ok: false, code: 'empty-response', message: 'DeepSeek 没有返回可见文本。' }
      }
      last = { ok: true, elapsedMs, firstTokenMs, model, provider, reasoningEffort: effort, at: now() }
      return {
        ok: true,
        text,
        elapsedMs,
        firstTokenMs,
        reasoningChars,
        usage,
        model,
        provider,
        reasoningEffort: effort,
        finish: kind || 'stop',
        toolCalls,
      }
    } catch (error) {
      const elapsedMs = now() - started
      last = { ok: false, elapsedMs, firstTokenMs, model, provider, reasoningEffort: effort, at: now() }
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORTED') {
        return { ok: false, code: 'aborted', message: '快答已停止。' }
      }
      const detail = cleanText(error?.message || error, 240) || 'DeepSeek 流式调用失败。'
      if (logger?.warn) logger.warn(`dsh-skydive: deepseek stream failed: ${detail}`)
      return { ok: false, code: cleanText(error?.code || 'stream-failed', 60), message: detail }
    }
  }

  const stats = {
    calls: 0, ok: 0, errors: 0,
    inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
    reasoningChars: 0, firstTokenSamples: 0, firstTokenSumMs: 0, elapsedSumMs: 0, lastError: null, imageOmittedRounds: 0, fastPathHits: 0,
  }

  async function stream(raw, options = {}) {
    const useStoredHistory = options.history === undefined
    const history = useStoredHistory ? conversation.slice() : options.history
    const result = await streamCore(raw, { ...options, history })
    if (result?.code === 'empty-input' || result?.code === 'llm-unavailable') return result
    stats.calls += 1
    if (result?.ok) {
      stats.ok += 1
      if (result.usage && typeof result.usage === 'object') {
        for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
          if (typeof result.usage[key] === 'number') stats[key] += result.usage[key]
        }
      }
      stats.reasoningChars += Number(result.reasoningChars) || 0
      stats.elapsedSumMs += Number(result.elapsedMs) || 0
      if (typeof result.firstTokenMs === 'number') {
        stats.firstTokenSamples += 1
        stats.firstTokenSumMs += result.firstTokenMs
      }
      stats.lastError = null
    } else {
      stats.errors += 1
      stats.lastError = { code: result?.code || 'failed', message: result?.message || '' }
    }
    if (result?.ok && result.text && useStoredHistory && options.remember !== false) rememberTurn(raw, result.text)
    return result
  }

  async function captureForVision() {
    const attachments = resolveAttachments()
    if (!capture || typeof capture.capture !== 'function' || !attachments || typeof attachments.saveImage !== 'function') {
      return { ok: false, code: 'vision-unavailable', message: '当前 DSH 未提供看屏所需的抓屏或附件服务。' }
    }
    let shot
    try {
      shot = await capture.capture()
      if (!shot || !shot.buffer || !shot.buffer.length) {
        return { ok: false, code: 'capture-failed', message: '未能获取当前屏幕画面。' }
      }
    } catch (error) {
      return { ok: false, code: cleanText(error?.code || 'capture-failed', 60), message: cleanText(error?.message || error, 240) || '抓取屏幕失败。' }
    }
    captureStats.captures += 1
    const hash = createHash('sha256').update(shot.buffer).digest('hex')
    if (lastCapture && lastCapture.hash === hash) {
      captureStats.cacheHits += 1
      return {
        ok: true,
        ref: lastCapture.ref,
        ocr: lastCapture.ocr,
        ocrCard: lastCapture.ocrCard,
        ocrLines: lastCapture.ocrLines || [],
        shot: lastCapture.shot,
        cached: true,
      }
    }
    let ref
    try {
      ref = await attachments.saveImage({
        data: new Uint8Array(shot.buffer),
        mediaType: shot.mediaType || 'image/jpeg',
        name: 'skydive-screen.jpg',
      })
    } catch (error) {
      return { ok: false, code: cleanText(error?.code || 'attachment-failed', 60), message: cleanText(error?.message || error, 240) || '保存屏幕截图附件失败。' }
    }
    let ocr = null
    let ocrCard = ''
    let ocrLines = []
    const ocrService = resolveOcr()
    if (ocrService && typeof ocrService.recognizeBuffer === 'function') {
      captureStats.ocrRuns += 1
      try {
        const recognized = await ocrService.recognizeBuffer(shot.buffer)
        if (recognized?.ok) {
          ocr = { width: recognized.width ?? null, height: recognized.height ?? null, count: recognized.count ?? 0 }
          ocrCard = formatOcrCard(recognized)
          ocrLines = Array.isArray(recognized.lines) ? recognized.lines : []
        }
      } catch { /* OCR is best-effort context */ }
    }
    const result = {
      ok: true,
      ref,
      ocr,
      ocrCard,
      ocrLines,
      shot: {
        width: shot.width ?? null,
        height: shot.height ?? null,
        bytes: shot.bytes ?? shot.buffer.length,
        capturedAt: shot.capturedAt ?? null,
      },
    }
    lastCapture = { hash, ref, ocr, ocrCard, ocrLines, shot: result.shot }
    return result
  }

  async function prewarm({ withScreen = true } = {}) {
    if (!withScreen) return { ok: true, skipped: true, cached: false }
    if (!capture || typeof capture.capture !== 'function' || !resolveAttachments()) {
      return { ok: false, code: 'vision-unavailable', message: '当前 DSH 未提供看屏所需的抓屏或附件服务。' }
    }
    captureStats.prewarms += 1
    const captured = await captureForVision()
    if (!captured.ok) return captured
    return { ok: true, cached: captured.cached === true, screen: captured.shot }
  }

  async function streamWithScreen(raw, options = {}) {
    const captured = await captureForVision()
    if (!captured.ok) return captured
    const result = await stream(raw, { ...options, imageAttachment: captured.ref })
    if (result?.ok) {
      result.screen = captured.shot
      if (captured.ocr) result.ocr = captured.ocr
    }
    return result
  }

  function validateDesktopToolArgs(action) {
    if (!action || typeof action !== 'object' || Array.isArray(action)) return { ok: false, message: '桌面动作参数必须是对象。' }
    for (const key of Object.keys(action)) {
      if (!DESKTOP_KEYS.has(key)) return { ok: false, message: `不支持的桌面动作参数：${key}` }
    }
    const isNum = (value, min = 0, max = 20000) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
    const hasTargetId = action.targetId !== undefined
    if (hasTargetId) {
      if (typeof action.targetId !== 'string' || !/^E\d{1,2}$/.test(action.targetId)) return { ok: false, message: 'targetId 需要是状态卡中的 E# 编号。' }
      if (!['press', 'click', 'scroll'].includes(action.kind)) return { ok: false, message: 'targetId 只支持 press/click/scroll。' }
    }
    if (action.kind === 'move') {
      if (!isNum(action.x) || !isNum(action.y)) return { ok: false, message: 'move 需要有效的 x/y 坐标。' }
    } else if (action.kind === 'click') {
      if (hasTargetId) {
        if (action.x !== undefined || action.y !== undefined) return { ok: false, message: 'click 使用 targetId 时不要再传 x/y。' }
      } else if (!isNum(action.x) || !isNum(action.y)) return { ok: false, message: 'click 需要有效的 x/y 坐标或 targetId。' }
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
      if (hasTargetId) {
        if (action.x !== undefined || action.y !== undefined) return { ok: false, message: 'scroll 使用 targetId 时不要再传 x/y。' }
      } else {
        const hasX = action.x !== undefined
        const hasY = action.y !== undefined
        if (hasX !== hasY) return { ok: false, message: 'scroll.x/y 需要同时提供。' }
        if (hasX && (!isNum(action.x) || !isNum(action.y))) return { ok: false, message: 'scroll.x/y 需要有效坐标。' }
      }
    } else if (action.kind === 'press') {
      const title = typeof action.title === 'string' ? action.title.trim() : ''
      const identifier = typeof action.identifier === 'string' ? action.identifier.trim() : ''
      const role = typeof action.role === 'string' ? action.role.trim() : ''
      if (!title && !identifier && !hasTargetId) return { ok: false, message: 'press 需要 title、identifier 或 targetId。' }
      if (title.length > 120 || identifier.length > 120 || role.length > 40) return { ok: false, message: 'press 匹配参数过长。' }
      if ([title, identifier, role].some(value => value.includes('\u0000'))) return { ok: false, message: 'press 匹配参数无效。' }
      if (action.count !== undefined && !isInt(action.count, 1, 3)) return { ok: false, message: 'press.count 需要在 1..3。' }
    } else if (action.kind === 'key') {
      if (!PILOT_KEYCODES.has(action.keyCode)) return { ok: false, message: '该 keyCode 未开放给流式桌面动作。' }
      if (action.modifiers !== undefined && (!Array.isArray(action.modifiers) || action.modifiers.some(mod => mod !== 'shift'))) {
        return { ok: false, message: '流式桌面动作只支持可选的 shift 修饰键。' }
      }
    } else if (action.kind === 'type') {
      if (typeof action.text !== 'string' || !action.text.length || action.text.length > 1000 || action.text.includes('\u0000')) {
        return { ok: false, message: 'type.text 长度需要在 1..1000 且不含 NUL。' }
      }
    } else {
      return { ok: false, message: '不支持的桌面动作类型。' }
    }
    return { ok: true }
  }

  function describeDesktopAction(action) {
    if (action.kind === 'click') return `${action.button === 'right' ? '右键' : '左键'}点击 (${action.x}, ${action.y})${action.count > 1 ? ` ×${action.count}` : ''}`
    if (action.kind === 'move') return `移动鼠标到 (${action.x}, ${action.y})`
    if (action.kind === 'drag') return `拖拽 (${action.fromX}, ${action.fromY}) → (${action.toX}, ${action.toY})`
    if (action.kind === 'scroll') return `滚动 ${action.deltaY}`
    if (action.kind === 'press') return `AX 触发 ${action.role ? String(action.role).replace(/^AX/, '') : ''}「${action.title || action.identifier}」${action.count > 1 ? ` ×${action.count}` : ''}`
    if (action.kind === 'key') return `按键 ${action.keyCode}${action.modifiers?.length ? `+${action.modifiers.join('+')}` : ''}`
    if (action.kind === 'type') return `输入文字「${action.text.length > 20 ? `${action.text.slice(0, 20)}…` : action.text}」`
    return `桌面动作 ${action.kind}`
  }

  async function actCore(raw, {
    signal,
    withScreen = true,
    onDelta,
    onEvent,
    quickParser = parseQuickAction,
    quickRunner = runQuickAction,
    desktopRunner = executeDesktopAction,
    stateReader = null,
    maxRounds = 6,
    maxTotalTokens = 32000,
    history = [],
    omitUnchangedScreenshot = false,
  } = {}) {
    const input = cleanText(raw, 4000)
    if (!input) return { ok: false, code: 'empty-input', message: '内容为空。' }
    if (!available()) return { ok: false, code: 'llm-unavailable', message: '当前 DSH 未提供可用的 LLM 流式服务。' }
    const roundLimit = Number.isInteger(maxRounds) ? Math.max(1, Math.min(8, maxRounds)) : 6
    const tokenBudget = Number.isFinite(maxTotalTokens) && maxTotalTokens > 0 ? Math.floor(maxTotalTokens) : 32000
    const started = now()
    let latestShot = null
    let latestRef = null
    let latestOcrCard = ''
    let latestOcrMeta = null
    let latestOcrLines = []
    let latestCaptureUnchangedAfterAction = false
    let localAxInteractiveCount = 0
    let localStateNote = ''
    let observedTargets = new Map()
    const timings = { captureMs: 0, stateMs: 0, modelMs: 0, actionMs: 0 }
    if (withScreen) {
      const captureStarted = now()
      const captured = await captureForVision()
      timings.captureMs += now() - captureStarted
      if (captured.ok) {
        latestShot = captured.shot
        latestRef = captured.ref
        latestOcrCard = captured.ocrCard || ''
        latestOcrMeta = captured.ocr || null
        latestOcrLines = captured.ocrLines || []
      }
    }
    const executed = []
    const refreshLocalState = async () => {
      observedTargets = new Map()
      localStateNote = ''
      localAxInteractiveCount = 0
      if (typeof stateReader !== 'function') return
      const stateStarted = now()
      try {
        const state = await stateReader()
        if (state?.ok && state.appName) {
          const parts = [`当前前台：${state.appName}${state.bundleId ? ` (${state.bundleId})` : ''}`]
          if (state.windowTitle) parts.push(`窗口：${state.windowTitle}`)
          if (state.focusedRole) parts.push(`焦点：${state.focusedRole}${state.focusedTitle ? `「${state.focusedTitle}」` : ''}`)
          if (Array.isArray(state.axElements) && state.axElements.length > 0) {
            const preferredRoles = new Set(['AXButton', 'AXTextField', 'AXTextArea', 'AXLink', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXComboBox', 'AXTab'])
            const excludedRoles = new Set(['AXApplication', 'AXWindow', 'AXGroup', 'AXMenuBar', 'AXMenuBarItem', 'AXMenu', 'AXScrollArea', 'AXToolbar'])
            const preferredElements = state.axElements.filter(el => el && typeof el === 'object' && preferredRoles.has(el.role))
            const otherElements = state.axElements.filter(el => el && typeof el === 'object' && !preferredRoles.has(el.role) && !excludedRoles.has(el.role) && (el.title || el.description || el.identifier))
            localAxInteractiveCount = preferredElements.length
            const compactElements = [...preferredElements, ...otherElements].slice(0, 14).map((el, index) => {
              const targetId = `E${index + 1}`
              observedTargets.set(targetId, {
                id: targetId,
                role: String(el.role || ''),
                title: String(el.title || ''),
                description: String(el.description || ''),
                identifier: String(el.identifier || ''),
                x: Number(el.x), y: Number(el.y), width: Number(el.width), height: Number(el.height),
                enabled: el.enabled !== false,
              })
              const label = String(el.title || el.description || el.identifier || '').replace(/\s+/g, ' ').trim().slice(0, 40)
              const role = String(el.role || '控件').replace(/^AX/, '')
              const box = Number.isFinite(el.x) && Number.isFinite(el.y) && Number.isFinite(el.width) && Number.isFinite(el.height)
                ? `@(${Math.round(el.x)},${Math.round(el.y)},${Math.round(el.width)}×${Math.round(el.height)})`
                : ''
              return `${targetId}:${role}${label ? `「${label}」` : ''}${box}`
            })
            if (compactElements.length > 0) parts.push(`可交互控件：${compactElements.join('；')}`)
          }
          localStateNote = parts.join('；')
        }
      } catch { /* local state card is best-effort */ }
      timings.stateMs += now() - stateStarted
    }
    await refreshLocalState()
    const exactCommand = parseExactLabelCommand(input)
    const exactTarget = exactCommand ? resolveExactLabelTarget(exactCommand, [...observedTargets.values()], latestOcrLines) : null
    if (exactCommand && exactTarget && !exactTarget.ambiguous && typeof desktopRunner === 'function' && !signal?.aborted) {
      let exactAction = null
      if (exactTarget.source === 'ax') {
        const rawTitle = String(exactTarget.title || exactTarget.description || '').trim()
        if (PRESSABLE_AX_ROLES.has(exactTarget.role) && (rawTitle || exactTarget.identifier)) {
          exactAction = { kind: 'press', count: exactCommand.count, role: exactTarget.role }
          if (rawTitle) exactAction.title = rawTitle
          else exactAction.identifier = exactTarget.identifier
        } else if (targetBoxValid(exactTarget)) {
          exactAction = { kind: 'click', x: Math.round(exactTarget.x + exactTarget.width / 2), y: Math.round(exactTarget.y + exactTarget.height / 2), button: 'left', count: exactCommand.count }
        }
      } else if (exactTarget.source === 'ocr' && targetBoxValid(exactTarget)) {
        exactAction = { kind: 'click', x: Math.round(exactTarget.x + exactTarget.width / 2), y: Math.round(exactTarget.y + exactTarget.height / 2), button: 'left', count: exactCommand.count }
      }
      if (exactAction && validateDesktopToolArgs(exactAction).ok) {
        const description = describeDesktopAction(exactAction)
        try { onEvent?.({ type: 'desktop-action', index: 1, total: 1, action: exactAction, description, fastPath: 'exact-label' }) } catch { /* observer */ }
        const actionStarted = now()
        let outcome
        try {
          outcome = await desktopRunner(exactAction)
        } catch (error) {
          outcome = { ok: false, code: 'desktop-action-failed', message: cleanText(error?.message || error, 200) }
        }
        timings.actionMs += now() - actionStarted
        if (!outcome?.ok) {
          return {
            ok: false,
            code: outcome?.code || 'desktop-action-failed',
            message: outcome?.message || `桌面动作执行失败：${description}`,
            executed: [{ index: 1, type: 'desktop', utterance: description, result: outcome?.message || '失败', action: exactAction }],
            fastPath: 'exact-label',
            timings: { ...timings, totalMs: now() - started },
          }
        }
        stats.fastPathHits += 1
        const actionSummary = { utterance: description, result: outcome.message || '完成' }
        const executedList = [{ index: 1, type: 'desktop', utterance: description, result: outcome.message || '完成', action: exactAction }]
        return {
          ok: true,
          text: `已执行：${description} → ${outcome.message || '完成'}`,
          kind: 'action',
          action: actionSummary,
          actions: [actionSummary],
          executed: executedList,
          screen: latestShot,
          ocr: latestOcrMeta,
          elapsedMs: now() - started,
          firstTokenMs: null,
          reasoningChars: 0,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
          model,
          provider,
          reasoningEffort: effortDefault,
          finish: 'stop',
          toolCalls: [],
          handoff: false,
          handoffReason: null,
          handoffRecommended: false,
          budgetExceeded: false,
          fastPath: 'exact-label',
          target: { source: exactTarget.source, label: exactTarget.label, role: exactTarget.role || '', count: exactCommand.count },
          timings: { ...timings, totalMs: now() - started },
        }
      }
    }
    const usageTotals = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
    let sawUsage = false
    let firstTokenMs = null
    const wrappedDelta = (delta, full) => {
      if (firstTokenMs === null) firstTokenMs = now() - started
      try { onDelta?.(delta, full) } catch { /* observer */ }
    }
    const describeExecuted = () => executed.map((item, index) => ({
      index: index + 1,
      type: item.type,
      utterance: item.utterance,
      result: item.result,
      ...(item.action ? { action: item.action } : {}),
    }))
    const errorWithExecuted = (code, message, extra = {}) => ({
      ok: false,
      code,
      message,
      executed: describeExecuted(),
      ...extra,
    })
    try {
      for (let round = 0; round < roundLimit; round += 1) {
        const stateSuffix = localStateNote ? `\n\n本地状态卡：${localStateNote}` : ''
        const ocrSuffix = latestOcrCard ? `\n\n本地 OCR 状态卡（坐标 [x,y,w×h] 为截图像素）：\n${latestOcrCard}` : ''
        const targetSuffix = observedTargets.size > 0
          ? '\n\n语义目标：状态卡中的 E# 是当前观察到的控件编号。目标在列表中时，优先调用 skydive_desktop_action 并传 targetId（如 {"kind":"press","targetId":"E1"}；click/scroll 也支持 targetId），由宿主解析为最新控件；目标不在列表中再用 title/坐标。执行后控件编号会随最新观察刷新。'
          : ''
        const omitImage = omitUnchangedScreenshot === true && round > 0 && latestCaptureUnchangedAfterAction && !signal?.aborted
        if (omitImage) stats.imageOmittedRounds += 1
        const screenLine = omitImage
          ? '本轮屏幕与上一轮完全相同，未重复附截图以节省视觉 token。若任务已完成，请用 1-2 句中文简短汇报结果；若仍需后续操作，继续调用工具（可一次返回多个工具调用）。信息不足时请直接说明，不要编造结果。'
          : '最新屏幕截图已附上。若任务已完成，请用 1-2 句中文简短汇报结果；若仍需后续操作，继续调用工具（可一次返回多个工具调用）。不要重复已完成步骤，不要编造结果。'
        const prompt = executed.length === 0
          ? `${input}${stateSuffix}${ocrSuffix}${targetSuffix}`
          : `用户请求：${input}\n已执行步骤：\n${executed.map((item, index) => `${index + 1}. ${item.utterance} → ${item.result}`).join('\n')}\n${screenLine}${stateSuffix}${ocrSuffix}${targetSuffix}`
        const modelStarted = now()
        const response = await stream(prompt, {
          signal,
          system: PILOT_ACTION_SYSTEM_PROMPT,
          tools: [LOCAL_ACTION_TOOL, DESKTOP_ACTION_TOOL],
          imageAttachment: omitImage ? null : latestRef,
          maxOutputTokens: 1024,
          onDelta: wrappedDelta,
          history: round === 0 ? history : [],
        })
        timings.modelMs += now() - modelStarted
        if (!response.ok) return response
        if (response.usage && typeof response.usage === 'object') {
          sawUsage = true
          for (const key of Object.keys(usageTotals)) {
            if (typeof response.usage[key] === 'number') usageTotals[key] += response.usage[key]
          }
        }
        const calls = Array.isArray(response.toolCalls) ? response.toolCalls : []
        if (calls.length === 0) {
          const actions = executed.map(item => ({ utterance: item.utterance, result: item.result }))
          const responseText = String(response.text || '')
          const handoff = /完整桌面领航|交给\s*DSH|请用发送|请先确认|需要.{0,8}确认/.test(responseText)
          return {
            ...response,
            kind: executed.length > 0 ? 'action' : 'reply',
            action: actions[0] || null,
            actions,
            executed: describeExecuted(),
            screen: latestShot,
            ocr: latestOcrMeta,
            elapsedMs: now() - started,
            firstTokenMs: firstTokenMs ?? response.firstTokenMs,
            usage: sawUsage ? usageTotals : response.usage,
            handoff,
            handoffReason: handoff ? 'dsh-agent' : null,
            handoffRecommended: handoff,
            budgetExceeded: false,
            timings: { ...timings, totalMs: now() - started },
          }
        }
        const plan = []
        const seenDesktopActions = new Set()
        for (const call of calls) {
          let args
          try {
            args = JSON.parse(call.arguments || '{}')
          } catch {
            return errorWithExecuted('invalid-action-arguments', '模型返回的动作参数不是合法 JSON。')
          }
          if (call.name === LOCAL_ACTION_TOOL.name) {
            const rawList = Array.isArray(args?.utterances)
              ? args.utterances
              : typeof args?.utterance === 'string' ? [args.utterance] : []
            const utterances = rawList.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
            if (utterances.length === 0) return errorWithExecuted('invalid-action-arguments', '模型没有给出可执行短语。')
            if (utterances.length > 4) return errorWithExecuted('too-many-actions', '一次最多执行 4 个本机快捷动作。')
            for (const utterance of utterances) {
              const parsedAction = quickParser(utterance)
              if (!parsedAction) {
                return errorWithExecuted('unsupported-action', `这个请求不在本机秒办范围（${utterance.slice(0, 40)}），请用普通发送交给 DSH 桌面领航。`, { utterance })
              }
              plan.push({ type: 'local', utterance, parsedAction })
            }
          } else if (call.name === DESKTOP_ACTION_TOOL.name) {
            const validation = validateDesktopToolArgs(args)
            if (!validation.ok) return errorWithExecuted('invalid-desktop-action', validation.message)
            if (typeof desktopRunner !== 'function') return errorWithExecuted('desktop-unavailable', '当前没有可用的原生桌面执行器。')
            let prepared = args
            if (args.targetId) {
              const target = observedTargets.get(args.targetId)
              if (!target) return errorWithExecuted('invalid-desktop-action', `targetId ${args.targetId} 不在当前状态卡中，请使用最新观察的 E# 或坐标。`)
              if (args.kind === 'press') {
                prepared = { ...args }
                if (!prepared.title && !prepared.identifier) {
                  const rawTitle = String(target.title || target.description || '').trim()
                  if (rawTitle) prepared.title = rawTitle
                  else if (target.identifier) prepared.identifier = target.identifier
                }
                if (!prepared.role && target.role) prepared.role = target.role
                delete prepared.targetId
              } else if (args.kind === 'click') {
                const rawTitle = String(target.title || target.description || '').trim()
                const pressable = PRESSABLE_AX_ROLES.has(target.role) && args.button !== 'right' && (rawTitle || target.identifier)
                if (pressable) {
                  prepared = { kind: 'press', count: args.count || 1 }
                  if (rawTitle) prepared.title = rawTitle
                  else if (target.identifier) prepared.identifier = target.identifier
                  if (target.role) prepared.role = target.role
                } else if (targetBoxValid(target)) {
                  prepared = { kind: 'click', x: Math.round(target.x + target.width / 2), y: Math.round(target.y + target.height / 2), button: args.button || 'left', count: args.count || 1 }
                } else {
                  return errorWithExecuted('invalid-desktop-action', `${args.targetId} 没有可用位置，请重新观察后再试。`)
                }
              } else if (args.kind === 'scroll') {
                if (!targetBoxValid(target)) return errorWithExecuted('invalid-desktop-action', `${args.targetId} 没有可用位置，请重新观察后再试。`)
                prepared = { ...args, x: Math.round(target.x + target.width / 2), y: Math.round(target.y + target.height / 2) }
                delete prepared.targetId
              }
              const preparedValidation = validateDesktopToolArgs(prepared)
              if (!preparedValidation.ok) return errorWithExecuted('invalid-desktop-action', preparedValidation.message)
            }
            const actionKey = JSON.stringify(prepared)
            if (seenDesktopActions.has(actionKey)) continue
            seenDesktopActions.add(actionKey)
            plan.push({ type: 'desktop', action: prepared })
          } else {
            return errorWithExecuted('unsupported-tool', `模型请求了未开放的工具：${call.name}`)
          }
        }
        if (plan.length === 0) return errorWithExecuted('invalid-action-arguments', '模型没有给出可执行动作。')
        if (plan.length > 8) return errorWithExecuted('too-many-actions', '一轮最多执行 8 个动作。')
        if (executed.length + plan.length > 16) return errorWithExecuted('too-many-actions', '一次任务最多执行 16 个动作。')
        const actionsStarted = now()
        for (const item of plan) {
          const index = executed.length + 1
          if (item.type === 'local') {
            try { onEvent?.({ type: 'action', index, total: plan.length, utterance: item.utterance }) } catch { /* observer */ }
            const outcome = await quickRunner(item.parsedAction)
            if (!outcome?.ok) {
              return errorWithExecuted('action-failed', outcome?.message || `本机动作执行失败：${item.utterance}`, { utterance: item.utterance })
            }
            executed.push({ type: 'local', utterance: item.utterance, result: outcome.message })
          } else {
            const description = describeDesktopAction(item.action)
            try { onEvent?.({ type: 'desktop-action', index, total: plan.length, action: item.action, description }) } catch { /* observer */ }
            let outcome
            try {
              outcome = await desktopRunner(item.action)
            } catch (error) {
              outcome = { ok: false, code: 'desktop-action-failed', message: cleanText(error?.message || error, 200) }
            }
            if (!outcome?.ok) {
              return errorWithExecuted(outcome?.code || 'desktop-action-failed', outcome?.message || `桌面动作执行失败：${description}`, { action: item.action, utterance: description })
            }
            executed.push({ type: 'desktop', utterance: description, action: item.action, result: outcome.message || '完成' })
          }
        }
        timings.actionMs += now() - actionsStarted
        if (withScreen) {
          const captureStarted = now()
          const refreshed = await captureForVision()
          timings.captureMs += now() - captureStarted
          if (refreshed.ok) {
            latestShot = refreshed.shot
            latestRef = refreshed.ref
            latestOcrCard = refreshed.ocrCard || ''
            latestOcrMeta = refreshed.ocr || null
            latestOcrLines = refreshed.ocrLines || []
            const ocrLineCount = latestOcrCard ? latestOcrCard.split('\n').filter(Boolean).length : 0
            latestCaptureUnchangedAfterAction = refreshed.cached === true
              && (localAxInteractiveCount >= 3 || ocrLineCount >= 6)
          } else {
            latestCaptureUnchangedAfterAction = false
          }
        }
        await refreshLocalState()
        const usedTokens = usageTotals.totalTokens > 0
          ? usageTotals.totalTokens
          : usageTotals.inputTokens + usageTotals.outputTokens
        if (sawUsage && usedTokens >= tokenBudget) {
          const actions = executed.map(item => ({ utterance: item.utterance, result: item.result }))
          const fallbackText = executed.length > 0
            ? `已执行：${executed.map(item => `${item.utterance} → ${item.result}`).join('；')}（已达到本次 token 预算 ${tokenBudget}，后续步骤交给 DSH 继续）`
            : `已达到本次 token 预算 ${tokenBudget}，这个任务需要完整桌面领航继续处理。`
          try { onDelta?.(fallbackText, fallbackText) } catch { /* observer */ }
          return {
            ok: true,
            text: fallbackText,
            kind: executed.length > 0 ? 'action' : 'reply',
            action: actions[0] || null,
            actions,
            executed: describeExecuted(),
            screen: latestShot,
            ocr: latestOcrMeta,
            elapsedMs: now() - started,
            firstTokenMs: firstTokenMs ?? null,
            usage: usageTotals,
            model,
            provider,
            reasoningEffort: effortDefault,
            finish: 'stop',
            toolCalls: [],
            handoff: true,
            handoffReason: 'budget-exceeded',
            handoffRecommended: true,
            budgetExceeded: true,
            timings: { ...timings, totalMs: now() - started },
          }
        }
      }
      const fallbackText = executed.length > 0
        ? `已执行：${executed.map(item => `${item.utterance} → ${item.result}`).join('；')}（已达到快引擎轮次上限，后续步骤可由 DSH 继续）`
        : '这个任务需要完整桌面领航继续处理。'
      try { onDelta?.(fallbackText, fallbackText) } catch { /* observer */ }
      const actions = executed.map(item => ({ utterance: item.utterance, result: item.result }))
      return {
        ok: true,
        text: fallbackText,
        kind: executed.length > 0 ? 'action' : 'reply',
        action: actions[0] || null,
        actions,
        executed: describeExecuted(),
        screen: latestShot,
        ocr: latestOcrMeta,
        elapsedMs: now() - started,
        firstTokenMs: firstTokenMs ?? null,
        usage: sawUsage ? usageTotals : null,
        model,
        provider,
        reasoningEffort: effortDefault,
        finish: 'stop',
        toolCalls: [],
        handoff: true,
        handoffReason: executed.length > 0 ? 'rounds-exhausted' : 'dsh-agent',
        handoffRecommended: true,
        budgetExceeded: false,
        timings: { ...timings, totalMs: now() - started },
      }
    } finally {
      // observers are released with the call
    }
  }

  async function act(raw, options = {}) {
    const useStoredHistory = options.history === undefined
    const history = useStoredHistory ? conversation.slice() : options.history
    const result = await actCore(raw, { ...options, history })
    if (result?.ok && result.text && useStoredHistory && options.remember !== false) rememberTurn(raw, result.text)
    return result
  }

  return {
    provider,
    model,
    defaultReasoningEffort: effortDefault,
    available,
    visionAvailable,
    ocrAvailable,
    stream,
    streamWithScreen,
    prewarm,
    act,
    snapshot: () => ({
      ...last,
      stats: {
        ...stats,
        avgFirstTokenMs: stats.firstTokenSamples > 0 ? Math.round(stats.firstTokenSumMs / stats.firstTokenSamples) : null,
        capture: { ...captureStats },
      },
    }),
    telemetry: () => ({
      ...stats,
      avgFirstTokenMs: stats.firstTokenSamples > 0 ? Math.round(stats.firstTokenSumMs / stats.firstTokenSamples) : null,
      capture: { ...captureStats },
    }),
    history: () => conversation.slice(),
    historyLength: () => conversation.length,
    clearHistory: () => { conversation = [] },
  }
}
