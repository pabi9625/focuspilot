-- FocusPilot — initial schema (REQUIREMENTS.md §8)
-- Every table: user_id -> auth.users, RLS enabled, policies user_id = auth.uid().
-- All instants are timestamptz (UTC). The user's timezone lives in profiles.timezone.
-- No secrets (AI keys, calendar tokens) are ever stored in this database.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
create table public.profiles (
  user_id      uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  display_name text,
  timezone     text not null default 'Asia/Colombo',
  mode         text not null default 'on' check (mode in ('on', 'off')),
  settings     jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

-- Create a profile automatically when a user signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)))
  on conflict (user_id) do nothing;
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- calendar_accounts  (NO tokens here — tokens live in chrome.storage.local)
-- ---------------------------------------------------------------------------
create table public.calendar_accounts (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null default auth.uid() references auth.users(id) on delete cascade,
  provider               text not null check (provider in ('google', 'microsoft')),
  email                  text not null,
  is_primary             boolean not null default false,
  focuspilot_calendar_id text,
  last_synced_at         timestamptz,
  unique (user_id, provider, email),
  unique (id, user_id)
);
-- At most one primary account per user.
create unique index calendar_accounts_one_primary
  on public.calendar_accounts (user_id) where is_primary;

-- ---------------------------------------------------------------------------
-- external_events
-- ---------------------------------------------------------------------------
create table public.external_events (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_id        uuid not null,
  provider_event_id text not null,
  title             text, -- NULL when "Send event titles to AI" is off (FR9.2)
  start_at          timestamptz not null,
  end_at            timestamptz not null,
  is_all_day        boolean not null default false,
  is_busy           boolean not null default true,
  updated_at        timestamptz not null default now(),
  check (end_at >= start_at),
  unique (account_id, provider_event_id),
  -- composite FK: the account must belong to the same user
  foreign key (account_id, user_id) references public.calendar_accounts (id, user_id) on delete cascade
);
create index external_events_user_start on public.external_events (user_id, start_at);
create trigger external_events_updated_at
  before update on public.external_events
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- tasks
-- ---------------------------------------------------------------------------
create table public.tasks (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title             text not null,
  category          text not null default 'general',
  est_minutes       integer not null check (est_minutes > 0),
  remaining_minutes integer not null check (remaining_minutes >= 0),
  deadline_at       timestamptz,
  priority          smallint not null default 3 check (priority between 1 and 5),
  preferred_time    text,
  splittable        boolean not null default true,
  min_chunk_minutes integer not null default 30 check (min_chunk_minutes > 0),
  status            text not null default 'open' check (status in ('open', 'done', 'dropped')),
  created_at        timestamptz not null default now(),
  unique (id, user_id)
);
create index tasks_user_status on public.tasks (user_id, status);

-- ---------------------------------------------------------------------------
-- schedule_blocks
-- ---------------------------------------------------------------------------
create table public.schedule_blocks (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id         uuid not null,
  start_at        timestamptz not null,
  end_at          timestamptz not null,
  status          text not null default 'planned'
                  check (status in ('planned', 'active', 'done', 'partial', 'skipped', 'no_response', 'moved')),
  google_event_id text,
  created_by      text not null default 'ai' check (created_by in ('ai', 'user')),
  check (end_at > start_at),
  unique (id, user_id),
  foreign key (task_id, user_id) references public.tasks (id, user_id) on delete cascade
);
create index schedule_blocks_user_start on public.schedule_blocks (user_id, start_at);

-- ---------------------------------------------------------------------------
-- protected_blocks
-- ---------------------------------------------------------------------------
create table public.protected_blocks (
  id       uuid primary key default gen_random_uuid(),
  user_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type     text not null check (type in ('free_time', 'off', 'other')),
  label    text,
  start_at timestamptz not null,
  end_at   timestamptz not null,
  rrule    text,
  check (end_at > start_at)
);
create index protected_blocks_user_start on public.protected_blocks (user_id, start_at);

-- ---------------------------------------------------------------------------
-- availability_rules  (local wall-clock times in profiles.timezone)
-- ---------------------------------------------------------------------------
create table public.availability_rules (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  weekday    smallint not null check (weekday between 0 and 6), -- 0 = Sunday
  start_time time not null,
  end_time   time not null,
  kind       text not null check (kind in ('work', 'study', 'deep_work', 'off'))
);
create index availability_rules_user on public.availability_rules (user_id, weekday);

-- ---------------------------------------------------------------------------
-- checkins  (unique(block_id, slot_at) keeps alarm handlers idempotent)
-- ---------------------------------------------------------------------------
create table public.checkins (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  block_id       uuid not null,
  slot_at        timestamptz not null,
  asked_at       timestamptz,
  answered_at    timestamptz,
  status         text,
  note           text,
  actual_minutes integer check (actual_minutes >= 0),
  unique (block_id, slot_at),
  foreign key (block_id, user_id) references public.schedule_blocks (id, user_id) on delete cascade
);
create index checkins_user_slot on public.checkins (user_id, slot_at);

-- ---------------------------------------------------------------------------
-- user_memory
-- ---------------------------------------------------------------------------
create table public.user_memory (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category   text not null default 'general',
  fact       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index user_memory_user on public.user_memory (user_id);
create trigger user_memory_updated_at
  before update on public.user_memory
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- stats_hourly
-- ---------------------------------------------------------------------------
create table public.stats_hourly (
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category        text not null,
  weekday         smallint not null check (weekday between 0 and 6),
  hour            smallint not null check (hour between 0 and 23),
  planned_count   integer not null default 0 check (planned_count >= 0),
  done_count      integer not null default 0 check (done_count >= 0),
  completion_rate real not null default 0 check (completion_rate between 0 and 1),
  updated_at      timestamptz not null default now(),
  primary key (user_id, category, weekday, hour)
);

-- ---------------------------------------------------------------------------
-- messages  (trimmed to 90 days — implemented in Phase 1)
-- ---------------------------------------------------------------------------
create table public.messages (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  role       text not null check (role in ('user', 'assistant', 'system', 'tool')),
  content    text not null default '',
  tool_calls jsonb,
  created_at timestamptz not null default now()
);
create index messages_user_created on public.messages (user_id, created_at);

-- ---------------------------------------------------------------------------
-- insights
-- ---------------------------------------------------------------------------
create table public.insights (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  period_start date not null,
  period_end   date not null,
  content      text not null,
  created_at   timestamptz not null default now(),
  check (period_end >= period_start)
);
create index insights_user_period on public.insights (user_id, period_start);

-- ---------------------------------------------------------------------------
-- llm_usage  (no prompt contents, no keys — FR-AI8)
-- ---------------------------------------------------------------------------
create table public.llm_usage (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  provider          text not null,
  model             text not null,
  prompt_tokens     integer not null default 0 check (prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  created_at        timestamptz not null default now()
);
create index llm_usage_user_created on public.llm_usage (user_id, created_at);

-- ---------------------------------------------------------------------------
-- Row Level Security: enable on every table, owner-only policies for
-- select / insert / update / delete. Only the "authenticated" role gets access.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'calendar_accounts', 'external_events', 'tasks', 'schedule_blocks',
    'protected_blocks', 'availability_rules', 'checkins', 'user_memory',
    'stats_hourly', 'messages', 'insights', 'llm_usage'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);

    execute format(
      'create policy "%1$s_select_own" on public.%1$I for select to authenticated using (user_id = (select auth.uid()))', t);
    execute format(
      'create policy "%1$s_insert_own" on public.%1$I for insert to authenticated with check (user_id = (select auth.uid()))', t);
    execute format(
      'create policy "%1$s_update_own" on public.%1$I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format(
      'create policy "%1$s_delete_own" on public.%1$I for delete to authenticated using (user_id = (select auth.uid()))', t);

    -- anon never touches app data.
    execute format('revoke all on public.%I from anon', t);
  end loop;
end;
$$;
