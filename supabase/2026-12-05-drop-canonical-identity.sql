-- 2026-12-05 상품 묶음(canonical)·식별 검토(identity review)·shadow 매칭 기능 삭제에 따른 정리.
--
-- 쇼핑몰이 쿠팡 하나라 «여러 쇼핑몰의 같은 상품 묶기» 는 할 일이 없다. 코드는 이 표들을
-- 더는 읽거나 쓰지 않는다. 몇 번 실행해도 안전하다(if exists).
-- 실행 전에 표별 행 수를 세어 기록해 둔다(운영자 프롬프트 참고).

begin;

drop function if exists public.identity_review_resolve(bigint, text, text, text, text, text, text, jsonb, jsonb, text, jsonb, text, jsonb);
drop function if exists public.canonical_identity_transition_stage(bigint, text, text, jsonb, text, text, text, text, jsonb);
drop function if exists public.canonical_identity_transition_finalize(bigint, text, text, text);
drop function if exists public.canonical_identity_transition_abort(bigint, text, text);
drop function if exists public.canonical_identity_transition_revert(bigint, text, text);

drop table if exists public.identity_review_decisions cascade;
drop table if exists public.identity_review_queue cascade;
drop table if exists public.canonical_identity_transitions cascade;
drop table if exists public.canonical_product_promotions cascade;
drop table if exists public.canonical_product_members cascade;
drop table if exists public.canonical_product_groups cascade;

drop table if exists identity_shadow_reviews cascade;
drop table if exists identity_shadow_group_members cascade;
drop table if exists identity_shadow_groups cascade;
drop table if exists identity_shadow_job_state cascade;
drop table if exists identity_shadow_runs cascade;

drop function if exists public.identity_review_decisions_immutable();
drop function if exists public.canonical_identity_transitions_immutable();

commit;
