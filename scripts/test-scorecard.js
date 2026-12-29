#!/usr/bin/env node
'use strict';
/*
 * 판정 성적표 (api/_scorecard.js · /score). DB·네트워크 0회.
 *
 *   · 하루의 판정을 그날까지의 값으로만 만들고, 그 뒤 2주의 값으로만 채점한다 (미래를 보지 않는다)
 *   · 결과를 모르는 판정은 세지 않는다
 *   · 틀린 판정을 숨기지 않는다. 고르지도 않는다
 *   · 최근 표본은 평가 시작일부터, 기간이 모두 끝나고 기록이 충분할 때만 보여 준다
 */
const C = require('../api/_scorecard');
const T = require('../api/_buytiming');
const { scoreSeries, tally, missesOf, loadSample, live, render, LIVE_MIN, LIVE_DAYS } = C._internal;

let pass = 0, fail = 0;
const check = (cond, label, extra) => { if (cond) { pass++; console.log(`  PASS ${label}`); } else { fail++; console.log(`  FAIL ${label}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`); } };
const iso = n => new Date(Date.parse('2026-10-01T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const series = (n, f) => Array.from({ length: n }, (_, i) => ({ date: iso(i), price: f(i) }));

console.log('\n[1. 하루를 채점한다]');
{
  const flat = scoreSeries(series(40, () => 10000), { last: iso(39) });
  check(flat.length === 26 && flat[25].date === iso(25), '결과를 아는 날(2주 전)까지만 센다', flat.length);
  check(flat.filter(r => r.call === 'flat').every(r => !r.cheaper) && flat[0].call === 'unknown', '값이 그대로면 «필요하면 지금» 이 맞은 것', flat[0]);
  // 30일째부터 20% 싸진다 — 그 전 2주의 «그대로» 판정은 틀린 것이다
  const drop = scoreSeries(series(60, i => (i < 30 ? 10000 : 8000)), { last: iso(59) });
  const at = d => drop.find(r => r.date === iso(d));
  check(at(29).call === 'flat' && at(29).cheaper && at(16).cheaper && !at(15).cheaper, '2주 안에 싸졌으면 틀렸다고 센다', [at(15), at(16), at(29)]);
  check(at(29).low === 8000 && at(29).lowDate === iso(30), '얼마까지 언제 내렸는지 남긴다', at(29));
  // 판정은 그날까지의 값만 본다 — 뒤쪽 값을 바꿔도 판정은 그대로다
  const future = scoreSeries(series(60, i => (i < 30 ? 10000 : 20000)), { last: iso(59) });
  check(drop.filter(r => r.date <= iso(29)).every((r, i) => r.call === future[i].call), '미래의 값이 판정에 새지 않는다');
  const edge = scoreSeries(series(30, i => (i < 10 ? 10000 : 9700)), { last: iso(29) });
  check(edge.find(r => r.date === iso(9)).cheaper, '딱 3% 싸진 것도 «싸졌다» 로 센다');
  const sparse = scoreSeries(series(60, () => 10000).filter((_, i) => i < 20 || i % 5 === 0), { last: iso(59) });
  check(!sparse.some(r => r.date > iso(20)), '2주 중 절반도 못 본 판정은 세지 않는다', sparse.length);
}

console.log('\n[2. 성적과 틀린 판정]');
{
  const rows = [
    { pid: 'a', title: 'A', date: iso(3), price: 100, call: 'wait', cheaper: true, low: 90, lowDate: iso(5) },
    { pid: 'a', title: 'A', date: iso(4), price: 100, call: 'wait', cheaper: false, low: 100, lowDate: iso(6) },
    { pid: 'a', title: 'A', date: iso(5), price: 100, call: 'wait', cheaper: false, low: 100, lowDate: iso(6) },
    { pid: 'b', title: 'B', date: iso(9), price: 100, call: 'low', cheaper: true, low: 80, lowDate: iso(12) },
    { pid: 'c', title: 'C', date: iso(8), price: 100, call: 'flat', cheaper: false, low: 100, lowDate: iso(9) },
    { pid: 'd', title: 'D', date: iso(8), price: 100, call: 'unsure', cheaper: true, low: 50, lowDate: iso(9) }
  ];
  const t = tally(rows);
  check(t.wait.n === 3 && t.wait.hit === 1 && t.buy.n === 2 && t.buy.hit === 1 && t.all.n === 6, '몇 번 중 몇 번', t);
  const m = missesOf(rows, 4);
  check(m.length === 2 && m[0].call === 'wait' && m[0].date === iso(5) && m[1].pid === 'b', '틀린 것만, 상품마다 가장 최근 하나씩, 두 판정을 번갈아', m);
}

(async () => {
  console.log('\n[3. 최근 표본의 기간과 채점]');
  {
    const since = Date.parse(T.RULE_SINCE + 'T00:00:00Z');
    const d = n => new Date(since + n * 86400000).toISOString().slice(0, 10);
    let read = 0;
    const none = await live(d(14), async () => { read++; return []; });
    check(none === null && read === 0, '14일째가 끝나기 전에는 DB를 읽지 않는다', read);
    await live(d(15), async () => { read++; return []; });
    check(read === 1, '14일이 모두 지나면 첫날을 채점할 수 있다');
    const product = (pid, f) => ({ pid, title: '상품 ' + pid, points: Array.from({ length: 160 }, (_, i) => ({ date: d(i - 60), price: f(i) })) });
    const many = [];
    for (let i = 0; i < 20; i++) many.push(product('w' + i, k => (k % 10 < 3 ? 9000 : 10000)));
    for (let i = 0; i < 20; i++) many.push(product('f' + i, () => 5000));
    let asked;
    const s = await live(d(59), async (first, end) => { asked = [first, end]; return many; });
    check(!!s && s.from === T.RULE_SINCE && s.until === d(44), '평가 시작일부터 어제 기준 2주 전까지', s && [s.from, s.until]);
    check(asked[0] === d(-59) && asked[1] === d(59), '판정일 포함 60일을 읽고 오늘은 제외한다', asked);
    const full = await live(d(90), async () => many);
    check(full.from === d(16) && full.until === d(75) && full.all.n === many.length * LIVE_DAYS, '양 끝을 합쳐 60일치만 센다', full.all);
    check(s.buy.n > LIVE_MIN.buy && s.wait.n >= LIVE_MIN.wait && s.wait.products === 20, '판정마다 센다', s && [s.wait, s.buy]);
    const few = await live(d(59), async () => many.slice(0, 3));
    check(few === null, '몇 개 안 되면 성적이라고 말하지 않는다');
    // 값이 4%씩 움직이는 상품에는 «기다리세요»와 «지켜보세요»만 나온다.
    const mostlyWait = Array.from({ length: 20 }, (_, i) => product('w' + i, k => k % 3 ? 10000 : 9600));
    const fewBuy = await live(d(59), async () => mostlyWait.concat(many.slice(-3)));
    check(fewBuy === null, '사도 된다는 판정이 많아도 3개 상품에만 몰렸으면 공개하지 않는다');
    const html = render(s);
    check(/최근에 틀린 판정/.test(render({ ...s, misses: [{ pid: '1', title: '가', date: s.from, price: 1000, call: 'wait', low: 1000, lowDate: s.from }] })), '최근 표본에서도 틀린 판정을 보여 준다');
    check(/최근 가격 기록으로 상품 40개를 채점한 결과/.test(html) && /대화에서 드린 답을 하나하나 센 것은 아니에요/.test(html)
      && !/실제로 한 판정/.test(html) && /처음 채점했을 때는/.test(html) && /name="description" content="상품 40개의 가격 기록으로 채점해 보니/.test(html),
    '상품 몇 개를 채점한 값인지 밝히고 처음 값도 남긴다');
  }

  console.log('\n[4. 표본을 불러올 때 옵션과 한국 시간 경계를 지킨다]');
  {
    const products = [
      { product_id: '137', vendor_item_id: '10', link: '?vendorItemId=20' },
      { product_id: '237', vendor_item_id: '', link: '?itemId=123&vendorItemId=20' },
      { product_id: '337', vendor_item_id: '' },
      { product_id: '437', vendor_item_id: '40' }
    ].map(p => ({ ...p, mall: '쿠팡', collected_at: '2026-12-30T00:00:00.000Z' }));
    const row = (pid, vid, price, at = '2026-12-27T15:00:00.000Z') => ({
      product_id: pid, vendor_item_id: vid, price, mall: '쿠팡', recorded_at: at, recorded_date: at.slice(0, 10)
    });
    const history = [
      row('137', '10', 8000, '2026-12-27T14:59:59.999Z'), row('137', '10', 10000),
      row('137', '10', 11000, '2026-12-28T00:00:00.000Z'), row('137', '20', 7000),
      row('137', '10', 9000, '2026-12-29T14:59:59.999Z'), row('137', '10', 6000, '2026-12-29T15:00:00.000Z'),
      row('237', '10', 10000), row('237', '20', 12000), row('337', '10', 5000), row('337', '20', 3000),
      row('437', '__LEGACY__', 2000)
    ];
    const db = { from(table) {
      let data = table === 'products' ? products : history;
      let fields;
      return {
        select(columns) { fields = columns.split(/,\s*/); return this; },
        eq(k, v) { data = data.filter(r => r[k] === v); return this; },
        like(k, v) { data = data.filter(r => r[k].endsWith(v.slice(1))); return this; },
        in(k, vs) { data = data.filter(r => vs.includes(r[k])); return this; },
        gte(k, v) { data = data.filter(r => r[k] >= v); return this; },
        lt(k, v) { data = data.filter(r => r[k] < v); return this; },
        order() { return this; },
        range(a, b) { return { data: data.slice(a, b + 1).map(r => Object.fromEntries(fields.map(k => [k, r[k]]))) }; }
      };
    } };
    const list = await loadSample('2026-12-28', '2026-12-30', db);
    const points = pid => list.find(p => p.pid === pid).points;
    check(JSON.stringify(points('137')) === JSON.stringify([{ date: '2026-12-28', price: 10000 }, { date: '2026-12-29', price: 9000 }]),
      '첫날 한국 자정은 포함, 오늘 자정은 제외하고 같은 옵션의 일별 최저가만 사용한다', points('137'));
    check(points('237').length === 1 && points('237')[0].price === 12000, '옵션 번호가 비면 링크에서 읽는다', points('237'));
    check(!points('337').length && !points('437').length, '상품이나 가격 기록에 옵션 번호가 없으면 다른 가격을 섞지 않는다');
  }

  console.log('\n[5. 화면]');
  {
    const html = render(null);
    const text = html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    check(/10번 중 6번 맞았어요/.test(text) && /10번 중 9번 맞았어요/.test(text), '두 판정의 성적을 같은 꼴로 말한다', text.slice(0, 200));
    check(!/더 싸지지 않았어요/.test(text) && /로지텍 무선마우스 .{0,60}3%도 내리지 않았어요/.test(text), '20원 내린 것을 «안 내렸다» 고 쓰지 않는다 — 기준 3% 를 그대로 적는다');
    check(/1,531번 중 935번 · 아무 날이나 골랐을 때 24%/.test(text), '몇 번 중 몇 번인지, 아무 때나 골랐을 때와 함께');
    check(/판정은 모두 10,988번이에요/.test(text) && /사도 된다고 한 7,106번을 채점/.test(text), '전체 판정과 채점한 판정을 구분한다');
    const note = text.indexOf('지난 가격 기록으로 상품 313개를 채점한 결과');
    check(note >= 0 && note < text.indexOf('10번 중') && /상품 313개의 가격 기록으로 채점해 보니/.test(html.match(/name="description" content="([^"]*)"/)[1]), '상품 몇 개를 채점한 값인지 숫자보다 먼저 밝힌다', note);
    check(text.includes(`${T.RULE_SINCE.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1년 $2월 $3일')}부터의 가격은 따로 채점해요`) && !/3% 넘게|실제로 한 판정|표본/.test(text) && /앞으로도 이만큼 맞는다는 뜻은 아니에요/.test(text), '언제부터 따로 채점하는지와 한계를 밝힌다');
    check((html.match(/class="miss"/g) || []).length === 1 && (html.match(/<li><a href="\/p\/\d+">/g) || []).length === 4, '틀린 판정을 상품 페이지와 함께 보여 준다');
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, end(b) { this.body = b; return this; } };
    const P = require('../api/_price');
    const today = P.kstToday;
    P.kstToday = () => T.RULE_SINCE;
    try { await C.scoreHandler({ method: 'GET', query: {} }, res); }
    finally { P.kstToday = today; }
    check(res.code === 200 && /s-maxage=86400/.test(res.headers['Cache-Control']) && /판정 성적표/.test(res.body), '페이지로 나간다', res.headers);
    const v = JSON.parse(require('fs').readFileSync('vercel.json', 'utf8')).rewrites;
    const at = v.findIndex(r => r.source === '/score');
    check(at >= 0 && at < v.findIndex(r => r.destination === '/public/$1'), '/score 주소가 정적 파일 규칙보다 앞에 있다', at);
  }
  console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
