import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import config from '../config.json' with { type: 'json' };
import { validate, itemsOf } from './build_digest.mjs';
import { localTime, writeJSON } from './lib/common.mjs';

const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const week = date => '星期' + '日一二三四五六'[new Date(date).getUTCDay()];
const link = (href, label) => `<a href="${esc(href)}">${esc(label)}</a>`;
const issue = (base, d) => `${base}digests/${d.date}/`;
const label = (en, zh) => `<div class="label">${en}</div><h2>${zh}</h2>`;
function layout(base, title, content) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · 晨间技术简报</title>
<script>try{const t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}</script>
<link rel="stylesheet" href="${base}assets/style.css"><script defer src="${base}assets/app.js"></script></head>
<body><header><a class="brand" href="${base}">晨间技术简报<small>DAILY TECH DIGEST</small></a>
<nav>${link(base, '最新一期')}${link(base + 'archive/', '全部归档')}<button id="theme" aria-label="切换明暗主题" title="切换明暗主题">◐</button></nav></header>
<main>${content}</main><footer>晨间技术简报 · UTC+8 <a href="#top">回到顶部 ↑</a></footer></body></html>`;
}
function article(i) {
  const quality = i.quality === 'title_only' ? '仅标题' : i.quality === 'paywalled' ? '摘要截断 · 疑似付费' : i.truncated ? '摘要截断' : '';
  const discussions = i.discussions.map(d => link(d.url, [d.platform === 'hn' ? 'HN' : 'Lobsters',
    d.points === null ? '' : `${d.points}↑`, d.comments === null ? '' : `${d.comments}评`].filter(Boolean).join(' '))).join('');
  return `<article><h3>${link(i.url, i.title_zh)}</h3><div class="original" lang="en">${esc(i.title_en)}</div>
    <div class="meta"><span class="source">${esc(i.source)}</span><time>${localTime(Date.parse(i.published_at)).slice(0,10)}</time>${discussions}
    ${i.tags.map(t => `<span>#${esc(t)}</span>`).join('')}${quality ? `<b class="warn">${quality}</b>` : ''}</div>
    <p>${esc(i.summary_zh)}</p><div class="reason"><strong>值得点开</strong> ${esc(i.worth_reading_reason)}</div></article>`;
}
function health(d) {
  return `<details><summary>过滤说明 · 本次 ${d.overview.dropped} 条</summary><p>${esc(d.dropped_summary)}</p>
    <p>最早回看至 ${esc(d.overview.since)}；已见 ${d.overview.seen} 条，预算暂缓 ${d.overview.deferred} 条。</p></details>
    <details><summary>源状态 · ${d.overview.success} 正常 / ${d.overview.failed} 失败</summary>
    <table><thead><tr><th>来源</th><th>HTTP</th><th>条数</th><th>备注</th></tr></thead><tbody>${d.sources.map(s =>
      `<tr><td>${esc(s.id)}</td><td class="${s.error ? 'warn' : s.http === 304 ? '' : 'ok'}">${s.http ?? '—'}</td><td>${s.count}</td>
      <td>${esc([s.error, s.invalid ? `${s.invalid} 条异常` : '', s.paywall ? '疑似付费截断' : '', ...s.redirects.map(r => `${r.http} → ${r.to}`)].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}</tbody></table></details>`;
}
function digestPage(all, index, home) {
  const d = all[index], o = d.overview;
  const base = home ? './' : '../../';
  const title = `${index === 0 ? '最新一期' : '往期简报'} · ${d.date}`;
  const groups = Object.entries(config.categories).filter(([k]) => d.categories[k].length);
  const pager = `<nav class="pager">${all[index+1] ? link(issue(base, all[index+1]), '← 上一期') : '<span>已是首期</span>'}
    ${home ? link(issue(base, d), '本期固定链接') : link(base, '返回最新')}
    ${index ? link(issue(base, all[index-1]), '下一期 →') : '<span>已是最新</span>'}</nav>`;
  return layout(base, title, `<div class="label">${index === 0 ? '最新一期' : '往期简报'}　/　${week(d.date)}　/　${d.generated_at.slice(11,16)} UTC+8</div>
    <h1>${d.date}</h1><div class="kpi">${o.success}/${d.sources.length} 源正常　·　${o.before} → ${o.after} 去重　·　新增 ${o.added}　·　本期 ${o.selected} 篇</div>
    <nav class="dates">${all.slice(0,7).map(v => `<a ${v === d ? 'aria-current="page"' : ''} href="${issue(base,v)}">${v.date.slice(5)}</a>`).join('')}</nav>${pager}
    ${d.top_picks.length ? `<section class="picks">${label('EDITOR’S PICKS','今日精选')}${d.top_picks.map(article).join('')}</section>` : ''}
    ${groups.length ? `<section>${label('BY SUBJECT','分类阅读')}<nav class="pills">${groups.map(([k,name]) => link('#'+k, `${name} · ${d.categories[k].length}`)).join('')}</nav>
    ${groups.map(([k,name]) => `<h2 class="subject" id="${k}">${esc(name)}</h2>${d.categories[k].map(article).join('')}`).join('')}</section>` : ''}
    ${health(d)}${pager}`);
}
function archivePage(all) {
  const months = Map.groupBy(all, d => d.date.slice(0,7));
  return layout('../', '全部归档', `<div class="label">THE ARCHIVE　/　${all.length} 期</div><h1>全部归档</h1>
    <input id="search" type="search" aria-label="搜索归档" placeholder="搜索标题、来源、标签或日期" disabled>
    <output id="result" aria-live="polite"></output>${[...months].map(([month, entries]) =>
      `<section class="month"><h2>${month}</h2>${entries.map(d => `<a class="entry" data-date="${d.date}" href="${issue('../',d)}">
        <span>${d.date}　${week(d.date)}　/　${d.overview.selected} 篇</span>
        ${itemsOf(d).slice(0,3).map(i => `<strong>${esc(i.title_zh)}</strong>`).join('')}</a>`).join('')}</section>`).join('')}`);
}
export async function render(src = 'archive/digests', out = 'dist') {
  const names = (await readdir(src)).filter(f => f.endsWith('.json')).sort().reverse();
  if (!names.length) throw new Error('No archived issues to render');
  const all = [];
  for (const name of names) {
    const d = validate(JSON.parse(await readFile(join(src,name), 'utf8')));
    if (name !== `${d.date}.json`) throw new Error('Archive filename mismatch');
    all.push(d);
  }
  const page = async (dir, html) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir,'index.html'), html);
  };
  await page(out, digestPage(all, 0, true));
  await writeFile(join(out,'.nojekyll'), '');
  await cp(new URL('../assets/', import.meta.url), join(out,'assets'), { recursive: true });
  for (const [i,d] of all.entries()) await page(join(out,'digests',d.date), digestPage(all,i,false));
  await page(join(out,'archive'), archivePage(all));
  await writeJSON(join(out,'archive/index.json'), all.map(d => ({ date: d.date,
    text: [d.date, ...itemsOf(d).flatMap(i => [i.title_zh, i.title_en, i.source, ...i.tags])].join(' ') })));
}
if (import.meta.main) await render();
