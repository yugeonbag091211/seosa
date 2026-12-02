'use strict';
/*
 * 전환(conversion) 정규화 — 순수 함수.
 *
 * ── 이 파일이 지키는 단 하나의 선 ──────────────────────────────────
 *
 *     클릭은 구매가 아니다.
 *
 * affiliate_click 은 funnel_events 로 가고, 여기서 만드는 행만 conversions
 * 로 간다. 이 파일에는 클릭에서 전환을 «추정» 하는 코드가 없고, 만들 자리도
 * 두지 않는다. 클릭 수 × 단가 = GMV 는 매출이 아니라 희망이다.
 *
 * ── 왜 «주문 접수» 를 CONFIRMED 로 보지 않는가 ─────────────────────
 *
 * 파트너의 «주문 접수» 는 정산 확정이 아니다. 접수를 확정으로 세면 나중에
 * 취소될 주문까지 매출로 잡히고, 되돌릴 때쯤엔 이미 그 숫자로 의사결정이
 * 끝나 있다.
 */

/* ==================================================================
 *  1) 내부 표준 상태
 * ================================================================== */

const STATUS = {
  ORDERED: 'ORDERED',      // 주문 접수 — 아직 확정 아님
  PENDING: 'PENDING',      // 파트너 검수 중
  CONFIRMED: 'CONFIRMED',  // 확정 — ★ 이것만 매출로 센다
  CANCELLED: 'CANCELLED',  // 취소
  UNKNOWN: 'UNKNOWN'       // 파트너가 모르는 값을 줬다 (버리지 않고 남긴다)
};

function canonicalStatus(partner, raw) {
  const s = String(raw == null ? '' : raw).trim();
  /*
   * 쿠팡은 매핑하지 않는다.
   *
   * 2026-09-07 실측 probe: orders 리포트는 HTTP 200 / rCode 0 이지만 data 가
   * 0건이라 «어떤 필드로 상태를 표현하는지» 를 보지 못했고, cancel 리포트는
   * 404 였다. 의미를 모르는 값을 CONFIRMED 로 접는 것은 매출을 지어내는
   * 일이다. 확인될 때까지 UNKNOWN 으로 둔다.
   */
  return STATUS.UNKNOWN;
}

/** 매출로 세는 상태인가. 회계 규칙이 이 한 줄에 다 보이게 둔다. */
function countsAsRevenue(status) { return status === STATUS.CONFIRMED; }

/* ==================================================================
 *  2) attribution 토큰 — 쿠팡 subId
 *
 *  ★ 개인정보를 담지 않는다.
 *    이메일·계정 id·원본 visitor_id·상품명을 넣지 않는다. 파트너 응답으로
 *    되돌아오는 값이라 파트너 쪽 로그에도 남고, 우리가 지울 수 없다.
 *
 *  ★ 무엇을 담는가 — 불투명 난수(opaque token) 또는 비개인 캠페인 코드.
 *      길이   최대 50자
 *      수명   토큰 자체는 상태를 갖지 않는다. conversions.sub_id 에 남을 뿐
 *             다른 표와 조인하지 않는다 — 개인을 되짚는 경로를 만들지 않는다.
 *      용도   "이 전환이 어느 캠페인/화면에서 왔는가" 하나뿐이다.
 *
 *  ★ 법률 단정을 하지 않는다. "개인정보가 아니다"·"PIPA 완전 준수" 같은
 *    문장을 코드나 문서에 쓰지 않는다 — 우리가 판단할 자리가 아니다.
 * ================================================================== */

const SUBID_MAX = 50;
/** 허용 문자: 영숫자·하이픈·밑줄. 그 외는 통째로 거부한다(잘라 쓰지 않는다). */
const SUBID_RE = /^[A-Za-z0-9_-]{1,50}$/;
/** 캠페인 코드 화이트리스트. 화면 이름이지 개인이 아니다. */
const CAMPAIGNS = ['hotdeal', 'search', 'product', 'radar', 'home', 'compare', 'ai'];

/**
 * attribution 토큰을 만든다. 부르는 쪽이 개인 값을 넘겨도 통과시키지 않는다.
 *
 * @param {string} campaign CAMPAIGNS 안의 값
 * @param {string} nonce    불투명 난수 (선택). 없으면 캠페인만 남긴다.
 * @returns {string} 안전하지 않으면 빈 문자열
 */
function attributionToken(campaign, nonce) {
  const c = String(campaign || '').trim().toLowerCase();
  if (CAMPAIGNS.indexOf(c) === -1) return '';
  const n = String(nonce || '').trim();
  if (!n) return c;
  // 난수처럼 생기지 않은 값(이메일·계정 id 등)은 붙이지 않는다.
  if (!/^[A-Za-z0-9]{6,32}$/.test(n)) return c;
  const t = c + '-' + n;
  return t.length <= SUBID_MAX ? t : c;
}

/** 파트너가 돌려준 토큰을 저장 전에 검증한다. 이상하면 버린다. */
function safeSubId(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (s.length > SUBID_MAX) return '';
  if (!SUBID_RE.test(s)) return '';
  // 이메일·전화번호 모양이면 우리 토큰이 아니다 — 저장하지 않는다.
  if (/@/.test(s) || /^\d{9,}$/.test(s)) return '';
  return s;
}

/* ==================================================================
 *  3) 값 정리 도우미
 * ================================================================== */

function int(v) { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : 0; }
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); }

/** 'YYYY-MM-DD ...' 또는 'YYYYMMDD' → 'YYYY-MM-DD'. 못 읽으면 빈 문자열. */
function toDate(v) {
  const s = String(v == null ? '' : v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  return '';
}
function toTs(v) {
  const d = toDate(v);
  if (!d) return null;
  const s = String(v).trim();
  const t = Date.parse(/\d{2}:\d{2}/.test(s) ? s.replace(' ', 'T') + 'Z' : d + 'T00:00:00Z');
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/* ==================================================================
 *  4) 집계 — ordered / confirmed / cancelled 를 «절대» 섞지 않는다
 * ================================================================== */

function summarize(rows) {
  const out = {
    total: 0,
    byStatus: { ORDERED: 0, PENDING: 0, CONFIRMED: 0, CANCELLED: 0, UNKNOWN: 0 },
    orderedGmv: 0, confirmedGmv: 0, cancelledGmv: 0, commissionRevenue: 0
  };
  (rows || []).forEach(r => {
    if (!r) return;
    out.total++;
    const s = String(r.status || STATUS.UNKNOWN);
    if (out.byStatus[s] == null) out.byStatus[s] = 0;
    out.byStatus[s]++;
    const gmv = int(r.gmv);
    /*
     * ★ ORDERED/PENDING 은 «주문됐다» 이지 «확정» 이 아니다. orderedGmv 는
     *   참고값이고 매출이 아니다. confirmedGmv 와 절대 합치지 않는다.
     */
    if (s === STATUS.ORDERED || s === STATUS.PENDING) out.orderedGmv += gmv;
    if (s === STATUS.CONFIRMED) {
      out.confirmedGmv += gmv;
      out.commissionRevenue += int(r.commission);   // 확정 건의 실제 수수료만
    }
    if (s === STATUS.CANCELLED) out.cancelledGmv += gmv;
  });
  return out;
}

module.exports = {
  STATUS, CAMPAIGNS, SUBID_MAX,
  canonicalStatus, countsAsRevenue, attributionToken, safeSubId,
  summarize,
  _internal: { toDate, toTs, int, str }
};
