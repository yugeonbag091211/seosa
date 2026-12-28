'use strict';
/*
 * 살 때인가, 기다릴 때인가 — 우리가 본 가격만으로 정한다 (2026-12-26).
 *
 * ── 왜 만들었나 ─────────────────────────────────────────────────────
 *
 * 예전 판정(_deal.js 점수)을 과거 가격 600개 상품으로 채점했더니
 *   · «기다려» 는 맞았지만 날의 5.6% 에만 나왔고,
 *   · «사도 된다» 는 «더 싸질까» 를 맞히는 데 찍기와 차이가 없었고,
 *   · 79% 는 «평범한 가격» 이었다. 사용자가 물은 것은 «그래서 사, 말아» 인데.
 *
 * 그래서 묻는 것을 하나로 줄였다 — «2주 안에 3% 이상 싸질까».
 *
 *   wait    최근에 더 싸게 팔았다. 다시 내려갈 때가 많다
 *   low     두 달 중 가장 싸고, 평소보다도 싸다. 지금이 쌀 때다
 *   flat    두 달 동안 값이 그대로다. 기다려도 잘 안 내려간다 — 필요할 때 사면 된다
 *   unsure  어느 쪽도 아니다. 모른다고 말한다
 *   unknown 본 날이 모자라거나, 값이 같은 상품의 것이 맞는지 의심스럽다
 *
 * ── 지키는 것 ───────────────────────────────────────────────────────
 *
 * 1. 규칙은 이 파일 하나다. 상품 창·상품 페이지·레이더·알림·AI 가 전부 _deal.js 를 거쳐 이 말을 쓴다.
 * 2. 문턱을 바꾸면 RULE_VERSION 도 바꾼다. 성적표(api/_scorecard.js)가 같은 규칙으로 채점한다.
 * 3. 통계 모델도 만들어 봤다(로지스틱, 상품 단위 10겹 교차검증 AUC 0.77). 이 규칙은 0.75 다.
 *    차이가 작아서, 사용자에게 이유를 그대로 말할 수 있는 쪽을 골랐다.
 */

/** 문턱이나 규칙이 바뀌면 올린다. 성적표가 «언제부터의 규칙인가» 를 여기서 읽는다. */
const RULE_VERSION = 1;
/** 이 규칙이 화면에 나가기 시작한 날(KST). 이 날부터의 판정만 «실제로 한 말» 로 센다. */
const RULE_SINCE = '2026-12-27';

const WINDOW_DAYS = 60;     // 보는 기간
const HORIZON_DAYS = 14;    // «2주 안에» 의 2주
const CHEAPER = 0.97;       // 이 비율 이하면 «더 싸다» (3%)
const MIN_DAYS = 5;         // 이만큼은 봐야 말한다
const MAX_STALE = 7;        // 마지막으로 본 지 이보다 오래되면 말하지 않는다
const JUST_DAYS = 3;        // 이 안에 더 쌌으면 기다린다
const SOON_DAYS = 14;       // 이 안에 더 쌌고 자주 내리는 상품이면 기다린다
const REPEAT_DROPS = 2;
const LOW_UNDER = 0.05;     // 평소(중앙값)보다 이만큼 싸야 «쌀 때»
const OUTLIER = 3;          // 평소의 3배·1/3 은 다른 상품 값으로 보고 뺀다
const JUMP = 2;             // 바로 앞 값의 두 배·절반이면 판정하지 않는다

const DAY_MS = 86400000;

function dayNo(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  // 2026-13-99 같은 값은 다음 해로 굴러간다 — 되짚어 본다.
  return new Date(t).toISOString().slice(0, 10) === m[0] ? t / DAY_MS : NaN;
}

function int(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
}

function median(list) {
  const s = list.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/** [{date,price}] · [{d,p}] 어느 쪽이든 읽어 창 안의 점만 오래된 것부터. */
function windowPoints(series, today) {
  const t = dayNo(today);
  if (!Number.isFinite(t)) return [];
  return (Array.isArray(series) ? series : [])
    .map(x => ({ day: dayNo(x && (x.date || x.d)), date: String((x && (x.date || x.d)) || '').slice(0, 10), price: int(x && (x.price != null ? x.price : x.p)) }))
    .filter(x => Number.isFinite(x.day) && x.price > 0 && x.day <= t && t - x.day < WINDOW_DAYS)
    .sort((a, b) => a.day - b.day);
}

/** 판정에 쓰는 점들 — 카드의 작은 그래프도 이것만 그린다. 평소의 3배·1/3 은 다른 상품 값으로 보고 뺀다. */
function judgedPoints(series, today) {
  const all = windowPoints(series, today);
  const typical = all.length ? median(all.map(x => x.price)) : 0;
  return all.filter(x => x.price < typical * OUTLIER && x.price * OUTLIER > typical);
}

/**
 * @param {Array<{date:string,price:number}>} series 하루 한 점(그날 최저가). 순서는 상관없다
 * @param {number} price 지금 가격
 * @param {string} today KST 'YYYY-MM-DD'
 * @returns {{call:string, reason:string, now:number, days:number, span:number, drops:number, low:number, typical:number,
 *   cheaper:?{price:number,date:string,ago:number}, target:number, stale:number}}
 */
function timingOf(series, price, today) {
  const now = int(price);
  const out = { call: 'unknown', reason: 'thin', now, days: 0, span: 0, drops: 0, low: 0, typical: 0, cheaper: null, target: 0, stale: 0 };
  if (now <= 0) { out.reason = 'no-price'; return out; }

  const t = dayNo(today);
  const all = windowPoints(series, today);
  if (!all.length) return out;
  out.stale = t - all[all.length - 1].day;

  const typicalAll = median(all.map(x => x.price));
  const pts = all.filter(x => x.price < typicalAll * OUTLIER && x.price * OUTLIER > typicalAll);
  out.days = pts.length;
  if (!pts.length) return out;
  out.span = t - pts[0].day;
  out.typical = median(pts.map(x => x.price));
  out.low = Math.min.apply(null, pts.map(x => x.price));

  if (out.stale > MAX_STALE) { out.reason = 'stale'; return out; }
  if (pts.length < MIN_DAYS) return out;
  /*
   * 값이 갑자기 절반·두 배가 됐으면 같은 상품이 맞는지부터 의심한다 (_deal.anomalies 와 같은 기준).
   * 이 관문이 없으면 옵션이 바뀌어 반값이 된 날에 «두 달 중 가장 싸요» 라고 말하게 된다.
   */
  const last = all[all.length - 1].price;
  const prev = last === now && all.length > 1 ? all[all.length - 2].price : last;
  if (now >= out.typical * OUTLIER || now * OUTLIER <= out.typical || now >= prev * JUMP || now * JUMP <= prev) {
    out.reason = 'mismatch';
    return out;
  }

  // 지금 값까지 이어 붙여 «몇 번 내렸나» 를 센다.
  const line = pts.map(x => x.price).concat(now);
  for (let i = 1; i < line.length; i++) if (line[i] <= line[i - 1] * CHEAPER) out.drops++;

  const cheaper = pts.filter(x => x.price <= now * CHEAPER);
  if (cheaper.length) {
    const last = cheaper[cheaper.length - 1];
    out.cheaper = { price: last.price, date: last.date, ago: t - last.day };
    // 목표가 — 더 쌌던 값들 중 «가장 높은» 값. 가장 싼 값을 목표로 잡으면 4번 중 1번만 닿았다(가장 높은 값은 58%).
    out.target = Math.max.apply(null, cheaper.map(x => x.price));
    if (out.cheaper.ago <= JUST_DAYS) { out.call = 'wait'; out.reason = 'just-cheaper'; return out; }
    if (out.cheaper.ago <= SOON_DAYS && out.drops >= REPEAT_DROPS) { out.call = 'wait'; out.reason = 'often-drops'; return out; }
    out.call = 'unsure';
    out.reason = 'was-cheaper';
    return out;
  }

  const lo = Math.min(out.low, now);
  const hi = Math.max.apply(null, line);
  if (hi / lo < 1 / CHEAPER) { out.call = 'flat'; out.reason = 'flat'; return out; }
  if (now <= out.typical * (1 - LOW_UNDER)) { out.call = 'low'; out.reason = 'lowest'; return out; }
  out.call = 'unsure';
  out.reason = 'near-low';
  return out;
}

/* ── 사용자에게 하는 말 ─────────────────────────────────────────────
 * 화면·AI·공유가 같은 문장을 쓴다. 숫자는 전부 위에서 계산한 관측값이다. */

const HEAD = {
  wait: '지금은 기다리세요',
  low: '지금 사도 좋아요',
  flat: '필요하면 지금 사세요',
  unsure: '급하지 않으면 지켜보세요',
  unknown: '아직 판단하기 어려워요'
};

const won = n => int(n).toLocaleString('ko-KR') + '원';

/** 더 쌌던 날 한 문장. */
function cheaperText(c) {
  if (c.ago <= 0) return `오늘 ${won(c.price)}에도 팔았어요.`;
  return `${c.ago === 1 ? '어제는' : c.ago + '일 전에는'} ${won(c.price)}이었어요.`;
}

/** «최근 두 달» 이라고 말해도 되는 만큼 봤을 때만 그렇게 말한다. */
function periodText(span) {
  return span >= WINDOW_DAYS - 7 ? '최근 두 달' : '최근 ' + Math.max(1, span + 1) + '일';
}

/** 왜 그렇게 말하는지 한 문장. */
function why(t) {
  if (!t) return '';
  const c = t.cheaper;
  switch (t.call) {
    case 'wait':
      return cheaperText(c)
        + (t.drops >= REPEAT_DROPS ? ` ${periodText(t.span)} 사이 ${t.drops}번 내렸어요.` : '');
    case 'low':
      return `${periodText(t.span)} 중 가장 싸요. 평소 ${won(t.typical)}이던 상품이에요.`;
    case 'flat':
      return `${periodText(t.span)} 동안 값이 거의 그대로예요. 기다려도 잘 안 내려가요.`;
    case 'unsure':
      return c
        ? cheaperText(c) + ' 다시 내려올지는 확실하지 않아요.'
        // 이 자리의 값은 언제나 평소의 95~103% 다(더 싼 값이 없고, 5% 넘게 싸지도 않다).
        : `${t.now === t.typical ? '평소와 같은 값이에요.' : `평소 ${won(t.typical)}과 비슷한 값이에요.`} 더 싸질지는 확실하지 않아요.`;
    default:
      if (t.reason === 'stale') return `가격을 마지막으로 본 지 ${t.stale}일 됐어요.`;
      if (t.reason === 'mismatch') return '평소 가격과 너무 달라서, 같은 상품이 맞는지 확인이 필요해요.';
      return t.days > 0 ? `가격 기록이 아직 ${t.days}일뿐이에요. ${MIN_DAYS}일은 쌓여야 말할 수 있어요.` : '아직 모은 가격이 없어요.';
  }
}

/** 작은 카드에 들어갈 몇 글자. */
function note(t) {
  const c = t.cheaper;
  if (c) return `${c.ago <= 0 ? '오늘' : c.ago === 1 ? '어제' : c.ago + '일 전'} ${won(c.price)}`;
  if (t.call === 'low') return `평소 ${won(t.typical)}`;
  if (t.call === 'flat') return `${periodText(t.span)} 그대로`;
  if (t.call === 'unsure') return '평소와 비슷한 값';
  if (t.reason === 'stale') return `${t.stale}일 전에 본 가격`;
  if (t.reason === 'mismatch') return '같은 상품인지 확인 필요';
  return t.days > 0 ? `가격 기록 ${t.days}일` : '';
}

/** 화면이 쓰는 모양. 없으면 null. */
function publicTiming(t) {
  if (!t) return null;
  return {
    call: t.call,
    head: HEAD[t.call] || HEAD.unknown,
    why: why(t),
    note: note(t),
    target: t.call === 'wait' || t.call === 'unsure' ? t.target : 0,
    days: t.days
  };
}

module.exports = {
  timingOf, publicTiming, why, note, HEAD, won,
  RULE_VERSION, RULE_SINCE, WINDOW_DAYS, HORIZON_DAYS, CHEAPER, MIN_DAYS, MAX_STALE, judgedPoints,
  JUST_DAYS, SOON_DAYS, REPEAT_DROPS, LOW_UNDER, OUTLIER, JUMP
};
