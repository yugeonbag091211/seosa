'use strict';
/*
 * 가격 그래프 (public/price-graph.js) — 없던 가격을 그리거나 모르는 것을 말하지 않는지 본다.
 * 오늘 날짜를 늘 넘기므로 언제 돌려도 결과가 같다.
 */
const G = require('../public/price-graph.js');
const { indexHtml, appSource } = require('./_frontend-source');

let pass = 0, fail = 0;
function ok(cond, name, got) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (got === undefined ? '' : ' → ' + JSON.stringify(got))); }
}

const TODAY = '2026-12-26';
const day = ago => new Date(Date.parse(TODAY) - ago * 86400000).toISOString().slice(0, 10);
/** [[며칠 전, 가격], …] → 점 */
const pts = list => list.map(([ago, price]) => ({ date: day(ago), price }));
const every = (from, to, price) => { const out = []; for (let a = from; a >= to; a--) out.push([a, price]); return out; };
const html = (list, days) => G.html(pts(list), { today: TODAY, days });
const model = (list, days) => G.model(pts(list), { today: TODAY, days });
const text = s => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

console.log('1. 그릴 수 없는 기록');
ok(html([]) === '' && html([[0, 1000]]) === '', '확인한 날이 하루 이하면 그리지 않는다');
ok(G.html([{ date: '', price: 1000 }, { date: day(0), price: 0 }, { date: day(1), price: 900 }], { today: TODAY }) === '', '날짜나 가격이 없는 점은 쓰지 않는다');

console.log('2. 선은 확인한 가격을 그대로 지난다');
{
  // 하루 만에 크게 오르내리는 기록 — 부드럽게 잇다가 없던 가격을 만들기 쉬운 모양
  const m = model([[9, 1000], [8, 1000], [7, 400], [6, 1000], [5, 1010], [4, 400], [2, 380], [1, 1200], [0, 1100]]);
  const legs = m.line.split('C').slice(1).map(c => c.trim().split(' ').map(Number));
  const y = [m.points[0].y * 10].concat(legs.map(c => c[5]));
  ok(legs.length === 8 && legs.every((c, i) => Math.abs(c[4] - m.points[i + 1].x * 10) < 0.06 && Math.abs(c[5] - m.points[i + 1].y * 10) < 0.06), '확인한 날을 하나도 건너뛰지 않는다');
  ok(legs.every((c, i) => [c[1], c[3]].every(v => v >= Math.min(y[i], y[i + 1]) - 0.11 && v <= Math.max(y[i], y[i + 1]) + 0.11)), '두 날 사이에서 그보다 비싸거나 싼 값을 만들지 않는다', legs);
}

console.log('3. 확인하지 못한 기간');
{
  ok(model([[8, 1000], [0, 1200]]).gap === '' && model([[9, 1000], [0, 1200]]).gap !== '', '7일까지는 그대로, 8일부터 옅은 선');
  const m = model([[20, 1000], [19, 1000], [0, 1200]]);
  ok(m.line.split('C').length === 2 && m.gap.split('C').length === 2, '확인한 구간과 확인하지 못한 구간을 나눠 그린다', [m.line, m.gap]);
  const said = list => /옅은 선은/.test(G.table(pts(list), { today: TODAY }));
  ok(said([[20, 1000], [0, 1200]]) && !said([[2, 1000], [0, 1200]]), '옅은 선이 있을 때만 자세히 보기에 뜻을 적는다');
}

console.log('4. 기간 고르기');
{
  const names = list => G.ranges(pts(list)).map(r => r.label).join(' ');
  ok(names([...every(120, 60, 1000), ...every(59, 0, 900)]) === '1주일 1개월 3개월 전체', '넉 달 기록', names([...every(120, 60, 1000), ...every(59, 0, 900)]));
  ok(names([...every(12, 6, 1000), ...every(5, 0, 900)]) === '1주일 전체', '12일 기록에 1개월 · 3개월은 없다');
  ok(names([[3, 1000], [0, 900]]) === '' && names(every(100, 0, 1000)) === '', '기록이 짧거나 값이 그대로면 고를 것이 없다');
  ok(names([...every(130, 100, 10000), [0, 3000]]) === '', '그 기간에 확인한 날이 하루뿐이면 내놓지 않는다');
  const m = model([...every(40, 10, 800), ...every(9, 3, 1000), ...every(2, 0, 900)], 7);
  ok(m.min === 900 && m.max === 1000 && m.points.length === 7, '1주일을 고르면 최고 · 최저도 그 7일 것이다', [m.min, m.max, m.points.length]);
  ok(model([[1, 1000], [0, 900]]).ticks.map(k => k.label).join() === '12월 25일,오늘', '이틀 기록의 날짜');
}

console.log('5. 그래프 위의 글자는 최고 · 최저 둘뿐이다');
{
  const h = html([[30, 799000], [29, 1029000], [20, 799000], [19, 1129000], [0, 1099000]]);
  const labels = (h.match(/<span class="pg-lab[^>]*>.*?<\/span>/g) || []).map(text);
  ok(labels.join(' / ') === '최고 1,129,000원 12월 7일 / 최저 799,000원 12월 6일', '기록에 있는 값과 가장 최근 날짜', labels);
  ok(/가격이 그대로예요/.test(html([[30, 570000], [3, 570000]])) && !/최고|최저/.test(text(html([[30, 570000], [3, 570000]]))), '값이 그대로면 그렇다고만 적는다');
}

console.log('6. 작은 움직임을 크게 그리지 않는다');
{
  const small = model([[5, 100000], [0, 99000]]), big = model([[5, 100000], [0, 60000]]);
  const move = m => Math.abs(m.points[0].y - m.now.y);
  ok(move(small) < 7 && move(big) > 55, '1% 는 낮게, 40% 는 높게', [move(small), move(big)]);
}

console.log('7. 그래프를 읽은 한 문장');
{
  const say = list => G.sentence(pts(list), { today: TODAY });
  ok(say([[20, 799000], [9, 799000], [0, 1129000]]) === '가장 쌌던 12월 17일보다 330,000원 비싸요.', '최저가와의 차이', say([[20, 799000], [9, 799000], [0, 1129000]]));
  ok(say([[9, 1000], [0, 900]]) === '확인한 가격 중 지금이 가장 싸요.', '지금이 최저가', say([[9, 1000], [0, 900]]));
  ok(say([[2, 1000], [1, 1000], [0, 1000]]) === '확인한 3일 동안 가격이 그대로예요.' && say([[0, 900]]) === '', '그대로일 때와 하루뿐일 때');
  // 며칠째 확인하지 못했으면 지금 가격을 모른다
  ok(say([[12, 900], [8, 1000]]) === '가장 쌌던 12월 14일보다 100원 비쌌어요.' && say([[12, 1000], [8, 900]]) === '마지막으로 확인한 가격이 가장 쌌어요.', '오래전에 확인한 가격은 지난 일로 말한다');
  const hint = list => G.pointText(model(list), 0).diff;
  ok(hint([[3, 900], [0, 1000]]) === '지금보다 100원 쌌어요' && hint([[12, 900], [8, 1000]]) === '마지막 확인보다 100원 쌌어요', '짚었을 때도 같다');
}

console.log('8. 날짜별 가격 표');
{
  const t = text(G.table(pts([[9, 1000], [8, 1000], [7, 1200], [1, 1100], [0, 1100]]), { today: TODAY }));
  ok(t === '기간 가격 변화 12월 25일 ~ 오늘 1,100원 ▼ 100원 12월 19일 1,200원 ▲ 200원 12월 17일 ~ 12월 18일 1,000원 첫 기록', '최근 것부터, 앞 가격과의 차이', t);
}

console.log('9. 상품 창');
{
  const page = indexHtml(), graph = page.indexOf('<script defer src="/price-graph.js"></script>');
  ok(graph > 0 && graph < page.indexOf('src="/app.js"'), '그래프 파일을 앱보다 먼저 읽는다');
}

console.log('10. 채팅 카드의 작은 그래프');
{
  const src = (appSource().match(/  sparkSvg: function\(vals\) \{[\s\S]*?\r?\n  \},/) || [''])[0];
  const Fmt = { int: v => Math.round(Number(v) || 0), won: G.won, esc: String };
  const spark = new Function('Fmt', 'return ({' + src + '}).sparkSvg')(Fmt);
  const svg = spark([699000, 699000, 659000, 699000, 645000, 645000]);
  const xy = (svg.match(/points="([^"]+)"/) || ['', ''])[1].split(' ').map(p => p.split(',').map(Number));
  ok(xy.length === 6 && xy[0][0] === 0 && xy[5][0] === 100, '관측한 여섯 번을 차례로 잇는다', xy);
  ok(svg.includes('<path d="M100 ' + xy[5][1].toFixed(1) + 'h.01"'), '끝의 점은 가장 최근 가격 높이에 있다');
  ok(xy.every(p => p[1] >= 1 && p[1] <= 17), '카드의 그림 칸을 벗어나지 않는다');
  ok(spark([645000, 645000, 645000]) === '' && spark([1, 2]) === '', '값이 그대로거나 관측이 3회 미만이면 그리지 않는다');
}

console.log(`\n결과: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);
