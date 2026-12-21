import { createSearch } from './archive.js';

const root = document.documentElement;
document.querySelector('#theme').onclick = () => {
  const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = current === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('theme', root.dataset.theme); } catch {}
};

const info = document.querySelector('#info');
if (info) {
  const trigger = info.querySelector('summary');
  let preview = false;
  const close = () => { info.open = preview = false; };
  info.onpointerenter = event => {
    if (event.pointerType === 'mouse' && !info.open) info.open = preview = true;
  };
  info.onpointerleave = () => { if (preview) close(); };
  trigger.onclick = event => {
    // Clicking a hover preview pins it. Touch and keyboard use native disclosure.
    if (preview) { event.preventDefault(); preview = false; }
  };
  document.addEventListener('pointerdown', event => { if (!info.contains(event.target)) close(); });
  document.addEventListener('focusin', event => { if (!info.contains(event.target)) close(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && info.open) {
      if (info.contains(document.activeElement)) trigger.focus();
      close();
    }
  });
}

const form = document.querySelector('#filters');
if (form) {
  const status = document.querySelector('#result');
  const issues = document.querySelector('#issues');
  const matches = document.querySelector('#matches');
  const more = document.querySelector('#more');
  const fields = form.elements;
  let results = [];

  function showMore() {
    const start = matches.childElementCount;
    for (const row of results.slice(start, start + 50)) {
      const item = document.createElement('div');
      const date = document.createElement('a');
      const title = document.createElement('a');
      const source = document.createElement('span');
      date.textContent = row.date;
      date.href = `../digests/${encodeURIComponent(row.date)}/`;
      title.textContent = row.title;
      if (/^https?:\/\//i.test(row.url)) title.href = row.url;
      source.textContent = row.source;
      item.append(date, title, source);
      matches.append(item);
    }
    more.hidden = matches.childElementCount >= results.length;
  }

  fetch('./index.json').then(response => {
    if (!response.ok) throw new Error('Index unavailable');
    return response.json();
  }).then(rows => {
    const search = createSearch(rows);
    function filter() {
      const query = fields.search.value.trim();
      const from = fields.from.value, to = fields.to.value, category = fields.category.value;
      const active = Boolean(query || from || to || category);
      issues.hidden = active;
      matches.hidden = !active;
      matches.replaceChildren();
      more.hidden = true;
      status.textContent = '';
      if (!active) return;
      if (from && to && from > to) {
        status.textContent = '起始日期不能晚于结束日期';
        return;
      }
      results = search({ query, from, to, category });
      status.textContent = results.length ? `找到 ${results.length} 篇` : '没有匹配的文章';
      showMore();
    }
    form.onsubmit = event => event.preventDefault();
    form.oninput = filter;
    form.onreset = () => requestAnimationFrame(filter);
    more.onclick = showMore;
    filter();
    form.hidden = false;
  }).catch(() => { status.textContent = '搜索暂不可用，请直接浏览下方归档。'; });
}
