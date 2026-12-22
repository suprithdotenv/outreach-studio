-- Allow all AI providers the app can record. Idempotent; safe to re-run.
alter table public.generated_messages drop constraint if exists generated_messages_provider_check;
alter table public.generated_messages add constraint generated_messages_provider_check
  check (provider in ('anthropic','groq','claude-cli','template'));
