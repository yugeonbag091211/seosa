-- 2026-12-02  ADPICK 공급원 중단 — 저장된 ADPICK 상품·핫딜 정리
--
-- 왜: ADPICK 검색 결과가 수수료율 순으로 섞여 들어와 무관한 상품
--     (그래픽카드 검색의 맨투맨·괌 투어·eSIM 등)이 너무 많았다. 코드에서는
--     이미 호출을 끊었고(api/_shop.js ADPICK_RETIRED), 이 SQL 은 DB 에 남은
--     ADPICK 상품이 홈·추천·카테고리·상품 페이지에 다시 나오지 않게 지운다.
--
-- 되돌리기: 지우기 전에 *_adpick_backup_20261202 테이블로 통째로 복사해 둔다.
--   insert into products select * from products_adpick_backup_20261202;
--   insert into hotdeals select * from hotdeals_adpick_backup_20261202;
--
-- hotdeals 는 두 갈래를 다 지운다: mall='ADPICK'(ADPICK 상품의 내부 핫딜)과
-- source='adpick-hotdeal'(ADPICK 핫딜 API — mall 은 SSG 등 실제 판매처라 mall 로는 안 잡힌다).
-- 2026-12-02 첫 판(#293)은 mall 조건만 있었다. 이미 실행했어도 다시 실행하면 된다
-- (백업은 create table if not exists 라 첫 백업이 남고, 두 번째 갈래는 아래 별도 백업에 담는다).
--
-- price_history 는 건드리지 않는다 — 과거 기록일 뿐 화면 노출 경로가 아니다.
-- 동일상품 묶음 테이블도 건드리지 않는다 — 그룹 무결성 제약이 있고,
-- products 행이 사라지면 묶음 조회에서 자연히 빠진다.

-- 0) 먼저 몇 개인지 확인 (이 블록만 실행해 봐도 된다)
select 'products' as t, count(*) from products where mall = 'ADPICK'
union all
select 'hotdeals', count(*) from hotdeals where mall = 'ADPICK' or source = 'adpick-hotdeal';

-- 1) 백업 → 2) 삭제 (한 트랜잭션)
begin;

create table if not exists products_adpick_backup_20261202 as
  select * from products where mall = 'ADPICK';

create table if not exists hotdeals_adpick_backup_20261202 as
  select * from hotdeals where mall = 'ADPICK' or source = 'adpick-hotdeal';

create table if not exists hotdeals_adpick_source_backup_20261202 as
  select * from hotdeals where source = 'adpick-hotdeal';

delete from hotdeals where mall = 'ADPICK' or source = 'adpick-hotdeal';
delete from products where mall = 'ADPICK';

commit;

-- 3) 확인 — 둘 다 0 이어야 한다
select 'products' as t, count(*) from products where mall = 'ADPICK'
union all
select 'hotdeals', count(*) from hotdeals where mall = 'ADPICK' or source = 'adpick-hotdeal';
