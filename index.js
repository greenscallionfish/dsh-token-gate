// DSH agent tool: measure a file or directory's token cost BEFORE it enters context.
//
// The measurement itself lives in ../src/api.js (the same code the CLI uses), and is
// imported in-process — never spawned — because the harness sandbox denies a child
// process whose stdio is piped.

import { existsSync, statSync } from 'node:fs'
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'token-gate-tool'
// 不声明必需服务：tools 改名时插件仍要加载，由 service() 受保护读取。
export const inject = []

/** 受保护的服务读取：不声明 inject 时也要能安全拿到（或拿不到）。 */
/** 单个注册点失败时只记警告，不影响其它注册。 */
function safeRegister(fn) {
  try {
    return fn();
  } catch (error) {
    try {
      (globalThis.console?.warn ?? (() => {}))(
        `token-gate: 注册失败（降级运行）${String(error?.message ?? error)}`,
      );
    } catch {
      /* 日志也不能抛 */
    }
    return undefined;
  }
}
function service(ctx, name) {
  try {
    if (typeof ctx?.get === 'function') {
      const value = ctx.get(name);
      if (value !== undefined) return value;
    }
  } catch {
    /* inactive context or unknown service */
  }
  try {
    return ctx?.[name];
  } catch {
    return undefined;
  }
}

const HERE = dirname(fileURLToPath(import.meta.url))

async function importIfDefineTool(specifier) {
  try {
    const mod = await import(specifier)
    if (typeof mod.defineTool === 'function') return mod.defineTool
  } catch {
    /* fall through */
  }
  return null
}

async function resolveDefineTool() {
  // 1) Plain bare specifier — works only when the loader maps shipped packages.
  const direct = await importIfDefineTool('@deepseek-ai/dsh-tools')
  if (direct) return direct

  // 2) Resolve against the running installation. The shell tools see DSH_INSTALL_DIR, but
  //    the app process may not, so also derive anchors from the Electron runtime itself.
  const attempts = []
  const anchors = [
    process.env.DSH_INSTALL_DIR,
    process.resourcesPath ? join(process.resourcesPath, 'app.asar', 'dsh') : null,
    join(dirname(process.execPath), 'resources', 'app.asar', 'dsh'),
  ].filter(Boolean)

  for (const anchor of anchors) {
    try {
      const req = createRequire(pathToFileURL(join(anchor, 'anchor.cjs')).href)
      const resolved = req.resolve('@deepseek-ai/dsh-tools', { paths: [anchor] })
      const viaAnchor = await importIfDefineTool(pathToFileURL(resolved).href)
      if (viaAnchor) return viaAnchor
      attempts.push(`anchor ${anchor}: resolved but no defineTool export`)
    } catch (error) {
      attempts.push(`anchor ${anchor}: ${error?.message ?? error}`)
    }
  }

  // 3) Last resort: walk up from this file looking for a nested copy.
  let cursor = HERE
  for (let depth = 0; depth < 8; depth++) {
    cursor = resolve(cursor, '..')
    const candidate = join(cursor, 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
    if (!existsSync(candidate)) continue
    const found = await importIfDefineTool(pathToFileURL(candidate).href)
    if (found) return found
  }

  throw new Error(`token-gate-tool: cannot resolve @deepseek-ai/dsh-tools (${attempts.join(' | ') || 'no anchors'})`)
}

const defineTool = await resolveDefineTool().catch((error) => {
  // Outside a DSH host (unit tests, bare node) the package is absent. The tool object is
  // still usable as a plain descriptor, so degrade instead of crashing the whole bundle.
  if (process.env.TOKENGATE_STRICT_IMPORT) throw error
  return (config) => config
})

let apiModule = null

/** Load the token-gate programmatic API inside this package (or from a configured project dir). */
async function loadApi(config) {
  if (apiModule) return apiModule
  const candidates = [join(HERE, 'src', 'api.js')]
  if (config.projectDir) candidates.unshift(join(String(config.projectDir), 'src', 'api.js'))

  let lastError = null
  for (const candidate of candidates) {
    try {
      // Cache-bust: re-enabling the bundle must load the current sources, not the
      // module generation Node cached on first import.
      const href = `${pathToFileURL(candidate).href}?v=${Date.now()}`
      apiModule = await import(href)
      return apiModule
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`token-gate-tool: cannot load token-gate api — ${lastError?.message ?? 'not found'}`)
}

const money = (value, currency = 'CNY') => {
  if (!Number.isFinite(value)) return '-'
  const symbol = currency === 'CNY' ? '¥' : ''
  if (value === 0) return `${symbol}0`
  if (value < 0.0001) return `<${symbol}0.0001`
  if (value < 0.01) return `${symbol}${Number(value.toPrecision(2))}`
  if (value < 1) return `${symbol}${value.toFixed(3)}`
  return `${symbol}${value.toFixed(2)}`
}

const round = (value) => Number(Number(value ?? 0).toFixed(6))

function summarize(payload, maxSections, plan) {
  const isDirectory = payload.mode === 'directory'
  // The agent wants the most expensive sections first, not document order.
  const ranked = isDirectory ? [] : [...payload.sections].sort((a, b) => b.tokens - a.tokens)
  const sections = ranked.slice(0, maxSections)

  // Only defined keys: the canonical value must be lossless JSON (no `undefined`).
  const value = {
    kind: isDirectory ? 'directory' : 'file',
    path: payload.file?.path ?? payload.root,
    tokens: payload.totals.tokens,
    chars: payload.totals.chars,
    verdict: payload.verdict.level,
    reasons: payload.verdict.reasons ?? [],
    warnings: payload.warnings ?? [],
  }
  if (!isDirectory) value.tok_per_char = Number((payload.totals.tok_per_char ?? 0).toFixed(3))

  if (payload.cost) {
    value.cost = {
      model: payload.cost.model,
      window: payload.cost.window,
      turns: payload.cost.turns,
      currency: payload.cost.currency,
      first_read: round(payload.cost.costs.read_cache_miss),
      resident: round(payload.cost.costs.resident_context),
      total: round(payload.cost.costs.realistic_total),
      worst: round(payload.cost.costs.worst_case),
    }
  }

  if (isDirectory) {
    value.files = payload.files.slice(0, maxSections).map((file) => ({
      path: file.rel,
      tokens: file.tokens,
      share: Number((file.share ?? 0).toFixed(3)),
    }))
  } else {
    value.sections = sections.map((section) => ({
      index: section.index,
      title: section.title,
      start_line: section.start_line ?? 0,
      end_line: section.end_line ?? 0,
      tokens: section.tokens,
      share: Number((section.share ?? 0).toFixed(3)),
    }))
  }

  if (plan && plan.picked.length) {
    value.plan = {
      mode: plan.mode,
      budget: plan.budget,
      ranges: plan.ranges,
      tokens: plan.picked_tokens,
      coverage: Number((plan.coverage ?? 0).toFixed(3)),
      saved: plan.saved_tokens,
      skipped_sections: plan.skipped_sections,
    }
  }
  if (payload.duplicates && payload.duplicates.duplicateGroups) {
    value.duplicates = {
      groups: payload.duplicates.duplicateGroups,
      redundant_tokens: payload.duplicates.redundantTokens,
      ratio: Number((payload.duplicates.redundantRatio ?? 0).toFixed(3)),
    }
  }
  return value
}

function renderSummary(value) {
  const badge = value.verdict === 'block' ? 'BLOCK' : value.verdict === 'warn' ? 'WARN' : 'ALLOW'
  const perChar = value.kind === 'directory' ? '' : ` (${value.tok_per_char} tok/char)`
  const lines = [
    `[${badge}] ${value.path} — ${value.tokens.toLocaleString('en-US')} tokens${perChar}`,
  ]
  if (value.cost) {
    lines.push(
      `首次读取 ${money(value.cost.first_read, value.cost.currency)} + 携带 ${value.cost.turns} 轮 ${money(value.cost.resident, value.cost.currency)} = ${money(value.cost.total, value.cost.currency)}（最坏 ${money(value.cost.worst, value.cost.currency)}，${value.cost.window === 'peak' ? '高峰' : '空闲'}，${value.cost.model}）`,
    )
  }
  if (value.reasons?.length) lines.push(`原因: ${value.reasons.join('; ')}`)
  if (value.sections?.length) {
    lines.push('分段（按 token 占比）:')
    for (const section of value.sections) {
      const range = section.start_line == null ? '-' : `${section.start_line}-${section.end_line}`
      lines.push(`  #${section.index} ${(section.share * 100).toFixed(1)}% ${section.tokens.toLocaleString('en-US')} tok [${range}] ${section.title}`)
    }
  }
  if (value.files?.length) {
    lines.push('最贵的文件:')
    for (const file of value.files) {
      lines.push(`  ${(file.share * 100).toFixed(1)}% ${file.tokens.toLocaleString('en-US')} tok ${file.path}`)
    }
  }
  if (value.plan?.ranges?.length) {
    const ranges = value.plan.ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ')
    lines.push(
      `建议读: 行 ${ranges}（${value.plan.tokens.toLocaleString('en-US')} tok，占 ${(value.plan.coverage * 100).toFixed(0)}%，省 ${value.plan.saved.toLocaleString('en-US')} tok）`,
    )
  }
  if (value.duplicates && value.duplicates.ratio > 0.1) {
    lines.push(
      `重复: ${value.duplicates.groups} 组，冗余 ${value.duplicates.redundant_tokens.toLocaleString('en-US')} tok（${(value.duplicates.ratio * 100).toFixed(0)}%）`,
    )
  }
  for (const warning of value.warnings ?? []) lines.push(`! ${warning}`)
  return lines.join('\n')
}

export function apply(ctx, config = {}) {
  // 注册期异常兜底：任何 ctx.* 注册失败都不允许变成宿主加载失败。
  try {
  const defaults = {
    defaultModel: config.defaultModel ?? 'deepseek-flash',
    turns: Number(config.turns ?? 20),
    maxSections: Number(config.maxSections ?? 8),
    budget: config.budget ?? undefined,
    projectDir: config.projectDir ?? undefined,
  }

  // Local data endpoint for the Web page: same origin, loopback only, no session data.
  /**
   * Reject cross-site callers. The endpoints sit on the same loopback origin as the
   * app and need no cookie, so without this check any page open in the browser could
   * use `{path}` to probe the filesystem (existence, size, token count).
   */
  const foreignOrigin = (origin, host) => {
    if (!origin) return false
    try {
      return new URL(origin).host !== host
    } catch {
      return true
    }
  }
  const rejectCrossSite = (headers) => {
    const get = (name) => (typeof headers?.get === 'function' ? headers.get(name) : headers?.[name])
    return get('sec-fetch-site') === 'cross-site' || foreignOrigin(get('origin'), get('host'))
  }

  ctx.inject(['webServer'], (webCtx) => {
    // Upstream tokenizer check: cached for six hours so the panel can refresh freely.
    let updateAt = 0
    let updateValue = null
    const updateInfo = async (api) => {
      if (updateValue && Date.now() - updateAt < 6 * 3600 * 1000) return updateValue
      try {
        updateValue = await api.checkTokenizerUpdate()
      } catch (error) {
        updateValue = { ok: false, error: String(error?.message ?? error) }
      }
      updateAt = Date.now()
      return updateValue
    }

    webCtx.effect(() =>
      webCtx.webServer.register({
        kind: 'exact',
        path: '/plugins/dsh-token-gate/api/summary',
        async resource(request) {
          if (rejectCrossSite(request.headers)) {
            return new Response('forbidden: cross-site request', { status: 403 })
          }
          const api = await loadApi(defaults)
          const body = api.statsSnapshot({ model: defaults.defaultModel })
          body.update = await updateInfo(api)
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          })
        },
      }),
    )

    // Measure an uploaded file: the panel drops a document here, nothing touches disk.
    webCtx.effect(() =>
      webCtx.webServer.register({
        kind: 'exact',
        path: '/plugins/dsh-token-gate/api/measure',
        async handler(req, res) {
          const json = (status, body) => {
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(body))
          }
          if (req.method !== 'POST') return json(405, { error: 'POST only' })
          if (rejectCrossSite(req.headers)) return json(403, { error: '拒绝跨站请求：面板之外不允许调用测量接口' })

          const chunks = []
          let size = 0
          for await (const chunk of req) {
            size += chunk.length
            if (size > 96 * 1024 * 1024) return json(413, { error: '上传内容超过 96MB；超大文件请改用路径模式' })
            chunks.push(chunk)
          }

          let payload
          try {
            payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            return json(400, { error: '请求体不是合法 JSON' })
          }

          try {
            const api = await loadApi(defaults)
            // Path mode: the browser never copies the file; the Host reads it directly.
            if (payload?.path) {
              const result = await api.measureFile(String(payload.path), {
                mode: payload.mode === 'exact' ? 'exact' : payload.mode === 'sample' ? 'sample' : 'auto',
                model: defaults.defaultModel,
                turns: defaults.turns,
              })
              return json(200, result)
            }
            const result = api.measureUpload(payload, {
              model: defaults.defaultModel,
              turns: defaults.turns,
              budget: Number(payload?.budget ?? 8000),
            })
            return json(200, result)
          } catch (error) {
            return json(500, { error: String(error?.message ?? error) })
          }
        },
      }),
    )

    // Streaming upload: the browser sends the file as a raw body and we spool it to a
    // temp file, so a gigabyte-scale document never has to fit in the renderer's memory.
    webCtx.effect(() =>
      webCtx.webServer.register({
        kind: 'exact',
        path: '/plugins/dsh-token-gate/api/measure-stream',
        async handler(req, res) {
          const json = (status, body) => {
            if (res.headersSent) return res.end()
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(body))
          }
          if (req.method !== 'POST') return json(405, { error: 'POST only' })
          if (rejectCrossSite(req.headers)) return json(403, { error: '拒绝跨站请求' })

          const name = decodeURIComponent(String(req.headers['x-tg-name'] ?? 'upload'))
          const mode = String(req.headers['x-tg-mode'] ?? 'auto')

          // Reject on the declared length first: waiting until the bytes arrive means the
          // client uploads gigabytes before it ever sees an error.
          const MAX_UPLOAD = 2 * 1024 * 1024 * 1024
          const declared = Number(req.headers['content-length'] ?? 0)
          if (declared > MAX_UPLOAD) {
            req.destroy()
            return json(413, { error: `文件 ${(declared / 1024 / 1024 / 1024).toFixed(1)}GB 超过 2GB 上限，请先拆分或压缩` })
          }

          const temp = join(tmpdir(), `tokengate-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
          const out = createWriteStream(temp)
          let bytes = 0

          try {
            for await (const chunk of req) {
              bytes += chunk.length
              if (bytes > MAX_UPLOAD) {
                try {
                  out.destroy()
                } catch {
                  /* already closed */
                }
                json(413, { error: '文件超过 2GB 上限，请先拆分或压缩' })
                req.destroy()
                return
              }
              if (!out.write(chunk)) await once(out, 'drain')
            }
            await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())))

            const api = await loadApi(defaults)
            const result = await api.measureAnyPath(temp, {
              name,
              mode,
              model: defaults.defaultModel,
              turns: defaults.turns,
            })
            return json(200, { ...result, upload_bytes: bytes })
          } catch (error) {
            try {
              out.destroy()
            } catch {
              /* already closed */
            }
            return json(500, { error: String(error?.message ?? error) })
          } finally {
            try {
              await (await import('node:fs')).promises.unlink(temp)
            } catch {
              /* temp file may already be gone */
            }
          }
        },
      }),
    )
    // Thresholds: read and write the user's own limits.json.
    webCtx.effect(() =>
      webCtx.webServer.register({
        kind: 'exact',
        path: '/plugins/dsh-token-gate/api/limits',
        async handler(req, res) {
          const json = (status, body) => {
            if (res.headersSent) return res.end()
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(body))
          }
          if (rejectCrossSite(req.headers)) return json(403, { error: '拒绝跨站请求' })

          const api = await loadApi(defaults)
          if (req.method === 'GET') {
            const limits = api.loadLimits()
            return json(200, limits)
          }
          if (req.method !== 'POST') return json(405, { error: 'GET or POST only' })

          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          let payload
          try {
            payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          } catch {
            return json(400, { error: '请求体不是合法 JSON' })
          }

          try {
            const saved = api.saveLimits({
              profile: payload.profile ?? null,
              warn_tokens: payload.warn_tokens ?? null,
              block_tokens: payload.block_tokens ?? null,
              cost_warn: payload.cost_warn ?? null,
              cost_block: payload.cost_block ?? null,
            })
            return json(200, saved)
          } catch (error) {
            return json(400, { error: String(error?.message ?? error) })
          }
        },
      }),
    )
  })
  // the warning threshold let the harness ask the user. Deny only above the hard cap.
  const askedOnce = new Map()
  const measured = new Map()
  const CACHE_MS = 5 * 60 * 1000

  async function measureForGate(api, target, warn, model) {
    let stat
    try {
      stat = statSync(target)
    } catch {
      return null
    }
    if (!stat.isFile()) return null
    // Below this size the file cannot reach the warning threshold (~3 bytes per token).
    if (stat.size < warn * 3) return null

    const key = `${target}|${model}`
    const stamp = `${stat.size}:${stat.mtimeMs}`
    const cached = measured.get(key)
    if (cached && cached.stamp === stamp && Date.now() - cached.at < CACHE_MS) return cached

    // measureFile streams (or samples above 8MB); it never loads the whole file.
    const fresh = await api.measureFile(target, { mode: 'auto', model, turns: defaults.turns })
    if (!fresh) return null
    const record = { ...fresh, stamp, at: Date.now() }
    measured.set(key, record)
    if (measured.size > 200) measured.delete(measured.keys().next().value)
    return record
  }

  // Degrade loudly once, then stay quiet: a broken gate must not spam every read.
  const warned = new Set()
  const warnOnce = (message) => {
    if (warned.has(message)) return
    warned.add(message)
    try {
      ctx.logger?.warn?.(`token-gate: ${message}`)
    } catch {
      /* logging must never throw into the tool pipeline */
    }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== 'read') return next()
    const args = exec.arguments ?? exec.args ?? {}
    const target = args.file_path ?? args.path
    if (typeof target !== 'string' || !target) return next()
    if (exec.signal?.aborted) return next()

    // Fail open: a broken measurement layer must never block the agent from reading.
    // (Observed when the plugin's own files move — loadApi throws and every read died.)
    let api
    try {
      api = await loadApi(defaults)
    } catch (error) {
      warnOnce(`测量模块加载失败，本次读取直接放行：${String(error?.message ?? error)}`)
      return next()
    }

    try {
      return await decideRead({ api, exec, target, next })
    } catch (error) {
      warnOnce(`闸门判定失败，本次读取直接放行：${String(error?.message ?? error)}`)
      return next()
    }
  })

  /** The gate decision itself, separated so the caller can fail open around it. */
  async function decideRead({ api, exec, target, next }) {
    const limits = api.loadLimits()
    const profile = limits.profiles?.[limits.profile ?? 'default'] ?? limits.profiles?.default ?? {}
    // A limits.json the user created wins over the bundle config, so editing thresholds
    // in the panel actually changes behaviour.
    const userOwned = limits.source === 'user'
    const warn = Number(userOwned ? profile.warn_tokens ?? 8000 : config.warnTokens ?? profile.warn_tokens ?? 8000)
    const block = Number(userOwned ? profile.block_tokens ?? 200000 : config.blockTokens ?? profile.block_tokens ?? 200000)
    // Money thresholds are optional: unset means "only tokens decide".
    const pickCost = (key, fallback) => {
      const raw = userOwned ? profile[key] : config[key] ?? profile[key]
      return raw == null || raw === '' ? null : Number(raw)
    }
    const costWarn = pickCost('cost_warn', null)
    const costBlock = pickCost('cost_block', null)

    // Price with the model the session is actually using, not a configured default.
    const selection = exec.agent?.modelSelection
    const sessionModel =
      typeof selection === 'string' ? selection : selection?.model ?? selection?.current?.model ?? null
    const model = api.resolveModelKey(sessionModel) ?? defaults.defaultModel

    const hit = await measureForGate(api, target, warn, model)
    if (!hit) return next()
    if (exec.signal?.aborted) return next()

    const costs = hit.cost?.costs ?? {}
    const spend = Number(costs.read_cache_miss ?? 0)
    const money = (value) =>
      typeof value === 'number' ? (value < 0.01 ? `¥${Number(value.toPrecision(2))}` : `¥${value.toFixed(2)}`) : '¥?'
    const name = hit.name ?? basename(hit.path)

    // Either scale can trip the gate: some teams budget tokens, others budget money.
    const overBlockTokens = hit.tokens >= block
    const overBlockCost = costBlock != null && spend >= costBlock
    const overWarnTokens = hit.tokens >= warn
    const overWarnCost = costWarn != null && spend >= costWarn

    if (!overBlockTokens && !overBlockCost && !overWarnTokens && !overWarnCost) return next()

    if (overBlockTokens || overBlockCost) {
      const why = overBlockTokens
        ? `约 ${hit.tokens.toLocaleString('en-US')} token，超过硬阈值 ${block.toLocaleString('en-US')}`
        : `首次读取约 ${money(spend)}，超过花费硬阈值 ${money(costBlock)}`
      api.recordGate({
        path: hit.path,
        tokens: hit.tokens,
        chars: hit.chars,
        cost: spend,
        verdict: 'block',
        reason: overBlockTokens ? 'over token block threshold' : 'over cost block threshold',
      })
      return {
        kind: 'deny',
        reason: `token-gate 拦下 ${name}：${why}。请用 tokengate plan "${hit.path}" --budget 8000 拿到分段计划，只读需要的行。`,
      }
    }

    // Ask once per session per file: repeated reads of the same document should not nag.
    const dedupe = `${exec.agent?.session?.id ?? exec.agent?.id ?? 'global'}|${hit.path}`
    if (askedOnce.has(dedupe)) return next()
    askedOnce.set(dedupe, Date.now())
    if (askedOnce.size > 500) askedOnce.delete(askedOnce.keys().next().value)

    const trigger = overWarnCost && !overWarnTokens ? '花费' : overWarnTokens && !overWarnCost ? 'token' : 'token 与花费'
    api.recordGate({
      path: hit.path,
      tokens: hit.tokens,
      chars: hit.chars,
      cost: spend,
      verdict: 'warn',
      reason: `over ${trigger} warn threshold`,
    })

    const reason = `读取 ${name} 约 ${hit.tokens.toLocaleString('en-US')} token / 首次约 ${money(spend)}（${hit.cost?.label ?? model} · ${hit.cost?.window === 'peak' ? '高峰' : '空闲'}，携带 ${hit.cost?.turns ?? defaults.turns} 轮约 ${money(costs.realistic_total)}）。是否继续读取？`
    return {
      kind: 'ask',
      reason,
      displayReason: {
        en: `Read ${name}? about ${hit.tokens.toLocaleString('en-US')} tokens, ~${money(spend)} for the first read.`,
        zh: reason,
      },
    }
  }

  safeRegister(() =>
    service(ctx, 'tools')?.register?.(
      defineTool({
        name: 'token_gate',
        description:
          'Measure how many tokens a file or directory will cost BEFORE reading it: per-section token shares, first-read cost, cost of carrying it across later turns, and an allow/warn/block verdict. Call it before reading any large or unknown-size text file, then read only the sections that matter.',
        parameters: {
          path: {
            type: 'string',
            required: true,
            description: 'File or directory to measure.',
          },
          turns: {
            type: 'number',
            description: 'How many later turns this content will stay in context; drives the resident-cost estimate. Defaults to the plugin config (20).',
          },
          model: {
            type: 'string',
            description: 'Price model: deepseek-flash or deepseek-v4-pro. Defaults to the plugin config.',
          },
          max_sections: {
            type: 'integer',
            description: 'How many of the largest sections (or files) to return. Defaults to the plugin config (8).',
          },
          budget: {
            type: 'integer',
            description: 'Token budget for the recommended reading plan. Default 8000.',
          },
          enforce: {
            type: 'boolean',
            description: 'When true, the call fails instead of returning data if the verdict is block.',
          },
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: renderSummary(value) }],
        },
        async execute(args) {
          const api = await loadApi(defaults)
          const target = String(args.path ?? '').trim()
          if (!target) throw new Error('token_gate: path is required')

          const payload = api.measure(target, {
            model: args.model ?? defaults.defaultModel,
            turns: args.turns ?? defaults.turns,
            maxSections: args.max_sections ?? defaults.maxSections,
            // Planning needs every section, not just the ones we return.
            keep: 1_000_000,
            budget: defaults.budget,
            spentToday: api.spentToday(),
          })

          api.recordEvent('agent_tool', payload)

          if (args.enforce && payload.verdict.level === 'block') {
            throw new Error(`token_gate blocked: ${payload.verdict.reasons.join('; ') || 'over threshold'}`)
          }

          let plan = null
          if (payload.mode !== 'directory' && payload.totals.tokens > 0) {
            plan = api.planRead({
              sections: payload.sections,
              totalTokens: payload.totals.tokens,
              budget: Number(args.budget ?? 8000),
              mode: 'value',
              duplicates: payload.duplicates ?? null,
            })
          }

          return summarize(payload, Number(args.max_sections ?? defaults.maxSections), plan)
        },
      }),
    ),
  )
  } catch (error) {
    try {
      ctx?.logger?.warn?.(
        `token-gate: 注册失败，插件以降级模式运行：${String(error?.message ?? error)}`,
      )
    } catch {
      /* 日志也不能抛 */
    }
  }
}
