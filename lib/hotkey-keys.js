/**
 * Canonical global-hotkey combinations shared by the host validator, the
 * Swift Carbon helper and the browser recorder. A combo is a "+" separated
 * list of modifiers in canonical order (Control, Option, Shift, Command)
 * followed by one key supported by the helper.
 */
export const DEFAULT_HOTKEYS = Object.freeze({
  continuous: 'Control+Option+Space',
  single: 'Control+Option+M',
  stop: 'Shift+Command+Period',
})

const MODIFIER_ORDER = ['Control', 'Option', 'Shift', 'Command']
const MODIFIER_ALIASES = {
  control: 'Control', ctrl: 'Control',
  option: 'Option', alt: 'Option', opt: 'Option',
  shift: 'Shift',
  command: 'Command', cmd: 'Command', meta: 'Command', super: 'Command',
}
const KEY_ALIASES = {
  space: 'Space', spacebar: 'Space', ' ': 'Space',
  period: 'Period', '.': 'Period',
  return: null, enter: null, esc: null, escape: null, tab: null,
}

function normalizeKey(raw) {
  if (typeof raw !== 'string') return null
  if (raw === ' ') return 'Space'
  const key = raw.trim()
  if (!key) return null
  const lower = key.toLowerCase()
  if (lower in KEY_ALIASES) return KEY_ALIASES[lower]
  if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase()
  if (/^f(?:[1-9]|1[0-2])$/i.test(key)) return key.toUpperCase()
  return null
}

export function normalizeHotkeyCombo(value) {
  if (typeof value !== 'string') throw new Error('快捷键格式需要是字符串')
  const parts = value.split('+').map(part => part.trim()).filter(Boolean)
  if (parts.length < 2) throw new Error('快捷键需要包含修饰键和一个按键')
  const key = normalizeKey(parts.pop())
  if (!key) throw new Error('按键只支持字母、数字、Space、Period 或 F1–F12')
  const modifiers = new Set()
  for (const raw of parts) {
    const modifier = MODIFIER_ALIASES[raw.toLowerCase()]
    if (!modifier) throw new Error(`不支持的修饰键：${raw}`)
    modifiers.add(modifier)
  }
  if (!modifiers.has('Control') && !modifiers.has('Option') && !modifiers.has('Command')) {
    throw new Error('至少包含 Control、Option 或 Command 之一')
  }
  return [...MODIFIER_ORDER.filter(modifier => modifiers.has(modifier)), key].join('+')
}

export function hotkeyFromKeyboardEvent(event) {
  if (!event) return null
  const key = normalizeKey(event.key)
  if (!key) return null
  const modifiers = []
  if (event.ctrlKey) modifiers.push('Control')
  if (event.altKey) modifiers.push('Option')
  if (event.shiftKey) modifiers.push('Shift')
  if (event.metaKey) modifiers.push('Command')
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return null
  try {
    return normalizeHotkeyCombo([...modifiers, key].join('+'))
  } catch {
    return null
  }
}

export function formatHotkeyCombo(value) {
  let normalized
  try { normalized = normalizeHotkeyCombo(value) } catch { return String(value || '未设置') }
  const parts = normalized.split('+')
  const key = parts.pop()
  const symbols = { Control: '⌃', Option: '⌥', Shift: '⇧', Command: '⌘', Period: '.' }
  return `${parts.map(modifier => symbols[modifier] || modifier).join('')}${symbols[key] || key}`
}
