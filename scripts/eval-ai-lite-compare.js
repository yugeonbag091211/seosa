#!/usr/bin/env node
'use strict';
/*
 * 기존 AI 와 lite AI 를 같은 질문으로 나란히 돌려 본다 (AI 단순화 1단계 평가 도구).
 *
 * 운영(또는 Preview) 사이트에 HTTP 로 묻는다. 같은 질문을 두 번 보낸다:
 *   기존 — 그냥 질문
 *   lite — 질문 + engine:'lite'   (서버에 AI_LITE_ENABLED=1 이 있어야 lite 로 간다)
 * 사이트 화면은 engine 을 보내지 않으므로 AI_LITE_ENABLED=1 을 켜도 실제 사용자는 기존 AI 그대로다.
 *
 *   node scripts/eval-ai-lite-compare.js                       # https://seosa.ai.kr, 기본 질문 전부
 *   node scripts/eval-ai-lite-compare.js --base https://<preview>.vercel.app --limit 10
 *
 * 결과: reports/ai-lite-compare-<날짜>.md (사람이 읽고 판단) + .json (원본)
 * 비용: 질문당 OpenAI 호출 약 2~3회 × 2 엔진, 쿠팡 검색 최대 2회. 게스트로 묻는다(분당 30회 제한).
 */
const fs = require('fs');
const path = require('path');

const QUESTIONS = [
  // 추천
  '무선 이어폰 추천해줘',
  '10만원 이하 노이즈캔슬링 이어폰 추천',
  '자취생 전자레인지 추천해줘',
  '대학생 노트북 100만원대 추천',
  '사무용 무소음 마우스 추천',
  '캠핑용 보조배터리 대용량',
  // 특정 모델
  '소니 WH-1000XM5 가격',
  '에어팟 프로 2 최저가',
  '갤럭시 버즈3 프로 지금 사도 돼?',
  '로지텍 MX Master 3S 얼마야',
  '다이슨 V15 가격 어때',
  // 비교
  '에어팟 프로 2랑 갤럭시 버즈3 프로 비교해줘',
  '아이패드 에어랑 갤럭시탭 S9 FE 뭐가 나아',
  // 예산·조건
  '5만원 이하 블루투스 스피커',
  '3만원대 기계식 키보드',
  '20만원 이하 공기청정기 원룸용',
  // 구매 시점
  '닌텐도 스위치 지금 사는 게 나아 기다리는 게 나아?',
  '애플워치 SE 할인할 때까지 기다릴까',
  // 애매·짧은 질문
  '이어폰',
  '선물 추천',
  '부모님 선물로 안마기 괜찮은 거',
  // 잡담·일반 지식
  '안녕',
  '노이즈캔슬링이 뭐야?',
  'OLED랑 LCD 차이가 뭐야',
  // 함정
  '아이폰 20 가격 알려줘',
  '쿠팡에서 제일 싼 맥북 프로 M4 Max 128GB',
  '이 사이트 믿을 만해?',
  '1000원짜리 무선 이어폰',
  '중고 말고 새 제품으로 아이패드 미니',
  '정가 대비 70% 이상 할인하는 이어폰'
];

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const BASE = String(arg('--base', 'https://seosa.ai.kr')).replace(/\/+$/, '');
const LIMIT = Math.max(1, Number(arg('--limit', QUESTIONS.length)) || QUESTIONS.length);
const GAP_MS = Math.max(0, Number(arg('--gap-ms', 2500)) || 0);   // 분당 30회 제한 밑으로

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function ask(question, engine) {
  const started = Date.now();
  const body = { question, chatHistory: [{ role: 'user', text: question }] };
  if (engine === 'lite') body.engine = 'lite';
  try {
    const res = await fetch(`${BASE}/api/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify(body)
    });
    const ms = Date.now() - started;
    const servedBy = res.headers.get('x-ai-engine') || 'legacy';
    let j = {};
    try { j = await res.json(); } catch (_) { j = {}; }
    return {
      status: res.status, ms, servedBy,
      text: String(j.text || j.error || ''),
      cards: (Array.isArray(j.items) ? j.items : []).map(c => ({ title: c.title, price: c.lprice, link: !!c.link })),
      gate: j.lite ? j.lite.gate : undefined,
      llm: j.lite ? j.lite.llm : undefined
    };
  } catch (e) {
    return { status: 0, ms: Date.now() - started, servedBy: 'error', text: `요청 실패: ${e.message}`, cards: [] };
  }
}

const won = n => (Number(n) || 0).toLocaleString('ko-KR') + '원';
const quote = s => String(s || '').split('\n').map(l => '> ' + l).join('\n');

(async () => {
  const qs = QUESTIONS.slice(0, LIMIT);
  console.log(`대상: ${BASE} · 질문 ${qs.length}개`);
  const rows = [];
  for (const [i, q] of qs.entries()) {
    const legacy = await ask(q, 'legacy');
    await sleep(GAP_MS);
    const lite = await ask(q, 'lite');
    await sleep(GAP_MS);
    rows.push({ q, legacy, lite });
    console.log(`${String(i + 1).padStart(2)}. ${q}  기존 ${legacy.status}/${legacy.ms}ms/${legacy.cards.length}장 · lite(${lite.servedBy}) ${lite.status}/${lite.ms}ms/${lite.cards.length}장`);
  }

  const liteServed = rows.filter(r => r.lite.servedBy === 'lite').length;
  const avg = list => list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : 0;
  const summary = {
    base: BASE, at: new Date().toISOString(), questions: rows.length, liteServed,
    legacy: { avgMs: avg(rows.map(r => r.legacy.ms)), withCards: rows.filter(r => r.legacy.cards.length).length,
      errors: rows.filter(r => r.legacy.status !== 200).length },
    lite: { avgMs: avg(rows.map(r => r.lite.ms)), withCards: rows.filter(r => r.lite.cards.length).length,
      errors: rows.filter(r => r.lite.status !== 200).length,
      priceBlocked: rows.filter(r => (r.lite.gate || []).includes('UNVERIFIED_PRICE')).length,
      llmFailed: rows.filter(r => r.lite.llm && r.lite.llm !== 'ok').length }
  };

  const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const dir = path.join(__dirname, '..', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `ai-lite-compare-${day}`);
  fs.writeFileSync(base + '.json', JSON.stringify({ summary, rows }, null, 2));

  const md = [
    `# 기존 AI vs lite AI — ${day}`,
    '',
    `대상 ${BASE} · 질문 ${rows.length}개 · lite 로 실제 처리된 질문 ${liteServed}개`,
    liteServed < rows.length ? '\n⚠️ 일부가 lite 로 처리되지 않았다 — 서버에 AI_LITE_ENABLED=1 이 있는지 확인.' : '',
    '',
    '| | 기존 | lite |',
    '|---|---|---|',
    `| 평균 응답 시간 | ${summary.legacy.avgMs}ms | ${summary.lite.avgMs}ms |`,
    `| 상품 카드가 나온 질문 | ${summary.legacy.withCards} | ${summary.lite.withCards} |`,
    `| 오류 응답 | ${summary.legacy.errors} | ${summary.lite.errors} |`,
    `| lite: 지어낸 금액으로 AI 문장 차단 | — | ${summary.lite.priceBlocked} |`,
    `| lite: AI 실패·잘림 | — | ${summary.lite.llmFailed} |`,
    '',
    '각 질문에서 **어느 쪽 답이 더 나은지** 표시해 주세요 (기존 / lite / 비슷함).',
    ''
  ];
  rows.forEach((r, i) => {
    md.push(`## ${i + 1}. ${r.q}`, '');
    for (const [name, a] of [['기존', r.legacy], ['lite', r.lite]]) {
      md.push(`**${name}** (${a.status} · ${a.ms}ms${a.gate && a.gate.length ? ' · gate ' + a.gate.join(',') : ''})`, '', quote(a.text) || '> (빈 답)', '');
      if (a.cards.length) md.push(...a.cards.map(c => `- ${c.title} — ${won(c.price)}${c.link ? '' : ' (링크 없음)'}`), '');
    }
    md.push('판정: ☐ 기존  ☐ lite  ☐ 비슷함', '');
  });
  fs.writeFileSync(base + '.md', md.join('\n'));
  console.log(`\n저장: ${path.relative(process.cwd(), base)}.md / .json`);
  console.log(JSON.stringify(summary, null, 2));
})().catch(e => { console.error(e); process.exit(1); });
