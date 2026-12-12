// Local-only: when a LinkedIn message is approved, start scripts/linkedin-send.js for that one message.
// Opt-in (LINKEDIN_AUTOSEND=1), dev mode only (it opens a browser window on THIS machine). Never runs in production/Vercel.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const config = require('../config');

const running = new Set();
const enabled = () => process.env.LINKEDIN_AUTOSEND === '1' && config.devMode;

// Returns 'started' | 'already_running' | null (not applicable).
function maybeStart(message) {
  if (!enabled() || !message || message.channel !== 'linkedin' || message.approval_status !== 'approved') return null;
  if (running.has(message.id)) return 'already_running';
  running.add(message.id);
  const logPath = path.join(__dirname, '..', '..', 'linkedin-bot.log');
  const out = fs.openSync(logPath, 'a');
  fs.writeSync(out, `\n=== ${new Date().toISOString()} approved ${message.id} ===\n`);
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'linkedin-send.js'), '--id', message.id], {
    env: { ...process.env, BASE: `http://localhost:${config.port}`, REACHWISE_TOKEN: 'dev' },
    stdio: ['ignore', out, out], detached: false,
  });
  child.on('exit', () => running.delete(message.id));
  child.on('error', () => running.delete(message.id));
  return 'started';
}

module.exports = { maybeStart, enabled };
