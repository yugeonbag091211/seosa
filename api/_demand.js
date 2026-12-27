'use strict';
/*
 * 사람들이 찾는 상품부터 — 가격 수집 순서에 쓰는 수요 신호 (2026-12-26).
 *
 * 하루에 부를 수 있는 쿠팡 검색은 정해져 있고 대상은 그보다 훨씬 많다. 그런데 «지금 사도 돼요?» 에
 * 답하려면 그 상품의 기록이 닷새는 있어야 한다. 사람들이 실제로 찾는 상품의 기록이 비면 판정도 빈다.
 *
 *   ① keywords  하루 첫 실행이 한 번씩 검색해, 처음 보는 인기 상품을 카탈로그에 올린다
 *   ② weigher   같은 값이면 알림이 걸린 상품 · 인기 검색어의 상품을 먼저 부른다
 *
 * 호출 총량 · 속도 · 상품을 알아보는 규칙은 바꾸지 않는다. 순서만 바꾼다.
 */

/** 알림을 걸어 둔 상품은 값을 못 보면 약속을 어긴다. 인기 상품은 그다음이다. */
const WEIGHT = Object.freeze({ watched: 4, popular: 2, other: 1 });
/** 하루에 새로 검색해 볼 검색어 수. 응답은 그날 다시 쓰므로 뒤의 수집과 겹쳐도 호출이 늘지 않는다. */
const KEYWORD_MAX = 40;
const STATS_ROWS = 30;
const WATCHED_ROWS = 1000;

const norm = s => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();

/** 사람들이 친 검색어(많은 순) → 모자라면 카테고리 대표 검색어. 겹치는 말은 한 번만. */
function keywordList(stats, max = KEYWORD_MAX) {
  const { isValidSuggestion } = require('./_search');
  const { CATEGORIES } = require('./_seo');
  const out = [], seen = new Set();
  [...(stats || []).map(r => r && r.keyword).filter(k => k && isValidSuggestion(k)), ...CATEGORIES.map(c => c.keywords[0])].forEach(k => {
    if (out.length >= max || seen.has(norm(k))) return;
    seen.add(norm(k));
    out.push(String(k).trim());
  });
  return out;
}

/** 수요 신호를 읽는다. 하나를 못 읽어도 수집은 그대로 돈다. max = 새로 검색해 볼 검색어 수. */
async function load(db, max = KEYWORD_MAX) {
  const read = async (what, q) => {
    try {
      const { data, error } = await q();
      if (error) throw new Error(error.message);
      return data || [];
    } catch (e) {
      console.warn(`[수요] ${what} 조회 실패(없는 것으로 두고 진행): ${e.message}`);
      return [];
    }
  };
  const [stats, alerts] = await Promise.all([
    read('인기 검색어', () => db.from('search_stats').select('keyword, count').order('count', { ascending: false }).limit(STATS_ROWS)),
    read('대기 중인 알림', () => db.from('alerts').select('product_id').eq('sent', false).limit(WATCHED_ROWS))
  ]);
  const all = keywordList(stats);
  return { keywords: all.slice(0, max), popular: new Set(all.map(norm)), watched: new Set(alerts.map(a => String(a.product_id || '')).filter(Boolean)) };
}

/** 상품 행 → 순서에 곱하는 값 (1 이면 예전과 같다). */
function weigher(d) {
  if (!d) return () => WEIGHT.other;
  return row => (d.watched.has(String(row.product_id)) ? WEIGHT.watched : d.popular.has(norm(row.keyword)) ? WEIGHT.popular : WEIGHT.other);
}

/**
 * 인기 검색어를 한 번씩 검색해 «처음 보는» 상품만 저장한다.
 * 이미 아는 상품은 건드리지 않는다 — 그 가격은 수집기가 옵션까지 맞춰 보고 저장한다.
 * @param {string[]} keywords
 * @param {{search:(kw:string)=>Promise<{ok:boolean,items:Array}>, known:(ids:string[])=>Promise<string[]>, save:(kw:string,items:Array)=>Promise<object>, stop?:()=>boolean}} deps
 */
async function discover(keywords, deps) {
  const { matchesKeyword, keywordTokens } = require('./_shop');
  const out = { searched: 0, found: 0, saved: 0 };
  for (const kw of keywords || []) {
    if (deps.stop && deps.stop()) break;
    const r = await deps.search(kw);
    if (!r || !r.ok) continue;
    out.searched++;
    const items = (r.items || []).filter(it => it.productId && matchesKeyword(keywordTokens(kw), it.title));
    if (!items.length) continue;
    try {
      const known = new Set((await deps.known(items.map(it => String(it.productId)))).map(String));
      const fresh = items.filter(it => !known.has(String(it.productId)));
      if (!fresh.length) continue;
      out.found += fresh.length;
      out.saved += Number((await deps.save(kw, fresh)).saved) || 0;
    } catch (e) {
      console.warn(`[수요] '${kw}' 새 상품 저장 실패(수집은 계속): ${e.message}`);
    }
  }
  return out;
}

module.exports = { load, weigher, discover, keywordList, WEIGHT, KEYWORD_MAX };
