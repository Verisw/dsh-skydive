/**
 * Plugin-owned DeepSeek streaming fast path. Calls DSH's public `ctx.llm`
 * service directly (provider adapter stays responsible for credentials and
 * transport), with low reasoning effort and a compact one-shot prompt so the
 * HUD gets token-by-token feedback without a full DSH Agent turn.
 */
import { parseQuickAction, runQuickAction } from './quick-actions.js'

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
  '你是「鲸鱼娘实时领航」：结合用户请求与当前屏幕，判断能否用一个本机快捷动作直接完成。',
  '只有下列本机动作可以用工具 skydive_local_action 执行：打开/启动 App 或网站、打开 http(s) 网址、搜索 xxx、百度一下 xxx、谷歌一下 xxx、打开下载文件夹/桌面/文稿/应用程序/主目录、静音/取消静音、音量 0-100 或调高/调低、现在几点/今天几号/今天星期几、复制/粘贴/剪切/撤销/重做/全选/保存/回车/删除/最小化窗口/关闭窗口。',
  '若用户请求能由以上动作完成，只调用工具并在 utterances 中按顺序给出 1-4 个最接近的严格短语（单个动作也放进数组）；不要输出解释性文字。',
  '若请求需要坐标点击、拖拽、应用内多步导航、输入文字或其他复杂桌面操作，不要调用工具，只回复一句「这个动作需要完整桌面领航，请用发送按钮交给 DSH 桌面执行。」',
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

const EFFORTS = new Set(['off', 'low', 'high', 'max'])

function cleanText(value, max) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, max)
}

export function createDeepSeekStreamService({
  llm = null,
  getLlm = null,
  capture = null,
  getAttachments = null,
  provider = DEEPSEEK_PROVIDER,
  model = DEEPSEEK_MODEL,
  defaultReasoningEffort = 'low',
  maxTokens = 512,
  logger = null,
  now = () => Date.now(),
} = {}) {
  const effortDefault = EFFORTS.has(defaultReasoningEffort) ? defaultReasoningEffort : 'low'
  let last = { ok: null, elapsedMs: null, firstTokenMs: null, model, provider, reasoningEffort: effortDefault, at: null }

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

  async function stream(raw, { signal, reasoningEffort, system = PILOT_SYSTEM_PROMPT, maxOutputTokens = maxTokens, onDelta, imageAttachment = null, tools = undefined } = {}) {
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
            ? [{ type: 'text', text: input }, { type: 'image', attachment: imageAttachment }]
            : [{ type: 'text', text: input }],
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
    return {
      ok: true,
      ref,
      shot: {
        width: shot.width ?? null,
        height: shot.height ?? null,
        bytes: shot.bytes ?? shot.buffer.length,
        capturedAt: shot.capturedAt ?? null,
      },
    }
  }

  async function streamWithScreen(raw, options = {}) {
    const captured = await captureForVision()
    if (!captured.ok) return captured
    const result = await stream(raw, { ...options, imageAttachment: captured.ref })
    if (result?.ok) {
      result.screen = captured.shot
    }
    return result
  }

  async function act(raw, {
    signal,
    withScreen = true,
    onDelta,
    onEvent,
    quickParser = parseQuickAction,
    quickRunner = runQuickAction,
  } = {}) {
    const input = cleanText(raw, 4000)
    if (!input) return { ok: false, code: 'empty-input', message: '内容为空。' }
    if (!available()) return { ok: false, code: 'llm-unavailable', message: '当前 DSH 未提供可用的 LLM 流式服务。' }
    const started = now()
    let firstShot = null
    let firstRef = null
    if (withScreen) {
      const captured = await captureForVision()
      if (captured.ok) {
        firstShot = captured.shot
        firstRef = captured.ref
      }
    }
    const first = await stream(input, {
      signal,
      system: PILOT_ACTION_SYSTEM_PROMPT,
      tools: [LOCAL_ACTION_TOOL],
      imageAttachment: firstRef,
      maxOutputTokens: 256,
    })
    if (!first.ok) return first
    const call = Array.isArray(first.toolCalls) && first.toolCalls.length > 0 ? first.toolCalls[0] : null
    if (!call) {
      if (first.text && typeof onDelta === 'function') {
        try { onDelta(first.text, first.text) } catch { /* observer */ }
      }
      return { ...first, kind: 'reply', screen: firstShot, elapsedMs: now() - started }
    }
    if (call.name !== LOCAL_ACTION_TOOL.name) {
      return { ok: false, code: 'unsupported-tool', message: `模型请求了未开放的工具：${call.name}` }
    }
    let args
    try {
      args = JSON.parse(call.arguments || '{}')
    } catch {
      return { ok: false, code: 'invalid-action-arguments', message: '模型返回的动作参数不是合法 JSON。' }
    }
    const rawList = Array.isArray(args?.utterances)
      ? args.utterances
      : typeof args?.utterance === 'string' ? [args.utterance] : []
    const utterances = rawList.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
    if (utterances.length === 0) return { ok: false, code: 'invalid-action-arguments', message: '模型没有给出可执行短语。' }
    if (utterances.length > 4) return { ok: false, code: 'too-many-actions', message: '一次最多执行 4 个本机快捷动作。' }
    const plan = []
    for (const utterance of utterances) {
      const parsedAction = quickParser(utterance)
      if (!parsedAction) {
        return {
          ok: false,
          code: 'unsupported-action',
          message: `这个请求不在本机秒办范围（${utterance.slice(0, 40)}），请用普通发送交给 DSH 桌面领航。`,
          utterance,
        }
      }
      plan.push({ utterance, parsedAction })
    }
    const results = []
    for (let index = 0; index < plan.length; index += 1) {
      const { utterance, parsedAction } = plan[index]
      try { onEvent?.({ type: 'action', index: index + 1, total: plan.length, utterance }) } catch { /* observer */ }
      const outcome = await quickRunner(parsedAction)
      if (!outcome?.ok) {
        return {
          ok: false,
          code: 'action-failed',
          message: outcome?.message || `本机动作执行失败：${utterance}`,
          utterance,
          executed: results,
        }
      }
      results.push({ utterance, result: outcome.message })
    }
    let secondShot = null
    let secondRef = null
    if (withScreen) {
      const secondCapture = await captureForVision()
      if (secondCapture.ok) {
        secondShot = secondCapture.shot
        secondRef = secondCapture.ref
      }
    }
    const reportInput = `用户请求：${input}\n已执行本机动作：\n${results.map(item => `- ${item.utterance} → ${item.result}`).join('\n')}\n请用 1-2 句汇报刚才的结果或下一步。`
    const second = await stream(reportInput, {
      signal,
      system: PILOT_REPORT_SYSTEM_PROMPT,
      imageAttachment: secondRef,
      onDelta,
      maxOutputTokens: 256,
    })
    if (!second.ok) {
      const fallbackText = `已执行：${results.map(item => `${item.utterance} → ${item.result}`).join('；')}`
      if (typeof onDelta === 'function') {
        try { onDelta(fallbackText, fallbackText) } catch { /* observer */ }
      }
      return {
        ok: true,
        text: fallbackText,
        kind: 'action',
        action: results[0],
        actions: results,
        screen: secondShot || firstShot,
        elapsedMs: now() - started,
        firstTokenMs: null,
        usage: null,
        model,
        provider,
        reasoningEffort: effortDefault,
        finish: 'stop',
        toolCalls: [],
      }
    }
    return {
      ...second,
      kind: 'action',
      action: results[0],
      actions: results,
      screen: secondShot || firstShot,
      elapsedMs: now() - started,
    }
  }

  return {
    provider,
    model,
    defaultReasoningEffort: effortDefault,
    available,
    visionAvailable,
    stream,
    streamWithScreen,
    act,
    snapshot: () => ({ ...last }),
  }
}
