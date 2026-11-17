-- Phase 3: weekly insights (FR8.4) and "Delete all my data" (FR9.4).
-- No new tables, so the existing RLS policies (user_id = auth.uid()) still cover every row.

-- FR8.4: one insight per user per week, so the Sunday-evening job is idempotent (upsert).
drop index if exists public.insights_user_period;
alter table public.insights
  add constraint insights_user_period_key unique (user_id, period_start);

-- FR9.4: delete the signed-in user's account. Every table references auth.users(id) ON DELETE
-- CASCADE, so this removes all of the user's rows in one transaction.
-- SECURITY DEFINER: a signed-in user can't delete from auth.users directly. The function only ever
-- deletes the caller (auth.uid()), never takes an id, and runs with an empty search_path.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
