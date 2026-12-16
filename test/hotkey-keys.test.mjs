import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_HOTKEYS, formatHotkeyCombo, hotkeyFromKeyboardEvent, normalizeHotkeyCombo } from '../lib/hotkey-keys.js'

test('hotkey combo normalization accepts canonical and common alias input', () => {
  assert.equal(normalizeHotkeyCombo('ctrl+alt+a'), 'Control+Option+A')
  assert.equal(normalizeHotkeyCombo('Alt + Meta + F8'), 'Option+Command+F8')
  assert.equal(normalizeHotkeyCombo('shift+control+space'), 'Control+Shift+Space')
  assert.equal(normalizeHotkeyCombo(DEFAULT_HOTKEYS.continuous), 'Control+Option+Space')
  assert.equal(DEFAULT_HOTKEYS.stop, 'Shift+Command+Period')
  assert.equal(normalizeHotkeyCombo('cmd+shift+.'), 'Shift+Command+Period')
  assert.equal(normalizeHotkeyCombo('Command+Shift+Period'), 'Shift+Command+Period')
  assert.equal(formatHotkeyCombo('Control+Option+Space'), '⌃⌥Space')
  assert.equal(formatHotkeyCombo('Option+Command+F8'), '⌥⌘F8')
  assert.equal(formatHotkeyCombo('Command+Shift+Period'), '⇧⌘.')
})

test('hotkey combo normalization rejects unsafe or unsupported combinations', () => {
  assert.throws(() => normalizeHotkeyCombo('A'), /修饰键/)
  assert.throws(() => normalizeHotkeyCombo('Shift+A'), /至少包含/)
  assert.throws(() => normalizeHotkeyCombo('Control+Option+Enter'), /按键/)
  assert.throws(() => normalizeHotkeyCombo('Control+Hyper+V'), /不支持的修饰键/)
  assert.throws(() => normalizeHotkeyCombo('Control+Option+'), /按键/)
  assert.throws(() => normalizeHotkeyCombo(42), /字符串/)
})

test('keyboard events map to canonical combos and ignore bare/modifier keys', () => {
  assert.equal(hotkeyFromKeyboardEvent({ key: 'v', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }), 'Control+Option+V')
  assert.equal(hotkeyFromKeyboardEvent({ key: 'F9', ctrlKey: false, altKey: false, shiftKey: true, metaKey: true }), 'Shift+Command+F9')
  assert.equal(hotkeyFromKeyboardEvent({ key: ' ', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }), 'Control+Option+Space')
  assert.equal(hotkeyFromKeyboardEvent({ key: '.', ctrlKey: false, altKey: false, shiftKey: true, metaKey: true }), 'Shift+Command+Period')
  assert.equal(hotkeyFromKeyboardEvent({ key: 'Control', ctrlKey: true }), null)
  assert.equal(hotkeyFromKeyboardEvent({ key: 'v', ctrlKey: false, altKey: false, metaKey: false }), null)
  assert.equal(hotkeyFromKeyboardEvent({ key: 'v', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }), null)
  assert.equal(hotkeyFromKeyboardEvent({ key: 'Enter', ctrlKey: true, altKey: true }), null)
})
