#!/usr/bin/env node
'use strict';
/**
 * R2 가격 기록 아카이브(seosa-price-history)에서 «몰 하나» 의 행을 지운다.
 *
 * 아카이브는 history/v1/shards/00…ff.jsonl.gz 256개에 모든 몰이 섞여 있다
 * (api/_r2history.js). 몰 하나만 빼려면 묶음을 받아서 거르고 다시 올려야 한다.
 * 지울 몰 이름은 코드에 박지 않고 실행할 때 --mall 로 받는다.
 *
 * 세 단계 — 앞 단계가 검증을 통과해야 다음 단계로 간다:
 *
 *   1) 내려받기 (R2 읽기만)
 *      node scripts/migration/purge-r2-history-mall.js download --dir=/tmp/r2-before
 *      → manifest.json + 256개 묶음을 받고 verify-r2-history 로 전부 검증
 *
 *   2) 거르기 (네트워크 없음)
 *      node scripts/migration/purge-r2-history-mall.js filter --mall=NAME --in=/tmp/r2-before --out=/tmp/r2-after
 *      → mall 이 NAME 과 같은(대소문자 무시) 행을 뺀 새 묶음 + 새 manifest(행 수·바이트·sha256)
 *      → 새 폴더도 verify-r2-history 로 검증, 남은 행에 NAME 이 없는지 다시 확인
 *
 *   3) 올리기 (R2 쓰기)
 *      node scripts/migration/purge-r2-history-mall.js upload --dir=/tmp/r2-after --before=/tmp/r2-before \
 *        --confirm-bucket=seosa-price-history --confirm-mall-removal=NAME
 *      → 바뀐 묶음만 덮어쓴다. 올리기 직전에 R2 쪽 묶음이 1) 에서 받은 것과 같은지(sha256) 확인 —
 *        그사이 누가 바꿨으면 멈춘다. 올린 뒤 크기·sha256 을 다시 확인하고, manifest 는 맨 마지막에.
 *
 * 자격증명은 환경변수로만: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
 * 키·행 내용은 출력하지 않는다.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { verify } = require('./verify-r2-history');

const BUCKET = 'seosa-price-history';
const PREFIX = 'history/v1/';
const MANIFEST_KEY = PREFIX + 'manifest.json';

const argv = process.argv.slice(2);
const mode = argv[0];
const opt = name => {
  const hit = argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : '';
};

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function client() {
  const { S3Client } = require('@aws-sdk/client-s3');
  const account = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (process.env.R2_BUCKET !== BUCKET || !account || !accessKeyId || !secretAccessKey) {
    throw Error('R2 환경변수(R2_ACCOUNT_ID·R2_ACCESS_KEY_ID·R2_SECRET_ACCESS_KEY·R2_BUCKET=' + BUCKET + ')가 필요합니다');
  }
  if (!/^[a-f0-9]{32}$/i.test(account)) throw Error('R2_ACCOUNT_ID 형식이 잘못됐습니다');
  return new S3Client({
    region: 'auto', endpoint: 'https://' + account + '.r2.cloudflarestorage.com',
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true, maxAttempts: 3,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED'
  });
}

async function getBytes(s3, key) {
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return Buffer.from(await r.Body.transformToByteArray());
}

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
}

/* ── 1) 내려받기 ──────────────────────────────────────────────── */
async function download(dir) {
  if (!dir) throw Error('--dir 가 필요합니다');
  fs.mkdirSync(dir, { recursive: true });
  const s3 = client();
  const manifestBytes = await getBytes(s3, MANIFEST_KEY);
  fs.writeFileSync(path.join(dir, 'manifest.json'), manifestBytes);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  let n = 0;
  for (const item of manifest.items) {
    // R2 는 Content-Encoding: gzip 으로 올라가 있다. 받은 바이트를 그대로(압축된 채) 저장한다.
    fs.writeFileSync(path.join(dir, item.file), await getBytes(s3, item.key));
    if (++n % 32 === 0) console.log('R2_PURGE_DOWNLOAD_PROGRESS ' + n + '/' + manifest.items.length);
  }
  const ok = await verify(dir);
  console.log('R2_PURGE_DOWNLOAD_VERIFIED ' + JSON.stringify(ok));
}

/* ── 2) 거르기 ────────────────────────────────────────────────── */
async function filter(mall, inDir, outDir) {
  if (!mall || !inDir || !outDir) throw Error('--mall, --in, --out 이 필요합니다');
  if (path.resolve(inDir) === path.resolve(outDir)) throw Error('--in 과 --out 은 달라야 합니다');
  const before = await verify(inDir);
  const target = mall.toLowerCase();
  const manifest = readManifest(inDir);
  fs.mkdirSync(outDir, { recursive: true });
  let removed = 0, kept = 0, changed = 0;
  const items = [];
  for (const item of manifest.items) {
    const raw = fs.readFileSync(path.join(inDir, item.file));
    const lines = zlib.gunzipSync(raw).toString('utf8').split('\n').filter(Boolean);
    const keep = lines.filter(line => String(JSON.parse(line)[1]).toLowerCase() !== target);
    const gone = lines.length - keep.length;
    let bytes = raw;
    if (gone > 0) {
      // 남은 행이 0개여도 묶음 파일은 남긴다 — 리더는 256개가 다 있다고 가정한다.
      bytes = zlib.gzipSync(Buffer.from(keep.map(l => l + '\n').join(''), 'utf8'), { level: 9 });
      changed++;
    }
    if (bytes.length < 1) throw Error('빈 묶음이 만들어졌습니다: ' + item.file);
    fs.writeFileSync(path.join(outDir, item.file), bytes);
    removed += gone; kept += keep.length;
    items.push(Object.assign({}, item, { rows: keep.length, bytes: bytes.length, sha256: sha256(bytes) }));
  }
  const next = Object.assign({}, manifest, { count: kept, items });
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(next, null, 2) + '\n');
  const after = await verify(outDir);
  if (after.rows !== before.rows - removed) throw Error('행 수가 맞지 않습니다');
  // 남은 행에 지울 몰이 없는지 한 번 더
  for (const item of items) {
    const lines = zlib.gunzipSync(fs.readFileSync(path.join(outDir, item.file))).toString('utf8').split('\n').filter(Boolean);
    if (lines.some(l => String(JSON.parse(l)[1]).toLowerCase() === target)) throw Error('거른 뒤에도 남아 있습니다: ' + item.file);
  }
  console.log('R2_PURGE_FILTER_VERIFIED ' + JSON.stringify({ rowsBefore: before.rows, removed, rowsAfter: after.rows, shardsChanged: changed }));
  return { removed, rowsAfter: after.rows, shardsChanged: changed };
}

/* ── 3) 올리기 ────────────────────────────────────────────────── */
async function upload(dir, beforeDir, mall) {
  if (!dir || !beforeDir) throw Error('--dir, --before 가 필요합니다');
  if (opt('confirm-bucket') !== BUCKET) throw Error('--confirm-bucket=' + BUCKET + ' 가 필요합니다');
  if (!mall || opt('confirm-mall-removal') !== mall) throw Error('--confirm-mall-removal=<지울 몰 이름> 이 필요합니다');
  await verify(dir);
  const before = readManifest(beforeDir);
  const after = readManifest(dir);
  const prevByFile = new Map(before.items.map(i => [i.file, i]));
  const { PutObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
  const s3 = client();

  // 그사이 R2 가 바뀌었으면 멈춘다 — 1) 에서 받은 manifest 와 지금 R2 의 manifest 가 같아야 한다.
  const liveManifest = await getBytes(s3, MANIFEST_KEY);
  if (sha256(liveManifest) !== sha256(fs.readFileSync(path.join(beforeDir, 'manifest.json')))) {
    throw Error('R2 manifest 가 내려받은 뒤 바뀌었습니다 — 1) 부터 다시 하세요');
  }

  let put = 0;
  for (const item of after.items) {
    const prev = prevByFile.get(item.file);
    if (prev && prev.sha256 === item.sha256) continue;
    const live = await getBytes(s3, item.key);
    if (sha256(live) !== prev.sha256) throw Error('R2 묶음이 내려받은 뒤 바뀌었습니다: ' + item.key);
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET, Key: item.key, Body: fs.readFileSync(path.join(dir, item.file)), ContentLength: item.bytes,
      ContentType: 'application/x-ndjson', ContentEncoding: 'gzip', CacheControl: 'private,max-age=600',
      Metadata: { sha256: item.sha256, source: 'seosa-mall-purge' }
    }));
    const head = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: item.key }));
    if (Number(head.ContentLength) !== item.bytes || (head.Metadata || {}).sha256 !== item.sha256) {
      throw Error('올린 뒤 확인 실패: ' + item.key);
    }
    put++;
  }
  // manifest 는 맨 마지막에
  const mBytes = fs.readFileSync(path.join(dir, 'manifest.json'));
  const mSha = sha256(mBytes);
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET, Key: MANIFEST_KEY, Body: mBytes, ContentLength: mBytes.length,
    ContentType: 'application/json', CacheControl: 'private,max-age=600',
    Metadata: { sha256: mSha, source: 'seosa-mall-purge' }
  }));
  const mHead = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: MANIFEST_KEY }));
  if (Number(mHead.ContentLength) !== mBytes.length || (mHead.Metadata || {}).sha256 !== mSha) throw Error('manifest 확인 실패');
  console.log('R2_PURGE_UPLOAD_VERIFIED ' + JSON.stringify({ shardsUploaded: put, rows: after.count }));
}

async function main() {
  if (mode === 'download') return download(opt('dir'));
  if (mode === 'filter') return filter(opt('mall'), opt('in'), opt('out'));
  if (mode === 'upload') return upload(opt('dir'), opt('before'), opt('mall') || opt('confirm-mall-removal'));
  console.error('사용법: download --dir=DIR | filter --mall=NAME --in=DIR --out=DIR | upload --dir=DIR --before=DIR --confirm-bucket=' + BUCKET + ' --confirm-mall-removal=NAME');
  process.exitCode = 2;
}

if (require.main === module) {
  main().catch(e => { console.error('R2_PURGE_FAILED ' + e.message); process.exitCode = 1; });
}
module.exports = { filter };
