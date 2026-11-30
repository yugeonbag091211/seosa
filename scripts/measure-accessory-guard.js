#!/usr/bin/env node
'use strict';
/**
 * 부속 가드 정확도 «측정» — 완전 오프라인 (외부 호출 0회, DB 0회).
 *
 *   node scripts/measure-accessory-guard.js
 *
 * 테스트가 아니다. 통과/실패를 가리지 않고 «지금 몇 점인가» 를 센다.
 * 그래서 npm test 체인에 넣지 않는다 — 수치가 나빠졌는지 보려면 직접 돌린다.
 *
 * ── 왜 만들었나 ──────────────────────────────────────────────────
 * 「검색이 본품과 부속을 얼마나 잘 가리는가」를 물었을 때 그동안 눈대중으로
 * 답했다. 눈대중은 틀릴 수 있으므로 숫자로 센다.
 *
 * ── 측정 중 알게 된 함정 (중요) ─────────────────────────────────
 * 처음에는 상품을 «한 건씩» 넣어 쟀더니 부속 제거율이 0% 로 나왔다. 그건
 * 가드가 아니라 측정 방법이 틀린 것이었다 — 부속 가드에는 would-empty
 * 안전장치가 있어서 「후보가 전부 부속이면 빈 결과를 주느니 그냥 보여준다」
 * 로 물러난다. 한 건씩 넣으면 그 안전장치가 매번 발동한다.
 * 실제 검색은 후보를 한꺼번에 넘기므로, 반드시 검색어별로 «묶어서» 넣는다.
 *
 * ── 데이터 ──────────────────────────────────────────────────────
 *  A. scripts/ai-v33-eval/catalog-accessory-review-20261110.json
 *     Neon 카탈로그를 사람이 제목 하나하나 읽어 「이건 부속」이라고 라벨한
 *     실제 운영 상품 26건. AI v33 평가용으로 따로 수집된 것이고, 최근
 *     부속 가드 수정(#283)이나 카테고리 가드 수정(#284)에 쓰이지 않았다.
 *     ★ 이 26건은 「실제 상품이 카탈로그에 없고 부속만 걸린」 케이스들이다
 *       (같은 디렉터리 no-result-probes 의 D01-D20 조사 결과). 그대로 넣으면
 *       would-empty 가 발동해 측정이 안 되므로, 각 묶음에 그 제품의 본품을
 *       한 건 넣어 실제 검색 결과 모양으로 만든다.
 *       ※ 그 본품 제목은 Claude 가 공식 제품명으로 적은 것이다 — 부속이
 *         제거되는지를 재기 위한 «받침» 이고, A 의 본품 유지율은 그래서
 *         B 보다 약한 근거다.
 *
 *  B. tools/ai-eval/fixtures/catalog-fixture.jsonl
 *     keyword + 실제 수집 제목 26건. 본품과 부속이 섞여 있고 keyword 가
 *     원래 들어 있어 묶음을 «데이터가» 정해준다 — 본품 유지율의 주 근거.
 *     본품/부속 라벨은 Claude 가 제목을 읽고 붙였다.
 *
 * ── 실험: 두루뭉술한 검색어의 영향 ──────────────────────────────
 * A 의 각 묶음을 검색어만 바꿔 두 번 돌린다.
 *   구체적 검색어: 「로지텍 G502 X 마우스」 (브랜드+모델)
 *   일반 카테고리: 「마우스」
 * 부속·본품은 그대로이므로 차이는 순수하게 검색어 종류에서 온다.
 * 「갤럭시 S25 울트라 케이스」가 '갤럭시 S25 울트라' 로는 제거되는데
 * '스마트폰' 으로는 남던 현상의 크기를 이렇게 센다.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { filterByProductType } = require(path.join(ROOT, 'api/_search-type-guard.js'));

const items = titles => titles.map((t, i) => ({ title: t, lprice: 10000 + i * 1000 }));

/* ================================================================== *
 *  A. 라벨된 실제 운영 부속 26건
 * ================================================================== */
// caseId → 구체적 검색어 / 일반 카테고리 검색어 / 받침용 본품 제목
// 검색어는 no-result-probes-20261110.json 의 brandPattern·modelPattern 에서 복원.
const CASES = {
  D02: { specific: '로지텍 G502 X 마우스', generic: '마우스',
    main: '로지텍 G502 X LIGHTSPEED 무선 게이밍 마우스 블랙' },
  D04: { specific: '삼성 오디세이 32인치 165Hz 모니터', generic: '모니터',
    main: '삼성전자 오디세이 G5 32인치 165Hz 커브드 게이밍 모니터' },
  D08: { specific: '로보락 S8 Pro 로봇청소기', generic: '로봇청소기',
    main: '로보락 S8 Pro Ultra 로봇청소기 자동세척' },
  D09: { specific: '키크론 K2 HE 키보드', generic: '키보드',
    main: '키크론 K2 HE 무선 기계식 키보드 적축' },
  D14: { specific: '삼성 갤럭시 A56', generic: '스마트폰',
    main: '삼성전자 갤럭시 A56 5G 256GB 자급제' },
  D15: { specific: '삼성 갤럭시 버즈3 FE', generic: '무선 이어폰',
    main: '삼성전자 갤럭시 버즈3 FE SM-R410N 화이트' },
  D16: { specific: '애플 아이폰 16e', generic: '스마트폰',
    main: '애플 아이폰 16e 128GB 자급제' },
  D18: { specific: '샤오미 레드미 패드 2', generic: '태블릿',
    main: '샤오미 레드미 패드 2 11인치 128GB' },
};

const review = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'scripts/ai-v33-eval/catalog-accessory-review-20261110.json'), 'utf8'));

const byCase = new Map();
for (const r of review.rows) {
  if (!CASES[r.caseId]) continue;
  if (!byCase.has(r.caseId)) byCase.set(r.caseId, []);
  byCase.get(r.caseId).push(r.title);
}

function runCaseSet(mode) {
  let accDropped = 0, accKept = 0, mainKept = 0, mainLost = 0;
  const misses = [], lost = [];
  for (const [caseId, accTitles] of byCase) {
    const c = CASES[caseId];
    const query = c[mode];
    const titles = [c.main, ...accTitles];
    const r = filterByProductType(query, items(titles));
    const kept = new Set(r.kept.map(x => x.title));
    if (kept.has(c.main)) mainKept++;
    else { mainLost++; lost.push(`[${query}] ${c.main}`); }
    for (const t of accTitles) {
      if (kept.has(t)) { accKept++; misses.push(`[${query}] ${t}`); }
      else accDropped++;
    }
  }
  return { accDropped, accKept, mainKept, mainLost, misses, lost };
}

/* ================================================================== *
 *  B. 실제 수집 26건 (keyword 가 묶음을 정해준다)
 * ================================================================== */
const LABEL = new Map([
  ['로지텍 G304 LIGHTSPEED 무선 게이밍 마우스 블랙', 'main'],
  ['[해외] 로지텍 G304 무선 게이밍 마우스 화이트', 'main'],
  ['로지텍 G304 무선 마우스 라일락', 'main'],
  ['로지텍 G304 호환 마우스피트 교체용 2세트', 'acc'],
  ['로지텍 유선 마우스 M100r USB 연결', 'main'],
  ['로지텍 시그니처 M650 저소음 무선 마우스 그래파이트', 'main'],
  ['LG전자 그램15 15Z90S 15.6인치 인텔 코어 울트라5 16GB 512GB 노트북', 'main'],
  ['초경량 14인치 랩탑 인텔 N100 8GB 256GB 윈도우11', 'main'],
  ['[기타] 4K HDMI 케이블 1M 노트북 모니터 연결용', 'acc'],
  ['노트북 가방 15.6인치 방수 파우치', 'acc'],
  ['삼성전자 갤럭시 버즈3 프로 SM-R630N 실버', 'main'],
  ['삼성전자 갤럭시 버즈3 SM-R530N 화이트', 'main'],
  ['삼성전자 갤럭시 버즈3 FE 블루투스 이어폰', 'main'],
  ['갤럭시 버즈3 프로 호환 이어팁 실리콘 3쌍', 'acc'],
  ['삼성전자 갤럭시 S25 울트라 256GB 자급제 티타늄 실버블루', 'main'],
  ['[삼성] 갤럭시S25 울트라 256GB KT 기기변경 완납 공통지원', 'main'],
  ['삼성전자 갤럭시 S25 엣지 256GB 자급제', 'main'],
  ['갤럭시 S25 울트라 케이스 투명 범퍼', 'acc'],
  ['삼성전자 포터블 외장 SSD T7 1TB 그레이', 'main'],
  ['샌디스크 익스트림 포터블 SSD E61 1TB', 'main'],
  ['소니 WH-1000XM5 노이즈캔슬링 무선 블루투스 헤드폰 블랙', 'main'],
  ['소니 WH-1000XM6 노이즈캔슬링 무선 헤드폰', 'main'],
  ['위닉스 제로S 공기청정기 43.1m2 AZSE430', 'main'],
  ['[위닉스]공기청정기/가습기/건조기 믿고사는 생활가전 브랜드!', 'skip'], // 브랜드 배너
  ['기계식 키보드 처음 한 대를 고릅니다', 'skip'],                        // 책/글 제목
  ['앱코 K660 기계식 게이밍 키보드 갈축', 'main'],
]);

function runFixture() {
  const rows = fs.readFileSync(path.join(ROOT, 'tools/ai-eval/fixtures/catalog-fixture.jsonl'), 'utf8')
    .trim().split('\n').map(l => JSON.parse(l));
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.keyword)) groups.set(r.keyword, []);
    groups.get(r.keyword).push(r.title);
  }
  let accDropped = 0, accKept = 0, mainKept = 0, mainLost = 0, byDesign = 0;
  const misses = [], lost = [], design = [];
  for (const [kw, titles] of groups) {
    const judged = titles.filter(t => LABEL.get(t) && LABEL.get(t) !== 'skip');
    const allAcc = judged.length > 0 && judged.every(t => LABEL.get(t) === 'acc');
    const r = filterByProductType(kw, items(titles));
    const kept = new Set(r.kept.map(x => x.title));
    for (const t of titles) {
      const lab = LABEL.get(t);
      if (lab === 'main') {
        if (kept.has(t)) mainKept++;
        else { mainLost++; lost.push(`[${kw}] ${t}`); }
      } else if (lab === 'acc') {
        if (allAcc) { byDesign++; design.push(`[${kw}] ${t}`); }
        else if (kept.has(t)) { accKept++; misses.push(`[${kw}] ${t}`); }
        else accDropped++;
      }
    }
  }
  return { accDropped, accKept, mainKept, mainLost, byDesign, misses, lost, design };
}

/* ================================================================== *
 *  보고
 * ================================================================== */
const pct = (a, b) => b === 0 ? '—' : `${(a / b * 100).toFixed(1)}%`;
const line = n => '='.repeat(n);
const show = (label, list) => {
  if (!list.length) return;
  console.log(`      ${label}`);
  for (const x of list) console.log(`        ${x.slice(0, 76)}`);
};

const spec = runCaseSet('specific');
const gen = runCaseSet('generic');
const fx = runFixture();

console.log(line(74));
console.log('  부속 가드 측정 — 외부 호출 0회, DB 0회');
console.log(line(74));

console.log('\n■ A. 라벨된 실제 운영 부속 26건 — 검색어 종류만 바꿔 두 번');
console.log(`\n  ① 구체적 검색어 (브랜드+모델, 예: "로지텍 G502 X 마우스")`);
console.log(`      부속 제거: ${spec.accDropped} / ${spec.accDropped + spec.accKept}  = ${pct(spec.accDropped, spec.accDropped + spec.accKept)}`);
console.log(`      본품 유지: ${spec.mainKept} / ${spec.mainKept + spec.mainLost}`);
show('놓친 부속:', spec.misses);
show('★ 사라진 본품:', spec.lost);

console.log(`\n  ② 일반 카테고리 검색어 (예: "마우스", "스마트폰")`);
console.log(`      부속 제거: ${gen.accDropped} / ${gen.accDropped + gen.accKept}  = ${pct(gen.accDropped, gen.accDropped + gen.accKept)}`);
console.log(`      본품 유지: ${gen.mainKept} / ${gen.mainKept + gen.mainLost}`);
show('놓친 부속:', gen.misses);
show('★ 사라진 본품:', gen.lost);

const gap = spec.accDropped - gen.accDropped;
console.log(`\n  → 검색어가 두루뭉술해지면 부속 ${gap}건을 더 놓친다` +
  ` (${pct(spec.accDropped, 26)} → ${pct(gen.accDropped, 26)})`);

console.log('\n■ B. 실제 수집 26건 (keyword 가 묶음을 정해줌 — 본품 유지율의 주 근거)');
console.log(`      ★ 본품 유지: ${fx.mainKept} / ${fx.mainKept + fx.mainLost}  = ${pct(fx.mainKept, fx.mainKept + fx.mainLost)}`);
show('★ 사라진 본품:', fx.lost);
console.log(`      부속 제거: ${fx.accDropped} / ${fx.accDropped + fx.accKept}  = ${pct(fx.accDropped, fx.accDropped + fx.accKept)}`);
show('놓친 부속:', fx.misses);
console.log(`      구조적 제거 불가(후보가 전부 부속 → 빈 결과 대신 보여줌): ${fx.byDesign}건`);
show('', fx.design);
console.log('      (상품이 아니어서 제외: 브랜드 배너 1건, 책 제목 1건)');

const mainTot = fx.mainKept + fx.mainLost + spec.mainKept + spec.mainLost + gen.mainKept + gen.mainLost;
const mainOk = fx.mainKept + spec.mainKept + gen.mainKept;
console.log('\n' + line(74));
console.log('  종합');
console.log(line(74));
console.log(`\n  ★ 본품 유지율 (모든 측정 합산): ${mainOk} / ${mainTot} = ${pct(mainOk, mainTot)}`);
console.log(`     — 멀쩡한 상품이 사라지는 것이 가장 큰 사고다. 이 수치가 제일 중요하다.`);
console.log(`\n    부속 제거율`);
console.log(`     구체적 검색어: ${pct(spec.accDropped, spec.accDropped + spec.accKept)}`);
console.log(`     일반 카테고리: ${pct(gen.accDropped, gen.accDropped + gen.accKept)}   ← 약한 쪽`);
console.log(`\n  표본: 부속 ${26 + fx.accDropped + fx.accKept + fx.byDesign}건 / 본품 ${mainTot}건. 작다 — 비율보다 «몇 건 중 몇 건» 으로 읽어야 한다.`);
console.log(`  이 수치는 부속 가드만 본 것이다. 순위·가격·카테고리 품질은 포함하지 않는다.`);
console.log(`\n  ACCESSORY_GUARD_MEASURE ${JSON.stringify({
  mainRetention: `${mainOk}/${mainTot}`,
  accSpecific: `${spec.accDropped}/${spec.accDropped + spec.accKept}`,
  accGeneric: `${gen.accDropped}/${gen.accDropped + gen.accKept}`,
  externalCalls: 0, dbWrites: 0,
})}`);
