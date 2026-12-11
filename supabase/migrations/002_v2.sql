-- Reachwise v2 migration. Idempotent: safe to run more than once. For an EXISTING v1 database (v1 schema.sql already applied).
-- Fresh databases should use supabase/schema.sql instead (it includes this file).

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
