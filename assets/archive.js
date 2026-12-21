const normalize = text => text.normalize('NFKC').toLowerCase();

// Match all terms on the same article, including picks outside the category lists.
export function createSearch(rows) {
  const index = rows.map(row => ({ row, text: normalize([row.date, row.title, row.source, row.text].join(' ')) }));
  return ({ query = '', from = '', to = '', category = '' }) => {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    return index.filter(({ row, text }) => (!from || row.date >= from) && (!to || row.date <= to)
      && (!category || row.category === category) && terms.every(term => text.includes(term)))
      .map(({ row }) => row);
  };
}
