import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';

export const day = 86_400_000;
export const localTime = ms => new Date(ms + day / 3).toISOString().slice(0, 19) + '+08:00';
export const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 24);
export async function readJSON(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e; }
}
export async function writeJSON(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}
export function webUrl(input) {
  if (typeof input !== 'string' || !/^https?:\/\//i.test(input) || /[\s\u0000-\u001f]/u.test(input)) throw new Error('Invalid HTTP(S) URL');
  const url = new URL(input);
  if (!url.hostname || url.username || url.password) throw new Error('Invalid URL host');
  return url;
}
export function canonical(input) {
  const url = webUrl(input);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.*|fbclid|gclid|mc_cid|mc_eid)$/i.test(key) ||
        (key === 'ref' && /^(hn|hackernews|lobsters|newsletter|rss)$/i.test(url.searchParams.get(key)))) url.searchParams.delete(key);
  }
  return url.href;
}
