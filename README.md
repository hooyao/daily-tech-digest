# 晨间技术简报 · Daily Tech Digest

按日更新的技术链接黄页。**RSS / Atom / HN → SQLite → 静态站点**。默认不调用模型，不需要数据库服务、外部字体或前端框架。只取标题、链接和订阅源短摘要，不访问文章详情页。原始源实测见 [docs/probe.md](docs/probe.md)。

## 同步一次，反复改版

在项目根目录使用 Node.js 24（建议最新补丁版）：

```sh
npm ci --ignore-scripts
npm run sync -- --days 7     # 首次联网：去重入库 + 渲染 dist/
npm run render               # 后续只读 SQLite，不抓取、不调用 AI
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

打开 http://127.0.0.1:8080/ 。改 `templates/site.mjs`（页面结构）、`assets/style.css`（排版和主题）或 `assets/app.js`（交互）后，在另一终端运行 `npm run render` 并刷新。不要直接编辑 `dist/`。首页和历史固定链接共用模板；归档支持日期范围、分类及单篇多关键词搜索，筛选后直达原文。页头 ⓘ 显示过滤说明与源状态。

- `npm run sync`：按来源增量拉取，首次默认回看 7 天，之后至少回看 48 小时并保留 6 小时重叠。`--days 1` 至 `--days 90` 可覆盖。仅限 Feed 实际保留的数据；按收录日 UTC+8 归档，同日追加。
- `npm run sync -- --dry-run --dist data/preview`：渲染预览并回滚数据库。`--out data/candidates.json` 可另存短候选用于诊断，不是渲染输入。
- `npm run render -- --db archive/digest.sqlite --out data/preview`：只读指定数据库，换输出目录对比模板。`sync` 同样支持 `--db`。数据库不存在或没有可发布期数时，单独重建会明确失败。
- `npm test`：离线合成测试。`npm run probe`：联网检查各源，不修改数据库。

## 数据与编辑

单文件 `archive/digest.sqlite` 使用 Node 内置 `node:sqlite`。`articles` 保存规范 URL、标题、来源、短摘要、社区讨论、收录日和可选编辑结果；`identities` 映射 URL 与源内 GUID；`issues` 保存每日元数据；`feed_cache` 保存 ETag、Last-Modified 和同步窗口。数据库是唯一持久数据源。修改 `feeds.json` 时保持来源 ID 稳定；`config.json` 配置窗口、短摘要上限（默认 320 字符）、类别与模型预算。

同步以一个 SQLite 事务执行，直接从事务读取数据渲染。过半源失败、模型输出不合法或渲染失败时回滚。无新增不会创建空期。重复出现的文章只保留一次，后续收到的社区讨论可补回原条目。正式站点仅上传 `dist/`，数据库存于独立的 `archive` 分支根目录。**公开仓库的数据库也公开**，包括未入选链接，不存凭据或私密源。不要将数据库提交到 `main`。

- `rss`（默认）：按 `feeds.json` 指定分类直接收录，显示来源原标题及短摘要，不伪造中文编辑内容。
- `npm run sync -- --mode copilot`：需已登录的 `@github/copilot@1.0.124-3`，会消耗额度。仅对待处理链接按预算做中文筛选，已发布的链接不重复送审；预算暂缓项留在数据库，下次即使 HTTP 304 也可以处理。模型只返回候选 ID 和编辑内容，程序回填事实。失败不自动换模式。切换模式只影响新收录，不回写往期。

## GitHub Actions

个人 GitHub Free 账号使用公开仓库，Settings → Pages 选择 **GitHub Actions**。每日 UTC 00:00（北京时间 08:00）触发。`build` 读仓库、`persist` 仅提交 `digest.sqlite`、`deploy` 独占 Pages 和 OIDC 权限。首次无 `archive` 分支时创建无父提交的独立分支。线上以远端数据库为准，本地试验不会随 `main` 自动上传。

```sh
gh workflow run daily-digest.yml -f days=7 -f mode=rss -f dry_run=true
gh run list --workflow daily-digest.yml --limit 3
gh run watch RUN_ID --exit-status
gh run download RUN_ID -n diagnostics -D data/diagnostics
# 确认预览后首次发布
gh workflow run daily-digest.yml -f days=7 -f mode=rss -f dry_run=false
# 改版或部署失败重试：只读远端 SQLite，不更新归档
gh workflow run daily-digest.yml -f rebuild_only=true
gh api 'repos/{owner}/{repo}/contents/digest.sqlite?ref=archive' --jq .size
gh api 'repos/{owner}/{repo}/pages' --jq .html_url
```

本地需要线上数据时，确认不会覆盖自己的试验库，再从 `archive` 取回文件（在 Git Bash 下）：

```sh
git fetch origin archive
mkdir -p archive
git archive FETCH_HEAD digest.sqlite | tar -x -C archive
npm run render
```

### 可选：启用或轮换 Copilot

[创建专用 Fine-grained PAT](https://github.com/settings/personal-access-tokens/new?name=daily-tech-digest-copilot&description=Copilot+CLI+requests+for+Daily+Tech+Digest+Actions&target_name=hooyao&expires_in=90&user_copilot_requests=read)。按 [官方指南](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) 选择个人 Resource owner，在 Account 下选择 **Copilot requests**（若仅有 Read-only，保留该选项）。不添加仓库写权限。先检查现有 Secret；确认新增或轮换后在 PowerShell 7 隐藏输入，不写入 `.env`、命令参数或日志。

```powershell
gh secret list
Read-Host 'Copilot PAT' -AsSecureString | ConvertFrom-SecureString -AsPlainText | gh secret set COPILOT_GITHUB_TOKEN
gh secret list
```

用 `-f mode=copilot -f dry_run=true` 验证；要让定时任务使用 AI，设置仓库变量 `DIGEST_MODE=copilot`，否则为 `rss`。到期前 7 天轮换（默认 90 天，以 GitHub 为准），确认成功后撤销旧令牌。迁移组织时一并迁移两分支，核查 Actions、PAT、Copilot 和 Pages 策略，重设 Secret、变量、请求 User-Agent 与 Pages，再重建并验证新项目路径。
