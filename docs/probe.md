# 可行性实测 · 2026-12-21 15:23 UTC+8

Windows，Node 24.24.0，`npm run probe`。最终配置 12/12 HTTP 200，453 条有链接、日期和标题，24 小时内 28 条，7 天内 65 条（未跨源去重）。这些是 Feed 当前返回的样本，并非完整的七日回溯。E/L 表示响应含 ETag / Last-Modified，不保证下一次返回 304。

|源|格式|条数 / 7 天|正文中位字符|缓存|原始地址实测|
|---|---|---:|---:|---|---|
|Ahead of AI|RSS|20 / 1|34514|E|200|
|Interconnects|RSS|20 / 3|10693|E|200|
|Simon Willison entries|Atom|15 / 0|5584|L|200|
|Marc Brooker|RSS|170 / 0|6307|E+L|200|
|Airbnb|RSS|89 / 1|11922|E+L|200|
|Netflix|RSS|10 / 3|14387|—|200|
|Hillel Wayne|RSS|17 / 0|9522|E+L|200|
|Computer Things|RSS|30 / 0|4156|L|buttondown.email 302 → https://buttondown.com/hillelwayne/rss，已直连|
|Lobsters|RSS|25 / 25|8|E+L|200，25 个讨论链接，无结构化分数|
|Hacker News|Algolia JSON|17 / 17|0|—|原 https://hnrss.org/frontpage?points=100&comments=25 返回 502；另测备用源 200|
|Towards Data Science|RSS|20 / 12|265|L|原地址 301 → https://towardsdatascience.com/feed/，已直连|
|The Pragmatic Engineer|RSS|20 / 3|13233|E|200|

HN 一次只请求首页第一批，本次 30 条中的 20 条，按分数 ≥100、评论 ≥25 保留 17 条。不是原 hnrss 的等价历史集。Lobsters 的 Comments 文本和 HN 的标题不能当正文；支付提示可能只是推广语，按疑似而非确认处理。候选按 tier 限流，一手源保留更多上下文。不自动请求文章全文。Simon 全量备用 https://simonwillison.net/atom/everything/ 和 HN 官方 https://news.ycombinator.com/rss 未启用。

Copilot CLI 1.0.124-3 本机：`--max-ai-credits 5` 在调用前被拒绝，最低 30；`-p` 与管道同时用没有读到合成样本。单独将指令和数据整体从 stdin 传入，`-s --available-tools --deny-tool read write shell url memory` 等参数被接受，返回预期 `{"id":"sample_971"}`，用量记录确认 `gpt-6.2-sol`，单次输入 18221 token、输出 11 token。包含 CLI 上下文，不能用该样本推断正式费用。CLI 提供 `--reasoning-effort`，未指定。空工具列表被接受不等于已证明操作系统级沙箱；正式运行还需隔离工作目录和权限。未测 Linux Runner + Fine-grained PAT、实际日报用量或付费模型的批量输出质量。
