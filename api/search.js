const supabase = require('./_supabase');
const { searchAll, saveProducts, TODAY_PICKS } = require('./_shop');
const { attachTrust } = require('./_trust');
const { attachPriceChange } = require('./_facets');
const { applyCors, cachePublic, noStore, fail } = require('./_http');
const { guard } = require('./_ratelimit');
const SEARCH = require('./_search');
const { normalizeText, splitTokens, rankItems, sortByRelevance, suggestKeywords, productIntentContext } = SEARCH;
/*
 * 형태소 분석기(키위)는 이 파일에서만 불러온다. _search.js 자신은 이 모듈의
 * 존재를 모르고, setMorphProvider 로 함수만 전달받는다 — 그래야 ai.js·
 * cron.js 등 _search.js 를 쓰는 다른 함수들이 ~90MB 모델을 번들에 끌고
 * 들어가지 않는다 (api/_morph-analyzer.js 상단 설명 참고).
 */
const MorphAnalyzer = require('./_morph-analyzer');
const { filterPhysicalSearchResults } = require('./_physical-search-filter');
const { filterByProductType } = require('./_search-type-guard');
const { lookupProductKinds } = require('./_product-kind-store');
const { filterByCategory } = require('./_search-category-guard');
const { lookupCategories } = require('./_category-store');
const { sanitizeItemLinks } = require('./_affiliate');
const Canonical = require('./_canonicalconsumer');
const { summarizeSearchProvenance } = require('./_search-provenance');

const MAX_KEYWORD_LEN = 80;

/** 보정 후보를 만들 때 훑을 실제 검색어 수. */
const DICT_LIMIT = 80;

/**
 * 보정/대체 검색어의 재료.
 *
 * 새로 만들어내지 않는다. 우리가 실제로 가진 것만 쓴다.
 *   search_stats  — 사람들이 실제로 친 검색어
 *   products      — 실제로 수집된 상품이 있는 키워드
 *   TODAY_PICKS   — 코드에 박혀 있는 큐레이션 키워드
 *
 * 결과가 있을 때는 부르지 않는다 — 검색 한 번에 DB 조회를 늘릴 이유가 없다.
 */
async function loadKeywordDictionary() {
  const words = new Set(TODAY_PICKS);
  try {
    const [{ data: stats }, { data: prods }] = await Promise.all([
      supabase.from('search_stats').select('keyword').order('count', { ascending: false }).limit(DICT_LIMIT),
      supabase.from('products').select('keyword').limit(500)
    ]);
    (stats || []).forEach(r => { if (r.keyword) words.add(r.keyword); });
    (prods || []).forEach(r => { if (r.keyword) words.add(r.keyword); });
  } catch (e) {
    // 사전을 못 읽어도 검색 자체는 이미 끝났다. 제안만 못 할 뿐이다.
    console.warn(`[search] 보정 사전 조회 실패(제안 생략): ${e.message}`);
  }
  // 집계용 내부 키워드는 사용자에게 보여줄 말이 아니다.
  return [...words].filter(w => !/^__/.test(w));
}

/** 헤더에 실을 수 있게 만든다. 한글은 그대로 넣으면 헤더가 깨진다. */
function encodeList(list) {
  return (list || []).filter(Boolean).map(s => encodeURIComponent(s)).join('|');
}

/*
 * 검색 결과로 돌려줄 상품 수.
 *
 * 24로 올렸다가 되돌렸다. 쿠팡이 limit>10 요청을 rCode=400("limit is out of range")으로 거부해서,
 * 올리는 순간 검색이 0건이 된다 (_coupang.js FETCH_LIMIT 주석 참고).
 * 실제로 그 상태가 배포돼 프로덕션 검색이 잠시 깨졌다.
 *
 * 쿠팡 검색 API 의 limit 상한은 10 이다. 더 올리려면 쿠팡이 상한을 바꾼 뒤에.
 * 이 값만 올리면 소용없다 — 실제 요청 크기는 FETCH_LIMIT 이 정한다.
 */
// Coupang still caps a *single request* at 10. ADPICK already fetches
// 20 per request by default; use all of those verified search hits without
// increasing the number of external search requests.
const RESULT_LIMIT = 10;
const ADPICK_RESULT_LIMIT = 20;

async function handler(req, res) {
  if (!applyCors(req, res, 'public')) return;

  /*
   * 콜드스타트 방지용 "깨어있기" 핑.
   *
   * 왜 필요한가: 이 함수가 ~90MB 형태소 분석 모델을 들고 있다 보니 콜드스타트가
   * (measured) 1.5~2초 걸린다. 트래픽이 뜸하면 Vercel 이 이 함수를 재웠다가,
   * 다음 손님이 그 1.5~2초를 그대로 기다리게 된다. 그래서 몇 분마다 한 번씩
   * (.github/workflows/search-keep-warm.yml) 이 토큰만 확인하고 바로 끝나는
   * 요청을 보내 함수를 깨어있게 유지한다.
   *
   * 쿠팡 호출도 DB 쓰기도 레이트리밋도 거치지 않는다 — 진짜 검색과 절대
   * 섞이지 않도록 맨 위에서 분기한다. 토큰이 설정 안 돼 있으면(로컬 등)
   * 이 분기는 절대 타지 않는다.
   */
  const warmupToken = process.env.SEARCH_WARMUP_TOKEN;
  if (warmupToken && req.query && req.query.__warmup === warmupToken) {
    await MorphAnalyzer.ensureReady();
    return res.status(200).json({ warm: MorphAnalyzer.isReady() });
  }

  // 이 엔드포인트는 호출 한 번당 쿠팡 API를 호출하고 DB에도 쓴다.
  // 무제한으로 열어두면 외부 API 일일 쿼터와 DB 비용이 그대로 소진된다.
  if (!guard(req, res, { name: 'search', limit: 30, windowMs: 60 * 1000 })) return;

  const rawKeyword = ((req.query && req.query.keyword) || '').trim().slice(0, MAX_KEYWORD_LEN);
  if (!rawKeyword) return res.status(400).json({ error: '키워드 없음' });

  /*
   * 검색어 정리.
   *
   * 전각(ＬＧ)·대소문자·연속 공백만 정리한다. 띄어쓰기 자체는 건드리지 않는다 —
   * "무선 이어폰"에서 공백을 빼면 쿠팡이 주는 결과가 실제로 달라진다.
   * 여기서 하는 일은 같은 뜻의 표기가 서로 다른 캐시 항목을 만들지 않게 하는 것뿐이다.
   *
   * 화면과 집계에는 사용자가 친 그대로를 쓴다(rawKeyword).
   */
  const keyword = normalizeText(rawKeyword);

  /*
   * 글자다운 글자가 하나도 안 남았으면 검색하지 않는다.
   *
   * 2026-08-10 검증 중에 인코딩이 깨진 검색어("������Ʈ")가 그대로 들어왔다.
   * 그러면 세 가지가 한꺼번에 일어난다.
   *   1) 쿠팡 호출 1회를 그냥 쓴다 (쿼터는 하루치가 정해져 있다)
   *   2) 쿠팡이 검색어를 못 읽고 아무 인기상품 10건을 돌려준다
   *   3) 판단할 토큰이 없으니 관련도 필터도 통과해서 products 에 그대로 저장된다
   *      — 실제로 그렇게 9행이 들어갔다 (프라이팬·화장지·백팩…)
   *
   * 한글·영문·숫자가 하나도 없는 입력은 쿠팡에 물어봐도 의미가 없다.
   * 호출하기 전에 여기서 끊는다.
   */
  if (!splitTokens(keyword).length) {
    return res.status(400).json({ error: '검색어를 다시 입력해 주세요' });
  }

  /*
   * 콜드스타트 때만 실제로 모델을 로딩한다(1~2초). 이미 떠 있는 인스턴스면
   * 즉시 반환된다. 실패해도(모델 파일 문제 등) throw 하지 않으므로 검색
   * 자체는 항상 진행되고, 다만 "형태소 경계 인식" 보강만 빠진다.
   */
  await MorphAnalyzer.ensureReady();
  SEARCH.setMorphProvider(MorphAnalyzer.analyzeFlatSync);

  try {
    // 쿠팡은 _coupang.js를 거친다. 캐시가 신선하면 API 호출 0회로 끝난다.
    //
    // maxWaitMs는 "간격 대기를 얼마나 참을지"다. 0으로 두면 1초 안에 검색이
    // 두 번 들어오기만 해도 뒤쪽은 쿠팡 결과를 통째로 잃는다. 한 칸(약 1.2초)은
    // 기다리고, 그보다 더 밀리면(=앞에 여러 건이 쌓였으면) 기다리지 않고
    // 캐시 결과로 응답한다. 사용자를 무한정 세워두지 않는다.
    const result = await searchAll(keyword, {
      coupangLimit: RESULT_LIMIT,
      adpickLimit: ADPICK_RESULT_LIMIT,
      coupangOpts: { source: 'search', maxWaitMs: 1500 },
      /*
       * ADPICK 쪽에도 호출 주체를 붙인다 — 이름표뿐이고 동작은 그대로다.
       *
       * source 는 로그와 adpick_api_calls.source 에만 쓰인다. maxWaitMs 를
       * 함께 넣지 않는 것이 중요하다: 넣으면 대기 정책이 바뀐다. 여기서는
       * 기본값(0)을 그대로 두므로 이 줄 이전과 호출 동작이 한 자리도 다르지
       * 않다. 이걸 안 붙이면 사이트 실시간 검색이 쓴 ADPICK 쿼터가 전부
       * source='unknown' 으로 뭉쳐서, "어느 경로가 쿼터를 썼나" 를 못 가른다.
       */
      adpickOpts: { source: 'search' }
    });

    /*
     * ★ 공급원이 전부 응답하지 못했으면 장애로 답한다 (2026-09-13 감사 후속 P2).
     *
     *   예전에는 쿠팡·ADPICK·캐시가 모두 실패해도 200 [] 이었다. 프론트는 그걸
     *   «검색 결과가 없어요» + 대체 검색어로 그렸고, 사용자는 상품이 없는 줄 알았다.
     *   503 이면 프론트 Api.call 이 오류 경로(«검색 중 오류가 났어요 · 다시 시도»)로 간다.
     *   캐시하지 않는다 — 복구된 뒤에도 장애 응답이 남으면 안 된다.
     */
    const {items, allItems, from, failed, errors} = result;
    if (failed) {
      noStore(res);
      res.setHeader('Retry-After', '30');
      res.setHeader('X-Seosa-Source', 'none');
      return fail(res, new Error(`검색 공급원 전면 실패: ${(errors || []).join(' | ')}`), {
        where: 'search', route: '/api/search', status: 503,
        message: '지금은 상품 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'
      });
    }

    await saveProducts(keyword, allItems || items, { from, source: 'search' });

    /*
     * 가격 신뢰도.
     *
     * 저장이 끝난 뒤에 붙인다 — 방금 저장한 오늘 관측까지 포함해서
     * 교차 확인 여부를 판단해야 화면과 DB 가 어긋나지 않는다.
     * from 을 넘기면 '방금 확인'과 '오래된 캐시'를 구분한다.
     */
    // guardPrice: 확인 전 급변(suspect)은 현재가로 내보내지 않는다 (_trust.attachTrust 주석).
    await attachTrust(items, { source: from, guardPrice: true });

    /*
     * "최근 가격 하락" 정보.
     *
     * 홈 시세판과 같은 뷰(price_drop_top) · 같은 기준(_price.plausibleDrop)이다.
     * 쿠팡 API 는 부르지 않는다 — Supabase 조회 1회만 늘어난다.
     * 실패해도 검색은 그대로 진행된다(하락 필터 버튼이 안 뜰 뿐이다).
     */
    await attachPriceChange(items);

    /*
     * 관련도 점수.
     *
     * ── 이 줄이 없어서 생긴 일 ──────────────────────────────────────
     *
     * 이 주석은 원래 "관련도(_search.rankItems 가 붙인 relevance) → 신뢰도 →
     * 가격 순" 이라고 적혀 있었는데, 정작 rankItems 를 부르는 곳이 없었다.
     * relevance 가 아무 상품에도 붙지 않으니 sortByRelevance 의 첫 비교는
     * 언제나 0 !== 0 (거짓) 이었고, 실제 순서는 신뢰도 → 가격 이었다.
     *
     * 즉 _search.js 가 막으려고 만들어진 문제가 그대로 살아 있었다.
     * 실측(2026-08-29, "LG전자 LG그램 14ZD95U"):
     *     4위  8,000원  파인피아 … 14ZD95U 보호필름
     *     5위  9,730원  LG 그램 충전기 아답터
     *     6위 42,500원  LG LP65WGC20P-EK  (아예 다른 제품)
     * "LG전자" 나 "그램" 토큰 하나만 걸려도 통과하는 _shop.matchesKeyword 를
     * 지나온 것들이다.
     *
     * ── 왜 버리지 않고 점수만 매기는가 ──────────────────────────────
     *
     * minScore: 0 이라 한 건도 떨어지지 않는다. 지금까지 보이던 상품이 갑자기
     * 사라지는 쪽이 섞여 보이는 쪽보다 나쁘고, 이 변경의 목적은 "무엇을 지울까"
     * 가 아니라 "무엇을 먼저 볼까" 이기 때문이다. 관련도가 낮은 것은 아래로
     * 내려갈 뿐 목록에는 남는다.
     */
    // rankItems normalizes text itself; retain original model separators so
    // SM-S942N is checked as a complete code, not only the S942N fragment.
    //
    // ★ "노트북" 같은 맨 기기명 검색에 크몽·인프런 강의가 섞여 최저가를
    //   왜곡하는 문제(PR #259, 2026-11-20)를 rankItems 전에 걷어낸다.
    //   "노트북 강의"·"노트북 거치대"처럼 다른 낱말이 더 붙으면 건드리지
    //   않는다 — _physical-search-filter.PHYSICAL_DEVICE_QUERIES 참고.
    const visibleItems = filterPhysicalSearchResults(rawKeyword, items);
    // ★ "마우스" 검색에 마우스패드·손목받침 같은 "부속"이 본품과 같은 자리에
    //   섞이는 문제(PR #261, 2026-11-20)를 여기서 걷어낸다. 저장(saveProducts)
    //   은 위에서 이미 원본 그대로 끝났으므로, 이 가드는 "화면에 무엇을 먼저
    //   보여줄까"만 바꾸고 DB에 쌓이는 값·홈 추천에는 손대지 않는다.
    //   _search-type-guard.filterByProductType 참고 (적용 실패 시 그대로 통과).
    const typeGuard = filterByProductType(rawKeyword, visibleItems);

    /*
     * ★ GPT 1회 분류 — 사전(ACCESSORY_TIER)에 없는 새 부속 단어를 잡는 두 번째
     *   안전망 (2026-11-25, 2026-11-25 배치 분리). "팜레스트"를 추가했던 것처럼
     *   사전은 계속 새 단어를 놓친다. 이건 그 사전을 매번 고치는 대신, 상품마다
     *   GPT에게 "본품이냐 부속이냐" 한 번 물어서 product_id 에 영구 캐싱해 둔
     *   값을 여기서 꺼내 쓴다.
     *
     *   ★ GPT 호출은 여기서 하지 않는다. 처음엔 모르는 상품을 만나면 이 자리에서
     *   바로 GPT에게 물어봤는데, 그러면 손님이 그 응답을 기다리는 동안 검색이
     *   1.8~2.9초 더 걸렸다(Codex 실측). 그래서 "GPT에게 묻고 저장"하는 일은
     *   따로 도는 배치 작업(scripts/classify-product-kinds-batch.js)으로
     *   옮겼고, 여기서는 그 작업이 이미 저장해 둔 값만 DB에서 읽는다
     *   (api/_product-kind-store.js 의 lookupProductKinds — 수십 ms 수준).
     *   아직 배치가 못 본 새 상품은 "모른다"로 남고 기존 사전 가드만 적용된다
     *   — 다음 배치 실행 때 분류되어 그 다음 검색부터 반영된다.
     *
     *   기본은 꺼져 있다(PRODUCT_KIND_CLASSIFY_ENABLED=1). 운영에서 확인한 뒤
     *   켜는 롤아웃 방식 — api/_coupang.js 의 COUPANG_CHANNEL_ROLLOUT 과 같은
     *   패턴이다. 켜져 있어도 시간 제한 안에 못 끝나면 그냥 건너뛴다 —
     *   이것 때문에 검색이 느려지거나 깨지지 않는다.
     */
    let kindFiltered = typeGuard.kept;
    if (process.env.PRODUCT_KIND_CLASSIFY_ENABLED === '1') {
      try {
        const kinds = await lookupProductKinds(
          typeGuard.kept.map(it => it.productId),
          { timeBudgetMs: Number(process.env.PRODUCT_KIND_CLASSIFY_BUDGET_MS) || 1200 }
        );
        if (kinds.size) {
          const wantsAccessory = (() => {
            try {
              return productIntentContext(rawKeyword, typeGuard.kept.map(it => String(it.title || ''))).intent
                === 'ACCESSORY_INTENT';
            } catch (e) { return false; }
          })();
          if (!wantsAccessory) {
            const kept = typeGuard.kept.filter(it => kinds.get(String(it.productId)) !== 'accessory');
            // 모두 걸러지면(가드 오판 가능성) 적용하지 않는다 — _search-type-guard.js와 같은 안전장치.
            if (kept.length) kindFiltered = kept;
          }
        }
      } catch (e) {
        console.warn(`[search:${rawKeyword}] GPT 분류 안전망 실패(생략하고 계속): ${e.message}`);
      }
    }

    /*
     * ★ 카테고리 안전망 (2026-11-26, PR #277) — "그래픽카드" 검색에 "트럼프카드"
     *   맨투맨이 글자만 겹쳐서(tokenQuality 조각 매칭) 섞여 들어온 사고의
     *   두 번째 방어선이다. 위 kindFiltered(본품/부속)와 똑같은 패턴: 상품마다
     *   GPT로 한 번 매긴 대분류 카테고리(products.category)를 배치가 미리
     *   저장해 두면, 여기서는 그 값만 읽는다(GPT 호출 없음, 수십 ms).
     *
     *   검색어의 "기대 카테고리"를 사전(QUERY_CATEGORY_HINTS)에서 못 찾거나
     *   상품의 카테고리를 아직 모르면 그대로 둔다 — 안전 기본값. 기본은 꺼져
     *   있다(SEARCH_CATEGORY_GUARD_ENABLED=1) — product_kind 와 같은 롤아웃
     *   방식이다.
     */
    let categoryFiltered = kindFiltered;
    if (process.env.SEARCH_CATEGORY_GUARD_ENABLED === '1') {
      try {
        const categories = await lookupCategories(
          kindFiltered.map(it => it.productId),
          { timeBudgetMs: Number(process.env.SEARCH_CATEGORY_GUARD_BUDGET_MS) || 1200 }
        );
        if (categories.size) {
          const guard2 = filterByCategory(rawKeyword, kindFiltered, categories);
          if (guard2.applied) categoryFiltered = guard2.kept;
        }
      } catch (e) {
        console.warn(`[search:${rawKeyword}] 카테고리 안전망 실패(생략하고 계속): ${e.message}`);
      }
    }

    const relevance = rankItems(rawKeyword, categoryFiltered, { minScore: 0 });

    /*
     * 순서.
     *
     * 관련도 → 가격 신뢰도 → (몰 우선순위를 반영한) 가격 순이다.
     * 신뢰도가 붙은 다음에 세워야 한다 — 그 전에 세우면 신뢰도는 아직 없다.
     *
     * 관련도가 다르면 가격은 아예 보지 않는다. "싸지만 내가 찾던 게 아닌
     * 상품"이 1위인 것은 최저가 비교 서비스에서 가장 하기 쉬운 실수다
     * (_search.sortByRelevance 주석 참고).
     */
    let ranked = sortByRelevance(relevance.items);
    // Opt-in public Search 2.0 beta: only the already fetched, sanitized
    // candidate order changes. All products, prices and original links survive.
    // Production default remains the legacy engine until a sealed quality gate passes.
    if (req.query && (req.query.engine === 'mini' || req.query.engine === 'mini21')) {
      noStore(res); // do not cache an experimental result under the default path
      let mode = 'fallback';
      try {
        const algorithm = req.query.engine === 'mini21'
          ? require('./_search21') : require('./_search2-mini');
        const result2 = algorithm.rerank(rawKeyword, ranked);
        ranked = result2.items;
        mode = result2.applied ? req.query.engine : 'fallback';
      } catch (err) {
        // Canary failure is nonfatal. Keep the original ranked list.
        console.warn('[search2-mini] fallback:', err && err.message);
      }
      res.setHeader('X-Seosa-Search-Engine', mode);
    }
    const canonicalConfig = Canonical.config();
    if (canonicalConfig.enabled && canonicalConfig.percent > 0) {
      // The active group state is read on every request so a suspension is immediate.
      noStore(res);
      ranked = await Canonical.collapseItems(ranked, { db: supabase, config: canonicalConfig });
    }

    /*
     * 결과가 없을 때만 보정/대체 검색어를 만든다.
     *
     * 결과가 있는데도 "혹시 이거였나요"를 들이밀면 멀쩡한 검색을 의심하게 만든다.
     * 그리고 사전 조회는 DB 를 두 번 더 읽는다 — 매 검색마다 낼 비용이 아니다.
     * 쿠팡 API 는 여기서 한 번도 더 부르지 않는다.
     */
    if (!ranked.length) {
      const dict = await loadKeywordDictionary();
      // excludeSelf: 결과가 0건인데 검색 로그에 그 말이 있다는 사실은
      // 그 말이 맞다는 근거가 아니다 (_search.suggestKeywords 주석 참고).
      const s = suggestKeywords(rawKeyword, dict, { excludeSelf: true });
      if (s.corrected) {
        res.setHeader('X-Seosa-Correct', encodeURIComponent(s.corrected));
        res.setHeader('X-Seosa-Correct-Kind', s.reason);
      }
      if (s.alternatives.length) {
        res.setHeader('X-Seosa-Suggest', encodeList(s.alternatives));
      }
    }

    /*
     * 이 가격이 어디서 왔는지 프론트에 알린다.
     *
     * api         — 방금 쿠팡에서 받아온 값
     * cache       — 6시간 이내 캐시 (사실상 현재가)
     * stale-cache — 쿠팡을 못 불러서 꺼낸 오래된 값
     * none        — 보여줄 게 없음
     *
     * 본문 형태(배열)를 바꾸면 프론트 전체를 같이 고쳐야 하므로 헤더로 내보낸다.
     * stale-cache 를 아무 표시 없이 보여주면 사용자는 클릭해서야 다른 가격을 본다.
     */
    const provenance = summarizeSearchProvenance(result, ranked);
    res.setHeader('X-Seosa-Source', provenance.source);
    if (provenance.blocked) res.setHeader('X-Seosa-Blocked', '1');
    if (provenance.partialStale) res.setHeader('X-Seosa-Partial-Stale', '1');
    if (provenance.partialResults) res.setHeader('X-Seosa-Partial-Results', '1');
    res.setHeader('Access-Control-Expose-Headers',
      'X-Seosa-Source, X-Seosa-Blocked, X-Seosa-Partial-Stale, X-Seosa-Partial-Results, X-Seosa-Correct, X-Seosa-Correct-Kind, X-Seosa-Suggest, X-Seosa-Search-Engine');

    // A single old-price listing or temporarily unavailable merchant is
    // enough to make the complete response ineligible for 5-minute Edge cache.
    if (provenance.edgeCacheSafe && !(canonicalConfig.enabled && canonicalConfig.percent > 0)
        && !(req.query && (req.query.engine === 'mini' || req.query.engine === 'mini21'))) {
      cachePublic(res, 300);
    } else {
      noStore(res);
    }
    // 구매 링크는 공통 관문(_affiliate)을 지난 값만 내보낸다. 저장(saveProducts)은 위에서 원본으로 끝났다.
    // 2026-12-02: ADPICK 상품은 DB 에 남은 것까지 내보내지 않는다.
    ranked = ranked.filter(it => !(it && it.mall === 'ADPICK'));
    res.json(sanitizeItemLinks(ranked));
  } catch (e) {
    // 내부 오류 문구(Supabase·쿠팡 메시지)는 로그에만 남긴다.
    fail(res, e, { where: 'search', route: '/api/search', message: '검색 중 오류가 났어요. 잠시 후 다시 시도해 주세요.' });
  }
}

module.exports = handler;
