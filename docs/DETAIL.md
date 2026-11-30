# 读取前的 token 闸门

这个插件给 agent 增加一个 `token_gate` 工具：在把文件交给模型之前，先算出它会占多少 token、要花多少钱，并给出 `allow` / `warn` / `block` 的判定。

## 它解决什么

大模型每次重建上下文都会按输入 token 重新计费。一份没读过的大小、几十万 token 的文档被整份塞进上下文，第一次贵，后面每一轮都还要继续付「携带费」——而且往往根本用不上全部内容。

`token_gate` 把这件事提前到读之前：

- **token 数**：用 DeepSeek 官方 `tokenizer.json`（byte-level BPE，词表 128000）在本地精确计数，不联网、不调 API、不花钱。
- **分段占比**：Markdown 按标题、纯文本按段落切分，告诉你钱主要花在哪几段。
- **三档报价**：首次读取（缓存未命中）、携带 N 轮（缓存命中价）、最坏情况（高峰且全程不命中）。
- **判定**：超过预警线记 `warn`，超过硬阈值、超过模型上下文、或超出当日预算记 `block`。

## 怎么用

模型侧只有一个工具：

```
token_gate(path: "D:/docs/spec.md")                        # 单文件
token_gate(path: "D:/docs/spec.md", budget: 1200)          # 附带预算内的读取计划
token_gate(path: "D:/project", max_sections: 10)           # 目录，按文件排序
token_gate(path: "D:/big.json", enforce: true)             # 判 block 时让调用直接失败
```

返回值里最重要的两样：

- `plan.ranges`：预算内该读的行号区间，例如 `[[31,40],[135,150]]`，模型可以照着读；
- `duplicates`：规范化后完全相同的段落统计，告诉你多少 token 是纯冗余。

典型流程：先 `token_gate` 拿 plan → 只读那几个区间 → 需要细节再补读。

## 参数

| 参数 | 说明 |
|---|---|
| `path` | 必填。文件或目录。 |
| `turns` | 这份内容预计在上下文里留多少轮，默认取插件配置（20）。 |
| `model` | `deepseek-flash`（默认）或 `deepseek-v4-pro`。 |
| `max_sections` | 返回多少段/多少个文件，默认 8。 |
| `enforce` | 为 `true` 时，判定 `block` 会让调用失败而不是返回数据。 |

## 配置

`cordis.patch.yml` 里的 `config`：

```yaml
config:
  defaultModel: deepseek-flash
  turns: 20
  maxSections: 8
  budget: 2.0          # 可选，当日预算（元）
  projectDir: D:/path/to/dsh-token-gate   # 可选，token-gate 源码目录
```

`judge` 逻辑与阈值在 token-gate 项目的 `data/limits.json`，价格表在 `data/prices.json`。

## 限制

- 只测「文本本身的 token」，不含 system prompt、工具 schema 与消息包装，因此是**下界**。用 token-gate 项目的 `calibrate` 命令可以对真实 API 校准到 1% 以内。
- 只处理纯文本。PDF / Office / 图片会被识别为二进制并直接判定 `block`。
- 缓存命中是估计值：同一前缀第二次读取通常命中；「最坏情况」一列给的是全程不命中的价格。
- 价格随时段与模型版本变化，`data/prices.json` 里记录了抓取日期与来源，可自行修改。
