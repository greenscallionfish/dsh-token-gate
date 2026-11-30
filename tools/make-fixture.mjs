// Generate a realistic multi-section markdown fixture (~40KB) for demo/tests.
import fs from "node:fs";

const parts = [];
parts.push("# 产品需求文档：批量导入与成本控制\n");
parts.push(`
## 1. 背景

线上客服系统需要在一次会话里同时处理订单查询、退款审核与知识库检索。过去的实现把历史工单整份塞进上下文，
单次请求的输入 token 一度冲到 30 万以上，月底账单出现了无法归因的尖峰。

本文档记录改造方案：在把任何文本交给模型之前，先过一道"计量闸门"，给出 token 数、分段占比与预估费用，
只有通过阈值才允许读取。

## 2. 目标

| 指标 | 现状 | 目标 |
| --- | --- | --- |
| 单次请求输入 token 中位数 | 82,000 | 12,000 |
| 无法归因的调用占比 | 23% | < 2% |
| 大文件误读次数 / 周 | 17 | 0 |
| 每千次会话成本 | ¥46.20 | ¥18.00 |

## 3. 术语

- **预分词（pre-tokenization）**：在 BPE 合并之前，把文本切成候选片段。
- **缓存命中**：同一前缀再次出现时按命中价计费，价格只有未命中的五十分之一。
- **常驻成本**：一段内容读入上下文后，在后续每一轮对话中都会被重新计费的那部分开销。
`);

for (let i = 1; i <= 8; i++) {
  parts.push(`
## 4.${i} 场景 ${i}：批量工单导入

### 4.${i}.1 输入形态

用户在客户端拖入一个 CSV 或 XLSX，单文件通常在 2MB 到 9MB 之间。转换后的纯文本包含表头、上万行数据，
以及若干列的长文本字段（客户描述、处理备注）。

### 4.${i}.2 处理策略

先做二进制与编码探测，再按表头切分列，只把抽样行与列统计送入模型；完整数据留在本地，
由脚本做确定性汇总。

\`\`\`js
// 采样而不是全量读取：只把前 N 行和列统计交给模型
const sample = rows.slice(0, 30).map((r) => r.join(",")).join("\\n");
const columns = Object.keys(rows[0]).map((k) => ({
  name: k,
  nonEmpty: rows.filter((r) => String(r[k] ?? "").trim()).length,
}));
\`\`\`

### 4.${i}.3 验收

- 抽样 30 行后，模型对字段语义的判断与全量读取一致率 ≥ 95%；
- 单文件处理成本从 ¥0.31 降到 ¥0.02 以下；
- 出现超长单元格时，报告里单独列出该列的最大长度与 token 占比。
`);
}

parts.push(`
## 5. 风险

1. 分词精度依赖 tokenizer 版本，升级模型后必须重新校准。
2. 价格随时段浮动，账单归因需要记录当时的价格窗口。
3. 二进制文件与扫描版 PDF 不能直接计数，必须先走文档解析。
4. 过度抽样可能漏掉长尾异常值，抽样比例需要按场景配置。
`);

parts.push(`
## 附录 A：常见错误

### A.1 直接读取整个目录

递归读取一个包含依赖包的项目目录，会把 node_modules 里的所有 README 与许可证一起送进上下文。

### A.2 用字符数估算 token

中文、代码、表格的换算比例差异很大，字符数估算的误差可以达到三成以上。
`);

const out = parts.join("\n");
const target = new URL("../test/fixtures/sample-doc.md", import.meta.url);
fs.mkdirSync(new URL("../test/fixtures/", import.meta.url), { recursive: true });
fs.writeFileSync(target, out, "utf8");
console.log(`wrote sample-doc.md ${out.length} chars`);
