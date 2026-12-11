// Daily send limit helpers. "Day" is the user's local day (profiles.timezone).
function tzParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return Object.fromEntries(f.formatToParts(date).map((p) => [p.type, Number(p.value)]));
}

function safeTz(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch (e) { return 'UTC'; }
}

function startOfDay(tz, now = new Date()) {
  tz = safeTz(tz || 'UTC');
  const p = tzParts(now, tz);
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(p.year, p.month - 1, p.day) - offset);
}

const hourIn = (tz, now = new Date()) => tzParts(now, safeTz(tz || 'UTC')).hour;

async function sentToday(db, userId, tz, now = new Date()) {
  const { count, error } = await db.from('outreach_history').select('id', { count: 'exact', head: true })
    .eq('user_id', userId).eq('event', 'email_sent').gte('created_at', startOfDay(tz, now).toISOString());
  if (error) throw new Error('Could not read send count');
  return count || 0;
}

// Is `now` inside [start, end) local hours? Window is only enforced when both bounds are set.
function inWindow(campaign, tz, now = new Date()) {
  const s = campaign && campaign.send_window_start; const e = campaign && campaign.send_window_end;
  if (s == null || e == null) return true;
  const h = hourIn(tz, now);
  return s <= e ? h >= s && h < e : h >= s || h < e;
}

module.exports = { startOfDay, hourIn, sentToday, inWindow };
