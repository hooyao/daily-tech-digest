# 晨间技术简报 · Daily Tech Digest

每天 UTC+8 08:00 触发。12 个 RSS、Atom 和 HN 数据源 → 本地去重与限流 → Copilot 编辑 → 校验 → 全量静态渲染 → GitHub Pages。无数据库、外部字体或前端构建器。源实测和 CLI 限制见 [docs/probe.md](docs/probe.md)。

## 开发

使用 Node.js 24（建议最新补丁版本），从仓库根目录运行：

```sh
npm ci --ignore-scripts
npm test                         # 离线合成数据，不调用 Copilot
npm run probe                    # 联网检查 → data/probe.json
node scripts/fetch_feeds.mjs --days 7
node scripts/fetch_feeds.mjs --days 7 --state data/pending-state.json --no-mark-seen --out data/repeat.json
```

`--state` 指定只读状态（默认 `archive/state.json`）。默认输出 `data/candidates.json` 和临时 `data/pending-state.json`；`--no-mark-seen` 或 `--dry-run` 只写候选，不替换临时状态。第二次可以看到此前因限流暂缓的不同条目。定时首次回看 7 天，之后按源回看至少 48 小时、重叠 6 小时；手动 `days` 为 1–90 天。Feed 可回溯长度有限。状态仅保存近 90 天 URL/条目 ID 的散列及各源缓存头。

有候选时，以下第一条会使用已登录的 Copilot CLI（固定 `@github/copilot@1.0.124-3`），**会消耗额度**。工作目录中的 `archive/` 是可丢弃的本地副本，不要在正式归档分支上直接试验。

```sh
node scripts/summarize.mjs      # stdin → 编辑决策 data/summary.json
node scripts/build_digest.mjs   # 校验、按 ID 回填，写入本地 archive/digests/；全过滤则跳过
node scripts/render_site.mjs    # 仅用已有 JSON，生成 dist/
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

- `feeds.json`：来源、优先级、配额。`config.json`：窗口、长度、分类、模型及软预算。`prompts/digest.md`：编辑取舍。正文只采用 Feed 提供的片段，不抓取付费原文。公开简报需回到原文核实。
- `scripts/render_site.mjs` 和 `assets/`：页面及主题。`dist/index.html` 直接显示最新一期，`digests/YYYY-MM-DD/` 为固定链接，`archive/` 按月份倒序排列，支持多词组合检索。通过 HTTP 预览，不要用 file:// 测试搜索。
- `archive` 是没有 main 历史的独立分支；只保存 `state.json` 和按日 JSON。首页 KPI 中采集、过滤和新增数为本次执行，本期总数含同日已发布的内容。无候选不调用模型；零入选不发布；过半源失败、模型或校验异常时停止。仅在成功渲染新刊后一起提交快照与状态，失败时不推进缓存。零入选下次可能重新评估。

## 首发与轮换

1. 以个人账号创建公开 GitHub 仓库，推送 `main`。在 Settings → Pages 选择 **GitHub Actions**（API `build_type=workflow`）。GitHub Free 私有仓库不支持 Pages；公开仓库的归档及 Actions 诊断工件不要存放私密内容。
2. 在 [GitHub 官方令牌页](https://github.com/settings/personal-access-tokens/new?name=daily-tech-digest-copilot&description=Copilot+CLI+requests+for+Daily+Tech+Digest+Actions&target_name=hooyao&expires_in=90&copilot_requests=write) 核对个人 Resource owner，仅授予账户权限 **Copilot requests: Read and write**，不添加仓库权限。默认 90 天，以 GitHub 显示期限为准，提前 7 天提醒。不要把令牌粘贴到聊天、文件或命令参数中。
3. `gh secret list` 先核对已有名称。确认需要新增或轮换后，在本机 PowerShell 7 运行以下命令，交互输入隐藏；最后只核对名称及更新时间。轮换后先试跑，再撤销旧令牌。

```powershell
Read-Host 'Copilot PAT' -AsSecureString | ConvertFrom-SecureString -AsPlainText | gh secret set COPILOT_GITHUB_TOKEN -R hooyao/daily-tech-digest
gh secret list -R hooyao/daily-tech-digest
```

4. 从仓库目录运行。先等预览通过，下载 `diagnostics` 核查内容，再执行正式运行。两次生成都会使用额度；试跑不改归档、不部署。诊断保留 3 天，含截断候选、阶段结果及可用的预览，不含模型会话。

```sh
gh workflow run daily-digest.yml -f days=7 -f dry_run=true
gh run list --workflow daily-digest.yml --limit 3
gh run watch RUN_ID --exit-status
gh run download RUN_ID -n diagnostics -D data/diagnostics
# 仅在确认预览后：
gh workflow run daily-digest.yml -f days=7 -f dry_run=false
# 核对新 RUN_ID 并 watch，再查看远端归档和站点
gh api 'repos/{owner}/{repo}/contents/digests?ref=archive' --jq '.[-1].name'
gh api 'repos/{owner}/{repo}/contents/state.json?ref=archive' --jq .sha
gh api 'repos/{owner}/{repo}/pages' --jq .html_url
```

## 运维

- `build` 只有读取权限，PAT 只传给编辑步骤。`persist` 单独取得写权限并校验归档基线，普通 push，不强推；`deploy` 独占 Pages 和 OIDC 权限。运行串行化。整点任务可能排队，定期检查定时工作流是否被 GitHub 停用。
- **改样式 / 部署失败**：已有归档时执行 `gh workflow run daily-digest.yml -f rebuild_only=true`，跳过采集、模型及归档写入。可加 `-f dry_run=true` 仅预览。首次无归档时不能重建。
- **迁移组织**：迁移 `main` 和 `archive` 两个分支，检查组织的 Actions、PAT、Copilot、Pages 计划及环境审批规则。重新设置 Pages 和 Secret，核对令牌的个人所有者、更新本页示例及请求 User-Agent。页面使用相对路径，重建后验证新项目子路径。
