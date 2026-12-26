'use strict';
/*
 * 프론트 소스 읽기 (2026-11-29).
 *
 * ── 왜 생겼나 ────────────────────────────────────────────────────
 * 예전에는 public/index.html 한 파일에 마크업·CSS(<style>)·앱 JS(<script>)가
 * 모두 들어 있었다. 그래서 테스트 20여 개가 그 파일을 통째로 읽어
 * 「이 문자열이 프론트에 있는가」를 grep 으로 검사했다.
 *
 * 2026-11-29 성능 작업에서 그 inline 블록을 public/styles.css ·
 * public/app.js 로 분리했다(첫 화면 렌더 차단 203KB → 91KB). 파일 위치만
 * 바뀌었고 «프론트 소스» 라는 검사 대상은 그대로다.
 *
 * ── 왜 합쳐서 돌려주나 ──────────────────────────────────────────
 * 가격 그래프(public/price-graph.js, 2026-12-26)도 앱 JS 에서 갈라져 나온 것이라 함께 읽는다.
 *
 * 파일들을 이어 붙이면 분리 전 index.html 과 «내용이 같은» 문자열이 된다.
 * 그래서 기존 검사가 긍정이든 부정이든(!includes) 똑같이 동작한다 —
 * 테스트의 의도를 바꾸지 않고 파일 분리만 흡수한다.
 *
 * 앞으로 또 파일을 쪼개더라도 여기만 고치면 된다. 테스트가 경로를
 * 직접 아는 구조로 돌아가지 않는다.
 */
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');

function read(name) {
  return fs.readFileSync(path.join(PUBLIC, name), 'utf8');
}

/** 마크업 + CSS + 앱 JS + 가격 그래프를 이어 붙인 것 — 분리 전 index.html 에 해당한다. */
function frontendSource() {
  return read('index.html') + '\n' + read('styles.css') + '\n' + read('app.js') + '\n' + read('price-graph.js');
}

/** 앱 JS 만 (public/app.js). 가짜 DOM 에서 «실행» 할 때 쓴다. */
function appSource() {
  return read('app.js');
}

/** 마크업만 (public/index.html). */
function indexHtml() {
  return read('index.html');
}

/** CSS 만 (public/styles.css). */
function stylesCss() {
  return read('styles.css');
}

module.exports = { frontendSource, appSource, indexHtml, stylesCss };
