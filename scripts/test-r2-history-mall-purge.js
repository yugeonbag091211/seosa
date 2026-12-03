'use strict';
// purge-r2-history-mall.js 의 «거르기» 단계 — 네트워크 없이 가짜 아카이브로 검증한다.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { filter } = require('./migration/purge-r2-history-mall');
const { verify } = require('./migration/verify-r2-history');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

function makeArchive(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const shards = new Map();
  for (let i = 0; i < 256; i++) shards.set(i.toString(16).padStart(2, '0'), []);
  const malls = ['쿠팡', 'DROPME', 'DropMe', '쿠팡'];
  for (let i = 0; i < 2000; i++) {
    const pid = 'p' + i;
    const b = crypto.createHash('sha256').update(pid).digest()[0].toString(16).padStart(2, '0');
    shards.get(b).push([pid, malls[i % 4], '', '2026-08-22 16:44:48+00', '2026-08-22', 1000 + i, '']);
  }
  const allDrop = [...shards.keys()][7];
  shards.set(allDrop, shards.get(allDrop).map(r => [r[0], 'DROPME', ...r.slice(2)]));
  const items = []; let count = 0;
  for (const [k, rows] of shards) {
    const buf = zlib.gzipSync(Buffer.from(rows.map(r => JSON.stringify(r) + '\n').join('')));
    const file = k + '.jsonl.gz';
    fs.writeFileSync(path.join(dir, file), buf);
    items.push({ file, key: 'history/v1/shards/' + file, rows: rows.length, bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex') });
    count += rows.length;
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'),
    JSON.stringify({ version: 1, shards: 256, uploadBucket: 'seosa-price-history', count, items, createdAt: 't' }));
  return { count, allDrop };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r2purge-'));
  const a = path.join(root, 'a'), b = path.join(root, 'b'), c = path.join(root, 'c');
  const { count, allDrop } = makeArchive(a);
  const quiet = console.log; console.log = () => {};
  let r1, r2, err = null;
  try {
    r1 = await filter('dropme', a, b);
    r2 = await filter('dropme', b, c);
  } catch (e) { err = e; } finally { console.log = quiet; }
  ok(!err, '거르기가 에러 없이 끝난다' + (err ? ' — ' + err.message : ''));
  if (err) { console.log(`\n결과: ${pass} PASS / ${fail + 1} FAIL`); process.exit(1); }
  const after = await verify(b);
  ok(after.rows === count - r1.removed && r1.removed > 0, '지운 만큼 행이 줄고 새 manifest 가 검증을 통과한다');
  ok(after.shards === 256, '묶음 256개가 그대로 있다');
  const rows = [];
  for (const f of fs.readdirSync(b).filter(f => f.endsWith('.jsonl.gz'))) {
    zlib.gunzipSync(fs.readFileSync(path.join(b, f))).toString('utf8').split('\n').filter(Boolean)
      .forEach(l => rows.push(JSON.parse(l)));
  }
  ok(!rows.some(r => String(r[1]).toLowerCase() === 'dropme'), '대소문자와 상관없이 그 몰 행이 남지 않는다');
  ok(rows.filter(r => r[1] === '쿠팡').length === rows.length, '다른 몰 행은 그대로 남는다');
  const m = JSON.parse(fs.readFileSync(path.join(b, 'manifest.json'), 'utf8'));
  ok(m.items.find(i => i.file === allDrop + '.jsonl.gz').rows === 0, '전부 지워진 묶음도 파일은 남고 rows=0');
  ok(r2.removed === 0 && r2.shardsChanged === 0, '다시 돌려도 지울 게 없다(재실행 안전)');
  let refused = false;
  try { await filter('dropme', a, a); } catch (e) { refused = /달라야/.test(e.message); }
  ok(refused, '입력 폴더에 덮어쓰지 않는다');
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n결과: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
