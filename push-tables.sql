-- Private tables for phone alerts. Only the "notify" function can read them.
create table if not exists public.bd_push (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  blood_group text check (blood_group in ('A+','A-','B+','B-','AB+','AB-','O+','O-')),
  request_id uuid,
  created_at timestamptz not null default now()
);
create table if not exists public.bd_push_config (
  id int primary key check (id = 1),
  public_key text not null,
  private_key text not null
);
create table if not exists public.bd_push_log (
  request_id uuid not null,
  kind text not null,
  sent_at timestamptz not null default now(),
  primary key (request_id, kind)
);
alter table public.bd_push enable row level security;
alter table public.bd_push_config enable row level security;
alter table public.bd_push_log enable row level security;
revoke all on public.bd_push, public.bd_push_config, public.bd_push_log from anon, authenticated;
grant all on public.bd_push, public.bd_push_config, public.bd_push_log to service_role;
grant select on public.bd_requests to service_role;
