/**
 * Shared voice helpers for the HUD. Kept free of DOM APIs so the WAV format,
 * language selection and user-facing speech errors are covered by node:test.
 */

export const VOICE_SAMPLE_RATE = 16000
export const VOICE_MAX_BYTES_DEFAULT = 4 * 1024 * 1024
export const VOICE_MAX_SECONDS_DEFAULT = 120

const LANGUAGE_HINT = {
  'zh-CN': 'zh',
  'zh-TW': 'zh',
  'en-US': 'en',
  'en-GB': 'en',
  'ja-JP': 'ja',
}

/**
 * Encode mono float samples as a canonical 16 kHz, 16-bit PCM WAV accepted by
 * DSH's speech controller. Samples are clamped to [-1, 1].
 */
export function encodeWave(samples, sampleRate = VOICE_SAMPLE_RATE) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at, value) => {
    for (let i = 0; i < value.length; i += 1) bytes[at + i] = value.charCodeAt(i)
  }
  text(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, Number(samples[i]) || 0))
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/** Canonical base64 without overflowing the argument stack on long recordings. */
export function bytesToBase64(bytes) {
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * Pick the provider's accepted hint for the HUD's language setting. Cloud
 * DeepSeek only lists `auto`; local SenseVoice lists zh/en/yue/ja/ko.
 */
export function voiceLanguageHint(configured, supported) {
  if (!Array.isArray(supported) || supported.length === 0) return 'auto'
  const wanted = LANGUAGE_HINT[configured] || configured
  if (supported.includes(wanted)) return wanted
  if (supported.includes(configured)) return configured
  return 'auto'
}

/**
 * Decide whether DSH's selected speech provider can record now, and normalize
 * the catalog limits. Returns a Chinese message for every blocking phase.
 */
export function inspectVoiceCatalog(catalog) {
  if (!catalog || !Array.isArray(catalog.providers) || !catalog.selection) {
    return { ok: false, message: 'DSH 语音输入服务没有返回可用识别器，请打开官方「语音输入」查看～' }
  }
  const provider = catalog.providers.find(item => item.id === catalog.selection.providerId)
  if (!provider) {
    return { ok: false, message: 'DSH 语音输入还没选好识别器，请先点主输入框旁的官方麦克风完成设置～' }
  }
  const phase = provider.preparation?.phase || 'ready'
  if (phase === 'ready' || phase === 'standby') {
    const seconds = Number(catalog.maxDurationSeconds)
    const bytes = Number(catalog.maxAudioBytes)
    return {
      ok: true,
      provider,
      selection: { ...catalog.selection },
      maxDurationSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : VOICE_MAX_SECONDS_DEFAULT,
      maxAudioBytes: Number.isFinite(bytes) && bytes > 0 ? bytes : VOICE_MAX_BYTES_DEFAULT,
    }
  }
  if (phase === 'unavailable') {
    return { ok: false, message: 'DSH 语音识别还没登录，请先点主输入框旁的官方麦克风完成 DeepSeek 账号登录或准备本地模型～' }
  }
  if (phase === 'unprepared' || phase === 'cancelled') {
    return { ok: false, message: 'DSH 语音识别还没准备好，请在官方「语音输入」里登录 DeepSeek 云端识别或下载本地模型～' }
  }
  if (phase === 'failed') {
    return { ok: false, message: `DSH 语音服务准备失败：${provider.preparation?.message || '未知错误'}。请打开官方「语音输入」查看～` }
  }
  if (phase === 'downloading') {
    return { ok: false, message: 'DSH 语音模型正在下载，等官方「语音输入」准备完成后再点麦克风～' }
  }
  return { ok: false, message: 'DSH 语音识别正在准备中，稍等一下再点麦克风～' }
}

/**
 * Turn generated Remote errors and transport failures into a short Chinese
 * explanation. Known speech failure codes map to actionable messages.
 */
export function describeVoiceError(error) {
  const details = error && typeof error === 'object' ? (error.details || {}) : {}
  const code = details.code || error?.code || ''
  const raw = String(details.reason || error?.message || error || '未知错误').replace(/^speech\/[^:]+:\s*/, '').trim()
  const shown = raw.length > 100 ? `${raw.slice(0, 100)}…` : raw
  switch (code) {
    case 'sign-in-required':
      return '需要 DeepSeek 登录，请先用主输入框旁的官方麦克风完成登录～'
    case 'api-key-invalid':
      return 'DeepSeek API Key 被拒绝了，请到模型设置检查～'
    case 'quota-exceeded':
      return 'DeepSeek 语音额度或余额不足，可在官方「语音输入」里改用本地模型～'
    case 'rate-limited':
      return '语音服务有点忙，稍等几秒再点麦克风～'
    case 'timeout':
    case 'service-unavailable':
      return '语音服务暂时没响应，等会儿再试～'
    case 'invalid-audio':
      return '这段录音没被识别服务接受，船长再说一次～'
    case 'speech/unavailable':
      return 'DSH 官方语音输入还没启用，请到「插件」里打开「语音输入」～'
    case 'permission':
      return '麦克风权限还没允许，点系统弹窗里的“允许”再叫我～'
    case 'deviceMissing':
      return '没找到可用的麦克风，船长检查一下输入设备～'
    case 'empty':
      return '没有录到声音，船长再试一次～'
    case 'aborted':
      return '已经取消录音～'
    default:
      return shown || '语音识别出错了，请稍后再试～'
  }
}
