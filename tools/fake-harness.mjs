// End-to-end harness for the plugin without touching DSH: fake ctx, the real
// defineTool from the running installation, real measurement.
//
// Run it with the Electron runtime (asar-aware) to reproduce the plugin process:
//   $env:ELECTRON_RUN_AS_NODE=1; & "$env:DSH_NODE_EXECUTABLE" tools/fake-harness.mjs
// It deliberately unsets DSH_INSTALL_DIR so the resolver must work without it.
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('..', import.meta.url)
const fixturePath = fileURLToPath(new URL('test/fixtures/sample-doc.md', root))
const srcDir = fileURLToPath(new URL('src', root))
const probePath = fileURLToPath(new URL('test/fixtures/_enforce_probe.md', root))

const mod = await import(new URL('index.js', root).href)
console.log('name:', mod.name)
console.log('inject:', mod.inject)
console.log('apply:', typeof mod.apply)

let registered = null
const handlers = new Map()
const ctx = {
  effect(fn) {
    const dispose = fn()
    return () => dispose?.()
  },
  // Optional services (webServer) are absent here; skip those registrations.
  inject(_services, _callback) {},
  on(event, handler) {
    const list = handlers.get(event) ?? []
    list.push(handler)
    handlers.set(event, list)
    return () => {}
  },
  tools: {
    register(definition) {
      registered = definition
      return () => {
        registered = null
      }
    },
  },
}

mod.apply(ctx, { defaultModel: 'deepseek-flash', turns: 20, maxSections: 5 })

if (!registered) {
  console.error('FAIL: no tool registered')
  process.exit(1)
}
console.log('tool name:', registered.name)
console.log('params:', Object.keys(registered.parameters ?? {}).join(', '))

const exec = { signal: undefined, agent: { id: 'fake' }, name: 'token_gate' }

function assertLossless(value, path = '$') {
  if (value === null || value === undefined) {
    if (value === undefined) throw new Error(`undefined at ${path}`)
    return
  }
  const type = typeof value
  if (type === 'number' && !Number.isFinite(value)) throw new Error(`non-finite number at ${path}`)
  if (type === 'function' || type === 'symbol' || type === 'bigint') throw new Error(`${type} at ${path}`)
  if (type === 'object') {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => assertLossless(entry, `${path}[${index}]`))
      return
    }
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) throw new Error(`undefined property ${path}.${key}`)
      assertLossless(entry, `${path}.${key}`)
    }
  }
}

const args = { path: fixturePath, turns: 10, max_sections: 4 }
const value = await registered.execute(args, exec)
assertLossless(value)
console.log('lossless JSON check: PASS')
console.log('\n--- execute() returned ---')
console.log(JSON.stringify({ ...value, sections: value.sections?.slice(0, 2) }, null, 2))

console.log('\n--- rendered content ---')
for (const block of registered.output.render(args, value)) console.log(block.text)

const allowEnforce = await registered.execute({ path: fixturePath, enforce: true, max_sections: 2 }, exec)
console.log('\nenforce=true on allow-verdict returned:', allowEnforce.verdict)

// Directory mode
const dir = await registered.execute({ path: srcDir, max_sections: 3 }, exec)
assertLossless(dir, '$.dir')
console.log('\ndirectory mode:', dir.kind, dir.tokens, 'tokens over', dir.files.length, 'files')
console.log(registered.output.render({}, dir)[0].text)

// enforce=true must throw when the verdict is block
writeFileSync(probePath, readFileSync(fixturePath, 'utf8').repeat(200), 'utf8')
try {
  await registered.execute({ path: probePath, enforce: true, max_sections: 1 }, exec)
  console.log('\nFAIL: enforce did not throw on a block verdict')
  process.exitCode = 1
} catch (error) {
  console.log('\nenforce threw as expected:', error.message)
} finally {
  unlinkSync(probePath)
}

// --- read gate ---
const gate = handlers.get('tools/pre-execute')?.[0]
if (!gate) {
  console.log('\nFAIL: no tools/pre-execute listener registered')
  process.exitCode = 1
} else {
  const nextAllow = async () => ({ kind: 'allow' })

  const small = await gate({ name: 'read', arguments: { file_path: fixturePath }, signal: undefined }, nextAllow)
  console.log('\ngate · small file (2.8k tok) ->', small.kind)

  const midPath = new URL('test/fixtures/_gate_mid.md', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  writeFileSync(midPath, readFileSync(fixturePath, 'utf8').repeat(12), 'utf8')
  const mid = await gate({ name: 'read', arguments: { file_path: midPath }, signal: undefined }, nextAllow)
  console.log('gate · mid file (~33k tok) ->', mid.kind, '|', mid.reason?.slice(0, 70))

  const again = await gate({ name: 'read', arguments: { file_path: midPath }, signal: undefined }, nextAllow)
  console.log('gate · same file again ->', again.kind, '(应当不再重复询问)')

  const hugePath = new URL('test/fixtures/_gate_huge.md', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  writeFileSync(hugePath, readFileSync(fixturePath, 'utf8').repeat(200), 'utf8')
  const huge = await gate({ name: 'read', arguments: { file_path: hugePath }, signal: undefined }, nextAllow)
  console.log('gate · huge file (558k tok) ->', huge.kind, '|', huge.reason?.slice(0, 60))

  const other = await gate({ name: 'grep', arguments: { pattern: 'x' }, signal: undefined }, nextAllow)
  console.log('gate · non-read tool ->', other.kind)

  unlinkSync(midPath)
  unlinkSync(hugePath)
}
