/* Ink Bot — the twelve games.
   One small engine (canvas, loop, input, light and particles) and twelve games on top of it.
   Look: ink-night background, paper-white light, one red seal colour; glow, additive light,
   particles, screen shake and soft vignettes. Controls: keyboard, mouse, trackpad swipes. */
(function () {
  "use strict";
  const page = document.getElementById("page-game");
  if (!page) return;

  /* ============================================================ palette and helpers */
  const C = { bg0: "#0d0d11", bg1: "#1a1922", ink: "#1D1C22", paper: "#F4F1EA", mid: "#8E8C94", dim: "#4a4954", seal: "#E0453A", sealHi: "#FF7A66", cool: "#9CC8FF" };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const irnd = (a, b) => Math.floor(rnd(a, b + 1));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const store = {
    get(k, d) { try { const v = localStorage.getItem("inkgame." + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("inkgame." + k, JSON.stringify(v)); } catch (e) {} },
  };
  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

  /* ============================================================ view */
  const view = document.createElement("div");
  view.className = "gview"; view.hidden = true;
  view.innerHTML =
    '<div class="gbar"><button class="gback" title="Back to games (Esc)">‹ Games</button><b class="gtitle"></b>' +
    '<span class="gscore"><i>SCORE</i><em class="gs">0</em></span><span class="gscore"><i>BEST</i><em class="gb">0</em></span></div>' +
    '<div class="gwrap"><canvas class="gcanvas"></canvas></div><div class="ghint"></div>';
  page.appendChild(view);
  const cv = view.querySelector("canvas"), c = cv.getContext("2d");
  const $s = view.querySelector(".gs"), $b = view.querySelector(".gb"), $t = view.querySelector(".gtitle"), $h = view.querySelector(".ghint");
  const css = document.createElement("style");
  css.textContent = `
  .gview{position:absolute;inset:0;display:flex;flex-direction:column;background:${C.bg0};z-index:5}
  .gview[hidden]{display:none}
  .gbar{display:flex;align-items:center;gap:8px;padding:10px 12px 8px;color:${C.paper};font-family:Montserrat,-apple-system,sans-serif}
  .gback{border:0;background:rgba(255,255,255,.08);color:${C.paper};border-radius:999px;padding:5px 12px;font-weight:700;font-size:12px}
  .gback:hover{background:rgba(255,255,255,.16)}
  .gtitle{flex:1;font-size:14px;font-weight:800;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .gscore{display:flex;flex-direction:column;align-items:center;min-width:44px;line-height:1.05}
  .gscore i{font-style:normal;font-size:8px;letter-spacing:.14em;color:${C.mid}}
  .gscore em{font-style:normal;font-weight:800;font-size:15px;font-variant-numeric:tabular-nums}
  .gwrap{flex:1;min-height:0;position:relative}
  .gcanvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:pointer}
  .ghint{padding:6px 12px 10px;font:11px/1.35 -apple-system,sans-serif;color:${C.mid};text-align:center;min-height:28px}`;
  document.head.appendChild(css);

  /* ============================================================ engine */
  const E = { w: 300, h: 500, t: 0, shakeAmt: 0, flashA: 0, flashC: "#fff", parts: [], rings: [], state: "ready", score: 0, game: null, id: "" };
  let dpr = 1, grain = null, raf = 0, last = 0;

  function size() {
    const r = cv.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.max(10, Math.round(r.width * dpr)); cv.height = Math.max(10, Math.round(r.height * dpr));
    E.w = r.width; E.h = r.height;
    if (!grain) {
      grain = document.createElement("canvas"); grain.width = grain.height = 128;
      const g = grain.getContext("2d"), id = g.createImageData(128, 128);
      for (let i = 0; i < id.data.length; i += 4) { const v = Math.random() * 255; id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 14; }
      g.putImageData(id, 0, 0);
    }
  }
  E.setScore = (v) => {
    E.score = v; $s.textContent = v;
    const best = store.get(E.id + ".best", 0);
    if (v > best && E.bestHigh) { store.set(E.id + ".best", v); $b.textContent = v; }
  };
  E.shake = (a) => (E.shakeAmt = Math.max(E.shakeAmt, a));
  E.flash = (a, col) => { E.flashA = Math.max(E.flashA, a); E.flashC = col || "#fff"; };
  E.burst = (x, y, n, col, sp, size, life) => {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, Math.PI * 2), s = rnd(.2, 1) * (sp || 160);
      E.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: life || rnd(.4, .9), t: 0, col: col || C.paper, r: rnd(1, size || 3) });
    }
  };
  E.ring = (x, y, col, max) => E.rings.push({ x, y, t: 0, col: col || C.paper, max: max || 60 });
  // a pool of light (additive)
  E.light = (x, y, r, col, a) => {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col.replace("A", a)); g.addColorStop(1, col.replace("A", 0));
    c.save(); c.globalCompositeOperation = "lighter"; c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2); c.restore();
  };
  E.bg = (top, bottom) => {
    const g = c.createLinearGradient(0, 0, 0, E.h);
    g.addColorStop(0, top || C.bg1); g.addColorStop(1, bottom || C.bg0);
    c.fillStyle = g; c.fillRect(0, 0, E.w, E.h);
  };
  E.text = (s, x, y, size, col, align, weight) => {
    c.font = `${weight || 800} ${size}px Montserrat, -apple-system, sans-serif`;
    c.textAlign = align || "center"; c.textBaseline = "middle"; c.fillStyle = col || C.paper; c.fillText(s, x, y);
  };
  E.over = (msg) => {
    if (E.state === "over") return;
    E.state = "over"; E.overMsg = msg || "Game over"; E.overT = 0;
    if (window.InkFace) InkFace.show(E.score > 0 && E.score >= store.get(E.id + ".best", 0) ? "excited" : "sad", 2200);
  };
  E.win = (msg) => { E.state = "over"; E.overMsg = msg || "You win!"; E.overT = 0; E.won = true; E.flash(.5); if (window.InkFace) InkFace.show("proud", 2400); };

  function frame(ts) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(.05, (ts - last) / 1000 || 0); last = ts; E.t += dt;
    const g = E.game; if (!g) return;
    if (E.state === "play" && g.update) g.update(dt);
    if (E.state === "over") E.overT += dt;
    // particles
    E.parts = E.parts.filter((p) => (p.t += dt) < p.life);
    E.parts.forEach((p) => { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= .96; p.vy = p.vy * .96 + 60 * dt; });
    E.rings = E.rings.filter((r) => (r.t += dt) < .6);
    E.shakeAmt *= Math.pow(.004, dt); E.flashA *= Math.pow(.02, dt);
    // draw
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.save();
    if (E.shakeAmt > .3) c.translate(rnd(-1, 1) * E.shakeAmt, rnd(-1, 1) * E.shakeAmt);
    g.draw(c, dt);
    // effects on top
    c.save(); c.globalCompositeOperation = "lighter";
    E.parts.forEach((p) => {
      const k = 1 - p.t / p.life; c.globalAlpha = k; c.fillStyle = p.col; c.shadowColor = p.col; c.shadowBlur = 8;
      c.beginPath(); c.arc(p.x, p.y, p.r * (.4 + k * .6), 0, 7); c.fill();
    });
    E.rings.forEach((r) => {
      const k = r.t / .6; c.globalAlpha = 1 - k; c.strokeStyle = r.col; c.lineWidth = 3 * (1 - k) + .5; c.shadowColor = r.col; c.shadowBlur = 12;
      c.beginPath(); c.arc(r.x, r.y, r.max * ease(k), 0, 7); c.stroke();
    });
    c.restore();
    c.restore();
    // grain + vignette
    c.save(); c.globalAlpha = .9; c.fillStyle = c.createPattern(grain, "repeat"); c.fillRect(0, 0, E.w, E.h); c.restore();
    const v = c.createRadialGradient(E.w / 2, E.h / 2, Math.min(E.w, E.h) * .35, E.w / 2, E.h / 2, Math.max(E.w, E.h) * .75);
    v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,.55)"); c.fillStyle = v; c.fillRect(0, 0, E.w, E.h);
    if (E.flashA > .01) { c.globalAlpha = E.flashA; c.fillStyle = E.flashC; c.fillRect(0, 0, E.w, E.h); c.globalAlpha = 1; }
    // ready / over cards
    if (E.state !== "play") card();
  }
  function card() {
    const k = E.state === "over" ? ease(clamp(E.overT * 2.5, 0, 1)) : 1;
    c.fillStyle = `rgba(8,8,12,${.62 * k})`; c.fillRect(0, 0, E.w, E.h);
    const cy = E.h / 2 + (1 - k) * 30;
    c.save(); c.globalAlpha = k;
    c.shadowColor = "rgba(255,255,255,.6)"; c.shadowBlur = 18;
    if (E.state === "ready") {
      E.text(E.title, E.w / 2, cy - 40, 26, C.paper);
      c.shadowBlur = 0;
      E.text(E.sub || "", E.w / 2, cy, 12, C.mid, "center", 600);
      E.text("Click or press Space to start", E.w / 2, cy + 40 + Math.sin(E.t * 4) * 2, 13, C.paper, "center", 700);
    } else {
      E.text(E.overMsg, E.w / 2, cy - 46, 26, E.won ? C.paper : C.sealHi);
      c.shadowBlur = 0;
      E.text(E.scoreLabel ? E.scoreLabel() : "Score " + E.score, E.w / 2, cy - 6, 16, C.paper, "center", 700);
      E.text("Best " + store.get(E.id + ".best", 0), E.w / 2, cy + 18, 12, C.mid, "center", 600);
      if (E.overT > .5) E.text("Click or press Space to play again", E.w / 2, cy + 56 + Math.sin(E.t * 4) * 2, 13, C.paper, "center", 700);
    }
    c.restore();
  }
  function begin() {
    E.parts = []; E.rings = []; E.won = false; E.state = "play"; E.bestHigh = true; E.scoreLabel = null;
    E.setScore(0);
    E.game.start();
  }

  /* ============================================================ input */
  let ptr = null;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  cv.addEventListener("contextmenu", (e) => e.preventDefault());
  cv.addEventListener("pointerdown", (e) => {
    const p = pos(e); cv.setPointerCapture(e.pointerId);
    if (E.state !== "play") { if (E.state === "ready" || E.overT > .5) begin(); return; }
    ptr = { x0: p.x, y0: p.y, t0: performance.now(), btn: e.button, moved: false };
    E.game.down && E.game.down(p.x, p.y, e.button);
  });
  cv.addEventListener("pointermove", (e) => {
    const p = pos(e);
    if (ptr && Math.hypot(p.x - ptr.x0, p.y - ptr.y0) > 8) ptr.moved = true;
    if (E.state === "play" && E.game.move) E.game.move(p.x, p.y, !!ptr);
  });
  cv.addEventListener("pointerup", (e) => {
    const p = pos(e); if (!ptr) return;
    const dx = p.x - ptr.x0, dy = p.y - ptr.y0, dist = Math.hypot(dx, dy);
    if (E.state === "play") {
      if (dist > 24 && E.game.swipe) E.game.swipe(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up"));
      else if (E.game.up) E.game.up(p.x, p.y, ptr.btn, performance.now() - ptr.t0, ptr.moved);
    }
    ptr = null;
  });
  // trackpad two-finger swipes act as swipes too
  let wheelAcc = { x: 0, y: 0, t: 0 };
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (E.state !== "play" || !E.game.swipe) return;
    const now = performance.now();
    if (now - wheelAcc.t > 260) wheelAcc = { x: 0, y: 0, t: now, fired: false };
    wheelAcc.x += e.deltaX; wheelAcc.y += e.deltaY; wheelAcc.t = now;
    if (!wheelAcc.fired && Math.hypot(wheelAcc.x, wheelAcc.y) > 60) {
      wheelAcc.fired = true;
      E.game.swipe(Math.abs(wheelAcc.x) > Math.abs(wheelAcc.y) ? (wheelAcc.x > 0 ? "right" : "left") : (wheelAcc.y > 0 ? "down" : "up"));
    }
  }, { passive: false });
  const KEYMAP = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", a: "left", d: "right", w: "up", s: "down", A: "left", D: "right", W: "up", S: "down" };
  window.addEventListener("keydown", (e) => {
    if (view.hidden || e.metaKey || e.ctrlKey) return;
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    if (e.key === "Escape") { close(); return; }
    if (e.key === " " && E.state !== "play") { e.preventDefault(); if (E.state === "ready" || E.overT > .5) begin(); return; }
    if (E.state === "play" && E.game.key) { if (E.game.key(KEYMAP[e.key] || e.key, true, e) !== false) e.preventDefault(); }
  });
  window.addEventListener("keyup", (e) => { if (!view.hidden && E.state === "play" && E.game.key) E.game.key(KEYMAP[e.key] || e.key, false, e); });

  /* ============================================================ open / close */
  function open(id, title, sub) {
    const make = GAMES[id]; if (!make) return;
    view.hidden = false; size();
    E.id = id; E.title = title; E.sub = sub; E.game = make(E); E.state = "ready";
    $t.textContent = title; $s.textContent = "0"; $b.textContent = store.get(id + ".best", 0);
    $h.textContent = E.game.hint || "";
    if (E.game.init) E.game.init();
    cancelAnimationFrame(raf); last = performance.now(); raf = requestAnimationFrame(frame);
    if (window.InkFace) InkFace.show("excited", 1500);
  }
  function close() { view.hidden = true; cancelAnimationFrame(raf); E.game = null; }
  view.querySelector(".gback").addEventListener("click", close);
  new ResizeObserver(() => { if (!view.hidden) { size(); if (E.game && E.game.resize) E.game.resize(); } }).observe(cv);

  /* ============================================================ the games */
  const GAMES = {};

  /* ------------------------------------------------ 1. Ink Snake */
  GAMES.snake = (E) => {
    let cols, rows, cell, ox, oy, snake, dir, queue, food, stepT, step, grow, eaten;
    const layout = () => { cell = Math.floor(Math.min(E.w / 15, (E.h - 10) / 24)); cols = Math.floor(E.w / cell); rows = Math.floor((E.h - 10) / cell); ox = (E.w - cols * cell) / 2; oy = (E.h - rows * cell) / 2; };
    const place = () => { let p; do { p = { x: irnd(0, cols - 1), y: irnd(0, rows - 1) }; } while (snake.some((s) => s.x === p.x && s.y === p.y)); food = Object.assign(p, { born: E.t }); };
    const cx = (x) => ox + (x + .5) * cell, cy = (y) => oy + (y + .5) * cell;
    return {
      hint: "Arrow keys / WASD or swipe. Eat the light, don't bite yourself.",
      init() { layout(); snake = [{ x: 5, y: 8 }, { x: 4, y: 8 }, { x: 3, y: 8 }]; food = { x: 10, y: 8, born: 0 }; },
      resize: layout,
      start() {
        layout(); const my = Math.floor(rows / 2);
        snake = [{ x: 5, y: my }, { x: 4, y: my }, { x: 3, y: my }]; snake.forEach((s) => { s.px = s.x; s.py = s.y; });
        dir = { x: 1, y: 0 }; queue = []; step = .13; stepT = 0; grow = 0; eaten = 0; place();
      },
      key(k, down) { if (!down) return; const d = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[k]; if (!d) return false; this.turn(d); },
      swipe(k) { this.turn({ left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[k]); },
      turn(d) { const lastd = queue.length ? queue[queue.length - 1] : dir; if (d[0] === -lastd.x && d[1] === -lastd.y) return; if (queue.length < 3) queue.push({ x: d[0], y: d[1] }); },
      update(dt) {
        stepT += dt;
        while (stepT >= step) {
          stepT -= step;
          if (queue.length) dir = queue.shift();
          snake.forEach((s) => { s.px = s.x; s.py = s.y; });
          const h = snake[0], n = { x: h.x + dir.x, y: h.y + dir.y };
          if (n.x < 0 || n.y < 0 || n.x >= cols || n.y >= rows || snake.some((s, i) => i < snake.length - (grow ? 0 : 1) && s.x === n.x && s.y === n.y)) {
            E.burst(cx(h.x), cy(h.y), 60, C.sealHi, 260, 4); E.shake(12); E.flash(.35, C.seal); E.over("Bitten!"); return;
          }
          n.px = h.x; n.py = h.y;
          snake.unshift(n);
          if (grow) grow--; else snake.pop();
          if (n.x === food.x && n.y === food.y) {
            grow += 2; eaten++; E.setScore(E.score + 10 + Math.floor(eaten / 5) * 5);
            E.burst(cx(n.x), cy(n.y), 26, C.paper, 180, 3); E.ring(cx(n.x), cy(n.y), C.paper, cell * 3); E.shake(3);
            step = Math.max(.06, step * .975); place();
          }
        }
      },
      draw(c) {
        E.bg("#16151d", "#0b0b0f");
        const k = E.state === "play" ? clamp(stepT / step, 0, 1) : 1;
        // faint grid lit by the food
        const fx = cx(food.x), fy = cy(food.y);
        c.fillStyle = "rgba(255,255,255,.05)";
        for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) c.fillRect(cx(x) - 1, cy(y) - 1, 2, 2);
        E.light(fx, fy, cell * 6, "rgba(255,240,220,A)", .22 + .06 * Math.sin(E.t * 5));
        // food: a breathing orb
        const pulse = 1 + .15 * Math.sin(E.t * 6), born = clamp((E.t - food.born) * 4, 0, 1);
        c.save(); c.shadowColor = "#fff"; c.shadowBlur = 24; c.fillStyle = C.paper;
        c.beginPath(); c.arc(fx, fy, cell * .32 * pulse * ease(born), 0, 7); c.fill(); c.restore();
        E.light(fx, fy, cell * 1.6, "rgba(255,255,255,A)", .45);
        // snake: smooth body
        const pts = snake.map((s, i) => ({ x: cx(lerp(s.px ?? s.x, s.x, k)), y: cy(lerp(s.py ?? s.y, s.y, k)) }));
        c.save(); c.lineCap = c.lineJoin = "round";
        c.shadowColor = "rgba(255,255,255,.7)"; c.shadowBlur = 16;
        for (let i = pts.length - 1; i > 0; i--) {
          const t = i / pts.length;
          c.strokeStyle = `rgba(244,241,234,${1 - t * .55})`; c.lineWidth = cell * (.78 - t * .3);
          c.beginPath(); c.moveTo(pts[i].x, pts[i].y); c.lineTo(pts[i - 1].x, pts[i - 1].y); c.stroke();
        }
        c.restore();
        const h = pts[0];
        c.fillStyle = C.paper; c.beginPath(); c.arc(h.x, h.y, cell * .45, 0, 7); c.fill();
        c.fillStyle = C.ink;
        const ex = dir ? dir.x : 1, ey = dir ? dir.y : 0;
        [[-1], [1]].forEach(([s]) => { c.beginPath(); c.arc(h.x + ex * cell * .14 - ey * s * cell * .18, h.y + ey * cell * .14 + ex * s * cell * .18, cell * .08, 0, 7); c.fill(); });
        E.light(h.x, h.y, cell * 3, "rgba(255,255,255,A)", .12);
      },
    };
  };

  /* ------------------------------------------------ 2. Block Rain */
  GAMES.blocks = (E) => {
    const SH = { I: [[0, 1], [1, 1], [2, 1], [3, 1]], O: [[1, 0], [2, 0], [1, 1], [2, 1]], T: [[1, 0], [0, 1], [1, 1], [2, 1]], S: [[1, 0], [2, 0], [0, 1], [1, 1]], Z: [[0, 0], [1, 0], [1, 1], [2, 1]], J: [[0, 0], [0, 1], [1, 1], [2, 1]], L: [[2, 0], [0, 1], [1, 1], [2, 1]] };
    const COL = { I: "#F4F1EA", O: "#D9D6CF", T: "#B9B6C2", S: "#9C99A6", Z: C.seal, J: "#C8C4BC", L: "#ABA8B4" };
    let W = 10, H = 20, cell, ox, oy, grid, cur, nextT, fall, fallT, lines, level, clearing, bag, held = {};
    const layout = () => { cell = Math.floor(Math.min((E.w - 90) / W, (E.h - 16) / H)); ox = Math.floor((E.w - 80 - W * cell) / 2) + 6; oy = Math.floor((E.h - H * cell) / 2); };
    const take = () => { if (!bag || !bag.length) bag = Object.keys(SH).sort(() => Math.random() - .5); return bag.pop(); };
    const cells = (p) => p.cells.map(([x, y]) => [x + p.x, y + p.y]);
    const fits = (p) => cells(p).every(([x, y]) => x >= 0 && x < W && y < H && (y < 0 || !grid[y][x]));
    const spawn = () => { const t = nextT || take(); nextT = take(); cur = { t, cells: SH[t].map((a) => a.slice()), x: 3, y: -1, ry: -1 }; if (!fits(cur)) { E.shake(10); E.flash(.3, C.seal); E.over("Topped out"); } };
    const rotate = () => {
      if (cur.t === "O") return;
      const old = cur.cells; const cxm = cur.t === "I" ? 1.5 : 1, cym = cur.t === "I" ? 1.5 : 1;
      cur.cells = old.map(([x, y]) => [Math.round(cxm - (y - cym)), Math.round(cym + (x - cxm))]);
      for (const k of [0, -1, 1, -2, 2]) { cur.x += k; if (fits(cur)) return; cur.x -= k; }
      cur.cells = old;
    };
    const lock = () => {
      cells(cur).forEach(([x, y]) => { if (y >= 0) grid[y][x] = cur.t; });
      cells(cur).forEach(([x, y]) => E.burst(ox + (x + .5) * cell, oy + (y + .5) * cell, 2, "#fff", 60, 2, .3));
      const full = []; for (let y = 0; y < H; y++) if (grid[y].every(Boolean)) full.push(y);
      if (full.length) {
        clearing = { rows: full, t: 0 };
        full.forEach((y) => { for (let x = 0; x < W; x++) E.burst(ox + (x + .5) * cell, oy + (y + .5) * cell, 4, COL[grid[y][x]] === C.seal ? C.sealHi : "#fff", 220, 3); });
        E.shake(4 + full.length * 3); E.flash(.12 * full.length);
        lines += full.length; E.setScore(E.score + [0, 100, 300, 500, 800][full.length] * level);
        level = 1 + Math.floor(lines / 10); fall = Math.max(.07, .7 * Math.pow(.85, level - 1));
      } else { E.shake(1.5); spawn(); }
    };
    const hardDrop = () => { let n = 0; while (true) { cur.y++; if (!fits(cur)) { cur.y--; break; } n++; } E.setScore(E.score + n * 2); E.shake(5); lock(); };
    const move = (dx) => { cur.x += dx; if (!fits(cur)) cur.x -= dx; };
    const soft = () => { cur.y++; if (!fits(cur)) { cur.y--; lock(); } else E.setScore(E.score + 1); fallT = 0; };
    function block(c, x, y, s, col, a) {
      c.save(); c.globalAlpha = a == null ? 1 : a;
      c.shadowColor = col === C.seal ? C.seal : "rgba(255,255,255,.55)"; c.shadowBlur = 10;
      c.fillStyle = col; rr(c, x + 1, y + 1, s - 2, s - 2, 3); c.fill();
      c.shadowBlur = 0; c.fillStyle = "rgba(255,255,255,.35)"; c.fillRect(x + 3, y + 3, s - 6, 2);
      c.fillStyle = "rgba(0,0,0,.18)"; c.fillRect(x + 3, y + s - 5, s - 6, 2);
      c.restore();
    }
    return {
      hint: "← → move · ↑ rotate · ↓ soft drop · Space hard drop. Click: left/right side move, middle rotates; swipe down drops.",
      init() { layout(); grid = Array.from({ length: H }, () => Array(W).fill(null)); },
      resize: layout,
      start() { layout(); grid = Array.from({ length: H }, () => Array(W).fill(null)); lines = 0; level = 1; fall = .7; fallT = 0; nextT = null; bag = null; clearing = null; spawn(); },
      key(k, down) {
        if (!down || clearing || !cur) return k === " " ? undefined : undefined;
        if (k === "left") move(-1); else if (k === "right") move(1); else if (k === "up" || k === "x" || k === "X") rotate();
        else if (k === "down") soft(); else if (k === " ") hardDrop(); else return false;
      },
      swipe(d) { if (clearing || !cur) return; if (d === "down") hardDrop(); else if (d === "up") rotate(); else move(d === "left" ? -1 : 1); },
      up(x, y) { if (clearing || !cur) return; if (x < E.w * .3) move(-1); else if (x > E.w * .7) move(1); else rotate(); },
      update(dt) {
        if (clearing) {
          clearing.t += dt;
          if (clearing.t > .28) { clearing.rows.forEach((y) => { grid.splice(y, 1); grid.unshift(Array(W).fill(null)); }); clearing = null; spawn(); }
          return;
        }
        fallT += dt; if (fallT >= fall) { fallT = 0; cur.y++; if (!fits(cur)) { cur.y--; lock(); } }
      },
      draw(c) {
        E.bg("#17161f", "#0b0b0f");
        // well
        c.save(); c.shadowColor = "rgba(255,255,255,.25)"; c.shadowBlur = 20; c.strokeStyle = "rgba(244,241,234,.5)"; c.lineWidth = 2;
        rr(c, ox - 4, oy - 4, W * cell + 8, H * cell + 8, 8); c.stroke(); c.restore();
        c.fillStyle = "rgba(255,255,255,.035)";
        for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) c.fillRect(ox + x * cell + cell / 2 - 1, oy + y * cell + cell / 2 - 1, 2, 2);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (grid[y][x]) {
          const fl = clearing && clearing.rows.includes(y);
          block(c, ox + x * cell, oy + y * cell, cell, fl ? "#fff" : COL[grid[y][x]], fl ? 1 - clearing.t / .28 : 1);
        }
        if (cur && E.state === "play" && !clearing) {
          // ghost
          const g = { cells: cur.cells, x: cur.x, y: cur.y }; while (true) { g.y++; if (!fits(g)) { g.y--; break; } }
          c.save(); c.strokeStyle = "rgba(244,241,234,.35)"; c.setLineDash([3, 3]);
          cells(g).forEach(([x, y]) => { if (y >= 0) c.strokeRect(ox + x * cell + 2, oy + y * cell + 2, cell - 4, cell - 4); }); c.restore();
          cells(cur).forEach(([x, y]) => { if (y >= 0) block(c, ox + x * cell, oy + y * cell, cell, COL[cur.t]); });
          const [hx, hy] = cells(cur)[0]; E.light(ox + (hx + 1) * cell, oy + (hy + 1) * cell, cell * 5, "rgba(255,255,255,A)", .1);
        }
        // side panel
        const px = ox + W * cell + 16;
        E.text("NEXT", px + 28, oy + 10, 10, C.mid, "center", 700);
        if (nextT) { const s = Math.floor(cell * .7); SH[nextT].forEach(([x, y]) => block(c, px + 2 + x * s, oy + 24 + y * s, s, COL[nextT])); }
        E.text("LINES", px + 28, oy + 90, 10, C.mid, "center", 700); E.text(String(lines || 0), px + 28, oy + 108, 18, C.paper);
        E.text("LEVEL", px + 28, oy + 140, 10, C.mid, "center", 700); E.text(String(level || 1), px + 28, oy + 158, 18, C.paper);
      },
    };
  };

  /* ------------------------------------------------ 3. 2048 */
  GAMES.n2048 = (E) => {
    let N = 4, tiles, size, ox, oy, gap, anim = 0, id = 0, wonOnce;
    const layout = () => { size = Math.min(E.w - 24, E.h - 60); gap = size * .03; ox = (E.w - size) / 2; oy = (E.h - size) / 2; };
    const at = (x, y) => tiles.find((t) => t.x === x && t.y === y && !t.dead);
    const add = () => { const free = []; for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) if (!at(x, y)) free.push([x, y]); if (!free.length) return; const [x, y] = free[irnd(0, free.length - 1)]; tiles.push({ id: id++, v: Math.random() < .9 ? 2 : 4, x, y, px: x, py: y, born: E.t }); };
    const canMove = () => { for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) { const t = at(x, y); if (!t) return true; const r = at(x + 1, y), d = at(x, y + 1); if ((r && r.v === t.v) || (d && d.v === t.v)) return true; } return false; };
    const shades = (v) => { const k = Math.log2(v); if (v >= 2048) return [C.seal, "#fff"]; const l = clamp(92 - k * 7, 18, 92); return [`hsl(40,8%,${l}%)`, l > 55 ? C.ink : C.paper]; };
    function go(dir) {
      if (anim > 0) return;
      tiles = tiles.filter((t) => !t.dead); tiles.forEach((t) => { t.px = t.x; t.py = t.y; t.merged = false; });
      const dx = dir === "left" ? -1 : dir === "right" ? 1 : 0, dy = dir === "up" ? -1 : dir === "down" ? 1 : 0;
      const order = [...Array(N).keys()]; const xs = dx > 0 ? order.slice().reverse() : order, ys = dy > 0 ? order.slice().reverse() : order;
      let moved = false, gained = 0;
      for (const x of xs) for (const y of ys) {
        const t = at(x, y); if (!t) continue;
        let nx = x, ny = y;
        while (true) {
          const tx = nx + dx, ty = ny + dy; if (tx < 0 || ty < 0 || tx >= N || ty >= N) break;
          const o = at(tx, ty);
          if (!o) { nx = tx; ny = ty; continue; }
          if (o.v === t.v && !o.merged && !t.merged) { t.x = tx; t.y = ty; t.dead = true; o.v *= 2; o.merged = true; o.pop = E.t + .1; gained += o.v; moved = true;
            setTimeout(() => { const X = ox + gap + tx * (size - gap) / N + (size - gap) / N / 2, Y = oy + gap + ty * (size - gap) / N + (size - gap) / N / 2; E.burst(X, Y, o.v >= 128 ? 22 : 10, o.v >= 1024 ? C.sealHi : "#fff", 150, 3); if (o.v >= 256) E.ring(X, Y, "#fff", 50); }, 100);
            if (o.v === 2048 && !wonOnce) { wonOnce = true; setTimeout(() => { E.flash(.6); E.shake(8); }, 120); }
          }
          break;
        }
        if (!t.dead && (nx !== t.x || ny !== t.y)) { t.x = nx; t.y = ny; moved = true; }
      }
      if (!moved) { E.shake(2); return; }
      anim = .12; E.setScore(E.score + gained); if (gained >= 64) E.shake(Math.min(8, Math.log2(gained) - 4));
      setTimeout(() => { add(); if (!canMove()) E.over("No moves left"); }, 130);
    }
    return {
      hint: "Arrow keys / WASD or swipe. Merge equal tiles; reach 2048.",
      init() { layout(); tiles = []; },
      resize: layout,
      start() { layout(); tiles = []; wonOnce = false; add(); add(); },
      key(k, down) { if (down && ["left", "right", "up", "down"].includes(k)) go(k); else return false; },
      swipe: go,
      update(dt) { anim = Math.max(0, anim - dt); },
      draw(c) {
        E.bg("#1b1a22", "#0c0c10");
        const cs = (size - gap) / N;
        c.save(); c.shadowColor = "rgba(255,255,255,.18)"; c.shadowBlur = 30; c.fillStyle = "#24232c"; rr(c, ox, oy, size, size, 14); c.fill(); c.restore();
        for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) { c.fillStyle = "rgba(255,255,255,.05)"; rr(c, ox + gap + x * cs, oy + gap + y * cs, cs - gap, cs - gap, 9); c.fill(); }
        const k = 1 - anim / .12;
        tiles.slice().sort((a, b) => a.v - b.v).forEach((t) => {
          const x = ox + gap + lerp(t.px, t.x, ease(k)) * cs, y = oy + gap + lerp(t.py, t.y, ease(k)) * cs;
          let s = 1; const b = (E.t - t.born) * 6; if (b < 1) s = ease(clamp(b, 0, 1));
          if (t.pop && E.t > t.pop && E.t - t.pop < .15) s = 1 + .12 * Math.sin((E.t - t.pop) / .15 * Math.PI);
          if (t.dead && k >= 1) return;
          const [bg, fg] = shades(t.v), w = (cs - gap) * s, o = (cs - gap - w) / 2;
          c.save();
          if (t.v >= 64) { c.shadowColor = t.v >= 1024 ? C.seal : "rgba(255,255,255,.8)"; c.shadowBlur = Math.min(40, Math.log2(t.v) * 3); }
          c.fillStyle = bg; rr(c, x + o, y + o, w, w, 9); c.fill(); c.restore();
          if (t.v >= 128) E.light(x + cs / 2, y + cs / 2, cs, "rgba(255,255,255,A)", Math.min(.25, Math.log2(t.v) * .02));
          E.text(String(t.v), x + (cs - gap) / 2, y + (cs - gap) / 2 + 1, Math.min(34, (cs - gap) * (t.v >= 1000 ? .3 : t.v >= 100 ? .38 : .45)) * s, fg);
        });
      },
    };
  };

  /* ------------------------------------------------ 4. Mine Sweep */
  GAMES.mines = (E) => {
    let W = 9, H = 12, M = 16, cs, ox, oy, b, first, flagMode, revealed, boom, started, timer;
    const layout = () => { cs = Math.floor(Math.min((E.w - 16) / W, (E.h - 70) / H)); ox = Math.floor((E.w - W * cs) / 2); oy = Math.floor((E.h - 50 - H * cs) / 2); };
    const nb = (x, y) => { const r = []; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if ((i || j) && x + i >= 0 && y + j >= 0 && x + i < W && y + j < H) r.push(b[y + j][x + i]); return r; };
    const plant = (sx, sy) => {
      let n = 0; while (n < M) { const x = irnd(0, W - 1), y = irnd(0, H - 1); if (b[y][x].mine || (Math.abs(x - sx) <= 1 && Math.abs(y - sy) <= 1)) continue; b[y][x].mine = true; n++; }
      b.flat().forEach((c2) => (c2.n = nb(c2.x, c2.y).filter((o) => o.mine).length));
    };
    const reveal = (x, y) => {
      const start = b[y][x]; if (start.open || start.flag) return;
      if (start.mine) {
        start.open = true; start.at = E.t; boom = start;
        E.burst(ox + (x + .5) * cs, oy + (y + .5) * cs, 80, C.sealHi, 320, 5); E.ring(ox + (x + .5) * cs, oy + (y + .5) * cs, C.seal, 160); E.shake(16); E.flash(.5, C.seal);
        b.flat().filter((c2) => c2.mine && c2 !== start).forEach((c2, i) => { c2.open = true; c2.at = E.t + .15 + Math.hypot(c2.x - x, c2.y - y) * .06; });
        E.bestHigh = false; E.over("Boom!"); return;
      }
      // flood fill with a ripple: farther cells open a moment later
      const q = [start]; start.open = true; start.at = E.t; let k = 0;
      while (q.length) { const cc = q.shift(); revealed++; k++; if (cc.n === 0) nb(cc.x, cc.y).forEach((o) => { if (!o.open && !o.flag) { o.open = true; o.at = E.t + Math.hypot(o.x - x, o.y - y) * .035; q.push(o); } }); }
      if (k > 6) E.ring(ox + (x + .5) * cs, oy + (y + .5) * cs, "#fff", cs * 5);
      if (revealed === W * H - M) {
        const secs = Math.floor(E.t - started); E.bestHigh = true; E.setScore(Math.max(1, 999 - secs));
        b.flat().filter((c2) => c2.mine).forEach((c2) => (c2.flag = true));
        E.burst(E.w / 2, E.h / 2, 90, "#fff", 300, 4); E.win("Cleared in " + secs + "s");
      }
    };
    const cellAt = (px, py) => { const x = Math.floor((px - ox) / cs), y = Math.floor((py - oy) / cs); return x >= 0 && y >= 0 && x < W && y < H ? b[y][x] : null; };
    const toggleFlag = (cc) => { if (cc.open) return; cc.flag = !cc.flag; cc.fat = E.t; E.ring(ox + (cc.x + .5) * cs, oy + (cc.y + .5) * cs, C.seal, cs); };
    return {
      hint: "Click to open · right-click or long-press to flag · F switches flag mode.",
      init() { layout(); b = []; for (let y = 0; y < H; y++) { b.push([]); for (let x = 0; x < W; x++) b[y].push({ x, y, n: 0 }); } },
      resize: layout,
      start() { this.init(); first = true; flagMode = false; revealed = 0; boom = null; started = E.t; E.bestHigh = false; E.scoreLabel = () => (E.won ? "Score " + E.score : "Flags " + b.flat().filter((q) => q.flag).length + " / " + M); },
      key(k, down) { if (down && (k === "f" || k === "F")) flagMode = !flagMode; else return false; },
      up(x, y, btn, held, moved) {
        if (y > oy + H * cs + 8) { flagMode = !flagMode; return; }
        const cc = cellAt(x, y); if (!cc || moved) return;
        if (btn === 2 || held > 420 || flagMode) { toggleFlag(cc); return; }
        if (first) { first = false; plant(cc.x, cc.y); started = E.t; }
        reveal(cc.x, cc.y);
      },
      update() { $s.textContent = first ? 0 : Math.floor(E.t - started); },
      draw(c) {
        E.bg("#18171f", "#0b0b0f");
        b.flat().forEach((q) => {
          const x = ox + q.x * cs, y = oy + q.y * cs, open = q.open && E.t >= q.at;
          if (!open) {
            const g = c.createLinearGradient(x, y, x, y + cs); g.addColorStop(0, "#3a3944"); g.addColorStop(1, "#2a2932");
            c.fillStyle = g; rr(c, x + 1.5, y + 1.5, cs - 3, cs - 3, 5); c.fill();
            c.fillStyle = "rgba(255,255,255,.08)"; c.fillRect(x + 4, y + 3, cs - 8, 1.5);
            if (q.flag) {
              const s = clamp((E.t - (q.fat || 0)) * 6, 0, 1);
              c.save(); c.shadowColor = C.seal; c.shadowBlur = 12; c.fillStyle = C.seal;
              c.beginPath(); c.moveTo(x + cs * .38, y + cs * .25); c.lineTo(x + cs * .38 + cs * .34 * ease(s), y + cs * .36); c.lineTo(x + cs * .38, y + cs * .48); c.fill();
              c.fillStyle = C.paper; c.fillRect(x + cs * .36, y + cs * .25, 2, cs * .52); c.restore();
            }
          } else {
            const age = clamp((E.t - q.at) * 5, 0, 1);
            c.fillStyle = `rgba(244,241,234,${.06 + .05 * (1 - age)})`; rr(c, x + 1.5, y + 1.5, cs - 3, cs - 3, 5); c.fill();
            if (age < 1) { c.fillStyle = `rgba(255,255,255,${.4 * (1 - age)})`; rr(c, x + 1.5, y + 1.5, cs - 3, cs - 3, 5); c.fill(); }
            if (q.mine) {
              c.save(); c.shadowColor = C.seal; c.shadowBlur = 18; c.fillStyle = q === boom ? C.seal : "#d8d4cc";
              c.beginPath(); c.arc(x + cs / 2, y + cs / 2, cs * .22, 0, 7); c.fill();
              c.strokeStyle = c.fillStyle; c.lineWidth = 2; for (let a = 0; a < 4; a++) { const an = a * Math.PI / 4; c.beginPath(); c.moveTo(x + cs / 2 + Math.cos(an) * cs * .34, y + cs / 2 + Math.sin(an) * cs * .34); c.lineTo(x + cs / 2 - Math.cos(an) * cs * .34, y + cs / 2 - Math.sin(an) * cs * .34); c.stroke(); }
              c.restore(); if (q === boom) E.light(x + cs / 2, y + cs / 2, cs * 4, "rgba(255,90,60,A)", .4);
            } else if (q.n) {
              const l = 95 - q.n * 9;
              c.save(); c.shadowColor = "rgba(255,255,255,.5)"; c.shadowBlur = 6;
              E.text(String(q.n), x + cs / 2, y + cs / 2 + 1, cs * .5, q.n >= 3 ? C.sealHi : `hsl(40,10%,${l}%)`); c.restore();
            }
          }
        });
        // flag-mode switch
        const by = oy + H * cs + 12;
        c.save(); c.fillStyle = flagMode ? C.seal : "rgba(255,255,255,.08)"; c.shadowColor = flagMode ? C.seal : "transparent"; c.shadowBlur = 14;
        rr(c, E.w / 2 - 70, by, 140, 30, 15); c.fill(); c.restore();
        E.text(flagMode ? "FLAG MODE: ON" : "FLAG MODE: OFF", E.w / 2, by + 15, 11, C.paper, "center", 700);
      },
    };
  };

  /* ------------------------------------------------ 5. Brick Break */
  GAMES.bricks = (E) => {
    let pad, ball, bricks, lives, lvl, trail, launched, keys = {};
    const build = () => {
      bricks = []; const cols = 8, rows = 5 + Math.min(3, lvl), bw = (E.w - 24) / cols, bh = 16;
      for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
        if (lvl > 1 && (r + q + lvl) % 7 === 0) continue;
        bricks.push({ x: 12 + q * bw, y: 50 + r * (bh + 5), w: bw - 4, h: bh, hp: r < Math.min(2, lvl) ? 2 : 1, red: (r * 3 + q) % 9 === 4 });
      }
    };
    const reset = () => { pad.x = E.w / 2; ball = { x: E.w / 2, y: E.h - 60, vx: 0, vy: 0, r: 6 }; launched = false; trail = []; };
    const launch = () => { if (launched) return; launched = true; const a = rnd(-.5, .5); const sp = 300 + lvl * 25; ball.vx = Math.sin(a) * sp; ball.vy = -Math.cos(a) * sp; };
    return {
      hint: "Move the mouse or ← → to steer · click or Space to launch. Red bricks are worth more.",
      init() { pad = { x: E.w / 2, w: 74, y: 0 }; lvl = 1; build(); reset(); },
      resize() { if (pad) pad.y = E.h - 34; },
      start() { pad = { x: E.w / 2, w: 74, y: E.h - 34 }; lvl = 1; lives = 3; build(); reset(); E.scoreLabel = null; },
      move(x) { pad.x = clamp(x, pad.w / 2, E.w - pad.w / 2); },
      up() { launch(); },
      key(k, down) { keys[k] = down; if (down && k === " ") launch(); else if (!["left", "right"].includes(k)) return false; },
      update(dt) {
        pad.y = E.h - 34;
        if (keys.left) pad.x -= 420 * dt; if (keys.right) pad.x += 420 * dt; pad.x = clamp(pad.x, pad.w / 2, E.w - pad.w / 2);
        if (!launched) { ball.x = pad.x; ball.y = pad.y - 14; return; }
        const steps = 3;
        for (let s = 0; s < steps; s++) {
          ball.x += ball.vx * dt / steps; ball.y += ball.vy * dt / steps;
          if (ball.x < ball.r) { ball.x = ball.r; ball.vx = Math.abs(ball.vx); } if (ball.x > E.w - ball.r) { ball.x = E.w - ball.r; ball.vx = -Math.abs(ball.vx); }
          if (ball.y < ball.r + 8) { ball.y = ball.r + 8; ball.vy = Math.abs(ball.vy); }
          if (ball.vy > 0 && ball.y + ball.r > pad.y - 5 && ball.y < pad.y + 6 && Math.abs(ball.x - pad.x) < pad.w / 2 + ball.r) {
            const off = (ball.x - pad.x) / (pad.w / 2), sp = Math.hypot(ball.vx, ball.vy) * 1.01;
            ball.vx = sp * Math.sin(off * 1.05); ball.vy = -sp * Math.cos(off * 1.05); ball.y = pad.y - 5 - ball.r;
            E.ring(ball.x, pad.y - 4, "#fff", 26); E.shake(1.5);
          }
          for (const br of bricks) {
            if (br.dead) continue;
            if (ball.x + ball.r > br.x && ball.x - ball.r < br.x + br.w && ball.y + ball.r > br.y && ball.y - ball.r < br.y + br.h) {
              const ox2 = Math.min(ball.x + ball.r - br.x, br.x + br.w - (ball.x - ball.r)), oy2 = Math.min(ball.y + ball.r - br.y, br.y + br.h - (ball.y - ball.r));
              if (ox2 < oy2) ball.vx = -ball.vx; else ball.vy = -ball.vy;
              br.hp--; br.hit = E.t;
              if (br.hp <= 0) { br.dead = true; E.burst(br.x + br.w / 2, br.y + br.h / 2, br.red ? 30 : 16, br.red ? C.sealHi : "#fff", 200, 3); E.setScore(E.score + (br.red ? 50 : 10) * lvl); E.shake(br.red ? 5 : 2.5); }
              break;
            }
          }
        }
        trail.push({ x: ball.x, y: ball.y }); if (trail.length > 14) trail.shift();
        if (ball.y > E.h + 20) { lives--; E.shake(8); E.flash(.25, C.seal); if (lives <= 0) { E.over("Out of balls"); return; } reset(); }
        if (bricks.every((b2) => b2.dead)) { lvl++; E.flash(.4); E.burst(E.w / 2, E.h / 3, 80, "#fff", 280, 4); build(); reset(); }
      },
      draw(c) {
        E.bg("#18171f", "#0b0b0f");
        bricks.forEach((br) => {
          if (br.dead) return;
          const hit = br.hit && E.t - br.hit < .12;
          c.save(); c.shadowColor = br.red ? C.seal : "rgba(255,255,255,.5)"; c.shadowBlur = hit ? 24 : 10;
          c.fillStyle = hit ? "#fff" : br.red ? C.seal : br.hp > 1 ? "#F4F1EA" : "#A9A6B2"; rr(c, br.x, br.y, br.w, br.h, 4); c.fill(); c.restore();
          c.fillStyle = "rgba(255,255,255,.3)"; c.fillRect(br.x + 3, br.y + 2, br.w - 6, 2);
        });
        // ball light on everything
        E.light(ball.x, ball.y, 120, "rgba(255,250,235,A)", .16);
        trail.forEach((p, i) => { c.globalAlpha = i / trail.length * .5; c.fillStyle = "#fff"; c.beginPath(); c.arc(p.x, p.y, ball.r * i / trail.length, 0, 7); c.fill(); });
        c.globalAlpha = 1;
        c.save(); c.shadowColor = "#fff"; c.shadowBlur = 20; c.fillStyle = "#fff"; c.beginPath(); c.arc(ball.x, ball.y, ball.r, 0, 7); c.fill();
        c.fillStyle = C.paper; rr(c, pad.x - pad.w / 2, pad.y - 5, pad.w, 10, 5); c.fill(); c.restore();
        for (let i = 0; i < (lives || 0); i++) { c.fillStyle = C.paper; c.beginPath(); c.arc(16 + i * 14, 22, 4, 0, 7); c.fill(); }
        E.text("LEVEL " + lvl, E.w - 12, 22, 10, C.mid, "right", 700);
        if (E.state === "play" && !launched) E.text("Click or Space to launch", E.w / 2, E.h - 80, 12, C.mid, "center", 600);
      },
    };
  };

  /* ------------------------------------------------ 6. Five in a Row */
  GAMES.gomoku = (E) => {
    const N = 13; let bd, cs, ox, oy, turn, last, winLine, hover, thinking;
    const layout = () => { cs = Math.min((E.w - 24) / (N - 1), (E.h - 60) / (N - 1)); ox = (E.w - cs * (N - 1)) / 2; oy = (E.h - cs * (N - 1)) / 2; };
    const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];
    const line = (x, y, p) => { for (const [dx, dy] of DIRS) { let a = [[x, y]]; for (const s of [1, -1]) { let i = 1; while (true) { const X = x + dx * i * s, Y = y + dy * i * s; if (X < 0 || Y < 0 || X >= N || Y >= N || bd[Y][X] !== p) break; a.push([X, Y]); i++; } } if (a.length >= 5) return a; } return null; };
    // how good a free point is for player p
    const score = (x, y, p) => {
      let total = 0;
      for (const [dx, dy] of DIRS) {
        let n = 1, open = 0;
        for (const s of [1, -1]) { let i = 1; while (true) { const X = x + dx * i * s, Y = y + dy * i * s; if (X < 0 || Y < 0 || X >= N || Y >= N) break; if (bd[Y][X] === p) { n++; i++; continue; } if (bd[Y][X] === 0) open++; break; } }
        total += n >= 5 ? 1e6 : n === 4 ? (open === 2 ? 5e4 : open ? 4000 : 0) : n === 3 ? (open === 2 ? 3000 : open ? 300 : 0) : n === 2 ? (open === 2 ? 120 : open ? 20 : 0) : open ? 2 : 0;
      }
      return total;
    };
    const aiMove = () => {
      let best = -1, mv = null;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        if (bd[y][x]) continue;
        let near = false; for (let i = -2; i <= 2 && !near; i++) for (let j = -2; j <= 2; j++) { const X = x + i, Y = y + j; if (X >= 0 && Y >= 0 && X < N && Y < N && bd[Y][X]) { near = true; break; } }
        if (!near) continue;
        const v = score(x, y, 2) * 1.1 + score(x, y, 1) + rnd(0, 5);
        if (v > best) { best = v; mv = [x, y]; }
      }
      return mv || [6, 6];
    };
    const put = (x, y, p) => {
      bd[y][x] = p; last = { x, y, t: E.t };
      E.ring(ox + x * cs, oy + y * cs, p === 1 ? "#fff" : C.paper, cs * 1.5); E.shake(1.5);
      const w = line(x, y, p);
      if (w) { winLine = { cells: w, t: E.t, p }; E.shake(8); E.flash(.35); w.forEach(([X, Y]) => E.burst(ox + X * cs, oy + Y * cs, 10, "#fff", 160, 3));
        if (p === 1) { E.setScore(E.score + 1); E.win("You win!"); } else { E.bestHigh = false; E.over("Ink Bot wins"); } return true; }
      if (bd.every((r) => r.every(Boolean))) { E.over("Draw"); return true; }
      return false;
    };
    return {
      hint: "You are black. Click a point to place a stone; five in a row wins.",
      init() { layout(); bd = Array.from({ length: N }, () => Array(N).fill(0)); winLine = null; last = null; },
      resize: layout,
      start() { const sc = E.score; this.init(); turn = 1; thinking = false; E.setScore(sc || store.get("gomoku.wins", 0)); E.scoreLabel = () => "Wins " + E.score; },
      move(x, y) { hover = { x: Math.round((x - ox) / cs), y: Math.round((y - oy) / cs) }; },
      up(px, py) {
        if (turn !== 1 || thinking) return;
        const x = Math.round((px - ox) / cs), y = Math.round((py - oy) / cs);
        if (x < 0 || y < 0 || x >= N || y >= N || bd[y][x]) return;
        if (put(x, y, 1)) { store.set("gomoku.wins", E.score); return; }
        thinking = true; turn = 2;
        setTimeout(() => { if (E.state !== "play") return; const [ax, ay] = aiMove(); put(ax, ay, 2); turn = 1; thinking = false; }, 380);
      },
      draw(c) {
        E.bg("#1c1b22", "#0d0d11");
        // board: dark lacquer with glowing ink lines
        c.save(); c.shadowColor = "rgba(255,255,255,.15)"; c.shadowBlur = 30; c.fillStyle = "#23222b"; rr(c, ox - cs * .7, oy - cs * .7, cs * (N - 1) + cs * 1.4, cs * (N - 1) + cs * 1.4, 12); c.fill(); c.restore();
        c.strokeStyle = "rgba(244,241,234,.22)"; c.lineWidth = 1;
        for (let i = 0; i < N; i++) { c.beginPath(); c.moveTo(ox, oy + i * cs); c.lineTo(ox + (N - 1) * cs, oy + i * cs); c.stroke(); c.beginPath(); c.moveTo(ox + i * cs, oy); c.lineTo(ox + i * cs, oy + (N - 1) * cs); c.stroke(); }
        [[3, 3], [9, 3], [6, 6], [3, 9], [9, 9]].forEach(([x, y]) => { c.fillStyle = "rgba(244,241,234,.4)"; c.beginPath(); c.arc(ox + x * cs, oy + y * cs, 2.5, 0, 7); c.fill(); });
        if (hover && E.state === "play" && turn === 1 && hover.x >= 0 && hover.y >= 0 && hover.x < N && hover.y < N && !bd[hover.y][hover.x]) {
          c.globalAlpha = .3; c.fillStyle = "#000"; c.beginPath(); c.arc(ox + hover.x * cs, oy + hover.y * cs, cs * .42, 0, 7); c.fill(); c.globalAlpha = 1;
        }
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          const p = bd[y][x]; if (!p) continue;
          const X = ox + x * cs, Y = oy + y * cs, r = cs * .44;
          let s = 1; if (last && last.x === x && last.y === y) s = .7 + .3 * ease(clamp((E.t - last.t) * 5, 0, 1));
          const g = c.createRadialGradient(X - r * .35, Y - r * .35, r * .1, X, Y, r);
          if (p === 1) { g.addColorStop(0, "#5a5966"); g.addColorStop(1, "#0b0b0f"); } else { g.addColorStop(0, "#ffffff"); g.addColorStop(1, "#c9c5bc"); }
          c.save(); c.shadowColor = p === 2 ? "rgba(255,255,255,.6)" : "rgba(0,0,0,.8)"; c.shadowBlur = p === 2 ? 14 : 6; c.shadowOffsetY = p === 1 ? 2 : 0;
          c.fillStyle = g; c.beginPath(); c.arc(X, Y, r * s, 0, 7); c.fill(); c.restore();
        }
        if (last) { c.save(); c.strokeStyle = C.seal; c.lineWidth = 2; c.shadowColor = C.seal; c.shadowBlur = 8; c.beginPath(); c.arc(ox + last.x * cs, oy + last.y * cs, cs * .16, 0, 7); c.stroke(); c.restore(); }
        if (winLine) {
          const [a, b2] = [winLine.cells[0], winLine.cells[winLine.cells.length - 1]], k = ease(clamp((E.t - winLine.t) * 3, 0, 1));
          c.save(); c.strokeStyle = winLine.p === 1 ? "#fff" : C.seal; c.lineWidth = 4; c.lineCap = "round"; c.shadowColor = c.strokeStyle; c.shadowBlur = 20;
          c.beginPath(); c.moveTo(ox + a[0] * cs, oy + a[1] * cs); c.lineTo(ox + lerp(a[0], b2[0], k) * cs, oy + lerp(a[1], b2[1], k) * cs); c.stroke(); c.restore();
        }
        E.text(thinking ? "Ink Bot is thinking…" : E.state === "play" ? "Your move" : "", E.w / 2, oy - cs * .7 - 14, 11, C.mid, "center", 600);
      },
    };
  };

  /* ------------------------------------------------ 7. Sudoku */
  GAMES.sudoku = (E) => {
    let sol, puz, cur, given, sel, cs, ox, oy, pad, mistakes, done;
    const gen = () => {
      const g = Array(81).fill(0);
      const ok = (i, v) => { const r = Math.floor(i / 9), q = i % 9, br = r - r % 3, bc = q - q % 3; for (let k = 0; k < 9; k++) { if (g[r * 9 + k] === v || g[k * 9 + q] === v || g[(br + Math.floor(k / 3)) * 9 + bc + k % 3] === v) return false; } return true; };
      const fill = (i) => { if (i === 81) return true; const vs = [1, 2, 3, 4, 5, 6, 7, 8, 9].sort(() => Math.random() - .5); for (const v of vs) if (ok(i, v)) { g[i] = v; if (fill(i + 1)) return true; } g[i] = 0; return false; };
      fill(0); sol = g.slice();
      puz = g.slice(); let holes = 46; const idx = [...Array(81).keys()].sort(() => Math.random() - .5);
      for (const i of idx) { if (!holes) break; puz[i] = 0; holes--; }
    };
    const layout = () => { cs = Math.floor(Math.min((E.w - 16) / 9, (E.h - 120) / 9)); ox = Math.floor((E.w - cs * 9) / 2); oy = 14; pad = { y: oy + cs * 9 + 18, w: Math.min(36, (E.w - 20) / 10) }; };
    const conflict = (i) => { const v = cur[i]; if (!v) return false; const r = Math.floor(i / 9), q = i % 9; for (let k = 0; k < 81; k++) { if (k === i || cur[k] !== v) continue; const r2 = Math.floor(k / 9), q2 = k % 9; if (r2 === r || q2 === q || (Math.floor(r2 / 3) === Math.floor(r / 3) && Math.floor(q2 / 3) === Math.floor(q / 3))) return true; } return false; };
    const enter = (v) => {
      if (sel == null || given[sel] || done) return;
      cur[sel] = v; const x = ox + (sel % 9 + .5) * cs, y = oy + (Math.floor(sel / 9) + .5) * cs;
      if (v && v !== sol[sel]) { mistakes++; E.shake(4); E.ring(x, y, C.seal, cs); } else if (v) { E.ring(x, y, "#fff", cs); E.burst(x, y, 6, "#fff", 80, 2); }
      if (cur.every((q, i) => q === sol[i])) { done = true; E.setScore(Math.max(10, 1000 - Math.floor(E.t - E.startT) - mistakes * 50)); for (let i = 0; i < 81; i++) setTimeout(() => E.burst(ox + (i % 9 + .5) * cs, oy + (Math.floor(i / 9) + .5) * cs, 3, "#fff", 100, 2), (i % 9 + Math.floor(i / 9)) * 30); E.win("Solved!"); }
    };
    return {
      hint: "Click a cell, then a number (or type 1-9; 0 / Backspace erases). Arrow keys move.",
      init() { layout(); gen(); cur = puz.slice(); given = puz.map(Boolean); sel = null; },
      resize: layout,
      start() { gen(); cur = puz.slice(); given = puz.map(Boolean); sel = cur.findIndex((v) => !v); mistakes = 0; done = false; E.startT = E.t; E.bestHigh = true; E.scoreLabel = () => "Score " + E.score + " · " + mistakes + " mistakes"; },
      key(k, down) {
        if (!down) return; if (/^[1-9]$/.test(k)) enter(+k); else if (k === "0" || k === "Backspace" || k === "Delete") enter(0);
        else if (["left", "right", "up", "down"].includes(k)) { if (sel == null) sel = 0; const r = Math.floor(sel / 9), q = sel % 9; sel = ((r + (k === "down") - (k === "up") + 9) % 9) * 9 + (q + (k === "right") - (k === "left") + 9) % 9; }
        else return false;
      },
      up(x, y) {
        const q = Math.floor((x - ox) / cs), r = Math.floor((y - oy) / cs);
        if (q >= 0 && r >= 0 && q < 9 && r < 9) { sel = r * 9 + q; return; }
        const pw = pad.w, px0 = (E.w - pw * 10) / 2;
        if (y > pad.y && y < pad.y + pw * 1.2) { const i = Math.floor((x - px0) / pw); if (i >= 0 && i < 9) enter(i + 1); else if (i === 9) enter(0); }
      },
      draw(c) {
        E.bg("#1a1921", "#0c0c10");
        c.save(); c.shadowColor = "rgba(255,255,255,.18)"; c.shadowBlur = 24; c.fillStyle = "#22212a"; rr(c, ox - 6, oy - 6, cs * 9 + 12, cs * 9 + 12, 10); c.fill(); c.restore();
        const sr = sel == null ? -1 : Math.floor(sel / 9), sq = sel == null ? -1 : sel % 9;
        for (let i = 0; i < 81; i++) {
          const r = Math.floor(i / 9), q = i % 9, x = ox + q * cs, y = oy + r * cs;
          if (sel != null && (r === sr || q === sq || (Math.floor(r / 3) === Math.floor(sr / 3) && Math.floor(q / 3) === Math.floor(sq / 3)))) { c.fillStyle = "rgba(255,255,255,.05)"; c.fillRect(x, y, cs, cs); }
          if (sel != null && cur[i] && cur[i] === cur[sel]) { c.fillStyle = "rgba(255,255,255,.1)"; c.fillRect(x, y, cs, cs); }
        }
        if (sel != null) { const x = ox + sq * cs, y = oy + sr * cs; E.light(x + cs / 2, y + cs / 2, cs * 2.5, "rgba(255,255,255,A)", .15); c.save(); c.strokeStyle = "#fff"; c.lineWidth = 2; c.shadowColor = "#fff"; c.shadowBlur = 12; rr(c, x + 1, y + 1, cs - 2, cs - 2, 4); c.stroke(); c.restore(); }
        for (let i = 0; i <= 9; i++) {
          c.strokeStyle = i % 3 ? "rgba(244,241,234,.12)" : "rgba(244,241,234,.5)"; c.lineWidth = i % 3 ? 1 : 1.6;
          c.beginPath(); c.moveTo(ox, oy + i * cs); c.lineTo(ox + 9 * cs, oy + i * cs); c.stroke(); c.beginPath(); c.moveTo(ox + i * cs, oy); c.lineTo(ox + i * cs, oy + 9 * cs); c.stroke();
        }
        for (let i = 0; i < 81; i++) if (cur[i]) {
          const bad = !given[i] && (cur[i] !== sol[i] || conflict(i));
          c.save(); if (bad) { c.shadowColor = C.seal; c.shadowBlur = 10; }
          E.text(String(cur[i]), ox + (i % 9 + .5) * cs, oy + (Math.floor(i / 9) + .5) * cs + 1, cs * .55, bad ? C.sealHi : given[i] ? C.paper : "#9CC8FF", "center", given[i] ? 800 : 600);
          c.restore();
        }
        const pw = pad.w, px0 = (E.w - pw * 10) / 2;
        for (let i = 0; i < 10; i++) {
          const x = px0 + i * pw; c.fillStyle = "rgba(255,255,255,.07)"; rr(c, x + 2, pad.y, pw - 4, pw * 1.2, 8); c.fill();
          const left = i < 9 ? 9 - cur.filter((v) => v === i + 1).length : 0;
          E.text(i < 9 ? String(i + 1) : "⌫", x + pw / 2, pad.y + pw * .5, pw * .45, i < 9 && left <= 0 ? C.dim : C.paper);
          if (i < 9) E.text(String(Math.max(0, left)), x + pw / 2, pad.y + pw * .98, 8, C.mid, "center", 600);
        }
      },
    };
  };

  /* ------------------------------------------------ 8. Memory Cards */
  GAMES.memory = (E) => {
    const SYM = ["sun", "moon", "mount", "wave", "tree", "fish", "bird", "cloud"];
    let cards, open, lock, moves, pairs, cw, ch, ox, oy, gap;
    const layout = () => { gap = 8; cw = Math.min((E.w - 24 - gap * 3) / 4, (E.h - 40 - gap * 3) / 4 / 1.3); ch = cw * 1.3; ox = (E.w - cw * 4 - gap * 3) / 2; oy = (E.h - ch * 4 - gap * 3) / 2; };
    function sym(c, s, x, y, r) {
      c.save(); c.translate(x, y); c.strokeStyle = C.ink; c.fillStyle = C.ink; c.lineWidth = r * .12; c.lineCap = c.lineJoin = "round";
      c.beginPath();
      if (s === "sun") { c.arc(0, 0, r * .35, 0, 7); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; c.moveTo(Math.cos(a) * r * .5, Math.sin(a) * r * .5); c.lineTo(Math.cos(a) * r * .72, Math.sin(a) * r * .72); } c.stroke(); }
      if (s === "moon") { c.arc(0, 0, r * .55, .6, 5.7); c.arc(r * .25, -r * .1, r * .42, 4.9, 1.2, true); c.fill(); }
      if (s === "mount") { c.moveTo(-r * .7, r * .5); c.lineTo(-r * .15, -r * .45); c.lineTo(r * .15, 0); c.lineTo(r * .35, -r * .2); c.lineTo(r * .7, r * .5); c.closePath(); c.fill(); }
      if (s === "wave") { for (let k = 0; k < 3; k++) { c.moveTo(-r * .7, -r * .3 + k * r * .3); c.bezierCurveTo(-r * .3, -r * .55 + k * r * .3, -r * .1, -r * .05 + k * r * .3, r * .2, -r * .3 + k * r * .3); c.bezierCurveTo(r * .4, -r * .5 + k * r * .3, r * .6, -r * .35 + k * r * .3, r * .7, -r * .3 + k * r * .3); } c.stroke(); }
      if (s === "tree") { c.moveTo(0, -r * .7); c.lineTo(r * .45, r * .25); c.lineTo(-r * .45, r * .25); c.closePath(); c.fill(); c.fillRect(-r * .07, r * .2, r * .14, r * .45); }
      if (s === "fish") { c.ellipse(-r * .1, 0, r * .45, r * .25, 0, 0, 7); c.moveTo(r * .3, 0); c.lineTo(r * .65, -r * .25); c.lineTo(r * .65, r * .25); c.fill(); c.fillStyle = "#fff"; c.beginPath(); c.arc(-r * .32, -r * .05, r * .06, 0, 7); c.fill(); }
      if (s === "bird") { c.moveTo(-r * .7, -r * .1); c.quadraticCurveTo(-r * .35, -r * .5, 0, r * .05); c.quadraticCurveTo(r * .35, -r * .5, r * .7, -r * .1); c.stroke(); }
      if (s === "cloud") { c.arc(-r * .3, r * .1, r * .25, 0, 7); c.arc(0, -r * .1, r * .32, 0, 7); c.arc(r * .32, r * .1, r * .24, 0, 7); c.fill(); c.fillRect(-r * .55, r * .1, r * 1.1, r * .25); }
      c.restore();
    }
    return {
      hint: "Click two cards to find a pair. Fewer moves = more points.",
      init() { layout(); cards = [...SYM, ...SYM].map((s, i) => ({ s, i, up: 0, target: 0, done: false })); },
      resize: layout,
      start() { this.init(); cards.sort(() => Math.random() - .5); cards.forEach((cd, i) => { cd.i = i; cd.up = 1; cd.target = 1; }); open = []; lock = true; moves = 0; pairs = 0; E.startT = E.t; E.scoreLabel = () => "Score " + E.score + " · " + moves + " moves";
        setTimeout(() => { cards.forEach((cd) => (cd.target = 0)); lock = false; }, 1100); },
      up(x, y) {
        if (lock) return;
        const q = Math.floor((x - ox) / (cw + gap)), r = Math.floor((y - oy) / (ch + gap));
        if (q < 0 || r < 0 || q > 3 || r > 3) return;
        const cd = cards[r * 4 + q]; if (cd.done || cd.target === 1) return;
        cd.target = 1; open.push(cd);
        if (open.length === 2) {
          moves++; lock = true; const [a, b2] = open;
          setTimeout(() => {
            if (a.s === b2.s) { a.done = b2.done = true; pairs++; [a, b2].forEach((q2) => { const p = this.pos(q2.i); E.burst(p.x + cw / 2, p.y + ch / 2, 18, "#fff", 170, 3); E.ring(p.x + cw / 2, p.y + ch / 2, "#fff", cw); }); E.shake(3);
              E.setScore(Math.max(10, 1000 - moves * 20 - Math.floor(E.t - E.startT) * 2));
              if (pairs === 8) { E.burst(E.w / 2, E.h / 2, 120, "#fff", 320, 4); E.win("All pairs in " + moves + " moves"); }
            } else { a.target = b2.target = 0; E.shake(2); }
            open = []; lock = false;
          }, 650);
        }
      },
      pos(i) { return { x: ox + (i % 4) * (cw + gap), y: oy + Math.floor(i / 4) * (ch + gap) }; },
      update(dt) { cards.forEach((cd) => (cd.up += (cd.target - cd.up) * Math.min(1, dt * 12))); },
      draw(c) {
        E.bg("#1a1921", "#0c0c10");
        cards.forEach((cd) => {
          const { x, y } = this.pos(cd.i), k = cd.up, sx = Math.abs(Math.cos(k * Math.PI)), face = k > .5;
          c.save(); c.translate(x + cw / 2, y + ch / 2); c.scale(Math.max(.02, sx), 1 + .04 * Math.sin(k * Math.PI));
          c.shadowColor = cd.done ? "rgba(255,255,255,.9)" : "rgba(0,0,0,.6)"; c.shadowBlur = cd.done ? 22 + 6 * Math.sin(E.t * 4) : 10;
          if (face) { c.fillStyle = C.paper; rr(c, -cw / 2, -ch / 2, cw, ch, 10); c.fill(); c.shadowBlur = 0; sym(c, cd.s, 0, 0, cw * .42); }
          else {
            const g = c.createLinearGradient(0, -ch / 2, 0, ch / 2); g.addColorStop(0, "#34333d"); g.addColorStop(1, "#22212a");
            c.fillStyle = g; rr(c, -cw / 2, -ch / 2, cw, ch, 10); c.fill(); c.shadowBlur = 0;
            c.strokeStyle = "rgba(244,241,234,.25)"; c.lineWidth = 1.5; rr(c, -cw / 2 + 6, -ch / 2 + 6, cw - 12, ch - 12, 7); c.stroke();
            c.fillStyle = C.seal; rr(c, -8, -8, 16, 16, 3); c.fill(); E.text("I", 0, 1, 10, C.paper);
          }
          c.restore();
        });
      },
    };
  };

  /* ------------------------------------------------ 9. Flappy Ink */
  GAMES.flappy = (E) => {
    let bird, pipes, spawnT, speed, scroll, hills;
    const GAP = () => Math.max(120, E.h * .24);
    return {
      hint: "Click or Space to flap. Fly through the gaps.",
      init() { bird = { x: E.w * .3, y: E.h * .45, vy: 0, rot: 0 }; pipes = []; scroll = 0; hills = [0, 1, 2].map((k) => Array.from({ length: 12 }, () => rnd(.2, 1))); },
      start() { this.init(); spawnT = 0; speed = 140; },
      flap() { bird.vy = -300; E.burst(bird.x - 8, bird.y + 6, 6, "#fff", 80, 2, .35); },
      key(k, down) { if (down && (k === " " || k === "up")) this.flap(); else return false; },
      up() { this.flap(); },
      update(dt) {
        scroll += speed * dt; bird.vy += 900 * dt; bird.y += bird.vy * dt; bird.rot = clamp(bird.vy / 600, -.5, 1.2);
        spawnT -= dt; if (spawnT <= 0) { spawnT = 1.55; const g = GAP(); pipes.push({ x: E.w + 40, gy: rnd(70 + g / 2, E.h - 90 - g / 2), g, passed: false }); }
        pipes.forEach((p) => (p.x -= speed * dt)); pipes = pipes.filter((p) => p.x > -60);
        speed = 140 + E.score * 3;
        for (const p of pipes) {
          if (!p.passed && p.x + 26 < bird.x) { p.passed = true; E.setScore(E.score + 1); E.ring(bird.x, bird.y, "#fff", 40); }
          if (bird.x + 12 > p.x - 26 && bird.x - 12 < p.x + 26 && (bird.y - 10 < p.gy - p.g / 2 || bird.y + 10 > p.gy + p.g / 2)) return this.die();
        }
        if (bird.y > E.h - 30 || bird.y < -40) this.die();
      },
      die() { E.burst(bird.x, bird.y, 50, "#fff", 240, 4); E.shake(12); E.flash(.4); E.over("Splash!"); },
      draw(c) {
        // night sky with a big moon
        E.bg("#1d1c2a", "#0b0b10");
        const mx = E.w * .72, my = E.h * .22;
        E.light(mx, my, 160, "rgba(255,248,230,A)", .18);
        c.save(); c.shadowColor = "#fff"; c.shadowBlur = 40; c.fillStyle = C.paper; c.beginPath(); c.arc(mx, my, 34, 0, 7); c.fill(); c.restore();
        // ink mountains, three layers of parallax
        hills.forEach((hs, k) => {
          const sp = [.1, .25, .5][k], base = E.h - [120, 80, 40][k], amp = [110, 80, 50][k], seg = E.w / 4;
          c.fillStyle = ["#2a2936", "#1f1e29", "#15141c"][k];
          c.beginPath(); c.moveTo(0, E.h);
          for (let i = -1; i < 7; i++) { const idx = ((i + Math.floor(scroll * sp / seg)) % hs.length + hs.length) % hs.length; const x = i * seg - (scroll * sp) % seg; c.lineTo(x, base - hs[idx] * amp); }
          c.lineTo(E.w, E.h); c.fill();
        });
        // pillars: brush strokes of ink with a paper rim light
        pipes.forEach((p) => {
          [[0, p.gy - p.g / 2], [p.gy + p.g / 2, E.h]].forEach(([y0, y1], k) => {
            const g = c.createLinearGradient(p.x - 26, 0, p.x + 26, 0); g.addColorStop(0, "#0a0a0d"); g.addColorStop(.5, "#2b2a33"); g.addColorStop(1, "#0a0a0d");
            c.fillStyle = g; c.fillRect(p.x - 26, y0, 52, y1 - y0);
            c.save(); c.shadowColor = "rgba(255,255,255,.7)"; c.shadowBlur = 14; c.fillStyle = C.paper;
            c.fillRect(p.x - 30, k ? y0 : y1 - 10, 60, 10); c.restore();
          });
        });
        // the ink bird
        c.save(); c.translate(bird.x, bird.y); c.rotate(bird.rot);
        c.shadowColor = "rgba(255,255,255,.7)"; c.shadowBlur = 16; c.fillStyle = C.paper;
        c.beginPath(); c.ellipse(0, 0, 15, 11, 0, 0, 7); c.fill(); c.shadowBlur = 0;
        const wing = Math.sin(E.t * 22) * 6; c.fillStyle = "#c9c5bc"; c.beginPath(); c.ellipse(-4, wing * .4, 8, 5, -.4, 0, 7); c.fill();
        c.fillStyle = C.ink; c.beginPath(); c.arc(6, -3, 2.4, 0, 7); c.fill();
        c.fillStyle = C.seal; c.beginPath(); c.moveTo(13, -1); c.lineTo(21, 2); c.lineTo(13, 5); c.fill();
        c.restore();
        E.light(bird.x, bird.y, 70, "rgba(255,255,255,A)", .12);
        if (E.state === "play") { c.save(); c.shadowColor = "#fff"; c.shadowBlur = 16; E.text(String(E.score), E.w / 2, 46, 34, C.paper); c.restore(); }
        c.fillStyle = "#0a0a0d"; c.fillRect(0, E.h - 28, E.w, 28);
      },
    };
  };

  /* ------------------------------------------------ 10. Box Push */
  GAMES.boxes = (E) => {
    const LV = [
      ["#####", "#@  #", "# $ #", "#  .#", "#####"],
      ["######", "#    #", "# #@ #", "# $* #", "# .* #", "#    #", "######"],
      ["  ####", "###  #", "#.$  #", "### $#", "#.##.#", "# $  #", "#@ * #", "######"],
      ["#######", "#.  @ #", "#$*   #", "#  #  #", "# $ . #", "#     #", "#######"],
      [" ##### ", " #   ##", "## #$ #", "# .*. #", "#  $  #", "## @ ##", " ##### "],
      ["########", "#  ....#", "#  $$  #", "## #$# #", "#  $ @ #", "#      #", "########"],
    ];
    let lv, map, walls, goals, boxes, player, hist, cs, ox, oy, moves, tween;
    const load = (i) => {
      lv = i; const rows = LV[i]; walls = new Set(); goals = []; boxes = []; hist = []; moves = 0;
      rows.forEach((row, y) => [...row].forEach((ch, x) => { const k = x + "," + y; if (ch === "#") walls.add(k); if (ch === "." || ch === "*" || ch === "+") goals.push({ x, y }); if (ch === "$" || ch === "*") boxes.push({ x, y, px: x, py: y }); if (ch === "@" || ch === "+") player = { x, y, px: x, py: y }; }));
      map = { w: Math.max(...rows.map((r) => r.length)), h: rows.length }; layout(); tween = 1;
    };
    const layout = () => { if (!map) return; cs = Math.floor(Math.min((E.w - 20) / map.w, (E.h - 60) / map.h, 52)); ox = (E.w - cs * map.w) / 2; oy = (E.h - cs * map.h) / 2; };
    const boxAt = (x, y) => boxes.find((b) => b.x === x && b.y === y);
    const onGoal = (b) => goals.some((g) => g.x === b.x && g.y === b.y);
    const step = (dx, dy) => {
      if (tween < 1) return;
      const nx = player.x + dx, ny = player.y + dy; if (walls.has(nx + "," + ny)) { E.shake(2); return; }
      const b = boxAt(nx, ny);
      if (b) { const bx = nx + dx, by = ny + dy; if (walls.has(bx + "," + by) || boxAt(bx, by)) { E.shake(2); return; } }
      hist.push(JSON.stringify({ p: player, b: boxes })); boxes.forEach((q) => { q.px = q.x; q.py = q.y; }); player.px = player.x; player.py = player.y;
      if (b) { b.x += dx; b.y += dy; if (onGoal(b)) { E.ring(ox + (b.x + .5) * cs, oy + (b.y + .5) * cs, "#fff", cs); E.burst(ox + (b.x + .5) * cs, oy + (b.y + .5) * cs, 14, "#fff", 140, 3); } }
      player.x = nx; player.y = ny; moves++; tween = 0;
      if (boxes.every(onGoal)) {
        E.setScore(E.score + Math.max(10, 200 - moves)); E.flash(.4); E.burst(E.w / 2, E.h / 2, 90, "#fff", 280, 4);
        if (lv + 1 < LV.length) setTimeout(() => { load(lv + 1); store.set("boxes.level", lv); }, 700); else E.win("All levels done!");
      }
    };
    const undo = () => { if (!hist.length) return; const s = JSON.parse(hist.pop()); player = Object.assign(s.p, { px: s.p.x, py: s.p.y }); boxes = s.b.map((q) => Object.assign(q, { px: q.x, py: q.y })); moves = Math.max(0, moves - 1); };
    return {
      hint: "Arrow keys / WASD or swipe · Z undo · R restart level. Push every box onto a light.",
      init() { load(Math.min(store.get("boxes.level", 0), LV.length - 1)); },
      resize: layout,
      start() { load(Math.min(store.get("boxes.level", 0), LV.length - 1)); E.scoreLabel = () => "Level " + (lv + 1) + " · Score " + E.score; },
      key(k, down) {
        if (!down) return; const d = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[k];
        if (d) step(...d); else if (k === "z" || k === "Z" || k === "u") undo(); else if (k === "r" || k === "R") load(lv); else return false;
      },
      swipe(k) { step(...{ left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[k]); },
      update(dt) { tween = Math.min(1, tween + dt * 9); },
      draw(c) {
        E.bg("#1a1921", "#0c0c10");
        const k = ease(tween);
        for (let y = 0; y < map.h; y++) for (let x = 0; x < map.w; x++) {
          const X = ox + x * cs, Y = oy + y * cs;
          if (walls.has(x + "," + y)) { const g = c.createLinearGradient(X, Y, X, Y + cs); g.addColorStop(0, "#3b3a45"); g.addColorStop(1, "#24232c"); c.fillStyle = g; rr(c, X + 1, Y + 1, cs - 2, cs - 2, 6); c.fill(); c.fillStyle = "rgba(255,255,255,.07)"; c.fillRect(X + 4, Y + 3, cs - 8, 2); }
          else { c.fillStyle = "rgba(255,255,255,.03)"; c.fillRect(X, Y, cs, cs); }
        }
        goals.forEach((g) => { const X = ox + (g.x + .5) * cs, Y = oy + (g.y + .5) * cs; E.light(X, Y, cs * 1.2, "rgba(255,255,255,A)", .14 + .05 * Math.sin(E.t * 3 + g.x)); c.save(); c.strokeStyle = "rgba(244,241,234,.7)"; c.lineWidth = 2; c.shadowColor = "#fff"; c.shadowBlur = 10; c.beginPath(); c.arc(X, Y, cs * .22, 0, 7); c.stroke(); c.restore(); });
        boxes.forEach((b) => {
          const X = ox + lerp(b.px, b.x, k) * cs, Y = oy + lerp(b.py, b.y, k) * cs, on = onGoal(b);
          c.save(); c.shadowColor = on ? "#fff" : "rgba(0,0,0,.6)"; c.shadowBlur = on ? 22 : 8;
          c.fillStyle = on ? C.paper : "#8E8C94"; rr(c, X + cs * .12, Y + cs * .12, cs * .76, cs * .76, 6); c.fill(); c.restore();
          c.strokeStyle = on ? C.ink : "#5a5965"; c.lineWidth = 2; c.beginPath(); c.moveTo(X + cs * .22, Y + cs * .22); c.lineTo(X + cs * .78, Y + cs * .78); c.moveTo(X + cs * .78, Y + cs * .22); c.lineTo(X + cs * .22, Y + cs * .78); c.stroke();
        });
        const PX = ox + (lerp(player.px, player.x, k) + .5) * cs, PY = oy + (lerp(player.py, player.y, k) + .5) * cs;
        E.light(PX, PY, cs * 3, "rgba(255,250,235,A)", .14);
        c.save(); c.shadowColor = C.seal; c.shadowBlur = 16; c.fillStyle = C.seal; c.beginPath(); c.arc(PX, PY, cs * .3, 0, 7); c.fill();
        c.fillStyle = C.paper; c.beginPath(); c.arc(PX - cs * .09, PY - cs * .05, cs * .06, 0, 7); c.arc(PX + cs * .09, PY - cs * .05, cs * .06, 0, 7); c.fill(); c.restore();
        E.text("LEVEL " + (lv + 1) + " / " + LV.length + "   ·   MOVES " + moves, E.w / 2, oy - 16, 10, C.mid, "center", 700);
      },
    };
  };

  /* ------------------------------------------------ 11. Star Shooter */
  GAMES.shooter = (E) => {
    let ship, shots, foes, bolts, stars, fireT, waveT, wave, shield, keys = {}, aim;
    return {
      hint: "Move the mouse (or ← →) to fly · firing is automatic. Don't get hit.",
      init() { stars = Array.from({ length: 90 }, () => ({ x: rnd(0, E.w), y: rnd(0, E.h), z: rnd(.2, 1) })); ship = { x: E.w / 2, y: E.h - 70 }; shots = []; foes = []; bolts = []; },
      start() { this.init(); fireT = 0; waveT = 1; wave = 0; shield = 3; aim = E.w / 2; },
      move(x) { aim = x; },
      key(k, down) { keys[k] = down; if (!["left", "right"].includes(k)) return false; },
      update(dt) {
        if (keys.left) aim -= 380 * dt; if (keys.right) aim += 380 * dt; aim = clamp(aim, 16, E.w - 16);
        ship.x += (aim - ship.x) * Math.min(1, dt * 12); ship.y = E.h - 70;
        stars.forEach((s) => { s.y += (40 + 140 * s.z) * dt; if (s.y > E.h) { s.y = 0; s.x = rnd(0, E.w); } });
        fireT -= dt; if (fireT <= 0) { fireT = .16; shots.push({ x: ship.x - 7, y: ship.y - 12 }, { x: ship.x + 7, y: ship.y - 12 }); }
        shots.forEach((s) => (s.y -= 620 * dt)); shots = shots.filter((s) => s.y > -20);
        waveT -= dt;
        if (waveT <= 0 && foes.length < 3) {
          wave++; waveT = 2.2; const n = 4 + Math.min(6, wave), kind = wave % 3;
          for (let i = 0; i < n; i++) foes.push({ x: E.w * (i + 1) / (n + 1), y: -30 - i * 18, bx: E.w * (i + 1) / (n + 1), t: rnd(0, 6), hp: kind === 2 ? 3 : 1, big: kind === 2, kind, fire: rnd(1, 3) });
        }
        foes.forEach((f) => {
          f.t += dt; f.y += (f.big ? 40 : 60 + wave * 2) * dt;
          f.x = f.bx + Math.sin(f.t * (f.kind === 1 ? 2.2 : 1.2)) * (f.kind === 1 ? 70 : 30);
          f.fire -= dt; if (f.fire <= 0 && f.y > 20) { f.fire = rnd(1.6, 3.2) - Math.min(1, wave * .05); const a = Math.atan2(ship.y - f.y, ship.x - f.x); bolts.push({ x: f.x, y: f.y, vx: Math.cos(a) * 170, vy: Math.sin(a) * 170 }); }
          shots.forEach((s) => { if (!s.dead && Math.abs(s.x - f.x) < (f.big ? 20 : 14) && Math.abs(s.y - f.y) < (f.big ? 18 : 12)) { s.dead = true; f.hp--; f.hit = E.t; E.burst(s.x, s.y, 3, "#fff", 80, 2, .25);
            if (f.hp <= 0) { f.dead = true; E.burst(f.x, f.y, f.big ? 60 : 28, f.big ? C.sealHi : "#fff", f.big ? 280 : 200, 4); E.ring(f.x, f.y, f.big ? C.seal : "#fff", f.big ? 80 : 40); E.shake(f.big ? 8 : 3); E.setScore(E.score + (f.big ? 50 : 10)); } } });
          if (!f.dead && Math.hypot(f.x - ship.x, f.y - ship.y) < 22) { f.dead = true; this.hurt(); }
        });
        shots = shots.filter((s) => !s.dead); foes = foes.filter((f) => !f.dead && f.y < E.h + 40);
        bolts.forEach((b) => { b.x += b.vx * dt; b.y += b.vy * dt; if (Math.hypot(b.x - ship.x, b.y - ship.y) < 12) { b.dead = true; this.hurt(); } });
        bolts = bolts.filter((b) => !b.dead && b.y < E.h + 10 && b.y > -10 && b.x > -10 && b.x < E.w + 10);
      },
      hurt() { shield--; E.shake(10); E.flash(.35, C.seal); E.burst(ship.x, ship.y, 30, C.sealHi, 220, 3); if (shield <= 0) { E.burst(ship.x, ship.y, 90, "#fff", 320, 5); E.over("Shot down"); } },
      draw(c) {
        E.bg("#0f0f18", "#050507");
        stars.forEach((s) => { c.fillStyle = `rgba(255,255,255,${.25 + s.z * .6})`; c.fillRect(s.x, s.y, s.z * 2, s.z * 2 + (E.state === "play" ? s.z * 4 : 0)); });
        // nebula glow
        E.light(E.w * .2, E.h * .3, 200, "rgba(120,140,200,A)", .07); E.light(E.w * .85, E.h * .6, 180, "rgba(224,69,58,A)", .05);
        c.save(); c.globalCompositeOperation = "lighter";
        shots.forEach((s) => { c.fillStyle = "#fff"; c.shadowColor = "#fff"; c.shadowBlur = 12; c.fillRect(s.x - 1.5, s.y - 8, 3, 14); });
        bolts.forEach((b) => { c.fillStyle = C.sealHi; c.shadowColor = C.seal; c.shadowBlur = 14; c.beginPath(); c.arc(b.x, b.y, 4, 0, 7); c.fill(); });
        c.restore();
        foes.forEach((f) => {
          const hit = f.hit && E.t - f.hit < .08, s = f.big ? 1.6 : 1;
          c.save(); c.translate(f.x, f.y); c.scale(s, s); c.shadowColor = f.big ? C.seal : "rgba(255,255,255,.6)"; c.shadowBlur = 14;
          c.fillStyle = hit ? "#fff" : f.big ? C.seal : "#B9B6C2";
          c.beginPath(); c.moveTo(0, 10); c.lineTo(-12, -6); c.lineTo(-5, -2); c.lineTo(0, -10); c.lineTo(5, -2); c.lineTo(12, -6); c.closePath(); c.fill();
          c.fillStyle = C.ink; c.beginPath(); c.arc(0, -1, 2.5, 0, 7); c.fill(); c.restore();
        });
        // ship with engine light
        const fl = 8 + Math.sin(E.t * 40) * 3;
        c.save(); c.globalCompositeOperation = "lighter"; const g = c.createLinearGradient(0, ship.y + 8, 0, ship.y + 8 + fl * 2); g.addColorStop(0, "rgba(255,255,255,.9)"); g.addColorStop(1, "rgba(255,120,90,0)");
        c.fillStyle = g; c.beginPath(); c.moveTo(ship.x - 6, ship.y + 8); c.lineTo(ship.x, ship.y + 10 + fl * 2); c.lineTo(ship.x + 6, ship.y + 8); c.fill(); c.restore();
        E.light(ship.x, ship.y, 90, "rgba(255,255,255,A)", .12);
        c.save(); c.shadowColor = "#fff"; c.shadowBlur = 18; c.fillStyle = C.paper;
        c.beginPath(); c.moveTo(ship.x, ship.y - 16); c.lineTo(ship.x + 14, ship.y + 10); c.lineTo(ship.x, ship.y + 5); c.lineTo(ship.x - 14, ship.y + 10); c.closePath(); c.fill();
        c.fillStyle = C.seal; c.beginPath(); c.arc(ship.x, ship.y - 2, 3, 0, 7); c.fill(); c.restore();
        for (let i = 0; i < (shield || 0); i++) { c.fillStyle = C.paper; c.beginPath(); c.arc(16 + i * 14, 22, 4, 0, 7); c.fill(); }
        E.text("WAVE " + (wave || 0), E.w - 12, 22, 10, C.mid, "right", 700);
      },
    };
  };

  /* ------------------------------------------------ 12. Ink Maze (in the dark, with a lantern) */
  GAMES.maze = (E) => {
    let n, cells, cs, ox, oy, p, exit, level, tween, dark, keys = {}, holdT = 0, trail;
    const gen = (w, h) => {
      const g = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => ({ x, y, w: [1, 1, 1, 1], seen: false }))); // walls: N E S W
      const st = [g[0][0]]; g[0][0].seen = true;
      while (st.length) {
        const cc = st[st.length - 1];
        const opts = [[0, -1, 0, 2], [1, 0, 1, 3], [0, 1, 2, 0], [-1, 0, 3, 1]].filter(([dx, dy]) => { const X = cc.x + dx, Y = cc.y + dy; return X >= 0 && Y >= 0 && X < w && Y < h && !g[Y][X].seen; });
        if (!opts.length) { st.pop(); continue; }
        const [dx, dy, a, b] = opts[irnd(0, opts.length - 1)], nx = g[cc.y + dy][cc.x + dx];
        cc.w[a] = 0; nx.w[b] = 0; nx.seen = true; st.push(nx);
      }
      return g;
    };
    const build = () => { const w = 6 + level * 2, h = Math.round(w * Math.min(1.6, (E.h - 50) / (E.w - 20))); cells = gen(w, h); n = { w, h }; cs = Math.floor(Math.min((E.w - 20) / w, (E.h - 50) / h)); ox = (E.w - cs * w) / 2; oy = (E.h - cs * h) / 2 + 8; p = { x: 0, y: 0, px: 0, py: 0 }; exit = { x: w - 1, y: h - 1 }; tween = 1; trail = []; };
    const go = (dir) => {
      if (tween < 1) return false;
      const [dx, dy, wi] = { up: [0, -1, 0], right: [1, 0, 1], down: [0, 1, 2], left: [-1, 0, 3] }[dir];
      if (cells[p.y][p.x].w[wi]) { E.shake(1.5); return false; }
      trail.push({ x: p.x, y: p.y, t: E.t }); if (trail.length > 60) trail.shift();
      p.px = p.x; p.py = p.y; p.x += dx; p.y += dy; tween = 0;
      if (p.x === exit.x && p.y === exit.y) {
        E.setScore(E.score + level * 100 + Math.max(0, 60 - Math.floor(E.t - E.lvlT)) * 5);
        E.flash(.5); E.burst(ox + (p.x + .5) * cs, oy + (p.y + .5) * cs, 80, "#fff", 260, 4);
        setTimeout(() => { level++; build(); E.lvlT = E.t; }, 500);
      }
      return true;
    };
    return {
      hint: "Arrow keys / WASD (hold to run) or swipe. Your lantern only lights what is near. Find the light.",
      init() { level = 1; build(); },
      resize() {},
      start() { level = 1; build(); E.lvlT = E.t; E.scoreLabel = () => "Level " + level + " · Score " + E.score; },
      key(k, down) { if (["up", "down", "left", "right"].includes(k)) { if (down && !keys[k]) { go(k); holdT = .22; } keys[k] = down; } else return false; },
      swipe(d) { let k = 0; const run = () => { if (go(d) && k++ < 30) setTimeout(run, 70); }; run(); },
      update(dt) {
        tween = Math.min(1, tween + dt * 12);
        holdT -= dt; if (holdT <= 0) { for (const k of ["up", "down", "left", "right"]) if (keys[k]) { if (go(k)) break; } holdT = .085; }
      },
      draw(c) {
        E.bg("#16151c", "#0a0a0d");
        const k = ease(tween), PX = ox + (lerp(p.px, p.x, k) + .5) * cs, PY = oy + (lerp(p.py, p.y, k) + .5) * cs;
        // maze walls
        c.save(); c.strokeStyle = C.paper; c.lineWidth = Math.max(2, cs * .14); c.lineCap = "round"; c.shadowColor = "#fff"; c.shadowBlur = 8;
        c.beginPath();
        cells.forEach((row) => row.forEach((q) => { const X = ox + q.x * cs, Y = oy + q.y * cs;
          if (q.w[0]) { c.moveTo(X, Y); c.lineTo(X + cs, Y); } if (q.w[3]) { c.moveTo(X, Y); c.lineTo(X, Y + cs); }
          if (q.y === n.h - 1 && q.w[2]) { c.moveTo(X, Y + cs); c.lineTo(X + cs, Y + cs); } if (q.x === n.w - 1 && q.w[1]) { c.moveTo(X + cs, Y); c.lineTo(X + cs, Y + cs); } }));
        c.stroke(); c.restore();
        // breadcrumbs
        trail.forEach((t) => { const a = clamp(1 - (E.t - t.t) / 8, 0, .5); c.fillStyle = `rgba(224,69,58,${a})`; c.beginPath(); c.arc(ox + (t.x + .5) * cs, oy + (t.y + .5) * cs, cs * .08, 0, 7); c.fill(); });
        // exit beacon
        const EX = ox + (exit.x + .5) * cs, EY = oy + (exit.y + .5) * cs;
        // darkness with a lantern hole and the exit's own glow
        if (!dark) dark = document.createElement("canvas");
        if (dark.width !== cv.width || dark.height !== cv.height) { dark.width = cv.width; dark.height = cv.height; }
        const d = dark.getContext("2d"); d.globalCompositeOperation = "source-over"; d.setTransform(dpr, 0, 0, dpr, 0, 0); d.clearRect(0, 0, E.w, E.h);
        d.fillStyle = "rgba(6,6,9,.97)"; d.fillRect(0, 0, E.w, E.h);
        d.globalCompositeOperation = "destination-out";
        const R = cs * (3.2 + .15 * Math.sin(E.t * 9) + .1 * Math.sin(E.t * 23));
        const g = d.createRadialGradient(PX, PY, R * .2, PX, PY, R); g.addColorStop(0, "rgba(0,0,0,1)"); g.addColorStop(1, "rgba(0,0,0,0)"); d.fillStyle = g; d.fillRect(PX - R, PY - R, R * 2, R * 2);
        const g2 = d.createRadialGradient(EX, EY, 0, EX, EY, cs * 1.6); g2.addColorStop(0, "rgba(0,0,0,.9)"); g2.addColorStop(1, "rgba(0,0,0,0)"); d.fillStyle = g2; d.fillRect(EX - cs * 2, EY - cs * 2, cs * 4, cs * 4);
        c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(dark, 0, 0); c.restore();
        E.light(PX, PY, R * 1.2, "rgba(255,214,150,A)", .22);
        E.light(EX, EY, cs * 2.4, "rgba(255,255,255,A)", .35 + .1 * Math.sin(E.t * 4));
        c.save(); c.shadowColor = "#fff"; c.shadowBlur = 20; c.fillStyle = "#fff"; c.beginPath(); c.arc(EX, EY, cs * .2 * (1 + .2 * Math.sin(E.t * 5)), 0, 7); c.fill();
        c.shadowColor = "rgba(255,200,120,1)"; c.fillStyle = "#FFE3B0"; c.beginPath(); c.arc(PX, PY, cs * .26, 0, 7); c.fill(); c.restore();
        E.text("LEVEL " + level, E.w / 2, 16, 10, C.mid, "center", 700);
      },
    };
  };

  window.InkGames = { open, close, list: Object.keys(GAMES) };
})();
