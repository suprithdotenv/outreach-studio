// Job queue worker. `npm run worker` runs it as its own process (needs a real database); in dev mode (in-memory data) the server runs it in-process.
const { adminDb } = require('../../admin');
const research = require('./index');

const STALE_MS = 10 * 60 * 1000;

// Claims and runs one queued job. Returns the job id handled, or null when the queue is empty.
async function processNext(admin = adminDb()) {
  if (!admin) throw new Error('Worker needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  const stale = new Date(Date.now() - STALE_MS).toISOString();
  await admin.from('research_jobs').update({ status: 'queued', locked_at: null }).eq('status', 'running').lt('locked_at', stale);
  const { data: queued } = await admin.from('research_jobs').select('*').eq('status', 'queued').order('created_at', { ascending: true }).limit(1);
  if (!queued || !queued.length) return null;
  const job = queued[0];
  // claim: only one worker flips queued -> running
  const { data: claimed } = await admin.from('research_jobs').update({ status: 'running', locked_at: new Date().toISOString(), attempts: job.attempts + 1 }).eq('id', job.id).eq('status', 'queued').select();
  if (!claimed || !claimed.length) return job.id;
  try {
    const result = await research.runJob(admin, claimed[0]);
    await admin.from('research_jobs').update({ status: 'done', result, error: null, locked_at: null }).eq('id', job.id);
  } catch (e) {
    console.warn('research job failed:', e.message);
    await admin.from('research_jobs').update({ status: job.attempts + 1 >= 2 ? 'failed' : 'queued', error: String(e.message).slice(0, 300), locked_at: null }).eq('id', job.id);
  }
  return job.id;
}

async function drain(admin) { let n = 0; while (n < 50 && (await processNext(admin))) n++; return n; }

let timer = null; let busy = false;
function startInProcess(ms = 1500) {
  if (timer) return;
  timer = setInterval(async () => { if (busy) return; busy = true; try { await drain(); } catch (e) { console.warn('worker tick failed:', e.message); } busy = false; }, ms);
  if (timer.unref) timer.unref();
}
// Used by routes in dev mode so a new job starts immediately.
function kick() { if (process.env.WORKER_MANUAL === '1') return; setImmediate(() => drain().catch((e) => console.warn('worker kick failed:', e.message))); }
function stop() { if (timer) clearInterval(timer); timer = null; }
module.exports = { processNext, drain, startInProcess, kick, stop };
