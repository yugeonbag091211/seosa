// 쿠팡 HMAC 서명은 api/_coupang.js 한 곳에만 있다.
// 여기(또는 다른 파일)에 서명 함수를 다시 만들면 캐시·분당 상한·차단 감지를
// 통째로 우회하게 된다. 쿠팡 호출은 반드시 searchCoupang()로.
// ADPICK 호출은 같은 이유로 반드시 searchAdpick()로.
const crypto = require('crypto');
const supabase = require('./_supabase');
const { searchCoupang } = require('./_coupang');
const { searchAdpick } = require('./_adpick');
const ImageCache = require('./_imagecache');
const {
  parsePrice, classifyPrice,
  vendorIdOf, itemIdOf, productLifecycle, LIFECYCLE, MAX_DISPLAY_AGE_DAYS,
  kstToday, kstDayStartUtc
} = require('./_price');

const TODAY_PICKS = ['수영복', '물놀이 용품', '아이스크림', '방수팩', '차량용 햇빛 가리개', '여행용 캐리어', '서큘레이터', '쿨토시'];

/** 정가(oprice) 대비 할인율(%). 정가 정보가 없거나 역전이면 0. */
function discountPct(lprice, oprice) {
  if (!(oprice > 0) || !(lprice > 0) || oprice <= lprice) return 0;
  return Math.round((1 - lprice / oprice) * 100);
}

/* ------------------------------------------------------------------ *
 *  검색어–상품 관련도
 *
 *  쿠팡 검색 API가 검색어와 전혀 상관없는 상품을 돌려주는 일이 있다.
 *  실제로 "수영복"으로 받아온 6건이 선스틱·생새우살·복숭아·돈까스·펩시·연어였고,
 *  그게 그대로 products 에 keyword='수영복' 으로 저장돼 홈 "오늘의 셀렉션 · 수영복"에
 *  펩시가 떴다. 저장 단계와 노출 단계 양쪽에서 걸러야 한다.
 * ------------------------------------------------------------------ */

/** 검색어 → 비교에 쓸 토큰. 한 글자는 아무 데나 걸리므로 뺀다. */
function keywordTokens(keyword) {
  return String(keyword || '')
    .toLowerCase().replace(/[^0-9a-z가-힣\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
}

/**
 * 상품명이 검색어와 관련 있어 보이는가.
 *
 * 한국어 상품명은 띄어쓰기가 제각각이라("무선 이어폰" vs "무선이어폰")
 * 공백을 지우고 부분 문자열로 본다. 토큰 하나만 걸려도 통과시킨다 —
 * "무선 이어폰" 검색에 "이어폰 케이스"가 나오는 건 정상이기 때문이다.
 */
function matchesKeyword(tokens, title) {
  if (!tokens.length) return true;   // 판단 근거가 없으면 통과
  const flat = String(title || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
  return tokens.some(t => flat.indexOf(t) > -1);
}

/**
 * 검색어와 관련 있는 항목만 남긴다.
 *
 * 규칙은 하나다: 하나라도 맞는 게 있으면 맞는 것만 남기고, 하나도 없으면 전부 버린다.
 *
 *   - 일부만 맞는 경우 → 안 맞는 건 버린다. 정확도를 재현율보다 우선한다.
 *     최저가 비교 서비스에서 "수영복"에 연어가 섞이는 쪽이 몇 건 덜 보이는 것보다 나쁘다.
 *   - 하나도 안 맞는 경우 → 응답 자체가 이상한 것이다. 저장하지도, 보여주지도 않는다.
 *
 * @returns {{kept: Array, dropped: number, allMismatch: boolean}}
 */
function relevantItems(keyword, items) {
  const list = items || [];
  const tokens = keywordTokens(keyword);
  if (!tokens.length || !list.length) return { kept: list, dropped: 0, allMismatch: false };

  const kept = list.filter(it => matchesKeyword(tokens, it && it.title));
  if (!kept.length) return { kept: [], dropped: list.length, allMismatch: true };
  return { kept, dropped: list.length - kept.length, allMismatch: false };
}

/**
 * 중고·리퍼·해외직구 여부를 감지한다.
 *
 * 상품명(그리고 판매처 이름)에 명시된 경우에만 판단한다 — 가격·연식 등
 * 다른 신호로 추론하지 않는다. "6세대 i5라서 구형이니 중고겠지" 같은 추측은
 * 틀리면 멀쩡한 새 제품에 중고 딱지를 붙이게 된다.
 *
 * 판매처 이름까지 보는 이유: '리퍼연구소'처럼 상호에만 상태가 드러나고
 * 제목에는 한 글자도 없는 경우가 실제로 있다(2026-11-20 "노트북" 검색 실측).
 *
 * 결과는 각 아이템의 isUsed / isRefurb / isOverseas 플래그로 붙는다.
 * 거르지는 않는다 — 중고를 찾는 사람도 있다. 표시만 해서 구분되게 한다.
 */
const USED_PATTERN     = /중고|used\b/i;
const REFURB_PATTERN   = /리퍼|refurb/i;
const OVERSEAS_PATTERN = /해외|직구|구매대행/;

function detectCondition(title, mallName) {
  // 제목과 판매처명을 한 덩어리로 본다. 어느 쪽에 적혀 있든 사용자에겐 같은 사실이다.
  const t = String(title || '') + ' ' + String(mallName || '');
  return {
    isUsed:     USED_PATTERN.test(t),
    isRefurb:   REFURB_PATTERN.test(t),
    isOverseas: OVERSEAS_PATTERN.test(t),
  };
}

/*
 * 옵션·수량 꼬리표. 상품명 뒤에 붙는 "12개", "60g", "2세트" 같은 토큰은
 * 검색어로 쓰면 오히려 결과를 망친다.
 */
const UNIT_TOKEN = /^\d+(\.\d+)?(g|kg|ml|l|개|매|입|세트|팩|병|캔|장|가지|종|구|p|ea|cm|mm|인치|호|년|월|일)?$/i;
/** 어느 상품에나 붙는 말. 브랜드·모델명 자리를 차지하면 안 된다. */
const GENERIC_TOKEN = new Set([
  '정품', '무료배송', '당일발송', '무료', '증정', '사은품', '최신형', '신상품', '한정',
  '대용량', '초경량', '프리미엄', '국내산', '국내배송', '공식', '인증', '正品'
]);

/**
 * 상품명 → 이 상품을 다시 찾아올 검색어.
 *
 * 왜 필요한가: products 의 쿠팡 행 654개 중 287개가 keyword 가 비어 있다
 * (옛 CSV 이관분). scripts/collect-all-prices.js 는 keyword 로 검색해서
 * 상품을 다시 찾는 구조라, 이 287개는 수집 대상에서 아예 빠져 있었다.
 * 가격이 영원히 갱신되지 않는다는 뜻이다.
 *
 * 완벽한 검색어를 만들려는 게 아니다. 쿠팡 검색 상위 10개 안에 그 상품이
 * 다시 나오기만 하면 되고, 안 나오면 호출 1회를 쓰고 0건으로 끝난다
 * (productId 로 대조하므로 엉뚱한 상품이 섞일 위험은 없다).
 *
 *   "아이스팩토리 12가지 아이스크림 세트, 12개, 60g" → "아이스팩토리 아이스크림 세트"
 *   "로보락 S10 MaxV Ultra 직배수 로봇청소기, 화이트" → "로보락 S10 MaxV"
 */
function searchPhraseFromTitle(title, maxTokens = 3) {
  const tokens = String(title || '')
    .replace(/\[[^\]]*\]/g, ' ')     // [브랜드인증] 같은 머리표
    .replace(/\([^)]*\)/g, ' ')      // (한정판) 같은 꼬리표
    .split(',')[0]                   // 쿠팡 상품명은 콤마 뒤가 옵션이다
    .replace(/[^0-9a-zA-Z가-힣\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2 && !UNIT_TOKEN.test(t) && !GENERIC_TOKEN.has(t));

  return tokens.slice(0, maxTokens).join(' ').trim();
}

/**
 * 쿠팡 검색.
 *
 * 직접 fetch 하지 않고 _coupang.js를 거친다. 그쪽에 캐시 / 분당 상한 /
 * 차단 감지가 들어 있어서, 여기서 따로 호출하면 전부 우회하게 된다.
 * 실패해도 throw 하지 않고 빈 목록을 준다.
 */
async function fetchCoupang(keyword, limit = 6, opts = {}) {
  const r = await searchCoupang(keyword, { limit, ...opts });
  const items = r.items.map(it => ({
    title: it.title,
    lprice: it.lprice,
    link: it.link,
    image: it.image,
    mall: '쿠팡',
    productId: it.productId,
    isCoupang: true,
    oprice: it.oprice,
    savePct: discountPct(it.lprice, it.oprice),
    // 판매 단위 식별자. 저장 단계에서 옵션 교체를 가격 변동과 구분하는 데 쓴다.
    itemId: it.itemId || '',
    vendorItemId: it.vendorItemId || '',
    /*
     * 배송 정보 (2026-08-30 3차 감사에서 복구).
     *
     * ★ 이 두 줄이 없어서 배송 기능 전체가 죽어 있었다.
     *
     *   api/_coupang.js 는 쿠팡 응답에서 isRocket / isFreeShipping 을 꺼내
     *   주석까지 달아 두고 있었다("그대로 흘려보내기만 한다"). 그런데 바로
     *   위 계층인 이 함수가 항목을 **새 객체로 다시 만들면서** 필드 목록에
     *   둘을 빠뜨렸다. 그래서 쿠팡에서 온 값이 여기서 통째로 버려졌다.
     *
     *   결과:
     *     · 검색 결과 20건에 배송 데이터 0건 (2026-08-30 실측)
     *     · 프론트의 배송 필터는 값이 있는 결과에서만 뜨도록 만들어져 있어서
     *       **한 번도 뜬 적이 없다**
     *     · scripts/test-filters.js 가 이 필터 로직을 테스트하지만 그 파일은
     *       npm test 체인 밖이라 아무도 눈치채지 못했다
     *
     *   ★ 저장하지는 않는다. products 에 컬럼이 없고, 마이그레이션 없이
     *     응답에만 실어 보낸다 — 추가 필드라 API 계약을 깨지 않는다.
     *     따라서 이 값은 "방금 검색한 결과"에만 있고 홈 섹션(DB 조회)에는
     *     없다. 프론트는 값이 있을 때만 배송을 그린다.
     */
    isRocket: typeof it.isRocket === 'boolean' ? it.isRocket : null,
    isFreeShipping: typeof it.isFreeShipping === 'boolean' ? it.isFreeShipping : null,
    // 중고·리퍼·해외직구 여부. 프론트 뱃지 표시에만 쓰인다 (거르지 않는다).
    // 쿠팡은 판매처가 항상 '쿠팡'이라 제목만 보면 된다.
    ...detectCondition(it.title, ''),
    // 이 항목이 어디서 왔는지(api/cache/stale-cache). saveProducts가 항목별로
    // 저장 가능 여부를 판정하는 데 쓴다 (searchAll 주석 참고).
    _source: r.from
  }));
  // 검색어와 무관한 상품은 여기서 끊는다. 통과시키면 그대로 products 에 저장되고
  // 홈 섹션에까지 올라간다 (로그에는 성공으로만 남는다).
  const rel = relevantItems(keyword, items);
  if (rel.allMismatch) {
    console.warn(
      `[search:${keyword}] 검색어와 일치하는 상품 0/${items.length}건 — 응답을 버립니다`
      + ` (예: ${String(items[0].title).slice(0, 40)})`
    );
  } else if (rel.dropped) {
    console.log(`[search:${keyword}] 무관한 상품 ${rel.dropped}건 제외 (${rel.kept.length}건 유지)`);
  }

  // 캐시로 상품을 채웠으면 오류로 취급하지 않는다 (사용자에겐 정상 결과다).
  const error = items.length && r.from !== 'api' ? null : r.error;
  return {
    items: rel.kept,
    error,
    from: r.from,
    blocked: !!r.blocked,
    // 상품은 받았는데 전부 검색어와 무관했다 — "결과 없음"과 구분해서 알려야 한다.
    mismatch: rel.allMismatch
  };
}

/**
 * commissionlink → products.product_id.
 *
 * ADPICK 응답에는 쿠팡의 productId 같은 상품 고유 식별자가 없다. 대신
 * commissionlink(제휴 추적 링크)는 같은 상품이면 재수집 때도 같은 값으로
 * 돌아온다고 볼 수 있는 유일한 안정적인 값이라, 이 링크를 해시해 식별자로
 * 쓴다. sha256 전체(64자 hex)를 그대로 쓴다 — 잘라서 충돌 위험을 만들 이유가 없다.
 *
 * cp_code(제휴 파트너사 코드)는 mall에 넣지 않는다. product_id가 이미
 * commissionlink 전체를 해시한 값이라 cp_code가 다르면(=commissionlink가 다르면)
 * product_id 자체가 달라진다 — (product_id, mall) 유일성에 cp_code를 더할
 * 필요가 없다. mall은 '쿠팡'처럼 상수 'ADPICK' 하나로 둔다.
 *
 * ★ 이 상수는 public/index.html의 Fmt.mall()이 배지로 보여주는 이름과
 *   반드시 똑같아야 한다. 그 파일의 Card.read/Drop.read/Wish/Share는 화면에
 *   찍힌 몰 이름을 그대로 "상품 식별자"로 되읽어 가격 이력(/api/history)을
 *   다시 조회한다 — 표시 이름과 저장된 mall 값이 다르면 그 조회가 어긋난 몰
 *   이름으로 나가 이력이 항상 "기록 없음"으로 보인다(2026-08-26 실측으로 확인).
 */
const ADPICK_MALL = 'ADPICK';
/** 2026-12-02 ADPICK 공급원 중단. true 인 동안 searchAll 은 ADPICK 을 부르지 않는다. */
const ADPICK_RETIRED = true;
/** 화면으로 나가는 목록에서 ADPICK 상품(이미 DB 에 저장된 것 포함)을 뺀다. */
function withoutRetiredMalls(items) {
  return Array.isArray(items) ? items.filter(it => !(it && it.mall === ADPICK_MALL)) : items;
}

function adpickProductId(commissionlink) {
  return crypto.createHash('sha256').update(String(commissionlink || '')).digest('hex');
}

/**
 * ADPICK 검색.
 *
 * 직접 fetch 하지 않고 _adpick.js를 거친다 — 캐시 / 분당 상한 / 서킷 브레이커가
 * 거기 있다. 실패해도 throw 하지 않고 빈 목록을 준다. 구조는 fetchCoupang과
 * 최대한 맞춘다 (relevantItems 재사용 등).
 */
async function fetchAdpick(keyword, limit = 10, opts = {}) {
  const r = await searchAdpick(keyword, { limit, ...opts });
  const items = r.items.map(it => ({
    title: it.title,
    lprice: it.price,
    link: it.commissionlink,
    image: it.photo,
    mall: ADPICK_MALL,
    // 화면 표시용 몰 이름(cp_name 기반, 예: '알리'). mall(백엔드 식별자)과는
    // 별개다 — public/index.html Fmt.mall()이 이 값을 배지/필터/비교표에 쓴다.
    mallLabel: it.mallLabel || '',
    productId: adpickProductId(it.commissionlink),
    isCoupang: false,
    /*
     * ADPICK 응답에는 정가/할인 정보가 없다 (title/price/photo/cp_code/cp_name/
     * commissionlink 뿐). oprice를 판매가와 같게 두면 discountPct가 0이 되어
     * "정가 대비 할인" 배지가 뜨지 않는다 — 근거 없는 할인율을 만들지 않는다
     * (api/_coupang.js normalize의 oprice 주석과 같은 판단).
     */
    oprice: it.price,
    savePct: 0,
    // ADPICK에는 쿠팡 같은 옵션(vendorItemId) 개념이 없다. 빈 값으로 두면
    // classifyPrice의 옵션 교체 감지가 그냥 꺼질 뿐 나머지 검증(SUSPECT_RATIO 등)은
    // 그대로 동작한다 (api/_price.js classifyPrice 참고).
    itemId: '',
    vendorItemId: '',
    // 중고·리퍼·해외직구 여부. 프론트 뱃지 표시에만 쓰인다 (거르지 않는다).
    // ADPICK은 판매처가 제각각이라 몰 이름('리퍼연구소' 등)까지 함께 본다.
    ...detectCondition(it.title, it.mallLabel || it.cpName),
    _source: r.from
  }));

  const rel = relevantItems(keyword, items);
  if (rel.allMismatch) {
    console.warn(
      `[search:${keyword}] ADPICK 검색어와 일치하는 상품 0/${items.length}건 — 응답을 버립니다`
      + (items.length ? ` (예: ${String(items[0].title).slice(0, 40)})` : '')
    );
  } else if (rel.dropped) {
    console.log(`[search:${keyword}] ADPICK 무관한 상품 ${rel.dropped}건 제외 (${rel.kept.length}건 유지)`);
  }

  const error = items.length && r.from !== 'api' ? null : r.error;
  return {
    items: rel.kept,
    error,
    from: r.from,
    blocked: !!r.blocked,
    mismatch: rel.allMismatch
  };
}


/**
 * AI 전용 공급원 결합 순서.
 *
 * 같은 상품 식별 점수라면 provider-local 순번을 교차시킨다:
 * C0, A0, C1, A1 ... . 따라서 한 공급원이 먼저 배열에 붙었다는 이유만으로
 * 다른 공급원의 정확한 동일상품이 MAX_CTX_ITEMS 밖으로 밀리지 않는다.
 *
 * 식별 점수만으로는 부족하다 (2026-10-15 #145 사후 감사). identityMatchScore 는
 * «WH-CH730N 이어패드» · «[중고] WH-CH730N» · «렌탈» · «2개 세트» 에도 정확 상품과
 * 같은 1.0 을 준다. 한 공급원의 앞자리가 그런 글로 차 있으면 교차해도 정확한
 * 동일상품이 창 밖으로 밀린다. 그래서 먼저 AI 식별 계약(_aiidentity)의 등급으로
 * 세운다 — 뒤의 AIID.partition 이 어차피 같은 등급 순서로 다시 세우므로, 창을 그
 * 순서에 맞추는 것뿐이다. 버리는 후보는 없다(부속·중고는 뒤로 갈 뿐).
 */
function orderAiSearchCandidates(keyword, coupangItems, adpickItems) {
  const c = Array.isArray(coupangItems) ? coupangItems : [];
  const a = Array.isArray(adpickItems) ? adpickItems : [];
  const merged = [...c, ...a];
  if (merged.length < 2) return merged;

  let identityMatchScore, tierOf;
  try {
    ({ identityMatchScore } = require('./_search'));
    const AIID = require('./_aiidentity');
    const contract = AIID.buildContract({ query: keyword, titles: merged.map(x => String((x && x.title) || '')) });
    tierOf = item => {
      const tier = Number(AIID.verdict(contract, item).tier);
      return Number.isFinite(tier) ? tier : AIID.TIER.MISMATCH;
    };
  } catch (_) { return merged; }
  if (typeof identityMatchScore !== 'function') return merged;

  const rankOrder = (x, y) => x.tier - y.tier || y.score - x.score;
  const bucket = (items, sourceOffset) => items
    .map((item, index) => ({
      item,
      index,
      tier: tierOf(item),
      score: Number(identityMatchScore(keyword, item && item.title)) || 0
    }))
    .sort((x, y) => rankOrder(x, y) || x.index - y.index)
    .map((entry, rank) => Object.assign(entry, { tie: rank * 2 + sourceOffset }));

  return bucket(c, 0).concat(bucket(a, 1))
    .sort((x, y) => rankOrder(x, y) || x.tie - y.tie)
    .map(x => x.item);
}

/**
 * 쿠팡 + ADPICK을 함께 조회해 결과를 돌려준다.
 *
 * from / blocked 를 같이 돌려주는 이유: 호출부(=/api/search)가 이 값을 응답 헤더로
 * 내보내야 프론트가 "지금 보는 가격이 방금 받아온 값인지, 캐시인지"를 구분해서
 * 사용자에게 알릴 수 있다. 차단 중에 옛 가격을 아무 말 없이 현재가처럼 보여주면
 * 사용자는 클릭해서야 다른 가격을 보게 된다.
 *
 * ★ from/blocked는 지금도 쿠팡 기준 하나만 돌려준다(기존 계약을 그대로 유지).
 *   ADPICK은 쿠팡과 완전히 독립된 소스라 "쿠팡은 막혔는데 ADPICK은 방금
 *   받아왔다" 같은 상황이 생길 수 있는데, 그걸 하나의 문자열로 뭉개면 항목별
 *   실제 출처와 어긋난다. 그래서 각 항목에 _source를 따로 붙여 두고
 *   (fetchCoupang/fetchAdpick), saveProducts가 항목별로 저장 가능 여부를
 *   판정한다 — X-Seosa-Source 헤더처럼 "화면에 보여줄 대표 상태"만 쿠팡
 *   기준으로 남긴다.
 */
async function searchAll(keyword, {
  coupangLimit = 6, coupangOpts = {},
  adpickLimit = 10, adpickOpts = {},
  // AI 후보 창 정렬에만 쓴다 — 공급원에 보낸 검색어가 정규화됐어도 원래 상품 구절로 식별한다.
  identityQuery = ''
} = {}) {
  /*
   * 2026-12-02: ADPICK 은 공급원에서 뺐다. 수수료율 순으로 섞여 들어오는
   * 무관 상품(그래픽카드 검색의 맨투맨·괌 투어·eSIM 등)이 너무 많았다.
   * 호출 자체를 하지 않는다 — 반환 모양은 그대로 두어 호출부를 건드리지 않는다.
   */
  const coupang = await fetchCoupang(keyword, coupangLimit, coupangOpts)
    .catch(e => ({ items: [], error: `쿠팡 예외: ${e.message}`, from: 'none', blocked: false, mismatch: false }));
  const adpick = ADPICK_RETIRED
    ? { items: [], error: null, from: 'none', blocked: false, mismatch: false }
    : await fetchAdpick(keyword, adpickLimit, adpickOpts)
      .catch(e => ({ items: [], error: `ADPICK 예외: ${e.message}`, from: 'none', blocked: false, mismatch: false }));

  if (coupang.error) console.error(`[search:${keyword}] 쿠팡`, coupang.error);
  if (adpick.error) console.error(`[search:${keyword}] ADPICK`, adpick.error);

  /*
   * AI 후보 창은 공급원 결합 순서에 끌려가면 안 된다.
   *
   * searchAll 의 기본 결합은 역사적으로 쿠팡 → ADPICK 순서다. /api/search 는
   * 뒤에서 관련도 정렬을 다시 하므로 문제가 없지만, AI 는 지연 상한 때문에
   * 처음 몇 건만 가격 이력·식별 검증에 넣는다. 그 상태에서 쿠팡 6건이 먼저
   * 오면 ADPICK 의 정확한 동일상품이 후보 창 밖으로 밀려 canonical 최저가를
   * 놓칠 수 있다.
   *
   * AI 호출에서만 식별 등급·점수로 먼저 세우고(orderAiSearchCandidates), 같은 경우 두 공급원을
   * 번갈아 놓는다. 결과를 버리거나 합치지 않으며, 일반 검색·cron 순서는
   * 그대로다. 낮은 관련도의 타 공급원이 높은 관련도보다 앞서는 일도 없다.
   */
  const aiSource = coupangOpts.source === 'ai' || adpickOpts.source === 'ai';
  const items = aiSource
    ? orderAiSearchCandidates(identityQuery || keyword, coupang.items, adpick.items)
    : [...coupang.items, ...adpick.items];
  const errors = [coupang.error, adpick.error].filter(Boolean);
  // Coupang may be unavailable while ADPICK has successfully searched and
  // returned zero relevant items. Provider-local success must not be lost by
  // the historical Coupang-only "from" response field.
  const freshAnswered = [coupang, adpick].some(r => r.from === 'api' || r.from === 'cache');

  /*
   * ★ 어느 공급원도 응답하지 못했는가 (2026-09-13 감사 후속 P2).
   *
   *   api·cache·stale-cache 는 «물어봤고 답을 받았다» 는 뜻이다(0건이어도).
   *   둘 다 'none' 이고 오류가 있으면 결과가 없는 게 아니라 확인하지 못한 것이다.
   *   예전에는 이 둘을 구분하지 않아 /api/search 가 전면 장애를 200 [] 로 답했고,
   *   화면은 «검색 결과가 없어요» 를 띄웠다.
   */
  const answered = r => r.from === 'api' || r.from === 'cache' || r.from === 'stale-cache';
  const failed = !items.length && errors.length > 0 && !answered(coupang) && !answered(adpick);

  return {
    items,
    errors,
    from: coupang.from || 'none',
    blocked: !!coupang.blocked,
    mismatch: !items.length && !!(coupang.mismatch || adpick.mismatch),
    freshAnswered,
    providerSources: { coupang: coupang.from || 'none', adpick: adpick.from || 'none' },
    providerBlocked: { coupang: !!coupang.blocked, adpick: !!adpick.blocked },
    failed
  };
}

/**
 * 이 응답을 "오늘 관측한 가격"으로 기록해도 되는가.
 *
 *   api         — 방금 받아왔다. 기록한다.
 *   cache       — 6시간 이내에 받아둔 값이다. 하루 한 번 스냅샷에는 충분하다.
 *   stale-cache — 쿠팡을 못 불러서 꺼낸 옛날 값이다. 기록하면 안 된다.
 *   none        — 데이터가 없다.
 *
 * stale-cache 를 기록하면 "오늘 이 가격이었다"는 거짓 기록이 남는다.
 * 차트에는 값이 변하지 않은 평평한 선으로 보이는데, 실제로는 확인조차 못 한
 * 날이다. 그 위에서 역대 최저가·30일 평균·알림 판정이 전부 굴러간다.
 */
function isRecordableSource(from) {
  return from === 'api' || from === 'cache';
}

/**
 * Channel canary is intentionally search-response-only: search results show
 * tagged URLs to genuine users, but existing products/price_history rows stay
 * untouched until all writers and the partner report have been verified.
 */
function isChannelCanaryProduct(it) {
  if (!it || it.mall !== '쿠팡'
      || process.env.COUPANG_CHANNEL_ROLLOUT !== '1'
      || process.env.COUPANG_CHANNEL_MODE !== 'canary') return false;
  const subId = String(process.env.COUPANG_CHANNEL_SUBID || '').trim();
  return !!subId && require('./_coupang').linkHasChannel(it.link, subId);
}

function recordableNonCanary(it, batchFrom = 'api') {
  return isRecordableSource(it._source || batchFrom) && !isChannelCanaryProduct(it);
}

/* ------------------------------------------------------------------ *
 *  가격 저장
 *
 *  두 테이블은 역할이 다르다. 섞으면 안 된다.
 *
 *    price_history — "그날 쿠팡이 이 값을 줬다"는 관측 기록.
 *                    값이 값의 꼴을 갖췄으면 이상해 보여도 남긴다.
 *                    남겨야 다음 관측에서 확인(corroboration)이 가능하고,
 *                    무슨 일이 있었는지 나중에 볼 수 있다.
 *    products      — 사용자에게 "현재가"로 보여줄 값.
 *                    앞뒤가 맞는 관측만 여기까지 올라온다.
 *
 *  이 구분이 없어서 34,500원짜리 노트북 필름의 현재가가 1,528,000원이 된
 *  적이 있다(product_id=9579684471, 2026-07-30).
 * ------------------------------------------------------------------ */

/** 확인용 직전 관측을 찾을 때 몇 개 행까지 훑을지. pid 100개 × 여유. */
const PREV_LOOKUP_ROWS = 2000;
/** product_id in(...) 한 번에 넣을 개수. URL 길이 때문에 나눠 보낸다. */
const PREV_CHUNK = 100;

/*
 * item_id / vendor_item_id 컬럼 존재 여부.
 *
 * supabase/2026-08-price-accuracy.sql 을 아직 안 돌린 환경에서도 저장이
 * 통째로 실패하면 안 된다. 한 번 없다고 확인되면 그 뒤로는 빼고 보낸다.
 * (check-alerts.js 의 alerts.sent_at 처리와 같은 방식)
 */
let itemIdColumns = true;

/*
 * price_history.vendor_item_id 존재 여부. products 쪽(itemIdColumns)과 별개다 —
 * 두 마이그레이션이 다른 파일이라 한쪽만 적용된 환경이 있을 수 있다.
 */
let historyVidColumn = true;

/*
 * ★ 컬럼이 «없을» 때만 참이다 (2026-09-13 감사).
 *   예전 정규식은 "schema cache" 만 봐도 참이라, DB 일시 장애 한 번에 itemIdColumns ·
 *   historyVidColumn · historySourceColumn 이 프로세스 끝까지 꺼졌다. 수집기는 한 프로세스로
 *   최대 50분을 돌므로, 그 뒤 모든 products 저장에서 item_id/vendor_item_id 가 빠지고
 *   옵션 교체 감지가 멈췄다.
 */
function missingColumn(msg) {
  return require('./_dberror').isMissingColumn(msg);
}

/**
 * [{productId, mall}] → 직전 관측 Map<"pid|mall", {price, observedAt, vendorItemId}>
 *
 * ★ 가격과 옵션 식별자를 반드시 같은 행에서 가져온다.
 *
 *   예전에는 여기서 price 만 읽고, 비교에 쓸 vendorItemId 는 loadStoredVendorIds()
 *   로 products 에서 따로 가져왔다. 그런데 products 는 오늘 이미 갱신됐을 수
 *   있으므로 "가격은 어제 것, 옵션은 오늘 것" 을 비교하게 된다. 그러면 판정이
 *   양쪽으로 다 틀린다.
 *
 *     어제 vid=111 @60,000 / 오늘 1회차 vid=222 @55,000 저장 (products→222)
 *       · 오늘 2회차 vid=222 @20,000  → 실제로는 111→222 교체인데 222=222 로 보여
 *                                       교체 감지가 꺼지고 오염값이 현재가가 된다
 *       · 오늘 2회차 vid=111 @20,000  → 실제로는 같은 옵션인데 222≠111 로 보여
 *                                       정상 인하가 보류된다
 *
 *   비교 대상 두 값(가격·옵션)은 같은 관측 행에서 나와야 한다. products 는
 *   "지금 카탈로그가 대표로 들고 있는 옵션" 일 뿐 과거 관측의 대체물이 아니다.
 *
 * "직전"에서 오늘 행은 뺀다. /api/search 는 같은 상품을 하루에도 여러 번
 * 저장하는데, 오늘 이미 들어간 행을 직전 값으로 삼으면 자기 자신과 비교하게
 * 되어(ratio≈1) 검증이 무력해진다. 오늘 한 번 잘못 들어간 값이 그 뒤의
 * 모든 저장을 통과시키는 통로가 된다.
 *
 * ★ 그 "오늘 이전" 경계를 recorded_date 라벨로 자르면 안 된다.
 *
 *   라벨은 운영 DB 가 recorded_at 을 UTC 로 잘라 넣는 값이다
 *   (api/_price.js kstToday 주석의 실측 참고). 수집 크론이 도는
 *   KST 00~09시는 UTC 로 아직 어제라, 그 시각에 today(KST) 로 라벨을 자르면
 *       recorded_date < '2026-08-23'
 *   이 오늘 새벽에 방금 쓴 행(라벨 '2026-08-22')까지 포함한다. 바로 위
 *   주석이 막으려던 자기 자신과의 비교가 그대로 일어나고, 하필 그 시간대가
 *   일일 수집(KST 01·03·06시) 전체다 — 즉 방어가 상시 무력화돼 있었다.
 *
 *   절대 시각(recorded_at)으로 자르면 라벨이 어느 시간대로 잘리든 정확하다.
 *   운영 price_history 15,155행 전부에 recorded_at 이 있다(결측 0건).
 */
async function loadPrevObservations(keys, today) {
  const pids = [...new Set(keys.map(k => k.productId))].filter(Boolean);
  const prev = new Map();

  const todayStart = kstDayStartUtc(today);
  if (!todayStart) {
    // 경계를 못 만들면 검증 없이 저장한다 (조회 실패와 같은 취급).
    console.warn(`[save] 기준 날짜가 이상해 직전 관측을 찾지 못했습니다(검증 생략): ${today}`);
    return prev;
  }

  /* 한 행을 맵에 넣는다 — (상품|몰)마다 «가장 최근» 한 행. RPC 경로와 조각 조회가 같은 규칙을 쓴다. */
  const note = r => {
    const k = `${r.product_id}|${r.mall}`;
    const cur = prev.get(k);
    // 정렬도 비교도 절대 시각으로 한다 (라벨은 하루 어긋날 수 있다).
    const at = String(r.recorded_at || r.recorded_date || '');
    if (!cur || at > String(cur.observedAt)) {
      prev.set(k, {
        price: r.price,
        recordedDate: r.recorded_date,
        observedAt: r.recorded_at || r.recorded_date,
        /*
         * 이 가격이 어느 옵션의 값이었는지. 비교는 반드시 이 값으로 한다.
         *
         * '__LEGACY__' 는 마이그레이션이 "link 에서도 식별자를 못 뽑았다" 고
         * 표시해 둔 값이라 옵션 비교의 근거가 될 수 없다. 빈 값으로 눕히고
         * link 폴백에 맡긴다 (그쪽도 결국 빈 문자열이 나온다).
         */
        vendorItemId: vendorIdOf({
          vendor_item_id: r.vendor_item_id === '__LEGACY__' ? '' : r.vendor_item_id,
          link: r.link
        })
      });
    }
  };

  // 계열당 한 행 RPC 가 되면 그것으로 끝. 중간에 실패하면 이미 넣은 행 위에 조각 조회를 더한다(최신이 이긴다).
  if (await loadPrevViaRpc(pids, todayStart, note).catch(() => false)) return prev;

  /*
   * link 도 받는다. price_history 의 옛 행은 vendor_item_id 가 비어 있거나
   * '__LEGACY__' 인데, 같은 행의 link 에는 처음부터 식별자가 들어 있다.
   * 읽을 때 뽑아 쓰면 백필을 기다리지 않고 옵션 교체 감지가 옛 행에도 적용된다
   * (_price.vendorIdOf 와 같은 규칙 — 컬럼 우선, 없으면 link).
   */
  const BASE_COLS = 'product_id, mall, price, recorded_date, recorded_at, link';

  for (let i = 0; i < pids.length; i += PREV_CHUNK) {
    const chunk = pids.slice(i, i + PREV_CHUNK);
    const ask = cols => supabase
      .from('price_history')
      .select(cols)
      .in('product_id', chunk)
      .lt('recorded_at', todayStart)
      .order('recorded_at', { ascending: false })
      .limit(PREV_LOOKUP_ROWS);

    let { data, error } = await ask(
      historyVidColumn ? `${BASE_COLS}, vendor_item_id` : BASE_COLS);

    /*
     * price_history.vendor_item_id 는 2026-08-vendor-identity.sql 에서 생긴다.
     * 아직 안 돌린 환경에서 이 컬럼 때문에 조회가 통째로 실패하면, 위 catch 가
     * 빈 Map 을 돌려주어 가격 검증이 조용히 전부 꺼진다 — 컬럼 하나 때문에
     * 0원·급변 방어까지 잃는 것은 과하다. 한 번 없다고 확인되면 빼고 간다.
     * (options 교체 감지만 못 하고 나머지 검증은 그대로 돈다)
     */
    if (error && historyVidColumn && missingColumn(error.message)) {
      historyVidColumn = false;
      console.warn('[save] price_history.vendor_item_id 컬럼 없음 — 옵션 교체 감지 없이 계속합니다 '
        + '(supabase/2026-08-vendor-identity.sql 을 실행하면 켜집니다).');
      ({ data, error } = await ask(BASE_COLS));
    }
    if (error) {
      // 직전 값을 못 읽으면 검증 없이 저장한다. 저장 자체를 막는 것보다는 낫다.
      console.warn(`[save] 직전 관측 조회 실패(검증 생략): ${error.message}`);
      return prev;
    }
    (data || []).forEach(note);
  }
  return prev;
}

/*
 * 직전 관측을 DB 안에서 «계열당 한 행» 으로 고른다 (2026-10-21).
 *
 * 위 조각 조회는 상품 100개마다 과거 행을 최대 2,000개(링크 포함)까지 받아 JS 에서 최신 한 행만 골랐다.
 * 운영 Neon 실측(KST 10-21): 그날 저장된 4,456개 상품의 직전 관측에 과거 행 68,199개 · 18.5MB 가 필요했는데,
 * 계열당 한 행이면 5,290행 · 1.4MB 다(Neon Free 공용망 전송 월 5GB). 기록이 매일 쌓여 차이는 계속 커진다.
 * 2,000행 상한에 걸리면 오래 안 잡힌 상품의 직전 값을 놓치던 문제도 없어진다.
 * price_history_prior_obs(supabase/2026-10-04-price-history-prior-obs.sql)는 계열(상품·몰·옵션)마다 p_before
 * 이전 최신 한 행을 준다 — 그중 (상품|몰) 최신을 호출부의 note 가 고르므로 예전 규칙과 같다.
 * 함수가 없거나 실패하거나 배열이 아니면 false → 호출부가 예전 조각 조회로 간다(동작 동일).
 */
const PRIOR_RPC_CHUNK = 400;   // 계열은 상품당 1~2개 — PostgREST·어댑터의 1,000행 상한 아래로
let priorRpcMissing = false;
async function loadPrevViaRpc(pids, todayStart, note) {
  if (priorRpcMissing || process.env.SEOSA_PREV_OBS_RPC === '0') return false;
  for (let i = 0; i < pids.length; i += PRIOR_RPC_CHUNK) {
    const { data, error } = await supabase.rpc('price_history_prior_obs', {
      p_ids: pids.slice(i, i + PRIOR_RPC_CHUNK), p_before: todayStart, p_since: '2000-01-01T00:00:00Z'
    });
    if (error) {
      if (/could not find|does not exist|schema cache|PGRST202|42883/i.test(`${error.code || ''} ${error.message || ''}`)) {
        priorRpcMissing = true;
      }
      return false;
    }
    if (!Array.isArray(data)) return false;
    data.forEach(note);
  }
  return true;
}

/*
 * loadStoredVendorIds() 는 지웠다.
 *
 * products 에서 "지금 카탈로그의 대표 옵션" 을 읽어 와 가격 검증의 직전 옵션으로
 * 쓰던 함수다. 그 값은 오늘 이미 갱신됐을 수 있어서, 어제 가격과 오늘 옵션을
 * 비교하게 만들었다 (loadPrevObservations 주석의 실측 시나리오 참고).
 * 이제 직전 관측은 price_history 한 행에서 가격과 옵션을 함께 가져온다.
 *
 * products upsert 는 이 값을 쓰지 않는다 — catalogRows 가 vendorIdOf(it) 로
 * 이번 관측에서 직접 뽑는다. 컬럼이 없는 환경 처리도 upsertProducts 가
 * 자체적으로 한다. 그래서 남길 자리가 없다.
 */

/**
 * products.mall_label 존재 여부 (supabase/2026-08-mall-label.sql).
 * ADPICK 상품의 cp_name 기반 표시 이름을 담는 컬럼이다. 마이그레이션 전
 * 환경에서도 저장 자체는 실패하면 안 되므로, item_id/vendor_item_id와 같은
 * 방식으로 컬럼이 없다고 확인되면 그 뒤로는 빼고 보낸다.
 */
let mallLabelColumn = true;

/**
 * price_history.source 존재 여부 (supabase/2026-09-01-price-history-source.sql).
 *
 * ★ 마이그레이션 적용 전에 코드가 먼저 배포돼도 가격 저장이 죽으면 안 된다.
 *   products 쪽 mall_label / item_id 와 같은 방식으로, 컬럼이 없다고 확인되면
 *   그 뒤로는 빼고 보낸다. 그래서 SQL 과 코드의 배포 순서를 맞출 필요가 없다.
 */
let historySourceColumn = true;

/**
 * price_history upsert. source 컬럼이 없는 환경이면 빼고 재시도한다.
 *
 * onConflict 는 실제 활성 UNIQUE 와 반드시 일치해야 한다 — 아래 호출부 주석
 * (2026-08-14 사고) 참고. 여기서 키를 바꾸지 않는다.
 *
 * @returns {string|null} 오류 메시지. 성공이면 null.
 */
async function upsertHistory(rows) {
  const candidate = historySourceColumn
    ? rows
    : rows.map(r => { const { source, ...rest } = r; return rest; });   // eslint-disable-line no-unused-vars

  const { error } = await supabase.from('price_history').upsert(
    candidate, { onConflict: 'product_id,mall,vendor_item_id,recorded_date' }
  );
  if (!error) return null;
  if (!missingColumn(error.message) || !historySourceColumn) return error.message;

  historySourceColumn = false;
  console.warn('[save] price_history.source 컬럼 없음 — 해당 값 없이 저장합니다 '
    + '(supabase/2026-09-01-price-history-source.sql 을 실행하면 켜집니다).');
  return upsertHistory(rows);
}

/*
 * products upsert — 빈 mall_label 은 «모른다» 이지 «지운다» 가 아니다 (2026-10-09).
 *
 *   on conflict do update 는 보낸 컬럼을 전부 덮는다. 수집기가 ADPICK 판매처를 잃은
 *   채 mall_label: '' 을 보내던 동안, 검색이 저장해 둔 판매처 이름이 매 수집마다
 *   지워졌다(운영 최근 ADPICK 1,000행 전부 빈 값). 그래서 이름이 빈 행은 그 컬럼을
 *   아예 보내지 않는다 — 기존 행은 값을 지키고, 새 행은 컬럼 기본값('')을 받는다.
 *   한 요청 안에서 행마다 컬럼을 달리 보낼 수 없으므로 두 묶음으로 나눈다.
 */
async function upsertProducts(rows) {
  const labeled = rows.filter(r => r.mall_label);
  const unlabeled = rows.filter(r => !r.mall_label).map(r => {
    const { mall_label, ...rest } = r;   // eslint-disable-line no-unused-vars
    return rest;
  });
  for (const batch of [labeled, unlabeled]) {
    if (!batch.length) continue;
    const msg = await upsertProductBatch(batch);
    if (msg) return msg;
  }
  return null;
}

/** item_id/vendor_item_id/mall_label 을 붙여 upsert 하고, 컬럼이 없으면 하나씩 빼며 재시도한다. */
async function upsertProductBatch(rows) {
  let candidate = rows;
  if (!mallLabelColumn) {
    candidate = candidate.map(r => {
      const { mall_label, ...rest } = r;   // eslint-disable-line no-unused-vars
      return rest;
    });
  }
  if (!itemIdColumns) {
    candidate = candidate.map(r => {
      const { item_id, vendor_item_id, ...rest } = r;   // eslint-disable-line no-unused-vars
      return rest;
    });
  }

  const { error } = await supabase.from('products').upsert(candidate, { onConflict: 'product_id,mall' });
  if (!error) return null;
  if (!missingColumn(error.message)) return error.message;

  if (mallLabelColumn) {
    mallLabelColumn = false;
    console.warn('[save] products.mall_label 컬럼 없음 — 해당 값 없이 저장합니다 '
      + '(supabase/2026-08-mall-label.sql 을 실행하면 켜집니다).');
    return upsertProductBatch(rows);
  }
  if (itemIdColumns) {
    itemIdColumns = false;
    console.warn('[save] products.item_id / vendor_item_id 컬럼 없음 — 해당 값 없이 저장합니다.');
    return upsertProductBatch(rows);
  }
  return error.message;
}

/**
 * ADPICK 임시 사진 → Storage 원본 캐시 (api/_imagecache.js).
 *
 * 수집기만 opts.cacheImages 로 켠다. 검색·AI 경로는 사용자 응답을 기다리게 하므로
 * 부르지 않는다. 관측치의 freshImage(이번 응답의 photo)만 쓰므로 API 호출은 늘지 않는다.
 * 원장 쓰기가 끝난 뒤에 돌고, 실패하면 row.image 를 그대로 둔다 — 절대 throw 하지 않는다.
 */
async function applyImageCache(rows, observations, opts, label) {
  if (!opts.cacheImages || !ImageCache.enabled()) return;
  try {
    const fresh = new Map();
    for (const it of observations || []) {
      if (it && it.mall === ADPICK_MALL && it.freshImage) fresh.set(it.productId, it.freshImage);
    }
    const items = rows
      .filter(r => r.mall === ADPICK_MALL && fresh.has(r.product_id))
      .map(r => ({ productId: r.product_id, currentImage: r.image, freshImage: fresh.get(r.product_id) }));
    if (!items.length) return;
    const { urls, stats } = await ImageCache.cacheImages(items, { storage: supabase.storage });
    for (const r of rows) if (urls.has(r.product_id)) r.image = urls.get(r.product_id);
    if (stats.attempted) {
      console.log(`[imagecache${label ? ':' + label : ''}] 후보 ${stats.candidates} · 시도 ${stats.attempted}`
        + ` · 저장 ${stats.saved} · 실패 ${stats.failed} · 보류 ${stats.skipped} ${JSON.stringify(stats.reasons)}`);
    }
  } catch (e) {
    console.warn(`[imagecache] 건너뜀 (가격 저장은 계속): ${String(e && e.message || e).slice(0, 120)}`);
  }
}

/**
 * 관측한 가격들을 검증해서 저장한다.
 *
 * @param {Array} observations
 *   productId, mall, title, keyword, price(원본 그대로), oprice, savePct,
 *   link, image, itemId, vendorItemId
 * @param {object} opts
 *   label      로그에 붙일 이름 (보통 키워드)
 *   updateCatalog  products 를 갱신할지. false 면 price_history 만 남긴다.
 *   source     이 관측을 만든 경로. price_history.source 에 그대로 들어간다.
 *              'collect' | 'cron' | 'search' | 'ai' | 'import'
 *              (supabase/2026-09-01-price-history-source.sql 참고)
 *
 *              ★ 이 값은 "이 행을 마지막으로 쓴 경로" 이지 "이 상품을 누가
 *                확보했는가" 가 아니다. 같은 상품이 같은 날 두 경로에서
 *                기록되면 UNIQUE 로 뒤 쓰기가 앞 행을 덮기 때문이다.
 *                수집기 성과의 근거는 price_job_state 쪽이다 — 마이그레이션
 *                파일의 "이 컬럼만으로는 완전하지 않다" 절에 근거를 적어 두었다.
 *
 * @returns {{saved, recorded, rejected, suspect, optionMismatch, errors}}
 */
async function recordPrices(observations, opts = {}) {
  const label = opts.label || '';
  const source = opts.source || '';
  const updateCatalog = opts.updateCatalog !== false;
  const errors = [];

  const nowDate = opts.now instanceof Date ? opts.now : new Date();
  const now = nowDate.toISOString();
  /*
   * 이 today 는 "KST 로 오늘" 이고, 아래 두 곳에 쓰인다.
   *
   *   ① loadPrevObservations(keys, today)  — 직전 관측 경계. 실제로 효력이 있다.
   *   ② historyRows.recorded_date          — DB 트리거가 같은 값을 다시 계산한다.
   *
   * ★ ②의 최종 값을 정하는 것은 DB 다. price_history 에는 트리거
   *   trg_recorded_date (BEFORE INSERT OR UPDATE) 가 걸려 있고, 함수
   *   set_recorded_date() 가 recorded_at 에서 날짜를 다시 뽑아 덮어쓴다.
   *
   *   2026-08-27 이전에는 그 함수가 `NEW.recorded_at::DATE` 였다. recorded_at
   *   은 timestamptz 라 ::date 가 세션 TimeZone(Supabase 기본 UTC)을 따르고,
   *   그래서 KST 새벽 수집분이 통째로 어제 라벨을 달았다 (운영 17,557행 중
   *   9,040행). supabase/2026-08-27-recorded-date-kst.sql 이 그 표현식을
   *   (recorded_at AT TIME ZONE 'Asia/Seoul')::date 로 바꾼다 — 그 뒤로는
   *   트리거가 계산하는 값과 여기서 보내는 kstToday() 값이 같아진다.
   *
   *   ★ 그래도 라벨을 판정 근거로 쓰지 말 것. 마이그레이션 이전에 쌓인
   *   9,040행은 UTC 라벨을 그대로 달고 있고 보정하지 않는다(그 파일의
   *   "기존 데이터" 절 참고). 그래서 "KST 로 며칠 관측분인가" 는 라벨이 아니라
   *   recorded_at 을 본다(_price.observedKstDate / kstDayStartUtc). 그 경로는
   *   마이그레이션 전후 어느 쪽 데이터에도 똑같이 맞는다.
   *
   * recorded_at 은 UTC 인스턴트 그대로 둔다. 달력 하루의 경계만 KST 로 잡는다.
   */
  const today = kstToday(nowDate);

  // 같은 배치 안에서 키가 겹치면 upsert 가 통째로 실패한다. 먼저 접는다.
  const byKey = new Map();
  for (const it of observations || []) {
    if (!it || (source === 'search' && isChannelCanaryProduct(it))) continue;
    /*
     * product_id 에 상품명을 넣는 폴백은 없앴다.
     *
     * 예전에는 `it.productId || it.title` 이었다. 그러면 상품명이 그대로
     * 기본키가 되어, 이름이 같은 다른 상품이 한 행으로 합쳐지고 가격이
     * 서로를 덮어쓴다. 실제로 price_drop_top 에 product_id 가
     * "미스터빈 크라프트 드립백 봉투" 인 행이 남아 있다.
     * 식별자가 없으면 저장하지 않는 게 맞다.
     */
    if (!it.productId || !it.title || !it.mall) continue;

    /*
     * 배치 안 중복 접기 — vendor_item_id 도 키에 포함한다.
     *
     * price_history 의 UNIQUE 가 (pid, mall, vid, recorded_date) 라서, 같은
     * 상품 페이지의 옵션이 여러 개 오면 옵션별로 독립된 행이 남아야 한다.
     * 여기서 (pid, mall) 로만 접으면 옵션 하나만 살아남아 DB 에 나가고
     * 나머지는 관측 사실이 사라진다.
     *
     * 값이 비면 빈 문자열로 둔다 (DB 컬럼도 NOT NULL DEFAULT '' 이라 동일).
     */
    /*
     * ★ 저장할 때와 똑같은 방법으로 vid 를 구해야 한다.
     *   historyRows 는 vendorIdOf(it) 로 저장하는데(컬럼이 비면 link 에서 뽑는다),
     *   여기서 it.vendorItemId 만 보면 "호출부가 필드를 안 채웠지만 link 에는
     *   서로 다른 vid 가 들어 있는" 두 옵션이 같은 키로 접혀 한 건이 사라진다.
     *   접기 키와 저장 키는 반드시 같은 함수로 구해야 한다.
     */
    const vid = vendorIdOf(it);
    const key = `${it.productId}|${it.mall}|${vid}`;
    const seen = byKey.get(key);
    /*
     * 겹치면 싼 쪽을 남긴다. "마지막에 온 것이 이긴다"가 아니다.
     *
     * 같은 vid 안에서 같은 상품이 두 번 들어오는 경우다. 순서에 기대지 않는다 —
     * 예전에 이 규칙이 없어서 39,900원짜리 커튼이 75,000원으로 저장된 적이 있다.
     */
    if (seen) {
      const a = parsePrice(seen.price);
      const b = parsePrice(it.price);
      if (!(b && (!a || b < a))) continue;
    }
    byKey.set(key, it);
  }
  const uniq = [...byKey.values()];
  if (!uniq.length) return {
    saved: 0, recorded: 0, recordedKeys: [], rejected: 0, suspect: 0,
    optionMismatch: 0, errors
  };

  const keys = uniq.map(it => ({ productId: it.productId, mall: it.mall }));
  const prevMap = await loadPrevObservations(keys, today);

  const historyRows = [];
  const catalogRows = [];
  // 원장(price_history) 쓰기가 실패했는가. 아래 카탈로그 upsert 의 전제조건이다.
  let historyFailed = false;
  let rejected = 0;
  let suspect = 0;
  let optionMismatch = 0;

  for (const it of uniq) {
    /*
     * 수집기가 추적 대상 옵션을 알고 있으면 저장 직전에 다시 검증한다.
     * 상품 페이지(productId)가 같아도 판매 옵션(vendorItemId)이 다르면 가격
     * 곡선이 오염되므로, 다른 옵션의 관측은 history/products 모두에 쓰지 않는다.
     * targetVendorItemId를 보내지 않는 기존 검색·AI 경로에는 영향이 없다.
     */
    const wantVid = String(it.targetVendorItemId || '');
    if (wantVid) {
      const gotVid = vendorIdOf(it);
      if (gotVid !== wantVid) {
        optionMismatch++;
        console.warn(`[save${label ? ':' + label : ''}] OPTION_MISMATCH`
          + ` productId=${it.productId}`
          + ` targetVendorItemId=${wantVid}`
          + ` responseVendorItemId=${gotVid || '(없음)'}`
          + ` price=${it.price} mall=${it.mall}`
          + ' — 다른 판매 단위의 가격이라 저장하지 않습니다.');
        continue;
      }
    }

    const k = `${it.productId}|${it.mall}`;
    const prevObs = prevMap.get(k);
    /*
     * 직전 관측은 price_history 한 행에서 통째로 가져온다 — 가격도, 옵션도.
     * vendorMap(products) 을 여기 섞지 않는다. 그건 "지금 카탈로그의 대표 옵션"
     * 이라 시점이 다르고, 섞으면 옵션 교체 판정이 양방향으로 틀린다
     * (loadPrevObservations 주석의 실측 시나리오 참고).
     */
    const prev = prevObs
      ? { price: prevObs.price, observedAt: prevObs.observedAt, vendorItemId: prevObs.vendorItemId || '' }
      : null;

    /*
     * 이번 관측의 옵션도 저장할 때와 같은 방법으로 구한다.
     * historyRows / catalogRows 는 vendorIdOf(it) 로 저장하므로(컬럼이 비면
     * link 에서 뽑는다), 판정만 it.vendorItemId 를 보면 호출부가 필드를 안
     * 채운 경우에 교체 감지가 조용히 꺼진다.
     */
    const verdict = classifyPrice(it.price, prev, { vendorItemId: vendorIdOf(it) });

    if (verdict.status === 'invalid') {
      rejected++;
      console.warn(`[save${label ? ':' + label : ''}] 저장 거부 — ${verdict.reason}`
        + ` (${it.mall} ${it.productId} ${String(it.title).slice(0, 30)})`);
      continue;
    }

    // 관측 사실은 남긴다. 이 값이 남아 있어야 다음 관측에서 확인이 된다.
    // vendor_item_id / item_id 는 catalogRows 와 같은 방식으로 link 폴백까지
    // 거쳐 채운다. 없으면 옵션별 이력 체인이 시작되지 않아 price_drop_top 뷰가
    // "vid 별 파티션" 을 만들지 못한다.
    historyRows.push({
      product_id: it.productId,
      mall: it.mall,
      title: it.title,
      price: verdict.price,
      link: it.link || '',
      recorded_at: now,
      recorded_date: today,
      item_id: itemIdOf(it),
      vendor_item_id: vendorIdOf(it),
      // 호출부가 안 넘기면 빈 문자열. 컬럼이 없는 환경은 upsertHistory 가 뺀다.
      source
    });

    if (verdict.status === 'suspect') {
      suspect++;
      console.warn(`[save${label ? ':' + label : ''}] 현재가 보류 — ${verdict.reason}`
        + ` (${it.mall} ${it.productId} ${String(it.title).slice(0, 30)})`
        + ' — price_history 에는 기록했고, 다음 수집에서 같은 값이 다시 나오면 현재가로 반영됩니다.');
      continue;
    }

    if (!updateCatalog) continue;

    // 정가와 할인율은 넘어온 값을 그대로 믿지 않고 확정된 판매가에서 다시 만든다.
    // (호출부마다 계산 시점이 달라 lprice 와 어긋난 savePct 가 저장될 수 있다)
    const rawOprice = parsePrice(it.oprice) || 0;
    const oprice = rawOprice > verdict.price ? rawOprice : verdict.price;
    catalogRows.push({
      product_id: it.productId,
      mall: it.mall,
      keyword: it.keyword || '',
      title: it.title,
      lprice: verdict.price,
      link: it.link || '',
      image: it.image || '',
      oprice,
      save_pct: discountPct(verdict.price, oprice),
      /*
       * 이 값을 언제 확인했는지.
       *
       * 예전 upsert 는 collected_at 을 보내지 않았다. on conflict do update 는
       * 보낸 컬럼만 건드리므로, 이미 있는 행은 처음 등록된 날짜를 영원히
       * 유지했다. 프론트가 카드에 찍는 "M/D 수집 기준"이 실제 확인 시점이
       * 아니라 최초 등록일이었다는 뜻이다.
       */
      collected_at: now,
      // 호출부가 안 넘겼으면 link 에서 뽑는다. 쿠팡 제휴 링크에는 항상 들어 있다.
      item_id: itemIdOf(it),
      vendor_item_id: vendorIdOf(it),
      // ADPICK cp_name 기반 표시 이름. 쿠팡 등 다른 몰은 빈 문자열이고,
      // toClientProduct가 빈 값이면 mall(raw)로 폴백한다.
      mall_label: it.mallLabel || ''
    });
  }

  if (historyRows.length) {
    /*
     * onConflict 는 실제 활성 UNIQUE 와 반드시 일치해야 한다.
     * 매칭되는 UNIQUE 가 없으면 Postgres 가 42P10 으로 거부하고, 그러면
     * search / cron / GH Actions 수집기의 모든 가격 쓰기가 통째로 실패한다.
     * (2026-08-14 에 정확히 이 상황이 났었다 — 그 사고 이후에
     *  price_history_pid_mall_vid_date_key (pid, mall, vid, recorded_date)
     *  를 도입해 지금 활성 상태이므로 그 키를 대상으로 삼는다)
     */
    const msg = await upsertHistory(historyRows);
    if (msg) {
      errors.push(`price_history: ${msg}`);
      historyFailed = true;
    }
  }

  /*
   * products 는 (pid, mall) 로 한 행이다 (supabase/2026-08-products-unique-restore.sql).
   * 배치 단계에서는 vid 별로 관측을 나눠 두었으므로 catalogRows 에 같은
   * (pid, mall) 이 여러 번 있을 수 있다. 이 상태로 upsert 를 보내면
   * "ON CONFLICT DO UPDATE command cannot affect row a second time" 로 배치가
   * 통째로 실패한다. 여기서 최저가만 남기고 접는다 (앞서 price_history 처럼
   * 순서에 의존하지 않는 접기).
   */
  const catalogByPidMall = new Map();
  for (const row of catalogRows) {
    const k = `${row.product_id}|${row.mall}`;
    const cur = catalogByPidMall.get(k);
    if (!cur || row.lprice < cur.lprice) {
      // 이긴 행에 판매처 이름이 없으면 진 행의 이름을 물려받는다 (같은 pid+mall 이다).
      catalogByPidMall.set(k, cur && !row.mall_label && cur.mall_label ? { ...row, mall_label: cur.mall_label } : row);
    } else if (!cur.mall_label && row.mall_label) {
      catalogByPidMall.set(k, { ...cur, mall_label: row.mall_label });
    }
  }
  const catalogUpsertRows = [...catalogByPidMall.values()];

  /*
   * ★ 원장(price_history) 쓰기가 실패했으면 카탈로그도 쓰지 않는다.
   *
   *   두 upsert 는 한 트랜잭션이 아니다. 예전에는 앞쪽이 실패해도 그대로
   *   products 를 썼다. 그러면 lprice 와 collected_at 은 "방금 확인했다"고
   *   말하는데 그 가격을 받치는 관측 기록은 없는 행이 남는다.
   *
   *   2026-08-27 운영 DB 실측: ADPICK 179행 중 10행이 정확히 그 상태였다 —
   *   검색어 "여행용 캐리어", recorded_at 2026-08-26T18:11:46.721Z 배치 하나에서
   *   products 는 10행이 다 들어갔고 price_history 는 0행이다. 나머지 22개
   *   배치는 전부 1:1 로 맞는다(동시 검색이 겹친 순간의 일시 오류로 보인다).
   *
   *   그 행은 isDisplayable 을 live 로 통과해 화면에 현재가로 찍히지만,
   *     · 가격 이력 차트가 비고
   *     · todayDropConfirmed 가 근거를 찾지 못해 시세판에 오르지 못하고
   *     · 다음 수집의 classifyPrice 가 비교할 prev 를 못 찾아
   *       옵션 교체 · SUSPECT_RATIO 감지가 그 상품에서만 조용히 꺼진다.
   *
   *   원장에 없는 가격을 현재가로 내보내지 않는다 — 이 파일이 곳곳에서 지키는
   *   "근거가 있을 때만 통과시킨다" 와 같은 방향이다. 새 상품이면 이번 회차에
   *   저장되지 않을 뿐이고(검색 응답은 API 결과를 그대로 보여 준다), 기존
   *   상품이면 마지막으로 원장에 남은 가격을 유지한다. 둘 다 다음 수집이 복구한다.
   *
   *   반대 순서(원장은 성공, 카탈로그만 실패)는 그대로 둔다. 그건 가격을
   *   과장하지 않고, price_drop_top 이 products 를 inner join 하므로 화면에도
   *   새지 않는다.
   */
  if (catalogUpsertRows.length && historyFailed) {
    console.error(
      `[save${label ? ':' + label : ''}] ★ price_history 쓰기가 실패해 products ${catalogUpsertRows.length}행도 건너뜁니다`
      + ' — 원장 없는 현재가를 남기지 않기 위해서입니다. 다음 수집에서 다시 시도됩니다.'
    );
  } else if (catalogUpsertRows.length) {
    await applyImageCache(catalogUpsertRows, observations, opts, label);
    const msg = await upsertProducts(catalogUpsertRows);
    if (msg) errors.push(`products: ${msg}`);
  }

  if (errors.length) console.error(`[save${label ? ':' + label : ''}]`, errors.join(' | '));

  return {
    saved: errors.length ? 0 : catalogUpsertRows.length,
    recorded: errors.length ? 0 : historyRows.length,
    /*
     * 실제로 price_history 에 남은 상품 키 ("product_id|mall", 중복 제거).
     *
     * ★ 왜 필요한가 (2026-09-01)
     *   수집기가 "오늘 이 상품의 가격을 확보했다" 를 판정하는 유일한 근거다.
     *   호출 응답에 상품이 나왔다는 것만으로는 부족하다 — 그 뒤에
     *     · classifyPrice 가 값을 거부하거나(rejected)
     *     · price_history upsert 자체가 실패할 수 있다
     *   이 둘은 원장에 가격이 남지 않으므로 확보가 아니다.
     *
     *   suspect 는 여기에 포함된다. 값이 급변해 products 현재가 반영만
     *   보류했을 뿐 price_history 에는 정상적으로 기록되기 때문이다.
     *
     *   ★ 판정 기준은 errors 전체가 아니라 historyFailed 다 (2026-09-01 감사).
     *
     *     errors 에는 price_history 오류와 products 오류가 함께 담긴다.
     *     errors.length 로 판정하면 "원장은 성공했는데 카탈로그만 실패" 한
     *     경우까지 확보 실패로 처리해, 실제로 오늘 가격이 남은 상품이
     *     수집 성공에서 통째로 빠졌다(오프라인 재현 확인).
     *
     *     recorded / saved 는 기존 의미를 그대로 둔다 — 그 둘은 "이번 저장이
     *     온전히 끝났는가" 를 보수적으로 말하는 값이고, 바꾸면 메일의 행 단위
     *     숫자 의미가 달라진다. 여기만 원장 성공 여부로 판정한다.
     */
    recordedKeys: historyFailed ? [] : [...new Set(historyRows.map(r => `${r.product_id}|${r.mall}`))],
    rejected,
    suspect,
    optionMismatch,
    errors
  };
}

/**
 * products / price_history 두 테이블에 저장한다.
 * 서버리스에서는 응답 후 함수가 동결되므로 반드시 await로 호출할 것.
 *
 * @param {object} opts
 *   from — 이 상품들이 어디서 왔는지. stale-cache/none 이면 저장하지 않는다.
 *   source — 이 호출이 어느 경로인지. price_history.source 로 그대로 내려간다
 *            ('cron' | 'search' | 'ai'). recordPrices 의 source 주석 참고.
 *          (예전에는 출처를 몰라서, 쿠팡이 차단된 동안 옛 캐시 값이 매일
 *           "오늘 가격"으로 쌓이고 있었다)
 *
 * ★ items 각각에 _source(예: fetchCoupang/fetchAdpick이 붙인 값)가 있으면
 *   그 항목은 opts.from이 아니라 자기 _source로 판정한다.
 *
 *   searchAll이 쿠팡 + ADPICK을 한 배열로 합쳐서 넘기는데, 두 소스는 서로
 *   독립적으로 성공/차단될 수 있다("쿠팡은 캐시가 오래됐는데 ADPICK은 방금
 *   받아왔다" 같은 경우). opts.from 하나로 배치 전체를 판정하면, 한쪽이
 *   막혔다는 이유로 방금 받아온 다른 쪽 데이터까지 버리거나, 반대로 오래된
 *   데이터를 오늘 관측한 것처럼 저장하게 된다.
 *
 *   _source가 없는 항목(옛 호출부·테스트가 만든 항목)은 지금까지처럼
 *   opts.from으로 판정한다 — 기존 동작 그대로다.
 */
async function saveProducts(keyword, items, opts = {}) {
  if (!items || !items.length) return { saved: 0, errors: [] };

  /*
   * 격리 검증 환경에서는 원장에 쓰지 않는다 (api/_supabase.js 읽기 전용 모드 주석).
   * 가드만으로도 쓰기는 막히지만, 여기서 먼저 돌려보내 «저장 실패» 로그로 검증 결과를 어지럽히지 않는다.
   */
  if (process.env.SEOSA_DB_READONLY === '1') {
    console.log(`[save:${keyword}] 읽기 전용 검증 환경 — ${items.length}건 저장 생략`);
    return { saved: 0, errors: [], readOnly: true, skipped: true };
  }

  const batchFrom = opts.from || 'api';
  const recordable = items.filter(it => recordableNonCanary(it, batchFrom));
  const skipped = items.length - recordable.length;

  if (!recordable.length) {
    console.warn(`[save:${keyword}] 저장 가능한 출처가 없어 ${items.length}건 전부 제외합니다`);
    return { saved: 0, errors: [], skipped: true };
  }
  if (skipped) {
    console.log(`[save:${keyword}] 출처가 오래돼 ${skipped}건 제외, ${recordable.length}건 저장 시도`);
  }

  const r = await recordPrices(recordable.map(it => ({
    productId: it.productId,
    mall: it.mall,
    keyword,
    title: it.title,
    // 화면용으로 현재가를 보류한 항목(_trust guardPrice)도 원장에는 실제 관측값을 남긴다.
    price: it._observedLprice != null ? it._observedLprice : it.lprice,
    oprice: it.oprice,
    savePct: it.savePct,
    link: it.link,
    image: it.image,
    itemId: it.itemId,
    vendorItemId: it.vendorItemId,
    mallLabel: it.mallLabel
  })), { label: keyword, now: opts.now, source: opts.source || '' });

  return { saved: r.saved, errors: r.errors, rejected: r.rejected, suspect: r.suspect };
}

/**
 * products 테이블 행 → 프론트가 쓰는 상품 모양.
 * rec.js / init.js가 각자 똑같이 풀어 쓰던 것을 한 곳으로 모은 것이라
 * 컬럼이 늘어나도 한 군데만 고치면 된다.
 */
function toClientProduct(p) {
  return {
    title: p.title,
    lprice: p.lprice,
    // 구매 링크는 공통 관문(_affiliate)을 지난 값만 — 옵션(vendor_item_id)까지 맞아야 한다.
    link: require('./_affiliate').safeBuyLink(p.link, p),
    image: p.image,
    mall: p.mall,
    // 화면 표시용 몰 이름(ADPICK은 cp_name 기반). 없으면 raw mall로 대체 —
    // mall_label 마이그레이션 전 저장된 옛 행이나 쿠팡/알리 행은 빈 값이다.
    mallLabel: p.mall_label || p.mall,
    productId: p.product_id,
    /*
     * 판매 단위(옵션) 식별자.
     *
     * 쿠팡에서 실제로 팔리는 단위는 product_id(상품 페이지)가 아니라
     * vendor_item_id 다. 이 값이 항목에 없으면 가격 이력을 옵션으로 좁힐 수
     * 없어서, 한 페이지에 묶인 다른 상품의 가격이 한 곡선으로 합쳐진다
     * (_price.sameVendorRows 주석의 8082654809 사례).
     *
     * 실시간 검색 결과(_coupang.normalize)에는 처음부터 있었는데 DB 에서
     * 읽은 항목에만 빠져 있었다. 그래서 같은 상품을 검색으로 보면 옵션별
     * 곡선이, 저장된 목록에서 보면 섞인 곡선이 나왔다.
     *
     * 프론트 histKey 와 api/_pricestat.loadStats 가 이 값을 그대로 쓴다.
     */
    vendorItemId: p.vendor_item_id || '',
    isCoupang: p.mall === '쿠팡',
    oprice: p.oprice || 0,
    savePct: p.save_pct || 0,
    // 이 가격을 언제 받아온 값인지. DB에서 읽는 섹션(오늘의 셀렉션·이달의 추천·
    // 취향 추천)은 실시간 검색이 아니라 마지막 수집분을 보여주는 것이라,
    // 오래된 값이면 프론트가 "N월 N일 기준"이라고 밝힐 수 있어야 한다.
    collectedAt: p.collected_at || ''
  };
}

/**
 * 현재가로 내보내도 되는 행만 남긴다 (= 라이프사이클이 live 인 행).
 *
 * 판정은 _price.productLifecycle 한 곳에 있다. 노출·수집·운영지표가 전부
 * 같은 정의를 써야 "화면에는 있는데 지표에는 없는" 상태가 안 생긴다.
 *
 * 걸러낸 뒤 남는 게 없으면 호출부가 섹션을 비우거나 다른 키워드로 넘어간다.
 * 틀린 가격을 채워 넣는 것보다 비는 편이 낫다.
 */
function freshRows(rows, opts = {}) {
  const out = [];
  const dropped = {};

  (rows || []).forEach(r => {
    if (!r) return;
    const { state } = productLifecycle(r, opts);
    if (state === LIFECYCLE.LIVE) { out.push(r); return; }
    dropped[state] = (dropped[state] || 0) + 1;
  });

  const total = Object.values(dropped).reduce((a, b) => a + b, 0);
  if (total) {
    console.log(`[display] 현재가로 쓸 수 없는 ${total}행 제외 — `
      + Object.entries(dropped).map(([k, v]) => `${k} ${v}`).join(', '));
  }
  return out;
}

/**
 * 홈 섹션에 올릴 순서.
 *
 * 1) 쿠팡 행을 먼저 — 네이버 연동을 걷어낸 뒤로 다른 몰 행은 새로 수집되지 않아서
 *    가격이 며칠씩 묵어 있다. 그대로 '최저가 구매'를 걸면 사용자가 눌러서 보는
 *    가격과 다르고, 파트너스 수수료도 발생하지 않는다.
 * 2) 같은 몰끼리는 최근 수집분 먼저.
 *
 * 행을 버리지는 않는다. 쿠팡 행이 모자라면 나머지가 그대로 뒤를 채운다.
 */
/**
 * products 행 중 자기 keyword 와 관련 있는 것만 남긴다.
 *
 * 저장 단계 필터는 앞으로 들어올 데이터에만 듣는다. 이미 저장된 오염분
 * (예: keyword='수영복' 인데 제목이 "펩시 제로슈거")은 노출 단계에서 걸러야
 * 홈 화면이 지금 당장 정상으로 보인다. 행을 지우지는 않는다.
 */
function relevantRows(rows) {
  const out = [];
  let dropped = 0;
  (rows || []).forEach(r => {
    if (!r) return;
    if (matchesKeyword(keywordTokens(r.keyword), r.title)) out.push(r);
    else dropped++;
  });
  if (dropped) console.log(`[rec] keyword 와 무관한 저장분 ${dropped}행 노출 제외`);
  return out;
}

function preferLive(rows) {
  return (rows || []).slice().sort((a, b) => {
    const ac = a.mall === '쿠팡' ? 0 : 1;
    const bc = b.mall === '쿠팡' ? 0 : 1;
    if (ac !== bc) return ac - bc;
    return String(b.collected_at || '').localeCompare(String(a.collected_at || ''));
  });
}

/**
 * 키워드별로 번갈아 뽑아 한 키워드가 결과를 독차지하지 않게 한다.
 * (오늘의 셀렉션 / 이달의 추천 / 취향 추천이 모두 같은 규칙을 쓴다)
 */
function roundRobin(rows, keywords, take) {
  const buckets = new Map(keywords.map(k => [k, []]));
  (rows || []).forEach(p => {
    const b = buckets.get(p.keyword);
    if (b) b.push(p);
  });

  const picked = [];
  for (let i = 0; picked.length < take; i++) {
    let added = false;
    for (const k of keywords) {
      const b = buckets.get(k);
      if (b && b[i]) { picked.push(b[i]); added = true; }
      if (picked.length >= take) break;
    }
    if (!added) break;
  }
  return picked;
}

module.exports = {
  TODAY_PICKS, fetchCoupang, fetchAdpick, adpickProductId, ADPICK_RETIRED, withoutRetiredMalls,
  searchAll, saveProducts, recordPrices, toClientProduct, roundRobin, preferLive,
  relevantItems, relevantRows, freshRows, matchesKeyword, keywordTokens, isRecordableSource,
  isChannelCanaryProduct, recordableNonCanary,
  orderAiSearchCandidates,
  discountPct, searchPhraseFromTitle, MAX_DISPLAY_AGE_DAYS,
  // 컬럼 폴백 판정 — test-audit-regressions 가 일시 장애 오분류를 고정한다.
  missingColumn,
  // 직전 관측 — test-prev-obs-rpc 가 RPC 경로 = 예전 조각 조회 결과를 고정한다.
  loadPrevObservations
};
