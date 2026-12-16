#!/usr/bin/env node
// Optional live checks for the native input helper. Each probe briefly opens
// its own auto-closing window, drives it through the helper, verifies the real
// UI results, and exits. Requires macOS Accessibility + PostEvent permissions.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'skydive-native-selftest-'))
const helper = join(work, 'skydive-input')
const cleanup = () => rmSync(work, { recursive: true, force: true })
try {
  const helperSource = join(root, 'native', 'skydive-input.swift')
  const built = spawnSync('/usr/bin/swiftc', ['-O', '-o', helper, helperSource], { encoding: 'utf8', timeout: 120000 })
  if (built.status !== 0) {
    process.stderr.write(built.stderr || built.stdout || 'swiftc failed for helper\n')
    process.exit(1)
  }
  const probes = [
    ['native', 'native-input-selftest.swift'],
    ['web', 'native-web-selftest.swift'],
  ]
  const results = {}
  for (const [name, file] of probes) {
    const binary = join(work, `probe-${name}`)
    const compile = spawnSync('/usr/bin/swiftc', ['-O', '-o', binary, join(root, 'scripts', file)], { encoding: 'utf8', timeout: 120000 })
    if (compile.status !== 0) {
      process.stderr.write(compile.stderr || compile.stdout || `swiftc failed for ${name} probe\n`)
      process.exitCode = 1
      continue
    }
    const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 18000, env: { ...process.env, SKYDIVE_INPUT_BIN: helper } })
    if (run.stderr) process.stderr.write(run.stderr.slice(-600))
    const line = String(run.stdout || '').trim().split('\n').filter(Boolean).at(-1) || '{}'
    let result
    try { result = JSON.parse(line) } catch { result = { ok: false, raw: line } }
    results[name] = result
    console.log(JSON.stringify({ probe: name, ...result }))
    if (!result.ok) {
      console.error(`${name} live input self-test failed; grant Accessibility/PostEvent to the test host and retry.`)
      process.exitCode = 1
    }
  }
} finally {
  cleanup()
}
