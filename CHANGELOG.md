# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
