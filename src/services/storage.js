// File storage behind one interface: Supabase Storage (private bucket "documents") when configured, otherwise a local folder (dev).
const fs = require('fs');
const path = require('path');
const config = require('../config');

const dir = () => process.env.STORAGE_DIR || path.join(__dirname, '..', '..', '.data', 'storage');
const useLocal = () => config.devMode || !config.supabaseConfigured || !config.serviceRoleKey;
const safe = (p) => { const n = path.posix.normalize(String(p)); if (n.startsWith('..') || n.startsWith('/') || /[^a-zA-Z0-9._\-/]/.test(n)) throw new Error('Invalid storage path'); return n; };

async function put(p, buf, mime = 'application/pdf') {
  p = safe(p);
  if (useLocal()) { const f = path.join(dir(), p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); return p; }
  const { adminDb } = require('../admin'); // service role used only to move file bytes after the caller was authorised by RLS on the documents row
  const { error } = await adminDb().storage.from('documents').upload(p, buf, { contentType: mime, upsert: true });
  if (error) throw new Error('Storage upload failed: ' + error.message);
  return p;
}
async function get(p) {
  p = safe(p);
  if (useLocal()) return fs.readFileSync(path.join(dir(), p));
  const { adminDb } = require('../admin');
  const { data, error } = await adminDb().storage.from('documents').download(p);
  if (error) throw new Error('Storage download failed: ' + error.message);
  return Buffer.from(await data.arrayBuffer());
}
async function remove(p) {
  p = safe(p);
  if (useLocal()) { try { fs.unlinkSync(path.join(dir(), p)); } catch (e) { /* already gone */ } return; }
  const { adminDb } = require('../admin');
  await adminDb().storage.from('documents').remove([p]);
}
module.exports = { put, get, remove };
