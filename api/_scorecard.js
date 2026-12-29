'use strict';
/*
 * 판정 성적표 — «기다리세요» · «사도 좋아요» 가 맞았는지 센다. /score (2026-12-26)
 *
 * 하루의 판정 하나를 그 뒤 2주의 실제 가격과 맞춰 본다. 판정 규칙은 api/_buytiming.js 하나뿐이고,
 * 여기서는 다시 정하지 않는다.
 *
 *   SEALED  규칙을 만들 때 보지 않은 상품으로 «딱 한 번» 채점한 결과. 다시 채점해 좋은 숫자로 바꾸지 않는다.
 *   live    RULE_SINCE 이후 표본 상품의 일별 최저가로 판정을 재계산한다.
 *           사용자에게 보낸 답변은 저장하거나 채점하지 않는다.
 *
 * 저장하는 것이 없다. 페이지를 그릴 때 기록에서 세고 CDN 이 하루 들고 있는다 — 기록이 하루에 한 번 바뀌고, 셀 때마다 표본 전체를 읽는다.
 */

const T = require('./_buytiming');

/** 맞았는지 말하려면 2주 중 절반은 실제로 값을 봤어야 한다. */
const NEED_DAYS = Math.ceil(T.HORIZON_DAYS / 2);
const GOOD = ['low', 'flat'];

/** 최근 표본 — 번호가 이 두 자리로 끝나는 쿠팡 상품 (약 100개 중 1개). */
const SAMPLE_TAIL = '37';
/** 최근 이만큼의 판정만 센다. 상품이 바뀌고 규칙이 바뀌면 옛 성적은 지금과 다르다. */
const LIVE_DAYS = 60;
/** 최근 표본의 성적을 표시할 최소 판정 수와 상품 수. */
const LIVE_MIN = { wait: 50, buy: 100, products: 15 };
const MISSES = 4;

const day = v => Date.parse(String(v).slice(0, 10) + 'T00:00:00Z') / 86400000;
const iso = n => new Date(n * 86400000).toISOString().slice(0, 10);

/**
 * 규칙을 만들 때 보지 않은 상품 1,200개를 2026-12-26 에 한 번 채점한 값.
 * 기준은 채점 전에 정했다: «기다리세요» 55% 이상이고 평균보다 확실히 높을 것, «사도 된다» 뒤 하락 15% 이하이고 평균보다 확실히 낮을 것.
 */
const SEALED = {
  on: '2026-12-26', sampled: 1200, products: 313,
  all: { n: 10988, hit: 2613 },
  wait: { n: 1531, hit: 935, products: 119, low: 0.537, high: 0.680 },
  buy: { n: 5575, hit: 532, products: 246, low: 0.072, high: 0.125, perProduct: 0.166 },
  // missesOf 가 뽑은 그대로 — 가장 최근 날짜, 상품마다 하나.
  misses: [
    { pid: '1796918840', title: '로지텍 무선마우스', date: '2026-12-12', price: 10690, call: 'wait', low: 10670, lowDate: '2026-12-16' },
    { pid: '1947444077', title: '돌체구스토 지니오S 베이직 캡슐 커피머신', date: '2026-12-12', price: 62970, call: 'low', low: 59000, lowDate: '2026-12-24' },
    { pid: '1868813529', title: '쿠쿠 IH전기압력밥솥 10인용', date: '2026-12-12', price: 223260, call: 'wait', low: 221750, lowDate: '2026-12-13' },
    { pid: '7496138686', title: '돌체구스토 지니오S 캡슐 커피머신 스타벅스 앳홈 팩 1161 쉐어블랙', date: '2026-12-12', price: 117000, call: 'low', low: 106990, lowDate: '2026-12-14' }
  ]
};

/**
 * 하루 한 점인 가격 기록 하나를 채점한다.
 * @param {Array<{date:string,price:number}>} points 오래된 것부터
 * @param {{from?:string, until?:string, last:string}} o  from~until 의 판정만. last = 기록이 끝나는 날(결과를 아는 날)
 */
function scoreSeries(points, o) {
  const pts = (points || []).map(p => ({ date: p.date, price: Number(p.price), d: day(p.date) }))
    .filter(p => Number.isFinite(p.d) && p.price > 0).sort((a, b) => a.d - b.d);
  const last = day(o.last), from = o.from ? day(o.from) : -Infinity, until = o.until ? day(o.until) : Infinity;
  const out = [];
  pts.forEach((p, i) => {
    if (p.d < from || p.d > until || p.d + T.HORIZON_DAYS > last) return;
    const after = pts.slice(i + 1).filter(x => x.d - p.d <= T.HORIZON_DAYS);
    if (after.length < NEED_DAYS) return;
    const t = T.timingOf(pts.slice(0, i + 1), p.price, p.date);
    const low = after.reduce((a, b) => (b.price < a.price ? b : a));
    out.push({ date: p.date, price: p.price, call: t.call, cheaper: low.price <= p.price * T.CHEAPER, low: low.price, lowDate: low.date });
  });
  return out;
}

/** 판정 모음 → 몇 번 중 몇 번. hit = 2주 안에 3% 이상 싸진 횟수. */
function tally(rows) {
  const of = keep => {
    const q = rows.filter(keep);
    return { n: q.length, hit: q.filter(r => r.cheaper).length, products: new Set(q.map(r => r.pid)).size };
  };
  return { all: of(() => true), wait: of(r => r.call === 'wait'), buy: of(r => GOOD.includes(r.call)) };
}

/** 가장 최근에 틀린 것부터, 상품마다 하나, 두 판정에서 번갈아. 고르지 않는다. */
function missesOf(rows, max) {
  const wrong = rows.filter(r => (r.call === 'wait' && !r.cheaper) || (GOOD.includes(r.call) && r.cheaper))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(a.pid) < String(b.pid) ? -1 : 1));
  const seen = new Set();
  const first = wrong.filter(r => !seen.has(r.pid) && seen.add(r.pid));
  const lanes = [first.filter(r => r.call === 'wait'), first.filter(r => r.call !== 'wait')];
  const out = [];
  for (let i = 0; out.length < max && lanes.some(l => l.length > i); i++) lanes.forEach(l => { if (l[i] && out.length < max) out.push(l[i]); });
  return out.map(r => ({ pid: r.pid, title: r.title, date: r.date, price: r.price, call: r.call, low: r.low, lowDate: r.lowDate }));
}

/* ── 최근 표본 채점 ────────────────────────────────────────────── */

const PAGE = 1000;     // DB 가 한 번에 주는 줄 수
const LANES = 6;

/** 한국 시간으로 since부터 오늘 시작 전까지, 같은 옵션의 하루 최저가만 뽑는다. */
async function loadSample(since, today, db = require('./_supabase')) {
  const P = require('./_price');
  const { exactOptionRows } = require('./_pricestat');
  const start = P.kstDayStartUtc(since), end = P.kstDayStartUtc(today);
  const products = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('products').select('product_id, vendor_item_id, link, title')
      .eq('mall', '쿠팡').like('product_id', '%' + SAMPLE_TAIL).gte('collected_at', start).order('product_id').range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    products.push(...(data || []));
    if ((data || []).length < PAGE) break;
  }
  const chunks = [];
  for (let i = 0; i < products.length; i += 10) chunks.push(products.slice(i, i + 10));
  const byId = new Map(products.map(p => [String(p.product_id), []]));
  const read = async chunk => {
    for (let from = 0; ; from += PAGE) {
      // recorded_date는 UTC 기준이라 한국 시간 새벽의 기록을 전날로 잡는다.
      const r = await db.from('price_history').select('product_id, vendor_item_id, recorded_at, price')
        .in('product_id', chunk.map(p => p.product_id)).eq('mall', '쿠팡')
        .gte('recorded_at', start).lt('recorded_at', end)
        .order('recorded_at').order('product_id').order('vendor_item_id').range(from, from + PAGE - 1);
      if (r.error) throw new Error(r.error.message);
      (r.data || []).forEach(row => { const l = byId.get(String(row.product_id)); if (l) l.push(row); });
      if ((r.data || []).length < PAGE) return;
    }
  };
  const queue = chunks.slice();
  await Promise.all(Array.from({ length: LANES }, async () => { while (queue.length) await read(queue.shift()); }));
  return products.map(p => {
    const days = new Map();
    // AI와 같이 옵션을 식별할 수 없으면 다른 옵션의 값을 가져오지 않는다.
    const rows = exactOptionRows(byId.get(String(p.product_id)), P.vendorIdOf(p), true);
    P.acceptedObservations(rows).forEach(r => {
      const d = P.observedKstDate(r);
      if (d && !(days.get(d) <= r.price)) days.set(d, Number(r.price));
    });
    return { pid: String(p.product_id), title: p.title || '', points: [...days].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, price]) => ({ date, price })) };
  });
}

/** 2주가 모두 끝난 기준일만 채점한다. 첫 기준일의 결과가 나오기 전에는 DB도 읽지 않는다. */
async function live(today, load) {
  const last = day(today) - 1;
  const until = iso(last - T.HORIZON_DAYS);
  if (until < T.RULE_SINCE) return null;
  // 양 끝을 포함해 최근 LIVE_DAYS일, 각 판정도 기준일 포함 WINDOW_DAYS일.
  const from = iso(Math.max(day(T.RULE_SINCE), day(until) - LIVE_DAYS + 1));
  const series = await (load || loadSample)(iso(day(from) - T.WINDOW_DAYS + 1), today);
  const rows = [];
  const window = { from, until, last: iso(last) };
  series.forEach(s => scoreSeries(s.points, window).forEach(r => rows.push({ ...r, pid: s.pid, title: s.title })));
  const t = tally(rows);
  if (t.wait.n < LIVE_MIN.wait || t.buy.n < LIVE_MIN.buy || Math.min(t.wait.products, t.buy.products) < LIVE_MIN.products) return null;
  return { from, until, products: t.all.products, ...t, misses: missesOf(rows, MISSES) };
}

/* ── 화면 ──────────────────────────────────────────────────────── */

const pct = x => Math.round(x * 100) + '%';
const num = n => Number(n).toLocaleString('ko-KR');
const kday = d => { const [, m, dd] = d.split('-').map(Number); return `${m}월 ${dd}일`; };
const fullDate = d => `${d.slice(0, 4)}년 ${kday(d)}`;

const CSS = [
  '.score{display:grid;grid-template-columns:minmax(0,1fr);gap:34px;margin:26px 0 40px}',
  '.score h2{font-size:1.15rem;margin:0 0 4px;color:var(--ink);word-break:keep-all}.score .say{font-size:1.02rem;margin:0;word-break:keep-all}',
  '.dots{display:flex;gap:7px;margin:12px 0 10px}.dots i{width:22px;height:22px;border-radius:50%;border:2px solid var(--c);box-sizing:border-box}.dots i.on{background:var(--c)}',
  '.is-wait{--c:var(--up)}.is-buy{--c:var(--down)}.score .n{font-size:.82rem;color:var(--soft);margin:0}',
  '.miss{list-style:none;padding:0;margin:0;border-top:1px solid var(--line)}.miss li{padding:13px 0;border-bottom:1px solid var(--line);font-size:.92rem;line-height:1.55;word-break:keep-all}',
  '.miss a{display:block;text-decoration:none;color:var(--ink);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.miss span{color:var(--soft)}',
  '.yet{margin:10px 0 0;color:var(--soft);word-break:keep-all}',
  '.how{font-size:.88rem;line-height:1.7;color:var(--soft)}.how li{margin:5px 0;word-break:keep-all}'
].join('');

/** 열 번 중 몇 번. 맞은 만큼 채운다. */
function block(cls, head, right, say, detail) {
  const on = Math.round(right * 10);
  return `<section class="is-${cls}"><h2>“${head}”</h2>
    <div class="dots" role="img" aria-label="10번 중 ${on}번 맞음">${Array.from({ length: 10 }, (_, i) => `<i${i < on ? ' class="on"' : ''}></i>`).join('')}</div>
    <p class="say">10번 중 <b>${on}번</b> 맞았어요. ${say}</p>
    <p class="n">${detail}</p></section>`;
}

function body(live) {
  const d = live || SEALED;
  const { esc } = require('./_product-page')._internal;
  const wait = d.wait.hit / d.wait.n, buy = 1 - d.buy.hit / d.buy.n, any = d.all.hit / d.all.n;
  const miss = r => `<li><a href="/p/${encodeURIComponent(r.pid)}">${esc(require('./_seo').shortName(r.title, 60))}</a>
    <span>${kday(r.date)} ${T.won(r.price)} · ${T.HEAD[r.call]} → ${r.call === 'wait' ? '2주 동안 3%도 내리지 않았어요' : `${kday(r.lowDate)}에 ${T.won(r.low)}까지 내렸어요`}</span></li>`;
  const how = live ? [
    `${fullDate(d.from)}부터 ${fullDate(d.until)}까지, 번호가 ${SAMPLE_TAIL}로 끝나는 쿠팡 상품 가운데 같은 옵션의 가격이 모인 것을 모두 채점했어요.`,
    `처음 채점했을 때는 “기다리세요”가 ${pct(SEALED.wait.hit / SEALED.wait.n)}, “사도 좋아요”가 ${pct(1 - SEALED.buy.hit / SEALED.buy.n)} 맞았어요.`
  ] : [
    `규칙을 만들 때 보지 않은 상품 ${num(SEALED.sampled)}개를 골라 ${fullDate(SEALED.on)}에 한 번 채점했어요. 결과를 알 만큼 가격이 모인 상품은 ${num(SEALED.products)}개예요.`,
    `“사도 좋아요”를 상품마다 따로 평균 내면 ${pct(1 - SEALED.buy.perProduct)} 맞았어요.`,
    `${fullDate(T.RULE_SINCE)}부터의 가격은 따로 채점해요. 2주가 지나고 기록이 충분히 모이면 여기에 보여 드려요.`
  ];
  return `<nav class="crumb" aria-label="경로"><a href="/">홈</a> › 판정 성적표</nav>
  <h1>서사의 판정, 얼마나 맞았을까요?</h1>
  <p class="yet">${live ? '최근' : '지난'} 가격 기록으로 상품 ${num(d.products)}개를 채점한 결과예요. 대화에서 드린 답을 하나하나 센 것은 아니에요.</p>
  <div class="score">
    ${block('wait', T.HEAD.wait, wait, '2주 안에 3% 이상 싸졌어요.', `${num(d.wait.n)}번 중 ${num(d.wait.hit)}번 · 아무 날이나 골랐을 때 ${pct(any)}`)}
    ${block('buy', `${T.HEAD.low}”, “${T.HEAD.flat}`, buy, '2주 안에 3% 이상 싸지지 않았어요.', `${num(d.buy.n)}번 중 ${num(d.buy.n - d.buy.hit)}번 · 아무 날이나 골랐을 때 ${pct(1 - any)}`)}
    ${d.misses.length ? `<section><h2>${live ? '최근에 틀린 판정' : '이 규칙이 틀렸을 때'}</h2><ul class="miss">${d.misses.map(miss).join('')}</ul></section>` : ''}
    <section><h2>이렇게 셌어요</h2><ul class="how">${how.concat(
      `그날까지의 가격만 보고 판정한 뒤, 다음 2주 동안 3% 이상 싸진 날이 있었는지 봤어요. 2주 중 ${NEED_DAYS}일 이상 가격을 확인한 판정만 셌어요.`,
      `판정은 모두 ${num(d.all.n)}번이에요. 그중 기다리거나 사도 된다고 한 ${num(d.wait.n + d.buy.n)}번을 채점했고, 나머지는 어느 쪽인지 알기 어렵다고 한 날이에요.`,
      '앞으로도 이만큼 맞는다는 뜻은 아니에요.').map(t => `<li>${t}</li>`).join('')}</ul></section>
  </div>`;
}

function render(liveScore) {
  const d = liveScore || SEALED;
  const say = `상품 ${num(d.products)}개의 가격 기록으로 채점해 보니 “기다리세요”는 10번 중 ${Math.round(d.wait.hit / d.wait.n * 10)}번, “지금 사도 좋아요”는 10번 중 ${Math.round((1 - d.buy.hit / d.buy.n) * 10)}번 맞았어요. 틀린 판정도 보여 드려요.`;
  const { SITE } = require('./_product-page')._internal;
  return require('./_seo-pages')._internal.layout({
    title: '판정 성적표 · SEOSA', description: say, indexable: true, canonical: `${SITE}/score`,
    body: `<style>${CSS}</style>${body(liveScore)}`
  });
}

/** HTML — /score */
async function scoreHandler(req, res) {
  let score = null;
  try { score = await live(require('./_price').kstToday()); } catch (e) {
    console.warn(`[scorecard] 최근 표본을 채점하지 못해 처음 채점한 값을 표시합니다. ${e.message}`);
  }
  require('./_http').cachePublic(res, 24 * 3600, 24 * 3600);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).end(render(score));
}

module.exports = {
  scoreHandler, SEALED,
  _internal: { scoreSeries, tally, missesOf, live, loadSample, render, body, NEED_DAYS, LIVE_MIN, LIVE_DAYS, SAMPLE_TAIL }
};
