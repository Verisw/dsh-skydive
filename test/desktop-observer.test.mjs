import test from 'node:test'
import assert from 'node:assert/strict'
import { createDesktopObserver } from '../lib/desktop-observer.js'

test('desktop observer returns front state, E# AX controls and O# OCR lines with pixel boxes', async () => {
  let ticks = 0
  const observer = createDesktopObserver({
    now: () => [1000, 1012, 1012, 1012][Math.min(ticks++, 3)],
    capture: { capture: async () => ({ buffer: Buffer.from([1, 2, 3]) }) },
    recognizeImage: async buffer => ({ ok: true, width: 1920, height: 1080, count: 2, lines: [
      { text: '  《你看我像啥》 ', pixelX: 120, pixelY: 300, pixelWidth: 200, pixelHeight: 24 },
      { text: '657.2万', pixelX: 130, pixelY: 350, pixelWidth: 80, pixelHeight: 18 },
      { text: '雨爱，但是冻雨', pixelX: 700, pixelY: 300, pixelWidth: 210, pixelHeight: 24 },
    ], bufferLength: buffer.length }),
    getFrontmostState: async () => ({ ok: true, appName: 'Google Chrome', bundleId: 'com.google.Chrome', windowTitle: '哔哩哔哩排行榜', focusedRole: 'AXGroup', focusedTitle: '', window: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getAccessibilityTree: async () => ({ ok: true, count: 3, truncated: false, elements: [
      { role: 'AXWindow', title: '哔哩哔哩排行榜', x: 0, y: 0, width: 1920, height: 1080 },
      { role: 'AXButton', title: '播放', description: '', identifier: 'play', x: 10, y: 20, width: 80, height: 30, enabled: true },
      { role: 'AXGroup' },
    ] }),
  })
  const snap = await observer({ includeOcr: true, includeAx: true, maxOcrLines: 3 })
  assert.equal(snap.ok, true)
  assert.match(snap.observationId, /^obs-1000$/)
  assert.equal(snap.front.appName, 'Google Chrome')
  assert.equal(snap.front.windowTitle, '哔哩哔哩排行榜')
  assert.equal(snap.ax.ok, true)
  assert.equal(snap.ax.items.length, 2)
  assert.deepEqual(snap.ax.items[0], { id: 'E1', role: 'AXWindow', title: '哔哩哔哩排行榜', description: '', identifier: '', x: 0, y: 0, width: 1920, height: 1080, enabled: true })
  assert.equal(snap.ax.items[1].id, 'E2')
  assert.equal(snap.ax.items[1].title, '播放')
  assert.equal(snap.ocr.items.length, 3)
  assert.deepEqual(snap.ocr.items[0], { id: 'O1', text: '《你看我像啥》', x: 120, y: 300, width: 200, height: 24 })
  assert.equal(snap.ocr.items[1].id, 'O2')
  assert.equal(snap.ocr.items[1].text, '657.2万')
  assert.match(snap.ocr.text, /657\.2万/)
  assert.equal(snap.elapsedMs, 12)
})

test('desktop observer limits OCR lines and still returns AX when OCR throws', async () => {
  const observer = createDesktopObserver({
    capture: { capture: async () => ({ buffer: Buffer.from([1]) }) },
    recognizeImage: async () => { throw new Error('vision failed') },
    getFrontmostState: async () => ({ ok: true, appName: 'Finder', bundleId: 'com.apple.finder' }),
    getAccessibilityTree: async () => ({ ok: true, count: 1, elements: [{ role: 'AXButton', title: '打开', x: 1, y: 2, width: 3, height: 4 }] }),
  })
  const snap = await observer({ includeOcr: true, includeAx: true })
  assert.equal(snap.ok, true)
  assert.equal(snap.ocr, null)
  assert.equal(snap.ax.items.length, 1)
  const noOcrObserver = createDesktopObserver({
    getFrontmostState: async () => ({ ok: false, code: 'state-unavailable', message: '不可用' }),
  })
  const failed = await noOcrObserver({})
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'state-unavailable')
})

test('desktop observer safety classification blocks secure fields and restricted apps', async () => {
  const { classifyFrontmostSafety } = await import('../lib/desktop-observer.js')
  assert.equal(classifyFrontmostSafety({ ok: true, appName: 'Safari', bundleId: 'com.apple.Safari', focusedRole: 'AXTextField' }).ok, true)
  const secure = classifyFrontmostSafety({ ok: true, appName: 'Safari', bundleId: 'com.apple.Safari', focusedRole: 'AXSecureTextField' })
  assert.equal(secure.ok, false)
  assert.equal(secure.code, 'secure-field')
  const terminal = classifyFrontmostSafety({ ok: true, appName: 'Terminal', bundleId: 'com.apple.Terminal', focusedRole: 'AXTextArea' })
  assert.equal(terminal.ok, false)
  assert.equal(terminal.code, 'restricted-app')
  const observer = createDesktopObserver({
    getFrontmostState: async () => ({ ok: true, appName: 'Safari', bundleId: 'com.apple.Safari', focusedRole: 'AXSecureTextField' }),
  })
  const blocked = await observer({})
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'secure-field')
})
