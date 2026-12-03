-- 2026-12-03 삭제한 기능의 표를 지운다.
--
--   external_hotdeals          커뮤니티(뽐뿌) 외부 핫딜 — PR #301 에서 코드 삭제
--   payments · subscriptions   Toss PRO 결제·자동결제 — 결제 코드 삭제
--
-- 무료 AI·뉴스 소스는 표가 없었다.
-- 코드가 더는 읽거나 쓰지 않는 표만 지운다. 몇 번 실행해도 안전하다(if exists).
-- 실행 전에 행 수를 세어 기록해 둔다(운영자 프롬프트 참고).

begin;

drop table if exists external_hotdeals cascade;
drop table if exists payments cascade;
drop table if exists subscriptions cascade;

commit;
