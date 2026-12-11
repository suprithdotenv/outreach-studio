const { HttpError, dbError, must } = require('../http');
const { requireUuid } = require('../validate');

async function getOwned(db, table, id, label) {
  requireUuid(id, 'id');
  const { data, error } = await db.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, `${label} not found`);
  return data;
}

const { logEvent, BLOCKED_STATUSES } = require('../services/messaging');

const logHistory = (req, row) => logEvent(req.db, req.user.id, row);

module.exports = { getOwned, logHistory, BLOCKED_STATUSES };
