/**
 * Local "instant" fast path for a small, explicit allowlist of desktop
 * commands. Matching is intentionally strict (whole utterance, safe args
 * arrays, no shell). Anything ambiguous or unsupported falls through to the
 * normal DSH Agent + Computer Use pipeline untouched.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const APP_ALIASES = new Map([
  ['计算器', 'Calculator'],
  ['calculator', 'Calculator'],
  ['系统设置', 'System Settings'],
  ['系统偏好设置', 'System Settings'],
  ['safari', 'Safari'],
  ['safari 浏览器', 'Safari'],
  ['访达', 'Finder'],
  ['finder', 'Finder'],
  ['终端', 'Terminal'],
  ['terminal', 'Terminal'],
  ['备忘录', 'Notes'],
  ['notes', 'Notes'],
  ['提醒事项', 'Reminders'],
  ['reminders', 'Reminders'],
  ['日历', 'Calendar'],
  ['calendar', 'Calendar'],
  ['邮件', 'Mail'],
  ['mail', 'Mail'],
  ['微信', 'WeChat'],
  ['wechat', 'WeChat'],
  ['活动监视器', 'Activity Monitor'],
  ['activity monitor', 'Activity Monitor'],
])

function cleanUtterance(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。.!！?？]+$/u, '')
    .trim()
}

/** Parse one user utterance into a safe quick action, or null. */
export function parseQuickAction(raw) {
  const text = cleanUtterance(raw)
  if (!text || text.length > 60) return null

  let match = /^(?:打开|访问|进入)\s*(https?:\/\/[^\s]+)$/i.exec(text)
  if (match) {
    try {
      const url = new URL(match[1])
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return { kind: 'open-url', url: url.href, message: '已帮船长打开网址～' }
      }
    } catch { /* fall through */ }
    return null
  }

  if (/^(?:静音|关闭声音|把声音关掉|设置静音)$/.test(text)) {
    return { kind: 'set-muted', muted: true, message: '已静音～' }
  }
  if (/^(?:取消静音|关闭静音|恢复声音|打开声音)$/.test(text)) {
    return { kind: 'set-muted', muted: false, message: '已取消静音～' }
  }

  match = /^(?:把)?音量(?:调到|调至|设为|设置为|设置成)?\s*(\d{1,3})\s*%?$/.exec(text)
  if (match) {
    const volume = Number(match[1])
    if (Number.isInteger(volume) && volume >= 0 && volume <= 100) {
      return { kind: 'set-volume', volume, message: `音量已调到 ${volume}%～` }
    }
    return null
  }

  match = /^(?:帮我|请)?(?:打开|启动|开一下|运行)\s*(?:应用|程序|软件)?\s*([^\s，,：:]+(?:\s+[^\s，,：:]+)?)$/.exec(text)
  if (match) {
    const name = match[1].trim()
    if (!name || name.length > 32 || !/^[\p{L}\p{N} ._-]+$/u.test(name)) return null
    const target = APP_ALIASES.get(name.toLowerCase())
      || (/^[A-Za-z][A-Za-z0-9 ._-]{1,31}$/.test(name) ? name : null)
    if (!target) return null
    return { kind: 'open-app', target, message: `秒开 ${name} 啦～` }
  }

  return null
}

/**
 * Execute a parsed action with argument arrays (never a shell). Returns null
 * when nothing should be reported as handled. Failure is { ok: false } so the
 * host can fall through to the model-driven Computer Use pipeline.
 */
export async function runQuickAction(action, { execImpl = execFileAsync } = {}) {
  if (!action || typeof action.kind !== 'string') return null
  const options = { timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true }
  try {
    if (action.kind === 'open-app') {
      await execImpl('/usr/bin/open', ['-a', action.target], options)
    } else if (action.kind === 'open-url') {
      await execImpl('/usr/bin/open', [action.url], options)
    } else if (action.kind === 'set-muted') {
      const value = action.muted === true ? 'true' : 'false'
      await execImpl('/usr/bin/osascript', ['-e', `set volume output muted ${value}`], options)
    } else if (action.kind === 'set-volume') {
      if (!Number.isInteger(action.volume) || action.volume < 0 || action.volume > 100) return null
      await execImpl('/usr/bin/osascript', ['-e', `set volume output volume ${action.volume}`], options)
    } else {
      return null
    }
    return { ok: true, kind: action.kind, message: action.message }
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim().slice(0, 200)
    return { ok: false, kind: action.kind, message: detail }
  }
}
