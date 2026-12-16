import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('browser bundle registers with the DSH module loader and exports apply/inject', () => {
  const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  let definition = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) { definition = value },
      },
    },
    console,
    setTimeout,
    clearTimeout,
    URL,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(definition, 'factory was not registered')
  assert.equal(definition.id, 'dsh-skydive')
  assert.equal(typeof definition.factory, 'function')
  const react = {
    createElement() { return null },
    Fragment: Symbol('Fragment'),
    useState() {}, useEffect() {}, useCallback() {}, useRef() {},
  }
  const requireStub = (name) => {
    if (name === 'react') return react
    if (name === 'react-dom') return { createPortal() { return null } }
    throw new Error(`unexpected external module: ${name}`)
  }
  const exports = definition.factory(requireStub)
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual([...exports.inject].sort(), ['sessions', 'slots', 'uiSession'])
  assert.equal(typeof exports.default.apply, 'function')
})

test('manifest and shipped files describe a DSH bundle with web client', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-skydive')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.ok(fs.existsSync(path.join(root, 'client.js')))
  assert.ok(fs.statSync(path.join(root, 'client.js')).size > 20_000)
  const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /name: dsh-skydive/)
  assert.match(patch, /id: dsh-skydive/)
})
