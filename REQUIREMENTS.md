# REQUIREMENTS — AI Lead Discovery & Outreach Platform (MVP)

Source of truth for all agents. Time budget: working MVP fast; no over-engineering.

> **v2 direction (supersedes conflicting MVP lines below; see PLAN.md):** product is now a sellable, polished SaaS ("Reachwise") with a public landing page, app shell, multi-step sequences, real email sending via Resend (mailto/copy fallback), unsubscribe + do-not-contact + daily limits, Vercel Cron follow-ups, and rich animated UI. "No automatic sending" and "no unnecessary animation" are relaxed: sending happens only for human-approved, safety-PASS messages; LinkedIn stays copy-ready drafts only (no automation or scraping).

## Objective
Users define a target audience, discover/manage leads, generate personalized LinkedIn messages and cold emails, validate them for safety, approve/edit/reject them, manage follow-ups, and track outreach status. Must be functional end to end, not a static UI.

## Stack
- Backend: Node.js + Express (REST API under `/api`).
- Frontend: static HTML/CSS/vanilla JS served by Express (`public/`).
- Database/Auth: Supabase PostgreSQL + Supabase Auth. Schema in `supabase/schema.sql`.
- LLM: Anthropic API if `ANTHROPIC_API_KEY` is set (model `claude-sonnet-5-5`); otherwise a clearly labeled template fallback behind a provider abstraction. Never present fallback output as AI.
- Config via environment variables; `.env.example` lists names only.

## Features (priority order)
A. **Dashboard** — total leads, qualified leads, messages generated, approved, sent, follow-ups pending. Real counts only.
B. **Lead discovery** — user enters industry, company type, job title, location, audience description (ICP). Leads come from manual entry or CSV import. No fake LinkedIn integration; document the limitation.
C. **Lead management** — fields: name, email, company, job_title, linkedin_url, industry, location, lead_score, status. Add / view / update / delete. Statuses: new, qualified, unqualified, contacted, replied, do_not_contact. Score leads against the ICP.
D. **AI message generation** — LinkedIn message, email subject, email body. Use only lead/campaign data provided; never invent personal facts.
E. **Safety validation** — checks for abusive language, harassment, threats, discrimination, manipulation, misleading claims, unsupported personal claims, unprofessional tone. Returns PASS/FAIL, severity, issues, explanation, suggested correction. A FAIL message can never be approved or sent.
F. **Message approval** — preview, edit, accept, reject, regenerate. Editing re-runs validation and resets approval. Only explicitly approved messages enter the send workflow.
G. **Follow-ups** — status, suggested message, next action, conversation history. Respect opt-out / do_not_contact (and replied) — no follow-ups for those.

## Database (Supabase)
Tables: profiles, leads, campaigns, generated_messages, outreach_history, follow_ups. UUID PKs, timestamps, foreign keys, basic indexes, Row Level Security on every table scoped to `auth.uid()`. Never expose the service-role key; backend forwards the user's JWT so RLS applies.

## Security & compliance
- No raw LinkedIn passwords, no scraping, no bypassing LinkedIn restrictions.
- No secrets in code or git. `.env` ignored.
- No automatic sending: a human must approve; the app records sends (it does not email on the user's behalf in MVP).
- Prevent duplicate messages to the same lead/channel. Respect opt-outs.
- Escape all user content rendered in the UI; validate all inputs server-side.

## UI
Clean professional SaaS dashboard: clear navigation, consistent spacing, responsive, useful tables, status badges, message preview cards, approve/reject actions, visible validation feedback. No placeholder buttons, no fake stats, no unnecessary animation. Every visible action works or is marked unavailable.

## Definition of done
App starts with `npm start`; all features above work end to end; `npm test` passes; README documents setup and honest limitations; changes committed to git.
