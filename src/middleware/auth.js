const config = require('../config');
const { HttpError, wrap } = require('../http');
const { anon, clientForUser } = require('../supabase');
const { createMemoryDb } = require('../memdb');

let memdb = null;
const getMemDb = () => (memdb = memdb || createMemoryDb());

const auth = wrap(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  if (!m) throw new HttpError(401, 'Missing or invalid Authorization header');
  const token = m[1];

  if (config.devMode) {
    // DEV MODE: any non-empty bearer token maps to one local user. Not for production.
    req.user = { id: '00000000-0000-4000-8000-000000000001', email: 'dev@localhost' };
    req.db = getMemDb().forUser(req.user.id);
    return next();
  }

  const { data, error } = await anon().auth.getUser(token);
  if (error || !data || !data.user) throw new HttpError(401, 'Invalid or expired token');
  req.user = data.user;
  req.db = clientForUser(token);
  next();
});

module.exports = { auth, getMemDb };
