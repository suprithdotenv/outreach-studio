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

module.exports = { HttpError, wrap, dbError, must };
