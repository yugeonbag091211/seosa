#!/usr/bin/env node
'use strict';
/*
 * 판정 성적표 (api/_scorecard.js · /score). DB·네트워크 0회.
 *
 *   · 하루의 판정을 그날까지의 값으로만 만들고, 그 뒤 2주의 값으로만 채점한다 (미래를 보지 않는다)
 *   · 결과를 모르는 판정은 세지 않는다
 *   · 틀린 판정을 숨기지 않는다. 고르지도 않는다
 *   · 실제 성적은 규칙을 쓰기 시작한 날부터만, 충분히 쌓였을 때만 말한다
 */
const C = require('../api/_scorecard');
const T = require('../api/_buytiming');
const { scoreSeries, tally, missesOf, live, render, LIVE_MIN } = C._internal;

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
  console.log('\n[3. 실제로 한 판정]');
  {
    let read = 0;
    const none = await live('2027-01-05', async () => { read++; return []; });
    check(none === null && read === 0, '2주가 지나기 전에는 세지도, DB 를 읽지도 않는다', read);
    const since = Date.parse(T.RULE_SINCE + 'T00:00:00Z');
    const d = n => new Date(since + n * 86400000).toISOString().slice(0, 10);
    const product = (pid, f) => ({ pid, title: '상품 ' + pid, points: Array.from({ length: 120 }, (_, i) => ({ date: d(i - 60), price: f(i) })) });
    const many = [];
    for (let i = 0; i < 20; i++) many.push(product('w' + i, k => (k % 10 < 3 ? 9000 : 10000)));
    for (let i = 0; i < 20; i++) many.push(product('f' + i, () => 5000));
    let asked = '';
    const s = await live(d(59), async from => { asked = from; return many; });
    check(!!s && s.from === T.RULE_SINCE && s.until === d(45), '규칙을 쓰기 시작한 날부터 2주 전까지', s && [s.from, s.until]);
    check(asked === d(-60), '판정에 쓰는 60일 앞 기록부터 읽는다', asked);
    check(s.buy.n > LIVE_MIN.buy && s.wait.n >= LIVE_MIN.wait && s.wait.products === 20, '판정마다 센다', s && [s.wait, s.buy]);
    const few = await live(d(59), async () => many.slice(0, 3));
    check(few === null, '몇 개 안 되면 성적이라고 말하지 않는다');
    const html = render(s);
    check(!/아직 실제로 한 말이 아니라|지난 가격 기록에 대 보니/.test(html) && /최근에 틀린 판정/.test(render({ ...s, misses: [{ pid: '1', title: '가', date: s.from, price: 1000, call: 'wait', low: 1000, lowDate: s.from }] })), '실제 성적에는 그 안내를 붙이지 않는다');
    check(/실제로 한 판정이에요/.test(html) && /처음 규칙을 정했을 때는/.test(html), '쌓이면 실제 성적으로 바뀌고 처음 값도 남긴다');
  }

  console.log('\n[4. 화면]');
  {
    const html = render(null);
    const text = html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    check(/10번 중 6번 맞았어요/.test(text) && /10번 중 9번 맞았어요/.test(text), '두 판정의 성적을 같은 꼴로 말한다', text.slice(0, 200));
    check(!/더 싸지지 않았어요/.test(text) && /로지텍 무선마우스 .{0,60}3%도 내리지 않았어요/.test(text), '20원 내린 것을 «안 내렸다» 고 쓰지 않는다 — 기준 3% 를 그대로 적는다');
    check(/1,531번 중 935번 · 찍어서 맞힐 확률 24%/.test(text), '몇 번 중 몇 번인지, 아무 때나 골랐을 때와 함께');
    const note = text.indexOf('아직 실제로 한 말이 아니라');
    check(note >= 0 && note < text.indexOf('10번 중') && /지난 가격 기록에 대 보니/.test(html.match(/name="description" content="([^"]*)"/)[1]), '실제로 한 말이 아니라는 것을 숫자보다 먼저 밝힌다', note);
    check(/그날 이 규칙이 있었다면 했을 말이에요/.test(text) && /앞으로도 이만큼 맞는다는 뜻은 아니에요/.test(text), '지난 기록으로 채점했다는 것과 한계를 밝힌다');
    check((html.match(/class="miss"/g) || []).length === 1 && (html.match(/<li><a href="\/p\/\d+">/g) || []).length === 4, '틀린 판정을 상품 페이지와 함께 보여 준다');
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, end(b) { this.body = b; return this; } };
    await C.scoreHandler({ method: 'GET', query: {} }, res);
    check(res.code === 200 && /s-maxage=86400/.test(res.headers['Cache-Control']) && /판정 성적표/.test(res.body), '페이지로 나간다', res.headers);
    const v = JSON.parse(require('fs').readFileSync('vercel.json', 'utf8')).rewrites;
    const at = v.findIndex(r => r.source === '/score');
    check(at >= 0 && at < v.findIndex(r => r.destination === '/public/$1'), '/score 주소가 정적 파일 규칙보다 앞에 있다', at);
  }
  console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
