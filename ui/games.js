/* Ink Bot — Game page. Twelve covers, three to a row, painted like ink on rice paper
   (black, greys and one small red seal). Click a cover to play (games-play.js). */
(function () {
  "use strict";
  const grid = document.getElementById("game-grid");
  if (!grid) return;

  const INK = "#1D1C22", MID = "#6E6C74", WASH = "#C9C6BF", PAPER = "#F4F1EA", SEAL = "#B4332E";
  // a soft ink wash behind each picture
  const wash = (cx, cy, rx, ry, o) =>
    `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${INK}" opacity="${o}" filter="url(#blur)"/>`;
  const seal = (ch) =>
    `<g transform="translate(92 92) rotate(-4)"><rect width="20" height="20" rx="3" fill="${SEAL}"/>` +
    `<text x="10" y="14.5" text-anchor="middle" font-size="${ch.length > 1 ? 9 : 12}" font-family="Montserrat,sans-serif" font-weight="800" fill="${PAPER}">${ch}</text></g>`;
  const frame = (body, ch) =>
    `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">` +
    `<defs><filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter></defs>` +
    `<rect width="120" height="120" fill="${PAPER}"/>${body}${seal(ch)}</svg>`;

  const COVERS = {
    snake: () => frame(
      wash(60, 70, 46, 26, .10) +
      `<path d="M18 86 C30 60 48 96 62 70 S88 44 96 30" fill="none" stroke="${INK}" stroke-width="11" stroke-linecap="round"/>` +
      `<path d="M18 86 C30 60 48 96 62 70 S88 44 96 30" fill="none" stroke="${MID}" stroke-width="3" stroke-dasharray="2 7" stroke-linecap="round"/>` +
      `<circle cx="99" cy="26" r="2" fill="${PAPER}"/><circle cx="34" cy="34" r="5" fill="${INK}"/><path d="M34 29 q3 -6 7 -6" stroke="${INK}" stroke-width="2" fill="none"/>`, "S"),
    blocks: () => {
      const cells = [[2,7],[3,7],[4,7],[5,7],[1,6],[2,6],[5,6],[6,6],[0,5],[1,5],[6,5],[3,2],[4,2],[4,3],[4,1]];
      return frame(wash(60, 90, 50, 20, .1) + cells.map(([x, y], i) =>
        `<rect x="${14 + x * 12}" y="${12 + y * 12}" width="11" height="11" rx="2" fill="${i > 10 ? INK : i % 3 ? MID : INK}" opacity="${i % 4 ? .9 : .7}"/>`).join(""), "B");
    },
    n2048: () => frame(
      wash(60, 60, 44, 40, .08) +
      [[0,0,"2"],[1,0,"4"],[2,0,""],[0,1,"8"],[1,1,"16"],[2,1,"2"],[0,2,"",],[1,2,"2048"],[2,2,"4"]].map(([x, y, n]) =>
        `<rect x="${16 + x * 30}" y="${16 + y * 30}" width="27" height="27" rx="5" fill="${n === "2048" ? INK : n ? WASH : "#E6E2DA"}"/>` +
        (n ? `<text x="${29.5 + x * 30}" y="${34 + y * 30}" text-anchor="middle" font-size="${n.length > 3 ? 8 : 11}" font-weight="800" font-family="Montserrat,sans-serif" fill="${n === "2048" ? PAPER : INK}">${n}</text>` : "")).join(""), "2K"),
    mines: () => {
      let s = wash(60, 60, 40, 40, .08);
      for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
        const open = (x + y * 3) % 4 !== 0;
        s += `<rect x="${17 + x * 17}" y="${14 + y * 17}" width="15" height="15" rx="2" fill="${open ? "#E8E4DC" : WASH}" stroke="${MID}" stroke-width=".6"/>`;
        if (open && (x * 7 + y) % 5 === 1) s += `<text x="${24.5 + x * 17}" y="${25.5 + y * 17}" text-anchor="middle" font-size="9" font-weight="700" fill="${INK}" font-family="Menlo,monospace">${1 + ((x + y) % 3)}</text>`;
      }
      s += `<circle cx="66" cy="56" r="9" fill="${INK}"/><path d="M66 43v26M53 56h26M57 47l18 18M75 47 57 65" stroke="${INK}" stroke-width="2.4"/><circle cx="63" cy="53" r="2.2" fill="${PAPER}"/>`;
      return frame(s, "M");
    },
    bricks: () => {
      let s = wash(60, 40, 50, 22, .1);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++)
        if (!(y === 3 && (x === 2 || x === 3))) s += `<rect x="${12 + x * 16}" y="${16 + y * 9}" width="14" height="7" rx="1.5" fill="${y % 2 ? MID : INK}" opacity="${.55 + y * .12}"/>`;
      s += `<circle cx="70" cy="74" r="4.5" fill="${INK}"/><path d="M70 74 L54 92" stroke="${WASH}" stroke-width="2" stroke-dasharray="3 3"/><rect x="38" y="96" width="34" height="6" rx="3" fill="${INK}"/>`;
      return frame(s, "B");
    },
    gomoku: () => {
      let s = wash(60, 60, 46, 46, .06);
      for (let i = 0; i < 7; i++) s += `<path d="M${18 + i * 14} 18V102M18 ${18 + i * 14}H102" stroke="${MID}" stroke-width=".8"/>`;
      [[2,2,1],[3,3,1],[4,4,1],[5,5,1],[2,4,0],[3,4,0],[4,2,0],[5,3,0],[1,5,0]].forEach(([x, y, b]) => {
        s += `<circle cx="${18 + x * 14}" cy="${18 + y * 14}" r="6" fill="${b ? INK : "#FFFFFF"}" stroke="${INK}" stroke-width="1.2"/>`;
      });
      return frame(s, "G");
    },
    sudoku: () => {
      let s = `<rect x="16" y="16" width="81" height="81" fill="#FFFFFF" stroke="${INK}" stroke-width="2"/>`;
      for (let i = 1; i < 9; i++) s += `<path d="M${16 + i * 9} 16V97M16 ${16 + i * 9}H97" stroke="${i % 3 ? WASH : INK}" stroke-width="${i % 3 ? .6 : 1.4}"/>`;
      const nums = "53  7    6  195    98    6 8   6   34  8 3  17   2   6 6    28    419  5    8  79";
      for (let k = 0; k < 81; k++) if (nums[k] && nums[k] !== " ")
        s += `<text x="${20.5 + (k % 9) * 9}" y="${23.5 + Math.floor(k / 9) * 9}" text-anchor="middle" font-size="6.5" fill="${k % 7 ? INK : MID}" font-family="Menlo,monospace">${nums[k]}</text>`;
      return frame(s, "9");
    },
    memory: () => {
      let s = wash(60, 60, 44, 44, .07);
      const show = { 1: "A", 4: "A", 6: "K" };
      for (let i = 0; i < 9; i++) {
        const x = 18 + (i % 3) * 29, y = 14 + Math.floor(i / 3) * 31;
        s += `<rect x="${x}" y="${y}" width="25" height="28" rx="4" fill="${show[i] ? "#FFFFFF" : INK}" stroke="${INK}" stroke-width="1.5"/>`;
        s += show[i] ? `<text x="${x + 12.5}" y="${y + 19}" text-anchor="middle" font-size="14" font-family="Montserrat,sans-serif" fill="${INK}">${show[i]}</text>`
                     : `<path d="M${x + 6} ${y + 14}h13M${x + 12.5} ${y + 8}v12" stroke="${MID}" stroke-width="1.2"/>`;
      }
      return frame(s, "M");
    },
    flappy: () => frame(
      wash(60, 50, 50, 30, .08) +
      `<rect x="70" y="0" width="16" height="38" fill="${INK}"/><rect x="66" y="34" width="24" height="7" rx="2" fill="${INK}"/>` +
      `<rect x="70" y="78" width="16" height="42" fill="${INK}"/><rect x="66" y="74" width="24" height="7" rx="2" fill="${INK}"/>` +
      `<ellipse cx="40" cy="58" rx="13" ry="10" fill="#FFFFFF" stroke="${INK}" stroke-width="2.4"/><path d="M33 58 q-6 -9 -12 -3 q5 2 12 3" fill="${WASH}" stroke="${INK}" stroke-width="1.6"/>` +
      `<circle cx="45" cy="55" r="2.2" fill="${INK}"/><path d="M52 59 l7 1 -7 3z" fill="${INK}"/>` +
      `<path d="M8 104 q20 -10 40 0 t40 0" stroke="${WASH}" stroke-width="3" fill="none"/>`, "F"),
    boxes: () => frame(
      wash(60, 64, 46, 34, .08) +
      `<path d="M16 96H104" stroke="${INK}" stroke-width="3"/>` +
      `<rect x="56" y="62" width="30" height="30" rx="3" fill="${MID}" stroke="${INK}" stroke-width="2.4"/><path d="M56 62l30 30M86 62 56 92" stroke="${INK}" stroke-width="1.6"/>` +
      `<circle cx="36" cy="58" r="7" fill="#FFFFFF" stroke="${INK}" stroke-width="2.2"/><path d="M36 65v16M36 81l-6 12M36 81l6 12M36 70l18 4" stroke="${INK}" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
      `<rect x="92" y="84" width="10" height="10" fill="none" stroke="${MID}" stroke-width="1.5" stroke-dasharray="2 2"/>`, "P"),
    shooter: () => {
      let s = `<rect width="120" height="120" fill="${INK}"/>`;
      for (let i = 0; i < 26; i++) s += `<circle cx="${(i * 37) % 120}" cy="${(i * 53) % 120}" r="${i % 3 ? .7 : 1.3}" fill="${PAPER}" opacity="${.4 + (i % 4) * .15}"/>`;
      s += `<path d="M60 70 l10 22 h-20z" fill="${PAPER}"/><path d="M60 56v-24M60 50v-30" stroke="${PAPER}" stroke-width="2" stroke-dasharray="4 4"/>` +
        `<path d="M30 30 q8 -8 16 0 q-8 6 -16 0z M74 22 q8 -8 16 0 q-8 6 -16 0z" fill="${WASH}"/><circle cx="60" cy="96" r="3" fill="${MID}"/>`;
      return frame(s, "*");
    },
    maze: () => frame(
      wash(60, 60, 46, 46, .06) +
      `<path d="M16 16H104V104H16Z M30 16V44H58 M44 30H86V58 M16 58H44V86H72 M58 72H90V104 M72 44V58 M30 72V104" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>` +
      `<circle cx="23" cy="24" r="4" fill="${MID}"/><path d="M95 95 l4 4 m0 -4 l-4 4" stroke="${INK}" stroke-width="2"/>`, "Z"),
  };

  const GAMES = [
    ["snake", "Ink Snake", "Eat, grow, don't bite"], ["blocks", "Block Rain", "Stack the falling blocks"], ["n2048", "2048", "Merge the tiles"],
    ["mines", "Mine Sweep", "Find every mine"], ["bricks", "Brick Break", "Bounce and break"], ["gomoku", "Five in a Row", "Line up five"],
    ["sudoku", "Sudoku", "Fill the grid"], ["memory", "Memory Cards", "Find the pairs"], ["flappy", "Flappy Ink", "Fly through the gaps"],
    ["boxes", "Box Push", "Push boxes home"], ["shooter", "Star Shooter", "Clear the sky"], ["maze", "Ink Maze", "Find the way out"],
  ];
  const note = document.getElementById("game-note");
  let noteTimer = null;
  GAMES.forEach(([id, zh, en]) => {
    const b = document.createElement("button");
    b.className = "game"; b.type = "button"; b.title = zh + " · " + en;
    b.innerHTML = `<span class="cover">${COVERS[id]()}</span><b>${zh}</b><small>${en}</small>`;
    b.addEventListener("click", () => { if (window.InkGames) InkGames.open(id, zh, en); });
    grid.appendChild(b);
  });
})();
