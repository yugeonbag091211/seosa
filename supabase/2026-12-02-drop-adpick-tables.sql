-- MANUAL ONLY: review and back up the three historical tables before execution.
-- Export any retained settlement call audit records first; confirm consumers are retired.
-- Do not run as part of deploy, tests or CI. Existing product/history/settlement rows are untouched.
-- Replace the cache-hint RPC first so Coupang remains available after dropping the old cache.
-- No CASCADE: unexpected external dependencies must be reviewed explicitly.

begin;

create or replace function public.search_cache_hints(p_mall text, p_ids text[])
returns jsonb
language sql
stable
set search_path = pg_catalog, public
as $$
  with want as (
    select distinct w.pid from unnest(p_ids) as w(pid) where w.pid is not null and w.pid <> ''
  ),
  hits as (
    select c.keyword as raw_kw, btrim(c.keyword) as kw, e.ord, (e.v ->> 'productId') as pid
      from public.coupang_search_cache c
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(c.items) = 'array' then c.items else '[]'::jsonb end
      ) with ordinality as e(v, ord)
     where p_mall = '쿠팡'
  ),
  matched as (
    select h.* from hits h join want w on w.pid = h.pid where h.kw <> ''
  ),
  firsts as (
    select pid, raw_kw, ord
      from (select pid, raw_kw, ord, row_number() over (partition by pid order by raw_kw, ord) as rn from matched) x
     where rn = 1
  ),
  keywords as (
    select pid, jsonb_agg(kw order by first_raw) as kws
      from (select pid, kw, min(raw_kw) as first_raw from matched group by pid, kw) y
     group by pid
  )
  select coalesce(jsonb_agg(jsonb_build_array(f.pid, k.kws) order by f.raw_kw, f.ord), '[]'::jsonb)
    from firsts f join keywords k using (pid)
$$;


drop function if exists public.adpick_acquire(text, int, int, int, int, text);
drop table if exists public.adpick_rate_slots;
drop table if exists public.adpick_search_cache;
drop table if exists public.adpick_api_calls;

commit;
