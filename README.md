# [技术晨报](https://hooyao.github.io/daily-tech-digest/)

订阅源只提供链接和短摘要，中文导读是独立的编辑层。浏览器打开同一份 HTML，根据日期读取月度 JSON。首页默认「推荐」，可切换「本期全部」或本期有内容的分类。推荐、目录与搜索均以中文译题为主标题、英文原题为副标题；原题、译题、中文分词、简介与标签都参与搜索。同一期译题未齐时统一显示原标题，全部就绪后再切换为双语，避免中英文混排。`?view=all` 始终打开最新一期全部链接，`?view=all&date=2026-12-21` 指向指定日期。无外部 CDN、数据库服务或前端打包器。

## 本地阅读和改版

Node.js 24，仓库根目录运行。新克隆建议先把线上归档取到本地空目录（以下用 Git Bash；已有本地数据先备份）。

```sh
npm ci --ignore-scripts
npm test                            # 离线合成测试
git fetch origin archive
mkdir archive && git archive FETCH_HEAD | tar -x -C archive
npm run prototype                   # 双击 data/morning/preview.html 可离线阅读
npm run render                      # 从 JSON 重建 dist/，不调用模型或 RSS
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

打开 http://127.0.0.1:8080/ 。修改 `web/index.html`、`web/paper.css`、`web/paper.js` 后再执行 `npm run render`。改版 PR 合并到 main 后运行 `gh workflow run daily-digest.yml -f rebuild_only=true`。旧 `archive/`、`digests/YYYY-MM-DD/` 路径会转到新入口。

## 数据与权限

`archive` 是独立无父分支。本地 `archive/` 为副本，**不要把它或密钥提交到 main**。源和仓库均公开。

| 文件 | 唯一写入者 | 内容 |
| --- | --- | --- |
| `cache/YYYY/MM.json` | RSS 同步 | 首次收录日、原文、来源、短摘要、讨论、去重标识 |
| `status/YYYY/MM.json`、`state.json` | RSS 同步 | 当日来源状态与各源 HTTP 验证器、成功时间 |
| `translations/YYYY/MM.json` | 翻译任务 | 每篇的中文译题、检索分词、原标题哈希和实际模型；不受选文影响 |
| `enrichment/YYYY/MM.json` | 编辑任务 | 按文章 ID 关联的导读、选题和标签等；可缺省 |
| `dist/manifest.json` 和带内容散列的月度文件 | 构建 | 最新一期、日期、可公开字段、预计算搜索索引；随时可重建 |

- **同步**：`npm run sync`。首次回看 7 天，之后按来源至少 48 小时并与上次成功时间重叠 6 小时。`--days 1` 至 `--days 90` 可覆盖。以 UTC+8 收录日归档，同日追加，按 URL 与源内 ID 跨月去重。忽略全文字段，不抓文章页，短摘要默认最多 320 字符。过半源失败时不提交。`npm run probe` 仅检查连通性；首次样本见 [docs/probe.md](docs/probe.md)。
- **全量标题翻译**：`npm run translate` 按月扫描，默认补齐整个历史库，也可指定 `-- --date 2026-12-21`。不受选题和来源配额限制；只发送短编号和原标题，分批生成中文标题及分词。纯专名及版本号没有通行中文译名时逐字保留原题，仍生成分词并视为完成，不因缺少汉字阻塞整期；无汉字的输出必须匹配原标题哈希，不能改写成另一条英文标题。已翻译且原标题未改变的文章不重复调用。批次缺项、编号重复、无可用 Luna 或响应模型不符时停止，不发布半批数据；字段校验失败会报告对应短编号，不输出完整模型响应。
- **模型选择**：翻译及编辑都在实际调用前用 Copilot CLI 的 ACP `session/new` 获取账号当前可用的 GPT Luna 列表，按数字版本选最新，不使用 `auto`。固定的是 CLI 工具版本，不是模型版本。更换模型版本不会导致历史译题自动重算。两种任务都可能消耗额度。
- **可选中文编辑**：`npm run enrich -- --date 2026-12-21`，默认最新一期。需已登录的 `@github/copilot@1.0.124-3`，会使用额度。只处理尚无注释的链接；预算不足的下次可继续，未推荐条目只在注释中记为跳过，不删除原文。模型或校验失败不修改月度文件。`feeds.json` 定义来源、配额和默认分类；`config.json` 定义模型、预算与窗口；`prompts/digest.md` 定义编辑要求。
- **试跑**：`npm run sync -- --dry-run --dist data/preview`，`translate` 和 `enrich` 同样支持。只生成预览，Copilot 试跑仍可能计费。`--archive` 指定本地归档目录；独立构建可用 `npm run render -- --out data/preview`。临时文件逐个原子替换，请勿并行写本地副本。
- **迁移**：旧版 SQLite 已退役。需要从原版备份恢复时可用 `node scripts/migrate_sqlite.mjs old.sqlite empty-directory [--notes notes.json]`，只读原库，校验标识和 JSON 往返结果。不覆盖现有归档；不明确的收录日期会中止迁移。

## Actions 与 Pages

GitHub Pages 选择 GitHub Actions。每天北京时间 08:00 独立同步 RSS。仓库变量 `DIGEST_MODE=copilot` 时，08:10 补齐未翻译或原标题变动的文章，08:25 单独编辑头版。各流程失败不会覆盖已发布的 RSS。定时任务可能排队。`build` 只有读取权限，`persist` 检查基线后只提交对应目录，`deploy` 独占 Pages 和 OIDC 权限。归档更新使用单次非强制 push，工作流串行执行。

```sh
gh workflow run daily-digest.yml -f mode=rss -f days=7 -f dry_run=true
gh workflow run daily-digest.yml -f mode=translate -f dry_run=true
gh workflow run daily-digest.yml -f mode=copilot -f dry_run=true
gh run list --workflow daily-digest.yml --limit 3
gh run watch RUN_ID --exit-status
gh run download RUN_ID -n diagnostics -D data/diagnostics
# 核对预览后用相同参数去掉 dry_run，或只发布既有 JSON：
gh workflow run daily-digest.yml -f rebuild_only=true
```

[专用 Fine-grained PAT](https://github.com/settings/personal-access-tokens/new?name=daily-tech-digest-copilot&description=Copilot+CLI+requests+for+Daily+Tech+Digest+Actions&target_name=hooyao&expires_in=90&user_copilot_requests=read)：[官方说明](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)。选择个人 Resource owner、Account → Copilot requests，不加仓库写权限。轮换前先 `gh secret list`；确认后在本地终端用 `gh secret set COPILOT_GITHUB_TOKEN` 的隐藏提示输入。不要粘贴到聊天、文件或命令参数。验证新令牌后撤销旧令牌，按实际到期日前 7 天提醒。

迁移组织时同步迁移两分支，确认 Actions、PAT、Copilot、Pages 套餐和环境审批策略；更新请求 User-Agent、预填链接、Secret 与变量，重建验证新项目路径。
