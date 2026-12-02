/*
 * 검색 결과 «부속» 가드.
 *
 * ── 무엇을 고치는가 ────────────────────────────────────────────────
 *
 *   "마우스"   → 마우스패드 · 손목받침 · 클리너
 *   "키보드"   → 키스킨 · 보호필름 · 키캡 · 청소 브러쉬
 *   "모니터"   → 받침대 · 모니터암 · 보호필름
 *   "청소기"   → 교체용 필터 · 브러시 헤드
 *
 * 낱말은 맞지만 본품이 아니다. _shop.matchesKeyword 는 토큰 하나만
 * 걸려도 통과시키므로 이것들이 본품과 같은 자리에 올라온다. 그리고
 * 목록에 남으면 화면 최상단의 「결과 중 최저」·「가격대」가 그 가격으로
 * 계산된다 (2026-11-20 "노트북" 실측: 최저가가 32,170원짜리 강의였다).
 *
 * 마우스를 치면 마우스가 나와야 한다. 마우스패드가 아니라.
 *
 * ── ★ 왜 tier(MISMATCH) 로 판단하지 않는가 ────────────────────────
 *
 * 처음에 _aiidentity 의 tier === MISMATCH 를 그대로 썼다가 43개 품목
 * 감사에서 본품 86건 중 24건(28%)이 사라졌다 (2026-11-21).
 *
 *   "타이어" → 『금호 마제스티9 225/45R18』  MISMATCH ❌ 사라짐
 *             『타이어 공기압 게이지』        EXACT    ✅ 남음
 *   "커피"   → 『일리 클래시코 원두 250g』    MISMATCH ❌ 사라짐
 *
 * tier 는 «제목에 검색어가 들어 있나» 를 크게 본다. 그래서 브랜드·모델명
 * 으로 파는 품목(타이어·커피·시계·블랙박스…)은 본품이 통째로 떨어지고,
 * 오히려 검색어를 성실히 적어 둔 부속이 살아남는다. 정확히 거꾸로다.
 *
 * 마우스·키보드가 잘 됐던 것은 그 품목의 제목이 거의 항상 "마우스"·
 * "키보드" 를 포함하기 때문이었다. 두 품목만 보고 일반화한 실수였다.
 *
 * 그래서 tier 가 아니라 «본품이 아닌 부속» 이라는 사유 하나만 본다.
 * 이것은 _search.js 의 ACCESSORY_TIER(사람이 관리하는 부속 낱말 목록)에서
 * 나오므로, 검색어가 제목에 있든 없든 상관없이 판단이 선다.
 *
 *   오탐 24건 → 2건 (본품 보존 72% → 98%)
 *
 * ── ★ 어순 구제 ───────────────────────────────────────────────────
 *
 * 남은 2건은 둘 다 '스탠드' 였다.
 *
 *   "선풍기" → 『신일 20인치 스탠드 선풍기』   ❌ 사라짐
 *   "조명"   → 『필립스 휴 스탠드 조명』       ❌ 사라짐
 *
 * 한국어 합성어는 어순이 뜻을 가른다.
 *
 *   「모니터 스탠드」 = 모니터를 위한 스탠드   → 부속
 *   「스탠드 선풍기」 = 스탠드형 선풍기        → 본품
 *
 * 제목의 «마지막 낱말» 이 검색어를 담고 있으면 그것이 팔리는 물건이다.
 * 부속으로 찍혔어도 되돌린다.
 *
 *   오탐 2건 → 0건 (본품 보존 100%, 부속 제거율은 그대로 65%)
 *
 * ── 기존 «버리지 않는다» 원칙과의 관계 ────────────────────────────
 *
 * search.js 의 rankItems 는 minScore 0 으로 한 건도 버리지 않는다.
 * 그 근거("관련도가 낮은 것은 아래로 내려갈 뿐")는 옳다 — 관련도가
 * 낮은 마우스도 여전히 마우스다. 그러나 부속은 등급이 낮은 본품이
 * 아니라 «다른 물건» 이다. 마우스패드는 순위가 낮은 마우스가 아니다.
 *
 * 부속만 버린다. 등급이 낮은 것은 그대로 둔다.
 *
 * ── 안전장치 ──────────────────────────────────────────────────────
 *
 * ★ 전부 걸러지면 가드가 스스로 물러난다. 판정기가 후보 전체를 거부하는
 *   것은 상품이 전부 틀렸다는 뜻보다 질의를 잘못 읽었다는 뜻일 때가 많다
 *   («노트북 가방» 에서 실제로 그렇다). 이 가드 때문에 «결과 없음» 이
 *   되는 일은 없다.
 * ★ 판정기가 터지면 통과시킨다. 검색이 가드 때문에 실패하면 안 된다.
 *
 * 부속을 한둘 놓치는 것(미탐)보다 멀쩡한 상품이 사라지는 것(오탐)이
 * 훨씬 큰 사고다 — 사용자는 그 상품이 없는 줄 안다. 그래서 이 가드는
 * 재현율이 아니라 «본품을 한 건도 잃지 않는 것» 에 맞춰 조정되어 있다.
 */
'use strict';

const AIID = require('./_aiidentity');
const { productIntentContext, accessoryTerms, analyzeTitle, analyzeQuery } = require('./_search');

/** «본품이 아닌 부속» 사유가 붙었는가. tier 는 보지 않는다(위 주석 참고). */
function judgedAccessory(v) {
  return Array.isArray(v && v.reasons)
    && v.reasons.some(r => r && r.kind === 'type' && /부속/.test(String(r.label || '')));
}

/**
 * «다른 종류의 상품» 으로 찍혔는가 (_aiidentity 의 category 사유).
 *
 * ★ 이 사유 하나만 믿으면 안 된다 — 위 주석의 2026-11-21 대참사가 바로
 *   이것이다. 검색어의 종류명이 제목에 없으면 붙으므로, 브랜드·모델명으로
 *   파는 «본품» 도 똑같이 받는다:
 *     "타이어" → 『금호 마제스티9 225/45R18』  ← 본품인데 category 사유
 *     "커피"   → 『일리 클래시코 원두 250g』    ← 본품인데 category 사유
 *   그래서 반드시 titleHasAccessoryTerm 과 «함께» 써야 한다(아래 참고).
 */
function categoryMismatch(v) {
  return Array.isArray(v && v.reasons)
    && v.reasons.some(r => r && r.kind === 'category' && /다른 종류의 상품/.test(String(r.label || '')));
}

/** 제목에 사람이 관리하는 부속 낱말이 실제로 들어 있는가. */
function titleHasAccessoryTerm(title) {
  try {
    const info = analyzeTitle(String(title || ''));
    return accessoryTerms(info.normalized, info.tokens).length > 0;
  } catch (e) {
    return false; // 판정이 안 되면 부속이라고 «주장하지 않는다» — 안전한 쪽.
  }
}

/**
 * 제목의 마지막 낱말이 검색어를 담고 있으면 본품으로 본다.
 * 「스탠드 선풍기」는 선풍기이고, 「모니터 스탠드」는 모니터가 아니다.
 */
function headIsQuery(title, keyword) {
  const words = String(title || '').trim().split(/\s+/);
  const last = words[words.length - 1] || '';
  const core = String(keyword || '').trim().split(/\s+/).pop() || '';
  if (core.length < 2) return false;
  const at = last.indexOf(core);
  if (at < 0) return false;
  /*
   * 2026-12-01: 「태블릿케이스」 반례 (scripts/measure-accessory-guard.js).
   * 마지막 낱말이 검색어를 «담고» 있기만 하면 구제했는데, 붙여 쓴 합성어
   * 에서는 검색어 «뒤» 에 오는 말이 머리다:
   *   「스탠드선풍기」 → 머리 = 선풍기          → 본품 (구제)
   *   「태블릿케이스」 → 머리 = 케이스          → 부속 (구제하면 안 됨)
   *   「모니터스탠드」 → 머리 = 스탠드          → 부속
   * 그래서 검색어 뒤에 붙은 꼬리에 부속 낱말이 있으면 구제하지 않는다.
   * 검색어 «앞» 은 보지 않는다 — 「스탠드선풍기」 구제가 그대로 산다.
   */
  const tail = last.slice(at + core.length);
  if (tail && titleHasAccessoryTerm(tail)) return false;
  return true;
}

/**
 * 본품이 아닌 부속을 걸러낸다.
 *
 * @param {string} keyword  사용자가 친 검색어
 * @param {Array}  items    후보 상품
 * @returns {{kept: Array, dropped: Array, applied: boolean, reason: string}}
 *   applied=false 면 kept 는 입력 그대로다 (한 건도 버리지 않았다).
 */
/*
 * 2026-12-02 운영 반례: "그래픽 카드" 검색에
 *   『[해외] 75MM 4핀 쿨링 팬 … GPU 팬 (GIGABYTE … EAGLE OC 그래픽 카드용)』
 * 이 올라왔다. 부속 낱말(팬)이 사전에 없고, 마지막 낱말 「카드용)」 이 검색어를
 * 담아서 어순 구제까지 받았다.
 *
 * 「<검색어>용」 은 «그 물건에 쓰는» 이라는 뜻이다. 제목에 검색어가 «오직»
 * 「…용」 꼴로만 나오면 그 상품은 검색한 물건이 아니라 그 물건의 부속이다.
 *   『… 그래픽 카드용』           → 검색어가 「용」 꼴로만 있음 → 부속
 *   『… 그래픽카드 (그래픽카드용 브래킷 증정)』 → 맨 꼴도 있음 → 판단 안 함
 *   『아이폰 15 256GB 용량』       → 「용량」 은 제외
 * '팬' 을 부속 사전에 넣지 않은 이유: 선풍기·서큘레이터 검색의 본품이 다친다.
 * 검색어가 상품명일 때만 적용한다(filterByProductType 의 namesProduct).
 */
function queryOnlyAsForUse(title, keyword) {
  const q = String(keyword || '').toLowerCase().replace(/\s+/g, '');
  if (q.length < 2) return false;
  const t = String(title || '').toLowerCase().replace(/\s+/g, '');
  let at = t.indexOf(q);
  if (at < 0) return false;
  for (; at >= 0; at = t.indexOf(q, at + 1)) {
    const after = t.slice(at + q.length, at + q.length + 2);
    if (!(after[0] === '용' && after[1] !== '량')) return false;
  }
  return true;
}

function filterByProductType(keyword, items) {
  const list = Array.isArray(items) ? items : [];

  if (list.length < 2 || !String(keyword || '').trim()) {
    return { kept: list, dropped: [], applied: false, reason: 'too-few' };
  }

  /*
   * ★ 부속을 «일부러» 찾는 검색이면 가드를 켜지 않는다.
   *
   *   "마우스패드" · "키보드 키캡" · "아이폰 케이스"
   *
   * _search.js 가 이미 이 판정을 한다(ACCESSORY_INTENT). 같은 어휘를
   * 쓰므로 «부속으로 거를 말» 과 «부속을 찾는 검색어» 가 항상 맞물린다.
   *
   * 알려진 구멍: "노트북 가방" 은 '가방' 이 부속 어휘가 아니라서
   * MAIN_PRODUCT_INTENT 로 잡히고, 그 결과 슬리브·파우치 류가 빠진다.
   * 어휘에 '가방' 을 넣으면 가방 자체를 찾는 검색이 망가지므로 넣지
   * 않았다. 결과가 비지는 않는다(아래 would-empty 안전장치).
   */
  try {
    if (productIntentContext(keyword, list.map(it => String((it && it.title) || ''))).intent === 'ACCESSORY_INTENT') {
      return { kept: list, dropped: [], applied: false, reason: 'accessory-intent' };
    }
  } catch (e) {
    console.warn(`[type-guard:${keyword}] 의도 판정 실패(계속 진행): ${e.message}`);
  }

  /*
   * 「…용」 규칙은 검색어가 «구체적 상품명» 일 때만 쓴다 — 카테고리 사전
   * (QUERY_CATEGORY_HINTS)에 있는 이름. "강아지" 처럼 «대상» 을 검색하면
   * 『강아지용 사료』『강아지용품』 이 바로 찾는 본품이다.
   */
  let namesProduct = false;
  try {
    const { expectedCategory } = require('./_search-category-guard');
    namesProduct = !!expectedCategory(analyzeQuery(keyword));
  } catch (e) { namesProduct = false; }

  let isAccessory;
  try {
    const contract = AIID.buildContract({
      query: keyword,
      titles: list.map(it => String((it && it.title) || ''))
    });
    isAccessory = list.map(it => {
      const title = it && it.title;
      if (namesProduct && queryOnlyAsForUse(title, keyword)) return true; // 「그래픽 카드용」 (위 주석)
      if (headIsQuery(title, keyword)) return false; // 어순 구제 (위 주석 참고)
      const v = AIID.verdict(contract, it);
      if (judgedAccessory(v)) return true;
      /*
       * ★ 두루뭉술한 검색어 보강 (2026-11-30).
       *
       * 같은 제목인데 검색어에 따라 «사유의 종류» 가 달라진다:
       *   "로보락 S8 Pro 로봇청소기" → type:본품이 아닌 부속   → 걸러졌다
       *   "로봇청소기"               → category:다른 종류의 상품 → 통과했다
       *
       * type 사유는 _aiidentity 의 isAccessoryListing 게이트를 통과해야
       * 붙는데, 종류명만 적힌 검색어에서는 그 게이트가 서지 않고 대신
       * category 사유가 붙는다. 가드가 type 만 보고 있었으므로, 종류명으로
       * 검색하면 소모품·필터·케이스가 절반 넘게 그대로 올라왔다.
       *
       * 실측(scripts/measure-accessory-guard.js, main 299105c):
       *   구체적 검색어  부속 제거 23/26
       *   일반 카테고리  부속 제거 11/26   ← 이 구멍
       *
       * category 사유«만» 으로 거르면 위의 대참사가 재현된다. 그래서
       * 「제목에 부속 낱말이 실제로 있다」를 함께 요구한다 — 대참사
       * 케이스는 부속 낱말이 하나도 없어서 이 조건에서 갈린다:
       *   『금호 마제스티9 225/45R18』 → []                      안 걸림
       *   『일리 클래시코 원두 250g』   → []                      안 걸림
       *   『… 소모품 브러시 필터 먼지봉투』 → [소모품,필터,브러시,봉투] 걸림
       *
       * 부속 낱말 목록 자체도 «기기 명사 + 동봉 표지» 문맥을 보므로
       * (#283, _search.js 의 accessoryTerms) 「에어팟 … 케이스 포함」 같은
       * 사은품 묶음 본품은 애초에 부속 낱말로 잡히지 않는다.
       */
      if (categoryMismatch(v) && titleHasAccessoryTerm(title)) return true;
      return false;
    });
  } catch (e) {
    // 판정기 사고로 검색이 망가지면 안 된다. 통과시키고 로그만 남긴다.
    console.warn(`[type-guard:${keyword}] 판정 실패(가드 생략): ${e.message}`);
    return { kept: list, dropped: [], applied: false, reason: 'error' };
  }

  const kept = [], dropped = [];
  list.forEach((it, i) => { (isAccessory[i] ? dropped : kept).push(it); });

  if (!dropped.length) {
    return { kept: list, dropped: [], applied: false, reason: 'nothing-to-drop' };
  }

  // ★ 전부 부속으로 찍히면 가드를 포기한다 (위 «안전장치» 주석 참고).
  if (!kept.length) {
    console.warn(
      `[type-guard:${keyword}] 후보 ${list.length}건이 모두 부속으로 판정 — 가드를 적용하지 않습니다`
    );
    return { kept: list, dropped: [], applied: false, reason: 'would-empty' };
  }

  console.log(
    `[type-guard:${keyword}] 부속 ${dropped.length}건 제외 (${kept.length}건 유지)`
    + ` — ${dropped.slice(0, 3).map(d => String(d.title || '').slice(0, 24)).join(' | ')}`
  );
  return { kept, dropped, applied: true, reason: 'filtered' };
}

module.exports = { filterByProductType };
