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
        if (bc >= 5) out[p] = best;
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
          }
          var cnt = {}, best = null, bc = -1;
          px.forEach(function (p) {
            var x = p % W, y = (p / W) | 0;
            [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].forEach(function (q) {
              if (q[0] < 0 || q[1] < 0 || q[0] >= W || q[1] >= H) return;
              var u = lab[q[1] * W + q[0]]; if (u === v) return; cnt[u] = (cnt[u] || 0) + 1;
            });
          });
          for (var key in cnt) if (cnt[key] > bc) { bc = cnt[key]; best = +key; }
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
    var corners = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[0], bb[3]], [bb[2], bb[3]]];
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
      rows.push(ivs);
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
        var da = pos ? Math.hypot(pa[0] - pos[0], pa[1] - pos[1]) : iv.row * 1e6 + iv.a, db = pos ? Math.hypot(pb[0] - pos[0], pb[1] - pos[1]) : Infinity;
        if (da < bd) { bd = da; best = iv; bA = true; } if (db < bd) { bd = db; best = iv; bA = false; }
      }); });
      var start = pt(bA ? best.a : best.b, best.v);
      if (cur && pos && o.travel(pos, start)) { /* sew straight there, stay in the same run */ }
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
          if (cd > 2 / o.px && !o.travel(pos, q)) next = null;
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

  // lock stitches so the thread does not pull out
  function tie(run) {
    if (run.length < 2) return run;
    function lock(p, q) { var dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1, s = Math.min(6, L * 0.8); return [p[0] + dx / L * s, p[1] + dy / L * s]; }
    var a = run[0], b = run[run.length - 1], la = lock(a, run[1]), lb = lock(b, run[run.length - 2]);
    return [a, la, a].concat(run.slice(1), [lb, b]);
  }

  /* opts: colors (max threads), removeBg, angle, spacingMM, stitchMM, underlay, outline (pec index or 0), detail 1..3, px (mm per pixel) */
  function digitize(img, opts) {
    var W = img.width, H = img.height, data = img.data, N = W * H, rand = rng(12345);
    var BG = -1, lab = new Int16Array(N).fill(BG), opaque = [], transparent = 0;
    for (var p = 0; p < N; p++) { if (data[p * 4 + 3] >= 128) opaque.push(p * 4); else transparent++; }
    if (!opaque.length) return { blocks: [], labels: lab, W: W, H: H };
    var useAlpha = transparent > N * 0.01;
    // a few extra clusters so small but distinct colours (a red mouth) are not swallowed; trimmed to the limit later
    var k = Math.max(1, opts.colors + 3 + (useAlpha || !opts.removeBg ? 0 : 1));
    var km = kmeans(data, opaque, k, rand);
    opaque.forEach(function (q) { lab[q / 4] = km.assign(q); });
    // background: the colour touching the border, flood-filled from the edge
    if (!useAlpha && opts.removeBg) {
      var cnt = new Array(k).fill(0);
      for (var x = 0; x < W; x++) { cnt[lab[x]]++; cnt[lab[(H - 1) * W + x]]++; }
      for (var y = 0; y < H; y++) { cnt[lab[y * W]]++; cnt[lab[y * W + W - 1]]++; }
      var bgc = cnt.indexOf(Math.max.apply(null, cnt)), st = [];
      for (x = 0; x < W; x++) st.push(x, (H - 1) * W + x); for (y = 0; y < H; y++) st.push(y * W, y * W + W - 1);
      if (!opts.keepInner) { for (var z = 0; z < N; z++) if (lab[z] === bgc) lab[z] = BG; }
      while (st.length) { var q = st.pop(); if (lab[q] !== bgc) continue; lab[q] = BG; var qx = q % W; if (qx > 0) st.push(q - 1); if (qx < W - 1) st.push(q + 1); if (q >= W) st.push(q - W); if (q < N - W) st.push(q + W); }
    }
    // snap each colour to a Brother thread; colours that land on the same thread merge
    // colour of each cluster from its solid middle only, so blurred edges don't muddy it
    var sums = km.cents.map(function () { return [0, 0, 0, 0]; });
    for (p = W; p < N - W; p++) {
      var l0 = lab[p]; if (l0 < 0 || lab[p - 1] !== l0 || lab[p + 1] !== l0 || lab[p - W] !== l0 || lab[p + W] !== l0) continue;
      var sm = sums[l0]; sm[0] += data[p * 4]; sm[1] += data[p * 4 + 1]; sm[2] += data[p * 4 + 2]; sm[3]++;
    }
    var pecOf = km.cents.map(function (c, i) { var sm = sums[i]; if (sm[3] > 10) c = [sm[0] / sm[3], sm[1] / sm[3], sm[2] / sm[3]]; return Core.nearestPec(c.map(Math.round)); });
    for (p = 0; p < N; p++) if (lab[p] >= 0) lab[p] = pecOf[lab[p]];
    var det = opts.detail || 2;
    lab = majority(lab, W, H, [3, 2, 1][det - 1]);
    var minPx = Math.max(4, Math.round([6, 2.5, 1][det - 1] / (opts.px * opts.px)));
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
    // order: biggest areas first, small details on top
    var area = {}; for (p = 0; p < N; p++) if (lab[p] !== BG) area[lab[p]] = (area[lab[p]] || 0) + 1;
    labels = Object.keys(area).map(Number).sort(function (a, b) { return area[b] - area[a]; });
    if (opts.segmentOnly) return { labels: lab, W: W, H: H, order: labels, area: area };

    var px = opts.px, spacing = opts.spacingMM / px, stitch = opts.stitchMM / px;
    var order = {}; labels.forEach(function (l, i) { order[l] = i; });
    var blocks = [], last = null;
    labels.forEach(function (L) {
      var runs = [];
      var comps = components(lab, W, H, L);
      // nearest component first
      while (comps.length) {
        var bi = 0;
        if (last) { var bd = Infinity; comps.forEach(function (c, i) { var q = c[0], dd = Math.hypot(q % W - last[0], ((q / W) | 0) - last[1]); if (dd < bd) { bd = dd; bi = i; } }); }
        var comp = comps.splice(bi, 1)[0], set = new Uint8Array(N);
        var bb = [W, H, 0, 0];
        comp.forEach(function (q) { set[q] = 1; var x = q % W, y = (q / W) | 0; if (x < bb[0]) bb[0] = x; if (y < bb[1]) bb[1] = y; if (x + 1 > bb[2]) bb[2] = x + 1; if (y + 1 > bb[3]) bb[3] = y + 1; });
        // grow 1px into colours sewn earlier, so neighbouring colours overlap and no gaps show
        var grown = set.slice();
        comp.forEach(function (q) { var x = q % W; [q - 1, q + 1, q - W, q + W].forEach(function (r) { if (r < 0 || r >= N || (r === q - 1 && x === 0) || (r === q + 1 && x === W - 1)) return; var l = lab[r]; if (l !== BG && l !== L && order[l] < order[L]) grown[r] = 1; }); });
        var inMask = function (m) { return function (x, y) { x = Math.floor(x); y = Math.floor(y); return x >= 0 && y >= 0 && x < W && y < H && m[y * W + x] === 1; }; };
        var mask = inMask(grown);
        var travel = function (a, b) { var L2 = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L2 > 25 / px) return false; var miss = 0; for (var s = 0; s <= L2; s += 0.3) { var t = L2 ? s / L2 : 0, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; if (!mask(x, y) && !mask(x + 0.7, y) && !mask(x - 0.7, y) && !mask(x, y + 0.7) && !mask(x, y - 0.7)) return false; } return true; };
        var compRuns = [];
        if (opts.underlay && comp.length * px * px > 20) {
          // sparse underlay at right angles, kept 0.7 mm inside the edge
          var r = Math.max(1, Math.round(0.7 / px)), er = new Uint8Array(N);
          comp.forEach(function (q) { var x = q % W, y = (q / W) | 0, ok = true; for (var dy = -r; dy <= r && ok; dy++) for (var dx = -r; dx <= r && ok; dx++) { var xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H || !set[yy * W + xx]) ok = false; } if (ok) er[q] = 1; });
          var um = inMask(er);
          compRuns = compRuns.concat(fillRegion(um, bb, { angle: opts.angle + 90, spacing: 2 / px, stitch: 3 / px, minLen: 1 / px, px: px, travel: function (a, b) { return travel(a, b); } }));
        }
        var shortTravel = travel;
        var ulCount = compRuns.length;
        compRuns = compRuns.concat(fillRegion(mask, bb, { angle: opts.angle, spacing: spacing, stitch: stitch, minLen: 0.6 / px, px: px, travel: shortTravel }));
        // join runs that can be reached by sewing inside the shape
        compRuns.forEach(function (run, ri) {
          var prev = runs[runs.length - 1];
          if (prev && prev.comp === comp && (ri <= ulCount ? travel : shortTravel)(prev[prev.length - 1], run[0])) { var a = prev[prev.length - 1], b = run[0], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (2.5 / px)); for (var i = 1; i < n; i++) prev.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]); Array.prototype.push.apply(prev, run); }
          else { run.comp = comp; runs.push(run); }
        });
        if (runs.length) last = runs[runs.length - 1][runs[runs.length - 1].length - 1];
      }
      blocks.push({ pec: L, runs: runs, area: area[L] * px * px });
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
    blocks.forEach(function (b) {
      b.runs = b.runs.map(function (run) { return tie(run.map(function (q) { return [Math.round((q[0] - cx) * px * 10), Math.round((q[1] - cy) * px * 10)]; })); });
      b.rgb = Core.PEC[b.pec].slice(0, 3);
    });
    return { blocks: blocks.filter(function (b) { return b.runs.length; }), labels: lab, W: W, H: H };
  }

  var api = { digitize: digitize, contours: contours, smooth: smooth };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Digitize = api;
})(this);
