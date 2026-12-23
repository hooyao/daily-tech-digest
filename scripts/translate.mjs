import { parseArgs } from 'node:util';
import config from '../config.json' with { type:'json' };
import { load, saveTranslations, validateTranslation } from './lib/archive.mjs';
import { localTime, hash } from './lib/common.mjs';
import { summarize, resolveLuna } from './summarize.mjs';
import { render } from './render_site.mjs';

const ref = index => `T${String(index + 1).padStart(2, '0')}`;
export function parseTranslations(raw, rows, model, generated_at) {
  let result;
  try { result = JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1')); }
  catch { throw new Error('Invalid Luna translation JSON'); }
  if (!Array.isArray(result?.items) || Object.keys(result).length !== 1) throw new Error('Invalid translation response');
  const pending = new Map(rows.map((row,index) => [ref(index),row]));
  const translations = new Map();
  for (const item of result.items) {
    if (!item || Object.keys(item).sort().join(',') !== 'id,terms,title') throw new Error('Invalid translation fields');
    const row = pending.get(item.id);
    if (!row) throw new Error('Unknown or duplicate translation ID');
    const value = { title:item.title, terms:item.terms, source_hash:hash(row.title), model, generated_at };
    try { validateTranslation(value); }
    catch (error) { throw new Error(`Translation ${item.id}: ${error.message}`, { cause:error }); }
    translations.set(row.id,value);
    pending.delete(item.id);
  }
  if (pending.size) throw new Error(`Luna missed ${pending.size} titles`);
  return translations;
}

export async function translate({ path='archive', out='dist', date, dryRun=false,
  resolve=resolveLuna, run=summarize, batchSize=config.copilot.translationBatchSize } = {}) {
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error('Invalid batch size');
  const store = await load(path);
  const rows = [];
  for (const data of store.months.values()) {
    for (const row of data.cache) {
      if (date && row.date !== date) continue;
      if (data.translations[row.id]?.source_hash !== hash(row.title)) rows.push(row);
    }
  }
  if (rows.length) {
    const model = await resolve();
    console.log(`${model}: translating ${rows.length} titles`);
    for (let start=0; start < rows.length; start+=batchSize) {
      const batch = rows.slice(start, start+batchSize);
      const items = batch.map((row,index) => ({ id:ref(index), title:row.title }));
      const raw = await run({items},model,'translate');
      const translations = parseTranslations(raw,batch,model,localTime(Date.now()));
      for (const row of batch) store.months.get(row.date.slice(0,7)).translations[row.id] = translations.get(row.id);
      console.log(`Validated ${start + batch.length}/${rows.length}`);
    }
  }
  await render(store,out);
  if (rows.length && !dryRun) await saveTranslations(path,store);
  return rows.length;
}
if (import.meta.main) {
  const { values } = parseArgs({options:{archive:{type:'string'},dist:{type:'string'},date:{type:'string'},'dry-run':{type:'boolean'}}});
  const count = await translate({path:values.archive,out:values.dist,date:values.date,dryRun:values['dry-run']});
  if (!count) console.log('All titles are up to date');
}
