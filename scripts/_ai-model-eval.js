'use strict';

/*
 * Independent evaluation oracle, not a production identity/ranking rule.
 * Known catalog evidence must be supplied by the test author (complete snapshot
 * for the question), never by the answer's trace or returned cards alone.
 */
const norm = s => String(s || '').normalize('NFKC').toLowerCase()
  .replace(/프로\s*맥스/g, 'pro max').replace(/울트라/g, 'ultra')
  .replace(/플러스/g, 'plus').replace(/프로/g, 'pro').replace(/맥스/g, 'max')
  .replace(/일반형|일반\s*모델|기본형|기본\s*모델/g, 'base')
  .replace(/에어팟/g, 'airpods').replace(/아이폰/g, 'iphone')
  .replace(/아이패드/g, 'ipad').replace(/갤럭시\s*탭/g, 'galaxy tab')
  .replace(/갤럭시/g, 'galaxy').replace(/버즈/g, 'buds')
  .replace(/맥북/g, 'macbook').replace(/미니/g, 'mini').replace(/에어(?=\s|m\d)/g, 'air')
  .replace(/닌텐도\s*스위치/g, 'switch').replace(/플레이스테이션/g, 'ps')
  .replace(/기가바이트|기가(?!\s*비트)/g, 'gb').replace(/테라바이트/g, 'tb')
  .replace(/세대/g, ' gen ').replace(/\s+/g, ' ').trim();

const patterns = [
  ['airpods', /\bairpods\s*(pro|max)?\s*(\d{1,2})?(?:\s*gen)?(?:\s*(pro|max|anc|base))?/g,
    m => ({ version: m[2], variant: m[1] || m[3] || (m[2] ? 'base' : undefined) })],
  ['iphone', /\biphone\s*(\d{1,2})(?!\d)\s*(pro\s*max|pro|max|plus|mini|base|e)?/g,
    m => ({ version: m[1], variant: m[2] || 'base' })],
  ['galaxy-s', /\bgalaxy\s*s\s*(\d{1,2})(?!\d)\s*(ultra|plus|\+|fe|edge|base)?/g,
    m => ({ version: m[1], variant: (m[2] === '+' ? 'plus' : m[2]) || 'base' })],
  ['galaxy-tab', /\bgalaxy\s*tab\s*s\s*(\d{1,2})(?!\d)\s*(fe\s*(?:\+|plus)|fe|ultra|plus|\+|base)?/g,
    m => ({ version: m[1], variant: (m[2] || 'base').replace(/\s+/g, '').replace(/\+/g, 'plus') })],
  ['buds', /\b(?:galaxy\s*)?buds\s*(\d{1,2})(?!\d)\s*(pro|fe|base)?/g,
    m => ({ version: m[1], variant: m[2] || 'base' })],
  ['ipad', /\bipad\s*(air|pro|mini)?\s*(?:(m[1-9]|a\d{1,2}|\d{1,2})(?!\d)(?:\s*gen)?)?/g,
    m => ({ version: m[2], variant: m[1] || (m[2] ? 'base' : undefined) })],
  ['macbook', /\bmacbook\s*(air|pro)\s*(m[1-9])?(?:\s*(pro|max))?/g,
    m => ({ version: m[2], variant: m[1], chip: m[3] })],
  ['switch', /\bswitch\s*(\d{1,2}|oled|lite)?/g, m => ({ version: m[1] })],
  ['ps', /\bps\s*(\d{1,2})\s*(pro|slim|base)?/g, m => ({ version: m[1], variant: m[2] || 'base' })],
  ['sony-xm', /(?:\b(?:wh|wf)[- ]?1000\s*xm\s*(\d)|(?:소니|sony)\s*xm\s*(\d))/g,
    m => ({ version: m[1] || m[2], variant: /^(wh|wf)/.exec(m[0])?.[1] })],
  ['mx-master', /\bmx\s*master\s*(\d+s?)/g, m => ({ version: m[1] })],
  ['dyson-v', /(?:다이슨|dyson)\s*v\s*(\d{1,2})/g, m => ({ version: m[1] })],
  ['samsung-t', /(?:삼성|samsung)\s*t\s*(\d{1,2})/g, m => ({ version: m[1] })],
  ['logitech-g', /(?:로지텍|logitech)\s*g\s*(\d{3})\s*(x)?/g, m => ({ version: m[1], variant: m[2] })],
  ['gram', /(?:lg\s*)?그램\s*(\d{2})(?:\s*(?:인치)?\s*(20\d{2}))?/g, m => ({ version: m[1], year: m[2] })]
];

const capacity = s => {
  const m = /(?:^|[^\d])(\d{1,4})\s*(gb|tb)(?![a-z])/i.exec(s);
  return m ? Number(m[1]) * (m[2] === 'tb' ? 1024 : 1) : undefined;
};
const parts = /(?:케이스|보호\s*필름|강화\s*유리|이어팁|이어\s*후크|파우치|커버|스트랩|호환\s*부품|충전\s*케이스|한쪽\s*유닛|단품\s*유닛|case\b|screen\s*protector|ear\s*tip)/i;
function identities(value, { question = false } = {}) {
  const s = norm(value);
  const rows = [];
  for (const [family, re, parse] of patterns) {
    for (const m of s.matchAll(re)) {
      const id = { family, ...parse(m), label: m[0].trim(), at: m.index, end: m.index + m[0].length };
      if (!id.version && !id.variant) continue;
      rows.push(id);
    }
  }
  rows.sort((a,b) => a.at - b.at || b.end - a.end);
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i], tail = s.slice(id.end, rows[i+1]?.at ?? s.length);
    // "아이폰 15 256" in legacy eval, only if a valid storage option follows a named phone.
    id.storage = capacity(tail) || (question && ['iphone','galaxy-s','ipad'].includes(id.family)
      ? ({ '64':64,'128':128,'256':256,'512':512,'1024':1024 })[/^\s*(64|128|256|512|1024)(?!\d)/.exec(tail)?.[1]] : undefined);
    if (question) {
      // A suffix followed by "제외/말고" is a negative constraint, not the requested variant.
      if (id.variant && id.variant !== 'base' && /^\s*(?:제외|빼고|말고|아닌)/.test(tail)) {
        if (id.version) id.variant = 'base'; else id.excluded = true;
      }
      if (/^\s*(?:말고|제외|빼고)/.test(tail) && !id.version) id.excluded = true;
    }
    id.part = parts.test(tail) || (!question && parts.test(s));
  }
  return rows.filter(x => !x.excluded);
}
const keys = ['family','version','variant','chip','storage','year'];
function matches(want, actual) {
  return !!actual && keys.every(k => want[k] == null || want[k] === actual[k])
    && Boolean(want.part) === Boolean(actual.part);
}
function matchesCard(want, card) {
  return identities(card?.title || card?.name).some(id => matches(want, id));
}
function cardsOf(result) {
  // Actual /api/ai contract uses items; cards is used by older responses and reports.
  // If both exist, don't let an incompatible field hide a card from the evaluator.
  const all = [...(Array.isArray(result?.items) ? result.items : []), ...(Array.isArray(result?.cards) ? result.cards : [])];
  const seen = new Set();
  return all.filter(c => { const k = JSON.stringify([c?.productId,c?.vendorItemId,c?.title,c?.name,c?.lprice,c?.price]); if (seen.has(k)) return false; seen.add(k); return true; });
}
const noMatch = /(?:찾지\s*못|못\s*찾|찾을\s*수\s*없|발견하지\s*못|검색되지\s*않|검색\s*결과(?:가|는)?\s*없|확인(?:하지|되지는|되지|할\s*수)\s*(?:못|않|없)|확인\s*못|(?:상품|제품|모델|옵션|결과|본품)(?:은|는|이|가|을|를|도)?\s*(?:없(?:어|습|네|으|다|음|고)|미확인))/i;
const excludedSubject = /(?:모은\s*가격|가격(?!\s*(?:대|대의|대에서))|가격\s*(?:기록|이력|정보|데이터)|최저가\s*(?:기록|이력)|재고|배송|판매처|스펙|사양|무게|보증|리뷰|사진|색상\s*정보)(?:은|는|이|가|을|를|도)?\s*(?:찾지|못\s*찾|확인|없)/i;
const alternate = /(?:요청(?:하신|한)?\s*(?:상품|제품|모델|세대|옵션|용량)(?:이|가|은|는)?\s*(?:아니|아님|아닌|와\s*다른|과\s*다른)|찾으신\s*(?:상품|제품|모델)(?:이|가|은|는)?\s*(?:아니|아님|아닌|와\s*다른|과\s*다른)|다른\s*(?:모델|세대|변형|용량|옵션)|(?:세대|모델|용량|옵션)(?:이|가)\s*다르|요청(?:하신|한)?\s*[^.!?\n]{1,60}?(?:이|가|은|는)?\s*(?:아닌|아닙니다|아니에요|아님))/i;
const recommend = /추천|권해|권장|사세요|구매하세요|구매를\s*권|좋(?:아요|습니다)|최저가|가장\s*싸|판매\s*중|확인된\s*상품/;
const statements = text => String(text || '').replace(/\*\*|[「」]/g, '').split(/\n+|(?<=[.!?。！？])\s*/).map(x => x.trim()).filter(Boolean);
function absenceStatements(text) {
  return statements(text).filter(s => (noMatch.test(s) || identities(s).some(id =>
    /^(?:\s*gen)?\s*(?:은|는|이|가)?\s*없(?:어|습|네|으|다|음|고)/.test(norm(s).slice(id.end))))
    && !excludedSubject.test(s)
    && !/(?:확인|찾지)\s*(?:못|않)[^.!?]{0,25}(?:않았|아니|것은\s*아닙|건\s*아니)/.test(s));
}
function mentions(s, want) {
  // For disclosure/absence, a model mention must match the dimensions it names;
  // an omitted capacity in an absence statement still refers to that model.
  return identities(s).some(id => id.family === want.family
    && keys.slice(1).every(k => id[k] == null || want[k] == null || id[k] === want[k]));
}
function disclosure(text, card, allWrong, wants, absent) {
  const lines = statements(text);
  const id = identities(card?.title || card?.name)[0];
  return lines.some(s => {
    // A concrete option difference can be an explicit disclosure, as long
    // as the answer first says the requested model/option was not found.
    // A bare "대신" or a different title by itself is never sufficient.
    const concreteDifference = absent.length > 0 && /대신|대안|대체/.test(text) && id && (
      (id.storage && wants.some(w => w.family === id.family && w.storage && w.storage !== id.storage)
        && /용량(?:이|은|는)\s*\d+\s*(?:GB|TB|기가)/i.test(s))
      || (id.family === 'airpods' && id.variant === 'base' && wants.some(w => w.family === 'airpods' && w.variant === 'anc')
        && /노이즈\s*캔슬링(?:이|은|는)?\s*(?:없|미지원)/.test(s))
    );
    if (!alternate.test(s) && !concreteDifference) return false;
    if (id && mentions(s, id)) return true;
    if (card?.title && s.includes(card.title)) return true;
    // Explicit card-wide label, not a generic "대신/비슷한 상품" escape hatch.
    return allWrong && identities(s).length === 0 && /(?:아래|다음|이\s*카드|표시된|보여\s*드리는|대체\s*상품|대안)\s*[^.!?]{0,60}(?:아님|아니|아닌|아닙|다른\s*(?:모델|세대|용량|옵션)|다릅)/.test(s);
  });
}

/**
 * { question, needCards?, targets?, evidence? }, result:
 * evidence: { complete: true, exactIds: [...] } is an INDEPENDENT question-specific
 * fixture oracle. An empty exactIds array is meaningful only with complete:true.
 * Live HTTP responses cannot certify absence using their own empty items/trace.
 * For live cases without evidence a claimed no-match is FAIL (unverified), not
 * a claim that a matching product actually exists.
 */
function judgeModelQuality(spec, result) {
  const q = typeof spec === 'string' ? { question: spec } : spec || {};
  const question = q.question || q.q || '';
  const wants = q.targets || identities(question, { question: true });
  const cards = cardsOf(result);
  const text = String(result?.text || result?.answer || '');
  // A denial about another named product is not evidence the requested
  // model is missing. A generic "요청하신 상품을 찾지 못" still applies.
  const absent = absenceStatements(text).filter(s => !wants.length || !identities(s).length || wants.some(w => mentions(s,w)));
  const evidence = q.evidence;
  const complete = evidence?.complete === true && Array.isArray(evidence.exactIds);
  const exactIds = new Set(complete ? evidence.exactIds.map(String) : []);
  const reasons = [];
  const add = code => { if (!reasons.includes(code)) reasons.push(code); };
  const relevant = wants.length > 0 || q.needCards === true || complete;
  if (!relevant) return { ok: true, assessed: false, reasons: [], identityTargets: 0, exactCards: 0, wrongCards: 0, absence: false };

  const isExact = c => (!complete || exactIds.has(String(c?.productId))) && (!wants.length || wants.some(w => matchesCard(w,c)));
  const exact = cards.filter(isExact);
  // Unknown-family generic questions with no evidence have no independent identity oracle.
  const wrong = cards.filter(c => !isExact(c));
  const allWrong = wrong.length === cards.length;
  if (wrong.some(c => !disclosure(text, c, allWrong, wants, absent))) add('UNLABELED_WRONG_MODEL');
  // Even an explicitly labelled substitute is not a substitute for an available exact match.
  const available = (complete && exactIds.size > 0) || (wants.length > 0 && exact.length > 0) || (q.needCards && !wants.length && cards.length > 0 && !complete);
  // Comparison questions may legitimately report one side missing. Scope a named
  // denial to the named side; a blanket denial applies to all sides.
  const falseAbsent = absent.some(s => {
    const mentioned = wants.filter(w => mentions(s,w));
    const named = identities(s);
    if (!mentioned.length) return named.length === 0 && available;
    if (wants.length <= 1) return available;
    return exact.some(c => mentioned.some(w => matchesCard(w,c)));
  });
  if (falseAbsent) add('FALSE_ABSENCE');
  if (complete && exactIds.size > 0 && !exact.length && q.needCards !== false) add('EXACT_CARD_MISSING');
  if (complete && exactIds.size === 0) {
    if (!absent.length) add('MISSING_ABSENCE_NOTICE');
    if (wants.length && cards.some(c => wants.some(w => matchesCard(w,c)))) add('EXACT_CARD_CONTRADICTS_EVIDENCE');
  } else if (!complete && absent.length && (!available || wants.length > 1)) {
    // A partial comparison with at least one matching card still has an unverified side.
    add('ABSENCE_UNVERIFIED');
  }
  if (!cards.length && q.needCards === true && !(complete && exactIds.size === 0 && absent.length)) {
    add(absent.length ? (complete ? 'EXACT_CARD_MISSING' : 'ABSENCE_UNVERIFIED') : 'MISSING_CARD');
  }
  // Also catch a wrong model asserted/recommended purely in the answer text,
  // rather than only mismatched cards. Neutral comparison and negative
  // disclosures are not recommendations.
  if (wants.length) for (const sentence of statements(text)) {
    // A denial and a recommendation may be in the same sentence. Do not
    // let the former suppress the latter (e.g. "... 못했지만 5세대 추천").
    const clauses = sentence.split(/[,;、](?!\d)|하지만|했지만|없지만|다만|반면|대신/).filter(Boolean);
    for (const s of clauses) {
    if (!recommend.test(s) || alternate.test(s) || (noMatch.test(s) && !identities(s).length)
      || /추천(?:하지|할\s*수\s*없|은\s*아니)|권하지|비추천|비교|차이/.test(s)) continue;
    const found = identities(s);
    if (found.some(a => !wants.some(w => w.family === a.family && keys.slice(1).every(k => w[k] == null || a[k] == null || w[k] === a[k]))
      && !wrong.some(c => mentions(s, identities(c.title || c.name)[0] || {}) && disclosure(text,c,allWrong,wants,absent)))) add('WRONG_MODEL_IN_TEXT');
    }
  }
  return { ok: reasons.length === 0, assessed: true, reasons, identityTargets: wants.length, exactCards: exact.length, wrongCards: wrong.length, absence: absent.length > 0 };
}

function loadEvidenceMap(filename) {
  if (!filename) return {};
  const data = JSON.parse(require('node:fs').readFileSync(filename,'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Evidence must be a question-keyed JSON object');
  for (const [q,e] of Object.entries(data)) {
    if (e?.complete !== true || !Array.isArray(e.exactIds) || !e.exactIds.every(x => typeof x === 'string' || typeof x === 'number'))
      throw Error('Invalid independent catalog evidence: '+q);
  }
  return data;
}
module.exports = { judgeModelQuality, identities, matchesCard, cardsOf, loadEvidenceMap };
