// Gmail OAuth. connect/disconnect need the user's JWT; the callback is a browser redirect from Google, so it is bound to the user by a signed,
// expiring state value and stores the (encrypted) refresh token with the service-role client (trust boundary: only this row, only this user).
const express = require('express');
const { HttpError, wrap, must } = require('../http');
const gmail = require('../services/email/gmail');
const crypto = require('../services/crypto');
const { adminDb } = require('../admin');
const config = require('../config');

const authed = express.Router();
const pub = express.Router();

authed.get('/gmail/connect', wrap(async (req, res) => {
  if (!gmail.configured()) throw new HttpError(503, 'Gmail sending is not set up on this server (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). See the README.', { code: 'gmail_not_configured' });
  if (!crypto.configured()) throw new HttpError(503, 'TOKEN_ENC_KEY is not set, so email credentials cannot be stored safely', { code: 'enc_key_missing' });
  res.json({ url: gmail.authUrl(crypto.signState({ u: req.user.id })) });
}));
authed.delete('/gmail', wrap(async (req, res) => {
  const a = must(await req.db.from('email_accounts').select('*').eq('user_id', req.user.id).eq('provider', 'gmail').maybeSingle());
  if (a) { try { await gmail.revoke(crypto.decrypt(a.token_enc)); } catch (e) { /* best effort */ } must(await req.db.from('email_accounts').delete().eq('id', a.id)); }
  res.status(204).end();
}));

pub.get('/gmail/callback', wrap(async (req, res) => {
  const back = (q) => res.redirect(`/app/#/settings?gmail=${q}`);
  if (req.query.error) return back('denied');
  const st = crypto.configured() ? crypto.verifyState(req.query.state) : null;
  if (!st || !st.u || !req.query.code) return back('invalid');
  try {
    const tok = await gmail.exchangeCode(String(req.query.code));
    const admin = adminDb(); const row = { user_id: st.u, provider: 'gmail', address: tok.address, token_enc: crypto.encrypt(tok.refresh_token), status: 'active' };
    const have = must(await admin.from('email_accounts').select('id').eq('user_id', st.u).eq('provider', 'gmail').maybeSingle());
    if (have) must(await admin.from('email_accounts').update(row).eq('id', have.id)); else must(await admin.from('email_accounts').insert(row));
    back('connected');
  } catch (e) { console.warn('gmail callback failed:', e.message); back('failed'); }
}));
module.exports = { authed, pub };
