#!/usr/bin/env node
'use strict';
/*
 * 살 때 판정 규칙 (api/_buytiming.js) 과 그것을 쓰는 곳(_pricestat → _deal). DB·네트워크 0회.
 *
 *   · 문턱 하나하나 — 3일 · 14일 · 3% · 5일 · 7일 · 두 배
 *   · 모르면 모른다고 한다 (기록이 적다 · 오래됐다 · 같은 상품인지 의심스럽다)
 *   · 말하는 숫자는 전부 본 값이다
 *   · 상품 창 · AI · 레이더 · 메일이 쓰는 판정이 같은 말을 한다
 */
const T = require('../api/_buytiming');
const PS = require('../api/_pricestat');
const D = require('../api/_deal');

let pass = 0, fail = 0;
const check = (cond, label, extra) => { if (cond) { pass++; console.log(`  PASS ${label}`); } else { fail++; console.log(`  FAIL ${label}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`); } };

const TODAY = require('../api/_price').kstToday();
const day = n => new Date(Date.parse(TODAY + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
/** from 일 전부터 오늘까지 하루 한 점. f(n) = n 일 전 가격 (0 이면 못 본 날). */
const line = (f, from = 59) => { const o = []; for (let i = from; i >= 0; i--) if (f(i)) o.push({ date: day(i), price: f(i) }); return o; };
const call = (f, price, from) => T.timingOf(line(f, from), price, TODAY);

console.log('\n[1. 판정]');
{
  check(call(() => 10000, 10000).call === 'flat', '두 달 그대로 → 필요하면 지금');
  check(call(i => (i < 2 ? 8000 : 10000), 8000).call === 'low', '두 달 중 가장 싸고 평소보다 싸다 → 지금 사도 좋다');
  check(call(i => (i === 2 ? 9000 : 10000), 10000).call === 'wait', '그저께 더 쌌다 → 기다리세요');
  check(call(i => (i === 3 ? 9700 : 10000), 10000).call === 'wait' && call(i => (i === 3 ? 9701 : 10000), 10000).call !== 'wait', '딱 3% 부터 «더 쌌다»');
  check(call(i => (i === 3 ? 9000 : 10000), 10000).call === 'wait' && call(i => (i === 4 ? 9000 : 10000), 10000).call === 'unsure', '한 번 내렸던 상품은 3일까지');
  const twice = i => (i === 14 || i === 30 ? 9000 : 10000);
  check(call(twice, 10000).call === 'wait' && call(i => (i === 15 || i === 30 ? 9000 : 10000), 10000).call === 'unsure', '자주 내리는 상품은 14일까지');
  check(call(i => (i < 2 ? 9600 : 10000), 9600).call === 'unsure', '평소보다 5% 싸지 않으면 «쌀 때» 라고 하지 않는다');
  check(call(i => (i < 2 ? 9500 : 10000), 9500).call === 'low', '딱 5% 부터 «쌀 때»');
}

console.log('\n[2. 모르면 모른다고 한다]');
{
  check(call(() => 10000, 10000, 3).reason === 'thin' && call(() => 10000, 10000, 4).call === 'flat', '닷새는 봐야 말한다');
  check(call(i => (i >= 8 ? 10000 : 0), 10000).reason === 'stale' && call(i => (i >= 7 ? 10000 : 0), 10000).call === 'flat', '본 지 7일이 넘으면 말하지 않는다');
  check(call(i => (i === 0 ? 20000 : 10000), 20000).reason === 'mismatch', '하루 만에 두 배 → 같은 상품인지부터 의심');
  check(call(i => (i === 0 ? 5000 : 10000), 5000).reason === 'mismatch', '하루 만에 반값도 «가장 싸요» 가 아니라 의심');
  check(call(() => 10000, 31000).reason === 'mismatch', '화면 가격이 기록과 세 배 차이면 말하지 않는다');
  check(call(i => (i === 20 ? 90000 : 10000), 10000).call === 'flat', '하루 튄 다른 상품 값은 빼고 본다');
  check(call(() => 10000, 0).reason === 'no-price' && T.timingOf([], 10000, TODAY).call === 'unknown' && T.timingOf(null, 10000, 'x').call === 'unknown', '값이 없거나 날짜가 이상해도 죽지 않는다');
  check(T.timingOf([{ date: '2026-13-99', price: 1 }, { date: day(1), price: '9,900' }], 9900, TODAY).call === 'unknown', '읽을 수 없는 점은 없는 점이다');
}

console.log('\n[3. 창과 순서]');
{
  check(call(i => (i >= 60 ? 5000 : 10000), 10000, 90).call === 'flat', '두 달보다 오래된 값은 보지 않는다');
  const pts = line(i => (i === 2 ? 9000 : 10000));
  check(JSON.stringify(T.timingOf(pts.slice().reverse(), 10000, TODAY)) === JSON.stringify(T.timingOf(pts, 10000, TODAY)), '점의 순서와 상관없다');
  const later = pts.concat({ date: new Date(Date.parse(TODAY) + 86400000).toISOString().slice(0, 10), price: 1000 });
  check(JSON.stringify(T.timingOf(later, 10000, TODAY)) === JSON.stringify(T.timingOf(pts, 10000, TODAY)), '오늘보다 뒤의 값은 보지 않는다');
  check(JSON.stringify(T.timingOf(pts.map(p => ({ d: p.date, p: p.price })), 10000, TODAY)) === JSON.stringify(T.timingOf(pts, 10000, TODAY)), '{date,price} 와 {d,p} 를 같게 읽는다');
}

console.log('\n[4. 하는 말]');
{
  const say = (f, p, from) => T.publicTiming(call(f, p, from));
  const w = say(i => (i === 1 ? 8000 : i === 3 ? 9000 : 10000), 10000);
  check(w.head === '지금은 기다리세요' && /^어제는 8,000원이었어요\./.test(w.why) && w.target === 9000, '까닭 = 더 쌌던 값, 목표 = 그중 가장 높은 값', w);
  check(/오늘 9,000원에도 팔았어요/.test(say(i => (i === 0 ? 9000 : 10000), 10000).why), '오늘 더 싸게 본 값이 있으면 그렇게 말한다', say(i => (i === 0 ? 9000 : 10000), 10000));
  check(/최근 두 달 동안 값이 거의 그대로예요/.test(say(() => 10000, 10000).why) && /최근 11일 동안/.test(say(() => 10000, 10000, 10).why), '본 만큼만 말한다');
  check(say(() => 10000, 10000).target === 0 && say(i => (i < 2 ? 8000 : 10000), 8000).target === 0, '살 때인 상품에 목표가를 붙이지 않는다');
  // «최근 두 달 중 싼 편이에요. 평소 930,600원과 큰 차이는 없어요» — 지금 값이 바로 그 930,600원이었다 (2026-12-28).
  const even = say(i => (i >= 10 && i < 14 ? 10600 : 10000), 10000), near = say(i => (i < 5 ? 9700 : i < 40 ? 10000 : 10100), 9700);
  check(even.call === 'unsure' && even.why === '평소와 같은 값이에요. 더 싸질지는 확실하지 않아요.', '평소와 같은 값이면 싸다고 하지 않는다', even);
  check(near.call === 'unsure' && near.why === '평소 10,000원과 비슷한 값이에요. 더 싸질지는 확실하지 않아요.', '평소보다 조금 싼 값은 비슷하다고 한다', near);
  check(/최근 두 달 가격 기록이 3일뿐이에요/.test(say(() => 10000, 10000, 2).why) && /12일 됐어요/.test(say(i => (i >= 12 ? 10000 : 0), 10000).why), '모르는 까닭을 말한다');
  const every = [[() => 10000, 10000], [i => (i < 2 ? 8000 : 10000), 8000], [i => (i === 2 ? 9000 : 10000), 10000], [i => (i === 20 ? 9000 : 10000), 10000], [() => 10000, 10000, 2]].map(a => say(...a));
  check(every.every(t => t.head && t.why && !/undefined|NaN|null/.test(JSON.stringify(t))), '빈칸이나 깨진 숫자가 없다');
  check(new Set(every.map(t => t.call)).size === 5, '다섯 가지 판정이 다 나온다', every.map(t => t.call));
}

console.log('\n[5. 어디서 물어도 같은 답]');
{
  const shapes = [() => 10000, i => (i < 2 ? 8000 : 10000), i => (i === 2 ? 9000 : 10000), i => 10000 + (i % 7) * 300, i => (i % 9 < 2 ? 9200 : 10000), i => 9000 + i * 20];
  let same = 0, clash = [];
  shapes.forEach((f, n) => {
    const pts = line(f), price = f(0), direct = T.publicTiming(T.timingOf(pts, price, TODAY));
    const deal = D.dealOf(PS.statsFrom(pts), price, TODAY);
    if (JSON.stringify(deal.timing) === JSON.stringify(direct)) same++;
    // 등급(레이더·알림이 쓴다)이 말과 어긋나면 안 된다
    const good = ['BUY', 'GOOD_BUY'].includes(deal.verdict), bad = ['WAIT', 'DONT_BUY'].includes(deal.verdict);
    if ((good && direct.call !== 'low') || (bad && direct.call !== 'wait')) clash.push([n, deal.verdict, direct.call]);
  });
  check(same === shapes.length, '통계를 거쳐도 판정이 그대로다', same);
  check(!clash.length, '등급과 말이 어긋나지 않는다', clash);
  // 저장한 상품 화면(레이더)도 같은 판정 — «기다리세요» 옆에 지금 값보다 높은 «좋은 가격» 을 적지 않는다.
  const R = require('../api/_radar');
  const odd = shapes.filter(f => {
    const pts = line(f), price = f(0), t = T.publicTiming(T.timingOf(pts, price, TODAY));
    const d = R.decisionOf(PS.statsFrom(pts), price, TODAY, '');
    if (!t || t.call === 'unknown') return false;
    return d.label !== t.head || (t.target > 0 && t.target < price ? d.goodBuyPrice !== t.target : d.goodBuyPrice !== null);
  });
  check(!odd.length, '저장한 상품 화면의 «좋은 가격» 도 이 판정의 목표 가격이다', odd.map(String));
  process.env.PRICE_TIMING_OFF = '1';
  check(!D.dealOf(PS.statsFrom(line(() => 10000)), 10000, TODAY).timing, 'PRICE_TIMING_OFF=1 이면 예전 판정으로 돌아간다');
  delete process.env.PRICE_TIMING_OFF;
}

console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
process.exit(fail ? 1 : 0);
