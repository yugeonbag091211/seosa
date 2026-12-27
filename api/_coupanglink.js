'use strict';
/*
 * 붙여넣은 쿠팡 링크 읽기 (2026-12-26).
 *
 * 쿠팡에서 상품을 보던 사람이 주소나 공유 문구를 통째로 붙여 넣고 «이거 지금 사도 돼?» 를 묻는다.
 * 그 글에서 상품 번호 · 옵션 번호 · 상품 이름 · 질문을 갈라 낸다. 순수 함수만 있다.
 *
 * ★ 짧은 링크(link.coupang.com/a/…)는 열어 보지 않는다. 상품 번호는 그 주소를 따라가야 알 수 있는데,
 *   다른 사람의 제휴 링크라 여는 것만으로 클릭으로 세어질 수 있다. 함께 붙여 온 상품 이름으로 찾고,
 *   이름이 없으면 이름을 묻는다.
 */

/* 한글 앞에서 멈춘다 — 입력창은 줄바꿈을 지워 «…vendorItemId=3이거 사도 돼?» 처럼 붙는다. */
const LINK_RE = /(?<![A-Za-z0-9.-])(?:https?:\/\/)?((?:[a-z0-9-]+\.)*coupang\.com)\/([^\s<>"'「」()가-힣ㄱ-ㅎ]*)/i;
const ID_RE = /^\d{3,20}$/;

/** 공유 문구에 붙어 오는 말 — 상품 이름이 아니다. */
const BOILERPLATE = /\[\s*쿠팡\s*\]|쿠팡(?:에서|을|를|앱|이)?\s*(?:추천(?:합니다|해요|드려요)|발견(?:했어요)?|확인(?:하세요|해보세요)?|보기)[!~.]*|이\s*(?:포스팅|게시물)은[^\n]*|파트너스\s*활동[^\n]*|https?:\/\/\S*/g;

/** 여기서부터는 이름이 아니라 묻는 말이다. */
const ASK_FROM = /(?:이|그|저|요|여)(?:거|것|걸|게|건|기)(?=\s|$|[은는이가을를도만,?!.])|이\s*(?:링크|상품|제품|물건|주소|가격)|링크|지금\s*(?:사|살|구매)|사도\s*(?:돼|되|될|괜찮|좋)|살까|살\s*만|사야|얼마|어때|어떤가|괜찮(?:아|은|을)|비싼\s*(?:거|편|가)|싼\s*(?:거|편)|기다(?:릴|려)|최저가|비교|추천|좀\s|어떻게|언제/;

function idFrom(v) { const s = String(v || '').trim(); return ID_RE.test(s) ? s : ''; }

/**
 * @param {string} text
 * @returns {{productId:string, itemId:string, vendorItemId:string, name:string, question:string, url:string}|null}
 *   쿠팡 링크가 없으면 null. productId 가 비면 번호를 알 수 없는 링크(짧은 링크 · 기획전)다
 */
function read(text) {
  const s = String(text == null ? '' : text).normalize('NFC').slice(0, 4000);
  const m = LINK_RE.exec(s);
  if (!m) return null;
  let u;
  try { u = new URL(`https://${m[1].toLowerCase()}/${m[2]}`); } catch (_) { return null; }
  const path = /\/products\/(\d{3,20})(?:\/|$)/.exec(u.pathname);
  const productId = idFrom(path && path[1]) || idFrom(u.searchParams.get('pageKey')) || idFrom(u.searchParams.get('productId'));

  const names = [], asks = [];
  (s.slice(0, m.index) + '\n' + s.slice(m.index + m[0].length)).replace(BOILERPLATE, '\n').split(/\n+/).forEach(raw => {
    const part = raw.replace(/\s+/g, ' ').replace(/^[\s,.!~·:|-]+|[\s,·:|-]+$/g, '');
    if (!part) return;
    const at = part.search(ASK_FROM);
    const name = (at < 0 ? part : part.slice(0, at)).trim();
    if (name.replace(/[^0-9A-Za-z가-힣]/g, '').length >= 3 && !/[?？]$/.test(name)) names.push(name);
    else if (name && at < 0) asks.push(name);
    if (at >= 0) asks.push(part.slice(at).trim());
  });
  return {
    productId,
    itemId: productId ? idFrom(u.searchParams.get('itemId')) : '',
    vendorItemId: productId ? idFrom(u.searchParams.get('vendorItemId')) : '',
    name: names.sort((a, b) => b.length - a.length)[0] ? names[0].slice(0, 120) : '',
    question: asks.join(' ').slice(0, 300),
    url: m[0]
  };
}

/** 추적 값이 길게 붙은 주소를 상품·옵션 번호만 남긴 주소로 바꾼다. 글자 수 제한에 질문이 잘려 나가지 않게. */
function compact(text) {
  const s = String(text == null ? '' : text);
  const k = read(s);
  if (!k || !k.productId) return s;
  const q = [k.itemId && `itemId=${k.itemId}`, k.vendorItemId && `vendorItemId=${k.vendorItemId}`].filter(Boolean).join('&');
  // 뒤에 한글이 바로 붙어 있어도 주소와 질문이 갈리게 한 칸 띄운다.
  return s.replace(k.url, () => `https://www.coupang.com/vp/products/${k.productId}${q ? '?' + q : ''} `).trim();
}

module.exports = { read, compact };
