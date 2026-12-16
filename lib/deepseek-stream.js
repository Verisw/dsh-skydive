/**
 * Plugin-owned DeepSeek streaming fast path. Calls DSH's public `ctx.llm`
 * service directly (provider adapter stays responsible for credentials and
 * transport), with low reasoning effort and a compact one-shot prompt so the
 * HUD gets token-by-token feedback without a full DSH Agent turn.
 */
export const DEEPSEEK_PROVIDER = 'deepseek-official'
export const DEEPSEEK_MODEL = 'deepseek-flash'
export const PILOT_SYSTEM_PROMPT = [
  '你是「鲸鱼娘快答」：简洁、可靠的中文助手。',
  '直接回答用户的问题或给出可执行的下一步；默认 1-3 句，必要时用短列表。',
  '如果附带屏幕截图，结合当前画面回答，清楚区分你看到的界面与推测。',
  '你不直接操作桌面；不要声称已经点击、输入或完成了桌面动作。',
  '不确定的信息明确说明不确定；危险或高风险建议先提醒用户确认。',
].join('\n')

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

  async function stream(raw, { signal, reasoningEffort, system = PILOT_SYSTEM_PROMPT, maxOutputTokens = maxTokens, onDelta, imageAttachment = null } = {}) {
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
    try {
      const iterator = service.stream({
        provider,
        model,
        reasoningEffort: effort,
        system,
        maxTokens: maxOutputTokens,
        temperature: 0.2,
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
      if (!text) {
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

  async function streamWithScreen(raw, options = {}) {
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
    const result = await stream(raw, { ...options, imageAttachment: ref })
    if (result?.ok) {
      result.screen = {
        width: shot.width ?? null,
        height: shot.height ?? null,
        bytes: shot.bytes ?? shot.buffer.length,
        capturedAt: shot.capturedAt ?? null,
      }
    }
    return result
  }

  return {
    provider,
    model,
    defaultReasoningEffort: effortDefault,
    available,
    visionAvailable,
    stream,
    streamWithScreen,
    snapshot: () => ({ ...last }),
  }
}
