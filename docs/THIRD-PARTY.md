# 第三方资产与许可说明

本项目代码以 MIT 许可发布（见根目录 `LICENSE`）。这里说明它**不包含**什么，以及为什么。

## DeepSeek tokenizer

- `data/tokenizer.json` **不在本仓库、也不在发布包里**（`package.json` 的 `files` 明确排除）。
- 首次运行时从 DeepSeek 官方 CDN 下载：
  `https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip`
- 下载后校验固定的 SHA-256：`89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614`
  （6,367,096 字节），校验不通过则拒绝使用。
- 该校验值定义在 `src/tokenizer-source.js`，任何人都可以核对。

**为什么这么做**：词表是 DeepSeek 的资产，随包分发属于再分发。改为「首次下载 + 固定指纹校验」后，
既不需要再分发，也能保证任何一次运行用的词表都是官方原件。

## 词表更新

如果 DeepSeek 更换了 tokenizer：

1. `node src/cli.js check-update` 会检测到官方归档的字节数变化；
2. 升级插件（携带新的 SHA-256 常量），或自行核对新文件后用 `--tokenizer <路径>` 指定；
3. 升级后跑 `node src/cli.js calibrate --extended` 复核 26 类样本，确认仍与 API 一致。

## 价格数据

`data/prices.json` 是人工维护的价格快照（含抓取日期与来源链接），不是官方 API 的实时报价。
账单以 DeepSeek 官方为准；走第三方网关（如 OpenRouter）时请自行替换为网关的货币与报价。
