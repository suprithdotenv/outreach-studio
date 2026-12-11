// Minimal RFC4180-style CSV parser (quoted fields, escaped quotes, CRLF).
function parseRows(text) {
  const rows = []; let row = []; let field = ''; let inQ = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false; } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

const ALIASES = {
  name: ['name', 'full name', 'fullname', 'full_name', 'contact'],
  email: ['email', 'e-mail', 'email address'],
  company: ['company', 'company name', 'organization', 'organisation'],
  job_title: ['job_title', 'job title', 'title', 'position', 'role'],
  linkedin_url: ['linkedin_url', 'linkedin url', 'linkedin', 'linkedin profile'],
  industry: ['industry', 'sector'],
  location: ['location', 'city', 'country', 'region'],
};

// Returns { rows: [{line, data}], error } ; header must include a name column.
function parseLeadsCsv(text) {
  const table = parseRows(text);
  if (table.length < 2) return { rows: [], error: 'CSV needs a header row and at least one data row' };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const map = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const idx = header.findIndex((h) => names.includes(h));
    if (idx >= 0) map[field] = idx;
  }
  if (map.name === undefined) return { rows: [], error: 'CSV header must include a name column' };
  const rows = table.slice(1).map((cells, i) => {
    const data = {};
    for (const [field, idx] of Object.entries(map)) {
      const v = (cells[idx] || '').trim();
      if (v) data[field] = v;
    }
    return { line: i + 2, data };
  });
  return { rows, error: null };
}

module.exports = { parseLeadsCsv, parseRows };
