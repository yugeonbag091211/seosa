'use strict';
/*
 * GET /api/hotdeals        검증된 핫딜 목록
 * GET /api/hotdeals?id=..  핫딜 하나 + 판정 근거 + 다른 판매처
 *
 * ── 지키는 선 ──────────────────────────────────────────────────────
 *
 *   · 목록은 가볍게. 가격 이력 전체를 목록에 싣지 않는다 — 상세에서
 *     기존 /api/history 를 그대로 쓴다(그래프 코드가 이미 그것을 읽는다).
 *   · REJECTED 와 NORMAL 은 노출하지 않는다. 사용자가 볼 이유가 없다.
 *   · 같은 상품은 한 카드다. 군집 대표(is_primary)만 목록에 오른다.
 *   · 상품명·이미지·링크는 판매자 문자열이다. 여기서는 값만 넘기고 escape 는
 *     프론트가 한다(Fmt.esc / Fmt.safeUrl) — 기존 카드와 같은 규칙이다.
 *   · 읽기 전용. 이 엔드포인트는 아무것도 쓰지 않는다.
 *   · **없는 값을 만들지 않는다.** 모르는 신호는 0 이 아니라 null 로 나간다.
 *
 * ── 계약 안정성 (프론트와의 약속) ──────────────────────────────────
 *
 * 기존 필드는 이름도 뜻도 바꾸지 않는다. 새 정보는 전부 «추가» 다.
 * 마이그레이션(2026-09-07-hotdeal-groups.sql) 전에도 죽지 않아야 하므로,
 * 새 컬럼이 없으면 조용히 기본값으로 떨어진다 — 아래 GROUP_COLS 참고.
 */

const supabase = require('./_supabase');
const { safeBuyLink, firstSafeBuyLink } = require('./_affiliate');
const { applyCors, cachePublic, noStore, fail } = require('./_http');
const { guard } = require('./_ratelimit');
const HG = require('./_hotgroup');
const DbError = require('./_dberror');
const TD = require('./_todaydrop');
const { kstToday, kstDayStartUtc } = require('./_price');
const Canonical = require('./_canonicalconsumer');

/** 사용자에게 보여줄 상태. NORMAL·REJECTED 는 목록에 오르지 않는다. */
const VISIBLE = ['VERIFIED_HOT', 'GOOD_DEAL', 'POTENTIAL_DEAL'];
/** 만료된 딜은 보여주지 않는다. */
const VISIBLE_LIFECYCLE = ['NEW', 'ACTIVE', 'COOLING'];

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 60;
/** 같은 계열이 목록에서 연달아 나올 수 있는 최대 개수. */
const MAX_FAMILY_RUN = 2;

/** 2026-09-06 판에도 있던 컬럼. 이것만으로 목록이 성립해야 한다. */
const BASE_COLS = 'id, source, source_external_id, deal_status, hot_score, confidence, identity_confidence, title, image, mall, current_price,'
  + ' source_reference_price, reason_json, product_id, vendor_item_id, affiliate_url, last_checked_at';
/** 2026-09-07 마이그레이션이 추가하는 컬럼. 없으면 BASE_COLS 로 물러난다. */
const GROUP_COLS = ', group_key, is_primary, group_size, group_lowest_price, group_lowest_mall,'
  + ' group_offers, signal_json, price_drop_percent, confidence_rank';

/**
 * 정렬.
 *
 * ── 왜 hot_score 하나로는 부족한가 ─────────────────────────────────
 *
 * 점수는 confidence 천장에 눌려 뭉친다(SCORE_CEILING: LOW 는 69 가 끝이다).
 * 그래서 동점이 흔하고, 동점에서 순서를 정하지 않으면 «근거가 얇은 쪽» 이
 * 위로 올 수 있다. 그리고 정렬이 결정론이 아니면 새로고침마다 목록이
 * 흔들려서 사용자가 방금 본 카드를 다시 찾지 못한다.
 *
 *   1) hot_score        얼마나 싼가
 *   2) confidence_rank  근거가 얼마나 두꺼운가
 *   3) last_checked_at  얼마나 최근에 확인했는가
 *   4) price_drop_percent 실제 하락폭
 *   5) id               마지막 동점 해소 — 이것이 결정론을 보장한다
 */
const TIE_BREAK = [
  ['confidence_rank', false],
  ['last_checked_at', false],
  ['price_drop_percent', false]
];

/*
 * ★ 기본 정렬이 «어제 대비 하락률» 이다 (2026-09-20 감사).
 *
 *   예전 기본값은 hot_score 였다. 그 점수는 100점 중 83점이 30·90일 중앙값
 *   비교에서 나오는데(api/_hotdeal.js hotScore), 중앙값은 하루 사이에 거의
 *   움직이지 않는다. 그래서 순위도 거의 움직이지 않았고, 사용자에게는
 *   «어제와 오늘 핫딜 창이 같다» 로 보였다.
 *
 *   수집기가 이제 price_drop_percent 에 «어제 대비 오늘» 값을 싣는다
 *   (api/_dailydrop.js). 정렬 1순위를 그 값으로 바꾸면, 카드에 찍히는 숫자와
 *   순서를 정하는 값이 같아져서 «왜 이 순서인가» 를 설명할 수 있다.
 *
 *   ?sort=score 로 예전 정렬을 그대로 쓸 수 있다 — 지우지 않는다.
 *
 *   하락 «액» 은 DB 정렬 키에 넣지 않는다. 그 값은 signal_json(jsonb) 안이라
 *   인덱스를 탈 수 없고, 정렬 키로 쓰면 커서 페이지네이션이 흔들린다.
 *   대신 같은 하락률 구간 안에서만 응답 페이지 안에서 다시 정렬한다
 *   (아래 byDailyDrop 참고) — 페이지 경계를 넘지 않으므로 항목이 사라지지 않는다.
 */
const DROP_TIE = [
  ['confidence_rank', false],
  ['last_checked_at', false],
  ['hot_score', false]
];

/*
 * baseCol — 2026-09-07 마이그레이션 «전» 환경에서 대신 쓸 정렬 컬럼.
 *
 * ★ 이게 없으면 기본 정렬이 목록을 통째로 죽인다. price_drop_percent 는
 *   GROUP_COLS 라 마이그레이션 전에는 없는 컬럼인데, 폴백 경로(run(false))가
 *   select 만 BASE_COLS 로 바꾸고 order 는 그대로 두고 있었다. 그래서 «컬럼이
 *   없어서» 시작된 폴백이 «없는 컬럼으로 정렬하다» 다시 실패했다.
 *   (예전에는 기본값이 hot_score 라 드러나지 않았고, ?sort=drop 에서만 났다)
 */
const SORTS = {
  daily: { col: 'price_drop_percent', baseCol: 'hot_score', asc: false, tie: DROP_TIE },
  score: { col: 'hot_score', baseCol: 'hot_score', asc: false, tie: TIE_BREAK },
  recent: { col: 'last_checked_at', baseCol: 'last_checked_at', asc: false, tie: [['hot_score', false], ['confidence_rank', false]] },
  price: { col: 'current_price', baseCol: 'current_price', asc: true, tie: [['hot_score', false], ['confidence_rank', false]] },
  drop: { col: 'price_drop_percent', baseCol: 'hot_score', asc: false, tie: DROP_TIE }
};

const DEFAULT_SORT = 'daily';

/** signal_json 의 하락액. 없으면 0 — 없는 값을 지어내지 않는다. */
function dropAmountOf(r) {
  const s = obj(r && r.signal_json);
  const v = Number(s.dailyDropAmount != null ? s.dailyDropAmount : s.priceDropAmount);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * 같은 하락률 안에서 하락액이 큰 쪽을 위로. DB 정렬을 «덮지» 않고 «다듬는다».
 *
 * 순서는 1) 하락률 2) 하락액 3) 신선도 이고, 1과 3은 DB 가 이미 정렬해 왔다
 * (SORTS.daily + DROP_TIE). 여기서 하는 일은 2번뿐이다.
 *
 * ★ 하락률·하락액이 모두 같으면 0 을 돌려준다. Array#sort 는 안정 정렬이라
 *   그때 «들어온 순서» 가 그대로 남는다 — 즉 DB 가 정한 tie-breaker
 *   (confidence_rank → last_checked_at → id)가 살아 있다. 여기서 id 순으로
 *   다시 세우면 근거가 얇은 쪽이 위로 올라온다.
 */
function byDailyDrop(rows) {
  return rows.slice().sort((a, b) => {
    const pa = Number(a.price_drop_percent) || 0, pb = Number(b.price_drop_percent) || 0;
    if (pb !== pa) return pb - pa;
    return dropAmountOf(b) - dropAmountOf(a);
  });
}

function intParam(v, fallback, min, max) {
  const n = parseInt(String(v == null ? '' : v), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * ?id= 는 «양의 정수 그대로» 여야 한다.
 *
 * 예전에는 intParam(q.id, 0, 1, MAX) 였다. 그래서 ?id=0 과 ?id=-5 가 1 로
 * 접혀 «1번 핫딜» 이 조용히 돌아왔다. 사용자가 요청하지 않은 딜을 요청한
 * 것처럼 보여 주는 것이라, 잘못된 입력은 잘못됐다고 답한다.
 */
function dealId(v) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d+$/.test(s)) return 0;
  const n = parseInt(s, 10);
  return (Number.isSafeInteger(n) && n > 0) ? n : 0;
}

function isMissingColumn(msg) {
  return DbError.isMissingColumn(String(msg || ''));
}

/** jsonb 는 null 로 올 수 있다. 배열이 아니면 빈 배열로 본다. */
function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }

/**
 * 다른 판매처 목록.
 *
 * ★ 자기 자신은 뺀다 — "다른 곳 2군데"라고 하면서 자기를 세면 안 된다.
 *   상세는 select('*') 라 자기 키를 직접 만들 수 있고, 목록은 is_primary
 *   행만 오므로 group_key 가 곧 자기 키다. 그래도 키가 비어 있는 옛 행이
 *   있을 수 있으니 구매 링크로도 한 번 더 거른다.
 * ★ 값이 없는 오퍼도 뺀다 — 가격을 모르면 비교의 뜻이 없다.
 */
function otherOffers(row) {
  const ownKey = (row.source && row.source_external_id != null)
    ? `${row.source}|${row.source_external_id}|${row.mall || ''}`
    : (row.is_primary !== false ? String(row.group_key || '') : '');
  const mine = String(row.affiliate_url || '');
  const isSelf = o => (ownKey && String(o.key || '') === ownKey)
    || (mine && String(o.url || '') === mine);

  return arr(row.group_offers)
    .filter(o => o && Number(o.price) > 0 && !isSelf(o))
    .map(o => ({
      mall: String(o.mall || ''),
      price: Number(o.price) || 0,
      url: safeBuyLink(o.url, o),
      status: String(o.status || ''),
      productId: String(o.productId || '')
    }));
}

/** 목록용 최소 형태. 근거는 한 줄만 — 나머지는 상세에서 준다. */
function toListItem(r) {
  const reasons = arr(r.reason_json);
  // 구매 링크는 공통 관문(_affiliate)을 지난 값만 — 옵션(vendor_item_id)까지 맞아야 한다.
  const aff = safeBuyLink(r.affiliate_url, r);
  const s = obj(r.signal_json);
  const others = otherOffers(r);
  const groupSize = Number(r.group_size) > 0 ? Number(r.group_size) : 1;

  return {
    id: r.id,
    status: r.deal_status,
    // 점수는 근거가 충분할 때만 내보낸다. LOW confidence 에서 숫자를 보여주면
    // 사용자는 그 숫자를 믿는다 — 우리가 아직 못 믿는 값을.
    score: (r.confidence === 'HIGH' || r.confidence === 'MEDIUM') ? r.hot_score : null,
    title: r.title,
    image: r.image,
    mall: r.mall,
    price: r.current_price,
    // 쇼핑몰 표시 정가. 참고용이며 우리 판정 근거가 아니다.
    listPrice: r.source_reference_price || 0,
    reason: reasons.length ? String(reasons[0].text || '') : '',
    productId: r.product_id || '',
    vendorItemId: r.vendor_item_id || '',
    url: aff,
    checkedAt: r.last_checked_at,
    source: r.source || 'internal-history',
    sourceUrl: r.source && r.source !== 'internal-history' ? aff : '',
    productUrl: aff,
    dealScore: (r.confidence === 'HIGH' || r.confidence === 'MEDIUM') ? r.hot_score : null,
    matchConfidence: r.identity_confidence === 'EXACT' ? 1
      : r.identity_confidence === 'STRONG' ? 0.85 : null,
    verificationStatus: r.deal_status,

    /* ── 아래부터 2026-09-07 추가. 전부 additive 다. ── */

    /*
     * 왜 핫딜인지 화면이 스스로 설명할 수 있는 값들.
     * 모르는 값은 null 이다 — 0 과 구분해서 다뤄야 한다.
     */
    signals: {
      priceDropPercent: s.priceDropPercent == null ? null : Number(s.priceDropPercent),
      priceDropAmount: s.priceDropAmount == null ? null : Number(s.priceDropAmount),
      referencePrice: s.referencePrice == null ? null : Number(s.referencePrice),
      referenceKind: s.referenceKind || null,
      previousPrice: s.previousPrice == null ? null : Number(s.previousPrice),
      nearHistoricalLow: !!s.nearHistoricalLow,
      observedLow: s.observedLow == null ? null : Number(s.observedLow),
      historyCount: Number(s.historyCount) || 0,
      historyDays: Number(s.historyDays) || 0,
      freshness: s.freshness || null,
      staleDays: Number(s.staleDays) || 0,
      currentObserved: !!s.currentObserved
    },

    /*
     * 같은 상품의 다른 판매처. 군집이 혼자면 offerCount 1 · others [] 다.
     * lowestMall 은 «우리가 값을 믿는 오퍼 중» 가장 싼 곳이다.
     */
    offerCount: groupSize,
    otherOfferCount: others.length,
    lowestPrice: Number(r.group_lowest_price) > 0 ? Number(r.group_lowest_price) : (r.current_price || 0),
    lowestMall: r.group_lowest_mall || r.mall || '',
    isLowest: !(Number(r.group_lowest_price) > 0) || Number(r.group_lowest_price) >= Number(r.current_price)
  };
}

const EXTERNAL_VISIBLE = ['STRONG_DEAL', 'GOOD_DEAL', 'INTEREST'];
const EXTERNAL_COLS = 'id, source, source_post_id, source_url, title, price, original_price, mall,'
  + ' product_url, image_url, posted_at, matched_product_id, match_confidence, deal_score,'
  + ' verification_status, price_vs_30d_avg, price_vs_90d_low, average_30d, low_90d,'
  + ' previous_price, history_observation_count, history_last_observed_at, source_count, sources,'
  + ' metadata, verification_reasons, last_verified_at, is_exposed, is_primary';
/** 검증된 외부 딜은 최대 72시간, 커뮤니티 발견 피드는 기본 24시간만 노출한다. */
const EXTERNAL_MAX_AGE_HOURS = 72;
const EXTERNAL_COMMUNITY_MAX_AGE_HOURS = 24;

/*
 * 외부 커뮤니티 피드는 사용자가 다시 켜기로 확정했다 (2026-09-20).
 * 명시적으로 0을 넣으면 즉시 끌 수 있게 kill switch는 남긴다.
 */
function externalPublicEnabled() { return process.env.EXTERNAL_HOTDEAL_PUBLIC !== '0'; }

function externalStatus(status) {
  return status === 'STRONG_DEAL' ? 'VERIFIED_HOT'
    : status === 'GOOD_DEAL' ? 'GOOD_DEAL' : 'POTENTIAL_DEAL';
}

function externalReason(row) {
  const pct = Number(row.price_vs_30d_avg);
  if (Number.isFinite(pct) && pct > 0) return `최근 30일 평균보다 ${pct}% 저렴`;
  const delta = Number(row.price_vs_90d_low);
  if (Number.isFinite(delta) && delta <= 2) return '최근 90일 최저가에 가까운 가격';
  return 'SEOSA 가격 이력으로 검증한 외부 핫딜';
}

function toExternalListItem(r) {
  const meta = obj(r.metadata);
  // 제휴 링크도 공통 관문을 지난다. 막히면 «원문 보기» 만 남는다(monetized=false).
  const affiliateUrl = safeBuyLink(meta.affiliateUrl);
  return {
    verified: true,
    communityOnly: false,
    monetized: !!affiliateUrl,
    affiliateUrl,
    affiliateMall: String(meta.affiliateMall || ''),
    affiliatePrice: meta.affiliatePrice == null ? null : Number(meta.affiliatePrice),
    id: `external:${r.id}`,
    status: externalStatus(r.verification_status),
    score: Number(r.deal_score),
    title: r.title,
    image: r.image_url || '',
    imageReference: meta.imageReference === true,
    mall: r.mall || '',
    price: Number(r.price) || 0,
    listPrice: Number(r.original_price) || 0,
    reason: externalReason(r),
    productId: r.matched_product_id || '',
    url: affiliateUrl || r.source_url || '',
    checkedAt: r.last_verified_at,
    source: r.source,
    sourceUrl: r.source_url || '',
    productUrl: affiliateUrl,
    dealScore: Number(r.deal_score),
    matchConfidence: Number(r.match_confidence),
    verificationStatus: r.verification_status,
    // Internal verdict codes for API/debug consumers. The home card does not render them.
    verificationReasons: arr(r.verification_reasons),
    postedAt: r.posted_at,
    priceVs30dAvg: r.price_vs_30d_avg == null ? null : Number(r.price_vs_30d_avg),
    priceVs90dLow: r.price_vs_90d_low == null ? null : Number(r.price_vs_90d_low),
    sourceCount: Math.max(1, Number(r.source_count) || 1),
    sources: arr(r.sources),
    badges: ['커뮤니티 발견', 'SEOSA 검증'],
    signals: {
      priceDropPercent: r.price_vs_30d_avg == null ? null : Number(r.price_vs_30d_avg),
      priceDropAmount: r.average_30d ? Math.max(0, Number(r.average_30d) - Number(r.price)) : null,
      referencePrice: r.average_30d == null ? null : Number(r.average_30d),
      referenceKind: r.average_30d == null ? null : 'average30',
      previousPrice: r.previous_price == null ? null : Number(r.previous_price),
      nearHistoricalLow: r.price_vs_90d_low != null && Number(r.price_vs_90d_low) <= 2,
      observedLow: r.low_90d == null ? null : Number(r.low_90d),
      historyCount: Number(r.history_observation_count) || 0,
      historyDays: 0,
      freshness: null,
      staleDays: 0,
      currentObserved: false
    },
    offerCount: Math.max(1, Number(r.source_count) || 1),
    otherOfferCount: Math.max(0, (Number(r.source_count) || 1) - 1),
    lowestPrice: Number(r.price) || 0,
    lowestMall: r.mall || '',
    isLowest: true,
    matchReason: meta.matchReason || ''
  };
}

/**
 * SEOSA 가격 이력과 매칭되지 않은 커뮤니티 글.
 *
 * 이 항목은 «핫딜 검증 완료»라고 부르지 않는다. 원문 제목·가격·출처만 보여주고
 * 명시적으로 verificationStatus=UNMATCHED / communityOnly=true 를 내려 프론트가
 * «커뮤니티 발견 · 가격 검증 전»이라고 표시하게 한다.
 */
function toCommunityListItem(r) {
  const meta = obj(r.metadata);
  // 제휴 링크도 공통 관문을 지난다. 막히면 «원문 보기» 만 남는다(monetized=false).
  const affiliateUrl = safeBuyLink(meta.affiliateUrl);
  return {
    id: `community:${r.id}`,
    monetized: !!affiliateUrl,
    affiliateUrl,
    affiliateMall: String(meta.affiliateMall || ''),
    affiliatePrice: meta.affiliatePrice == null ? null : Number(meta.affiliatePrice),
    status: 'COMMUNITY',
    score: null,
    title: r.title,
    image: r.image_url || '',
    imageReference: meta.imageReference === true,
    mall: r.mall || '',
    price: Number(r.price) || 0,
    listPrice: Number(r.original_price) || 0,
    reason: '커뮤니티에서 발견한 핫딜 · SEOSA 가격 검증 전',
    productId: '',
    vendorItemId: '',
    url: affiliateUrl || r.source_url || '',
    checkedAt: r.last_verified_at || r.posted_at,
    source: r.source,
    sourceUrl: r.source_url || '',
    productUrl: affiliateUrl,
    dealScore: null,
    matchConfidence: Number(r.match_confidence) || 0,
    verificationStatus: r.verification_status || 'UNMATCHED',
    verified: false,
    communityOnly: true,
    verificationReasons: arr(r.verification_reasons),
    postedAt: r.posted_at,
    priceVs30dAvg: null,
    priceVs90dLow: null,
    sourceCount: Math.max(1, Number(r.source_count) || 1),
    sources: arr(r.sources),
    badges: ['커뮤니티 발견', '가격 검증 전'],
    signals: {
      priceDropPercent: null,
      priceDropAmount: null,
      referencePrice: null,
      referenceKind: null,
      previousPrice: null,
      nearHistoricalLow: false,
      observedLow: null,
      historyCount: 0,
      historyDays: 0,
      freshness: null,
      staleDays: 0,
      currentObserved: false
    },
    offerCount: Math.max(1, Number(r.source_count) || 1),
    otherOfferCount: 0,
    lowestPrice: Number(r.price) || 0,
    lowestMall: r.mall || '',
    isLowest: true,
    matchReason: meta.matchReason || '',
    affiliateMatchReason: String(meta.affiliateMatchReason || ''),
    affiliateConfidence: Number(meta.affiliateConfidence) || 0
  };
}

/*
 * ★ 표가 «없을» 때만 참이다 — 전수 감사(PR #32)와 같은 규칙 (api/_dberror.js).
 *   "schema cache" 낱말만 보면 DB 일시 장애(PGRST002)도 마이그레이션 전으로 읽혀
 *   외부 view 가 장애를 200 pending 으로 숨긴다.
 */
function isMissingExternalTable(message) {
  return DbError.isMissingTable(String(message || ''));
}

async function loadExternal(queryParams, minScore, limit) {
  if (!externalPublicEnabled()) return { items: [], pending: false, enabled: false };

  /*
   * 두 층을 한 응답에 담는다.
   *   1) is_exposed + 검증 상태 통과 → 기존 «SEOSA 검증» 카드
   *   2) 아직 매칭되지 않은 최신 커뮤니티 글 → «가격 검증 전» 카드
   *
   * 2번을 1번처럼 보이게 하지 않는 것이 핵심이다. SUSPICIOUS_PRICE 는 원문 가격
   * 파싱/옵션 문제 가능성이 있으므로 커뮤니티 피드에서도 제외한다.
   */
  const maxAgeHours = Math.max(1, Math.min(168,
    Number(process.env.EXTERNAL_HOTDEAL_MAX_AGE_HOURS) || EXTERNAL_MAX_AGE_HOURS));
  const communityAgeHours = Math.max(1, Math.min(72,
    Number(process.env.EXTERNAL_HOTDEAL_COMMUNITY_MAX_AGE_HOURS) || EXTERNAL_COMMUNITY_MAX_AGE_HOURS));
  const sinceHours = Math.max(maxAgeHours, communityAgeHours);

  let query = supabase.from('external_hotdeals')
    .select(EXTERNAL_COLS)
    .eq('is_primary', true)
    .gte('posted_at', new Date(Date.now() - sinceHours * 3600000).toISOString())
    .order('posted_at', { ascending: false })
    .limit(Math.min(MAX_LIMIT * 4, Math.max(limit * 4, limit)));
  if (queryParams.source) query = query.eq('source', String(queryParams.source).slice(0, 60));
  if (queryParams.mall) query = query.eq('mall', String(queryParams.mall).slice(0, 40));

  const { data, error } = await query;
  if (error && (isMissingExternalTable(error.message) || isMissingColumn(error.message))) {
    return { items: [], pending: true, enabled: true };
  }
  if (error) throw new Error(error.message);

  const now = Date.now();
  const verifiedSince = now - maxAgeHours * 3600000;
  const communitySince = now - communityAgeHours * 3600000;
  const items = [];

  for (const row of data || []) {
    const posted = Date.parse(row.posted_at || '');
    if (!Number.isFinite(posted) || Number(row.price) <= 0 || !row.source_url) continue;

    const verificationEligible = row.is_exposed === true
      && EXTERNAL_VISIBLE.indexOf(row.verification_status) > -1
      && posted >= verifiedSince;
    const verified = verificationEligible
      && Number(row.deal_score) >= Math.max(60, minScore);

    if (verified) items.push(toExternalListItem(row));
    else if (!verificationEligible && posted >= communitySince
      && row.verification_status !== 'SUSPICIOUS_PRICE') {
      items.push(toCommunityListItem(row));
    }

    if (items.length >= limit) break;
  }

  return { items, pending: false, enabled: true };
}

/**
 * 목록 한 페이지 안에서 «같은 계열» 이 연달아 붙지 않게 자리를 바꾼다.
 *
 * ★ 항목을 버리지 않는다. 페이지에서 빼면 커서가 어긋나 다음 페이지에서
 *   그 항목이 통째로 사라진다. 순서만 바꾸면 그럴 일이 없다.
 * ★ 계열은 «같은 상품» 이 아니다. 같은 브랜드·모델의 변형(색상·용량)이
 *   나란히 다섯 개 뜨는 것을 막을 뿐, 합치지는 않는다 — 합치는 일은
 *   수집기에서 훨씬 엄격한 규칙으로만 한다.
 */
function spread(rows) {
  const fam = new Map();
  rows.forEach(r => fam.set(r.id, HG.familyKeyOf(r.title)));
  return HG.diversify(rows, r => fam.get(r.id), MAX_FAMILY_RUN);
}

/** 같은 군집이 두 장 새어 들어오는 것을 마지막으로 막는다. */
function dropDuplicateGroups(rows) {
  const seen = new Set();
  return rows.filter(r => {
    const k = String(r.group_key || '');
    if (!k) return true;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/* ════════════════════════════════════════════════════════════════════
 *  view=today-drop — 홈 «핫딜» 의 기본 목록
 *
 *  판정 규칙은 전부 api/_todaydrop.js 에 있다. 여기서 하는 일은 원장을
 *  «필요한 만큼만» 읽어서 그 함수에 넘기고, 화면이 쓸 모양으로 옮기는 것뿐이다.
 *
 *  ★ 기존 목록(/api/hotdeals 기본 경로)과 외부 레이더(view=external)는
 *    한 줄도 건드리지 않는다. 이 갈래는 완전히 별도의 분기다.
 * ══════════════════════════════════════════════════════════════════ */

/** 원장에서 읽는 컬럼. 필요한 것만 읽는다 — 2,000행이 넘게 오는 질의다. */
const LEDGER_COLS = 'product_id, mall, title, price, link, recorded_at, recorded_date, vendor_item_id, item_id';
/*
 * ★ 판정용 원장 스캔은 이 열만 읽는다 (2026-11-14 Neon 전송량 감사).
 *
 *   운영 실측(11-14): 홈 핫딜 한 번에 오늘치 8,374행(JSON 3.5MB) + 직전 관측 RPC 7,753행
 *   (SETOF price_history 전 열, 3.5MB). 운영은 canonical 읽기 때문에 이 응답이 no-store 라
 *   방문마다 이만큼을 Neon 에서 내려받았다. 그중 title(행당 ≈90B)·link(쿠팡 ≈230B)·
 *   recorded_date·source 는 판정에 쓰이지 않는다:
 *     · 판정(_todaydrop) 은 product_id · mall · price · recorded_at · 옵션 열만 본다.
 *     · link 는 옵션 열이 둘 다 빈 행에서만 옵션 키의 마지막 수단이다 — 최근 9일 72,000행 중
 *       0행이었다. 그런 행이 있으면 그 행만 id 로 link 를 다시 읽는다(attachOptionLinks).
 *     · 카드의 title · historyLink 는 화면에 실릴 카드(≤limit)만 id 로 읽는다(attachCardText).
 *   결과(카드·순서·판정)는 예전과 같아야 한다 — test-today-drop 이 같은 원장으로 고정한다.
 */
const LEDGER_SCAN_COLS = 'id, product_id, mall, price, recorded_at, vendor_item_id, item_id';
/** 옵션 열이 둘 다 비어 있으면 옵션 키가 link 에서 나온다 (_todaydrop.optionIdOf). */
function needsLinkForOption(row) {
  const v = String((row && row.vendor_item_id) == null ? '' : row.vendor_item_id).trim();
  const i = String((row && row.item_id) == null ? '' : row.item_id).trim();
  return !(v && v !== '__LEGACY__') && !i;
}
/**
 * id 로 원장 행의 몇 열만 다시 읽는다 (≤ PRODUCT_LOOKUP_CHUNK 개씩). id → 행 배열.
 * 받은 행은 product_id·mall 이 같은지 호출부가 한 번 더 본다(sameLedgerRow) — id 가 PK 라
 * 운영에서는 늘 같지만, 다른 행의 값을 카드에 붙이는 일은 어떤 경우에도 없어야 한다.
 */
async function ledgerColumnsById(ids, cols, signal) {
  const out = new Map();
  const list = Array.from(new Set((ids || []).filter(id => id != null && id !== ''))).map(String);
  for (let i = 0; i < list.length; i += PRODUCT_LOOKUP_CHUNK) {
    const { data, error } = await supabase.from('price_history').select(cols)
      .in('id', list.slice(i, i + PRODUCT_LOOKUP_CHUNK))
      .abortSignal(signal || new AbortController().signal);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      const key = String(row.id);
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(row);
    }
  }
  return out;
}
function sameLedgerRow(found, want) {
  return !!found && String(found.product_id || '') === String(want.product_id || '')
    && String(found.mall || '') === String(want.mall || '');
}
/** 옵션 열이 빈 행에만 link 를 붙인다. 보통 0행이라 질의도 0회다. */
async function attachOptionLinks(rows, signal) {
  const need = (rows || []).filter(r => r && r.link == null && needsLinkForOption(r));
  if (!need.length) return 0;
  const found = await ledgerColumnsById(need.map(r => r.id), 'id, product_id, mall, link', signal);
  need.forEach(r => {
    const f = (found.get(String(r.id)) || []).find(x => sameLedgerRow(x, r));
    if (f) r.link = f.link;
  });
  return need.length;
}
/**
 * 화면에 실릴 카드의 원장 title · link (historyLink) 를 채운다 — buildDrops 가 todayPoint 에서
 * 꺼내던 값과 같다. 카드 수만큼만 읽는다.
 */
async function attachCardText(cards, todayRows, signal) {
  const want = new Map();   // todayPoint id → [{ card, point }]
  const byKeyAt = new Map();
  for (const row of todayRows || []) byKeyAt.set(TD.seriesKeyOf(row) + '@' + String(row.recorded_at || ''), row);
  for (const card of cards || []) {
    if (card.title && card.historyLink) continue;
    const point = byKeyAt.get(card.key + '@' + String(card.recordedAt || ''));
    if (!point || point.id == null) continue;
    const list = want.get(String(point.id)) || [];
    list.push({ card, point }); want.set(String(point.id), list);
  }
  if (!want.size) return 0;
  const found = await ledgerColumnsById([...want.keys()], 'id, product_id, mall, title, link', signal);
  for (const [id, list] of want) {
    list.forEach(({ card, point }) => {
      const row = (found.get(id) || []).find(x => sameLedgerRow(x, point));
      if (!row) return;
      if (!card.title) card.title = String(row.title || '');
      if (!card.historyLink) card.historyLink = String(row.link || '');
    });
  }
  return want.size;
}
/** PostgREST 한 장의 최대 행 수. 서버가 정한 값이라 더 크게 요청해도 1,000행만 온다(실측). */
const LEDGER_PAGE = 1000;
/**
 * 오늘치를 몇 장까지 읽을지. 2026-09-21 실측 2,135행 = 3장.
 * 한 번에 이만큼을 «동시에» 던지고, 마지막 장이 꽉 차 있으면 한 묶음 더 간다.
 */
const TODAY_MAX_PAGES = Number(process.env.HOME_DROP_TODAY_PAGES) || 4;
/** 직전 관측을 며칠 전까지 거슬러 볼지. fetchPriorRows 주석의 실측 참고. */
const PRIOR_LOOKBACK_DAYS = Number(process.env.HOME_DROP_PRIOR_DAYS) || 8;
/** 오늘치가 예상보다 많을 때 추가로 더 갈 수 있는 묶음 수. 무한정 커지지 않게 한다. */
const TODAY_MAX_ROUNDS = 3;
/** products 를 한 번에 물어볼 최대 상품 수. URL 길이 상한을 넘기지 않기 위한 값. */
const PRODUCT_LOOKUP_CHUNK = 60;

/*
 * ── 시간 상한 (2026-10-04 독립 리뷰 측정) ──────────────────────────────
 *
 * 첫 구현은 직전 관측 조회에만 4.5초 예산을 걸었다. 오늘치가 6초 걸리면
 * 합계 10.5초로 Vercel 10초 한도를 넘었고, 예산이 지나도 이미 떠난 요청은
 * 취소되지 않았으며, 동시 요청이 25개까지 올라갔다.
 *
 * 그래서 «요청 하나» 의 전체 시간을 먼저 정하고 단계마다 몫을 나눈다.
 *   DROP_TOTAL_BUDGET_MS  한 요청 전체. 이 시각에 남은 질의는 전부 취소한다.
 *   TODAY_BUDGET_MS       오늘치 원장 읽기 몫. 넘기면 그때까지 읽은 장만 쓴다.
 *   DROP_RESERVE_MS       상품(이미지·링크) 조회와 응답 몫으로 남겨 둔다.
 * 시간이 모자라 못 읽은 계열은 «직전 관측 없음» 으로 빠진다 — 하락을 지어내지
 * 않는다(fail-closed). 그런 응답은 캐시를 짧게 둔다(handler).
 */
const DROP_TOTAL_BUDGET_MS = Number(process.env.HOME_DROP_BUDGET_MS) || 7000;
const TODAY_BUDGET_MS = 3000;
const DROP_RESERVE_MS = 1200;
/** 직전 관측 조회 동시 요청 수. RPC 는 한 번에 500 id 를 받으므로 더 적게. */
const PRIOR_CONCURRENCY = 6;
const PRIOR_RPC_CONCURRENCY = 3;
/** supabase/2026-10-04-price-history-prior-obs.sql — 계열당 한 행. 없으면 조각 조회로 폴백. */
const PRIOR_RPC = 'price_history_prior_obs';
const PRIOR_RPC_CHUNK = 500;
/**
 * 폴백 조각 하나의 크기. product_id 를 URL 에 싣기 때문에 글자 수(약 4KB)로 자르고,
 * 짧은 쿠팡 id 도 한 조각 PRIOR_MAX_IDS 개까지만 — 행이 1,000행 상한을 넘지 않게
 * (8일 창 실측 id 당 약 2.5행).
 */
const PRIOR_URL_BUDGET = 3800;
const PRIOR_MAX_IDS = 200;
/** RPC 함수가 없다고 확인되면 이 인스턴스에서는 다시 부르지 않는다. */
let priorRpcMissing = false;

/**
 * 작업을 동시 N 개로 돌리되 deadline 에 멈춘다. 그 순간 떠 있는 요청은 AbortSignal
 * 로 취소한다 — 예산이 지난 뒤에 도착한 결과는 쓰지 않는다.
 *
 * @param {Array<function(AbortSignal):Promise>} tasks
 * @returns {{results:Array, done:number, errors:number, aborted:number, skipped:number,
 *            timedOut:boolean, peak:number, firstError:string}}
 */
async function runBounded(tasks, concurrency, deadlineMs) {
  const ctrl = new AbortController();
  const out = { results: [], done: 0, errors: 0, aborted: 0, skipped: 0, timedOut: false, peak: 0, firstError: '' };
  let next = 0, inflight = 0, closed = false;
  async function worker() {
    while (!closed && next < tasks.length) {
      const task = tasks[next++];
      inflight++;
      if (inflight > out.peak) out.peak = inflight;
      try {
        const r = await task(ctrl.signal);
        if (!closed) { out.done++; out.results.push(r); }
      } catch (e) {
        if (!closed) { out.errors++; if (!out.firstError) out.firstError = String((e && e.message) || e); }
      } finally {
        inflight--;
      }
    }
  }
  let timer = null;
  const wait = Math.max(0, deadlineMs - Date.now());
  const budget = new Promise(resolve => { timer = setTimeout(() => { out.timedOut = true; resolve(); }, wait); });
  await Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker)), budget]);
  clearTimeout(timer);
  // 지금 떠 있는 요청은 취소한다 — 그 결과는 늦게 와도 쓰지 않는다(closed).
  out.aborted = inflight;
  closed = true;
  ctrl.abort();
  out.skipped = tasks.length - next;
  return out;
}

async function fetchLedgerPage(builder) {
  const { data, error } = await builder;
  if (error) throw new Error(error.message);
  return data || [];
}

/*
 * ── 왜 페이지를 «동시에» 던지는가 (2026-09-21 실측) ──────────────────
 *
 * PostgREST 는 한 번에 1,000행까지만 준다(더 크게 요청해도 1,000행이다).
 * 그래서 원장 한 뭉치를 읽으려면 여러 장이 필요한데, 처음에는 한 장씩
 * 순서대로 읽었다. 그 결과가 이렇다.
 *
 *   오늘 3장 + 직전 6장 + 핫딜 1 + 상품 1 = 11회 왕복   →  12,695 ms
 *
 * Vercel 함수 한도(10초) 를 넘는다. 장끼리는 서로의 결과를 필요로 하지
 * 않으므로 순서대로 기다릴 이유가 없다 — 한 묶음씩 동시에 던진다.
 *
 * 조기 종료(«다 찾았으면 멈춘다»)는 포기한다. 그 최적화는 «앞 장의 결과를
 * 봐야» 하므로 직렬 왕복을 되살리기 때문이다. 상한 안에서 전부 던지고
 * 남는 행은 버리는 쪽이 빠르고 동작이 예측 가능하다.
 */

/**
 * KST 오늘의 원장 행.
 *
 * ★ recorded_date 라벨이 아니라 recorded_at 으로 자른다. 라벨은 운영 DB 가
 *   UTC 로 잘라 덮어써서, KST 01시 수집분이 통째로 «어제» 라벨을 단다
 *   (api/_price.js kstToday 주석의 실측). 경계값은 kstDayStartUtc 가 만든다.
 */
async function fetchTodayRows(dayStartIso, deadlineMs) {
  const rows = [];
  let pages = 0, partial = false;
  const deadline = deadlineMs || (Date.now() + TODAY_BUDGET_MS);

  for (let round = 0; round < TODAY_MAX_ROUNDS; round++) {
    const base = round * TODAY_MAX_PAGES;
    const r = await runBounded(Array.from({ length: TODAY_MAX_PAGES }, (_, i) => async signal => {
      const from = (base + i) * LEDGER_PAGE;
      const data = await fetchLedgerPage(
        supabase.from('price_history').select(LEDGER_SCAN_COLS)
          .gte('recorded_at', dayStartIso)
          .order('recorded_at', { ascending: true })
          .range(from, from + LEDGER_PAGE - 1)
          .abortSignal(signal)
      );
      return { i, data };
    }), TODAY_MAX_PAGES, deadline);
    // 오늘치 원장을 못 읽는 것은 장애다 — 예전처럼 오류로 올린다(시간 초과는 아니다).
    if (r.errors) throw new Error(r.firstError);
    r.results.forEach(x => { if (x.data.length) pages++; rows.push(...x.data); });
    if (r.timedOut || r.aborted || r.skipped) { partial = true; break; }
    // 마지막 장이 꽉 차 있지 않으면 더 읽을 것이 없다.
    const last = r.results.find(x => x.i === TODAY_MAX_PAGES - 1);
    if (!last || last.data.length < LEDGER_PAGE) break;
  }

  return { rows, pages, partial };
}

/**
 * 오늘 관측된 계열들의 «직전 관측» 후보 행.
 *
 * ── 왜 상품 id 로 직접 찾는가 (2026-10-04 운영 실측) ──────────────────
 *
 * 예전에는 오늘 경계보다 앞선 원장을 최신순으로 3,000행만 훑었다. 하루
 * 관측이 2천 건이고 같은 상품을 매일 다시 보던 2026-09-21 에는 그 3,000행이
 * 오늘 계열의 92.7% 를 덮었다. 카탈로그가 7만 개가 되고 수집기가 순환하자
 * 직전 관측은 대부분 며칠 전이 됐다 — 오늘 4,136 계열 중 57개(1.4%)만
 * 찾았고 홈 핫딜은 1장이었다. 같은 날 직전 관측까지의 간격은
 *   1일 이내 1,360 · 2~3일 94 · 4~7일 2,346 · 8~14일 49 · 15일+ 416
 * 이었다.
 *
 * 그래서 오늘 계열의 product_id 로 (product_id 인덱스를 타고) 직접 찾는다.
 * 창은 PRIOR_LOOKBACK_DAYS(8일)이다 — 같은 날 실측으로 3,809 계열을 찾고
 * 카드 197장을 만들었다(30일 창은 233장이지만 읽는 행이 3배). 창 밖의
 * 관측과는 비교하지 않는다. 너무 오래된 값과의 차이를 «오늘 하락» 이라고
 * 부르지 않기 위해서다.
 *
 * ★ 판정(«오늘 이전의 가장 최근 관측») 은 그대로 _todaydrop 이 한다.
 *   여기서는 후보 행을 모을 뿐이다 — pickPriorRows 가 계열당 하나를 고른다.
 * ★ 조각 하나가 실패하거나 예산을 넘겨도 목록 전체를 버리지 않는다. 그
 *   계열들만 «직전 관측 없음» 이 된다 — 그 수는 stats 에 남는다.
 */
async function fetchPriorRows(dayStartIso, todayRows, deadlineMs) {
  const ids = Array.from(new Set((todayRows || []).map(r => r && r.product_id).filter(Boolean)));
  const since = new Date(Date.parse(dayStartIso) - PRIOR_LOOKBACK_DAYS * 86400000).toISOString();
  const deadline = deadlineMs || (Date.now() + DROP_TOTAL_BUDGET_MS - TODAY_BUDGET_MS - DROP_RESERVE_MS);
  const out = {
    rows: [], via: '', chunks: 0, done: 0, scanned: 0, capped: 0, errors: 0, aborted: 0, skipped: 0,
    timedOut: false, peak: 0, lookbackDays: PRIOR_LOOKBACK_DAYS
  };
  if (!ids.length) return out;

  const absorb = (r, via) => {
    out.via = via;
    out.chunks += r.done + r.errors + r.aborted + r.skipped;
    out.done += r.done; out.errors += r.errors; out.aborted += r.aborted; out.skipped += r.skipped;
    out.timedOut = out.timedOut || r.timedOut;
    out.peak = Math.max(out.peak, r.peak);
    r.results.forEach(data => {
      out.scanned += data.length;
      // 상한에 닿으면 가장 오래된 쪽이 잘린다 — 최신순이라 직전 관측은 남는다.
      if (data.length >= LEDGER_PAGE) out.capped++;
      out.rows.push(...data);
    });
  };

  /* ① RPC — 계열당 한 행, id 는 POST 본문. 함수가 아직 없으면 ② 로 */
  if (!priorRpcMissing) {
    const chunks = [];
    for (let i = 0; i < ids.length; i += PRIOR_RPC_CHUNK) chunks.push(ids.slice(i, i + PRIOR_RPC_CHUNK));
    let missing = false;
    const r = await runBounded(chunks.map(c => async signal => {
      // SETOF price_history 의 전 열 대신 판정에 쓰는 열만 받는다 (LEDGER_SCAN_COLS 주석).
      const call = supabase.rpc(PRIOR_RPC, { p_ids: c, p_before: dayStartIso, p_since: since });
      const { data, error } = await (typeof call.select === 'function' ? call.select(LEDGER_SCAN_COLS) : call)
        .abortSignal(signal);
      if (error) {
        if (DbError.isMissingFunction(error.message)) missing = true;
        throw new Error(error.message);
      }
      return data || [];
    }), PRIOR_RPC_CONCURRENCY, deadline);
    if (!missing) { absorb(r, 'rpc'); return out; }
    priorRpcMissing = true;
  }

  /* ② 폴백 — product_id 조각. URL 길이와 행 상한 안에서 자른다. */
  const chunks = [];
  let cur = [], len = 0;
  ids.forEach(id => {
    const w = encodeURIComponent(String(id)).length + 3;
    if (cur.length && (len + w > PRIOR_URL_BUDGET || cur.length >= PRIOR_MAX_IDS)) { chunks.push(cur); cur = []; len = 0; }
    cur.push(id); len += w;
  });
  if (cur.length) chunks.push(cur);
  const r = await runBounded(chunks.map(chunk => signal => fetchLedgerPage(
    supabase.from('price_history').select(LEDGER_SCAN_COLS)
      .in('product_id', chunk)
      .lt('recorded_at', dayStartIso)
      .gte('recorded_at', since)
      .order('recorded_at', { ascending: false })
      .limit(LEDGER_PAGE)
      .abortSignal(signal)
  )), PRIOR_CONCURRENCY, deadline);
  absorb(r, 'chunks');
  return out;
}

/**
 * 오늘 관측된 계열만 남기고, 계열마다 가장 최근 직전 관측 하나만 고른다.
 *
 * 훑는 순서가 이미 최신순이므로 «처음 만난 것» 이 답이다. 그래도 시각을
 * 한 번 더 비교하는 이유는, 장을 동시에 던지면서 한 계열의 여러 관측이
 * 서로 다른 장에 흩어질 수 있기 때문이다 — 순서를 믿는 대신 값을 본다.
 */
function pickPriorRows(rows, wanted) {
  const found = new Map();
  for (const row of rows || []) {
    const key = TD.seriesKeyOf(row);
    if (!wanted.has(key)) continue;
    const cur = found.get(key);
    if (!cur || String(row.recorded_at || '') > String(cur.recorded_at || '')) found.set(key, row);
  }
  return found;
}

/**
 * 오늘 하락 카드에 붙일 검증 행.
 *
 * hotdeals 표 전체가 아니라 «지금 검증이라고 말할 수 있는» 행만 읽는다.
 * 2026-09-21 운영 실측으로 그 수는 2행이다 — 한 번의 가벼운 질의로 끝난다.
 */
async function fetchVerifiedDeals(nowIso, signal) {
  const cols = 'id, product_id, mall, vendor_item_id, deal_status, hot_score, lifecycle,'
    + ' expires_at, is_primary, affiliate_url, image';
  const { data, error } = await supabase
    .from('hotdeals')
    .select(cols)
    .in('deal_status', TD.VERIFIED_STATUS)
    .in('lifecycle', TD.VERIFIED_LIFECYCLE)
    .eq('is_primary', true)
    .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
    .limit(MAX_LIMIT * 10)
    .abortSignal(signal || new AbortController().signal);

  /*
   * 표나 컬럼이 아직 없어도 홈이 죽지 않는다. 그때는 배지가 붙지 않을 뿐,
   * «오늘 내려간 상품» 목록 자체는 그대로 나간다 — 그게 이 변경의 요지다.
   */
  if (error && (DbError.isMissingTable(error.message) || isMissingColumn(error.message))) return [];
  if (error) throw new Error(error.message);
  return data || [];
}

/** 카드가 가리키는 상품들의 이미지·표시 이름·판매 링크. */
async function fetchProducts(cards, signal) {
  const ids = Array.from(new Set(cards.map(c => c.productId).filter(Boolean)))
    .slice(0, PRODUCT_LOOKUP_CHUNK);
  if (!ids.length) return new Map();

  const { data, error } = await supabase
    .from('products')
    .select('product_id, mall, title, image, link, mall_label, collected_at')
    .in('product_id', ids)
    .abortSignal(signal || new AbortController().signal);
  if (error) throw new Error(error.message);

  /*
   * 같은 (product_id, mall) 에 행이 여럿일 수 있다(키워드별 수집). 가장 최근에
   * 수집된 것을 쓴다 — 이미지·링크가 가장 덜 낡았다.
   */
  const byKey = new Map();
  for (const row of data || []) {
    const key = `${row.product_id || ''}|${row.mall || ''}`;
    const cur = byKey.get(key);
    if (!cur || String(row.collected_at || '') > String(cur.collected_at || '')) byKey.set(key, row);
  }
  return byKey;
}

/**
 * 구매 링크 우선순위 — 기존 규칙을 그대로 따른다.
 *
 *   1) 엔진이 정리해 둔 제휴 링크 (hotdeals.affiliate_url)
 *   2) 상품 카탈로그의 링크      (products.link — ADPICK 은 이것이 제휴 링크다)
 *   3) 원장에 남은 링크          (price_history.link)
 *
 * 셋 다 없으면 빈 문자열이다. 화면은 링크 없는 카드를 «링크 없음» 으로 그린다
 * (public/index.html Drop.rowHTML) — 눌러도 갈 곳이 없는 버튼을 만들지 않는다.
 */
function linkFor(card, product) {
  // 순서는 그대로, 각 후보가 공통 관문(_affiliate)을 통과해야 한다. 막힌 후보는 건너뛴다.
  return firstSafeBuyLink([card.dealUrl, product && product.link, card.historyLink], card);
}

/** 이미지는 카탈로그가 먼저다. 엔진이 들고 있는 이미지는 그 다음 수단이다. */
function imageFor(card, product) {
  return String((product && product.image) || card.dealImage || '');
}

/**
 * 응답 한 항목.
 *
 * ★ 기존 목록 항목(toListItem)과 같은 이름을 쓰는 필드는 같은 뜻이어야 한다.
 *   프론트의 Drop.read / Modal / Alert 이 productId·vendorItemId·mall 로
 *   가격 이력을 다시 찾기 때문이다.
 */
function toTodayDropItem(card, product) {
  return {
    id: `today:${card.key}`,
    productId: card.productId,
    vendorItemId: card.vendorItemId,
    title: card.title || (product && product.title) || '',
    image: imageFor(card, product),
    mall: card.mall,
    mallLabel: (product && product.mall_label) || '',
    currentPrice: card.currentPrice,
    previousPrice: card.previousPrice,
    dropAmount: card.dropAmount,
    dropPct: card.dropPct,
    verified: card.verified,
    badge: card.badge,
    // 검증되지 않은 카드는 null 이다 — 0 이나 'NORMAL' 을 지어내지 않는다.
    dealStatus: card.dealStatus,
    hotScore: card.hotScore,
    link: linkFor(card, product),
    recordedAt: card.recordedAt,
    // 카드가 «무엇과 비교한 값인지» 말할 수 있게 직전 관측 시각도 싣는다.
    previousAt: card.previousAt,
    dealId: card.dealId
  };
}

/**
 * 홈 핫딜 목록을 만든다. 읽기 전용 — 아무것도 쓰지 않는다.
 *
 * @param {number} limit  응답에 실을 최대 카드 수
 */
async function loadTodayDrops(limit, opts) {
  const o = opts || {};
  const t0 = Date.now();
  const deadline = t0 + (o.totalBudgetMs || DROP_TOTAL_BUDGET_MS);
  const reserve = o.reserveMs != null ? o.reserveMs : DROP_RESERVE_MS;
  const today = kstToday();
  const dayStart = kstDayStartUtc(today);
  if (!dayStart) throw new Error('KST 날짜 경계를 만들 수 없습니다');

  /*
   * 검증 행은 오늘치와 서로의 결과를 필요로 하지 않는다 — 먼저 던져 두고
   * 마지막에 받는다. 직전 관측은 오늘 계열의 상품 id 로 찾으므로 오늘치 다음이다.
   * 모든 질의는 요청 전체 상한(deadline)에 취소된다.
   */
  const endCtrl = new AbortController();
  const endTimer = setTimeout(() => endCtrl.abort(), Math.max(0, deadline - Date.now()));
  try {
    const dealsP = fetchVerifiedDeals(new Date().toISOString(), endCtrl.signal).catch(e => {
      if (endCtrl.signal.aborted) return [];   // 시간이 모자라면 검증 배지만 못 붙인다
      throw e;
    });
    const today_ = await fetchTodayRows(dayStart, Math.min(deadline - reserve, t0 + (o.todayBudgetMs || TODAY_BUDGET_MS)));
    const prior = await fetchPriorRows(dayStart, today_.rows, deadline - reserve);
    const deals = await dealsP;

    /*
     * 옵션 열이 빈 행은 link 로 옵션 키를 만든다 (LEDGER_SCAN_COLS 주석). 그 link 를 못 읽으면
     * 그 행은 계열을 확정할 수 없으므로 판정에서 뺀다 — 다른 옵션끼리 비교하지 않는다(fail-closed).
     */
    let optionLinkRows = 0, optionLinkFailed = false;
    try { optionLinkRows = await attachOptionLinks(today_.rows.concat(prior.rows), endCtrl.signal); }
    catch (_) { optionLinkFailed = true; }
    const resolved = row => !(row.link == null && needsLinkForOption(row));
    const todayRows = optionLinkFailed ? today_.rows.filter(resolved) : today_.rows;
    const priorScan = optionLinkFailed ? prior.rows.filter(resolved) : prior.rows;
    const wanted = new Set(todayRows.map(TD.seriesKeyOf));
    const priorRows = Array.from(pickPriorRows(priorScan, wanted).values());

    const built = TD.buildDrops(todayRows.concat(priorRows), { today });
    const merged = TD.applyVerified(built.items, deals, { now: Date.now() });

    const page = merged.slice(0, limit);
    // 이미지·링크 보강. 시간이 모자라 취소되면 원장 링크(historyLink)로만 그린다.
    // 원장 title·link 는 화면에 실릴 카드만 따로 읽는다 — 실패해도 카탈로그 제목으로 그린다.
    const [products, cardText] = await Promise.all([
      fetchProducts(page, endCtrl.signal).catch(e => {
        if (endCtrl.signal.aborted) return new Map();
        throw e;
      }),
      attachCardText(page, todayRows, endCtrl.signal).catch(() => -1)
    ]);
    const items = page.map(c => toTodayDropItem(c, products.get(`${c.productId}|${c.mall}`)));

    return {
      items,
      total: merged.length,
      partial: !!(today_.partial || prior.timedOut || prior.aborted || prior.skipped || prior.errors),
      stats: {
        kstDate: today,
        elapsedMs: Date.now() - t0,
        todayRows: todayRows.length,
        todayPages: today_.pages,
        todayPartial: today_.partial,
        todaySeries: wanted.size,
        priorMatched: priorRows.length,
        priorVia: prior.via,
        priorLookbackDays: prior.lookbackDays,
        priorChunks: prior.chunks,
        priorChunksDone: prior.done,
        priorScanned: prior.scanned,
        priorCapped: prior.capped,
        priorErrors: prior.errors,
        priorAborted: prior.aborted,
        priorSkipped: prior.skipped,
        priorTimedOut: prior.timedOut,
        priorPeakConcurrency: prior.peak,
        lowered: built.stats.lowered,
        passed: built.stats.passed,
        cards: built.stats.cards,
        verified: merged.filter(c => c.verified).length,
        todayDrop: merged.filter(c => !c.verified).length,
        reasons: built.stats.reasons,
        // 슬림 스캔 보강 (LEDGER_SCAN_COLS) — 옵션 link 를 다시 읽은 행 · 카드 원장 문구 조회 수(-1 = 실패)
        optionLinkRows,
        optionLinkFailed,
        cardTextRows: cardText
      }
    };
  } finally {
    clearTimeout(endTimer);
  }
}

/*
 * ★ 같은 인스턴스 안의 짧은 메모 (2026-11-14 Neon 전송량 감사).
 *
 *   canonical 읽기가 켜진 운영에서는 이 응답이 no-store 다(롤백이 즉시 보이게 — 그 결정은
 *   그대로 둔다). 그래서 방문마다 오늘치 원장을 처음부터 다시 읽었다. 원장은 수집기가 도는
 *   주기로만 바뀌므로, 원장에서 만든 목록(canonical 묶기 «전») 만 짧게 재사용한다.
 *   canonical 묶기는 요청마다 그대로 다시 한다 — 롤백 스위치는 즉시 듣는다.
 *   동시에 온 요청은 진행 중인 한 번을 같이 기다린다(single-flight). 일부만 읽은(partial)
 *   목록은 짧게만 둔다. HOME_DROP_MEMO_MS=0 이면 끈다.
 */
const DROPS_MEMO_MS = (() => {
  const n = Number(process.env.HOME_DROP_MEMO_MS);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 300000) : 60000;
})();
const DROPS_MEMO_PARTIAL_MS = 10000;
const DROPS_MEMO_MAX_KEYS = 6;
const dropsMemo = new Map();

function cloneDrops(value, ageMs, how) {
  return {
    ...value,
    items: value.items.map(it => ({ ...it })),
    stats: { ...value.stats, memo: how, memoAgeMs: Math.max(0, Math.round(ageMs)) }
  };
}

async function loadTodayDropsMemo(limit, opts) {
  if (!DROPS_MEMO_MS) return loadTodayDrops(limit, opts);
  const key = `${kstToday()}|${limit}`;
  const now = Date.now();
  const hit = dropsMemo.get(key);
  if (hit && hit.value) {
    const ttl = hit.value.partial ? DROPS_MEMO_PARTIAL_MS : DROPS_MEMO_MS;
    if (now - hit.at < ttl) return cloneDrops(hit.value, now - hit.at, 'hit');
  }
  if (hit && hit.promise) {
    const value = await hit.promise;
    return cloneDrops(value, Date.now() - (hit.startedAt || now), 'shared');
  }
  const entry = { promise: null, startedAt: now };
  entry.promise = loadTodayDrops(limit, opts);
  dropsMemo.set(key, entry);
  try {
    const value = await entry.promise;
    dropsMemo.set(key, { at: Date.now(), value });
    // 날짜·limit 별 키가 쌓이지 않게 가장 오래된 것부터 버린다.
    while (dropsMemo.size > DROPS_MEMO_MAX_KEYS) dropsMemo.delete(dropsMemo.keys().next().value);
    return cloneDrops(value, 0, 'miss');
  } catch (e) {
    if (dropsMemo.get(key) === entry) dropsMemo.delete(key);
    throw e;
  }
}

module.exports = async function handler(req, res) {
  if (!applyCors(req, res, 'public')) return;
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET만 지원' });
  if (!guard(req, res, { name: 'hotdeals', limit: 60, windowMs: 60 * 1000 })) return;

  const q = req.query || {};
  const canonicalConfig = Canonical.config();
  const canonicalReadEnabled = canonicalConfig.enabled && canonicalConfig.percent > 0;

  try {
    /* ── 상세 ── */
    if (q.id) {
      const id = dealId(q.id);
      if (!id) return res.status(400).json({ error: '잘못된 id' });

      const { data, error } = await supabase
        .from('hotdeals')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data || VISIBLE.indexOf(data.deal_status) < 0
        || VISIBLE_LIFECYCLE.indexOf(data.lifecycle) < 0) {
        return res.status(404).json({ error: '핫딜을 찾을 수 없어요' });
      }

      if (canonicalReadEnabled) noStore(res); else cachePublic(res, 60);
      let deal = Object.assign(toListItem(data), {
        reasons: arr(data.reason_json),
        confidence: data.confidence,
        identityConfidence: data.identity_confidence,
        lifecycle: data.lifecycle,
        detectedAt: data.detected_at,
        // 사용자에게 "얼마나 확인했는지"를 말할 재료. 내부 점수는 넘기지 않는다.
        observations: data.observation_count,
        spanDays: data.observation_span_days,
        median30: data.median_30d,
        observedLow: data.observed_low,
        vendorItemId: data.vendor_item_id || '',
        // 같은 상품을 파는 다른 곳. 대표 자신은 빠져 있다.
        otherOffers: otherOffers(data)
      });
      if (canonicalReadEnabled) {
        const grouped = await Canonical.collapseItems([deal], { db: supabase, config: canonicalConfig });
        if (grouped[0]) deal = grouped[0];
      }
      return res.json({
        deal
      });
    }

    /* ── 목록 ── */
    const limit = intParam(q.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const minScore = intParam(q.minScore, 0, 0, 100);
    const offset = intParam(q.cursor, 0, 0, 10000);
    const sort = SORTS[String(q.sort || DEFAULT_SORT)] || SORTS[DEFAULT_SORT];

    /*
     * External Radar is its own view. Folding it into this list and slicing to
     * `limit` pushed internal rows out of the page while the cursor still
     * advanced past them (they never appeared on any page), and pushed external
     * cards out whenever 12 internal rows scored higher.
     */
    /*
     * 홈 핫딜. «오늘 내려간 상품» 이 기본 목록이고, 검증은 배지로 구분한다.
     *
     * ★ 이 분기는 기존 목록과 완전히 분리돼 있다. 아래 기존 경로는 한 줄도
     *   바뀌지 않았으므로 /api/hotdeals, ?id=, view=external 소비자는 그대로다.
     */
    if (String(q.view || '') === 'today-drop') {
      const drops = await loadTodayDropsMemo(canonicalReadEnabled ? Math.min(MAX_LIMIT, limit * 2) : limit);
      if (canonicalReadEnabled) {
        const grouped = await Canonical.collapseItems(drops.items, { db: supabase, config: canonicalConfig });
        drops.items = grouped.slice(0, limit);
      }
      // 원장은 수집기가 도는 주기로만 바뀐다. 기존 목록과 같은 120초를 쓴다.
      // 시간 상한에 걸려 일부만 읽은 응답은 짧게 — 다음 요청이 온전한 목록을 다시 만든다.
      if (canonicalReadEnabled) noStore(res); else cachePublic(res, drops.partial ? 30 : 120);
      return res.json({
        items: drops.items,
        nextCursor: null,
        total: drops.total,
        view: 'today-drop',
        counts: drops.items.reduce((acc, it) => {
          const k = it.verified ? 'VERIFIED' : 'TODAY_DROP';
          acc[k] = (acc[k] || 0) + 1;
          return acc;
        }, {}),
        // 「왜 N개인가」를 화면·운영 양쪽에서 되짚을 수 있게 남긴다.
        stats: drops.stats
      });
    }

    if (String(q.view || '') === 'external') {
      const external = await loadExternal(q, minScore, limit);
      cachePublic(res, 120);
      return res.json({
        items: external.items,
        nextCursor: null,
        counts: external.items.reduce((acc, it) => { acc[it.status] = (acc[it.status] || 0) + 1; return acc; }, {}),
        external: true,
        externalEnabled: external.enabled,
        externalPending: external.pending
      });
    }

    let statuses = VISIBLE;
    if (q.status) {
      const want = String(q.status).split(',').map(s => s.trim().toUpperCase())
        .filter(s => VISIBLE.indexOf(s) > -1);
      if (want.length) statuses = want;
    }

    /*
     * 마이그레이션 전에는 새 컬럼이 없다. 그때는 예전 모양으로 한 번 더
     * 물어본다 — 배포 순서(코드 먼저 / SQL 나중)에 목록이 죽지 않아야 한다.
     */
    /*
     * ★ 만료된 딜은 내보내지 않는다 (2026-09-20 감사).
     *
     *   예전에는 deal_status 와 lifecycle 만 봤다. 그런데 lifecycle 을 EXPIRED
     *   로 바꾸는 것은 수집기이고, 수집기가 그 상품을 «다시 판정했을 때만»
     *   바꾼다. 2026-09-18 seed 이후 후보 선정이 어긋나면서 원래 추적하던
     *   상품이 한 번도 다시 판정되지 않았고, 그래서 lifecycle 이 ACTIVE 인 채로
     *   굳었다.
     *
     *   2026-09-20 운영 실측: lifecycle=ACTIVE 49행 중 44행의 expires_at 이
     *   이미 지났다 (가장 오래된 것은 2026-09-08 만료). 그 44행이 «오늘의 핫딜»
     *   자리에 그대로 떠 있었다.
     *
     *   expires_at 은 수집기가 근거의 신선도에 따라 12/24/48시간으로 찍어 두는
     *   값이다 (rowFor 주석). 그 값을 읽기만 해도 좀비 행이 사라진다. 수집기
     *   수정과 별개로 동작하는 두 번째 방어선이다.
     *
     *   컬럼이 없는 환경(마이그레이션 전)에서는 아래 isMissingColumn 폴백이
     *   예전 모양으로 한 번 더 물어본다 — 목록이 죽지 않는다.
     */
    const nowIso = new Date().toISOString();

    const run = async (withGroups) => {
      let query = supabase
        .from('hotdeals')
        .select(withGroups ? BASE_COLS + GROUP_COLS : BASE_COLS)
        .in('deal_status', statuses)
        .in('lifecycle', VISIBLE_LIFECYCLE)
        .or(`expires_at.is.null,expires_at.gt.${nowIso}`);

      if (withGroups) query = query.eq('is_primary', true);
      if (q.mall) query = query.eq('mall', String(q.mall).slice(0, 40));
      if (q.source) query = query.eq('source', String(q.source).slice(0, 60));
      if (minScore > 0) query = query.gte('hot_score', minScore);

      query = query.order(withGroups ? sort.col : (sort.baseCol || sort.col), { ascending: sort.asc });
      if (withGroups) {
        (sort.tie || []).forEach(([col, asc]) => { query = query.order(col, { ascending: asc }); });
      }
      // 마지막 동점 해소. 이것이 있어야 같은 입력에 같은 순서가 나온다.
      query = query.order('id', { ascending: true });

      return query.range(offset, offset + limit - 1);
    };

    let grouped = true;
    let { data, error } = await run(true);
    if (error && isMissingColumn(error.message)) {
      grouped = false;
      ({ data, error } = await run(false));
    }
    if (error) throw new Error(error.message);

    const rows = data || [];
    /*
     * ★ 커서는 «DB 에서 읽은 행 수» 로 넘긴다. 중복 제거로 항목이 줄어도
     *   다음 페이지가 건너뛰지 않는다. 페이지가 가끔 limit 보다 짧아지는
     *   것은 괜찮지만, 항목이 사라지는 것은 괜찮지 않다.
     */
    const nextCursor = rows.length === limit ? offset + rows.length : null;
    /*
     * 하락률 동률 구간에서만 하락액 순으로 다시 세운다 (byDailyDrop 주석).
     * 그 뒤 중복 군집을 접고, 같은 계열이 연달아 붙지 않게 자리를 바꾼다 —
     * 순서만 바뀌고 항목은 하나도 빠지지 않으므로 커서가 어긋나지 않는다.
     */
    const ordered = sort === SORTS[DEFAULT_SORT] || sort === SORTS.drop ? byDailyDrop(rows) : rows;
    /*
     * 2026-12-02 ADPICK 공급원 중단. 두 갈래를 다 뺀다:
     *   - mall 'ADPICK'          : ADPICK 검색으로 들어온 상품의 내부 핫딜
     *   - source 'adpick-hotdeal': ADPICK 핫딜 API 행 — mall 은 실제 판매처(SSG 등)라 mall 로는 안 잡힌다
     */
    // TODO: DB 정리 SQL 실행 후 삭제
    const isRetired = r => r && (r.mall === 'ADPICK' || r.source === 'adpick-hotdeal');
    let items = spread(dropDuplicateGroups(ordered.filter(r => !isRetired(r)))).map(toListItem);
    if (canonicalReadEnabled) {
      items = await Canonical.collapseItems(items, { db: supabase, config: canonicalConfig });
    }

    // 목록은 자주 바뀌지 않는다 — 수집기가 도는 주기가 시간 단위다.
    if (canonicalReadEnabled) noStore(res); else cachePublic(res, 120);
    return res.json({
      items,
      nextCursor,
      // 화면이 "아직 검증된 핫딜이 없습니다"와 "가능성 있는 딜만 있습니다"를
      // 구분해서 말할 수 있게 갈래별 개수를 준다. (이 페이지 기준)
      counts: items.reduce((acc, it) => { acc[it.status] = (acc[it.status] || 0) + 1; return acc; }, {}),
      // 군집·신호가 실린 응답인지. false 면 마이그레이션 전이라는 뜻이다.
      grouped
    });
  } catch (e) {
    // 표가 아직 없으면(마이그레이션 전) 빈 목록으로 답한다 — 화면이 죽지 않는다.
    /*
     * ★ 표가 «없을» 때만 빈 목록이다 (2026-09-13 감사). DB 일시 장애를 200 빈 목록으로
     *   답하면 장애가 «핫딜 없음» 으로 보이고, 그 응답이 30초 동안 캐시된다.
     */
    if (DbError.isMissingTable(e.message || '')) {
      console.warn('[hotdeals] hotdeals 표 없음 — supabase/2026-09-06-hotdeals.sql 을 실행하세요.');
      cachePublic(res, 30);
      return res.json({ items: [], nextCursor: null, counts: {}, pending: true });
    }
    return fail(res, e, { where: 'hotdeals', route: '/api/hotdeals', message: '핫딜을 불러오지 못했어요' });
  }
};

module.exports._internal = {
  VISIBLE, VISIBLE_LIFECYCLE, SORTS, DEFAULT_SORT, MAX_FAMILY_RUN,
  toListItem, otherOffers, spread, dropDuplicateGroups, isMissingColumn, dealId,
  toExternalListItem, toCommunityListItem, externalStatus, loadExternal, isMissingExternalTable,
  byDailyDrop, dropAmountOf,
  loadTodayDrops, toTodayDropItem, linkFor, imageFor, fetchTodayRows, fetchPriorRows,
  fetchVerifiedDeals, fetchProducts, pickPriorRows, LEDGER_COLS, TODAY_MAX_PAGES, PRIOR_LOOKBACK_DAYS,
  // 2026-11-14 Neon 전송량 — 슬림 스캔·카드 문구 보강·인스턴스 메모
  LEDGER_SCAN_COLS, needsLinkForOption, attachOptionLinks, attachCardText, loadTodayDropsMemo, DROPS_MEMO_MS,
  _resetDropsMemo() { dropsMemo.clear(); },
  runBounded, PRIOR_CONCURRENCY, PRIOR_RPC_CONCURRENCY, PRIOR_RPC, PRIOR_MAX_IDS, PRIOR_URL_BUDGET, DROP_TOTAL_BUDGET_MS,
  _resetPriorRpc() { priorRpcMissing = false; }
};
