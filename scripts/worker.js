// Research worker: node scripts/worker.js (npm run worker). Polls research_jobs and runs them with the service-role key.
// Local/dev mode (in-memory data) cannot be shared across processes: there the server runs the same worker in-process.
require('dotenv').config();
const config = require('../src/config');
const worker = require('../src/services/research/worker');
const brainTasks = require('../src/brain/tasks');

if (config.devMode) { console.error('DEV_MODE uses in-memory data, so the worker runs inside the server process. Use a real Supabase project for a separate worker.'); process.exit(1); }
if (!config.supabaseUrl || !config.serviceRoleKey) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.'); process.exit(1); }
console.log('Research worker started. Ctrl+C to stop.');
let stopping = false; process.on('SIGINT', () => { stopping = true; brainTasks.stop(); });
brainTasks.start(); // assistant research tasks (needs ANTHROPIC_API_KEY)
(async () => {
  while (!stopping) {
    try { const n = await worker.drain(); if (!n) await new Promise((r) => setTimeout(r, 3000)); } catch (e) { console.error('tick failed:', e.message); await new Promise((r) => setTimeout(r, 5000)); }
  }
})();
