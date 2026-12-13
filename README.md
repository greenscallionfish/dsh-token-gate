# dsh-token-gate

[简体中文](./README.md) · [English](./README.en.md)

[![ci](https://github.com/greenscallionfish/dsh-token-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/greenscallionfish/dsh-token-gate/actions/workflows/ci.yml)
[![version](https://img.shields.io/badge/version-0.9.3-blue.svg)](https://github.com/greenscallionfish/dsh-token-gate/releases)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

> 把文本交给模型之前，先算清它要花多少 token、多少人民币、该不该整份读。

一个零依赖的本地计量与费用闸门：用 DeepSeek 官方 `tokenizer.json` 精确计数，
输出分段占比、三档费用与读取建议，并按 token / 费用阈值给出 `allow / warn / block` 裁定。
纯 Node.js，不需要 Python、不需要联网，词表只加载一次（约 185ms），之后吞吐约 5 MB/s。

**实测数据（2026-11-30，Windows 11 / Node 24）**

| 指标 | 结果 |
| --- | --- |
| 分词一致性 | 8 类样本与 API `usage.prompt_tokens` **逐条一致，误差 0.00%** |
| 大文件吞吐 | 5 MB 中文文档 → 266 万 token，端到端 1.5 秒 |
| 典型文件成本 | 2,791 token 的 Markdown：首次读取 ¥0.0028，携带 20 轮合计 ¥0.0039 |
| 依赖 | **0**（含内置 ZIP / PDF / 图片解析，不引入任何第三方包） |

![dsh-token-gate](icon.svg)

![工作原理与快速操作指南：选择文件、估算、闸门裁定、按行读取](docs/assets/guide.svg)

---

## 目录

- [为什么需要它](#为什么需要它)
- [30 秒上手](#30-秒上手)
- [能力总览](#能力总览)
- [输出长什么样](#输出长什么样)
- [读取计划：该读哪几行](#读取计划该读哪几行)
- [媒体文件测量](#媒体文件测量)
- [费用模型](#费用模型)
- [阈值与闸门](#阈值与闸门)
- [命令参考](#命令参考)
- [JSON 契约](#json-契约)
- [让 agent 过闸门](#让-agent-过闸门)
- [用真实 API 校准](#用真实-api-校准)
- [价格表维护](#价格表维护)
- [数据与隐私](#数据与隐私)
- [性能](#性能)
- [安装与分发](#安装与分发)
- [已知限制](#已知限制)
- [常见问题](#常见问题)
- [License](#license)

---

## 为什么需要它

一次「顺手读个大文件」，账单往往来自三件被忽略的事：

1. **整份读取**——90% 的内容对当前问题是噪音，但每一行都计费；
2. **重复内容**——复制粘贴的章节、冗余段落，读到第二遍仍在付钱；
3. **常驻上下文**——读完不贵，**贵的是它一直躺在对话里**，每一轮都重新计费。

本工具把这三件事量化：分段占比、重复率、首次读取价、常驻 20 轮价与最坏情况，
并给出「只读这几段就够」的具体行号。

## 30 秒上手

```powershell
git clone https://github.com/greenscallionfish/dsh-token-gate
cd dsh-token-gate

# 一个文件值多少钱
node src/cli.js meter .\test\fixtures\sample-doc.md

# 一个目录里谁最贵（按 token 降序）
node src/cli.js meter D:\some\project --top 20

# 预算内该读哪几行
node src/cli.js plan .\big-report.md --budget 1200

# 当闸门用：超阈值非 0 退出，可直接接进脚本
node src/cli.js guard .\big-report.md --profile chat
if ($LASTEXITCODE -eq 2) { Write-Output "别整份读，先看分段" }
```

作为 DSH 插件安装（模型侧多出 `token_gate` 工具）：

```text
Plugins → Add plugin → github:greenscallionfish/dsh-token-gate
```

## 能力总览

| 能力 | CLI | 侧栏面板 | `token_gate` 工具 |
| --- | --- | --- | --- |
| 精确 token 计数 | ✅ | ✅ | ✅ |
| 三档费用报价 | ✅ | ✅ | ✅ |
| 分段占比 + 重复检测 | ✅ | ✅ | ✅ |
| 读取计划 / 受控读取 | ✅ | ✅ | ✅（返回建议） |
| 阈值闸门 | ✅ 退出码 | ✅ 弹窗确认 | ✅ `enforce` |
| 媒体文件估算 | — | ✅ | ✅ |
| 账本记录 | ✅ | ✅ | ✅ |

## 输出长什么样

```text
文件  : D:\docs\spec.md
大小  : 9.5 KB · 5,245 字符 · utf-8 · 269 行
token : 2,791  （本地 BPE 实测，tok/char 0.53）
模型  : DeepSeek-V4.1-Flash-1017 · 高峰时段
成本  : 首次读取 ¥0.0056 + 携带 20 轮 ¥0.0022 = 约 ¥0.0078
裁定  : [ALLOW] 未触发任何阈值

 #  占比  token  字数  行号  标题/位置
 1  3.7%    103   175  4–11  ## 1. 背景
 5  5.0%    139   312  35–48  ### 4.1.2 处理策略
 …
提示: 只读 token 最多的 6 段（第 5、8、11、14、16、18 段）约 1,100 token，
      占全文 39.4%，可省 1,691 token
```

## 读取计划：该读哪几行

`plan` 回答「预算 1,200 token 时应该读哪些行」，`read` 按计划直接输出片段：

```powershell
node src/cli.js plan .\spec.md --budget 1200
```

```text
读取计划 · spec.md
文件  : spec.md · 11.6 KB · 3,640 token
预算  : 1,200 token（value 模式）
选中  : 7 段 · 898 token（覆盖 24.7%）
省下  : 2,742 token（75.3%） · 首次读取 ¥0.0036 → ¥0.0009，省 ¥0.0027
重复  : 4 组 / 28 段，冗余 1,715 token（61.4%），已排除
范围  : 31–40、49–54、135–150、174–189、197–220、258–263
```

```powershell
node src/cli.js read .\spec.md --budget 1200     # 受控版 cat，只输出计划内片段
```

🎯 **评分策略**（`--mode value`，默认）：标题 +2、代码 +1、表格 +2、开头 +2、前 20% +1、重复 −10。
不需要判断力时用 `--mode head`，从开头顺序读。

🔁 **重复检测**：规范化（去空白、去列表符号、统一大小写）后**整段完全一致**才计为重复。
保守策略——宁可漏报，也不把不同内容说成重复。

## 媒体文件测量

面板与本地 API 支持非纯文本输入，文件全程在本机处理，**不上传、不落盘**：

| 类型 | 精度 | 实现 |
| --- | --- | --- |
| docx / pptx / xlsx / epub | **精确** | 内置 ZIP + XML 解析，抽正文后计数 |
| PDF（含文本层） | **精确** | 解 FlateDecode，提取 `Tj/TJ` 文本；扫描件标记「不可靠」 |
| 图片（png/jpeg/gif/webp） | 估算 | 按官方规则缩放到约 1300×1300，单张上限 1024 token |
| 音频 / 视频 | 粗估 | 读容器头得时长 → 语速估算转写 token + ASR 费用 |

**三档测量策略**，大小不再是障碍：

| 输入 | 策略 | 实测 |
| --- | --- | --- |
| ≤ 8 MB | 流式精确计数（不整文件读入内存） | 毫秒级 |
| > 8 MB | 32 个均匀窗口采样外推 | 50.8 MB → 15.2 M token，1.2 秒 |
| 任意大小（路径模式） | 可强制流式精确 | 118 MB 约 12 秒 |

上传不受内存限制：≤16 MB 走普通上传；更大的文件由浏览器以字节流发送
（`POST /api/measure-stream`），客户端全程不持有整个文件，上限 2 GB。

同机脚本可直接调本地接口：

```powershell
curl.exe -X POST http://127.0.0.1:3505/plugins/dsh-token-gate/api/measure `
  -H "content-type: application/json" `
  -d '{\"path\":\"D:\\\\docs\\\\big.txt\",\"mode\":\"auto\"}'
```

## 费用模型

同一份文本的费用，取决于两件事：**是否高峰**、**内容会在上下文里躺多久**。

| 档位 | 含义 |
| --- | --- |
| 首次读取（缓存未命中） | 内容真正进入模型那一刻的价格 |
| 常驻上下文（N 轮 × 命中价） | 之后每轮都会重新计费的部分；命中价约为未命中的 1/50 |
| 最坏情况 | 高峰 + 全程不命中（缓存被逐出） |

`--turns`（默认 20）就是「你打算让这段内容留多久」。这也是为什么**读一次不贵，贵的是它一直躺着**。

## 阈值与闸门

![决策流程](docs/assets/flow.svg)

两套阈值并存，任一越线即触发：

| 维度 | 判据 | 默认档位（chat） |
| --- | --- | --- |
| token | 整份文件的 token 数 | 预警 8,000 · 拦截 60,000 |
| 花费 | 首次读取的预估金额 | 预警 ¥0.05 · 拦截 ¥0.5 |

改阈值有三种方式，改一个档位不会清掉其它档位：

```powershell
# 1) 面板：左侧栏「Token 测量预警」→ 阈值设置 → 保存（立即生效）
# 2) 命令行
node src/cli.js limits --warn 8000 --block 200000 --cost-warn 0.05 --cost-block 0.5
node src/cli.js limits --profile chat --warn 4000 --block 30000
# 3) 文件：%LOCALAPPDATA%\token-gate\limits.json
```

优先级：用户目录 `limits.json` > 插件配置 `warnTokens`/`blockTokens` > 包内默认值。

另外两个硬约束不依赖配置：token 数超过模型上下文（100 万）直接拦截；
`--budget 2.00` 会先读账本算今天已花多少，剩余不够就拦下——这是**防超额**，不是事后心疼。

## 命令参考

| 命令 | 用途 | 退出码 |
| --- | --- | --- |
| `count <文件\|->` | 只算 token，适合管道 | 0/1/2 |
| `meter <文件\|目录…>` | 分段 + 三档报价 + 裁定 | 0/1/2 |
| `plan <文件>` | 读取计划：预算内该读哪几行、为什么 | 0 |
| `read <文件>` | 受控读取：只输出计划内片段（带行号） | 0 |
| `guard <文件\|->` | 纯闸门，默认只打一行结论 | 0/1/2 |
| `stats` | 账本汇总（`--today` / `--since` / `--until`） | 0 |
| `price` | 当前价格表与峰谷状态 | 0 |
| `info` | tokenizer / 配置 / 账本路径自检 | 0 |
| `calibrate` | 用真实 API 校准本地计数（需 key） | 0/1/3 |
| `selftest` | 内置金标准与算术自检 | 0/1 |

**退出码**：`0` 放行 · `1` 预警 · `2` 拦截 · `3` 出错。
`--force` 可在拦截时强行放行，账本会记 `forced: true`。

> ⚠️ **Windows 提示**：`node src/cli.js meter x.md --json > out.json` 在 PowerShell 5.1 下会写成 UTF-16。
> 用 `--json --out out.json`（工具按 UTF-8 无 BOM 写），或 `| Set-Content -Encoding utf8`。

## JSON 契约

`--json` 输出 `schema: 1`，稳定可用于自动化：

```jsonc
{
  "schema": 1, "tool": "token-gate", "version": "0.9.3",
  "file": { "path": "...", "name": "spec.md", "size_bytes": 9771, "encoding": "utf-8", "lines": 269 },
  "tokenizer": { "type": "BPE", "vocab": 128000, "merges": 127741 },
  "totals": { "tokens": 2791, "chars": 5245, "tok_per_char": 0.532, "sections": 25, "strategy": "headings" },
  "sections": [{ "index": 1, "kind": "heading", "title": "## 1. 背景",
                 "start_line": 4, "end_line": 11, "chars": 175, "tokens": 103, "share": 0.037 }],
  "cost": { "model": "deepseek-flash", "window": "peak",
            "unit": { "hit": 0.04, "miss": 2, "out": 8 },
            "costs": { "read_cache_miss": 0.0056, "resident_context": 0.0022,
                       "realistic_total": 0.0078, "worst_case": 0.117 } },
  "verdict": { "level": "allow", "reasons": [] },
  "warnings": []
}
```

目录模式额外提供 `mode: "directory"`、`files[]`（按 token 降序）、`file_count`、`skipped`。

## 让 agent 过闸门

### 🧩 插件模式（推荐）

`index.js` 把测量能力注册成模型可调用的 `token_gate` 工具：

```text
token_gate(path="D:/docs/spec.md")                # 单文件：分段 + 三档报价 + 裁定
token_gate(path="D:/project", max_sections=10)    # 目录：按文件排序
token_gate(path="D:/big.json", enforce=true)      # 判 block 时让调用直接失败
```

返回按 token 降序排列的最贵段落，并附一句建议。每次调用写入同一本账本，
`tokengate stats` 可见（`kind: "agent_tool"`）。
插件配置在 `cordis.patch.yml`：`defaultModel` / `turns` / `maxSections` / `budget` / `projectDir`。

### 🧪 CLI 模式（不装插件）

1. **规则式**：在 `AGENTS.md` 写一句「读取 >100KB 或大小未知的文件前，先跑 `guard --json`」；
2. **包装式**：用退出码硬拦，`if ($LASTEXITCODE -eq 2) { 只读摘要 }`。

## 用真实 API 校准

本地计数只算「文本本身」，不含 system prompt、工具 schema、消息包装。
要贴合 API 的 `usage.prompt_tokens`，用**差分法**逐类校准：

```powershell
$env:DEEPSEEK_API_KEY = "sk-..."     # 或写入 .local\key.txt（不会输出）
node src/cli.js calibrate
```

对 8 类样本（中文散文 / 英文技术 / 中英混排 / 代码 / 表格 / 数字 / 长段落 / 标点密集）
各发一次极短请求，用「样本 prompt_tokens − 单字符基线」求真值。一次成本约几百 token。

**实测（2026-11-30，deepseek-flash）**：8 类样本逐条差值 `+0`，**平均绝对误差 0.00%**。
换模型或换词表后需重跑。

## 价格表维护

`data/prices.json` 改数字即可，无需改代码：

```json
"peak_hours": { "weekdays": [1,2,3,4,5],
                "windows": [["09:00","12:00"],["14:00","18:00"]],
                "holidays": ["2027-01-01"] }
```

- 峰谷按**北京时间**判定，`holidays` 当天全天算空闲。
- 当前表更新于 **2026-11-30**，来源见文件内 `source`。
- 面板的费用估算是「全部模型 × 全部时段」矩阵，当前时段高亮。

💱 **关于货币与第三方网关**：价格表源自 DeepSeek 官方文档，单位人民币。
若通过 OpenRouter 等网关调用，把 `currency` 改成 `"USD"` 并替换为网关报价即可
（面板会显示 `$`）。分词结果不受网关影响。

## 数据与隐私

| 内容 | 位置 |
| --- | --- |
| tokenizer 缓存 | `%LOCALAPPDATA%\token-gate\tokenizer.json` |
| 账本 | 同目录 `ledger.jsonl` |
| 价格 / 阈值覆盖 | 同目录放同名 `prices.json` / `limits.json` 即生效 |
| 整体迁移 | 设 `TOKENGATE_HOME` 指向任意可写目录 |

- 📦 **词表不随包分发**：首次使用时从 DeepSeek 官方 CDN 下载 `deepseek_v4_tokenizer.zip`，
  解包后校验固定 SHA-256（`89085f12…9614`，6,367,096 字节），通过才写入缓存。
  离线场景用 `--tokenizer <路径>` 或 `TOKENGATE_TOKENIZER` 指向自备文件。
- 🔒 **文件不上传**：面板与 API 全部在本机处理，只输出统计结果。
- 记账失败（沙箱 / 只读盘）只警告一次，**不会让测量失败**。

## 性能

| 场景 | 耗时 |
| --- | --- |
| 加载词表（每进程一次） | ~185 ms |
| 5 MB 中文文档 → 266 万 token | ~1.5 s（含启动与分段） |
| 纯计数吞吐 | ~5 MB/s |

目录扫描默认跳过 `node_modules/.git/dist/build/target/__pycache__` 等，
单文件超过 `--max-file-mb`（默认 32）跳过。

## 安装与分发

```powershell
# DSH 插件
dsh plugin --profile desktop add github:greenscallionfish/dsh-token-gate

# 离线包（约 40KB，不含词表）
npm pack

# 发布前自检：包内闭环、是否误带词表、有无包外引用
node tools/check-pack.mjs
```

包自带全部核心代码，不依赖外部目录，因此 `github:` / npm / 本地目录三种装法都可运行。

## 更新 DSH 之后

升级 DSH **不需要重装插件**。建议花 30 秒确认一次：

| # | 检查 | 期望结果 | 不符合时 |
| --- | --- | --- | --- |
| 1 | 插件页里的状态 | 仍显示「已启用」 | 本插件不声明 `engines.dsh`，也不硬依赖任何服务，理论上不会被版本拒绝 |
| 2 | 工具可用性 | 让 agent 调用一次 `token_gate`，能返回报告 | 工具消失说明 `tools` 服务改名，插件仍会加载但工具未注册 |
| 3 | 闸门行为 | 读大文件时仍会给出提示或拦截 | 完全没反应说明 `tools/pre-execute` 事件或参数结构变化，请反馈 |
| 4 | 命令行 | `node src/cli.js info` 正常 | 与 DSH 版本无关，可先排除插件环境问题 |

> 版本不匹配只影响「能不能加载」，不会损坏你的数据：本插件只读 tokenizer、账本与价格表，
> 所有写入都在 `~/.local/share/token-gate`（或 `TOKENGATE_HOME`）内。

## 已知限制

1. **本地数字是下界**：不含 system prompt、工具 schema 等模板开销；文本本体的计数已与 API 逐条一致。
2. **媒体测量只在面板与 API 中提供**：CLI 的 `meter/count/guard` 面向纯文本，
   二进制输入会被识别并拒绝。
3. **缓存命中是估计**：按「第二次读同一文件基本命中」估算；最坏情况一列给的是全程不命中。
4. **分词版本耦合**：换模型或换词表后需重跑 `selftest` 与 `calibrate`。
5. **PDF 扫描件不可靠**：无文本层的 PDF 只能给出提示，不做 OCR。

## 常见问题

<details>
<summary><b>为什么首次调用会慢一点？</b></summary>

首次使用时需要下载并校验词表（约 1.9MB），之后完全离线。缓存命中后加载约 185ms。
</details>

<details>
<summary><b>这个数字和账单对得上吗？</b></summary>

文本本体对得上——8 类样本与 API `usage.prompt_tokens` 逐条一致。
但 API 计费还包含 system prompt、工具 schema、历史消息等固定开销，因此账单会更高。
</details>

<details>
<summary><b>能用在别的模型上吗？</b></summary>

可以。计数依赖词表与价格表：换词表需重新校验，换供应商需按对方报价改 `prices.json`
（并切换 `currency`）。对于 tokenizer 不同的模型，计数精度会下降。
</details>

<details>
<summary><b>会不会把文件内容发到网上？</b></summary>

不会。除首次下载词表外，工具不发起任何网络请求；文件始终在本机解析。
</details>

## License

[MIT](./LICENSE)
