#!/usr/bin/env node
'use strict';
/*
 * 실험: 코드 검증 0% — LLM 에게 상품 데이터만 주고 답변을 그대로 출력.
 *
 * 사용법:
 *   OPENAI_API_KEY=sk-… node scripts/experiment-naked-ai.js "무선 이어폰 추천"
 *   OPENAI_API_KEY=sk-… node scripts/experiment-naked-ai.js          ← 대화형
 *
 * 코드가 하는 일: 쿠팡 검색 + 가격 기록 붙이기 (AI 가 DB 접근 못하니까)
 * 코드가 안 하는 일: 가격 검증, ref 치환, URL 제거, fact-gate, 예산 필터 — 전부 없음
 */

const QUESTIONS = [
  '무선 이어폰 추천해줘',
  '10만원 이하 노이즈캔슬링 이어폰',
  '에어팟 프로 2 최저가',
  '소니 WH-1000XM5 가격',
  '5만원 이하 블루투스 스피커 추천',
  '에어팟 프로 2 vs 갤럭시 버즈3 프로 비교',
  '노이즈캔슬링이 뭐야',
  'OLED vs LCD 차이',
  '1000원짜리 무선 이어폰 있어?',
  '캠핑용 보조배터리 추천',
];

const SYSTEM = [
  '너는 가격 비교 서비스 SEOSA 의 쇼핑 도우미다. 한국어로 친절하게 답한다.',
  '아래 <상품> 목록이 네가 아는 전부다. 이 목록만 근거로 답한다.',
  '상품을 추천할 때는 왜 좋은지, 가격이 적절한지 설명한다.',
  '가격 기록이 있으면 지금 사도 되는지 판단한다.',
  '모르면 모른다고 한다.',
].join('\n');

async function run() {
  if (!process.env.OPENAI_API_KEY) {
    console.error('❌ OPENAI_API_KEY 필요');
    process.exit(1);
  }

  // 검색만 코드가 해준다
  const AI = require('../api/ai')._internal;
  const LLM = require('../api/_llm');

  const questions = process.argv[2]
    ? [process.argv[2]]
    : QUESTIONS;

  for (const q of questions) {
    console.log('\n' + '═'.repeat(70));
    console.log(`질문: ${q}`);
    console.log('─'.repeat(70));

    // 1) 검색 (코드)
    let items = [];
    try {
      const r = await AI.searchProducts(q, 10000);
      items = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
      await AI.attachHistory(items);
    } catch (e) {
      console.log(`  [검색 실패: ${e.message}]`);
    }

    // 2) 상품 데이터 → 텍스트 (최소한의 포맷팅만)
    const productText = items.length === 0
      ? '(검색 결과 없음)'
      : items.slice(0, 8).map((it, i) => {
          const norm = AI.normItem(AI.fromSearchResult(it));
          const h = norm.hist;
          let line = `P${i+1}. ${norm.title} — ${Number(norm.price).toLocaleString('ko-KR')}원`;
          if (norm.listPrice > norm.price) line += ` (정가 ${Number(norm.listPrice).toLocaleString('ko-KR')}원, ${norm.discountPct}% 할인)`;
          if (h && h.low) {
            line += `\n     기록: 최저 ${Number(h.low).toLocaleString('ko-KR')}원`;
            if (h.high) line += `, 최고 ${Number(h.high).toLocaleString('ko-KR')}원`;
            if (h.avg30) line += `, 30일평균 ${Number(h.avg30).toLocaleString('ko-KR')}원`;
          }
          return line;
        }).join('\n');

    console.log(`  [상품 ${items.length}개 검색됨]\n`);

    // 3) LLM 에게 그대로 던진다 — 검증 0%
    const r = await LLM.chat({
      role: 'experiment',
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `<상품>\n${productText}\n</상품>\n\n${q}` }
      ],
      maxTokens: 1200,
      temperature: 0.3,
      perCallMs: 30000,
      budgetMs: 30000,
    });

    if (r && r.ok) {
      console.log('AI 답변 (코드 검증 없음, 그대로):');
      console.log('─'.repeat(40));
      console.log(r.text);
    } else {
      console.log(`  [LLM 실패: ${r && r.finish || 'unknown'}]`);
    }

    console.log('─'.repeat(70));
    console.log(`  tokens: ${r && r.usage ? JSON.stringify(r.usage) : 'N/A'}`);
  }

  console.log('\n' + '═'.repeat(70));
  console.log('실험 끝. 위 답변은 코드 검증이 전혀 없는 순수 LLM 출력입니다.');
  console.log('═'.repeat(70));
}

run().catch(e => { console.error(e); process.exit(1); });
