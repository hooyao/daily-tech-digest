const root = document.documentElement;
document.querySelector('#theme').onclick = () => {
  const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = current === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('theme', root.dataset.theme); } catch {}
};

const search = document.querySelector('#search');
if (search) {
  const result = document.querySelector('#result');
  const normalize = s => s.normalize('NFKC').toLowerCase();
  fetch('./index.json').then(r => {
    if (!r.ok) throw new Error('Index unavailable');
    return r.json();
  }).then(rows => {
    const index = new Map(rows.map(row => [row.date, normalize(row.text)]));
    const entries = [...document.querySelectorAll('.entry')];
    search.oninput = () => {
      const terms = normalize(search.value.trim()).split(/\s+/);
      let matches = 0;
      for (const entry of entries) {
        entry.hidden = !terms.every(t => index.get(entry.dataset.date).includes(t));
        if (!entry.hidden) matches++;
      }
      for (const month of document.querySelectorAll('.month')) month.hidden = !month.querySelector('.entry:not([hidden])');
      result.textContent = matches ? `${matches} 期` : '没有匹配的简报';
    };
    search.oninput();
    search.disabled = false;
  }).catch(() => { result.textContent = '搜索暂不可用，请直接浏览下方归档。'; });
}
