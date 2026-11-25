-- Show token usage in the chat (per reply) and in Settings (totals per provider/model).
-- No new tables, so the existing RLS policies (user_id = auth.uid()) still cover every row.

-- Token counts for the AI turn that produced an assistant message. Null for user messages and
-- for messages saved before this migration.
alter table public.messages
  add column prompt_tokens     integer check (prompt_tokens >= 0),
  add column completion_tokens integer check (completion_tokens >= 0);

-- Usage totals per provider/model, optionally since a point in time. SECURITY INVOKER, so the
-- llm_usage RLS policy limits it to the caller's own rows. Summing in the DB avoids PostgREST's
-- row cap on large histories.
create or replace function public.usage_totals(since timestamptz default null)
returns table (
  provider          text,
  model             text,
  prompt_tokens     bigint,
  completion_tokens bigint,
  calls             bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select u.provider,
         u.model,
         coalesce(sum(u.prompt_tokens), 0)::bigint,
         coalesce(sum(u.completion_tokens), 0)::bigint,
         count(*)::bigint
    from public.llm_usage u
   where since is null or u.created_at >= since
   group by u.provider, u.model;
$$;

revoke all on function public.usage_totals(timestamptz) from public, anon;
grant execute on function public.usage_totals(timestamptz) to authenticated;
