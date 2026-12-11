-- AI Lead Outreach MVP schema. Run in the Supabase SQL editor (idempotent where practical).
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
  provider text not null check (provider in ('anthropic','template')),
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
-- One live (non-rejected) message per lead and channel: prevents duplicate outreach.
create unique index if not exists messages_lead_channel_uq
  on public.generated_messages (lead_id, channel) where approval_status <> 'rejected';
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
