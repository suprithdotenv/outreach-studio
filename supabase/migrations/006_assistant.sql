-- Voice-first assistant: conversations, turns, background research tasks, live events, findings, memory, usage caps.
-- Idempotent. Run after 005.
-- Access model: signed-in users can READ their own rows and may edit their own memories. Everything else is written only
-- by the server (service role), so nothing a browser sends can queue work, inject unbounded model input, fake checked
-- evidence or reset a limit.

create table if not exists public.brain_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid references public.events(id) on delete set null, -- created when prospects are first saved
  title text not null default 'New conversation' check (char_length(title) <= 200),
  objective jsonb not null default '{}'::jsonb,
  turn_token text,
  turn_started_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists brain_conversations_user_idx on public.brain_conversations (user_id, updated_at desc);

create table if not exists public.brain_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  user_id uuid not null,
  seq integer not null,
  role text not null check (role in ('user','assistant')),
  content jsonb not null default '[]'::jsonb, -- model API content blocks, append-only
  text text not null default '',              -- what the person sees
  turn_id text,
  created_at timestamptz not null default now(),
  unique (conversation_id, seq),
  foreign key (conversation_id, user_id) references public.brain_conversations (id, user_id) on delete cascade
);

create table if not exists public.brain_tasks (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  user_id uuid not null,
  status text not null default 'queued' check (status in ('queued','running','done','failed','cancelled')),
  params jsonb not null default '{}'::jsonb,
  result jsonb,
  error text,
  attempts integer not null default 0,
  lease_token text,
  locked_at timestamptz,
  cancel_requested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (conversation_id, user_id) references public.brain_conversations (id, user_id) on delete cascade
);
create index if not exists brain_tasks_status_idx on public.brain_tasks (status, created_at);
-- at most one live (not being cancelled) research task per conversation
create unique index if not exists brain_tasks_one_live on public.brain_tasks (conversation_id) where status in ('queued','running') and cancel_requested_at is null;

create table if not exists public.brain_events (
  id uuid primary key default gen_random_uuid(),
  n bigint generated always as identity, -- stream cursor
  conversation_id uuid not null,
  user_id uuid not null,
  task_id uuid references public.brain_tasks(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (conversation_id, user_id) references public.brain_conversations (id, user_id) on delete cascade
);
create index if not exists brain_events_conv_idx on public.brain_events (conversation_id, n);

create table if not exists public.brain_findings (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  user_id uuid not null,
  task_id uuid references public.brain_tasks(id) on delete set null,
  key text not null, -- dedupe: normalised organisation + programme
  name text not null check (char_length(name) <= 200),
  data jsonb not null default '{}'::jsonb,
  lead_id uuid references public.leads(id) on delete set null,
  dismissed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (conversation_id, key),
  foreign key (conversation_id, user_id) references public.brain_conversations (id, user_id) on delete cascade
);

create table if not exists public.brain_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  text text not null check (char_length(text) between 1 and 300),
  source text not null default 'said' check (source in ('said','edited')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists brain_memories_user_idx on public.brain_memories (user_id);

-- Daily caps. A unit is reserved by inserting the next slot; the unique key makes concurrent reservations safe.
create table if not exists public.brain_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  kind text not null check (kind in ('turn','task','transcribe')),
  slot integer not null,
  created_at timestamptz not null default now(),
  unique (user_id, day, kind, slot)
);

do $$
declare t text;
begin
  foreach t in array array['brain_conversations','brain_messages','brain_tasks','brain_events','brain_findings','brain_memories','brain_usage'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (user_id = auth.uid())', t || '_read', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  foreach t in array array['brain_conversations','brain_messages'] loop
    execute format('drop policy if exists %I on public.%I', t || '_write', t);
  end loop;
  foreach t in array array['brain_memories'] loop
    execute format('grant insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_write', t);
    execute format('create policy %I on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t || '_write', t);
  end loop;
end $$;

-- A user could queue a research job against another tenant's event or organisation (005 only checked user_id).
drop policy if exists jobs_insert on public.research_jobs;
create policy jobs_insert on public.research_jobs for insert to authenticated with check (
  user_id = auth.uid() and status = 'queued'
  and (org_id is null or public.is_org_member(org_id))
  and (event_id is null or exists (select 1 from public.events e where e.id = event_id and (e.user_id = auth.uid() or public.is_org_member(e.org_id))))
);
