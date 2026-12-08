/* digitize.js — turns a picture into fill stitches.
   Input: RGBA pixels already scaled so one pixel = opts.px mm.
   Output: colour blocks of stitch runs in 0.1 mm, centred on 0,0. */
(function (root) {
  'use strict';
  var Core = root.EmbCore || (typeof require !== 'undefined' ? require('./emb-core.js') : null);

  function rng(seed) { return function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }

  // ----- colour reduction (k-means on weighted RGB) -----
  function kmeans(data, idxs, k, rand) {
    var n = Math.min(idxs.length, 24000), sample = [];
    for (var i = 0; i < n; i++) sample.push(idxs[Math.floor(rand() * idxs.length)]);
    function d2(p, c) { var r = data[p] - c[0], g = data[p + 1] - c[1], b = data[p + 2] - c[2]; return 2 * r * r + 4 * g * g + 3 * b * b; }
    var cents = [[data[sample[0]], data[sample[0] + 1], data[sample[0] + 2]]];
    var dist = sample.map(function (p) { return d2(p, cents[0]); });
    while (cents.length < k) {
      var tot = dist.reduce(function (a, b) { return a + b; }, 0); if (!tot) break;
      var t = rand() * tot, j = 0; while (j < n - 1 && (t -= dist[j]) > 0) j++;
      var c = [data[sample[j]], data[sample[j] + 1], data[sample[j] + 2]]; cents.push(c);
      for (i = 0; i < n; i++) dist[i] = Math.min(dist[i], d2(sample[i], c));
    }
    for (var it = 0; it < 14; it++) {
      var acc = cents.map(function () { return [0, 0, 0, 0]; });
      for (i = 0; i < n; i++) {
        var best = 0, bd = Infinity;
        for (var q = 0; q < cents.length; q++) { var dd = d2(sample[i], cents[q]); if (dd < bd) { bd = dd; best = q; } }
        var a = acc[best], p = sample[i]; a[0] += data[p]; a[1] += data[p + 1]; a[2] += data[p + 2]; a[3]++;
      }
      cents = cents.map(function (c, q) { var a = acc[q]; return a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : c; });
    }
    return { cents: cents, assign: function (p) { var best = 0, bd = Infinity; for (var q = 0; q < cents.length; q++) { var dd = d2(p, cents[q]); if (dd < bd) { bd = dd; best = q; } } return best; } };
  }

  // ----- helpers on label maps -----
  function components(lab, W, H, val) { // 4-connected regions with label === val
    var comp = new Int32Array(W * H).fill(-1), out = [], st = [];
    for (var s = 0; s < W * H; s++) {
      if (lab[s] !== val || comp[s] >= 0) continue;
      var id = out.length, px = []; comp[s] = id; st.push(s);
      while (st.length) {
        var p = st.pop(); px.push(p); var x = p % W, y = (p / W) | 0;
        if (x > 0 && lab[p - 1] === val && comp[p - 1] < 0) { comp[p - 1] = id; st.push(p - 1); }
        if (x < W - 1 && lab[p + 1] === val && comp[p + 1] < 0) { comp[p + 1] = id; st.push(p + 1); }
        if (y > 0 && lab[p - W] === val && comp[p - W] < 0) { comp[p - W] = id; st.push(p - W); }
        if (y < H - 1 && lab[p + W] === val && comp[p + W] < 0) { comp[p + W] = id; st.push(p + W); }
      }
      out.push(px);
    }
    return out;
  }

  function majority(lab, W, H, passes) {
    for (var ps = 0; ps < passes; ps++) {
      var out = lab.slice();
      for (var y = 1; y < H - 1; y++) for (var x = 1; x < W - 1; x++) {
        var cnt = {}, p = y * W + x, best = lab[p], bc = 0;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) { var v = lab[p + dy * W + dx]; cnt[v] = (cnt[v] || 0) + 1; if (cnt[v] > bc) { bc = cnt[v]; best = v; } }
        // thin lines must survive: only erase a thread pixel into background when it is nearly surrounded by it
        if (bc >= 5 && (best !== -1 || lab[p] === -1 || bc >= 7)) out[p] = best;
      }
      lab = out;
    }
    return lab;
  }

  function removeSpecks(lab, W, H, labels, minPx) {
    for (var round = 0; round < 2; round++) {
      labels.forEach(function (v) {
        components(lab, W, H, v).forEach(function (px) {
          if (px.length >= minPx) {
            // keep it unless it is only a thin sliver (blurred edges between two colours)
            var core = 0;
            px.forEach(function (p) { var x = p % W; if (x > 0 && x < W - 1 && p >= W && p < W * (H - 1) && lab[p - 1] === v && lab[p + 1] === v && lab[p - W] === v && lab[p + W] === v) core++; });
            if (core >= px.length * 0.3 || v === -1) return;
            // a thin line drawn on the background is real; a thin halo between two colours is not
            var bgT = 0, colT = 0;
            px.forEach(function (p) { var x = p % W; [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W].forEach(function (q) { if (q < 0 || q >= W * H) return; var u = lab[q]; if (u === v) return; if (u === -1) bgT++; else colT++; }); });
            if (colT < (bgT + colT) * 0.25) return;
          }
          var cnt = {}, best = null, bc = -1;
          px.forEach(function (p) {
            var x = p % W, y = (p / W) | 0;
            [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].forEach(function (q) {
              if (q[0] < 0 || q[1] < 0 || q[0] >= W || q[1] >= H) return;
              var u = lab[q[1] * W + q[0]]; if (u === v) return; cnt[u] = (cnt[u] || 0) + 1;
            });
          });
          // prefer joining a neighbouring thread colour over vanishing into the background,
          // so lines made of two shades (antialiasing) stay lines
          var tot = 0, nonBg = 0; for (var key in cnt) { tot += cnt[key]; if (+key !== -1) nonBg += cnt[key]; }
          for (key in cnt) if ((nonBg >= tot * 0.15 ? +key !== -1 : true) && cnt[key] > bc) { bc = cnt[key]; best = +key; }
          if (best !== null) px.forEach(function (p) { lab[p] = best; });
        });
      });
    }
    return lab;
  }

  // ----- fill stitches for one region -----
  // mask(x,y) in pixel units; returns runs of points in pixel units.
  function fillRegion(mask, bb, o) {
    var ang = o.angle * Math.PI / 180, d = [Math.cos(ang), Math.sin(ang)], nrm = [-d[1], d[0]];
    // the mask may reach 1 px past the box (overlap into earlier colours), so look a little wider
    var corners = [[bb[0] - 2, bb[1] - 2], [bb[2] + 2, bb[1] - 2], [bb[0] - 2, bb[3] + 2], [bb[2] + 2, bb[3] + 2]];
    var tmin = Infinity, tmax = -Infinity, vmin = Infinity, vmax = -Infinity;
    corners.forEach(function (c) { var t = c[0] * d[0] + c[1] * d[1], v = c[0] * nrm[0] + c[1] * nrm[1]; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); vmin = Math.min(vmin, v); vmax = Math.max(vmax, v); });
    var sp = o.spacing, h = 0.25, rows = [];
    for (var v = vmin + sp / 2, ri = 0; v < vmax; v += sp, ri++) {
      var ivs = [], inside = false, t0 = 0;
      for (var t = tmin; t <= tmax + h; t += h) {
        var x = d[0] * t + nrm[0] * v, y = d[1] * t + nrm[1] * v, m = mask(x, y);
        if (m && !inside) { inside = true; t0 = t; }
        else if (!m && inside) { inside = false; if (t - h - t0 >= o.minLen) ivs.push({ a: t0, b: t - h, row: ri, v: v, used: false }); }
      }
      if (inside && t - h - t0 >= o.minLen) ivs.push({ a: t0, b: t - h, row: ri, v: v, used: false });
      rows.push(ivs);
    }
    // pull compensation: thread pulls a fill in at the row ends, so sew each row a little longer
    if (o.pull) rows.forEach(function (r) { r.forEach(function (iv) { iv.a -= o.pull; iv.b += o.pull; }); });
    if (o.jitter) {
      var jr = rng(7 + Math.round(vmin * 13));
      rows.forEach(function (r) { r.forEach(function (iv) {
        var len = iv.b - iv.a, j = Math.min(o.jitter, len * 0.25);
        iv.a += jr() * j; iv.b -= jr() * j;
      }); });
    }
    function pt(t, v) { return [d[0] * t + nrm[0] * v, d[1] * t + nrm[1] * v]; }
    function sew(iv, fromA, out) {
      var L = o.stitch, off = (iv.row % 3) * L / 3, minS = Math.min(L * 0.3, 1.2 / o.px);
      var a = fromA ? iv.a : iv.b, b = fromA ? iv.b : iv.a, dir = fromA ? 1 : -1;
      out.push(pt(a, iv.v));
      var g = Math.ceil((Math.min(a, b) - off) / L) * L + off, grid = [];
      for (; g < Math.max(a, b); g += L) if (Math.abs(g - a) > minS && Math.abs(g - b) > minS) grid.push(g);
      if (dir < 0) grid.reverse();
      grid.forEach(function (gt) { out.push(pt(gt, iv.v)); });
      out.push(pt(b, iv.v));
    }
    var runs = [], cur = null, pos = null, left = rows.reduce(function (s, r) { return s + r.length; }, 0);
    while (left > 0) {
      // nearest unused interval end
      var best = null, bd = Infinity, bA = true;
      rows.forEach(function (r) { r.forEach(function (iv) {
        if (iv.used) return;
        var pa = pt(iv.a, iv.v), pb = pt(iv.b, iv.v);
        var ref = pos || o.start, da = ref ? Math.hypot(pa[0] - ref[0], pa[1] - ref[1]) : iv.row * 1e6 + iv.a, db = ref ? Math.hypot(pb[0] - ref[0], pb[1] - ref[1]) : Infinity;
        if (da < bd) { bd = da; best = iv; bA = true; } if (db < bd) { bd = db; best = iv; bA = false; }
      }); });
      var start = pt(bA ? best.a : best.b, best.v);
      var via = null;
      if (cur && pos && o.travel(pos, start)) {
        // sew there in short stitches so nothing long lies loose on top
        var tn = Math.ceil(Math.hypot(start[0] - pos[0], start[1] - pos[1]) / (2.5 / o.px));
        for (var ti = 1; ti < tn; ti++) cur.push([pos[0] + (start[0] - pos[0]) * ti / tn, pos[1] + (start[1] - pos[1]) * ti / tn]);
      }
      else if (cur && pos && o.route && (via = o.route(pos, start, 8))) { via.forEach(function (q) { cur.push(q); }); }
      else { cur = []; runs.push(cur); }
      var iv = best, fromA = bA;
      while (iv) {
        iv.used = true; left--;
        sew(iv, fromA, cur);
        pos = cur[cur.length - 1];
        var endT = fromA ? iv.b : iv.a, next = null, nd = Infinity, nA = true, nr = rows[iv.row + 1] || [];
        nr.forEach(function (c) {
          if (c.used || c.b < iv.a - sp || c.a > iv.b + sp) return;
          var da = Math.abs(c.a - endT), db = Math.abs(c.b - endT);
          if (da < nd) { nd = da; next = c; nA = true; } if (db < nd) { nd = db; next = c; nA = false; }
        });
        if (next) {
          var q = pt(nA ? next.a : next.b, next.v);
          var cd = Math.hypot(q[0] - pos[0], q[1] - pos[1]);
          if (!o.travel(pos, q)) {
            // can't go straight: walk round inside the shape if that is short, otherwise stop here
            var way = o.route ? o.route(pos, q, Math.max(3, cd * o.px * 3)) : null;
            if (way) way.forEach(function (r) { cur.push(r); }); else next = null;
          }
        }
        iv = next; fromA = nA;
      }
    }
    return runs;
  }

  // ----- outline tracing (pixel-edge contours) -----
  function contours(inside, W, H) {
    var edges = {}, list = [];
    function add(x0, y0, x1, y1) { var k = x0 + ',' + y0; var e = { a: [x0, y0], b: [x1, y1], used: false }; (edges[k] = edges[k] || []).push(e); list.push(e); }
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) add(x, y, x + 1, y);
      if (!inside(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!inside(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!inside(x - 1, y)) add(x, y + 1, x, y);
    }
    var polys = [];
    list.forEach(function (e) {
      if (e.used) return; var poly = [e.a], cur = e;
      while (cur && !cur.used) { cur.used = true; poly.push(cur.b); var nx = (edges[cur.b[0] + ',' + cur.b[1]] || []).filter(function (f) { return !f.used; }); cur = nx[0]; }
      if (poly.length > 8) polys.push(poly);
    });
    return polys;
  }
  function smooth(poly) { // two Chaikin passes on a closed loop
    for (var k = 0; k < 2; k++) {
      var out = [];
      for (var i = 0; i < poly.length - 1; i++) { var p = poly[i], q = poly[i + 1]; out.push([p[0] * 0.75 + q[0] * 0.25, p[1] * 0.75 + q[1] * 0.25], [p[0] * 0.25 + q[0] * 0.75, p[1] * 0.25 + q[1] * 0.75]); }
      out.push(out[0]); poly = out;
    }
    return poly;
  }
  function resample(poly, step) {
    var out = [poly[0]], acc = 0;
    for (var i = 1; i < poly.length; i++) {
      var p = poly[i - 1], q = poly[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]), t = 0;
      while (acc + (L - t) >= step) { t += step - acc; acc = 0; out.push([p[0] + (q[0] - p[0]) * t / L, p[1] + (q[1] - p[1]) * t / L]); }
      acc += L - t;
    }
    var last = poly[poly.length - 1], lo = out[out.length - 1];
    if (Math.hypot(last[0] - lo[0], last[1] - lo[1]) > step * 0.3) out.push(last); else out[out.length - 1] = last;
    return out;
  }

  // ----- shape analysis: distance to the edge, and the centre line -----
  function cropMask(set, bb, W) { // 1 px empty margin all round
    var ox = bb[0] - 1, oy = bb[1] - 1, w = bb[2] - bb[0] + 2, h = bb[3] - bb[1] + 2, m = new Uint8Array(w * h);
    for (var y = bb[1]; y < bb[3]; y++) for (var x = bb[0]; x < bb[2]; x++) m[(y - oy) * w + x - ox] = set[y * W + x];
    return { m: m, w: w, h: h, ox: ox, oy: oy };
  }
  function thickParts(comp, set, bb, W, H, r) { // blobs on a line drawing (a mitten on an arm): parts wider than 2r, as their own masks
    var x0 = Math.max(0, bb[0] - 1), y0 = Math.max(0, bb[1] - 1), x1 = Math.min(W, bb[2] + 1), y1 = Math.min(H, bb[3] + 1), w = x1 - x0, h = y1 - y0;
    var c = { w: w, h: h, m: new Uint8Array(w * h) }, x, y, out = [];
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) c.m[y * w + x] = set[(y + y0) * W + x + x0];
    var d = distT(c), grown = new Uint8Array(W * H), any = false;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) if (d[y * w + x] > r + 0.5) {
      any = true;
      for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) { if (dx * dx + dy * dy > r * r + r) continue; var X = x + x0 + dx, Y = y + y0 + dy; if (X >= 0 && Y >= 0 && X < W && Y < H && set[Y * W + X]) grown[Y * W + X] = 1; }
    }
    if (!any) return out;
    components(grown, W, H, 1).forEach(function (cc) { out.push(cc); });
    return out;
  }
  function distT(c) { // chamfer distance to the nearest outside pixel (1 next to the edge)
    var w = c.w, h = c.h, d = new Float32Array(w * h), R = Math.SQRT2, x, y, p;
    for (p = 0; p < w * h; p++) d[p] = c.m[p] ? 1e6 : 0;
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { p = y * w + x; if (d[p]) d[p] = Math.min(d[p], d[p - 1] + 1, d[p - w] + 1, d[p - w - 1] + R, d[p - w + 1] + R); }
    for (y = h - 2; y > 0; y--) for (x = w - 2; x > 0; x--) { p = y * w + x; if (d[p]) d[p] = Math.min(d[p], d[p + 1] + 1, d[p + w] + 1, d[p + w + 1] + R, d[p + w - 1] + R); }
    return d;
  }
  function thin(c) { // Zhang-Suen thinning, then remove staircase corners
    var w = c.w, h = c.h, s = c.m.slice(), changed = true, x, y, p;
    function nbs(p) { return [s[p - w], s[p - w + 1], s[p + 1], s[p + w + 1], s[p + w], s[p + w - 1], s[p - 1], s[p - w - 1]]; }
    while (changed) {
      changed = false;
      for (var step = 0; step < 2; step++) {
        var del = [];
        for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
          p = y * w + x; if (!s[p]) continue;
          var n = nbs(p), B = 0, A = 0;
          for (var k = 0; k < 8; k++) { B += n[k]; if (!n[k] && n[(k + 1) % 8]) A++; }
          if (B < 2 || B > 6 || A !== 1) continue;
          if (step === 0 ? (n[0] && n[2] && n[4]) || (n[2] && n[4] && n[6]) : (n[0] && n[2] && n[6]) || (n[0] && n[4] && n[6])) continue;
          del.push(p);
        }
        del.forEach(function (q) { s[q] = 0; }); if (del.length) changed = true;
      }
    }
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      p = y * w + x; if (!s[p]) continue;
      var N = s[p - w], E = s[p + 1], S = s[p + w], Wd = s[p - 1];
      if ((N && E && !s[p + w - 1]) || (E && S && !s[p - w - 1]) || (S && Wd && !s[p - w + 1]) || (Wd && N && !s[p + w + 1])) {
        if ((N && E && S) || (E && S && Wd) || (S && Wd && N) || (Wd && N && E)) continue; // keep junctions
        s[p] = 0;
      }
    }
    return s;
  }
  // centre line as a graph: clusters of junction/end pixels joined by pixel chains
  function skelGraph(s, w, h) {
    var N8 = [-w - 1, -w, -w + 1, 1, w + 1, w, w - 1, -1];
    function nb(p) { var o = []; for (var k = 0; k < 8; k++) if (s[p + N8[k]]) o.push(p + N8[k]); return o; }
    var isNode = new Uint8Array(w * h), cl = new Int32Array(w * h).fill(-1), nc = 0, pix = [], seen = new Uint8Array(w * h), edges = [];
    for (var p = 0; p < w * h; p++) if (s[p]) { pix.push(p); if (nb(p).length !== 2) isNode[p] = 1; }
    function cluster(p) { var st = [p]; cl[p] = nc; while (st.length) { var q = st.pop(); nb(q).forEach(function (r) { if (isNode[r] && cl[r] < 0) { cl[r] = nc; st.push(r); } }); } nc++; }
    pix.forEach(function (p) { if (isNode[p] && cl[p] < 0) cluster(p); });
    function walk(a, b) {
      var path = [a, b], prev = a, cur = b, guard = 0;
      while (!isNode[cur] && guard++ < 1e6) {
        seen[cur] = 1;
        var nx = nb(cur).filter(function (r) { return r !== prev; });
        if (!nx.length) break;
        prev = cur; cur = nx[0]; path.push(cur);
      }
      return path;
    }
    function fromNodes() {
      pix.forEach(function (p) { if (!isNode[p]) return; nb(p).forEach(function (q) {
        if (isNode[q] || seen[q]) return;
        var path = walk(p, q), e = path[path.length - 1];
        if (!isNode[e]) return;
        if (cl[e] === cl[p] && path.length <= 4) return; // tiny loop inside a junction
        edges.push({ px: path, a: cl[p], b: cl[e] });
      }); });
    }
    fromNodes();
    // closed loops with no junctions
    pix.forEach(function (p) { if (!isNode[p] && !seen[p]) { isNode[p] = 1; cluster(p); var q = nb(p)[0]; if (q !== undefined) { var path = walk(p, q); edges.push({ px: path, a: cl[p], b: cl[p] }); } } });
    // lone dots
    if (!edges.length && pix.length) edges.push({ px: [pix[0]], a: cl[pix[0]] < 0 ? 0 : cl[pix[0]], b: cl[pix[0]] < 0 ? 0 : cl[pix[0]] });
    return { edges: edges, nc: Math.max(nc, 1), cl: cl };
  }
  function median(a) { if (!a.length) return 0; var b = a.slice().sort(function (x, y) { return x - y; }); return b[b.length >> 1]; }
  function quant(a, q) { if (!a.length) return 0; var b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.min(b.length - 1, Math.floor(b.length * q))]; }
  function smoothOpen(P, k, passes) { // moving average, ends kept
    for (var ps = 0; ps < passes; ps++) {
      var out = [P[0]];
      for (var i = 1; i < P.length - 1; i++) {
        var r = Math.min(k, i, P.length - 1 - i), sx = 0, sy = 0;
        for (var j = -r; j <= r; j++) { sx += P[i + j][0]; sy += P[i + j][1]; }
        out.push([sx / (2 * r + 1), sy / (2 * r + 1)]);
      }
      if (P.length > 1) out.push(P[P.length - 1]);
      P = out;
    }
    return P;
  }
  function pathLen(P) { var s = 0; for (var i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; }
  function resampleOpen(P, step) {
    if (P.length < 2) return P.slice();
    var L = pathLen(P), n = Math.max(1, Math.round(L / step)), st = L / n, out = [P[0]], acc = 0, i = 1, seg = 0, want = st;
    for (i = 1; i < P.length && out.length < n; i++) {
      var a = P[i - 1], b = P[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      while (acc + l >= want && out.length < n) { var t = (want - acc) / l; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); want += st; }
      acc += l;
    }
    out.push(P[P.length - 1]);
    return out;
  }
  // satin: zigzag across the shape along a centre path P (pixel units)
  function satinAlong(P, mask, o) {
    var n = P.length, lw = [], rw = [], nr = [];
    function ray(c, d) { var t = 0; while (t < o.maxHalf && mask(c[0] + d[0] * (t + 0.2), c[1] + d[1] * (t + 0.2))) t += 0.2; return t; }
    for (var i = 0; i < n; i++) {
      var a = P[Math.max(0, i - 2)], b = P[Math.min(n - 1, i + 2)], tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1;
      var nm = [-ty / l, tx / l]; nr.push(nm);
      lw.push(ray(P[i], nm)); rw.push(ray(P[i], [-nm[0], -nm[1]]));
    }
    function med5(v) { return v.map(function (_, i) { return median(v.slice(Math.max(0, i - 2), i + 3)); }); }
    lw = med5(lw); rw = med5(rw);
    var cap = Math.min(o.maxHalf, (median(lw.concat(rw)) * 1.5) + o.pc);
    var out = [], gap = o.gap || 0, pl = null, pr = null;
    // on the inside of a tight bend the stitch ends bunch into one hole: shorten them ("short stitches")
    function side(c, d, h, prev) { var q = [c[0] + d[0] * h, c[1] + d[1] * h]; if (prev && gap && Math.hypot(q[0] - prev[0], q[1] - prev[1]) < gap) q = [c[0] + d[0] * h * 0.45, c[1] + d[1] * h * 0.45]; return q; }
    for (i = 0; i < n; i++) {
      var L = Math.min(cap, Math.max(o.minHalf, lw[i] + o.pc)), R = Math.min(cap, Math.max(o.minHalf, rw[i] + o.pc)), c = P[i], m = nr[i];
      var ql = side(c, m, L, pl), qr = side(c, [-m[0], -m[1]], R, pr);
      out.push(ql, qr); pl = ql; pr = qr;
    }
    return out;
  }
  // principal direction of a shape, in degrees
  function pcaAngle(comp, W) {
    var n = comp.length, mx = 0, my = 0, sxx = 0, syy = 0, sxy = 0;
    comp.forEach(function (q) { mx += q % W; my += (q / W) | 0; }); mx /= n; my /= n;
    comp.forEach(function (q) { var dx = q % W - mx, dy = ((q / W) | 0) - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
    var tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det)), l1 = tr / 2 + disc, l2 = tr / 2 - disc;
    if (l1 < 1.4 * Math.max(l2, 1e-9)) return 45; // roundish: plain diagonal
    return Math.atan2(2 * sxy, sxx - syy) * 90 / Math.PI;
  }

  // lock stitches so the thread does not pull out
  function tie(run) {
    if (run.length < 2) return run;
    function lock(p, q) { var dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1, s = Math.min(6, L * 0.8); return [p[0] + dx / L * s, p[1] + dy / L * s]; }
    var a = run[0], b = run[run.length - 1], la = lock(a, run[1]), lb = lock(b, run[run.length - 2]);
    return [a, la, a].concat(run.slice(1), [lb, b]);
  }

  /* opts: colors (max threads), removeBg, angle, spacingMM, stitchMM, underlay, outline (pec index or 0), detail 1..3, px (mm per pixel) */
  // edge-keeping smoothing: average each pixel with neighbours of a similar colour, so fur texture
  // and soft shading flatten out but the edges between different colours stay sharp
  function smoothImage(src, W, H, n) {
    var a = new Uint8ClampedArray(src), b = new Uint8ClampedArray(src.length), T = 34 + n * 6;
    for (var it = 0; it < n * 2; it++) {
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
        var i = (y * W + x) * 4, r = a[i], g = a[i + 1], bl = a[i + 2], sr = 0, sg = 0, sb = 0, c = 0;
        for (var dy = -1; dy <= 1; dy++) { var yy = y + dy; if (yy < 0 || yy >= H) continue;
          for (var dx = -1; dx <= 1; dx++) { var xx = x + dx; if (xx < 0 || xx >= W) continue;
            var j = (yy * W + xx) * 4; if (a[j + 3] < 128) continue;
            if (Math.abs(a[j] - r) + Math.abs(a[j + 1] - g) + Math.abs(a[j + 2] - bl) > T) continue;
            sr += a[j]; sg += a[j + 1]; sb += a[j + 2]; c++; } }
        if (c) { b[i] = sr / c; b[i + 1] = sg / c; b[i + 2] = sb / c; } else { b[i] = r; b[i + 1] = g; b[i + 2] = bl; }
        b[i + 3] = a[i + 3];
      }
      var t = a; a = b; b = t;
    }
    return a;
  }
  // near-black pixels go back in as black after the clean-up, so thin outlines, arms and whiskers survive
  function keepDark(lab, data, W, H, px) {
    var N = W * H, dark = new Uint8Array(N), sum = [0, 0, 0, 0], isDark = function (i) { return data[i + 3] >= 128 && Core.lab(data[i], data[i + 1], data[i + 2])[0] < 26; };
    // if the background itself is dark, leave it alone
    var bd = 0, bt = 0; for (var x = 0; x < W; x += 3) { bt += 2; if (isDark(x * 4)) bd++; if (isDark(((H - 1) * W + x) * 4)) bd++; }
    var darkBg = bd > bt * 0.5;
    for (var p = 0; p < N; p++) {
      var i = p * 4; if (darkBg && lab[p] < 0) continue;
      if (isDark(i)) { dark[p] = 1; sum[0] += data[i]; sum[1] += data[i + 1]; sum[2] += data[i + 2]; sum[3]++; }
    }
    if (sum[3] < 4) return;
    var black = Core.nearestPec([sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]].map(Math.round));
    // drop dark dust smaller than about 0.3 mm²
    var min = Math.max(2, Math.round(0.3 / (px * px)));
    components(dark, W, H, 1).forEach(function (c) { if (c.length >= min) c.forEach(function (q) { lab[q] = black; }); });
  }
  // little see-through spots inside a colour (light speckles in the picture) would sew as holes:
  // fill them with the colour around them. Not inside dark colours, where they are usually eye highlights.
  function fillPinholes(lab, W, H, maxPx) {
    components(lab, W, H, -1).forEach(function (c) {
      if (c.length > maxPx) return;
      var cnt = {}, edge = false;
      c.forEach(function (q) { var x = q % W, y = (q / W) | 0; if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
        [x > 0 ? q - 1 : -1, x < W - 1 ? q + 1 : -1, q - W, q + W].forEach(function (r) { if (r >= 0 && r < W * H && lab[r] >= 0) cnt[lab[r]] = (cnt[lab[r]] || 0) + 1; }); });
      if (edge) return;
      var best = -1, n = 0; Object.keys(cnt).forEach(function (k) { if (cnt[k] > n) { n = cnt[k]; best = +k; } });
      if (best < 0) return;
      var t = Core.PEC[best]; if (Core.lab(t[0], t[1], t[2])[0] < 30) return;
      c.forEach(function (q) { lab[q] = best; });
    });
  }
  function fromLabels(src, W, H) {
    var lab = Int16Array.from(src), area = {};
    for (var p = 0; p < W * H; p++) if (lab[p] >= 0) area[lab[p]] = (area[lab[p]] || 0) + 1;
    return { labels: lab, W: W, H: H, area: area, order: Object.keys(area).map(Number).sort(function (a, b) { return area[b] - area[a]; }) };
  }

  // ----- turn the picture into flat patches of Brother thread colours -----
  function segment(img, opts) {
    var W = img.width, H = img.height, data = img.data, N = W * H, rand = rng(12345);
    var BG = -1, lab = new Int16Array(N).fill(BG), opaque = [], transparent = 0;
    for (var p = 0; p < N; p++) { if (data[p * 4 + 3] >= 128) opaque.push(p * 4); else transparent++; }
    if (!opaque.length) return { labels: lab, W: W, H: H, order: [], area: {} };
    var useAlpha = transparent > N * 0.01;
    var orig = data;
    if (opts.smooth > 0) data = smoothImage(data, W, H, opts.smooth);
    // a few extra clusters so small but distinct colours (a red mouth) are not swallowed; trimmed to the limit later
    var k = Math.max(1, opts.colors + 3 + (opts.removeBg ? 1 : 0));
    var km = kmeans(data, opaque, k, rand);
    opaque.forEach(function (q) { lab[q / 4] = km.assign(q); });
    // background: the colour touching the border, flood-filled from the edge
    // see-through pixels (and parts rubbed out in the editor) are always background;
    // with "leave out the background" the plain colour round the edge goes too
    var bcnt = new Array(k).fill(0), bopq = 0, btot = 2 * (W + H);
    function bc(q) { if (lab[q] >= 0) { bcnt[lab[q]]++; bopq++; } }
    for (var x = 0; x < W; x++) { bc(x); bc((H - 1) * W + x); }
    for (var y = 0; y < H; y++) { bc(y * W); bc(y * W + W - 1); }
    if (opts.removeBg && bopq >= btot * 0.3) {
      var cnt = bcnt;
      var bgc = cnt.indexOf(Math.max.apply(null, cnt)), st = [], isBg = cnt.map(function (c, i) { return i === bgc || c >= bopq * 0.12; });
      // a background can be more than one colour (sky above, grass below): every colour that runs along a good part
      // of the edge is cleared from the edge inwards; only the main one is also cleared inside the picture
      for (x = 0; x < W; x++) st.push(x, (H - 1) * W + x); for (y = 0; y < H; y++) st.push(y * W, y * W + W - 1);
      while (st.length) { var q = st.pop(); if (lab[q] < 0 || !isBg[lab[q]]) continue;
        lab[q] = -2; var qx = q % W; if (qx > 0) st.push(q - 1); if (qx < W - 1) st.push(q + 1); if (q >= W) st.push(q - W); if (q < N - W) st.push(q + W); }
      for (var z = 0; z < N; z++) if (lab[z] === -2 || (!opts.keepInner && lab[z] === bgc)) lab[z] = BG;
    }
    // snap each colour to a Brother thread; colours that land on the same thread merge
    // colour of each cluster from its solid middle only, so blurred edges don't muddy it
    var sums = km.cents.map(function () { return [0, 0, 0, 0]; });
    for (p = W; p < N - W; p++) {
      var l0 = lab[p]; if (l0 < 0 || lab[p - 1] !== l0 || lab[p + 1] !== l0 || lab[p - W] !== l0 || lab[p + W] !== l0) continue;
      var sm = sums[l0]; sm[0] += data[p * 4]; sm[1] += data[p * 4 + 1]; sm[2] += data[p * 4 + 2]; sm[3]++;
    }
    var ccol = km.cents.map(function (c, i) { var sm = sums[i]; return (sm[3] > 10 ? [sm[0] / sm[3], sm[1] / sm[3], sm[2] / sm[3]] : c).map(Math.round); });
    var pecOf = ccol.map(function (c) { return Core.nearestPec(c); });
    // two clearly different colours (e.g. ginger stripes on a tan cat) must not collapse onto one thread:
    // the smaller one takes the next-closest thread if that is still a fair match
    (function () {
      function de(a, b) { var p = Core.lab(a[0], a[1], a[2]), q = Core.lab(b[0], b[1], b[2]); return Math.sqrt((p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]) + (p[2] - q[2]) * (p[2] - q[2])); }
      var ord = ccol.map(function (_, i) { return i; }).sort(function (a, b) { return sums[b][3] - sums[a][3]; }), owner = {};
      ord.forEach(function (i) {
        if (!sums[i][3]) return;
        var p = pecOf[i], o = owner[p];
        if (o === undefined) { owner[p] = i; return; }
        if (de(ccol[i], ccol[o]) < 12) return; // really the same colour
        var taken = Object.keys(owner).map(Number), alt = Core.nearestPec(ccol[i], taken), t = Core.PEC[alt];
        if (de(ccol[i], t) < 22) { pecOf[i] = alt; owner[alt] = i; }
      });
    })();
    for (p = 0; p < N; p++) if (lab[p] >= 0) lab[p] = pecOf[lab[p]];
    var det = opts.detail || 2;
    var passes = opts.smooth !== undefined ? Math.min(3, Math.ceil(opts.smooth / 2)) : [3, 2, 1][det - 1];
    lab = majority(lab, W, H, opts.sketch ? 0 : passes);
    var minPx = opts.minArea !== undefined ? Math.max(2, Math.round(opts.minArea / (opts.px * opts.px)))
      : Math.max(4, Math.round((opts.sketch ? [3, 1.2, 0.6] : [6, 2.5, 1])[det - 1] / (opts.px * opts.px)));
    var labels = Array.from(new Set(Array.from(lab))).filter(function (v) { return v !== BG; });
    labels = Array.from(new Set(Array.from(lab))).filter(function (v) { return v !== BG; });
    lab = removeSpecks(lab, W, H, labels.concat([BG]), minPx);
    labels = Array.from(new Set(Array.from(lab))).filter(function (v) { return v !== BG; });
    // keep to the thread limit: fold the smallest colours into their closest remaining colour
    var cnt2 = {}; for (p = 0; p < N; p++) if (lab[p] !== BG) cnt2[lab[p]] = (cnt2[lab[p]] || 0) + 1;
    labels.sort(function (a, b) { return (cnt2[b] || 0) - (cnt2[a] || 0); });
    if (labels.length > opts.colors) {
      var keep = labels.slice(0, opts.colors), remap = {};
      labels.slice(opts.colors).forEach(function (l) {
        var c = Core.PEC[l], best = keep[0], bd = Infinity;
        var a = Core.lab(c[0], c[1], c[2]);
        keep.forEach(function (m) { var t = Core.PEC[m], b = Core.lab(t[0], t[1], t[2]), dd = (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]); if (dd < bd) { bd = dd; best = m; } });
        remap[l] = best;
      });
      for (p = 0; p < N; p++) if (remap[lab[p]] !== undefined) lab[p] = remap[lab[p]];
      labels = keep;
    }
    lab = removeSpecks(lab, W, H, labels.concat([BG]), minPx);
    fillPinholes(lab, W, H, Math.max(minPx, Math.round(2 / (opts.px * opts.px))));
    if (opts.keepLines) keepDark(lab, orig, W, H, opts.px);
    // order: biggest areas first, small details on top
    var area = {}; for (p = 0; p < N; p++) if (lab[p] !== BG) area[lab[p]] = (area[lab[p]] || 0) + 1;
    labels = Object.keys(area).map(Number).sort(function (a, b) { return area[b] - area[a]; });
    return { labels: lab, W: W, H: H, order: labels, area: area };
  }

  function digitize(img, opts) {
    var W = img.width, H = img.height, N = W * H, BG = -1, p;
    // the patches either come from the picture, or ready-made (edited in the Simplified view)
    var seg = opts.preLabels ? fromLabels(opts.preLabels, W, H) : segment(img, opts);
    if (opts.segmentOnly) return seg;
    var lab = seg.labels, labels = seg.order, area = seg.area;
    if (!labels.length) return { blocks: [], skipped: [], labels: lab, W: W, H: H };

    var px = opts.px, spacing = opts.spacingMM / px, stitch = opts.stitchMM / px, styles = opts.styles || {};
    var order = {}; labels.forEach(function (l, i) { order[l] = i; });
    var blocks = [], last = null;
    var inMask = function (m) { return function (x, y) { x = Math.floor(x); y = Math.floor(y); return x >= 0 && y >= 0 && x < W && y < H && m[y * W + x] === 1; }; };
    // a straight stitch from a to b is only allowed if every bit of it lies on the shape
    function travelIn(mask, maxMM) {
      return function (a, b) {
        var L2 = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L2 > maxMM / px) return false;
        for (var s = 0; s <= L2; s += 0.25) {
          var t = L2 ? s / L2 : 0, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
          if (!mask(x, y) && !mask(x + 0.35, y) && !mask(x - 0.35, y) && !mask(x, y + 0.35) && !mask(x, y - 0.35)) return false;
        }
        return true;
      };
    }
    // find a short way from a to b that stays inside the shape (for travel stitches); null if none
    function routeIn(mask) {
      return function (a, b, maxMM) {
        var lim = maxMM / px, x0 = Math.floor(Math.min(a[0], b[0]) - lim / 2), y0 = Math.floor(Math.min(a[1], b[1]) - lim / 2);
        var w = Math.ceil(Math.abs(a[0] - b[0]) + lim) + 2, h = Math.ceil(Math.abs(a[1] - b[1]) + lim) + 2;
        if (w * h > 250000) return null;
        var ax = Math.floor(a[0]) - x0, ay = Math.floor(a[1]) - y0, bx = Math.floor(b[0]) - x0, by = Math.floor(b[1]) - y0;
        var dist = new Float32Array(w * h).fill(-1), prev = new Int32Array(w * h).fill(-1), q = [ay * w + ax], qi = 0;
        if (ax < 0 || ay < 0 || ax >= w || ay >= h || bx < 0 || by < 0 || bx >= w || by >= h) return null;
        dist[q[0]] = 0; var goal = by * w + bx, found = false;
        while (qi < q.length) {
          var p = q[qi++], x = p % w, y = (p / w) | 0;
          if (p === goal) { found = true; break; }
          if (dist[p] > lim) continue;
          for (var k = 0; k < 8; k++) {
            var dx = [1, -1, 0, 0, 1, 1, -1, -1][k], dy = [0, 0, 1, -1, 1, -1, 1, -1][k], nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            var r = ny * w + nx; if (dist[r] >= 0) continue;
            if (!mask(nx + x0 + 0.5, ny + y0 + 0.5) && r !== goal) continue;
            dist[r] = dist[p] + (k < 4 ? 1 : 1.414); prev[r] = p; q.push(r);
          }
        }
        if (!found) return null;
        var path = []; for (var c = goal; c >= 0; c = prev[c]) path.push([c % w + x0 + 0.5, ((c / w) | 0) + y0 + 0.5]);
        path.reverse(); path[0] = a; path[path.length - 1] = b;
        if (pathLen(path) > lim) return null;
        // keep only the points needed, with stitches of 2 mm at most that stay inside
        var tr = travelIn(mask, 2), out = [], i = 0;
        while (i < path.length - 1) {
          var j = path.length - 1; while (j > i + 1 && !tr(path[i], path[j])) j--;
          out.push(path[j]); i = j;
        }
        return out;
      };
    }
    function runLine(P, stepMM) { return resampleOpen(P, stepMM / px); }
    function bean(P) { var o = [P[0]]; for (var i = 1; i < P.length; i++) o.push(P[i], P[i - 1], P[i]); return o; }

    // sew a centre-line graph without jumps: go out along each branch, come back over it
    function sewGraph(g, near, fwd, back) {
      var adj = []; for (var c = 0; c < g.nc; c++) adj.push([]);
      g.edges.forEach(function (e, i) { adj[e.a].push(i); if (e.b !== e.a) adj[e.b].push(i); });
      var deg = adj.map(function (l) { return l.length; }), start = -1, bd = Infinity;
      g.edges.forEach(function (e) {
        [[e.a, e.pts[0]], [e.b, e.pts[e.pts.length - 1]]].forEach(function (k) {
          var d = near ? Math.hypot(k[1][0] - near[0], k[1][1] - near[1]) : 0; if (deg[k[0]] === 1) d -= 1e5; // prefer an end
          if (d < bd) { bd = d; start = k[0]; }
        });
      });
      var used = new Uint8Array(g.edges.length), vis = new Uint8Array(g.nc), out = [];
      function add(pts) { pts.forEach(function (q) { out.push(q); }); }
      function visit(c, depth) {
        vis[c] = 1;
        adj[c].forEach(function (ei) {
          if (used[ei]) return; used[ei] = 1;
          var e = g.edges[ei], P = e.a === c ? e.pts : e.pts.slice().reverse(), other = e.a === c ? e.b : e.a;
          add(fwd(P));
          if (!vis[other] && depth < 400) visit(other, depth + 1);
          add(back(P.slice().reverse()));
        });
      }
      if (start >= 0) visit(start, 0);
      return out;
    }

    // look at one shape: how wide is it along its centre line?
    function analyse(comp, set, bb) {
      var c = cropMask(set, bb, W), d = distT(c), maxd = 0;
      for (var i = 0; i < d.length; i++) if (d[i] > maxd) maxd = d[i];
      var info = { maxW: (2 * maxd - 1) * px };
      if (info.maxW > 9) return info; // clearly a fill shape; skip the slow part
      var s = thin(c), g = skelGraph(s, c.w, c.h), widths = [], skLen = 0;
      for (i = 0; i < s.length; i++) if (s[i]) { widths.push(Math.max(1, 2 * d[i] - 1) * px); skLen++; }
      // drop short spurs that hang off junctions (they come from bumps on the edge)
      var deg = new Array(g.nc).fill(0); g.edges.forEach(function (e) { deg[e.a]++; deg[e.b]++; });
      g.edges = g.edges.filter(function (e) {
        var leafA = deg[e.a] === 1, leafB = deg[e.b] === 1;
        if (leafA === leafB) return true;
        var j = leafA ? e.px[e.px.length - 1] : e.px[0];
        if (e.px.length < 1.3 * d[j] + 2) { deg[e.a]--; deg[e.b]--; return false; }
        return true;
      });
      g.edges.forEach(function (e) {
        var P = e.px.map(function (p) { return [p % c.w + c.ox + 0.5, ((p / c.w) | 0) + c.oy + 0.5]; });
        e.dEnd = [d[e.px[0]], d[e.px[e.px.length - 1]]];
        e.leaf = [deg[e.a] === 1, deg[e.b] === 1];
        e.raw = P;
      });
      info.g = g; info.medW = median(widths); info.p90 = quant(widths, 0.9); info.skLen = skLen * px;
      return info;
    }
    // smooth each centre-line chain and stretch loose ends out to the tip of the shape
    function prepEdges(g, mask) {
      g.edges.forEach(function (e) {
        var P = smoothOpen(e.raw, 2, 2);
        function ext(P, atEnd, dEnd) {
          if (P.length < 2) return P;
          var a = atEnd ? P[P.length - 1] : P[0], b = atEnd ? P[Math.max(0, P.length - 4)] : P[Math.min(P.length - 1, 3)];
          var dx = a[0] - b[0], dy = a[1] - b[1], l = Math.hypot(dx, dy) || 1, t = 0, lim = dEnd * 1.6 + 1;
          dx /= l; dy /= l;
          while (t < lim && mask(a[0] + dx * (t + 0.25), a[1] + dy * (t + 0.25))) t += 0.25;
          t = Math.max(0, t - 0.6);
          if (t < 0.3) return P;
          var q = [a[0] + dx * t, a[1] + dy * t];
          return atEnd ? P.concat([q]) : [q].concat(P);
        }
        if (e.leaf[1]) P = ext(P, true, e.dEnd[1]);
        if (e.leaf[0]) P = ext(P, false, e.dEnd[0]);
        e.pts = P;
      });
    }

    var kinds = {};
    labels.forEach(function (L) {
      var runs = [], colStyle = styles[L] || 'auto', kindCount = {};
      // single shapes can have their own stitch type (the user tapped them on the preview)
      var shapeOv = (opts.shapes || []).filter(function (o) { return o.l === L && o.x >= 0 && o.y >= 0 && o.x < W && o.y < H; });
      if (colStyle === 'skip' && !shapeOv.length) { blocks.push({ pec: L, label: L, runs: [], area: area[L] * px * px, kind: 'skip' }); return; }
      var comps = components(lab, W, H, L);
      while (comps.length) {
        // nearest piece next, so the needle travels as little as possible
        var bi = 0;
        if (last) { var bd = Infinity; comps.forEach(function (c, i) { for (var k = 0; k < c.length; k += 7) { var q = c[k], dd = Math.hypot(q % W - last[0], ((q / W) | 0) - last[1]); if (dd < bd) { bd = dd; bi = i; } } }); }
        var comp = comps.splice(bi, 1)[0], set = new Uint8Array(N), bb = [W, H, 0, 0];
        comp.forEach(function (q) { set[q] = 1; var x = q % W, y = (q / W) | 0; if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x + 1 > bb[2]) bb[2] = x + 1; if (y + 1 > bb[3]) bb[3] = y + 1; });
        var style = colStyle;
        shapeOv.forEach(function (o) { if (set[o.y * W + o.x]) style = o.style; });
        if (style === 'skip') { kindCount.skip = (kindCount.skip || 0) + 1; continue; }
        // grow 1px into colours sewn earlier, so neighbouring colours overlap and no gaps show
        var grown = set.slice();
        comp.forEach(function (q) { var x = q % W; [q - 1, q + 1, q - W, q + W].forEach(function (r) { if (r < 0 || r >= N || (r === q - 1 && x === 0) || (r === q + 1 && x === W - 1)) return; var l = lab[r]; if (l !== BG && l !== L && order[l] < order[L]) grown[r] = 1; }); });
        var mask = inMask(grown), travel = travelIn(mask, 12);
        var info = analyse(comp, set, bb), kind = 'fill';
        if (info.g) {
          var thinLine = info.medW < 1.0, satinOK = info.p90 <= 7 && info.medW <= 5.5 && info.skLen >= 1.2 * info.medW && comp.length * px * px <= 1.6 * info.medW * info.skLen; // round blobs (eyes) are filled, not satined
          if (style === 'auto') kind = thinLine ? 'line' : satinOK ? 'satin' : 'fill';
          else if (style === 'satin') kind = thinLine ? 'line' : info.p90 <= 8 ? 'satin' : 'fill';
          else if (style === 'line') kind = info.medW < 1.4 ? 'line' : 'edge';
          else kind = 'fill';
        } else if (style === 'line') kind = 'edge';
        // a solid blob on a line or band (a mitten on an arm): split it off and fill it, and sew only the rest as a line,
        // so the blob is never covered twice or satined into one point
        if ((kind === 'line' || kind === 'satin') && style === 'auto' && !opts.sketch && !comp.noSplit) {
          var tr = kind === 'line' ? Math.max(0.7, 0.8 * info.medW) : Math.max(1.2, 1.1 * info.medW); // satin: only real blobs, not where two bands meet
          var tps = thickParts(comp, set, bb, W, H, Math.max(2, Math.round(tr / px))).filter(function (cc) { return cc.length * px * px >= 4; });
          if (tps.length) {
            var rest = new Int8Array(N); comp.forEach(function (q) { rest[q] = 1; }); tps.forEach(function (cc) { cc.forEach(function (q) { rest[q] = 0; }); });
            tps.forEach(function (cc) { cc.forceFill = true; cc.noSplit = true; comps.push(cc); });
            components(rest, W, H, 1).forEach(function (cc) { if (cc.length * px * px >= 0.5) { cc.noSplit = true; comps.push(cc); } });
            continue;
          }
        }
        if (comp.forceFill) kind = 'fill';
        kindCount[kind] = (kindCount[kind] || 0) + 1;
        var compRuns = [];
        if (kind === 'line' || kind === 'satin') {
          prepEdges(info.g, mask);
          var run;
          if (kind === 'line') {
            run = sewGraph(info.g, last, function (P) { return runLine(P, 1.8); }, function (P) { return runLine(P, 1.8); });
          } else {
            var wide = opts.sketch ? 0.9 : info.medW < 1.6 ? 0.5 : 0.45; // sketch: open zigzag
            var so = { maxHalf: 3.4 / px, pc: 0.15 / px, minHalf: 0.4 / px, gap: 0.15 / px };
            run = sewGraph(info.g, last,
              function (P) { return runLine(P, 2); },                                   // centre-run underlay going out
              function (P) { return satinAlong(resampleOpen(P, wide / px), mask, so); }); // satin coming back
          }
          if (run.length > 1) compRuns.push(run);
        } else if (kind === 'edge') {
          contours(function (x, y) { return x >= 0 && y >= 0 && x < W && y < H && set[y * W + x] === 1; }, W, H).forEach(function (poly) { var s = resample(smooth(poly), 2 / px); if (s.length > 3) compRuns.push(bean(s)); });
        } else {
          var ang = opts.angle === 'auto' || opts.angle === undefined ? pcaAngle(comp, W) : +opts.angle;
          if (opts.underlay && !opts.sketch && comp.length * px * px > 20) {
            // sparse underlay at right angles, kept 0.7 mm inside the edge
            var r = Math.max(1, Math.round(0.7 / px)), er = new Uint8Array(N);
            comp.forEach(function (q) { var x = q % W, y = (q / W) | 0, ok = true; for (var dy = -r; dy <= r && ok; dy++) for (var dx = -r; dx <= r && ok; dx++) { var xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H || !set[yy * W + xx]) ok = false; } if (ok) er[q] = 1; });
            var um = inMask(er);
            compRuns = compRuns.concat(fillRegion(um, bb, { angle: ang + 90, spacing: 1.2 / px, stitch: 3 / px, minLen: 1 / px, px: px, start: last, travel: travelIn(um, 12), route: routeIn(um) }));
          }
          var dark = Core.lab(Core.PEC[L][0], Core.PEC[L][1], Core.PEC[L][2])[0] < 35; // dark thread on light fabric shows every gap: sew it a little closer
          compRuns = compRuns.concat(fillRegion(mask, bb, { angle: ang, pull: opts.sketch ? 0 : 0.2 / px, spacing: opts.sketch ? 0.85 / px : dark ? Math.min(spacing, 0.36 / px) : spacing, stitch: opts.sketch ? 2.5 / px : stitch, jitter: opts.sketch ? 0.8 / px : 0, minLen: 0.6 / px, px: px, route: routeIn(mask), start: compRuns.length ? compRuns[compRuns.length - 1][compRuns[compRuns.length - 1].length - 1] : last, travel: travel }));
        }
        // join runs that can be reached by sewing inside the shape
        compRuns.forEach(function (run) {
          var prev = runs[runs.length - 1];
          if (prev && prev.comp === comp && travel(prev[prev.length - 1], run[0])) { var a = prev[prev.length - 1], b = run[0], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (2.5 / px)); for (var i = 1; i < n; i++) prev.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]); Array.prototype.push.apply(prev, run); }
          else { run.comp = comp; runs.push(run); }
        });
        if (runs.length) last = runs[runs.length - 1][runs[runs.length - 1].length - 1];
      }
      var ks = Object.keys(kindCount).sort(function (a, b) { return kindCount[b] - kindCount[a]; });
      blocks.push({ pec: L, label: L, runs: runs, area: area[L] * px * px, kind: ks.join('+') });
    });
    // optional outline in one thread, sewn last
    if (opts.outline) {
      var oruns = [], ins = function (x, y) { return x >= 0 && y >= 0 && x < W && y < H && lab[y * W + x] !== BG; };
      contours(ins, W, H).forEach(function (poly) { var s = resample(smooth(poly), 2.2 / px); if (s.length > 3) oruns.push(s); });
      // also between colours
      labels.forEach(function (L) { contours(function (x, y) { return x >= 0 && y >= 0 && x < W && y < H && lab[y * W + x] === L; }, W, H).forEach(function (poly) { var s = resample(smooth(poly), 2.2 / px); if (s.length > 3) oruns.push(s); }); });
      // triple ("bean") stitch on the silhouette makes a bolder line
      oruns = oruns.map(function (r) { var o = [r[0]]; for (var i = 1; i < r.length; i++) o.push(r[i], r[i - 1], r[i]); return o; });
      var ex = blocks.filter(function (b) { return b.pec === opts.outline; })[0];
      if (ex) { blocks.splice(blocks.indexOf(ex), 1); ex.runs = ex.runs.concat(oruns); ex.outline = true; blocks.push(ex); }
      else blocks.push({ pec: opts.outline, runs: oruns, area: 0, outline: true });
    }
    // to 0.1 mm, centred
    var cx = W / 2, cy = H / 2;
    // needle-drop limit: too many drops in one tiny spot (where satin fans meet, lines cross) bunches thread
    // and can break the needle, so once DROPS drops lie within 0.25 mm, the next one there is skipped if the stitch stays short enough
    var drops = new Map(), DROPS = 5, DR = 2.5; // at most 5 drops within 0.25 mm of each other
    function near(r) { var gx = Math.floor(r[0] / DR), gy = Math.floor(r[1] / DR), n = 0;
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) { var l = drops.get((gx + dx) + ',' + (gy + dy)); if (l) l.forEach(function (q) { if (Math.hypot(q[0] - r[0], q[1] - r[1]) <= DR) n++; }); }
      return n; }
    function limitDrops(pts) {
      var out = [];
      for (var i = 0; i < pts.length; i++) {
        var prev = out[out.length - 1], next = pts[i + 1];
        if (prev && next && near(pts[i]) >= DROPS && Math.hypot(next[0] - prev[0], next[1] - prev[1]) <= 65) continue;
        var k = Math.floor(pts[i][0] / DR) + ',' + Math.floor(pts[i][1] / DR); if (!drops.has(k)) drops.set(k, []); drops.get(k).push(pts[i]); out.push(pts[i]);
      }
      return out;
    }
    blocks.forEach(function (b) {
      b.runs = b.runs.map(function (run) {
        var pts = [];
        run.forEach(function (q) {
          var r = [Math.round((q[0] - cx) * px * 10), Math.round((q[1] - cy) * px * 10)], l = pts[pts.length - 1];
          // stitches under 0.3 mm just pile thread in one hole and can snap the thread
          if (!l || Math.hypot(r[0] - l[0], r[1] - l[1]) >= 3) pts.push(r);
        });
        // scraps reaching less than 1.5 mm (a sliver at the end of a fill row) would sew as a knot of tie stitches: leave them out
        var len = 0; for (var i = 1; i < pts.length; i++) len = Math.max(len, Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]));
        if (len < 15) return [];
        // lock stitches go in only where there is room; in a crowded spot the stitches around already hold the thread
        var t = tie(pts), a0 = near(pts[0]) >= 3, a1 = near(pts[pts.length - 1]) >= 3;
        if (a0) t.splice(1, 2); if (a1 && t.length > 3) t.splice(t.length - 2, 1);
        return limitDrops(t);
      }).filter(function (run) { return run.length > 1; });
      b.rgb = Core.PEC[b.pec].slice(0, 3);
    });
    return { blocks: blocks.filter(function (b) { return b.runs.length; }), skipped: blocks.filter(function (b) { return b.kind === 'skip'; }), labels: lab, W: W, H: H };
  }

  var api = { digitize: digitize, contours: contours, smooth: smooth };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Digitize = api;
})(this);
