-- Reachwise full schema (v1 + v2). Use this for a FRESH database; it is also safe to re-run on an up-to-date one.
-- For an existing v1 database, run supabase/migrations/002_v2.sql instead.
create extension if not exists pgcrypto;

create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  company text,
  role text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null,
  industry text, company_type text, job_title text, location text,
  icp_description text,
  offer text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  campaign_id uuid references public.campaigns(id) on delete set null,
  name text not null,
  email text,
  company text, job_title text, linkedin_url text, industry text, location text,
  lead_score integer not null default 0 check (lead_score between 0 and 100),
  status text not null default 'new'
    check (status in ('new','qualified','unqualified','contacted','replied','do_not_contact')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists leads_user_email_uq on public.leads (user_id, lower(email)) where email is not null;
create index if not exists leads_user_idx on public.leads (user_id);
create index if not exists leads_status_idx on public.leads (user_id, status);
create index if not exists leads_campaign_idx on public.leads (campaign_id);

create table if not exists public.generated_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  channel text not null check (channel in ('linkedin','email')),
  subject text,
  body text not null,
  provider text not null check (provider in ('anthropic','groq','claude-cli','template')),
  validation_result text not null check (validation_result in ('PASS','FAIL')),
  severity text not null default 'none' check (severity in ('none','low','medium','high')),
  issues jsonb not null default '[]'::jsonb,
  explanation text,
  suggestion text,
  approval_status text not null default 'pending' check (approval_status in ('pending','approved','rejected','sent')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- A FAIL message can never be approved or sent (enforced in the database too).
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'messages_pass_before_approval') then
    alter table public.generated_messages add constraint messages_pass_before_approval
      check (approval_status not in ('approved','sent') or validation_result = 'PASS');
  end if;
end $$;
-- (The v1 one-live-message-per-lead-and-channel unique index is intentionally NOT created here: v2 replaces it
-- with messages_lead_channel_step_uq below, and re-creating it would fail once multi-step messages exist.)
create index if not exists messages_user_idx on public.generated_messages (user_id);
create index if not exists messages_lead_idx on public.generated_messages (lead_id);
create index if not exists messages_status_idx on public.generated_messages (user_id, approval_status);

create table if not exists public.outreach_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  message_id uuid references public.generated_messages(id) on delete set null,
  channel text not null check (channel in ('linkedin','email')),
  direction text not null check (direction in ('outbound','inbound','system')),
  event text not null,
  content text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists history_user_idx on public.outreach_history (user_id);
create index if not exists history_lead_idx on public.outreach_history (lead_id);

create table if not exists public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  message_id uuid references public.generated_messages(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','sent','skipped')),
  suggested_message text,
  next_action text,
  due_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists followups_user_idx on public.follow_ups (user_id);
create index if not exists followups_lead_idx on public.follow_ups (lead_id);
create index if not exists followups_status_idx on public.follow_ups (user_id, status);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['profiles','campaigns','leads','generated_messages','outreach_history','follow_ups'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- Profile row on signup
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name) values (new.id, new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Row Level Security: every table scoped to auth.uid()
alter table public.profiles enable row level security;
alter table public.campaigns enable row level security;
alter table public.leads enable row level security;
alter table public.generated_messages enable row level security;
alter table public.outreach_history enable row level security;
alter table public.follow_ups enable row level security;

drop policy if exists profiles_own on public.profiles;
create policy profiles_own on public.profiles for all
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists campaigns_own on public.campaigns;
create policy campaigns_own on public.campaigns for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists leads_own on public.leads;
create policy leads_own on public.leads for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and (campaign_id is null or exists (select 1 from public.campaigns c where c.id = campaign_id and c.user_id = auth.uid())));

drop policy if exists messages_own on public.generated_messages;
create policy messages_own on public.generated_messages for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.leads l where l.id = lead_id and l.user_id = auth.uid())
    and (campaign_id is null or exists (select 1 from public.campaigns c where c.id = campaign_id and c.user_id = auth.uid())));

drop policy if exists history_own on public.outreach_history;
create policy history_own on public.outreach_history for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.leads l where l.id = lead_id and l.user_id = auth.uid())
    and (message_id is null or exists (select 1 from public.generated_messages g where g.id = message_id and g.user_id = auth.uid())));

drop policy if exists followups_own on public.follow_ups;
create policy followups_own on public.follow_ups for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.leads l where l.id = lead_id and l.user_id = auth.uid())
    and (message_id is null or exists (select 1 from public.generated_messages g where g.id = message_id and g.user_id = auth.uid())));


-- =====================================================================
-- v2 (Reachwise): contents of supabase/migrations/002_v2.sql (idempotent)
-- =====================================================================
-- Reachwise v2 migration. Idempotent: safe to run more than once. Run AFTER schema.sql (v1) in the Supabase SQL editor.

-- ---------- profiles: sender identity, limits, compliance footer ----------
alter table public.profiles add column if not exists sender_name text;
alter table public.profiles add column if not exists sender_email text;
alter table public.profiles add column if not exists reply_to text;
alter table public.profiles add column if not exists signature text;
alter table public.profiles add column if not exists daily_limit integer not null default 30;
alter table public.profiles add column if not exists timezone text not null default 'UTC';
alter table public.profiles add column if not exists physical_address text;
alter table public.profiles add column if not exists onboarding_done boolean not null default false;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_daily_limit_chk') then
    alter table public.profiles add constraint profiles_daily_limit_chk check (daily_limit between 1 and 200);
  end if;
end $$;

-- ---------- campaigns ----------
alter table public.campaigns add column if not exists status text not null default 'draft';
alter table public.campaigns add column if not exists send_window_start smallint;
alter table public.campaigns add column if not exists send_window_end smallint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campaigns_status_chk') then
    alter table public.campaigns add constraint campaigns_status_chk check (status in ('draft','active','paused','done'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'campaigns_window_chk') then
    alter table public.campaigns add constraint campaigns_window_chk
      check ((send_window_start is null or send_window_start between 0 and 24) and (send_window_end is null or send_window_end between 0 and 24));
  end if;
end $$;
create index if not exists campaigns_status_idx on public.campaigns (status);

-- ---------- leads: pipeline, source, unsubscribe, notes, tags ----------
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'leads' and column_name = 'pipeline_stage') then
    alter table public.leads add column pipeline_stage text not null default 'new';
    -- one-time backfill from the v1 status
    update public.leads set pipeline_stage = case status when 'contacted' then 'contacted' when 'replied' then 'replied' else 'new' end;
  end if;
end $$;
alter table public.leads add column if not exists position double precision not null default 0;
alter table public.leads add column if not exists source text not null default 'manual';
alter table public.leads add column if not exists unsubscribed_at timestamptz;
alter table public.leads add column if not exists notes text;
alter table public.leads add column if not exists tags text[] not null default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'leads_stage_chk') then
    alter table public.leads add constraint leads_stage_chk check (pipeline_stage in ('new','contacted','replied','meeting','won','lost'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'leads_source_chk') then
    alter table public.leads add constraint leads_source_chk check (source in ('manual','csv'));
  end if;
end $$;
create index if not exists leads_stage_idx on public.leads (user_id, pipeline_stage, position);

-- ---------- sequence_steps ----------
create table if not exists public.sequence_steps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  step_no integer not null check (step_no between 1 and 5),
  delay_days integer not null default 0 check (delay_days between 0 and 90),
  subject_hint text,
  body_hint text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, step_no)
);
create index if not exists steps_user_idx on public.sequence_steps (user_id);

-- ---------- enrollments ----------
create table if not exists public.enrollments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  status text not null default 'active' check (status in ('active','paused','completed','replied','unsubscribed','stopped')),
  current_step integer not null default 1,
  next_send_at timestamptz,
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, lead_id)
);
create index if not exists enrollments_due_idx on public.enrollments (status, next_send_at);
create index if not exists enrollments_user_idx on public.enrollments (user_id);
create index if not exists enrollments_lead_idx on public.enrollments (lead_id);

-- ---------- generated_messages: step/enrollment/send state ----------
alter table public.generated_messages add column if not exists step_no integer not null default 1;
alter table public.generated_messages add column if not exists enrollment_id uuid references public.enrollments(id) on delete set null;
alter table public.generated_messages add column if not exists send_status text not null default 'none';
alter table public.generated_messages add column if not exists provider_message_id text;
alter table public.generated_messages add column if not exists error text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'messages_send_status_chk') then
    alter table public.generated_messages add constraint messages_send_status_chk check (send_status in ('none','queued','sent','failed','bounced'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'messages_step_chk') then
    alter table public.generated_messages add constraint messages_step_chk check (step_no >= 1);
  end if;
end $$;
-- Replace the v1 one-per-lead-and-channel rule with one-per-lead/channel/enrollment/step.
drop index if exists public.messages_lead_channel_uq;
create unique index if not exists messages_lead_channel_step_uq
  on public.generated_messages (lead_id, channel, coalesce(enrollment_id, '00000000-0000-0000-0000-000000000000'::uuid), step_no)
  where approval_status <> 'rejected';
create index if not exists messages_enrollment_idx on public.generated_messages (enrollment_id);
create index if not exists messages_provider_id_idx on public.generated_messages (provider_message_id);
create index if not exists history_event_idx on public.outreach_history (user_id, event, created_at);

-- ---------- suppressions ----------
create table if not exists public.suppressions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  email text not null,
  reason text not null default 'do_not_contact' check (reason in ('unsubscribe','do_not_contact','bounce','complaint')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists suppressions_user_email_uq on public.suppressions (user_id, lower(email));

-- ---------- updated_at triggers for new tables ----------
do $$
declare t text;
begin
  foreach t in array array['sequence_steps','enrollments','suppressions'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- ---------- Row Level Security ----------
alter table public.sequence_steps enable row level security;
alter table public.enrollments enable row level security;
alter table public.suppressions enable row level security;

drop policy if exists steps_own on public.sequence_steps;
create policy steps_own on public.sequence_steps for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.campaigns c where c.id = campaign_id and c.user_id = auth.uid()));

drop policy if exists enrollments_own on public.enrollments;
create policy enrollments_own on public.enrollments for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.campaigns c where c.id = campaign_id and c.user_id = auth.uid())
    and exists (select 1 from public.leads l where l.id = lead_id and l.user_id = auth.uid()));

drop policy if exists suppressions_own on public.suppressions;
drop policy if exists suppressions_select on public.suppressions;
drop policy if exists suppressions_insert on public.suppressions;
drop policy if exists suppressions_delete on public.suppressions;
-- Users can read their suppressions, and add/remove only the manual kinds. 'unsubscribe' and 'complaint'
-- rows are written by the service role (unsubscribe page, webhook) and cannot be inserted, changed or removed by users.
-- There is deliberately no UPDATE policy.
create policy suppressions_select on public.suppressions for select using (user_id = auth.uid());
create policy suppressions_insert on public.suppressions for insert
  with check (user_id = auth.uid() and reason in ('do_not_contact','bounce'));
create policy suppressions_delete on public.suppressions for delete
  using (user_id = auth.uid() and reason in ('do_not_contact','bounce'));

-- messages policy now also checks enrollment ownership
drop policy if exists messages_own on public.generated_messages;
create policy messages_own on public.generated_messages for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
    and exists (select 1 from public.leads l where l.id = lead_id and l.user_id = auth.uid())
    and (campaign_id is null or exists (select 1 from public.campaigns c where c.id = campaign_id and c.user_id = auth.uid()))
    and (enrollment_id is null or exists (select 1 from public.enrollments e where e.id = enrollment_id and e.user_id = auth.uid())));

-- ---------- compliance guards (defense in depth; the service role bypasses them) ----------
-- A signed-in user cannot clear leads.unsubscribed_at or delete unsubscribe/complaint suppressions.
create or replace function public.protect_unsubscribed() returns trigger language plpgsql as $$
begin
  if old.unsubscribed_at is not null and new.unsubscribed_at is distinct from old.unsubscribed_at
     and coalesce(auth.role(), '') = 'authenticated' then
    raise exception 'unsubscribed_at cannot be changed once set' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists protect_unsubscribed on public.leads;
create trigger protect_unsubscribed before update on public.leads for each row execute function public.protect_unsubscribed();

create or replace function public.protect_suppressions() returns trigger language plpgsql as $$
begin
  if old.reason in ('unsubscribe','complaint') and coalesce(auth.role(), '') = 'authenticated' then
    raise exception 'unsubscribe and complaint suppressions cannot be removed or changed' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists protect_suppressions on public.suppressions;
create trigger protect_suppressions before update or delete on public.suppressions for each row execute function public.protect_suppressions();

-- ---------- table privileges for the signed-in role (RLS still applies) ----------
grant select, insert, update, delete on public.sequence_steps, public.enrollments, public.suppressions to authenticated;

-- v2.1: allow all recorded AI providers on databases created before this change (idempotent).
alter table public.generated_messages drop constraint if exists generated_messages_provider_check;
alter table public.generated_messages add constraint generated_messages_provider_check
  check (provider in ('anthropic','groq','claude-cli','template'));

-- v2.2: discovery provenance on leads (idempotent).
alter table public.leads add column if not exists source text;
alter table public.leads add column if not exists evidence_url text;
alter table public.leads add column if not exists evidence_note text;
