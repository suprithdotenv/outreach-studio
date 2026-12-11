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
  name: ['name', 'full name', 'fullname', 'full_name', 'contact', 'first name', 'firstname'],
  email: ['email', 'e-mail', 'email address', 'work email'],
  company: ['company', 'company name', 'organization', 'organisation', 'account'],
  job_title: ['job_title', 'job title', 'title', 'position', 'role'],
  linkedin_url: ['linkedin_url', 'linkedin url', 'linkedin', 'linkedin profile'],
  industry: ['industry', 'sector'],
  location: ['location', 'city', 'country', 'region'],
  notes: ['notes', 'note', 'comment', 'comments'],
};
const FIELDS = Object.keys(ALIASES);

// Auto-guess: { field: headerName } using header synonyms.
function suggestMapping(headers) {
  const lower = headers.map((h) => h.trim().toLowerCase());
  const out = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const idx = lower.findIndex((h) => names.includes(h));
    if (idx >= 0) out[field] = headers[idx];
  }
  return out;
}

// mapping: optional { field: headerName } chosen by the user (falls back to the auto-guess).
// Returns { headers, mapping, rows: [{line, data}], error }.
function parseLeadsCsv(text, mapping = null) {
  const table = parseRows(text);
  if (table.length < 2) return { headers: [], mapping: {}, rows: [], error: 'CSV needs a header row and at least one data row' };
  const headers = table[0].map((h) => h.trim());
  let use;
  if (mapping && typeof mapping === 'object' && Object.keys(mapping).length) {
    use = {};
    for (const [field, header] of Object.entries(mapping)) {
      if (FIELDS.includes(field) && typeof header === 'string' && headers.includes(header)) use[field] = header;
    }
  } else use = suggestMapping(headers);
  const idxOf = {};
  for (const [field, header] of Object.entries(use)) idxOf[field] = headers.indexOf(header);
  if (idxOf.name === undefined || idxOf.name < 0) return { headers, mapping: use, rows: [], error: 'CSV header must include a name column' };
  const rows = table.slice(1).map((cells, i) => {
    const data = {};
    for (const [field, idx] of Object.entries(idxOf)) {
      const v = (cells[idx] || '').trim();
      if (v) data[field] = v;
    }
    return { line: i + 2, data };
  });
  return { headers, mapping: use, rows, error: null, sample: table.slice(1, 6) };
}

module.exports = { parseLeadsCsv, parseRows, suggestMapping, FIELDS };
