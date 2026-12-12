-- Where a lead came from and the public page that evidences it (idempotent).
alter table public.leads add column if not exists source text;
alter table public.leads add column if not exists evidence_url text;
alter table public.leads add column if not exists evidence_note text;
