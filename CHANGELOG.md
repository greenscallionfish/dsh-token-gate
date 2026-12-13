# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.9.3] — 2026-12-13

### Fixed

- **移除 `inject = ['tools']`**：把 `tools` 声明为必需服务，意味着 DSH 一旦重命名该服务，
  Cordis 会让整个插件停摆——而且**不会调用 `apply()`**，上一版的 try/catch 兜底根本轮不到。
  这是「服务改名 → 插件静默消失」的最后一个入口。
- `tools` 改为 `service(ctx, 'tools')` 受保护读取；缺失时只跳过工具注册，闸门与命令行不受影响。
- 新增 3 项断言：`inject` 为空、`tools` 走受保护读取、不再直接访问 `ctx.tools`。

## [0.9.2] — 2026-12-13

### Fixed

- **加载期异常兜底**：`apply()` 里的 `ctx.inject()`、`ctx.on('tools/pre-execute')`、
  `ctx.tools.register()` 以前**没有任何外层保护**。DSH 一旦改动这些注册 API，
  apply 抛错就会变成**宿主加载失败**（0.7.0 的那次事故就是这一类）。
  现在整个 apply 体被 try/catch 包住，注册失败只记录一条降级警告。
- 新增 `tools/apply-guards.mjs`（4 项）：模拟 `ctx.on` / `ctx.inject` / `tools.register`
  抛错以及「连 logger 都没有」的敌对上下文，要求 `apply()` 一律不抛错。
  已接进 `npm run check` 与 `prepublishOnly`。

### Verified

- 全套检查通过：`selftest` + `check-docs` + `check-pack` + `apply-guards`。
- 插件在 DSH 0.3.0-rc.1 上正常加载并注册 `token_gate` 工具。

## [0.9.1] — 2026-11-30

### Fixed

- **闸门 fail-open**：测量模块加载失败（例如插件自身文件被移动、路径失效）时，闸门以前直接抛错，
  导致 `read` 工具**全部失败**。现在改为：加载失败或判定异常时记录一次警告并放行，
  绝不让计量组件故障阻断读取。新增回归测试 `tools/gate-failopen.mjs`（4 项）。

### Verified

- 真实场景复现：工作区改名后插件源码路径失效 → 修复前 `read` 报
  `cannot load token-gate api`，修复后正常放行。

## [0.9.0] — 2026-11-30

### Added

- **花费阈值**：除 token 阈值外，新增按「首次读取预估金额」触发的阈值（预警线 / 硬阈值）。
  面板与 CLI 均可设置，任一条越线都会触发确认或拒绝；留空或填 0 表示只看 token。
  弹窗文案会同时给出 token 数与金额。
- **阈值可编辑**：面板新增「阈值设置」，可直接改预警线与硬阈值并立即生效；CLI 增加
  `tokengate limits [--warn N] [--block N] [--cost-warn ¥] [--cost-block ¥] [--profile P]`；
  也支持手改用户目录下的 `limits.json`。优先级：用户文件 > 插件配置 > 包内默认。
  改一个档位不会清掉其它档位，非法组合会被拒绝。
- **流式上传**：面板里拖入任意大小的文件都能直接出结果。≤16MB 走普通上传；更大的由浏览器
  以字节流发送（`POST /plugins/dsh-token-gate/api/measure-stream`），宿主流式落盘再测量，
  上限 2GB——渲染进程全程不持有整个文件，不需要再手工切到"路径模式"。
  实测 50.8MB 文件端到端 1.0 秒。

### Changed

- **面板重做视觉**：改用组件内 `<style>`（卸载自动清理），带来悬停高亮、斑马行、骨架屏、
  统一圆角与间距、置信度语义徽章（绿/黄/红）；上下文占用改成细进度条；
  数字统一等宽表格数字，避免跳动。
- 空状态给出行动指引（"把文件拖到上面，或让模型读一次文件"），不再是空白表格。
- 上传区与路径输入合并成一个操作区，模式选择内联在输入框旁。

## [0.8.3] — 2026-11-30

### Security

- **两个本地 HTTP 端点增加同源校验**。它们不需要 Cookie，此前任何网页都能用
  `POST {path}` 探测本机文件（是否存在、多大、多少 token），`summary` 还会泄露账本里的路径。
  现在带外来 `Origin` 或 `sec-fetch-site: cross-site` 的请求一律 403；命令行/脚本不受影响。
- 词表下载补上 120 秒超时，网络卡住时不再无限等待。

### Fixed

- **账本无上限增长**：面板每 15 秒全量读一次账本，长期使用会越来越慢。现在超过 8MB 自动轮转，
  保留最近 20,000 条，其余挪到 `ledger.jsonl.1`。
- 面板快照按账本指纹缓存 2 秒，连续刷新不再重复解析。
- 精确模式增加 512MB 上限，超过时提示改用采样，而不是把主机读死。

## [0.8.2] — 2026-11-30

### Added

- `tokengate check-update`：向官方 CDN 发 HEAD，比对词表归档字节数，检测模型换代；
  结果缓存 6 小时，上游变化时面板顶部直接告警。
- 面板底部「注意事项与精度说明」：计数口径、精度分级、媒体边界、缓存与峰谷、价格时效、词表同步。

## [0.8.1] — 2026-11-30

### Verified

- **与真实 API 校准：8 类样本全部 0.00% 误差**（中文散文 / 英文技术 / 中英混排 / 代码 /
  表格 / 数字与日期 / 长段落 / 标点密集）。本地计数与 `usage.prompt_tokens` 逐条一致，
  可以直接当计价依据。换模型或换 tokenizer 后需重跑 `tokengate calibrate`。

### Fixed

- 段级重复未被识别：1000 次重复的文档会让计划挑出几十份同样的段落。
  现在按内容指纹去重，挑的是文档真实结构。
- `plan` 在超大文件上会打印几千个行号区间：现在收敛为前 8 个区间 + 15 行表格。
- PDF 判据过严：短文本层被误判为「不可靠」，改为可读字符数 + 替换字符比例双重判断。

### Added

- `tools/acceptance.mjs`：发布前验收套件（23 项，覆盖采样精度、费用算术、媒体解析、
  编码边界、规划行为、幂等性）。

## [0.8.0] — 2026-11-30

### Added

- **非文本媒体的预测**。tokenizer 本质上只吃文本，缺的从来不是它，而是"把内容变成文本"
  这一步；现在这一步补上了：
  - `docx / pptx / xlsx / epub`：ZIP + XML 直接抽取正文 → **精确计数**（自带 ZIP 解析，无依赖）
  - `PDF`：解 FlateDecode 流 + 提取 `Tj/TJ` 文本层 → 精确计数；抽不出可信文本（嵌入字体/扫描件）
    时明确标注「不可靠」并提示走官方文档解析（1.5 元 / 1000 页）
  - `音频 / 视频`：读容器头得到时长 → 按语速估算转写 token，并单列 ASR 费用（0.39 元/小时）；
    视频额外按关键帧数 × 单帧 token 估算
- 价格表新增 `media` 段：ASR、文档解析、TTS、语速与关键帧参数，全部可改。
- 上传结果统一标注置信度：**精确 / 采样 ±1% / 粗估 / 不可靠**。
- 自检从 14 项增至 18 项（媒体嗅探、XML 抽取、WAV 时长）。

### Fixed

- Windows 上 `Compress-Archive` 产出的 ZIP 用反斜杠作路径分隔符，导致 docx 识别失败。

## [0.7.0] — 2026-11-30

### Fixed

- **24MB 以上无法测量**（致命）：上传通道硬编码 24MB 上限，且整文件读进内存。
  现在三档处理——≤8MB 流式精确、更大走 32 窗口采样外推（118MB 仅 1.2 秒，与精确值差 0.002%）、
  任意大小可用路径模式强制精确。
- `count` 与 `guard` 不再整文件读入内存：都改走流式/采样，118MB 实测 1.4 秒出结果、退出码正确。
- 上传上限放宽到 96MB，并新增路径模式（`{path}`）——超大文件完全不经浏览器。

### Changed

- 面板与侧栏名称改为「**Token 测量预警**」。
- 测量结果标注「精确 / 采样估算 ±1%」，不再让人误以为都是实测值。

## [0.6.0] — 2026-11-30

### Added

- **上传即测算**：`Token 用量` 面板里可以拖入或选择一个文件，立刻得到 token 数、三档费用、
  分段行号建议与重复内容占比。文件只在本机内存里处理，不上传、不落盘。
- `POST /plugins/dsh-token-gate/api/measure`：文本走官方 tokenizer 精确计数；
  图片按官方缩放规则（≈1300×1300、单张上限 1024 token）估算并读取真实像素尺寸；
  二进制内容明确拒绝并提示先做文档解析。
- 图片尺寸解析支持 PNG / JPEG / GIF / WebP，纯手写头部解析，无依赖、不解码像素。

### Roadmap

- PDF / Office：需先经文档解析（官方按 1.5 元/1000 页计费），再对抽出的文本计数。
- 音频：ASR 计费（0.39 元/小时）后再对转写文本计数。
- 视频：抽帧数 × 单帧图片 token，叠加 ASR 转写。
- 读取闸门扩展到 `read_image` 与附件上传路径。

## [0.5.0] — 2026-11-30

### Added

- **读取闸门**：`read` 工具要读文件时先算 token。超过 `warnTokens`（默认 8,000）弹出
  **DSH 原生确认框**，写明 token 数与费用；超过 `blockTokens`（默认 200,000）直接拒绝，
  并提示用 `tokengate plan` 分段读。同一会话同一文件只问一次。
- **左侧栏面板**：`sidebar.panellist` 增加「Token 用量」入口，点开是主区整块面板
  （最近一次测量的大号 token 数、字符数、tok/char、上下文占比、三档费用、最贵文件、
  最近记录、今日汇总、价格表状态），15 秒自动刷新。
- `GET /plugins/dsh-token-gate/api/summary` 增加 `last`（最近一次测量详情）与 `context`。

### Changed

- 移除了输入框工具条上的芯片：它会和「全局/会话」分段器抢位置，视觉上不协调。

### Fixed

- 面板统计口径从"今日累计"改为"最近一次测量 + 今日汇总"两个层次。

## [0.4.0] — 2026-11-30

### Added

- **Web 内嵌面板**：输入框下方一枚 chip，显示"今日 X token · ¥Y"，点开看到今日费用、
  裁定分布、最贵的文件与最近几次拦截。每 15 秒自动刷新，失败时降级成"统计不可用"。
- 只读数据端点 `GET /plugins/dsh-token-gate/api/summary`：同源、仅本机、不含会话内容。
  页面之外也能用 curl 查看。

### Fixed

- 重复段落超过 10 组时，读取计划只排除前 10 组（用于展示的列表被当成了全集）。
- `plan`/`read` 传目录时报的是底层 `not a regular file`，现在直接提示用 `meter`。
- `--budget 0` 语义不明确，现在明确表示"不限"，报告里也这么写。
- 删掉 `pricing.js` 里遗留的无用变量。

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
