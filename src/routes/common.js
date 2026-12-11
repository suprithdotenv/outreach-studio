const { HttpError, dbError, must } = require('../http');
const { requireUuid } = require('../validate');

async function getOwned(db, table, id, label) {
  requireUuid(id, 'id');
  const { data, error } = await db.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, `${label} not found`);
  return data;
}

async function logHistory(req, row) {
  must(await req.db.from('outreach_history').insert({ user_id: req.user.id, message_id: null, ...row }));
}

const BLOCKED_STATUSES = ['do_not_contact', 'replied'];

module.exports = { getOwned, logHistory, BLOCKED_STATUSES };
