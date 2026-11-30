#!/usr/bin/env node
/**
 * 접근성·구조 정합성 회귀 — 완전 오프라인 (외부 호출 0회, DB 0회).
 *
 *   node scripts/test-a11y-structure.js
 *
 * ── 왜 생겼나 ────────────────────────────────────────────────────
 * 2026-11-30 감사에서 브라우저 없이 소스만으로 판정되는 접근성 결함이
 * 두 종류 나왔다. 둘 다 눈으로는 멀쩡해 보여서 화면을 봐도 안 잡힌다 —
 * 그래서 테스트로 고정한다.
 *
 *   1. 라벨 없는 입력 9개. 화면에는 「닉네임」 같은 문구가 옆에 있었지만
 *      <label for> 로 «연결» 되어 있지 않아, 스크린리더는 그냥 "편집 창"
 *      이라고만 읽었다. placeholder 는 라벨이 아니다 — 입력을 시작하면
 *      사라지므로 「내가 지금 뭘 적고 있었지」를 확인할 방법이 없어진다.
 *
 *   2. 제목 단계 건너뜀(h2 → h4). 스크린리더 사용자는 제목 목록으로
 *      페이지를 훑는데, 단계가 뛰면 「중간에 뭔가 빠졌나」로 읽힌다.
 *      검색엔진도 제목 위계로 문서 구조를 읽는다.
 *
 * ── 무엇을 지키는가 ────────────────────────────────────────────
 *   1. 모든 입력 필드에 접근 가능한 이름이 있다
 *      (aria-label / aria-labelledby / <label for> / 감싼 <label>)
 *   2. h1 은 정확히 1개이고, 제목 단계를 건너뛰지 않는다
 *   3. id 가 중복되지 않는다 (중복 id 는 JS 오작동 + aria 참조 깨짐)
 *   4. 모든 button·a 에 접근 가능한 이름이 있다
 *   5. 확대를 막지 않는다 (user-scalable=no / maximum-scale)
 *   6. 본문 바로가기(skip-link)가 있고 <main> 을 가리킨다
 *   7. 텍스트 색 토큰이 WCAG AA(4.5:1)를 지킨다 — 실제로 비율을 계산한다
 */
'use strict';

const { indexHtml, stylesCss } = require('./_frontend-source');

const html = indexHtml();
const css = stylesCss();

let pass = 0, fail = 0;
const check = (ok, label, detail) => {
  if (ok) { pass++; console.log(`[PASS] ${label}`); }
  else {
    fail++;
    console.log(`[FAIL] ${label}`);
    if (detail !== undefined) console.log('       ', JSON.stringify(detail, null, 1).slice(0, 700));
  }
};

/* ── 1. 입력 필드의 접근 가능한 이름 ─────────────────────────── */
// <label for="..."> 로 연결된 id 들
const labelFor = new Set(
  [...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map(m => m[1])
);

// <label> ... </label> 로 «감싼» 구간들. 체크박스에 흔한 유효한 패턴이다:
//   <label class="alert-check"><input type="checkbox" id="x"><span>문구</span></label>
// 이 경우 for 속성도 aria-label 도 없지만 라벨이 제대로 붙어 있다.
const labelSpans = [...html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/g)]
  .map(m => [m.index, m.index + m[0].length]);
const insideLabel = at => labelSpans.some(([a, b]) => at > a && at < b);

// type=hidden/submit/button 은 사용자가 값을 적는 칸이 아니므로 제외
const inputs = [...html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)]
  .map(m => ({ tag: m[1], attrs: m[2], at: m.index }))
  .filter(el => !/\btype="(hidden|submit|button)"/.test(el.attrs));

const unnamed = inputs.filter(el => {
  if (/\baria-label="[^"]+"/.test(el.attrs)) return false;
  if (/\baria-labelledby="[^"]+"/.test(el.attrs)) return false;
  const id = (el.attrs.match(/\bid="([^"]+)"/) || [])[1];
  if (id && labelFor.has(id)) return false;
  if (insideLabel(el.at)) return false;
  return true;
});

check(inputs.length >= 10, `입력 필드를 찾았다 (${inputs.length}개)`, inputs.length);
check(unnamed.length === 0,
  '모든 입력 필드에 접근 가능한 이름이 있다 (placeholder 는 라벨이 아니다)',
  unnamed.map(e => e.attrs.match(/\bid="([^"]+)"/)?.[1] || e.attrs.slice(0, 60)));

/* ── 2. 제목 위계 ────────────────────────────────────────────── */
const heads = [...html.matchAll(/<h([1-6])\b/g)].map(m => Number(m[1]));
const h1count = heads.filter(h => h === 1).length;
check(h1count === 1, `h1 이 정확히 1개다 (현재 ${h1count}개)`, h1count);

const skips = [];
heads.reduce((prev, lvl) => {
  if (prev && lvl > prev + 1) skips.push(`h${prev}→h${lvl}`);
  return lvl;
}, 0);
check(skips.length === 0, '제목 단계를 건너뛰지 않는다', skips);

/* ── 3. 중복 id ──────────────────────────────────────────────── */
const ids = [...html.matchAll(/\bid="([A-Za-z0-9_-]+)"/g)].map(m => m[1]);
const dup = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
check(dup.length === 0, `id 가 중복되지 않는다 (${ids.length}개)`, dup);

/* ── 4. 버튼·링크의 접근 가능한 이름 ─────────────────────────── */
const noName = [...html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)]
  .filter(m => {
    const [, , attrs, inner] = m;
    if (/\baria-label="[^"]+"/.test(attrs)) return false;
    if (/\baria-labelledby="[^"]+"/.test(attrs)) return false;
    if (/\baria-hidden="true"/.test(attrs)) return false;
    if (/\btitle="[^"]+"/.test(attrs)) return false;
    // 내부 텍스트(태그 제거) 또는 자식 img 의 alt
    if (inner.replace(/<[^>]*>/g, '').trim()) return false;
    if (/<img[^>]*\balt="[^"]+"/.test(inner)) return false;
    return true;
  })
  .map(m => `<${m[1]} ${m[2].trim().slice(0, 70)}>`);
check(noName.length === 0, '모든 button·a 에 접근 가능한 이름이 있다', noName.slice(0, 8));

/* ── 5. 확대 차단 금지 ───────────────────────────────────────── */
const vp = (html.match(/<meta[^>]*name="viewport"[^>]*content="([^"]*)"/) || [])[1] || '';
check(!!vp, 'viewport meta 가 있다', vp);
check(!/user-scalable\s*=\s*no/.test(vp) && !/maximum-scale\s*=\s*1(\.0)?\b/.test(vp),
  '확대를 막지 않는다 (저시력 사용자가 손가락으로 키울 수 있다)', vp);

/* ── 6. 본문 바로가기 ───────────────────────────────────────── */
const skip = html.match(/<a[^>]*class="skip-link"[^>]*href="#([^"]+)"/);
check(!!skip, '본문 바로가기(skip-link)가 있다');
check(!!skip && new RegExp(`<main\\b[^>]*\\bid="${skip[1]}"`).test(html),
  'skip-link 가 <main> 을 가리킨다', skip && skip[1]);
// 화면 밖으로 치우되 포커스는 받을 수 있어야 한다 — display:none 이면 무의미
const skipCss = (css.match(/\.skip-link\{([^}]*)\}/) || [])[1] || '';
check(!!skipCss && !/display\s*:\s*none/.test(skipCss) && !/visibility\s*:\s*hidden/.test(skipCss),
  'skip-link 를 display:none/visibility:hidden 으로 숨기지 않는다 (포커스를 받아야 한다)', skipCss.slice(0, 120));

/* ── 7. 텍스트 색 대비 (WCAG AA 4.5:1) ──────────────────────── */
// :root 블록을 중괄호 균형으로 잘라낸다
function rootBlock(src) {
  const i = src.indexOf(':root{');
  if (i < 0) return '';
  let d = 0;
  for (let j = i + 5; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}' && --d === 0) return src.slice(i, j);
  }
  return '';
}
const tokens = {};
for (const m of rootBlock(css).matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\s*(?:;|\n)/g)) {
  tokens[m[1]] = m[2];
}
const toRgb = h => {
  let s = h.replace('#', '');
  if (s.length === 3) s = [...s].map(c => c + c).join('');
  return [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16));
};
const lum = rgb => {
  const [r, g, b] = rgb.map(c => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [la, lb] = [lum(toRgb(a)), lum(toRgb(b))];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const bg = tokens.bg || '#FFFFFF';
// 본문 텍스트로 쓰이는 토큰만. 배경·선 토큰(--page, --card-bg, --*-bg, --surface-*)은
// 텍스트가 아니라 제외한다 — 흰 배경에 가까운 게 정상이다.
const TEXT_TOKENS = ['ink', 'soft', 'faint', 'coupang', 'down', 'up', 'brand', 'adpick'];
check(Object.keys(tokens).length >= 10, `색 토큰을 읽었다 (${Object.keys(tokens).length}개)`);
const lowContrast = TEXT_TOKENS
  .filter(t => tokens[t])
  .map(t => ({ token: `--${t}`, color: tokens[t], ratio: Number(ratio(tokens[t], bg).toFixed(2)) }))
  .filter(x => x.ratio < 4.5);
check(lowContrast.length === 0,
  `본문 텍스트 색 토큰이 WCAG AA(4.5:1)를 지킨다 (배경 ${bg})`, lowContrast);

console.log(`\nA11Y_STRUCTURE ${JSON.stringify({ pass, fail, externalCalls: 0, dbWrites: 0 })}`);
console.log(`PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);
