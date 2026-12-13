# dsh-token-gate

[简体中文](./README.md) · [English](./README.en.md)

[![CI](https://github.com/greenscallionfish/dsh-token-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/greenscallionfish/dsh-token-gate/actions/workflows/ci.yml)
[![version](https://img.shields.io/badge/version-0.9.3-blue.svg)](https://github.com/greenscallionfish/dsh-token-gate/releases)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

> Measure tokens and estimated DeepSeek cost before an agent reads a file. Then decide whether to allow, warn, or block.

![Document scanned through the token gate](icon.svg)

![How it works and quick guide: choose a file, estimate, check the gate, and read selected lines](docs/assets/guide.svg)

**dsh-token-gate** is a zero-dependency local metering and cost gate for files and directories. It uses DeepSeek's official `tokenizer.json` for exact text token counts, reports section-level usage and duplicate content, estimates costs, and provides actionable read plans with line ranges.

| | |
|---|---|
| Runtime | Node.js 18+ |
| Dependencies | 0 |
| License | MIT |
| Data handling | Files are processed locally; no file contents are uploaded |

## Install as a DSH plugin

```text
Plugins → Add plugin → github:greenscallionfish/dsh-token-gate
```

The plugin registers a model-callable `token_gate` tool. You can also install from the DSH CLI:

```bash
dsh plugin --profile desktop add github:greenscallionfish/dsh-token-gate
```

## Quick start from source

The guide above summarizes the four-step flow. For a focused token budget, use `plan` first, then `read` to emit only the selected line ranges:

```bash
git clone https://github.com/greenscallionfish/dsh-token-gate
cd dsh-token-gate

# Measure a file
node src/cli.js meter ./docs/spec.md

# Find the most expensive files in a directory
node src/cli.js meter ./project --top 20

# Plan a selective read within a token budget
node src/cli.js plan ./big-report.md --budget 1200

# Enforce thresholds; exit code 2 means blocked
node src/cli.js guard ./big-report.md --profile chat
```

## What it does

- Counts text tokens locally with DeepSeek's official tokenizer.
- Estimates first-read, cached-context, and worst-case costs from the configured price table.
- Breaks documents into sections, reports their token share, and detects exact duplicate sections.
- Recommends useful line ranges within a token budget; `read` can output only the selected ranges.
- Applies configurable token and cost thresholds with `allow`, `warn`, or `block` verdicts.
- Exposes the same measurement through the DSH `token_gate` tool, CLI, local API, and sidebar panel.
- Measures DOCX, PPTX, XLSX, EPUB, text-based PDFs, and common image/audio/video formats in the panel/API. Media values are estimates where noted.

## Example output

```text
tokens : 2,791  (local BPE measurement)
cost   : first read ¥0.0056 + 20 turns ¥0.0022 = about ¥0.0078
verdict: [ALLOW] No thresholds triggered

Tip: Read the 6 largest sections first (~1,100 tokens, 39.4% of the file).
```

## Configure thresholds

Token and first-read cost thresholds are independently configurable. For example:

```bash
node src/cli.js limits --warn 8000 --block 200000 --cost-warn 0.05 --cost-block 0.5
node src/cli.js limits --profile chat --warn 4000 --block 30000
```

User-level `limits.json` overrides plugin settings, which override bundled defaults. The `chat` defaults are 8,000 tokens / ¥0.05 for warning and 60,000 tokens / ¥0.5 for blocking. A hard model-context limit also applies.

In plugin mode, `token_gate(path="...", enforce=true)` makes a blocked verdict fail the tool call. Plugin settings include `defaultModel`, `turns`, `maxSections`, `budget`, and `projectDir`.

## Cost and accuracy notes

Token counts cover the input text itself. They do not include system prompts, tool schemas, or conversation history, so they are not a promise of the final API bill. The repository reports that its eight calibration sample classes matched DeepSeek API `usage.prompt_tokens` on 2026-11-30; results can vary with tokenizer or model changes. Re-run `calibrate` when changing tokenizer/model assumptions.

Cost estimates use the rates in [`data/prices.json`](./data/prices.json). Update that file when provider pricing changes or when using a third-party gateway. Cache behavior and media measurements are estimates; scanned PDFs without a text layer are not OCR'd.

## Privacy and first use

Files are parsed locally and are not uploaded. On first use, the tokenizer vocabulary is downloaded from DeepSeek's official CDN, checksum-verified, and cached. After that, text measurement works offline. For fully offline setup, provide a tokenizer file with `--tokenizer <path>` or `TOKENGATE_TOKENIZER`.

## Commands

| Command | Purpose |
|---|---|
| `count <file\|->` | Count tokens |
| `meter <file\|directory...>` | Report sections, cost estimates, and verdict |
| `plan <file>` | Select useful line ranges within a budget |
| `read <file>` | Output only the planned ranges |
| `guard <file\|->` | Return a threshold verdict for scripts |
| `stats` | Summarize the local usage ledger |
| `price` / `limits` | Show pricing or configure thresholds |
| `info` / `selftest` | Inspect setup or run built-in checks |
| `calibrate` | Compare local counts with the API (requires an API key) |

Guard exit codes: `0` allow, `1` warn, `2` block, `3` error. `--force` can override a block and records that override in the ledger.

## Performance

Measurements recorded by the project on Windows 11 / Node 24 (2026-11-30): vocabulary load about 185 ms per process, 5 MB Chinese document about 1.5 seconds end-to-end, and roughly 5 MB/s counting throughput. Large files may use sampling in automatic mode; use path mode to request exact streaming measurement where supported.

## Development

```bash
node src/selftest.js
node tools/check-docs.mjs
node tools/check-pack.mjs
```

See [CHANGELOG.md](./CHANGELOG.md) for release history and [LICENSE](./LICENSE) for license terms.
