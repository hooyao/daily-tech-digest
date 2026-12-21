# 技术晨报 · Agent 工作约定

中文技术链接黄页，不是仪表盘。头版保留领读、值得一读、社区短波。往期日期不加箭头；采集说明收进 ⓘ，不能把模型状态、KPI 或空字段放进阅读流。页头可切换推荐、本期全部和有文章的分类。各页统一中文主标题、来源原标题副标题，缺译时只显示原题。搜索覆盖中英文标题、Luna 分词、导读和标签。与维护者使用中文，区分实测和未验证结果。

## 数据所有权

- Node.js 24、ESM，前端原生 HTML/CSS/JS，无服务端、外部 CDN 或打包器。`main` 只放代码、模板、配置和合成测试。`archive/`、`dist/`、`data/`、`.env` 永不提交到 main。
- 远端独立 `archive` 分支以 UTC+8 收录月份分片。只有抓取脚本可以更新 `cache/YYYY/MM.json`、`status/YYYY/MM.json` 和 `state.json`。缓存只保存来源事实，不写 AI 分类、评分、编辑记录。按 URL 与源内标识跨月去重。保留历史，不能按 RSS 当前列表删除旧记录。
- `feeds.json` 保持来源 ID 稳定。HN 每次同步仅一次请求。只取标题及订阅源的短摘要，不访问文章页面或导入全文字段。新增来源先核查格式、跳转、日期及缓存头。
- `npm run translate` 对所有文章（含未入选链接）翻译标题和分词，只写 `translations/YYYY/MM.json`。使用 Copilot ACP 实时发现可用 GPT Luna 最高版本，不得锁定版本或静默回退到其他模型。译题按源标题哈希增量更新。
- Copilot 仅输出按候选 ID 关联的编辑注释。`npm run enrich` 只写 `enrichment/YYYY/MM.json`；禁止回写 cache、抓取状态或 URL。模型失败不阻塞独立的 RSS 同步。拒绝重复/未知 ID、非法字段和非 HTTP(S) 链接。删除或重生成增强信息前先确认。
- `npm run render` 只读 JSON，生成 manifest、月度搜索索引和站点，不能调用模型或抓取。浏览器用白名单字段按 ID 合并，外部数据只作文本，不能使用 innerHTML。改版只改 `web/` 和构建脚本，不手改 `dist/`。SQLite 仅供一次性迁移，不能作为运行时输入。
- 公开仓库：不读取或打印 PAT，不写入文件、参数、日志或工件。Copilot 隔离运行，不授予工具或仓库写入权限。未获授权不消耗模型额度、不推送部署。Git 归档禁止强推。

## 开发验收

先看 `git status -sb`、`package.json`。`npm ci --ignore-scripts`，`npm test` 离线测试；`npm run probe` 联网检查；`npm run sync` 更新本地缓存；`npm run prototype` 生成 `data/morning/preview.html`。`dry_run` 不改远端；改样式用 `rebuild_only`。

采集改动覆盖单源错误、304、跨源/跨月去重、同日追加；增强改动确认 RSS 文件字节不变；页面改动用真实样本检查子路径、搜索、手机、主题、转义和无增强降级。发布前检查 actionlint、诊断脱敏和预览，更新 README 中的命令和限制。
