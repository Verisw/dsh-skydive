import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bytesToBase64, describeVoiceError, encodeWave, inspectVoiceCatalog, voiceLanguageHint,
} from '../lib/voice-audio.js'

test('encodeWave writes a canonical 16 kHz mono 16-bit PCM WAV', () => {
  const wave = encodeWave([0, 0.5, -0.5, 1, -1, 2, -2])
  assert.equal(wave.byteLength, 44 + 7 * 2)
  assert.equal(Buffer.from(wave).toString('ascii', 0, 4), 'RIFF')
  assert.equal(Buffer.from(wave).toString('ascii', 8, 12), 'WAVE')
  assert.equal(Buffer.from(wave).toString('ascii', 12, 16), 'fmt ')
  assert.equal(Buffer.from(wave).toString('ascii', 36, 40), 'data')
  const view = new DataView(wave.buffer)
  assert.equal(view.getUint16(20, true), 1) // PCM format
  assert.equal(view.getUint16(22, true), 1) // mono
  assert.equal(view.getUint32(24, true), 16000) // sample rate
  assert.equal(view.getUint32(28, true), 32000) // byte rate
  assert.equal(view.getUint16(32, true), 2)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), 14)
  assert.equal(view.getInt16(44, true), 0)
  assert.equal(view.getInt16(46, true), 16384)
  assert.equal(view.getInt16(48, true), -16384)
  assert.equal(view.getInt16(50, true), 32767)
  assert.equal(view.getInt16(52, true), -32768)
  assert.equal(view.getInt16(54, true), 32767) // clamped
  assert.equal(view.getInt16(56, true), -32768) // clamped
})

test('bytesToBase64 keeps canonical encoding for long recordings', () => {
  const bytes = new Uint8Array(200000)
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 251
  const encoded = bytesToBase64(bytes)
  assert.equal(Buffer.from(encoded, 'base64').byteLength, bytes.length)
  assert.deepEqual(new Uint8Array(Buffer.from(encoded, 'base64')), bytes)
  assert.equal(Buffer.from(encoded, 'base64').toString('base64'), encoded)
})

test('voiceLanguageHint follows the selected provider language contract', () => {
  assert.equal(voiceLanguageHint('zh-CN', ['auto', 'zh', 'en']), 'zh')
  assert.equal(voiceLanguageHint('en-US', ['auto', 'zh', 'en']), 'en')
  assert.equal(voiceLanguageHint('ja-JP', ['auto', 'zh', 'en']), 'auto')
  assert.equal(voiceLanguageHint('zh-CN', ['auto']), 'auto')
  assert.equal(voiceLanguageHint('zh-CN', undefined), 'auto')
})

test('inspectVoiceCatalog accepts ready/standby and explains blocking phases', () => {
  const base = {
    maxAudioBytes: 1234,
    maxDurationSeconds: 9,
    providers: [
      { id: 'cloud', languages: ['auto'], preparation: { phase: 'ready' } },
      { id: 'local', languages: ['auto', 'zh'], preparation: { phase: 'standby' } },
    ],
    selection: { mode: 'auto', providerId: 'cloud', language: 'auto' },
  }
  const ready = inspectVoiceCatalog(base)
  assert.equal(ready.ok, true)
  assert.equal(ready.maxDurationSeconds, 9)
  assert.equal(ready.maxAudioBytes, 1234)
  assert.equal(ready.provider.id, 'cloud')
  const standby = inspectVoiceCatalog({ ...base, selection: { mode: 'explicit', providerId: 'local', language: 'zh' } })
  assert.equal(standby.ok, true)
  assert.equal(standby.provider.id, 'local')
  for (const phase of ['unavailable', 'unprepared', 'cancelled', 'failed', 'downloading', 'loading']) {
    const result = inspectVoiceCatalog({
      ...base,
      providers: [{ id: 'cloud', languages: ['auto'], preparation: { phase, reason: 'sign-in-required', message: 'expired', resource: 'model.bin', completedBytes: 1 } }],
    })
    assert.equal(result.ok, false, `phase ${phase} must block recording`)
    assert.match(result.message, /DSH|语音/)
  }
  assert.equal(inspectVoiceCatalog(null).ok, false)
  assert.equal(inspectVoiceCatalog({ providers: [], selection: { providerId: 'missing' } }).ok, false)
})

test('describeVoiceError maps known speech failures to actionable Chinese hints', () => {
  assert.match(describeVoiceError({ code: 'speech/transcription-failed', details: { code: 'quota-exceeded', reason: 'balance' } }), /额度或余额不足/)
  assert.match(describeVoiceError({ code: 'speech/transcription-failed', details: { code: 'sign-in-required' } }), /登录/)
  assert.match(describeVoiceError({ code: 'api-key-invalid' }), /API Key/)
  assert.match(describeVoiceError({ code: 'rate-limited' }), /有点忙/)
  assert.match(describeVoiceError({ code: 'invalid-audio' }), /录音/)
  assert.match(describeVoiceError({ code: 'speech/unavailable' }), /官方语音输入/)
  assert.equal(describeVoiceError({ code: 'unknown', message: 'socket closed' }), 'socket closed')
})
