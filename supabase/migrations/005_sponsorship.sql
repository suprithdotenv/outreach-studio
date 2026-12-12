-- v3 sponsorship agent: organisations, workspaces, events (briefs), shared companies, research jobs, scoring columns,
-- documents, deal room, deliverables, sponsor reports, marketplace, billing, Gmail accounts, ML event log. Idempotent.

-- ---------- helper functions (security definer so policies can check membership without recursion) ----------
create table if not exists public.organisations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  kind text not null default 'club' check (kind in ('club','fest','community','ngo','creator','agency','startup','business')),
  city text,
  plan text not null default 'free' check (plan in ('free','club','fest','agency')),
  plan_renews_at timestamptz,
  credits integer not null default 25 check (credits >= 0),
  credits_period_start timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create table if not exists public.org_members (
  org_id uuid not null references public.organisations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  email text,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index if not exists org_members_user_idx on public.org_members (user_id);

create or replace function public.is_org_member(o uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.org_members where org_id = o and user_id = auth.uid())
$$;
create or replace function public.is_org_owner(o uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.org_members where org_id = o and user_id = auth.uid() and role = 'owner')
$$;

create or replace function public.add_org_owner() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.org_members (org_id, user_id, role) values (new.id, new.owner_id, 'owner') on conflict do nothing;
  return new;
end $$;
drop trigger if exists organisations_owner on public.organisations;
create trigger organisations_owner after insert on public.organisations for each row execute function public.add_org_owner();

-- Plan and credits are changed only by the server (billing webhook / admin), never by a signed-in user.
create or replace function public.protect_org_billing() returns trigger language plpgsql as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' and (new.plan is distinct from old.plan or new.credits is distinct from old.credits
     or new.plan_renews_at is distinct from old.plan_renews_at or new.owner_id is distinct from old.owner_id) then
    raise exception 'plan, credits and owner cannot be changed by the client' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists protect_org_billing on public.organisations;
create trigger protect_org_billing before update on public.organisations for each row execute function public.protect_org_billing();

create table if not exists public.org_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  email text not null,
  role text not null default 'member' check (role in ('member')),
  token text not null unique,
  invited_by uuid not null references auth.users(id) on delete cascade,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.workspaces ( -- an agency's client (or any sub-account of an organisation)
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  kind text not null default 'client',
  created_at timestamptz not null default now()
);
create index if not exists workspaces_org_idx on public.workspaces (org_id);

alter table public.profiles add column if not exists city text default 'Bangalore';
alter table public.profiles add column if not exists active_org_id uuid references public.organisations(id) on delete set null;
alter table public.profiles add column if not exists segment text;

-- ---------- events (the brief / event profile) ----------
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  workspace_id uuid references public.workspaces(id) on delete set null,
  previous_event_id uuid references public.events(id) on delete set null,
  name text not null default 'Untitled event' check (char_length(name) between 1 and 200),
  segment text not null default 'club' check (segment in ('club','fest','community','ngo','creator','agency','startup')),
  event_type text,
  city text,
  event_date date,
  money_needed_by date,
  audience jsonb not null default '{}'::jsonb,
  ask_type text check (ask_type in ('cash','in_kind','both')),
  ask_min numeric,
  ask_max numeric,
  target_amount numeric,
  offer jsonb not null default '[]'::jsonb,
  constraints jsonb not null default '[]'::jsonb,
  credibility jsonb not null default '[]'::jsonb,
  field_confidence jsonb not null default '{}'::jsonb,
  chat jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft','active','done','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists events_user_idx on public.events (user_id);
create index if not exists events_org_idx on public.events (org_id);

-- ---------- shared company knowledge base (readable by all signed-in users, written only by the server) ----------
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_key text not null,
  city_key text not null default '',
  website text,
  city text,
  category text,
  tier text check (tier in ('micro','small','mid','large','csr')),
  size_hint text,
  description text,
  tags jsonb not null default '[]'::jsonb,
  evidence jsonb not null default '[]'::jsonb,   -- [{id, claim, url, kind}]
  routes jsonb not null default '[]'::jsonb,     -- [{type, value, source_url, confidence, verified, label}]
  open_to_sponsor boolean not null default false,
  source text not null default 'research',
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (name_key, city_key)
);
create table if not exists public.research_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid references public.events(id) on delete cascade,
  kind text not null default 'discover' check (kind in ('discover','enrich','verify')),
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  params jsonb not null default '{}'::jsonb,
  result jsonb,
  error text,
  attempts integer not null default 0,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists research_jobs_status_idx on public.research_jobs (status, created_at);

-- ---------- prospects = leads with sponsorship columns ----------
alter table public.leads add column if not exists org_id uuid references public.organisations(id) on delete set null;
alter table public.leads add column if not exists event_id uuid references public.events(id) on delete set null;
alter table public.leads add column if not exists company_id uuid references public.companies(id) on delete set null;
alter table public.leads add column if not exists tier text;
alter table public.leads add column if not exists ask_min numeric;
alter table public.leads add column if not exists ask_max numeric;
alter table public.leads add column if not exists capacity_score integer;
alter table public.leads add column if not exists willingness_score integer;
alter table public.leads add column if not exists reply_score integer;
alter table public.leads add column if not exists expected_value numeric;
alter table public.leads add column if not exists fit_band text;
alter table public.leads add column if not exists reasons jsonb not null default '[]'::jsonb;
alter table public.leads add column if not exists routes jsonb not null default '[]'::jsonb;
alter table public.leads add column if not exists channel_best text;
alter table public.leads add column if not exists route_confidence text;
alter table public.leads add column if not exists portfolio_role text;
alter table public.leads add column if not exists user_feedback text;
alter table public.leads add column if not exists deal_stage text not null default 'researched';
alter table public.leads add column if not exists deal_amount numeric;
alter table public.leads add column if not exists deal_in_kind text;
alter table public.leads add column if not exists source_ref text;
alter table public.leads add column if not exists feature_snapshot jsonb;
do $$ begin
  alter table public.leads drop constraint if exists leads_source_chk;
  alter table public.leads add constraint leads_source_chk check (source is null or source in ('manual','csv','web_search','research','marketplace','memory','carryover'));
  alter table public.leads drop constraint if exists leads_deal_stage_chk;
  alter table public.leads add constraint leads_deal_stage_chk check (deal_stage in ('researched','contacted','replied','negotiating','confirmed','paid','delivered','lost'));
  alter table public.leads drop constraint if exists leads_tier_chk;
  alter table public.leads add constraint leads_tier_chk check (tier is null or tier in ('micro','small','mid','large','csr'));
end $$;
create index if not exists leads_event_idx on public.leads (event_id);
create index if not exists leads_org_idx on public.leads (org_id);

-- ---------- messages: scripts, grounding, reviewer, attachments ----------
alter table public.generated_messages drop constraint if exists generated_messages_channel_check;
alter table public.generated_messages add constraint generated_messages_channel_check check (channel in ('linkedin','email','walkin','phone'));
alter table public.outreach_history drop constraint if exists outreach_history_channel_check;
alter table public.outreach_history add constraint outreach_history_channel_check check (channel in ('linkedin','email','walkin','phone'));
alter table public.generated_messages add column if not exists org_id uuid references public.organisations(id) on delete set null;
alter table public.generated_messages add column if not exists event_id uuid references public.events(id) on delete set null;
alter table public.generated_messages add column if not exists tone text;
alter table public.generated_messages add column if not exists facts_used jsonb not null default '[]'::jsonb;
alter table public.generated_messages add column if not exists reviewer_score integer;
alter table public.generated_messages add column if not exists original_body text;
alter table public.generated_messages add column if not exists attach_doc_ids jsonb not null default '[]'::jsonb;
alter table public.generated_messages add column if not exists example_ids jsonb not null default '[]'::jsonb;
alter table public.generated_messages add column if not exists prompt_version text;

-- ---------- documents (deck, one-pager, agreement, CSR pack, media kit, report) ----------
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid references public.events(id) on delete cascade,
  kind text not null check (kind in ('deck','one_pager','agreement','csr_pack','media_kit','report')),
  title text not null,
  storage_path text not null,
  mime text not null default 'application/pdf',
  size_bytes integer,
  version integer not null default 1,
  created_at timestamptz not null default now()
);
create index if not exists documents_event_idx on public.documents (event_id);

-- ---------- deal room, deliverables, sponsor reports ----------
create table if not exists public.deal_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid references public.events(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  kind text not null default 'note' check (kind in ('note','reply','stage','suggestion')),
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index if not exists deal_notes_lead_idx on public.deal_notes (lead_id);
create table if not exists public.deliverables (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid not null references public.events(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  owner_label text,
  due_date date,
  status text not null default 'todo' check (status in ('todo','doing','done')),
  proof_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists deliverables_event_idx on public.deliverables (event_id);
create table if not exists public.event_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid not null references public.events(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete cascade, -- null = event-wide report
  token text not null unique,
  stats jsonb not null default '{}'::jsonb,     -- {attendance, reach, impressions, ...}
  photos jsonb not null default '[]'::jsonb,    -- [{url, caption}] https links only
  summary text,
  document_id uuid references public.documents(id) on delete set null,
  published boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------- marketplace ----------
create table if not exists public.business_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid references public.companies(id) on delete set null,
  slug text not null unique,
  name text not null check (char_length(name) between 1 and 200),
  city text,
  categories jsonb not null default '[]'::jsonb,
  audience text,
  budget_min numeric,
  budget_max numeric,
  sponsor_types jsonb not null default '[]'::jsonb, -- cash, in_kind
  description text,
  contact_email text,
  open_to_sponsor boolean not null default true,
  status text not null default 'active' check (status in ('active','paused')),
  created_at timestamptz not null default now()
);
create table if not exists public.proposals (
  id uuid primary key default gen_random_uuid(),
  business_profile_id uuid not null references public.business_profiles(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade, -- the organiser who sent it
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid references public.events(id) on delete set null,
  match_score integer,
  pitch text not null check (char_length(pitch) between 1 and 4000),
  ask_amount numeric,
  status text not null default 'new' check (status in ('new','seen','interested','declined')),
  created_at timestamptz not null default now(),
  unique (business_profile_id, event_id)
);

-- ---------- Gmail sending accounts (refresh token encrypted by the server with TOKEN_ENC_KEY) ----------
create table if not exists public.email_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null default 'gmail' check (provider in ('gmail')),
  address text not null,
  token_enc text,
  status text not null default 'active' check (status in ('active','revoked')),
  created_at timestamptz not null default now(),
  unique (user_id, provider)
);

-- ---------- billing ----------
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('plan','credits')),
  plan text,
  credits integer,
  amount_paise integer not null,
  provider text not null default 'razorpay',
  provider_order_id text,
  provider_payment_id text,
  status text not null default 'created' check (status in ('created','paid','failed')),
  created_at timestamptz not null default now()
);
create table if not exists public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organisations(id) on delete cascade,
  delta integer not null,
  reason text not null,
  ref text,
  created_at timestamptz not null default now()
);

-- ---------- ML readiness: one row per step in the funnel, written by the server ----------
create table if not exists public.outreach_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid references public.organisations(id) on delete set null,
  event_id uuid references public.events(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  company_id uuid references public.companies(id) on delete set null,
  type text not null,   -- scored|shown|picked|corrected|drafted|edited|reviewed|approved|sent|replied|positive|confirmed|amount|unsubscribed|proposal
  model_version text,   -- model/prompt version that produced the artefact
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists outreach_events_type_idx on public.outreach_events (type, created_at);

-- ---------- RLS ----------
alter table public.organisations enable row level security;
alter table public.org_members enable row level security;
alter table public.org_invites enable row level security;
alter table public.workspaces enable row level security;
alter table public.events enable row level security;
alter table public.companies enable row level security;
alter table public.research_jobs enable row level security;
alter table public.documents enable row level security;
alter table public.deal_notes enable row level security;
alter table public.deliverables enable row level security;
alter table public.event_reports enable row level security;
alter table public.business_profiles enable row level security;
alter table public.proposals enable row level security;
alter table public.email_accounts enable row level security;
alter table public.payments enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.outreach_events enable row level security;

drop policy if exists orgs_select on public.organisations;
create policy orgs_select on public.organisations for select using (owner_id = auth.uid() or public.is_org_member(id));
drop policy if exists orgs_insert on public.organisations;
create policy orgs_insert on public.organisations for insert with check (owner_id = auth.uid());
drop policy if exists orgs_update on public.organisations;
create policy orgs_update on public.organisations for update using (public.is_org_owner(id)) with check (public.is_org_owner(id));
drop policy if exists orgs_delete on public.organisations;
create policy orgs_delete on public.organisations for delete using (public.is_org_owner(id));

drop policy if exists members_select on public.org_members;
create policy members_select on public.org_members for select using (user_id = auth.uid() or public.is_org_member(org_id));
drop policy if exists members_delete on public.org_members;
create policy members_delete on public.org_members for delete using (public.is_org_owner(org_id) and role <> 'owner');
drop policy if exists invites_owner on public.org_invites;
create policy invites_owner on public.org_invites for all using (public.is_org_owner(org_id)) with check (public.is_org_owner(org_id) and invited_by = auth.uid());
drop policy if exists workspaces_select on public.workspaces;
create policy workspaces_select on public.workspaces for select using (public.is_org_member(org_id));
drop policy if exists workspaces_write on public.workspaces;
create policy workspaces_write on public.workspaces for all using (public.is_org_owner(org_id)) with check (public.is_org_owner(org_id));

-- Rows owned by a user, also visible and editable by members of the row's organisation.
do $$ declare t text; begin
  foreach t in array array['events','documents','deal_notes','deliverables','event_reports'] loop
    execute format('drop policy if exists %I on public.%I', t || '_own_or_org', t);
    execute format('create policy %I on public.%I for all using (user_id = auth.uid() or (org_id is not null and public.is_org_member(org_id))) with check (user_id = auth.uid() and (org_id is null or public.is_org_member(org_id)))', t || '_own_or_org', t);
  end loop;
end $$;
-- Team access to prospects and drafts that belong to an organisation (added next to the existing owner policies).
drop policy if exists leads_org on public.leads;
create policy leads_org on public.leads for all using (org_id is not null and public.is_org_member(org_id)) with check (org_id is not null and public.is_org_member(org_id));
drop policy if exists messages_org on public.generated_messages;
create policy messages_org on public.generated_messages for all using (org_id is not null and public.is_org_member(org_id)) with check (org_id is not null and public.is_org_member(org_id));

drop policy if exists companies_read on public.companies;
create policy companies_read on public.companies for select using (auth.uid() is not null);
drop policy if exists jobs_select on public.research_jobs;
create policy jobs_select on public.research_jobs for select using (user_id = auth.uid() or (org_id is not null and public.is_org_member(org_id)));
drop policy if exists jobs_insert on public.research_jobs;
create policy jobs_insert on public.research_jobs for insert with check (user_id = auth.uid() and status = 'queued');

drop policy if exists business_select on public.business_profiles;
create policy business_select on public.business_profiles for select using (user_id = auth.uid() or (open_to_sponsor and status = 'active'));
drop policy if exists business_write on public.business_profiles;
create policy business_write on public.business_profiles for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists proposals_select on public.proposals;
create policy proposals_select on public.proposals for select using (user_id = auth.uid() or exists (select 1 from public.business_profiles b where b.id = business_profile_id and b.user_id = auth.uid()));
drop policy if exists proposals_insert on public.proposals;
create policy proposals_insert on public.proposals for insert with check (user_id = auth.uid() and status = 'new');
drop policy if exists proposals_update on public.proposals;
create policy proposals_update on public.proposals for update using (exists (select 1 from public.business_profiles b where b.id = business_profile_id and b.user_id = auth.uid()));

drop policy if exists email_accounts_own on public.email_accounts;
create policy email_accounts_own on public.email_accounts for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists payments_select on public.payments;
create policy payments_select on public.payments for select using (public.is_org_member(org_id));
drop policy if exists ledger_select on public.credit_ledger;
create policy ledger_select on public.credit_ledger for select using (public.is_org_member(org_id));
drop policy if exists oe_select on public.outreach_events;
create policy oe_select on public.outreach_events for select using (user_id = auth.uid() or (org_id is not null and public.is_org_member(org_id)));
drop policy if exists oe_insert on public.outreach_events;
create policy oe_insert on public.outreach_events for insert with check (user_id = auth.uid());

grant select, insert, update, delete on public.organisations, public.org_members, public.org_invites, public.workspaces, public.events,
  public.research_jobs, public.documents, public.deal_notes, public.deliverables, public.event_reports, public.business_profiles,
  public.proposals, public.email_accounts to authenticated;
grant select on public.companies, public.payments, public.credit_ledger to authenticated;
grant select, insert on public.outreach_events to authenticated;
