# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] — 2026-11-30

### Added

- `tokengate plan <文件>`：在预算内给出**可执行的读取计划**——该读哪几行、每段为什么值得读、
  省下多少 token 与多少钱。`--mode head` 从开头顺读，`--mode value`（默认）按信息密度挑选。
- `tokengate read <文件>`：受控读取，只输出计划内的片段（带行号），并在末尾说明省略了多少。
  agent 可以用它替代"整份读"。
- **重复内容检测**：规范化后完全相同的段落会被识别并排除，报告冗余 token 占比与"实际信息量"。
  这通常是最省钱的发现——示例文档里 61% 是重复内容。
- `token_gate` 工具新增 `budget` 参数，返回值里带 `plan.ranges`（行号区间），
  模型可以直接照着读。

### Fixed

- 段落模式的分段给出了**块内相对行号**而不是文件行号，导致计划里的行号全是 `1–1`。
- 无标题的纯散文在 `value` 模式下评分退化为 0，会退化成"挑最小的段落"。

## [0.2.0] — 2026-11-30

### Added

- `token_gate` DSH agent tool: measure a file or directory before it enters context.
- First-run download of DeepSeek's official tokenizer with a pinned SHA-256 check;
  `tokengate tokenizer [--force]` reports status or re-downloads.
- `--out <file>` writes JSON as UTF-8, avoiding PowerShell's UTF-16 redirection.
- Directory mode ranks every text file by token cost and skips build/vendor trees.
- Stale price table warning once `prices.json` is older than 30 days.
- `tools/check-pack.mjs`, wired into `prepublishOnly`, proves the package is self-contained.

### Changed

- **Single self-contained package** (`dsh-token-gate`) that is both the CLI and the
  DSH bundle. It no longer imports anything outside its own directory.
- Ledger and tokenizer cache moved to the user data directory
  (`%LOCALAPPDATA%\token-gate` on Windows); `TOKENGATE_HOME` relocates both.
- A failed ledger write now warns once instead of failing the command.
- Worst-case cost assumes the prefix never caches, so it is a true upper bound.
- Agent tool output is sorted by token cost and carries a "read these sections" hint.

### Fixed

- Plugin could not resolve `@deepseek-ai/dsh-tools` when the harness process did not
  export `DSH_INSTALL_DIR`; resolution now also derives anchors from the Electron runtime.
- Tool output containing `undefined` fields failed the lossless-JSON check.

## [0.1.0] — 2026-11-30

### Added

- Zero-dependency byte-level BPE encoder for DeepSeek's `tokenizer.json`
  (vocab 128000, merges 127741), verified against a published independent
  implementation: 25/25 token ids identical.
- `count`, `meter`, `guard`, `stats`, `price`, `info`, `calibrate`, `selftest` commands.
- Three-way cost quote: first read (cache miss), resident context across N turns,
  and worst case; Beijing peak/off-peak clock with holiday list.
- Segmentation by Markdown headings or paragraphs/windows, with per-section tokens.
- JSONL ledger with daily/file/model aggregation and budget enforcement.
- Encoding detection: UTF-8 (with/without BOM), UTF-16LE/BE, GB18030, binary refusal.
- Terminal report with CJK-aware column widths, plus a single-file offline HTML report.
