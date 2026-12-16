import test from 'node:test'
import assert from 'node:assert/strict'
import { VoiceSegmenter, frameRms } from '../lib/voice-vad.js'

const SR = 16000
const frame = (amplitude, size = 1024, phase = 0) => {
  const out = new Float32Array(size)
  for (let i = 0; i < size; i += 1) out[i] = amplitude * Math.sin(2 * Math.PI * 330 * (phase + i) / SR)
  return out
}

test('frameRms measures energy and ignores empty frames', () => {
  assert.equal(frameRms(null), 0)
  assert.equal(frameRms(new Float32Array(0)), 0)
  assert.ok(Math.abs(frameRms(frame(0.5)) - 0.3535) < 0.03)
  assert.equal(frameRms(frame(0)), 0)
})

test('VoiceSegmenter keeps pre-roll, detects speech, and finalizes on trailing silence', () => {
  const vad = new VoiceSegmenter({ sampleRate: SR })
  let result = null
  result = vad.push(frame(0)) // pre-roll silence
  assert.equal(result, null)
  result = vad.push(frame(0)) // pre-roll silence
  assert.equal(result, null)
  assert.equal(vad.push(frame(0.2)), null) // loud frame 1
  assert.equal(vad.speaking, false)
  assert.equal(vad.push(frame(0.2)), null) // loud frame 2 starts
  assert.equal(vad.speaking, true)
  assert.equal(vad.push(frame(0.18)), null)
  assert.equal(vad.push(frame(0.2)), null)
  for (let i = 0; i < 16; i += 1) {
    const next = vad.push(frame(0))
    if (next) result = next
  }
  assert.ok(result, 'utterance should finish after trailing silence')
  assert.equal(result.reason, 'silence')
  assert.equal(result.sampleRate, SR)
  assert.ok(result.durationMs > 600, `duration ${result.durationMs} includes pre-roll and speech`)
  assert.ok(result.voicedMs >= 180, `voiced ${result.voicedMs}`)
  assert.ok(result.samples.length > 0)
  assert.ok(result.samples.some(sample => Math.abs(sample) > 0.1), 'speech samples preserved')
  assert.equal(result.samples.length, Math.round(result.durationMs * SR / 1000), 'pre-roll counted in duration')
  assert.equal(vad.speaking, false, 'segmenter resets for the next utterance')
})

test('VoiceSegmenter ignores quiet noise and drops too-short bursts', () => {
  const vad = new VoiceSegmenter({ sampleRate: SR })
  for (let i = 0; i < 8; i += 1) assert.equal(vad.push(frame(0.005)), null)
  assert.equal(vad.speaking, false)
  // Two loud frames start a segment (~128 ms voiced), then silence.
  assert.equal(vad.push(frame(0.2)), null)
  assert.equal(vad.push(frame(0.2)), null)
  assert.equal(vad.speaking, true)
  let result = null
  for (let i = 0; i < 16; i += 1) result = vad.push(frame(0))
  assert.equal(result, null, 'too-short blip must be discarded')
  assert.equal(vad.speaking, false)
  // After dropping, normal speech is detected again.
  assert.equal(vad.push(frame(0.2)), null)
  assert.equal(vad.push(frame(0.2)), null)
  assert.equal(vad.push(frame(0.2)), null)
  for (let i = 0; i < 16; i += 1) {
    const next = vad.push(frame(0))
    if (next) result = next
  }
  assert.ok(result && result.reason === 'silence')
})

test('VoiceSegmenter splits long monologues at the configured maximum length', () => {
  const vad = new VoiceSegmenter({ sampleRate: SR, maxUtteranceSeconds: 0.5, silenceMs: 5000 })
  let result = null
  let frames = 0
  while (frames < 100 && !result) {
    result = vad.push(frame(0.2))
    frames += 1
  }
  assert.ok(result, 'long monologue should be emitted')
  assert.equal(result.reason, 'max-length')
  assert.ok(result.durationMs >= 500 && result.durationMs < 650, `duration ${result.durationMs}`)
  assert.equal(vad.speaking, false, 'next monologue can start a fresh segment')
})
