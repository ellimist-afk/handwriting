/* The note and its handwriting are two files, shown as two sheets.
   The ink is drawn once. After that only positions change, and they follow the scroll: up takes it back, stopping stops it. */
(function () {
"use strict";
var root = document.querySelector(".layers"), INK = window.LAYERS_INK;
if (!root || !INK) { if (root) root.classList.add("ly-none"); return; }
var $ = function (s) { return root.querySelector(s); };
var track = $(".ly-track"), stage = $(".ly-stage"), scene = $(".ly-scene"), note = $(".ly-note"), ink = $(".ly-ink"), canvas = $("canvas"), small = $(".ly-small"), tag = $(".ly-inktag"), mdtag = $(".ly-mdtag");
var says = root.querySelectorAll(".ly-say");
var STILL = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
var C = { ink: "#f2f4f8", blue: "#7ea6ff", red: "#ff6473", orange: "#ff9d52", green: "#45d083", purple: "#ba96ff", yellow: "#ffd34d" };
var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; }, lerp = function (a, b, t) { return a + (b - a) * t; };
var sp = function (p, a, b) { return clamp((p - a) / (b - a), 0, 1); };
var io = function (t) { return (1 - Math.cos(Math.PI * t)) / 2; };

/* ---------- the pen's line: light is thin, hard is thick ---------- */
var widthOf = function (p) { return .18 + 3.02 * Math.pow(p, 1.15); };
function prep(p) {
  var n = p.length / 3, X = [], Y = [], H = [], g = function (i, k) { return p[clamp(i, 0, n - 1) * 3 + k]; };
  for (var i = 0; i < n; i++) {
    X.push(g(i, 0)); Y.push(g(i, 1)); H.push(widthOf(g(i, 2)));
    if (i === n - 1) break;
    var k = Math.min(9, Math.ceil(Math.hypot(g(i + 1, 0) - g(i, 0), g(i + 1, 1) - g(i, 1)) / 1.3));
    for (var j = 1; j < k; j++) {
      var t = j / k, t2 = t * t, t3 = t2 * t, c = [];
      for (var a = 0; a < 2; a++) { var p0 = g(i - 1, a), p1 = g(i, a), p2 = g(i + 1, a), p3 = g(i + 2, a); c.push(.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3)); }
      X.push(c[0]); Y.push(c[1]); H.push(lerp(widthOf(g(i, 2)), widthOf(g(i + 1, 2)), t));
    }
  }
  for (var r = 0; r < 3; r++) for (i = 1; i < H.length - 1; i++) H[i] = (H[i - 1] + 2 * H[i] + H[i + 1]) / 4;
  var L = H.length, e = Math.min(5, Math.floor(L / 3));
  for (i = 0; i < e; i++) { var f = .55 + .45 * (i + 1) / (e + 1); H[i] *= f; H[L - 1 - i] *= f; }
  return [X, Y, H];
}
function stroke(ctx, X, Y, H) {
  var n = X.length, P = new Path2D(), D = new Path2D(), l = [], r = [], ux = 0, uy = 0, i;
  var cap = function (i) { D.moveTo(X[i] + H[i], Y[i]); D.arc(X[i], Y[i], H[i], 0, 6.2832); };
  cap(0);
  if (n > 1) {
    for (i = 0; i < n; i++) {
      var a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = X[b] - X[a], dy = Y[b] - Y[a], d = Math.hypot(dx, dy);
      if (d > 1e-6) { dx /= d; dy /= d; if (i && dx * ux + dy * uy < .72) cap(i); ux = dx; uy = dy; }
      l.push([X[i] - uy * H[i], Y[i] + ux * H[i]]); r.push([X[i] + uy * H[i], Y[i] - ux * H[i]]);
    }
    P.moveTo(l[0][0], l[0][1]);
    for (i = 1; i < n; i++) P.lineTo(l[i][0], l[i][1]);
    for (i = n - 1; i >= 0; i--) P.lineTo(r[i][0], r[i][1]);
    P.closePath(); cap(n - 1);
  }
  ctx.fill(P); ctx.fill(D);
}
/* one phrase. at: x, y, s size, r turn. o: w and h to stretch to, color, grow, wash for the highlighter */
function put(ctx, name, at, o) {
  var k = INK[name], s = at.s || 1, w = k.w * s, h = k.h * s; o = o || {};
  ctx.save(); ctx.translate(at.x, at.y);
  if (at.r) { ctx.translate(w / 2, h / 2); ctx.rotate(at.r); ctx.translate(-w / 2, -h / 2); }
  ctx.scale(s, s);
  var kx = o.w ? o.w / k.w : 1, ky = o.h ? o.h / Math.max(1, k.h) : 1;
  k.s.forEach(function (q) {
    var b = prep(q.p), X = b[0].map(function (v) { return v * kx; }), Y = b[1].map(function (v) { return v * ky; }), col = C[o.color || q.c] || q.c;
    if (o.wash) { ctx.strokeStyle = col; ctx.globalAlpha = .4; ctx.lineWidth = o.wash; ctx.lineCap = ctx.lineJoin = "round"; ctx.beginPath(); X.forEach(function (x, i) { if (i) ctx.lineTo(x, Y[i]); else ctx.moveTo(x, Y[i]); }); ctx.stroke(); ctx.globalAlpha = 1; return; }
    ctx.fillStyle = col; stroke(ctx, X, Y, b[2].map(function (v) { return v * (o.grow || 1); }));
  });
  ctx.restore();
}

/* ---------- the ink lies where the words are ---------- */
var W = 940, H = 0, N = false, SW = 0, SH = 0, top0 = 0, len = 1;
function R(sel) { var e = note.querySelector(sel), x = 0, y = 0, k = e; while (k && k !== note) { x += k.offsetLeft; y += k.offsetTop; k = k.offsetParent; } return { x: x, y: y, w: e.offsetWidth, h: e.offsetHeight, r: x + e.offsetWidth, b: y + e.offsetHeight }; }
function write(c) {
  var top = R("[data-w=top]"), low = R("[data-w=low]"), amp = R("[data-w=amp]");
  put(c, "swipe", { x: amp.x + 6, y: amp.y + amp.h / 2 - 1 }, { w: amp.w - 13, h: 3, wash: amp.h * .84, color: "orange" });
  put(c, "mech", { x: top.x, y: top.y, s: N ? 1.3 : 1.22 }, { grow: .62 });
  put(c, "orders", N ? { x: top.x + 50, y: top.y + 224, s: 2.25 } : { x: 588, y: top.y + 6, s: 1.76 }, { grow: N ? .38 : .46 });
  if (!N) put(c, "energy", { x: 506, y: low.y - 6, s: 1.48 }, { grow: .56 });
  if (!N) put(c, "enzyme", { x: top.x + 62, y: low.y + 12, s: 1.06 }, { grow: .68 });
  if (!N) put(c, "factors", { x: top.x + 56, y: low.y + 44, s: 1.5 }, { grow: .56 });
}

function writeDom() {
  var d = +root.dataset.density || Math.min(2, window.devicePixelRatio || 1) * (N ? 1 : 1.15), c = canvas.getContext("2d");
  canvas.width = Math.round(W * d); canvas.height = Math.round(H * d); c.setTransform(d, 0, 0, d, 0, 0); write(c);
  /* the same picture at half the size, shown while the sheet is tipped and far */
  small.width = canvas.width >> 1; small.height = canvas.height >> 1; var m = small.getContext("2d"); m.imageSmoothingQuality = "high"; m.drawImage(canvas, 0, 0, small.width, small.height);
}

/* ---------- the graphics card draws the sheets, so every step is one cheap picture ---------- */
var gl = null, pr = null, U = {}, T = {}, made = "", VW = 0, VH = 0, DP = 1, screen2 = null;
var VS = "#version 300 es\nin vec2 c; uniform vec4 box, cam, rot; uniform vec2 mid, view; uniform float far; out vec2 uv, at;" +
  "void main() { uv = c; at = mix(box.xy, box.zw, c); vec2 p = at - mid; float X = p.x * rot.x - p.y * rot.y, y = p.x * rot.y + p.y * rot.x, Z = y * rot.w + cam.w * rot.z, Y = y * rot.z - cam.w * rot.w, w = (far - Z) / far;" +
  "gl_Position = vec4((cam.x * w + X * cam.z) * 2. / view.x - w, w - (cam.y * w + Y * cam.z) * 2. / view.y, 0., w); }";
var FS = "#version 300 es\nprecision highp float; in vec2 uv, at; uniform int mode; uniform sampler2D t; uniform vec4 r, fill, edge; uniform float a, bw; out vec4 o;" +
  "float g(float x) { return 1. / (1. + exp(-1.7 * x)); }" +
  "void main() {" +
  "if (mode == 0) { o = texture(t, uv) * a; return; }" +
  "if (mode == 2) { float s = (g((at.x - r.x) / 45.) - g((at.x - r.z) / 45.)) * (g((at.y - r.y) / 45.) - g((at.y - r.w) / 45.)); float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5; o = vec4(0., 0., 0., max(0., s * a + n / 255. * step(.002, s * a))); return; }" +
  "vec2 f = vec2(length(vec2(dFdx(at.x), dFdy(at.x))), length(vec2(dFdx(at.y), dFdy(at.y)))), d = max(r.xy - at, at - r.zw) / f, w = max(vec2(bw) / f, 1.6);" +
  "float i = clamp(.5 - max(d.x, d.y), 0., 1.), e = clamp(.5 - max(d.x - w.x, d.y - w.y), 0., 1.); o = (edge * (e - i) + fill * i) * a; }";
function start() {
  if (root.dataset.density || /nogl/.test(location.search)) return;
  screen2 = document.createElement("canvas"); screen2.className = "ly-gl"; stage.appendChild(screen2);
  var x = screen2.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true, depth: false, stencil: false });
  if (!x) { screen2.remove(); return; }
  try {
    pr = x.createProgram();
    [[x.VERTEX_SHADER, VS], [x.FRAGMENT_SHADER, FS]].forEach(function (q) { var s = x.createShader(q[0]); x.shaderSource(s, q[1]); x.compileShader(s); if (!x.getShaderParameter(s, x.COMPILE_STATUS)) throw new Error(x.getShaderInfoLog(s)); x.attachShader(pr, s); });
    x.linkProgram(pr); if (!x.getProgramParameter(pr, x.LINK_STATUS)) throw new Error("link");
  } catch (e) { console.warn("layers: " + e.message); screen2.remove(); return; }
  x.useProgram(pr); ["box", "cam", "rot", "mid", "view", "far", "mode", "r", "fill", "edge", "a", "bw"].forEach(function (n) { U[n] = x.getUniformLocation(pr, n); });
  x.bindBuffer(x.ARRAY_BUFFER, x.createBuffer()); x.bufferData(x.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), x.STATIC_DRAW);
  var l = x.getAttribLocation(pr, "c"); x.enableVertexAttribArray(l); x.vertexAttribPointer(l, 2, x.FLOAT, false, 0, 0);
  x.enable(x.BLEND); x.blendFunc(x.ONE, x.ONE_MINUS_SRC_ALPHA); x.clearColor(0, 0, 0, 0);
  gl = x; root.classList.add("ly-gl-on");
  screen2.addEventListener("webglcontextlost", function () { gl = null; screen2.remove(); root.classList.remove("ly-gl-on"); made = ""; H = 0; measure(); });
}
/* the page's own text, copied to a canvas where the browser laid it out */
function text(c, el, colorOf, bold) {
  var b = el.getBoundingClientRect(), walk = document.createTreeWalker(el, 4), n, g = document.createRange();
  while ((n = walk.nextNode())) {
    var up = n.parentNode, tint = colorOf(up); if (!tint) continue;
    var s = getComputedStyle(up), run = "", x = 0, y = 0; c.font = (bold && up.closest(".ly-id") ? 700 : s.fontWeight) + " " + s.fontSize + " " + s.fontFamily; c.fillStyle = tint; c.textBaseline = "alphabetic";
    var rise = c.measureText("x").fontBoundingBoxAscent, flush = function () { if (run) c.fillText(run, x - b.left, y - b.top + rise); run = ""; };
    for (var i = 0; i < n.nodeValue.length; i++) {
      g.setStart(n, i); g.setEnd(n, i + 1); var q = g.getClientRects()[0]; if (!q || !q.width) continue;
      if (run && Math.abs(q.top - y) > 2) flush();
      if (!run) { x = q.left; y = q.top; }
      run += n.nodeValue[i];
    }
    flush();
  }
}
function sheet(name, D, x0, y0, x1, y1, paint) {
  x0 = Math.floor(x0 * D) / D; y0 = Math.floor(y0 * D) / D; var c = document.createElement("canvas"), k = c.getContext("2d");
  c.width = Math.ceil((x1 - x0) * D); c.height = Math.ceil((y1 - y0) * D); k.setTransform(D, 0, 0, D, -x0 * D, -y0 * D); paint(k);
  if (T[name]) gl.deleteTexture(T[name].t);
  var t = gl.createTexture(), an = gl.getExtension("EXT_texture_filter_anisotropic"); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  T[name] = { t: t, box: [x0, y0, x0 + c.width / D, y0 + c.height / D] };
}
function build() {
  VW = Math.round(SW * DP); VH = Math.round(SH * DP);
  if (screen2.width !== VW || screen2.height !== VH) { screen2.width = VW; screen2.height = VH; screen2.style.width = VW / DP + "px"; screen2.style.height = VH / DP + "px"; }
  /* lying flat, one dot of the picture is one dot of the screen (two on a plain screen) */
  var D = Math.min(z0 * DP * (DP < 1.5 ? 2 : 1), Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE)) / (H + 12)), key = [N, H, D.toFixed(4)].join();
  if (key === made) return; made = key;
  var ln = R(".ly-line"), inLine = function (e) { return e.closest(".ly-line") && (e.closest(".ly-id") || e.querySelector(".ly-id")); };
  sheet("note", D, 0, 0, W, H, function (c) {
    text(c, note, function (e) { return e.closest(".ly-tag") || inLine(e) ? "" : e.closest(".ly-line") ? "#9fb0ca" : e.closest("b") ? "#ffffff" : "#dde5f1"; });
    c.fillStyle = "#7f90ab"; note.querySelectorAll(".li").forEach(function (e) { c.beginPath(); c.arc(e.offsetLeft - 15, e.offsetTop + (N ? 16 : 15), 3, 0, 7); c.fill(); });
  });
  var plate = [ln.x - 4, ln.y + 22, ln.r + 4, ln.y + 56]; T.plate = plate;
  [0, 1].forEach(function (lit) {
    sheet("line" + lit, D, ln.x - 4, ln.y - 4, ln.r + 4, ln.b + 8, function (c) {
      text(c, note, function (e) { return !inLine(e) ? "" : !lit ? "#9fb0ca" : e.closest(".ly-id") ? "#b8f6ff" : "#ffffff"; }, lit);
    });
    sheet("tag" + lit, D, 0, 0, tag.offsetWidth, tag.offsetHeight, function (c) {
      c.fillStyle = "#9ceaf4"; c.fillRect(-2, -2, tag.offsetWidth + 4, tag.offsetHeight + 4);
      if (lit) { var a = tag.getBoundingClientRect(), i = tag.querySelector(".ly-id").getBoundingClientRect(); c.fillStyle = "#0a1424"; c.fillRect(i.left - a.left - 1, i.top - a.top - 4, i.width + 2, i.height + 8); }
      text(c, tag, function (e) { return lit && e.closest(".ly-id") ? "#b8f6ff" : "#0a2030"; }, lit);
    });
  });
  sheet("md", D, 0, 0, mdtag.offsetWidth, mdtag.offsetHeight, function (c) { c.fillStyle = "#3a4c6d"; c.fillRect(-2, -2, 999, 999); text(c, mdtag, function () { return "#ffffff"; }); });
  sheet("ink", D, 0, 0, W, H, write);
}
function paint(k, gone, glow, z, x, y, o, edge) {
  var a = TURN * k * Math.PI / 180, t = TIP * k * Math.PI / 180, up = LIFT * k + 260 * gone;
  gl.viewport(0, 0, VW, VH); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform4f(U.rot, Math.cos(a), Math.sin(a), Math.cos(t), Math.sin(t)); gl.uniform2f(U.mid, W / 2, H / 2); gl.uniform2f(U.view, VW / DP, VH / DP); gl.uniform1f(U.far, FAR);
  var lift = function (l) { gl.uniform4f(U.cam, SW / 2 + x, SH / 2 + y, z, l); };
  var quad = function (mode, box, alpha) { gl.uniform1i(U.mode, mode); gl.uniform4f(U.box, box[0], box[1], box[2], box[3]); gl.uniform1f(U.a, alpha); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); };
  var rect = function (r, fill, line, bw, alpha) { gl.uniform4f(U.r, r[0], r[1], r[2], r[3]); gl.uniform4fv(U.fill, fill); gl.uniform4fv(U.edge, line); gl.uniform1f(U.bw, bw); quad(1, [r[0] - 9, r[1] - 9, r[2] + 9, r[3] + 9], alpha); }, all = [0, 0, W, H], cyan = [156 / 255, 234 / 255, 244 / 255, 1];
  var pic = function (n, dx, dy, alpha) { if (alpha <= 0) return; var q = T[n], b = q.box; gl.bindTexture(gl.TEXTURE_2D, q.t); quad(0, [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy], alpha); };
  lift(0);
  if (edge > 0) { gl.uniform4f(U.r, 0, 50, W, H + 50); quad(2, [-190, -140, W + 190, H + 240], .6 * edge); }
  rect(all, [20 / 255, 31 / 255, 52 / 255, 1], [58 / 255, 76 / 255, 109 / 255, 1], 2, 1);
  pic("note", 0, 0, 1); pic("line0", 0, 0, 1 - glow);
  /* when the two ids light, the box on the note grows, so the id in it can be read */
  var g = glow * k, s = grown(g), P = T.plate, by = P[N ? 1 : 3], up1 = function (q) { return [P[0] + (q[0] - P[0]) * s, by + (q[1] - by) * s, P[0] + (q[2] - P[0]) * s, by + (q[3] - by) * s]; };
  if (glow > 0) { rect(up1(P), [10 / 255 * k, 20 / 255 * k, 36 / 255 * k, k], cyan, lerp(2.2, N ? 5 : 6, k), glow); gl.bindTexture(gl.TEXTURE_2D, T.line1.t); quad(0, up1(T.line1.box), glow); } pic("md", -2, H + 1, o);
  if (gone < 1) {
    lift(up); if (o > 0) rect(all, [.051, .0804, .1, .1], cyan, 2.4, o * (1 - gone));
    pic("ink", 0, 0, 1 - gone); pic("tag0", 0, H - 1, o * (1 - gone)); pic("tag1", 0, H - 1, o * glow * (1 - gone));
  }
}

/* ---------- the line from the id on the note to the ink file's name ---------- */
var link = null, linkPath = null, grown = function (g) { return 1 + .42 * g; };
function startLink() {
  var ns = "http://www.w3.org/2000/svg"; link = document.createElementNS(ns, "svg"); link.setAttribute("class", "ly-link"); link.setAttribute("aria-hidden", "true");
  linkPath = document.createElementNS(ns, "path"); link.appendChild(linkPath); stage.appendChild(link);
}
/* where a point of a sheet is on the screen */
function spot(px, py, l, k, z, x, y) {
  var a = TURN * k * Math.PI / 180, t = TIP * k * Math.PI / 180, dx = px - W / 2, dy = py - H / 2, X = dx * Math.cos(a) - dy * Math.sin(a), q = dx * Math.sin(a) + dy * Math.cos(a);
  var w = (FAR - q * Math.sin(t) - l * Math.cos(t)) / FAR; return [SW / 2 + x + X * z / w, SH / 2 + y + (q * Math.cos(t) - l * Math.sin(t)) * z / w];
}
/* one stroke of a pen: it leaves the box to the left, swings round outside the sheets and runs into the name. on: how much of it is drawn */
function drawLink(on, glow, k, gone, z, x, y) {
  if (!linkPath) return; if (on <= 0 || gone >= 1) { linkPath.setAttribute("d", ""); return; }
  var ln = R(".ly-line"), s = gl ? grown(glow * k) : 1, mid = N ? ln.y + 22 + 17 * s : ln.y + 56 - 17 * s, up = LIFT * k, th = tag.offsetHeight;
  var A = spot(ln.x - 4, mid, 0, k, z, x, y), A2 = spot(ln.x + 200, mid, 0, k, z, x, y), B = spot(0, H + th / 2, up, k, z, x, y), B2 = spot(200, H + th / 2, up, k, z, x, y);
  var unit = function (p, q) { var l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1; return [(p[0] - q[0]) / l, (p[1] - q[1]) / l]; }, u = unit(A, A2), v = unit(B, B2), d = Math.hypot(B[0] - A[0], B[1] - A[1]) * .62, C, D, i, m, low, half = N ? 2.6 : 3.8;
  var bez = function (t, j) { var r = 1 - t; return r * r * r * A[j] + 3 * r * r * t * C[j] + 3 * r * t * t * D[j] + t * t * t * B[j]; };
  /* it never leaves the stage */
  for (m = 0; m < 12; m++) { C = [A[0] + u[0] * d, A[1] + u[1] * d]; D = [B[0] + v[0] * d, B[1] + v[1] * d]; low = 1e9; for (i = 0; i <= 20; i++) low = Math.min(low, bez(i / 20, 0)); if (low >= half + 3) break; d *= .86; }
  var n = 44, X = [], Y = [], w = [];
  for (i = 0; i <= n; i++) { var t = i / n * on; X.push(bez(t, 0) + Math.sin(t * 9 + .6) * .8); Y.push(bez(t, 1) + Math.sin(t * 7 + 2) * .8); w.push(half * (.8 + .32 * Math.sin(t * Math.PI * 1.15 + .35) + .06 * Math.sin(t * 23))); }
  var L = [], Q = []; for (i = 0; i <= n; i++) { var a = Math.max(0, i - 1), b = Math.min(n, i + 1), ex = X[b] - X[a], ey = Y[b] - Y[a], e = Math.hypot(ex, ey) || 1; L.push((X[i] - ey / e * w[i]).toFixed(1) + " " + (Y[i] + ex / e * w[i]).toFixed(1)); Q.unshift((X[i] + ey / e * w[i]).toFixed(1) + " " + (Y[i] - ex / e * w[i]).toFixed(1)); }
  var r1 = w[n].toFixed(1), r0 = w[0].toFixed(1); linkPath.setAttribute("d", "M" + L.join("L") + "A" + r1 + " " + r1 + " 0 0 0 " + Q[0] + "L" + Q.join("L") + "A" + r0 + " " + r0 + " 0 0 0 " + L[0] + "Z"); linkPath.setAttribute("opacity", 1 - gone);
}

/* ---------- where the two sheets are ---------- */
var LIFT = 350, FAR = 2300, TIP = 50, TURN = -22, z0 = 1, x0 = 0, y0 = 0, z1 = 1, x1 = 0, y1 = 0;
/* the space both tipped sheets and their name tags take, so they always fit */
function fit() {
  TIP = N ? 47 : 50; TURN = N ? -14 : -22; LIFT = N ? 408 : 365;
  var a = TURN * Math.PI / 180, t = TIP * Math.PI / 180, box = [1e9, 1e9, -1e9, -1e9], g = tag.offsetHeight + 4;
  [[0, 0, 0], [W, 0, 0], [0, H + g, 0], [W, H, 0], [0, 0, LIFT], [W, 0, LIFT], [0, H + g, LIFT], [W, H + g, LIFT]].forEach(function (q) {
    var x = q[0] - W / 2, y = q[1] - H / 2, X = x * Math.cos(a) - y * Math.sin(a), Y = x * Math.sin(a) + y * Math.cos(a), f;
    var Z = Y * Math.sin(t) + q[2] * Math.cos(t); Y = Y * Math.cos(t) - q[2] * Math.sin(t); f = FAR / (FAR - Z); X *= f; Y *= f;
    box = [Math.min(box[0], X), Math.min(box[1], Y), Math.max(box[2], X), Math.max(box[3], Y)];
  });
  z1 = Math.min(SW * (N ? .98 : .97) / (box[2] - box[0]), SH * .95 / (box[3] - box[1])); x1 = -(box[0] + box[2]) / 2 * z1; y1 = -(box[1] + box[3]) / 2 * z1;
  /* flat, the whole note stands in the window. On a low window it stops shrinking while its text is still easy to read */
  z0 = Math.min(1, SW / (W + (N ? 32 : 60))); if (!N) z0 = Math.min(z0, Math.max(.72, (SH - 56) / H)); y0 = -SH / 2 + H * z0 / 2 + (N ? 10 : 28); x0 = 0;
  /* flat, the sheet starts on a whole dot of the screen, so its letters are sharp */
  var snap = function (v, side, size) { return (Math.round((side / 2 + v) * DP - size * z0 * DP / 2) + size * z0 * DP / 2) / DP - side / 2; }; x0 = snap(x0, SW, W); y0 = snap(y0, SH, H);
}
function show(p) {
  var k = io(sp(p, .02, .35)) * (1 - io(sp(p, .75, .98))), gone = io(sp(p, .62, .77)), beat = p > .325 ? 1 : 0, glow = io(sp(p, .335, .39)), drawn = io(sp(p, .41, .5));
  var z = Math.exp(lerp(Math.log(z0), Math.log(z1), k)), x = lerp(x0, x1, k), y = lerp(y0, y1, k), o = sp(k, .4, .9), edge = sp(k, 0, .5);
  says.forEach(function (e, i) { e.classList.toggle("off", i !== beat); });
  root.classList.toggle("ly-lit", glow > .3); drawLink(drawn, glow, k, gone, z, x, y);
  if (gl) { paint(k, gone, glow, z, x, y, o, edge); return; }
  scene.style.transform = "translate(-50%,-50%) translate(" + x.toFixed(2) + "px," + y.toFixed(2) + "px) scale(" + z.toFixed(5) + ") perspective(" + FAR + "px) rotateX(" + (TIP * k).toFixed(3) + "deg) rotateZ(" + (TURN * k).toFixed(3) + "deg)";
  ink.style.transform = "translateZ(" + (LIFT * k + 260 * gone).toFixed(2) + "px)"; ink.style.opacity = 1 - gone; ink.style.visibility = gone === 1 ? "hidden" : "";
  ink.style.setProperty("--glass", o); tag.style.opacity = o; mdtag.style.opacity = o; note.style.setProperty("--edge", edge);
  root.style.setProperty("--on", glow); root.classList.toggle("ly-tip", k > .4);
}

/* ---------- following the scroll ---------- */
var cur = -1, near = 0, busy = 0, last = 0, ready = false, lastY = 0;
/* SOFT: seconds the picture takes to catch up. FAST: the most of the whole move it may do in a second, so a hard flick stays slow */
var SOFT = .13, FAST = .42;
/* the page stops here: tipped, the same id lit on both sheets. The rest of the move is only for the loop */
var END = .6;
/* the last part of the scroll holds the finished picture, so the id paragraph can be read: 200 of 2960 px, 143 of 2123 on a phone */
var HOLD = .0675;
var want = function () { return STILL ? END : END * clamp((window.scrollY - top0) / (len * (1 - HOLD)), 0, 1); };
function frame(now) {
  busy = 0; var w = want(), dt = last ? Math.min(.05, (now - last) / 1000) : 1 / 60, away = window.scrollY < top0 - window.innerHeight || window.scrollY > top0 + len + window.innerHeight; last = now;
  /* a link or a jump lands on the right picture at once. Only real scrolling is followed */
  var jump = Math.abs(window.scrollY - lastY) > window.innerHeight * 1.5; lastY = window.scrollY;
  if (cur < 0 || STILL || away || jump) cur = near = w;
  else {
    var e = 1 - Math.exp(-dt / SOFT); near += (w - near) * e; cur += clamp((near - cur) * e, -FAST * dt, FAST * dt);
    if (Math.abs(w - cur) * len < .3 * END && Math.abs(w - near) * len < .3 * END) cur = near = w;
  }
  show(cur); if (cur !== w) kick(); else last = 0;
}
function kick() { if (ready && !busy) busy = requestAnimationFrame(frame); }
function measure() {
  var n = window.innerWidth < 760; SW = stage.clientWidth; SH = stage.clientHeight; DP = Math.min(2, window.devicePixelRatio || 1);
  var again = n !== N || !H; if (again) cur = -1; N = n; W = N ? 600 : 940; root.classList.toggle("ly-narrow", N); scene.style.width = W + "px";
  var h = note.offsetHeight; again = again || h !== H; H = h; scene.style.height = H + "px"; fit();
  if (gl) build(); else if (again) writeDom();
  top0 = track.getBoundingClientRect().top + window.scrollY - parseFloat(getComputedStyle($(".ly-pin")).top || 0); len = Math.max(1, track.offsetHeight - $(".ly-pin").offsetHeight);
  if (ready && cur < 0) { lastY = window.scrollY; cur = near = want(); show(cur); }
  kick();
}
(document.fonts ? document.fonts.ready : Promise.resolve()).then(function () {
  ready = true; root.classList.add("ly-on", "ly-first"); start(); startLink(); measure();
  requestAnimationFrame(function () { requestAnimationFrame(function () { root.classList.remove("ly-first"); }); });
  window.addEventListener("resize", measure); window.addEventListener("load", measure);
  if (window.ResizeObserver) { var last = 0; new ResizeObserver(function () { var h = document.body.offsetHeight; if (Math.abs(h - last) > 1) { last = h; measure(); } }).observe(document.body); }
  window.addEventListener("scroll", kick, { passive: true }); window.addEventListener("hashchange", kick); window.addEventListener("pageshow", kick);
});
window.LAYERS = { show: function (p) { cur = near = p; show(p); }, get gl() { return gl; }, get cur() { return cur; }, want: want };
})();
