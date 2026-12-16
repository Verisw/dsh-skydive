/**
 * Local "instant" fast path for a small, explicit allowlist of desktop
 * commands. Matching is intentionally strict (whole utterance, safe args
 * arrays, no shell). Anything ambiguous or unsupported falls through to the
 * normal DSH Agent + Computer Use pipeline untouched.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'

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
  ['音乐', 'Music'],
  ['music', 'Music'],
  ['播客', 'Podcasts'],
  ['podcasts', 'Podcasts'],
  ['地图', 'Maps'],
  ['maps', 'Maps'],
  ['照片', 'Photos'],
  ['photos', 'Photos'],
  ['预览', 'Preview'],
  ['preview', 'Preview'],
  ['文本编辑', 'TextEdit'],
  ['textedit', 'TextEdit'],
  ['信息', 'Messages'],
  ['messages', 'Messages'],
  ['facetime', 'FaceTime'],
])

const SITE_ALIASES = new Map([
  ['b站', 'https://www.bilibili.com/'],
  ['哔哩哔哩', 'https://www.bilibili.com/'],
  ['bilibili', 'https://www.bilibili.com/'],
  ['github', 'https://github.com/'],
  ['youtube', 'https://www.youtube.com/'],
  ['油管', 'https://www.youtube.com/'],
  ['知乎', 'https://www.zhihu.com/'],
  ['微博', 'https://weibo.com/'],
  ['百度', 'https://www.baidu.com/'],
  ['谷歌', 'https://www.google.com/'],
  ['google', 'https://www.google.com/'],
  ['淘宝', 'https://www.taobao.com/'],
  ['京东', 'https://www.jd.com/'],
  ['gmail', 'https://mail.google.com/'],
  ['推特', 'https://x.com/'],
  ['twitter', 'https://x.com/'],
  ['辅助功能设置', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'],
  ['辅助功能权限', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'],
  ['辅助功能', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'],
  ['隐私与安全性设置', 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension'],
  ['隐私与安全性', 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension'],
  ['隐私设置', 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension'],
])

const FOLDER_ALIASES = new Map([
  ['下载文件夹', ['下载文件夹', path.join(os.homedir(), 'Downloads')]],
  ['下载目录', ['下载目录', path.join(os.homedir(), 'Downloads')]],
  ['下载', ['下载文件夹', path.join(os.homedir(), 'Downloads')]],
  ['桌面', ['桌面', path.join(os.homedir(), 'Desktop')]],
  ['文稿', ['文稿', path.join(os.homedir(), 'Documents')]],
  ['文档', ['文稿', path.join(os.homedir(), 'Documents')]],
  ['应用程序文件夹', ['应用程序', '/Applications']],
  ['应用程序', ['应用程序', '/Applications']],
  ['主目录', ['主目录', os.homedir()]],
])

const KEY_ACTIONS = new Map([
  ['复制', { key: 'c', mods: ['command'], message: '已复制～' }],
  ['拷贝', { key: 'c', mods: ['command'], message: '已复制～' }],
  ['粘贴', { key: 'v', mods: ['command'], message: '已粘贴～' }],
  ['剪切', { key: 'x', mods: ['command'], message: '已剪切～' }],
  ['撤销', { key: 'z', mods: ['command'], message: '已撤销～' }],
  ['重做', { key: 'z', mods: ['command', 'shift'], message: '已重做～' }],
  ['全选', { key: 'a', mods: ['command'], message: '已全选～' }],
  ['保存', { key: 's', mods: ['command'], message: '已发送保存快捷键～' }],
  ['回车', { keyCode: 36, message: '已按下回车～' }],
  ['按回车', { keyCode: 36, message: '已按下回车～' }],
  ['确认', { keyCode: 36, message: '已按下回车～' }],
  ['删除', { keyCode: 51, message: '已按下删除键～' }],
  ['退格', { keyCode: 51, message: '已按下删除键～' }],
  ['最小化窗口', { key: 'm', mods: ['command'], message: '已最小化窗口～' }],
  ['关闭窗口', { key: 'w', mods: ['command'], message: '已发送关闭窗口快捷键～' }],
])

function cleanUtterance(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。.!！?？]+$/u, '')
    .trim()
}

function searchAction(provider, query) {
  const q = cleanUtterance(query)
  if (!q || q.length > 100) return null
  const encoded = encodeURIComponent(q)
  const base = provider === 'baidu'
    ? 'https://www.baidu.com/s?wd='
    : provider === 'google'
      ? 'https://www.google.com/search?q='
      : 'https://www.bing.com/search?q='
  return { kind: 'open-url', url: base + encoded, message: `已帮船长搜索「${q}」～` }
}

/** Parse one user utterance into a safe quick action, or null. */
export function parseQuickAction(raw) {
  const text = cleanUtterance(raw)
  if (!text || text.length > 80) return null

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

  if (/^(?:现在)?几点(?:了)?$|^现在什么时间$|^现在时间$/.test(text)) {
    return { kind: 'local-time', field: 'time' }
  }
  if (/^今天几号$|^今天日期$|^今天是什么日期$|^今天的日期$/.test(text)) {
    return { kind: 'local-time', field: 'date' }
  }
  if (/^今天星期几$|^今天周几$|^星期几$/.test(text)) {
    return { kind: 'local-time', field: 'weekday' }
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

  const keyAction = KEY_ACTIONS.get(text)
  if (keyAction) return { kind: 'key-action', action: text, ...keyAction }
  match = /^(?:音量(?:调高|加)\s*(\d{1,2})?|大点声|大声点)$/.exec(text)
  if (match) {
    const delta = match[1] === undefined ? 10 : Number(match[1])
    if (Number.isInteger(delta) && delta >= 1 && delta <= 50) return { kind: 'volume-step', delta, message: '正在调高音量…' }
    return null
  }
  match = /^(?:音量(?:调低|减)\s*(\d{1,2})?|小点声|小声点)$/.exec(text)
  if (match) {
    const delta = match[1] === undefined ? 10 : Number(match[1])
    if (Number.isInteger(delta) && delta >= 1 && delta <= 50) return { kind: 'volume-step', delta: -delta, message: '正在调低音量…' }
    return null
  }

  match = /^(?:帮我|请)?(?:百度一下|百度搜一下)\s*(.+)$/.exec(text)
  if (match) return searchAction('baidu', match[1])
  match = /^(?:帮我|请)?(?:谷歌一下|谷歌搜一下|google一下|google)\s*(.+)$/i.exec(text)
  if (match) return searchAction('google', match[1])
  match = /^(?:帮我|请)?(?:搜索|搜一下|查一下|查搜)\s*(.+)$/.exec(text)
  if (match) return searchAction('bing', match[1])

  match = /^(?:帮我|请)?(?:打开|启动|开一下|运行)\s*(.+)$/.exec(text)
  if (match) {
    const name = match[1].trim()
    if (!name || name.length > 40 || /[，,。；;：:!?！？/\\"'$`\n]/.test(name)) return null
    const lower = name.toLowerCase()
    const site = SITE_ALIASES.get(lower)
    if (site) return { kind: 'open-url', url: site, message: `秒开 ${name} 啦～` }
    const folder = FOLDER_ALIASES.get(name)
    if (folder) return { kind: 'open-path', target: folder[1], pathLabel: folder[0], message: `秒开 ${folder[0]} 啦～` }
    const target = APP_ALIASES.get(lower)
      || (/^[A-Za-z][A-Za-z0-9 ._-]{1,31}$/.test(name) ? name : null)
    if (!target) return null
    return { kind: 'open-app', target, message: `秒开 ${name} 啦～` }
  }

  return null
}

function formatLocalTime(field, now) {
  const date = new Date(now())
  if (!Number.isFinite(date.getTime())) return null
  const pad = value => String(value).padStart(2, '0')
  if (field === 'time') {
    return `现在是 ${pad(date.getHours())}:${pad(date.getMinutes())}～`
  }
  if (field === 'date') {
    return `今天是 ${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日～`
  }
  if (field === 'weekday') {
    return `今天是${['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][date.getDay()]}～`
  }
  return null
}

/**
 * Execute a parsed action with argument arrays (never a shell). Returns null
 * when nothing should be reported as handled. Failure is { ok: false } so the
 * host can fall through to the model-driven Computer Use pipeline.
 */
export async function runQuickAction(action, { execImpl = execFileAsync, now = Date.now } = {}) {
  if (!action || typeof action.kind !== 'string') return null
  const options = { timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true }
  try {
    if (action.kind === 'open-app') {
      await execImpl('/usr/bin/open', ['-a', action.target], options)
    } else if (action.kind === 'open-url') {
      await execImpl('/usr/bin/open', [action.url], options)
    } else if (action.kind === 'open-path') {
      if (!FOLDER_ALIASES.size) return null
      const allowed = [...FOLDER_ALIASES.values()].some(([, target]) => target === action.target)
      if (!allowed) return null
      await execImpl('/usr/bin/open', [action.target], options)
    } else if (action.kind === 'set-muted') {
      const value = action.muted === true ? 'true' : 'false'
      await execImpl('/usr/bin/osascript', ['-e', `set volume output muted ${value}`], options)
    } else if (action.kind === 'set-volume') {
      if (!Number.isInteger(action.volume) || action.volume < 0 || action.volume > 100) return null
      await execImpl('/usr/bin/osascript', ['-e', `set volume output volume ${action.volume}`], options)
    } else if (action.kind === 'volume-step') {
      if (!Number.isInteger(action.delta) || action.delta === 0 || Math.abs(action.delta) > 50) return null
      const queried = await execImpl('/usr/bin/osascript', ['-e', 'get volume settings'], options)
      const match = /output volume:\s*(\d{1,3})/.exec(String(queried?.stdout ?? queried ?? ''))
      if (!match) return { ok: false, kind: action.kind, message: '无法读取当前音量' }
      const next = Math.max(0, Math.min(100, Number(match[1]) + action.delta))
      await execImpl('/usr/bin/osascript', ['-e', `set volume output volume ${next}`], options)
      return { ok: true, kind: action.kind, message: `音量已调到 ${next}%～` }
    } else if (action.kind === 'key-action') {
      const allowedMods = new Set(['command', 'shift'])
      let script
      if (Number.isInteger(action.keyCode) && [36, 51].includes(action.keyCode)) {
        script = `tell application "System Events" to key code ${action.keyCode}`
      } else if (typeof action.key === 'string' && /^[a-z]$/.test(action.key)
        && Array.isArray(action.mods) && action.mods.length > 0 && action.mods.every(mod => allowedMods.has(mod))) {
        const mods = action.mods.map(mod => `${mod} down`).join(', ')
        script = `tell application "System Events" to keystroke "${action.key}" using {${mods}}`
      } else {
        return null
      }
      await execImpl('/usr/bin/osascript', ['-e', script], options)
      return { ok: true, kind: action.kind, message: action.message || '按键已发送～' }
    } else if (action.kind === 'local-time') {
      const message = formatLocalTime(action.field, now)
      if (!message) return null
      return { ok: true, kind: action.kind, message }
    } else {
      return null
    }
    return { ok: true, kind: action.kind, message: action.message }
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim().slice(0, 200)
    return { ok: false, kind: action.kind, message: detail }
  }
}
