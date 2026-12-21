import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, readJSON } from '../scripts/lib/common.mjs';
import { archive, validate } from '../scripts/lib/archive.mjs';
import { prepare, ingest } from '../scripts/fetch_feeds.mjs';
import { parseNotes, select } from '../scripts/enrich.mjs';
import { buildFiles, render } from '../scripts/render_site.mjs';

const dates = ['2026-11-30','2026-12-01','2026-12-21'];
function fixture() {
  const store = archive();
  for (const date of dates) {
    const published_at = `${date}T00:00:00Z`;
    const source = { status:{id:'airbnb',http:200,redirects:[]}, entries:[{
      id:date, published_at, url:`https://example.org/${date}?a=1&b=2`,
      title:`A </script><script>alert(1)</script> & ${date}`, body:'Short text' }] };
    ingest(store,prepare([source],{},Date.parse(published_at),7));
  }
  return store;
}

test('canonical URL drops known trackers only and rejects unsafe schemes', () => {
  assert.equal(canonical('https://EXAMPLE.org:443/a?id=7&utm_medium=web&ref=hn#top'),'https://example.org/a?id=7');
  assert.notEqual(canonical('https://example.org/a?ref=1'),canonical('https://example.org/a?ref=2'));
  for (const url of ['javascript:alert(1)','data:text/html,foo','//example.org','https://user@example.org']) assert.throws(()=>canonical(url));
});

test('strict AI contract rejects invented IDs, duplicate IDs, links and malformed fields', () => {
  const {candidates} = select(fixture());
  const item = {id:'A01',title:'测试',intro:'一句导读',category:'systems',tags:['存储']};
  const parse = items => parseNotes('```json\n'+JSON.stringify({items})+'\n```',candidates,'2026-12-21T08:00:00+08:00');
  assert.equal(parse([item])[candidates[0].id].title,'测试');
  assert.equal(parse([item]).A01,undefined);
  for (const items of [[item,item],[{...item,id:'unknown'}],[{...item,url:'https://example.org'}],[{...item,tags:null}],[{...item,title:undefined}],[{...item,slot:'other'}]]) assert.throws(()=>parse(items));
  candidates[0].quality = 'title_only';
  assert.equal(parse([item])[candidates[0].id].intro,undefined);
});

test('separate indices and cache have independent content hashes; latest and dates are sorted', () => {
  const store = fixture();
  const original = buildFiles(store);
  const manifest = original['manifest.json'];
  assert.deepEqual(manifest.dates,dates.toReversed());
  assert.equal(manifest.latest,dates[2]);
  const {candidates} = select(store,dates[1]);
  const id = candidates[0].id;
  store.months.get('2026-12').enrichment[id] = {title:'标题',intro:'新导读',tags:['C#'],category:'formal'};
  const updated = buildFiles(store);
  const before = manifest.months['2026-12'], after = updated['manifest.json'].months['2026-12'];
  assert.equal(before.cache,after.cache);
  assert.notEqual(before.enrichment,after.enrichment);
  assert.notEqual(before.search,after.search);
  assert.deepEqual(manifest.months['2026-11'],updated['manifest.json'].months['2026-11']);
  const row = updated[after.search].find(i=>i.id===id);
  assert.match(row.text,/short text.*c#/);
  assert.equal(row.title,candidates[0].title);
  assert.match(row.text,/标题 新导读/);
  assert.deepEqual(updated['manifest.json'].topics[dates[1]],['formal']);
  assert.deepEqual(updated['manifest.json'].topics[dates[2]],['systems']);
  assert.equal(row.category,'formal');
  assert.equal(updated[after.cache].some(i => i.aliases || i.slot || i.category),false);
  store.months.get('2026-12').enrichment[id].url = 'https://example.org/invented';
  assert.throws(()=>validate(store),/note fields/);
});

test('without translations the original title is displayed and editorial notes remain searchable', () => {
  const store = fixture();
  const month = store.months.get('2026-12');
  const exact = month.cache[0];
  exact.title = 'One dev, a new language, three months: the story of Exact';
  month.enrichment[exact.id] = { title:'一个开发者，一门新语言，三个月：Exact 的故事', tags:['编程语言'] };
  const files = buildFiles(store);
  const meta = files['manifest.json'].months['2026-12'];
  const rows = files[meta.search];
  assert.equal(rows.length, month.cache.length);
  for (const item of month.cache) assert.equal(rows.find(r => r.id === item.id).title,item.title);
  const hit = rows.find(r => r.text.includes('一个开发者') && r.text.includes('编程语言'));
  assert.equal(hit.title,exact.title);
  assert.equal(hit.url,exact.url);
  assert.equal(files[meta.enrichment][exact.id].title,month.enrichment[exact.id].title);
});

test('offline preview escapes scripts, keeps legacy deep links, and includes all month assets', async t => {
  const dir = await mkdtemp(join(tmpdir(),'morning-render-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store = fixture();
  await render(store,dir,true);
  const page = name => readFile(join(dir,name),'utf8');
  const manifest = await readJSON(join(dir,'manifest.json'));
  for (const shard of Object.values(manifest.months)) for (const path of Object.values(shard)) await readJSON(join(dir,path));
  for (const name of ['preview.html','index.html']) {
    const html = await page(name);
    assert.doesNotMatch(html,/<script>alert/);
    assert.match(html,/&lt;script&gt;alert/);
    assert.match(html,/a=1&amp;b=2/);
  }
  assert.match(await page('archive/index.html'),/\.\.\/\?view=archive/);
  for (const date of dates) assert.ok((await page(`digests/${date}/index.html`)).includes(`../../?date=${date}`));
  assert.doesNotMatch(await page('paper.js'),/未增强|未翻译|innerHTML/);
  await assert.rejects(render(archive(),dir),/No articles/);
});
