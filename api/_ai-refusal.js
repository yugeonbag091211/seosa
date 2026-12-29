'use strict';
/*
 * 싫다고 한 이름과, 지나가며 말한 이름 (_ai-conditions.js 가 쓴다).
 *
 * «LG는 빼고» · «삼성은 싫어» · «다이슨은 추천하지 마» · «에어팟은 됐고» — 이름을 대고 싫다는 말이다.
 * 식별 규칙은 «LG 말고» 만 알아들어서, 나머지 말에서는 싫다는 회사를 찾는 회사로 읽고 그 회사 것만 보여 주었다
 * (965가지로 재니 676가지, 2026-12-28). 여기서 이름을 떼어 내고, 상품명에 그 이름이 다른 표기로 적힌 것까지 뺀다.
 *
 * «지금 LG 쓰는데 세탁기 추천해줘» 의 LG 는 찾는 회사가 아니다. 모델은 검색어에서 뺐는데 우리가 다시 붙이지 않게 한다.
 */

const B = require('./_ai-v32-brands');

/* ── 말투 ──────────────────────────────────────────────────────── */

const TURN_DOWN = (() => {
  // 식별 규칙도 아는 말.
  const out = '(?:말고|말구)(?:는|요)?|빼(?:고|구|곤|줘요?|자|면|서|\\s*(?:주|달|놓)[가-힣]*)?|뺀|제외(?:하[가-힣]*|\\s*해[가-힣]*|한|시[가-힣]*)?|아닌(?!\\s*(?:것|거)\\s*같)|아니고|아니라';
  const stop = '이외(?:에는?|의|엔)?|외(?:에는?|의|엔)|거르고|걸러[가-힣]*|피하[가-힣]*(?:\\s*싶[가-힣]*)?|피해[가-힣]*|제[끼껴][가-힣]*'
    + '|(?:추천|소개|언급|포함)\\s*(?:은|는|도)?\\s*하지\\s*(?:마|말|않)[가-힣]*|(?:추천해|소개해|보여|알려|골라|찾아|넣어)\\s*주지\\s*(?:마|말|않)[가-힣]*|(?:권하|넣|찾|고르)지\\s*(?:마|말|않)[가-힣]*'
    + '|추천\\s*안\\s*(?:해도|하셔도)\\s*[가-힣]*|사절|노노|ㄴㄴ+';
  // 아래 둘은 «LG는 별로야?» 처럼 물을 때도 쓴다. 물음표가 붙으면 싫다는 말이 아니다.
  const dislike = '(?:(?:사|쓰|보|고르)기(?:는|도|가)?\\s*)?싫(?!증|지|진|어할|(?:어하[는던]|은|다는)(?!데|\\s*편)|다고)[가-힣]*'
    + '|안\\s*(?:살래|살\\s*[거꺼겁][가-힣]*|사요?(?!\\s*(?:봤|보|본|도|면))|사고\\s*싶[가-힣]*|삼|쓸래|쓸\\s*[거꺼겁][가-힣]*|쓰고\\s*싶[가-힣]*|볼래)'
    + '|됐(?:어요?|고요?|음|습니다|거든[가-힣]*)|패스(?:할[가-힣]*|하[가-힣]*|해[가-힣]*|요)?|(?:살|쓸|구매할)\\s*(?:생각|마음|맘|의향)\\s*(?:이|은|도)?\\s*없[가-힣]*';
  const meh = '별로(?:야|다|임|예요|에요|이에요|고|이고|더라(?:고요?|구요?)?|라서?|이라서?|여서|였[가-힣]*|인데[가-힣]*|네요?|지만)?(?!\\s*(?:안|없|못|\\S+지\\s*않))'
    + '|안\\s*좋아(?:해[가-힣]*|하(?!는(?!데))[가-힣]*|함|서|요)?|안\\s*(?:돼|되)(?:요|고|니까)?|안\\s*(?:원해|원하|땡[겨기김]|끌[려리림]|내[켜키킴]|맞)[가-힣]*'
    + '|(?:필요|관심|흥미)\\s*(?:이|도|은|는)?\\s*없(?!는(?!데)|던|이)[가-힣]*|원(?:하지|치)\\s*않[가-힣]*|(?:마음|맘)에\\s*안\\s*[들드](?!는(?!데))[가-힣]*'
    + '|못\\s*(?:믿|쓰겠|쓸)[가-힣]*|그만\\s*(?:쓸|쓰고|살|사고)[가-힣]*|(?:질[렸려]|지겨|지긋지긋)[가-힣]*|비추(?:야|임|요)?|그닥(?:이[가-힣]*)?|좀\\s*그(?:래|렇)[가-힣]*|아닌\\s*(?:것|거)\\s*같[가-힣]*';
  return new RegExp(`(?<![가-힣])(?:(${out})|(${stop})|(${dislike})|(${meh}))(?![가-힣])(\\s*[?？])?`, 'g');
})();
/** 위의 말이 하나라도 있을 때만 읽는다. */
const HINT = /말[고구]|빼|뺀|제외|싫|별로|없|됐|패스|지\s*(?:마|말|않)|안\s*[가-힣]|못\s*[믿쓰쓸]|질[렸려]|지[겨긋]|그만|외[에의엔]|아니[면라고]|비추|그닥|그[래렇]|사절|노노|ㄴㄴ|피[하해]|제[끼껴]|거르|걸러|아닌/;
/** «LG 말고는 다 별로야» — LG 가 좋다는 말이다. */
const ONLY_THAT = /\s*(?:말고|빼고|제외하고)(?:는?\s*(?:다른\s*(?:건|거는|것은)\s*)?(?:다|전부|모두)\s*(?:별로|싫|안\s|필요\s*없)|는\s*(?:별로(?!\s*(?:안|없|못))|싫))[가-힣]*/g;
/** «LG만 아니면 돼» — LG 를 빼 달라는 말이다. */
const BUT_THAT = /만\s*(?:아니면|아니라면|빼면)\s*(?:(?:다|전부|모두|뭐든지?|아무거나)\s*)?(?:돼|되|괜찮|상관|좋|오케이|ok)[가-힣]*(?:\s*없[가-힣]*)?/gi;
/** «삼성싫어» · «LG는빼고» */
const GLUED = /([가-힣a-z0-9]+)(말고|말구|빼고|빼구|빼줘|뺀|제외|싫|별로|추천하지|안좋아|안사|안살|필요없|관심없)/gi;
/** 이름과 싫다는 말 사이에 끼는 말. */
const FRAME = /^(?:거|꺼|것|건|걸|게|껀|껄|제품|상품|브랜드|회사|메이커|쪽|계열|물건|애|둘)(?:들)?(?:은|는|을|를|이|가|도|만)?$/;
const HOW_MUCH = /^(?:정말|진짜|너무|좀|쫌|절대로?|아예|이제|이젠|이제는|더는|더|이상|다시는|솔직히|개인적으로|그냥|걍|별로|그다지|딱히|아무래도|일단|제발|꼭|다|전부|모두|완전|이번엔|이번에는?|나랑|저랑)$/;
const BECAUSE = /(?:서|라|니까|때문에|[는은]데|지만)$/;
/** 새것인가 빌리는 것인가 — 이 말들은 식별 규칙이 더 잘 안다 («중고 아님»). */
const STATE = '렌탈|렌털|구독|중고|리퍼|반품|전시품?|직구|해외직구|병행수입|해외판';
const BY_RULE = new RegExp('^(?:' + STATE + ')$');
/** 회사 이름과 상관없이 종류나 상태로 가르는 말 («드럼은 싫어» · «렌탈은 별로»). «소음은 싫어» 의 소음은 «저소음» 에도 있어 넣지 않는다. */
const SORT_WORD = new RegExp('^(?:드럼|통돌이|유선|무선|블루투스|로봇|게이밍|캡슐|전자동|반자동|미니|대용량|대형|소형|접이식|일체형|분리형|스탠드형?|뚜껑형|양문형|\\d도어|벽걸이형?|창문형|이동식|휴대용|탁상용?|업소용|핸디형?|오픈형|커널형|인이어|헤드셋|노캔|노이즈캔슬링|기계식|멤브레인|텐키리스|가열식|초음파|빨대형?|스텐(?:리스)?|플라스틱|유리|가죽|원목|철제|극세사|구스|거위털|오리털|메모리폼|라텍스|호환품?|' + STATE + ')$');
/** 다른 물건을 찾고 있나. */
const SEEKS = /추천|다른|보여|찾아|골라|알려|뭐|뭘|어떤|어느|사려|사고\s*싶/;

/* 지나가며 말했나 («LG 쓰는데» · «LG 는 비싸서»), 찾는 말에 붙였나 («LG 거 추천» · «LG로»). */
const HAD = /^(?:(?:\d+|몇|오래|잘|계속|지금|이미|벌써|전에|예전에|원래|아직|너무|자주|또|맨날|매번|많이)\S*\s+)*(?:쓰(?:는데|다가?|던|고|시는데|셨는데|는\s*중)|썼|써\s*(?:왔|봤|보)|사용|샀|산\s*(?:지|거|건|게)|있(?:는데|어|고|지만|음|습니다)|가지고|갖고\s*있|고장|망가|깨[졌져]|잃어|버[렸리려]|팔|처분|바꾸|바꿀|유저|오너|물려|선물\s*받|당첨)/;
const WISHED = /^(?:(?:한번|좀|꼭|하나|제일|가장)\s+)*(?:사려|살\s*(?:까|건|거|려)|사고\s*싶|구매|구입|보고|찾|알아보|고민|생각\s*(?:하|중)|원하|원해|좋아|좋은|좋겠|선호|추천|보여|골라|알려|어때|어떤|얼마|최저가|가격|시세|할인|세일|핫\s*딜|특가|괜찮|나아|비교|차이|뭐|(?:중에?|거|꺼|걸|껄|제품|상품)(?:으?로|은|는|이|가|을|를|도|만|서)?(?![가-힣]))/;
const CLAUSE_END = /(?:[는은던운픈한인큰린]데|[가-힣]다가|(?<!에)서|지만|니까|는지|려고|면서|길래|더니|더라|거든요?|[어아해여]도|든지?|[다라으하]면)[,.]?$|(?:쓰|있|없|버리|팔|두|놓|되)고$|[.!?]$|[었았했렸졌됐썼](?:다|어|어요|음|습니다)$|^(?:같은|같이|처럼|만큼|급|수준|정도|대신|보다|못지않|아니|필요|(?:옆|위|아래|밑|앞|뒤)에?(?![가-힣]))/;

/* ── 이름 ──────────────────────────────────────────────────────── */

const LONGEST = 24;
const AFTER_NAME = /^(?:전자|폰|거|꺼|것|껄|걸|제품|은|는|을|를|이|가|도|만|의|으로|로|에서|이?랑|하고|와|과|이?나|이?든지?|이?면|일|이?라도|이?어도|급|처럼|같은|같이|만큼|보다|대신)+$/;
const LISTED = /^(?:전자|폰)?(?:이?랑|하고|와|과|이?나|도)$/;
/** 싫다고 할 때 쓰는 줄임말과 띄어 쓴 이름. */
const NICKNAMES = [['애플 워치', 'apple watch'], ['갤럭시 워치', '갤워치', 'galaxy watch'], ['갤럭시 탭', '갤탭', 'galaxy tab'], ['갤럭시 북', '갤북', 'galaxy book'], ['버즈', '갤버즈', 'buds'], ['폴드', 'fold'], ['플립', 'flip'],
  ['플레이스테이션', '플스', 'playstation', 'ps'], ['엑스박스', '엑박', 'xbox'], ['스위치', 'switch'], ['레드미노트', '홍미노트', 'redmi note'], ['레드미', '홍미', 'redmi']];
const GRADES = [['프로', 'pro'], ['맥스', 'max'], ['울트라', 'ultra'], ['플러스', 'plus', '+'], ['미니', 'mini'], ['에어', 'air'], ['라이트', 'lite'], ['엣지', 'edge'], ['fe'], ['se']];
const GRADED = /((?:프로|맥스|울트라|플러스|미니|에어|라이트|엣지)*)$/;
const flat = s => String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const escaped = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = function refusal(deps) {
  // _ai-conditions.js 의 사전과 규칙 — 서로 부르므로 쓸 때 꺼낸다.
  const { isMaker, isGrade, kindsOf, coloursOf, sizesIn, hasPart, fitsOther, core, named, related, groups } = deps;

  const nick = w => NICKNAMES.some(names => names.some(a => flat(a) === flat(w)));
  /**
   * 낱말 앞쪽의 이름과 그 뒤에 붙은 말 («LG는» · «삼성꺼는» · «버즈3랑» · «다이슨급»).
   * rank 2 = 회사나 제품 이름, 1 = 이름에 이어지는 번호나 등급, 0 = 이름이 아니다. parts = 이름을 이루는 조각.
   */
  function nameWord(word, loose, heads) {
    const key = `${loose ? 1 : 0}${word}`;
    if (!wordMemo.has(key)) {
      if (wordMemo.size > 400) wordMemo.clear();
      wordMemo.set(key, parse(word, loose));
    }
    const n = wordMemo.get(key), found = !n.rank && heads && heads.size ? parse(word, loose, heads) : n;
    return { ...found, parts: found.parts.slice() };
  }
  const wordMemo = new Map();
  function parse(word, loose, heads) {
    const x = String(word || '').replace(/^["'“”‘’«「([]+|["'“”‘’»」)\],.!?~·/&]+$/g, ''), list = /[,·/&]["'”’»」)\]]*$/.test(String(word || ''));
    const known = w => (heads ? heads.has(flat(w)) : isMaker(w) || (loose && nick(w)));
    // 회사 사전은 «LG는» 도 LG 로 봐 주므로 짧은 쪽부터 맞춰 본다.
    for (let n = 2; n <= Math.min(x.length, LONGEST); n++) {
      const tail = x.slice(n);
      if (tail && (tail.length > LONGEST || !AFTER_NAME.test(tail))) continue;
      const name = x.slice(0, n), grades = GRADED.exec(name)[1], bare = name.slice(0, name.length - grades.length), line = bare.replace(/[a-z]{0,3}\d+[a-z+]*$/i, '');
      if (line !== name && line.length > 1 && known(line)) return { rank: 2, name, tail, list, parts: [line, bare.slice(line.length), ...(grades.match(/프로|맥스|울트라|플러스|미니|에어|라이트|엣지/g) || [])].filter(Boolean) };
      if (known(name)) return { rank: 2, name, tail, list, parts: [name] };
    }
    const bare = x.replace(/(?:은|는|을|를|이|가|도|만|이?랑|하고|와|과)$/, '');
    const model = w => isGrade(w) || /^(?=.*\d)[a-z0-9+\-.]{1,14}$/i.test(w);
    return model(x) ? { rank: 1, name: x, tail: '', list, parts: [x] } : bare !== x && model(bare) ? { rank: 1, name: bare, tail: x.slice(bare.length), list, parts: [bare] } : { rank: 0, name: bare || x, tail: '', list, parts: [] };
  }
  /** 사전에 없는 회사 — 찾은 상품의 이름 맨 앞에 적힌 말 («미닉스는 싫어 건조기 추천해줘» 의 미닉스). 모두에 적힌 말과 물건 · 종류 · 색 이름은 뺀다. */
  function headsOf(titles) {
    const list = (titles || []).map(t => String(t || '')), heads = new Map();
    for (const t of list) {
      const boxed = [...t.matchAll(/^\s*(?:\[([^\]]*)\]\s*)/g)].map(m => m[1].trim()).filter(x => x && !/\s/.test(x));
      for (const w of [...boxed, t.replace(/^\s*(?:[[(【][^\])】]*[\])】]\s*)+/, '').split(/[\s,/]+/)[0] || '']) {
        const x = w.replace(/^[^가-힣a-z0-9]+|[^가-힣a-z0-9]+$/gi, '');
        if (x.length < 2 || x.length > 12 || /\d/.test(x) || isMaker(x) || SORT_WORD.test(x) || hasPart(x) || coloursOf(x).size) continue;
        // «캐리어 클라윈드 냉장고» 의 캐리어는 가방이 아니다.
        const own = kindsOf(x);
        if (own.length && !kindsOf(t.slice(t.indexOf(x) + x.length)).some(k => !own.includes(k))) continue;
        heads.set(flat(x), x);
      }
    }
    return new Set([...heads.keys()].filter(k => !list.every(t => flat(t).includes(k))));
  }
  const companyOf = name => {
    const x = flat(name).replace(/(.)전자$/, '$1'), same = names => names.some(a => flat(a) === x), at = B.BRANDS.findIndex(b => same(b[1]));
    return at >= 0 ? `b${at}` : groups().makers.findIndex(same) >= 0 ? `m${groups().makers.findIndex(same)}` : '';
  };
  /** 이름 둘이 이어지면 하나인가 («갤럭시 버즈» · «LG 코드제로»), 둘을 늘어놓은 것인가 («LG 삼성» · «아이폰 갤럭시»). */
  const goesWith = (a, b) => (companyOf(a) ? !companyOf(b) : /^(?:갤럭시|galaxy|레드미|redmi|비스포크)$/i.test(a));

  /** 같은 이름의 다른 표기 («아수스» ↔ «ASUS» · «갤워치» ↔ «갤럭시 워치»). */
  const memo = new Map();
  function spellings(word) {
    const w = flat(word).replace(/(.)전자$/, '$1');
    if (!memo.has(w)) {
      if (memo.size > 400) memo.clear();
      memo.set(w, [...new Set(NICKNAMES.concat(GRADES, groups().all).filter(names => names.some(a => flat(a) === w)).flat().concat(word))]);
    }
    return memo.get(w);
  }
  /**
   * 싫다고 한 이름이 이 상품명에 있나. 조각이 여럿이면 차례로 다 적혀 있어야 한다.
   * 번호로 끝나는 이름은 등급이 붙은 것과 다르다 — «아이폰 17 말고» 에 «아이폰 17 프로» 는 남긴다.
   */
  function refuses(parts) {
    const first = parts[0];
    if (parts.length === 1 && !/\d/.test(first)) {
      // 영문 이름은 다른 낱말 속에도 있다 («HU» 와 «Thunder»).
      const spelled = first === '미니' ? [/(?<![가-힣a-z])(?:미니(?!멀|어처)|mini(?![a-z]))/i] : spellings(first).map(B.aliasRegex);
      const also = (isMaker(first) || SORT_WORD.test(first)) && !/^(?:[a-z]+|미니|[유무]선)$/i.test(first) ? named : related;
      return title => spelled.some(re => re.test(title)) || also(first, title);
    }
    const grade = p => GRADES.some(names => names.some(a => flat(a) === flat(p)));
    const one = p => (/^\d+$/.test(p) ? `${p}(?![\\d.])` : `(?:${spellings(p).map(a => (/^[a-z]/i.test(a) ? '(?<![a-z])' : '') + escaped(a.normalize('NFKC')).replace(/\s+/g, '\\s*') + (/[a-z]$/i.test(a) ? '(?![a-z])' : /\d$/.test(a) ? '(?!\\d)' : '')).join('|')})`);
    const last = parts[parts.length - 1], source = parts.map((p, i) => {
      const next = parts[i + 1];
      if (!next) return one(p) + (grade(last) ? '(?!\\s*(?:맥스|max))' : !/\d/.test(last) ? '' : `(?!\\s*(?:${GRADES.flat().map(escaped).join('|')})(?!모션))`);
      // «애플 아이폰» 이라고 말해도 상품명에는 «아이폰» 만 적히기도 한다.
      return `(?:${one(p)})${companyOf(p) && !grade(next) && !/\d/.test(next) ? '?' : ''}${/^\d+$/.test(next) ? '[\\s-]*(?:시리즈|series)?\\s*' : '[^,]{0,12}?'}`;
    }).join('');
    const re = new RegExp(source, 'i');
    return title => re.test(String(title || '').normalize('NFKC'));
  }

  /**
   * 싫다고 한 이름을 떼어 낸 질문과 그 이름들. titles = 찾은 상품의 이름들 (사전에 없는 회사를 알아보는 데 쓴다).
   * @returns {{text:string, names:string[][]}} names = 이름의 조각들 ([['LG'], ['갤럭시', '버즈']])
   */
  function read(question, titles) {
    const raw = String(question || '');
    if (!HINT.test(raw)) return { text: raw, names: [] };
    const heads = headsOf(titles);
    if (heads.size) return parted(raw, heads);
    if (last.raw !== raw) last = { raw, ...parted(raw) };
    return { text: last.text, names: last.names };
  }
  let last = { raw: null, text: '', names: [] };
  function parted(raw, heads) {
    const s = raw.replace(ONLY_THAT, ' ').replace(BUT_THAT, ' 빼고 . ').replace(GLUED, (all, head, no) => (nameWord(head, true, heads).rank === 2 ? `${head} ${no}` : all));
    const refused = [];
    let out = '', from = 0;
    for (const m of s.matchAll(TURN_DOWN)) {
      const [whole, plain, stop, dislike, meh, asks] = m;
      const words = s.slice(from, m.index).trim().split(/\s+/).filter(Boolean)
        .flatMap(w => { const cut = w.split(/(?<=[·/&,])/); return cut.length > 1 && cut.every(x => nameWord(x, true, heads).rank === 2) ? cut : [w]; });
      const names = words.map(w => nameWord(w, true, heads)), rest = s.slice(m.index + whole.length);
      const kind = i => (i >= 0 && !names[i].rank ? kindsOf(names[i].name) : []), stops = i => /[.!?~]$/.test(words[i]);
      let k = words.length;
      while (k && HOW_MUCH.test(words[k - 1])) k--;
      // «다이슨은 무거워서 싫어» · «LG는 써 봤는데 별로였어» — 까닭을 사이에 적은 말.
      if (k && BECAUSE.test(words[k - 1])) {
        const topic = i => /(?:은|는|이|가)$/.test(words[i]) && (names[i].rank === 2 || (names[i - 1] && names[i - 1].rank === 2 && !names[i - 1].tail) || (kind(i).length && names[i - 1] && names[i - 1].rank));
        let at = k - 2;
        while (at >= 0 && k - at <= 6 && !stops(at) && !topic(at)) at--;
        if (at >= 0 && topic(at)) k = at + 1;
      }
      const framed = k;
      while (k && FRAME.test(words[k - 1])) k--;
      if (!k || (asks && (dislike || meh))) continue;
      // «LG만 추천하지 말고 다른 것도» · «꼭 LG일 필요는 없어» · «LG보다 별로야» · «충전이 안 돼» 는 LG 를 빼 달라는 말이 아니다.
      const josa = names[framed - 1].rank ? names[framed - 1].tail : words[framed - 1];
      if ((stop && /만$/.test(josa)) || /(?:일|급|처럼|같은|같이|만큼|보다|대신|라도|어도|면)$/.test(josa) || (/^안\s*[돼되]/.test(whole) && !/[은는]$/.test(josa))) continue;
      // «LG 세탁기는 빼고 추천해줘» — 싫은 것은 LG 이고 세탁기는 찾는 물건이다.
      const noun = kind(k - 1).length && k > 1 && names[k - 2].rank ? names[k - 1].name : '', end = noun ? k - 1 : k;
      // «LG 올레드는 싫어» — 사전에 없는 제품 이름도 회사 이름 바로 뒤에 적으면 이름의 일부다.
      const extra = names[k - 1].name;
      if (!plain && !noun && k > 1 && !names[k - 1].rank && names[k - 2].rank === 2 && !names[k - 2].tail && !names[k - 2].list && extra.length > 1 && !SORT_WORD.test(extra) && !coloursOf(extra).size && !sizesIn(extra).length && !hasPart(extra)) Object.assign(names[k - 1], { rank: 1, parts: [names[k - 1].name] });
      let start = end;
      while (start > 0) {
        const n = names[start - 1], last = start === end;
        if (!last && stops(start - 1)) break;
        if (n.rank && (last || !n.tail || /^(?:전자|폰)$/.test(n.tail) || LISTED.test(n.tail))) start--;
        else if (!last && start > 1 && /^(?:또는|그리고|및|이?랑|하고)$/.test(words[start - 1]) && names[start - 2].rank) { names[start - 2].list = true; start--; }
        else break;
      }
      const picked = names.slice(start, end).filter(n => n.rank);
      const told = picked.some(n => n.rank === 2 || (/[a-z]/i.test(n.name) && /\d/.test(n.name) && !sizesIn(n.name).length));
      const sort = !told && !noun && (SORT_WORD.test(names[k - 1].name) || (!plain && coloursOf(names[k - 1].name).size > 0)) ? names[k - 1].name : '';
      if (!sort && !told) continue;
      const before = words.slice(0, sort ? k - 1 : start).join(' '), around = `${before} ${rest}`;
      // «아이폰 17 별로인데 살까?» 는 아이폰 17 을 묻는 말이다. 이어지는 대화의 «LG 세탁기는 별로야» 한마디는 빼 달라는 말이다.
      if (meh && !sort && around.trim() && (noun || picked.some(n => /\d/.test(n.name))) && !kindsOf(around).length && !SEEKS.test(around)) continue;
      from = m.index + whole.length;
      if (sort) {
        out += ` ${before} . ${sort} 제외 . `;
        if (SORT_WORD.test(sort) && !BY_RULE.test(sort)) refused.push([sort]);
        continue;
      }
      const full = picked.map(n => n.name).join(' ');
      // «아이폰 17은 말고 17 프로» — 앞 이름을 이어받는 말은 식별 규칙이 읽는다. 그 규칙은 «엘지 말고» 를 «하지 말고» 와 같은 말로 안다.
      if (plain && !noun && nameWord(rest.trim().split(/\s+/)[0]).rank === 1) { out += ` ${before} ${full} ${/지$/.test(full) ? '제외' : plain.replace(/\s+/g, '')} `; continue; }
      // «LG 세탁기는 별로였는데 건조기 추천해줘» 의 LG 는 건조기와 상관이 없다.
      const others = noun ? kindsOf(around) : [];
      out += ` ${before} . ${noun && !others.length ? `${noun} ` : ''}`;
      if (others.length && !others.some(o => kindsOf(noun).some(n => o.includes(n) || n.includes(o)))) continue;
      picked.forEach((n, i) => {
        const prev = picked[i - 1];
        if (prev && !prev.list && !LISTED.test(prev.tail) && (n.rank === 1 || goesWith(prev.parts[0], n.parts[0]))) refused[refused.length - 1].push(...n.parts);
        else refused.push([...n.parts]);
      });
    }
    return { text: from ? `${out}${s.slice(from)}`.replace(/\s+/g, ' ').replace(/^[\s.]+/, '').trim() : s, names: refused };
  }

  /**
   * 지나가며 말한 이름을 뗀 질문 («지금 LG 쓰는데 세탁기 추천해줘» · «다이슨은 비싸서 …» · «LG급 세탁기»).
   * 모델이 검색어에서 뺀 이름만 본다. 찾는 물건에 붙여 말한 이름(«LG 조용한 세탁기» · «세탁기 LG로»)은 모델이 빠뜨린 것이라 남긴다.
   */
  function passing(question, plan) {
    const s = String(question || ''), words = s.split(/\s+/).filter(Boolean), names = words.map(w => nameWord(w));
    // «아이폰 17 쓰는데 케이스 추천해줘» 의 아이폰은 케이스를 끼울 기기다.
    if (!names.some(n => n.rank === 2) || hasPart(core(plan)) || fitsOther(core(plan))) return s;
    const said = plan.split(/\s+/).filter(w => flat(w).length > 1), goal = kindsOf(plan);
    // 낱말마다 한 번만 잰다.
    const each = f => { const at = []; return i => (at[i] === undefined ? (at[i] = f(i)) : at[i]); };
    const planned = each(i => flat(plan).includes(flat(names[i].name)) || said.some(w => companyOf(w) && companyOf(w) === companyOf(names[i].name)));
    const wanted = each(i => !names[i].rank && (kindsOf(names[i].name).some(k => goal.includes(k)) || (names[i].name.length > 1 && said.some(w => flat(w).includes(flat(names[i].name)) || flat(names[i].name).includes(flat(w))))));
    const more = each(i => names[i].rank > 0 || wanted(i) || kindsOf(names[i].name).length > 0 || sizesIn(words[i]).length > 0 || coloursOf(names[i].name).size > 0 || SORT_WORD.test(names[i].name));
    const sought = i => {
      const { tail: josa } = names[i];
      if (/(?:로|의)$/.test(josa)) return true;
      if (/에서$/.test(josa)) return /^(?:나온|나오는|만든|만드는|출시|파는|제일|가장)/.test(words[i + 1] || '');
      if (/(?:급|처럼|같은|같이|만큼|보다|대신|일|라도|어도)$/.test(josa)) return false;
      // «아이폰이랑 잘 맞는 이어폰» — 곁에 두고 쓸 것이다. «LG랑 삼성 중에» 는 아니다.
      if (/^(?:폰)?(?:이?랑|하고|와|과)$/.test(josa) && !(names[i + 1] && names[i + 1].rank)) return false;
      let j = i + 1, held = false, other = false;
      for (; j < words.length && more(j) && !/[.!?]$/.test(words[j - 1]); j++) {
        if (wanted(j) || (names[j].rank && planned(j))) held = true;
        else if (!names[j].rank && kindsOf(names[j].name).length) other = true;
      }
      const tail = words.slice(j).join(' ');
      // «LG 말고» 는 식별 규칙이 뗀다. «LG만 추천하지 말고 다른 것도» 는 LG 만 찾는 말이 아니다.
      if (/^(?:제외|말[고구]|빼|뺀|아닌|아니고|없이)/.test(tail)) return true;
      if (/만$/.test(names[j - 1].tail) && /^\S*\s*(?:하지|주지|지)\s*(?:마|말|않)/.test(tail)) return false;
      // «삼성 노트북이랑 연결할 프린터» 의 삼성은 노트북의 회사다.
      if (other && !held && words.some((_, n) => n >= j && wanted(n))) return false;
      if (/(?:로|의)$/.test(words[j - 1]) && held) return true;
      if (HAD.test(tail)) return false;
      if (WISHED.test(tail)) return true;
      // «보스는 무리고 헤드폰 추천해줘» — 이름을 두고 다른 말을 한다. 그 말을 다 알 수는 없어 모델이 읽은 것을 믿는다.
      if (/[은는]$/.test(josa)) return held;
      // «LG 조용한 세탁기» 는 LG 를 찾는 말이고, «LG 세탁기가 너무 시끄러워. 조용한 거 …» 는 아니다.
      for (; j < words.length; j++) { if (!held && wanted(j)) return true; if (j + 1 < words.length && CLAUSE_END.test(words[j])) return false; }
      return true;
    };
    const drop = new Set();
    names.forEach((n, i) => {
      if (n.rank !== 2 || drop.has(i) || planned(i)) return;
      if (sought(i)) { if (/^(?:전자)?(?:이|가|의|거|꺼|것|껄|걸|제품)(?:은|는|이|가|도|만|으?로)?$|^이?면$/.test(n.tail)) words[i] = n.name; return; }
      drop.add(i);
      for (let j = i + 1; j < words.length && !planned(j) && (names[j].rank === 1 || (more(j) && !wanted(j))); j++) drop.add(j);
    });
    const left = words.filter((_, i) => !drop.has(i)).join(' ');
    return left === s.split(/\s+/).filter(Boolean).join(' ') ? s : left;
  }

  /** 앞 대화에서 이어 온 낱말 («lg» · «갤럭시 버즈» · «LG 올레드») 을 조각으로. */
  const partsOf = text => {
    const list = String(text || '').split(/\s+/).filter(Boolean).map(w => nameWord(w, true));
    const whole = list.length && (list[0].rank === 2 ? list.every(n => n.rank || !kindsOf(n.name).length) : list.every(n => n.rank));
    return whole ? list.flatMap(n => (n.rank ? n.parts : [n.name])) : [String(text || '').trim()];
  };

  return { read, refuses, partsOf, passing, nameWord };
};
