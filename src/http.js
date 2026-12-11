class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Map a Supabase/Postgres error to an HttpError.
function dbError(error) {
  if (!error) return null;
  const code = error.code;
  if (code === '23505') return new HttpError(409, 'Duplicate record');
  if (code === '23503') return new HttpError(400, 'Referenced record does not exist');
  if (code === '23514' || code === '22P02') return new HttpError(400, 'Invalid value');
  if (code === 'PGRST116') return new HttpError(404, 'Not found');
  if (code === '42501') return new HttpError(403, 'Not permitted');
  console.error('DB error:', error.code, error.message);
  return new HttpError(500, 'Database error');
}

// Unwrap a supabase-style result {data, error}.
function must(res) {
  if (res.error) throw dbError(res.error);
  return res.data;
}

// Read every row of a query, paging past PostgREST's 1000-row cap. make() must return a fresh builder.
async function fetchAll(make, { pageSize = 1000, maxPages = 20 } = {}) {
  const out = [];
  for (let i = 0; i < maxPages; i++) {
    const rows = must(await make().range(i * pageSize, (i + 1) * pageSize - 1));
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

module.exports = { HttpError, wrap, dbError, must, fetchAll, chunk };
