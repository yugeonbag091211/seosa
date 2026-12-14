# Codex 작업 — AI lite DB 연동 150문항 테스트

## 작업 내용
PR #316 머지 후 프로덕션(seosa.ai.kr)에서 AI lite 엔진의 DB 연동을 150문항으로 테스트한다.

## 실행 방법

```bash
cd /home/user/seosa
git pull origin main
node scripts/eval-ai-lite-db.js 2>&1 | tee reports/eval-db-output.txt
```

## 주의사항
- **코드 수정은 하지 마** — 테스트만 실행
- 결과 파일은 `reports/ai-lite-db-*.md` 와 `.json` 에 자동 저장됨
- 실행 완료 후 `reports/ai-lite-db-*.md` 의 내용을 출력해줘
- 약 6~7분 소요 (150문항 × 2.5초 간격)

## 테스트 커버리지 (150문항)
- 핫딜 질문 20개 — hotdeal 연동 작동 확인
- 스펙 비교 20개 — specs 추출 활용 확인  
- 가격/구매 판단 25개 — priceLevel 활용 확인
- 추천 질문 30개 — 기존 기능 회귀
- 예산/조건 10개 — 에지 케이스
- 일반 지식 20개 — 비상품 질문 처리
- 함정/안전 15개 — 프롬프트 주입·없는 상품 등
- 추가 커버리지 10개 — 혼합 질문

## 성공 기준
- HTTP 200 + 답변 있음
- 상품 질문이면 카드 1장 이상
- LLM ok (failed/truncated 아님)
- 핫딜 질문이면 trace.hotdeal 존재
