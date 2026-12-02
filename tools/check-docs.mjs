/**
 * 文档一致性检查（发版前必跑）。
 *
 * 抓的都是"改代码时容易忘、发出去才尴尬"的错：
 *   1. README 的 version 徽章 ≠ package.json 版本
 *   2. README 里 JSON 契约示例的 version 字段 ≠ package.json 版本
 *   3. CHANGELOG 缺少当前版本的条目
 *   4. 文档含 UTF-8 BOM 或中文乱码
 *
 *   node tools/check-docs.mjs
 */

import { readFileSync, existsSync } from 'node:fs'

const problems = []
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = pkg.version

const readText = (file) => {
  const buffer = readFileSync(file)
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) problems.push(`${file}: 含 UTF-8 BOM`)
  const text = buffer.toString('utf8')
  if (text.includes('\uFFFD')) problems.push(`${file}: 含替换字符（解码失败）`)
  if (/锟斤拷|鎵|鍜|銆€|璇诲彇|锛|涓€/.test(text)) problems.push(`${file}: 疑似中文乱码`)
  return text
}

// 1. README 版本徽章
const readme = readText('README.md')
const badge = /version-(\d+\.\d+\.\d+)-/.exec(readme)?.[1]
if (!badge) problems.push('README.md: 未找到 version 徽章')
else if (badge !== version) problems.push(`README.md: 版本徽章 ${badge} ≠ package.json ${version}`)

// 2. JSON 契约示例里的版本
const contractVersion = /"tool":\s*"token-gate",\s*"version":\s*"(\d+\.\d+\.\d+)"/.exec(readme)?.[1]
if (contractVersion && contractVersion !== version) {
  problems.push(`README.md: JSON 契约示例版本 ${contractVersion} ≠ package.json ${version}`)
}

// 3. CHANGELOG 必须有当前版本
const changelog = readText('CHANGELOG.md')
if (!new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(changelog)) {
  problems.push(`CHANGELOG.md: 缺少 ${version} 的条目（应形如 "## [${version}] 2026-…"）`)
}

// 4. 其它文档也做编码检查
for (const file of ['docs/DETAIL.md', 'docs/THIRD-PARTY.md']) {
  if (existsSync(file)) readText(file)
}

if (problems.length) {
  console.error('文档检查未通过：')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(`✓ 文档一致性通过：README 徽章 / JSON 契约 / CHANGELOG 均对齐 ${version}`)
