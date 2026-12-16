import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function check(condition, message) {
  if (!condition) failures.push(message)
}

const pkg = JSON.parse(read('package.json'))
check(pkg.name === 'dsh-skydive', 'package name must be dsh-skydive')
check(/^\d+\.\d+\.\d+/.test(pkg.version || ''), 'version must be semver')
check(pkg.type === 'module', 'package must be ESM')
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'missing dsh.bundle.patch')
check(pkg.dsh?.client?.platform === 'web', 'missing dsh.client.platform=web')
check(pkg.exports?.['./client'] === './client.js', 'missing ./client export')
check(pkg.license === 'MIT', 'license must be MIT')

for (const rel of [
  'index.js', 'client.js', 'cordis.patch.yml', 'README.md', 'README.en.md', 'LICENSE',
  'lib/state.js', 'lib/capture.js', 'lib/host.js', 'lib/prompt.js', 'assets/icon.svg',
  'docs/REVERSE-ENGINEERING.md', 'docs/TESTING.md',
]) {
  check(fs.existsSync(path.join(root, rel)), `missing deliverable: ${rel}`)
}

const client = read('client.js')
check(client.includes("window.__ModuleLoader__.load({"), 'client.js missing DSH module loader wrapper')
check(client.includes("id: 'dsh-skydive'"), 'client.js has wrong module id')
check(client.includes('鲸鱼娘'), 'client.js missing whale-girl interface copy')
check(client.includes('sd-whale'), 'client.js missing mascot styles')
try {
  new vm.Script(client, { filename: 'client.js' })
  notes.push(`client.js parses (${Buffer.byteLength(client)} bytes)`)
} catch (error) {
  failures.push(`client.js syntax error: ${error.message}`)
}

const filesToScan = []
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (/\.(?:js|mjs|jsx|json|md|ya?ml|svg)$/.test(entry.name)) filesToScan.push(full)
  }
}
walk(root)

const forbidden = [
  [/\/Users\/jiewang\b/i, 'absolute local user path'],
  [/\/Applications\/DeepSeek Harness\.app/i, 'machine-specific app path in source'],
  [/\bgho_[A-Za-z0-9_]+/, 'GitHub token pattern'],
  [/\bsk-[A-Za-z0-9]{16,}/, 'API key pattern'],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'private key material'],
]
for (const file of filesToScan) {
  const rel = path.relative(root, file)
  const text = fs.readFileSync(file, 'utf8')
  for (const [pattern, label] of forbidden) {
    // Documentation intentionally explains the release hygiene; only code and
    // machine paths are scanned for local-path leakage here.
    if (label.includes('path') && rel.endsWith('.md')) continue
    check(!pattern.test(text), `${rel}: forbidden ${label}`)
  }
}

if (failures.length > 0) {
  process.stderr.write(`package check failed:\n- ${failures.join('\n- ')}\n`)
  process.exit(1)
}
process.stdout.write(`package check passed: ${filesToScan.length} files scanned, ${notes.join('; ')}\n`)
