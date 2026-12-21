import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { latestLuna } from '../scripts/summarize.mjs';
import { parseTranslations, translate } from '../scripts/translate.mjs';
import { load, saveNotes } from '../scripts/lib/archive.mjs';
import { hash } from '../scripts/lib/common.mjs';
import { buildFiles } from '../scripts/render_site.mjs';
import { sync } from '../scripts/fetch_feeds.mjs';

const model = 'gpt-7.10-luna';
const time = '2026-11-30T15:59:59Z';
const original = 'One dev, a new language, three months: the story of Exact';
const title = '一位开发者、一门新语言、三个月：Exact 的故事';
const terms = ['开发者', '编程语言', 'Exact'];
const reply = ({items}) => JSON.stringify({items:items.map(({id}) => ({id,title,terms}))});

test('chooses highest enabled numeric Luna release, never auto, Sol or an unversioned alias', () => {
  const catalog = ['gpt-6-luna','gpt-7.9-luna',model,'gpt-8-sol','gpt-luna','gpt-8-luna-preview'].map(modelId=>({modelId}));
  catalog.push({modelId:'gpt-9-luna',_meta:{copilotEnablement:'disabled'}});
  assert.equal(latestLuna(catalog),model);
  assert.equal(latestLuna([{modelId:'gpt-6-luna'},{modelId:'gpt-5.6-luna'}]),'gpt-6-luna');
  assert.throws(()=>latestLuna([{ modelId:'auto' }]),/No enabled GPT Luna/);
});

test('strict, complete, order-independent mapping from short IDs; no fabricated metadata', () => {
  const rows = [{id:'a',title:original},{id:'b',title:'Second'}];
  const a = {id:'T01',title,terms}, b = {id:'T02',title:'另一篇',terms:['文章']};
  const parse = items => parseTranslations(JSON.stringify({items}), rows, model, time);
  const result = parse([b,a]);
  assert.equal(result.get('a').title,title);
  assert.equal(result.get('b').model,model);
  for (const items of [[a],[a,a],[a,{...b,id:'T03'}],[a,{...b,url:'https://example.org'}],[a,{...b,title:'English'}],[a,{...b,terms:[]}]]) {
    assert.throws(()=>parse(items));
  }
});

test('translation covers every date and skipped links; unchanged titles cost nothing and stale translations are hidden', async t => {
  const dir=await mkdtemp(join(tmpdir(),'luna-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'archive'), out=join(dir,'dist');
  const ingest = (id,headline,now) => sync({path,out,now,collect:async()=>[{
    status:{id:'airbnb',http:200,redirects:[]},entries:[{id,title:headline,url:`https://example.org/${id}`,published_at:time,body:'not sent to Luna'}]
  }]});
  await ingest('exact',original,Date.parse(time));
  await ingest('other','Other',Date.parse(time)+2000);
  const store=await load(path);
  const month=store.months.get('2026-11');
  const {id}=month.cache[0];
  month.enrichment[id]={skip:true};
  await saveNotes(path,store);
  const bytes = async () => Promise.all(['cache/2026/11.json','cache/2026/12.json','enrichment/2026/11.json','status/2026/11.json','state.json'].map(f=>readFile(join(path,f),'utf8')));
  const before=await bytes();
  const options = {path,out,batchSize:1,resolve:async()=>model,run:async(input,m,prompt)=>{
    assert.equal(m,model);assert.equal(prompt,'translate');
    assert.deepEqual(Object.keys(input.items[0]),['id','title']);
    return reply(input);
  }};
  await assert.rejects(translate({...options,run:async input=>input.items[0].title===original ? reply(input) : '{"items":[]}'}),/missed/);
  assert.deepEqual(await load(path),store);
  assert.equal(await translate({...options,dryRun:true}),2);
  assert.deepEqual(await load(path),store);
  assert.equal(await translate(options),2);
  assert.deepEqual(await bytes(),before);
  assert.equal(await translate({...options,resolve:()=>assert.fail('no catalog request')}),0);
  const files=buildFiles(await load(path));
  const paths=files['manifest.json'].months['2026-11'];
  const row=files[paths.search][0];
  assert.equal(row.original,original);
  assert.equal(row.title,title);
  for(const q of ['one dev','开发者','编程语言','exact']) assert.ok(row.text.includes(q));
  assert.equal(files[paths.cache][0].title,original);
  assert.equal(files[paths.translations][id],title);
  await ingest('exact','Changed source title',Date.parse(time)+4000);
  const changed = await load(path);
  const sameDay = changed.months.get('2026-11');
  const other = { ...sameDay.cache[0], url:'https://example.org/third',title:'Second article',aliases:[] };
  other.id = hash(other.url);
  sameDay.cache.push(other);
  sameDay.translations[other.id] = { title:'另一篇AI文章', terms:['人工智能'],source_hash:hash(other.title),generated_at:time,model };
  const revised=buildFiles(changed);
  const updated=revised['manifest.json'].months['2026-11'];
  assert.equal(revised[updated.translations][id],undefined);
  assert.equal(revised[updated.search][0].title,'Changed source title');
  assert.doesNotMatch(revised[updated.search][0].text, /编程语言|一位开发者/);
  assert.equal(revised[updated.search][1].title,'Second article');
  assert.equal(revised[updated.translations][other.id],undefined);
  const searchable = revised[updated.search][1].text;
  for (const q of ['另一篇ai文章','另一篇 ai 文章','人工智能']) assert.ok(searchable.includes(q));
  const savedTranslation = sameDay.translations[id];
  delete sameDay.translations[id];
  const missing = buildFiles(changed);
  assert.equal(missing[missing['manifest.json'].months['2026-11'].search][1].text,searchable);
  sameDay.translations[id] = savedTranslation;
  sameDay.cache[0].title = original;
  const complete = buildFiles(changed);
  const completeRow = complete[complete['manifest.json'].months['2026-11'].search][1];
  assert.equal(completeRow.title,'另一篇 AI 文章');
  assert.ok(completeRow.text.includes('另一篇 ai 文章'));
  assert.equal(await translate(options),1);
});
