-- 2026-12-03 삭제한 기능의 표·함수를 지운다.
--
--   external_hotdeals              커뮤니티(뽐뿌) 외부 핫딜 — PR #301 에서 코드 삭제
--   payments · subscriptions       Toss PRO 결제·자동결제 — 결제 코드 삭제
--   ai_usage · ai_quota_*()        PRO 요금제용 AI 사용량 — 이미 읽지도 쓰지도 않던 옛 기록
--   ai_provider_circuit · ai_circuit_*()
--                                  무료 AI(Gemini·Groq·OpenRouter) 장애 공유 회로 — 무료 AI 삭제
--
-- 뉴스 소스는 표가 없었다.
-- 코드가 더는 읽거나 쓰지 않는 것만 지운다. 몇 번 실행해도 안전하다(if exists).
-- 실행 전에 행 수를 세어 기록해 둔다(운영자 프롬프트 참고).

begin;

drop table if exists external_hotdeals cascade;
drop table if exists payments cascade;
drop table if exists subscriptions cascade;

drop function if exists ai_quota_reserve(text, date, integer);
drop function if exists ai_quota_release(text, date);
drop table if exists ai_usage cascade;

drop function if exists public.ai_circuit_gate(text, text, uuid);
drop function if exists public.ai_circuit_fail(text, text, text, integer, uuid);
drop function if exists public.ai_circuit_success(text, text, uuid);
drop table if exists public.ai_provider_circuit cascade;

commit;
