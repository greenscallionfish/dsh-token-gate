// Regression: when the measurement layer cannot load (e.g. the plugin's own files were
// moved), the gate must let the read through instead of breaking every read.
//
// Simulated by loading index.js from a directory with no src/api.js next to it.

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
const sandbox = mkdtempSync(join(tmpdir(), 'tg-failopen-'))

// A document big enough that a working gate would ask.
const doc = join(sandbox, 'big.md')
writeFileSync(doc, '# heading\n\n' + '这是一个用来触发闸门的测试段落。'.repeat(4000))

// index.js copied WITHOUT its src/ directory → loadApi() throws.
const broken = join(sandbox, 'plugin')
mkdirSync(broken, { recursive: true })
copyFileSync(join(here, 'index.js'), join(broken, 'index.js'))

const warnings = []
const listeners = new Map()
const tools = []

const ctx = {
  effect: (fn) => {
    if (typeof fn === 'function') fn()
    return () => {}
  },
  inject: (_deps, callback) => callback(ctx),
  on: (name, listener) => {
    listeners.set(name, listener)
    return () => {}
  },
  tools: { register: (tool) => (tools.push(tool), () => {}) },
  logger: { warn: (m) => warnings.push(String(m)), info: () => {}, error: () => {} },
  webServer: { register: () => () => {} },
  inject: (deps, cb) => cb(ctx),
}

let passed = 0
let failed = 0
const check = (label, ok, detail = '') => {
  if (ok) {
    passed++
    console.log(`PASS  ${label}`)
  } else {
    failed++
    console.log(`FAIL  ${label}${detail ? `  (${detail})` : ''}`)
  }
}

try {
  const mod = await import(pathToFileURL(join(broken, 'index.js')).href)
  mod.apply(ctx, {})

  const gate = listeners.get('tools/pre-execute')
  check('闸门监听器已注册', typeof gate === 'function')

  let allowed = false
  const decision = await gate(
    { name: 'read', arguments: { file_path: doc }, agent: { session: { id: 's' } }, signal: new AbortController().signal },
    () => {
      allowed = true
      return { kind: 'allow' }
    },
  )

  check('测量模块缺失时读取被放行', allowed === true && decision?.kind === 'allow', JSON.stringify(decision))
  check('记录了降级警告', warnings.some((w) => /放行/.test(w)), warnings.join(' | ').slice(0, 120))

  // Non-read tools stay untouched.
  let otherAllowed = false
  await gate({ name: 'pwsh', arguments: { command: 'ls' }, agent: {}, signal: new AbortController().signal }, () => {
    otherAllowed = true
    return { kind: 'allow' }
  })
  check('非 read 工具直接放行', otherAllowed === true)
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed}/${passed + failed} 通过`)
process.exitCode = failed === 0 ? 0 : 1
