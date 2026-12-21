import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { load, validate } from './lib/archive.mjs';
import { hash, writeJSON } from './lib/common.mjs';
import config from '../config.json' with { type: 'json' };
import feeds from '../feeds.json' with { type: 'json' };

const byFeed = new Map(feeds.map(f => [f.id,f]));
const normalize = s => s.normalize('NFKC').toLowerCase();
const spaceTitle = title => title.replace(/(\p{Script=Han})([A-Za-z0-9])/gu,'$1 $2').replace(/([A-Za-z0-9])(\p{Script=Han})/gu,'$1 $2');
const esc = s => s.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);

// Only publish reader fields. GUID aliases, HTTP validators and model bookkeeping stay out of Pages.
export function buildFiles(store) {
  validate(store);
  const topics = {}, months = {}, files = {};
  for (const [month, data] of store.months) {
    const cache = [], enrichment = {}, translations = {}, status = {}, search = [];
    // Display switches by edition, but search can use each individually valid translation.
    const validTranslations = new Map(), incomplete = new Set();
    for (const row of data.cache) {
      const note = data.translations[row.id];
      if (note?.source_hash === hash(row.title)) validTranslations.set(row.id, note);
      else incomplete.add(row.date);
    }
    for (const row of data.cache) {
      const { id, date, source, title, url, published_at, discussions, excerpt } = row;
      const feed = byFeed.get(row.feed_id);
      cache.push({ id, date, feed_id:row.feed_id, source, title, url, published_at, discussions, excerpt });
      const note = data.enrichment[id];
      if (note && !note.skip) {
        const { title, intro, slot, order, art } = note;
        enrichment[id] = { title, intro, slot, order, art };
      } else if (note?.skip) enrichment[id] = { slot:'index' };
      const copy = enrichment[id];
      const category = note?.category ?? feed?.category ?? 'community';
      const translation = validTranslations.get(id);
      const spacedTitle = translation && spaceTitle(translation.title);
      if (translation && !incomplete.has(date)) translations[id] = spacedTitle;
      const text = normalize([...new Set([date, title, spacedTitle, translation?.title, ...(translation?.terms ?? []),
        source, copy?.title, copy?.intro, excerpt, ...(note?.tags ?? [])])].filter(Boolean).join(' '));
      search.push({ date, id, category, title:translations[id] ?? title, original:title, source, url, text });
      const sections = topics[date] ??= [];
      if (!sections.includes(category)) sections.push(category);
    }
    for (const [date, details] of Object.entries(data.status)) {
      status[date] = details.sources.map(({ id, http, count, error }) => ({ id, http, count, error }));
    }
    search.sort((a,b) => b.date.localeCompare(a.date));
    months[month] = {};
    for (const [key, value] of Object.entries({ cache, enrichment, translations, status, search })) {
      const name = `${key}/${month}.${hash(JSON.stringify(value)).slice(0, 12)}.json`;
      files[name] = value;
      months[month][key] = name;
    }
  }
  const sorted = Object.keys(topics).sort().reverse();
  if (!sorted.length) throw new Error('No articles to publish');
  files['manifest.json'] = { version:1, latest:sorted[0], dates:sorted, topics, months, categories:config.categories,
    primary:feeds.filter(f => f.kind === 'primary').map(f => f.id) };
  return files;
}

async function legacy(dir, target) {
  await mkdir(dir, { recursive:true });
  await writeFile(join(dir,'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>技术晨报</title><a href="${target}">阅读技术晨报</a><script>location.replace(document.querySelector('a').href)</script></html>`);
}

export async function render(src = 'archive', out = 'dist', offline = false) {
  const files = buildFiles(typeof src === 'string' ? await load(src) : src);
  const { dates, latest, months } = files['manifest.json'];
  const batch = months[latest.slice(0,7)];
  const links = files[batch.search].filter(row => row.date === latest)
    .map(r => `<li><a href="${esc(r.url)}">${esc(r.title)}${r.original !== r.title ? `<span class="subtitle" lang="en">${esc(r.original)}</span>` : ''}</a></li>`).join('');
  await mkdir(out, { recursive:true });
  const loadAsset = (path, encoding = 'utf8') => readFile(new URL('../web/' + path, import.meta.url), encoding);
  const [template, css, js] = await Promise.all(['index.html','paper.css','paper.js'].map(name => loadAsset(name)));
  const html = template.replace('请启用 JavaScript 阅读本期内容。', () => `<h1>${latest}</h1><ul>${links}</ul>`);
  if (offline) {
    const png = await loadAsset('coast.png', 'base64');
    const inline = JSON.stringify(files).replaceAll('<','\\u003c');
    await writeFile(join(out,'preview.html'), html
      .replace('<link rel="stylesheet" href="./paper.css">', () => `<style>${css}</style>`)
      .replace('<script defer src="./paper.js"></script>', '')
      .replace('</body>', () => `<script>window.editionFiles=${inline};window.plate='data:image/png;base64,${png}';\n${js}</script></body>`));
  }
  await cp(new URL('../web/coast.png', import.meta.url), join(out,'coast.png'));
  await writeFile(join(out,'paper.css'), css);
  await writeFile(join(out,'paper.js'), js);
  await writeFile(join(out,'.nojekyll'), '');
  await writeFile(join(out,'index.html'), html.replace('./paper.css', `./paper.css?v=${hash(css)}`).replace('./paper.js', `./paper.js?v=${hash(js)}`));
  await legacy(join(out,'archive'), '../?view=archive');
  for (const date of dates) await legacy(join(out,'digests',date), `../../?date=${date}`);
  // Write the manifest last so readers never get pointed at unfinished shards.
  for (const [name, value] of Object.entries(files)) await writeJSON(join(out,name),value);
  for (const kind of ['cache','enrichment','status','search']) {
    for (const name of await readdir(join(out,kind))) {
      if (/^\d{4}-\d\d\.[0-9a-f]{12}\.json$/.test(name) && !files[`${kind}/${name}`]) await rm(join(out,kind,name));
    }
  }
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { archive:{type:'string'}, out:{type:'string'}, offline:{type:'boolean'} } });
  await render(values.archive, values.out, values.offline);
}
