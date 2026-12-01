# dsh-token-gate

[![ci](https://github.com/greenscallionfish/dsh-token-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/greenscallionfish/dsh-token-gate/actions/workflows/ci.yml)

**读之前先知道要花多少钱。** 一个零依赖的本地 token 计量与费用闸门工具，用 DeepSeek 官方 `tokenizer.json` 精确计数，在把大段文本交给模型之前给出 token 数、分段占比、三档费用报价，并按阈值放行或拦截。

不需要 Python、不需要 `pip install transformers`、不需要联网——纯 Node.js，加载一次词表（约 185ms）之后每秒可处理 5MB 文本。

**已实测**：金标准的 25 个 token id 与官方示例逐位一致；5MB 中文文档（266 万 token）端到端 1.55 秒；一个 2,791 token 的 Markdown，首次读取 ¥0.0028，携带 20 轮合计 ¥0.0039。

```
dsh-token-gate/                  ← 一个包，同时是 CLI 和 DSH 插件
├─ index.js          插件入口（注册 token_gate 工具）
├─ cordis.patch.yml  插件清单（bundle patch）
├─ locale/           插件显示名（中/英）
├─ docs/DETAIL.md    插件详情页
├─ icon.svg
├─ src/              核心：tokenizer / pretokenize / meter / pricing / report / ledger / api / cli / paths
├─ data/
│  ├─ prices.json    价格表（默认值，可被用户目录同名文件覆盖）
│  ├─ limits.json    阈值档位
│  └─ tokenizer.json 本地开发副本（**不发布**，见下）
├─ tools/            开发工具（fixture、金标准、假 harness、打包自检）
└─ test/fixtures/    演示文档
```

**词表不随包分发。** 首次使用时从 DeepSeek 官方 CDN 下载 `deepseek_v4_tokenizer.zip`，解包后校验固定 SHA-256（`89085f12…9614`，6,367,096 字节），通过才写入缓存。离线场景用 `--tokenizer <路径>` 或 `TOKENGATE_TOKENIZER` 指向自备文件。

## 安装

### 方式一：装进 DSH（给使用者）

在 DSH 的 **Plugins → Add plugin** 里填：

```
github:greenscallionfish/dsh-token-gate
```

装好后新开一个会话，模型就多了 `token_gate` 工具。首次调用会下载并校验词表（约 1.9MB），之后完全离线。安装本身需要网络（pnpm 从 GitHub 拉取）。

### 方式二：当命令行工具用（给任何脚本）

```powershell
git clone https://github.com/greenscallionfish/dsh-token-gate
cd dsh-token-gate
node src/cli.js meter .\README.md      # 零依赖，不需要 npm install
```

### 方式三：离线包

```powershell
npm pack        # 得到 dsh-token-gate-<version>.tgz
```

## 快速开始

```powershell
cd dsh-token-gate

# 1) 看一个文件值多少钱
node src/cli.js meter .\test\fixtures\sample-doc.md

# 2) 看一个目录里谁最贵
node src/cli.js meter D:\some\project --ignore data,tokenizer --top 20

# 3) 读之前先规划，再受控读取（不整份读）
node src/cli.js plan .\big-report.md --budget 1200
node src/cli.js read .\big-report.md --budget 1200

# 4) 闸门模式：超阈值就非 0 退出，可以接进任何脚本/agent
node src/cli.js guard .\big-report.md --profile chat
if ($LASTEXITCODE -eq 2) { Write-Output "别读，先看看分段" }

# 5) 词表状态 / 重新下载校验
node src/cli.js tokenizer            # 显示来源与校验结果
node src/cli.js tokenizer --force    # 强制重新下载并校验
```

需要全局命令的话，把项目目录加进 `PATH`，或在项目根执行 `bin\tokengate.cmd`（已提供）。

## 输出长什么样

```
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
提示: 只读 token 最多的 6 段（第 5、8、11、14、16、18 段）约 1,100 token，占全文 39.4%，可省 1,691 token
```

## 读取计划：该读哪几行

光说"2,791 token"没用，于是有了 `plan`：

```powershell
node src/cli.js plan .\spec.md --budget 1200
```

```
读取计划 · spec.md
文件  : spec.md · 11.6 KB · 3,640 token
预算  : 1,200 token（value 模式）
选中  : 7 段 · 898 token（覆盖 24.7%）
省下  : 2,742 token（75.3%） · 首次读取 ¥0.0036 → ¥0.0009，省 ¥0.0027
重复  : 4 组 / 28 段，冗余 1,715 token（61.4%），已排除
范围  : 31–40、49–54、135–150、174–189、197–220、258–263

 #     行号  token  理由       标题
--  -------  -----  ---------  -----------------------------------------
 1    31–40     97  结构/代码  ### 方式一：装进 DSH（给使用者）
 2   135–150    178  结构/代码  ## 阈值
 3   174–189    254  结构/代码  ### 已接好：`token_gate` 工具（DSH 插件）
```

`read` 则直接按计划输出内容，可以当"受控版的 cat"：

```powershell
node src/cli.js read .\spec.md --budget 1200
```

```
[token-gate] spec.md · 7 段 / 6 个区间 · 898/3,640 token（24.7%）
   31| ### 方式一：装进 DSH（给使用者）
   32| 在 DSH 的 Plugins → Add plugin 里填：
   ...
[token-gate] 已省略 18 段（2,742 token），其中 5 段为重复内容；用 tokengate plan 可看完整分段
```

**评分逻辑**（`--mode value`，默认）：结构（标题）+2、代码 +1、表格 +2、开头 +2、前 20% +1、重复 −10。
嫌太聪明就用 `--mode head`，老老实实从开头顺读。

### 重复内容检测

规范化（去空白、去列表符号、统一大小写）后**完全相同**的段落会被统计出来。这不是小事：本仓的示例文档 61.4% 的内容是重复的，`meter` 会直接告诉你"实际信息量只有 1,076 token"。

保守起见只做整段精确比对，不做模糊相似度——宁可漏报，也不把不同的内容说成重复。

## 上传即测算（任意大小）

左侧栏「Token 测量预警」面板里可以直接拖文件、或粘贴本机路径，立刻得到：token 数、三档费用、
"建议只读哪几行"、重复内容占比。**文件只在本机处理，不上传、不落盘。**

三档测量策略，大小不再是障碍：

| 输入 | 策略 | 实测 |
|---|---|---|
| ≤ 8 MB | 流式精确计数（不整文件读入内存） | 2,791 token，毫秒级 |
| > 8 MB（上传或路径） | 32 个均匀窗口采样外推 | 50.8 MB → 15.2 M token，1.2 秒 |
| 任意大小（路径模式） | 可强制精确（流式，慢但准） | 118 MB 精确约 12 秒 |

**上传不再受内存限制**：≤16MB 走普通上传；更大的文件由浏览器直接以字节流发送
（`POST /api/measure-stream`），宿主流式落盘再测量，上限 2GB，渲染进程全程不持有整个文件。

| 类型 | 精度 | 依据 |
|---|---|---|
| 文本（md/txt/json/代码…） | 精确或 ±1% | 官方 tokenizer.json |
| docx / pptx / xlsx / epub | **精确** | 自带 ZIP+XML 解析，抽出正文再计数 |
| PDF（文本层） | **精确** | 解 FlateDecode + 提取 `Tj/TJ`；扫描件/嵌入字体会标「不可靠」 |
| 图片（png/jpeg/gif/webp） | 估算 | 官方规则：缩放到 ≈1300×1300，单张上限 1024 token |
| 音频 / 视频 | 粗估 | 读容器头得时长 → 语速估转写 token + ASR 费用（0.39 元/小时） |

对应的本地接口是 `POST /plugins/dsh-token-gate/api/measure`（传 `base64` 或 `path`），同一台机器上任何脚本也能调：

```powershell
curl.exe -X POST http://127.0.0.1:3505/plugins/dsh-token-gate/api/measure `
  -H "content-type: application/json" `
  -d '{\"path\":\"D:\\\\docs\\\\big.txt\",\"mode\":\"auto\"}'
```

## 阈值怎么改

三条路，随便挑一条：

1. **面板里改**：左侧栏「Token 测量预警」→ 展开「阈值设置」→ 填 token 与花费阈值 → 保存（立即生效）
2. **命令行改**：
   ```powershell
   node src/cli.js limits                                   # 看当前值 + 来源
   node src/cli.js limits --warn 8000 --block 200000         # 只按 token
   node src/cli.js limits --warn 8000 --block 200000 --cost-warn 0.05 --cost-block 0.5
   node src/cli.js limits --cost-warn 0                     # 关闭花费阈值
   node src/cli.js limits --profile chat --warn 4000 --block 30000
   ```
3. **手改文件**：`%LOCALAPPDATA%\token-gate\limits.json`（结构同 `data/limits.json`）

**两套阈值并存，任一条越线都会触发**：

| 维度 | 看什么 | 举例 |
|---|---|---|
| token | 整份文件的 token 数 | 超过 8,000 → 弹确认；超过 200,000 → 拒绝 |
| 花费 | 「首次读取」的预估金额（按当前会话模型与时段） | 超过 ¥0.05 → 弹确认；超过 ¥0.5 → 拒绝 |

花费阈值留空或填 `0` 表示**不启用**，只看 token。

**优先级**：用户目录的 `limits.json` > 插件配置 `cordis.patch.yml` 里的 `warnTokens`/`blockTokens` > 包内 `data/limits.json` > 内置默认。
改一个档位不会清掉其它档位；写了非法值（比如 block < warn、花费硬阈值 < 预警线）会被拒绝并报错。

## 为什么是「三档报价」

同一份文本，费用完全取决于两件事：**当时是不是高峰**、**这份内容会不会一直躺在上下文里**。

| 项目 | 含义 |
|---|---|
| 首次读取（缓存未命中） | 真的把它送进模型那一瞬间的价钱 |
| 常驻上下文（N 轮 × 命中价） | 读进来之后，后续每轮对话都会重新计费的那部分，命中价只有未命中的 1/50 |
| 最坏情况 | 高峰 + 全程不命中（缓存被逐出） |

`--turns`（默认 20）就是「你打算让这段内容在对话里留多久」。这就是为什么「读一次不贵，贵的是它一直躺着」。

## 命令

| 命令 | 用途 | 退出码 |
|---|---|---|
| `count <文件\|->` | 只算 token，适合管道/脚本 | 0/1/2 |
| `meter <文件\|目录…>` | 分段 + 三档报价 + 裁定 | 0/1/2 |
| `plan <文件>` | **读取计划**：预算内该读哪几行、为什么 | 0 |
| `read <文件>` | **受控读取**：只输出计划内的片段（带行号） | 0 |
| `guard <文件\|->` | 纯闸门，默认只打一行结论 | 0/1/2 |
| `stats` | 账本汇总（`--today` / `--since` / `--until`） | 0 |
| `price` | 当前价格表 + 此刻属于高峰还是空闲 | 0 |
| `info` | tokenizer / 配置 / 账本路径自检 | 0 |
| `calibrate` | 用真实 API 校准本地计数（需 key） | 0/1/3 |
| `selftest` | 内置金标准与算术自检（11 项） | 0/1 |

**退出码**：`0` 放行 · `1` 预警 · `2` 拦截 · `3` 出错。
`--force` 可以在 `block` 时强行放行，但账本会记 `forced: true`。

> Windows 提示：`node src/cli.js meter x.md --json > out.json` 在 PowerShell 5.1 下会写成 UTF-16。
> 用 `--json --out out.json`（工具自己按 UTF-8 无 BOM 写），或者 `| Set-Content -Encoding utf8`。

## 性能（本机实测，Node 24 / Windows）

| 场景 | 耗时 |
|---|---|
| 加载词表（一次性，每个进程） | ~185 ms |
| 5 MB 中文文档 → 266 万 token | ~1.5 s（含启动与分段） |
| 纯计数吞吐 | ~5 MB/s |

目录扫描默认跳过 `node_modules/.git/dist/build/target/__pycache__` 等，单文件超过 `--max-file-mb`（默认 32）跳过。

## 阈值

`data/limits.json`：

```json
{ "profiles": {
    "chat":  { "warn_tokens": 8000,   "block_tokens": 60000  },
    "agent": { "warn_tokens": 20000,  "block_tokens": 200000 },
    "batch": { "warn_tokens": 100000, "block_tokens": 900000 }
} }
```

另有两个硬约束不依赖配置：token 数超过模型上下文（100 万）直接 `block`；`--budget` 给定的当日预算不够也会 `block`。

`--budget 2.00` 会先读账本算今天已经花了多少，剩余不够就把这次读拦下来——这才是「防超额」而不是「事后心疼」。

## JSON 契约（`--json`，schema: 1）

```jsonc
{
  "schema": 1, "tool": "token-gate", "version": "0.1.0",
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

目录模式额外有 `"mode": "directory"`、`files[]`（按 token 降序）、`file_count`、`skipped`。

## 让 agent 先过闸门

### 已接好：`token_gate` 工具（DSH 插件）

`index.js` 是这个包的插件入口，把测量能力注册成模型可调用的 `token_gate` 工具。安装方法见上文「安装」，改代码后重新启用一次插件即生效。

模型侧只有一个入口：

```text
token_gate(path="D:/docs/spec.md")                   # 单文件：分段 + 三档报价 + 裁定
token_gate(path="D:/project", max_sections=10)       # 目录：按文件排序
token_gate(path="D:/big.json", enforce=true)         # 判 block 时让调用直接失败
```

返回内容按 token 降序排列最贵的段落，并附一句建议（「读第 N、M 段即可覆盖 40% 内容」）。每次调用都会写进同一本账本，`tokengate stats` 能看到 agent 侧的读取记录（`kind: "agent_tool"`）。

插件配置在 `cordis.patch.yml`：`defaultModel` / `turns` / `maxSections` / `budget` / `projectDir`。

### 没装插件也能用：CLI 闸门

1. **规则式**：在 `AGENTS.md` 里写一句——「读取任何 >100KB 或不确定大小的文件前，先跑 `node src/cli.js guard <file> --json`」。
2. **包装式**：用 `guard` 的退出码做硬门，脚本里 `if ($LASTEXITCODE -eq 2) { 只读摘要 }`。

配套的读取姿势：`warn` 时用报告里的分段表挑 2–3 段读，而不是整份读。

## 用真实 API 校准

本地计数只算「文本本身的 token」，不包含 system prompt、工具 schema、消息包装。要把它校准到 API 的 `usage.prompt_tokens`，用**差分法**：

```powershell
$env:DEEPSEEK_API_KEY = "sk-..."     # 或者写进 .local\key.txt（不会被打出来）
node src/cli.js calibrate
```

它对 8 类样本（中文散文 / 英文技术 / 中英混排 / 代码 / 表格 / 数字 / 长段落 / 标点密集）各发一次极短请求，用「样本 prompt_tokens − 单字符基线」得到真值，逐条和本地结果比。一次成本约几百 token。

### 实测结果（2026-11-30，deepseek-flash）

```
样本           字符   本地  API  差值  误差
中文散文         67   34  34   +0  0.00%
英文技术         162  36  36   +0  0.00%
中英混排         98   38  38   +0  0.00%
代码片段         119  48  48   +0  0.00%
Markdown 表格    118  64  64   +0  0.00%
数字与日期       68   44  44   +0  0.00%
长段落(重复结构)  168  95  95   +0  0.00%
标点密集         37   21  21   +0  0.00%
平均绝对误差: 0.00%
```

**结论：本地计数与 API 的 `usage.prompt_tokens` 逐条一致**，可以直接当计价依据。
（换模型或换 tokenizer 后需要重跑；这只证明"文本本体"的计数一致，不含模板开销。）

## 价格维护

`data/prices.json`，改数字即可，无需改代码：

```json
"peak_hours": { "weekdays": [1,2,3,4,5],
                "windows": [["09:00","12:00"],["14:00","18:00"]],
                "holidays": ["2027-01-01"] }
```

- 时间按北京时间判峰谷，节假日写进 `holidays`（当天全天算空闲）。
- 当前表更新于 **2026-11-30**，来源见文件里的 `source`。
- 面板里的「费用估算」是**全部模型 × 全部时段**的矩阵（flash / v4-pro × 空闲 / 高峰），
  当前时段那一行会高亮。

### 关于货币与第三方网关

本工具的价格表来自 **DeepSeek 官方文档**，单位是**人民币（元）**。
如果你通过 **OpenRouter** 等第三方网关调用，计费是网关自己的**美元**报价，可能还带加价——
这时把 `data/prices.json` 的 `currency` 改成 `"USD"`，并把两份模型的价格换成网关的报价即可
（面板会自动显示 `$`）。tokenizer 本身不受网关影响：它来自 DeepSeek 官方 CDN，
第三方网关计费时用的也是同一个分词结果。

## 安装与分发

包里自带核心代码，不依赖任何外部目录，因此三种装法都能跑：

```powershell
# 1) 本地目录（开发）：DSH 的 Plugins → Add plugin 或 plugin_manager install_bundle
# 2) 打包成 tarball 给别人
npm pack                      # 生成 dsh-token-gate-<version>.tgz（约 40KB，不含词表）
# 3) 发到 npm 后，任何人：Plugins → Add plugin → dsh-token-gate
npm publish --access public
```

发布前跑一次自检，它会检查包内闭环、是否误带 DeepSeek 词表、有无包外引用：

```powershell
node tools/check-pack.mjs     # 已挂在 prepublishOnly 上
```

## 数据存在哪

| 内容 | 位置 |
|---|---|
| tokenizer 缓存 | `%LOCALAPPDATA%\token-gate\tokenizer.json`（macOS/Linux 用标准数据目录） |
| 账本 | 同目录 `ledger.jsonl` |
| 价格表/阈值覆盖 | 同目录放同名 `prices.json` / `limits.json` 即生效 |
| 整体搬家 | 设置 `TOKENGATE_HOME` 指向任意可写目录 |

记账失败（例如沙箱/只读盘）只警告一次，**不会让测量失败**。

## 已知限制

1. **本地数字是下界**，不含模型侧的提示词模板开销（system prompt、工具 schema、消息包装）。文本本体的计数已实测**与 API 逐条一致（8 类样本，误差 0.00%）**。
2. **只处理纯文本**。PDF / Office / 图片会被识别为二进制并拒绝——先用文档解析转换（那本身也是计费项）。
3. **缓存命中是估计**。DeepSeek 按前缀自动命中，同一文件第二次读基本命中；工具按「命中」算常驻成本，最坏情况一列给的是「全程不命中」。
4. **分词版本耦合**。换模型/换 tokenizer 后要重跑 `selftest` 和 `calibrate`。
5. 目录模式默认跳过 `node_modules/.git/dist/build` 等目录，单文件超过 `--max-file-mb`（默认 32）跳过。

## 自检

```powershell
node src/selftest.js     # 11 项：金标准 id 序列、峰谷判定、费用算术、分段策略
```
