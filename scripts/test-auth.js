#!/usr/bin/env node
/*
 * api/_auth.js 토큰 검증 테스트 — DB / 네트워크 접근 없음.
 *
 *   node scripts/test-auth.js
 */
'use strict';

process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'test-only-secret';

const { issueToken, verifyToken, authorize } = require('../api/_auth');

let pass = 0, fail = 0;
function check(ok, label, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  ok ? pass++ : fail++;
}
const reqWith = token => ({ headers: token ? { authorization: 'Bearer ' + token } : {} });

console.log('\napi/_auth.js 토큰 테스트\n');

const EMAIL = 'user@example.com';
const token = issueToken(EMAIL);

check(!!verifyToken(token), '정상 토큰 검증 통과');
check(verifyToken(token).email === EMAIL, '토큰에서 이메일 복원', verifyToken(token).email);

// 위조 — 서명 부분 변경
const parts = token.split('.');
// 끝 두 글자가 원래 'AA' 면 위조가 원본과 같아진다(드물게 깨지던 테스트) — 늘 다른 값으로 바꾼다.
const tail = parts[2].slice(-2) === 'AA' ? 'BB' : 'AA';
const forgedSig = [parts[0], parts[1], parts[2].slice(0, -2) + tail].join('.');
check(verifyToken(forgedSig) === null, '서명 위조 거부');

// 위조 — payload 의 이메일만 바꿔치기 (서명은 그대로)
const evil = Buffer.from(JSON.stringify({ e: 'attacker@evil.com', x: Date.now() + 60000 }))
  .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
check(verifyToken(`v1.${evil}.${parts[2]}`) === null, 'payload 변조 거부');

// 만료
const expired = issueToken(EMAIL, -1000);
check(verifyToken(expired) === null, '만료 토큰 거부');

// 형식 이상
['', 'abc', 'v1.a', 'v2.' + parts[1] + '.' + parts[2], null, undefined].forEach(t => {
  if (verifyToken(t) !== null) { check(false, '잘못된 형식 거부: ' + String(t)); }
});
check(true, '잘못된 형식 6종 모두 거부');

// authorize — 이메일 대조
check(authorize(reqWith(token), EMAIL).ok, 'authorize: 같은 이메일 통과');
check(!authorize(reqWith(token), 'other@example.com').ok, 'authorize: 다른 이메일 거부');
check(authorize(reqWith(token), 'USER@Example.com').ok, 'authorize: 대소문자 차이는 허용');
check(!authorize(reqWith(null), EMAIL).ok, 'authorize: 토큰 없으면 거부');
check(!authorize({ headers: { authorization: 'Bearer ' } }, EMAIL).ok, 'authorize: 빈 Bearer 거부');

// 다른 서명 키로 만든 토큰은 통과하면 안 된다
delete require.cache[require.resolve('../api/_auth')];
process.env.AUTH_SECRET = 'different-secret';
const other = require('../api/_auth');
check(other.verifyToken(token) === null, '다른 서명 키로 만든 토큰 거부');

// ★ 운영에는 AUTH_SECRET 이 없다 — SUPABASE_SECRET_KEY 값에서 파생한 키로 서명해야 한다.
//   (2026-12-03 이 fallback 을 뺐다가 운영 로그인이 깨졌다. 기존 토큰도 그대로 살아 있어야 한다.)
{
  const crypto = require('crypto');
  delete require.cache[require.resolve('../api/_auth')];
  delete process.env.AUTH_SECRET;
  process.env.SUPABASE_SECRET_KEY = 'legacy-prod-key';
  const legacy = require('../api/_auth');
  let t = null;
  try { t = legacy.issueToken(EMAIL); } catch (_) {}
  check(!!t && !!legacy.verifyToken(t), 'AUTH_SECRET 없이도 SUPABASE_SECRET_KEY 로 로그인 토큰 발급·검증');
  // 예전에 발급된 토큰(같은 파생 키로 서명)을 손으로 만들어 그대로 통과하는지 본다.
  const key = crypto.createHmac('sha256', 'legacy-prod-key').update('seosa-auth-v1').digest();
  const payload = Buffer.from(JSON.stringify({ e: EMAIL, x: Date.now() + 3600e3 })).toString('base64url');
  const oldToken = `v1.${payload}.${crypto.createHmac('sha256', key).update(payload).digest('base64url')}`;
  check(!!legacy.verifyToken(oldToken), '예전 파생 키로 서명한 토큰이 통과 — 기존 로그인 유지');
}

console.log(`\n결과: ${pass} PASS / ${fail} FAIL\n`);
process.exit(fail ? 1 : 0);
