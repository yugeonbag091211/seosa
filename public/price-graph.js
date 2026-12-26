/*
 * 가격 그래프 (2026-12-26)
 *
 * 가격 기록 창(public/app.js Modal)과 상품 페이지(api/_product-page.js)가 같은 그래프를 쓴다.
 * 계산 · 마크업 · 모양이 이 파일 하나에 있고 외부 라이브러리는 쓰지 않는다.
 *
 * 한눈에 읽히는 것이 먼저다 — 부드러운 선 하나, 글자는 최고 · 최저 둘. 설명이 필요한 기호는 두지 않는다.
 * «그래서 지금은 얼마나 비싼가» 는 그래프 위의 한 문장(sentence)이 말한다.
 *
 * 그리는 규칙
 *   · 선은 확인한 가격을 모두 지나고, 두 점 사이에서 그 둘을 벗어나는 값을 만들지 않는다 (curve).
 *   · 가로축은 날짜다. GAP_DAYS 넘게 확인하지 못한 곳은 같은 선을 옅게 잇는다.
 *   · 세로 폭은 가격의 MIN_SPAN 이상이다 → 1% 움직임이 절벽처럼 보이지 않는다.
 *   · 싸다 · 비싸다는 판정은 서버(api/_deal.js) 한 곳에서만 한다. 여기서는 얼마 차이인지만 적는다.
 *   · 글자는 SVG 가 아니라 HTML 이다 → 화면이 좁아져도 글자는 작아지지 않는다.
 *
 * points 는 [{date:'YYYY-MM-DD', price}] 또는 [['YYYY-MM-DD', price]] (KST 날짜당 한 점).
 */
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PriceGraph = factory();
})(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  var DAY = 86400000;
  var GAP_DAYS = 7;
  var MIN_SPAN = 0.1;
  var CALM = 0.03;                    // 이보다 덜 움직였으면 볼 것이 적다 → 그림을 낮게
  var TOP = 20, BOTTOM = 17;          // 위아래 이름표와 말풍선 자리 (그림 높이의 %)
  var RANGES = [[7, '1주일'], [30, '1개월'], [90, '3개월'], [0, '전체']];

  /* ── 숫자 · 날짜 ─────────────────────────────────────────────── */
  function won(n) { return Math.round(Number(n) || 0).toLocaleString('ko-KR'); }

  function dayOf(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s == null ? '' : s));
    return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY) : null;
  }
  function kstToday() { return Math.floor((Date.now() + 9 * 3600000) / DAY); }
  function dateLabel(d) {
    var t = new Date(d * DAY);
    return (t.getUTCMonth() + 1) + '월 ' + t.getUTCDate() + '일';
  }
  function nearLabel(d, today) {
    return d === today ? '오늘' : d === today - 1 ? '어제' : dateLabel(d);
  }

  /** 'YYYY-MM-DD' → «오늘» · «어제» · «12월 18일» (읽을 수 없으면 빈 문자열) */
  function when(date, today) {
    var d = dayOf(date), t = dayOf(today);
    return d === null ? '' : nearLabel(d, t === null ? kstToday() : t);
  }

  /** 날짜와 가격이 있는 점만, 날짜순으로 하루에 하나씩. */
  function clean(points) {
    return (points || []).map(function(p) {
      return { d: dayOf(Array.isArray(p) ? p[0] : p && p.date), price: Math.round(Number(Array.isArray(p) ? p[1] : p && p.price) || 0) };
    }).filter(function(p) { return p.d !== null && p.price > 0; }).sort(function(a, b) { return a.d - b.d; })
      .filter(function(p, i, all) { return !all[i + 1] || all[i + 1].d !== p.d; });
  }

  /** 고를 수 있는 기간. 기록이 그만큼 길고 그 안에 확인한 날이 둘은 있어야 한다. 고를 것이 없으면 빈 배열. */
  function ranges(points) {
    var pts = clean(points), n = pts.length;
    if (n < 2 || pts.every(function(p) { return p.price === pts[0].price; })) return [];
    var last = pts[n - 1].d;
    var out = RANGES.filter(function(r) { return !r[0] || (last - pts[0].d >= r[0] && pts[n - 2].d > last - r[0]); })
      .map(function(r) { return { days: r[0], label: r[1] }; });
    return out.length > 1 ? out : [];
  }

  /* 같은 가격을 이어서 확인한 구간 [{ from, to, price }] — 날짜별 가격 표에 쓴다. */
  function runs(pts) {
    return pts.reduce(function(out, p) {
      var cur = out[out.length - 1];
      if (cur && cur.price === p.price && p.d - cur.to - 1 <= GAP_DAYS) cur.to = p.d;
      else out.push({ from: p.d, to: p.d, price: p.price });
      return out;
    }, []);
  }

  /*
   * 점을 모두 지나는 부드러운 선. 점 사이마다 «C…» 하나를 낸다.
   * 기울기를 양옆 기울기의 세 배 안에 두면(monotone cubic) 두 점보다 높거나 낮은 값이 생기지 않는다.
   */
  function curve(ps) {
    var n = ps.length, slope = [], t = [], i;
    for (i = 0; i < n - 1; i++) slope[i] = (ps[i + 1].y - ps[i].y) / (ps[i + 1].x - ps[i].x);
    for (i = 0; i < n; i++) {
      var a = slope[i - 1], b = slope[i];
      t[i] = i === 0 ? b : i === n - 1 ? a : a * b <= 0 ? 0 : (a < 0 ? -1 : 1) * Math.min(Math.abs(a), Math.abs(b));
    }
    return slope.map(function(_, k) {
      var p = ps[k], q = ps[k + 1], w = (q.x - p.x) / 3;
      return 'C' + [at(p.x + w, p.y + t[k] * w), at(q.x - w, q.y - t[k + 1] * w), at(q.x, q.y)].join(' ');
    });
  }
  function at(x, y) { return (x * 10).toFixed(1) + ' ' + (y * 10).toFixed(1); }

  /* 가로축 글자. 한 달 반이 넘으면 달 이름, 그보다 짧으면 날짜. 끝은 늘 마지막 날. */
  function ticksOf(start, last, today) {
    var n = last - start, out = [], i;
    if (n > 45) {
      var t = new Date(start * DAY), y = t.getUTCFullYear(), m = t.getUTCMonth();
      for (i = 0; i < 60; i++) {
        var d = Math.max(start, Math.round(Date.UTC(y, m + i, 1) / DAY));
        if (d >= last) break;
        out.push({ x: (d - start) / n * 100, label: ((m + i) % 12 + 1) + '월' });
      }
      if (out[1] && out[1].x < 13) out.shift();   // 며칠뿐인 첫 달은 다음 달에 자리를 내준다
      var step = Math.ceil(out.length / 6);
      out = out.filter(function(_, k) { return k % step === 0; });
    } else {
      var cuts = Math.min(n, n > 10 ? 3 : 2);
      for (i = 0; i < cuts; i++) {
        var off = Math.round(n * i / cuts);
        out.push({ x: off / n * 100, label: dateLabel(start + off) });
      }
    }
    return out.filter(function(k) { return k.x < 84; }).concat({ x: 100, label: nearLabel(last, today) });
  }

  /** 그림에 필요한 모든 값. 점이 둘 미만이면 null. 좌표는 전부 % 다. */
  function model(points, opts) {
    opts = opts || {};
    var all = clean(points), last = all[all.length - 1], days = Number(opts.days) || 0;
    var pts = all.filter(function(p) { return !days || p.d > last.d - days; });
    if (pts.length < 2) return null;
    var start = pts[0].d, n = last.d - start;

    var price = function(p) { return p.price; };
    var min = Math.min.apply(null, pts.map(price)), max = Math.max.apply(null, pts.map(price));
    var lo = Math.min(min, max * (1 - MIN_SPAN));
    var ps = pts.map(function(p) {
      return { d: p.d, price: p.price, x: (p.d - start) / n * 100, y: TOP + (max - p.price) / (max - lo) * (100 - TOP - BOTTOM) };
    });
    // 같은 값이 여러 날이면 가장 최근 날에 표시한다.
    var latest = function(v) { return ps.filter(function(p) { return p.price === v; }).pop(); };

    var line = '', gap = '', drawing = false, legs = curve(ps);
    legs.forEach(function(leg, i) {
      var from = 'M' + at(ps[i].x, ps[i].y);
      if (ps[i + 1].d - ps[i].d - 1 > GAP_DAYS) { gap += from + leg; drawing = false; }
      else { line += (drawing ? '' : from) + leg; drawing = true; }
    });

    var whole = all.map(price), top = Math.max.apply(null, whole);
    var today = dayOf(opts.today) === null ? kstToday() : dayOf(opts.today);
    return {
      days: days, start: start, today: today, points: ps,
      // 기간을 바꿔도 높이가 그대로여야 누르던 버튼이 움직이지 않는다 → 높이는 전체 기록으로 정한다.
      calm: top - Math.min.apply(null, whole) < top * CALM,
      min: min, max: max, flat: min === max, low: latest(min), high: latest(max), now: ps[ps.length - 1],
      line: line, gap: gap, area: 'M0 1000L' + at(ps[0].x, ps[0].y) + legs.join('') + 'V1000Z',
      ticks: ticksOf(start, last.d, today)
    };
  }

  /** 그래프가 보여 주는 것을 한 문장으로. 점이 둘 미만이면 빈 문자열. */
  function sentence(points, opts) {
    var m = model(points, opts);
    if (!m) return '';
    var fresh = isFresh(m);
    if (m.flat) return '확인한 ' + m.points.length + '일 동안 가격이 그대로예요.';
    if (m.now.price === m.min) return fresh ? '확인한 가격 중 지금이 가장 싸요.' : '마지막으로 확인한 가격이 가장 쌌어요.';
    return '가장 쌌던 ' + nearLabel(m.low.d, m.today) + '보다 ' + won(m.now.price - m.min) + '원 ' + (fresh ? '비싸요.' : '비쌌어요.');
  }
  // 며칠째 확인하지 못한 상품은 지금 가격을 모른다 → «지금» 이라고 말하지 않는다.
  function isFresh(m) { return m.today - m.now.d <= 1; }

  /* ── 마크업 ──────────────────────────────────────────────────── */
  function pc(v) { return Math.round(v * 100) / 100 + '%'; }
  /* 이름표는 left:x% 에서 자기 폭의 x% 만큼 되민다 — 어느 자리에서도 그림 밖으로 나가지 않는다. */
  function spot(x, y) { return 'left:' + pc(x) + ';top:' + pc(y) + ';--x:-' + pc(x); }

  function summary(m) {
    return dateLabel(m.start) + '부터 ' + nearLabel(m.now.d, m.today) + '까지 가격 그래프, 마지막 가격 ' + won(m.now.price) + '원, 최저 '
      + won(m.min) + '원(' + nearLabel(m.low.d, m.today) + '), 최고 ' + won(m.max) + '원(' + nearLabel(m.high.d, m.today) + ')';
  }

  function pointText(m, i) {
    var p = m.points[i], diff = p.price - m.now.price, now = isFresh(m) ? '지금' : '마지막 확인';
    return {
      price: won(p.price) + '원',
      date: dateLabel(p.d) + ' (' + '일월화수목금토'.charAt(new Date(p.d * DAY).getUTCDay()) + ')',
      diff: p === m.now ? now + ' 가격' : diff === 0 ? now + ' 가격과 같아요'
        : now + '보다 ' + won(Math.abs(diff)) + '원 ' + (diff < 0 ? '쌌어요' : '비쌌어요'),
      kind: diff < 0 ? 'is-down' : diff > 0 ? 'is-up' : ''
    };
  }

  function view(m) {
    var last = m.points.length - 1, t = pointText(m, last);
    var label = function(kind, name, p) {
      return '<span class="pg-lab is-' + kind + '" style="' + spot(p.x, p.y) + '">' + name + ' <b>' + won(p.price) + '원</b>'
        + (p === m.now ? '' : ' ' + nearLabel(p.d, m.today)) + '</span>';
    };
    return '<div class="pg-plot' + (m.calm ? ' is-calm' : '') + '" tabindex="0" role="slider" aria-label="' + summary(m) + '" aria-valuemin="0" aria-valuemax="' + last
      + '" aria-valuenow="' + last + '" aria-valuetext="' + t.date + ' ' + t.price + '">'
      + '<svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">'
      +   '<defs><linearGradient id="pg-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-opacity=".17"/><stop offset="1" stop-opacity="0"/></linearGradient></defs>'
      +   '<path class="pg-area" d="' + m.area + '"/>'
      +   (m.gap ? '<path class="pg-gap" d="' + m.gap + '"/>' : '')
      +   '<path class="pg-line" d="' + m.line + '"/>'
      + '</svg>'
      + (m.flat ? '<span class="pg-lab is-high" style="' + spot(50, m.now.y) + '">가격이 그대로예요</span>'
        : label('high', '최고', m.high) + label('low', '최저', m.low))
      + (m.flat || m.low === m.now ? '' : '<i class="pg-dot is-low" style="' + spot(m.low.x, m.low.y) + '"></i>')
      + '<i class="pg-dot is-now" style="' + spot(100, m.now.y) + '"></i>'
      + '<i class="pg-rule" hidden></i><i class="pg-dot is-at" hidden></i><span class="pg-tip" hidden></span>'
      + '</div>'
      + '<div class="pg-x" aria-hidden="true">' + m.ticks.map(function(k) {
        return '<span style="left:' + pc(k.x) + ';--x:' + (k.x < 5 ? '0' : k.x === 100 ? '-100%' : '-50%') + '">' + k.label + '</span>';
      }).join('') + '</div>';
  }

  function tabs(points, days) {
    var list = ranges(points);
    return list.length ? '<div class="pg-tabs" role="group" aria-label="그래프 기간">' + list.map(function(r) {
      return '<button type="button" data-days="' + r.days + '" aria-pressed="' + (r.days === days) + '">' + r.label + '</button>';
    }).join('') + '</div>' : '';
  }

  /** 그래프 전체. 서버가 먼저 그려 둘 때도 이것을 쓴다. 점이 둘 미만이면 빈 문자열. */
  function html(points, opts) {
    var m = model(points, opts);
    return m ? '<div class="pg-view">' + view(m) + '</div>' + tabs(points, m.days) : '';
  }

  /** 날짜별 가격 — 그래프와 같은 내용을 글자로. 최근 것이 위. */
  function table(points, opts) {
    var pts = clean(points);
    if (!pts.length) return '';
    var today = dayOf(opts && opts.today);
    if (today === null) today = kstToday();
    var list = runs(pts);
    return '<table class="pg-table"><thead><tr><th scope="col">기간</th><th scope="col">가격</th><th scope="col">변화</th></tr></thead><tbody>'
      + list.map(function(r, i) {
        var diff = i ? r.price - list[i - 1].price : 0;
        var span = r.to === r.from ? nearLabel(r.from, today) : dateLabel(r.from) + ' ~ ' + nearLabel(r.to, today);
        return '<tr><td>' + span + '</td><td>' + won(r.price) + '원</td><td' + (diff ? ' class="' + (diff < 0 ? 'is-down' : 'is-up') + '"' : '') + '>'
          + (!i ? '첫 기록' : diff ? (diff < 0 ? '▼ ' : '▲ ') + won(Math.abs(diff)) + '원' : '그대로') + '</td></tr>';
      }).reverse().join('') + '</tbody></table>'
      + (pts.some(function(p, i) { return i && p.d - pts[i - 1].d - 1 > GAP_DAYS; }) ? '<p class="pg-note">그래프의 옅은 선은 일주일 넘게 가격을 확인하지 못한 기간이에요.</p>' : '');
  }

  /* ── 모양 ────────────────────────────────────────────────────── */
  var CSS = [
    '.pg{--pg-ink:var(--ink,#2B2A29);--pg-soft:var(--soft,#5C5A57);--pg-line:var(--line,#E4E2DF);--pg-bg:var(--bg,#fff);--pg-low:var(--down,#0b7a4b);--pg-high:var(--up,#c9362b);--pg-tone:var(--accent,#B8431B);color:var(--pg-ink)}',
    '.pg [hidden]{display:none!important}',
    '.pg-plot{position:relative;height:var(--pg-h,264px);margin-right:8px;cursor:crosshair;touch-action:pan-y;-webkit-user-select:none;user-select:none}',
    '.pg-plot.is-calm{height:172px}',
    '.pg-plot svg{position:absolute;inset:0;display:block;width:100%;height:100%;max-height:none;overflow:visible}',
    '.pg-plot path{fill:none;stroke:var(--pg-tone);stroke-width:2.75;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}',
    '.pg-plot .pg-area{fill:url(#pg-fade);stroke:none}',
    '.pg-plot .pg-gap{opacity:.32}',
    '.pg stop{stop-color:var(--pg-tone)}',
    '.pg-dot{position:absolute;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;background:var(--pg-tone);box-shadow:0 0 0 2.5px var(--pg-bg);pointer-events:none}',
    '.pg-dot.is-low{background:var(--pg-low)}',
    '.pg-dot.is-now{width:14px;height:14px;margin:-7px 0 0 -7px}',
    '.pg-lab{position:absolute;z-index:1;white-space:nowrap;font-size:.86rem;line-height:1.35;color:var(--pg-soft);transform:translate(var(--x),13px);pointer-events:none}',
    '.pg-lab.is-high{transform:translate(var(--x),calc(-100% - 13px))}',
    '.pg-lab b{font-size:.95rem;font-weight:700;color:var(--pg-ink)}.pg-lab.is-low b{color:var(--pg-low)}',
    '.pg-rule{position:absolute;top:0;bottom:0;width:1px;background:var(--pg-soft);opacity:.4;pointer-events:none}',
    '.pg-tip{position:absolute;top:-10px;z-index:2;display:block;padding:5px 11px 6px;border:1px solid var(--pg-line);border-radius:6px;background:var(--pg-bg);box-shadow:0 4px 18px rgba(0,0,0,.12);color:var(--pg-soft);font-size:.8rem;line-height:1.35;white-space:nowrap;transform:translateX(var(--x));pointer-events:none}',
    '.pg-plot.is-calm .pg-tip{top:auto;bottom:4px}',
    '.pg-tip b{margin-right:7px;font-size:1rem;font-weight:700;color:var(--pg-ink)}.pg-tip em{display:block;font-style:normal;font-weight:600}',
    '.pg-tip .is-down{color:var(--pg-low)}.pg-tip .is-up{color:var(--pg-high)}',
    '.pg-x{position:relative;height:1.5em;margin:6px 8px 0 0;font-size:.8rem;line-height:1.5;color:var(--pg-soft)}',
    '.pg-x span{position:absolute;white-space:nowrap;transform:translateX(var(--x))}',
    '.pg-tabs{display:flex;gap:30px;margin-top:8px}',
    '.pg-tabs button{position:relative;min-height:44px;padding:0;border:0;background:none;color:var(--pg-soft);font:inherit;font-size:.94rem;cursor:pointer}',
    '.pg-tabs button::after{content:"";position:absolute;left:0;right:0;bottom:6px;height:2px}',
    '.pg-tabs button:hover{color:var(--pg-ink)}',
    '.pg-tabs button[aria-pressed="true"]{color:var(--pg-ink);font-weight:700}',
    '.pg-tabs button[aria-pressed="true"]::after{background:currentColor}',
    '.pg-tabs button:focus-visible,.pg-plot:focus-visible{outline:2px solid var(--pg-ink);outline-offset:2px}',
    '.pg-table{width:100%;border-collapse:collapse;font-size:.84rem;font-variant-numeric:tabular-nums}',
    '.pg-table th,.pg-table td{padding:8px 0;border-top:1px solid var(--line,#e6e8eb);text-align:right;font-weight:400;white-space:nowrap}',
    '.pg-table th{border-top:0;padding-top:0;font-size:.76rem;color:var(--soft,#5b616b)}',
    '.pg-table th:first-child,.pg-table td:first-child{text-align:left;color:var(--soft,#5b616b)}',
    '.pg-table td:nth-child(2){font-weight:600}.pg-table td:last-child{width:33%;color:var(--soft,#5b616b)}',
    '.pg-note{margin:10px 0 0;font-size:.8rem;line-height:1.5;color:var(--soft,#5C5A57)}',
    '.pg-table .is-down{color:var(--down,#0b7a4b)!important}.pg-table .is-up{color:var(--up,#c9362b)!important}',
    '@media(max-width:640px){.pg{--pg-h:226px}.pg-tabs{justify-content:space-between;gap:0}.pg-tabs button{flex:1}.pg-tabs button::after{left:50%;right:auto;width:2.6em;margin-left:-1.3em}}'
  ].join('\n');

  /* ── 움직임 (브라우저) ────────────────────────────────────────── */
  function show(root, st, i) {
    var plot = root.querySelector('.pg-plot'), m = st.m;
    if (!plot || !m) return;
    i = Math.max(0, Math.min(m.points.length - 1, i));
    st.at = i;
    var p = m.points[i], t = pointText(m, i);
    var rule = plot.querySelector('.pg-rule'), dot = plot.querySelector('.is-at'), tip = plot.querySelector('.pg-tip');
    rule.style.left = pc(p.x);
    dot.style.cssText = spot(p.x, p.y);
    tip.style.cssText = 'left:' + pc(p.x) + ';--x:-' + pc(p.x);
    tip.textContent = '';
    var b = document.createElement('b'), e = document.createElement('em');
    b.textContent = t.price; e.textContent = t.diff; e.className = t.kind;
    tip.appendChild(b); tip.appendChild(document.createTextNode(t.date)); tip.appendChild(e);
    rule.hidden = dot.hidden = tip.hidden = false;
    // 말풍선에 걸친 이름표는 잠시 감춘다 — 반쯤 가려진 숫자가 옆으로 삐져나오지 않게.
    var box = tip.getBoundingClientRect();
    [].forEach.call(plot.querySelectorAll('.pg-lab'), function(el) {
      var r = el.getBoundingClientRect();
      el.style.visibility = r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom ? 'hidden' : '';
    });
    plot.setAttribute('aria-valuenow', String(i));
    plot.setAttribute('aria-valuetext', [t.date, t.price, t.diff].join(' '));
  }

  function hide(root, st) {
    if (st.at < 0) return;
    st.at = -1;
    ['.pg-rule', '.is-at', '.pg-tip'].forEach(function(s) {
      var el = root.querySelector(s);
      if (el) el.hidden = true;
    });
    [].forEach.call(root.querySelectorAll('.pg-lab'), function(el) { el.style.visibility = ''; });
  }

  function follow(root, st, e) {
    var plot = e.target.closest && e.target.closest('.pg-plot');
    if (!plot || !st.m) { if (e.pointerType === 'mouse') hide(root, st); return; }
    var r = plot.getBoundingClientRect();
    var x = (e.clientX - r.left) / r.width * 100, best = 0;
    st.m.points.forEach(function(p, i) {
      if (Math.abs(p.x - x) < Math.abs(st.m.points[best].x - x)) best = i;
    });
    show(root, st, best);
  }

  function bind(root, st) {
    root.addEventListener('click', function(e) {
      var b = e.target.closest && e.target.closest('.pg-tabs button');
      if (!b) return;
      st.days = Number(b.getAttribute('data-days')) || 0;
      [].forEach.call(root.querySelectorAll('.pg-tabs button'), function(x) { x.setAttribute('aria-pressed', String(x === b)); });
      st.m = model(st.points, st);
      st.at = -1;
      root.querySelector('.pg-view').innerHTML = view(st.m);
    });
    root.addEventListener('pointerdown', function(e) { follow(root, st, e); });
    root.addEventListener('pointermove', function(e) { follow(root, st, e); });
    root.addEventListener('pointerleave', function(e) { if (e.pointerType === 'mouse') hide(root, st); });
    // 손가락으로 고른 날짜는 그래프 밖을 누를 때까지 남는다 — 손을 떼고 읽을 수 있게.
    document.addEventListener('pointerdown', function(e) { if (st.at >= 0 && !root.contains(e.target)) hide(root, st); });
    root.addEventListener('focusin', function(e) {
      if (st.at < 0 && e.target.matches('.pg-plot:focus-visible')) show(root, st, st.m.points.length - 1);
    });
    root.addEventListener('focusout', function() { hide(root, st); });
    root.addEventListener('keydown', function(e) {
      if (!e.target.matches('.pg-plot')) return;
      var end = st.m.points.length - 1, at = st.at < 0 ? end : st.at;
      var to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: end }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      show(root, st, to);
    });
  }

  /** el 안에 그린다. 같은 el 에 다시 부르면 내용만 바뀐다. 그릴 수 없으면 false. */
  function mount(el, points, opts) {
    if (!document.getElementById('pg-css')) {
      var s = document.createElement('style');
      s.id = 'pg-css';
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    var st = el._pg;
    if (!st) { st = el._pg = {}; bind(el, st); }
    st.points = points;
    st.today = opts && opts.today;
    st.days = 0;
    st.at = -1;
    st.m = model(points, st);
    el.classList.add('pg');
    el.innerHTML = html(points, st);
    return !!st.m;
  }

  /* 서버가 먼저 그려 둔 그래프(상품 페이지)에 움직임을 붙인다. */
  if (typeof document !== 'undefined' && document.addEventListener) {
    var boot = function() {
      [].forEach.call(document.querySelectorAll('[data-price-graph]'), function(el) {
        try { mount(el, JSON.parse(el.getAttribute('data-price-graph'))); } catch (e) { /* 먼저 그려 둔 그림이 그대로 남는다 */ }
      });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }

  return { CSS: CSS, won: won, when: when, clean: clean, ranges: ranges, model: model, sentence: sentence, pointText: pointText, html: html, table: table, mount: mount };
});
