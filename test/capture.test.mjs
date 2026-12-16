import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createScreenCapture, parseJpegSize, CaptureError } from '../lib/capture.js'

function fakeJpeg(width, height) {
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof[9] = 3
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14), sof, Buffer.from([0xff, 0xd9])])
}

test('parseJpegSize reads SOF dimensions and rejects non-JPEG data', () => {
  assert.deepEqual(parseJpegSize(fakeJpeg(1920, 1080)), { width: 1920, height: 1080 })
  assert.equal(parseJpegSize(Buffer.from('not a jpeg')), null)
  assert.equal(parseJpegSize(Buffer.from([0xff, 0xd8, 0xff])), null)
  assert.equal(parseJpegSize(null), null)
})

test('capture uses private temp file, returns bytes, and cleans up', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-capture-test-'))
  let seenBin = ''
  let seenArgs = []
  const capture = createScreenCapture({
    platform: 'darwin',
    strategy: 'screencapture',
    tmpRoot: root,
    now: () => 555,
    run: async (bin, args) => {
      seenBin = bin
      seenArgs = args
      fs.writeFileSync(args[args.length - 1], fakeJpeg(1280, 720))
      return { stdout: '', stderr: '' }
    },
  })
  const shot = await capture.captureFresh()
  assert.equal(seenBin, '/usr/sbin/screencapture')
  assert.deepEqual(seenArgs.slice(0, 4), ['-x', '-t', 'jpg', '-m'])
  assert.equal(shot.width, 1280)
  assert.equal(shot.height, 720)
  assert.equal(shot.mimeType, 'image/jpeg')
  assert.equal(shot.capturedAt, 555)
  assert.ok(shot.bytes > 10)
  assert.equal(fs.readdirSync(root).length, 0, 'temporary capture dir must be removed')
})

test('capture reports unsupported platforms and command failures with stable codes', async () => {
  await assert.rejects(
    () => createScreenCapture({ platform: 'linux' }).captureFresh(),
    error => error instanceof CaptureError && error.code === 'unsupported-platform',
  )
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-capture-fail-'))
  const capture = createScreenCapture({
    platform: 'darwin', strategy: 'screencapture', tmpRoot: root,
    run: async () => { throw Object.assign(new Error('denied'), { stderr: 'screen recording permission denied' }) },
  })
  await assert.rejects(() => capture.captureFresh(), error => error.code === 'capture-failed' && /permission denied/.test(error.message))
  assert.equal(fs.readdirSync(root).length, 0)
})

test('capture cache returns the recent frame until maxAgeMs', async () => {
  let clock = 1000
  let calls = 0
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-capture-cache-'))
  const capture = createScreenCapture({
    platform: 'darwin', strategy: 'screencapture', tmpRoot: root, now: () => clock,
    run: async (_bin, args) => { calls += 1; fs.writeFileSync(args.at(-1), fakeJpeg(640, 360)); return {} },
  })
  const first = await capture.capture({ maxAgeMs: 250 })
  clock = 1100
  const second = await capture.capture({ maxAgeMs: 250 })
  assert.equal(calls, 1)
  assert.equal(first, second)
  clock = 1300
  const third = await capture.capture({ maxAgeMs: 250 })
  assert.equal(calls, 2)
  assert.notEqual(first, third)
})

test('native strategy reports a structured error when the Swift helper cannot be built', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-native-fail-'))
  const capture = createScreenCapture({
    platform: 'darwin',
    strategy: 'native',
    cacheDir,
    sourcePath: path.resolve('native/skydive-capture.swift'),
    swiftc: '/nonexistent/swiftc',
    run: async () => { throw Object.assign(new Error('spawn /nonexistent/swiftc ENOENT'), { code: 'ENOENT' }) },
  })
  await assert.rejects(() => capture.captureFresh(), error => error instanceof CaptureError && error.code === 'native-helper-unavailable')
})

test('live macOS capture works when enabled by SKYDIVE_LIVE_CAPTURE=1', { skip: process.platform !== 'darwin' || process.env.SKYDIVE_LIVE_CAPTURE !== '1' }, async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-native-test-'))
  const shot = await createScreenCapture({ platform: process.platform, strategy: 'auto', cacheDir }).captureFresh()
  assert.equal(shot.mimeType, 'image/jpeg')
  assert.ok(shot.width >= 640 && shot.height >= 360)
  assert.ok(shot.bytes > 5000)
  assert.ok(fs.existsSync(path.join(cacheDir, 'skydive-capture')))
})
