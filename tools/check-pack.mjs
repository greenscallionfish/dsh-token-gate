// Pre-publish check: the shipped package must be self-contained.
// Verifies required files exist, DeepSeek's tokenizer is NOT redistributed,
// and nothing in the shipped code imports outside the package.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const problems = [];
const notes = [];

const required = [
  "index.js",
  "client.js",
  "cordis.patch.yml",
  "icon.svg",
  "README.md",
  "locale/en.json",
  "locale/zh.json",
  "docs/DETAIL.md",
  "src/api.js",
  "src/cli.js",
  "src/tokenizer.js",
  "src/pretokenize.js",
  "src/bytes.js",
  "src/meter.js",
  "src/media.js",
  "src/pricing.js",
  "src/report.js",
  "src/ledger.js",
  "src/paths.js",
  "src/tokenizer-source.js",
  "src/selftest.js",
  "src/calibrate.js",
  "data/prices.json",
  "data/limits.json",
];
for (const file of required) {
  if (!fs.existsSync(path.join(root, file))) problems.push(`缺少文件: ${file}`);
}

// DeepSeek's 6.37MB vocabulary is downloaded at first use, never redistributed.
const tokenizerCopy = path.join(root, "data", "tokenizer.json");
if (!fs.existsSync(tokenizerCopy)) notes.push("data/tokenizer.json 不存在（发布包应如此）");
else notes.push("data/tokenizer.json 存在于源码目录，但不在 files 中，不会被发布");

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
if (!pkg.files?.includes("src")) problems.push("package.json files 里没有 src");
if (pkg.files?.some((f) => f.includes("tokenizer"))) problems.push("files 里包含了 tokenizer 数据");
if (!pkg.dsh?.bundle?.patch) problems.push("package.json 缺少 dsh.bundle.patch");
if (!pkg.bin?.tokengate) problems.push("package.json 缺少 bin.tokengate");

// Shipped code must not reach outside the package directory.
const shipped = [
  "index.js",
  "client.js",
  ...fs.readdirSync(path.join(root, "src")).filter((f) => f.endsWith(".js")).map((f) => `src/${f}`),
];
for (const file of shipped) {
  const text = fs.readFileSync(path.join(root, file), "utf8");
  for (const match of text.matchAll(/from\s+["'](\.\.\/[^"']+)["']/g)) {
    if (match[1].startsWith("../")) problems.push(`${file} 引用了包外路径: ${match[1]}`);
  }
}

console.log(`package: ${pkg.name}@${pkg.version}`);
console.log(`shipped files: ${pkg.files.join(", ")}`);
for (const note of notes) console.log(`  · ${note}`);

// Every shipped module must at least parse: a syntax error in a file no test imports
// (calibrate.js was one) otherwise ships silently.
for (const file of shipped) {
  const result = spawnSync(process.execPath, ["--check", path.join(root, file)], { stdio: "ignore" });
  if (result.status !== 0) problems.push(`语法错误: ${file}`);
}

// A UTF-8 BOM breaks JSON.parse and can slip in from a text editor: catch it here.
for (const file of [...shipped, "package.json", "cordis.patch.yml", ...fs.readdirSync(path.join(root, "data")).filter((f) => f.endsWith(".json")).map((f) => `data/${f}`)]) {
  const buf = fs.readFileSync(path.join(root, file));
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) problems.push(`文件带 UTF-8 BOM: ${file}`);
}

if (problems.length) {
  console.error("\n发现 %d 个问题:", problems.length);
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  process.exit(1);
}
console.log("\n✓ 自洽性检查通过：包内闭环，不含 DeepSeek 词表，无包外引用");
