/* emb-core.js — embroidery file formats for the PES maker.
   PES/PEC writer ported from pyembroidery (MIT licence, github.com/EmbroidePy/pyembroidery).
   Units are 0.1 mm, y grows downwards. Commands use pyembroidery's numbers. */
(function (root) {
  'use strict';
  var STITCH = 0, JUMP = 1, TRIM = 2, END = 4, COLOR_CHANGE = 5;

  // Brother PEC thread chart: index 1..64 [r,g,b,name]
  var PEC = [[0,0,0,"Unknown"],[14,31,124,"Prussian Blue"],[10,85,163,"Blue"],[0,135,119,"Teal Green"],[75,107,175,"Cornflower Blue"],[237,23,31,"Red"],[209,92,0,"Reddish Brown"],[145,54,151,"Magenta"],[228,154,203,"Light Lilac"],[145,95,172,"Lilac"],[158,214,125,"Mint Green"],[232,169,0,"Deep Gold"],[254,186,53,"Orange"],[255,255,0,"Yellow"],[112,188,31,"Lime Green"],[186,152,0,"Brass"],[168,168,168,"Silver"],[125,111,0,"Russet Brown"],[255,255,179,"Cream Brown"],[79,85,86,"Pewter"],[0,0,0,"Black"],[11,61,145,"Ultramarine"],[119,1,118,"Royal Purple"],[41,49,51,"Dark Gray"],[42,19,1,"Dark Brown"],[246,74,138,"Deep Rose"],[178,118,36,"Light Brown"],[252,187,197,"Salmon Pink"],[254,55,15,"Vermilion"],[240,240,240,"White"],[106,28,138,"Violet"],[168,221,196,"Seacrest"],[37,132,187,"Sky Blue"],[254,179,67,"Pumpkin"],[255,243,107,"Cream Yellow"],[208,166,96,"Khaki"],[209,84,0,"Clay Brown"],[102,186,73,"Leaf Green"],[19,74,70,"Peacock Blue"],[135,135,135,"Gray"],[216,204,198,"Warm Gray"],[67,86,7,"Dark Olive"],[253,217,222,"Flesh Pink"],[249,147,188,"Pink"],[0,56,34,"Deep Green"],[178,175,212,"Lavender"],[104,106,176,"Wisteria Violet"],[239,227,185,"Beige"],[247,56,102,"Carmine"],[181,75,100,"Amber Red"],[19,43,26,"Olive Green"],[199,1,86,"Dark Fuchsia"],[254,158,50,"Tangerine"],[168,222,235,"Light Blue"],[0,103,62,"Emerald Green"],[78,41,144,"Purple"],[47,126,32,"Moss Green"],[255,204,204,"Flesh Pink"],[255,217,17,"Harvest Gold"],[9,91,166,"Electric Blue"],[240,249,112,"Lemon Yellow"],[227,243,91,"Fresh Green"],[255,153,0,"Orange"],[255,240,141,"Cream Yellow"],[255,200,200,"Applique"]];
  var JEF = [0x000000,0x000000,0xFFFFFF,0xFFFF17,0xFF6600,0x2F5933,0x237336,0x65C2C8,0xAB5A96,0xF669A0,0xFF0000,0xB1704E,0x0B2F84,0xE4C35D,0x481A05,0xAC9CC7,0xFCF294,0xF999B7,0xFAB381,0xC9A480,0x970533,0xA0B8CC,0x7FC21C,0xE5E5E5,0x889B9B,0x98D6BD,0xB2E1E3,0x368BA0,0x4F83AB,0x386A91,0x071650,0xF999A2,0xF9676B,0xE3311F,0xE2A188,0xB59474,0xE4CF99,0xFFCB00,0xE1ADD4,0xC3007E,0x80004B,0x540571,0xB10525,0xCAE0C0,0x899856,0x5C941A,0x003114,0x5DAE94,0x4CBF8F,0x007772,0x595B61,0xFFFFF2,0xB15818,0xCB8A07,0x986C80,0x98692D,0x4D3419,0x4C330B,0x33200A,0x523A97,0x0D217E,0x1E77AC,0xB2DD53,0xF33689,0xDE649E,0x984161,0x4C5612,0x4C881F,0xE4DE79,0xCB8A1A,0xCBA21C,0xFF9805,0xFCB257,0xFFE505,0xF0331F,0x1A842D,0x386CAE,0xE3C4B4,0xE3AC81];
  var DEFAULT_RGB = [[20,20,20],[237,23,31],[10,85,163],[255,217,17],[47,126,32],[145,54,151],[254,158,50],[240,240,240]];

  function colorDist(r1, g1, b1, r2, g2, b2) {
    var rm = Math.round((r1 + r2) / 2), r = r1 - r2, g = g1 - g2, b = b1 - b2;
    return (((512 + rm) * r * r) >> 8) + 4 * g * g + (((767 - rm) * b * b) >> 8);
  }
  function lab(r, g, b) {
    function f(c) { c /= 255; return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92; }
    r = f(r); g = f(g); b = f(b);
    var x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047, y = r * 0.2126 + g * 0.7152 + b * 0.0722, z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
    function h(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
    x = h(x); y = h(y); z = h(z);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  var PEC_LAB = PEC.map(function (t) { return lab(t[0], t[1], t[2]); });
  function nearestPec(rgb, exclude) {
    var best = 1, bd = Infinity, L = lab(rgb[0], rgb[1], rgb[2]);
    for (var i = 1; i < PEC.length - 1; i++) { // skip 64 "Applique"
      if (exclude && exclude.indexOf(i) >= 0) continue;
      var t = PEC_LAB[i], d = (L[0] - t[0]) * (L[0] - t[0]) + (L[1] - t[1]) * (L[1] - t[1]) + (L[2] - t[2]) * (L[2] - t[2]);
      if (d <= bd) { bd = d; best = i; }
    }
    return best;
  }

  // ---------- byte writer ----------
  function W() { this.b = []; }
  W.prototype = {
    u8: function (v) { this.b.push(v & 255); },
    u16: function (v) { this.b.push(v & 255, (v >> 8) & 255); },
    u24: function (v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255); },
    u32: function (v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); },
    f32: function (v) { var a = new DataView(new ArrayBuffer(4)); a.setFloat32(0, v, true); for (var i = 0; i < 4; i++) this.b.push(a.getUint8(i)); },
    str: function (s) { for (var i = 0; i < s.length; i++) this.b.push(s.charCodeAt(i) & 255); },
    raw: function (a) { for (var i = 0; i < a.length; i++) this.b.push(a[i]); },
    at: function (pos, fn) { var keep = this.b; var tmp = new W(); fn(tmp); for (var i = 0; i < tmp.b.length; i++) keep[pos + i] = tmp.b[i]; },
    get pos() { return this.b.length; }
  };

  function bounds(cmds) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (var i = 0; i < cmds.length; i++) {
      var c = cmds[i];
      if (c[0] < x0) x0 = c[0]; if (c[0] > x1) x1 = c[0];
      if (c[1] < y0) y0 = c[1]; if (c[1] > y1) y1 = c[1];
    }
    return [x0, y0, x1, y1];
  }

  // ---------- turn colour blocks into a command list ----------
  // blocks: [{pec: 1..64, runs: [[[x,y],...], ...]}] in 0.1 mm. Runs are sewn as given;
  // between runs the thread is trimmed and the needle jumps.
  function toCommands(blocks, maxStitch) {
    var cmds = [], cx = 0, cy = 0, first = true;
    function jumpTo(x, y) {
      // split long jumps into pieces the PEC format can hold
      var dx = x - cx, dy = y - cy, n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 2000));
      for (var k = 1; k <= n; k++) cmds.push([Math.round(cx + dx * k / n), Math.round(cy + dy * k / n), JUMP]);
      cx = x; cy = y;
    }
    function stitchTo(x, y) {
      var dx = x - cx, dy = y - cy, n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 120), maxStitch ? Math.ceil(Math.hypot(dx, dy) / maxStitch) : 1);
      for (var k = 1; k <= n; k++) cmds.push([Math.round(cx + dx * k / n), Math.round(cy + dy * k / n), STITCH]);
      cx = x; cy = y;
    }
    var used = blocks.filter(function (b) { return b.runs.some(function (r) { return r.length > 1; }); });
    used.forEach(function (b, bi) {
      if (bi > 0) cmds.push([cx, cy, COLOR_CHANGE]);
      b.runs.forEach(function (run) {
        if (run.length < 2) return;
        var p = run[0];
        if (first || p[0] !== cx || p[1] !== cy) jumpTo(p[0], p[1]);
        first = false;
        cmds.push([cx, cy, STITCH]);
        for (var i = 1; i < run.length; i++) if (run[i][0] !== cx || run[i][1] !== cy) stitchTo(run[i][0], run[i][1]);
      });
    });
    cmds.push([cx, cy, END]);
    return { cmds: cmds, threads: used.map(function (b) { return b.pec; }) };
  }

  // ---------- PEC ----------
  var BLANK = [0,0,0,0,0,0,240,255,255,255,255,15,8,0,0,0,0,16,4,0,0,0,0,32,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,2,0,0,0,0,64,4,0,0,0,0,32,8,0,0,0,0,16,240,255,255,255,255,15,0,0,0,0,0,0];

  function drawScaled(ext, pts, g, buffer) {
    var dw = ext[2] - ext[0] || 1, dh = ext[3] - ext[1] || 1, gw = 48, gh = 38;
    var s = Math.min((gw - buffer) / dw, (gh - buffer) / dh);
    var tx = -((ext[2] + ext[0]) / 2) * s + gw / 2, ty = -((ext[3] + ext[1]) / 2) * s + gh / 2;
    for (var i = 0; i < pts.length; i++) {
      var x = Math.floor(pts[i][0] * s + tx), y = Math.floor(pts[i][1] * s + ty);
      var idx = y * 6 + Math.trunc(x / 8);
      if (idx >= 0 && idx < g.length) g[idx] |= 1 << (((x % 8) + 8) % 8);
    }
  }

  function writeValue(w, v, long, flag) {
    if (!long && v > -64 && v < 63) w.u8(v & 127);
    else { v &= 0xFFF; v |= 0x8000; v |= (flag || 0) << 8; w.u8((v >> 8) & 255); w.u8(v & 255); }
  }

  function writePec(w, cmds, threads, name) {
    var ext = bounds(cmds);
    w.str('LA:' + (name.slice(0, 8) + '                ').slice(0, Math.max(16, name.slice(0, 8).length)) + '\r');
    w.raw([32,32,32,32,32,32,32,32,32,32,32,32,0xFF,0x00]);
    w.u8(6); w.u8(38);
    var n = threads.length;
    if (n) { w.raw([32,32,32,32,32,32,32,32,32,32,32,32]); w.u8(n - 1); w.raw(threads); }
    else w.raw([32,32,32,32,0x64,32,0,32,0,32,32,32,0xFF]);
    for (var i = n; i < 463; i++) w.u8(32);
    // stitch block
    var start = w.pos;
    w.raw([0, 0]); w.u24(0); w.raw([0x31, 0xFF, 0xF0]);
    w.u16(Math.round(ext[2] - ext[0])); w.u16(Math.round(ext[3] - ext[1]));
    w.u16(0x1E0); w.u16(0x1B0);
    // Design-box offset: Brother machines read these two words as the box's corner, not as a move.
    // Without them the machine takes the first jump as the offset and shows only part of the design.
    var ox = 0x9000 | (-ext[0] & 0xFFF), oy = 0x9000 | (-ext[1] & 0xFFF);
    w.u8(ox >> 8); w.u8(ox & 255); w.u8(oy >> 8); w.u8(oy & 255);
    var colorTwo = true, jumping = true, init = true, xx = 0, yy = 0;
    for (i = 0; i < cmds.length; i++) {
      var c = cmds[i], dx = Math.round(c[0] - xx), dy = Math.round(c[1] - yy), d = c[2];
      xx += dx; yy += dy;
      if (d === STITCH) {
        if (jumping) { if (dx !== 0 && dy !== 0) { writeValue(w, 0); writeValue(w, 0); } jumping = false; }
        writeValue(w, dx); writeValue(w, dy);
      } else if (d === JUMP) {
        jumping = true;
        var fl = init ? 0x10 : 0x20;
        writeValue(w, dx, true, fl); writeValue(w, dy, true, fl);
      } else if (d === COLOR_CHANGE) {
        if (jumping) { writeValue(w, 0); writeValue(w, 0); jumping = false; }
        w.raw([0xFE, 0xB0, colorTwo ? 2 : 1]); colorTwo = !colorTwo;
      } else if (d === END) { w.u8(0xFF); break; }
      init = false;
    }
    var len = w.pos - start;
    w.at(start + 2, function (t) { t.u24(len); });
    // icons: whole design, then one per colour
    var g = BLANK.slice(), blocks = [[]], all = [];
    for (i = 0; i < cmds.length; i++) {
      if (cmds[i][2] === STITCH) { all.push(cmds[i]); blocks[blocks.length - 1].push(cmds[i]); }
      if (cmds[i][2] === COLOR_CHANGE) blocks.push([]);
    }
    drawScaled(ext, all, g, 4); w.raw(g);
    for (i = 0; i < blocks.length; i++) { g = BLANK.slice(); drawScaled(ext, blocks[i], g, 5); w.raw(g); }
  }

  // ---------- PES version 1 ----------
  function writePes(cmds, threads, name) {
    name = String(name || 'Design').replace(/[^\x20-\x7e]/g, '');
    var w = new W(), ext = bounds(cmds);
    var cx = (ext[2] + ext[0]) / 2, cy = (ext[3] + ext[1]) / 2;
    var left = ext[0] - cx, top = ext[1] - cy, right = ext[2] - cx, bottom = ext[3] - cy;
    w.str('#PES0001');
    var ph = w.pos; w.u32(0);
    // hoop flag: 0 = fits the 100 x 100 mm hoop, 1 = needs the bigger one (130 x 180).
    // Always writing 1 made the machine ask for the big hoop even for small designs.
    var small = (ext[2] - ext[0]) <= 1000 && (ext[3] - ext[1]) <= 1000;
    w.u16(small ? 0 : 1); w.u16(1); w.u16(1);
    w.u16(0xFFFF); w.u16(0);
    // CEmbOne
    w.u16(7); w.str('CEmbOne');
    var width = right - left, height = bottom - top;
    // design extents in hoop space (centre 1000,1000), twice, as Brother's own files have them
    var ex4 = [1000 + Math.round(left), 1000 + Math.round(top), 1000 + Math.round(right), 1000 + Math.round(bottom)];
    for (var i = 0; i < 8; i++) w.u16(ex4[i % 4]);
    w.f32(1); w.f32(0); w.f32(0); w.f32(1);
    w.f32(350 + 650 - width / 2); w.f32(100 + height + 900 - height / 2);
    w.u16(1); w.u16(0); w.u16(0); w.u16(Math.trunc(width)); w.u16(Math.trunc(height));
    w.raw([0,0,0,0,0,0,0,0]);
    var phSections = w.pos; w.u16(0);
    w.u16(0xFFFF); w.u16(0);
    w.u16(7); w.str('CSewSeg');
    // segments
    var adjX = left + cx, adjY = bottom + cy;
    var ti = 0, code = threads[ti++] || 20, sx = 0, sy = 0, section = 0, colorlog = [], prev = -1, flag = -1;
    var k = 0;
    while (k < cmds.length) {
      var cmd = cmds[k][2], j = k;
      while (j < cmds.length && cmds[j][2] === cmd) j++;
      var blk = cmds.slice(k, j); k = j;
      var seg = null, f;
      if (cmd === JUMP) { var lp = blk[blk.length - 1]; seg = [[sx - adjX, sy - adjY], [lp[0] - adjX, lp[1] - adjY]]; f = 1; }
      else if (cmd === COLOR_CHANGE) { code = threads[ti++] || 20; continue; }
      else if (cmd === STITCH) { seg = blk.map(function (s) { sx = s[0]; sy = s[1]; return [s[0] - adjX, s[1] - adjY]; }); f = 0; }
      else continue;
      if (flag !== -1) w.u16(0x8003);
      flag = f;
      if (prev !== code) { colorlog.push([section, code]); prev = code; }
      w.u16(f); w.u16(code); w.u16(seg.length);
      seg.forEach(function (p) { w.u16(Math.trunc(p[0])); w.u16(Math.trunc(p[1])); });
      section++;
    }
    w.u16(colorlog.length);
    colorlog.forEach(function (c) { w.u16(c[0]); w.u16(c[1]); });
    w.at(phSections, function (t) { t.u16(section); });
    w.u16(0); w.u16(0);
    var pecAt = w.pos;
    w.at(ph, function (t) { t.u32(pecAt); });
    writePec(w, cmds, threads, name);
    return new Uint8Array(w.b);
  }

  // ---------- readers (DST, JEF, EXP) -> blocks ----------
  function s8(b) { return b > 127 ? b - 256 : b; }
  function bit(b, p) { return (b >> p) & 1; }

  // events: ['s'|'m'|'c'|'t', dx, dy]; produce blocks of runs, rgb per block
  function eventsToBlocks(events, rgbs) {
    var blocks = [], cur = null, run = null, x = 0, y = 0, mx = 0, my = 0, moved = false, ci = 0;
    function newBlock() { cur = { rgb: rgbs[ci] || DEFAULT_RGB[ci % DEFAULT_RGB.length], runs: [] }; ci++; blocks.push(cur); run = null; }
    newBlock();
    events.forEach(function (e) {
      if (e[0] === 'c') { if (cur.runs.length) newBlock(); x += e[1]; y += e[2]; moved = true; mx = x; my = y; return; }
      if (e[0] === 't') { run = null; return; }
      if (e[0] === 'm') { if (!moved) { mx = x; my = y; } moved = true; x += e[1]; y += e[2]; return; }
      // stitch
      if (moved) {
        var dist = Math.hypot(x - mx, y - my);
        if (run && dist < 20) run.push([x, y]); // short travel: sew it instead of trimming
        else run = null;
        moved = false;
      }
      x += e[1]; y += e[2];
      if (!run) { run = [[x - e[1], y - e[2]]]; cur.runs.push(run); }
      run.push([x, y]);
    });
    blocks = blocks.filter(function (b) { return b.runs.length; });
    // centre on the origin
    var all = []; blocks.forEach(function (b) { b.runs.forEach(function (r) { r.forEach(function (p) { all.push([p[0], p[1]]); }); }); });
    var e = bounds(all), ox = Math.round((e[0] + e[2]) / 2), oy = Math.round((e[1] + e[3]) / 2);
    blocks.forEach(function (b) { b.runs.forEach(function (r) { r.forEach(function (p) { p[0] -= ox; p[1] -= oy; }); }); b.pec = nearestPec(b.rgb); });
    return blocks;
  }

  function readDst(buf) {
    var u = new Uint8Array(buf), ev = [], rgbs = [];
    var head = ''; for (var i = 0; i < Math.min(512, u.length); i++) head += String.fromCharCode(u[i]);
    head.split(/[\r\n]/).forEach(function (l) { var m = /^TC:\s*(#?[0-9a-fA-F]{6})/.exec(l.trim()); if (m) { var h = parseInt(m[1].replace('#', ''), 16); rgbs.push([h >> 16, (h >> 8) & 255, h & 255]); } });
    for (i = 512; i + 2 < u.length; i += 3) {
      var b0 = u[i], b1 = u[i + 1], b2 = u[i + 2];
      var dx = bit(b2,2)*81 - bit(b2,3)*81 + bit(b1,2)*27 - bit(b1,3)*27 + bit(b0,2)*9 - bit(b0,3)*9 + bit(b1,0)*3 - bit(b1,1)*3 + bit(b0,0) - bit(b0,1);
      var dy = -(bit(b2,5)*81 - bit(b2,4)*81 + bit(b1,5)*27 - bit(b1,4)*27 + bit(b0,5)*9 - bit(b0,4)*9 + bit(b1,7)*3 - bit(b1,6)*3 + bit(b0,7) - bit(b0,6));
      if ((b2 & 0xF3) === 0xF3) break;
      else if ((b2 & 0xC3) === 0xC3) ev.push(['c', dx, dy]);
      else if ((b2 & 0x83) === 0x83) ev.push(['m', dx, dy]);
      else if ((b2 & 0x43) === 0x43) ev.push(['m', dx, dy]);
      else ev.push(['s', dx, dy]);
    }
    return eventsToBlocks(ev, rgbs);
  }

  function readJef(buf) {
    var u = new Uint8Array(buf), dv = new DataView(buf), ev = [], rgbs = [];
    var off = dv.getUint32(0, true), nc = dv.getInt32(24, true);
    for (var i = 0; i < nc && 116 + i * 4 + 4 <= u.length; i++) {
      var idx = Math.abs(dv.getInt32(116 + i * 4, true)); var h = JEF[idx % JEF.length];
      rgbs.push([h >> 16, (h >> 8) & 255, h & 255]);
    }
    for (i = off; i + 1 < u.length; ) {
      if (u[i] !== 0x80) { ev.push(['s', s8(u[i]), -s8(u[i + 1])]); i += 2; continue; }
      var ctrl = u[i + 1]; if (i + 3 >= u.length) break;
      var x = s8(u[i + 2]), y = -s8(u[i + 3]); i += 4;
      if (ctrl === 2) { ev.push(['m', x, y]); continue; }
      if (ctrl === 1) { ev.push(['c', 0, 0]); continue; }
      break;
    }
    return eventsToBlocks(ev, rgbs);
  }

  function readExp(buf) {
    var u = new Uint8Array(buf), ev = [];
    for (var i = 0; i + 1 < u.length; ) {
      if (u[i] !== 0x80) { ev.push(['s', s8(u[i]), -s8(u[i + 1])]); i += 2; continue; }
      var ctrl = u[i + 1]; if (i + 3 >= u.length) break;
      var x = s8(u[i + 2]), y = -s8(u[i + 3]); i += 4;
      if (ctrl === 0x80) { ev.push(['t', 0, 0]); continue; }
      if (ctrl === 0x02) { ev.push(['s', x, y]); continue; }
      if (ctrl === 0x04) { ev.push(['m', x, y]); continue; }
      if (ctrl === 0x01) { ev.push(['c', 0, 0]); if (x || y) ev.push(['m', x, y]); continue; }
      break;
    }
    return eventsToBlocks(ev, []);
  }

  // ---------- tiny zip (stored, no compression) ----------
  var CRC = (function () { var t = []; for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u) { var c = 0xFFFFFFFF; for (var i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zip(files) {
    var w = new W(), central = new W(), d = new Date();
    var dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)), dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate());
    files.forEach(function (f) {
      var off = w.pos, crc = crc32(f.data), nm = f.name;
      w.u32(0x04034b50); w.u16(20); w.u16(0); w.u16(0); w.u16(dt); w.u16(dd); w.u32(crc); w.u32(f.data.length); w.u32(f.data.length); w.u16(nm.length); w.u16(0); w.str(nm); w.raw(f.data);
      central.u32(0x02014b50); central.u16(20); central.u16(20); central.u16(0); central.u16(0); central.u16(dt); central.u16(dd); central.u32(crc); central.u32(f.data.length); central.u32(f.data.length); central.u16(nm.length); central.u16(0); central.u16(0); central.u16(0); central.u16(0); central.u32(0); central.u32(off); central.str(nm);
    });
    var cdOff = w.pos; w.raw(central.b);
    w.u32(0x06054b50); w.u16(0); w.u16(0); w.u16(files.length); w.u16(files.length); w.u32(central.b.length); w.u32(cdOff); w.u16(0);
    return new Uint8Array(w.b);
  }

  var api = { PEC: PEC, lab: lab, nearestPec: nearestPec, colorDist: colorDist, toCommands: toCommands, writePes: writePes, readDst: readDst, readJef: readJef, readExp: readExp, zip: zip, bounds: bounds, STITCH: STITCH, JUMP: JUMP, END: END, COLOR_CHANGE: COLOR_CHANGE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.EmbCore = api;
})(this);
