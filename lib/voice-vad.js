/**
 * Pure, timer-free voice activity segmentation for continuous follow mode.
 * Audio callbacks push mono Float32 frames (ideally 16 kHz); the segmenter
 * keeps a short pre-roll, starts on sustained energy, trims on trailing
 * silence, drops too-short blips, and caps very long monologues. All timing
 * comes from sample counts, so background timer throttling cannot affect it.
 */

export const VAD_DEFAULTS = {
  sampleRate: 16000,
  startThreshold: 0.020,
  endThreshold: 0.012,
  startFrames: 2,
  preRollMs: 320,
  silenceMs: 900,
  minSpeechMs: 180,
  maxUtteranceSeconds: 20,
}

export function frameRms(frame) {
  if (!frame || frame.length === 0) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i]
  return Math.sqrt(sum / frame.length)
}

export class VoiceSegmenter {
  constructor(options = {}) {
    this.options = { ...VAD_DEFAULTS, ...options }
    this.options.maxPreRollSamples = Math.max(1, Math.round(this.options.preRollMs * this.options.sampleRate / 1000))
    this.reset()
  }

  reset() {
    this.preRoll = []
    this.preRollSamples = 0
    this.speaking = false
    this.segment = []
    this.segmentSamples = 0
    this.voicedSamples = 0
    this.silenceSamples = 0
    this.loudRun = 0
    return this
  }

  discardSpeech() {
    this.speaking = false
    this.segment = []
    this.segmentSamples = 0
    this.voicedSamples = 0
    this.silenceSamples = 0
    this.loudRun = 0
    this.preRoll = []
    this.preRollSamples = 0
  }

  finish(reason) {
    const samples = new Float32Array(this.segmentSamples)
    let offset = 0
    for (const frame of this.segment) {
      samples.set(frame, offset)
      offset += frame.length
    }
    const result = {
      samples,
      sampleRate: this.options.sampleRate,
      durationMs: Math.round(this.segmentSamples / this.options.sampleRate * 1000),
      voicedMs: Math.round(this.voicedSamples / this.options.sampleRate * 1000),
      reason,
    }
    this.discardSpeech()
    return result
  }

  /**
   * Push one mono frame. Returns a completed utterance `{ samples, sampleRate,
   * durationMs, voicedMs, reason }` or null while still listening.
   */
  push(frame) {
    if (!frame || frame.length === 0) return null
    const { sampleRate, startThreshold, endThreshold, startFrames, silenceMs, minSpeechMs, maxUtteranceSeconds, maxPreRollSamples } = this.options
    const rms = frameRms(frame)
    const len = frame.length

    if (!this.speaking) {
      this.preRoll.push(frame)
      this.preRollSamples += len
      while (this.preRollSamples > maxPreRollSamples && this.preRoll.length > 1) {
        const dropped = this.preRoll.shift()
        this.preRollSamples -= dropped.length
      }
      if (rms >= startThreshold) this.loudRun += 1
      else this.loudRun = 0
      if (this.loudRun < startFrames) return null

      this.speaking = true
      this.segment = [...this.preRoll]
      this.segmentSamples = this.preRollSamples
      this.voicedSamples = this.loudRun * len
      this.silenceSamples = 0
      this.preRoll = []
      this.preRollSamples = 0
      return null
    }

    this.segment.push(frame)
    this.segmentSamples += len
    if (rms >= endThreshold) {
      this.voicedSamples += len
      this.silenceSamples = 0
    } else {
      this.silenceSamples += len
    }

    const silenceDuration = this.silenceSamples / sampleRate * 1000
    const voicedDuration = this.voicedSamples / sampleRate * 1000
    if (silenceDuration >= silenceMs) {
      if (voicedDuration >= minSpeechMs) return this.finish('silence')
      this.discardSpeech()
      return null
    }
    if (this.segmentSamples / sampleRate >= maxUtteranceSeconds) return this.finish('max-length')
    return null
  }
}
