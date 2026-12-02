/* Ink Bot's face and feelings.
   - 81 faces after the doodle sheets: tiny dot eyes, small mouths, blush ticks, tears and marks, drawn in ink.
     A change of face squashes and springs back (a quick "boing"), so faces morph with a bounce.
   - The eyes look the way the pointer last went (not when angry); dot eyes blink now and then.
   - The feelings (InkMood) choose which face: what you say, the mood Google tags its answer with,
     music, recording, idle time, petting, and a mood that builds up and fades. Each feeling has
     several faces and picks one at random, and now and then Ink Bot pulls a random silly face. */
(function () {
  "use strict";
  const svg = document.getElementById("face");
  const panel = document.getElementById("face-panel");
  if (!svg) return;
  const NS = "http://www.w3.org/2000/svg";
  const mk = (tag, cls, parent) => { const e = document.createElementNS(NS, tag); if (cls) e.setAttribute("class", cls); (parent || svg).appendChild(e); return e; };

  /* ------------------------------------------------------------ drawing kit (a 120 x 60 box) */
  const d = (x, y, r) => `<circle class="k" cx="${x}" cy="${y}" r="${(r || 3.4) * 1.6}"/>`;
  const o = (x, y, r) => `<circle class="s" cx="${x}" cy="${y}" r="${r}"/>`;
  const S = (p) => `<path class="s" d="${p}"/>`;          // ink line
  const T = (p) => `<path class="t" d="${p}"/>`;          // thin line
  const K = (p) => `<path class="k" d="${p}"/>`;          // ink shape
  const P = (p) => `<path class="p" d="${p}"/>`;          // paper (tongue, teeth, shine)
  const G = (p) => `<path class="g" d="${p}"/>`;          // grey
  const D = (y, dx) => d(60 - (dx || 30), y || 14) + d(60 + (dx || 30), y || 14);
  const arcU = (x, y, w) => `M${x - w} ${y}q${w} ${w * 1.3} ${w * 2} 0`;      // U
  const arcN = (x, y, w) => `M${x - w} ${y}q${w} ${-w * 1.3} ${w * 2} 0`;     // ∩
  const heart = (x, y, s) => `M${x} ${y + 5 * s}C${x - 9 * s} ${y - 1 * s} ${x - 5 * s} ${y - 8 * s} ${x} ${y - 3 * s}C${x + 5 * s} ${y - 8 * s} ${x + 9 * s} ${y - 1 * s} ${x} ${y + 5 * s}Z`;
  const spiral = (x, y) => { let p = ""; for (let i = 0; i <= 26; i++) { const a = i / 26 * Math.PI * 4, r = 1 + i * .26; p += (i ? "L" : "M") + (x + r * Math.cos(a)).toFixed(1) + " " + (y + r * Math.sin(a)).toFixed(1); } return p; };
  const teeth = (x0, x1, y0, y1, n) => { let p = ""; for (let i = 1; i < n; i++) { const x = x0 + (x1 - x0) * i / n; p += `M${x} ${y0}V${y1}`; } return p; };
  const capsule = (x, y, w, h) => `M${x + h / 2} ${y}h${w - h}a${h / 2} ${h / 2} 0 0 1 0 ${h}h${-(w - h)}a${h / 2} ${h / 2} 0 0 1 0 ${-h}z`;

  /* ------------------------------------------------------------ 81 faces: little doodle kit (same 120 x 60 box) */
  const E = (y, dx, r) => d(60 - (dx || 24), y || 14, r || 3) + d(60 + (dx || 24), y || 14, r || 3);   // tiny dot eyes
  const BL = T("M22 23l-3 6M29 23l-3 6M94 23l-3 6M101 23l-3 6");                        // blush ticks " "
  const gt = (x, y) => `M${x - 5} ${y - 6}l9 6-9 6`;                                         // >
  const lt = (x, y) => `M${x + 5} ${y - 6}l-9 6 9 6`;                                        // <
  const up = (x, y) => arcN(x, y + 3, 7);                                                    // ^ (happy, closed)
  const dn = (x, y) => arcU(x, y - 3, 7);                                                    // ‿ (closed, calm)
  const ln = (x, y) => `M${x - 7} ${y}h14`;                                                  // -
  const xx = (x, y) => `M${x - 5} ${y - 5}l10 10m0-10l-10 10`;                               // x
  const tt = (x, y) => `M${x - 7} ${y - 5}h14M${x} ${y - 5}v11`;                             // T
  const star = (x, y, r) => { let p = ""; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * .45 : r; p += (i ? "L" : "M") + (x + q * Math.cos(a)).toFixed(1) + " " + (y + q * Math.sin(a)).toFixed(1); } return p + "Z"; };
  const ring = (x, y, rx, ry) => `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`;
  const big = (x, y) => `<circle class="k" cx="${x}" cy="${y}" r="7"/><circle class="p" cx="${x + 2.5}" cy="${y - 2.5}" r="2.6"/>`;   // sparkly eye (circles, so it can blink)
  const wide = (x, y) => o(x, y, 6.5) + d(x, y + 1, 1.7);                                     // wide-open ring eye
  const tear = (x, y) => K(`M${x} ${y}q-5 8 0 11q5-3 0-11z`);                                // tear drop
  const sweat = (x, y) => T(`M${x} ${y}q-5 8 0 11q5-3 0-11z`);                               // sweat drop
  const bang = (x, y) => S(`M${x} ${y}v7`) + d(x, y + 12, 1.2);                               // !
  const ask = (x, y) => S(`M${x - 4} ${y + 1}q0-5 4.5-5q4.5 0 4.5 4.5q0 3.5-4.5 4.5v2.5`) + d(x + .5, y + 13, 1.2);   // ?
  const vein = (x, y) => T(`M${x - 6} ${y - 6}q0 5 5 5M${x + 6} ${y - 6}q0 5-5 5M${x - 6} ${y + 6}q0-5 5-5M${x + 6} ${y + 6}q0-5-5-5`);
  const swirl = (x, y) => { let p = ""; for (let i = 0; i <= 30; i++) { const a = i / 30 * Math.PI * 3.4, r = 1.2 + i * .32; p += (i ? "L" : "M") + (x + r * Math.cos(a)).toFixed(1) + " " + (y + r * Math.sin(a)).toFixed(1); } return p; };   // @ (dizzy)
  const zz = (x, y, s) => T(`M${x} ${y}h${6 * s}l${-6 * s} ${7 * s}h${6 * s}`);
  // mouths
  const mU = S(arcU(60, 26, 7)), mUw = S(arcU(60, 25, 10)), mN = S(arcN(60, 34, 7)), mFlat = S("M53 30h14");
  const mD = K("M49 24h22q0 14-11 14q-11 0-11-14z"), mDs = K("M53 25h14q0 9-7 9q-7 0-7-9z");
  const mO = S(ring(60, 30, 4.5, 5)), mOf = K(ring(60, 31, 6, 7)), mOs = K(ring(60, 30, 3.5, 3.5));
  const mWavy = S("M45 31q3.75-6 7.5 0t7.5 0t7.5 0t7.5 0"), mW = S("M47 26q6.5 9 13 0q6.5 9 13 0");
  const m3 = S("M57 21q8 0 8 4.5q0 4.5-6 4.5q6 0 6 4.5q0 4.5-8 4.5");
  const mTongue = S("M47 25q13 9 26 0") + K("M59 29.5h11v5a5.5 5.5 0 0 1-11 0z");
  const mTeeth = S(capsule(42, 22, 36, 14)) + T(teeth(42, 78, 22, 36, 4));
  const mGrit = S(capsule(44, 23, 32, 12)) + T("M48 29l4-3 4 6 4-6 4 6 4-6 4 3");
  const mSmirk = S("M50 30q10 5 19-5"), mSide = S("M58 31q7 1 11-4");
  const mPig = S(ring(60, 30, 11, 7.5)) + d(55, 30, 1.5) + d(65, 30, 1.5);
  const mShout = K("M47 23h26l-5 15h-16z"), mYawn = S(ring(60, 32, 7, 9)), mPout = S("M54 33q6-6 12 0");
  const mCat = mW + T("M14 26h12M16 33l10-3M94 26h12M94 30l10 3");

  // each face: [eyes, mouth]; eyes are blinked when they are plain dots. Extras (blush, tears, marks) sit with the mouth.
  const FACES = [
    /* 1 smile + blush */        [E(), mU + BL],
    /* 2 calm smile */           [E(), mU],
    /* 3 open D + blush */       [E(), mD + BL],
    /* 4 ^ ^ laugh */            [S(up(36, 14) + up(84, 14)), mD + BL],
    /* 5 > < laugh */            [S(gt(36, 14) + lt(84, 14)), mD + BL],
    /* 6 ^ ^ smile */            [S(up(36, 14) + up(84, 14)), mU + BL],
    /* 7 closed, calm */         [S(dn(36, 14) + dn(84, 14)), mU],
    /* 8 cat ω + blush */        [E(), mW + BL],
    /* 9 cat ω + whiskers */     [E(14, 22), mCat],
    /* 10 ^ ^ ω */               [S(up(36, 14) + up(84, 14)), mW + BL],
    /* 11 tongue out */          [E(), mTongue],
    /* 12 > < tongue */          [S(gt(36, 14) + lt(84, 14)), mTongue + BL],
    /* 13 wink tongue */         [d(36, 14, 3) + S(lt(84, 14)), mTongue],
    /* 14 wink ^ smile */        [d(36, 14, 3) + S(up(84, 14)), mU + BL],
    /* 15 wink open D */         [d(36, 14, 3) + S(lt(84, 14)), mDs + BL],
    /* 16 wink kiss + heart */   [d(36, 14, 3) + S(lt(84, 14)), m3 + K(heart(80, 30, .85))],
    /* 17 heart eyes D */        [K(heart(36, 13, 1.35) + heart(84, 13, 1.35)), mDs],
    /* 18 heart eyes smile */    [K(heart(36, 13, 1.35) + heart(84, 13, 1.35)), mU + BL],
    /* 19 closed kiss + heart */ [S(dn(36, 14) + dn(84, 14)), m3 + K(heart(100, 2, .8)) + BL],
    /* 20 kiss + blush */        [E(), m3 + BL],
    /* 21 star eyes D */         [K(star(34, 12, 11) + star(86, 12, 11)), mD],
    /* 22 star eyes teeth */     [K(star(34, 12, 11) + star(86, 12, 11)), mTeeth],
    /* 23 shades + sparkle */    [K(capsule(18, 8, 34, 11) + capsule(68, 8, 34, 11)) + S("M52 12h16"), S("M50 35q10 5 19-5") + K(star(108, 6, 7))],
    /* 24 shades, cool */        [K(capsule(18, 8, 34, 11) + capsule(68, 8, 34, 11)) + S("M52 12h16"), mFlat],
    /* 25 ^ ^ teeth grin */      [S(up(36, 14) + up(84, 14)), mTeeth],
    /* 26 big teeth grin */      [E(), mTeeth + BL],
    /* 27 sparkly smile */       [big(36, 14) + big(84, 14), mU],
    /* 28 sparkly o */           [big(36, 14) + big(84, 14), mOs + BL],
    /* 29 sparkly wobble */      [big(36, 14) + big(84, 14), S("M53 31q3.5-4 7 0t7 0") + BL],
    /* 30 brows up, hi! */       [E(16) + S("M28 4l10-2M82 2l10 2"), mDs],
    /* 31 smile + heart */       [E(), mUw + K(heart(104, 2, .8))],
    /* 32 happy tears */         [S(up(36, 14) + up(84, 14)), mD + tear(22, 20) + tear(98, 20)],
    /* 33 pig nose */            [E(12, 26), mPig + BL],
    /* 34 ^ ^ pig nose */        [S(up(34, 12) + up(86, 12)), mPig],
    /* 35 closed, proud */       [S(dn(36, 14) + dn(84, 14)), mUw + K(star(106, 2, 7))],
    /* 36 smug lines */          [S(ln(36, 14) + ln(84, 14)), mSmirk],
    /* 37 small frown */         [E(), mN],
    /* 38 worried frown */       [E(16) + S("M28 9l12-5M92 9l-12-5"), mN],
    /* 39 wavy + sweat */        [E(), mWavy + sweat(104, 0)],
    /* 40 T T */                 [S(tt(36, 14) + tt(84, 14)), mN],
    /* 41 streaming tears */     [S(arcN(36, 14, 7) + arcN(84, 14, 7)), mWavy + T("M36 18q-4 6 0 12t0 12M84 18q4 6 0 12t0 12")],
    /* 42 wailing */             [S(gt(36, 14) + lt(84, 14)), mOf + tear(22, 20) + tear(98, 20)],
    /* 43 sparkly + tear */      [big(36, 14) + big(84, 14), mN + tear(26, 22)],
    /* 44 one tear */            [E(), mFlat + tear(84, 22)],
    /* 45 half-lid frown */      [S(ln(36, 11) + ln(84, 11)) + d(36, 16, 2.4) + d(84, 16, 2.4), mN],
    /* 46 sweat, oh no */        [E(), mOs + sweat(104, 0) + BL],
    /* 47 > < wobble sweat */    [S(gt(36, 14) + lt(84, 14)), mWavy + sweat(106, 0)],
    /* 48 worried wavy */        [E(16) + S("M28 9l12-5M92 9l-12-5"), mWavy],
    /* 49 angry frown */         [E(16) + S("M26 4l14 7M94 4l-14 7"), mN],
    /* 50 angry grit */          [E(16) + S("M26 4l14 7M94 4l-14 7"), mGrit],
    /* 51 > < fuming */          [S(gt(36, 14) + lt(84, 14)), mWavy + vein(106, 2)],
    /* 52 shouting */            [E(16) + S("M26 4l14 7M94 4l-14 7"), mShout],
    /* 53 pout, puffed */        [E(), mPout + T("M18 22q-5 5 0 10M102 22q5 5 0 10")],
    /* 54 side-eye */            [S(ln(36, 11) + ln(84, 11)) + d(41, 16, 2.4) + d(89, 16, 2.4), mFlat],
    /* 55 side-eye frown */      [S(ln(36, 11) + ln(84, 11)) + d(31, 16, 2.4) + d(79, 16, 2.4), mSide],
    /* 56 one brow up */         [E(16) + S("M28 8h12M80 3l12 4"), mSide],
    /* 57 hmph */                [S(dn(36, 12) + dn(84, 12)), mPout + T("M100 22l8-2M100 28l8 2")],
    /* 58 wide O */              [wide(36, 14) + wide(84, 14), mO],
    /* 59 gasp */                [E(), mOf],
    /* 60 wide awake */          [wide(36, 14) + wide(84, 14), mFlat],
    /* 61 ! */                   [E(16), mOs + bang(104, -2)],
    /* 62 shocked brows */       [wide(36, 16) + wide(84, 16) + S("M28 3l10-2M82 1l10 2"), mOf],
    /* 63 !o! */                 [E(16), mO + T("M20 4l3 6M100 4l-3 6M60 -2v5")],
    /* 64 looking up */          [d(40, 10, 3) + d(88, 10, 3), mSide],
    /* 65 hmm ? */               [E(), mWavy],
    /* 66 ask ? */               [E(16), mOs + ask(104, -2)],
    /* 67 big+small eye */       [o(36, 14, 6.5) + d(36, 15, 1.7) + d(84, 14, 2.4), S("M52 31q4-4 8 0t8 0")],
    /* 68 curious o */           [E(14, 22, 3.4), mOs],
    /* 69 spiral eyes */         [T(swirl(36, 13) + swirl(84, 13)), mWavy],
    /* 70 x x */                 [S(xx(36, 14) + xx(84, 14)), mFlat],
    /* 71 spiral o */            [T(swirl(36, 13) + swirl(84, 13)), mO],
    /* 72 x x tongue */          [S(xx(36, 14) + xx(84, 14)), mTongue],
    /* 73 asleep */              [S(dn(36, 16) + dn(84, 16)), mOs],
    /* 74 drooling */            [S(dn(36, 16) + dn(84, 16)), S(arcU(56, 27, 6)) + K("M62 30q-3 6 0 9q3-3 0-9z")],
    /* 75 yawn */                [S(ln(36, 12) + ln(84, 12)), mYawn],
    /* 76 - - sleepy */          [S(ln(36, 14) + ln(84, 14)), mFlat],
    /* 77 droopy smile */        [S(ln(36, 11) + ln(84, 11)) + d(36, 16, 2.4) + d(84, 16, 2.4), mU],
    /* 78 determined */          [E(16) + S("M26 6h14M80 6h14"), mFlat],
    /* 79 singing */             [E(), mDs + T("M100 6v-6l6 2")],
    /* 80 closed, singing */     [S(dn(36, 14) + dn(84, 14)), mOf],
    /* 81 = = bored */           [S("M28 11h16M28 18h16M76 11h16M76 18h16"), mFlat],
  ];
  // every face with open eyes blinks (dot, ring and sparkly eyes); lids, brows and closed eyes stay put
  const BLINKS = new Set([1,2,3,8,9,11,13,14,15,16,20,26,27,28,29,30,31,33,37,38,39,43,44,45,46,48,49,50,52,53,54,55,56,58,59,60,61,62,63,64,65,66,67,68,77,78,79]);

  // feelings -> faces (numbers above); one is picked at random each time
  const MOODS = {
    neutral: [2, 8, 68, 1, 65], content: [1, 2, 6, 7, 8, 10], happy: [1, 3, 4, 6, 26, 31, 33, 27],
    laugh: [4, 5, 25, 32, 12, 26, 34], love: [17, 18, 19, 20, 31, 16], proud: [23, 24, 35, 36, 21],
    bored: [81, 76, 54, 45, 24], scolded: [39, 46, 47, 48, 38], angry: [49, 50, 51, 52],
    sulky: [53, 54, 55, 56, 57], sad: [37, 38, 44, 45, 29], cry: [40, 41, 42, 43],
    surprised: [58, 59, 61, 62, 63], thinking: [64, 56, 65, 54], curious: [68, 9, 28, 66, 64, 61],
    sleepy: [75, 76, 77, 45], sleeping: [73, 74, 7], dizzy: [69, 70, 71, 72], shy: [10, 19, 20, 6, 53],
    wink: [13, 14, 15, 16], excited: [21, 22, 5, 12, 11, 3, 30], confused: [65, 67, 56, 47, 29],
    listening: [7, 80, 79, 10, 8],
    pleading: [27, 28, 29, 43], lonely: [43, 44, 37, 45, 29], greet: [30, 3, 15, 4, 31], focused: [78, 60, 24, 64, 54], recording: [79, 80, 59, 60], calm: [7, 2, 6, 77],
  };
  const NOFOLLOW = new Set(["angry", "scolded", "sulky", "sleeping"]);

  /* ------------------------------------------------------------ the face on the panel */
  // Halftone LED screen: the face is printed as dots, big where the ink is solid and shrinking
  // towards the edges (like a halftone photo). The filter multiplies a softened copy of the face by a
  // tiled dot gradient and thresholds it, so every dot's size follows how much ink is under it.
  const dotTile = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"><defs><radialGradient id="r"><stop offset="0" stop-color="#fff" stop-opacity="1"/>' +
    '<stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><circle cx="2.5" cy="2.5" r="2.5" fill="url(#r)"/></svg>');
  const defs = mk("defs");
  defs.innerHTML =
    '<filter id="halftone" filterUnits="userSpaceOnUse" x="0" y="0" width="320" height="120" color-interpolation-filters="sRGB">' +
    '<feColorMatrix in="SourceGraphic" type="luminanceToAlpha" result="lum"/>' +       // white ink = 1, paper (black) = 0
    '<feGaussianBlur in="lum" stdDeviation="1.1" result="soft"/>' +
    `<feImage href="${dotTile}" x="0" y="0" width="5" height="5" result="tile"/><feTile in="tile" result="dots"/>` +
    '<feComposite in="soft" in2="dots" operator="arithmetic" k1="1.45" k2="0" k3="0" k4="0" result="mix"/>' +
    '<feComponentTransfer in="mix" result="cut"><feFuncA type="discrete" tableValues="0 0 1 1"/></feComponentTransfer>' +
    '<feFlood class="ink-flood" result="ink"/><feComposite in="ink" in2="cut" operator="in"/></filter>';
  // the SVG only measures the faces (it is never shown); the dots are drawn on a canvas below,
  // because an SVG filter redrawn 60 times a second made the whole window sluggish
  const art = mk("g");
  svg.style.visibility = "hidden";
  const dotCv = document.createElement("canvas"); dotCv.className = "face-dots"; panel.insertBefore(dotCv, panel.firstChild);
  const dctx = dotCv.getContext("2d");
  // the LED grid: 64 dots across (one every 5 units); as many rows as the screen's shape allows,
  // so the dots fill the whole screen. VH = the screen's height in units (width is always 320).
  const GW = 64, CELL = 5; let GH = 24, VH = 120;
  const off = document.createElement("canvas"); off.width = GW * 2; off.height = GH * 2;   // 2 samples per dot each way
  function fitGrid() {
    const r = panel.getBoundingClientRect(); if (!r.width) return;
    const vh = Math.max(60, Math.min(160, 320 * r.height / r.width)), gh = Math.ceil(vh / CELL);
    if (gh !== GH) { GH = gh; off.height = GH * 2; }
    VH = vh;
  }
  const octx = off.getContext("2d", { willReadFrequently: true });
  const parseOps = (markup) => {
    const doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, "image/svg+xml");
    return [...doc.documentElement.children].map((el) => {
      const cls = el.getAttribute("class") || "k";
      if (el.tagName === "circle") return { cls, c: [+el.getAttribute("cx"), +el.getAttribute("cy"), +el.getAttribute("r")] };
      return { cls, p: new Path2D(el.getAttribute("d") || "") };
    });
  };
  let eyeOps = [], mouthOps = [], eyeBox = { cy: 14 };
  function drawOps(c, ops) {
    ops.forEach((o) => {
      const fill = o.cls === "k" ? "#fff" : o.cls === "p" ? "#000" : o.cls === "g" ? "#777" : null;
      c.lineWidth = o.cls === "t" ? 3.2 : 4.4;
      if (o.c) { c.beginPath(); c.arc(o.c[0], o.c[1], o.c[2], 0, 7); if (fill) { c.fillStyle = fill; c.fill(); } else { c.strokeStyle = "#fff"; c.stroke(); } }
      else if (fill) { c.fillStyle = fill; c.fill(o.p); } else { c.strokeStyle = "#fff"; c.stroke(o.p); }
    });
  }
  const root = mk("g", null, art);      // gaze offset, bob, squash
  const fc = mk("g", null, root);       // current face
  const eyesG = mk("g", null, fc), mouthG = mk("g", null, fc);
  const extra = {
    dots: [0, 1, 2].map(() => mk("circle", "f-fill", art)),
    zzz: mk("text", "f-fill", art), q: mk("text", "f-fill", art), sweat: mk("path", "f-thin", art),
    notes: [0, 1].map(() => mk("text", "f-fill", art)),
  };
  extra.zzz.textContent = "z Z"; extra.q.textContent = "?";
  extra.notes[0].textContent = "♪"; extra.notes[1].textContent = "♫";
  [extra.zzz, extra.q, ...extra.notes].forEach((t) => { t.setAttribute("font-family", "Montserrat, -apple-system, sans-serif"); t.setAttribute("font-weight", "800"); });
  const OVER = { thinking: { dots: 1 }, sleeping: { zzz: 1 }, confused: { q: 1 }, scolded: { sweat: 1 }, listening: { notes: 1 } };
  const ov = { dots: 0, zzz: 0, q: 0, sweat: 0, notes: 0 }, ovT = Object.assign({}, ov);

  let expr = "neutral", faceNo = 2, holdTimer = null, swapAt = -1, pendingFace = null;
  let mouse = { gx: 0, gy: 0 }, gaze = { x: 0, y: 0 };
  let blinkUntil = 0, nextBlink = performance.now() + 2500, music = 0, nod = 0;
  let scare = { ax: 0, ay: 0, fear: 0 };
  // push-back feel: while the face roams, its eyes and mouth trail behind the motion, then spring past and settle
  const push = { x: 0, y: 0, vx: 0, vy: 0, pvx: 0, pvy: 0 }, PUSH_W = 24, PUSH_Z = .5, PUSH_MAX = 9;

  // where the face is drawn and how big it is (in its own 120 x 60 box), so it can be centred and kept on screen
  let fb = { cx: 60, cy: 28, w: 80, h: 40 };
  let clockOn = false;   // alarm readout owns the screen; declared early so show/paint can guard on it
  function paint(n) {
    if (clockOn) return;
    const f = FACES[n - 1] || ["", ""];        // 0 = nothing (a dark screen)
    eyesG.innerHTML = f[0]; mouthG.innerHTML = f[1];
    faceNo = n;
    eyeOps = parseOps(f[0]); mouthOps = parseOps(f[1]);
    try { const b = fc.getBBox(); if (b.width) fb = { cx: b.x + b.width / 2, cy: b.y + b.height / 2, w: b.width, h: b.height }; } catch (e) {}
    try { const e = eyesG.getBBox(); eyeBox = { cy: e.y + e.height / 2 }; } catch (e) {}
  }
  // the face wanders around its screen: a new spot every few seconds, nudged the way the eyes look
  const SC = 2.28;   // the 81 little faces are drawn smaller in their box, so 1.2 x the old 1.9 gives the old faces' size and dot weight on screen
  let pos = { x: 160, y: 60, vx: 0, vy: 0 }, aim = { x: 160, y: 60 }, aimAt = 0, fitAt = 0;
  // change to face n with a squash-and-spring "boing"
  function morph(n) {
    if (n === faceNo && swapAt < 0) return;
    pendingFace = n;
    if (swapAt < 0 || performance.now() - swapAt > 90) swapAt = performance.now();
  }
  function show(name, holdMs, after) {
    if (clockOn) return;
    const list = MOODS[name]; if (!list) return;
    expr = name;
    let n = list[Math.floor(Math.random() * list.length)];
    if (n === faceNo && list.length > 1) n = list[(list.indexOf(n) + 1) % list.length];
    morph(n);
    Object.keys(ovT).forEach((k) => (ovT[k] = (OVER[name] && OVER[name][k]) || 0));
    clearTimeout(holdTimer);
    if (holdMs) holdTimer = setTimeout(() => (after ? after() : InkMood.settle()), holdMs);
  }
  // just for fun: any of the 81 faces for a moment
  function silly(ms) {
    morph(1 + Math.floor(Math.random() * FACES.length));
    Object.keys(ovT).forEach((k) => (ovT[k] = 0));
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => InkMood.settle(), ms || 1600);
  }

  const set = (e, a) => { for (const k in a) e.setAttribute(k, a[k]); };
  let last = performance.now();
  function frame(t) {
    requestAnimationFrame(frame);
    const dt = Math.min(50, t - last); last = t;
    // squash, swap, spring back
    let sx = 1, sy = 1;
    if (swapAt >= 0) {
      const e = t - swapAt;
      if (e < 90) { const k = e / 90; sy = 1 - .85 * k; sx = 1 + .12 * k; }
      else {
        if (pendingFace) { paint(pendingFace); pendingFace = null; }
        const k = Math.min(1, (e - 90) / 260), back = 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
        sy = .15 + .85 * back; sx = 1.12 - .12 * back;
        if (k >= 1) swapAt = -1;
      }
    }
    // gaze: the way the pointer last went
    const follow = !NOFOLLOW.has(expr);
    gaze.x += ((follow ? mouse.gx : 0) - gaze.x) * .12;
    gaze.y += ((follow ? mouse.gy : 0) - gaze.y) * .12;
    // blink plain dot eyes
    if (BLINKS.has(faceNo) && expr !== "sleeping" && t > nextBlink) { blinkUntil = t + 120; nextBlink = t + (Math.random() < .2 ? 280 : 2400 + Math.random() * 4000); }
    const blinking = t < blinkUntil;
    // breathing, bouncing to music
    nod += (music * 6 - nod) * .3;
    const slow = expr === "sleeping" || expr === "sleepy";
    const bob = (slow ? 1.4 : .7) * Math.sin(t / (slow ? 900 : 480));
    const shake = expr === "angry" ? Math.sin(t / 40) * 1.2 : expr === "dizzy" ? Math.sin(t / 120) * 3 : 0;
    scare.ax += (0 - scare.ax) * Math.min(1, .12 * dt / 16.7);
    scare.ay += (0 - scare.ay) * Math.min(1, .12 * dt / 16.7);
    scare.fear += (0 - scare.fear) * Math.min(1, .06 * dt / 16.7);
    if (scare.fear < 0.04) scare.fear = 0;
    // roam: keep the whole face inside the screen
    if (t > (fitAt || 0)) { fitGrid(); fitAt = t + 500; }
    const sc = Math.min(SC, (VH - 14) / Math.max(20, fb.h));         // a short screen gets a slightly smaller face
    const hw = fb.w * sc / 2 + 12, hh = fb.h * sc / 2 + 7, mid = VH / 2;
    const minX = Math.min(160, hw), maxX = Math.max(160, 320 - hw), minY = Math.min(mid, hh), maxY = Math.max(mid, VH - hh);
    if (t > aimAt) {
      const calm = expr === "sleeping" || expr === "sleepy" || expr === "thinking";
      aim = calm ? { x: 160, y: mid } : { x: minX + Math.random() * (maxX - minX), y: minY + Math.random() * (maxY - minY) };
      aimAt = t + 2500 + Math.random() * 4500;
    }
    const tx = Math.max(minX, Math.min(maxX, aim.x + gaze.x * 40)), ty = Math.max(minY, Math.min(maxY, aim.y + gaze.y * 18));
    pos.vx = (pos.vx + (tx - pos.x) * .006 * dt / 16.7) * .9; pos.vy = (pos.vy + (ty - pos.y) * .006 * dt / 16.7) * .9;
    pos.x += pos.vx; pos.y += pos.vy;
    {  // spring-damped lag (about 1-2 dots), opposite the way the face is moving; ~0.3 s to settle
      // trail behind while moving (speed) and while speeding up; slowing down throws the features a little forward
      const f = 16.7 / Math.max(1, dt), ax = (pos.vx - push.pvx) * f, ay = (pos.vy - push.pvy) * f; push.pvx = pos.vx; push.pvy = pos.vy;
      const gx = Math.max(-PUSH_MAX, Math.min(PUSH_MAX, -pos.vx * 3 - ax * (ax * pos.vx < 0 ? 110 : 40))), gy = Math.max(-6, Math.min(6, -pos.vy * 3 - ay * (ay * pos.vy < 0 ? 110 : 40)));   // less up/down: the screen is short
      for (let i = 0, h = dt / 4000; i < 4; i++) {
        push.vx += (PUSH_W * PUSH_W * (gx - push.x) - 2 * PUSH_Z * PUSH_W * push.vx) * h; push.x += push.vx * h;
        push.vy += (PUSH_W * PUSH_W * (gy - push.y) - 2 * PUSH_Z * PUSH_W * push.vy) * h; push.y += push.vy * h;
      }
    }
    pos.x = Math.max(minX, Math.min(maxX, pos.x)); pos.y = Math.max(minY, Math.min(maxY, pos.y));   // never off the screen
    const cx = pos.x + gaze.x * 4 + shake + scare.ax, cy = pos.y + gaze.y * 3 + bob + nod + scare.ay;
    Object.keys(ov).forEach((k) => (ov[k] += (ovT[k] - ov[k]) * .12));
    // 1. draw the face in white on black, small (one pixel = 2.5 units)
    const o = octx;
    o.setTransform(1, 0, 0, 1, 0, 0); o.globalAlpha = 1; o.fillStyle = "#000"; o.fillRect(0, 0, off.width, off.height);
    o.setTransform(.4, 0, 0, .4, 0, 0); o.lineCap = o.lineJoin = "round";
    if (saving) { drawScene(o, t); dots(t); return; }      // screen saver: four quiet days, in the same LED dots
    o.save();
    o.translate(cx, cy);
    o.save(); o.translate(push.x * .55, push.y * .55); o.scale(sc * sx, sc * sy); o.translate(-fb.cx, -fb.cy); drawOps(o, mouthOps); o.restore();
    o.translate(push.x, push.y); o.scale(sc * sx, sc * sy); o.translate(-fb.cx, -fb.cy);
    if (blinking) eyeOps.forEach((q) => { if (!q.c) return drawOps(o, [q]); o.save(); o.translate(0, q.c[1]); o.scale(1, .12); o.translate(0, -q.c[1]); drawOps(o, [q]); o.restore(); });   // each round eye shuts on its own line
    else drawOps(o, eyeOps);
    o.restore();
    // overlays: thinking dots, zzz, ?, sweat, notes
    o.fillStyle = o.strokeStyle = "#fff"; o.font = "800 20px Montserrat, -apple-system, sans-serif";
    if (ov.dots > .02) for (let k = 0; k < 3; k++) { o.globalAlpha = ov.dots; o.beginPath(); o.arc(272 + k * 11, 22, 3.4 + 1.6 * Math.max(0, Math.sin(t / 220 - k * .9)), 0, 7); o.fill(); }
    if (ov.zzz > .02) { o.globalAlpha = ov.zzz * (.6 + .4 * Math.sin(t / 400)); o.fillText("z Z", 252, 32 - ((t / 60) % 12)); }
    if (ov.q > .02) { o.globalAlpha = ov.q; o.font = "800 30px Montserrat, -apple-system, sans-serif"; o.fillText("?", 272, 36); o.font = "800 20px Montserrat, -apple-system, sans-serif"; }
    if (ov.sweat > .02) { o.globalAlpha = ov.sweat; o.lineWidth = 3.2; o.stroke(new Path2D(`M272 ${20 + 2 * Math.sin(t / 300)}q-7 12 0 15q7 -3 0 -15Z`)); }
    if (ov.notes > .02) [0, 1].forEach((k) => { const ph = ((t / 1400) + k * .5) % 1; o.globalAlpha = ov.notes * Math.sin(ph * Math.PI); o.fillText(k ? "♫" : "♪", k ? 270 : 32, 46 - ph * 30); });
    o.globalAlpha = 1;
    // 2. print it as LED dots: each dot's size follows how much face is under it
    dots(t);
  }
  let dotFg = "#fff", dotFgAt = 0, light = false;
  function dots(t) {
    const r = panel.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
    if (!W || !H) return;
    if (dotCv.width !== W || dotCv.height !== H) { dotCv.width = W; dotCv.height = H; }
    if (t > dotFgAt) { dotFg = getComputedStyle(panel).getPropertyValue("--face-fg").trim() || "#fff"; light = matchMedia("(prefers-color-scheme: light)").matches; dotFgAt = t + 1000; }
    const s = W / 320, ox = 0, oy = (H - VH * s) / 2, step = CELL * s;
    const px = octx.getImageData(0, 0, off.width, off.height).data, OW = off.width;
    dctx.clearRect(0, 0, W, H); dctx.fillStyle = dotFg;
    const maxR = step * (light ? .5 : .44), gain = light ? 1.7 : 1.35;
    dctx.beginPath();
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const a = (j * 2 * OW + i * 2) * 4;
      const v = (px[a] + px[a + 4] + px[a + OW * 4] + px[a + OW * 4 + 4]) / 1020;
      if (v < .06) continue;
      const rr = maxR * Math.pow(Math.min(1, v * gain), .6), X = ox + (i + .5) * step, Y = oy + (j + .5) * step;
      dctx.moveTo(X + rr, Y); dctx.arc(X, Y, rr, 0, 7);
    }
    dctx.fill();
  }
  paint(2);
  requestAnimationFrame(frame);

  /* ------------------------------------------------------------ feelings */
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  // first 30 s after launch the face stays friendly — a welcome, not a mood
  const bootAt = Date.now();
  const WELCOME = ["happy", "greet", "wink", "laugh", "excited", "proud", "shy"];
  const welcoming = () => Date.now() - bootAt < 30000;
  const InkMood = {
    valence: .25, sulkUntil: 0, lastTouch: Date.now(), lastSeen: Date.now(), waiting: false, music: false, rec: false, clicks: [],
    sulking() { return Date.now() < this.sulkUntil; },
    nudge(v) { this.valence = Math.max(-1, Math.min(1, this.valence + v)); },
    touch() { this.lastTouch = Date.now(); this.lastSeen = Date.now(); },
    // what the face shows when nothing in particular is happening
    settle() {
      if (this.rec) return show("recording");
      if (this.waiting) return show("thinking");
      if (this.music) return show("listening");
      if (this.sulking()) return show("sulky");
      if (welcoming()) return show(pick(WELCOME), 2400);
      const idle = (Date.now() - this.lastTouch) / 1000, away = (Date.now() - this.lastSeen) / 1000;
      if (away > 300) return show("sleeping");
      if (away > 150) return show("sleepy");
      // like a puppy: first it looks at you with big eyes, then it gets lonely, then bored
      if (idle > 70) return show("bored");
      if (idle > 45) return show("lonely");
      if (idle > 22) return show("pleading");
      const late = new Date().getHours() >= 23 || new Date().getHours() < 5;
      if (late) return show("sleepy");
      show(this.valence > .45 ? "content" : this.valence < -.3 ? "sulky" : "neutral");
    },
    react(name, ms) { show(name, ms || 2200); },
    // you said something
    heard(text) {
      this.touch();
      const t = (text || "").toLowerCase();
      const praise = /(好棒|真棒|厉害|聪明|优秀|太好了|好样的|不错|牛|赞|good job|great|awesome|amazing|smart|clever|brilliant|well done|nice)/i.test(t);
      const thanks = /(谢谢|多谢|感谢|thank|thx|appreciate)/i.test(t);
      const love = /(爱你|喜欢你|可爱|么么|love you|cute|adore)/i.test(t);
      const scold = /(笨|蠢|傻|垃圾|废物|没用|滚|闭嘴|讨厌你|烦死|差劲|白痴|智障|stupid|idiot|dumb|useless|shut up|hate you|you suck|trash|bad bot)/i.test(t);
      const sorry = /(对不起|抱歉|不好意思|原谅|sorry|my bad|forgive)/i.test(t);
      const laugh = /(哈哈|呵呵|嘿嘿|笑死|lol|lmao|haha|😂|🤣)/i.test(t);
      const hello = /^(你好|嗨|哈喽|早上好|早安|晚上好|hi\b|hello|hey|good morning|good evening)/i.test(t);
      const bye = /(再见|拜拜|晚安|bye|good ?night|see you)/i.test(t);
      const sad = /(难过|伤心|好累|很累|烦|郁闷|不开心|压力|焦虑|哭|sad|tired|depressed|stressed|upset|lonely)/i.test(t);
      if (scold) { this.nudge(-.55); this.sulkUntil = Date.now() + 40000; return show("scolded", 2600, () => show("angry", 2200)); }
      if (sorry && this.sulking()) { this.sulkUntil = 0; this.nudge(.3); return show("shy", 2200, () => show("content", 2500)); }
      if (this.sulking() && !(praise || love || thanks)) return show("sulky");
      if (love) { this.sulkUntil = 0; this.nudge(.5); return show(pick(["love", "shy", "love"]), 2600); }
      if (praise) { this.sulkUntil = 0; this.nudge(.4); return show(pick(["proud", "proud", "excited", "wink"]), 2600); }
      if (thanks) { this.nudge(.25); return show(pick(["happy", "shy", "wink"]), 2200); }
      if (laugh) { this.nudge(.15); return show("laugh", 2000); }
      if (hello) { this.nudge(.1); document.dispatchEvent(new Event("ink-wave")); return show("happy", 2000); }
      if (bye) { document.dispatchEvent(new Event("ink-wave")); return show("happy", 1800, () => show(/晚安|night/i.test(t) ? "sleepy" : "content", 3000)); }
      if (sad) { return show("sad", 2600); }
      show(pick(["curious", "focused"]), 700);
    },
    // Google is working on it
    wait(on) {
      this.waiting = on;
      if (on) setTimeout(() => { if (this.waiting && !this.sulking()) show("thinking"); }, 650);
      else if (expr === "thinking") this.settle();
    },
    // the answer arrived; mood is the tag Google added (or nothing)
    answered(mood) {
      this.waiting = false; this.touch();
      const map = { happy: "happy", joy: "happy", proud: "proud", love: "love", laugh: "laugh", funny: "laugh", shy: "shy", sad: "sad",
                    angry: "angry", annoyed: "sulky", surprised: "surprised", thinking: "focused", confused: "confused", calm: "calm", excited: "excited" };
      if (this.sulking()) return show("sulky");
      const m = map[(mood || "").toLowerCase()];
      if (m) { if (m === "happy" || m === "love" || m === "proud") this.nudge(.05); return show(m, 2600); }
      show(pick(["content", "happy", "calm"]), 1800);
    },
    failed() { this.waiting = false; show("dizzy", 1800, () => show("confused", 1600)); },
    // Busic Player
    musicState(state, level) {
      if (state === "play") { this.music = true; if (!this.rec && !this.waiting) show("listening"); }
      else if (state === "stop") { this.music = false; music = 0; if (expr === "listening") show("content", 1500); }
      else if (state === "rec") { this.rec = true; show("recording"); }
      else if (state === "recstop") { this.rec = false; show("proud", 1800); }
      if (typeof level === "number") music = this.music ? Math.min(1, level) : 0;
    },
    // petting the face
    petted() {
      this.touch();
      const now = Date.now();
      this.clicks = this.clicks.filter((c) => now - c < 1800); this.clicks.push(now);
      if (this.sulking()) {
        this.sulkUntil -= 12000;
        if (!this.sulking()) return show("shy", 2000, () => show("content", 2000));
        return show("angry", 1200, () => show("sulky"));
      }
      if (this.clicks.length >= 6) return show("dizzy", 1800);
      if (this.clicks.length >= 3) { this.nudge(.15); document.dispatchEvent(new Event("ink-wave")); return show("love", 2200); }   // more petting, please
      if (expr === "sleeping" || expr === "sleepy") return show("surprised", 900, () => show("happy", 1400));
      show(pick(["happy", "shy", "wink", "laugh"]), 1600);
    },
    // the pointer moved somewhere on the screen (wakes it up)
    saw() {
      const was = (Date.now() - this.lastSeen) / 1000;
      this.lastSeen = Date.now();
      if (was > 150 && (expr === "sleeping" || expr === "sleepy")) show("surprised", 900, () => show("greet", 1600));
    },
    // which page you opened
    page(name) {
      this.touch();
      if (this.sulking()) return;
      if (welcoming()) { this.nudge(.05); return show(pick(WELCOME), 2000); }
      if (name === "chat") { this.nudge(.1); return show(pick(["greet", "love", "happy"]), 2200); }      // its favourite
      if (name === "game") { this.nudge(.06); return show(pick(["excited", "happy"]), 1800); }
      if (name === "option") return show(pick(["content", "focused"]), 1500);
      if (name === "music") { this.nudge(-.05); return show(pick(["lonely", "pleading", "sad"]), 2600, () => (this.music ? show("listening") : show("sulky", 2400))); }   // nobody to play with
    },
    // you went to another app, and came back
    left() { this.awayAt = Date.now(); if (welcoming()) return show(pick(WELCOME), 2400); if (!this.music && !this.sulking()) show("pleading", 2600, () => show("lonely", 4000)); },
    returned() {
      const gone = this.awayAt ? (Date.now() - this.awayAt) / 1000 : 0; this.awayAt = 0; this.touch();
      if (this.sulking()) return show("sulky");
      if (gone > 20) { document.dispatchEvent(new Event("ink-wave")); this.nudge(.1); return show("greet", 2400); }   // so happy you're back
      if (gone > 2) show("happy", 1400);
    },
    // you're typing to it: it listens closely
    typing() { const now = Date.now(); if (now - (this.typeAt || 0) < 2500 || this.waiting || this.sulking()) return; this.typeAt = now; this.touch(); if (welcoming()) return show(pick(WELCOME), 1800); show(pick(["curious", "focused", "pleading"]), 1800); },
  };

  // the pointer anywhere on screen, in this window's coordinates (sent by the app)
  // the eyes look the way the pointer last went (left, right, up, down), not at where it is
  let lastPt = null;
  window.__inkMouse = (x, y) => {
    if (lastPt) {
      const dx = x - lastPt.x, dy = y - lastPt.y, len = Math.hypot(dx, dy);
      if (len > 4) {
        const k = Math.min(1, len / 40);      // a small nudge looks a little, a sweep looks all the way
        mouse = { gx: (dx / len) * (.35 + .5 * k), gy: (dy / len) * (.3 + .4 * k), have: true };
      }
    }
    lastPt = { x, y };
    InkMood.saw();
    // what is under the pointer: 0 = see-through (clicks fall through to what is behind),
    // 1 = the robot, 2 = a place to grab and move it (hands, frame, base)
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return 0;
    const body = document.querySelector(".body").getBoundingClientRect();
    if (y > innerHeight - 8 && x > body.left && x < body.right) return 1;     // bottom edge: drag to resize
    const el = document.elementFromPoint(x, y);
    if (!el || el === document.body || el === document.documentElement || el.id === "bot") return 0;
    if (el.closest(".power, .mode-sw, button")) return 1;      // buttons (night lamp, Light/Dark) are pressed, never dragged
    if (el.closest(".arm, .base, .drips") || el.matches(".body, .screen, .tabbar")) return 2;
    return 1;
  };
  window.__inkPinnedHint = () => show("sulky", 1200);
  panel.addEventListener("click", () => InkMood.petted());
  panel.addEventListener("mouseenter", () => { if (!InkMood.sulking() && (expr === "neutral" || expr === "content" || expr === "bored")) show("curious", 1500); });
  // CSS for the face kit lives here so the face is one piece
  const st = document.createElement("style");
  // inside the halftone filter the face is drawn white-on-black (a brightness mask); the dots get the real ink colour
  st.textContent = "#face .k{fill:#fff}#face .p{fill:#000}#face .g{fill:#777}#face .f-fill{fill:#fff}#face .f-thin{stroke:#fff}" +
    "#face .s,#face .t{fill:none;stroke:#fff;stroke-linecap:round;stroke-linejoin:round}#face .s{stroke-width:4.4}#face .t{stroke-width:3.2}" +
    "#face .ink-flood{flood-color:var(--face-fg)}";
  document.head.appendChild(st);
  // a little life when nothing happens: idle checks and small random moments
  setInterval(() => {
    if (saving || waking || clockOn) return;
    if (holdTimer && expr !== "neutral" && expr !== "content") return;
    const calm = (expr === "neutral" || expr === "content") && !InkMood.waiting && !InkMood.music;
    if (calm && Math.random() < .3) { silly(1500 + Math.random() * 900); return; }       // a random silly face now and then
    if (calm && Math.random() < .3) { show(pick(["content", "curious", "calm"]), 1400); return; }
    InkMood.settle();
  }, 8000);

  window.addEventListener("blur", () => InkMood.left());
  window.addEventListener("focus", () => InkMood.returned());
  window.__inkWindowMove = (dx, dy, done) => {
    if (done) { scare.fear *= 0.4; return; }
    // Move the window right → the face leans left (and vice versa), like inertia.
    scare.ax = Math.max(-16, Math.min(16, scare.ax - dx * 0.45));
    scare.ay = Math.max(-10, Math.min(10, scare.ay + dy * 0.28));
    scare.fear = Math.min(1, scare.fear + 0.35);
    if (window.InkFace && expr !== "surprised" && expr !== "recording" && expr !== "thinking") {
      show("surprised", 700);
    }
  };
  /* ------------------------------------------------------------ alarm clock: the whole face screen becomes a readout */
  const clockTx = mk("text", "face-clock", svg);
  clockTx.setAttribute("x", "160"); clockTx.setAttribute("y", "70");
  clockTx.setAttribute("text-anchor", "middle");
  clockTx.setAttribute("font-family", "'VT323', Menlo, monospace");
  clockTx.setAttribute("font-size", "58"); clockTx.setAttribute("font-weight", "700");
  clockTx.setAttribute("fill", "#fff");
  clockTx.setAttribute("style", "display:none;filter:drop-shadow(0 0 7px rgba(154,246,246,.75))");
  function clockShow(text) {
    clockOn = true; expr = "clock";
    eyesG.innerHTML = ""; mouthG.innerHTML = "";          /* dark screen: only the readout */
    clockTx.textContent = text || ""; clockTx.style.display = "";
  }
  function clockOff() { clockOn = false; clockTx.style.display = "none"; InkMood.settle(); }
  /* while the clock owns the screen, mood faces must not paint over it */
  const _show = show;
  window.InkFace = { show: (n, h, a) => { if (!clockOn) _show(n, h, a); }, list: Object.keys(MOODS), face: (n) => { if (!clockOn) { morph(n); clearTimeout(holdTimer); } }, count: FACES.length, get current() { return expr; } };
  window.InkClock = { show: clockShow, off: clockOff, get on() { return clockOn; } };
  window.InkMood = InkMood;

  /* ------------------------------------------------------------ screen saver: four quiet days
     After 90 seconds with no click or key, the face screen shows four small landscapes, one after another,
     for ever: a camp in the pines, a telephone pole with birds on the wires, a big sun behind a cloud,
     and a pier by the sea. Each one is a whole day: black - the sun rises on the left and the picture
     slowly gets lighter - noon, brightest - the sun goes down on the right and it gets dark - black, next.
     Now and then a bird flies across, and the trees sway a little in a breeze.
     When you come back, Ink Bot wakes up step by step. */
  const IDLE_MS = 90000;
  let lastUse = Date.now(), saving = false, waking = false;
  const R = (a, b) => a + Math.random() * (b - a);
  // Drawn on the same LED dots as the face, so the shapes are bold and simple (one dot = 5 units).
  // Coordinates: 320 x 92 units (the face screen is about 64 x 19 dots); a taller screen is filled from the bottom.
  const L = (c, pts) => { c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); };
  const SCENE_S = 48, DARK_S = 3, DAY_S = SCENE_S - 2 * DARK_S;    // seconds: 3 black + 42 day + 3 black
  let sAt = 0, sky = [], nextBird = 0, gust = null, nextGust = 0, lastScene = -1;
  let day = 0;
  // a grey of brightness a (0..1), scaled by how light the day is; opaque, so nearer things hide farther ones
  const tone = (c, a) => { const v = Math.round(255 * Math.max(0, Math.min(1, a * day))); c.fillStyle = c.strokeStyle = `rgb(${v},${v},${v})`; };
  // a thin pine whose branches point up like arrows; sw = how far the top leans in the breeze
  function pine(c, x, g, h, w, sw) {
    const top = g - h, lean = (y) => x + sw * Math.pow((g - y) / h, 2);
    c.lineWidth = 4; c.beginPath(); c.moveTo(x, g); c.quadraticCurveTo(x, g - h * .5, lean(top), top); c.stroke();
    const n = Math.max(3, Math.round((h - 8) / 10));
    c.lineWidth = 3.4;
    for (let k = 0; k < n; k++) {
      const y = top + 6 + k * (h - 14) / n, cx = lean(y), half = w * (k + 1.6) / (n + .6);
      L(c, [[cx - half, y + half * .75], [cx, y], [cx + half, y + half * .75]]);
    }
  }
  // a flying bird: a little "v" whose wings beat
  function bird(c, x, y, s, ph) {
    const f = Math.sin(ph) * 3.2 * s;
    c.lineWidth = 3; L(c, [[x - 6 * s, y - f], [x, y + 1.5], [x + 6 * s, y - f]]);
  }
  // the sun: rises at the left, highest in the middle, sets at the right (hidden below the horizon hz)
  function sun(c, p, hz, r) {
    const x = -14 + 348 * p, top = Math.max(r + 10, 22), y = hz + r + 2 - (hz + r + 2 - top) * Math.sin(Math.PI * p);
    c.save(); c.beginPath(); c.rect(-20, -20, 360, hz + 20); c.clip();
    const v = Math.round(255 * (.55 + .45 * Math.min(1, day * 1.4)));
    c.fillStyle = c.strokeStyle = `rgb(${v},${v},${v})`;
    c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    if (day > .55) {                                   // rays around noon, when it is brightest
      c.globalAlpha = Math.min(1, (day - .55) / .3);
      for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 + p * 1.2; c.beginPath(); c.arc(x + Math.cos(a) * (r + 7), y + Math.sin(a) * (r + 7), 2.2, 0, 7); c.fill(); }
      c.globalAlpha = 1;
    }
    c.restore();
    return { x, y };
  }
  function ground(c, g, a) { tone(c, a); c.lineWidth = 4; L(c, [[-10, g], [330, g]]); }

  const SCENES = [
    // 1. a small tent among tall pines
    (c, e, p, sway) => {
      const g = 80;
      sun(c, p, g, 7);
      ground(c, g, .8);
      tone(c, .82);
      [[30, 56, 11], [78, 68, 13], [222, 62, 12], [262, 50, 10], [298, 60, 11]].forEach(([x, h, w], i) => pine(c, x, g, h, w, sway(i)));
      // the tent: a dark triangle with a bright outline and an open door
      tone(c, .35); c.beginPath(); c.moveTo(136, g); c.lineTo(158, g - 22); c.lineTo(180, g); c.closePath(); c.fill();
      tone(c, .85); c.lineWidth = 4; c.lineJoin = "round"; c.stroke();
      L(c, [[158, g - 22], [158, g - 27]]);
      c.fillStyle = "#000"; c.beginPath(); c.moveTo(152, g); c.lineTo(158, g - 11); c.lineTo(164, g); c.fill();
      tone(c, .5); c.lineWidth = 2.6; L(c, [[124, g - 2], [136, g]]); L(c, [[180, g], [192, g - 2]]);   // guy ropes
    },
    // 2. a telephone pole, wires with birds sitting on them, three small pines
    (c, e, p, sway) => {
      const g = 82;
      sun(c, p, g, 8);
      ground(c, g, .8);
      tone(c, .7);
      [[222, 26, 9], [248, 34, 10], [274, 24, 8]].forEach(([x, h, w], i) => pine(c, x, g, h, w, sway(i) * .7));
      tone(c, .9); c.lineWidth = 4.6; L(c, [[64, g], [64, 7]]);
      c.lineWidth = 4; L(c, [[44, 14], [84, 14]]); L(c, [[50, 25], [78, 25]]);
      const W = [[[46, 14], [180, 34], [330, 56]], [[82, 14], [200, 30], [330, 44]], [[78, 25], [200, 46], [330, 68]]];
      tone(c, .4); c.lineWidth = 2;
      W.forEach(([a, m, b]) => { c.beginPath(); c.moveTo(a[0], a[1]); c.quadraticCurveTo(m[0], m[1], b[0], b[1]); c.stroke(); });
      // birds sitting on the wires: a round body and a little tail
      tone(c, .9);
      [[0, .34], [0, .52], [1, .7], [2, .44], [2, .62], [1, .28]].forEach(([w, s], i) => {
        const [a, m, b] = W[w], u = 1 - s, x = u * u * a[0] + 2 * u * s * m[0] + s * s * b[0], y = u * u * a[1] + 2 * u * s * m[1] + s * s * b[1];
        const hop = Math.max(0, Math.sin(e * .7 + i * 2.3) - .97) * 60;      // now and then one hops
        c.beginPath(); c.arc(x, y - 4 - hop, 3.4, 0, 7); c.fill(); c.beginPath(); c.arc(x + 3, y - 8 - hop, 2.2, 0, 7); c.fill();
      });
    },
    // 3. a big sun that slips behind a puffy cloud at noon, two pines
    (c, e, p, sway) => {
      const g = 80;
      sun(c, p, g, 14);
      // the cloud: drawn over the sun, so it hides part of it
      const cx = 182 + Math.sin(e / 9) * 4, cy = 34, puffs = [[-26, 3, 8], [-12, -3, 11], [5, -6, 12], [21, -1, 10], [33, 4, 7]];
      tone(c, .75); c.lineWidth = 3.6;
      puffs.forEach(([dx, dy, r]) => { c.beginPath(); c.arc(cx + dx, cy + dy, r, 0, 7); c.stroke(); });
      c.fillStyle = "#000"; puffs.forEach(([dx, dy, r]) => { c.beginPath(); c.arc(cx + dx, cy + dy, r - 1.8, 0, 7); c.fill(); });
      c.fillRect(cx - 40, cy + 5, 84, 12);
      tone(c, .75); L(c, [[cx - 34, cy + 6], [cx + 40, cy + 6]]);
      ground(c, g, .8);
      tone(c, .82);
      [[70, 58, 12], [104, 40, 9]].forEach(([x, h, w], i) => pine(c, x, g, h, w, sway(i)));
    },
    // 4. a dark mountain over the sea, a winding pier with a railing, two sailboats, waves
    (c, e, p) => {
      const hz = 52;
      sun(c, p, hz, 9);
      // the mountain: a dark shape in front of the rising sun
      tone(c, .14); c.beginPath(); c.moveTo(-10, hz); c.lineTo(-10, 24); c.lineTo(20, 12); c.lineTo(42, 22); c.lineTo(66, 8); c.lineTo(98, 30); c.lineTo(124, 40); c.lineTo(150, hz); c.closePath(); c.fill();
      tone(c, .7); c.lineWidth = 3.4; L(c, [[-10, hz], [330, hz]]);
      // waves
      tone(c, .45); c.lineWidth = 2.8;
      [[62, 0], [73, 1], [85, 2]].forEach(([y, k]) => { for (let x = -((e * 4 + k * 13) % 40); x < 330; x += 40) { c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + 7, y - 4, x + 14, y); c.stroke(); } });
      // two sailboats, bobbing
      tone(c, .85);
      [[206, hz + 8, 1.1], [118, hz + 4, .8]].forEach(([x, y, s], i) => {
        const b = Math.sin(e * 1.1 + i * 2) * 1.2, xx = x + Math.sin(e / 7 + i) * 3;
        c.beginPath(); c.moveTo(xx - 10 * s, y - 3 + b); c.lineTo(xx + 10 * s, y - 3 + b); c.lineTo(xx + 6 * s, y + 2 + b); c.lineTo(xx - 6 * s, y + 2 + b); c.fill();
        c.beginPath(); c.moveTo(xx - 1, y - 5 + b); c.lineTo(xx - 1, y - 24 * s + b); c.lineTo(xx + 13 * s, y - 6 + b); c.closePath(); c.fill();
      });
      // the pier: from the bottom right, winding out to sea, posts below and a railing above
      const P = [[340, 86], [270, 86], [254, 70], [236, 66]];
      tone(c, .85); c.lineWidth = 3.6; L(c, P);
      tone(c, .5); c.lineWidth = 2.4; L(c, P.map(([x, y]) => [x, y - 10]));
      for (let k = 0; k < P.length - 1; k++) {
        const [a, b] = [P[k], P[k + 1]], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 16));
        c.lineWidth = 2.2; for (let j = 0; j < n; j++) { const s = j / n, x = a[0] + (b[0] - a[0]) * s, y = a[1] + (b[1] - a[1]) * s; L(c, [[x, y], [x, y - 10]]); }
      }
    },
  ];

  function saverInit() {
    sAt = performance.now(); sky = []; gust = null; lastScene = -1;
    nextBird = R(6, 12); nextGust = R(5, 10);
  }
  // draws the landscape (white on black) into the face's offscreen image, in screen units
  function drawScene(c, t) {
    const e = (t - sAt) / 1000, n = Math.floor(e / SCENE_S), se = e - n * SCENE_S, scene = n % SCENES.length;
    if (scene !== lastScene) { lastScene = scene; sky = []; }
    const p = (se - DARK_S) / DAY_S;
    if (p <= 0 || p >= 1) return;                               // the black screen between two days
    day = Math.pow(Math.sin(Math.PI * p), 1.3);
    const k = Math.min(1, VH / 92);
    c.save(); c.translate(160, VH); c.scale(k, k); c.translate(-160, -92);    // the whole view fits the screen's height
    c.lineCap = c.lineJoin = "round"; c.globalAlpha = 1;
    // a breeze now and then: the trees lean a little and come back
    if (!gust && e > nextGust) gust = { at: e, len: R(2.5, 4), a: R(3.5, 5.5) };
    if (gust && e - gust.at > gust.len) { gust = null; nextGust = e + R(7, 15); }
    const sway = (i) => { if (!gust) return 0; const g = (e - gust.at) / gust.len; return gust.a * Math.sin(Math.PI * g) * Math.sin((e - gust.at) * 3.2 - i * .6); };
    SCENES[scene](c, e, p, sway);
    // birds flying across now and then (only while it is light enough to see them)
    if (e > nextBird && day > .25 && p < .85) {
      const dir = Math.random() < .5 ? 1 : -1, y = R(10, 34), cnt = Math.random() < .5 ? 1 : Math.random() < .6 ? 2 : 3, v = R(22, 34);
      for (let i = 0; i < cnt; i++) sky.push({ x: dir > 0 ? -20 - i * 16 : 340 + i * 16, y: y + i * 5 * (i % 2 ? 1 : -.6), v: v * dir, ph: R(0, 6), s: R(.85, 1.05), at: e });
      nextBird = e + R(9, 20);
    }
    tone(c, .85);
    sky = sky.filter((b) => b.x > -60 && b.x < 380);
    sky.forEach((b) => { const d = e - b.at; bird(c, b.x + b.v * d, b.y + Math.sin(d * 1.3 + b.ph) * 2, b.s, d * 9 + b.ph); b.cx = b.x + b.v * d; });
    sky = sky.filter((b) => b.cx === undefined || (b.cx > -40 && b.cx < 360));
    c.restore(); c.globalAlpha = 1;
  }
  function startSaver() {
    if (saving || waking) return;
    saving = true; clearTimeout(holdTimer); saverInit();
  }
  // waking up: dark screen - eyes closed - one eye - both - sleepy - wide awake - a big yawn - back to normal
  const WAKE = [[0, 700], [73, 900], [14, 800], [2, 700], [77, 1100], [60, 900], [75, 1500], [2, 0]];
  function wake() {
    if (!saving) return;
    saving = false; waking = true;
    clearTimeout(holdTimer); Object.keys(ovT).forEach((k) => (ovT[k] = 0));
    let i = 0;
    const step = () => {
      const [n, ms] = WAKE[i++];
      if (n === 0) paint(0); else morph(n);
      expr = n === 77 ? "sleepy" : "neutral";
      if (i < WAKE.length) holdTimer = setTimeout(step, ms);
      else { waking = false; InkMood.touch(); document.dispatchEvent(new Event("ink-wave")); show("greet", 2200); }
    };
    step();
  }
  function used() { lastUse = Date.now(); if (saving) wake(); }
  ["pointerdown", "keydown", "wheel"].forEach((ev) => document.addEventListener(ev, used, true));
  window.InkActivity = used;                       // the player and games report clicks too
  setInterval(() => { if (!saving && !waking && Date.now() - lastUse > IDLE_MS) startSaver(); }, 2000);
  // coming back with the pointer over Ink Bot also ends the screen saver
  const prevMouse = window.__inkMouse;
  let lastXY = null;
  window.__inkMouse = (x, y) => {
    const z = prevMouse(x, y);
    if (saving && z > 0 && lastXY && Math.hypot(x - lastXY[0], y - lastXY[1]) > 2) used();
    lastXY = [x, y];
    return z;
  };
  window.InkSaver = { start: startSaver, wake: used };

  show("happy", 2200);
})();
