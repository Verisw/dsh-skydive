import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createSkydiveStore, DEFAULT_SETTINGS, MAX_ANNOTATIONS, normalizeSettings, resolveDshHome,
} from '../lib/state.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-test-'))
}

test('settings defaults, bounds and persistence', () => {
  const dir = tempDir()
  const store = createSkydiveStore({ dataDir: dir, now: () => 1234, platform: 'darwin' })
  assert.deepEqual(store.snapshot().settings, DEFAULT_SETTINGS)
  assert.equal(store.snapshot().capabilities.screenCapture, true)
  assert.equal(store.snapshot().capabilities.platform, 'darwin')
  const next = store.updateSettings({
    mouseSpeed: 'slow', frameIntervalMs: 10, customInstructions: '  先问再做  ', voiceAutoSend: true, unknown: 'ignored',
  })
  assert.equal(next.mouseSpeed, 'slow')
  assert.equal(next.frameIntervalMs, 500)
  assert.equal(next.customInstructions, '先问再做')
  assert.equal(next.voiceAutoSend, true)
  assert.equal('unknown' in next, false)
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))
  assert.equal(saved.mouseSpeed, 'slow')
  const reloaded = createSkydiveStore({ dataDir: dir, platform: 'darwin' })
  assert.equal(reloaded.settings.customInstructions, '先问再做')
  assert.throws(() => store.updateSettings({ mouseSpeed: 'warp' }), /mouseSpeed/)
  assert.throws(() => store.updateSettings({ captureEnabled: 'yes' }), /captureEnabled/)
  assert.throws(() => store.updateSettings({ voiceLang: 'not a language!' }), /voiceLang/)
  const secured = store.updateSettings({ privacyMode: true, hotkeyContinuous: 'ctrl+alt+v', hotkeySingle: 'Control+Shift+F8' })
  assert.equal(secured.privacyMode, true)
  assert.equal(secured.captureEnabled, false, 'privacy mode forces screen capture off')
  assert.equal(secured.hotkeyContinuous, 'Control+Option+V')
  assert.equal(secured.hotkeySingle, 'Control+Shift+F8')
  assert.equal(secured.hotkeyStop, 'Shift+Command+Period')
  assert.equal(createSkydiveStore({ dataDir: dir, platform: 'darwin' }).settings.hotkeyContinuous, 'Control+Option+V')
  assert.throws(() => store.updateSettings({ hotkeySingle: 'Control+Option+V' }), /互不相同/)
  assert.throws(() => store.updateSettings({ hotkeyStop: 'Control+Option+V' }), /互不相同/)
  assert.equal(store.updateSettings({ hotkeyStop: 'cmd+alt+.' }).hotkeyStop, 'Option+Command+Period')
  assert.throws(() => store.updateSettings({ hotkeyContinuous: 'Control+Option+Enter' }), /按键/)
  assert.throws(() => store.updateSettings({ hotkeyContinuous: 'Shift+A' }), /至少包含/)
  assert.throws(() => store.updateSettings({ privacyMode: 'yes' }), /privacyMode/)
  assert.equal(resolveDshHome({ DSH_HOME: '/custom/dsh' }, '/home/x'), '/custom/dsh')
  assert.equal(resolveDshHome({}, '/home/x'), '/home/x/.dsh')
})

test('corrupt settings file falls back to defaults and can be repaired', () => {
  const dir = tempDir()
  fs.writeFileSync(path.join(dir, 'settings.json'), '{broken json')
  const store = createSkydiveStore({ dataDir: dir, platform: 'darwin' })
  assert.deepEqual(store.snapshot().settings, DEFAULT_SETTINGS)
  store.updateSettings({ voiceLang: 'en-US' })
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).voiceLang, 'en-US')
})

test('custom hotkey values survive reload and duplicate persisted hotkeys are repaired', () => {
  const dir = tempDir()
  const store = createSkydiveStore({ dataDir: dir, platform: 'darwin' })
  store.updateSettings({ hotkeyContinuous: 'Alt+Command+K', hotkeySingle: 'Control+Option+F6' })
  const reloaded = createSkydiveStore({ dataDir: dir, platform: 'darwin' })
  assert.equal(reloaded.settings.hotkeyContinuous, 'Option+Command+K')
  assert.equal(reloaded.settings.hotkeySingle, 'Control+Option+F6')
  assert.throws(() => normalizeSettings({ hotkeyContinuous: 'Control+Option+M', hotkeySingle: 'Control+Option+M' }, {}), /互不相同/)
  const repaired = normalizeSettings({}, { hotkeyContinuous: 'Control+Option+M', hotkeySingle: 'Control+Option+M', hotkeyStop: 'Control+Option+M' })
  assert.equal(new Set([repaired.hotkeyContinuous, repaired.hotkeySingle, repaired.hotkeyStop]).size, 3)
})

test('annotation normalization accepts normalized units and percentages', () => {
  const store = createSkydiveStore({ dataDir: tempDir(), now: () => 100, platform: 'darwin' })
  const circle = store.addAnnotation({ kind: 'circle', x: 0.25, y: 0.5, radius: 0.045, color: 'amber' })
  assert.equal(circle.id, 'sd-1')
  assert.deepEqual({ x: circle.x, y: circle.y, radius: circle.radius, color: circle.color }, { x: 0.25, y: 0.5, radius: 0.045, color: 'amber' })
  const arrow = store.addAnnotation({ kind: 'arrow', x: 10, y: 20, x2: 30.5, y2: 70, color: 'pink' })
  assert.deepEqual({ x: arrow.x, y: arrow.y, x2: arrow.x2, y2: arrow.y2 }, { x: 0.1, y: 0.2, x2: 0.305, y2: 0.7 })
  const note = store.addAnnotation({ kind: 'note', x: 0.5, y: 0.5, radius: 5, text: '  点这里  ', color: 'green' })
  assert.equal(note.text, '点这里')
  assert.equal(note.radius, 0.05)
  const dot = store.addAnnotation({ kind: 'dot', x: 100, y: 100 })
  assert.equal(dot.radius, 0.022)
  assert.equal(dot.x, 1)
  assert.throws(() => store.addAnnotation({ kind: 'circle', x: 101, y: 0.5 }), /x 必须/)
  assert.throws(() => store.addAnnotation({ kind: 'note', x: 0.5, y: 0.5 }), /非空 text/)
  assert.throws(() => store.addAnnotation({ kind: 'arrow', x: 0.5, y: 0.5, x2: 0.5, y2: 0.5 }), /不能重合/)
  assert.throws(() => store.addAnnotation({ kind: 'spiral', x: 0.5, y: 0.5 }), /kind/)
  assert.throws(() => store.addAnnotation({ kind: 'circle', x: 0.5, y: 0.5, color: 'red' }), /color/)
  assert.throws(() => store.addAnnotation({ kind: 'circle', x: 0.5, y: 0.5, radius: 0.9 }), /radius/)
})

test('annotation cap, selective clear, clone isolation and revision changes', () => {
  const store = createSkydiveStore({ dataDir: tempDir(), now: () => 1, platform: 'darwin' })
  for (let i = 0; i < MAX_ANNOTATIONS + 3; i += 1) {
    store.addAnnotation({ kind: 'dot', x: (i % 10) / 10, y: 0.5 })
  }
  let snap = store.snapshot()
  assert.equal(snap.annotations.length, MAX_ANNOTATIONS)
  assert.equal(snap.annotations[0].id, 'sd-4')
  const before = snap.revision
  snap.annotations[0].x = 0.999
  assert.notEqual(store.snapshot().annotations[0].x, 0.999)
  assert.equal(store.clearAnnotations('sd-4'), 1)
  assert.equal(store.snapshot().annotations.length, MAX_ANNOTATIONS - 1)
  assert.ok(store.snapshot().revision > before)
  assert.equal(store.clearAnnotations(), MAX_ANNOTATIONS - 1)
  assert.equal(store.clearAnnotations(), 0)
})

test('whale speech and transient reset', () => {
  let tick = 0
  const store = createSkydiveStore({ dataDir: tempDir(), now: () => ++tick, platform: 'darwin' })
  const w = store.say('  找到设置啦，正在点～  ', 'working')
  assert.equal(w.text, '找到设置啦，正在点～')
  assert.equal(w.mood, 'working')
  assert.equal(store.snapshot().whale.updatedAt, 1)
  const long = store.say('字'.repeat(300), 'done')
  assert.equal(long.text.length, 160)
  assert.throws(() => store.say('', 'done'), /不能为空/)
  assert.throws(() => store.say('hi', 'angry'), /mood/)
  store.noteCapture({ ok: false, error: 'capture-failed', message: 'no permission' })
  assert.equal(store.snapshot().capture.ok, false)
  store.addAnnotation({ kind: 'dot', x: 0.1, y: 0.1 })
  store.clearTransient()
  assert.equal(store.snapshot().annotations.length, 0)
  assert.equal(store.snapshot().whale.updatedAt, 0)
  const normalized = normalizeSettings({ frameIntervalMs: 99999, mouseSpeed: 'fast' }, { frameIntervalMs: 900 })
  assert.equal(normalized.frameIntervalMs, 5000)
})

test('command history records local text, marks cancelled steers, caps and persists', () => {
  const dir = tempDir()
  let clock = 100
  const store = createSkydiveStore({ dataDir: dir, now: () => ++clock, platform: 'darwin' })
  const first = store.recordCommand({ sessionId: 'session-a', text: '  把   设置打开  ', mode: 'queue' })
  assert.equal(first.id, 'cmd-1')
  assert.equal(first.text, '把 设置打开')
  assert.equal(first.mode, 'queue')
  assert.equal(first.status, 'sent')
  const second = store.recordCommand({ sessionId: 'session-a', text: '改成只读', mode: 'steer' })
  assert.equal(second.id, 'cmd-2')
  assert.equal(second.mode, 'steer')
  assert.equal(store.snapshot().historyCount, 2)
  assert.equal(store.recordCommand({ sessionId: 'session-b', text: '另一个会话', mode: 'queue' }).id, 'cmd-3')
  const cancelled = store.markCancelled('session-a')
  assert.equal(cancelled.id, 'cmd-2')
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(store.historySnapshot().commands[0].status, 'sent', 'only the newest sent command of that session is cancelled')
  assert.equal(store.historySnapshot().commands[2].status, 'sent')
  assert.equal(fs.statSync(path.join(dir, 'history.json')).mode & 0o777, 0o600)

  const reopened = createSkydiveStore({ dataDir: dir, platform: 'darwin' })
  assert.deepEqual(reopened.historySnapshot().commands.map(item => [item.id, item.text, item.mode, item.status]), [
    ['cmd-1', '把 设置打开', 'queue', 'sent'],
    ['cmd-2', '改成只读', 'steer', 'cancelled'],
    ['cmd-3', '另一个会话', 'queue', 'sent'],
  ])
  assert.equal(reopened.recordCommand({ sessionId: 'session-a', text: '继续', mode: 'queue' }).id, 'cmd-4', 'id sequence survives restart')

  for (let i = 0; i < 50; i += 1) store.recordCommand({ sessionId: 's', text: `第 ${i} 条`, mode: 'queue' })
  assert.equal(store.historySnapshot().commands.length, 40)
  assert.equal(store.historySnapshot().commands.at(-1).text, '第 49 条')
  assert.equal(store.clearHistory(), 40)
  assert.equal(store.historySnapshot().commands.length, 0)
  assert.equal(store.recordCommand({ sessionId: 's', text: '   ', mode: 'queue' }), null)
})
