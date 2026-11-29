/*************************************************************
 *  SEOSA index.html — JS (v4.0 리팩토링)
 *
 *  [v4.0 구조]
 *   [1] CONST      — 매직넘버 전부 여기로
 *   [2] $ / $$     — DOM 헬퍼
 *   [3] Store      — localStorage 접근 계층
 *   [4] AppState   — 흩어져 있던 전역변수 통합
 *   [5] Fmt        — 포맷 유틸 (won / esc / glyph / mallMeta)
 *   [6] Api        — google.script.run 래퍼 (성공/실패 콜백 반복 제거)
 *   [7] Skeleton   — 스켈레톤 노출 제어
 *   [8] Card       — 카드 HTML 렌더링
 *   [9~] 기능 모듈  — Search / Rec / Monthly / Drop / Wish /
 *                    Profile / Chat / Alert / Modal / Sync
 *   [마지막] Actions — data-act 이벤트 위임 한 곳에서 전부 라우팅
 *************************************************************/


/* ============================================================
 *  [1] CONST — 매직넘버 통합
 * ========================================================== */
var CONST = {
  /* SEOSA 쿠팡 파트너스 lptag — api/_affiliate.SEOSA_COUPANG_LPTAG 와 같은 값. 모든 SEOSA 쿠팡 링크에 공개적으로 실려 있다. */
  COUPANG_LPTAG: 'AF8789251',
  SKELETON: {
    DELAY_MS: 180,   // 이 시간 안에 응답 오면 스켈레톤 아예 안 띄움
    MIN_MS:   300,   // 한 번 뜨면 최소 이만큼은 유지
    RESULT_COUNT: 8,
    REC_COUNT: 8
  },
  LAZY: {
    FIRST_BATCH: 12,   // 검색결과 첫 렌더 개수
    NEXT_BATCH:  8,    // 스크롤 시 추가 개수
    ROOT_MARGIN: '250px'
  },
  LIMIT: {
    RECENT_VIEWED:   8,
    RECENT_SEARCHES: 10,
    RECENT_SHOWN:    8,
    HOME_CHIPS:      6,
    AUTOCOMPLETE:    6,
    CHAT_HISTORY:    10,
    SPARK_POINTS:    14,  // 스파크라인에 그릴 최근 데이터 수
    AI_CTX_ITEMS:    8,   // AI에게 넘길 상품 최대 개수
    AI_HIST_POINTS:  14,  // AI에게 넘길 상품별 가격 이력 점 최대 개수
    HIST_CACHE:      300, // 세션 동안 들고 있을 가격 이력 캐시 항목 수
    // /api/history-batch는 GET 쿼리스트링으로 목록을 보낸다. 너무 많이 넣으면
    // URL 길이 한도를 넘어 414가 나면서 위시 최신가가 통째로 갱신되지 않는다.
    HIST_BATCH:      40
  },
  CHAT_TIMEOUT_MS: 35000,
  /*
   * ── [대화 세션 만료] ────────────────────────────────────────
   * 저장된 대화를 언제까지 "이어지는 대화"로 볼 것인가.
   *
   * 예전에는 만료가 없어서, 브라우저에 남은 대화가 몇 시간·며칠 뒤에도
   * 그대로 복원돼 API 로 함께 나갔다. 사용자는 첫 질문이라고 생각하는데
   * 서버는 지난 세션 6턴을 함께 받았고, 그래서 책 질문에 "아까도
   * 여쭤봤는데" 가, 조건을 말하지 않은 추천 요청에 "10만원 이하 무선
   * 마우스 조건은 확인했습니다" 가 나왔다. 모델이 지어낸 게 아니라
   * 실제로 그 문자열이 입력에 들어 있었다.
   *
   * 30분: 자리를 비웠다 돌아와 이어 묻는 정도는 살리고, 탭을 새로 연
   * 뒤의 대화는 새 대화로 본다.
   */
  CHAT_TTL_MS: 30 * 60 * 1000,
  // AI 질문 직전에 빠진 가격 이력을 한 번만 더 받아온다. 이 시간을 넘기면
  // 이력 없이 그냥 보낸다 (이력 조회 실패가 챗을 막으면 안 된다).
  AI_HIST_WAIT_MS: 4000,
  AI_AVG_DAYS:  30,   // "최근 30일 평균"의 기준 일수
  AI_TREND_DAYS: 7,   // "최근 추세"를 볼 일수
  /*
   * 최저가를 "확인됐다"고 부르기 위해 필요한 관측 일수.
   * 서버 api/_pricestat.LOW_CONFIRM_DAYS 와 같은 값이어야 한다 —
   * 갈리면 카드 배지와 모달·AI 답변이 서로 다른 말을 한다.
   */
  LOW_CONFIRM_DAYS: 2,
  TOAST_MS: 2800,
  CARD_STAGGER_MS: 55,     // 카드가 순차적으로 나타나는 간격
  ALERT_DEFAULT_RATIO: 0.9,// 목표가 기본값 = 현재가의 90%
  SCROLL: { HEADER: 40, TOP_BTN: 600 },
  SPARK: { W: 70, H: 22 },
  VERDICT: { LOW: 0.15, HIGH: 0.85, STABLE_SPREAD: 0.005 },
  DEFAULT_CHIPS: ['무선 이어폰', '데일리 향수', '노트북', '스마트워치', '텀블러', '가죽 가방'],
  LS: {
    WISH: 'seosa_wish',
    VIEWED: 'seosa_viewed',
    SEARCHES: 'seosa_searches',
    EMAIL: 'seosa_email',
    PROFILE: 'seosa_profile',
    CHAT: 'seosa_chat',        // ★ 챗 대화 저장
    THEME: 'seosa_theme',      // ★ 다크모드 설정
    TOKEN: 'seosa_token',      // 이메일 인증 토큰 { token, email, expiresAt }
    // 확인이 끝나지 않은 결제 주문 { orderId, authKey, at }.
    // 같은 orderId 로 다시 물어보기 위한 값이다 — 새 주문을 만들면 이중 청구가 된다.
    PENDING_ORDER: 'seosa_pending_order',
    // 익명 방문자 식별자. 이 브라우저가 만든 난수일 뿐 계정과 잇지 않는다.
    VID: 'seosa_vid'
  }
};


/* ============================================================
 *  Track — 최소 사용자 계측
 *
 *  총/오늘/재방문자 · 검색 · 클릭만 센다. 분석 SDK 를 붙이지 않는다.
 *
 *  ★ 계측이 화면을 막지 않는다
 *    전부 fire-and-forget 이다. 실패해도 삼키고, 응답을 기다리지 않는다.
 *    집계 한 줄 때문에 상품 링크가 늦게 열리면 그건 계측이 아니라 장애다.
 *
 *  ★ 개인정보를 만들지 않는다
 *    vid 는 이 브라우저가 만든 난수다. 서버는 그게 누구인지 모르고,
 *    이메일·계정과 연결하지 않는다. 저장소를 비우면 새 방문자가 된다.
 *    (supabase/2026-08-25-analytics.sql 머리말 참고)
 * ========================================================== */
var Track = {
  /** 이 브라우저의 난수 id. 없으면 만들어 저장한다. */
  vid: function() {
    var v = '';
    try { v = localStorage.getItem(CONST.LS.VID) || ''; } catch (e) {}
    if (!/^[a-z0-9]{8,64}$/i.test(v)) {
      v = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      try { localStorage.setItem(CONST.LS.VID, v); } catch (e) {}
    }
    return v;
  },

  /**
   * keepalive 를 쓰는 이유 — 상품 클릭은 새 탭을 열면서 나간다. 일반 fetch 는
   * 그 과정에서 취소될 수 있어 클릭이 실제보다 적게 잡힌다.
   */
  ping: function(qs) {
    try { fetch('/api/stats?' + qs, { method: 'GET', keepalive: true }).catch(function() {}); }
    catch (e) {}
  },

  visit: function() { Track.ping('event=visit&vid=' + encodeURIComponent(Track.vid())); },
  click: function() { Track.ping('event=click'); },

  /*
   * UX 이벤트 계측 (2026-08-29 추가).
   *
   * 기존 구조를 그대로 쓴다 — /api/stats?event=<이름> 하나뿐이고, 서버는
   * api/_analytics.js 의 METRICS 허용목록에 있는 이름만 센다. 새 analytics
   * 시스템을 만들지 않았고, Supabase 스키마도 건드리지 않았다
   * (daily_metrics.metric 이 text 컬럼이라 이름만 추가하면 된다).
   *
   * ★ 한계를 분명히 적어 둔다: bump_metric 은 (날짜, 지표명) 카운터다.
   *   product_id · query · position 같은 차원을 붙일 자리가 없다. 차원을
   *   남기려면 테이블을 바꿔야 하는데 이번 작업 범위 밖이라, 여기서는
   *   "몇 번 일어났는가" 만 센다. 개인 식별 정보는 보내지 않는다.
   *
   * ai_discovered 는 세션당 한 번만 보낸다 — AI 진입점이 화면에 처음
   *   드러난 순간을 세는 값이라 매번 보내면 노출 수가 아니라 렌더 수가 된다.
   */
  _once: {},
  ev: function(name) {
    if (!name) return;
    Track.ping('event=' + encodeURIComponent(name));
  },
  evOnce: function(name) {
    if (!name || Track._once[name]) return;
    Track._once[name] = true;
    Track.ev(name);
  },

  /*
   * 제휴 링크 클릭 — 상품 단위 행(funnel_events) (2026-10-04).
   *
   * 예전에는 히어로 책등·헤드폰만 이 이벤트를 보냈고, 검색 결과·가격 모달·
   * 핫딜·AI 카드의 구매 클릭은 날짜 카운터(external_shop_click)로만 남았다.
   * 그래서 «무엇이 어느 몰로, 어느 화면에서 눌렸는가» 를 답할 수 없었다.
   * 히어로 책등과 같은 모양(src·mall·pid·vid)이고 가격은 «화면에 보인
   * 관측값» 이다. 구매가 아니라 클릭이다 (api/_funnel.js 머리말).
   * src 는 서버 화이트리스트(_funnel.SOURCES) 이름만 쓴다.
   */
  affiliate: function(it, src) {
    if (!it) return;
    var qs = 'event=affiliate_click&src=' + encodeURIComponent(src || '');
    if (it.mall) qs += '&mall=' + encodeURIComponent(it.mall);
    if (it.productId) qs += '&pid=' + encodeURIComponent(it.productId);
    var price = Fmt.int(it.lprice);
    if (price > 0) qs += '&price=' + price;
    // The browser reports only a URL it is actually about to open; this
    // diagnostic is never substituted for partner-verified clicks or sales.
    if (it.mall === '쿠팡' && it.link && Fmt.buyUrl(it.link, it)) {
      try {
        var u = new URL(it.link);
        if (u.hostname === 'link.coupang.com' && /^\/re\/AFF[A-Z]*$/.test(u.pathname)) {
          u.searchParams.forEach(function(value, key) {
            if (key.toLowerCase() === 'subid' && value === 'SEOSA2026') {
              qs += '&sid=SEOSA2026';
            }
          });
        }
      } catch (e) {}
    }
    try { qs += '&vid=' + encodeURIComponent(Track.vid()); } catch (e) {}
    Track.ping(qs);
  }
};

var GS = true;


/* ============================================================
 *  Motion — viewport-aware card reveal with a reduced-motion fallback
 * ========================================================== */
var Motion = (function() {
  var preference = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var observer = null;

  function show(el) {
    if (!el) return;
    el.classList.add('in');
    if (observer) observer.unobserve(el);
  }

  function syncPreference() {
    var enabled = !!(preference && !preference.matches
      && typeof IntersectionObserver !== 'undefined');
    if (enabled && !observer) {
      document.documentElement.setAttribute('data-seosa-motion', 'on');
      observer = new IntersectionObserver(function(entries) {
        entries.forEach(function(entry) {
          if (entry.isIntersecting) show(entry.target);
        });
      }, { rootMargin: '0px 0px -6% 0px', threshold: 0.08 });
      return;
    }
    if (!enabled) {
      document.documentElement.removeAttribute('data-seosa-motion');
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      document.querySelectorAll('.card:not(.in)').forEach(show);
    }
  }

  syncPreference();
  if (preference) {
    if (preference.addEventListener) preference.addEventListener('change', syncPreference);
    else if (preference.addListener) preference.addListener(syncPreference);
  }

  return {
    watchCard: function(card, index) {
      if (!card) return;
      if (!observer) {
        show(card);
        return;
      }
      var delayIndex = Math.max(0, Number(index) || 0) % 4;
      card.style.setProperty('--card-reveal-delay',
        (delayIndex * CONST.CARD_STAGGER_MS) + 'ms');
      observer.observe(card);
    },
    clear: function(root) {
      if (!observer || !root || !root.querySelectorAll) return;
      root.querySelectorAll('.card').forEach(function(card) { observer.unobserve(card); });
    }
  };
})();


/* ============================================================
 *  [2] DOM 헬퍼
 * ========================================================== */
function $(id) { return document.getElementById(id); }
function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
function show(id, on) { var e = $(id); if (e) e.style.display = on ? 'block' : 'none'; }
function setText(id, v) { var e = $(id); if (e) e.textContent = v; }
function setHTML(id, v) { var e = $(id); if (e) e.innerHTML = v; }


/* ============================================================
 *  [3] Store — localStorage 접근 계층
 * ========================================================== */
var Store = {
  get: function(k, d) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; }
    catch(e) { return d; }
  },
  set: function(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch(e) {}
  },
  del: function(k) {
    try { localStorage.removeItem(k); } catch(e) {}
  }
};

/* ── [대화 세션 만료] 저장된 대화를 복원할지 정한다 ──────────────
 *
 * 저장 형태는 { savedAt: <ms>, turns: [...] } 다. 예전에는 배열만
 * 저장했기 때문에, 배열이 그대로 들어 있으면 만료 시각을 알 수 없는
 * 옛 데이터다 — 이어받을 근거가 없으므로 새 대화로 시작한다.
 *
 * 복원하지 않기로 한 경우에는 키도 지운다. 남겨두면 다음 로드에서
 * 같은 판정을 반복하고, 쓰지도 않을 대화가 계속 브라우저에 남는다.
 *
 * 어떤 이유로든(파싱 실패·형식 이상) 판단이 서지 않으면 복원하지
 * 않는 쪽으로 간다. 이어붙여서 틀린 문맥을 만드는 것보다 안전하다.
 */
function loadChatHistory() {
  var raw = Store.get(CONST.LS.CHAT, null);
  if (!raw) return [];

  var savedAt = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw.savedAt : null;
  var turns   = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw.turns   : null;

  var fresh = typeof savedAt === 'number' && isFinite(savedAt)
    && savedAt <= Date.now()                       // 미래 시각은 신뢰하지 않는다
    && (Date.now() - savedAt) <= CONST.CHAT_TTL_MS;

  if (!fresh || !Array.isArray(turns)) { Store.del(CONST.LS.CHAT); return []; }

  return turns.filter(function(m) { return m && typeof m === 'object' && m.text; });
}

/*
 * 서버가 서명한 대화 상태(convState)도 대화와 같이 복원한다 (api/_convstate.js).
 * loadChatHistory 가 먼저 돌아 만료된 기록은 이미 지웠다 — 남아 있으면 같은 만료 안이다.
 */
function loadConvState() {
  var raw = Store.get(CONST.LS.CHAT, null);
  return (raw && typeof raw === 'object' && typeof raw.convState === 'string') ? raw.convState : '';
}

/*
 * 직전 추천의 서명 참조도 같은 기록에서 복원한다 (2026-10-24).
 *
 * 예전에는 메모리에만 있어서 새로고침 한 번이면 "이거 왜 추천했어?" · "지금 사는 게 좋을까?" 가
 * "직전 추천 정보를 확인할 수 없어요" 로 끝났다 — 대화 말풍선은 그대로 보이는데 말이다.
 * 서명값 그 자체라 고치면 서버가 버리고(api/_aicontext.js), 대화와 같은 만료 안에서만 남는다.
 */
function loadChatRef(field) {
  var raw = Store.get(CONST.LS.CHAT, null);
  var v = raw && typeof raw === 'object' ? raw[field] : '';
  return typeof v === 'string' ? v : '';
}


/* ============================================================
 *  [4] AppState — 흩어져 있던 전역변수를 한 곳으로
 *  ★ [v4.0] "이 값 어디서 바뀌지?"를 추적하기 쉬워짐
 * ========================================================== */
var AppState = {
  // 상품 캐시 (title → item)
  products: {},

  // 검색
  lastKeyword: '',
  results: [],
  sort: 'default',
  /*
   * 화면 필터. 여기가 유일한 출처다.
   *
   * 예전에는 몰 필터만 AppState.mallFilter 로 따로 또 있었고, 바뀌는 자리마다
   * 두 값을 손으로 맞춰야 했다(4곳). 한쪽만 고치면 화면과 주소가 어긋난다.
   * mall 도 여기로 합쳤다 — 상태가 하나면 어긋날 수가 없다.
   *
   * minPrice / maxPrice 는 "없음"을 null 로 둔다 — 0원 필터와 구분해야 한다.
   */
  facets: { mall: 'all', minPrice: null, maxPrice: null, trust: 'all', drop: false, ship: 'all' },
  popularKeywords: [],

  // 저장된 데이터
  wish:     Store.get(CONST.LS.WISH, []) || [],
  viewed:   Store.get(CONST.LS.VIEWED, []) || [],
  searches: Store.get(CONST.LS.SEARCHES, []) || [],
  profile:  normalizeProfile(Store.get(CONST.LS.PROFILE, null)),

  // 섹션 준비 여부 (홈 복귀 시 다시 보여줄지 판단)
  ready: { monthly: false, recent: false, drop: false, externalHot: false, forYou: false, histRec: false },

  // 추천
  recKey: '',
  recHistory: [],

  // 챗 (★ localStorage에서 복원)
  // [대화 세션 만료] TTL 을 넘긴 지난 세션 대화는 복원하지 않는다 (loadChatHistory 주석 참고)
  chatHistory: loadChatHistory(),
  chatSending: false,
  /*
   * 직전 응답에서 AI 가 1위로 고른 상품 id.
   *
   * 다음 요청에 prevTop 으로 되돌려 보내면 서버가 "추천이 바뀌었는지"를
   * 판정할 수 있다(api/ai.js). 저장하지 않는다 — 새로고침하면 사라지고,
   * 그때는 변경 감지만 못 할 뿐 나머지는 그대로 동작한다.
   */
  lastTopProductId: loadChatRef('topId'),
  // 서버가 서명한 직전 추천의 productId/vendorItemId/query 참조. 가격은 담지 않는다.
  // 대화와 함께 저장·복원한다 (loadChatRef 주석).
  lastTopRecommendationRef: loadChatRef('topRef'),
  /*
   * 서버가 서명한 대화 상태 — 기록 10개 밖에서 말한 예산·중고 제외·찾던 상품 (api/_convstate.js).
   * 받은 그대로 다음 질문에 돌려준다. 읽거나 고치지 않는다(고치면 서명이 맞지 않아 서버가 버린다).
   */
  convState: loadConvState(),
  v3State: loadChatRef('v3State'),

  // 모달
  modalHist: [],
  // 서버가 계산한 구매 시점 판정. 상품을 열 때마다 비운다 —
  // 남아 있으면 조회가 실패했을 때 이전 상품의 판정이 보인다.
  modalDeal: null,
  modalPrice: 0,
  modalItem: null,   // 지금 모달에 떠 있는 상품 (AI 컨텍스트 1순위)
  chart: null,

  // 알림
  alertTarget: null,

  // 지연 로딩
  lazy: { items: [], idx: 0, observer: null },

  // 자동완성
  acIndex: -1
};

function normalizeProfile(p) {
  if (!p || typeof p !== 'object') p = {};
  return {
    nickname: p.nickname || '',
    cats: Array.isArray(p.cats) ? p.cats : [],
    budget: p.budget || '',
    gender: p.gender || ''
  };
}

function isSearching() { var r = $('results'); return r ? r.style.display === 'block' : false; }

/**
 * 상품 캐시 키.
 * 같은 상품명이 네이버와 쿠팡에 동시에 있는 일이 흔해서 title만 쓰면
 * 나중에 그려진 카드가 앞의 것을 덮어쓰고, 구매 버튼이 다른 몰 링크를 연다.
 */
function productKey(title, mall, productId, vendorItemId) {
  // productId 는 몰 안에서 고유하다. 있으면 그걸로 키를 만든다.
  //
  // title+mall 로만 만들면 같은 몰에 같은 이름의 다른 상품이 있을 때
  // (예: 쿠팡 '무선 이어폰' 5만원짜리와 7만원짜리) 키가 겹친다. 나중에 그려진 쪽이
  // 앞의 것을 덮어써서 5만원 카드의 '최저가 구매'가 7만원 상품 페이지를 열었다.
  // 검색결과·오늘의 셀렉션·추천이 이 맵 하나를 공유하기 때문에 섹션이 달라도 겹친다.
  //
  // productId 가 없는 값(옛 위시/조회기록)은 예전처럼 title+mall 로 폴백한다.
  // 구분자는 NUL — 상품명·몰 이름에 절대 들어갈 수 없다.
  // (예전엔 소스에 NUL 바이트를 직접 넣어 두어서 grep 이 이 파일을 바이너리로 취급했다)
  var SEP = '\u0000';
  /*
   * 옵션(vendorItemId)까지 키에 넣는다 (2026-10-04 독립 리뷰 재현).
   * 같은 productId 의 옵션 A(2,500원)·B(42,000원)가 이 맵 하나를 공유하면, B 를
   * 그린 순간 A 카드가 읽는 링크가 B 로 바뀌었다 — «가격은 A, 링크는 B».
   * 가격·옵션·링크가 같은 옵션 스냅숏에서 나오게 한다.
   */
  if (productId) return 'id' + SEP + String(productId) + SEP + String(mall || '') + SEP + String(vendorItemId || '');
  return String(title || '') + SEP + String(mall || '');
}

/**
 * 같은 상품인지 비교.
 *
 * 양쪽 다 productId가 있으면 그것만으로 판단한다. 상품명·몰만 보면
 * 같은 몰의 동명이물(쿠팡 "무선 이어폰" 5만원 / 7만원)이 같은 상품으로 묶여서
 * 한쪽을 찜하면 다른 쪽 하트까지 켜지고, 삭제도 엉뚱한 항목이 지워진다.
 *
 * 예전에 저장된 위시/조회기록에는 productId도 mall도 없을 수 있어서 폴백을 남긴다.
 */
function sameProduct(a, b) {
  if (!a || !b) return false;
  if (a.productId && b.productId) {
    if (String(a.productId) !== String(b.productId)) return false;
    // 둘 다 옵션을 알면 옵션까지 같아야 같은 상품이다 (productKey 와 같은 기준).
    return !(a.vendorItemId && b.vendorItemId && String(a.vendorItemId) !== String(b.vendorItemId));
  }
  if (a.title !== b.title) return false;
  if (!a.mall || !b.mall) return true;
  return a.mall === b.mall;
}

/**
 * 가격 이력 조회 키 — "<productId>|<mall>".
 *
 * price_history는 (product_id, mall, recorded_date)로 저장되는데 예전에는 조회를
 * 상품명으로만 했다. 상품명은 고유하지 않아서 같은 이름의 네이버 상품과 쿠팡 상품이
 * 한 그래프에 섞이고, 아예 다른 상품이 같은 이름을 쓰면 남의 가격 이력이 들어왔다.
 *
 * productId가 없는 값(옛 위시/조회기록)은 빈 문자열을 돌려주고, 호출부가 상품명으로
 * 폴백한다.
 */
function histKey(it) {
  if (!it || !it.productId) return '';
  var base = String(it.productId) + '|' + String(it.mall || '');
  var vid = it.vendorItemId || '';
  return vid ? base + '|' + vid : base;
}


/* ============================================================
 *  [4-b] HistCache — 이미 받아온 가격 이력 재사용
 *
 *  스파크라인(Grid.fillSparklines) · 위시 최신가(Wish.refreshPrices) ·
 *  가격 모달(Modal.open)이 이미 /api/history* 를 호출해서 이력을 받아온다.
 *  AI 컨텍스트를 만들 때 같은 이력을 또 받아오면 순수한 중복 호출이라
 *  받아온 즉시 여기에 넣어두고 재사용한다.
 *
 *  값이 []인 것과 조회한 적 없는 것은 다르다.
 *    []   → 조회했고 기록이 없다 (AI에게 "기록 없음"이라고 알려야 한다)
 *    null → 아직 모른다 (필요하면 한 번 조회한다)
 * ========================================================== */
var HistCache = {
  map: {},

  put: function(key, points) {
    if (!key || !Array.isArray(points)) return;
    // 세션 내내 검색을 반복하면 무한히 쌓인다. 한도를 넘으면 통째로 비운다
    // (LRU까지 갈 만큼 큰 데이터가 아니다).
    if (Object.keys(HistCache.map).length >= CONST.LIMIT.HIST_CACHE) HistCache.map = {};
    HistCache.map[key] = points;
  },

  /** /api/history-batch 응답({키: 포인트배열})을 통째로 넣는다 */
  putAll: function(map) {
    if (!map || typeof map !== 'object') return;
    Object.keys(map).forEach(function(k) { HistCache.put(k, map[k]); });
  },

  /** @returns {Array|null} 포인트 배열(빈 배열 포함) 또는 모르면 null */
  get: function(it) {
    if (!it) return null;

    /*
     * 상품 단위 키(productId+mall)로만 찾는다. 상품명 폴백은 없다.
     *
     * 상품명은 고유하지 않다. 쿠팡에는 같은 이름의 다른 상품이 흔하고,
     * 이름으로 모은 이력은 여러 상품·여러 몰의 기록을 날짜별 최저가로 합친
     * 값이라 어느 상품의 것도 아니다. 그걸 돌려주면 AI 가 "역대 최저가입니다",
     * "30일 평균보다 쌉니다" 를 남의 가격으로 말하게 된다.
     *
     * 식별자가 없는 옛 항목은 이력을 모른다고 답한다(null). 모른다고 답하면
     * 호출부는 이력 없이 진행한다 — 틀린 이력을 주는 것보다 낫다.
     */
    var k = histKey(it);
    if (!k) return null;
    return Object.prototype.hasOwnProperty.call(HistCache.map, k) ? HistCache.map[k] : null;
  }
};


/* ============================================================
 *  [4-c] PriceStat — 가격 이력 → AI가 판단에 쓸 통계
 *
 *  화면에 쓰는 통계(Modal.stats)와 달리 "현재 가격이 어느 정도인지"를
 *  설명하는 데 필요한 값만 만든다. 기록이 없으면 아무것도 만들어내지 않고
 *  null을 돌려준다 — AI가 없는 최저가·평균을 지어내면 안 되기 때문이다.
 * ========================================================== */
var PriceStat = {
  ymd: function(d) {
    return d.getFullYear() + '-'
      + ('0' + (d.getMonth() + 1)).slice(-2) + '-'
      + ('0' + d.getDate()).slice(-2);
  },

  /** 'YYYY-MM-DD' 두 개 사이의 일수 (파싱 실패면 0) */
  spanDays: function(a, b) {
    var pa = String(a || '').split('-'), pb = String(b || '').split('-');
    if (pa.length !== 3 || pb.length !== 3) return 0;
    var ta = Date.UTC(+pa[0], +pa[1] - 1, +pa[2]);
    var tb = Date.UTC(+pb[0], +pb[1] - 1, +pb[2]);
    if (isNaN(ta) || isNaN(tb)) return 0;
    return Math.round((tb - ta) / 86400000);
  },

  /**
   * @param {Array} hist [{date, price}] 오름차순
   * @returns {object|null}
   */
  from: function(hist) {
    var pts = (hist || []).filter(function(h) {
      return h && h.date && Fmt.int(h.price) > 0;
    });
    if (!pts.length) return null;

    var prices = pts.map(function(h) { return Fmt.int(h.price); });

    // 역대 최저가. 같은 값이 여러 번이면 가장 최근 날짜를 쓴다
    // ("가장 최근에 그 가격이었던 때"가 사용자에게 더 쓸모 있다).
    var low = Math.min.apply(null, prices);
    var lowDate = '';
    for (var i = pts.length - 1; i >= 0; i--) {
      if (prices[i] === low) { lowDate = pts[i].date; break; }
    }

    // 최근 30일 평균. 슬라이스가 아니라 날짜로 자른다 — 수집이 끊긴 구간이 있으면
    // "최근 30개 점"이 30일이 아니게 되어 평균 설명이 사실과 달라진다.
    var d = new Date();
    d.setDate(d.getDate() - (CONST.AI_AVG_DAYS - 1));
    var cutoff = PriceStat.ymd(d);
    var recent = pts.filter(function(h) { return String(h.date) >= cutoff; });
    var avg30 = 0;
    if (recent.length) {
      avg30 = Math.round(recent.reduce(function(s, h) { return s + Fmt.int(h.price); }, 0) / recent.length);
    }

    // 최근 추세 — 최근 N일 구간의 처음 기록 대비 마지막 기록.
    // 점 개수로 자르면(slice) 수집이 띄엄띄엄한 상품에서 "최근 7일"이 실제로는
    // 두 달 구간이 되어버린다. 날짜로 자르고, 실제 걸린 일수를 같이 넘긴다.
    var td = new Date();
    td.setDate(td.getDate() - (CONST.AI_TREND_DAYS - 1));
    var win = pts.filter(function(h) { return String(h.date) >= PriceStat.ymd(td); });
    if (win.length < 2) win = pts.slice(-2);   // 최근 구간에 기록이 하나뿐이면 직전 기록과 비교

    var trendPct = null, trendDays = 0, trendFrom = 0, trendFromDate = '';
    if (win.length >= 2) {
      var f = Fmt.int(win[0].price), l = Fmt.int(win[win.length - 1].price);
      trendDays = PriceStat.spanDays(win[0].date, win[win.length - 1].date);
      if (f > 0 && trendDays >= 1) {
        trendPct = Math.round(((l - f) / f) * 1000) / 10;
        trendFrom = f;
        trendFromDate = win[0].date;
      }
    }

    return {
      count:     pts.length,
      lastPrice: prices[prices.length - 1],
      lastDate:  pts[pts.length - 1].date,
      prevPrice: pts.length >= 2 ? prices[prices.length - 2] : 0,
      low:       low,
      lowDate:   lowDate,
      avg30:     avg30,
      avg30Days: recent.length,
      trendPct:  trendPct,
      trendDays: trendDays,
      trendFrom: trendFrom,
      trendFromDate: trendFromDate,
      points: pts.slice(-CONST.LIMIT.AI_HIST_POINTS).map(function(h) {
        return { d: h.date, p: Fmt.int(h.price) };
      })
    };
  }
};


/* ============================================================
 *  [5] Fmt — 포맷 유틸
 * ========================================================== */
var GLYPHS = {
  '향수':'🫧','이어폰':'🎧','헤드폰':'🎧','노트북':'💻','맥북':'💻',
  '워치':'⌚','시계':'⌚','운동화':'👟','신발':'👟','가방':'👜','백':'👜',
  '텀블러':'🥤','물통':'🥤','키보드':'⌨️','마우스':'🖱️','조명':'💡',
  '의자':'🪑','향초':'🕯️','선글라스':'🕶️','만년필':'🖋️','펜':'🖋️',
  '카메라':'📷','스피커':'🔊','머그':'☕','담요':'🧣','디퓨저':'🌿',
  '지갑':'👛','폰':'📱'
};

var Fmt = {
  won: function(n) { return (parseInt(n, 10) || 0).toLocaleString('ko-KR'); },

  int: function(v) { return parseInt(v, 10) || 0; },

  esc: function(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  },

  /** 가격 텍스트("123,000원") → 숫자 */
  priceOf: function(el) {
    return el ? (parseInt(el.textContent.replace(/[^0-9]/g, ''), 10) || 0) : 0;
  },

  textOf: function(el) { return el ? el.textContent.trim() : ''; },

  glyph: function(t) {
    t = (t || '').toLowerCase();
    for (var k in GLYPHS) { if (t.indexOf(k.toLowerCase()) > -1) return GLYPHS[k]; }
    return '✦';
  },

  /**
   * href / src / window.open에 넣어도 되는 URL만 통과시킨다.
   * esc()는 따옴표만 막을 뿐 스킴은 못 막아서 javascript: 나 data: 가 그대로 지나간다.
   * 위시·프로필은 /api/sync로 되돌아오는 값이라 남이 심어둔 문자열일 수 있다.
   */
  safeUrl: function(u) {
    var s = String(u == null ? '' : u).trim();
    return /^https?:\/\//i.test(s) ? s : '';
  },

  /*
   * 구매 링크 관문 — api/_affiliate.safeBuyLink 와 같은 규칙 (2026-10-04).
   *
   * 서버가 이미 걸렀어도 브라우저에서 한 번 더 건다. localStorage 에 남은 옛 찜·
   * 최근 본 상품의 링크는 서버를 다시 지나지 않기 때문이다.
   *   쿠팡  link.coupang.com/re/AFF…?lptag=<SEOSA> 또는 /a/<code> 만. 다른 파트너
   *         lptag · lptag 없음 · /re/PCS… · 상품 페이지 원본 URL 은 막는다.
   *         항목이 옵션(vendorItemId)을 알면 링크의 옵션과 같아야 한다 —
   *         «가격은 A 옵션, 링크는 B 옵션» 이 되지 않게.
   *   ADPICK commissionlink 는 그대로. 그 밖의 호스트는 스킴만 본다.
   * 막히면 '' — 화면은 «링크 없음» 으로 그린다. 원본 URL 로 되살리지 않는다.
   */
  buyUrl: function(link, it) {
    var s = Fmt.safeUrl(link);
    if (!s) return '';
    var u;
    try { u = new URL(s); } catch (e) { return ''; }
    var host = u.hostname.toLowerCase();
    if (/(^|\.)coupang\.com$|^coupa\.ng$/.test(host)) {
      if (u.protocol !== 'https:' || host !== 'link.coupang.com') return '';
      if (!/^\/a\/[A-Za-z0-9]+\/?$/.test(u.pathname)) {
        if (!/^\/re\/AFF[A-Z]*$/.test(u.pathname)) return '';
        if (u.searchParams.get('lptag') !== CONST.COUPANG_LPTAG) return '';
      }
      var want = String((it && it.vendorItemId) || '');
      var got = u.searchParams.get('vendorItemId') || '';
      if (want && got && want !== got) return '';
      return s;
    }
    if (host === 'biz.adpick.co.kr') return u.protocol === 'https:' ? s : '';
    return s;
  },

  mall: function(it) {
    if (it.isCoupang || it.mall === '쿠팡') return { name: it.mall || '쿠팡', tag: 'COUPANG', cls: 'b-coupang' };
    if (it.mall === '알리익스프레스') return { name: '알리익스프레스', tag: 'ALIEXPRESS', cls: 'b-ali' };
    /*
     * ADPICK 제휴 상품. mall(백엔드 식별자)은 서버가 항상 상수 'ADPICK'으로 준다
     * (api/_shop.js ADPICK_MALL) — 절대 여기서 바뀌면 안 된다(가격 이력 조회 키).
     *
     * name(화면 표시)은 mall과 다르다 — 실제 제휴몰 이름(cp_name, 예: '알리')을
     * 보여준다(api/_adpick.js mallLabelFromCpName). 2026-08-26에는 name이
     * mall과 같은 문자열이어야 한다고 여기 적었었는데, 그건 "표시 이름 = 식별자"라는
     * 잘못된 전제였다(가격 그래프가 항상 비는 버그의 원인). 지금은 Card.html/Card.read,
     * Drop.rowHTML/Drop.read가 raw mall(data-mall)과 표시 이름(mallLabel)을
     * 따로 들고 다니므로 이름이 달라도 식별자 조회는 어긋나지 않는다.
     *
     * cls는 여전히 'b-adpick' 하나로 고정한다 — 표시 이름이 '쿠팡'/'알리'와 같아
     * 보여도 실제 쿠팡·알리익스프레스 직접 연동과는 다른 소스이므로 필터/배지
     * 색상에서 섞이면 안 된다(사용자 요청: 기존 표시 로직과 충돌 금지).
     */
    if (it.mall === 'ADPICK') {
      var adpickLabel = it.mallLabel || 'ADPICK';
      // 썸네일 배지(tag)와 .mall-line(name) 모두 같은 실제 판매처 이름을 보여준다.
      return { name: adpickLabel, tag: adpickLabel, cls: 'b-adpick' };
    }
    return { name: it.mall || '네이버쇼핑', tag: 'N-SHOP', cls: 'b-naver' };
  },

  isEmail: function(e) { return !!e && e.indexOf('@') > 0 && e.indexOf('.') > 0; },

  /**
   * 수집 기준일 라벨.
   *
   * 홈 섹션(오늘의 셀렉션·이달의 추천·취향 추천)은 실시간 검색이 아니라 DB에
   * 마지막으로 저장된 가격을 보여준다. 며칠 지난 값을 아무 표시 없이 현재가처럼
   * 내보내면, 사용자가 '최저가 구매'를 눌러서 보는 쿠팡 가격과 달라진다.
   *
   * 오늘·어제 값에는 붙이지 않는다 — 매일 수집되는 정상 상태까지 어지럽힐 필요는 없다.
   */
  /*
   * 관측일 스탬프.
   *
   * ── 왜 2일 이상일 때만 숨기지 않게 바꿨나 (2026-08-30) ────────
   *
   * 예전에는 2일 미만이면 빈 문자열을 돌려줬다. "오래된 값일 때만 경고한다"는
   * 뜻이었는데, 그러면 이 값이 화면에 거의 나타나지 않는다.
   *
   * 그런데 "이 가격을 언제 확인했는가"는 경고가 아니라 SEOSA 가 다른
   * 쇼핑몰과 다른 지점 자체다. 쿠팡도 네이버도 이걸 보여주지 않는다.
   * 그래서 값이 있으면 항상 찍는다 — 다만 오늘 것은 "오늘 기준"으로 적어
   * 최신이라는 사실이 그대로 읽히게 한다.
   *
   * 값이 없으면(실시간 검색 결과 등) 아무것도 그리지 않는다. 모르는 날짜를
   * 지어내지 않는다.
   */
  asOf: function(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    if (!t) return '';
    var days = Math.floor((Date.now() - t) / 86400000);
    if (days <= 0) return '오늘 기준';
    if (days === 1) return '어제 기준';
    var d = new Date(t);
    return Fmt.pad2(d.getMonth() + 1) + '.' + Fmt.pad2(d.getDate()) + ' 기준';
  },

  pad2: function(n) { return (n < 10 ? '0' : '') + n; }
};


/* ============================================================
 *  [6] Api — google.script.run 래퍼
 *  ★ [v4.0] 매번 쓰던
 *     google.script.run.withSuccessHandler(...).withFailureHandler(...).fn(...)
 *     3단 체인을 Api.call('fn', [args], onOk, onErr) 하나로
 * ========================================================== */
/* ============================================================
 *  [5-b] Auth — 이메일 소유 확인
 *
 *  찜 목록 / 취향 프로필 / 가격 알림은 개인 데이터다. 예전에는 서버가
 *  ?email= 하나만 보고 내줘서, 주소만 알면 남의 것을 읽고 덮어쓸 수 있었다.
 *  이제 이메일로 6자리 코드를 받아 토큰을 발급받고, 그 토큰으로만 접근한다.
 *
 *  토큰이 필요한 요청이 401을 받으면 Api.call이 이 모듈의 인증 창을 띄우고,
 *  인증이 끝나면 원래 요청을 자동으로 한 번 다시 보낸다. 그래서 개별
 *  호출부(Sync / Profile / Alert / MyAlerts)는 손댈 필요가 없다.
 * ========================================================== */
var Auth = {
  // 인증이 필요한 Api.call 이름 → 이메일은 전부 args[0]에 들어온다.
  FNS: {
    saveAlert: 1, getMyAlerts: 1, deleteAlert: 1,
    saveUserData: 1, loadUserData: 1,
    saveUserProfile: 1, loadUserProfile: 1
  },

  /*
   * 신원을 "토큰에서만" 꺼내는 엔드포인트.
   *
   * 위 FNS 는 args[0] 이 이메일인 호출들이다(그 이메일의 데이터를 다루므로
   * 소유권 확인이 필요하다). askAI 는 다르다 — 이메일을 인자로 받지 않고,
   * 서버가 토큰에서 직접 신원을 꺼낸다(api/_auth.identify).
   *
   * 이 목록이 없으면 authEmail 이 빈 문자열이라 Authorization 헤더가 아예
   * 붙지 않아서, 로그인한 사용자도 매번 401 을 받는다.
   */
  TOKEN_FNS: { askAI: 1, payPrepare: 1, payConfirm: 1, payCancel: 1, payStatus: 1 },

  saved: function() { return Store.get(CONST.LS.TOKEN, null); },

  /** 이 이메일에 쓸 수 있는 유효한 토큰. 없으면 빈 문자열. */
  tokenFor: function(email) {
    var t = Auth.saved();
    if (!t || !t.token) return '';
    if (t.expiresAt && Date.parse(t.expiresAt) < Date.now()) return '';
    if (email && String(t.email || '').toLowerCase() !== String(email).toLowerCase()) return '';
    return t.token;
  },

  clear: function() { Store.set(CONST.LS.TOKEN, null); },

  // ── 인증 창 ──
  pending: null,   // 인증 후 다시 실행할 작업
  phase: 'email',  // email → code

  open: function(email, onDone) {
    Auth.pending = onDone || null;
    Auth.phase = 'email';

    var e = $('authEmail');
    if (e) e.value = email || Store.get(CONST.LS.EMAIL, '') || '';
    var c = $('authCode');
    if (c) c.value = '';
    // 나이 확인은 창을 열 때마다 직접 체크한다(미리 체크해 두지 않는다).
    var age = $('authAge');
    if (age) age.checked = false;

    show('authAgeWrap', true);
    show('authCodeWrap', false);
    setText('authSubmit', '인증 코드 받기');
    setText('authMsg', '찜·취향·가격 알림은 본인 이메일에서만 볼 수 있어요. 인증 코드를 보내드릴게요.');
    var r = $('authRestart');
    if (r) r.style.display = 'none';

    var ov = $('authOverlay');
    if (ov) ov.classList.add('open');
  },

  close: function() {
    var ov = $('authOverlay');
    if (ov) ov.classList.remove('open');
    Auth.pending = null;
  },

  restart: function() {
    Auth.open($('authEmail') ? $('authEmail').value : '', Auth.pending);
  },

  submit: function() {
    var btn = $('authSubmit');
    var emEl = $('authEmail');
    var email = emEl ? emEl.value.trim() : '';
    if (!Fmt.isEmail(email)) { toast('이메일 주소를 확인해주세요'); return; }

    var body = { email: email };
    if (Auth.phase === 'code') {
      var code = ($('authCode') ? $('authCode').value : '').trim();
      if (!/^\d{6}$/.test(code)) { toast('6자리 숫자 코드를 입력해주세요'); return; }
      body.code = code;
    } else {
      // 만 14세 미만은 로그인할 수 없다 — 서버도 ageConfirmed 없이는 코드를 보내지 않는다.
      var age = $('authAge');
      if (!age || !age.checked) { toast('만 14세 이상인지 확인해 주세요'); return; }
      body.ageConfirmed = true;
    }

    if (btn) { btn.disabled = true; btn.textContent = '처리 중…'; }

    fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(function(r) {
        return r.json().catch(function() { return {}; }).then(function(d) {
          if (!r.ok || d.error) throw new Error(d.error || ('HTTP ' + r.status));
          return d;
        });
      })
      .then(function(d) {
        if (btn) btn.disabled = false;

        if (d.sent) {
          // 1단계 완료 — 코드 입력으로 넘어간다
          Auth.phase = 'code';
          Store.set(CONST.LS.EMAIL, email);
          show('authAgeWrap', false);
          show('authCodeWrap', true);
          setText('authSubmit', '인증하기');
          setText('authMsg', email + ' 으로 6자리 코드를 보냈어요. 메일함을 확인해 주세요.');
          var r2 = $('authRestart');
          if (r2) r2.style.display = 'block';
          var c = $('authCode');
          if (c) c.focus();
          return;
        }

        if (d.token) {
          Store.set(CONST.LS.TOKEN, { token: d.token, email: d.email || email, expiresAt: d.expiresAt || '' });
          Store.set(CONST.LS.EMAIL, d.email || email);
          Auth.close();
          toast('인증 완료 ✦');
          var again = Auth.pending;
          Auth.pending = null;
          if (again) again();
        }
      })
      .catch(function(err) {
        if (btn) { btn.disabled = false; btn.textContent = Auth.phase === 'code' ? '인증하기' : '인증 코드 받기'; }
        toast((err && err.message) || '인증에 실패했어요');
      });
  }
};


var Api = {
  call: function(fnName, args, onOk, onErr, retried) {
    var urlMap = {
      'searchAndSave':'/api/search','getInitData':'/api/init',
      'getDailyRecommendations':'/api/rec','getMoreOfKeyword':'/api/rec',
      'getPriceHistory':'/api/history','getHistoryBatch':'/api/history-batch',
      'askAI':'/api/ai','saveAlert':'/api/alerts','getMyAlerts':'/api/alerts',
      'deleteAlert':'/api/alerts','saveUserData':'/api/sync','loadUserData':'/api/sync',
      // profile 도 /api/sync 로 보낸다 (resource 파라미터로 구분).
      // Vercel Hobby 함수 12개 상한에 맞추려고 profile.js 를 sync.js 에 흡수했다.
      'saveUserProfile':'/api/sync','loadUserProfile':'/api/sync',
      'getPopularKeywords':'/api/init','getProfileRecommendations':'/api/rec',
      'getMonthlyRecommendations':'/api/init',
      'getPriceDropTop':'/api/init','getHotdeals':'/api/hotdeals','getExternalHotdeals':'/api/hotdeals','recordSearchStat_':'/api/stats',
      // (Vercel Hobby 함수 12개 상한 — api/payment.js 주석 참고).
      'payCancel':'/api/payment','payStatus':'/api/payment'
    };
    var url = urlMap[fnName];
    if (!url) { if (onErr) onErr(new Error('unknown fn: ' + fnName)); return; }
    var method = 'GET';
    var fetchOpts = { headers: { 'Content-Type': 'application/json' } };
    var queryUrl = url;
    if (fnName === 'searchAndSave') {
      queryUrl = url + '?keyword=' + encodeURIComponent(args[0] || '');
    } else if (fnName === 'getPriceHistory') {
      // 문자열(옛 호출) 또는 {title, productId, mall} 둘 다 받는다.
      var h = args[0];
      if (typeof h === 'string') h = { title: h };
      h = h || {};
      queryUrl = url + '?title=' + encodeURIComponent(h.title || '');
      if (h.productId) {
        queryUrl += '&productId=' + encodeURIComponent(h.productId)
                  + '&mall=' + encodeURIComponent(h.mall || '');
        if (h.vendorItemId) queryUrl += '&vendorItemId=' + encodeURIComponent(h.vendorItemId);
      }
      // deal=1 을 붙이면 서버가 구매 시점 판정을 함께 준다. 안 붙이면 예전처럼
      // 배열만 온다 — 스파크라인 같은 다른 호출부는 판정이 필요 없다.
      if (h.deal) queryUrl += '&deal=1';
    } else if (fnName === 'getHistoryBatch') {
      // 배열(옛 호출 = 상품명 목록) 또는 {titles, keys} 둘 다 받는다.
      var b = args[0];
      if (Array.isArray(b)) b = { titles: b };
      b = b || {};
      queryUrl = url + '?titles=' + encodeURIComponent(JSON.stringify(b.titles || []))
                     + '&keys='   + encodeURIComponent(JSON.stringify(b.keys   || []));
    } else if (fnName === 'getMyAlerts') {
      queryUrl = url + '?email=' + encodeURIComponent(args[0] || '');
    } else if (fnName === 'loadUserData') {
      queryUrl = url + '?email=' + encodeURIComponent(args[0] || '');
    } else if (fnName === 'loadUserProfile') {
      // resource=profile 로 sync 핸들러가 profiles 테이블 경로를 탄다.
      queryUrl = url + '?resource=profile&email=' + encodeURIComponent(args[0] || '');
    } else if (fnName === 'getDailyRecommendations') {
      queryUrl = url + '?keyword=' + encodeURIComponent(args[0] || '');
    } else if (fnName === 'getMoreOfKeyword') {
      queryUrl = url + '?keyword=' + encodeURIComponent(args[0] || '') + '&offset=' + (args[1] || 0);
    } else if (fnName === 'getProfileRecommendations') {
      queryUrl = url + '?cats=' + encodeURIComponent(JSON.stringify(args[0] || []));
    } else if (fnName === 'getHotdeals') {
      /*
       * 홈 핫딜은 «오늘 가격이 내려간 상품» 이 기본 목록이다(view=today-drop).
       *
       * 예전에는 ?limit=60&sort=score 로 엔진의 «검증 통과분» 만 받았다.
       * 2026-09-21 운영 실측으로 그 수가 2개였고, 같은 날 실제로 내려간
       * 상품은 24개였다 — 22개가 화면에 오르지 못했다. 이제 기본 목록은
       * 실제 하락분이고, 검증 통과분에는 배지가 붙어 맨 앞에 온다
       * (api/_todaydrop.js).
       *
       * 목록 자체(/api/hotdeals, ?id=, view=external)는 그대로 살아 있다 —
       * 다른 소비자가 계속 쓴다.
       *
       * 처음 5개만 보여 주되 «더보기» 때 서버를 다시 치지 않도록 최대 60개를
       * 한 번 받아 두고 클라이언트에서 10개씩 펼친다.
       */
      queryUrl = url + '?view=today-drop&limit=60';
    } else if (fnName === 'getExternalHotdeals') {
      queryUrl = url + '?view=external&limit=60&minScore=60';
    } else if (fnName === 'payPrepare' || fnName === 'payConfirm'
               || fnName === 'payCancel' || fnName === 'payStatus') {
      /*
       * 결제 요청에는 금액·plan·email 을 싣지 않는다.
       * 서버가 토큰에서 신원을, 상수에서 금액을 정한다. 여기서 보낸 값이
       * 권한 판단에 쓰이면 그게 곧 취약점이다.
       */
      method = 'POST';
      var payAct = { payPrepare: 'prepare', payConfirm: 'confirm',
                     payCancel: 'cancel', payStatus: 'status' }[fnName];
      queryUrl = url + '?action=' + payAct;
      fetchOpts.body = JSON.stringify(fnName === 'payConfirm'
        ? { authKey: (args[0] || {}).authKey, orderId: (args[0] || {}).orderId }
        : {});
    } else if (fnName === 'askAI') {
      method = 'POST';
      // view: 지금 사용자가 보고 있는 화면(검색어·정렬·필터). 없으면 서버가 알아서 넘긴다.
      queryUrl = url + '?v=3';
      if (!AppState.aiSessionId) {
        try { AppState.aiSessionId = sessionStorage.getItem('seosa_ai_session') || ''; } catch (e) {}
        if (!AppState.aiSessionId) {
          AppState.aiSessionId = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
          try { sessionStorage.setItem('seosa_ai_session', AppState.aiSessionId); } catch (e) {}
        }
      }
      fetchOpts.body = JSON.stringify({ question: args[0], contextProducts: args[1], chatHistory: args[2], profile: args[3], view: args[4], prevTop: args[5] || '', prevTopRef: args[6] || '', convState: args[7] || '', state: AppState.v3State || '', sessionId: AppState.aiSessionId });
    } else if (fnName === 'saveAlert') {
      method = 'POST';
      fetchOpts.body = JSON.stringify({ email: args[0], title: args[1], targetPrice: args[2], currentPrice: args[3], link: args[4], image: args[5], mall: args[6], productId: args[7], onDeal: !!args[8] });
    } else if (fnName === 'deleteAlert') {
      method = 'DELETE';
      fetchOpts.body = JSON.stringify({ email: args[0], title: args[1] });
    } else if (fnName === 'saveUserData') {
      method = 'POST';
      queryUrl = url + '?email=' + encodeURIComponent(args[0] || '');
      try { var d = JSON.parse(args[1]); fetchOpts.body = JSON.stringify(d); } catch(e) { fetchOpts.body = args[1]; }
    } else if (fnName === 'saveUserProfile') {
      method = 'POST';
      queryUrl = url + '?resource=profile&email=' + encodeURIComponent(args[0] || '');
      fetchOpts.body = JSON.stringify(args[1] || {});
    } else if (fnName === 'recordSearchStat_') {
      queryUrl = url + '?keyword=' + encodeURIComponent(args[0] || '');
    }
    fetchOpts.method = method;

    var authEmail = Auth.FNS[fnName] ? String((args && args[0]) || '') : '';
    if (authEmail) {
      var tk = Auth.tokenFor(authEmail);
      if (tk) fetchOpts.headers.Authorization = 'Bearer ' + tk;
    } else if (Auth.TOKEN_FNS[fnName]) {
      // 저장된 세션 토큰을 그대로 보낸다. 서버가 서명을 검증해 신원을 정한다.
      var tk2 = Auth.tokenFor('');
      if (tk2) fetchOpts.headers.Authorization = 'Bearer ' + tk2;
    }

    // 응답 헤더로 오는 부가 정보(가격 출처 등). onOk의 두 번째 인자로 넘긴다.
    // 기존 콜백은 인자를 하나만 받으므로 그대로 두어도 아무 영향이 없다.
    var meta = { source: '', blocked: false, partialStale: false, partialResults: false, correct: '', correctKind: '', suggest: [] };
    fetch(queryUrl, fetchOpts)
      .then(function(r) {
        try {
          meta.source = r.headers.get('X-Seosa-Source') || '';
          meta.blocked = r.headers.get('X-Seosa-Blocked') === '1';
          meta.partialStale = r.headers.get('X-Seosa-Partial-Stale') === '1';
          meta.partialResults = r.headers.get('X-Seosa-Partial-Results') === '1';

          /*
           * 검색어 보정 / 대체 검색어.
           * 한글은 헤더에 그대로 실을 수 없어 서버가 encodeURIComponent 해서 보낸다.
           * 결과가 0건일 때만 채워진다 (api/search.js 참고).
           */
          var c = r.headers.get('X-Seosa-Correct');
          if (c) { meta.correct = decodeURIComponent(c); meta.correctKind = r.headers.get('X-Seosa-Correct-Kind') || ''; }
          var s = r.headers.get('X-Seosa-Suggest');
          if (s) {
            meta.suggest = s.split('|').map(function(x) {
              try { return decodeURIComponent(x); } catch (e2) { return ''; }
            }).filter(Boolean);
          }
        } catch (e) { /* 헤더를 못 읽어도 결과 표시는 계속한다 */ }

        // r.ok를 안 보면 500 응답의 에러 본문이 그대로 성공 콜백으로 넘어가
        // 실패가 성공처럼 보인다 (동기화 저장이 조용히 실패하던 원인).
        return r.json().catch(function() { return {}; }).then(function(body) {
          /*
           * 인증이 필요하다는 응답이면 인증 창을 띄우고, 끝난 뒤 같은 요청을
           * 한 번만 다시 보낸다. 여기서 처리하므로 호출부는 인증을 몰라도 된다.
           * retried 플래그가 없으면 계속 401을 받을 때 무한히 반복하게 된다.
           */
          if (r.status === 401 && body && body.needsAuth && !retried) {
            Auth.clear();
            var retryEmail = authEmail || Store.get(CONST.LS.EMAIL, '') || '';
            Auth.open(retryEmail, function() {
              Api.call(fnName, args, onOk, onErr, true);
            });
            return Promise.reject({ handled: true });
          }
          if (!r.ok || (body && body.error)) {
            /*
             * 상태코드와 본문을 오류 객체에 실어 보낸다.
             * 호출부가 상태코드와 안전하게 정리된 본문을 함께 볼 수 있게 한다.
             * 기존 호출부는 err.message 만 쓰므로 그대로 동작한다.
             */
            var err = new Error((body && body.error) || ('HTTP ' + r.status));
            err.status = r.status;
            err.body = body || {};
            throw err;
          }
          if (fnName === 'askAI' && body && typeof body.answer === 'string') {
            body.text = body.answer;
            body.items = Array.isArray(body.cards) ? body.cards.map(function(c) {
              return Object.assign({}, c, { lprice: c.price, collectedAt: c.priceObservedAt });
            }) : [];
            var stateToken = typeof body.state === 'string' ? body.state : body.state && body.state.token;
            if (typeof stateToken === 'string') AppState.v3State = stateToken;
          }
          return body;
        });
      })
      .then(function(data) {
        if (fnName === 'getInitData') { if (onOk) onOk(data); }
        else if (fnName === 'getPopularKeywords') { if (onOk) onOk(data.popular || data || []); }
        else if (fnName === 'getMonthlyRecommendations') { if (onOk) onOk(data.monthly || data); }
        else if (fnName === 'getPriceDropTop') { if (onOk) onOk(data.priceDrop || data || []); }
        else if (fnName === 'getHotdeals') { if (onOk) onOk(data.items || []); }
        else if (fnName === 'getExternalHotdeals') { if (onOk) onOk(data.items || []); }
        else if (fnName === 'getDailyRecommendations' || fnName === 'getMoreOfKeyword') { if (onOk) onOk(data); }
        else if (fnName === 'loadUserData') { if (onOk) onOk({ success: data.success, data: JSON.stringify(data.data || {}) }); }
        else { if (onOk) onOk(data, meta); }
      })
      // handled 는 인증 창으로 넘긴 경우다. 오류 토스트를 띄우면 안 된다.
      .catch(function(e) { if (e && e.handled) return; if (onErr) onErr(e); });
  },
  fire: function(fnName, args) { Api.call(fnName, args); },

  /**
   * /api/rec 직접 호출 (offset 페이지네이션용).
   *
   * 예전에는 fetch().then(r => r.json()) 만 하고 r.ok 를 보지 않았다.
   * 서버가 500과 함께 {error:"..."} 를 줘도 성공 경로로 들어가서
   * products 가 undefined 인 채 조용히 빈 그리드가 됐다 — 사용자는 이유를 모른다.
   */
  rec: function(keyword, offset) {
    return fetch('/api/rec?keyword=' + encodeURIComponent(keyword || '')
        + '&offset=' + (parseInt(offset, 10) || 0))
      .then(function(r) {
        return r.json().catch(function() { return {}; }).then(function(body) {
          if (!r.ok || (body && body.error)) {
            throw new Error((body && body.error) || ('HTTP ' + r.status));
          }
          return body;
        });
      });
  }
};


/* ============================================================
 *  [7] Skeleton — 로딩 스켈레톤 노출 제어
 * ========================================================== */
var Skeleton = {
  html: function(n) {
    var s = '';
    for (var i = 0; i < (n || 8); i++) {
      s += '<div class="skel-card"><div class="skel-thumb"></div>'
        + '<div class="skel-body"><div class="skel-line"></div><div class="skel-line short"></div></div></div>';
    }
    return s;
  },

  /** 사용: var sk = Skeleton.start(el, 8);  ...응답...  sk.done(function(){ 렌더 }); */
  start: function(el, count) {
    var shown = false, startAt = 0, resolved = false;

    var timer = setTimeout(function() {
      if (resolved || !el) return;
      el.innerHTML = Skeleton.html(count);
      shown = true;
      startAt = Date.now();
    }, CONST.SKELETON.DELAY_MS);

    return {
      done: function(render) {
        resolved = true;
        clearTimeout(timer);
        if (!shown) { render(); return; }
        var wait = Math.max(0, CONST.SKELETON.MIN_MS - (Date.now() - startAt));
        if (wait === 0) render();
        else setTimeout(render, wait);
      }
    };
  },

  /** 스켈레톤 없이 바로 실행하는 더미 */
  noop: function() { return { done: function(f) { f(); } }; }
};


/* ============================================================
 *  [7-2] MallBrand — 몰 이름을 보여주는 유일한 통로
 *
 *  검색 카드·비교표·위시리스트·최근 본 상품이 각자 몰 이름을 그려 왔는데,
 *  ADPICK cp_name(예: '오늘의집', 'SSG')이 들어오면서 네 곳을 따로 손봐야
 *  했다. 그 반복을 없애려고 렌더링을 이 한 곳으로 모은다.
 *
 *  ★ mall(백엔드 raw 식별자)은 여기서 색상 판단에 절대 쓰지 않는다.
 *    항상 mallLabel(사용자에게 보여줄 실제 이름)만 본다. mall 파라미터는
 *    mallLabel이 비어 있을 때의 폴백 표시값으로만 쓰인다.
 * ========================================================== */
var MallBrand = {
  /*
   * 실제로 확인된 브랜드 컬러만 넣는다 — 확인 안 된 몰의 색을 지어내지 않는다.
   * 전부 "실제 헤더에 쓰이는 로고 파일"을 직접 받아 픽셀/SVG fill을 확인했다
   * (소셜 공유용 배너 이미지는 캠페인마다 달라질 수 있어 배제).
   *
   *   쿠팡 / 알리(익스프레스) — 이 파일에 이미 있던 기존 배지 색(--coupang/--ali).
   *   오늘의집   — 2026-08-27, 헤더 로고 SVG(ohou.se, asset.ohousecdn.com)의
   *              fill="#00a1ff"를 원본에서 직접 확인. 소셜 배너 픽셀 실측과도 일치.
   *   예스이십사 — 헤더 로고 이미지(image.yes24.com/.../logoN4.png) 픽셀 실측,
   *              단일 색이 94% 이상.
   *   GS SHOP    — 헤더 로고 이미지(static.m-gs.kr/.../logo_pc.png) 픽셀 실측,
   *              단일 색이 90%.
   *   롯데홈쇼핑 — 헤더 로고 이미지(image.lotteimall.com/.../h_homeshopping.png)
   *              픽셀 실측, 단일 색이 89%.
   *   보리보리   — 공식 앱 아이콘(apple-touch-icon) 픽셀 실측, 단일 색이 96%.
   *
   * 확인했지만 못 넣은 몰:
   *   더블유컨셉코리아 — 헤더 로고 SVG를 직접 열어 봤고 fill="#000" 하나뿐이다.
   *                     즉 브랜드 색이 없는(흑백) 워드마크라는 게 확인된 사실이라,
   *                     "색이 없다"는 결론 자체가 실측 결과다 — 중립으로 둔다.
   *   Hmall            헤더 로고 SVG를 열어 보니 fill이 4가지(#008982 청록,
   *                     #222222 회색, #E2A807 금색, #FF5340 주황)라 한 가지로
   *                     단정할 근거가 없다 — 어느 게 "그" 브랜드색인지 추측하지 않는다.
   *   SSG              공식 사이트가 접근 정책상 막혀 있고, 소셜 배너에는 서로
   *                     다른 색 3가지가 비슷한 비중으로 섞여 있어 판단 근거가 없다.
   *
   * 위 두 곳은 나중에 공식 브랜드 가이드 문서로 확인되면 추가하면 된다.
   */
  COLORS: {
    '쿠팡': 'var(--coupang)',
    '알리익스프레스': 'var(--ali)',
    '알리': 'var(--ali)',
    '오늘의집': '#00a1ff',
    '예스이십사': '#0080ff',
    'GS SHOP': '#0088ff',
    '롯데홈쇼핑': '#cd3129',
    '보리보리': '#fdd137'
  },

  /** 확인된 브랜드 컬러가 있으면 그 값을(CSS 색상 문자열), 없으면 null을 돌려준다. */
  colorOf: function(label) {
    return MallBrand.COLORS[label] || null;
  },

  /**
   * 몰 표시 컴포넌트. 검색 카드/썸네일 배지, 비교표, 위시리스트, 최근 본
   * 상품이 전부 이 함수 하나만 호출한다.
   *
   * @param {string} mall       백엔드 raw 식별자(예: 'ADPICK', '쿠팡'). 색상
   *                            판단에는 쓰이지 않고, mallLabel이 없을 때의
   *                            폴백 표시값으로만 쓰인다.
   * @param {string} mallLabel  사용자에게 보여줄 실제 몰 이름(ADPICK은 cp_name
   *                            기반, 예: '오늘의집'). 있으면 항상 이 값을 보여준다.
   * @param {object} [opts]
   *   variant  'chip'(기본 — 점 + 텍스트, 카드/비교표/위시/최근본) |
   *            'pill'(썸네일 코너 배지)
   *   cls      pill일 때 기존 배지 클래스(b-coupang 등)를 그대로 넘겨준다 —
   *            색이 확인 안 된 몰은 이 클래스의 CSS 색을 그대로 쓴다.
   */
  render: function(mall, mallLabel, opts) {
    var variant = (opts && opts.variant) || 'chip';
    var label = mallLabel || mall || '';
    var color = MallBrand.colorOf(label);
    // 로고 이미지 자산이 아직 없어(2026-08-27 기준) 텍스트로만 그린다.
    // 색이 확인되면 인라인 style로 얹는다 — 기존 클래스 색을 항상 덮어써야
    // 하므로(예: ADPICK 공통색보다 우선), specificity 싸움 없이 인라인이 낫다.
    if (variant === 'pill') {
      /*
       * 예전엔 확인된 색을 텍스트 전체에 칠했다(예: 쿠팡 배지 전체가 빨강,
       * 오늘의집 배지 전체가 파랑). 카드가 여러 장 늘어서면 그 강한 원색이
       * 반복돼 화면이 단조롭고 촌스러워 보인다는 피드백을 받았다(2026-08-27).
       * 이제는 점 하나에만 브랜드색을 쓰고 글자는 무채색(ink)으로 둔다 —
       * chip 변형(.mall-brand)과 같은 절제된 방식이다. color:var(--ink)를
       * 인라인으로 못박아 기존 .badge.b-coupang 같은 클래스 색을 확실히 덮는다.
       */
      var baseCls = (opts && opts.baseCls) || 'badge';
      var pillCls = (opts && opts.cls) || '';
      var cls = baseCls + ' ' + Fmt.esc(pillCls) + (color ? ' has-accent' : '');
      var pillStyle = color ? ' style="--brand-color:' + color + ';color:var(--ink)"' : '';
      return '<span class="' + cls + '"' + pillStyle + '>' + Fmt.esc(label) + '</span>';
    }
    var chipCls = 'mall-brand' + (color ? ' has-color' : '');
    var dotStyle = color ? ' style="--brand-color:' + color + '"' : '';
    return '<span class="' + chipCls + '"' + dotStyle + '>' + Fmt.esc(label) + '</span>';
  }
};


/* ============================================================
 *  [8] Card — 상품 카드 렌더링
 *  ★ [v4.0] 긴 cardHTML을 조각 함수로 분해
 * ========================================================== */
var Card = {

  thumbHTML: function(it, m, glyph) {
    var src = Fmt.safeUrl(it.image);
    /*
     * ★ data-act="img-fail-hook" 을 뗐다 (2026-09-02 UX 감사).
     *
     *   이 값에는 핸들러가 없다. 이미지 로드 실패는 document 의 캡처링
     *   'error' 리스너가 img.tagName 으로 잡으므로 이 속성은 쓰이지 않는다.
     *   그런데 클릭 위임은 e.target.closest('[data-act]') 로 **가장 가까운**
     *   data-act 를 찾고, 핸들러가 없으면 거기서 멈춘다(위로 올라가지 않는다).
     *   그래서 상품 사진을 누르면 이 죽은 속성에 걸려 아무 일도 없었다.
     */
    var img = src
      ? '<img src="' + Fmt.esc(src) + '" loading="lazy" referrerpolicy="no-referrer" alt="">'
      : '<span class="glyph">' + Fmt.esc(glyph) + '</span>';

    /*
     * ★ 썸네일 위 몰 배지를 뺐다 (2026-08-30 5차).
     *
     *   판매처가 카드에 두 번 나오고 있었다 — 사진 왼쪽 위 알약 배지와
     *   사진 아래 .mall-line. 같은 사실을 두 번 말하면서, 그중 한 번은
     *   **상품 사진을 가리는 방식**으로 말했다.
     *
     *   지시 5의 위계에서 판매처는 세 번째다. 사진 위에 얹혀 가장 먼저
     *   눈에 들어올 자리가 아니다. .mall-line 한 곳만 남긴다.
     *   (m 은 비교표 등 다른 곳에서 계속 쓰므로 인자는 그대로 둔다)
     */
    /*
     * 사진을 누르면 가격 기록이 열린다 (= 아래 「가격 기록」 버튼과 같은 동작).
     *
     * 쇼핑 화면에서 상품 사진을 누르는 것은 가장 본능적인 동작인데, 여기서는
     * 아무 일도 일어나지 않았다. 같은 앱의 가격 원장은 행 전체가 눌려 모달이
     * 열린다 — 두 화면이 서로 다른 규칙을 갖고 있었다.
     *
     * tabindex/role 은 일부러 주지 않는다. 같은 동작을 하는 <button>(「가격
     * 기록」)이 이미 카드마다 있어서 키보드로는 그쪽이 잡힌다. 여기에 탭
     * 정지점을 더하면 카드 한 장에 같은 목적지가 두 번 걸린다.
     */
    return '<div class="thumb" data-act="card-history">'
      + img
      + '<button class="heart" data-act="heart">♡</button>'
      + '<button class="share-btn" data-act="card-share" title="공유하기" aria-label="공유하기">'
      +   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'
      +   '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>'
      +   '<line x1="8.6" y1="10.5" x2="15.4" y2="6.5"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/></svg>'
      + '</button>'
      /*
       * 가격 기록 버튼은 썸네일에서 아래 액션 줄(actionsHTML)로 옮겼다.
       *
       * 예전에는 여기 있었고 데스크톱 호버에서만 아래에서 올라왔다. 즉
       * 모바일 사용자에게는 존재하지 않는 기능이었고, 데스크톱에서도
       * 마우스를 올려야만 알 수 있었다 — 이 서비스의 핵심 화면(가격 추이)에
       * 이르는 유일한 경로가 그렇게 숨어 있을 이유가 없다.
       */
      + '</div>';
  },

  /** @param {boolean} isCoupang 쿠팡이면 oprice가 실제 정가(productPrice)다. */
  priceHTML: function(price, oprice, savePct, isCoupang, displayLabel) {
    /*
     * ★ 가격 0 은 가격이 아니다 (2026-08-30 4차 감사).
     *
     *   실측: lprice=0 인 상품이 카드에 **"0원"** 으로 찍혔다. 0원은
     *   "공짜"로 읽히지 "값을 모른다"로 읽히지 않는다. 수집이 실패했거나
     *   품절이라 값이 비었을 때 그것을 가격처럼 보여주면 안 된다.
     *
     *   지시대로 **추정하지 않는다** — 대신 모른다고 말한다.
     */
    if (!(price > 0)) {
      return '<div class="price-row"><div class="price price-unknown">가격 미확인</div></div>';
    }
    /*
     * ★ 「정가 대비 N원 저렴」 줄(.cmp)을 뺐다 (2026-08-30 5차).
     *
     *   같은 사실이 카드 안에서 최대 다섯 번 반복되고 있었다.
     *     -53%          (save)
     *     정가 19,900원 대비 12,420원 저렴   (cmp)
     *     ▾ 12,420원    (pchg)
     *     30일 평균보다 23% 낮아요            (why-line)
     *     31일 기록 중 최저 · 53%↓            (atl-badge)
     *
     *   다섯 개가 서로 다른 색과 모양이라, 읽는 사람은 이것들이 **다른
     *   사실**이라고 착각한다. 그래서 정가 기준 할인은 퍼센트 하나로만
     *   말한다(-53%). 금액과 기록 대비 위치는 아래 변동 줄이 맡는다.
     *
     *   ※ 지우는 것은 표시 중복이지 데이터가 아니다. oprice 는 그대로
     *     들어오고 가격 모달·비교표에서 계속 쓴다.
     */
    var save = savePct > 0 ? '<span class="save">-' + savePct + '%</span>' : '';
    return '<div class="price-row">'
      + '<div class="price">' + (displayLabel ? '<span class="canonical-price-label">' + Fmt.esc(displayLabel) + '</span>' : '')
      + Fmt.won(price) + '<span class="w">원</span></div>'
      + save + '</div>';
  },

  /** DB에서 읽어온 오래된 가격이면 기준일을 밝힌다 (실시간 검색 결과에는 안 붙는다) */
  /*
   * 관측일 스탬프. 이제 몰 이름과 같은 줄(.mall-line)의 오른쪽 끝에 붙는다 —
   * "어디서 / 언제 확인한 값인가"가 한 줄로 읽힌다.
   */
  asOfHTML: function(it) {
    var label = Fmt.asOf(it.collectedAt);
    return label ? '<span class="as-of">' + Fmt.esc(label) + '</span>' : '';
  },

  /*
   * 가격 신뢰도 배지.
   *
   * 서버(api/_trust.js)가 계산한 값을 그대로 그린다. 프론트에서 점수를 다시
   * 계산하지 않는다 — 계산이 두 곳에 있으면 화면과 AI 가 서로 다른 신뢰도를
   * 말하게 된다.
   *
   * trust 가 없으면(옛 응답 캐시 등) 아무것도 그리지 않는다. 근거 없이
   * "보통" 같은 기본값을 만들어내지 않는다.
   */
  trustHTML: function(it) {
    var t = it && it.trust;
    if (!t || !t.level) return '';

    // 전체 근거는 데스크톱 툴팁으로. 모바일에서는 모달에서 본다.
    var full = (t.reasons || []).map(function(r) { return '· ' + r.text; }).join('\n');

    return '<div class="trust t-' + Fmt.esc(t.level) + '" title="' + Fmt.esc(full) + '">'
      + '<span class="trust-dot"></span>'
      + '<span class="trust-label">' + Fmt.esc(t.label || '') + '</span>'
      + '<span class="trust-why">' + Fmt.esc(t.summary || '') + '</span>'
      + '</div>';
  },

  /*
   * 배송 표시 (2026-08-30 3차).
   *
   * ── 왜 이제야 나오는가 ──────────────────────────────────────
   * 쿠팡은 isRocket / isFreeShipping 을 처음부터 주고 있었는데, api/_shop.js
   * 가 항목을 다시 만들면서 두 필드를 빠뜨려 값이 통째로 버려지고 있었다
   * (3차 감사에서 발견, 실측 20건 중 0건). 그것을 복구하면서 화면에도 낸다.
   *
   * ── 왜 카드에 필요한가 ──────────────────────────────────────
   * 가격비교에서 "49,000원 + 무료배송" 과 "46,000원 + 배송비 4,000원" 은
   * 실제로 후자가 비싸다. 배송을 숨기면 사용자는 잘못된 최저가를 본다.
   *
   * ★ 값이 없으면 아무것도 그리지 않는다. 배송비를 모르는데 "무료배송"이라고
   *   쓰지 않는 것은 물론이고, "배송비 별도" 같은 추측도 쓰지 않는다.
   *   현재 저장 경로에는 이 값이 없으므로 홈 섹션 카드에는 뜨지 않는다 —
   *   그것이 정확한 동작이다.
   */
  shipHTML: function(it) {
    if (!it) return '';
    var tags = [];
    if (it.isRocket === true)       tags.push('<span class="ship-tag rocket">로켓배송</span>');
    if (it.isFreeShipping === true) tags.push('<span class="ship-tag free">무료배송</span>');
    return tags.length ? '<div class="ship-row">' + tags.join('') + '</div>' : '';
  },

  /*
   * 상품 상태 표시 — 중고 · 리퍼 · 해외직구 (2026-11-21).
   *
   * ── 왜 필요한가 ────────────────────────────────────────────
   * "노트북" 검색 결과에 중고(21.9만) · 리퍼(73.5만) · 신품(56.9만)이
   * 아무 구분 없이 가격순으로 섞여 있었다. 최저가 비교 서비스에서 이건
   * 단순히 지저분한 게 아니라 **틀린 비교**다. 중고 21.9만이 신품들보다
   * 위에 뜨면 사용자는 "노트북이 22만원부터 시작하는구나"로 읽는다.
   *
   * ★ 거르지 않고 표시만 한다. 중고를 일부러 찾는 사람도 있고, 서사가
   *   할 일은 선택지를 지우는 게 아니라 무엇을 고르는지 알게 하는 것이다.
   *
   * ★ 값은 서버(api/_shop.js detectCondition)가 제목·판매처명에 실제로
   *   적힌 말만 보고 판단한다. 연식이나 가격으로 추측하지 않는다 —
   *   멀쩡한 신품에 중고 딱지가 붙는 쪽이 안 붙는 쪽보다 훨씬 나쁘다.
   */
  conditionHTML: function(it) {
    if (!it) return '';
    var tags = [];
    if (it.isUsed === true)     tags.push('<span class="cond-tag used">중고</span>');
    if (it.isRefurb === true)   tags.push('<span class="cond-tag refurb">리퍼</span>');
    if (it.isOverseas === true) tags.push('<span class="cond-tag overseas">해외직구</span>');
    return tags.length ? '<div class="cond-row">' + tags.join('') + '</div>' : '';
  },

  /*
   * 카드 액션 한 줄.
   *
   * 세 행동을 그대로 유지하되(비교·알림·구매) 세로 스택 3개 → 가로 1줄로
   * 바꾼다. 라벨도 줄인다 — 카드 안에서 "몰별 가격 비교"는 문장이지 버튼
   * 이름이 아니다. 무엇을 하는지는 맥락(상품 카드)이 이미 말한다.
   *
   * ★ data-act 는 한 글자도 바꾸지 않는다. 계측(external_shop_click ·
   *   comparison_open · price_alert_add)과 이벤트 위임이 전부 이 값에 걸려 있다.
   */
  actionsHTML: function(it) {
    /*
     * ★ 판매처 링크가 없으면 구매 버튼을 살려 두지 않는다 (지시 20항).
     *   예전에는 버튼이 그대로 있고 누르면 토스트만 떴다 — 누를 수 있게
     *   생겼는데 아무 데도 못 가는 버튼은 사용자를 한 번 속이는 것이다.
     *   버튼 자체를 지우지는 않는다(카드 줄 구조가 흔들린다). 눌리지 않는
     *   상태로 두고 왜 못 누르는지 이름으로 알린다.
     */
    /*
     * ★ 액션 줄을 되돌렸다 (2026-09-02).
     *
     *   목업을 따라 이 줄을 통째로 빼고 "가격 모달에 다 있으니 기능 손실은
     *   없다"고 판단했었다. 틀린 판단이었다. 구매는 이 서비스에서 가장 자주
     *   쓰는 행동인데, 그걸 «모달을 한 번 열어야» 닿는 자리로 옮긴 것은
     *   기능을 옮긴 게 아니라 **한 단계 멀리 치운 것**이다. 목록에서 바로
     *   살 수 있어야 한다.
     *
     *   모달 하단의 같은 액션들은 그대로 둔다 — 상세를 보다가 사는 경로도
     *   여전히 필요하다. 두 자리 모두에 있는 것이 맞다.
     */
    var buyInfo = Card.purchaseInfo(it);
    var hasLink = !!(buyInfo && Fmt.buyUrl(buyInfo.link, buyInfo));
    /*
     * 판매처 링크가 없으면 누를 수 있게 생긴 버튼을 두지 않는다.
     * 예전에는 버튼이 그대로 있고 누르면 토스트만 떴다 — 누를 수 있게
     * 생겼는데 아무 데도 못 가는 버튼은 사용자를 한 번 속이는 것이다.
     */
    var buy = hasLink
      ? '<button class="buy" data-act="card-buy">' + (it && it.isCanonicalGroup === true
        ? Fmt.esc(it.canonicalLowestMerchant || '최저가 판매처') + '에서 구매' : '구매하기') + '</button>'
      : '<span class="buy is-off" aria-disabled="true" title="이 상품은 판매처 링크가 확인되지 않았어요">링크 없음</span>';

    return '<div class="card-actions">'
      + '<button class="alert-btn" data-act="card-history">가격 기록</button>'
      + '<button class="alert-btn" data-act="card-compare">몰별 비교</button>'
      + '<button class="alert-btn" data-act="card-alert">알림</button>'
      + buy
      + '</div>';
  },

  /** 저장 시점 가격 대비 변동 표시 (위시/최근본 전용) */
  changeHTML: function(it) {
    var saved = Fmt.int(it.savedPrice);
    var now   = Fmt.int(it.lprice);
    if (!saved || !now || saved === now) return '';
    var diff = saved - now;
    return diff > 0
      ? '<span class="pchg down">▾ ' + Fmt.won(diff) + '원</span>'
      : '<span class="pchg up">▴ ' + Fmt.won(-diff) + '원</span>';
  },

  html: function(it) {
    if (!it || !it.title) return '';
    var m = Fmt.mall(it);
    var glyph = Fmt.glyph(it.title);
    var canonical = it.isCanonicalGroup === true && Number(it.canonicalLowestPrice) > 0;
    var cardPrice = canonical ? Fmt.int(it.displayPrice || it.canonicalLowestPrice) : Fmt.int(it.lprice);
    var priceLabel = canonical ? '최저가 · ' + String(it.displayMerchant || it.canonicalLowestMerchant || '') : '';

    // data-pid: Card.read 가 이 카드의 상품을 정확히 되찾기 위한 값.
    // 없으면 같은 이름·같은 몰의 다른 상품과 캐시 키가 겹쳐 링크가 뒤바뀐다.
    //
    // data-mall: 화면에 찍히는 .mall-line 텍스트(m.name)는 ADPICK 상품이면
    // cp_name 기반 표시 이름(예: '알리', 'SSG')일 수 있어 몰마다 문자열이 다르다.
    // 반면 상품 식별(AppState.products 조회, /api/history 재조회)에는 항상
    // 저장된 raw mall('ADPICK' 등)이 필요하다. 표시 이름과 raw mall이 같은
    // 값이라는 전제가 깨지므로(2026-08-26), 이 둘을 분리해 raw 값을 attribute로
    // 따로 심어 둔다 — Card.read가 이 값으로 되찾는다.
    return '<div class="card" data-glyph="' + glyph + '"'
      + ' data-pid="' + Fmt.esc(it.productId || '') + '"'
      // data-vid: 옵션 식별자. Drop 행의 data-vid 와 같은 이유다(Drop.rowHTML 주석).
      + ' data-vid="' + Fmt.esc(it.vendorItemId || '') + '"'
      + ' data-mall="' + Fmt.esc(it.mall || '') + '">'
      + Card.thumbHTML(it, m, glyph)
      + '<div class="info">'
      /*
       * ★ 정보 순서 (2026-08-30 5차)
       *
       *   가격 → 가격 변동 → 상품명 → 판매처(+관측일) → 배송 → 신뢰도
       *
       * 4차까지는 출처(몰)가 맨 위였다. 그런데 가격비교 서비스에서 카드를
       * 훑는 사람이 찾는 순서는 "얼마 → 쌌나 → 뭔데 → 어디서 → 배송 →
       * 믿을 만한가" 다. 판매처가 첫 줄이면 정작 비교의 대상인 값이
       * 두 번째로 밀린다.
       *
       * 상품명이 판매처보다 위인 이유: 사진만으로 구분이 안 되는 상품이
       * 많다(같은 사진, 다른 용량). 가격을 보고 "이게 뭐지" 다음에
       * "어디서" 가 온다.
       *
       * 변동 줄(.pmove)은 자리를 미리 만든다. Grid.markWhy(30일 평균 대비)와
       * markAllTimeLow(N일 기록 중 최저)가 이력 도착 후 여기에 채운다 —
       * 5차 이전에는 후자가 **사진 위에** 얹혀 상품을 가리고 있었다.
       */
      + Card.priceHTML(cardPrice, canonical ? 0 : Fmt.int(it.oprice), canonical ? 0 : Fmt.int(it.savePct), m.cls === 'b-coupang', priceLabel)
      /*
       * 가격 변동 줄. Grid.markWhy / markAllTimeLow 가 여기에 채워 넣는다.
       * 자리를 미리 만들어 두는 이유는, 이력이 늦게 도착해도 카드가
       * 다시 흔들리지 않게 하기 위해서다(레이아웃 시프트 방지).
       */
      + '<div class="pmove">' + (canonical ? '' : Card.changeHTML(it)) + '</div>'
      // 상태 뱃지(중고·리퍼·해외직구)는 제목 바로 위에 둔다. 가격을 본 직후,
      // 제목을 읽기 전에 "이게 신품인가"를 알아야 가격이 올바르게 해석된다.
      + Card.conditionHTML(it)
      + '<div class="p-title" data-act="card-history">' + Fmt.esc(it.title) + '</div>'
      + '<div class="mall-line">' + MallBrand.render(it.mall, it.mallLabel)
      +   Card.asOfHTML(it) + '</div>'
      + Card.canonicalHTML(it)
      + Card.shipHTML(it)
      + Card.trustHTML(it)
      // data-key가 있으면 상품 단위(productId+mall)로, 없으면 상품명으로 이력을 찾는다.
      + '<div class="spark" data-title="' + Fmt.esc(it.title) + '"'
      +   ' data-key="' + Fmt.esc(histKey(it)) + '"></div>'
      + Card.actionsHTML(it)
      + '</div></div>';
  },

  /** 카드에서 상품 정보 읽기 (여러 핸들러가 공유) */
  read: function(card) {
    if (!card) return null;
    var title = Fmt.textOf(card.querySelector('.p-title'));
    // 식별자는 반드시 raw mall(data-mall)을 쓴다. .mall-line 텍스트는 표시용
    // 이름(ADPICK은 cp_name 기반)이라 그걸로 조회하면 어긋난다(위 Card.html 주석 참고).
    // data-mall이 없는 옛 카드(캐시된 페이지 등)에는 텍스트로 폴백한다.
    var mall  = card.dataset.mall || Fmt.textOf(card.querySelector('.mall-line'));
    var pid   = card.dataset.pid || '';
    var vid   = card.dataset.vid || '';
    var stored = AppState.products[productKey(title, mall, pid, vid)] || {};
    return {
      title: title,
      lprice: stored.isCanonicalGroup === true ? Fmt.int(stored.lprice) : Fmt.priceOf(card.querySelector('.price')),
      mall: mall,
      // 화면에 보여줄 몰 이름. ADPICK은 cp_name 기반(예: '알리') — 위시/공유가
      // raw mall('ADPICK')을 그대로 보여주지 않도록 별도로 들고 다닌다.
      mallLabel: stored.mallLabel || mall,
      // 가격 그래프·알림이 상품명이 아니라 상품 단위로 붙도록 같이 넘긴다.
      productId: pid || stored.productId || '',
      /*
       * 옵션 식별자 (2026-10-04 운영 실측으로 추가).
       *
       * 빠져 있던 동안 검색·홈 카드에서 연 가격 모달은 vendorItemId 없이
       * /api/history 를 불렀고, 서버는 옵션을 좁히지 못해 같은 상품 페이지의
       * 다른 옵션 가격까지 한 곡선으로 섞었다 — "드립백 봉투" 2,500원 카드의
       * 그래프 최고가가 다른 옵션의 42,000원이었다. Drop.read 와 같은 기준이다.
       */
      vendorItemId: vid || stored.vendorItemId || '',
      link: stored.link || '',
      displayPrice: Fmt.int(stored.displayPrice || stored.canonicalLowestPrice),
      displayMerchant: stored.displayMerchant || stored.canonicalLowestMerchant || '',
      buyInfo: Card.purchaseInfo(stored),
      image: stored.image || '',
      // 서버가 계산한 신뢰도. 가격 모달이 근거를 그대로 다시 보여준다.
      trust: stored.trust || null,
      glyph: card.dataset.glyph || '✦'
    };
  },

  /** Canonical purchase identity is deliberately separate from representative history identity. */
  purchaseInfo: function(it) {
    if (!it) return null;
    if (it.isCanonicalGroup === true && it.canonicalLowestLink) return {
      title: it.canonicalOffers && it.canonicalOffers[0] ? it.canonicalOffers[0].title : it.title,
      link: it.canonicalLowestLink,
      productId: it.canonicalLowestProductId || '',
      mall: it.canonicalLowestMall || '',
      mallLabel: it.canonicalLowestMerchant || '',
      vendorItemId: it.canonicalLowestVendorItemId || '',
      lprice: Fmt.int(it.canonicalLowestPrice),
      isCoupang: /^(쿠팡|COUPANG)$/i.test(String(it.canonicalLowestMall || ''))
    };
    return it;
  },

  /** ACTIVE canonical 그룹만 서버가 검증해 붙인다. 각 행은 실제 판매 단위 링크를 쓴다. */
  canonicalHTML: function(it) {
    if (!it || it.isCanonicalGroup !== true || !Array.isArray(it.offers) || it.offers.length < 2) return '';
    var rows = it.offers.slice(0, 5).map(function(offer) {
      var label = Fmt.esc(offer.mallLabel || offer.mall || '판매처');
      var link = Fmt.buyUrl(offer.link, offer);
      return '<div style="display:flex;justify-content:space-between;gap:8px;font-size:.72rem;margin-top:4px">'
        + '<span>' + label + '</span><span><b>' + Fmt.won(offer.price) + '원</b>'
        + (link ? ' · <a href="' + Fmt.esc(link) + '" target="_blank" rel="nofollow sponsored noopener">보기</a>' : ' · 링크 없음')
        + '</span></div>';
    }).join('');
    var rest = it.offers.length > 5 ? '<small> 외 ' + (it.offers.length - 5) + '곳</small>' : '';
    return '<div style="margin-top:7px;padding:7px;border:1px solid var(--line);border-radius:5px">'
      + '<b style="font-size:.72rem">같은 상품 · 현재 확인된 ' + Fmt.int(it.offerCount) + '곳</b>' + rest + rows + '</div>';
  }
};

/** 이미지 로드 실패 → 이모지 폴백 (이벤트 위임으로는 error를 못 잡아서 캡처링 사용) */
document.addEventListener('error', function(e) {
  var img = e.target;
  if (!img || img.tagName !== 'IMG') return;

  var card = img.closest('.card');
  var lthumb = img.closest('.lthumb');
  var radar = img.closest('.radar-deal-thumb');
  var dthumb = img.closest('.dthumb');
  img.style.display = 'none';
  /*
   * 핫딜 썸네일 (2026-10-09). 예전엔 이 갈래가 없어 사진만 숨기고 빈 칸이 남았다.
   * ADPICK search_img.php 사진은 몇 시간 뒤 404 가 되는 임시 주소라 운영 핫딜
   * 54장 중 29장이 그 빈 칸이었다. 사진 없는 카드(Drop.rowHTML)와 같은 글리프로 맞춘다.
   */
  if (dthumb && !dthumb.querySelector('.glyph')) {
    var dcard = img.closest('.dcard');
    var g4 = document.createElement('span');
    g4.className = 'glyph';
    g4.textContent = Fmt.glyph(dcard ? dcard.getAttribute('data-title') : '');
    dthumb.appendChild(g4);
  }
  // 커뮤니티 핫딜 사진이 안 열리면 «참고 이미지» 표시만 빈 칸 위에 남던 것을
  // 사진 없는 카드와 같은 모양(⌁)으로 되돌린다.
  if (radar) {
    var note = radar.querySelector('.radar-img-note');
    if (note) note.remove();
    if (!radar.querySelector('.radar-img-fallback')) {
      var g3 = document.createElement('span');
      g3.className = 'radar-img-fallback';
      g3.textContent = '⌁';
      radar.appendChild(g3);
    }
  }
  if (card && !card.querySelector('.glyph')) {
    var g = document.createElement('span');
    g.className = 'glyph';
    g.textContent = card.dataset.glyph || '✦';
    if (img.parentNode) img.parentNode.appendChild(g);
  }
  if (lthumb && !lthumb.querySelector('.glyph')) {
    var g2 = document.createElement('span');
    g2.className = 'glyph';
    g2.textContent = '✦';
    lthumb.appendChild(g2);
  }
}, true);


/* ============================================================
 *  [9] Grid — 카드 목록 렌더링 + 스파크라인
 * ========================================================== */
var HomeSpotlight = {
  render: function(item) {
    var target = $('heroSpotlight');
    if (!target) return;
    target.innerHTML = '';
    target.hidden = true;
    if (!item || !item.title) return;

    // 홈 대표 카드는 추천 API가 준 첫 상품을 기존 카드 렌더러로 표시한다.
    // 저장·가격 기록·비교·알림·구매 이벤트는 기존 data-act 위임을 그대로 쓴다.
    AppState.products[productKey(item.title, item.mall, item.productId, item.vendorItemId)] = item;
    var wrap = document.createElement('div');
    wrap.innerHTML = Card.html(item);
    var card = wrap.firstElementChild;
    if (!card) return;
    card.classList.add('spotlight-card');
    target.appendChild(card);
    target.hidden = false;
    Motion.watchCard(card, 0);
    Grid.fillSparklines(target, [item]);
    Wish.markHearts();
  }
};

var Grid = {

  render: function(el, items, append) {
    if (!el) return;
    if (el.id === 'recGrid' && !append) {
      HomeSpotlight.render(items && items.length ? items[0] : null);
      items = items && items.length ? items.slice(1) : items;
    }
    if (!append) {
      Motion.clear(el);
      el.innerHTML = '';
    }

    if (!items || !items.length) {
      if (!append) el.innerHTML = '<div class="empty">검색 결과가 없습니다.</div>';
      return;
    }

    items.forEach(function(it, i) {
      if (!it || !it.title) return;
      // 카드의 data-mall(raw) / data-pid 와 같은 키를 써야 Card.read가 다시 찾을 수 있다.
      // 표시 이름(Fmt.mall(it).name)이 아니라 raw mall로 키를 잡아야 한다 — ADPICK은
      // cp_name에 따라 표시 이름이 상품마다 달라 키가 흩어진다(Card.html 주석 참고).
      AppState.products[productKey(it.title, it.mall, it.productId, it.vendorItemId)] = it;

      var wrap = document.createElement('div');
      wrap.innerHTML = Card.html(it);
      var card = wrap.firstElementChild;
      if (!card) return;

      el.appendChild(card);
      Motion.watchCard(card, i);
    });

    Grid.fillSparklines(el, items);
    Wish.markHearts();
  },

  fillSparklines: function(scope, items) {
    if (!GS || !scope || !items || !items.length) return;

    /*
     * 상품 단위 키가 있는 것만 조회한다. 상품명 폴백은 없앴다.
     *
     * 스파크라인 자체는 그림이지만 여기서 붙는 '역대 최저가' 뱃지
     * (markAllTimeLow)는 이 카드의 가격에 대한 주장이다. 상품명으로 찾은
     * 남의 이력으로 뱃지를 달면, 사용자는 이 상품이 역대 최저가라고 믿고
     * 클릭한다. 식별자가 없으면 그래프도 뱃지도 그리지 않는 게 맞다.
     */
    var keys = [];
    items.forEach(function(it) {
      if (!it || !it.title) return;
      var k = histKey(it);
      if (k && keys.indexOf(k) === -1) keys.push(k);
    });
    if (!keys.length) return;

    Api.call('getHistoryBatch', [{ keys: keys }], function(map) {
      if (!map) return;
      HistCache.putAll(map);   // AI 컨텍스트가 같은 이력을 다시 받지 않도록
      $$('.spark', scope).forEach(function(box) {
        var k = box.dataset.key;
        // "아직 모른다"(undefined)와 "조회했는데 기록이 없다"(빈 배열)를 구분한다.
        var hist = (k && map[k] !== undefined) ? map[k] : undefined;
        if (hist === undefined) return;
        hist = hist || [];
        box.innerHTML = Grid.sparkSVG(hist);
        Grid.markAllTimeLow(box, hist);   // ★ 역대 최저가 뱃지
        Grid.markWhy(box, hist);          // ★ 추천 근거 한 줄
      });
    }, function() { /* 스파크라인 실패가 카드 렌더를 막지 않는다 */ });
  },

  /**
   * 추천 근거 한 줄.
   *
   * ★ 새 API 를 만들지 않는다. 여기서 쓰는 이력은 fillSparklines 가 이미
   *   받아온 것이고(HistCache), 계산도 기존 PriceStat.from 을 그대로 쓴다.
   *   즉 추가 네트워크 호출 0회다.
   *
   * ★ 사용자의 행동을 문장에 넣지 않는다.
   *   "최근에 무선 이어폰을 검색해서 추천했어요" 같은 문구는 쓰지 않는다 —
   *   맞는 말이어도 감시받는 느낌을 준다. 여기 나오는 것은 전부 이 상품의
   *   가격 사실뿐이고, 개인화 근거는 섹션 헤더에서 한 번만 밝힌다.
   *
   * ★ 근거가 없으면 아무것도 그리지 않는다. "추천 상품" 같은 빈 말을 채우지 않는다.
   *   역대 최저가는 이미 썸네일 뱃지(markAllTimeLow)가 말하므로 중복해서 쓰지 않는다.
   */
  markWhy: function(sparkBox, hist) {
    var card = sparkBox.closest('.card');
    if (!card || card.querySelector('.why-line')) return;
    if (!hist || hist.length < 3) return;          // 근거로 쓸 만큼 기록이 없다

    var st = PriceStat.from(hist);
    if (!st || !st.lastPrice) return;

    var text = '';
    /*
     * ★ 방향을 함께 들고 다닌다 (2026-08-30).
     *
     * 이 줄은 "평균보다 낮아요"(좋은 소식)와 "평균보다 높아요"(나쁜 소식)를
     * 모두 쓴다. 그런데 리디자인에서 가격 근거 줄에 색을 주면서 방향을 보지
     * 않고 전부 하락색(초록)으로 칠했더니, "23% 높아요"가 초록으로 나갔다.
     * 색이 글자와 반대되는 말을 하면 글자보다 색이 먼저 읽힌다 — 사용자가
     * 비싼 상품을 싸다고 착각하게 만드는 종류의 실수다.
     */
    var dir = '';

    // 1순위 — 30일 평균 대비. 사용자가 "지금이 싼가"를 판단하는 가장 직접적인 근거.
    if (st.avg30 > 0) {
      var pct = Math.round((st.avg30 - st.lastPrice) / st.avg30 * 100);
      if (pct >= 5)       { text = '30일 평균보다 ' + pct + '% 낮아요'; dir = 'down'; }
      else if (pct <= -5) { text = '30일 평균보다 ' + Math.abs(pct) + '% 높아요'; dir = 'up'; }
    }

    // 2순위 — 직전 기록가 대비 하락. 평균 대비로 할 말이 없을 때만.
    if (!text && st.prevPrice > 0 && st.lastPrice < st.prevPrice) {
      var d = Math.round((st.prevPrice - st.lastPrice) / st.prevPrice * 100);
      if (d >= 3) { text = '직전 기록가보다 ' + d + '% 내렸어요'; dir = 'down'; }
    }

    if (!text) return;

    var div = document.createElement('div');
    div.className = 'why-line' + (dir ? ' ' + dir : '');
    div.textContent = text;
    /*
     * 가격 변동 줄(.pmove) 안에 넣는다 (5차).
     *
     * 이 한 줄이 "왜 지금 이 가격이 의미 있는가"를 말하는 유일한 문장이라
     * 가격에 붙어 있어야 한 번에 읽힌다. 4차까지는 .price-row 바로 뒤에
     * 직접 꽂았는데, 5차에서 변동에 관한 표시를 한 자리(.pmove)로 모으면서
     * 그 안으로 들어간다 — 흩어져 있으면 같은 사실이 여러 번 있는 것처럼
     * 보인다. 자리를 못 찾으면 예전 동작으로 떨어진다.
     */
    var slot = card.querySelector('.pmove');
    if (slot) {
      slot.insertBefore(div, slot.firstChild);
      return;
    }
    var priceRow = card.querySelector('.price-row');
    if (priceRow && priceRow.parentNode) {
      priceRow.parentNode.insertBefore(div, priceRow.nextSibling);
    } else {
      sparkBox.parentNode.insertBefore(div, sparkBox.nextSibling);
    }
  },

  /*
   * 현재가가 기록상 최저가면 카드에 표시.
   *
   * ── 「역대 최저가」를 버린 이유 (2026-08-30 3차 감사) ─────────
   *
   * 예전 조건은 "기록이 3개 이상 + 현재가가 그중 최저" 였고 문구는
   * **"역대 최저가"** 였다. 실측하니 검색 결과 20건 중 **10건**에 이 배지가
   * 붙었다. 절반이 역대 최저가면 그 말은 아무것도 구분해 주지 않는다.
   *
   * 더 큰 문제는 사실이 아니라는 것이다. "역대"는 이 상품이 팔린 전 기간을
   * 뜻하는데, 우리가 가진 것은 **수집을 시작한 뒤의 며칠**뿐이다.
   * 3일치 기록으로 "역대"를 말하는 것은 데이터가 뒷받침하지 않는 주장이다.
   *
   * 그래서 두 가지를 바꾼다.
   *   ① 문구를 우리가 실제로 아는 범위로 — "N일 기록 중 최저"
   *   ② 근거 문턱을 3 → 7 로 — 일주일도 안 되는 기록으로는 말하지 않는다
   *
   * 지우지는 않는다. 기록 안에서 최저인 것은 사실이고, 사용자에게 값진
   * 정보다. 다만 **아는 만큼만 말한다.**
   */
  ATL_MIN_POINTS: 7,

  markAllTimeLow: function(sparkBox, hist) {
    if (!hist || hist.length < Grid.ATL_MIN_POINTS) return;

    var card = sparkBox.closest('.card');
    if (!card || card.querySelector('.atl-badge')) return;

    var prices = hist.map(function(h) { return h.price; });
    var min = Math.min.apply(null, prices);
    var max = Math.max.apply(null, prices);
    var latest = prices[prices.length - 1];
    if (latest > min) return;   // 최저가가 아니면 뱃지 없음

    /*
     * ★ 사진 위가 아니라 가격 변동 줄로 옮겼다 (2026-08-30 5차).
     *
     *   4차까지 이 배지는 썸네일 왼쪽 아래에 초록 채움으로 얹혀 있었다.
     *   그리드 한 화면에 12장이 깔리면 상품 사진 열두 곳이 색 덩어리에
     *   가려졌고, 배지가 가리는 자리는 하필 상품 하단(신발 밑창, 병 라벨)
     *   이었다. 사실은 맞지만 **놓이는 자리가 틀렸다.**
     *
     *   지금은 가격 아래 변동 줄에 텍스트로 들어간다 — 가격을 보고
     *   "이게 싼가?"를 묻는 바로 그 자리다.
     */
    var slot = card.querySelector('.pmove');
    if (!slot) return;

    /*
     * 기록 기간을 그대로 적는다. "30일 기록 중 최저"는 검증 가능한 문장이고
     * "역대 최저가"는 아니다. 며칠치인지는 사용자가 배지에서 바로 읽는다.
     */
    var days = hist.length;

    /*
     * ★ 하루만 관측된 신저가는 "최저"로 확정하지 않는다 (2026-09-04 감사).
     *
     *   우리가 가진 가격은 쿠팡 파트너스 검색 API 의 productPrice 하나뿐이고,
     *   그 값이 상품 페이지의 실제 구매가와 항상 같지는 않다는 것이 실측으로
     *   확인됐다 (7912306911: API 22,320원 ↔ 페이지 26,900원).
     *
     *   그런 값이라도 오늘 처음 보면 이 배지가 그대로 "26일 기록 중 최저"를
     *   달았다. 운영 전체로는 쿠팡 상품 1,515개 중 1,024개가 "최신 관측 =
     *   역대 최저" 였고, 그중 159개는 그 값을 하루만 봤다.
     *
     *   같은 값을 다른 날 다시 보면 그때 확정한다. 그 전까지는 "확인 중"
     *   이라고 적는다 — 배지를 지우지는 않는다. 값이 최저인 것은 사실이고,
     *   확정되지 않았다는 것도 사실이다. 둘 다 말한다.
     *
     *   서버(api/_pricestat.statsFrom 의 lowConfirmed)와 같은 기준이다.
     *   한쪽만 고치면 카드와 모달이 다른 말을 한다.
     */
    var lowSeen = 0;
    for (var i = 0; i < prices.length; i++) if (prices[i] === min) lowSeen++;
    var confirmed = lowSeen >= CONST.LOW_CONFIRM_DAYS;

    var label = confirmed
      ? days + '일 기록 중 최저'
      : days + '일 기록 중 최저 · 확인 중';
    if (max > min) {
      var pct = Math.round((1 - min / max) * 100);
      if (pct >= 5) label += ' · ' + pct + '%↓';
    }

    var badge = document.createElement('span');
    badge.className = 'atl-badge' + (confirmed ? '' : ' unconfirmed');
    // ✦ 아이콘은 제거했다 — 장식이 사실에 무게를 더해 주지 않는다.
    badge.textContent = label;
    badge.title = confirmed
      ? days + '일치 가격 기록 안에서 지금 값이 가장 낮습니다. '
        + '수집 시작 이전의 가격은 알 수 없습니다.'
      : '이 값은 하루만 관측됐습니다. 다음 수집에서 같은 값이 다시 나오면 '
        + '최저가로 확정됩니다. 수집 시작 이전의 가격은 알 수 없습니다.';
    slot.appendChild(badge);
  },

  sparkSVG: function(hist) {
    if (!hist || hist.length < 2) return '<span class="lbl none">가격 추이 수집 중</span>';

    var pts = hist.slice(-CONST.LIMIT.SPARK_POINTS).map(function(h) { return h.price; });
    var min = Math.min.apply(null, pts);
    var max = Math.max.apply(null, pts);

    /*
     * ★ 값이 한 번도 안 움직였으면 아무것도 그리지 않는다 (6차).
     *
     * span = (max - min) || 1 이라, 모든 값이 같으면 좌표가 전부 y=H 로
     * 눌려 **아래 모서리에 붙은 직선**이 된다. 그림으로도 못 읽히고
     * 카드 안에 정체불명의 가로선 하나가 생긴다.
     *
     * 예전에는 옆의 「가격 안정」 라벨이 그 선의 뜻을 대신 말해 줬는데,
     * 6차에서 라벨을 .pmove 로 몰면서 선만 남았다. 뜻을 잃은 그림은
     * 장식이므로(지시 3·16) 자리를 비운다 — .spark:empty 가 접는다.
     *
     * 정보 손실이 아니다: 움직이지 않았다는 사실은 .pmove 가 비어 있는
     * 것으로 이미 전달된다.
     */
    if (max === min) return '';
    var W = CONST.SPARK.W, H = CONST.SPARK.H;
    var span = (max - min) || 1;

    var coords = pts.map(function(v, i) {
      return (i / (pts.length - 1) * W).toFixed(1) + ',' + (H - ((v - min) / span) * H).toFixed(1);
    });

    var last = pts[pts.length - 1], prev = pts[pts.length - 2];
    var col = last < prev ? 'var(--down)' : last > prev ? 'var(--up)' : 'var(--faint)';

    /*
     * ★ 숫자 라벨을 뺐다 (2026-08-31 6차 감사, P1)
     *
     * 예전에는 그래프 옆에 「▾ 610원」 / 「가격 안정」을 같이 찍었다.
     * 그런데 카드에는 이미 변동을 말하는 자리(.pmove)가 따로 있고,
     * 두 자리가 **서로 다른 기준**을 쓰고 있었다.
     *
     *   .pmove  30일 평균 · 직전 기록가 · 수집 이후 최저
     *   .spark  직전 기록가 대비 금액
     *
     * 실측(카드 16장 중 9장이 양쪽 다 값이 있었다):
     *   「30일 평균보다 31% 높아요」  +  「▴ 3,710원」
     *      → 같은 "올랐다"를 두 번, 다른 숫자로 말한다
     *   「9일 기록 중 최저」  +  「가격 안정」
     *      → 서로 모순처럼 읽힌다
     *
     * 지시 7의 「한 사실 = 한 표현」에 따라 **말은 .pmove 한 곳에서만**
     * 하고, 여기는 그림만 남긴다. 그래프는 숫자로 대체할 수 없는 것
     * (어떤 모양으로 움직였나)을 보여주므로 지운 것이 아니라 역할을
     * 되돌린 것이다.
     *
     * 「가격 안정」이 사라져도 정보가 없어지지 않는다 — .pmove 가 비어
     * 있다는 것이 곧 "변동에 관해 할 말이 없다"이고, 그 자리는 5차에서
     * min-height 로 계속 지켜 두었다.
     *
     * ※ 기록이 2개 미만이라 그래프 자체를 못 그리는 경우는 위에서
     *   「가격 추이 수집 중」으로 따로 처리한다. 그건 변동이 아니라
     *   데이터가 없다는 사실이라 다른 말이다.
     */
    var cy = (H - ((last - min) / span) * H).toFixed(1);

    return '<svg width="' + W + '" height="' + H + '" aria-hidden="true">'
      + '<polyline fill="none" stroke="' + col + '" stroke-width="1.6" stroke-linejoin="round" points="' + coords.join(' ') + '"/>'
      + '<circle cx="' + W + '" cy="' + cy + '" r="2.2" fill="' + col + '"/>'
      + '</svg>';
  }
};


/* ============================================================
 *  [10] Toast / 공통 UI
 * ========================================================== */
function toast(msg) {
  var t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(function() { t.classList.remove('show'); }, CONST.TOAST_MS);
}

function previewNotice(targetId) {
  setHTML(targetId, '<div class="empty"><div class="notice"><b>미리보기 모드</b>'
    + '<p>배포된 웹앱 주소에서 접속하면 실제 상품이 나옵니다.</p></div></div>');
}

/* ============================================================
 *  Focus — 모달·패널을 열고 닫을 때 포커스를 옮긴다
 *
 *  ── 왜 필요한가 (2026-08-30 4차 감사에서 발견) ────────────────
 *
 *  실측: 가격 기록 모달을 열어도 document.activeElement 가 BODY 그대로였다.
 *  즉 키보드로 쓰는 사람에게는
 *    · 모달이 떠도 포커스는 여전히 페이지 뒤쪽에 있고
 *    · Tab 을 누르면 모달이 아니라 배경 요소로 이동하며
 *    · 모달을 닫아도 원래 어디를 보고 있었는지 알 수 없다
 *  화면에는 큰 창이 떠 있는데 키보드는 그 창에 닿지 못하는 상태다.
 *
 *  ── 하는 일 ─────────────────────────────────────────────────
 *    열 때  현재 포커스를 기억하고, 모달 안 첫 요소(닫기 버튼)로 옮긴다
 *    닫을 때 기억해 둔 요소로 되돌린다
 *
 *  ★ 포커스 트랩(Tab 순환 가둠)까지는 하지 않는다. 닫힌 패널·오버레이는
 *    이미 visibility:hidden 이라 탭 순서에서 빠져 있고, 열린 모달 뒤의
 *    배경으로 Tab 이 새더라도 Escape 로 언제든 닫을 수 있다. 가둠은
 *    잘못 만들면 오히려 빠져나오지 못하는 상태를 만든다.
 * ========================================================== */
var Focus = {
  stack: [],

  /** 오버레이/패널을 열 때. sel 은 포커스를 줄 요소(없으면 첫 버튼). */
  enter: function(containerId, sel) {
    var box = $(containerId);
    if (!box) return;
    Focus.stack.push(document.activeElement || null);
    // 렌더가 끝난 뒤에 옮긴다 — 내용이 비어 있는 순간에 부르면 대상이 없다.
    setTimeout(function() {
      var t = (sel && box.querySelector(sel))
        || box.querySelector('.modal-close, .panel-close, .alert-head-close')
        || box.querySelector('button, [href], input, [tabindex]:not([tabindex="-1"])');
      if (t && typeof t.focus === 'function') { try { t.focus(); } catch (e) {} }
    }, 60);
  },

  /** 닫을 때. 열기 전에 보고 있던 곳으로 돌아간다. */
  leave: function() {
    var prev = Focus.stack.pop();
    if (!prev || typeof prev.focus !== 'function') return;
    // 그 사이 DOM 에서 사라졌을 수 있다(목록이 다시 그려진 경우).
    if (!document.contains(prev)) return;
    setTimeout(function() { try { prev.focus(); } catch (e) {} }, 40);
  }
};


/* 제휴 고지 한 줄 — HTML 에 박힌 .aff-note 와 같은 문구다(.aff-note 주석 참고). */
var AFF_NOTE_HTML = '<p class="aff-note" data-aff-note="chat"><b>제휴 안내</b><span>이 페이지에는 제휴 링크가 포함되어 있으며, 구매 시 SEOSA가 일정 수수료를 제공받습니다.</span></p>';

/* it: 그 링크를 단 항목 — 옵션(vendorItemId)이 링크와 맞는지까지 본다 (Fmt.buyUrl). */
function openLink(link, it) {
  var url = Fmt.buyUrl(link, it);
  if (url) {
    // 상품 클릭은 여기 하나로 모인다 — 카드·시세판·모달이 전부 이 함수를 부른다.
    // 링크가 실제로 열리는 경우만 센다 (링크 없는 상품은 클릭이 아니다).
    Track.click();
    window.open(url, '_blank', 'noopener,noreferrer');
  }
  else toast('구매 링크가 없는 상품이에요');
}


/* ============================================================
 *  [10-1] Theme — 다크모드
 * ========================================================== */
var Theme = {
  current: 'light',

  /** 저장된 설정 또는 시스템 설정으로 초기화 */
  init: function() {
    var saved = null;
    try { saved = localStorage.getItem(CONST.LS.THEME); } catch(e) {}

    if (saved === 'dark' || saved === 'light') {
      Theme.current = saved;
    } else {
      // 저장값 없으면 OS 설정 따라감
      var prefersDark = false;
      try {
        prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      } catch(e) {}
      Theme.current = prefersDark ? 'dark' : 'light';
    }
    Theme.apply(Theme.current, true);
  },

  apply: function(mode, silent) {
    Theme.current = mode;
    try {
      document.documentElement.setAttribute('data-theme', mode);
    } catch(e) {}

    var btn = $('themeBtn');
    if (btn) {
      btn.textContent = mode === 'dark' ? '☀' : '☾';
      btn.title = mode === 'dark' ? '라이트모드 전환' : '다크모드 전환';
    }

    // 차트가 열려 있으면 색상 갱신
    if (!silent && AppState.chart && AppState.modalHist.length) {
      try {
        var actBtn = document.querySelector('#rangeTabs button.act');
        var days = actBtn ? Fmt.int(actBtn.dataset.days) : 0;
        Modal.drawRange(days || 30);
      } catch(e) {}
    }
  },

  toggle: function() {
    var next = Theme.current === 'dark' ? 'light' : 'dark';
    Theme.apply(next);
    try { localStorage.setItem(CONST.LS.THEME, next); } catch(e) {}
    toast(next === 'dark' ? '다크모드로 전환했어요 ☾' : '라이트모드로 전환했어요 ☀');
  },

  /** 차트용 색상 (현재 테마 기준) */
  chartColors: function() {
    return Theme.current === 'dark'
      ? { line:'#F0F0EE', grid:'#2A2A2E', tick:'#65656A', tooltipBg:'#2A2A2E',
          fillTop:'rgba(240,240,238,.14)', fillBottom:'rgba(240,240,238,0)',
          point:'#151517', last:'#E5695E' }
      : { line:'#101010', grid:'#EFEFEA', tick:'#A6A69E', tooltipBg:'#101010',
          fillTop:'rgba(16,16,16,.10)', fillBottom:'rgba(16,16,16,0)',
          point:'#fff', last:'#C9362B' };
  }
};


/* ============================================================
 *  [10-2] Share — 상품 공유
 * ========================================================== */
var Share = {

  /*
   * SEOSA 상품 페이지 주소 (2026-09-02).
   *
   * 예전에는 제휴 링크만 공유됐다 — 받는 사람은 SEOSA 를 거치지 않고 판매처로
   * 바로 갔고, 가격 기록도 판정도 보지 못했다. 이제 /p/{productId} 를 함께 준다.
   * 식별자가 없는 옛 항목은 빈 문자열 (없는 주소를 만들지 않는다).
   */
  pageUrl: function(info) {
    var pid = String((info && info.productId) || '').trim();
    if (!pid || !/^[0-9a-f]{1,64}$/i.test(pid)) return '';
    var origin = (location.protocol === 'http:' || location.protocol === 'https:')
      ? location.origin : 'https://seosa.ai.kr';
    return origin + '/p/' + encodeURIComponent(pid);
  },

  /** 공유용 텍스트 생성 */
  buildText: function(info) {
    var mallText = info.mallLabel || info.mall;
    var t = '[SEOSA] ' + info.title + '\n'
      + (mallText ? mallText + ' · ' : '') + Fmt.won(info.lprice) + '원\n';
    var page = Share.pageUrl(info);
    if (page) t += '\n가격 기록 · ' + page + '\n';
    if (info.link) t += '\n' + info.link + '\n';
    t += '\n최저가 비교 · seosa.ai.kr';
    return t;
  },

  /** 클립보드 복사 (GAS iframe 환경 폴백 포함) */
  copy: function(text) {
    // 1순위: 표준 클립보드 API
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function() {
          toast('상품 정보를 복사했어요 📋');
        }, function() {
          Share.copyFallback(text);
        });
        return;
      }
    } catch(e) {}
    Share.copyFallback(text);
  },

  /** execCommand 폴백 (iframe에서도 동작) */
  copyFallback: function(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      toast(ok ? '상품 정보를 복사했어요 📋' : '복사에 실패했어요');
    } catch(e) {
      toast('복사를 지원하지 않는 환경이에요');
    }
  },

  /** 카드 공유 실행 */
  fromCard: function(btn) {
    var info = Card.read(btn.closest('.card'));
    if (!info || !info.title) return;

    var text = Share.buildText(info);

    // 모바일 네이티브 공유 시도
    try {
      if (navigator.share) {
        navigator.share({
          title: 'SEOSA · ' + info.title,
          text: info.title + ' · ' + Fmt.won(info.lprice) + '원',
          // 상품 페이지가 있으면 그것을 공유한다 — 받는 사람도 가격 기록을 본다.
          url: Share.pageUrl(info) || info.link || 'https://seosa.ai.kr'
        }).catch(function() { Share.copy(text); });
        return;
      }
    } catch(e) {}

    Share.copy(text);
  }
};


/* ============================================================
 *  [11] Search — 검색
 * ========================================================== */
var HOME_SECTIONS = ['today', 'monthly', 'recent', 'priceDrop', 'externalHot', 'forYou', 'histRec'];


/* ============================================================
 *  [10-00] Nav — 헤더 오버플로 메뉴 + 맥락 AI 질문 문구
 *
 *  모바일(≤640px)에서 .nav-link.hide-m 4개가 사라지는데 대체 경로가 없었다.
 *  하단 탭바를 새로 만들지 않고 헤더에 메뉴 하나만 얹어 목적지를 되돌린다.
 * ========================================================== */
var Nav = {

  /**
   * 맥락별 AI 질문 문구.
   *
   * 화면에 이미 있는 정보(상품명·검색어)만 쓴다. 사용자의 과거 행동이나
   * 프로필을 문장에 끌어오지 않는다 — 감시받는 느낌을 주지 않기 위해서다.
   */
  aiPrompt: function(ctx) {
    if (ctx === 'product') {
      var t = Fmt.textOf($('modalProd'));
      // "상품명 · 몰" 형태라 몰 부분은 떼고 상품명만 쓴다.
      t = String(t || '').split('  ·  ')[0].trim();
      return t ? t + ' 지금 사도 괜찮은 가격인가요?' : '이 상품 지금 사도 괜찮은 가격인가요?';
    }
    if (ctx === 'compare') {
      var c = Fmt.textOf($('cmpProd'));
      return c ? c + ' 어느 몰에서 사는 게 나을까요?' : '어느 몰에서 사는 게 나을까요?';
    }
    if (ctx === 'search') {
      var q = AppState.lastKeyword || '';
      return q ? q + ' 중에서 어떤 걸 고르면 좋을까요?' : '검색 결과 중에서 어떤 걸 고르면 좋을까요?';
    }
    /*
     * 결과 0건 화면. 'search' 와 문구를 반드시 나눠야 한다 —
     * 고를 것이 하나도 없는 화면에서 "이 중에서 어떤 걸 고를까요?" 는
     * 있지도 않은 결과를 있는 것처럼 말하는 것이다.
     */
    if (ctx === 'noresult') {
      var nq = AppState.lastKeyword || '';
      return nq ? '「' + nq + '」 로는 못 찾았어요. 제가 찾는 건 '
                : '제가 찾는 건 ';
    }
    return '';   // home / fab — 빈 채로 열어 사용자가 자유롭게 쓰게 둔다
  },

  menu: function() { return $('navMenu'); },

  toggleMenu: function() {
    var m = Nav.menu();
    if (!m) return;
    m.classList.contains('open') ? Nav.closeMenu() : Nav.openMenu();
  },

  openMenu: function() {
    var m = Nav.menu(), b = $('menuBtn');
    if (!m) return;
    m.classList.add('open');
    m.setAttribute('aria-hidden', 'false');
    if (b) b.setAttribute('aria-expanded', 'true');
  },

  closeMenu: function() {
    var m = Nav.menu(), b = $('menuBtn');
    if (!m || !m.classList.contains('open')) return;
    m.classList.remove('open');
    m.setAttribute('aria-hidden', 'true');
    if (b) b.setAttribute('aria-expanded', 'false');
  }
};

/* ============================================================
 *  [10-0] Url — 주소 ↔ 화면 상태
 *
 *  이 모듈은 순수 함수만 갖는다. location / history 를 건드리지 않는다.
 *  그래야 scripts/test-url.js 가 브라우저 없이 그대로 평가할 수 있다.
 *
 *  왜 따로 뺐나 — 2026-08-10 감사에서 나온 문제들
 *   · 같은 상태인데 URL 이 두 가지였다 ("?q=x&min=0&max=3만" 과 "?q=x&max=3만")
 *   · 파싱과 직렬화가 서로 다른 곳에 흩어져 있어 규칙이 갈라질 수 있었다
 *   · 잘못된 값 처리 규칙을 한눈에 볼 수 없었다
 *
 *  원칙
 *   1. 기본값은 주소에 넣지 않는다.
 *   2. 모르는 값은 무시하고 기본값으로 둔다 (오류를 내지 않는다).
 *   3. 같은 상태는 항상 같은 URL 이 된다 (파라미터 순서 고정 · 0 정규화).
 *   4. 기존 링크를 깨지 않는다 (옛 값도 계속 읽힌다).
 * ========================================================== */
var Url = {

  /** 허용되는 정렬 값. 여기 없는 값은 전부 기본(관련도순)이다. */
  SORTS: ['lowprice', 'highprice', 'trust', 'drop'],

  /*
   * 옛/외부 표기를 현재 값으로 옮겨 준다.
   * 링크를 손으로 만들거나 다른 문서에서 복사해 온 경우를 위한 것이다.
   * 새로 만드는 URL 에는 항상 표준 값만 쓴다 (build 참고).
   */
  SORT_ALIAS: {
    price: 'lowprice', lowest: 'lowprice',
    highest: 'highprice',
    relevance: 'default', rel: 'default', best: 'default'
  },

  TRUSTS: ['high', 'medium', 'notlow', 'fresh'],
  SHIPS: ['rocket', 'free'],
  MALLS: ['쿠팡', '네이버쇼핑', '알리익스프레스'],

  /** api/_price.js 의 MAX_PRICE 와 같은 상한. */
  MAX_PRICE: 100000000,

  /** 검색어 최대 길이. api/search.js 의 MAX_KEYWORD_LEN 과 같은 값. */
  MAX_Q: 80,

  /** 아무것도 안 건드린 상태. build() 는 이 값과 같은 항목을 주소에 넣지 않는다. */
  defaults: function() {
    return {
      q: '', sort: 'default',
      mall: 'all', minPrice: null, maxPrice: null, trust: 'all', drop: false, ship: 'all'
    };
  },

  /** 쿼리스트링에서 파라미터 하나. 없으면 ''. 깨진 인코딩도 던지지 않는다. */
  param: function(search, name) {
    try {
      var m = new RegExp('[?&]' + name + '=([^&]*)').exec(String(search || ''));
      if (!m) return '';
      return decodeURIComponent(m[1].replace(/\+/g, ' '));
    } catch (e) {
      // "%E0%A4" 같은 깨진 시퀀스. 값이 없는 것으로 본다.
      return '';
    }
  },

  /**
   * 가격 파라미터 → 숫자 또는 null.
   *
   * 0 은 null 로 접는다. "하한 0원"과 "하한 없음"은 결과가 같은데
   * URL 만 두 가지가 되기 때문이다 (?min=0&max=30000 / ?max=30000).
   * 음수 · 1억 초과 · 숫자가 아닌 값은 전부 null.
   */
  price: function(v) {
    var s = String(v == null ? '' : v).replace(/[,\s원]/g, '');
    if (!s || !/^\d+$/.test(s)) return null;
    var n = parseInt(s, 10);
    if (!isFinite(n) || n <= 0 || n > Url.MAX_PRICE) return null;
    return n;
  },

  /**
   * 쿼리스트링 → 화면 상태.
   * 어떤 입력이 와도 예외를 던지지 않는다. 모르는 값은 기본값이다.
   */
  parse: function(search) {
    var s = Url.defaults();

    s.q = String(Url.param(search, 'q') || '').trim().slice(0, Url.MAX_Q);

    var sort = String(Url.param(search, 'sort') || '').toLowerCase();
    if (Url.SORT_ALIAS[sort]) sort = Url.SORT_ALIAS[sort];
    if (Url.SORTS.indexOf(sort) > -1) s.sort = sort;

    s.minPrice = Url.price(Url.param(search, 'min'));
    s.maxPrice = Url.price(Url.param(search, 'max'));
    // 뒤집힌 범위는 바로잡는다 (min=100만 max=1만 같은 링크)
    if (s.minPrice != null && s.maxPrice != null && s.minPrice > s.maxPrice) {
      var t = s.minPrice; s.minPrice = s.maxPrice; s.maxPrice = t;
    }

    var tr = Url.param(search, 'trust');
    if (Url.TRUSTS.indexOf(tr) > -1) s.trust = tr;

    // boolean 은 명시된 값만 참으로 본다. "true"/"yes"/"0" 은 전부 거짓이다.
    s.drop = Url.param(search, 'drop') === '1';

    var sh = Url.param(search, 'ship');
    if (Url.SHIPS.indexOf(sh) > -1) s.ship = sh;

    var mall = Url.param(search, 'mall');
    if (Url.MALLS.indexOf(mall) > -1) s.mall = mall;

    return s;
  },

  /**
   * 화면 상태 → 쿼리스트링. 검색어가 없으면 빈 문자열(=홈).
   *
   * 파라미터 순서는 고정이다. 같은 상태가 항상 같은 문자열이 되어야
   * "주소가 이미 그 값이면 히스토리를 건드리지 않는다"는 판단이 성립한다.
   */
  build: function(state) {
    var d = Url.defaults();
    var s = state || d;
    var kw = String(s.q == null ? '' : s.q).trim().slice(0, Url.MAX_Q);
    if (!kw) return '';

    var parts = ['q=' + encodeURIComponent(kw)];
    if (s.sort && s.sort !== d.sort && Url.SORTS.indexOf(s.sort) > -1) parts.push('sort=' + s.sort);

    var min = Url.price(s.minPrice);
    var max = Url.price(s.maxPrice);
    if (min != null) parts.push('min=' + min);
    if (max != null) parts.push('max=' + max);

    if (s.trust && Url.TRUSTS.indexOf(s.trust) > -1) parts.push('trust=' + s.trust);
    if (s.drop) parts.push('drop=1');
    if (s.ship && Url.SHIPS.indexOf(s.ship) > -1) parts.push('ship=' + s.ship);
    if (s.mall && Url.MALLS.indexOf(s.mall) > -1) parts.push('mall=' + encodeURIComponent(s.mall));

    return '?' + parts.join('&');
  },

  /** AppState → build() 가 먹는 모양. */
  fromApp: function(appState) {
    var f = appState.facets || {};
    return {
      q: appState.lastKeyword, sort: appState.sort,
      mall: f.mall, minPrice: f.minPrice, maxPrice: f.maxPrice,
      trust: f.trust, drop: f.drop, ship: f.ship
    };
  }
};


/* ============================================================
 *  [10-1] Filters — 검색 결과 상세 필터 (가격 / 신뢰도 / 하락 / 배송)
 *
 *  설계 원칙
 *   1. 없는 정보로 거르지 않는다.
 *      배송 필터는 isRocket / isFreeShipping 값이 실제로 있는 결과에서만 뜬다.
 *      (쿠팡 응답에는 있지만 예전 캐시에는 없다 — api/_coupang.js 주석 참고)
 *   2. 신뢰도 기준을 새로 만들지 않는다.
 *      서버가 붙여준 trust.level 을 그대로 쓴다 (high/medium/low/stale/unknown).
 *   3. "가격 하락" 은 지금 싸다는 뜻이 아니다.
 *      서버가 price_drop_top + _price.plausibleDrop 으로 판정해 붙여준
 *      priceChange 가 있을 때만 하락으로 본다.
 *   4. 비정상 가격은 가격 범위 계산에서 뺀다 (api/_price.parsePrice 와 같은 규칙).
 * ========================================================== */
var Filters = {

  /** api/_price.js 의 MAX_PRICE 와 같은 값. 이걸 넘으면 가격이 아니라 파싱 사고다. */
  MAX_PRICE: 100000000,

  /** 빠른 선택 구간. 실제 products 가격 분포(중앙값 34,090원)를 보고 정했다. */
  QUICK: [
    { label: '3만원 이하',    min: 0,      max: 30000 },
    { label: '3~10만원',      min: 30000,  max: 100000 },
    { label: '10~50만원',     min: 100000, max: 500000 },
    { label: '50만원 이상',   min: 500000, max: null }
  ],

  /**
   * 이 상품의 "필터 계산에 쓸 수 있는" 가격. 못 쓰면 null.
   * api/_price.parsePrice 와 같은 판정이다 — 0 이하, 1억 초과, 숫자가 아닌 값은 뺀다.
   */
  price: function(it) {
    var n = parseInt(it && it.lprice, 10);
    if (!isFinite(n) || n <= 0 || n > Filters.MAX_PRICE) return null;
    return n;
  },

  /** 서버가 붙여준 신뢰도 등급. 없으면 'unknown'. */
  level: function(it) {
    return (it && it.trust && it.trust.level) || 'unknown';
  },

  /** 서버가 판정한 "실제 하락" 여부. 현재가가 싸다는 것과는 다르다. */
  dropped: function(it) {
    return !!(it && it.priceChange && it.priceChange.dropPct > 0);
  },

  /* ── 개별 조건 ── */

  okMall: function(it, f) {
    if (!f.mall || f.mall === 'all') return true;
    var m = Fmt.mall(it);
    if (f.mall === '쿠팡')           return m.cls === 'b-coupang';
    if (f.mall === '알리익스프레스') return m.cls === 'b-ali';
    if (f.mall === 'adpick')         return m.cls === 'b-adpick';
    return m.cls === 'b-naver';
  },

  okPrice: function(it, f) {
    if (f.minPrice == null && f.maxPrice == null) return true;
    var p = Filters.price(it);
    // 가격을 못 읽는 상품은 범위 안에 있다고 말할 근거가 없다. 범위를 걸면 뺀다.
    if (p == null) return false;
    if (f.minPrice != null && p < f.minPrice) return false;
    if (f.maxPrice != null && p > f.maxPrice) return false;
    return true;
  },

  /**
   * 신뢰도. 서버 등급을 그대로 해석만 한다.
   *   high    신뢰 높음만
   *   medium  보통 이상 (high + medium)
   *   notlow  확인 필요(low) / 확인 불가(unknown) 제외
   *   fresh   오래된 가격(stale) 제외
   */
  okTrust: function(it, f) {
    if (!f.trust || f.trust === 'all') return true;
    var lv = Filters.level(it);
    if (f.trust === 'high')   return lv === 'high';
    if (f.trust === 'medium') return lv === 'high' || lv === 'medium';
    if (f.trust === 'notlow') return lv !== 'low' && lv !== 'unknown';
    if (f.trust === 'fresh')  return lv !== 'stale';
    return true;
  },

  okDrop: function(it, f) {
    return !f.drop || Filters.dropped(it);
  },

  okShip: function(it, f) {
    if (!f.ship || f.ship === 'all') return true;
    // 값이 없는(null) 상품은 "로켓배송이 아니다" 가 아니라 "모른다" 다. 추측하지 않고 뺀다.
    if (f.ship === 'rocket') return it.isRocket === true;
    if (f.ship === 'free')   return it.isFreeShipping === true;
    return true;
  },

  /**
   * 전체 조건 적용. except 로 지정한 조건 하나는 건너뛴다
   * (그 버튼을 눌렀을 때 몇 개가 남는지 세는 데 쓴다 — 눌러도 0건인 버튼을 알려주기 위해).
   */
  matches: function(it, f, except) {
    if (!it) return false;
    if (except !== 'mall'  && !Filters.okMall(it, f))  return false;
    if (except !== 'price' && !Filters.okPrice(it, f)) return false;
    if (except !== 'trust' && !Filters.okTrust(it, f)) return false;
    if (except !== 'drop'  && !Filters.okDrop(it, f))  return false;
    if (except !== 'ship'  && !Filters.okShip(it, f))  return false;
    return true;
  },

  /** 어떤 조건 하나만 바꿔서 세어 본다. */
  countWith: function(group, patch) {
    var f = {};
    for (var k in AppState.facets) f[k] = AppState.facets[k];
    for (var k2 in patch) f[k2] = patch[k2];
    return AppState.results.filter(function(it) { return Filters.matches(it, f); }).length;
  },

  /** 이 결과 목록이 배송 정보를 가지고 있는가 (하나라도 boolean 이면 있다). */
  hasShipData: function() {
    return AppState.results.some(function(it) {
      return it && (typeof it.isRocket === 'boolean' || typeof it.isFreeShipping === 'boolean');
    });
  },

  hasDropData: function() {
    return AppState.results.some(Filters.dropped);
  },

  reset: function() {
    AppState.facets = { mall: 'all', minPrice: null, maxPrice: null, trust: 'all', drop: false, ship: 'all' };
  },

  /** 입력창의 "50,000" / "5만" 같은 값을 숫자로. 못 읽으면 null. */
  parseInput: function(v) {
    var s = String(v == null ? '' : v).replace(/[,\s원]/g, '');
    if (!s) return null;
    var man = /^(\d+(?:\.\d+)?)만$/.exec(s);
    if (man) s = String(Math.round(parseFloat(man[1]) * 10000));
    if (!/^\d+$/.test(s)) return null;
    var n = parseInt(s, 10);
    if (!isFinite(n) || n < 0 || n > Filters.MAX_PRICE) return null;
    return n;
  },

  /**
   * 필터 한 줄을 켜고 끈다.
   *
   * 공용 show() 는 display:block 을 넣는데, .facet-row 는 flex 라야 라벨과
   * 칩이 한 줄에 선다. block 으로 덮이면 모바일에서 줄이 무너진다.
   */
  showRow: function(id, on) {
    var el = $(id);
    if (el) el.style.display = on ? 'flex' : 'none';
    /*
     * 상세 필터 바를 켜고 끌 때 모바일 토글 버튼도 함께 따라간다.
     *
     * ★ 왜 접는가 (2026-08-30, 5차에서 데스크톱까지 확대)
     *   상세 필터는 가격 4칸 + 신뢰도 5칸 + 배송이라 세로로 길다. 실측에서
     *   이 바 하나가 모바일 첫 결과 카드를 y=610 까지 밀어냈다. 결과를 보러
     *   온 사람에게 결과보다 필터를 먼저 두 화면 보여주는 셈이다.
     *   4차까지는 데스크톱만 펼쳐 뒀는데, 1280px 에서도 첫 상품 앞에
     *   상자 22개가 놓이는 건 마찬가지였다 — 폭이 아니라 순서의 문제다.
     *   이제 두 화면 모두 기본 접힘이고, 필요한 사람만 편다.
     */
    if (id === 'facetBar') {
      var t = $('facetToggle');
      if (t) t.style.display = on ? 'inline-flex' : 'none';
      if (!on && el) el.classList.remove('open');
    }
  },

  /** 모바일 상세 필터 접기/펴기 */
  toggleFacets: function() {
    var el = $('facetBar');
    var t = $('facetToggle');
    if (!el) return;
    var open = el.classList.toggle('open');
    if (t) t.setAttribute('aria-expanded', open ? 'true' : 'false');
  },

  /** 화면 갱신 — 버튼 활성 상태, 개수, 줄 노출 여부, 요약. */
  render: function() {
    var f = AppState.facets;
    var total = AppState.results.length;
    var shown = Search.viewList().length;

    // 가격 빠른 선택
    var pq = $('priceQuick');
    if (pq) {
      pq.innerHTML = Filters.QUICK.map(function(q, i) {
        var on = f.minPrice === q.min && f.maxPrice === q.max;
        var n = Filters.countWith('price', { minPrice: q.min, maxPrice: q.max });
        return '<button class="facet-btn' + (on ? ' act' : '') + (n === 0 && !on ? ' void' : '')
          + '" data-act="price-quick" data-idx="' + i + '">' + Fmt.esc(q.label)
          + '<span class="fcount">' + n + '</span></button>';
      }).join('');
    }

    // 신뢰도
    var trustCounts = {
      high:   Filters.countWith('trust', { trust: 'high' }),
      medium: Filters.countWith('trust', { trust: 'medium' }),
      notlow: Filters.countWith('trust', { trust: 'notlow' }),
      fresh:  Filters.countWith('trust', { trust: 'fresh' })
    };
    setText('fcTrustHigh',   trustCounts.high);
    setText('fcTrustMed',    trustCounts.medium);
    setText('fcTrustNotLow', trustCounts.notlow);
    setText('fcTrustFresh',  trustCounts.fresh);
    $$('[data-act="trust"]').forEach(function(b) {
      var t = b.dataset.trust;
      b.classList.toggle('act', f.trust === t);
      b.classList.toggle('void', t !== 'all' && trustCounts[t] === 0 && f.trust !== t);
    });

    // 가격 하락 — 하락 정보를 가진 상품이 하나도 없으면 줄 자체를 숨긴다
    var dropN = Filters.countWith('drop', { drop: true });
    setText('fcDrop', dropN);
    var dropBtn = document.querySelector('[data-act="drop"]');
    if (dropBtn) dropBtn.classList.toggle('act', !!f.drop);
    Filters.showRow('frDrop', Filters.hasDropData());
    var sbDrop = $('sbDrop');
    if (sbDrop) sbDrop.style.display = Filters.hasDropData() ? '' : 'none';

    // 배송 — 값이 없는 결과에서는 줄 자체를 숨긴다 (없는 정보로 거르지 않는다)
    var hasShip = Filters.hasShipData();
    Filters.showRow('frShip', hasShip);
    if (hasShip) {
      var rocketN = Filters.countWith('ship', { ship: 'rocket' });
      var freeN   = Filters.countWith('ship', { ship: 'free' });
      setText('fcRocket', rocketN);
      setText('fcFree', freeN);
      $$('[data-act="ship"]').forEach(function(b) {
        var s = b.dataset.ship;
        var n = s === 'rocket' ? rocketN : freeN;
        b.classList.toggle('act', f.ship === s);
        b.classList.toggle('void', n === 0 && f.ship !== s);
      });
    }

    // 가격 입력창 (사용자가 타이핑 중일 때는 덮어쓰지 않는다)
    var mi = $('fMin'), ma = $('fMax');
    if (mi && document.activeElement !== mi) mi.value = f.minPrice == null ? '' : Fmt.won(f.minPrice);
    if (ma && document.activeElement !== ma) ma.value = f.maxPrice == null ? '' : Fmt.won(f.maxPrice);

    // 요약
    var active = Filters.activeLabels();
    setHTML('facetSummary',
      '<span><b>' + shown + '</b>개 표시' + (shown !== total ? ' · 전체 ' + total + '개' : '') + '</span>'
      + (active.length ? '<span>' + Fmt.esc(active.join(' · ')) + '</span>'
          + '<button class="facet-reset" data-act="facet-reset">필터 초기화</button>' : ''));

    Filters.showRow('facetBar', total > 0);
  },

  activeLabels: function() {
    var f = AppState.facets;
    var out = [];
    if (f.minPrice != null || f.maxPrice != null) {
      out.push((f.minPrice != null ? Fmt.won(f.minPrice) : '0') + '~'
        + (f.maxPrice != null ? Fmt.won(f.maxPrice) + '원' : '제한없음'));
    }
    if (f.trust && f.trust !== 'all') {
      out.push({ high: '신뢰 높음', medium: '보통 이상', notlow: '확인 필요 제외', fresh: '오래된 가격 제외' }[f.trust]);
    }
    if (f.drop) out.push('최근 가격 하락');
    if (f.ship === 'rocket') out.push('로켓배송');
    if (f.ship === 'free') out.push('무료배송');
    if (f.mall && f.mall !== 'all') out.push(f.mall);
    return out;
  }
};


var Search = {

  /*
   * 검색어 ↔ 주소.
   *
   * 지금까지 검색은 주소에 아무 흔적을 남기지 않았다. 그래서
   *   - 검색 결과를 링크로 보낼 수 없고
   *   - 새로고침하면 홈으로 돌아가고
   *   - 모바일에서 뒤로 가기를 누르면 사이트를 떠난다
   * 세 가지가 전부 안 됐다. ?q= 하나만 쓴다. 정렬·필터는 넣지 않는다 —
   * 그건 화면 상태지 공유할 대상이 아니고, 주소를 늘리면 되돌리기 어렵다.
   */
  /**
   * 현재 화면 상태를 주소에 반영한다.
   *
   * @param {object} opts
   *   replace — pushState 대신 replaceState. 히스토리 항목을 새로 만들지 않는다.
   *
   * 히스토리 정책
   *   새 검색      → push  (뒤로 가면 이전 검색으로 돌아가야 한다)
   *   필터·정렬    → push  (뒤로 가면 필터를 걸기 전으로 돌아가야 한다)
   *   주소로 복원  → 아무것도 하지 않는다 (호출부가 pushUrl 을 부르지 않는다)
   *
   * 예전에는 같은 검색어 안에서의 필터 변경을 replaceState 로 처리했다.
   * 히스토리가 덜 쌓여서 좋아 보였는데, 실제로 눌러 보면
   * "?q=노트북 → 50만원 이하 → 신뢰 높음" 상태에서 뒤로 가기를 누르면
   * 필터 두 단계를 통째로 건너뛰고 그 앞의 다른 검색어로 튀었다.
   * 사용자가 방금 한 조작이 되돌려지지 않는 쪽이 더 나쁘다.
   */
  pushUrl: function(kw, opts) {
    if (!window.history || !window.history.pushState) return;

    var state = Url.fromApp(AppState);
    state.q = kw || '';
    var url = location.pathname + Url.build(state);

    // 주소가 이미 그 값이면 히스토리를 건드리지 않는다 (같은 항목이 겹쳐 쌓이는 것을 막는다).
    if (location.pathname + location.search === url) return;

    try {
      if (opts && opts.replace) history.replaceState({ q: state.q }, '', url);
      else history.pushState({ q: state.q }, '', url);
    } catch (e) { /* file:// 등 history 를 못 쓰는 환경 */ }
  },

  /** 지금 주소가 나타내는 상태. 잘못된 값은 Url.parse 가 기본값으로 접는다. */
  urlState: function() {
    return Url.parse(location.search || '');
  },

  /**
   * 주소에 담긴 필터·정렬을 상태로 되돌린다.
   * 값이 이상하면 조용히 기본값으로 둔다 — 링크 하나 때문에 화면이 깨지면 안 된다.
   */
  readFacetsFromUrl: function() {
    var s = Search.urlState();
    Filters.reset();
    AppState.sort = s.sort;
    AppState.facets.minPrice = s.minPrice;
    AppState.facets.maxPrice = s.maxPrice;
    AppState.facets.trust = s.trust;
    AppState.facets.drop = s.drop;
    AppState.facets.ship = s.ship;
    AppState.facets.mall = s.mall;
  },

  /** 주소에 들어 있는 검색어. 없으면 빈 문자열. */
  urlKeyword: function() {
    return Search.urlState().q;
  },

  /**
   * 이 세션에서 이미 받아온 검색 결과.
   *
   * 뒤로/앞으로 갈 때마다 /api/search 를 다시 부르지 않기 위한 것이다.
   * 그 호출은 공짜가 아니다 — 서버가 products / price_history 에 다시 쓰고,
   * 쿠팡 캐시가 만료돼 있으면 쿠팡 API 까지 한 번 더 나간다.
   * 실측(2026-08-10): A→B→C 검색 후 뒤로 2번 + 앞으로 1번에
   * /api/search 3회, /api/stats 3회가 추가로 나갔다.
   */
  cache: {},
  CACHE_MAX_AGE_MS: 10 * 60 * 1000,

  cacheKey: function(kw) { return String(kw || '').trim().toLowerCase(); },

  cached: function(kw) {
    var c = Search.cache[Search.cacheKey(kw)];
    if (!c) return null;
    if (Date.now() - c.at > Search.CACHE_MAX_AGE_MS) return null;
    return c;
  },

  /**
   * @param {object} opts
   *   fromUrl — 주소 변경(최초 진입 / 새로고침 / 뒤로가기)으로 실행된 검색.
   *             히스토리를 쌓지 않고, 집계도 올리지 않고, 캐시가 있으면 재사용한다.
   */
  run: function(kw, opts) {
    var qEl = $('q');
    var fromUrl = !!(opts && opts.fromUrl);
    kw = kw || (qEl ? qEl.value.trim() : '');
    if (!kw) return;

    /*
     * 필터·정렬 상태.
     *   새 검색      → 초기화한다. 앞 검색의 "50만원 이하"가 남아 있으면
     *                  사용자는 결과가 왜 비었는지 알 수 없다.
     *   주소로 진입  → 주소에 담긴 값을 복원한다 (공유 링크 · 새로고침 · 뒤로가기).
     */
    if (fromUrl) Search.readFacetsFromUrl();
    else { Filters.reset(); AppState.sort = 'default'; Search.pushUrl(kw); }

    if (qEl) qEl.value = kw;
    AppState.lastKeyword = kw;
    HistRec.idx = 0;   // 최신 검색어 기준으로 추천 갱신되도록

    // 뒤로가기·주소 진입은 새 검색이 아니므로 세지 않는다 (아래 최근검색 집계와 같은 기준).
    if (!fromUrl) Track.ev('search_submit');

    /*
     * 최근 검색 기록과 인기 검색어 집계는 "사용자가 방금 검색한 것"만 센다.
     * 뒤로가기로 되돌아온 것은 새 검색이 아니다. 예전에는 이것도 셌기 때문에
     * 뒤로 가기를 누르는 것만으로 인기 검색어 순위가 올라갔다
     * (실측: 뒤로/앞으로 3번에 '마우스' 2회, '노트북' 2회가 더 집계됐다).
     */
    if (!fromUrl) {
      Recent.addSearch(kw);
      Api.fire('recordSearchStat_', [kw]);
    }

    var ac = $('autocomplete');
    if (ac) ac.classList.remove('open');

    // 홈 섹션 숨기고 결과 영역 열기
    HOME_SECTIONS.forEach(function(id) { show(id, false); });
    /*
     * 서비스 설명 블록을 접는다.
     *
     * ★ .values 만이 아니라 그것을 담은 섹션 전체를 접는다 (2026-08-30).
     *   같은 섹션 안에 기능 안내 카드 2장(.feature-cards)이 함께 들어 있어서,
     *   예전에는 검색 결과 화면 맨 위에 "내 취향 설정 / 가격 알림 신청"
     *   카드 두 장이 남아 있었다. 검색 결과를 보러 온 사람에게 가장 먼저
     *   보이는 것이 설정 안내인 셈이다.
     */
    var values = document.querySelector('.values');
    if (values) (values.closest('section') || values).style.display = 'none';
    /*
     * 「오늘의 기록」 바도 접는다.
     * 그 줄은 홈의 상태("오늘 가격이 내려간 상품 8개")를 말하는데, 검색
     * 결과를 보는 중에는 화면 내용과 어긋난다. 카테고리 내비게이션도 함께
     * 접힌다 — 결과 화면에는 자체 필터·정렬 바가 이미 있다.
     */
    var heroEl = document.querySelector('.hero');
    if (heroEl) heroEl.style.display = 'none';
    /*
     * 히어로 캐러셀도 접는다 (2026-10-04 390×844 실측).
     * 접지 않으면 모바일에서 780px 밴드가 결과 위에 남아, 검색 직후 첫 카드의
     * 가격·구매 버튼이 화면 밖(y≈1,100)에 있었다. 캐러셀은 화면 밖이면 스스로
     * 멈춘다(HeroCarousel.paused.out). goHome 이 되돌린다.
     */
    var bandEl = document.querySelector('.hero-band');
    if (bandEl) bandEl.style.display = 'none';

    show('results', true);
    show('sortBar', false);
    show('filterBar', false);
    show('facetBar', false);

    /*
     * 뒤로/앞으로: 이미 받아둔 결과가 있으면 네트워크를 타지 않는다.
     * 스켈레톤도 띄우지 않는다 — 이미 본 화면이 다시 로딩되는 것처럼 보이면
     * 사용자는 뒤로 가기가 느리다고 느낀다.
     */
    var hit = fromUrl ? Search.cached(kw) : null;
    if (hit) {
      Search.showResults(kw, hit.items, hit.meta);
      var resEl = $('results');
      if (resEl) resEl.scrollIntoView({ behavior: 'auto' });
      return;
    }

    setHTML('banner', '<h3><em>"' + Fmt.esc(kw) + '"</em> 큐레이션 중…</h3>');
    var res = $('results');
    if (res) res.scrollIntoView({ behavior: 'smooth' });

    var sk = Skeleton.start($('resGrid'), CONST.SKELETON.RESULT_COUNT);

    Api.call('searchAndSave', [kw],
      function(items, meta) {
        Search.cache[Search.cacheKey(kw)] = { items: items || [], meta: meta || {}, at: Date.now() };
        sk.done(function() { Search.showResults(kw, items, meta); });
      },
      function(err) {
        sk.done(function() {
          /*
           * ★ 배너도 함께 바꾼다 (2026-08-30 4차 감사).
           *
           *   예전에는 그리드에만 오류를 그렸다. 그래서 화면 위쪽은
           *   「"마우스" 큐레이션 중…」, 아래쪽은 「오류가 났어요」 가 되어
           *   **모순된 두 상태가 동시에** 보였다. 사용자는 아직 로딩 중인지
           *   실패한 것인지 알 수 없다.
           */
          setHTML('banner', '<h3><em>"' + Fmt.esc(kw) + '"</em> 검색에 실패했어요</h3>');
          setHTML('resGrid',
            '<div class="empty"><div class="notice"><b>검색 중 오류가 났어요</b>'
            + '<p>잠시 뒤 다시 시도해 주세요.</p>'
            + '<button class="empty-chip strong" data-act="search-retry" data-kw="' + Fmt.esc(kw) + '">다시 시도</button>'
            + '</div></div>');
          toast('검색 오류: ' + ((err && err.message) || '알 수 없는 오류'));
        });
      }
    );
  },

  /**
   * 결과가 0건일 때 보여줄 안내.
   *
   * "다른 키워드로 검색해 보세요" 한 줄은 아무 도움이 안 된다. 무엇으로
   * 바꿔야 하는지를 같이 준다. 후보는 서버가 우리가 실제로 가진 검색어
   * (search_stats / products.keyword) 에서 골라 보낸 것이고, 없으면
   * 화면에 이미 있는 인기 검색어로 대신한다. 없는 말을 지어내지 않는다.
   */
  emptyHelp: function(kw, meta) {
    var html = '';

    // 오타/표기 보정 — 검색을 대신 바꾸지 않고 제안만 한다
    if (meta.correct && meta.correct !== kw) {
      var why = meta.correctKind === 'spacing' ? '띄어쓰기가 다른 검색어가 있어요'
              : meta.correctKind === 'layout'  ? '한글로 바꿔서 찾아볼까요'
              : '혹시 이걸 찾으셨나요';
      html += '<div class="empty-correct">' + why + '<br>'
            + '<button class="empty-chip strong" data-act="chip" data-kw="' + Fmt.esc(meta.correct) + '">'
            + Fmt.esc(meta.correct) + '</button></div>';
    }

    var alts = (meta.suggest && meta.suggest.length)
      ? meta.suggest
      : (AppState.popularKeywords || []).map(function(p) { return p.keyword; });

    // __schema_check__ 같은 내부 점검용 키워드가 search_stats 에 들어 있다.
    // 서버 제안(api/search.js)에서는 이미 빼지만, 인기 검색어로 대신 채울 때는
    // 그대로 올라온다 — 실제로 검증 중에 화면에 노출됐다.
    // 보정 제안으로 이미 크게 보여준 말을 아래 목록에 또 넣지 않는다.
    alts = alts.filter(function(a) {
      return a && a !== kw && a !== meta.correct && a.indexOf('__') !== 0;
    }).slice(0, 6);

    if (alts.length) {
      html += '<div class="empty-alts">이런 검색어는 어떠세요</div><div class="empty-chips">'
        + alts.map(function(a) {
            return '<button class="empty-chip" data-act="chip" data-kw="' + Fmt.esc(a) + '">'
                 + Fmt.esc(a) + '</button>';
          }).join('')
        + '</div>';
    }

    /*
     * ★ 결과가 0건일 때야말로 AI 가 가장 쓸모 있다 (2026-08-30 4차 감사).
     *
     *   검색 결과 화면의 맥락 AI 진입점(#resultsAi)은 "이 결과를 더
     *   좁혀볼까요?" 라서 0건 화면에는 맞지 않아 숨겨 두었다. 그 판단은
     *   옳지만, 그 결과 **0건 화면에서 다음 행동이 인기 검색어뿐**이 됐다.
     *   찾는 물건 이름을 모르는 사람에게 남의 인기 검색어는 답이 아니다.
     *
     *   그래서 이 화면에는 맞는 문구로 따로 놓는다. 강요하지 않도록
     *   맨 아래, 텍스트 수준으로 둔다.
     */
    html += '<div class="empty-ai">'
      + '<button class="hero-ai" data-act="ai-entry" data-ctx="noresult">'
      + '찾는 걸 말로 설명해도 돼요 · 서사 AI에게 물어보기</button></div>';

    return html || '다른 키워드로 검색해 보세요.';
  },

  /**
   * @param {object} meta {source, blocked, correct, suggest} — /api/search 응답 헤더
   */
  showResults: function(kw, items, meta) {
    meta = meta || {};

    if (!items || !items.length) {
      /*
       * 결과 0건에는 두 가지가 있다. 둘을 같은 문구로 처리하면 안 된다.
       *   - 정말로 그런 상품이 없다      → 다른 키워드를 권한다
       *   - 쿠팡을 못 불러왔다(차단·한도) → 우리 쪽 문제다. 그렇게 말한다
       */
      if (meta.partialResults || meta.blocked || meta.source === 'none') {
        setHTML('banner', '<h3><em>"' + Fmt.esc(kw) + '"</em> 가격을 불러오지 못했어요</h3>');
        setHTML('resGrid', '<div class="empty">쇼핑몰 연결이 일시적으로 원활하지 않아요.'
          + '<br>잠시 후 다시 시도해 주세요.</div>');
      } else {
        setHTML('banner', '<h3><em>"' + Fmt.esc(kw) + '"</em> 결과가 없어요</h3>');
        setHTML('resGrid', '<div class="empty">' + Search.emptyHelp(kw, meta) + '</div>');
      }
      return;
    }

    // 쿠팡을 못 불러와 오래된 캐시를 꺼내 쓴 경우. 현재가인 척하지 않는다.
    var staleNote = (meta.source === 'stale-cache')
      ? (meta.partialStale
        ? '<div class="stale-note">⚠ 일부 쇼핑몰의 최신 가격을 확인하지 못했어요. '
          + '목록에 이전에 저장한 가격이 섞여 있으며 실제 판매가와 다를 수 있습니다.</div>'
        : '<div class="stale-note">⚠ 지금은 쇼핑몰에서 최신 가격을 받아오지 못해, '
          + '마지막으로 저장된 가격을 보여드리고 있어요. 실제 판매가와 다를 수 있습니다.</div>')
      : '';

    if (meta.partialResults && !staleNote) {
      staleNote = '<div class="stale-note">⚠ 일부 쇼핑몰 상품을 지금 확인하지 못했어요. '
        + '표시된 가격은 조회에 성공한 판매처 기준이며 전체 최저가로 확정한 것은 아니에요.</div>';
    }

    var prices = items.map(function(i) { return Fmt.int(i.lprice); }).filter(function(p) { return p > 0; });

    // 가격이 하나도 없으면 Math.min.apply(null, [])가 Infinity, 평균은 0/0=NaN이 되어
    // 배너에 "Infinity원 / NaN%"이 찍힌다. 이 경우 통계 줄을 아예 빼고 목록만 보여준다.
    if (!prices.length) {
      setHTML('banner', '<h3><em>"' + Fmt.esc(kw) + '"</em> 큐레이션 완료</h3>'
        + '<div class="meta"><div><span>비교 상품</span><b>' + items.length + '개</b></div></div>'
        + staleNote);
    } else {
      /*
       * ★ "평균 대비 -N%" 를 뺐다 (2026-08-30 3차 감사).
       *
       *   예전 계산: (1 - 최저가 / 이 검색 결과 18건의 평균) × 100
       *   실측 표시: "마우스" 검색 → **평균 대비 -77%**
       *
       *   이 숫자는 "서로 다른 18개 상품의 평균보다 그중 제일 싼 것이 77%
       *   낮다"는 뜻이다. 즉 결과 집합이 얼마나 넓게 퍼져 있는가일 뿐,
       *   어떤 상품이 싸다는 뜻이 전혀 아니다. 그런데 화면에서는 "평균 대비"
       *   라고만 적혀 있어서 사용자는 **가격 이력 평균**으로 읽는다.
       *   "이 상품이 평소보다 77% 싸다"로 오해되는 표시다.
       *
       *   "평소보다 싼가"는 상품 하나의 가격 이력으로만 답할 수 있고,
       *   그것은 이미 카드의 .why-line("30일 평균보다 12% 낮아요")이 한다.
       *
       *   대신 이 자리에는 실제로 참인 것을 둔다 — **가격대**.
       *   가격비교 화면에서 "얼마부터 얼마까지 있나"는 그 자체로 쓸모가 있다.
       *
       * ★ "최저가" → "결과 중 최저" 로 바꿨다.
       *   이 값은 이 검색 결과 안의 최솟값이지, 동일 상품의 검증된 최저가가
       *   아니다. 동일 상품 매칭이 보장되지 않는 상태에서 "최저가"라고 쓰면
       *   데이터가 뒷받침하지 않는 주장이 된다.
       */
      var min = Math.min.apply(null, prices);
      var max = Math.max.apply(null, prices);

      var range = (max > min)
        ? '<div><span>가격대</span><b>' + Fmt.won(min) + '~' + Fmt.won(max) + '원</b></div>'
        : '';

      setHTML('banner',
        '<h3><em>"' + Fmt.esc(kw) + '"</em> 큐레이션 완료</h3>'
        + '<div class="meta">'
        + '<div><span>결과 중 최저</span><b>' + Fmt.won(min) + '원</b></div>'
        + '<div><span>비교 상품</span><b>' + items.length + '개</b></div>'
        + range
        + '</div>'
        + staleNote
        + '<div class="stale-note">표시 가격은 최종 결제가가 아니에요. 쿠폰·옵션·배송비에 따라 결제 금액이 달라질 수 있어요.</div>');
    }

    // (예전에는 여기서 상위 5개의 {title, price}만 AppState.context에 넣어 AI에게 보냈다.
    //  지금은 Chat.contextItems()가 화면 상태를 보고 직접 만든다.)
    AppState.results = items.slice();

    /*
     * 여기서 상태를 초기화하지 않는다.
     * run() 이 이미 정했다 — 새 검색이면 초기화, 주소로 들어온 것이면 주소값 복원.
     * 이 자리에서 다시 'default'/'all' 로 되돌리면 공유 링크의 필터가 전부 사라진다.
     */
    $$('.sort-btn').forEach(function(b) { b.classList.toggle('act', b.dataset.sort === AppState.sort); });
    $$('.filter-btn').forEach(function(b) { b.classList.toggle('act', b.dataset.mall === AppState.facets.mall); });

    var sb = $('sortBar');
    if (sb) sb.style.display = 'flex';

    Search.updateFilterCounts();
    // 주소로 들어온 경우 여기서 pushUrl 을 또 하지 않는다 (히스토리 중복).
    Search.applyView({ fromUrl: true });
  },

  /** 몰별 개수 표시 + 알리 버튼 노출 여부 */
  updateFilterCounts: function() {
    var counts = { '네이버쇼핑': 0, '쿠팡': 0, '알리익스프레스': 0, 'adpick': 0 };
    AppState.results.forEach(function(it) {
      var m = Fmt.mall(it);
      if (m.cls === 'b-coupang')   counts['쿠팡']++;
      else if (m.cls === 'b-ali')  counts['알리익스프레스']++;
      else if (m.cls === 'b-adpick') counts['adpick']++;
      else                         counts['네이버쇼핑']++;
    });

    setText('fcNaver',   counts['네이버쇼핑'] ? counts['네이버쇼핑'] : '');
    setText('fcCoupang', counts['쿠팡'] ? counts['쿠팡'] : '');
    setText('fcAli',     counts['알리익스프레스'] ? counts['알리익스프레스'] : '');
    setText('fcAdpick',  counts['adpick'] ? counts['adpick'] : '');

    /*
     * 결과가 0건인 몰 버튼은 숨긴다.
     *
     * 네이버 연동이 빠진 뒤로 검색 결과는 전부 쿠팡인데 네이버 버튼은 그대로
     * 남아 있어서, 누르면 매번 "해당 쇼핑몰 결과가 없어요"만 떴다.
     * 버튼을 지우는 게 아니라 결과가 있을 때만 보여주는 것이라
     * 다른 몰이 다시 붙으면 알아서 되살아난다 (알리 버튼이 원래 쓰던 방식).
     */
    var toggle = function(id, n) {
      var el = $(id);
      if (el) el.style.display = n > 0 ? 'inline-block' : 'none';
    };
    toggle('fbNaver',  counts['네이버쇼핑']);
    toggle('fbAli',    counts['알리익스프레스']);
    toggle('fbAdpick', counts['adpick']);

    // 고를 몰이 하나뿐이면 필터 줄 자체가 의미 없다.
    var mallsWithResults = Object.keys(counts).filter(function(k) { return counts[k] > 0; }).length;

    var fb = $('filterBar');
    if (fb) fb.style.display = mallsWithResults > 1 ? 'flex' : 'none';
  },

  /**
   * 현재 필터·정렬을 적용한 목록.
   *
   * 화면에 그리는 쪽(applyView)과 AI에게 넘기는 쪽(Chat)이 같은 함수를 쓴다.
   * 각자 계산하면 "쿠팡만 필터해 놓고 물었는데 AI는 네이버 상품 얘기를 하는"
   * 어긋남이 생긴다.
   */
  viewList: function() {
    // 1) 필터 (몰 + 가격범위 + 신뢰도 + 가격하락 + 배송)
    var f = AppState.facets;
    var list = AppState.results.filter(function(it) { return Filters.matches(it, f); });

    /*
     * 2) 정렬
     *
     * ★ 기본은 '관련도순' 이고, 그때는 서버가 준 순서를 그대로 쓴다.
     *   서버는 관련도 → 가격 신뢰도 → 가격 순으로 이미 세워 보냈다
     *   (api/_search.sortByRelevance). 여기서 다시 세우면 그 순서가 깨진다.
     *
     * ★ 사용자가 명시적으로 다른 기준을 고르면 그 기준이 1순위다.
     *   "최저가순" 을 눌렀는데 가격순이 아니면 그게 더 이상하다.
     *   다만 동점일 때는 항상 관련도가 순서를 정한다 — 값이 같은 상품 중에서는
     *   검색어에 더 잘 맞는 것이 위로 온다.
     *
     * ★ 어떤 정렬을 골라도 관련도 기준선(api/_search.MIN_SCORE) 미만 상품은
     *   애초에 목록에 없다. 서버가 이미 걸러서 보내기 때문이다. 그래서
     *   "싸다는 이유만으로 무관한 상품이 1위가 되는" 일은 생기지 않는다.
     */
    var rel = function(x) { return typeof x.relevance === 'number' ? x.relevance : 0; };
    var price = function(x) { var p = Filters.price(x); return p == null ? null : p; };
    var trust = function(x) { return (x.trust && Number(x.trust.score)) || 0; };
    var drop = function(x) { return (x.priceChange && Number(x.priceChange.dropPct)) || 0; };

    // 가격을 못 읽는 상품은 가격 정렬에서 맨 뒤로 보낸다 (0원으로 취급하면 1위가 된다).
    var byPrice = function(dir) {
      return function(a, b) {
        var pa = price(a), pb = price(b);
        if (pa == null && pb == null) return rel(b) - rel(a);
        if (pa == null) return 1;
        if (pb == null) return -1;
        if (pa !== pb) return dir * (pa - pb);
        return rel(b) - rel(a);
      };
    };

    var t = AppState.sort;
    if (t === 'lowprice')       list.sort(byPrice(1));
    else if (t === 'highprice') list.sort(byPrice(-1));
    else if (t === 'trust')     list.sort(function(a, b) {
      if (trust(a) !== trust(b)) return trust(b) - trust(a);
      if (rel(a) !== rel(b)) return rel(b) - rel(a);
      var pa = price(a), pb = price(b);
      return (pa == null ? Infinity : pa) - (pb == null ? Infinity : pb);
    });
    else if (t === 'drop')      list.sort(function(a, b) {
      // 하락 정보가 없는 상품은 "하락 0%" 이 아니라 "모름" 이다. 뒤로 보낸다.
      if (drop(a) !== drop(b)) return drop(b) - drop(a);
      return rel(b) - rel(a);
    });

    return list;
  },

  /** 필터 → 정렬 순서로 적용해서 렌더 */
  applyView: function(opts) {
    if (!AppState.results.length) return;

    var list = Search.viewList();

    if (!list.length) {
      /*
       * 필터를 걸어서 0건이 된 것과 검색 결과 자체가 없는 것은 다르다.
       * 전자는 무엇을 풀면 되는지 알려줘야 사용자가 빠져나올 수 있다.
       */
      var labels = Filters.activeLabels();
      setHTML('resGrid', '<div class="empty">'
        + (labels.length
            ? '조건에 맞는 상품이 없어요.<br><span style="font-size:.82rem">'
              + Fmt.esc(labels.join(' · ')) + '</span>'
              + '<div class="empty-chips" style="margin-top:18px">'
              + '<button class="empty-chip strong" data-act="facet-reset">필터 초기화</button></div>'
            : '해당 쇼핑몰 결과가 없어요.')
        + '</div>');
    } else {
      Lazy.render(list);
    }

    /*
     * 검색 결과 맥락 AI 진입점은 결과가 실제로 있을 때만 보여준다.
     * 0건 화면에서는 "결과를 좁혀볼까요?" 가 말이 되지 않는다 —
     * 그 화면에는 이미 '필터 초기화' 라는 더 정확한 다음 행동이 있다.
     */
    show('resultsAi', list.length > 0);
    if (list.length) Track.evOnce('ai_discovered');

    Filters.render();
    if (!(opts && opts.fromUrl)) Search.pushUrl(AppState.lastKeyword);
  },

  changeSort: function(btn, type) {
    $$('.sort-btn').forEach(function(b) { b.classList.remove('act'); });
    if (btn) btn.classList.add('act');
    AppState.sort = type;
    Search.applyView();
  },

  changeFilter: function(btn, mall) {
    $$('.filter-btn').forEach(function(b) { b.classList.remove('act'); });
    if (btn) btn.classList.add('act');
    AppState.facets.mall = mall || 'all';
    Search.applyView();
  },

  /** 상세 필터 하나를 바꾸고 다시 그린다. */
  setFacet: function(patch) {
    for (var k in patch) AppState.facets[k] = patch[k];
    // 몰 필터는 옛 상태값과 항상 같이 움직여야 한다.
    if (patch.mall !== undefined) {
      $$('.filter-btn').forEach(function(b) { b.classList.toggle('act', b.dataset.mall === patch.mall); });
    }
    Search.applyView();
  },

  resetFacets: function() {
    Filters.reset();
    $$('.filter-btn').forEach(function(b) { b.classList.toggle('act', b.dataset.mall === 'all'); });
    Search.applyView();
  },

  /**
   * 가격 입력창의 값을 읽어 필터에 반영한다.
   *
   * "50000", "50,000", "5만", "5만원" 을 전부 받는다 — 모바일 숫자 키패드로
   * 치다 보면 쉼표가 섞이고, 한국에서는 "만" 단위로 말한다.
   * 최소가 최대보다 크면 뒤집어 준다. 오타를 오류 화면으로 되갚지 않는다.
   */
  applyPriceInputs: function() {
    var min = Filters.parseInput(($('fMin') || {}).value);
    var max = Filters.parseInput(($('fMax') || {}).value);
    if (min != null && max != null && min > max) { var t = min; min = max; max = t; }
    Search.setFacet({ minPrice: min, maxPrice: max });
  },

  goHome: function(opts) {
    if (!(opts && opts.fromUrl)) Search.pushUrl('');
    var qEl = $('q');
    if (qEl) qEl.value = '';
    AppState.lastKeyword = '';
    // 홈으로 나가면 필터도 접는다. 남겨두면 다음 검색이 조용히 걸러진 채 시작된다.
    Filters.reset();

    show('results', false);
    show('filterBar', false);
    show('facetBar', false);
    show('today', true);

    // 설명 섹션 · 기록 바 · 카테고리 내비게이션 되돌리기 (Search.run 에서 접었다)
    var values = document.querySelector('.values');
    if (values) {
      values.style.display = 'grid';
      var vSec = values.closest('section');
      if (vSec) vSec.style.display = '';
    }
    var heroEl = document.querySelector('.hero');
    if (heroEl) heroEl.style.display = '';
    var bandEl = document.querySelector('.hero-band');
    if (bandEl) bandEl.style.display = '';

    show('monthly',   AppState.ready.monthly);
    show('recent',    AppState.ready.recent);
    show('priceDrop', AppState.ready.drop);
    show('externalHot', AppState.ready.externalHot);
    show('forYou',    AppState.ready.forYou);
    show('histRec',   AppState.ready.histRec);

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
};

/* ============================================================
 *  ExternalHot — community discovery verified by SEOSA history
 * ========================================================== */
var ExternalHot = {
  INITIAL: 5,
  STEP: 10,
  items: [],
  visible: 5,

  sourceLabel: function(source) {
    var labels = { 'fmkorea':'FM코리아', 'ppomppu':'뽐뿌', 'quasarzone':'퀘이사존',
      'arca-live':'아카라이브', 'mock-hotdeal':'테스트 피드' };
    return labels[source] || source || '외부 피드';
  },

  grade: function(score) {
    score = Number(score) || 0;
    if (score >= 90) return '매우 강한 핫딜';
    if (score >= 75) return '좋은 핫딜';
    return '관심 가격';
  },

  cardHTML: function(it) {
    if (!it || !it.title || !it.sourceUrl) return '';
    var image = Fmt.safeUrl(it.image);
    // 상품 구매 버튼은 «제휴 링크»일 때만 외부로 바로 보낸다.
    // 원문 URL을 상품 URL처럼 fallback하면 클릭은 나가지만 SEOSA 수익은 잡히지 않는다.
    var affiliateUrl = Fmt.buyUrl(it.affiliateUrl || (it.monetized ? it.productUrl : ''));
    var sourceUrl = Fmt.safeUrl(it.sourceUrl);
    var searchUrl = '/?q=' + encodeURIComponent(it.title || '');
    var communityOnly = it.communityOnly === true || it.verified === false;
    var pct = Number(it.priceVs30dAvg);
    var proof = communityOnly
      ? '<strong>커뮤니티에서 발견</strong>'
      : (Number.isFinite(pct) && pct > 0
          ? '최근 30일 평균 대비 <strong>↓ ' + Fmt.esc(String(pct)) + '%</strong>'
          : '<strong>' + Fmt.esc(it.reason || '가격 이력으로 검증') + '</strong>');
    var verdict = communityOnly
      ? 'SEOSA 가격 검증 전'
      : 'SEOSA 판단 · ' + ExternalHot.grade(it.dealScore);
    var sourceText = it.sourceCount > 1
      ? '출처 ' + Fmt.int(it.sourceCount) + '곳에서 발견'
      : '커뮤니티 발견 · ' + ExternalHot.sourceLabel(it.source);
    var history = !communityOnly && it.productId
      ? '<a href="/?p=' + encodeURIComponent(it.productId) + '">가격 이력 보기</a>' : '';
    return '<article class="radar-deal">'
      + '<div class="radar-deal-top"><div class="radar-deal-thumb">'
      + (image ? '<img src="' + Fmt.esc(image) + '" loading="lazy" referrerpolicy="no-referrer" alt="">'
        + (it.imageReference ? '<span class="radar-img-note">참고 이미지</span>' : '') : '⌁')
      + '</div><div class="radar-deal-copy"><div class="radar-deal-name">' + Fmt.esc(it.title) + '</div>'
      + '<div class="radar-deal-price">' + Fmt.won(it.price) + '원</div></div></div>'
      + '<div class="radar-deal-proof">' + proof + '<span>' + Fmt.esc(verdict) + '</span></div>'
      + '<div class="radar-deal-badges"><span class="radar-badge">커뮤니티 발견</span>'
      + '<span class="radar-badge">' + (communityOnly ? '가격 검증 전' : 'SEOSA 검증') + '</span></div>'
      + '<div class="radar-deal-source">' + Fmt.esc(sourceText) + '</div>'
      + '<div class="radar-deal-actions">' + history
      + (sourceUrl ? '<a href="' + Fmt.esc(sourceUrl) + '" target="_blank" rel="noopener noreferrer">원문 보기</a>' : '')
      + (affiliateUrl
          ? '<a href="' + Fmt.esc(affiliateUrl) + '" target="_blank" rel="noopener noreferrer" data-aff-track="hotdeal"'
              + ' data-pid="' + Fmt.esc(it.productId || '') + '" data-mall="' + Fmt.esc(it.affiliateMall || it.mall || '') + '"'
              + ' data-price="' + Fmt.int(it.affiliatePrice || it.price) + '">제휴 상품 보기</a>'
          : '<a href="' + Fmt.esc(searchUrl) + '">SEOSA에서 상품 찾기</a>')
      + '</div></article>';
  },

  load: function() {
    ExternalHot.items = [];
    ExternalHot.visible = ExternalHot.INITIAL;
    Api.call('getExternalHotdeals', [], ExternalHot.show, function() {
      show('externalHotLoading', false);
      show('externalHot', false);
      AppState.ready.externalHot = false;
    });
  },

  show: function(items) {
    var external = (items || []).filter(function(it) {
      return it && it.source && it.source !== 'internal-history' && it.sourceUrl
        && (it.communityOnly === true || it.verified === true || Number(it.dealScore) >= 60);
    });
    show('externalHotLoading', false);
    if (!external.length) {
      ExternalHot.items = [];
      ExternalHot.visible = ExternalHot.INITIAL;
      AppState.ready.externalHot = false;
      show('externalHotMore', false);
      show('externalHot', false);
      return;
    }
    ExternalHot.items = external;
    ExternalHot.visible = ExternalHot.INITIAL;
    ExternalHot.render();
    AppState.ready.externalHot = true;
    show('externalHot', !isSearching());
  },

  render: function() {
    var total = ExternalHot.items.length;
    var take = Math.min(total, ExternalHot.visible);
    setText('externalHotCount', total + '개');
    setHTML('externalHotRows', ExternalHot.items.slice(0, take).map(ExternalHot.cardHTML).join(''));
    show('externalHotMore', take < total);
  },

  more: function() {
    ExternalHot.visible += ExternalHot.STEP;
    ExternalHot.render();
  }
};


/* ============================================================
 *  [12] Lazy — 검색 결과 지연 렌더
 * ========================================================== */
var Lazy = {

  render: function(items) {
    var grid = $('resGrid');
    if (!grid) return;

    Motion.clear(grid);
    grid.innerHTML = '';
    AppState.lazy.items = (items || []).slice();
    AppState.lazy.idx = 0;
    Lazy.disconnect();

    Lazy.more(CONST.LAZY.FIRST_BATCH);
    Lazy.observe();
  },

  more: function(n) {
    var grid = $('resGrid');
    if (!grid) return;

    var L = AppState.lazy;
    var slice = L.items.slice(L.idx, L.idx + n);
    if (!slice.length) return;

    Grid.render(grid, slice, true);
    L.idx += slice.length;
  },

  disconnect: function() {
    if (AppState.lazy.observer) {
      try { AppState.lazy.observer.disconnect(); } catch(e) {}
      AppState.lazy.observer = null;
    }
  },

  observe: function() {
    var old = $('lazySentinel');
    if (old) old.remove();
    Lazy.disconnect();

    if (AppState.lazy.idx >= AppState.lazy.items.length) return;

    var grid = $('resGrid');
    if (!grid) return;

    var s = document.createElement('div');
    s.id = 'lazySentinel';
    s.style.gridColumn = '1/-1';
    s.style.height = '1px';
    grid.appendChild(s);

    if (typeof IntersectionObserver === 'undefined') { Lazy.more(9999); return; }

    AppState.lazy.observer = new IntersectionObserver(function(entries) {
      if (!entries[0] || !entries[0].isIntersecting) return;
      var sent = $('lazySentinel');
      if (sent) sent.remove();
      Lazy.more(CONST.LAZY.NEXT_BATCH);
      Lazy.observe();
    }, { rootMargin: CONST.LAZY.ROOT_MARGIN });

    AppState.lazy.observer.observe(s);
  }
};


/* ============================================================
 *  [13] Rec — 오늘의 셀렉션
 * ========================================================== */
var Rec = {

  offset: 0,   // 현재 키워드에서 몇 번째 상품부터 보여줄지
  keywords: [], // 전체 키워드 목록 (칩 렌더링용)

  // 랜덤 키워드 로드 (페이지 최초 진입 시)
  load: function() {
    Rec.offset = 0;
    AppState.recKey = ''; // 빈 문자열 → API가 랜덤 선택

    setText('recKey', '불러오는 중…');
    var sk = Skeleton.start($('recGrid'), CONST.SKELETON.REC_COUNT);
    Api.call('getDailyRecommendations', [''],
      function(d) { sk.done(function() { Rec.show(d); }); },
      function()  { sk.done(function() { setText('recKey', '불러오기 실패'); setHTML('recGrid', ''); }); }
    );
  },

  // 특정 키워드 클릭 시
  loadKeyword: function(kw) {
    if (!kw) return;
    Rec.offset = 0;
    AppState.recKey = kw;

    Rec.renderChips(); // 활성 칩 표시 갱신
    setText('recKey', kw);
    var sk = Skeleton.start($('recGrid'), CONST.SKELETON.REC_COUNT);
    Api.rec(kw, 0)
      .then(function(d) { sk.done(function() { Rec.show(d); }); })
      .catch(function() {
        sk.done(function() {
          setHTML('recGrid', '<div class="empty" style="grid-column:1/-1">상품을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</div>');
        });
      });
  },

  // 이 키워드 더보기 — 같은 키워드 다음 8개, 소진 시 처음으로 순환
  more: function() {
    if (!GS || !AppState.recKey || AppState.recKey === '미리보기') {
      toast('배포 후 사용할 수 있어요');
      return;
    }

    var kw = AppState.recKey;
    var sk = Skeleton.start($('recGrid'), CONST.SKELETON.REC_COUNT);
    Api.rec(kw, Rec.offset)
      .then(function(d) {
        var products = (d && d.products) || [];
        if (!products.length) {
          // 상품 소진 → 처음(1~8)으로 순환
          Rec.offset = 0;
          return Api.rec(kw, 0);
        }
        return d;
      })
      .then(function(d) { sk.done(function() { Rec.show(d); }); })
      .catch(function() {
        // 스켈레톤이 이미 떠 있을 수 있으므로 반드시 뭔가로 대체해야 한다.
        // (그냥 두면 로딩 카드가 화면에 영영 남는다)
        sk.done(function() {
          setHTML('recGrid', '<div class="empty" style="grid-column:1/-1">상품을 더 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</div>');
        });
        toast('상품을 더 불러오지 못했어요');
      });
  },

  // 칩 렌더링 (활성 키워드 강조)
  renderChips: function() {
    var box = $('recChips');
    if (!box || !Rec.keywords.length) return;
    setHTML('recChips', Rec.keywords.map(function(k) {
      var active = k === AppState.recKey;
      /*
       * ★ 선택된 칩을 인라인 style 로 칠하지 않는다 (2026-08-30 4차 감사).
       *
       *   예전: style="background:var(--ink);color:#fff"
       *   다크모드에서 --ink 가 #EAEDF1(밝은 색)로 뒤집히는데 글자는 #fff
       *   로 고정이라, 선택된 키워드만 흰 글자 + 흰 배경이 됐다
       *   (실측 명암비 1.17:1 — 글씨가 아예 안 보인다).
       *   클래스로 옮기고 글자색을 var(--bg) 로 두면 두 테마 모두 맞는다.
       */
      return '<button class="rec-chip-btn' + (active ? ' is-on' : '') + '"'
        + ' data-act="rec-chip" data-kw="' + Fmt.esc(k) + '"'
        + (active ? ' aria-pressed="true"' : '') + '>'
        + '<span class="h">#</span>' + Fmt.esc(k) + '</button>';
    }).join(''));
  },

  show: function(data) {
    if (!data) return;
    AppState.recKey = data.keyword || '추천';
    setText('recKey', AppState.recKey);
    var count = (data.products && data.products.length) || 0;
    Rec.offset += count;

    Rec.renderChips();
    /*
     * 「오늘의 기록」 바에 수집 시각을 넘긴다.
     * 시세판 행에는 collectedAt 이 없고 이 상품들에는 있는데, 둘은 같은
     * 새벽 수집분이라 여기서 읽은 날짜가 곧 오늘 기록의 날짜다.
     */
    Record.observe(data.products);
    Grid.render($('recGrid'), data.products);
  }
};


/* ============================================================
 *  [14] Monthly — 이달의 추천
 * ========================================================== */
var Monthly = {

  activeKeyword: '',
  offset: 0,

  load: function() {
    Api.call('getMonthlyRecommendations', [], Monthly.show, function() {});
  },

  loadKeyword: function(keyword, append) {
    if (!keyword) return;
    Monthly.activeKeyword = keyword;
    if (!append) Monthly.offset = 0;

    // 활성 칩 표시
    var chips = document.querySelectorAll('.mb-chip');
    chips.forEach(function(c) {
      c.style.background = c.dataset.kw === keyword ? 'var(--ink)' : '';
      c.style.color = c.dataset.kw === keyword ? '#fff' : '';
    });

    setText('monthActiveKey', '#' + keyword);
    show('monthTools', true);

    var grid = $('monthGrid');
    var sk = append ? null : Skeleton.start(grid, 8);

    Api.rec(keyword, Monthly.offset)
      .then(function(d) {
        var products = (d && d.products) || [];
        if (append) {
          Grid.render(grid, products, true);
        } else {
          if (sk) sk.done(function() { Grid.render(grid, products); });
          else Grid.render(grid, products);
        }
        Monthly.offset += products.length;
      })
      .catch(function() {
        // sk.done에 빈 함수를 주면 스켈레톤이 화면에 그대로 남는다. 오류 안내로 바꾼다.
        var fail = function() {
          if (grid && !append) {
            grid.innerHTML = '<div class="empty" style="grid-column:1/-1">상품을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</div>';
          }
        };
        if (sk) sk.done(fail); else fail();
        if (append) toast('상품을 더 불러오지 못했어요');
      });
  },

  more: function() {
    if (!Monthly.activeKeyword) return;
    Monthly.loadKeyword(Monthly.activeKeyword, true);
  },

  show: function(data) {
    if (!data) return;

    setText('mbNum', data.month || '');
    setText('mbTitle', data.title || '이달의 추천');
    setText('mbSub', data.subtitle || '');

    setHTML('mbChips', (data.keywords || []).map(function(k) {
      return '<button class="mb-chip" data-act="month-chip" data-kw="' + Fmt.esc(k) + '">'
        + '<span class="h">#</span>' + Fmt.esc(k) + '</button>';
    }).join(''));

    var grid = $('monthGrid');
    if (grid) {
      if (data.products && data.products.length) Grid.render(grid, data.products);
      else grid.innerHTML = '<div class="empty" style="grid-column:1/-1">이달의 키워드 상품을 준비 중이에요.</div>';
    }

    AppState.ready.monthly = true;
    show('monthly', !isSearching());
  }
};


/* ============================================================
 *  [14-b] Record — 「오늘의 기록」 바
 *
 *  ── 무엇을 위한 줄인가 (2026-08-30 리디자인) ──────────────────
 *
 *  이 서비스가 다른 쇼핑 사이트와 다른 점은 "매일 가격을 기록한다"는 것
 *  하나다. 그런데 예전 첫 화면은 그 사실을 브랜드 문장으로만 말했다
 *  ("가격에도 서사가 있습니다"). 문장은 증거가 아니다.
 *
 *  대신 오늘의 숫자를 적는다. 수집 날짜와 실제 개수가 찍혀 있으면
 *  사용자는 읽지 않고도 "살아 있는 기록"임을 안다. 5초 안에 "여기는 뭐
 *  하는 곳인가"에 답하는 것이 이 한 줄의 일이다.
 *
 *  ── 지어내지 않는다 ─────────────────────────────────────────
 *
 *    · 개수  = /api/init 이 실제로 준 시세판 행 수
 *    · 날짜  = 화면에 그린 상품들의 collectedAt 중 가장 최근 값
 *              (시세판 행에는 이 필드가 없어서 오늘의 셀렉션 상품에서 온다.
 *               둘은 같은 새벽 수집분이다)
 *    · 없으면 그 조각을 빼고 쓴다. 둘 다 없으면 줄 자체를 비운다 —
 *      "0개" 나 "—" 로 자리를 채우지 않는다.
 *
 *  두 출처가 각각 다른 시점에 도착하므로 값을 모아 두고 다시 그린다.
 * ========================================================== */
var Record = {
  dropCount: 0,
  newestAt: 0,

  setDropCount: function(n) {
    Record.dropCount = Number(n) || 0;
    Record.render();
  },

  /** 상품 목록에서 가장 최근 수집 시각을 흡수한다. 더 최근일 때만 갱신한다. */
  observe: function(items) {
    if (!Array.isArray(items)) return;
    var max = Record.newestAt;
    items.forEach(function(it) {
      var t = it && it.collectedAt ? Date.parse(it.collectedAt) : 0;
      if (t && t > max) max = t;
    });
    if (max > Record.newestAt) { Record.newestAt = max; Record.render(); }
  },

  /*
   * 기록 바 오른쪽 — 수집 날짜 하나만 찍는다.
   *
   * ★ 2차에서 "가격이 내려간 상품 N개"를 여기서 뺐다. 바로 아래 섹션 제목이
   *   "최근 가격이 내려간 상품"이고 부제가 "…내려간 상품만 골랐어요"라서
   *   같은 말을 세 번 하고 있었다. 개수는 그 섹션의 사실이므로 섹션 머리로
   *   옮겼다(Drop.show → #dropCount).
   *
   * 여기 남는 것은 "오늘 실제로 수집했다"는 증거 하나다. 이 줄의 일은
   *   · 이 서비스가 무엇인가 (.rb-desc, 정적 문구)
   *   · 그게 지금도 돌고 있는가 (이 날짜, 실데이터)
   * 둘뿐이다.
   */
  render: function() {
    var el = $('recordStat');
    if (!el) return;
    if (!Record.newestAt) { el.innerHTML = ''; return; }
    var d = new Date(Record.newestAt);
    el.innerHTML = '<span class="stamp">'
      + Fmt.pad2(d.getMonth() + 1) + '.' + Fmt.pad2(d.getDate()) + ' 수집</span>';
  }
};


/* ============================================================
 *  [15] Drop — 핫딜 (실제 /api/hotdeals 엔진, 기존 카드 UI 재사용)
 * ========================================================== */
var Drop = {
  INITIAL: 5,
  STEP: 10,
  items: [],
  visible: 5,

  /*
   * view=today-drop 응답 → 기존 카드 모양.
   *
   * ★ 2026-09-21 이전에는 Drop.fromHotdeal 이 이 자리였다 (엔진의 검증
   *   통과분 → 카드). 홈이 더 이상 그 목록을 받지 않으므로 지웠다 —
   *   부르는 곳이 없는 변환 함수를 남겨 두면 «어느 쪽이 진짜인가» 가
   *   흐려진다. 엔진과 /api/hotdeals 목록·상세는 그대로 살아 있고
   *   (scripts/test-hotdeal-api.js 가 계약을 지킨다), 검증 결과는 이제
   *   이 목록 안에서 «SEOSA 검증» 배지로 나온다.
   *
   * fromHotdeal 과 같은 자리에 같은 이름을 채운다(lprice/oprice/savePct…).
   * 카드 렌더(rowHTML)·모달(Drop.read)·알림(Alert)이 전부 그 이름을 읽으므로,
   * 여기서 모양만 맞춰 주면 UI 는 한 줄도 바뀌지 않는다.
   *
   * ★ oprice 는 이제 «쇼핑몰 표시 정가» 가 아니라 «직전 관측 가격» 이다.
   *   카드 툴팁의 «이전 기록가» 가 가리키던 값이 바로 그것이고, 하락률도
   *   같은 두 값에서 나온다 — 화면의 숫자끼리 서로 어긋나지 않는다.
   */
  fromTodayDrop: function(it) {
    it = it || {};
    var cur = Fmt.int(it.currentPrice);
    var prev = Fmt.int(it.previousPrice);
    var pct = Number(it.dropPct);
    if (!Number.isFinite(pct) || pct <= 0) {
      pct = prev > cur && prev > 0 ? Math.round((prev - cur) / prev * 1000) / 10 : 0;
    }
    return {
      title: it.title || '', image: it.image || '', mall: it.mall || '',
      // ADPICK 은 표시 이름(cp_name)과 저장 키(mall)가 다르다 — 따로 들고 간다.
      mallLabel: it.mallLabel || '',
      productId: it.productId || '', vendorItemId: it.vendorItemId || '',
      lprice: cur, oprice: prev, savePct: Math.max(0, pct),
      dropAmount: Fmt.int(it.dropAmount),
      // 이 목록은 «오늘 내려갔다» 만 말한다. 최저가 주장은 여기서 하지 않는다.
      isAllTimeLow: false,
      link: it.link || '',
      verified: !!it.verified,
      badge: it.badge || '오늘 가격 하락',
      // 검증된 카드는 엔진의 원래 판정도 그대로 들고 간다.
      hotdealStatus: it.dealStatus || '', hotScore: it.hotScore,
      isCanonicalGroup: it.isCanonicalGroup === true,
      canonicalOfferCount: Fmt.int(it.canonicalOfferCount),
      canonicalLowestPrice: Fmt.int(it.canonicalLowestPrice),
      canonicalLowestMerchant: it.canonicalLowestMerchant || '',
      canonicalOffers: Array.isArray(it.canonicalOffers) ? it.canonicalOffers : [],
      reason: ''
    };
  },

  load: function() {
    Drop.items = [];
    Drop.visible = Drop.INITIAL;
    show('priceDrop', true);
    Api.call('getHotdeals', [], function(items) {
      Drop.show((items || []).map(Drop.fromTodayDrop));
    }, function() {
      // 예전엔 로딩 표시만 끄고 섹션은 열어둬서, 조회에 실패하면
      // "오늘의 가격 하락" 제목만 있고 내용이 텅 빈 칸이 남았다.
      show('dropLoading', false);
      show('priceDrop', false);
      AppState.ready.drop = false;
    });
  },

  rowHTML: function(it, i) {
    if (!it || !it.title) return '';
    /*
     * Drop.read가 data-mall(raw)로 다시 찾으므로 저장 키는 raw mall을 쓴다.
     * 화면에 보여줄 이름(m.name, ADPICK이면 cp_name 기반)은 raw mall과 다를 수
     * 있어서 별도로 data-mall-label에 심어 둔다(Fmt.mall 주석 참고 — 표시
     * 이름과 저장값이 같아야 한다는 예전 전제가 가격 그래프 버그의 원인이었다).
     */
    var m = Fmt.mall(it);
    AppState.products[productKey(it.title, it.mall, it.productId, it.vendorItemId)] = it;

    var price = Fmt.int(it.lprice);
    var prev  = Fmt.int(it.oprice);
    var pct   = parseFloat(it.savePct) || 0;
    // ★ 기호를 뺐다. 초록색이 이미 "좋은 가격"이라는 뜻을 갖고 있어서
    //   별표는 정보를 더하지 않고 장식만 얹는다 (2026-08-30 리디자인).
    /*
     * ★ 「기록상 최저」 → 「수집 이후 최저」 (2026-08-31 6차 감사, P0)
     *
     * ── 무엇이 문제였나 ─────────────────────────────────────────
     * 이 라벨의 근거는 뷰의 is_all_time_low 이고, 그 정의는
     *
     *     all_time_low   = min(price) FROM price_history   -- 기간 제한 없음
     *     is_all_time_low = current_price <= all_time_low
     *
     * 이다. 즉 **SEOSA 가 수집을 시작한 이후**의 최솟값이지 상품의 역대
     * 최저가가 아니다. 그런데 화면에 「기록상 최저」라고만 적으면 읽는 사람은
     * 「역대 최저가」로 읽는다 — 지시 2가 명시적으로 금지한 주장이다.
     *
     * 게다가 이 뷰는 기록이 **2개**만 있어도(prev_price IS NOT NULL) 이
     * 라벨을 켠다. 카드 쪽은 같은 사실에 7일 하한(Grid.ATL_MIN_POINTS)을
     * 걸고 「9일 기록 중 최저」처럼 기간을 밝히는데, 원장은 하한도 기간도
     * 없이 더 센 말을 한다. 실측 8행 중 6행에 붙어 있었다.
     *
     * ── 무엇을 고쳤나 ───────────────────────────────────────────
     * DB·뷰·migration 은 건드리지 않는다(지시 1). 화면의 말만 데이터가
     * 실제로 뒷받침하는 범위로 좁힌다.
     *   · 「수집 이후 최저」  — 기준점이 우리 수집 시작이라는 것을 밝힌다
     *   · title 로 한계를 적는다 — 그 이전 가격과 다른 판매처는 모른다
     *
     * ※ 기록 일수 하한(카드의 7일 가드)까지 원장에 적용하려면 뷰에
     *   record_days 컬럼이 필요하다 = migration. 승인 없이 하지 않는다.
     *   그 전까지는 「기간을 말하지 않는 대신 기준점을 밝히는」 쪽이
     *   데이터가 보증하는 최대치다.
     */
    var atl   = it.isAllTimeLow
      ? '<span class="atl" title="SEOSA가 이 상품 가격을 기록하기 시작한 이후로는 지금 값이 가장 낮습니다. '
        + '기록 이전의 가격과 다른 판매처의 가격은 알 수 없습니다.">수집 이후 최저</span>'
      : '';
    var imgSrc = Fmt.safeUrl(it.image);
    var thumbInner = imgSrc
      ? '<img src="' + Fmt.esc(imgSrc) + '" loading="lazy" referrerpolicy="no-referrer" alt="">'
      : '<span class="glyph">' + Fmt.esc(Fmt.glyph(it.title)) + '</span>';

    /*
     * 행에 tabindex/role 을 붙인다 (2026-08-30 2차).
     * 이 행은 클릭하면 가격 추이가 열리는 버튼처럼 동작하는데, div 라서
     * 키보드로는 도달할 수도 없었다. 스크린리더에도 그냥 텍스트 덩어리였다.
     */
    /*
     * 가로 카드 한 장 (목업 기준).
     *   [썸네일]  상품명
     *             가격  ↓N%
     *             판매처
     *
     * 이전 기록가(prev)는 카드에서 뺐다 — 다섯 장이 한 줄에 들어가려면 폭이
     * 좁고, 「얼마에서 얼마로」는 카드를 눌러 여는 가격 모달이 그래프로 보여
     * 준다. 대신 title 속성으로 남겨 마우스를 올리면 확인할 수 있게 한다.
     * 「수집 이후 최저」(atl)도 같은 이유로 title 안으로 옮긴다.
     */
    var tip = '이전 기록가 ' + Fmt.won(prev) + '원'
      + (it.isAllTimeLow ? ' · SEOSA 수집 이후 최저' : '');

    /*
     * 배지 — 「SEOSA 검증」 또는 「오늘 가격 하락」.
     *
     * ★ 이 두 말은 서로 다른 주장이다. 섞어 쓰면 둘 다 뜻을 잃는다.
     *     SEOSA 검증   : 가격 이력으로 근거까지 확인한 딜(VERIFIED_HOT/GOOD_DEAL).
     *                    엄격한 관문을 통과한 소수다.
     *     오늘 가격 하락: 오늘(KST) 관측이 직전 관측보다 낮다는 «사실» 하나.
     *                    그 이상은 말하지 않는다.
     *   예전에는 검증분만 목록에 올렸기 때문에 배지가 필요 없었다. 이제는
     *   둘이 한 목록에 있으므로, 어느 쪽인지 카드가 스스로 말해야 한다.
     */
    var badge = it.badge
      ? '<span class="dbadge' + (it.verified ? ' is-verified' : '') + '" title="'
        + Fmt.esc(it.verified
            ? 'SEOSA 가격 이력으로 근거까지 확인한 핫딜입니다.'
            : '오늘(한국시간) 관측한 가격이 직전 관측보다 내려갔습니다. 추가 검증은 아직 통과하지 않았어요.')
        + '">' + Fmt.esc(it.badge) + '</span>'
      : '';
    var canonicalLine = it.isCanonicalGroup === true && it.canonicalOfferCount > 1
      ? '<div style="font-size:.68rem;color:var(--soft);margin-top:3px">같은 상품 ' + Fmt.int(it.canonicalOfferCount)
        + '곳 · 현재 최저 ' + Fmt.won(it.canonicalLowestPrice) + '원 (' + Fmt.esc(it.canonicalLowestMerchant) + ')</div>'
      : '';

    return '<div class="dcard" data-act="ledger-open" role="button" tabindex="0"'
      + ' aria-label="' + Fmt.esc(it.title) + ' 가격 추이 보기"'
      + ' title="' + Fmt.esc(tip) + '"'
      + ' data-title="' + Fmt.esc(it.title) + '"'
      + ' data-mall="' + Fmt.esc(it.mall || '') + '"'
      + ' data-mall-label="' + Fmt.esc(m.name) + '"'
      + ' data-pid="' + Fmt.esc(it.productId || '') + '"'
      /*
       * 옵션 식별자 — 모달이 이 옵션의 이력만 그리게 한다.
       * 없으면 Drop.read 가 vendorItemId 를 못 채우고, histKey 가 `pid|mall`
       * 로 떨어져 /api/history 가 옵션을 좁히지 못한다(옵션 혼합 곡선).
       */
      + ' data-vid="' + Fmt.esc(it.vendorItemId || '') + '"'
      + ' data-price="' + price + '">'
      + '<div class="dthumb">' + thumbInner + '</div>'
      + '<div class="dmain">'
      +   '<div class="dname">' + Fmt.esc(it.title) + '</div>'
      +   '<div class="dprice">' + Fmt.won(price) + '<span class="w">원</span>'
      +     '<span class="dchg">↓' + pct + '%</span></div>'
      +   '<div class="dmall">' + Fmt.esc(m.name) + badge + atl + '</div>' + canonicalLine
      /*
       * 액션 줄. 카드 전체가 「가격 추이 열기」라서 두 버튼은 각자
       * e.stopPropagation() 으로 모달이 같이 열리는 것을 막는다
       * (ledger-alert / ledger-buy 핸들러에 이미 들어 있다).
       * 링크를 모르는 상품은 상품 카드와 같은 규칙으로 눌리지 않게 둔다.
       */
      +   '<div class="dacts">'
      +     '<button class="lact" data-act="ledger-alert">알림</button>'
      +     (Fmt.buyUrl(it.link, it)
            ? '<button class="lact dark" data-act="ledger-buy">구매</button>'
            : '<span class="lact is-off" aria-disabled="true"'
              + ' title="이 상품은 판매처 링크가 확인되지 않았어요">링크 없음</span>')
      +   '</div>'
      + '</div></div>';
  },

  show: function(items) {
    show('dropLoading', false);
    Drop.renderRecordBar(items);

    if (!items || !items.length) {
      Drop.items = [];
      Drop.visible = Drop.INITIAL;
      AppState.ready.drop = false;
      show('dropMore', false);
      show('priceDrop', false);
      return;
    }

    Drop.items = items;
    Drop.visible = Drop.INITIAL;
    Drop.render();
    show('dropLedger', true);

    AppState.ready.drop = true;
    show('priceDrop', !isSearching());

    // 다른 화면의 «핫딜» 링크(/#priceDrop)로 들어온 경우. 섹션은 데이터가 온 뒤에야
    // 보이므로 브라우저 기본 앵커 이동이 닿지 않는다 — 여기서 한 번만 옮긴다.
    if (location.hash === '#priceDrop' && !isSearching() && !Drop.jumped) {
      Drop.jumped = true;
      $('priceDrop').scrollIntoView();
    }
  },

  render: function() {
    var total = Drop.items.length;
    var take = Math.min(total, Drop.visible);
    setHTML('dropRows', Drop.items.slice(0, take).map(Drop.rowHTML).join(''));
    show('dropMore', take < total);
  },

  more: function() {
    Drop.visible += Drop.STEP;
    Drop.render();
  },

  renderRecordBar: function(items) {
    var n = Array.isArray(items) ? items.length : 0;
    Record.setDropCount(n);
    // 개수는 «현재 보이는 수»가 아니라 전체 후보 수다.
    setText('dropCount', n > 0 ? n + '개' : '');
  },

  /** 시세판 행에서 상품 정보 읽기 */
  read: function(row) {
    var title = row.dataset.title;
    var mall  = row.dataset.mall;
    var pid   = row.dataset.pid || '';
    var stored = AppState.products[productKey(title, mall, pid, row.dataset.vid || '')] || {};
    return {
      title: title,
      lprice: Fmt.int(row.dataset.price),
      mall: mall,
      // 화면 표시용 몰 이름(ADPICK은 cp_name 기반). Card.read와 같은 이유로 분리한다.
      mallLabel: row.dataset.mallLabel || stored.mallLabel || mall,
      productId: pid || stored.productId || '',
      /*
       * 옵션 식별자를 잃지 않는다.
       *
       * Modal.open → getPriceHistory 가 이 값을 그대로 넘기고, 없으면
       * /api/history 가 옵션을 좁히지 못해 같은 상품 페이지의 다른 옵션
       * 가격이 한 곡선으로 합쳐진다. 카드(Card.read)와 같은 기준이다.
       */
      vendorItemId: row.dataset.vid || stored.vendorItemId || '',
      link: stored.link || '',
      image: stored.image || '',
      // 시세판에서 연 모달도 카드와 같은 신뢰도 근거를 보여준다.
      trust: stored.trust || null
    };
  }
};


/* ============================================================
 *  [16] Wish — 위시리스트
 * ========================================================== */
var Wish = {

  save: function() { Store.set(CONST.LS.WISH, AppState.wish); },

  updateCount: function(pulse) {
    var c = $('wishCount');
    if (!c) return;
    c.textContent = AppState.wish.length;
    /*
     * 0 은 그리지 않는다. 「0」을 배지로 띄우면 헤더에 상시로 숫자가 하나
     * 떠 있게 되는데, 그 숫자가 말하는 내용은 "아무것도 없다"이다.
     * 셀 것이 생겼을 때만 나타나야 배지가 정보가 된다.
     */
    c.hidden = AppState.wish.length === 0;
    if (pulse) {
      c.classList.add('pulse');
      setTimeout(function() { c.classList.remove('pulse'); }, 300);
    }
  },

  markHearts: function() {
    $$('.card').forEach(function(card) {
      var ref = {
        title: Fmt.textOf(card.querySelector('.p-title')),
        mall:  Fmt.textOf(card.querySelector('.mall-line')),
        productId: card.dataset.pid || ''
      };
      if (!ref.title) return;
      var on = AppState.wish.some(function(w) { return sameProduct(w, ref); });
      var h = card.querySelector('.heart');
      if (h) { h.classList.toggle('on', on); h.textContent = on ? '♥' : '♡'; }
    });
  },

  toggle: function(btn) {
    var card = btn.closest('.card');
    var info = Card.read(card);
    if (!info || !info.title) return;

    var idx = AppState.wish.findIndex(function(w) { return sameProduct(w, info); });

    if (btn.classList.contains('on')) {
      Track.ev('radar_remove');
      btn.classList.remove('on');
      btn.textContent = '♡';
      if (idx > -1) AppState.wish.splice(idx, 1);
    } else {
      btn.classList.add('on');
      btn.textContent = '♥';
      if (idx === -1) {
        Track.ev('wishlist_add');
        Track.ev('radar_save');
        AppState.wish.push({
          title: info.title, price: info.lprice, mall: info.mall,
          // 위시 목록 화면에 보여줄 이름(ADPICK은 cp_name 기반). mall(raw)을
          // 그대로 보여주면 'ADPICK' 이라고만 뜬다 — 실제 판매처 이름을 남긴다.
          mallLabel: info.mallLabel || info.mall,
          // 최신가 갱신을 상품명이 아니라 상품 단위로 하기 위해 같이 저장한다.
          productId: info.productId || '',
          link: info.link, image: info.image, glyph: info.glyph,
          savedPrice: info.lprice, savedAt: Date.now(), targetPrice: null
        });
      }
    }
    Wish.save();
    Wish.updateCount(true);
  },

  open:  function() { var p = $('wishPanel'); if (p) p.classList.add('open'); Wish.renderPanel(); Focus.enter('wishPanel'); },
  close: function() { var p = $('wishPanel'); if (p) p.classList.remove('open'); Focus.leave(); },

  itemHTML: function(w, i) {
    // w는 localStorage 또는 /api/sync에서 온 값이라 신뢰할 수 없다. 전부 이스케이프한다.
    var src = Fmt.safeUrl(w.image);
    // loading="lazy" — 찜 목록이 길면 아래쪽 썸네일은 스크롤할 때 받는다.
    // (패널을 열었을 때 화면에 있는 것은 브라우저가 즉시 받으므로 손해가 없다)
    var img = src
      ? '<img src="' + Fmt.esc(src) + '" loading="lazy" referrerpolicy="no-referrer" alt="">'
      : Fmt.esc(w.glyph || '✦');

    // ★ 담은 시점 가격 vs 최신가 비교
    var chg = '';
    var cur = Fmt.int(w.currentPrice);
    var old = Fmt.int(w.price);
    if (cur > 0 && old > 0 && cur !== old) {
      var diff = old - cur;
      chg = diff > 0
        ? '<span class="pchg down">▾ ' + Fmt.won(diff) + '</span>'
        : '<span class="pchg up">▴ ' + Fmt.won(-diff) + '</span>';
    }

    var showPrice = cur > 0 ? cur : old;

    return '<div class="wish-item">'
      + '<div class="wi-img">' + img + '</div>'
      + '<div class="wi-info">'
      + '<div class="wi-mall">' + MallBrand.render(w.mall, w.mallLabel) + '</div>'
      + '<div class="wi-name">' + Fmt.esc(w.title || '') + '</div>'
      + '<div class="wi-price">' + Fmt.won(showPrice) + '원' + chg + '</div></div>'
      + (Fmt.buyUrl(w.link, w)
          ? '<a href="' + Fmt.esc(Fmt.buyUrl(w.link, w)) + '" target="_blank" rel="noopener noreferrer" class="wi-buy">구매</a>'
          : '')
      + '<button class="wi-del" data-act="wish-del" data-idx="' + i + '" title="삭제">×</button>'
      + '</div>';
  },

  renderPanel: function() {
    var list = $('wishList');
    if (!list) return;

    if (!AppState.wish.length) {
      list.innerHTML = '<div class="wish-empty"><div class="ic">♡</div>'
        + '<p>아직 지켜보는 상품이 없어요.<br>관심 상품을 저장하면 가격이 바뀔 때 여기서 확인할 수 있어요.</p></div>';
      show('wishTotal', false);
      return;
    }

    list.innerHTML = AppState.wish.map(Wish.itemHTML).join('');

    var total = AppState.wish.reduce(function(s, w) {
      return s + (Fmt.int(w.currentPrice) || Fmt.int(w.price) || 0);
    }, 0);
    setText('wishTotalCount', AppState.wish.length);
    setText('wishTotalPrice', Fmt.won(total));

    var t = $('wishTotal');
    if (t) t.style.display = 'flex';

    Wish.refreshPrices();   // ★ 최신가 조회 후 다시 렌더
  },

  /** 위시 상품들의 최신 가격을 가격 이력에서 조회 */
  refreshPrices: function() {
    if (!GS || !AppState.wish.length) return;
    if (Wish._refreshing) return;   // 중복 호출 방지

    // GET 쿼리스트링으로 나가므로 전량을 그대로 넣으면 URL이 한도를 넘어 414가 난다.
    // (위시가 수십 개만 돼도 상품명 길이 때문에 금방 수 KB가 된다)
    var pool = AppState.wish.slice(0, CONST.LIMIT.HIST_BATCH);

    /*
     * 상품 단위 키(productId+mall)가 있는 항목만 조회한다.
     *
     * 예전에는 productId 가 없는 옛 항목을 상품명으로 조회하고, 그 결과로
     * w.currentPrice 를 덮어썼다. 상품명은 고유하지 않다 — 쿠팡에는 같은
     * 이름의 다른 상품이 흔하고, /api/history-batch 는 상품명 조회 시 여러
     * 몰·여러 상품의 기록을 날짜별 최저가로 합쳐서 준다. 즉 남의 상품
     * 가격이 내 위시 항목의 "현재가"가 되고, 위시 합계와 가격 알림 신청
     * 기본값까지 그 값으로 계산됐다.
     *
     * 식별자가 없는 옛 항목은 갱신하지 않고 저장된 가격을 그대로 둔다.
     * 갱신이 안 되는 것보다 남의 가격을 현재가로 보여주는 쪽이 나쁘다.
     * (그 항목도 카드를 다시 열면 productId 가 채워진 값으로 교체된다)
     */
    var keys = [];
    pool.forEach(function(w) {
      if (!w || !w.title) return;
      var k = histKey(w);
      if (k && keys.indexOf(k) === -1) keys.push(k);
    });
    if (!keys.length) return;

    Wish._refreshing = true;
    Api.call('getHistoryBatch', [{ keys: keys }], function(map) {
      Wish._refreshing = false;
      if (!map) return;
      HistCache.putAll(map);   // AI 컨텍스트가 같은 이력을 다시 받지 않도록

      var changed = false;
      AppState.wish.forEach(function(w) {
        var k = histKey(w);
        if (!k) return;                  // 식별자 없는 옛 항목은 건드리지 않는다
        var hist = map[k];
        if (!hist || !hist.length) return;
        var latest = hist[hist.length - 1].price;
        if (latest > 0 && latest !== w.currentPrice) { w.currentPrice = latest; changed = true; }
      });

      if (changed) {
        Wish.save();
        var list = $('wishList');
        if (list && AppState.wish.length) {
          list.innerHTML = AppState.wish.map(Wish.itemHTML).join('');
          var total = AppState.wish.reduce(function(s, w) {
            return s + (Fmt.int(w.currentPrice) || Fmt.int(w.price) || 0);
          }, 0);
          setText('wishTotalPrice', Fmt.won(total));
        }
      }
    }, function() { Wish._refreshing = false; });
  },

  remove: function(idx) {
    var removed = AppState.wish.splice(idx, 1)[0];
    if (removed) Track.ev('radar_remove');

    if (removed) {
      $$('.card').forEach(function(card) {
        var ref = {
          title: Fmt.textOf(card.querySelector('.p-title')),
          mall:  Fmt.textOf(card.querySelector('.mall-line')),
          productId: card.dataset.pid || ''
        };
        if (!sameProduct(ref, removed)) return;
        var h = card.querySelector('.heart');
        if (h) { h.classList.remove('on'); h.textContent = '♡'; }
      });
    }
    Wish.save();
    Wish.updateCount();
    Wish.renderPanel();
  },

  clear: function() {
    if (!AppState.wish.length) return;
    Track.ev('radar_remove');
    AppState.wish = [];
    Wish.save();
    Wish.updateCount();
    Wish.renderPanel();
    Wish.markHearts();
    toast('위시리스트를 비웠어요');
  }
};


/* ============================================================
 *  [17] Recent — 최근 본 상품 / 최근 검색어
 * ========================================================== */
var Recent = {

  /** @param {object} info Card.read / Drop.read가 돌려주는 상품 정보 */
  addViewed: function(info) {
    if (!info || !info.title) return;

    // 캐시에 있으면 더 완전한 정보(이미지/링크)를 쓰고, 없으면 넘어온 값으로 채운다.
    var cached = AppState.products[productKey(info.title, info.mall, info.productId, info.vendorItemId)] || {};
    var it = {
      title:  info.title,
      lprice: Fmt.int(info.lprice) || Fmt.int(cached.lprice),
      link:   info.link  || cached.link  || '',
      image:  info.image || cached.image || '',
      mall:   info.mall  || cached.mall  || '',
      // 화면 표시용 몰 이름(ADPICK은 cp_name 기반) — 최근 본 상품 카드도 이걸로 그린다.
      mallLabel: info.mallLabel || cached.mallLabel || info.mall || cached.mall || '',
      productId: info.productId || cached.productId || '',
      // 옵션도 함께 남긴다 — 다시 열 때 그 옵션의 이력과 링크를 찾는다.
      vendorItemId: info.vendorItemId || cached.vendorItemId || ''
    };

    // ★ 이미 본 적 있으면 "처음 본 가격"을 유지 (변동 비교용)
    var prev = AppState.viewed.filter(function(v) { return sameProduct(v, it); })[0];
    var firstPrice = (prev && Fmt.int(prev.savedPrice)) ? Fmt.int(prev.savedPrice) : it.lprice;

    AppState.viewed = AppState.viewed.filter(function(v) { return !sameProduct(v, it); });
    AppState.viewed.unshift({
      title: it.title, lprice: it.lprice, link: it.link, image: it.image, mall: it.mall,
      mallLabel: it.mallLabel, productId: it.productId, savedPrice: firstPrice
    });
    AppState.viewed = AppState.viewed.slice(0, CONST.LIMIT.RECENT_VIEWED);

    Store.set(CONST.LS.VIEWED, AppState.viewed);
    Recent.renderViewed();
  },

  renderViewed: function() {
    if (!AppState.viewed.length) {
      AppState.ready.recent = false;
      show('recent', false);
      return;
    }
    Grid.render($('viewedGrid'), AppState.viewed);
    AppState.ready.recent = true;
    show('recent', !isSearching());
  },

  clearViewed: function() {
    AppState.viewed = [];
    Store.set(CONST.LS.VIEWED, []);
    AppState.ready.recent = false;
    show('recent', false);
    toast('최근 본 상품 기록을 지웠어요');
  },

  addSearch: function(kw) {
    if (!kw) return;
    AppState.searches = AppState.searches.filter(function(s) { return s !== kw; });
    AppState.searches.unshift(kw);
    AppState.searches = AppState.searches.slice(0, CONST.LIMIT.RECENT_SEARCHES);

    Store.set(CONST.LS.SEARCHES, AppState.searches);
    Recent.renderSearches();
  },

  renderSearches: function() {
    var box = $('recentSearch');
    if (!box) return;

    if (!AppState.searches.length) {
      box.innerHTML = '';
      box.style.display = 'none';
      return;
    }
    box.style.display = 'flex';

    box.innerHTML = '<span class="rs-label">Recent</span>'
      + AppState.searches.slice(0, CONST.LIMIT.RECENT_SHOWN).map(function(s) {
        return '<button class="rs-chip" data-act="chip" data-kw="' + Fmt.esc(s) + '">'
          + Fmt.esc(s)
          + '<i class="rs-x" data-act="rs-remove" data-kw="' + Fmt.esc(s) + '">×</i>'
          + '</button>';
      }).join('');
  },

  removeSearch: function(kw) {
    AppState.searches = AppState.searches.filter(function(x) { return x !== kw; });
    Store.set(CONST.LS.SEARCHES, AppState.searches);
    Recent.renderSearches();
  }
};


/* ============================================================
 *  [18] Profile — 취향 프로필
 * ========================================================== */
var CAT_SUGGEST = {
  '테크':     '10만원 이하 무선 이어폰 추천해줘',
  '패션':     '데일리로 들 만한 가방 추천해줘',
  '홈리빙':   '방 분위기 살리는 조명 추천해줘',
  '뷰티':     '데일리 향수 추천해줘',
  '아웃도어': '캠핑 용품 뭐가 좋아?',
  '식품':     '가성비 영양제 추천해줘'
};

var Profile = {

  open:  function() { var p = $('profilePanel'); if (p) p.classList.add('open'); Profile.loadUI(); Focus.enter('profilePanel'); },
  close: function() { var p = $('profilePanel'); if (p) p.classList.remove('open'); Focus.leave(); },

  loadUI: function() {
    var p = AppState.profile;

    var nick = $('profileNickname');
    if (nick) nick.value = p.nickname || '';

    var em = $('profileEmail');
    if (em) em.value = Store.get(CONST.LS.EMAIL, '') || '';

    $$('#profileCats .tbtn').forEach(function(b) {
      b.classList.toggle('dark', p.cats.indexOf(b.dataset.cat) > -1);
    });
    $$('#profileBudget .tbtn').forEach(function(b) {
      b.classList.toggle('dark', b.dataset.budget === p.budget);
    });
    $$('#profileGender .tbtn').forEach(function(b) {
      b.classList.toggle('dark', b.dataset.gender === (p.gender || ''));
    });
  },

  toggleCat: function(btn) {
    var cat = btn.dataset.cat;
    if (!cat) return;

    var cats = AppState.profile.cats;
    var i = cats.indexOf(cat);

    if (i > -1) { cats.splice(i, 1); btn.classList.remove('dark'); }
    else { cats.push(cat); btn.classList.add('dark'); }
  },

  toggleBudget: function(btn) {
    var b = btn.dataset.budget || '';
    $$('#profileBudget .tbtn').forEach(function(el) { el.classList.remove('dark'); });

    if (AppState.profile.budget === b) {
      AppState.profile.budget = '';
    } else {
      AppState.profile.budget = b;
      btn.classList.add('dark');
    }
  },

  toggleGender: function(btn) {
    $$('#profileGender .tbtn').forEach(function(el) { el.classList.remove('dark'); });
    AppState.profile.gender = btn.dataset.gender || '';
    btn.classList.add('dark');
  },

  save: function() {
    var nick = $('profileNickname');
    if (nick) AppState.profile.nickname = nick.value.trim();

    Store.set(CONST.LS.PROFILE, AppState.profile);
    Profile.updateDot();
    Profile.close();
    toast('취향 프로필이 저장됐어요 ✦');

    ForYou.load(true);
    Chat.renderSuggest();

    // 이메일이 있으면 클라우드에도
    var emEl = $('profileEmail');
    var email = (emEl ? emEl.value.trim() : '') || Store.get(CONST.LS.EMAIL, '') || '';

    if (Fmt.isEmail(email)) {
      Store.set(CONST.LS.EMAIL, email);
      Api.call('saveUserProfile', [email, AppState.profile], function(res) {
        if (res && res.success) toast('☁️ 취향 프로필 클라우드 저장 완료');
      }, function() {});
    }
  },

  reset: function() {
    AppState.profile = normalizeProfile(null);
    Store.set(CONST.LS.PROFILE, AppState.profile);
    Profile.loadUI();
    Profile.updateDot();
    ForYou.load(true);
    Chat.renderSuggest();
    toast('프로필을 초기화했어요');
  },

  updateDot: function() {
    var btn = $('profileNavBtn');
    if (!btn) return;

    var p = AppState.profile;
    var has = !!(p.nickname || p.cats.length || p.budget || p.gender);
    var dot = btn.querySelector('.profile-dot');

    if (has && !dot) {
      var d = document.createElement('span');
      d.className = 'profile-dot';
      btn.appendChild(d);
    } else if (!has && dot) {
      dot.remove();
    }
  }
};


/* ============================================================
 *  [19] ForYou — 당신을 위한 추천
 * ========================================================== */
var ForYou = {

  load: function(force) {
    var cats = AppState.profile.cats;

    if (!GS || !cats.length) {
      show('forYou', false);
      AppState.ready.forYou = false;
      return;
    }

    setText('forYouCats', cats.join(' · '));

    var grid = $('forYouGrid');
    var sk = (grid && (force || !grid.children.length))
      ? Skeleton.start(grid, CONST.SKELETON.REC_COUNT)
      : Skeleton.noop();

    Api.call('getProfileRecommendations', [cats],
      function(data) { sk.done(function() { ForYou.show(data); }); },
      function() {
        sk.done(function() { show('forYou', false); AppState.ready.forYou = false; });
      }
    );
  },

  show: function(data) {
    if (!data || !data.products || !data.products.length) {
      show('forYou', false);
      AppState.ready.forYou = false;
      return;
    }
    Grid.render($('forYouGrid'), data.products);
    AppState.ready.forYou = true;
    show('forYou', !isSearching());
  }
};


/* ============================================================
 *  [19-1] HistRec — 최근 검색어 기반 추천
 *  최근 검색한 키워드로 다시 조회해서, 가격이 내려간 상품만 골라 보여줌
 * ========================================================== */
var HistRec = {

  load: function(force) {
    var searches = AppState.searches || [];
    if (!GS || !searches.length) {
      show('histRec', false);
      AppState.ready.histRec = false;
      return;
    }

    // 최근 검색어 중 하나 선택 (force면 다음 것으로 순환)
    if (force) HistRec.idx = (HistRec.idx + 1) % Math.min(searches.length, 5);
    var kw = searches[HistRec.idx] || searches[0];
    if (!kw) { show('histRec', false); return; }

    setText('hrKeyword', kw);
    show('hrNote', false);

    var grid = $('histRecGrid');
    var sk = (grid && (force || !grid.children.length))
      ? Skeleton.start(grid, CONST.SKELETON.REC_COUNT)
      : Skeleton.noop();

    // 예전에는 /api/search를 호출해서, 방문자 한 명이 들어올 때마다
    // 네이버·쿠팡 실시간 API가 각각 한 번씩 나갔다(일일 쿼터 소진 + 첫 화면 지연).
    // 이 섹션은 "이미 기록된 가격이 내려갔는지"를 보는 곳이라 DB만 읽으면 충분하다.
    Api.call('getMoreOfKeyword', [kw, 0],
      function(d) { sk.done(function() { HistRec.filterDrops(kw, (d && d.products) || []); }); },
      function() {
        sk.done(function() { show('histRec', false); AppState.ready.histRec = false; });
      }
    );
  },

  idx: 0,

  /** 가격 이력 조회 → 내려간 상품만 추림 */
  filterDrops: function(kw, items) {
    if (!items.length) {
      show('histRec', false);
      AppState.ready.histRec = false;
      return;
    }

    var pool = items.slice(0, 12);

    // 아래에서 상품 단위 키로만 이력을 쓴다. 상품명은 보내봐야 버려진다.
    var keys = [];
    pool.forEach(function(p) {
      if (!p || !p.title) return;
      var k = histKey(p);
      if (k && keys.indexOf(k) === -1) keys.push(k);
    });
    if (!keys.length) { HistRec.show(kw, [], 0); return; }

    Api.call('getHistoryBatch', [{ keys: keys }],
      function(map) {
        map = map || {};
        var drops = [];

        pool.forEach(function(p) {
          var k = histKey(p);
          /*
           * 상품 단위 키로 찾은 이력만 쓴다.
           *
           * 예전에는 productId 로 못 찾으면 상품명(map[p.title])으로 폴백했다.
           * 상품명은 고유하지 않아서 — 쿠팡에는 같은 이름의 다른 상품이 흔하다 —
           * 남의 가격 이력을 가져와 아래에서 p.lprice 를 통째로 덮어썼다.
           * 즉 카드에 다른 상품의 가격이 찍힐 수 있는 경로였다.
           * 이력을 못 찾으면 그냥 이 섹션에서 빼는 편이 맞다.
           */
          var hist = k ? map[k] : null;
          if (!hist || hist.length < 2) return;

          var prices = hist.map(function(h) { return h.price; });
          var latest = prices[prices.length - 1];
          var prev   = prices[prices.length - 2];
          if (latest >= prev) return;   // 내려간 것만

          p.savedPrice = prev;          // 카드에 ▾ 표시되도록
          p.lprice = latest;
          p._drop = prev - latest;
          drops.push(p);
        });

        drops.sort(function(a, b) { return b._drop - a._drop; });
        HistRec.show(kw, drops.slice(0, 4), pool.length);
      },
      function() { HistRec.show(kw, [], 0); }
    );
  },

  show: function(kw, drops, scanned) {
    var grid = $('histRecGrid');

    if (!drops.length) {
      // 하락 상품이 없으면 안내만 (섹션은 숨김)
      show('histRec', false);
      AppState.ready.histRec = false;
      return;
    }

    Grid.render(grid, drops);

    var total = drops.reduce(function(s, d) { return s + (d._drop || 0); }, 0);
    setHTML('hrNote', '<span>💡 <b>' + drops.length + '개</b> 상품이 최근 기록보다 내려갔어요 '
      + '(합계 <b>' + Fmt.won(total) + '원</b>)</span>');
    var note = $('hrNote');
    if (note) note.style.display = 'inline-flex';

    AppState.ready.histRec = true;
    show('histRec', !isSearching());
  }
};


/* ============================================================
 *  [20] Chat — AI 큐레이터 '서사'
 * ========================================================== */
var Chat = {

  open: function() {
    var p = $('panel');
    if (p) p.classList.add('open');
    /*
     * AI 패널은 "말을 거는" 화면이므로 닫기 버튼이 아니라 입력창으로 보낸다.
     * 키보드로 연 사람은 곧바로 질문을 칠 수 있어야 한다.
     */
    Focus.enter('panel', '#chatInput');
    Chat.renderSuggest();
    Chat.personalizeGreeting();
    Chat.restore();          // ★ 저장된 대화 복원
  },

  /**
   * 맥락 진입점이 만든 질문을 입력창에 채워만 둔다. 전송하지 않는다.
   *
   * 자동 전송하지 않는 이유는 핸들러('ai-entry')의 주석에 적어 두었다 —
   * 요약하면 미로그인 사용자에게 갑작스러운 인증 모달을 띄우지 않기 위해서다.
   * 이미 사용자가 입력 중인 내용이 있으면 덮어쓰지 않는다.
   */
  prefill: function(text) {
    if (!text) return;
    var inp = $('chatInput');
    if (!inp || inp.value.trim()) return;
    inp.value = text;
    try { inp.focus(); inp.setSelectionRange(text.length, text.length); } catch (e) {}
  },

  close: function() { var p = $('panel'); if (p) p.classList.remove('open'); Focus.leave(); },

  /** localStorage에 대화 저장 */
  persist: function() {
    // 최근 CHAT_HISTORY개만 저장 (용량 절약)
    var slice = AppState.chatHistory.slice(-CONST.LIMIT.CHAT_HISTORY);
    // [대화 세션 만료] 저장할 때마다 savedAt 을 갱신한다. 같은 탭에서 대화가
    // 이어지는 동안에는 계속 새로 찍히므로 중간에 만료되지 않는다.
    // 대화 상태(convState)도 같은 기록에 둔다 — 새로고침해도 기록 10개 밖의 조건이 이어지고, 함께 만료된다.
    Store.set(CONST.LS.CHAT, {
      savedAt: Date.now(), turns: slice, convState: AppState.convState || '', v3State: AppState.v3State || '',
      // 직전 추천의 서명 참조 — 새로고침 뒤에도 "이거 왜 추천했어?" 가 그 상품을 가리킨다 (loadChatRef 주석).
      topRef: AppState.lastTopRecommendationRef || '', topId: AppState.lastTopProductId || ''
    });
  },

  /** 저장된 대화를 화면에 다시 그리기 (최초 1회만) */
  restore: function() {
    if (Chat._restored) return;
    Chat._restored = true;

    var hist = AppState.chatHistory;
    if (!hist || !hist.length) return;

    hist.forEach(function(m) {
      if (!m || !m.text) return;
      var html = Chat.fmtText(m.text);
      Chat.bubble(html, m.role === 'assistant' ? 'ai' : 'user');
    });

    // 대화 지우기 버튼 표시
    var box = $('chatSuggest');
    if (box && !$('chatClearBtn')) {
      var btn = document.createElement('button');
      btn.className = 'cs-chip';
      btn.id = 'chatClearBtn';
      btn.setAttribute('data-act', 'chat-clear');
      btn.textContent = '🗑 대화 지우기';
      box.appendChild(btn);
    }
  },

  /** 대화 전체 삭제 */
  clear: function() {
    AppState.chatHistory = [];
    AppState.lastTopProductId = '';
    AppState.lastTopRecommendationRef = '';
    AppState.convState = '';
    AppState.v3State = '';
    Chat.lastCards = null;
    // [대화 세션 만료] 빈 배열을 써 두면 옛 형식으로 남는다. 지우는 게 뜻에 맞다.
    Store.del(CONST.LS.CHAT);

    var c = $('chat');
    if (c) {
      // 첫 인사말만 남기고 전부 제거
      var first = c.querySelector('.b-ai');
      c.innerHTML = '';
      if (first) c.appendChild(first);
    }
    Chat.personalizeGreeting();

    var btn = $('chatClearBtn');
    if (btn) btn.remove();

    toast('대화 기록을 지웠어요');
  },

  personalizeGreeting: function() {
    var prof = AppState.profile;
    if (!prof.nickname) return;

    var chat = $('chat');
    var first = chat ? chat.querySelector('.b-ai') : null;
    if (!first) return;

    first.innerHTML = '<span class="nm">서사</span>'
      + Fmt.esc(prof.nickname) + '님, 반갑습니다. 쇼핑 큐레이터 <b>서사</b>입니다.<br>'
      + '찾으시는 상품과 예산을 말씀해 주시면 그동안 기록한 가격을 근거로 지금 사도 좋은 값인지 알려 드릴게요.<br><br>'
      + (prof.cats.length
          ? '관심 카테고리 <b>' + Fmt.esc(prof.cats.join(', ')) + '</b> 기반으로 추천드릴게요.'
          : '예) "10만원 이하 무선 이어폰", "데일리 향수 추천"');
  },

  renderSuggest: function() {
    var box = $('chatSuggest');
    if (!box) return;

    var sugg = [];
    AppState.profile.cats.slice(0, 3).forEach(function(c) {
      if (CAT_SUGGEST[c]) sugg.push(CAT_SUGGEST[c]);
    });
    if (!sugg.length) sugg = ['10만원 이하 무선 이어폰', '데일리 향수 추천', '지금 살 만한 거 추천해줘'];

    box.innerHTML = sugg.map(function(s) {
      return '<button class="cs-chip" data-act="chat-suggest" data-q="' + Fmt.esc(s) + '">'
        + Fmt.esc(s) + '</button>';
    }).join('');

    // ★ 저장된 대화가 있으면 지우기 버튼 유지
    if (AppState.chatHistory && AppState.chatHistory.length) {
      box.innerHTML += '<button class="cs-chip" id="chatClearBtn" data-act="chat-clear">🗑 대화 지우기</button>';
    }
  },

  /*
   * 후속 질문 칩 (서버 res.followups).
   *
   * ── 왜 서버가 만드는가 ──────────────────────────────────────
   *
   * 다음에 물을 값어치가 있는 질문은 지금 답의 내용에 달려 있다. "더 싼 건
   * 없어?" 는 실제로 더 싼 후보가 있을 때만 뜻이 있고, "지금 사는 게 좋을까?"
   * 는 가격 기록이 있을 때만 답할 수 있다. 그 판단에 필요한 값(랭킹·판정·
   * 조건)은 전부 서버에 있다 — 프론트가 다시 추측하면 답할 수 없는 질문을
   * 권하게 된다. (api/_concierge.js followups)
   *
   * ★ 사용자를 붙잡는 장치가 아니다 (지시 17항).
   *   누르지 않아도 아무 일도 일어나지 않고, 재촉하는 문구도 넣지 않는다.
   *   시작 예시 칩이 있던 자리를 대신 쓰므로 화면이 더 복잡해지지도 않는다.
   */
  renderFollowups: function(list) {
    var box = $('chatSuggest');
    if (!box) return;
    if (!list || !list.length) return;   // 없으면 있던 칩을 그대로 둔다

    var html = list.slice(0, 4).map(function(s) {
      var q = String(s == null ? '' : s).slice(0, 60);
      if (!q) return '';
      return '<button class="cs-chip" data-act="chat-suggest" data-q="' + Fmt.esc(q) + '">'
        + Fmt.esc(q) + '</button>';
    }).join('');
    if (!html) return;

    box.innerHTML = html
      + '<button class="cs-chip" id="chatClearBtn" data-act="chat-clear">🗑 대화 지우기</button>';
  },

  bubble: function(html, who) {
    var c = $('chat');
    if (!c) return null;

    var d = document.createElement('div');
    d.className = 'bubble ' + (who === 'ai' ? 'b-ai' : 'b-user');
    d.innerHTML = (who === 'ai' ? '<span class="nm">서사</span>' : '') + html;

    c.appendChild(d);
    c.scrollTop = c.scrollHeight;
    return d;
  },

  /** 마지막으로 보낸 질문. 게스트가 로그인한 뒤 개인화된 답변을 다시 받는 데 쓴다. */
  lastQuestion: '',

  /*
   * 게스트 안내 한 줄 (사용량 줄 자리를 같이 쓴다).
   *
   * 강요하지 않는다 — 무료 AI 답은 이미 위에 나갔다. 로그인은 저장한 취향과
   * 대화 맥락을 반영하기 위한 선택이지 답을 보기 위한 조건이 아니다.
   */
  guestCta: function() {
    var c = $('chat');
    if (!c) return;
    var el = $('chatUsage');
    if (!el) {
      el = document.createElement('div');
      el.id = 'chatUsage';
      var host = $('chatSuggest');
      if (host && host.parentNode) host.parentNode.insertBefore(el, host);
      else c.parentNode.appendChild(el);
    }
    el.className = 'chat-usage is-guest';
    el.innerHTML = Fmt.esc('무료 AI 답변이에요. 로그인하면 저장한 취향과 대화 맥락도 반영할 수 있어요.')
      + ' <button type="button" class="cu-cta" data-act="ai-login">로그인하고 취향 반영</button>';
  },

  /** 게스트 → 로그인. 끝나면 같은 질문을 개인화해 다시 보낸다. */
  loginFromGuest: function() {
    Track.ev('ai_login_from_guest');
    var again = Chat.lastQuestion;
    Auth.open('', function() {
      var el = $('chatUsage');
      if (el) el.remove();
      if (again) Chat.send(again);
    });
  },

  /**
   * AI 답변 텍스트 → 읽을 수 있는 HTML.
   *
   * ★ 반드시 Fmt.esc 를 먼저 통과시킨다. 그 뒤에 우리가 아는 표시만 되살린다.
   *   모델이 태그를 뱉어도 이미 문자로 바뀐 뒤라 실행되지 않는다.
   *
   * 왜 필요한가 — 모델은 강조에 **별표**를 쓰고 목록에 "- "를 쓴다. 그런데
   * 화면에는 그 기호가 그대로 찍혔다. "**A를 추천해요**" 처럼 보이니 읽기
   * 어렵고, 무엇보다 "이 AI 는 마감이 덜 됐구나" 라는 인상을 준다.
   * 프리미엄 컨시어지라고 말하면서 별표를 흘리고 있으면 안 된다.
   */
  fmtText: function(s) {
    var html = Fmt.esc(String(s == null ? '' : s));

    // **강조** → <b>. 별표 두 개가 짝을 이룰 때만. 줄을 넘지 않는다.
    html = html.replace(/\*\*([^*\n]{1,120})\*\*/g, '<b>$1</b>');

    /*
     * 줄 앞의 "- " / "* " / "• " → 들여쓴 항목.
     *
     * ★ 항목 줄에는 <br> 을 붙이지 않는다 (2026-08-30).
     *   .ai-li 는 block 이라 이미 줄을 바꾸는데, 그 뒤에 <br> 까지 붙으면
     *   목록 사이가 두 줄로 벌어진다. AI 답변이 결론·이유·판정을 목록으로
     *   말하는 구조라 이 간격이 답변 전체를 성기게 만들고 있었다.
     */
    var lines = html.split('\n');
    var out = '';
    lines.forEach(function(line, i) {
      var m = line.match(/^\s*[-*•]\s+(.*)$/);
      var last = i === lines.length - 1;
      if (m) { out += '<span class="ai-li">' + m[1] + '</span>'; }
      else   { out += line + (last ? '' : '<br>'); }
    });
    return out;
  },

  /**
   * AI 가 실제로 1위로 추천한 카드의 자리 (없으면 -1).
   *
   * 서버가 결정 엔진의 1위를 카드와 identity 로 대조해 준 res.topRecommendation
   * (productId · vendorItemId · mall)만 믿는다. res.items[0] 을 추천으로 가정하지
   * 않는다 — 추천 1위가 없는 응답(일반 답변·권하기 어려운 1위)에는 이 값이 없다.
   */
  topCardIndex: function(res) {
    var t = res && res.topRecommendation;
    var list = res && res.items;
    if (!t || !t.productId || !list || !list.length) return -1;
    var same = function(it) {
      return !!it && String(it.productId || '') === String(t.productId)
        && String(it.vendorItemId || '') === String(t.vendorItemId || '')
        && String(it.mall || '') === String(t.mall || '');
    };
    var idx = typeof t.index === 'number' ? t.index : -1;
    if (idx >= 0 && idx < list.length && same(list[idx])) return idx;
    var hits = [];
    list.forEach(function(it, i) { if (same(it)) hits.push(i); });
    return hits.length === 1 ? hits[0] : -1;
  },

  /*
   * 바로 앞에 그린 카드 묶음 (2026-10-24).
   *
   * 같은 상품을 두고 "왜 추천했어?" → "지금 살까?" 로 이어 물으면 매 답마다 같은 카드와 제휴 고지가
   * 다시 붙어 대화가 카드에 묻혔다. 이번 답의 카드가 «전부» 바로 앞 묶음에 상품·옵션·가격까지 똑같이
   * 있으면 다시 그리지 않고 «위 카드와 같은 상품» 한 줄만 둔다. 하나라도 새롭거나 다르면(새 추천·다른
   * 옵션·가격 변동) 그린다. 새로고침하면 비어 있다 — 그때는 화면에 카드가 없으니 다시 그리는 것이 맞다.
   */
  lastCards: null,   // { keys: {키:true}, el }

  cardKey: function(it) {
    if (!it) return '';
    var price = it.isCanonicalGroup === true ? (it.displayPrice || it.canonicalLowestPrice) : it.lprice;
    return [it.productId || '', it.vendorItemId || '', it.mall || '', Fmt.int(price)].join('|');
  },

  cardKeys: function(res) {
    var keys = {};
    ((res && res.items) || []).forEach(function(it) { var k = Chat.cardKey(it); if (k) keys[k] = true; });
    return keys;
  },

  /** 이 답에서 «추천 상품» 으로 강조할 카드의 키 (없으면 빈 문자열). */
  topCardKey: function(res) {
    var i = Chat.topCardIndex(res);
    return i >= 0 ? Chat.cardKey(res.items[i]) : '';
  },

  sameAsShownCards: function(res) {
    var last = Chat.lastCards;
    var list = (res && res.items) || [];
    if (!last || !last.el || !document.contains(last.el) || !list.length) return false;
    // 같은 카드들이어도 «추천 상품» 이 바뀌었으면 새 추천이다 — 다시 그린다.
    var top = Chat.topCardKey(res);
    if (top && top !== last.top) return false;
    return list.every(function(it) { var k = Chat.cardKey(it); return !!k && last.keys[k] === true; });
  },

  /** «카드 다시 보기» — 앞에 그린 묶음으로 스크롤하고 잠깐 표시한다. */
  recallCards: function() {
    var last = Chat.lastCards;
    if (!last || !last.el || !document.contains(last.el)) return;
    try { last.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { last.el.scrollIntoView(); }
    last.el.classList.remove('is-recalled');
    void last.el.offsetWidth;   // 같은 묶음을 다시 눌러도 표시가 다시 돈다
    last.el.classList.add('is-recalled');
  },

  /*
   * 카드 안 가격 흐름 (서버 card.spark — 그 옵션의 최근 관측가, 오래된 것부터).
   * 패널 너비에 맞춰 늘어나도록 viewBox 를 고정하고 선 두께만 유지한다. 값이 한 번도
   * 움직이지 않았으면 그리지 않는다(검색 카드의 스파크라인과 같은 규칙).
   */
  sparkSvg: function(vals) {
    var pts = (Array.isArray(vals) ? vals : []).map(function(v) { return Fmt.int(v); })
      .filter(function(v) { return v > 0; });
    if (pts.length < 3) return '';
    var min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
    if (max === min) return '';
    var coords = pts.map(function(v, i) {
      return (i / (pts.length - 1) * 100).toFixed(1) + ',' + (17 - ((v - min) / (max - min)) * 14).toFixed(1);
    }).join(' ');
    var last = pts[pts.length - 1], prev = pts[pts.length - 2];
    var col = last < prev ? 'var(--down)' : last > prev ? 'var(--up)' : 'var(--faint)';
    var label = '최근 관측 ' + pts.length + '회 가격 흐름 · 최저 ' + Fmt.won(min) + '원 · 최고 ' + Fmt.won(max) + '원';
    return '<svg class="mspark" viewBox="0 0 100 18" preserveAspectRatio="none" role="img" aria-label="' + Fmt.esc(label) + '">'
      + '<title>' + Fmt.esc(label) + '</title>'
      + '<polyline points="' + coords + '" fill="none" stroke="' + col + '" stroke-width="1.6"'
      + ' vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  },

  /** 답변 아래 카드 묶음. 추천 1위 카드 하나만 .is-top 으로 그린다. */
  miniGrid: function(res) {
    var top = Chat.topCardIndex(res);
    return '<div class="mini-grid">' + res.items.map(function(it, i) {
      return Chat.miniCard(it, i === top);
    }).join('') + '</div>';
  },

  miniCard: function(it, isTop) {
    if (!it) return '';
    var m = Fmt.mall(it);
    var src = Fmt.safeUrl(it.image);
    // loading="lazy" — 대화가 길어지면 위로 밀려난 카드의 썸네일까지 받지 않는다.
    var img = src
      ? '<img src="' + Fmt.esc(src) + '" loading="lazy" referrerpolicy="no-referrer" alt="">'
      : Fmt.esc(Fmt.glyph(it.title));

    /*
     * 가격 근거 한 줄.
     *
     * ★ AI 가 쓴 문장이 아니다. 서버가 가격 기록에서 계산해 내려준 값이다
     *   (api/ai.js toCard). 그래서 답변 문장이 무엇을 말하든 이 줄은 데이터와
     *   어긋나지 않는다. 없으면 아무것도 그리지 않는다.
     */
    var isCanonical = it.isCanonicalGroup === true && Number(it.canonicalLowestPrice || it.displayPrice) > 0;
    var displayPrice = isCanonical ? Fmt.int(it.displayPrice || it.canonicalLowestPrice) : Fmt.int(it.lprice);
    var purchase = isCanonical ? {
      link: it.canonicalLowestLink || it.displayBuyLink,
      mall: it.canonicalLowestMall || '', productId: it.canonicalLowestProductId || '',
      vendorItemId: it.canonicalLowestVendorItemId || ''
    } : it;
    var purchaseUrl = Fmt.buyUrl(purchase.link, purchase);
    var note = !isCanonical && it.note
      ? '<div class="mnote">' + Fmt.esc(it.note) + '</div>'
      : '';
    /*
     * 다른 모델이면(요청한 모델 번호·계열·용량·색상·상태와 다름) 카드에 분명히 보여 준다.
     * 서버 api/_aiidentity.js partition 이 판정하고, 정확한 후보가 하나라도 있으면 아예 카드에서 빠진다.
     * 이 라벨은 정확한 후보가 없을 때(NEAR 상태)의 근접 후보에만 나온다.
     */
    var idNote = !isCanonical && it.identityNote
      ? '<div class="mnote mnote-id">' + Fmt.esc(it.identityNote) + '</div>'
      : '';
    var canonical = isCanonical && Array.isArray(it.offers) && it.offers.length > 1
      ? '<div class="mnote">같은 상품 ' + Fmt.int(it.offerCount) + '곳 · 현재 최저 ' + Fmt.won(it.lowestPrice) + '원 (' + Fmt.esc(it.lowestMerchant || '') + ')</div>'
      : '';

    return '<div class="mini' + (isTop === true ? ' is-top' : '') + '" data-act="mini-go" data-link="' + Fmt.esc(purchaseUrl) + '"'
      // 제휴 클릭 계측·옵션 확인용 (Track.affiliate · Fmt.buyUrl). 화면에는 쓰지 않는다.
      + ' data-pid="' + Fmt.esc(purchase.productId || '') + '" data-mall="' + Fmt.esc(purchase.mall || '') + '"'
      + ' data-vid="' + Fmt.esc(purchase.vendorItemId || '') + '"'
      + ' data-price="' + (isCanonical ? displayPrice : Fmt.int(it.lprice)) + '">'
      + '<div class="mt"><span class="mbadge ' + m.cls + '">' + Fmt.esc(m.tag) + '</span>'
      + (isTop === true ? '<span class="mtop">추천 상품</span>' : '') + img + '</div>'
      + '<div class="mb"><div class="mname">' + Fmt.esc(it.title) + '</div>'
      + '<div class="mprice">' + (isCanonical ? '최저가 · ' + Fmt.esc(it.displayMerchant || it.canonicalLowestMerchant || '') + ' ' : '') + Fmt.won(displayPrice) + '원</div>'
      + idNote + note + canonical + (isCanonical ? '' : Chat.sparkSvg(it.spark)) + '</div>'
      + '</div>';
  },

  setSending: function(on) {
    AppState.chatSending = on;
    var b = $('chatSendBtn');
    if (b) { b.disabled = on; b.textContent = on ? '…' : '보내기'; }
  },

  /**
   * AI가 봐야 할 "지금 화면".
   *
   * 예전에는 마지막 검색 결과 상위 5개를 그대로 보냈다. 사용자가 쿠팡만
   * 필터하거나 최저가순으로 정렬하거나 특정 상품의 가격 모달을 열어놔도
   * AI는 그걸 모른 채 엉뚱한 상품 이야기를 했다.
   *
   * 우선순위: 가격 모달 > 검색 결과(필터·정렬 반영) > 찜 목록 > 없음
   */
  contextItems: function() {
    var ov = $('overlay');
    if (ov && ov.classList.contains('open') && AppState.modalItem) {
      return { source: 'modal', items: [AppState.modalItem] };
    }
    if (isSearching() && AppState.results.length) {
      return { source: 'search', items: Search.viewList().slice(0, CONST.LIMIT.AI_CTX_ITEMS) };
    }
    if (AppState.wish.length) {
      return { source: 'wish', items: AppState.wish.slice(0, CONST.LIMIT.AI_CTX_ITEMS) };
    }
    return { source: 'none', items: [] };
  },

  /** 검색결과 / 위시 / 모달 상품이 제각각인 가격 필드를 하나로 */
  priceOf: function(it) {
    if (!it) return 0;
    return Fmt.int(it.lprice) || Fmt.int(it.currentPrice) || Fmt.int(it.price);
  },

  /**
   * 컨텍스트 상품 중 아직 가격 이력을 모르는 것만 한 번에 조회한다.
   * 이미 스파크라인·위시·모달이 받아둔 것은 캐시에서 그냥 쓴다.
   *
   * 실패하거나 느리면 이력 없이 그냥 진행한다 — 이력 조회가 AI 채팅을
   * 막아서는 안 된다.
   */
  ensureHistory: function(items, done) {
    if (!GS || !items || !items.length) return done();

    /*
     * AI 에게 줄 이력도 상품 단위 키로만 받는다.
     *
     * 상품명으로 받은 이력은 같은 이름의 다른 상품·다른 몰 기록이 날짜별
     * 최저가로 합쳐진 값이다. 그걸 넘기면 AI 가 "역대 최저가입니다",
     * "30일 평균보다 쌉니다" 같은 판단을 남의 가격으로 하게 된다.
     * 화면에 찍히는 숫자는 아니지만 사용자가 구매를 결정하는 근거다.
     * 식별자가 없는 옛 항목은 이력 없이 진행한다 (AI 는 현재가만 본다).
     */
    var keys = [];
    items.forEach(function(it) {
      if (HistCache.get(it) !== null) return;   // 이미 안다 (기록 없음도 아는 것)
      var k = histKey(it);
      if (k && keys.indexOf(k) === -1) keys.push(k);
    });
    if (!keys.length) return done();

    var finished = false;
    var t = setTimeout(function() {
      if (finished) return;
      finished = true;
      done();          // 이력 없이 진행
    }, CONST.AI_HIST_WAIT_MS);

    Api.call('getHistoryBatch', [{ keys: keys }], function(map) {
      HistCache.putAll(map);   // 늦게 왔어도 캐시는 채워둔다 (다음 질문에서 쓴다)
      if (finished) return;
      finished = true;
      clearTimeout(t);
      done();
    }, function() {
      if (finished) return;
      finished = true;
      clearTimeout(t);
      done();
    });
  },

  /**
   * 상품 → AI가 가격 판단에 쓸 수 있는 형태.
   *
   * 같은 상품명·같은 몰이라도 productId가 다르면 다른 상품이다. [P1] [P2]
   * 레퍼런스를 붙여서 AI가 둘을 하나로 합치지 못하게 한다.
   */
  buildContext: function(items) {
    return (items || []).map(function(it, i) {
      var m = Fmt.mall(it);
      var price = Chat.priceOf(it);

      var o = {
        ref: 'P' + (i + 1),
        productId: String(it.productId || ''),
        // 서버가 SEOSA 카탈로그에서 정확한 상품·옵션을 찾을 때만 쓰는 선택자다.
        // price/history 등 브라우저 문맥의 사실은 서버가 읽지 않는다(api/_aicontext.js).
        vendorItemId: String(it.vendorItemId || ''),
        // 백엔드 몰 식별자('쿠팡'·'ADPICK'). mall 은 화면 표시 이름이라 식별에 못 쓴다.
        mallId: String(it.mall || ''),
        title: String(it.title || ''),
        mall: m.name,
        price: price,
        lprice: price   // 하위호환: 옛 서버가 읽던 필드
      };

      var op = Fmt.int(it.oprice);
      if (m.cls === 'b-coupang') {
        // 쿠팡만 실제 정가(productPrice)를 준다 → 할인율도 여기서만 의미가 있다.
        if (op > price) { o.listPrice = op; o.discountPct = Fmt.int(it.savePct); }
      } else if (m.cls === 'b-naver') {
        // 네이버 hprice는 "같은 상품을 파는 곳 중 최고가"다. 정가가 아니므로
        // 할인율을 만들지 않고 참고값으로만 넘긴다.
        if (op > price) o.refHighPrice = op;
      }

      var st = PriceStat.from(HistCache.get(it));
      if (st) o.hist = st;   // 기록이 없으면 아예 넣지 않는다 (서버가 "기록 없음"으로 알린다)

      /*
       * 가격 신뢰도.
       *
       * 서버(api/_trust.js)가 계산해서 내려준 값을 그대로 넘긴다. 프론트가
       * 다시 계산하거나 요약하지 않는다 — 화면에 보이는 근거와 AI 가 말하는
       * 근거가 한 글자도 달라지면 안 된다.
       * 없으면 넣지 않는다 (서버 프롬프트가 "신뢰도 정보 없음"으로 처리한다).
       */
      if (it.trust && it.trust.level) {
        o.trust = {
          level: String(it.trust.level),
          label: String(it.trust.label || ''),
          reasons: (it.trust.reasons || []).slice(0, 5).map(function(r) { return String(r.text || ''); })
        };
      }

      return o;
    });
  },

  send: function(preset) {
    if (AppState.chatSending) return;

    var inp = $('chatInput');
    var val = preset || (inp ? inp.value.trim() : '');
    if (!val) return;

    /*
     * 로그인 유도 — 말풍선을 그리기 전에 판단한다.
     *
     * 서버가 어차피 401 을 주고 Api.call 이 인증 창을 띄우지만, 아무 설명 없이
     * 창만 뜨면 사용자는 왜 막혔는지 모른다. 먼저 한 줄로 이유를 말하고 창을 연다.
     * 인증이 끝나면 같은 질문을 그대로 다시 보낸다 — 여기서 되돌아가므로
     * 사용자 말풍선이 두 번 그려지지 않는다.
     *
     * (이건 안내일 뿐이다. 실제 차단은 서버가 한다 — api/_auth.identify)
     */
    /*
     * ★ 로그인 벽을 없앴다 (2026-09-02).
     *
     *   예전에는 토큰이 없으면 여기서 인증 창을 띄웠다. 14일 실측으로
     *   ai_open 13 → ai_first_prompt 3 — 질문을 치기도 전에 77% 가 떠났다.
     *   이제 토큰 없이도 보낸다. 서버는 LLM 을 부르지 않고 SEOSA 가 계산한
     *   판정을 조립본으로 준다(api/ai.js 게스트 모드, 비용 0원). 로그인은
     *   답변 아래 한 줄로 안내한다 — 같은 질문을 AI 설명과 함께 다시 받는다.
     *   만료된 토큰은 서버가 401 을 주고 Api.call 이 재인증 후 재시도한다.
     */
    Chat.lastQuestion = val;

    /*
     * 첫 질문과 후속 질문을 나눠 센다. 이 시점에는 아직 이번 질문이
     * chatHistory 에 들어가기 전이라, 비어 있으면 이번이 첫 질문이다.
     * (대화를 복원한 세션은 이미 기록이 있으므로 후속으로 잡힌다 — 맞는 판정이다)
     */
    Track.ev(AppState.chatHistory.length ? 'ai_followup' : 'ai_first_prompt');

    Chat.bubble(Fmt.esc(val), 'user');
    if (inp) inp.value = '';
    AppState.chatHistory.push({ role: 'user', text: val });
    Chat.persist();

    if (!GS) {
      Chat.bubble('지금은 미리보기 모드예요. 배포된 웹앱에서는 실제 상품을 찾아 드립니다 ✦', 'ai');
      return;
    }

    Chat.setSending(true);
    var typing = Chat.bubble('<div class="typing"><i></i><i></i><i></i></div>', 'ai');

    // 타임아웃이 먼저 터진 뒤 늦게 응답이 오면 말풍선이 두 번 붙고
    // 히스토리에도 중복으로 쌓였다. 먼저 끝난 쪽만 처리하도록 잠근다.
    var settled = false;

    var timer = null;

    // 최신 프로필 반영
    AppState.profile = normalizeProfile(Store.get(CONST.LS.PROFILE, AppState.profile));

    var ctx = Chat.contextItems();
    var view = {
      source: ctx.source,
      keyword: AppState.lastKeyword || '',
      sort: AppState.sort,
      mallFilter: AppState.facets.mall
    };

    // 빠진 가격 이력만 채운 뒤 질문한다 (실패해도 그냥 진행)
    Chat.ensureHistory(ctx.items, function() {
      if (settled) return;

      // 가격 이력 조회는 선택적 사전 준비다. 이 4초를 AI의 응답 제한에
      // 포함하면 서버의 27초 예산과 합쳐 30초 프론트 제한을 넘을 수 있다.
      // 실제 /api/ai 요청을 보내는 순간부터 응답 타이머를 센다.
      timer = setTimeout(function() {
        if (settled) return;
        settled = true;
        Chat.setSending(false);
        if (typing && typing.parentNode) typing.remove();
        Chat.bubble('응답이 너무 오래 걸려요. 다시 시도해 주세요.', 'ai');
      }, CONST.CHAT_TIMEOUT_MS);

      Api.call('askAI', [val, Chat.buildContext(ctx.items), AppState.chatHistory, AppState.profile, view, AppState.lastTopProductId || '', AppState.lastTopRecommendationRef || '', AppState.convState || ''],
        function(res) {
          if (settled) return;   // 타임아웃이 이미 처리했다
          settled = true;
          clearTimeout(timer);
          Chat.setSending(false);
          if (typing && typing.parentNode) typing.remove();

          if (!res) { Chat.bubble('응답을 받지 못했어요. 다시 시도해 주세요.', 'ai'); return; }

          

          /*
           * 추천이 바뀌었으면 그 사실을 먼저 알린다.
           *
           * ★ 서버가 실제로 1위가 바뀌었다고 판정했을 때만 온다
           *   (api/ai.js recommendationChange). 매번 띄우면 배지가 늘 떠
           *   있어서 아무 뜻도 없어진다.
           */
          var html = '';
          if (res.recommendationChange && res.recommendationChange.changed) {
            html += '<div class="rec-change">추천이 바뀌었어요'
              + (res.recommendationChange.cause
                  ? ' <span>' + Fmt.esc(res.recommendationChange.cause) + '</span>'
                  : '')
              + '</div>';
          }
          html += Chat.fmtText(res.text || '');
          /*
           * 카드 — 바로 앞에 그린 묶음과 똑같으면 다시 그리지 않는다 (Chat.lastCards 주석).
           * res.reusePreviousCard 는 서버의 힌트일 뿐이다. 화면에 그 카드가 실제로 있을 때만 생략한다.
           */
          var drewCards = false;
          if (res.items && res.items.length) {
            // The follow-up server response contains only the chosen option:
            // render it again instead of recalling a previous multi-card grid.
            if (res.items.some(function(it) { return it && Fmt.buyUrl(it.link, it); })) html += AFF_NOTE_HTML;
            html += Chat.miniGrid(res);
            drewCards = true;
          }
          var aiBubble = Chat.bubble(html, 'ai');
          if (drewCards && aiBubble) {
            var grid = aiBubble.querySelector('.mini-grid');
            if (grid) Chat.lastCards = { keys: Chat.cardKeys(res), top: Chat.topCardKey(res), el: grid };
          }

          /*
           * 이번 1위를 기억해 다음 요청에 되돌려 보낸다.
           *
           * 서버는 추천 이력을 저장하지 않는다(개인 쇼핑 기록을 쌓지 않기
           * 위해서). "추천이 왜 바뀌었어?"에 답할 수 있는 유일한 연결고리가
           * 이 값이다. 탭을 닫으면 함께 사라진다 — 그거면 충분하다.
           */
          if (res.topProductId) AppState.lastTopProductId = String(res.topProductId);
          // 추천과 무관한 답변 하나에 상품 기억이 사라지지 않도록 서명 참조를 보존한다.
          // 새로운 추천에 서명이 없다면 이전 상품으로 오해하지 않도록 비운다.
          if (res.topRecommendationRef) AppState.lastTopRecommendationRef = String(res.topRecommendationRef);
          else if (res.topProductId && res.items && res.items.length) AppState.lastTopRecommendationRef = '';
          /*
           * 서버가 이번 질문까지 접은 대화 상태 (api/_convstate.js). 없는 응답(옛 서버)이면 가지고 있던
           * 것을 그대로 둔다 — 서버는 그 상태 뒤의 아직 안 접힌 질문을 기록에서 다시 읽는다.
           */
          if (res.convState) AppState.convState = String(res.convState);

          /*
           * 게스트 응답이면 사용량 줄 대신 로그인 안내 한 줄을 둔다.
           * 서버가 guest:true 를 줄 때만 — 로그인 사용자 화면은 그대로다.
           */
          if (res.guest) {
            Track.ev('ai_guest_answer');
            Chat.guestCta();
          }

          /*
           * 서버가 이 답변 본문에 붙인 서명(turnSig)을 함께 남긴다. 다음 질문에서
           * 서버는 서명이 맞는 발화만 AI 의 이전 답변으로 인정한다(api/ai.js
           * normalizeHistory). 본문을 고치면 서명이 맞지 않으므로 그대로 둔다.
           */
          var turn = { role: 'assistant', text: res.text || '' };
          if (res.turnSig) turn.sig = String(res.turnSig);
          AppState.chatHistory.push(turn);
          if (AppState.chatHistory.length > CONST.LIMIT.CHAT_HISTORY) {
            AppState.chatHistory = AppState.chatHistory.slice(-CONST.LIMIT.CHAT_HISTORY);
          }
          Chat.persist();   // ★ 대화 저장

          /*
           * 후속 질문으로 잇는다. 서버가 준 것이 없으면 칩은 그대로 둔다
           * (잡담·지식 질문에는 이어 갈 쇼핑 맥락이 없다).
           */
          Chat.renderFollowups(res.followups);

          // 대화 지우기 버튼 없으면 추가
          var box = $('chatSuggest');
          if (box && !$('chatClearBtn')) {
            var cb = document.createElement('button');
            cb.className = 'cs-chip';
            cb.id = 'chatClearBtn';
            cb.setAttribute('data-act', 'chat-clear');
            cb.textContent = '🗑 대화 지우기';
            box.appendChild(cb);
          }
        },
        function(err) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          Chat.setSending(false);
          if (typing && typing.parentNode) typing.remove();

          Chat.bubble('연결 오류: ' + Fmt.esc((err && err.message) || '알 수 없는 오류'), 'ai');
        }
      );
    });
  }
};


/* ============================================================
 *  ChatResize — AI 패널 너비 조절 (2026-10-24)
 *
 *  패널(#panel)은 화면 오른쪽에 붙어 있다. 왼쪽 가장자리 손잡이(#chatResize)를 끌면
 *  끄는 만큼 실시간으로 넓어지거나 좁아진다. 키보드로는 손잡이에 초점을 두고
 *  ← (넓게) → (좁게), Shift 와 함께 누르면 크게, Home 최소 · End 최대.
 *  손잡이를 두 번 누르거나 머리의 「기본 크기」를 누르면 420px 로 돌아간다.
 *
 *  ★ 너비는 --chat-w 한 값으로만 바꾼다. 실제 적용은 CSS 의 데스크톱 미디어 조건 안에서만
 *    일어나므로, 휴대폰·태블릿(터치)에서는 저장된 값이 있어도 예전 레이아웃 그대로다.
 *  ★ 화면 밖으로 나가지 않게 언제나 [MIN, 화면의 90%] 로 묶는다. 창을 줄이면 다시 묶되
 *    저장값은 그대로 둔다 — 창을 다시 넓히면 사용자가 고른 너비로 돌아온다.
 *  ★ 저장은 이 브라우저의 localStorage 뿐이다(Store — 막혀 있으면 조용히 기본값).
 * ========================================================== */
var ChatResize = {
  KEY: 'seosa_chat_width',
  DEFAULT: 420,
  MIN: 360,
  STEP: 24,
  BIG: 120,
  saved: 0,        // 사용자가 마지막으로 고른 너비 (없으면 0)
  current: 420,
  _mq: null,

  enabled: function() {
    try {
      if (!ChatResize._mq) ChatResize._mq = window.matchMedia('(min-width:768px) and (hover:hover) and (pointer:fine)');
      return ChatResize._mq.matches;
    } catch (e) { return false; }
  },

  max: function() {
    var w = window.innerWidth || document.documentElement.clientWidth || 1024;
    return Math.max(ChatResize.MIN, Math.floor(Math.min(w * 0.9, w - 16)));
  },

  clamp: function(px) {
    var n = Math.round(Number(px) || 0);
    if (!n) n = ChatResize.DEFAULT;
    return Math.min(ChatResize.max(), Math.max(ChatResize.MIN, n));
  },

  /** 너비를 적용한다. save=true 면 사용자가 고른 값으로 저장한다. */
  apply: function(px, save) {
    var panel = $('panel'), handle = $('chatResize');
    if (!panel) return;
    var w = ChatResize.clamp(px);
    ChatResize.current = w;
    panel.style.setProperty('--chat-w', w + 'px');
    panel.classList.toggle('is-resized', w !== ChatResize.clamp(ChatResize.DEFAULT));
    if (handle) {
      handle.setAttribute('aria-valuemin', String(ChatResize.MIN));
      handle.setAttribute('aria-valuemax', String(ChatResize.max()));
      handle.setAttribute('aria-valuenow', String(w));
      handle.setAttribute('aria-valuetext', '채팅창 너비 ' + w + '픽셀');
    }
    if (save) {
      ChatResize.saved = w === ChatResize.DEFAULT ? 0 : w;
      if (ChatResize.saved) Store.set(ChatResize.KEY, ChatResize.saved);
      else Store.del(ChatResize.KEY);
    }
  },

  reset: function() {
    ChatResize.apply(ChatResize.DEFAULT, true);
    var handle = $('chatResize');
    if (handle && document.activeElement === handle) { try { handle.focus(); } catch (e) {} }
  },

  init: function() {
    var handle = $('chatResize');
    if (!handle) return;
    var stored = Number(Store.get(ChatResize.KEY, 0)) || 0;
    ChatResize.saved = stored >= ChatResize.MIN ? stored : 0;
    ChatResize.apply(ChatResize.saved || ChatResize.DEFAULT, false);

    handle.addEventListener('pointerdown', function(e) {
      if (!ChatResize.enabled() || (e.button !== undefined && e.button !== 0)) return;
      var panel = $('panel');
      if (!panel) return;
      e.preventDefault();
      var startX = e.clientX;
      var startW = panel.getBoundingClientRect().width;
      var next = startW, raf = 0;
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      document.body.classList.add('chat-resizing');
      handle.classList.add('is-active');
      var move = function(ev) {
        // 손잡이가 왼쪽 가장자리라 왼쪽으로 끌수록 넓어진다.
        next = startW + (startX - ev.clientX);
        if (!raf) raf = requestAnimationFrame(function() { raf = 0; ChatResize.apply(next, false); });
      };
      var up = function() {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
        document.body.classList.remove('chat-resizing');
        handle.classList.remove('is-active');
        ChatResize.apply(next, true);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });

    handle.addEventListener('dblclick', function() { ChatResize.reset(); });

    handle.addEventListener('keydown', function(e) {
      if (!ChatResize.enabled()) return;
      var step = e.shiftKey ? ChatResize.BIG : ChatResize.STEP;
      var w = ChatResize.current;
      if (e.key === 'ArrowLeft') w += step;
      else if (e.key === 'ArrowRight') w -= step;
      else if (e.key === 'Home') w = ChatResize.MIN;
      else if (e.key === 'End') w = ChatResize.max();
      else if (e.key === 'Enter') { e.preventDefault(); ChatResize.reset(); return; }
      else return;
      e.preventDefault();
      ChatResize.apply(w, true);
    });

    // 창 크기가 바뀌면 화면 안으로 다시 묶는다 — 저장값은 바꾸지 않는다.
    var t = null;
    window.addEventListener('resize', function() {
      clearTimeout(t);
      t = setTimeout(function() { ChatResize.apply(ChatResize.saved || ChatResize.DEFAULT, false); }, 80);
    });
  }
};


/* ============================================================
 *  [21] Modal — 가격 추이
 * ========================================================== */
var Modal = {

  open: function(p) {
    if (!p || !p.title) return;

    Track.ev('product_view');
    try { Recent.addViewed(p); } catch(e) {}

    setText('modalProd', p.title + '  ·  ' + (p.mall || ''));
    var ov = $('overlay');
    if (ov) ov.classList.add('open');
    Focus.enter('overlay');   // 키보드 포커스를 모달 안으로 (Focus 주석 참고)

    // 기본 활성 탭과 실제로 그리는 구간은 반드시 같아야 한다 (예전엔 30일 탭 + 15일 그래프였다).
    var DEFAULT_DAYS = 30;
    $$('#rangeTabs button').forEach(function(b) {
      b.classList.toggle('act', Fmt.int(b.dataset.days) === DEFAULT_DAYS);
    });

    AppState.modalHist = [];
    AppState.modalDeal = null;
    AppState.modalPrice = Fmt.int(p.lprice);
    // 모달이 열려 있으면 AI는 다른 무엇보다 이 상품 이야기를 하고 있어야 한다.
    AppState.modalItem = p;

    /*
     * 구매 경로. 링크를 아는 상품일 때만 보여 준다 —
     * 누를 수 없는 버튼을 띄워 놓고 "링크가 없다"고 말하는 것보다,
     * 처음부터 없는 편이 정직하다 (카드의 .buy.is-off 와 같은 판단).
     */
    var buyBtn = $('modalBuy');
    var buyInfo = Card.purchaseInfo(p);
    if (buyBtn) {
      buyBtn.hidden = !buyInfo || !Fmt.buyUrl(buyInfo.link, buyInfo);
      buyBtn.textContent = p.isCanonicalGroup === true
        ? (p.canonicalLowestMerchant || '최저가 판매처') + '에서 구매' : '구매하러 가기';
    }

    // 신뢰도 근거는 이력 조회를 기다릴 필요가 없다 (서버가 이미 계산해 보냈다).
    Modal.renderTrust(p.trust);

    setHTML('verdict', '<span class="vi">⏳</span><div class="vt"><b>불러오는 중…</b></div>');
    var v = $('verdict');
    if (v) v.className = 'verdict';
    setHTML('stats', '');
    var ts = $('trendSummary');
    if (ts) ts.classList.remove('show');

    // productId가 있으면 상품 단위로 조회한다. 상품명으로만 조회하면
    // 같은 이름의 다른 몰/다른 상품 가격이 한 그래프에 섞인다.
    Api.call('getPriceHistory', [{ title: p.title, productId: p.productId || '', mall: p.mall || '', vendorItemId: p.vendorItemId || '', deal: 1 }],
      function(resp) {
        /*
         * 응답이 두 가지다.
         *   배열              — deal=1 이 없을 때, 또는 배포 직후 옛 서버
         *   {points, deal}    — 서버가 구매 시점 판정을 함께 준 것
         * 둘 다 받아야 배포 중간에도 모달이 비지 않는다.
         */
        var hist, deal = null;
        if (resp && !Array.isArray(resp) && Array.isArray(resp.points)) {
          hist = resp.points;
          deal = resp.deal || null;
        } else {
          hist = resp || [];
        }
        AppState.modalHist = hist;
        AppState.modalDeal = deal;
        AppState.modalPrice = AppState.modalHist.length
          ? AppState.modalHist[AppState.modalHist.length - 1].price
          : Fmt.int(p.lprice);

        // 이미 받아온 이력이니 AI 컨텍스트도 이걸 그대로 쓴다.
        // 상품 단위 키가 있을 때만 캐시한다. 상품명으로 넣어봐야 HistCache.get 이
        // 상품명으로는 찾지 않으므로 읽히지 않고, 읽힌다면 그게 오염 경로다.
        var hk = histKey(p);
        if (hk) HistCache.put(hk, AppState.modalHist);

        Modal.renderVerdict(AppState.modalPrice);
        // 기록이 덮는 기간에 맞춰 탭을 정리하고, 실제로 볼 수 있는 구간을 그린다.
        // (5일치 기록을 "30일" 탭으로 보여주면 30일 추이인 것처럼 읽힌다)
        Modal.drawRange(Modal.syncRangeTabs());
      },
      function() {
        setHTML('verdict', '<span class="vi">⚠️</span><div class="vt"><b>가격 데이터를 불러오지 못했어요</b></div>');
      }
    );
  },

  close: function() {
    var ov = $('overlay');
    if (ov) ov.classList.remove('open');
    AppState.modalItem = null;
    Focus.leave();
  },

  /** 가격 통계 계산 (여러 곳에서 재사용) */
  stats: function(prices) {
    var min = Math.min.apply(null, prices);
    var max = Math.max.apply(null, prices);
    var avg = Math.round(prices.reduce(function(a, b) { return a + b; }, 0) / prices.length);
    return { min: min, max: max, avg: avg, range: max - min };
  },

  /*
   * 가격 신뢰도 근거.
   *
   * 서버가 계산한 reasons 를 그대로 나열한다. 프론트에서 문장을 만들어내지
   * 않는다 — 모든 줄이 실제로 관측된 사실이어야 하기 때문이다.
   * trust 가 없으면 패널 자체를 그리지 않는다 (기본값을 지어내지 않는다).
   */
  renderTrust: function(t) {
    var box = $('trustPanel');
    if (!box) return;
    if (!t || !t.level) { box.innerHTML = ''; return; }

    var KIND = { good: 'g', warn: 'w', bad: 'b' };
    var MARK = { good: '✓', warn: '!', bad: '×' };

    var items = (t.reasons || []).map(function(r) {
      var k = KIND[r.kind] || 'w';
      return '<li class="' + k + '"><span class="ti">' + (MARK[r.kind] || '·') + '</span>'
        + '<span>' + Fmt.esc(r.text) + '</span></li>';
    }).join('');

    box.innerHTML = '<div class="trust-panel">'
      + '<div class="tp-head trust t-' + Fmt.esc(t.level) + '">'
      +   '<span class="trust-dot"></span>'
      +   '<span class="trust-label">가격 신뢰도 · ' + Fmt.esc(t.label || '') + '</span>'
      + '</div>'
      + (items ? '<ul>' + items + '</ul>' : '')
      + '</div>';
  },

  /** 가격 기록이 실제로 덮는 기간(일). 점이 1개 이하면 0. */
  spanDays: function() {
    var h = AppState.modalHist;
    if (!h || h.length < 2) return 0;
    var a = Date.parse(h[0].date), b = Date.parse(h[h.length - 1].date);
    if (!a || !b) return 0;
    return Math.max(0, Math.round((b - a) / 86400000));
  },

  /*
   * 기록이 덮지 못하는 구간 탭은 비활성화한다.
   *
   * 5일치 기록으로 "90일" 탭을 누르면 같은 5개 점이 90일 그래프인 것처럼
   * 보인다. 실제로 있는 기간만 고를 수 있게 하고, 없으면 왜 없는지 알린다.
   */
  syncRangeTabs: function() {
    var span = Modal.spanDays();
    var tabs = $$('#rangeTabs button');
    var firstEnabled = null;

    tabs.forEach(function(b) {
      var d = Fmt.int(b.dataset.days);
      // '전체'(9999)는 항상 열어둔다 — 기록이 얼마든 그게 전체다.
      var ok = d >= 9999 || span >= d;
      b.disabled = !ok;
      b.style.opacity = ok ? '' : '.35';
      b.style.cursor = ok ? '' : 'not-allowed';
      b.title = ok ? '' : '가격 기록이 ' + span + '일치라 이 구간은 아직 볼 수 없어요';
      if (ok && !firstEnabled) firstEnabled = b;
    });

    // 활성 탭이 비활성화됐으면 실제로 볼 수 있는 가장 짧은 구간으로 옮긴다.
    var act = document.querySelector('#rangeTabs button.act');
    if ((!act || act.disabled) && firstEnabled) {
      tabs.forEach(function(b) { b.classList.remove('act'); });
      firstEnabled.classList.add('act');
      return Fmt.int(firstEnabled.dataset.days);
    }
    return act ? Fmt.int(act.dataset.days) : 9999;
  },

  /*
   * 서버 판정(Deal Engine)을 화면 문구로 옮긴다.
   *
   * ── 왜 서버가 정하는가 ──────────────────────────────────────────
   * 이 모달은 원래 자기가 직접 판정을 만들었다(아래 renderVerdictLocal).
   * 그런데 서버에는 _pricestat.assess() 와 _deal.js 가 있고 AI 답변은
   * 그쪽을 쓴다. 같은 상품을 두고 모달은 "역대 최저가 수준 · 지금이 기회",
   * AI 는 "평범한 가격" 이라고 말하는 일이 실제로 가능했다. 사용자에게는
   * 둘 다 SEOSA 가 한 말이다.
   *
   * ★ 여기서는 계산하지 않는다. 서버가 만든 문장을 그대로 보여준다.
   *   숫자를 다시 만들거나 말을 바꾸면 그 순간 두 판정이 또 갈린다.
   */
  DEAL_STYLE: {
    BUY:      { cls: 'buy-v', icon: '✦', head: '지금 구매' },
    GOOD_BUY: { cls: 'buy-v', icon: '↘', head: '지금 사도 괜찮아요' },
    NORMAL:   { cls: '',      icon: '⚖️', head: '평범한 가격이에요' },
    WATCH:    { cls: '',      icon: '👀', head: '지켜볼 만해요' },
    WAIT:     { cls: 'wait',  icon: '⏳', head: '조금 기다려보세요' },
    DONT_BUY: { cls: 'wait',  icon: '↗', head: '지금은 비싼 편이에요' },
    UNKNOWN:  { cls: '',      icon: '❓', head: '아직 판단하기 어려워요' }
  },

  renderVerdict: function(cur) {
    var v = $('verdict');
    if (!v) return;

    cur = Fmt.int(cur);

    if (AppState.modalHist.length < 2) {
      v.className = 'verdict';
      v.innerHTML = '<span class="vi">🗓</span><div class="vt"><b>가격 추이를 수집하고 있어요</b>'
        + '<span>가격이 확인될 때마다 기록되며, 데이터가 쌓이면 그래프가 표시됩니다.</span></div>';
      setHTML('stats', '');
      return;
    }

    var d = AppState.modalDeal;
    if (d && d.verdict) {
      var s = Modal.DEAL_STYLE[d.verdict] || Modal.DEAL_STYLE.UNKNOWN;
      v.className = 'verdict' + (s.cls ? ' ' + s.cls : '');

      // 근거 한 줄 + 주의 한 줄. 서버가 만든 문장을 그대로 쓴다.
      var lines = [];
      if (d.reasons && d.reasons.length) lines.push(d.reasons[0]);
      if (d.cautions && d.cautions.length) lines.push(d.cautions[0]);
      if (d.anomalies && d.anomalies.length) lines.push(d.anomalies[0]);
      if (!lines.length) lines.push(d.label || '');

      v.innerHTML = '<span class="vi">' + s.icon + '</span>'
        + '<div class="vt"><b>' + Fmt.esc(s.head) + '</b>'
        + '<span>' + Fmt.esc(lines.join(' · ')) + '</span></div>';

      Modal.renderStats();
      return;
    }

    // 서버 판정을 못 받았을 때만 예전 계산으로 그린다 (배포 중간·조회 실패).
    Modal.renderVerdictLocal(cur);
  },

  /** 최저/평균/최고. 판정과 달리 단순 집계라 화면에서 계산해도 어긋날 일이 없다. */
  renderStats: function() {
    var st = Modal.stats(AppState.modalHist.map(function(h) { return h.price; }));
    setHTML('stats',
      '<div class="stat lo"><span>최저</span><b>' + Fmt.won(st.min) + '</b></div>'
      + '<div class="stat"><span>평균</span><b>' + Fmt.won(st.avg) + '</b></div>'
      + '<div class="stat hi"><span>최고</span><b>' + Fmt.won(st.max) + '</b></div>');
  },

  /** 서버 판정을 못 받았을 때의 폴백. 예전 동작 그대로 둔다. */
  renderVerdictLocal: function(cur) {
    var v = $('verdict');
    if (!v) return;

    var st = Modal.stats(AppState.modalHist.map(function(h) { return h.price; }));
    var spread = st.min > 0 ? (st.range / st.min) : 0;
    var pos = st.range > 0 ? (cur - st.min) / st.range : 0;

    var diffPct = st.avg > 0 ? Math.round(Math.abs(cur - st.avg) / st.avg * 1000) / 10 : 0;
    var diffWon = Math.abs(cur - st.avg);

    if (spread < CONST.VERDICT.STABLE_SPREAD) {
      v.className = 'verdict';
      v.innerHTML = '<span class="vi">⚖️</span><div class="vt"><b>가격이 안정적이에요</b>'
        + '<span>평균 ' + Fmt.won(st.avg) + '원 · 변동 ' + (st.range > 0 ? Fmt.won(st.range) + '원 이내' : '없음') + '</span></div>';

    } else if (cur > 0 && pos <= CONST.VERDICT.LOW) {
      v.className = 'verdict buy-v';
      v.innerHTML = '<span class="vi">✦</span><div class="vt"><b>역대 최저가 수준 · 지금이 기회</b>'
        + '<span>평균보다 ' + diffPct + '% (' + Fmt.won(diffWon) + '원) 저렴해요.</span></div>';

    } else if (cur > 0 && pos >= CONST.VERDICT.HIGH) {
      v.className = 'verdict wait';
      v.innerHTML = '<span class="vi">⏳</span><div class="vt"><b>지금은 비싼 편 · 조금 기다려보세요</b>'
        + '<span>평균보다 ' + diffPct + '% (' + Fmt.won(diffWon) + '원) 비싸요. 최저 ' + Fmt.won(st.min) + '원까지 내려간 적 있어요.</span></div>';

    } else if (cur > 0 && cur <= st.avg) {
      v.className = 'verdict buy-v';
      v.innerHTML = '<span class="vi">↘</span><div class="vt"><b>평균보다 저렴 · 사기 좋은 시점</b>'
        + '<span>평균보다 ' + diffPct + '% (' + Fmt.won(diffWon) + '원) 저렴해요.</span></div>';

    } else {
      v.className = 'verdict wait';
      v.innerHTML = '<span class="vi">↗</span><div class="vt"><b>평균보다 다소 높아요</b>'
        + '<span>평균보다 ' + diffPct + '% (' + Fmt.won(diffWon) + '원) 비싸요. 최저 ' + Fmt.won(st.min) + '원까지 내려간 적 있어요.</span></div>';
    }

    setHTML('stats',
      '<div class="stat lo"><span>최저</span><b>' + Fmt.won(st.min) + '</b></div>'
      + '<div class="stat"><span>평균</span><b>' + Fmt.won(st.avg) + '</b></div>'
      + '<div class="stat hi"><span>최고</span><b>' + Fmt.won(st.max) + '</b></div>');
  },

  drawRange: function(days, btn) {
    if (btn) {
      $$('#rangeTabs button').forEach(function(b) { b.classList.remove('act'); });
      btn.classList.add('act');
    }

    var ctx = $('chart');
    if (!ctx) return;

    if (AppState.chart) {
      try { AppState.chart.destroy(); } catch(e) {}
      AppState.chart = null;
    }

    var hist = AppState.modalHist;
    var summary = $('trendSummary');

    var TC = Theme.chartColors();

    if (!hist || !hist.length) {
      var c = ctx.getContext('2d');
      c.clearRect(0, 0, ctx.width, ctx.height);
      // 캔버스는 CSS 변수를 못 읽으므로 글꼴을 직접 적는다.
      // Noto Sans KR 웹폰트를 뺐으므로(2026-11-29) 본문과 같은 폰트 순서로 맞춘다.
      c.font = "14px Pretendard, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif";
      c.fillStyle = TC.tick;
      c.textAlign = 'center';
      c.fillText('가격 추이는 데이터가 쌓이면 표시됩니다.', ctx.width / 2, 130);
      if (summary) summary.classList.remove('show');
      return;
    }

    var data = days >= 9999 ? hist.slice() : hist.slice(-days);
    var prices = data.map(function(d) { return d.price; });
    var st = Modal.stats(prices);

    var g = ctx.getContext('2d').createLinearGradient(0, 0, 0, 280);
    g.addColorStop(0, TC.fillTop);
    g.addColorStop(1, TC.fillBottom);

    try {
      AppState.chart = new Chart(ctx, {
        type: 'line',
        data: {
          labels: data.map(function(d) { return d.date; }),
          datasets: [
            { label: '가격', data: prices, borderColor: TC.line, backgroundColor: g,
              borderWidth: 2.5, fill: true, tension: .35,
              pointRadius: data.map(function(d, i) { return i === data.length - 1 ? 6 : 0; }),
              pointHoverRadius: 7, pointBackgroundColor: TC.point,
              pointBorderColor: data.map(function(d, i) { return i === data.length - 1 ? TC.last : TC.line; }),
              pointBorderWidth: 2.5, order: 1 },
            { label: '최저가', data: new Array(data.length).fill(st.min), borderColor: 'rgba(11,122,75,.55)',
              borderWidth: 1.2, borderDash: [6,4], pointRadius: 0, fill: false, tension: 0, order: 2 },
            { label: '평균가', data: new Array(data.length).fill(st.avg), borderColor: 'rgba(166,166,158,.55)',
              borderWidth: 1.2, borderDash: [3,3], pointRadius: 0, fill: false, tension: 0, order: 3 },
            { label: '최고가', data: new Array(data.length).fill(st.max), borderColor: 'rgba(201,54,43,.45)',
              borderWidth: 1.2, borderDash: [6,4], pointRadius: 0, fill: false, tension: 0, order: 4 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: TC.tooltipBg, padding: 12, displayColors: false,
              titleFont: { family: "'IBM Plex Mono',monospace", size: 11, weight: '500' },
              titleColor: 'rgba(255,255,255,.6)',
              bodyFont: { family: "'IBM Plex Mono',monospace", size: 13, weight: '600' },
              callbacks: {
                title: function(items) { return items.length ? items[0].label : ''; },
                label: function(c) { return c.datasetIndex !== 0 ? '' : Fmt.won(c.parsed.y) + ' 원'; },
                afterBody: function(items) {
                  if (!items.length || items[0].datasetIndex !== 0) return [];
                  var y = items[0].parsed.y, lines = [];
                  if (y === st.min) lines.push('🏆 이 기간 중 최저가');
                  else lines.push('최저가 대비 +' + Fmt.won(y - st.min) + '원');
                  if (y === st.max) lines.push('⚠️ 이 기간 중 최고가');
                  return lines;
                }
              }
            }
          },
          scales: {
            x: { grid: { display: false },
                 ticks: { font: { family: "'IBM Plex Mono',monospace", size: 10 }, color: TC.tick, maxTicksLimit: 8 } },
            y: { grid: { color: TC.grid }, border: { display: false },
                 ticks: { font: { family: "'IBM Plex Mono',monospace", size: 10 }, color: TC.tick,
                          callback: function(v) { return Fmt.won(v); } } }
          }
        }
      });
    } catch(e) { console.log('chart error', e); }

    Modal.renderTrend(data, st);
  },

  renderTrend: function(data, st) {
    var box = $('trendSummary');
    if (!box || !data || data.length < 2) { if (box) box.classList.remove('show'); return; }

    var prices = data.map(function(d) { return d.price; });
    var first = prices[0], last = prices[prices.length - 1];
    var pct = first > 0 ? Math.round(((last - first) / first) * 1000) / 10 : 0;

    var trendLabel, trendClass;
    if (Math.abs(pct) < 1)  { trendLabel = '거의 변동 없음'; trendClass = 'ts-flat'; }
    else if (pct < 0)       { trendLabel = Math.abs(pct).toFixed(1) + '% 하락 ↓'; trendClass = 'ts-down'; }
    else                    { trendLabel = pct.toFixed(1) + '% 상승 ↑'; trendClass = 'ts-up'; }

    // 최근 7일 추세 (단순 등락 vs 방향성)
    var recent = prices.slice(-7), recentLabel = '';
    if (recent.length >= 2) {
      var rMin = Math.min.apply(null, recent), rMax = Math.max.apply(null, recent);
      var vol = rMin > 0 ? ((rMax - rMin) / rMin) * 100 : 0;
      // 연속 하락/상승 감지
      var allDown = recent.every(function(v, i) { return i === 0 || v <= recent[i-1]; });
      var allUp   = recent.every(function(v, i) { return i === 0 || v >= recent[i-1]; });
      if (allDown && recent[recent.length-1] < recent[0])      recentLabel = '📉 최근 ' + recent.length + '일 연속 하락 중';
      else if (allUp && recent[recent.length-1] > recent[0])   recentLabel = '📈 최근 ' + recent.length + '일 연속 상승 중';
      else if (vol < 2)  recentLabel = '최근 7일 안정세';
      else if (vol < 8)  recentLabel = '최근 7일 소폭 변동';
      else               recentLabel = '최근 7일 큰 변동';
    }

    /*
     * 현재가 위치.
     *
     * 위의 "N일간 X% 하락"·"최근 7일…" 은 지금 그려진 구간을 그대로 서술하는
     * 말이라 화면에서 계산해도 어긋날 일이 없다. 그런데 이 줄은 다르다 —
     * "역대 최저 수준" 은 판정이고, 서버 Deal Engine 도 같은 것을 판정한다.
     * 둘이 각자 계산하면 같은 상품을 두고 다른 말을 하게 된다.
     *
     * 그래서 판정만 서버 값을 쓴다. 서버 판정이 없을 때만 예전 계산으로 돌아간다.
     */
    var posLabel = '';
    var cur = AppState.modalPrice;
    var d = AppState.modalDeal;

    if (d && d.verdict && d.verdict !== 'UNKNOWN') {
      var ds = Modal.DEAL_STYLE[d.verdict] || Modal.DEAL_STYLE.UNKNOWN;
      posLabel = ds.icon + ' ' + (d.label || ds.head);
    } else if (d && d.verdict === 'UNKNOWN') {
      posLabel = '❓ 가격 데이터가 충분하지 않아 추세를 정확하게 판단하기 어렵습니다';
    } else if (cur > 0) {
      var spread = st.min > 0 ? (st.range / st.min) : 0;
      var pos = st.range > 0 ? (cur - st.min) / st.range : 0;

      if (spread < CONST.VERDICT.STABLE_SPREAD) posLabel = '⚖️ 가격이 안정적';
      else if (pos <= CONST.VERDICT.LOW)  posLabel = '✦ 현재가가 역대 최저 수준';
      else if (pos >= CONST.VERDICT.HIGH) posLabel = '↗ 현재가는 높은 편';
      else if (cur <= st.avg)             posLabel = '↘ 현재가는 평균 이하';
      else                                posLabel = '↗ 현재가는 평균 이상';
    }

    box.innerHTML = '<div class="ts-head">PRICE TREND</div>'
      + '<div class="ts-line">'
      + '<span>📊 <span class="num">' + data.length + '</span>일간 <b class="' + trendClass + '">' + trendLabel + '</b></span>'
      + (recentLabel ? '<span class="ts-dot"></span><span>' + recentLabel + '</span>' : '')
      + (posLabel ? '<span class="ts-dot"></span><span><b>' + posLabel + '</b></span>' : '')
      + '</div>';

    box.classList.add('show');
  }
};


/* ============================================================
 *  [21-1] Compare — 몰별 가격 비교 테이블
 * ========================================================== */
var Compare = {

  // 키워드 → 검색 결과. 모달을 열 때마다 외부 API를 다시 때리지 않도록 세션 동안 재사용한다.
  cache: {},

  open: function(info) {
    if (!info || !info.title) return;

    setText('cmpProd', info.title);
    var ov = $('cmpOverlay');
    if (ov) ov.classList.add('open');
    Focus.enter('cmpOverlay');

    show('cmpSummary', false);
    setHTML('cmpBody', '<div class="cmp-empty">비교 중…</div>');

    // 상품명에서 핵심 키워드 뽑아 재검색 → 몰별 결과 수집
    var kw = Compare.keywordOf(info.title);
    if (!kw) {
      setHTML('cmpBody', '<div class="cmp-empty">비교할 상품을 찾지 못했어요.</div>');
      return;
    }

    if (Compare.cache[kw]) { Compare.render(info, Compare.cache[kw]); return; }

    Api.call('searchAndSave', [kw],
      function(items) {
        Compare.cache[kw] = items || [];
        Compare.render(info, Compare.cache[kw]);
      },
      function() { setHTML('cmpBody', '<div class="cmp-empty">비교 정보를 불러오지 못했어요.</div>'); }
    );
  },

  close: function() { var ov = $('cmpOverlay'); if (ov) ov.classList.remove('open'); Focus.leave(); },

  /** 상품명 → 검색 키워드 (앞 3단어, 특수문자 제거) */
  keywordOf: function(title) {
    return String(title || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[^0-9a-zA-Z가-힣\s]/g, ' ')
      .split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
    },

  /** 상품명 토큰 정규화 (짧은 접속사/조사 제외) */
  tokensOf: function(title) {
    return String(title || '').toLowerCase()
      .replace(/[^0-9a-z가-힣\s]/g, ' ')
      .split(/\s+/).filter(function(t) { return t.length >= 2; });
  },

  /*
   * 색상·연결방식·포장 문구처럼 전혀 다른 상품에도 똑같이 붙는 말.
   * 이런 토큰을 "겹쳤다"고 세는 바람에 갤럭시 워치8 비교에
   * 샤오미 레드미 워치가 "실버 + 블루투스" 두 개만으로 최저가로 올라왔다.
   */
  GENERIC: (
    '블랙 화이트 실버 골드 그레이 블루 레드 핑크 그린 퍼플 베이지 네이비 아이보리 ' +
    '브라운 옐로우 민트 라벤더 카키 검은색 흰색 은색 무광 유광 ' +
    '블루투스 와이파이 wifi gps nfc usb 유선 무선 충전 방수 ' +
    '정품 새상품 미개봉 단품 세트 본체 전용 국내 정식 무료배송 무배 사은품 증정 ' +
    '색상 선택 옵션 당일발송 패키지 공식 스토어 해외직구 관부가세 벌크 리퍼 사은'
  ).split(' ').reduce(function(m, k) { m[k] = true; return m; }, {}),

  /*
   * 치수·용량 토큰(40mm, 887ml, 1세트 …)은 상품을 구분해주지 못한다.
   * 다만 단위 없는 순수 숫자는 빼지 않는다. "912 니치향수", "포러너 265"처럼
   * 숫자 자체가 브랜드·모델명인 경우가 많아서, 빼버리면 핵심 단서를 잃는다.
   */
  isGeneric: function(t) {
    return !!Compare.GENERIC[t] ||
      /^\d+(\.\d+)?(mm|cm|g|kg|ml|gb|tb|인치|호|매|개|팩|세트|시간|년|일)$/.test(t);
  },

  /**
   * 상품을 실제로 구분 짓는 토큰만 남긴다 (브랜드 · 모델명 등).
   * 다른 토큰에 포함되는 토큰은 버린다 — "향수"를 남겨두면 "니치향수" 한 군데를
   * 두 번 센 것으로 계산돼서 브랜드가 달라도 점수를 채워버린다.
   */
  keyTokensOf: function(title) {
    var toks = Compare.tokensOf(title).filter(function(t) { return !Compare.isGeneric(t); });
    return toks.filter(function(t) {
      return !toks.some(function(o) { return o !== t && o.indexOf(t) > -1; });
    });
  },

  /**
   * 공백을 지운 제목에 substring으로 맞춘다.
   * 한국어 상품명은 띄어쓰기가 제각각이라("갤럭시 워치8" vs "갤럭시워치8")
   * 토큰을 그대로 비교하면 같은 상품인데도 안 맞는다.
   */
  matchScore: function(keyTokens, title) {
    var flat = String(title || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
    var n = 0;
    keyTokens.forEach(function(t) { if (flat.indexOf(t) > -1) n++; });
    return n;
  },

  /*
   * 제목에서 모델번호처럼 보이는 토큰을 뽑는다.
   *
   * ── 왜 이것이 필요한가 (2026-08-30 3차) ──────────────────────
   * 동일 상품 매칭의 정답은 GTIN/MPN 인데, 감사 결과 **쿠팡 검색 API도
   * ADPICK 도 그 값을 주지 않는다**(쿠팡: productId/Name/Price/Url/Image/
   * discountPrice/isRocket/isFreeShipping, ADPICK: title/price/link/photo/
   * cp_code/cp_name). DB 컬럼을 추가해도 채울 소스가 없다.
   *
   * 그래서 우리가 가진 유일한 모델 단서는 **제목에 섞여 있는 코드**다.
   *   "…반지갑 선물상자 MARLMS162"        → marlms162
   *   "…NESSD013-682 [NESSD013682Z]"      → nessd013682z
   *   "갤럭시 S25 SM-S938N"               → sms938n
   * 영문과 숫자가 섞인 4자 이상 토큰만 고른다. 순수 숫자(265, 128)는
   * 용량·사이즈일 때가 많아 제외한다 — 모델로 오인하면 오히려 위험하다.
   */
  MODEL_RE: /^(?=.*[a-z])(?=.*\d)[a-z0-9]{4,}$/,

  modelCodesOf: function(title) {
    return Compare.tokensOf(title).filter(function(t) { return Compare.MODEL_RE.test(t); });
  },

  /*
   * 부속품 명사 (2026-08-30 3차 보강).
   *
   * ── 왜 필요한가 ──────────────────────────────────────────────
   * 토큰 비율만 보면 **부속품이 본품보다 더 잘 맞는다.** 부속품 제목은
   * 본품 이름을 통째로 포함하고 명사 하나만 더 붙기 때문이다. 실측:
   *
   *   원본 "무선 이어폰"            → 핵심 토큰 [이어폰]
   *   후보 "무선 이어폰 케이스 …"   → 이어폰 일치 = 1/1 = 100% → strong
   *
   * 즉 "이어폰" 을 찾는 사람에게 **이어폰 케이스가 최저가로 뜬다.**
   * 가격이 훨씬 싸므로 항상 1위를 차지한다. 가격비교 서비스에서 가장
   * 위험한 오류다.
   *
   * 그래서 부속품 명사를 따로 본다. 한쪽에만 있으면 다른 상품이다.
   *   본품 ↔ 부속품   다름
   *   부속품 ↔ 본품   다름 (반대 방향도 같다)
   *   부속품 ↔ 부속품 같은 종류면 계속 비교 (케이스끼리는 비교해도 된다)
   *
   * ★ 목록은 "본품에 덧붙는 것"만 담는다. '가방'·'지갑'처럼 그 자체가
   *   상품인 낱말은 넣지 않는다 — 넣으면 반지갑 검색이 통째로 막힌다.
   */
  ACCESSORY: (
    '케이스 커버 파우치 필름 보호필름 강화유리 액정보호 스트랩 거치대 홀더 브라켓 ' +
    '충전기 충전케이블 케이블 어댑터 젠더 크래들 도크 그립톡 스킨 데칼 ' +
    '리필 카트리지 받침대 스탠드 마운트 삼각대 클리너 정리함 수납함 범퍼 슬리브 보호대'
  ).split(' ').reduce(function(m, k) { m[k] = true; return m; }, {}),

  /** 제목에 들어 있는 부속품 명사들. 없으면 빈 배열. */
  accessoriesOf: function(title) {
    var flat = String(title || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
    return Object.keys(Compare.ACCESSORY).filter(function(a) { return flat.indexOf(a) > -1; });
  },

  /*
   * 규격 토큰 (용량·수량·크기).
   *
   * keyTokensOf 는 isGeneric 으로 이런 토큰을 **버린다**. 상품을 구분해
   * 주지 못한다는 이유였는데, 실은 정반대인 경우가 있다:
   *
   *   "코카콜라 제로 190ml 30캔"  vs  "코카콜라 제로 1.5L 6개"
   *
   * 브랜드·제품명이 같으니 토큰 비율은 높은데, 실제로는 전혀 다른 상품이다.
   * 그래서 규격은 버리지 말고 **따로 모아 두고 비교한다.**
   *
   * ★ 한쪽에만 규격이 있으면 판단하지 않는다. 몰마다 표기를 생략하는 일이
   *   흔해서, 없다는 것을 "다르다"의 근거로 쓰면 같은 상품을 놓친다.
   *   양쪽 다 있는데 하나도 안 겹칠 때만 다른 상품으로 본다.
   */
  SPEC_RE: /^\d+(\.\d+)?(ml|l|g|kg|gb|tb|mm|cm|인치|개|캔|매|팩|입|구|병|장|세트|박스)$/,

  specsOf: function(title) {
    return Compare.tokensOf(title).filter(function(t) { return Compare.SPEC_RE.test(t); });
  },

  /*
   * 후보 하나가 원본과 같은 상품일 가능성을 등급으로 매긴다.
   *
   * ── 예전 규칙이 왜 실패했나 ─────────────────────────────────
   *   need = Math.min(2, keyTokens.length)
   * 즉 **핵심 토큰 2개만 맞으면 통과**였다. 실측:
   *
   *   원본  "모두샵 소가죽 남자 슬림 반지갑 선물상자 MARLMS162"
   *   통과  "OMT 소가죽 남자샌들 아쿠아 스포츠샌들"   ← 소가죽 + 남자 = 2개
   *   통과  "남자들천연 소가죽 크로스백 숄더백"       ← 소가죽 + 남자 = 2개
   *
   * 반지갑을 검색했는데 샌들과 크로스백이 "몰별 가격 비교"에 올라왔고,
   * 화면에는 "최대 절약 50,000원"이 찍혔다. 가격비교 서비스에서 이것은
   * 디자인 문제가 아니라 서비스를 못 믿게 만드는 문제다.
   *
   * ── 새 규칙 ─────────────────────────────────────────────────
   *   strong  모델코드가 일치하거나, 핵심 토큰의 70% 이상이 일치
   *   fair    핵심 토큰의 50% 이상이 일치
   *   weak    그 미만 → **비교에서 제외한다**
   *
   * 절대 기준도 함께 둔다(hit >= 2). 핵심 토큰이 2개뿐인 짧은 제목에서
   * 비율만 보면 1개만 맞아도 50%가 되기 때문이다.
   *
   * ★ 커버리지보다 정확도를 택한다. 보여줄 것이 줄어드는 쪽이,
   *   다른 상품을 같은 상품이라고 말하는 쪽보다 낫다.
   */
  matchOf: function(keyTokens, models, title, srcAcc, srcSpecs) {
    var flat = String(title || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
    var hit = 0;
    keyTokens.forEach(function(t) { if (flat.indexOf(t) > -1) hit++; });

    var modelHit = models.length > 0 && models.some(function(m) { return flat.indexOf(m) > -1; });
    var ratio = keyTokens.length ? hit / keyTokens.length : 0;

    /* ── 게이트 1. 부속품 ──
     * 한쪽에만 부속품 명사가 있으면 본품과 부속품이다. 토큰 비율이 아무리
     * 높아도 다른 상품이다 (accessoriesOf 주석의 실측 사례 참고). */
    var acc = Compare.accessoriesOf(title);
    var srcHas = (srcAcc || []).length > 0;
    var candHas = acc.length > 0;
    if (srcHas !== candHas) {
      return { hit: hit, ratio: ratio, modelHit: modelHit, level: 'weak', why: 'accessory' };
    }
    // 둘 다 부속품이면 같은 종류여야 한다 (케이스 ↔ 파우치는 다른 물건).
    if (srcHas && candHas && !acc.some(function(a) { return (srcAcc || []).indexOf(a) > -1; })) {
      return { hit: hit, ratio: ratio, modelHit: modelHit, level: 'weak', why: 'accessory-kind' };
    }

    /* ── 게이트 2. 규격 ──
     * 양쪽 다 용량·수량이 적혀 있는데 하나도 겹치지 않으면 다른 상품이다.
     * 한쪽만 있으면 표기 생략일 수 있으므로 판단하지 않는다. */
    var specs = Compare.specsOf(title);
    if ((srcSpecs || []).length && specs.length
        && !specs.some(function(s) { return srcSpecs.indexOf(s) > -1; })) {
      return { hit: hit, ratio: ratio, modelHit: modelHit, level: 'weak', why: 'spec' };
    }

    /* ── 게이트 3. 모델코드 충돌 ──
     * 양쪽 다 모델코드가 있는데 겹치지 않으면 다른 모델이다. */
    var candModels = Compare.modelCodesOf(title);
    if (models.length && candModels.length && !modelHit) {
      return { hit: hit, ratio: ratio, modelHit: false, level: 'weak', why: 'model' };
    }

    var level;
    if (modelHit || ratio >= 0.7) level = 'strong';
    else if (ratio >= 0.5)        level = 'fair';
    else                          level = 'weak';

    // 핵심 토큰이 2개도 안 맞으면 등급과 무관하게 신뢰할 수 없다.
    if (hit < 2 && keyTokens.length >= 2) level = 'weak';

    return { hit: hit, ratio: ratio, modelHit: modelHit, level: level, why: '' };
  },

  render: function(info, items) {
    if (!items.length) {
      setHTML('cmpBody', '<div class="cmp-empty">비교할 상품을 찾지 못했어요.</div>');
      return;
    }

    /*
     * 3단어 키워드로 재검색하면 전혀 다른 상품도 같이 걸린다.
     * matchOf 가 등급을 매기고, weak 는 여기서 버린다 (주석은 matchOf 참고).
     */
    var keyTokens = Compare.keyTokensOf(info.title);
    var models = Compare.modelCodesOf(info.title);
    var srcAcc = Compare.accessoriesOf(info.title);
    var srcSpecs = Compare.specsOf(info.title);

    /*
     * ★ strong 만 비교한다 (2026-08-30 3차 최종 판단).
     *
     * 처음에는 fair(핵심 토큰 50%+)도 경고 문구와 함께 보여줬다. 그런데
     * 10가지 실사례로 채점해 보니 **fair 로 통과한 것이 전부 다른 상품**이었다.
     *
     *   나이키 에어포스1 270  ↔  나이키 에어맥스90 270    fair (다른 모델)
     *   코카콜라 190ml 30캔   ↔  코카콜라 1.5L 6개        fair (다른 용량)
     *
     * "브랜드가 같고 절반쯤 겹친다"는 것은 같은 상품이라는 근거가 되지 못한다.
     * 지시대로 **비교 개수를 늘리는 것이 목표가 아니라 정확한 비교의 비율을
     * 높이는 것이 목표**이므로, fair 는 비교에서 뺀다.
     * 등급 자체는 남겨 둔다 — 왜 숨겼는지 로그로 볼 수 있어야 한다.
     */
    var scored = [];
    items.forEach(function(it) {
      if (!it || !it.title) return;
      var m = Compare.matchOf(keyTokens, models, it.title, srcAcc, srcSpecs);
      it._match = m;
      if (m.level !== 'strong') return;
      scored.push(it);
    });
    var filtered = scored;

    /*
     * 하나도 안 남으면 비교하지 않는다.
     *
     * ★ 이것이 옳은 결과다. 억지로 후보를 채우면 반지갑 옆에 샌들이 선다.
     *   왜 못 찾았는지도 함께 밝힌다 — 사용자가 "고장났나?"로 읽지 않게.
     */
    if (!filtered.length) {
      setHTML('cmpBody',
        '<div class="cmp-empty">다른 몰에서 <b>같은 상품</b>을 확인하지 못했어요.<br>'
        + '<span class="cmp-empty-sub">상품명이 충분히 일치하는 상품만 비교합니다. '
        + '다른 상품을 같은 상품처럼 나란히 놓지 않기 위해서예요.</span></div>');
      return;
    }

    // 몰별로 가장 싼 것만 남기기
    var best = {};
    filtered.forEach(function(it) {
      var p = Fmt.int(it.lprice);
      if (!it.title || p <= 0) return;
      var m = Fmt.mall(it);
      var key = m.cls;
      if (!best[key] || p < Fmt.int(best[key].lprice)) {
        best[key] = it;
        best[key]._meta = m;
      }
    });

    var rows = Object.keys(best).map(function(k) { return best[k]; });
    if (!rows.length) {
      setHTML('cmpBody', '<div class="cmp-empty">비교할 상품을 찾지 못했어요.</div>');
      return;
    }

    rows.sort(function(a, b) { return Fmt.int(a.lprice) - Fmt.int(b.lprice); });

    /*
     * ── 가격 이상치 (2026-08-30 3차, 실측으로 발견) ──────────────
     *
     * 매칭을 조인 뒤 실제 화면에서 이런 것이 나왔다.
     *
     *   원본  "LG전자 코드제로 R5 로봇청소기 R585WKA"
     *   알리  "[해외] LG 전자 코드제로 R5 R585WKA, Rowent…"    7,870원  ← 최저가
     *   쿠팡  "LG전자 코드제로 R5 로봇청소기"                 724,720원
     *   요약  "가격 차이 716,850원"
     *
     * 7,870원짜리 LG 로봇청소기는 존재하지 않는다. 부속품이거나 잘못
     * 수집된 값인데, 제목에 모델코드가 들어 있어서 매칭 게이트를 통과했다.
     * 매칭이 맞아도 **가격 자체가 틀릴 수 있다**는 뜻이다.
     *
     * 그래서 중앙값과 견줘 터무니없이 낮은 행은 최저가 계산에서 뺀다.
     * 지우지는 않는다 — 그 행이 존재한다는 사실은 사실이므로 표에는 남기고
     * "가격 확인 필요"로 표시한다. 사용자가 직접 눌러 확인할 수 있어야 한다.
     *
     * 기준은 api/_deal.js 의 OUTLIER_RATIO(3배)와 같은 성격이되, 여기서는
     * 서로 다른 판매처를 비교하므로 조금 더 보수적으로 둔다(중앙값의 35%).
     */
    var OUTLIER_FLOOR = 0.35;
    var sortedPrices = rows.map(function(r) { return Fmt.int(r.lprice); }).sort(function(a, b) { return a - b; });
    var mid = sortedPrices.length
      ? (sortedPrices.length % 2
          ? sortedPrices[(sortedPrices.length - 1) / 2]
          : Math.round((sortedPrices[sortedPrices.length / 2 - 1] + sortedPrices[sortedPrices.length / 2]) / 2))
      : 0;

    rows.forEach(function(r) {
      var p = Fmt.int(r.lprice);
      r._suspect = mid > 0 && p > 0 && p < mid * OUTLIER_FLOOR;
    });

    // 최저가·가격차이는 "믿을 만한 행"으로만 계산한다.
    var sane = rows.filter(function(r) { return !r._suspect; });
    if (!sane.length) sane = rows;   // 전부 의심스러우면 판단을 접고 원래대로 둔다

    var sanePrices = sane.map(function(r) { return Fmt.int(r.lprice); });
    var minPrice = Math.min.apply(null, sanePrices);
    var maxPrice = Math.max.apply(null, sanePrices);
    var gap = maxPrice - minPrice;
    var suspectCount = rows.length - sane.length;

    /*
     * 요약.
     *
     * ★ "최대 절약" 을 "가격 차이" 로 바꿨다 (2026-08-30 2차).
     *
     *   이 표는 같은 상품을 찾아낸 결과가 아니다. 상품명 앞 3단어로 다시
     *   검색해서 몰마다 가장 싼 것을 고른 것이다(keywordOf 참고). 그래서
     *   행끼리 옵션·수량이 다를 수 있다. 실측 예:
     *     쿠팡  환타 제로 파인애플 355ml 24캔        10,000원
     *     SSG   코카콜라 제로 1.5L 2개 + 환타 1.5L 2개 10,948원
     *   여기에 "최대 절약 948원" 이라고 쓰면, 같은 물건을 948원 싸게 산다는
     *   뜻이 되어 사실이 아니다. "절약"은 같은 상품일 때만 성립하는 말이라
     *   중립적인 "가격 차이"로 바꾸고, 아래에 무엇을 비교한 것인지 밝힌다.
     *
     *   ※ 매칭 정확도 자체는 백엔드 문제라 이번 작업 범위 밖이다.
     *     여기서 고치는 것은 "표현이 데이터보다 더 많은 것을 주장하던 것"이다.
     */
    /*
     * ★ 「절약」은 동일 상품이 확실할 때만 쓸 수 있는 말이다 (지시 6항).
     *
     *   동일 상품 확실  → "최대 N원 저렴"  (같은 물건을 더 싸게 산다는 뜻)
     *   불확실          → "가격 차이 N원"  (숫자만 말하고 해석은 하지 않는다)
     *
     *   모든 행이 strong(모델코드 일치 또는 핵심 토큰 70%+)일 때만 확실로 본다.
     *   한 행이라도 fair 면 전체 비교의 확신도를 fair 로 낮춘다 —
     *   표는 함께 읽히므로 가장 약한 행이 표 전체의 신뢰도를 정한다.
     */
    /*
     * ★ 「절약」이라는 말을 쓸 자격.
     *
     * 표에 오르는 행은 이미 strong 뿐이다(모델코드 일치 또는 토큰 70%+).
     * 그런데 그 둘은 확신의 무게가 다르다.
     *
     *   모델코드 일치  제조사 코드가 같다 → 사실상 같은 상품
     *   토큰 70%       제목이 많이 겹친다 → 같을 가능성이 높다(확증은 아님)
     *
     * "절약"은 **같은 물건을 더 싸게 산다**는 뜻이므로 앞쪽에서만 쓴다.
     * 뒤쪽에서는 숫자만 말하고 해석하지 않는다("가격 차이").
     * 한 행이라도 코드 확인이 안 되면 표 전체를 낮춘다 — 표는 함께 읽힌다.
     */
    var verified = rows.every(function(r) { return r._match && r._match.modelHit; });

    var sum = '<div><span>' + (verified ? '최저가' : '이 중 최저')
      + '</span><b>' + Fmt.won(minPrice) + '원</b></div>'
      + '<div><span>비교 쇼핑몰</span><b>' + rows.length + '곳</b></div>';
    if (gap > 0) {
      sum += '<div><span>' + (verified ? '최대 절약' : '가격 차이')
        + '</span><b>' + Fmt.won(gap) + '원</b></div>';
    }
    setHTML('cmpSummary', sum);
    var cs = $('cmpSummary');
    if (cs) cs.style.display = 'flex';

    // 테이블
    var html = '';
    /*
     * 무엇을 비교한 것인지 밝힌다. 행이 둘 이상일 때만 — 하나면 비교가 아니다.
     * 이 안내가 있어야 사용자가 상품명을 확인할 이유를 안다.
     */
    /*
     * 이 표가 무엇인지, 그리고 얼마나 믿을 만한지 밝힌다.
     * 확신도에 따라 문구가 달라진다 — 같은 말을 하면 확신도를 표시하는
     * 의미가 없다.
     */
    if (rows.length > 1) {
      /*
       * ★ 이 가격이 무엇인지 밝힌다 (지시 7항).
       *
       *   배송비 금액은 어느 API 도 주지 않아(쿠팡은 무료배송 여부만,
       *   ADPICK 은 그것도 없음) 총비용을 계산할 수 없다.
       *
       *   2026-09-04 감사에서 하나 더 확인됐다 — 우리는 이 값이 "상품가"
       *   인지도 모른다. 쿠팡 파트너스 검색 API 응답에는 가격 종류를 말해
       *   주는 필드가 없고(productPrice 하나뿐), 실측으로 그 값이 상품
       *   페이지 가격과 달랐다 (7912306911: API 22,320원 ↔ 페이지 26,900원).
       *   그래서 "상품가 기준" 이라는 단정을 지운다.
       *
       *   계산할 수 없으면 "최종 가격"이라고 부르지 않고, 무엇을 모르는지 말한다.
       */
      html += verified
        ? '<p class="cmp-caveat"><b>모델명이 일치하는</b> 상품만 모았어요. '
          + '가격은 SEOSA 가 <b>관측한 값</b>이라 배송비와 판매처의 추가 할인은 반영돼 있지 않을 수 있어요.</p>'
        : '<p class="cmp-caveat">상품명이 충분히 일치하는 상품만 모았지만 '
          + '<b>모델명까지 확인하지는 못했어요.</b> 옵션·수량을 상품 페이지에서 확인해 주세요. '
          + '가격은 SEOSA 가 관측한 값이라 배송비와 판매처의 추가 할인은 반영돼 있지 않을 수 있어요.</p>';
    }
    // 이상치를 뺐다는 사실을 밝힌다 — 조용히 빼면 표의 숫자를 설명할 수 없다.
    if (suspectCount > 0) {
      html += '<p class="cmp-caveat cmp-caveat-warn">다른 판매처보다 지나치게 낮은 가격 '
        + suspectCount + '건은 <b>최저가 계산에서 뺐어요.</b> '
        + '부속품이거나 잘못 수집된 값일 수 있어 상품 페이지에서 확인이 필요해요.</p>';
    }
    html += '<table class="cmp-table"><thead><tr>'
      /*
       * ★ 상품명 열에서 .hide-s 를 뺐다.
       *   좁은 화면에서 상품명을 숨기면 "행끼리 다른 물건"인지 확인할 방법이
       *   아예 없어진다 — 위 안내를 지킬 수 없는 화면이 된다.
       *   대신 차액 열을 모바일에서 접는다(가격 두 개로 계산되는 값이라
       *   정보 손실이 없다).
       */
      + '<th>쇼핑몰</th><th>상품명</th>'
      + '<th class="ta-r">가격</th><th class="ta-r hide-s">차액</th><th></th>'
      + '</tr></thead><tbody>';

    rows.forEach(function(it, i) {
      var m = it._meta || Fmt.mall(it);
      var p = Fmt.int(it.lprice);
      var diff = p - minPrice;
      var mallCls = m.cls === 'b-coupang' ? 'm-coupang' : m.cls === 'b-ali' ? 'm-ali'
        : m.cls === 'b-adpick' ? 'm-adpick' : 'm-naver';

      /*
       * ★ 강조는 순서가 아니라 값으로 정한다.
       *
       *   예전: i === 0 (표에서 첫 줄)
       *   문제: 표는 가격 오름차순이라 **의심스러운 최저가가 1행**이 되고,
       *         그 행이 초록 배경으로 "가장 좋은 선택"처럼 강조됐다.
       *         실측에서 7,870원짜리 의심 행이 그렇게 강조되고 있었다.
       *   지금: 이상치를 뺀 실제 최저가 행에만 붙인다.
       */
      html += '<tr class="' + (!it._suspect && p === minPrice ? 'best' : '') + '">'
        + '<td>' + MallBrand.render(it.mall, it.mallLabel, { variant: 'pill', baseCls: 'cmp-mall', cls: mallCls })
        /*
         * 의심스러운 가격에는 최저가 표를 달지 않는다. 그 행이 표에서
         * 가장 싸더라도 "최저가"라고 부르는 순간 우리가 그 값을 보증하는
         * 것이 된다 (위 OUTLIER_FLOOR 주석의 7,870원 사례).
         */
        +   (it._suspect
              ? '<div class="cmp-suspect">가격 확인 필요</div>'
              : (Fmt.int(it.lprice) === minPrice
                  ? '<div style="font-size:.62rem;color:var(--down);font-weight:700;margin-top:4px">최저가</div>'
                  : ''))
        + '</td>'
        + '<td><div class="cmp-name">' + Fmt.esc(it.title) + '</div></td>'
        + '<td class="cmp-price' + (it._suspect ? ' is-suspect' : '') + '">' + Fmt.won(p) + '원</td>'
        /*
         * 의심 행은 차액도 적지 않는다. 기준가와의 차이를 숫자로 적으면
         * 그 자체가 "이만큼 아낀다"는 주장이 된다.
         */
        + '<td class="cmp-diff hide-s ' + (it._suspect ? '' : (diff === 0 ? 'zero' : 'plus')) + '">'
        +   (it._suspect ? '—' : (diff === 0 ? '최저' : '+' + Fmt.won(diff))) + '</td>'
        + '<td style="text-align:right">'
        +   (Fmt.buyUrl(it.link, it)
              ? '<a class="cmp-go" href="' + Fmt.esc(Fmt.buyUrl(it.link, it)) + '" target="_blank" rel="noopener noreferrer">구매</a>'
              : '<span style="color:var(--faint);font-size:.72rem">링크 없음</span>')
        + '</td></tr>';
    });

    html += '</tbody></table>';
    setHTML('cmpBody', html);
  }
};


/* ============================================================
 *  [22] Alert — 가격 알림
 * ========================================================== */
var Alert = {

  open: function(product) {
    if (!product || !product.title) return;
    AppState.alertTarget = product;

    setText('alertProductName', product.title);
    setText('alertCurrentPrice', Fmt.won(product.lprice) + '원');

    var target = Math.round((product.lprice || 0) * CONST.ALERT_DEFAULT_RATIO);
    var tp = $('alertTargetPrice');
    if (tp) tp.value = target;
    setText('alertTargetPreview', Fmt.won(target) + '원');

    var em = $('alertEmail');
    if (em) em.value = Store.get(CONST.LS.EMAIL, '') || '';

    // 상품마다 새로 정하는 조건이다. 앞 상품에서 켠 값이 남으면 안 된다.
    var od = $('alertOnDeal');
    if (od) od.checked = false;

    var ov = $('alertOverlay');
    if (ov) ov.classList.add('open');
  },

  close: function() { var ov = $('alertOverlay'); if (ov) ov.classList.remove('open'); },

  updatePreview: function(val) {
    setText('alertTargetPreview', Fmt.won(val) + '원');
  },

  submit: function() {
    var t = AppState.alertTarget;
    if (!t) return;

    var emEl = $('alertEmail');
    var tpEl = $('alertTargetPrice');
    var email = emEl ? emEl.value.trim() : '';
    var target = tpEl ? Fmt.int(tpEl.value) : 0;
    var odEl = $('alertOnDeal');
    var onDeal = !!(odEl && odEl.checked);

    if (!Fmt.isEmail(email)) { toast('이메일 주소를 확인해주세요'); return; }
    // 조건이 하나도 없으면 아무 때도 발송되지 않는 알림이 된다.
    if (target <= 0 && !onDeal) { toast('목표 가격을 넣거나 AI 추천 알림을 켜주세요'); return; }
    if (!GS) { toast('배포된 웹앱에서 사용할 수 있어요'); return; }

    Store.set(CONST.LS.EMAIL, email);

    // 이미지도 같이 넘긴다 — 예전엔 빈 문자열이라 알림 메일에 상품 이미지가 없었다.
    // productId는 서버가 가격을 상품명이 아닌 상품 단위로 찾는 데 쓴다.
    Api.call('saveAlert',
      [email, t.title, target, t.lprice || 0, t.link || '', t.image || '', t.mall || '', t.productId || '', onDeal],
      function(res) { Track.ev('price_alert_add'); Alert.close(); toast((res && res.msg) || '알림 신청 완료!'); },
      function(err) { toast('알림 신청 실패: ' + ((err && err.message) || '다시 시도해주세요')); }
    );
  }
};


/* ============================================================
 *  [23] MyAlerts — 내 알림 관리
 * ========================================================== */
var MyAlerts = {

  open: function() {
    var em = $('myAlertsEmail');
    if (em && !em.value) em.value = Store.get(CONST.LS.EMAIL, '') || '';

    setHTML('myAlertsList', '');
    var ov = $('myAlertsOverlay');
    if (ov) ov.classList.add('open');

    if (em && em.value) MyAlerts.load();
  },

  close: function() { var ov = $('myAlertsOverlay'); if (ov) ov.classList.remove('open'); },

  load: function() {
    var em = $('myAlertsEmail');
    var email = em ? em.value.trim() : '';

    if (!Fmt.isEmail(email)) { toast('이메일 주소를 확인해주세요'); return; }
    if (!GS) { toast('배포된 웹앱에서 사용할 수 있어요'); return; }

    Store.set(CONST.LS.EMAIL, email);
    setHTML('myAlertsList', '<div class="myalert-empty">불러오는 중…</div>');

    Api.call('getMyAlerts', [email],
      function(alerts) { MyAlerts.render(email, alerts || []); },
      function() { setHTML('myAlertsList', '<div class="myalert-empty">불러오지 못했어요.</div>'); }
    );
  },

  render: function(email, alerts) {
    var list = $('myAlertsList');
    if (!list) return;

    if (!alerts.length) {
      list.innerHTML = '<div class="myalert-empty">이 이메일로 신청한 알림이 없어요.</div>';
      return;
    }

    list.innerHTML = alerts.map(function(a) {
      var sent = a.sent && String(a.sent).indexOf('Y') === 0;
      return '<div class="myalert-item" data-title="' + Fmt.esc(a.title || '') + '">'
        + '<div class="ma-info"><div class="ma-name">' + Fmt.esc(a.title || '') + '</div>'
        + '<div class="ma-meta">목표 ' + Fmt.won(a.targetPrice) + '원 · ' + Fmt.esc(a.mall || '')
        + (sent ? ' · <span class="sent">알림 발송됨</span>' : ' · 감시 중') + '</div></div>'
        + '<button class="ma-del" data-act="myalert-del">삭제</button>'
        + '</div>';
    }).join('');

    list.dataset.email = email;
  },

  remove: function(btn) {
    var list = $('myAlertsList');
    var item = btn.closest('.myalert-item');
    if (!list || !item) return;

    var email = list.dataset.email || '';
    var title = item.dataset.title || '';
    if (!email || !title) return;

    btn.disabled = true;
    btn.textContent = '삭제 중…';

    Api.call('deleteAlert', [email, title],
      function(res) {
        if (res && res.success) {
          item.remove();
          toast('알림을 삭제했어요');
          if (!list.querySelector('.myalert-item')) {
            list.innerHTML = '<div class="myalert-empty">이 이메일로 신청한 알림이 없어요.</div>';
          }
        } else {
          btn.disabled = false; btn.textContent = '삭제';
          toast('삭제하지 못했어요');
        }
      },
      function() { btn.disabled = false; btn.textContent = '삭제'; toast('삭제 중 오류가 났어요'); }
    );
  }
};


/* ============================================================
 *  [24] Sync — 클라우드 동기화
 * ========================================================== */
var Sync = {

  /** 클라우드에서 온 상품 항목을 알려진 필드만 남기고 정규화한다. */
  cleanItem: function(o) {
    if (!o || typeof o !== 'object') return null;
    var title = String(o.title || '').slice(0, 300);
    if (!title) return null;
    return {
      title:        title,
      price:        Fmt.int(o.price),
      lprice:       Fmt.int(o.lprice),
      currentPrice: Fmt.int(o.currentPrice),
      savedPrice:   Fmt.int(o.savedPrice),
      mall:         String(o.mall || '').slice(0, 100),
      productId:    String(o.productId || '').slice(0, 100),
      link:         Fmt.safeUrl(o.link),
      image:        Fmt.safeUrl(o.image),
      glyph:        String(o.glyph || '').slice(0, 4)
    };
  },

  cleanList: function(arr, limit) {
    if (!Array.isArray(arr)) return null;
    return arr.slice(0, limit).map(Sync.cleanItem).filter(Boolean);
  },

  email: function() {
    var el = $('syncEmail');
    var em = el ? el.value.trim() : '';

    if (!Fmt.isEmail(em)) { toast('이메일 주소를 확인해주세요'); return null; }
    if (!GS) { toast('배포된 웹앱에서 동기화할 수 있어요'); return null; }

    Store.set(CONST.LS.EMAIL, em);
    return em;
  },

  save: function() {
    var em = Sync.email();
    if (!em) return;

    var payload = JSON.stringify({
      wish: AppState.wish, viewed: AppState.viewed, searches: AppState.searches
    });

    toast('☁️ 저장 중…');
    Api.call('saveUserData', [em, payload],
      function(res) { toast(res && res.success ? '☁️ 클라우드 저장 완료' : '저장 실패'); },
      // 서버는 "user_data 테이블이 없습니다…" 처럼 바로 조치 가능한 메시지를 준다.
      // 그걸 삼키고 "저장 오류가 났어요"만 띄우면 원인을 알 길이 없다.
      function(err) { toast('저장 실패: ' + ((err && err.message) || '알 수 없는 오류')); }
    );
  },

  load: function() {
    var em = Sync.email();
    if (!em) return;

    toast('☁️ 불러오는 중…');
    Api.call('loadUserData', [em],
      function(res) {
        if (!res || !res.success || !res.data) { toast('저장된 데이터가 없어요'); return; }
        try {
          var obj = JSON.parse(res.data);

          // 서버에서 온 값을 그대로 믿지 않는다 (알려진 필드만, 개수 제한, URL 검증)
          var wish   = Sync.cleanList(obj.wish, 200);
          var viewed = Sync.cleanList(obj.viewed, CONST.LIMIT.RECENT_VIEWED);
          if (wish)   AppState.wish = wish;
          if (viewed) AppState.viewed = viewed;
          if (Array.isArray(obj.searches)) {
            AppState.searches = obj.searches
              .filter(function(s) { return typeof s === 'string' && s; })
              .map(function(s) { return s.slice(0, 80); })
              .slice(0, CONST.LIMIT.RECENT_SEARCHES);
          }

          Store.set(CONST.LS.WISH, AppState.wish);
          Store.set(CONST.LS.VIEWED, AppState.viewed);
          Store.set(CONST.LS.SEARCHES, AppState.searches);

          Wish.updateCount();
          Wish.renderPanel();
          Recent.renderViewed();
          Recent.renderSearches();
          Wish.markHearts();
          toast('☁️ 불러오기 완료');
        } catch(e) { toast('데이터 형식 오류'); }
      },
      function(err) { toast('불러오기 실패: ' + ((err && err.message) || '알 수 없는 오류')); }
    );
  }
};


/* ============================================================
 *  [25] Autocomplete — 검색 자동완성
 * ========================================================== */
var Auto = {

  box: function() { return $('autocomplete'); },

  /**
   * 비교용 정규화. 서버의 api/_search.js normalizeText/canonicalKey 와 같은 규칙이다.
   * 대소문자·전각·특수문자·띄어쓰기 차이를 없앤다.
   */
  key: function(s) {
    var t = String(s == null ? '' : s);
    // String.prototype.normalize 가 없는 아주 오래된 브라우저에서도 죽지 않게 한다.
    if (t.normalize) t = t.normalize('NFKC');
    return t.toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
  },

  /**
   * 자동완성 후보.
   *
   * 예전에는 인기 검색어(search_stats) 하나만 봤고, 비교도 원문 부분 문자열이라
   * "무선이어폰"을 치면 "무선 이어폰"이 안 나왔다. 실제로 두 표기가 각각
   * 따로 집계돼 있다(search_stats: "무선 이어폰" 6회 / "무선이어폰" 1회).
   *
   * 재료는 늘리되 만들어내지는 않는다 — 우리가 실제로 가진 두 가지만 쓴다.
   *   1) 인기 검색어  : 서버 집계 (search_stats)
   *   2) 내 최근 검색 : 이 브라우저에 저장된 것 (Recent.addSearch)
   * 없는 조합어를 지어내거나 상품명을 잘라 붙이지 않는다.
   */
  candidates: function() {
    var out = [];
    var seen = {};

    (AppState.popularKeywords || []).forEach(function(p, i) {
      if (!p || !p.keyword) return;
      var k = Auto.key(p.keyword);
      if (!k || seen[k]) return;
      seen[k] = 1;
      out.push({ keyword: p.keyword, count: p.count || 0, rank: i + 1, kind: 'pop', key: k });
    });

    (AppState.searches || []).forEach(function(s) {
      var k = Auto.key(s);
      // 이미 인기 검색어에 있으면 그쪽을 남긴다(집계 수치를 같이 보여줄 수 있다).
      if (!k || seen[k]) return;
      seen[k] = 1;
      out.push({ keyword: s, count: 0, rank: 0, kind: 'recent', key: k });
    });

    return out;
  },

  row: function(m) {
    var badge = m.kind === 'recent'
      ? '<span class="ac-rank recent">최근</span>'
      : '<span class="ac-rank' + (m.rank && m.rank <= 3 ? ' top' : '') + '">' + (m.rank || '·') + '</span>';
    var tail = m.kind === 'recent' ? '' : '<span class="ai-count">' + m.count + '회</span>';
    return '<div class="autocomplete-item" data-kw="' + Fmt.esc(m.keyword) + '">'
      + badge + '<span>' + Fmt.esc(m.keyword) + '</span>' + tail + '</div>';
  },

  render: function(v) {
    var box = Auto.box();
    if (!box) return;

    var all = Auto.candidates();

    // 검색어 없으면 → 인기 검색어 TOP 노출
    if (!v) {
      var top = all.filter(function(m) { return m.kind === 'pop'; }).slice(0, CONST.LIMIT.AUTOCOMPLETE);
      if (!top.length) { Auto.close(); return; }
      box.innerHTML = '<div class="ac-head">실시간 인기 검색어</div>' + top.map(Auto.row).join('');
      box.classList.add('open');
      AppState.acIndex = -1;
      return;
    }

    /*
     * 매칭. 띄어쓰기·대소문자 차이를 무시하고,
     *   앞에서부터 일치 → 가운데 일치 순으로 세운다.
     * 앞에서 일치하는 쪽이 사용자가 치고 있던 말일 가능성이 높다.
     */
    var vk = Auto.key(v);
    var matches = [];
    all.forEach(function(m) {
      var at = vk ? m.key.indexOf(vk) : -1;
      if (at < 0) return;
      matches.push({ m: m, order: (at === 0 ? 0 : 1) });
    });

    matches.sort(function(a, b) {
      if (a.order !== b.order) return a.order - b.order;
      // 인기 검색어를 최근 검색보다 먼저, 그다음은 집계 순
      if (a.m.kind !== b.m.kind) return a.m.kind === 'pop' ? -1 : 1;
      return (b.m.count || 0) - (a.m.count || 0);
    });

    matches = matches.slice(0, CONST.LIMIT.AUTOCOMPLETE);

    if (!matches.length) {
      box.innerHTML = '<div class="autocomplete-empty">"' + Fmt.esc(v) + '"(으)로 바로 검색해 보세요</div>';
    } else {
      box.innerHTML = matches.map(function(x) { return Auto.row(x.m); }).join('');
    }
    box.classList.add('open');
    AppState.acIndex = -1;
  },

  close: function() { var b = Auto.box(); if (b) b.classList.remove('open'); },

  items: function() { return $$('.autocomplete-item', Auto.box()); },

  move: function(delta) {
    var items = Auto.items();
    if (!items.length) return;
    AppState.acIndex = (AppState.acIndex + delta + items.length) % items.length;
    items.forEach(function(it, i) { it.classList.toggle('active', i === AppState.acIndex); });
  },

  pick: function(el) {
    var kw = el && el.dataset ? el.dataset.kw : '';
    if (!kw) return;
    var q = $('q');
    if (q) q.value = kw;
    Auto.close();
    Search.run(kw);
  }
};


/**
 * 카드 클릭이 어디에서 났는지 센다.
 *
 * ── 왜 나눠서 세는가 ──────────────────────────────────────────
 *
 *   search_result_click    검색 결과(#resGrid)에서 누른 것
 *                          → "검색이 실제로 상품 클릭으로 이어졌는가"
 *   related_product_click  추천 섹션에서 누른 것
 *                          (오늘의 셀렉션 · 관심 카테고리 · 찾으시던 상품 ·
 *                           이달의 큐레이션 · 최근 본 상품)
 *                          → "우리가 고른 상품이 실제로 눌리는가"
 *
 * 둘을 한 지표로 뭉치면 검색 퍼널과 큐레이션 성과를 구분할 수 없다.
 * 예전에는 검색 쪽만 세고 추천 쪽은 아예 세지 않아서, 홈에서 일어난
 * 상품 클릭이 지표에서 통째로 빠져 있었다 (2026-08-30 감사에서 발견).
 *
 * ★ 이름은 서버 화이트리스트(api/_analytics.js METRICS)에 있는 값이어야
 *   한다. 없는 이름을 보내면 서버가 조용히 버린다.
 */
var REC_GRIDS = ['#recGrid', '#forYouGrid', '#histRecGrid', '#monthGrid', '#viewedGrid'];

function trackCardOrigin(el) {
  if (!el) return;
  if (el.closest('#resGrid')) { Track.ev('search_result_click'); return; }
  for (var i = 0; i < REC_GRIDS.length; i++) {
    if (el.closest(REC_GRIDS[i])) { Track.ev('related_product_click'); return; }
  }
  // 위시리스트 패널 등 그 밖의 자리는 세지 않는다 — 탐색 퍼널이 아니다.
}


/* ============================================================
 *  [26] Actions — data-act 이벤트 위임 (모든 클릭이 여기로)
 *  ★ [v4.0] HTML의 onclick을 전부 없애고 라우팅 테이블 하나로
 * ========================================================== */
var Actions = {

  // ── 네비 / 홈 ──
  'home':        function() { Search.goHome(); },
  'scroll-today':function() {
    if (isSearching()) Search.goHome();
    var t = $('today'); if (t) t.scrollIntoView({ behavior: 'smooth' });
  },
  /*
   * 헤더·메뉴의 «핫딜». 예전 «핫딜»은 /hotdeals.html 로 가는 링크라 언제 눌러도
   * 어딘가로 갔다. 섹션 스크롤로 바뀌면서 두 경우에 헛클릭이 된다 — 검색 중
   * (섹션이 접혀 있다)과 오늘 데이터가 없을 때. 앞은 홈으로 돌아가고, 뒤는 말한다.
   */
  'scroll-drop': function(el, e) {
    if (e && e.preventDefault) e.preventDefault();   // <a href="#priceDrop"> 기본 점프 대신 부드럽게
    Nav.closeMenu();
    if (isSearching()) Search.goHome();
    if (!AppState.ready.drop) {
      // 로드 중에는 실제로 보이는 핫딜 로딩 영역으로, 비어 있으면 셀렉션으로 이동.
      var loading = $('priceDrop');
      if (loading && loading.style.display !== 'none') { loading.scrollIntoView({ behavior: 'smooth' }); return; }
      var today = $('today');
      if (today) today.scrollIntoView({ behavior: 'smooth' });
      toast('지금 표시할 핫딜이 없어 오늘의 셀렉션으로 안내했어요.');
      return;
    }
    var t = $('priceDrop'); if (t) t.scrollIntoView({ behavior: 'smooth' });
  },
  'scroll-top':  function() { window.scrollTo({ top: 0, behavior: 'smooth' }); },

  // ── 검색 ──
  'search':   function() { Search.run(); },
  'search-focus': function() {
    var q = $('q');
    if (!q) return;
    q.focus();
    q.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  'chip':     function(el) { Search.run(el.dataset.kw); },
  'rs-remove':function(el, e) { e.stopPropagation(); Recent.removeSearch(el.dataset.kw); },
  'sort':     function(el) { Search.changeSort(el, el.dataset.sort); },
  'filter':   function(el) { Search.changeFilter(el, el.dataset.mall); },

  // ── 상세 필터 ──
  // 같은 버튼을 다시 누르면 해제된다 (토글). 필터를 푸는 방법이 명확해야 한다.
  'trust': function(el) {
    var v = el.dataset.trust;
    Search.setFacet({ trust: (AppState.facets.trust === v && v !== 'all') ? 'all' : v });
  },
  'drop': function() { Search.setFacet({ drop: !AppState.facets.drop }); },
  'ship': function(el) {
    var v = el.dataset.ship;
    Search.setFacet({ ship: AppState.facets.ship === v ? 'all' : v });
  },
  'price-quick': function(el) {
    var q = Filters.QUICK[parseInt(el.dataset.idx, 10)];
    if (!q) return;
    var on = AppState.facets.minPrice === q.min && AppState.facets.maxPrice === q.max;
    Search.setFacet(on ? { minPrice: null, maxPrice: null } : { minPrice: q.min, maxPrice: q.max });
  },
  'price-apply':  function() { Search.applyPriceInputs(); },
  'facet-reset':  function() { Search.resetFacets(); },
  'facet-toggle': function() { Filters.toggleFacets(); },
  // 검색 실패 시 같은 검색어로 다시 시도 (사용자가 주소창을 만지지 않게)
  'search-retry':  function(el) { Search.run(el.dataset.kw || ''); },

  // ── 카드 ──
  'heart':        function(el, e) { e.stopPropagation(); Wish.toggle(el); },
  /*
   * 카드 클릭의 출처를 센다 (아래 trackCardOrigin 주석 참고).
   * 이 줄은 위임 테이블 밖에 있어야 해서 함수로 뽑았다.
   */
  'card-history': function(el) {
    trackCardOrigin(el);
    Track.ev('price_history_open');
    Modal.open(Card.read(el.closest('.card')));
  },
  'card-share':   function(el, e) { e.stopPropagation(); Share.fromCard(el); },
  'card-compare': function(el) { Track.ev('comparison_open'); Compare.open(Card.read(el.closest('.card'))); },
  'card-alert':   function(el) { Alert.open(Card.read(el.closest('.card'))); },
  'card-buy':     function(el) {
    var info = Card.read(el.closest('.card'));
    var buyInfo = info && info.buyInfo || info;
    trackCardOrigin(el);
    Track.ev('external_shop_click');
    if (buyInfo && Fmt.buyUrl(buyInfo.link, buyInfo)) Track.affiliate(buyInfo, el.closest('#resGrid') ? 'search' : 'home');
    Recent.addViewed(info);
    openLink(buyInfo && buyInfo.link, buyInfo);
  },

  // ── 시세판 ──
  'ledger-open':  function(el) { Track.ev('price_history_open'); Modal.open(Drop.read(el)); },
  'ledger-alert': function(el, e) { e.stopPropagation(); Alert.open(Drop.read(el.closest('.dcard'))); },
  'ledger-buy':   function(el, e) {
    e.stopPropagation();
    var info = Drop.read(el.closest('.dcard'));
    Track.ev('external_shop_click');
    if (Fmt.buyUrl(info.link, info)) Track.affiliate(info, 'hotdeal');
    Recent.addViewed(info);
    openLink(info.link, info);
  },
  'share-hotdeals': function() {
    // 제휴 링크가 아닌 SEOSA의 실제 핫딜 목록을 공유한다.
    // 개별 상품의 가격/할인율은 변하므로 공유 문구에 고정하지 않는다.
    var url = 'https://seosa.ai.kr/?utm_source=share&utm_medium=organic&utm_campaign=hotdeal#priceDrop';
    var copy = function() {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function() {
          toast('핫딜 링크를 복사했어요.');
        }, function() { window.prompt('핫딜 링크를 복사해 주세요.', url); });
      } else {
        window.prompt('핫딜 링크를 복사해 주세요.', url);
      }
    };
    if (navigator.share) {
      navigator.share({ title: 'SEOSA 가격 하락 상품', text: '가격 변화를 확인하고 구매를 결정해 보세요.', url: url })
        .catch(function(err) { if (!err || err.name !== 'AbortError') copy(); });
    } else {
      copy();
    }
  },
  'drop-more': function() { Drop.more(); },
  'external-hot-more': function() { ExternalHot.more(); },

  // ── 추천 섹션 ──
  'rec-chip':        function(el) { Rec.loadKeyword(el.dataset.kw); },
  'rec-more':        function() { Rec.more(); },
  'month-chip':      function(el) { Monthly.loadKeyword(el.dataset.kw); },
  'month-more':      function() { Monthly.more(); },
  'foryou-refresh':  function() { ForYou.load(true); },
  'clear-viewed':    function() { Recent.clearViewed(); },

  // ── 위시 ──
  'open-wish':  function() { Wish.open(); },
  'close-wish': function() { Wish.close(); },
  'wish-del':   function(el) { Wish.remove(parseInt(el.dataset.idx, 10)); },
  'wish-clear': function() { Wish.clear(); },
  'cloud-save': function() { Sync.save(); },
  'cloud-load': function() { Sync.load(); },

  // ── 프로필 ──
  'open-profile':   function() { Profile.open(); },
  'close-profile':  function() { Profile.close(); },
  'profile-cat':    function(el) { Profile.toggleCat(el); },
  'profile-budget': function(el) { Profile.toggleBudget(el); },
  'profile-gender': function(el) { Profile.toggleGender(el); },
  'profile-save':   function() { Profile.save(); },
  'profile-reset':  function() { Profile.reset(); },

  // ── 챗 ──
  'open-ai':      function() { Nav.closeMenu(); Track.ev('ai_open'); Chat.open(); },

  /*
   * 맥락 AI 진입점 — 홈 / 검색 결과 / 상품 상세 / 몰별 비교.
   *
   * ★ Chat.send() 를 자동으로 부르지 않는다.
   *   Chat.send 는 미로그인 사용자에게 즉시 로그인 창을 띄운다(Chat.send 주석
   *   참고). 버튼 한 번에 갑자기 인증 모달이 뜨면 사용자는 자기가 무엇을
   *   물어보려 했는지도 모른 채 벽을 만난다. 그래서 질문을 입력창에 채워만
   *   두고 전송은 사용자가 직접 하게 한다 — 무엇을 물어볼지 눈으로 확인하고,
   *   그만두고 싶으면 지우면 된다(AI 사용 강요 금지).
   */
  'ai-entry': function(el) {
    var ctx = (el && el.dataset.ctx) || 'home';
    Nav.closeMenu();
    Track.ev('ai_open');
    Track.ev('ai_entry_' + (ctx === 'fab' ? 'fab' : ctx));
    Chat.open();
    Chat.prefill(Nav.aiPrompt(ctx));
  },

  /*
   * ── 히어로 4번 슬라이드 「취지 보기」 ────────────────────────────
   *
   * 목적지를 공식 인스타그램 게시물로 바꿨다 (2026-09-20).
   * 예전에는 이 자리에서 #veteranOverlay 모달을 열었다.
   *
   * ★ 버튼 마크업은 한 글자도 건드리지 않는다. <button class="hero-cta">
   *   를 그대로 두고 «목적지» 만 바꾸므로 위치·크기·폰트·색·애니메이션이
   *   전부 그대로다. <a> 로 바꿔 끼우면 그 보장이 깨진다.
   *
   * ★ <a target="_blank" rel="noopener noreferrer"> 에 해당하는 보호를
   *   window.open 의 windowFeatures 로 준다. noopener 가 없으면 열린 창이
   *   window.opener 로 이 페이지를 조작할 수 있다.
   *
   * ★ 이 핸들러는 document 클릭 위임에서 «동기로» 불린다. 사용자 제스처가
   *   그대로 살아 있어 데스크톱·모바일 모두 팝업 차단에 걸리지 않는다.
   *   (비동기로 미루면 그 순간 차단 대상이 된다)
   */
  'open-veteran':  function() {
    window.open('https://www.instagram.com/p/DdfHLf2Ei4_/', '_blank', 'noopener,noreferrer');
  },
  'close-veteran': function() { Policy.closeVeteran(); },

  'toggle-menu':  function() { Nav.toggleMenu(); },
  'close-ai':     function() { Chat.close(); },
  'chat-send':    function() { Chat.send(); },
  'chat-suggest': function(el) { Chat.send(el.dataset.q); },
  'chat-clear':   function() { Chat.clear(); },
  'chat-width-reset': function() { ChatResize.reset(); },
  'chat-show-cards':  function() { Chat.recallCards(); },
  'ai-login':     function() { Chat.loginFromGuest(); },
  'mini-go':      function(el) {
    var opt = { vendorItemId: el.dataset.vid || '' };
    if (Fmt.buyUrl(el.dataset.link, opt)) {
      Track.affiliate({ mall: el.dataset.mall, productId: el.dataset.pid, lprice: el.dataset.price }, 'ai');
    }
    openLink(el.dataset.link, opt);
  },

  // ── 모달 ──
  'close-modal': function() { Modal.close(); },
  /*
   * 가격 모달에서 바로 구매처로 간다. 카드의 card-buy 와 같은 일을 하되
   * 상품은 지금 모달이 보고 있는 것(AppState.modalItem)에서 읽는다.
   */
  'modal-buy': function() {
    var it = AppState.modalItem;
    if (!it) return;
    var buyInfo = Card.purchaseInfo(it);
    Track.ev('external_shop_click');
    if (buyInfo && Fmt.buyUrl(buyInfo.link, buyInfo)) Track.affiliate(buyInfo, 'product');
    Recent.addViewed(it);
    openLink(buyInfo && buyInfo.link, buyInfo);
  },
  /* 카드에서 모달로 옮겨 온 두 액션 (Card.actionsHTML 주석 참고). */
  'modal-compare': function() {
    var it = AppState.modalItem;
    if (!it) return;
    Track.ev('comparison_open');
    Compare.open(it);
  },
  'modal-alert': function() {
    var it = AppState.modalItem;
    if (!it) return;
    Alert.open(it);
  },
  'close-compare': function() { Compare.close(); },
  'toggle-theme': function() { Theme.toggle(); },
  'histrec-refresh': function() { HistRec.load(true); },
  'range':       function(el) { Modal.drawRange(parseInt(el.dataset.days, 10), el); },

  // ── 알림 ──
  'close-alert':  function() { Alert.close(); },
  'alert-submit': function() { Alert.submit(); },
  'open-myalerts-from-alert': function() { Alert.close(); MyAlerts.open(); },
  'open-myalerts':  function() { MyAlerts.open(); },
  'close-myalerts': function() { MyAlerts.close(); },

  // ── 이메일 인증 ──
  'close-auth':   function() { Auth.close(); },
  'auth-submit':  function() { Auth.submit(); },
  'auth-restart': function() { Auth.restart(); },
  'myalerts-load':  function() { MyAlerts.load(); },
  'myalert-del':    function(el) { MyAlerts.remove(el); }
};

/** 클릭 한 번 → 가장 가까운 data-act를 찾아 라우팅 */
document.addEventListener('click', function(e) {
  // 오버레이 바깥 클릭 → 닫기
  if (e.target.id === 'overlay')        { Modal.close(); return; }
  if (e.target.id === 'cmpOverlay')     { Compare.close(); return; }
  if (e.target.id === 'alertOverlay')   { Alert.close(); return; }
  if (e.target.id === 'myAlertsOverlay'){ MyAlerts.close(); return; }
  if (e.target.id === 'authOverlay')    { Auth.close(); return; }

  var el = e.target.closest('[data-act]');

  /*
   * 헤더 오버플로 메뉴는 바깥을 누르면 닫는다. 메뉴 안이나 토글 버튼을
   * 누른 경우는 각 핸들러가 알아서 처리하므로 여기서 건드리지 않는다.
   */
  if (!e.target.closest('#navMenu') && !e.target.closest('#menuBtn')) Nav.closeMenu();

  /*
   * 앵커로 직접 여는 제휴 링크(외부 핫딜 «제휴 상품 보기»)도 같은 계측을 남긴다.
   * 이동은 <a target="_blank"> 가 그대로 한다 — 여기서는 «세기만» 한다.
   */
  var aff = e.target.closest('a[data-aff-track]');
  if (aff) {
    Track.ev('external_shop_click');
    Track.affiliate({ mall: aff.dataset.mall, productId: aff.dataset.pid, lprice: aff.dataset.price }, aff.dataset.affTrack);
  }

  if (!el) return;

  var fn = Actions[el.dataset.act];
  if (fn) fn(el, e);
});

/*
 * 키보드로 누르기 (2026-08-30 2차).
 *
 * <button> 은 Enter/Space 를 브라우저가 클릭으로 바꿔 주지만, div 에
 * role="button" 을 붙인 것(가격 원장의 .lrow)은 직접 처리해야 한다.
 * 붙이지 않으면 탭으로 도달은 되는데 실행이 안 되는, 더 나쁜 상태가 된다.
 */
document.addEventListener('keydown', function(e) {
  if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
  var t = e.target;
  if (!t || t.getAttribute('role') !== 'button' || !t.dataset || !t.dataset.act) return;
  e.preventDefault();          // Space 로 화면이 스크롤되지 않게
  t.click();
});

/** 자동완성 항목은 blur보다 먼저 잡아야 해서 mousedown */
document.addEventListener('mousedown', function(e) {
  var item = e.target.closest('.autocomplete-item');
  if (item) Auto.pick(item);
});


/* ============================================================
 *  [27] 입력 이벤트 바인딩
 * ========================================================== */
function bindInputs() {

  // 검색창
  var q = $('q');
  if (q) {
    q.addEventListener('input', function() {
      var v = this.value.trim().toLowerCase();
      Auto.render(v);
    });

    // 포커스하면 인기 검색어 먼저 보여주기
    q.addEventListener('focus', function() {
      // 검색을 "시작"한 순간. 세션당 한 번만 센다 — 포커스는 오갈 때마다 발생한다.
      Track.evOnce('search_open');
      var v = this.value.trim().toLowerCase();
      Auto.render(v);
    });

    q.addEventListener('keydown', function(e) {
      var box = Auto.box();
      var open = box && box.classList.contains('open');

      if (e.key === 'Enter') {
        if (open && AppState.acIndex >= 0) {
          e.preventDefault();
          Auto.pick(Auto.items()[AppState.acIndex]);
        } else {
          Search.run();
        }
        return;
      }
      if (!open) return;

      if (e.key === 'ArrowDown')      { e.preventDefault(); Auto.move(1); }
      else if (e.key === 'ArrowUp')   { e.preventDefault(); Auto.move(-1); }
      else if (e.key === 'Escape')    { Auto.close(); }
    });

    q.addEventListener('blur', function() { setTimeout(Auto.close, 200); });
  }

  /*
   * 가격 입력창.
   * Enter 로도 적용된다 — 모바일에서는 "적용" 버튼까지 손가락을 옮기는 것보다
   * 키패드의 확인을 누르는 쪽이 자연스럽다.
   */
  ['fMin', 'fMax'].forEach(function(id) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') { e.preventDefault(); el.blur(); Search.applyPriceInputs(); }
    });
    // 포커스를 잃으면 자동 적용. 버튼을 못 찾아 헤매지 않게 한다.
    el.addEventListener('blur', function() { setTimeout(Search.applyPriceInputs, 120); });
  });

  // 챗 입력
  var chatInput = $('chatInput');
  if (chatInput) {
    chatInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') Chat.send();
    });
  }

  // 알림 목표가 미리보기
  var atp = $('alertTargetPrice');
  if (atp) atp.addEventListener('input', function() { Alert.updatePreview(this.value); });

  // 내 알림 이메일 엔터
  var mae = $('myAlertsEmail');
  if (mae) {
    mae.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') MyAlerts.load();
    });
  }

  // 인증 창 — 이메일/코드 어디서든 엔터로 진행
  ['authEmail', 'authCode'].forEach(function(id) {
    var el = $(id);
    if (el) el.addEventListener('keydown', function(e) { if (e.key === 'Enter') Auth.submit(); });
  });
}


/* ============================================================
 *  [28] 전역 키보드 / 스크롤
 * ========================================================== */
/*
 * AI 앵커 감추기 (2026-08-30 2차).
 *
 * ★ 왜 필요한가 — 실측
 *   우하단 고정 앵커가 데스크톱에서 가격 원장 행 2개, 모바일에서 1개를
 *   덮고 있었다. 덮이는 자리가 하필 행 오른쪽 끝의 「구매」 버튼이라,
 *   AI 진입점이 상품 구매를 물리적으로 막고 있었다.
 *
 *   지우면 발견성이 죽고, 두면 상품을 가린다. 그래서 "아래로 훑는 동안"만
 *   접는다. 사용자가 내용을 읽으려고 내려가는 그 순간에는 비켜서고,
 *   손을 멈추거나 위로 올리면 돌아온다.
 *
 *   ★ 상단 근처에서는 접지 않는다 — 처음 들어온 사람이 AI 진입점을
 *     한 번도 못 보고 지나치면 안 된다(발견성이 이 요소의 존재 이유다).
 */
var Anchor = {
  lastY: 0,
  idle: null,
  observer: null,
  frame: 0,
  TUCK_AFTER: 240,   // 이 지점보다 위에서는 항상 보인다
  IDLE_MS: 420,      // 스크롤을 멈추고 이만큼 지나면 되돌아온다

  schedule: function() {
    if (Anchor.frame) return;
    Anchor.frame = requestAnimationFrame(function() {
      Anchor.frame = 0;
      Anchor.update();
    });
  },

  overlapsAction: function(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var tucked = el.classList.contains('tuck');
    var a = el.getBoundingClientRect();
    if (a.width <= 0 || a.height <= 0) return false;
    var aTop = a.top, aBottom = a.bottom;
    if (tucked) {
      // .tuck translates the button below its normal fixed position. Reverse
      // the current transform (including an in-flight transition) for collision
      // checks so the idle timer cannot mistake a hidden button for a clear area.
      var transform = window.getComputedStyle(el).transform;
      var matrix = /^matrix(3d)?\(([^)]+)\)$/.exec(transform || '');
      if (matrix) {
        var values = matrix[2].split(',');
        var translateY = Number(values[matrix[1] ? 13 : 5]) || 0;
        aTop -= translateY;
        aBottom -= translateY;
      }
    }
    var targets = document.querySelectorAll('.card .buy, .card .alert-btn, .card .heart, .product-actions > *');
    for (var i = 0; i < targets.length; i++) {
      var target = targets[i];
      var style = window.getComputedStyle(target);
      if (style.display === 'none' || style.visibility === 'hidden' || target.disabled) continue;
      var b = target.getBoundingClientRect();
      if (a.left < b.right && a.right > b.left && aTop < b.bottom && aBottom > b.top) return true;
    }
    return false;
  },

  setTucked: function(el, tucked) {
    if (!el) return;
    el.classList.toggle('tuck', tucked);
    if (tucked) {
      if (document.activeElement === el) el.blur();
      el.setAttribute('aria-hidden', 'true');
      el.setAttribute('tabindex', '-1');
    } else {
      el.removeAttribute('aria-hidden');
      el.removeAttribute('tabindex');
    }
  },

  update: function() {
    var el = document.querySelector('.fab');
    if (!el) return;
    var y = window.scrollY;
    var down = y > Anchor.lastY + 4;
    Anchor.lastY = y;
    var overlaps = Anchor.overlapsAction(el);

    if (overlaps || (y > Anchor.TUCK_AFTER && down)) Anchor.setTucked(el, true);
    else if (!down) Anchor.setTucked(el, false);

    clearTimeout(Anchor.idle);
    Anchor.idle = setTimeout(function() {
      Anchor.setTucked(el, Anchor.overlapsAction(el));
    }, Anchor.IDLE_MS);
  },

  init: function() {
    Anchor.update();
    if (window.MutationObserver && !Anchor.observer && document.body) {
      Anchor.observer = new MutationObserver(Anchor.schedule);
      Anchor.observer.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('resize', Anchor.schedule, { passive: true });
  }
};

window.addEventListener('scroll', function() {
  var hdr = $('hdr');
  if (hdr) hdr.classList.toggle('solid', window.scrollY > CONST.SCROLL.HEADER);

  var tb = $('topBtn');
  if (tb) tb.classList.toggle('show', window.scrollY > CONST.SCROLL.TOP_BTN);

  Anchor.schedule();
}, { passive: true });

document.addEventListener('keydown', function(e) {
  var tag = document.activeElement ? document.activeElement.tagName : '';
  var typing = tag === 'INPUT' || tag === 'TEXTAREA';

  if (e.key === '/' && !typing) {
    e.preventDefault();
    var q = $('q');
    if (q) { q.focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  }

  if (e.key === 'Escape') {
    Chat.close();
    Wish.close();
    Profile.close();
    Modal.close();
    Compare.close();
    Alert.close();
    MyAlerts.close();
    Auth.close();
  }
});


/* ============================================================
 *  히어로 헤드라인 랜덤 교체
 * ========================================================== */
/*
 * ★ 히어로 헤드라인 로테이터를 제거했다 (2026-09-02).
 *
 * ── 두 가지 이유 ─────────────────────────────────────────────
 * ① 디자인: 히어로 문구를 「최저가도, 고급지게.」로 고정한다. 브랜드
 *    첫 문장이 방문할 때마다 바뀌면 기억되지 않는다. 문구는 마크업에
 *    직접 적혀 있다(.hero-title).
 *
 * ② 버그: HERO_COPIES 배열의 마지막 두 항목 사이에 쉼표가 빠져 있었다.
 *      ['현명한 소비자의', '첫 번째 검색.']      ← 쉼표 없음
 *      ['서사는', '구매를 강요하지 않습니다.']
 *    JS 는 이것을 «배열 인덱싱»으로 읽는다. 쉼표 연산자 때문에
 *    arr['구매를 강요하지 않습니다.'] 가 되어 결과가 undefined 이고,
 *    HERO_COPIES.length 는 15 인데 [14] 만 undefined 였다.
 *
 *    로테이터는 localStorage 로 idx 를 1씩 돌리므로 **15번째 방문마다**
 *    copy[0] 에서 TypeError 가 났다. 이 IIFE 는 최상위라 예외가 잡히지
 *    않았고, 같은 <script> 블록의 뒤쪽(var Init = {...} 할당 포함)이
 *    통째로 실행되지 않아 Init.run() 이 없는 채로 끝났다 — 즉 그 방문에는
 *    앱이 아예 뜨지 않았다. 문구를 고정하면서 이 경로를 통째로 없앤다.
 */
/* ============================================================
 *  [28-1] Shelf — 히어로 책등을 링크로 만든다
 * ========================================================== */
/*
 * 히어로 오른쪽 정물(책 11권)은 손으로 그린 SVG 다. 이 모듈이 하는 일은
 * 딱 두 가지 — 링크가 «있는» 책만 <a> 로 감싸고, 그 위에 이름표를 띄운다.
 * 그림 자체(색·크기·자리·글자)는 건드리지 않는다.
 *
 * ★ 쿠팡 링크는 지어내지 않는다.
 *   아래 coupangUrl 은 쿠팡 파트너스에서 «발급한» 링크를 그대로 붙여넣는
 *   자리다. 비어 있는 동안 그 책은 예전과 똑같은 그림으로 남는다 —
 *   감싸지 않으니 커서도 안 바뀌고, Tab 으로 들어오지도 않고, 이름표도
 *   안 뜬다. 아무 데도 가지 않는 링크를 만드는 것보다 아무 일도 일어나지
 *   않는 편이 낫다.
 *
 *   채우는 방법: 해당 줄의 coupangUrl 에 https:// 로 시작하는 링크를
 *   넣으면 끝이다. 배열 순서 = SVG 안 <g data-bs="N"> 의 N 이다.
 */
var SHELF_BOOKS = [
  { title: '코스모스',           author: '칼 세이건',      productId: '9662679582', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9662679582&itemId=28887294888&vendorItemId=95742364802&traceid=V0-153-044cfda54e7fc53c&requestid=20260910201908885292267399&token=31850C%7CGM&pt=0&slot=9' },  /* 0 */
  { title: '이기적 유전자',       author: '리처드 도킨스',  productId: '9716166825', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9716166825&itemId=29073760642&vendorItemId=96005849140&traceid=V0-153-58e008da2df5199c&requestid=20260910201910299082136740&token=31850C%7CMIXED&pt=0&slot=1' },  /* 1 */
  { title: '워런 버핏의 주주 서한', author: '워런 버핏',      productId: '6669828199', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=6669828199&itemId=15340790311&vendorItemId=82561049913&traceid=V0-153-0e64aa14967458a6&requestid=20260910202108425082138829&token=31850C%7CMIXED&pt=0&slot=6' },  /* 2 */
  { title: '돈의 속성',           author: '김승호',         productId: '9700581085', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9700581085&itemId=29018332972&vendorItemId=70806080447&traceid=V0-153-1bd7ccc80b08c8e8&requestid=20260910201912763242178290&token=31850C%7CMIXED&pt=0&slot=1' },  /* 3 */
  { title: '아주 작은 습관의 힘',  author: '제임스 클리어',  productId: '185841224', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=185841224&itemId=531400632&vendorItemId=4397926030&traceid=V0-153-9f05080c5f57ee29&requestid=20260910201914304242178869&token=31850C%7CMIXED&pt=0&slot=2' },  /* 4 */
  { title: '진보를 위한 주식투자', author: '이광수',         productId: '9717612539', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9717612539&itemId=29078889410&vendorItemId=94283483335&traceid=V0-153-d3794414e3bb2854&requestid=20260910201915423036455470&token=31850C%7CMIXED&pt=0&slot=8' },  /* 5 */
  { title: '내면근력',            author: '짐 머피',        productId: '9459341679', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9459341679&itemId=28146390775&vendorItemId=95110304294&traceid=V0-153-5c233210b03c785f&requestid=20260910201916849206342247&token=31850C%7CGM&pt=0&slot=1' },  /* 6 */
  { title: '윤슬의 바다',         author: '백은별',         productId: '8901069619', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=8901069619&itemId=25991794586&vendorItemId=92973762362&traceid=V0-153-a5e68e28fedee5db&requestid=20260910201918030124303099&token=31850C%7CMIXED&pt=0&slot=5' },  /* 7 */
  { title: '수족관',             author: '유래혁',         productId: '9708529573', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9708529573&itemId=29046333982&vendorItemId=95973653134&traceid=V0-153-9c931163dac7fc4b&requestid=20260910201919584285898663&token=31850C%7CMIXED&pt=0&slot=5' },  /* 8 */
  { title: '시한부',             author: '백은별',         productId: '9569183650', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9569183650&itemId=28560269034&vendorItemId=95979729726&traceid=V0-153-4fc205c7c97c1238&requestid=20260910202111661140512002&token=31850C%7CGM&pt=0&slot=2' },  /* 9 */
  { title: '나의 사탄',           author: '백은별',         productId: '9527317376', coupangUrl: 'https://link.coupang.com/re/AFFSDP?lptag=AF8789251&pageKey=9527317376&itemId=28408315702&vendorItemId=95359554245&traceid=V0-153-2e0d468d8bb61f9f&requestid=20260910201922190205557677&token=31850C%7CMIXED&pt=0&slot=2' }   /* 10 */
];

var Shelf = {
  NS: 'http://www.w3.org/2000/svg',
  LIFT: 12,          /* .bs-book:hover 의 translateY 와 같은 값(유저유닛) */
  svg: null, art: null, tip: null,

  init: function() {
    var svg = document.querySelector('.hero-still');
    if (!svg || !svg.viewBox || !svg.viewBox.baseVal) return;

    var linked = 0;
    Array.prototype.forEach.call(svg.querySelectorAll('g[data-bs]'), function(g) {
      var idx  = Number(g.getAttribute('data-bs'));
      var book = SHELF_BOOKS[idx];
      var url  = book ? Fmt.buyUrl(book.coupangUrl) : '';
      if (!url) return;                       // 링크 없는 책은 그림 그대로 둔다

      /*
       * <a> 로 «감싼다» — <g> 에 직접 걸지 않는다. 6권은 <g> 에
       * transform="rotate(...)" 속성으로 기울어 있는데, 같은 요소에 CSS
       * transform 이 붙으면 그 속성이 덮여 기울기가 펴진다.
       */
      var a = document.createElementNS(Shelf.NS, 'a');
      a.setAttribute('class', 'bs-book');
      a.setAttribute('href', url);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer sponsored nofollow');
      a.setAttribute('tabindex', '0');
      a.setAttribute('aria-label', book.title + ' 쿠팡에서 보기');
      a.setAttribute('data-affiliate', '');
      a.setAttribute('data-bs', String(idx));
      g.parentNode.insertBefore(a, g);
      a.appendChild(g);
      linked++;
    });

    if (!linked) return;                      // 링크가 하나도 없으면 예전 그대로다

    /*
     * 이 SVG 는 여태 장식이었다(aria-hidden="true"). 이제 그 안에 링크가
     * 생겼으니 감춰 둘 수 없다 — 감춘 채로 두면 스크린리더에는 없는데
     * Tab 으로는 들어가지는 자리가 된다. 대신 책 <g> 하나하나에
     * aria-hidden 을 걸어 두었으므로(HTML 참조), 읽히는 것은 <a> 의
     * aria-label 뿐이고 «코 스 모 스» 같은 낱자 낭독은 일어나지 않는다.
     */
    svg.removeAttribute('aria-hidden');
    svg.removeAttribute('focusable');

    Shelf.svg = svg;
    Shelf.art = svg.closest('.hero-art');
    Shelf.tip = $('bsTip');

    Array.prototype.forEach.call(svg.querySelectorAll('a.bs-book'), function(a) {
      a.addEventListener('mouseenter', function() { Shelf.show(a); });
      a.addEventListener('mouseleave', Shelf.hide);
      a.addEventListener('focus',  function() {
        // 키보드로 들어온 때만 이름표를 띄운다 — 마우스 클릭 뒤에는 뜨지 않는다.
        var vis = true;
        try { vis = a.matches(':focus-visible'); } catch (e) {}
        if (vis) Shelf.show(a);
      });
      a.addEventListener('blur', Shelf.hide);
      a.addEventListener('click', function() {
        /*
         * 새 탭은 <a target="_blank"> 가 «직접» 연다. 여기서 가로채
         * 중계 페이지로 보내지 않는다 — 리다이렉트를 한 번 끼우면 쿠팡이
         * 클릭을 어느 링크에서 왔는지 잃을 수 있고, 그건 수익 귀속을
         * 걸고 하는 도박이다. 이 핸들러는 «세기만» 한다.
         *
         * 두 이름을 같이 보내는 이유는 둘이 같은 사실이 아니기 때문이다
         * (api/_analytics.js 주석 참고).
         *   external_shop_click — 예전부터 있던 날짜 카운터
         *   affiliate_click     — funnel_events 에 상품 단위로 남는 행.
         *                         여기에만 «어느 책이 눌렸는가» 가 남는다.
         * 가격은 보내지 않는다. 여기 박아 둔 값은 오늘 가격이고 내일이면
         * 사실이 아니다 — funnel 은 «관측된 값» 만 받는다.
         */
        Track.ev('external_shop_click');
        var bk = SHELF_BOOKS[Number(a.getAttribute('data-bs'))] || {};
        var qs = 'event=affiliate_click&src=hero_book&mall=' + encodeURIComponent('쿠팡');
        if (bk.productId) qs += '&pid=' + encodeURIComponent(bk.productId);
        try { qs += '&vid=' + encodeURIComponent(Track.vid()); } catch (e) {}
        Track.ping(qs);
      });
    });
  },

  /**
   * 책 한 권의 «가만히 있을 때» 화면 좌표.
   *
   * getBoundingClientRect 를 쓰면 hover transform 이 섞여 들어와, 라벨이
   * 애니메이션 중간값 자리에 붙는다. viewBox 좌표(getBBox)는 그 변형과
   * 무관하므로 이쪽을 쓰고 배율만 곱한다. width:100%/height:auto 라
   * 레터박스가 없어서 가로세로 배율이 같다.
   */
  rect: function(el) {
    var sr = Shelf.svg.getBoundingClientRect(), bb;
    if (!sr.width) return null;
    try { bb = el.getBBox(); } catch (e) { return null; }
    var k = sr.width / Shelf.svg.viewBox.baseVal.width;
    return { x: sr.left + bb.x * k, y: sr.top + bb.y * k,
             w: bb.width * k, h: bb.height * k };
  },

  show: function(a) {
    var tip = Shelf.tip, art = Shelf.art;
    if (!tip || !art) return;
    var book = SHELF_BOOKS[Number(a.getAttribute('data-bs'))];
    if (!book) return;

    tip.innerHTML = '<span class="bs-tip-t">' + Fmt.esc(book.title) + '</span>'
      + (book.author ? '<span class="bs-tip-a">' + Fmt.esc(book.author) + '</span>' : '')
      + '<span class="bs-tip-c">쿠팡에서 보기 →</span>';
    tip.classList.add('on');                  // 크기를 재려면 먼저 그려져 있어야 한다

    var r = Shelf.rect(a);
    if (!r) return;
    var ar = art.getBoundingClientRect();

    /*
     * 가로는 책 가운데, 세로는 책 «발밑» 이다. 그리고 둘 다 .hero-art 안으로
     * 가둔다 — .hero-band 가 overflow:hidden 이라 밖으로 나가면 잘린다.
     */
    var half = tip.offsetWidth / 2;
    var x = r.x - ar.left + r.w / 2;
    if (ar.width > tip.offsetWidth) x = Math.max(half + 2, Math.min(ar.width - half - 2, x));

    var y = r.y - ar.top + r.h + 10;
    y = Math.min(y, ar.height - tip.offsetHeight - 2);

    tip.style.left = x + 'px';
    tip.style.top  = Math.max(2, y) + 'px';
  },

  hide: function() {
    if (Shelf.tip) Shelf.tip.classList.remove('on');
  }
};

var Init = {

  renderChips: function(list) {
    setHTML('chips', list.map(function(c) {
      return '<button class="chip" data-act="chip" data-kw="' + Fmt.esc(c) + '">'
        + '<span class="h">#</span>' + Fmt.esc(c) + '</button>';
    }).join(''));
  },

  applyPopular: function(pop) {
    /*
     * 내부 점검용 키워드는 사용자에게 보여줄 말이 아니다.
     * search_stats 에 "__schema_check__" 가 9회로 1위에 올라 있어서
     * 홈 칩과 자동완성 맨 앞에 그대로 노출되고 있었다. DB 는 건드리지 않고
     * 노출만 막는다 (지우는 것은 별개 판단이다).
     */
    AppState.popularKeywords = (pop || []).filter(function(p) {
      return p && p.keyword && p.keyword.indexOf('__') !== 0;
    });

    var list = AppState.popularKeywords.length
      ? AppState.popularKeywords.slice(0, CONST.LIMIT.HOME_CHIPS).map(function(p) { return p.keyword; })
      : CONST.DEFAULT_CHIPS;
    Init.renderChips(list);
  },

  /** getInitData 실패 시 개별 호출로 폴백 */
  loadIndividually: function() {
    Api.call('getPopularKeywords', [], Init.applyPopular, function() { Init.renderChips(CONST.DEFAULT_CHIPS); });
    Rec.load();
    Monthly.load();
    Drop.load();
  },

  run: function() {
    Theme.init();      // ★ 다크모드 먼저 적용 (깜빡임 방지)
    bindInputs();
    ChatResize.init(); // AI 패널 너비 — 저장된 값이 있으면 복원 (데스크톱에서만 적용된다)
    Shelf.init();      // 히어로 책등 — 링크가 있는 책만 <a> 로 감싼다
    var hpLink = $('hcHpLink');
    if (hpLink) hpLink.addEventListener('click', function() {
      Track.ev('external_shop_click');
      var qs = 'event=affiliate_click&src=hero_headphone&mall=' + encodeURIComponent('예스이십사');
      try { qs += '&vid=' + encodeURIComponent(Track.vid()); } catch (e) {}
      Track.ping(qs);
    });
    HeroCarousel.init();  // 히어로 배너 4장. Shelf 뒤에 둔다 — 1번 슬라이드가 책등이다.

    /*
     * 방문 기록. 응답을 기다리지 않으므로 첫 화면을 늦추지 않는다.
     * 같은 날 몇 번을 새로고침해도 재방문으로 세지 않는다 (서버 RPC 가 판단).
     * 미리보기 모드(!GS)에서도 방문은 방문이므로 아래 return 보다 위에 둔다.
     */
    Track.visit();

    /*
     * AI 진입점 노출. 히어로의 .hero-ai 는 검색창 바로 아래(첫 화면 안)에
     * 항상 그려지므로 홈에 들어온 시점이 곧 "AI 진입점을 볼 수 있게 된" 시점이다.
     * 세션당 한 번만 센다 — 노출 수를 재는 값이지 렌더 수를 재는 값이 아니다.
     */
    Track.evOnce('ai_discovered');

    // 로컬 데이터 먼저 그리기
    Wish.updateCount();
    Profile.updateDot();
    Recent.renderViewed();
    Recent.renderSearches();
    Chat.renderSuggest();

    var savedEmail = Store.get(CONST.LS.EMAIL, '');
    if (savedEmail) {
      var se = $('syncEmail');
      if (se) se.value = savedEmail;
    }

    if (!GS) {
      Init.renderChips(CONST.DEFAULT_CHIPS);
      setText('recKey', '미리보기');
      previewNotice('recGrid');
      return;
    }

    /*
     */

    // 서버 데이터 한 번에
    Api.call('getInitData', [],
      function(d) {
        if (!d) { Init.loadIndividually(); return; }

        Init.applyPopular(d.popular);

        if (d.daily) {
          if (d.daily.keywords && d.daily.keywords.length) Rec.keywords = d.daily.keywords;
          Rec.show(d.daily);
        } else Rec.load();

        if (d.monthly) Monthly.show(d.monthly);

        // 홈 핫딜은 /api/init 의 legacy priceDrop 이 아니라 실제 Hot Deal 엔진을 쓴다.
        // 정상 init 경로에서도 반드시 별도 로드해야 한다.
        Drop.load();
      },
      function() { Init.loadIndividually(); }
    );

    ForYou.load();
    HistRec.load();    // ★ 최근 검색 기반 추천
    ExternalHot.load();

    Init.bindHistory();
    Init.openDeepLink();
  },

  /*
   * 상품 딥링크 ?p={productId} (2026-09-02).
   *
   * 서버 렌더 상품 페이지(/p/{id})의 "SEOSA에서 가격 추이 보기" 와 공유 링크가
   * 여기로 온다. 상품 하나를 받아 가격 모달을 연다. 실패하면 조용히 홈이다 —
   * 링크 하나 때문에 첫 화면이 깨지면 안 된다.
   */
  openDeepLink: function() {
    var pid = Url.param(location.search || '', 'p');
    if (!pid || !/^[0-9a-f]{1,64}$/i.test(pid)) return;
    fetch('/api/history?__route=product&pid=' + encodeURIComponent(pid))
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(d) {
        var p = d && d.product;
        if (!p || !p.title) return;
        AppState.products[productKey(p.title, p.mall, p.productId, p.vendorItemId)] = p;
        Modal.open(p);
      })
      .catch(function() {});
  },

  /**
   * 주소의 ?q= 를 검색 상태와 연결한다.
   *
   * 최초 진입: 주소에 검색어가 있으면 그대로 검색한다(공유 링크·새로고침).
   * 뒤로/앞으로: 주소를 따라 결과 화면과 홈을 오간다. 여기서 다시
   *              pushState 를 하면 히스토리가 무한히 쌓이므로 fromUrl 을 넘긴다.
   */
  bindHistory: function() {
    var initial = Search.urlKeyword();
    if (initial) Search.run(initial, { fromUrl: true });

    window.addEventListener('popstate', function() {
      var kw = Search.urlKeyword();

      if (!kw) { Search.goHome({ fromUrl: true }); return; }

      /*
       * 검색어는 그대로고 필터·정렬만 달라진 경우 (필터를 걸었다가 뒤로 간 경우).
       * 다시 검색할 이유가 없다 — 이미 손에 있는 결과를 다시 거르기만 하면 된다.
       * Search.run 을 부르면 화면이 스켈레톤으로 한 번 비워졌다가 돌아와서,
       * 뒤로 가기가 새 페이지 로딩처럼 느껴진다.
       */
      if (kw === AppState.lastKeyword && AppState.results.length) {
        Search.readFacetsFromUrl();
        $$('.sort-btn').forEach(function(b) { b.classList.toggle('act', b.dataset.sort === AppState.sort); });
        $$('.filter-btn').forEach(function(b) { b.classList.toggle('act', b.dataset.mall === AppState.facets.mall); });
        Search.applyView({ fromUrl: true });
        return;
      }

      Search.run(kw, { fromUrl: true });
    });
  }
};

/**
 * 정책/안내 모달 관리
 */
/* ==================================================================
 *  히어로 캐러셀 (2026-09-16)
 *
 *  문구는 하나도 여기 없다. DOM 의 .hc-slide 를 순서대로 읽어 넘길 뿐이라
 *  배너를 추가·수정할 때 이 파일의 JS 는 건드리지 않는다(HTML 주석 참고).
 *
 *  ── 겹쳐 쌓기 전환 ────────────────────────────────────────────────
 *  네 장이 같은 grid 칸(1/1)에 겹쳐 있다. 넘길 때 나가는 장은 진행 방향의
 *  반대쪽으로, 들어오는 장은 진행 방향 쪽에서 들어온다. 들어오는 장을 먼저
 *  «애니메이션 없이» 바깥에 세워 두고(reflow 한 번) 그다음에 0 으로 민다 —
 *  이 두 단계를 나누지 않으면 브라우저가 시작 위치를 보지 못해 그냥 나타난다.
 *
 *  마지막 → 첫 장도 이 규칙을 그대로 타므로 복제 노드 없이 무한히 돈다.
 *
 *  ── 자동 넘김을 멈추는 경우 ──────────────────────────────────────
 *    · 마우스가 배너 위에 있을 때          (hover)
 *    · 키보드 포커스가 배너 안에 있을 때   (focusin)
 *    · 탭이 백그라운드일 때                (visibilitychange)
 *    · 배너가 화면 밖으로 나갔을 때        (IntersectionObserver)
 *    · 손가락이 배너에 닿아 있는 동안      (pointerdown)
 *    · 애니메이션 최소화를 요청한 사용자   (prefers-reduced-motion)
 *  사용자가 직접 넘기면 타이머를 리셋한다 — 방금 본 장이 곧바로 사라지지 않게.
 * ================================================================== */
var HeroCarousel = {
  root: null, slides: [], dots: [], live: null,
  cur: 0, timer: 0, interval: 5500,
  paused: { hover: false, focus: false, hidden: false, out: false, touch: false },
  reduced: false,

  init: function() {
    var root = $('heroCarousel');
    if (!root) return;
    var view = $('hcViewport');
    this.root = root;
    this.slides = view ? [].slice.call(view.querySelectorAll('.hc-slide')) : [];
    if (this.slides.length < 2) {
      // 슬라이드가 하나뿐이면 캐러셀이 아니다 — 컨트롤을 숨기고 그대로 둔다.
      if (this.slides[0]) this.slides[0].classList.add('on');
      ['hcPrev', 'hcNext', 'hcDots'].forEach(function(id) {
        var el = $(id); if (el) el.style.display = 'none';
      });
      return;
    }
    this.live = $('hcLive');
    var configuredInterval = parseInt(root.dataset.interval, 10);
    this.interval = configuredInterval > 0 ? Math.max(2500, configuredInterval) : 0;
    try {
      this.reduced = window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) { this.reduced = false; }

    this.buildDots();
    // 첫 장은 애니메이션 없이 제자리에 둔다(초기 표시 지연 없음).
    var self = this;
    this.slides.forEach(function(s, i) { self.place(s, i === 0 ? 0 : 1, false); });
    this.cur = 0;
    this.sync();
    this.bind();
    // 모바일 레이아웃은 첫 장만 보여 준다. 데스크톱에서 다른 장을 보고
    // 창 크기를 줄였을 때 aria-hidden/활성 상태가 어긋나지 않게 맞춘다.
    if (window.matchMedia) {
      var compact = window.matchMedia('(max-width:640px)');
      var resetCompact = function(e) {
        if (!e.matches) return;
        self.slides.forEach(function(s, i) { self.place(s, i === 0 ? 0 : 1, false); });
        self.cur = 0;
        self.sync();
      };
      if (compact.addEventListener) compact.addEventListener('change', resetCompact);
      else if (compact.addListener) compact.addListener(resetCompact);
      resetCompact(compact);
    }
    root.classList.add('ready');   // 화살표는 배선이 끝난 뒤에 보인다
    if (this.interval) this.play();
  },

  buildDots: function() {
    var box = $('hcDots');
    if (!box) return;
    var self = this;
    this.dots = this.slides.map(function(s, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'hc-dot';
      var label = s.dataset.label || (i + 1) + '번';
      b.setAttribute('aria-label', (i + 1) + '번 배너 · ' + label);
      b.addEventListener('click', function() { self.user(i); });
      box.appendChild(b);
      return b;
    });
  },

  /* pos: -1 왼쪽 밖 · 0 제자리 · 1 오른쪽 밖 */
  place: function(el, pos, animate) {
    if (!animate) el.style.transition = 'none';
    el.style.transform = 'translateX(' + (pos * 100) + '%)';
    el.style.opacity = pos === 0 ? '1' : '0';
    el.classList.toggle('on', pos === 0);
    /*
     * 보이지 않는 장은 스크린리더에서도 없는 것으로 친다. 이게 없으면
     * 네 장이 한꺼번에 읽혀 어디를 듣고 있는지 알 수 없다.
     * (visibility:hidden 이라 탭 순서에서는 CSS 가 이미 빼 준다)
     */
    el.setAttribute('aria-hidden', pos === 0 ? 'false' : 'true');
    if (!animate) {
      void el.offsetWidth;          // 시작 위치를 브라우저에 확정시킨다
      el.style.transition = '';
    }
  },

  go: function(next, dir) {
    var n = this.slides.length;
    if (!n) return;
    next = ((next % n) + n) % n;    // 무한 loop — 음수도 감싼다
    // 모바일에선 첫 장만 렌더하므로 숨겨진 장으로 넘어가지 않는다.
    if (window.matchMedia && window.matchMedia('(max-width:640px)').matches) next = 0;
    if (next === this.cur) return;
    var from = this.slides[this.cur], to = this.slides[next];
    this.place(to, dir > 0 ? 1 : -1, false);   // 들어올 쪽에 세워 두고
    this.place(from, dir > 0 ? -1 : 1, true);  // 나가는 장을 민다
    this.place(to, 0, true);                   // 들어오는 장을 제자리로
    this.cur = next;
    this.sync();
  },

  sync: function() {
    var self = this;
    this.dots.forEach(function(d, i) {
      if (i === self.cur) d.setAttribute('aria-current', 'true');
      else d.removeAttribute('aria-current');
    });
    if (this.live) {
      var s = this.slides[this.cur];
      this.live.textContent = '배너 ' + (this.cur + 1) + ' / ' + this.slides.length
        + (s && s.dataset.label ? ' · ' + s.dataset.label : '');
    }
  },

  next: function() { this.go(this.cur + 1, 1); },
  prev: function() { this.go(this.cur - 1, -1); },

  /** 사용자가 직접 넘긴 경우 — 타이머를 처음부터 다시 센다. */
  user: function(i) {
    var dir = i === this.cur ? 1 : (i > this.cur ? 1 : -1);
    // 끝에서 끝으로 건너뛸 때도 «가까운 쪽» 방향으로 움직이게 한다.
    if (Math.abs(i - this.cur) > this.slides.length / 2) dir = -dir;
    this.go(i, dir);
    this.play();
  },

  play: function() {
    clearInterval(this.timer);
    this.timer = 0;
    if (!this.interval) return;
    if (this.reduced) return;       // 애니메이션 최소화 요청 — 자동 넘김 없음
    var p = this.paused;
    if (p.hover || p.focus || p.hidden || p.out || p.touch) return;
    var self = this;
    this.timer = setInterval(function() { self.next(); }, this.interval);
  },

  pause: function(key, on) {
    if (this.paused[key] === on) return;
    this.paused[key] = on;
    this.play();
  },

  bind: function() {
    var self = this, root = this.root;
    var prev = $('hcPrev'), next = $('hcNext');
    if (prev) prev.addEventListener('click', function() { self.prev(); self.play(); });
    if (next) next.addEventListener('click', function() { self.next(); self.play(); });

    root.addEventListener('mouseenter', function() { self.pause('hover', true); });
    root.addEventListener('mouseleave', function() { self.pause('hover', false); });
    root.addEventListener('focusin',  function() { self.pause('focus', true); });
    root.addEventListener('focusout', function(e) {
      if (!root.contains(e.relatedTarget)) self.pause('focus', false);
    });

    document.addEventListener('visibilitychange', function() {
      self.pause('hidden', document.hidden);
    });

    // 화면 밖으로 나간 배너를 계속 넘기는 것은 그냥 낭비다.
    if (window.IntersectionObserver) {
      new IntersectionObserver(function(entries) {
        entries.forEach(function(en) { self.pause('out', !en.isIntersecting); });
      }, { threshold: 0.2 }).observe(root);
    }

    /*
     * 키보드 — 좌우 화살표로 넘긴다. 입력 중인 칸에서는 가로채지 않는다.
     * 버튼(화살표·점)의 Enter/Space 는 <button> 이라 브라우저가 처리한다.
     */
    root.addEventListener('keydown', function(e) {
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); self.next(); self.play(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); self.prev(); self.play(); }
    });

    this.bindSwipe();
  },

  /*
   * 모바일 스와이프.
   *
   * CSS 의 touch-action:pan-y 가 세로 스크롤을 브라우저에 맡기므로 여기서는
   * 가로 제스처만 본다. preventDefault 를 부르지 않는다 — 페이지 좌우 스크롤이
   * 생기지 않게 하는 것은 .hc-viewport 의 overflow:hidden 과 touch-action 이다.
   */
  bindSwipe: function() {
    var self = this, view = $('hcViewport');
    if (!view || !window.PointerEvent) return;
    var x0 = 0, y0 = 0, id = null, live = false;
    view.addEventListener('pointerdown', function(e) {
      if (e.pointerType === 'mouse') return;   // 마우스 드래그는 스와이프가 아니다
      id = e.pointerId; x0 = e.clientX; y0 = e.clientY; live = true;
      self.pause('touch', true);
    });
    var end = function(e) {
      if (!live || e.pointerId !== id) return;
      live = false;
      var dx = e.clientX - x0, dy = e.clientY - y0;
      // 가로 이동이 세로보다 확실히 클 때만 넘긴다(세로 스크롤 오인 방지).
      if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) self.next(); else self.prev();
      }
      self.pause('touch', false);
      self.play();
    };
    view.addEventListener('pointerup', end);
    view.addEventListener('pointercancel', function(e) {
      if (!live || e.pointerId !== id) return;
      live = false; self.pause('touch', false); self.play();
    });
  }
};

var Policy = {
  openPrivacy: function() {
    var o = $('privacyOverlay');
    if (o) o.style.display = 'flex';
  },
  closePrivacy: function() {
    var o = $('privacyOverlay');
    if (o) o.style.display = 'none';
  },
  openTerms: function() {
    var o = $('termsOverlay');
    if (o) o.style.display = 'flex';
  },
  closeTerms: function() {
    var o = $('termsOverlay');
    if (o) o.style.display = 'none';
  },

  openBusiness: function() {
    var o = $('businessOverlay');
    if (o) o.style.display = 'flex';
  },
  closeBusiness: function() {
    var o = $('businessOverlay');
    if (o) o.style.display = 'none';
  },

  /*
   * 참전용사 지원 — 히어로 4번 슬라이드의 「취지 보기」.
   *
   * ★ display 만 바꾸지 않고 .open 도 함께 준다. .overlay 는 기본값이
   *   opacity:0 · visibility:hidden 이고 보이게 하는 것은 .open 이다.
   *   display:flex 한 줄만으로는 화면에 아무것도 나타나지 않는다.
   */
  openVeteran: function() {
    var o = $('veteranOverlay');
    if (!o) return;
    o.style.display = 'flex';
    void o.offsetWidth;            // 전환이 보이도록 한 프레임 확정
    o.classList.add('open');
    var c = o.querySelector('.modal-close');
    if (c) c.focus();
  },
  closeVeteran: function() {
    var o = $('veteranOverlay');
    if (!o) return;
    o.classList.remove('open');
    setTimeout(function() { if (!o.classList.contains('open')) o.style.display = 'none'; }, 300);
  }
};

// 정책 모달 닫기 버튼 바인딩
document.addEventListener('click', function(e) {
  if (e.target.dataset.act === 'close-privacy') Policy.closePrivacy();
  if (e.target.dataset.act === 'close-terms') Policy.closeTerms();
  if (e.target.dataset.act === 'close-business') Policy.closeBusiness();
  // 오버레이 클릭으로 닫기
  if (e.target.id === 'privacyOverlay') Policy.closePrivacy();
  if (e.target.id === 'termsOverlay') Policy.closeTerms();
  if (e.target.id === 'businessOverlay') Policy.closeBusiness();
}, true);

Anchor.init();
Init.run();