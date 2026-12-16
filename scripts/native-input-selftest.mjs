#!/usr/bin/env node
// Optional live check for the native input helper. It briefly opens its own
// probe window, drives it through the helper, verifies click/Unicode typing and
// clipboard restoration, then closes. Requires macOS Accessibility + PostEvent.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'skydive-native-selftest-'))
const helper = join(work, 'skydive-input')
const probe = join(work, 'native-input-probe')
const cleanup = () => rmSync(work, { recursive: true, force: true })
try {
  for (const [out, source] of [[helper, join(root, 'native', 'skydive-input.swift')], [probe, join(root, 'scripts', 'native-input-selftest.swift')]]) {
    const built = spawnSync('/usr/bin/swiftc', ['-O', '-o', out, source], { encoding: 'utf8', timeout: 120000 })
    if (built.status !== 0) {
      process.stderr.write(built.stderr || built.stdout || 'swiftc failed\n')
      process.exit(1)
    }
  }
  const run = spawnSync(probe, [], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, SKYDIVE_INPUT_BIN: helper },
  })
  if (run.stderr) process.stderr.write(run.stderr.slice(-800))
  const line = String(run.stdout || '').trim().split('\n').filter(Boolean).at(-1) || '{}'
  let result
  try { result = JSON.parse(line) } catch { result = { ok: false, raw: line } }
  console.log(JSON.stringify(result))
  if (!result.ok) {
    console.error('Live native input self-test failed; grant Accessibility/PostEvent to the test host and retry.')
    process.exitCode = 1
  }
} finally {
  cleanup()
}
