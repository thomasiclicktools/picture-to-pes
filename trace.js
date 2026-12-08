/* trace.js — turns a picture into cut lines (SVG) for a cutting machine.
   Uses the same colour reduction as the embroidery side, then traces each
   shape's edge into smooth, closed paths measured in millimetres. */
(function (root) {
  'use strict';
  var Core = root.EmbCore || (typeof require !== 'undefined' ? require('./emb-core.js') : null);
  var Dig = root.Digitize || (typeof require !== 'undefined' ? require('./digitize.js') : null);

  // fill enclosed holes: anything not reachable from the border is inside
  function fillHoles(m, W, H) {
    var out = new Uint8Array(W * H), st = [];
    for (var x = 0; x < W; x++) st.push(x, (H - 1) * W + x);
    for (var y = 0; y < H; y++) st.push(y * W, y * W + W - 1);
    while (st.length) {
      var p = st.pop(); if (m[p] || out[p]) continue; out[p] = 1;
      var px = p % W;
      if (px > 0) st.push(p - 1); if (px < W - 1) st.push(p + 1); if (p >= W) st.push(p - W); if (p < W * (H - 1)) st.push(p + W);
    }
    var r = new Uint8Array(W * H); for (var i = 0; i < W * H; i++) r[i] = out[i] ? 0 : 1; return r;
  }

  // grow a shape by r pixels (chamfer distance, close enough to round)
  function grow(m, W, H, r) {
    if (r <= 0) return m;
    var INF = 1e9, d = new Float32Array(W * H), i, x, y;
    for (i = 0; i < W * H; i++) d[i] = m[i] ? 0 : INF;
    var a = 1, b = Math.SQRT2;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) { i = y * W + x; var v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + a); if (y > 0) { v = Math.min(v, d[i - W] + a); if (x > 0) v = Math.min(v, d[i - W - 1] + b); if (x < W - 1) v = Math.min(v, d[i - W + 1] + b); } d[i] = v; }
    for (y = H - 1; y >= 0; y--) for (x = W - 1; x >= 0; x--) { i = y * W + x; var u = d[i];
      if (x < W - 1) u = Math.min(u, d[i + 1] + a); if (y < H - 1) { u = Math.min(u, d[i + W] + a); if (x < W - 1) u = Math.min(u, d[i + W + 1] + b); if (x > 0) u = Math.min(u, d[i + W - 1] + b); } d[i] = u; }
    var out = new Uint8Array(W * H); for (i = 0; i < W * H; i++) out[i] = d[i] <= r ? 1 : 0; return out;
  }

  // remove parts narrower than 2r (they can't be cut cleanly): shrink by r, then grow back, inside the shape
  function open(m, W, H, r) {
    if (r <= 0) return m;
    var inv = new Uint8Array(W * H), i; for (i = 0; i < W * H; i++) inv[i] = m[i] ? 0 : 1;
    var g = grow(inv, W, H, r), er = new Uint8Array(W * H); for (i = 0; i < W * H; i++) er[i] = g[i] ? 0 : 1;
    var back = grow(er, W, H, r); for (i = 0; i < W * H; i++) back[i] = back[i] && m[i] ? 1 : 0; return back;
  }
  function area(poly) { var s = 0; for (var i = 0; i < poly.length - 1; i++) s += poly[i][0] * poly[i + 1][1] - poly[i + 1][0] * poly[i][1]; return s / 2; }

  // Douglas–Peucker on a closed loop
  function simplify(pts, eps) {
    if (pts.length < 4) return pts;
    var keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    // split the loop at the point farthest from the start so both halves simplify well
    var far = 0, fd = -1; for (var i = 1; i < pts.length - 1; i++) { var dd = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (dd > fd) { fd = dd; far = i; } }
    keep[far] = 1;
    var stack = [[0, far], [far, pts.length - 1]];
    while (stack.length) {
      var s = stack.pop(), a = pts[s[0]], b = pts[s[1]], md = -1, mi = -1, L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
      for (i = s[0] + 1; i < s[1]; i++) { var q = pts[i], dist = Math.abs((b[0] - a[0]) * (a[1] - q[1]) - (a[0] - q[0]) * (b[1] - a[1])) / L; if (dist > md) { md = dist; mi = i; } }
      if (md > eps) { keep[mi] = 1; stack.push([s[0], mi], [mi, s[1]]); }
    }
    return pts.filter(function (_, k) { return keep[k]; });
  }

  // closed polygon -> SVG path with smooth curves, keeping sharp corners sharp
  function toPath(pts, f) {
    var n = pts.length - 1; if (n < 3) return '';
    var P = pts.slice(0, n);
    function at(i) { return P[(i + n) % n]; }
    function fmt(v) { return (Math.round(v * f * 100) / 100).toString(); }
    var sharp = P.map(function (p, i) {
      var a = at(i - 1), b = at(i + 1), ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
      var c = (ux * vx + uy * vy) / ((Math.hypot(ux, uy) * Math.hypot(vx, vy)) || 1);
      return c < 0.5; // turns sharper than 60 degrees stay as corners
    });
    var d = 'M' + fmt(P[0][0]) + ' ' + fmt(P[0][1]);
    for (var i = 0; i < n; i++) {
      var p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
      var t1 = sharp[i] ? [0, 0] : [(p2[0] - p0[0]) / 6, (p2[1] - p0[1]) / 6];
      var t2 = sharp[(i + 1) % n] ? [0, 0] : [(p3[0] - p1[0]) / 6, (p3[1] - p1[1]) / 6];
      if (!t1[0] && !t1[1] && !t2[0] && !t2[1]) d += 'L' + fmt(p2[0]) + ' ' + fmt(p2[1]);
      else d += 'C' + fmt(p1[0] + t1[0]) + ' ' + fmt(p1[1] + t1[1]) + ' ' + fmt(p2[0] - t2[0]) + ' ' + fmt(p2[1] - t2[1]) + ' ' + fmt(p2[0]) + ' ' + fmt(p2[1]);
    }
    return d + 'Z';
  }

  function traceMask(m, W, H, px, o) {
    var polys = Dig.contours(function (x, y) { return x >= 0 && y >= 0 && x < W && y < H && m[y * W + x] === 1; }, W, H);
    var eps = [1.8, 1.1, 0.6][o.smooth - 1], minA = [4, 2, 0.8][o.smooth - 1] / (px * px);
    var paths = [], count = 0;
    polys.forEach(function (poly) {
      if (Math.abs(area(poly)) < minA) return;
      var s = simplify(Dig.smooth(poly), eps);
      if (s.length < 4) return;
      var d = toPath(s, px); if (d) { paths.push(d); count++; }
    });
    return { d: paths.join(''), count: count };
  }

  /* opts: mode 'outline'|'layers', colors, removeBg, keepInner, smooth 1..3, border (mm), fillHoles, px (mm per pixel) */
  function trace(img, opts) {
    // background-coloured areas inside (a white face, the gap by an arm) stay open, so the card it is mounted on shows through
    // opts.base: colour of what it goes on (card, T-shirt) when not white. Parts of that colour are left open, and white parts become pieces
    var base = opts.base && opts.mode === 'layers' ? Core.lab(opts.base[0], opts.base[1], opts.base[2]) : null;
    var seg = Dig.digitize(img, { colors: opts.mode === 'outline' ? Math.max(2, opts.colors) : opts.colors, removeBg: opts.removeBg, keepInner: base ? true : opts.keepInner, detail: opts.smooth, px: opts.px, segmentOnly: true });
    var W = seg.W, H = seg.H, lab = seg.labels, px = opts.px, N = W * H, layers = [];
    if (!seg.order) return { layers: [], W: W, H: H, px: px };
    // add a margin so a border can grow outwards
    var pad = Math.ceil((opts.border || 0) / px) + 2, W2 = W + pad * 2, H2 = H + pad * 2;
    function padded(test) { var m = new Uint8Array(W2 * H2); for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) if (test(lab[y * W + x])) m[(y + pad) * W2 + x + pad] = 1; return m; }
    function finish(m) { if (opts.fillHoles) m = fillHoles(m, W2, H2); return grow(m, W2, H2, (opts.border || 0) / px); }
    if (opts.mode === 'outline') {
      var m = finish(padded(function (v) { return v !== -1; }));
      var t = traceMask(m, W2, H2, px, opts); layers.push({ pec: 20, rgb: [40, 40, 40], name: 'Outline', d: t.d, count: t.count });
    } else {
      // the darkest colour, when it is the drawn outline, becomes one solid backing piece of the whole figure;
      // the other colours sit on top of it and the backing shows between them as the outlines, arms and legs
      var lum = function (L) { var c = Core.PEC[L]; return Core.lab(c[0], c[1], c[2])[0]; };
      var isBase = function (L) { if (!base) return false; var c = Core.PEC[L], q = Core.lab(c[0], c[1], c[2]); return Math.hypot(q[0] - base[0], q[1] - base[1], q[2] - base[2]) < 18; };
      var dark = seg.order.filter(function (L) { return lum(L) < 30 && !isBase(L); }).sort(function (a, b) { return lum(a) - lum(b); })[0];
      var minW = 1.0 / px; // pieces narrower than about 2 mm are left to the backing
      if (dark !== undefined) {
        var bm = grow(padded(function (v) { return v !== -1; }), W2, H2, (opts.border || 0) / px); if (opts.fillHoles) bm = fillHoles(bm, W2, H2);
        var tb = traceMask(bm, W2, H2, px, opts); if (tb.count) layers.push({ pec: dark, rgb: Core.PEC[dark].slice(0, 3), name: Core.PEC[dark][3] + ' backing', d: tb.d, count: tb.count });
      }
      seg.order.forEach(function (L) {
        if (L === dark || isBase(L)) return;
        var m = padded(function (v) { return v === L; });
        if (dark !== undefined) m = open(m, W2, H2, minW); else m = finish(m);
        if (dark !== undefined && opts.fillHoles) m = fillHoles(m, W2, H2);
        var t = traceMask(m, W2, H2, px, opts); if (t.count) layers.push({ pec: L, rgb: Core.PEC[L].slice(0, 3), name: Core.PEC[L][3], d: t.d, count: t.count });
      });
    }
    // iron-on vinyl is cut from the back, so the cut file is flipped left to right
    if (opts.mirror) layers.forEach(function (l) { l.d = mirrorD(l.d, W2 * px); });
    return { layers: layers, W: W2, H: H2, px: px };
  }
  // paths hold only absolute M, L, C, Z, so every other number is an x
  function mirrorD(d, w) {
    var i = 0;
    return d.replace(/[MLCZ]|-?[0-9.]+(?:e-?[0-9]+)?/g, function (t) {
      if (/[MLCZ]/.test(t)) { i = 0; return t; }
      var v = (i++ % 2 === 0) ? Math.round((w - parseFloat(t)) * 100) / 100 : parseFloat(t); return String(v);
    });
  }

  function hex(rgb) { return '#' + rgb.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join(''); }
  function toSvg(res, title) {
    var w = (res.W * res.px).toFixed(2), h = (res.H * res.px).toFixed(2);
    var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
    var out = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + 'mm" height="' + h + 'mm" viewBox="0 0 ' + w + ' ' + h + '">',
      '<title>' + esc(title) + '</title>'];
    res.layers.forEach(function (l, i) { out.push('<path id="piece-' + (i + 1) + '" fill="' + hex(l.rgb) + '" fill-rule="evenodd" stroke="none" d="' + l.d + '"/>'); });
    out.push('</svg>');
    return out.join('\n');
  }

  var api = { trace: trace, toSvg: toSvg, hex: hex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Trace = api;
})(this);
