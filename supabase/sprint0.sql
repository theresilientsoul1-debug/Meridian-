-- Meridian Sprint 0. Paste into Supabase → SQL Editor → New query → Run. Safe to run more than once.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  month text not null,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, month)
);
alter table public.ai_usage enable row level security;
grant all on public.ai_usage to service_role;
