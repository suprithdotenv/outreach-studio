const { HttpError } = require('./http');

const LEAD_STATUSES = ['new', 'qualified', 'unqualified', 'contacted', 'replied', 'do_not_contact'];
const CHANNELS = ['linkedin', 'email'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

function requireUuid(v, name) {
  if (!isUuid(v)) throw new HttpError(400, `${name} must be a valid id`);
  return v;
}

function str(v, name, max, errors, { required = false } = {}) {
  if (v === undefined) {
    if (required) errors.push(`${name} is required`);
    return undefined;
  }
  if (v === null || v === '') {
    if (required) errors.push(`${name} is required`);
    return null;
  }
  if (typeof v !== 'string') { errors.push(`${name} must be a string`); return undefined; }
  const t = v.trim();
  if (!t) { if (required) errors.push(`${name} is required`); return null; }
  if (t.length > max) { errors.push(`${name} must be at most ${max} characters`); return undefined; }
  return t;
}

// Returns a cleaned object containing only provided known fields. Throws 400 on error.
function validateLead(input, { partial = false } = {}) {
  const errors = [];
  const b = input && typeof input === 'object' ? input : {};
  const out = {};
  const set = (k, v) => { if (v !== undefined) out[k] = v; };

  set('name', str(b.name, 'name', 200, errors, { required: !partial }));
  set('email', str(b.email, 'email', 254, errors));
  if (out.email && !EMAIL_RE.test(out.email)) errors.push('email is not valid');
  if (out.email) out.email = out.email.toLowerCase();
  set('company', str(b.company, 'company', 200, errors));
  set('city', str(b.city, 'city', 100, errors));
  set('job_title', str(b.job_title, 'job_title', 200, errors));
  set('industry', str(b.industry, 'industry', 200, errors));
  set('location', str(b.location, 'location', 200, errors));
  set('linkedin_url', str(b.linkedin_url, 'linkedin_url', 500, errors));
  if (out.linkedin_url && !/^https?:\/\/([a-z0-9-]+\.)?linkedin\.com\/\S*$/i.test(out.linkedin_url)) {
    errors.push('linkedin_url must be a linkedin.com URL');
  }
  if (b.status !== undefined) {
    if (!LEAD_STATUSES.includes(b.status)) errors.push(`status must be one of: ${LEAD_STATUSES.join(', ')}`);
    else out.status = b.status;
  }
  if (b.lead_score !== undefined) {
    const n = Number(b.lead_score);
    if (!Number.isInteger(n) || n < 0 || n > 100) errors.push('lead_score must be an integer 0-100');
    else out.lead_score = n;
  }
  if (b.campaign_id !== undefined) {
    if (b.campaign_id === null || b.campaign_id === '') out.campaign_id = null;
    else if (!isUuid(b.campaign_id)) errors.push('campaign_id must be a valid id');
    else out.campaign_id = b.campaign_id;
  }
  set('notes', str(b.notes, 'notes', 2000, errors));
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) || b.tags.length > 20 || b.tags.some((t) => typeof t !== 'string' || !t.trim() || t.length > 40)) {
      errors.push('tags must be an array of up to 20 non-empty strings (max 40 characters each)');
    } else out.tags = [...new Set(b.tags.map((t) => t.trim().toLowerCase()))];
  }
  if (errors.length) throw new HttpError(400, 'Validation failed', errors);
  return out;
}

const STAGES = ['new', 'contacted', 'replied', 'meeting', 'won', 'lost'];

function hour(v, name, errors) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 24) { errors.push(`${name} must be an hour 0-24`); return undefined; }
  return n;
}

function validateCampaign(input, { partial = false } = {}) {
  const errors = [];
  const b = input && typeof input === 'object' ? input : {};
  const out = {};
  const set = (k, v) => { if (v !== undefined) out[k] = v; };
  set('name', str(b.name, 'name', 200, errors, { required: !partial }));
  set('industry', str(b.industry, 'industry', 200, errors));
  set('company_type', str(b.company_type, 'company_type', 200, errors));
  set('job_title', str(b.job_title, 'job_title', 200, errors));
  set('location', str(b.location, 'location', 200, errors));
  set('icp_description', str(b.icp_description, 'icp_description', 2000, errors));
  set('offer', str(b.offer, 'offer', 1000, errors));
  set('send_window_start', hour(b.send_window_start, 'send_window_start', errors));
  set('send_window_end', hour(b.send_window_end, 'send_window_end', errors));
  if (errors.length) throw new HttpError(400, 'Validation failed', errors);
  return out;
}

function validateMessageEdit(input, channel) {
  const errors = [];
  const b = input && typeof input === 'object' ? input : {};
  const out = {};
  out.body = str(b.body, 'body', 5000, errors, { required: true });
  if (channel === 'email') out.subject = str(b.subject, 'subject', 300, errors, { required: true });
  else out.subject = null;
  if (errors.length) throw new HttpError(400, 'Validation failed', errors);
  return out;
}

function validateSteps(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 5) throw new HttpError(400, 'steps must be an array of 1 to 5 steps');
  const errors = [];
  const steps = input.map((s, i) => {
    const b = s && typeof s === 'object' ? s : {};
    const d = b.delay_days === undefined ? (i === 0 ? 0 : 3) : Number(b.delay_days);
    if (!Number.isInteger(d) || d < 0 || d > 90) errors.push(`step ${i + 1}: delay_days must be an integer 0-90`);
    return {
      step_no: i + 1,
      delay_days: i === 0 ? 0 : d,
      subject_hint: str(b.subject_hint, `step ${i + 1} subject_hint`, 300, errors) || null,
      body_hint: str(b.body_hint, `step ${i + 1} body_hint`, 1000, errors) || null,
    };
  });
  if (errors.length) throw new HttpError(400, 'Validation failed', errors);
  return steps;
}

function validateProfile(input) {
  const errors = [];
  const b = input && typeof input === 'object' ? input : {};
  const out = {};
  const set = (k, v) => { if (v !== undefined) out[k] = v; };
  set('full_name', str(b.full_name, 'full_name', 200, errors));
  set('company', str(b.company, 'company', 200, errors));
  set('role', str(b.role, 'role', 200, errors));
  set('sender_name', str(b.sender_name, 'sender_name', 200, errors));
  set('sender_email', str(b.sender_email, 'sender_email', 254, errors));
  set('reply_to', str(b.reply_to, 'reply_to', 254, errors));
  for (const k of ['sender_email', 'reply_to']) {
    if (out[k]) { out[k] = out[k].toLowerCase(); if (!EMAIL_RE.test(out[k])) errors.push(`${k} is not a valid email`); }
  }
  set('signature', str(b.signature, 'signature', 1000, errors));
  set('physical_address', str(b.physical_address, 'physical_address', 500, errors));
  if (b.daily_limit !== undefined) {
    const n = Number(b.daily_limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) errors.push('daily_limit must be an integer 1-200'); else out.daily_limit = n;
  }
  if (b.timezone !== undefined) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: b.timezone }); out.timezone = b.timezone; } catch (e) { errors.push('timezone must be a valid IANA time zone'); }
  }
  if (b.onboarding_done !== undefined) {
    if (typeof b.onboarding_done !== 'boolean') errors.push('onboarding_done must be a boolean'); else out.onboarding_done = b.onboarding_done;
  }
  if (errors.length) throw new HttpError(400, 'Validation failed', errors);
  return out;
}

module.exports = { STAGES, validateSteps, validateProfile, EMAIL_RE, LEAD_STATUSES, CHANNELS, isUuid, requireUuid, validateLead, validateCampaign, validateMessageEdit };
