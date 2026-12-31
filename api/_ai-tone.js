'use strict';
/*
 * 답의 글을 짧고 고르게 다듬는다. 뜻은 바꾸지 않는다.
 *
 * terse — 코드가 쓴 첫 줄에 이미 있는 말(그 상품의 값 · «기록이 하루뿐이라 판단하기 어렵다» · «다시 내려올지는 모른다»)을 덜어 낸다.
 *         지시문에 되풀이하지 말라고 적어 두었는데도 답 209개에서 67번 되풀이했다 (실제 GPT 시험 2026-12-29).
 *         첫 줄에 없는 말은 남긴다 — «더 싼 것도 있지만 그것은 기록이 하루뿐» 은 새로운 말이다.
 * soft  — «~합니다» 를 «~해요» 로 맞춘다. 첫 줄은 «~해요» 인데 뒤에서 «~어렵습니다» 라고 하는 답이 209개 가운데 38개였다.
 *
 * 둘 다 확실한 모양만 고치고, 모르는 모양은 그대로 둔다. 상품 이름(「…」) 안은 건드리지 않는다.
 */

/* ── 받침 ──────────────────────────────────────────────────────── */

const isHangul = ch => /^[가-힣]$/.test(ch || '');
const coda = ch => (isHangul(ch) ? (ch.charCodeAt(0) - 0xAC00) % 28 : 0);
const vowel = ch => Math.floor((ch.charCodeAt(0) - 0xAC00) / 28) % 21;
/** 앞말을 읽었을 때 받침으로 끝나나 — «12GB» 는 기가, «16L» 는 리터, «300g» 은 그램으로 읽는다. */
function closedSound(prev) {
  const s = String(prev || '').replace(/[)\]」'"’”]+$/, ''), ch = s.slice(-1);
  if (isHangul(ch)) return coda(ch) > 0;
  if (/\d\s*(?:kg|mg|g)$/i.test(s)) return true;
  if (/\d\s*(?:mm|cm|m|ml|l|gb|tb|mb|hz|khz|w|v|mah|k|%)$/i.test(s)) return false;
  return /[LMNR0136-8]$|[a-z](?:[lmn]|ng)$/.test(s);
}
const BE = prev => (closedSound(prev) ? '이에요' : '예요');

/* ── 첫 줄에 있는 말 ───────────────────────────────────────────── */

const LITTLE = '(?:하루|이틀|사흘|(?:한|두|세)\\s*(?:번|차례)|\\d+\\s*(?:일|건|회|번|개))';
const RECORD = '(?:(?:현재|아직|최근|지금까지)\\s*)?(?:(?:가격|최근|모은)\\s*)*기록(?:이|도|은)?\\s*(?:(?:(?:두|세|네)?\\s*(?:제품|상품|모델)|둘)\\s*(?:모두|다)\\s*)?(?:각각\\s*)?(?:아직\\s*)?';
const FEW = '(?:적|부족|짧|없|충분하지\\s*않|모자)';
/** 기록이 모자라다는 말 — 뒤에 «판단하기 어렵다» 가 따라올 때만 본다. */
const SCANT = `${RECORD}(?:${LITTLE}|${FEW})`;
/** 그 말만으로 기록이 모자라다는 뜻인 것. «기록이 5회 있어요» 는 아니다. */
const SCANT_ONLY = `${RECORD}(?:${LITTLE}\\s*(?:치|분)?\\s*(?:뿐|밖에|만)|${FEW})`;
/** 값이 좋은지 · 흐름이 어떤지 알기 어렵다는 말. */
const UNSURE = '(?:판단|단정|확인|평가|말|알|보|비교)(?:하|되)?(?:기|긴|기는|기가|이|은|는)?\\s*(?:아직\\s*)?(?:어려|어렵|이르|이릅|힘들|힘듭|일러)';
const THIN = /기록이\s*\d+일뿐|아직\s*모은\s*가격이\s*없|가격\s*기록이\s*아직\s*적/;
const PRICE_TALK = /가격|값|원|기록|낮|싸|저렴|내렸|내린|전에는|전보다/;
const JOINT = /(?:이\s*(?:상품|제품)도|(?:두|세)\s*(?:제품|상품)\s*모두|둘\s*다|모두)\s*$/;
/** 앞마디가 덧붙이는 말뿐인가 («두 제품 모두 » · «이 상품도 » · «다만 »). */
const LEAD_IN = /^(?:(?:다만|단|하지만|그리고|또|또한|아직|현재|지금은|그래도|참고로),?\s*)?(?:(?:(?:두|세|네|이|그|찾은|위|해당|추천)\s*)?(?:개\s*)?(?:제품|상품|모델|기기)(?:들)?(?:은|는|이|도|의)?(?:\s*모두)?,?\s*|둘\s*다\s*|모두\s*)?$/;
/** 문장이 빠진 자리에 홀로 남는 이음말. */
const LINK = /^(?:그래서|따라서|그러니|그러므로|그래도|그렇지만|하지만|그런데)\s*,?\s*/;

/** 코드가 쓴 상품 줄 («· 상품 이름 — 35,000원 · 지금 사도 좋아요»). 이름이 그대로 적혀 있어 손대지 않는다. */
const LISTED = /^\s*·/;

/** 앞마디를 문장으로 끝맺는 법. 여기 없으면 고치지 않는다. */
const CLOSE = [
  [/(있|없)(?:지만|으며|고|는데|으나),?\s*$/, '$1어요.'],
  [/(맞|좋|낮|높|많|작)(?:지만|으며|고|은데|으나),?\s*$/, '$1아요.'],
  [/(적|넓|길)(?:지만|으며|고|은데|으나),?\s*$/, '$1어요.'],
  [/(저렴|가능|충분|적합|비슷|유용|편리|무난|간편|다양|명확)(?:하지만|하며|하고|한데|하나),?\s*$/, '$1해요.'],
  [/다르(?:지만|며|고),?\s*$/, '달라요.'], [/(싸|비싸)(?:지만|며|고|나),?\s*$/, '$1요.'], [/크(?:지만|며|고|나),?\s*$/, '커요.']
];
const NOUN = /(원|개|권|장|팩|병|구성|색상|제품|상품|모델|용량|세트|타입|방식|크기|종류|브랜드|수준|인치|[A-Za-z0-9%」])(?:이지만|이며|이고|인데|이나|이라),?\s*$/;
/** @param {string[]} names  번호로 바꿔 둔 상품 이름들 («「0」이며» → «「0」이에요.» 의 이 · 가는 진짜 이름을 읽어 정한다) */
function closed(front, names) {
  const s = String(front || '').trim();
  if (!s) return null;
  for (const [re, to] of CLOSE) if (re.test(s)) return s.replace(re, to);
  const m = NOUN.exec(s);
  if (!m) return null;
  const stem = s.slice(0, m.index + m[1].length), at = /「(\d+)」$/.exec(stem);
  return `${stem}${BE(at ? names[+at[1]] : stem)}.`;
}

/**
 * 코드가 쓴 줄에 이미 있는 말을 덜어 낸다.
 * @param {string} text   모델이 쓴 글
 * @param {string} top    코드가 쓴 첫 줄들 («**「…」 추천해요. …**\n지금 26,900원이에요. 최근 두 달 가격 기록이 1일뿐이에요. …»)
 * @param {string} [aside] 코드가 덧붙인 줄 («「…」 7,900원이 더 싸지만, 가격 기록이 아직 적어요.»)
 */
function terse(text, top, aside) {
  const head = String(top || ''), body = String(text || '');
  if (!head || !body) return body;
  // 상품 이름은 번호로 바꿔 둔다 — 이름 안의 마침표에서 문장이 끊기지 않고, 이름의 낱말을 문장으로 읽지 않는다.
  const names = [], masked = body.replace(/「[^」]*」/g, m => `「${names.push(m) - 1}」`);
  const key = s => String(s || '').replace(/[\s「」]/g, '').toLowerCase().slice(0, 8);
  const lead = key((/「[^」]*」/.exec(head) || [''])[0]);
  const aboutOther = s => (s.match(/「\d+」/g) || []).some(m => key(names[+m.slice(1, -1)]) !== lead);

  const price = (/지금\s*([\d,]+)원|」\s*([\d,]+)원/.exec(head) || []).slice(1).find(Boolean) || '';
  const own = price.replace(/,/g, ',?');
  const thin = THIN.test(`${head}\n${aside || ''}`), lowest = /가장\s*싸요/.test(head), still = /값이\s*거의\s*그대로/.test(head), maybe = /다시\s*내려올지는?\s*확실하지\s*않/.test(head);
  const drops = (/(\d+)번\s*내렸/.exec(head) || [])[1];

  const cost = `(?:현재\\s*|지금\\s*|판매\\s*)?(?:가격|값)(?:은|는|이|도)?\\s*(?:현재\\s*|지금\\s*)?${own}원`;
  const ownOnly = new RegExp(`^${cost}(?:이에요|입니다|이고요)[.!]*$`), ownFirst = new RegExp(`^(?:(?:${cost}|${own}원)(?:이며|이고|이지만|인데),?|${own}원으로,)\\s*`), ownLast = new RegExp(`^(.*?),?\\s*${cost}(?:이에요|입니다)[.!]*$`), ownColon = new RegExp(`(요|다):\\s*${own}원(?:이에요|입니다)?[.!]*$`);
  const scantFirst = new RegExp(`^(.*?)${SCANT}[^.!?「」]*?${UNSURE}[가-힣]*고,?\\s*(?=\\S)`);
  const scantLast = [new RegExp(`${SCANT}[^.!?「」]*?${UNSURE}[^.!?「」]*[.!?]*$`), new RegExp(`${SCANT_ONLY}[^.!?「」,]{0,14}(?:요|다)[.!?]*$`)];

  const trim = raw => {
    let s = raw;
    // 1) 추천한 상품의 값
    if (own) {
      if (ownOnly.test(s)) return '';
      s = s.replace(ownFirst, '');
      const tail = aboutOther(s) ? null : ownLast.exec(s), done = tail && closed(tail[1], names);
      if (done) s = done; else if (!aboutOther(s)) s = s.replace(ownColon, '$1.');
    }
    // 2) 기록이 모자라다는 말. «…하루뿐이라 판단하기 어렵고, 구매 전 구성을 확인해 보세요» 는 뒷마디만 남긴다.
    if (thin) {
      const first = scantFirst.exec(s);
      if (first) {
        const rest = s.slice(first[0].length), done = closed(first[1].replace(JOINT, ''), names);
        if (LEAD_IN.test(first[1].trim())) s = rest; else if (done) s = `${done} ${rest}`;
      }
      const at = scantLast.map(re => { const m = re.exec(s); return m ? m.index : -1; }).filter(i => i >= 0).sort((a, b) => a - b)[0];
      if (at !== undefined) {
        const front = s.slice(0, at).trim(), done = closed(front.replace(JOINT, ''), names);
        if (LEAD_IN.test(front)) return '';
        if (done) s = done;
      }
    }
    // 3) «다시 내려올지는 확실하지 않아 …»
    if (maybe) {
      const again = /(?:(?:다시|더|또)\s*)?내려(?:올|갈)지(?:는|도|가)?\s*(?:확실하지\s*않|알\s*수\s*없|불확실|모르)[가-힣]*/.exec(s);
      if (again) {
        const front = s.slice(0, again.index).trim(), left = s.slice(again.index + again[0].length).replace(/^[,.!\s]+/, '');
        const kept = /^[^,]*(?:최저|평균|기록된)/.test(left) ? left : '', done = closed(front, names);
        if (!front || (!/「/.test(front) && PRICE_TALK.test(front))) return kept;
        if (done) s = [done, kept].filter(Boolean).join(' ');
      }
    }
    // 4) «최근 두 달 가운데 가장 낮은 수준이에요» · «최근 두 달 사이 5번 내렸어요» · «…, 최근 두 달 가격도 거의 변동이 없어요»
    if (lowest && /^(?:현재\s*)?(?:최근|지난)\s*(?:두\s*달|\d+\s*일)[^,.「」]{0,14}(?:가장|제일)\s*(?:낮|싼|싸|저렴)[^,.「」]{0,14}[.!]*$/.test(s)) return '';
    if (drops && !/「/.test(s) && new RegExp(`${drops}\\s*번\\s*(?:이나\\s*)?(?:내린|내렸|떨어|하락)`).test(s) && (s.match(/\d+/g) || []).every(d => d === drops)) return '';
    if (still && !aboutOther(s)) {
      const flat = /,?\s*(?:최근\s*)?(?:(?:두|한|세)\s*달|\d+\s*일)?\s*(?:동안|간|사이)?\s*(?:가격|값)(?:이|도|은)?\s*거의\s*(?:그대로|변하지\s*않|변동이?\s*없|일정)[가-힣]*[.!]*$/.exec(s);
      if (flat) { const front = s.slice(0, flat.index), done = closed(front, names); if (!front.trim()) return ''; if (done) s = done; }
    }
    return s;
  };

  const out = masked.split('\n').map(line => {
    if (!line.trim() || LISTED.test(line)) return line;
    let gone = false;
    return line.split(/(?<=[.!?])\s+(?=\S)/).map(raw => {
      const s = gone ? raw.replace(LINK, '') : raw, t = trim(s);
      gone = !t;
      return t;
    }).filter(Boolean).join(' ');
  }).join('\n');
  return out.replace(/「(\d+)」/g, (m, i) => names[i]).replace(/\n{3,}/g, '\n\n').trim();
}

/* ── 말끝 ──────────────────────────────────────────────────────── */

const LAST = '(?=[.!?:,\\s)」]|$)', START = '(?<=^|\\s)', AFTER = '(?<=[가-힣])';
/** ㅂ 받침이 바뀌는 말 («어렵습니다» → «어려워요»). 여기 없는 «입 · 잡 · 접 · 좁 …» 은 바뀌지 않는다. */
const B_WORDS = { 렵: '려워요', 쉽: '쉬워요', 볍: '벼워요', 겁: '거워요', 깝: '까워요', 덥: '더워요', 춥: '추워요', 껍: '꺼워요', 롭: '로워요', 럽: '러워요', 맙: '마워요', 둡: '두워요', 맵: '매워요', 갑: '가워요', 엽: '여워요', 랍: '라워요', 굽: '구워요', 돕: '도와요', 눕: '누워요' };
const ODD = { 듣: '들어요', 낫: '나아요', 그렇: '그래요', 이렇: '이래요' };
/** ㅎ 받침이 그대로인 말. 나머지(하얗 · 빨갛 …)는 모양이 바뀌므로 손대지 않는다. */
const H_WORDS = /[좋넣놓쌓닿낳]/;
/** «ㅂ니다» 로 끝나는 말 가운데 흔한 것. */
const SHORT = [
  ['아닙니다', '아니에요'], ['하십시오', '하세요'], ['(주|보|사|쓰|고르|가|두|마)십시오', '$1세요'],
  ['합니다', '해요'], ['됩니다', '돼요'], ['다릅니다', '달라요'], ['빠릅니다', '빨라요'], ['모릅니다', '몰라요'], ['고릅니다', '골라요'], ['오릅니다', '올라요'],
  ['비쌉니다', '비싸요'], [`${START}쌉니다`, '싸요'], [`${START}큽니다`, '커요'], [`${START}깁니다`, '길어요'], [`${START}팝니다`, '팔아요'], ['바랍니다', '바라요'], ['아픕니다', '아파요'], ['나쁩니다', '나빠요'], ['예쁩니다', '예뻐요'],
  [`${AFTER}립니다`, '려요'], [`${AFTER}집니다`, '져요'], [`${AFTER}깁니다`, '겨요'], [`${AFTER}킵니다`, '켜요'], [`${AFTER}힙니다`, '혀요'], ['듭니다', '들어요'], ['납니다', '나요'], ['갑니다', '가요'], ['옵니다', '와요'], ['줍니다', '줘요'], ['봅니다', '봐요'], ['씁니다', '써요'], ['둡니다', '둬요'], ['꿉니다', '꿔요'], ['냅니다', '내요'],
  [`${START}(보|줄|높|쓰|섞|쌓|놓|붙|덧붙|먹|녹|끓|덮|묶|모|기울|움직|망설|받아들|곁들)입니다`, '$1여요']
].map(([from, to]) => [new RegExp(from + LAST, 'g'), to]);

/**
 * «~합니다» 를 «~해요» 로. 상품 이름 안과 모르는 말은 그대로 둔다.
 * @param {string} text
 * @param {string[]} [titles]  목록의 상품 이름 — «엄마아빠의 청춘을 먹고 자랐습니다» 처럼 이름에 든 말을 고치지 않는다
 */
function soft(text, titles) {
  const body = String(text || '');
  if (!/니다|십시오/.test(body)) return body;
  const names = (titles || []).filter(t => /니다|십시오/.test(t)).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return body.split(new RegExp(`(「[^」]*」|^[ \\t]*·.*$${names.map(t => `|${t}`).join('')})`, 'm')).map((part, i, all) => {
    if (i % 2) return part;
    let s = part;
    for (const [re, to] of SHORT) s = s.replace(re, to);
    s = s.replace(new RegExp(`(그렇|이렇|[가-힣])습니다${LAST}`, 'g'), (m, w) => {
      if (ODD[w] || B_WORDS[w]) return ODD[w] || B_WORDS[w];
      const c = coda(w);
      if (!c || (c === 27 && !H_WORDS.test(w))) return m;
      // 있 · 했 · 겠 — ㅆ 받침은 모두 «어요». 그 밖에는 ㅏ · ㅑ · ㅗ 면 «아요».
      return w + (c !== 20 && [0, 2, 8].includes(vowel(w)) ? '아요' : '어요');
    });
    return s.replace(new RegExp(`입니다${LAST}`, 'g'), (m, at) => {
      const prev = at ? s.slice(Math.max(0, at - 8), at) : all[i - 1];
      return prev && /\S$/.test(prev) ? BE(prev) : m;
    });
  }).join('');
}

module.exports = { terse, soft };
