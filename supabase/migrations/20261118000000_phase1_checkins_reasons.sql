-- Phase 1: scheduler reasons, check-in follow-ups and statuses, off mode until a time.
-- No new tables, so existing RLS policies (user_id = auth.uid()) still cover every column.

-- FR8.6: the scheduler returns 2–4 plain-language reasons per block ("Why this slot?").
alter table public.schedule_blocks
  add column reasons text[] not null default '{}';

-- FR4.5: at most one follow-up per check-in.
alter table public.checkins
  add column followup_at timestamptz;

-- FR4.2: check-in answers.
alter table public.checkins
  add constraint checkins_status_check
  check (status is null or status in ('on_it', 'done', 'partial', 'not_doing', 'something_else', 'no_response'));

-- FR6.3 / FR6.4: "off" until the next wake time (null = no automatic switch back).
alter table public.profiles
  add column off_until timestamptz;

-- Common query paths for the check-in engine and planning.
create index if not exists checkins_block on public.checkins (block_id);
create index if not exists schedule_blocks_task on public.schedule_blocks (task_id);
