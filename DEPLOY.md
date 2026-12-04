# SEOSA 배포 체크리스트

2026-08 안정화 작업 기준. 위에서부터 순서대로 진행하세요.
`[필수]` 항목을 건너뛰면 해당 기능이 동작하지 않습니다.

---

## 0. 2026-09-02 기준 미적용 마이그레이션 · 새 라우트

읽기 전용 확인(`scripts/verify-migrations.js` 23 OK) 결과 아래 두 파일이 아직 운영에 없다.
둘 다 `ADD COLUMN IF NOT EXISTS` 뿐이라 몇 번 실행해도 안전하고, 코드는 없어도 폴백으로 동작한다.

| 파일 | 없으면 |
|---|---|
| `supabase/2026-08-28-alert-on-deal.sql` | "AI 추천 알림" 체크박스가 저장되지 않는다. 지금은 API 가 `onDeal:false` 와 "준비 중" 안내를 돌려주고, 목표가 없는 단독 신청은 503 으로 거절한다 |
| `supabase/2026-09-01-price-history-source.sql` | `price_history.source` 가 기록되지 않는다 (리포트는 `price_job_state` 를 근거로 쓰므로 정확도 영향 없음) |

새 라우트 (`vercel.json` rewrite, 새 서버리스 함수 없음 — 11/12 유지):

- `/p/{product_id}` → 상품 가격 기록 페이지 (HTML, Edge 1시간 캐시). 기록 7일 미만·stale·링크 없음은 `noindex`
- `/sitemap-products.xml` → 색인 가능한 상품만 (12시간 캐시). `robots.txt` 에 등록됨
- `/?p={product_id}` → 앱에서 그 상품의 가격 모달을 연다
- `/api/ai` 토큰 없음 → 200 게스트 무료 LLM (`:free` 전용, 제품 일일 쿼터 없음). 틀린 토큰은 401

선택 환경변수: `SITE_ORIGIN` (기본 `https://seosa.ai.kr`, 상품 페이지 canonical·사이트맵 절대 URL), `CRON_DEMAND_SEED_MAX` (기본 6, 크론이 매일 수집하는 인기 검색어 수).

배포 후 확인:

```bash
curl -sI https://seosa.ai.kr/p/6899919825 | grep -iE "^(HTTP|cache-control)"
curl -s https://seosa.ai.kr/sitemap-products.xml | grep -c "<loc>"
curl -s -X POST https://seosa.ai.kr/api/ai -H "Content-Type: application/json" -d '{"question":"노트북 추천해줘"}' | head -c 300
```

---

## 1. [필수] DB 마이그레이션 (Neon)

DDL 은 PostgREST API 로 실행할 수 없어서 스크립트가 대신 적용해 줄 수 없습니다.

1. Neon 콘솔 > SQL Editor
2. `supabase/2026-08-hardening.sql` 전체를 붙여넣고 **Run**
3. 확인:

```bash
node scripts/verify-schema.js
```

`FAIL` 이 하나도 없어야 합니다.

> `supabase/schema.sql` 은 **실행하지 마세요.**
> monthly_curation 7월 키워드를 하드코딩 값으로 덮어쓰고,
> keywords 를 jsonb 로 캐스팅하는데 실제 컬럼 타입은 text[] 라 실패합니다.

이걸 적용하면 해결되는 것:
- `auth_codes` 테이블 → 이메일 인증(찜/취향/알림 접근)이 동작
- `alerts.product_id` → 동명이물에 잘못된 알림 메일이 가지 않음
- `alerts.sent_at` → 같은 알림이 매일 재발송되지 않음
- `increment_search_stat` → 동시 검색 시 인기검색어 카운트 유실 방지
- 인덱스 5종 → price_history 가 커져도 차트·알림이 느려지지 않음
- RLS → anon 키가 노출돼도 개인 데이터가 읽히지 않음

---

## 2. [필수] Vercel 환경변수

Vercel > Settings > Environment Variables (2026-12-03 정리 — Supabase·Toss·무료 AI·외부 핫딜 삭제)

| 변수 | 필수 | 없으면 |
|---|---|---|
| `NEON_DATABASE_URL` | **필수** | DB 를 못 쓴다 (DB 는 Neon 하나) |
| `AUTH_SECRET` | 선택 | 없으면 `SUPABASE_SECRET_KEY` 값에서 서명 키를 파생한다 (운영이 지금 이 상태) |
| `SUPABASE_SECRET_KEY` | **지우지 말 것** | DB 연결용이 아니라 서명 키 재료. 지우면 로그인·찜·알림이 막힌다 |
| `OPENAI_API_KEY` | **필수** | AI 가 500 으로 거절 |
| `OPENAI_MODEL` | 선택 | 기본 `gpt-6-luna` |
| `COUPANG_ACCESS_KEY` / `COUPANG_SECRET_KEY` | **필수** | 상품 검색·수집 불가 |
| `RESEND_API_KEY` | **필수** | 인증 코드·가격 알림 메일이 안 나간다 |
| `RESEND_FROM` | 선택 | 기본값 `SEOSA <alert@seosa.kr>` |
| `CRON_SECRET` | **필수** | `/api/cron` 이 닫힌다 |
| `AI_CACHE_TTL_MS` | 선택 | 기본 5분(켜짐). `0` 이면 끈다 |
| `OPENAI_FAILURE_COOLDOWN_MS` | 선택 | OpenAI 5xx·빈 응답 뒤 쉬는 시간. 기본 60초 |

AI 는 OpenAI 하나다. OpenAI 가 실패하면 예비 모델 없이 SEOSA 가 계산한 판정·근거로
결정론 답변을 낸다(`api/_llm.js`, `api/_concierge.js`).

더 이상 쓰지 않는 변수(지워도 된다): `SUPABASE_URL` ·
`SEOSA_DB_BACKEND` · `SEOSA_NEON_EXPERIMENTAL` · `SEOSA_NEON_PRODUCTION_APPROVED` ·
`TOSS_CLIENT_KEY` · `TOSS_SECRET_KEY` · `GEMINI_*` · `GROQ_*` · `OPENROUTER_*` · `EXTERNAL_HOTDEAL_*`.
`SUPABASE_SECRET_KEY` 는 목록에서 뺐다 — 서명 키 재료라 남겨야 한다.

## 3. [필수] 도메인 연결

### 현재 상태 (2026-08-08 실측)

| 호스트 | 레코드 | 가리키는 곳 | 응답 |
|---|---|---|---|
| `seosa.ai.kr` | A × 4 → `185.199.108.153` `.109.153` `.110.153` `.111.153` | GitHub Pages | 404 `server: GitHub.com` |
| `www.seosa.ai.kr` | CNAME → `yugeonbag091211.github.io` | GitHub Pages | 404 |
| `seosa-chi.vercel.app` | — | Vercel | **200 (실제 서비스)** |

코드 곳곳(`canonical`, `og:url`, `sitemap.xml`, `robots.txt`, CORS 기본 허용
목록)이 `seosa.ai.kr` 기준이라, 지금 공유되는 링크·검색 색인은 전부 404 로
갑니다.

### 바꿔야 할 DNS 값

DNS 는 `pcns.bora.net` 네임서버에서 관리되고 있습니다. 등록기관 DNS 관리에서:

| 이름 | 지금 | 바꿀 값 |
|---|---|---|
| `@` (apex) | A `185.199.108~111.153` (4개) | A `76.76.21.21` — 기존 4개는 삭제 |
| `www` | CNAME `yugeonbag091211.github.io` | CNAME `cname.vercel-dns.com` |

> apex 에 ALIAS/ANAME 을 지원하는 DNS 라면 A 대신 `cname.vercel-dns.com` 을
> ALIAS 로 두는 쪽이 낫습니다. Vercel 이 IP 를 바꿔도 따라갑니다.

### 순서

1. Vercel > 프로젝트 > Settings > Domains 에서 `seosa.ai.kr` 과
   `www.seosa.ai.kr` 을 **먼저 추가** (검증 대기 상태가 됨)
2. 위 표대로 DNS 레코드 변경
3. 전파 후 Vercel 이 자동으로 인증서를 발급 (보통 수 분~1시간)

### GitHub Pages 영향

**없습니다.** 두 주소 모두 이미 404 라 게시된 Pages 사이트가 없습니다
(도메인만 GitHub 쪽을 향해 있고 연결된 사이트가 없는 상태).

다만 정리해 두면 좋습니다:
- GitHub 저장소 > Settings > Pages > Custom domain 비우기
- Pages 브랜치에 `CNAME` 파일이 있으면 삭제

안 지워도 DNS 를 옮기는 순간 GitHub 쪽으로는 트래픽이 가지 않습니다.

### 확인

```bash
node -e "(async()=>{for(const u of ['https://seosa.ai.kr/','https://www.seosa.ai.kr/']){const r=await fetch(u,{redirect:'manual'});console.log(u,r.status,r.headers.get('server'));}})()"
```

`server: Vercel` 과 `200` 이 나오면 완료입니다.

---

## 4. 쿠팡 API 상태 확인

2026-08-08 기준, 로컬에서 쿠팡 API 가 **HTTP 200 + "Sorry! Access denied" HTML**
을 돌려줍니다. User-Agent / Accept / Accept-Language 조합을 모두 시도해도
같았고, 응답이 40ms 로 떨어지는 것으로 보아 엣지(WAF) 단계 IP 차단입니다.

마지막 정상 호출은 2026-08-07 18:15 UTC 의 Vercel cron 이었습니다.
**프로덕션에서도 막혔는지 반드시 확인하세요.**

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<배포주소>/api/cron?diag=1&live=1"
```

- `from: "api"` → 정상. 로컬 IP만 막힌 것입니다.
- `blocked: true` + `Access denied` → 계정/IP 차단. partners.coupang.com 에서 확인 후
  해제되면 `select coupang_unblock();`

로컬에서 원인을 좁힐 때:

```bash
node scripts/coupang-probe.js "무선 이어폰"
```

---

## 5. 배포 후 확인

```bash
npm test                      # 인증 토큰 + 쿠팡 응답 처리 회귀 테스트
node scripts/verify-schema.js # 스키마
node scripts/audit-relevance.js  # 검색어-상품 정합성 (보고만, 삭제 안 함)
```

브라우저에서:
1. 검색 → 결과가 나오고, 캐시로 응답한 경우 상단에 안내 문구가 뜨는지
2. 카드에 가격 추이 그래프(스파크라인)가 그려지는지
3. 위시리스트 > 불러오기 → 이메일 인증 창이 뜨고 코드 메일이 오는지
4. 홈 "오늘의 가격 하락" 에 비상식적인 하락률(90%+)이 없는지

---

## 6. 알아둘 것

- **GitHub Actions 일일 수집이 2026-07-30 이후 한 행도 저장하지 못했습니다.**
  이제 실패하면 exit 1 로 끝나 워크플로가 빨간불이 되고 알림이 옵니다.
  첫 실행 결과를 꼭 확인하세요.
- **수집률 지표가 바뀌었습니다.** 예전 "4.6%" 는 수집 불가능한 행
  (비쿠팡 709개, keyword 없는 293개)까지 분모에 넣은 값이었습니다.
  이제 수집 대상 312개 기준으로 보고합니다.
- **오래된 캐시 값은 더 이상 "오늘 가격"으로 저장되지 않습니다.**
  쿠팡이 막힌 날은 기록을 남기지 않습니다 (없는 가격을 지어내는 것보다 낫습니다).
