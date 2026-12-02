-- 2026-12-02  쿠팡 전용으로 수집 대상·사이트맵 함수 재정의
--
-- 왜: 쿠팡 외 제휴몰 연동을 중단했다. 아래 두 함수는 대상 몰을 목록으로
--     박아 두고 있었다. 해당 몰 상품은 이미 DB 에서 지웠으므로 결과는 같고,
--     조건만 «쿠팡» 하나로 맞춘다. 본문은 원래 마이그레이션과 같다 — 몰 조건 한
--     줄만 다르다.
--   · collector_target_page   (원본 2026-09-22-collector-target-keyset.sql)
--   · seo_sitemap_products    (원본 2026-10-02-seo-sitemap.sql)
--
-- 실행: 운영자가 SQL Editor 에서 한 번. 다시 실행해도 안전하다(create or replace).

begin;

create or replace function public.collector_target_page(
  p_rotation_days    integer default 7,
  p_rotation_bucket  integer default 0,
  p_after_mall       text    default null,
  p_after_product_id text    default null,
  -- ★ 1,000 을 넘겨 봐야 소용없다 — PostgREST 의 db-max-rows 가 1,000 이라
  --   그보다 많이 요청해도 1,000행만 온다 (2026-09-22 읽기 전용 실측).
  p_limit            integer default 1000,
  p_include_all      boolean default false
)
returns table (product_id text, mall text, tier text)
language sql
stable
security invoker
set search_path = public
set statement_timeout = '30s'
as $$
  with params as (
    select greatest(coalesce(p_rotation_days, 7), 1) as days,
           least(greatest(coalesce(p_limit, 1000), 1), 1000) as lim
  ),
  b as (
    select days, lim,
           mod(mod(coalesce(p_rotation_bucket, 0), days) + days, days) as bucket
      from params
  )
  select p.product_id,
         p.mall,
         case when e.product_id is null then 'rotation' else 'daily' end as tier
    from public.products p
    cross join b
    left join public.collector_eligible_cache e
      on e.product_id = p.product_id
     and e.mall = p.mall
   where p.mall = '쿠팡'
     and (p_after_mall is null
          or (p.mall, p.product_id) > (p_after_mall, coalesce(p_after_product_id, '')))
     and (coalesce(p_include_all, false)
          or e.product_id is not null
          or mod(
               mod(hashtextextended(p.product_id || '|' || p.mall, 0), b.days) + b.days,
               b.days
             ) = b.bucket)
   order by p.mall, p.product_id
   limit (select lim from b)
$$;

revoke execute on function public.collector_target_page(integer, integer, text, text, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.collector_target_page(integer, integer, text, text, integer, boolean)
  to service_role;

create or replace function public.seo_sitemap_products(
  p_id_from       bigint,
  p_id_to         bigint,
  p_min_days      integer default 5,
  p_max_age_days  numeric default 10
)
returns jsonb
language sql
stable
security invoker
set search_path = public
set statement_timeout = '20s'
as $$
  with cand as (
    select p.id,
           p.product_id,
           p.mall,
           p.collected_at,
           nullif(btrim(coalesce(p.vendor_item_id, '')), '') as vid
      from public.products p
     where p.id >= p_id_from
       and p.id <  p_id_to
       and p.mall = '쿠팡'
       -- 렌탈 월 요금·명목가(1원 등)는 구매 가격이 아니다 — api/_seo.js isNonPurchaseListing
       and p.lprice >= 100
       and coalesce(p.title, '') !~ '(렌탈|구독)'
       and p.collected_at >= now() - make_interval(secs => (coalesce(p_max_age_days, 10) * 86400)::double precision)
       and p.link ~* '^https?://'
       and p.product_id ~* '^[0-9a-f]{1,64}$'
  ),
  obs as (
    select c.id,
           coalesce((h.recorded_at at time zone 'Asia/Seoul')::date,
                    left(h.recorded_date::text, 10)::date) as d,
           nullif(btrim(coalesce(h.vendor_item_id, '')), '') as hv
      from cand c
      join public.price_history h
        on h.product_id = c.product_id
       and h.mall = c.mall
  ),
  per as (
    select c.id,
           c.product_id,
           c.collected_at,
           c.vid,
           count(distinct o.d)                                   as all_days,
           count(distinct o.d) filter (where o.hv = c.vid)       as mine_days,
           count(*)            filter (where o.hv = c.vid)       as mine_rows,
           coalesce(bool_or(o.hv is not null and o.hv <> '__LEGACY__'), false) as attributed
      from cand c
      join obs o on o.id = c.id
     group by c.id, c.product_id, c.collected_at, c.vid
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_array(product_id, to_char(collected_at at time zone 'Asia/Seoul', 'YYYY-MM-DD'))
             order by id),
           '[]'::jsonb)
    from per
   where (case
            when vid is null   then all_days
            when mine_rows > 0 then mine_days
            when attributed    then 0
            else all_days
          end) >= greatest(coalesce(p_min_days, 5), 1)
$$;

revoke execute on function public.seo_sitemap_products(bigint, bigint, integer, numeric)
  from public, anon, authenticated;
grant execute on function public.seo_sitemap_products(bigint, bigint, integer, numeric)
  to service_role;

commit;
