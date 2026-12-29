#!/usr/bin/env node
'use strict';
/*
 * 사람들이 찾는 상품부터 모으기 (api/_demand.js · api/_collectplan.js). DB·네트워크 0회.
 *
 *   · 알림이 걸린 상품 · 인기 검색어의 상품이 먼저 불린다
 *   · 수요 신호가 없으면 순서가 예전과 한 자리도 다르지 않다
 *   · 처음 보는 상품만 저장한다. 이미 아는 상품은 옵션을 맞춰 보는 수집기에 맡긴다
 *   · 신호를 못 읽거나 쿠팡이 막혀도 수집은 멈추지 않는다
 */
const Demand = require('../api/_demand');
const Planner = require('../api/_collectplan');

let pass = 0, fail = 0;
const check = (cond, label, extra) => { if (cond) { pass++; console.log(`  PASS ${label}`); } else { fail++; console.log(`  FAIL ${label}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`); } };

const dayStartMs = Date.parse('2026-12-26T00:00:00+09:00');
const row = (id, keyword, ageDays) => ({ product_id: String(id), keyword, collected_at: new Date(dayStartMs - ageDays * 86400000).toISOString() });
const signal = (popular, watched) => ({ popular: new Set(popular.map(k => k.replace(/\s+/g, '').toLowerCase())), watched: new Set(watched) });
const ctx = extra => ({ mall: '쿠팡', date: '2026-12-26', dayStartMs, tierOf: () => 'daily', limit: 10, ...extra });

(async () => {
  console.log('\n[1. 무엇이 인기인가]');
  {
    const k = Demand.keywordList([{ keyword: '무선 이어폰' }, { keyword: '무선이어폰' }, { keyword: 'https://a.com' }, { keyword: 'ㅋㅋㅋㅋ' }, { keyword: '아이폰' }]);
    check(k[0] === '무선 이어폰' && k[1] === '아이폰' && k.length === Demand.KEYWORD_MAX, '사람들이 친 말이 먼저, 모자라면 카테고리 대표 검색어', k.slice(0, 4));
    check(new Set(k.map(x => x.replace(/\s+/g, ''))).size === k.length && !k.some(x => /http|ㅋ/.test(x)), '겹치는 말 · 검색어가 아닌 말은 뺀다');
    const w = Demand.weigher(signal(['무선 이어폰'], ['7']));
    check(w(row(7, '무선 이어폰', 1)) === 4 && w(row(8, '무선이어폰', 1)) === 2 && w(row(9, '텐트', 1)) === 1, '알림 4 · 인기 2 · 나머지 1');
  }

  console.log('\n[2. 부르는 순서]');
  {
    const groups = [
      { kw: '가 드문 상품', rows: [row(1, '드문', 1)] },
      { kw: '나 인기 상품', rows: [row(2, '노트북', 1)] },
      { kw: '다 알림 상품', rows: [row(3, '드문', 1)] },
      { kw: '라 여러 상품', rows: [row(4, '드문', 1), row(5, '드문', 1), row(6, '드문', 1)] }
    ];
    const demandOf = Demand.weigher(signal(['노트북'], ['3']));
    const kws = c => Planner.orderGroups(groups, ctx(c)).map(g => g.kw[0]).join('');
    check(kws({ demandOf }) === '다라나가', '알림 → 여러 개를 한 번에 → 인기 → 나머지', kws({ demandOf }));
    check(kws({}) === kws({ demandOf: () => 1 }) && kws({})[0] === '라', '신호가 없으면 예전 순서 그대로', kws({}));
    const stale = { kw: '마 오래된 인기', rows: [row(9, '노트북', 60)] };
    check(Planner.orderGroups([...groups, stale], ctx({ demandOf })).length === 5, '빠지는 상품은 없다');
    const q = [{ q: 'a', rows: [row(1, '드문', 1)] }, { q: 'b', rows: [row(2, '노트북', 1)] }];
    check(Planner.orderRecoveryQueue(q, { mall: '쿠팡', dayStartMs, demandOf })[0].q === 'b' && Planner.orderRecoveryQueue(q, { mall: '쿠팡', dayStartMs })[0].q === 'a', '못 찾은 상품을 다시 찾을 때도 같다');
    const expected = Planner.orderGroups(groups, ctx({ demandOf })).reduce((n, g) => n + g.expected, 0);
    check(Math.abs(expected - Planner.orderGroups(groups, ctx({})).reduce((n, g) => n + g.expected, 0)) < 1e-9, '«몇 개를 얻을까» 예상치는 부풀리지 않는다');
  }

  console.log('\n[3. 처음 보는 인기 상품]');
  {
    const saved = [];
    const deps = {
      search: async kw => ({ ok: true, items: [{ productId: 1, title: kw + ' 아는 상품' }, { productId: 2, title: kw + ' 새 상품' }, { productId: 3, title: '전혀 다른 물건' }] }),
      known: async () => ['1'],
      save: async (kw, items) => { saved.push([kw, items.map(i => i.productId)]); return { saved: items.length }; }
    };
    const r = await Demand.discover(['노트북', '마우스'], deps);
    check(JSON.stringify(saved) === JSON.stringify([['노트북', [2]], ['마우스', [2]]]) && r.saved === 2, '아는 상품과 엉뚱한 상품은 저장하지 않는다', saved);
    let calls = 0;
    const blocked = await Demand.discover(['a1', 'b1', 'c1'], { ...deps, stop: () => calls >= 1, search: async () => { calls++; return { ok: false, items: [] }; } });
    check(calls === 1 && blocked.saved === 0, '쿠팡이 막히면 더 부르지 않는다', calls);
    const broken = await Demand.discover(['노트북', '마우스'], { ...deps, known: async () => { throw new Error('db'); } });
    check(broken.searched === 2 && broken.saved === 0, '아는 상품인지 확인하지 못하면 저장하지 않는다', broken);
  }

  console.log('\n[4. 신호를 읽는다]');
  {
    const db = answers => ({ from: t => { const q = { select: () => q, order: () => q, eq: () => q, limit: async () => { if (answers[t] instanceof Error) throw answers[t]; return answers[t]; } }; return q; } });
    const d = await Demand.load(db({ search_stats: { data: [{ keyword: '노트북', count: 3 }] }, alerts: { data: [{ product_id: '77' }, { product_id: '' }] } }), 2);
    check(d.keywords.length === 2 && d.keywords[0] === '노트북' && d.watched.size === 1 && d.watched.has('77') && d.popular.size > 2, '인기 검색어와 대기 중인 알림', [d.keywords, d.watched.size]);
    const bad = await Demand.load(db({ search_stats: new Error('down'), alerts: { error: { message: 'no column' } } }));
    check(bad.keywords.length > 0 && bad.watched.size === 0, '못 읽어도 카테고리 검색어로 계속한다');
  }
  console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
