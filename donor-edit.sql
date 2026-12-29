-- Lets a donor correct their own details. Each device keeps a secret key made at
-- registration; details change only when that key matches.
create table if not exists public.bd_donor_keys (
  donor_id uuid primary key references public.bd_donors(id) on delete cascade,
  edit_key uuid not null
);
alter table public.bd_donor_keys enable row level security;
revoke all on public.bd_donor_keys from anon, authenticated;

create or replace function public.bd_save_donor(
  p_key uuid, p_old_phone text, p_name text, p_group text, p_phone text, p_area text
) returns text language plpgsql security definer set search_path = '' as $fn$
declare
  d public.bd_donors;
  k uuid;
begin
  if p_key is null then return 'not_allowed'; end if;
  if p_old_phone is null then
    -- new donor
    insert into public.bd_donors (name, blood_group, phone, area)
      values (p_name, p_group, p_phone, p_area) returning * into d;
    insert into public.bd_donor_keys values (d.id, p_key);
    return 'ok';
  end if;
  -- edit
  select * into d from public.bd_donors where phone = p_old_phone for update;
  if not found then return 'not_found'; end if;
  select edit_key into k from public.bd_donor_keys where donor_id = d.id;
  if k is null then
    -- donors from before this feature may link their device until 30 Dec 2026
    if d.created_at > '2026-12-29 14:00+05:30' or now() > '2026-12-31 00:00+05:30' then
      return 'not_allowed';
    end if;
    insert into public.bd_donor_keys values (d.id, p_key);
  elsif k <> p_key then
    return 'not_allowed';
  end if;
  update public.bd_donors set name = p_name, blood_group = p_group, phone = p_phone, area = p_area
    where id = d.id;
  return 'ok';
exception when unique_violation then return 'duplicate';
end $fn$;
revoke all on function public.bd_save_donor(uuid,text,text,text,text,text) from public;
grant execute on function public.bd_save_donor(uuid,text,text,text,text,text) to anon, authenticated;
select 'edit ready' as result;
