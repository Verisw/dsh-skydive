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

  async function stream(raw, { signal, reasoningEffort, system = PILOT_SYSTEM_PROMPT, maxOutputTokens = maxTokens, onDelta } = {}) {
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
        messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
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

  return {
    provider,
    model,
    defaultReasoningEffort: effortDefault,
    available,
    stream,
    snapshot: () => ({ ...last }),
  }
}
