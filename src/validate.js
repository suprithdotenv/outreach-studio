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
  if (errors.length) throw new HttpError(400, 'Validation failed', errors);
  return out;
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

module.exports = { LEAD_STATUSES, CHANNELS, isUuid, requireUuid, validateLead, validateCampaign, validateMessageEdit };
