/* Room Selections — plan reading and drawing.
 *
 * Shared by the admin app and the client page. Knows two kinds of plan:
 *   scan  — a Lagarsoft DXF, read once at import into a compact list of shapes
 *           (kept in the scan's own units, metres) and drawn as SVG;
 *   image — a PNG/JPG (for example a SketchUp top view), drawn as a picture.
 * Straightening a scan is display only; the stored shapes are never rotated,
 * so markers placed later stay put whichever way the plan is shown.
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';

  var LAYER_STYLE = {
    FLOOR:     { stroke: 'none',    fill: '#ece9e1', w: 0,    on: true,  label: 'Floor' },
    WALLS:     { stroke: '#1d1d1b', fill: 'none',    w: 0.08, on: true,  label: 'Walls' },
    DOORS:     { stroke: '#2f8f4e', fill: 'none',    w: 0.12, on: true,  label: 'Doors' },
    WINDOWS:   { stroke: '#2a6fdb', fill: 'none',    w: 0.12, on: true,  label: 'Windows' },
    FURNITURE: { stroke: '#b9b5ab', fill: 'none',    w: 0.02, on: false, label: 'Furniture' },
    DIMS:      { stroke: 'none',    fill: '#8a3b12', w: 0,    on: true,  label: 'Dimensions' },
    NORTH:     { stroke: '#6b6a66', fill: '#6b6a66', w: 0.03, on: true,  label: 'North' },
    DIAGONALS: { stroke: '#cc99aa', fill: 'none',    w: 0.02, on: false, label: 'Diagonals' }
  };
  var DEFAULT_STYLE = { stroke: '#999999', fill: 'none', w: 0.02, on: true };
  var ORDER = ['FLOOR', 'FURNITURE', 'DIAGONALS', 'WALLS', 'WINDOWS', 'DOORS', 'NORTH', 'DIMS'];

  function r4(n) { return Math.round(n * 10000) / 10000; }
  function allFinite(a) { for (var i = 0; i < a.length; i++) if (!isFinite(a[i])) return false; return true; }
  function styleOf(layer) { return LAYER_STYLE[layer] || DEFAULT_STYLE; }

  /* ---------- reading a DXF ---------------------------------------------- */

  function parseDXF(text) {
    var lines = String(text || '').split(/\r?\n/), pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);

    var raw = [], inEnt = false, cur = null, poly = null;
    function finish() {
      if (!cur) return;
      if (cur.type === 'VERTEX') { if (poly) poly.pts.push(cur[10], cur[20]); }
      else if (cur.type !== 'SEQEND') raw.push(cur);
      cur = null;
    }
    for (var k = 0; k < pairs.length; k++) {
      var c = pairs[k][0], v = pairs[k][1];
      if (c === 2 && k > 0 && pairs[k - 1][0] === 0 && pairs[k - 1][1] === 'SECTION') { inEnt = (v === 'ENTITIES'); continue; }
      if (!inEnt) continue;
      if (c === 0) {
        finish();
        if (v === 'ENDSEC' || v === 'EOF') { inEnt = false; poly = null; continue; }
        if (v === 'SEQEND') { poly = null; continue; }
        cur = { type: v, pts: [] };
        if (v === 'POLYLINE') poly = cur;
        continue;
      }
      if (!cur) continue;
      if (c === 8) cur.layer = v;
      else if (c === 1) cur.text = v;
      else if (c === 70) cur.flags = parseInt(v, 10);
      else if (cur.type === 'LWPOLYLINE' && (c === 10 || c === 20)) cur.pts.push(parseFloat(v));
      else cur[c] = parseFloat(v);
    }
    finish();

    var out = [];
    raw.forEach(function (e) {
      var l = e.layer || '0', p;
      switch (e.type) {
        case 'LINE':
          p = [e[10], e[20], e[11], e[21]];
          if (allFinite(p)) out.push({ t: 'L', l: l, p: p.map(r4) });
          break;
        case 'POLYLINE':
        case 'LWPOLYLINE':
          if (e.pts.length >= 4 && allFinite(e.pts)) out.push({ t: 'P', l: l, c: !!(e.flags & 1), p: e.pts.map(r4) });
          break;
        case 'CIRCLE':
          p = [e[10], e[20], e[40]];
          if (allFinite(p)) out.push({ t: 'C', l: l, p: [r4(p[0]), r4(p[1])], r: r4(p[2]) });
          break;
        case 'SOLID':
          p = [e[10], e[20], e[11], e[21], e[12], e[22],
               e[13] != null ? e[13] : e[12], e[23] != null ? e[23] : e[22]];
          if (allFinite(p)) out.push({ t: 'S', l: l, p: p.map(r4) });
          break;
        case 'TEXT':
        case 'MTEXT':
          var aligned = (e[72] || e[73]) && e[11] != null;
          p = aligned ? [e[11], e[21]] : [e[10], e[20]];
          var s = String(e.text || '').replace(/\\P/g, ' ');
          if (s && allFinite(p)) out.push({ t: 'T', l: l, p: p.map(r4), h: r4(e[40] || 0.1), a: r4(e[50] || 0), s: s });
          break;
      }
    });
    if (!out.length) throw new Error('No floor plan drawing was found in this DXF.');
    return { geometry: { v: 1, units: 'm', entities: out }, rotation_deg: r4(dominantAngle(out)) };
  }

  /* Length-weighted wall direction folded into [-45°, 45°), so straightening
     turns the plan by the smallest amount that squares the walls up. */
  function dominantAngle(ents) {
    var lines = ents.filter(function (e) { return e.t === 'L' && e.l === 'WALLS'; });
    if (!lines.length) lines = ents.filter(function (e) { return e.t === 'L'; });
    var sx = 0, sy = 0;
    lines.forEach(function (e) {
      var dx = e.p[2] - e.p[0], dy = e.p[3] - e.p[1], L = Math.hypot(dx, dy), a = Math.atan2(dy, dx) * 4;
      sx += L * Math.cos(a); sy += L * Math.sin(a);
    });
    if (!sx && !sy) return 0;
    return (Math.atan2(sy, sx) / 4) * 180 / Math.PI;
  }

  /* ---------- drawing ----------------------------------------------------- */

  function create(container, plan, opts) {
    opts = opts || {};
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'plan-svg');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    container.appendChild(svg);

    var geo = plan.geometry || {};
    var straighten = opts.straighten !== false;
    var layerOn = {}, present = [];
    if (plan.kind !== 'image') {
      (geo.entities || []).forEach(function (e) { if (present.indexOf(e.l) < 0) present.push(e.l); });
      present.sort(function (a, b) {
        var ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      present.forEach(function (l) { layerOn[l] = styleOf(l).on; });
    }

    var home = { x: 0, y: 0, w: 1, h: 1 }, vb = null;

    function el(name, attrs, parent) {
      var n = document.createElementNS(NS, name);
      for (var k in attrs) n.setAttribute(k, attrs[k]);
      parent.appendChild(n);
      return n;
    }

    function draw() {
      svg.textContent = '';
      if (plan.kind === 'image') drawImage(); else drawScan();
      fit();
    }

    function drawImage() {
      var w = geo.w || 1000, h = geo.h || 1000;
      var im = el('image', { x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none' }, svg);
      im.setAttribute('href', plan.display_image || '');
      im.setAttributeNS('http://www.w3.org/1999/xlink', 'href', plan.display_image || '');
      var pad = Math.max(w, h) * 0.03;
      home = { x: -pad, y: -pad, w: w + 2 * pad, h: h + 2 * pad };
    }

    function drawScan() {
      var rd = straighten ? (plan.rotation_deg || 0) : 0;
      var r = -rd * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
      function T(x, y) { return [x * cs - y * sn, -(x * sn + y * cs)]; } // rotate, then flip y for SVG
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      function grow(q) {
        if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0];
        if (q[1] < minY) minY = q[1]; if (q[1] > maxY) maxY = q[1];
      }
      var groups = {};
      present.forEach(function (l) { groups[l] = el('g', { 'data-layer': l }, svg); });

      (geo.entities || []).forEach(function (e) {
        var st = styleOf(e.l), g = groups[e.l], p = e.p, a, b, pts, i, q;
        var common = { stroke: st.stroke, 'stroke-width': st.w, fill: st.fill,
                       'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
        if (e.t === 'L') {
          a = T(p[0], p[1]); b = T(p[2], p[3]); grow(a); grow(b);
          el('line', Object.assign({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, common), g);
        } else if (e.t === 'P') {
          pts = [];
          for (i = 0; i + 1 < p.length; i += 2) { q = T(p[i], p[i + 1]); grow(q); pts.push(q[0] + ',' + q[1]); }
          el(e.c ? 'polygon' : 'polyline', Object.assign({ points: pts.join(' ') }, common), g);
        } else if (e.t === 'C') {
          a = T(p[0], p[1]);
          el('circle', Object.assign({}, common, { fill: 'none', cx: a[0], cy: a[1], r: e.r }), g);
        } else if (e.t === 'S') {
          pts = [];
          for (i = 0; i + 1 < p.length; i += 2) { q = T(p[i], p[i + 1]); pts.push(q[0] + ',' + q[1]); }
          el('polygon', Object.assign({ points: pts.join(' ') }, common), g);
        } else if (e.t === 'T') {
          a = T(p[0], p[1]);
          // Level labels (angle 0) stay level; angled labels turn with the plan but never read upside down.
          var ang = e.a === 0 ? 0 : -(e.a - rd);
          while (ang > 90) ang -= 180;
          while (ang < -90) ang += 180;
          var t = el('text', {
            x: a[0], y: a[1], 'font-size': e.h, fill: st.fill !== 'none' ? st.fill : st.stroke,
            'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-family': 'system-ui, sans-serif',
            transform: 'rotate(' + ang + ' ' + a[0] + ' ' + a[1] + ')'
          }, g);
          t.textContent = e.s;
        }
      });
      if (!isFinite(minX)) { minX = minY = -1; maxX = maxY = 1; }
      var pad = 0.6;
      home = { x: minX - pad, y: minY - pad, w: (maxX - minX) + 2 * pad, h: (maxY - minY) + 2 * pad };
      applyLayers();
    }

    function applyLayers() {
      var gs = svg.querySelectorAll('[data-layer]');
      for (var i = 0; i < gs.length; i++) gs[i].style.display = layerOn[gs[i].getAttribute('data-layer')] ? '' : 'none';
    }

    /* ---------- pan and zoom (viewBox) ---------- */
    function setVB() { svg.setAttribute('viewBox', vb.x + ' ' + vb.y + ' ' + vb.w + ' ' + vb.h); }
    function fit() { vb = { x: home.x, y: home.y, w: home.w, h: home.h }; setVB(); }
    function scale() {
      var rc = svg.getBoundingClientRect();
      return Math.max(vb.w / (rc.width || 1), vb.h / (rc.height || 1));
    }
    function zoomAt(cx, cy, f) {
      var nw = vb.w * f;
      if (nw < home.w / 40 || nw > home.w * 4) return;
      var rc = svg.getBoundingClientRect(), s = scale();
      var ox = vb.x + (vb.w - rc.width * s) / 2, oy = vb.y + (vb.h - rc.height * s) / 2;
      var wx = ox + (cx - rc.left) * s, wy = oy + (cy - rc.top) * s;
      vb.x = wx - (wx - vb.x) * f; vb.y = wy - (wy - vb.y) * f; vb.w *= f; vb.h *= f;
      setVB();
    }
    function onWheel(e) { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY > 0 ? 1.15 : 1 / 1.15); }
    var ptrs = new Map(), lastDist = 0;
    function onDown(e) { try { svg.setPointerCapture(e.pointerId); } catch (x) {} ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); }
    function onMove(e) {
      if (!ptrs.has(e.pointerId)) return;
      var prev = ptrs.get(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) {
        var s = scale();
        vb.x -= (e.clientX - prev.x) * s; vb.y -= (e.clientY - prev.y) * s; setVB();
      } else if (ptrs.size === 2) {
        var two = Array.from(ptrs.values()), a = two[0], b = two[1];
        var d = Math.hypot(a.x - b.x, a.y - b.y);
        if (lastDist && d) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, lastDist / d);
        lastDist = d;
      }
    }
    function onUp(e) { ptrs.delete(e.pointerId); if (ptrs.size < 2) lastDist = 0; }
    function onResize() { if (vb) setVB(); }
    svg.addEventListener('wheel', onWheel, { passive: false });
    svg.addEventListener('pointerdown', onDown);
    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerup', onUp);
    svg.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', onResize);

    draw();

    return {
      svg: svg,
      fit: fit,
      setStraighten: function (on) { straighten = !!on; draw(); },
      layers: function () {
        return present.map(function (l) {
          var st = styleOf(l);
          return { key: l, label: st.label || l, on: !!layerOn[l], color: st.stroke !== 'none' ? st.stroke : st.fill };
        });
      },
      setLayer: function (key, on) { layerOn[key] = !!on; applyLayers(); },
      destroy: function () { window.removeEventListener('resize', onResize); svg.remove(); }
    };
  }

  window.PlanView = { parseDXF: parseDXF, create: create };
})();
