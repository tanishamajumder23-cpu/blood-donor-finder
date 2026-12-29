-- A donor who has just given blood cannot give again for 90 days (men) or 120 days (women),
-- as per the National Blood Transfusion Council guidelines, 2017.
begin;
alter table public.bd_donors add column if not exists next_date date
  generated always as (last_donated + case when gender = 'Male' then 90 else 120 end) stored;
alter table public.bd_push add column if not exists donor_phone text;

-- gender and last donation date stay private; the page can read only the next possible date
revoke select on public.bd_donors from anon, authenticated;
grant select (id, name, blood_group, phone, area, created_at, next_date) on public.bd_donors to anon, authenticated;
grant select on public.bd_donors to service_role;

-- 1) the database itself refuses a donor who is still in the waiting period
create or replace function public.bd_check_gap() returns trigger
language plpgsql security definer set search_path = '' as $fn$
begin
  if new.status = 'accepted' and old.status = 'open' and exists (
    select 1 from public.bd_donors
    where phone = new.accepted_phone and next_date > (now() at time zone 'Asia/Kolkata')::date
  ) then
    raise exception 'not_eligible';
  end if;
  return new;
end $fn$;
drop trigger if exists bd_check_gap on public.bd_requests;
create trigger bd_check_gap before update on public.bd_requests
  for each row execute function public.bd_check_gap();

-- 2) the family confirms that blood was received: close the request and note the date
create or replace function public.bd_blood_received(p_request uuid) returns date
language plpgsql security definer set search_path = '' as $fn$
declare
  p text;
  n date;
begin
  update public.bd_requests set status = 'closed'
    where id = p_request and status = 'accepted' returning accepted_phone into p;
  if not found then return null; end if;
  update public.bd_donors set last_donated = current_date where phone = p returning next_date into n;
  return n;
end $fn$;
revoke all on function public.bd_blood_received(uuid) from public;
grant execute on function public.bd_blood_received(uuid) to anon, authenticated;

-- 3) registering and editing now also take gender and the last donation date
drop function if exists public.bd_save_donor(uuid, text, text, text, text, text);
create or replace function public.bd_save_donor(
  p_key uuid, p_old_phone text, p_name text, p_group text, p_phone text, p_area text,
  p_gender text default null, p_last date default null
) returns text language plpgsql security definer set search_path = '' as $fn$
declare
  d public.bd_donors;
  k uuid;
begin
  if p_key is null then return 'not_allowed'; end if;
  if p_old_phone is null then
    insert into public.bd_donors (name, blood_group, phone, area, gender, last_donated)
      values (p_name, p_group, p_phone, p_area, p_gender, p_last) returning * into d;
    insert into public.bd_donor_keys values (d.id, p_key);
    return 'ok';
  end if;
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
  -- the last donation date can move forward but never back
  update public.bd_donors set name = p_name, blood_group = p_group, phone = p_phone, area = p_area,
    gender = coalesce(p_gender, gender), last_donated = greatest(last_donated, p_last)
    where id = d.id;
  return 'ok';
exception when unique_violation then return 'duplicate';
end $fn$;
revoke all on function public.bd_save_donor(uuid,text,text,text,text,text,text,date) from public;
grant execute on function public.bd_save_donor(uuid,text,text,text,text,text,text,date) to anon, authenticated;
commit;
notify pgrst, 'reload schema';
select 'gap ready' as result;
