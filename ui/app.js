/* Ink Bot Lite — panel logic.
   Talks to the native app through window.webkit.messageHandlers.ink;
   the native app calls window.__inkDispatch(msg) with events. */
"use strict";

const $ = (id) => document.getElementById(id);
const bridge = (kind, data) => window.webkit.messageHandlers.ink.postMessage(Object.assign({ kind }, data || {}));

const messages = $("messages");
const input = $("chat-input");
const sendBtn = $("send-btn");
const DISCLAIMER = "AI can make mistakes, so double-check responses";

// first-paint cache: the last known settings + player design size, so the very first frame is
// already fitted and themed instead of snapping a few hundred ms later (that snap read as a glitch)
let bootCache = {};
try { bootCache = JSON.parse(localStorage.getItem("inkbot.boot") || "{}"); } catch (e) {}
let settings = Object.assign({ temperature: 100, fontSize: 16, fontFamily: "system" }, bootCache.settings || {});
function cacheBoot() { try { localStorage.setItem("inkbot.boot", JSON.stringify({ settings, design })); } catch (e) {} }
let current = null;          // AI card receiving the reply
let requestStart = 0;
let settleTimer = null;
let streamPaint = null;
let speakingId = null;
let nextId = 1;
const speechMaps = {};       // card id -> { text, segs }
let pendingImage = null;     // { dataUrl, name }

/* ---------- worldview rules + per-account local memory (rules.js / worldview.js) ---------- */
InkRules.configure({ worldview: window.WORLDVIEW || {} });
let accountEmail = "";       // from the Google account card; memory is keyed by its hash
let memState = null;
let memLoadedFor = "";
let reqSeq = 0;              // every upstream request (incl. retries) gets a unique id
let pendingReq = null;       // { id, card, cancelled } — the one request allowed to display
let suppressUntagged = false;
let reqTimer = null;
const SEND_ICON = sendBtn.innerHTML;

// cyrb53 — tiny synchronous hash; the email itself is never stored.
function cyrb53(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0, ch; i < str.length; i++) {
    ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16);
}
// Memory persists only under a per-account key. No signed-in account -> session-only state,
// nothing is written to localStorage (long-term memory is off without a reliable user id).
function memStoreKey() { return accountEmail ? "cyrabit.memory.v1." + cyrb53(accountEmail.trim().toLowerCase()) : null; }
// profile events (plays, demands) use the bare account hash as their directory key;
// no reliable account -> nothing is written to disk, same rule as long-term memory.
function profileKey() { return accountEmail ? cyrb53(accountEmail.trim().toLowerCase()) : null; }
function profileEvent(ev) {
  const k = profileKey();
  if (!k) return;
  try { bridge("profileEvent", { key: k, event: ev }); } catch (e) {}
}
window.__inkProfileEvent = profileEvent;   // the Busic iframe reports plays through this

/* ---------- abuse strikes (device-level, survives restarts) ----------
   3 warnings -> 30-minute window lock; 3 locks -> one severe warning + permanent chat ban.
   Music and games are never touched. No account/IP ban exists — this app is local-only. */
const ABUSE_KEY = "cyrabit.abuse.v1";
function abuseState() { try { return JSON.parse(localStorage.getItem(ABUSE_KEY)) || {}; } catch (e) { return {}; } }
function saveAbuse(s) { try { localStorage.setItem(ABUSE_KEY, JSON.stringify(s)); } catch (e) {} }
function abuseBanText(lang) {
  return lang === "zh"
    ? "聊天功能已被本地永久锁定：多次辱骂 Cyrabit，累计触发 3 次锁定后仍未收敛。音乐与游戏不受影响。"
    : "Chat is permanently locked on this device: repeated abuse of Cyrabit continued after 3 lockouts. Music and games are unaffected.";
}
function abuseSevereText(st, lang) {
  const zh = lang === "zh";
  const lines = (st.offenses || []).slice(-10).map((o, i) =>
    `${i + 1}. “${o.q}” — ${new Date(o.ts).toLocaleString()}`);
  return (zh ? "严重警告\n\n你多次辱骂 Cyrabit，累计触发 3 次窗口锁定。记录如下：\n" : "Final warning\n\nYou abused Cyrabit repeatedly and triggered 3 window lockouts. On record:\n")
    + lines.join("\n")
    + (zh ? "\n\n再犯将被永久锁定聊天功能。" : "\n\nAny further abuse permanently locks chat.");
}
function ensureMem() {
  const k = memStoreKey();
  if (memLoadedFor !== k) { memLoadedFor = k; memState = InkRules.loadState(window.localStorage, k); }
  return memState;
}
function saveMem() { InkRules.saveState(window.localStorage, ensureMem(), memStoreKey()); }

function setSendMode(cancel) {
  sendBtn.innerHTML = cancel
    ? '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'
    : SEND_ICON;
  sendBtn.title = cancel ? "Cancel" : "Send (Return)";
  sendBtn.setAttribute("aria-label", cancel ? "Cancel" : "Send");
}

// Private names/lore live outside the bundle; the app injects them if a private config exists.
try {
  const pr = bridge("getPrivateRules");
  if (pr && pr.then) pr.then((r) => InkRules.configure({ private: r || {} })).catch(() => {});
} catch (e) { /* non-WKWebView test env */ }

/* ------------------------------------------------------------ helpers */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function icon(paths) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  paths.forEach((d) => { const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); svg.appendChild(p); });
  return svg;
}
const ICON_PLAY = ["M11 5 6 9H3v6h3l5 4z", "M15.5 8.5a5 5 0 0 1 0 7"];
const ICON_STOP = ["M7 7h10v10H7z"];
const ICON_COPY = ["M9 9h11v11H9z", "M5 15H4V4h11v1"];
const ICON_SAVE = ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"];

// follow new content only while the view is pinned to the bottom; scrolling up to
// re-read is never yanked back by a streaming reply
let stickBottom = true;
messages.addEventListener("scroll", () => {
  stickBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 48;
}, { passive: true });
function scrollDown(force) { if (force || stickBottom) messages.scrollTop = messages.scrollHeight; }
function hideEmpty() { const e = $("empty"); if (e) e.remove(); }
const EMPTY_TEMPLATE = $("empty") ? $("empty").cloneNode(true) : null;   // the opening screen, kept for New Chat
let dropReplies = false;   // after New Chat, a late reply to the old question is not shown

// New Chat clears only the chat: the page is NOT reloaded, so the music player (its iframe, audio and stream)
// and the game keep running untouched. Chat, music and game are independent modules.
window.inkNewChat = function () {
  try { stopSpeaking(); } catch (e) {}
  clearTimeout(settleTimer); clearTimeout(streamPaint); streamPaint = null; settleTimer = null;
  current = null; dropReplies = true; requestStart = 0;
  if (pendingReq) { pendingReq.cancelled = true; pendingReq = null; }
  suppressUntagged = true; setSendMode(false);
  try { bridge("runtime", { msg: { type: "CANCEL_PROMPT" } }); } catch (e) {}
  for (const k of Object.keys(speechMaps)) delete speechMaps[k];
  try { clearImage(); } catch (e) {}
  input.value = ""; try { autosize(); } catch (e) {}
  messages.replaceChildren();
  if (EMPTY_TEMPLATE) { messages.appendChild(EMPTY_TEMPLATE.cloneNode(true)); try { openingLine(); } catch (e) {} }
  if (window.InkMood && InkMood.wait) { try { InkMood.wait(false); } catch (e) {} }
  updateMeta();
  if (tab !== "chat") showTab("chat");
  maybeTopicPrompt();
  return true;
};

/* ---------- proactive topic chip (local profile signals only) ----------
   A track the user keeps replaying may earn a gentle "want to talk about it?" chip on a fresh chat.
   Only the public metadata (title/artist) ever leaves the device — play counts stay local. */
let topicChipQuestion = "";
function hideTopicChip() { const c = $("topic-chip"); if (c) c.hidden = true; topicChipQuestion = ""; }
function showTopicChip(text, question) {
  const c = $("topic-chip"); if (!c) return;
  $("topic-chip-text").textContent = text;
  topicChipQuestion = question;
  c.hidden = false;
}
function chipLang() { return (navigator.language || "").toLowerCase().indexOf("zh") === 0 ? "zh" : "en"; }
function maybeTopicPrompt() {
  const k = profileKey();
  const chip = $("topic-chip");
  if (!k || (chip && !chip.hidden)) return;
  if (!$("empty")) return;                      // only on a fresh, empty chat
  bridge("profileSummary", { key: k }).then((r) => {
    if (!r || !r.hot || !r.hot.length || !$("empty")) return;
    const c = $("topic-chip"); if (!c || !c.hidden) return;
    const h = r.hot[0];
    const title = h.title || h.id || "", artist = h.artist || "";
    if (!title) return;
    const zh = chipLang() === "zh";
    const who = artist ? (zh ? ` - ${artist}` : ` by ${artist}`) : "";
    showTopicChip(
      zh ? `你最近一直在听《${title}》${who}` : `You've had “${title}”${who} on repeat`,
      zh ? `我最近一直在听《${title}》${who}，它是什么风格？创作背景或歌曲故事可以讲讲吗？`
         : `I've had “${title}”${who} on repeat lately — what style is it, and what's its story or background?`
    );
  }).catch(() => {});
}
$("topic-chip-go").addEventListener("click", () => {
  const q = topicChipQuestion; hideTopicChip();
  if (!q) return;
  input.value = q; send();
});
$("topic-chip-x").addEventListener("click", hideTopicChip);

function updateMeta() {
  let n = 0;
  messages.querySelectorAll(".text, .bubble").forEach((node) => {
    const t = node.textContent || "";
    let wide = 0;
    for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) > 255) wide++;
    n += Math.ceil(wide * 1.5 + (t.length - wide) * 0.35);
  });
  $("meta").textContent = "≈ " + n.toLocaleString("en-US") + " tokens";
}

function showBanner(text, actionLabel, action, info) {
  const b = $("banner");
  $("banner-text").textContent = text;
  const a = $("banner-action");
  a.textContent = actionLabel || "OK";
  a.onclick = () => { b.hidden = true; if (action) action(); };
  b.style.background = info ? "var(--card)" : "";
  b.style.color = info ? "var(--ink)" : "";
  a.style.color = info ? "var(--ink)" : "";
  a.style.borderColor = info ? "var(--ink)" : "";
  b.hidden = false;
}

/* ------------------------------------------------------------ text rendering */

// Light Markdown: headings, lists, **bold**, `code`, [label](url) and bare URLs.
function renderText(container, raw) {
  container.textContent = "";
  let text = (raw || "").replace(/\r/g, "");
  let fine = "";
  const d = text.lastIndexOf(DISCLAIMER);
  if (d !== -1) { fine = text.slice(d).trim(); text = text.slice(0, d).trimEnd(); }

  const lines = tidySources(text.split("\n"));
  let lastUrl = "";
  lines.forEach((line, li) => {
    let m;
    if ((m = line.match(/^\s{0,3}#{1,6}\s+(.*)$/))) {
      const s = el("strong", "h");
      inline(s, m[1]);
      container.appendChild(s);
    } else {
      if ((m = line.match(/^(\s*)[-*+]\s+(.*)$/))) { line = m[1] + "• " + m[2]; }
      inline(container, line);
    }
    if (li < lines.length - 1) container.appendChild(document.createTextNode("\n"));
  });
  if (fine) container.appendChild(el("span", "fine", fine));

  function inline(parent, s) {
    const re = /\u0001([^\u0002]*)\u0002([^\u0003]*)\u0003|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
    let pos = 0, mm;
    while ((mm = re.exec(s))) {
      if (mm.index > pos) parent.appendChild(document.createTextNode(s.slice(pos, mm.index)));
      if (mm[2] !== undefined) {           // source chip with its site name
        const a = el("a", "src", mm[1] + " ↗");
        a.href = mm[2]; a.target = "_blank"; a.rel = "noopener"; a.title = mm[2];
        parent.appendChild(a);
        lastUrl = mm[2];
        pos = re.lastIndex;
        continue;
      }
      mm = [mm[0], mm[3], mm[4], mm[5], mm[6], mm[7]];
      if (mm[1]) {
        const a = el("a", null, mm[1].trim());
        a.href = mm[2]; a.target = "_blank"; a.rel = "noopener";
        parent.appendChild(a);
        lastUrl = mm[2];
      } else if (mm[3]) {
        const url = mm[3].replace(/[.,;:!?]+$/, "");
        if (url !== lastUrl) {
          const a = el("a", "src", sourceLabel(url));
          a.href = url; a.target = "_blank"; a.rel = "noopener"; a.title = url;
          parent.appendChild(a);
        }
        lastUrl = url;
        if (mm[3].length > url.length) parent.appendChild(document.createTextNode(mm[3].slice(url.length)));
      } else if (mm[4]) {
        parent.appendChild(el("strong", null, mm[4]));
      } else if (mm[5]) {
        parent.appendChild(el("code", null, mm[5]));
      }
      pos = re.lastIndex;
    }
    if (pos < s.length) parent.appendChild(document.createTextNode(s.slice(pos)));
  }
}

// Google lists its sources after the answer (link, site, title, date, snippet). Those cards are
// cut off; a link followed by a line with just the site name becomes one chip, e.g. "Quora ↗".
function tidySources(lines) {
  const bare = /^\s*https?:\/\/\S+\s*$/;
  const dated = /^([A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2} [A-Z][a-z]+ \d{4}|\d{4}年\d{1,2}月\d{1,2}日)\s*[—–-]/;
  for (let i = 0; i < lines.length; i++) {
    if (!bare.test(lines[i])) continue;
    const ahead = lines.slice(i + 1, i + 5);
    if (ahead.some((l) => dated.test(l.trim()))) { lines = lines.slice(0, i); break; }
  }
  const site = /^[A-Za-z0-9一-鿿][\w .&'’+一-鿿-]{0,40}$/;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(.*?)\s*(https?:\/\/\S+)\s*$/);
    const next = (lines[i + 1] || "").trim();
    if (m && next && site.test(next) && !/[.?!:]$/.test(next)) {
      out.push(m[1] + (m[1] ? " " : "") + "\u0001" + next + "\u0002" + m[2] + "\u0003");
      i++;
      continue;
    }
    out.push(lines[i]);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}

function sourceLabel(url) {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith("google.com") && u.pathname.startsWith("/goto")) return "source ↗";
    return u.hostname.replace(/^www\./, "") + " ↗";
  } catch (e) { return "link ↗"; }
}

/* ------------------------------------------------------------ cards */

function addUser(text, imageDataUrl) {
  hideEmpty();
  const wrap = el("div", "msg-user");
  wrap.dataset.role = "You";
  const b = el("div", "bubble");
  if (imageDataUrl) { const img = el("img"); img.src = imageDataUrl; img.alt = "Sent image"; b.appendChild(img); }
  b.appendChild(document.createTextNode(text));
  wrap.dataset.raw = text;
  wrap.appendChild(b);
  messages.appendChild(wrap);
  scrollDown();
  updateMeta();
}

function addCard(role, raw, title) {
  hideEmpty();
  const card = el("article", "card" + (role === "Note" ? " doc" : ""));
  card.id = "c" + nextId++;
  card.dataset.role = role;
  card.dataset.raw = raw || "";

  const head = el("div", "card-head");
  if (role === "Note") head.appendChild(el("span", "doc-title", title || "Document"));
  else head.appendChild(el("span", "who", "Ink Bot"));
  head.appendChild(el("span", "spacer"));

  const read = el("button", "mini read-btn");
  read.type = "button";
  read.title = "Read aloud";
  read.setAttribute("aria-label", "Read aloud");
  read.appendChild(icon(ICON_PLAY));
  read.appendChild(el("span", "lbl", "Read"));
  read.onclick = () => toggleSpeak(card);
  head.appendChild(read);

  const copy = el("button", "mini");
  copy.type = "button";
  copy.title = "Copy text";
  copy.setAttribute("aria-label", "Copy text");
  copy.appendChild(icon(ICON_COPY));
  copy.onclick = () => {
    navigator.clipboard.writeText(card.querySelector(".text").innerText).then(() => {
      copy.title = "Copied"; setTimeout(() => (copy.title = "Copy text"), 1200);
    });
  };
  head.appendChild(copy);

  const body = el("div", "text");
  card.append(head, body);
  if (raw) renderText(body, raw);
  else body.appendChild(waiting());
  messages.appendChild(card);
  scrollDown();
  updateMeta();
  return card;
}

// Three quiet dots while Ink Bot waits; no wording, no steps.
function waiting() {
  const w = el("span", "dots");
  w.setAttribute("aria-label", "Waiting for the answer");
  for (let i = 0; i < 3; i++) w.appendChild(el("i"));
  return w;
}

// Shows a finished answer.
// Keep typing: after a send, the caret stays in the message box while the answer streams in,
// until you click somewhere else (then the box lets go).
let typingKeep = false;
function keepTyping() {
  if (!typingKeep || tab !== "chat" || !document.hasFocus()) return;
  const a = document.activeElement;
  if (a === input) return;
  if (a && a !== document.body && a !== document.documentElement && a !== sendBtn) { typingKeep = false; return; }   // something else has it on purpose
  try { input.focus({ preventScroll: true }); const n = input.value.length; input.setSelectionRange(n, n); } catch (e) {}
}
document.addEventListener("pointerdown", (e) => {
  const t = e.target;
  if (t === input || (sendBtn && sendBtn.contains(t)) || (t.closest && t.closest("#eb"))) return;
  typingKeep = false;
}, true);
function setReply(card, raw) {
  setTimeout(keepTyping, 0);
  if (speakingId === card.id) stopSpeaking();
  renderText(card.querySelector(".text"), raw);
  delete speechMaps[card.id];
  updateMeta();
  scrollDown();
}

// Keeps only the answer: no model names, progress lines, disclaimers or model-switch replies.
// Google is asked to end each answer with a small mood tag for Ink Bot's face, e.g. ⟦mood:happy⟧.
const MOOD_TAG = /[⟦\[【〔(]{1,2}\s*mood\s*[:：=]\s*([a-z]+)\s*[⟧\]】〕)]{1,2}/gi;
function moodOf(raw) { let m, last = ""; MOOD_TAG.lastIndex = 0; while ((m = MOOD_TAG.exec(raw || ""))) last = m[1]; return last; }
function cleanReply(raw) {
  let text = (raw || "").replace(/\r/g, "").replace(MOOD_TAG, "").replace(/[⟦【〔]\s*mood[^\n]{0,20}$/i, "");
  // empty brackets the model emits when it only knows the original title: 《》（Following）
  text = text.replace(/《\s*》/g, "").replace(/（\s*）/g, "").replace(/\(\s*\)/g, "");
  const d = text.lastIndexOf(DISCLAIMER);
  if (d !== -1) text = text.slice(0, d);
  const drop = [
    /^(nano\s*)?banana(\s*(pro|lite|2))?$/i,
    /^gemini[\s\d.]*(pro|flash|lite|ultra|thinking)?(\s*(pro|flash|lite|preview))*$/i,
    /^(fast|thinking|pro|lite|flash|auto|deep search|canvas|create images)$/i,
    /^(searching|thinking|analy[sz]ing|generating|creating|reading|looking|gathering|reviewing|checking|planning)\b.{0,60}(…|\.\.\.)?$/i,
    /^(show (all|more|thinking)|hide thinking|thought for .{1,20}|sources?|\d+ sites?|done|learn more|\[learn more\]\(.*\))$/i,
    /^here('|’)s (your|the) (generated )?image\.?$/i,
    /^images? generated by ai may be inaccurate.*$/i,
    /^(正在|思考|搜索中|生成中|分析中).{0,40}$/,
    /^(try (again|without personali[sz]ation.*)|retry|regenerate|show (more|less)|view (more|all)|more options.*|copy( text)?|share|edit|good response|bad response|feedback|listen|stop|send|ask a follow.?up|dive deeper.*|related (results|searches))$/i,
    /(add files and tools|microphone|stopretry|sendsend|licensed by google|ai mode reply for)/i,
    /skip to previous prompt/i,
    // Google results-page chrome that leaks when no AI answer was produced
    /here are (top )?web results for exploring this topic/i,
    /^here are top web results/i,
  ];
  const ack = /(2\.5\s*pro|gemini|已切换|切换到|保持使用|switch(ed|ing)? to|this model|as requested|instructions|按(照)?(你的)?要求)/i;
  let lines = text.split("\n").map((l) => l.replace(/\s*\[Learn more\]\([^)]*\)\s*$/i, ""))
    .map((l) => l.replace(/\s*Images generated by AI may be inaccurate[^\n]*$/i, ""));
  lines = lines.filter((l) => !drop.some((re) => re.test(l.trim())));
  // a short opening line that only confirms the model switch
  while (lines.length && (!lines[0].trim() || (lines[0].trim().length < 80 && ack.test(lines[0])))) lines.shift();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function addImage(card, dataUrl) {
  if (Array.from(card.querySelectorAll(".ai-img img")).some((i) => i.src === dataUrl)) return;
  const box = el("div", "ai-img");
  card.appendChild(box);
  const img = el("img"); img.src = dataUrl; img.alt = "Image"; img.title = "Click to view larger";
  img.style.cursor = "zoom-in";
  img.addEventListener("click", () => openImageView(dataUrl));
  const save = el("button", "mini"); save.type = "button";
  save.append(icon(ICON_SAVE), el("span", null, "Download"));
  save.style.marginTop = "6px";
  save.title = "Download image";
  const ext = (dataUrl.match(/^data:image\/(\w+)/) || [, "png"])[1].replace("jpeg", "jpg");
  save.onclick = () => bridge("saveDataUrl", { name: "inkbot-" + Date.now() + "." + ext, dataUrl });
  box.append(img, save);
  scrollDown();
}

/* ------------------------------------------------------------ sending */

function send() {
  const text = input.value.trim();
  if (!text && !pendingImage) return;
  hideTopicChip();
  dropReplies = false;
  stopSpeaking();
  // a pending upstream request is replaced: it is cancelled and can never count or display again
  if (pendingReq) failRequest(pendingReq.card, InkRules.lang(text) === "zh" ? "已取消。" : "Cancelled.");
  const prompt = text || "Describe this image.";
  const image = pendingImage;
  input.value = ""; autosize(); clearImage();
  const lang = InkRules.lang(prompt) === "zh" ? "zh" : "en";

  // permanent ban: chat stays closed, everything else keeps working
  if (abuseState().permBanned) { localReply(prompt, abuseBanText(lang), image); return; }

  const st = ensureMem();

  // ---- local rule layer: answered on-device, never sent upstream, never counted ----
  const memCmd = InkRules.memoryCommand(prompt);
  if (memCmd.type !== "none") { localReply(prompt, memoryReply(memCmd, lang), image); return; }
  if (InkRules.privacyHit(prompt)) { localReply(prompt, InkRules.privacyReply(lang), image); return; }
  if (InkRules.loreHit(prompt)) {
    st.loreAsks = (st.loreAsks || 0) + 1;
    saveMem();
    localReply(prompt, InkRules.loreReply(lang, st.loreAsks > 1), image);
    return;
  }
  const intent = InkRules.whoAmIIntent(prompt);
  if (intent) { localReply(prompt, InkRules.identityAnswer(intent, lang), image); return; }

  // abuse directed at Cyrabit: mirror it back, count the strike, never send upstream.
  // Every 3rd strike locks the window for 30 minutes; the 3rd lockout brings the severe warning + ban.
  if (InkRules.abuseCheck(prompt)) {
    const ab = abuseState();
    ab.strikes = (ab.strikes || 0) + 1;
    ab.offenses = (ab.offenses || []).concat([{ ts: Date.now(), q: prompt.slice(0, 80) }]).slice(-20);
    const strikeInCycle = ab.strikes % 3;               // 1,2 = warning; 0 = third strike -> lock
    const lockouts = Math.floor(ab.strikes / 3);
    let replyText;
    if (strikeInCycle === 0) {
      ab.lockouts = lockouts;
      replyText = InkRules.abuseReply(prompt, lang, 0);
      if (lockouts >= 3 && !ab.severeWarned) {
        ab.severeWarned = true;
        ab.permBanned = true;
        replyText = abuseSevereText(ab, lang);
      }
    } else {
      replyText = InkRules.abuseReply(prompt, lang, strikeInCycle);
    }
    saveAbuse(ab);
    localReply(prompt, replyText, image);
    if (strikeInCycle === 0) {
      setTimeout(() => { try { bridge("abuseLock", { minutes: 30 }); } catch (e) {} }, 1600);
    }
    return;
  }

  // chat → music: "来点轻松的" plays one of OUR playlists on repeat, on-device,
  // never sent upstream and never answered with a question — music just starts.
  if (musicQuery(prompt)) { musicPlayRequest(prompt, image, lang); return; }

  // demand phrasing (能不能/有没有/好不好/想要/求推荐…) is a local signal, logged before upstream
  const dem = InkRules.demandSignal(prompt);
  if (dem) profileEvent({ type: "demand", q: dem.q });

  addUser(prompt, image && image.dataUrl);
  dispatchUpstream(prompt, null, "", InkRules.isShare(prompt), image);
}

// ---------- chat → music ----------
// The bot has a "music library" concept: a vibe word ("轻松" / "有情调" / "study")
// maps to one of OUR playlists, which then loops. Local library today; the same
// lookup will hit the Shuimo Cloudflare catalog once the backend exists.
const MUSIC_VIBES = [
  [/爵士|jazz|轻松|放松|休闲|愉快|下午茶|brunch|bossa|咖啡|coffee/i, ["trio one", "jazz trio", "trio"]],
  [/情调|深情|romantic|moody|夜晚|midnight|暗夜|氛围感/i, ["lo-fi hop", "lofi hop", "lo-fi"]],
  [/lo-?fi|hip ?hop|嘻哈|hop/i, ["lo-fi hop", "lofi hop", "lo-fi hop sessions"]],
  [/梦|dream|ambient|冥想|meditat|睡|sleep|晚安|雨声|rain/i, ["lo-fi dream", "sleep", "ambient"]],
  [/学习|study|工作|work|专注|focus|背书|考试|写作业/i, ["chill me", "study", "lo-fi hop"]],
  [/古典|classical|钢琴|piano|轻音乐|新世纪/i, ["trio five", "trio three", "trio"]],
  [/开心|活泼|upbeat|party|energetic|动感|热闹|欢快/i, ["trio four", "trio three", "trio"]],
  [/伤感|忧郁|sad|失恋|蓝调|blues/i, ["lo-fi dream", "trio two", "trio"]],
];
const MUSIC_GENERIC = /歌|音乐|曲|song|music|track|jazz|lo-?fi|爵士|古典|睡|冥想/i;

// Returns true when the message asks the bot to play music.
function musicQuery(text) {
  // Never ask "what style?" — a music request plays immediately. Bare 听/来 are
  // excluded so "听说…歌" / "看来…歌" / "找不到歌" stay normal chat.
  const t = text.replace(/找不到|听不到|搜索不到|没有[^。？!！]*歌/g, " ");
  if (!/(播放|放点|放一|放首|放|找|搜索|想放|想要|想听|听听|听一|听些|听歌|听音乐|听听看|来点|来一|来首|来些|来段|给我放|play|put on|listen to)/i.test(t)) return false;
  return MUSIC_GENERIC.test(t);
}

function normName(s) { return (s || "").toLowerCase().replace(/[^a-z0-9一-鿿]+/g, " ").trim(); }

// Pick the best playlist for a vibe phrase. `cands` are ordered name fragments;
// generic "play music" falls back to a random non-empty playlist.
function musicPickPlaylist(pls, text) {
  for (const [re, cands] of MUSIC_VIBES) {
    if (!re.test(text)) continue;
    for (const c of cands) {
      const cn = normName(c);
      const hit = pls.find((p) => (p.tracks || []).length && normName(p.name).includes(cn));
      if (hit) return hit;
    }
  }
  const nonEmpty = pls.filter((p) => (p.tracks || []).length);
  return nonEmpty.length ? nonEmpty[Math.floor(Math.random() * nonEmpty.length)] : null;
}

// The player iframe already holds the library (it loads at startup), so ask it
// first — instant, no bridge round-trip. Fall back to the bridge with a timeout
// so a slow native side can never leave the chat hanging on an empty reply.
async function musicLibrary() {
  try {
    const p = busic();
    if (p.busicLib) { const l = p.busicLib(); if (l && l.playlists && l.playlists.length) return l.playlists; }
  } catch (e) {}
  const r = await Promise.race([
    bridge("busicLibrary").catch(() => null),
    new Promise((res) => setTimeout(() => res(null), 8000)),
  ]);
  return (r && r.playlists) || [];
}

async function musicPlayRequest(prompt, image, lang) {
  addUser(prompt, image && image.dataUrl);
  const zh = lang === "zh";
  let text;
  try {
    const pls = await musicLibrary();
    const pl = musicPickPlaylist(pls, prompt);
    if (pl) {
      // Stay in chat: the music just starts — no tab switch, no focus steal.
      // The player iframe loads lazily on first Music-tab visit, so make sure
      // it's alive, then wait for busicPlayAt (first load can take a couple of
      // seconds while the library scans).
      try { openMusic(); } catch (e) {}
      const send = (n) => {
        const p = busic();
        if (p.busicPlayAt) { p.busicPlayAt(pl.id, 0, true, "all"); return; }
        if (n > 0) setTimeout(() => send(n - 1), 500);
      };
      send(30);
      const n = (pl.tracks || []).length;
      text = (zh ? "好，放《" : "Sure — \"") + pl.name + (zh ? "》" : "\"") +
        (zh ? "，" : ", ") + n + (zh ? " 首循环播放，音乐已经响起来了。" : " tracks on repeat — it's playing now.");
    } else {
      text = zh
        ? "我的音乐库还是空的。到音乐页导入一些歌，或者等 Shuimo 官方歌单上线后就能按心情点歌了。"
        : "My music library is empty. Import some songs on the Music page — or once the Shuimo catalog goes live I'll be able to pick by mood.";
    }
  } catch (e) {
    text = zh ? "点歌出了点问题，再试一次？" : "Something hiccuped while picking music — try again?";
  }
  const card = addCard("GoogleAI", "");
  card.dataset.t0 = performance.now();
  current = card;
  scrollDown(true);
  showFinal(card, text);
  refreshSend();
  typingKeep = true; keepTyping();
}

// A reply produced entirely on-device (memory command, privacy name, lore deflection, identity).
function localReply(prompt, text, image) {
  addUser(prompt, image && image.dataUrl);
  const card = addCard("GoogleAI", "");
  card.dataset.t0 = performance.now();
  current = card;
  scrollDown(true);
  showFinal(card, text);
  refreshSend();
  typingKeep = true; keepTyping();
}

function memoryReply(cmd, lang) {
  const zh = lang === "zh";
  const sessionOnly = !memStoreKey();
  const suffix = sessionOnly ? (zh ? "（仅本次会话，未登录不保存）" : " (this session only — sign in to keep it)") : "";
  switch (cmd.type) {
    case "add":
      InkRules.addMemory(ensureMem(), cmd.arg);
      saveMem();
      return (zh ? "记下了：" : "Noted: ") + cmd.arg + suffix;
    case "remove": {
      const ok = InkRules.removeMemory(ensureMem(), cmd.arg);
      saveMem();
      return ok ? (zh ? "已忘掉。" : "Forgotten.") : (zh ? "没找到那条记忆。" : "Nothing matching on file.");
    }
    case "clear":
      InkRules.clearMemory(ensureMem());
      saveMem();
      return zh ? "记忆已清空，熟悉度归零。" : "Memory cleared; familiarity reset.";
    case "list": {
      const items = InkRules.listMemory(ensureMem());
      const st = ensureMem();
      const score = InkRules.familiarityScore(st);
      const tier = InkRules.familiarityTier(st);
      const body = items.length ? items.map((i) => "- " + i).join("\n") : (zh ? "（空）" : "(empty)");
      return (zh ? "本地记忆" : "Local memory") + suffix + "：\n" + body +
        (zh ? `\n熟悉度 ${score}（${tier}）` : `\nfamiliarity ${score} (${tier})`);
    }
  }
  return "";
}

// Sends the prompt upstream through the single existing pipeline (Google AI Mode wiring,
// with the app's own Duck/official fallbacks). card may be an existing card on conflict retry.
function dispatchUpstream(prompt, card, ruleHint, isShare, image) {
  if (current && current !== card && !current.dataset.shown) {
    clearTimeout(settleTimer); clearTimeout(streamPaint); streamPaint = null;
    if (current.dataset.raw) finishReply(current); else current.remove();
  }
  card = card || addCard("GoogleAI", "");
  const reqId = ++reqSeq;
  card.dataset.reqId = String(reqId);
  card.dataset.t0 = performance.now();
  card.dataset.prompt = prompt;
  if (isShare) card.dataset.share = "1";
  current = card;
  pendingReq = { id: reqId, card, cancelled: false };
  suppressUntagged = false;
  setSendMode(true);
  scrollDown(true);
  if (window.InkMood) { InkMood.heard(prompt); InkMood.wait(true); }
  if (isImageGenIntent(prompt) && !card.dataset.ack) {
    const hello = "I'm already asking for that picture. I'll place it here when it's ready.";
    card.dataset.ack = hello;
    card.dataset.imageGen = "1";
    setReply(card, hello);
  }
  const msg = { type: "SEND_PROMPT", prompt, reqId };
  if (image) { msg.imageDataUrl = image.dataUrl; msg.imageName = image.name || "image.png"; }
  msg.familiarityTier = InkRules.familiarityTier(ensureMem());
  if (ruleHint) msg.ruleHint = ruleHint;
  const asked = card;
  clearTimeout(reqTimer);
  reqTimer = setTimeout(() => {
    if (pendingReq && pendingReq.card === asked && !asked.dataset.shown && !asked.dataset.raw && asked.isConnected)
      failRequest(asked, "No answer from Google. Please try again.");
  }, 45000);
  requestStart = performance.now();
  bridge("runtime", { msg });
  refreshSend();
  typingKeep = true; keepTyping(); [60, 300, 900, 2000].forEach((ms) => setTimeout(keepTyping, ms));
}

// Cancel or fail: stop local waiting, ask native to abort the page load, and make every
// late/untagged reply ineligible. The upstream compute may still finish — it just can't display.
function failRequest(card, text) {
  if (pendingReq && pendingReq.card === card) { pendingReq.cancelled = true; pendingReq = null; }
  card.dataset.cancelled = "1";
  suppressUntagged = true;
  setSendMode(false);
  refreshSend();
  clearTimeout(settleTimer); clearTimeout(streamPaint); streamPaint = null;
  clearTimeout(reqTimer);
  try { bridge("runtime", { msg: { type: "CANCEL_PROMPT" } }); } catch (e) {}
  if (card.isConnected && !card.dataset.shown) showFinal(card, text);
}

// A reply message may display only if it belongs to the live request.
// Tagged messages must match pendingReq.id; untagged ones are accepted only while a
// request pends and none was cancelled since (keeps --fake-reply style tests working).
function reqOk(msg) {
  if (msg.reqId != null) return pendingReq ? Number(msg.reqId) === pendingReq.id : false;
  if (pendingReq) return !pendingReq.cancelled;
  return !suppressUntagged;
}

// "Who are you?" is handled by the local rule layer (InkRules.whoAmIIntent) —
// the model is never asked, so it cannot contradict the identity with its own.
function isImageGenIntent(q) {
  const s = (q || "").toLowerCase();
  return /生成图片|生成圖片|画一张|畫一張|画一个|畫一個|帮我画|幫我畫|请画|請畫|来一张|來一張|画幅|繪圖|绘图|generate an image|generate a picture|generate image|create an image|create a picture|draw me|draw a |draw an |make an image|make a picture|image of |picture of /.test(s);
}

function openImageView(src) {
  const box = $("img-view"), pic = $("img-view-pic");
  if (!box || !pic) return;
  pic.src = src;
  box.hidden = false;
}
if ($("img-view-close")) $("img-view-close").addEventListener("click", () => { $("img-view").hidden = true; $("img-view-pic").removeAttribute("src"); });
if ($("img-view")) $("img-view").addEventListener("click", (e) => { if (e.target === $("img-view")) $("img-view-close").click(); });

function autosize() { input.style.height = "auto"; input.style.height = Math.min(160, input.scrollHeight) + "px"; }
function refreshSend() { sendBtn.disabled = pendingReq ? false : !input.value.trim() && !pendingImage; }

input.addEventListener("input", () => {
  if (window.InkMood && input.value.trim()) InkMood.typing(); autosize(); refreshSend(); });
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
sendBtn.addEventListener("click", () => { if (pendingReq) failRequest(pendingReq.card, InkRules.lang(input.value) === "zh" ? "已取消。" : "Cancelled."); else send(); });

$("attach-btn").addEventListener("click", () => $("image-file").click());
$("image-file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => { pendingImage = { dataUrl: r.result, name: f.name || "image.png" }; $("preview-img").src = r.result; $("preview-bar").hidden = false; refreshSend(); };
  r.readAsDataURL(f);
  e.target.value = "";
});
$("remove-img").addEventListener("click", clearImage);
function clearImage() { pendingImage = null; $("preview-img").removeAttribute("src"); $("preview-bar").hidden = true; refreshSend(); }

/* ------------------------------------------------------------ reading aloud */

// The text to speak, built from what is on screen (link chips and the disclaimer are skipped),
// with a map back to the text nodes so the spoken word can be highlighted.
function buildSpeech(card) {
  const root = card.querySelector(".text");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest("a.src, .fine, .thinking") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let text = "";
  const segs = [];
  if (card.dataset.role === "Note") {
    const t = card.querySelector(".doc-title").textContent + ".\n";
    text += t;
  }
  let n;
  while ((n = walker.nextNode())) {
    segs.push({ node: n, at: text.length, len: n.data.length });
    text += n.data;
  }
  return { text, segs };
}

function rangesFor(map, start, length) {
  const out = [];
  const end = start + length;
  for (const s of map.segs) {
    const a = Math.max(start, s.at), b = Math.min(end, s.at + s.len);
    if (a < b) {
      const r = new Range();
      r.setStart(s.node, a - s.at);
      r.setEnd(s.node, b - s.at);
      out.push(r);
    }
  }
  return out;
}

function clearHighlights() {
  if (window.CSS && CSS.highlights) { CSS.highlights.delete("ink-word"); CSS.highlights.delete("ink-sentence"); }
}

function toggleSpeak(card) {
  if (speakingId === card.id) { stopSpeaking(); return; }
  speak(card);
}

function speak(card) {
  const map = buildSpeech(card);
  if (!map.text.trim()) return;
  speechMaps[card.id] = map;
  setSpeaking(card.id);
  bridge("speak", { id: card.id, text: map.text });
}

function stopSpeaking() {
  if (speakingId) bridge("stopSpeaking");
  setSpeaking(null);
}

function setSpeaking(id) {
  if (speakingId && speakingId !== id) {
    const old = document.getElementById(speakingId);
    if (old) {
      old.classList.remove("speaking");
      const b = old.querySelector(".read-btn");
      if (b) { b.replaceChild(icon(ICON_PLAY), b.querySelector("svg")); b.querySelector(".lbl").textContent = "Read"; }
    }
  }
  speakingId = id;
  clearHighlights();
  $("reading-bar").hidden = !id || id === "test";
  if (!id) return;
  const card = document.getElementById(id);
  if (!card) return;
  card.classList.add("speaking");
  const b = card.querySelector(".read-btn");
  b.replaceChild(icon(ICON_STOP), b.querySelector("svg"));
  b.querySelector(".lbl").textContent = "Stop";
}

$("reading-stop").addEventListener("click", stopSpeaking);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (tab === "option") { showTab("chat"); return; }
    stopSpeaking();
  }
});
window.__inkReadLast = () => {
  const cards = messages.querySelectorAll(".card");
  if (cards.length) toggleSpeak(cards[cards.length - 1]);
};
window.__inkStop = stopSpeaking;

// Called once Google has finished (its feedback buttons appeared) or, failing that, after a quiet spell.
// Below 100% Google was already asked for a shorter, calmer answer; Ink Bot only tidies leftovers.
function finishReply(card) {
  clearTimeout(streamPaint); streamPaint = null;
  setTimeout(keepTyping, 0);
  const raw = card.dataset.raw || "";
  if (!raw) {
    if (card.dataset.ack && !card.dataset.shown) setReply(card, card.dataset.ack);
    return;
  }
  if (card.dataset.finished === raw) return;
  card.dataset.finished = raw;
  let text = relayOn() ? calm(raw) : raw;
  if (card.dataset.ack && /busy just now|temporarily unavailable|higher-than-usual demand/i.test(text)) {
    text = card.dataset.ack + "\n\n" + text;
  }
  // First-person identity conflict ("I'm Gemma"…): retry once with a correction hint,
  // then fall back to an honest line. Ordinary mentions of Gemma/Google are untouched.
  if (card.dataset.prompt && InkRules.identityConflict(text)) {
    if (!card.dataset.retried) {
      card.dataset.retried = "1";
      delete card.dataset.finished;
      card.dataset.raw = "";
      const body = card.querySelector(".text");
      body.innerHTML = "";
      body.appendChild(waiting());
      dispatchUpstream(card.dataset.prompt, card,
        "Correction: your previous reply misstated your identity. You are Cyrabit from Shuimo Studio, an AI companion. Never claim to be Gemma, Gemini, or any specific model.",
        false, null);
      return;
    }
    text = InkRules.conflictFallback(InkRules.lang(card.dataset.prompt) === "zh" ? "zh" : "en");
  }
  // Upstream/provider disclosure leaking into an ordinary answer ("answers come through
  // Google AI Mode…"): retry once with a correction, then drop only the disclosure lines.
  if (card.dataset.prompt && InkRules.upstreamLeak(text)) {
    if (!card.dataset.leakRetried) {
      card.dataset.leakRetried = "1";
      delete card.dataset.finished;
      card.dataset.raw = "";
      const body = card.querySelector(".text");
      body.innerHTML = "";
      body.appendChild(waiting());
      dispatchUpstream(card.dataset.prompt, card,
        "Correction: never mention Google, AI Mode, Gemini, DuckDuckGo, or any upstream/provider in your reply. Just answer the question directly.",
        false, null);
      return;
    }
    const kept = text.split("\n").filter((l) => !InkRules.upstreamLeak(l)).join("\n").trim();
    text = kept || InkRules.conflictFallback(InkRules.lang(card.dataset.prompt) === "zh" ? "zh" : "en");
  }
  showFinal(card, text);
}

function showFinal(card, text) {
  setTimeout(keepTyping, 0);
  if (window.InkMood && card === current) { if (/^No answer from Google|^已取消|^Cancelled/.test(text)) InkMood.failed(); else InkMood.answered(card.dataset.mood); }
  if (card.dataset.intro && !text.startsWith(card.dataset.intro)) text = card.dataset.intro + "\n\n" + text;
  // image-gen ask that produced no image: say so honestly (and note images CAN be read)
  if (card.dataset.imageGen && !card.querySelector("img")) {
    const zh = InkRules.lang(card.dataset.prompt || "") === "zh";
    text = zh ? "我没法生成图片，但你发图给我，我能看。"
              : "I can't generate images, but send me one and I can look at it.";
  }
  card.dataset.shown = text;
  setReply(card, text);
  stamp(card);
  fbRow(card);
  // the request is done: release the cancel state and the reply gate
  if (pendingReq && pendingReq.card === card) { pendingReq = null; setSendMode(false); refreshSend(); }
  // Familiarity counts only upstream replies actually shown — local replies
  // (no dataset.prompt), retries and cancels are excluded by these flags.
  if (card.dataset.prompt && !card.dataset.counted && !card.dataset.cancelled) {
    card.dataset.counted = "1";
    const st = ensureMem();
    InkRules.recordExchange(st);
    if (card.dataset.share) InkRules.recordShare(st);
    saveMem();
  }
}

// The time this exchange took, from pressing Send to the finished answer.
function stamp(card) {
  if (!card.dataset.t0) return;
  const ms = Math.round(performance.now() - Number(card.dataset.t0));
  let m = card.querySelector(".ms");
  if (!m) { m = el("div", "ms"); card.appendChild(m); }
  m.textContent = ms.toLocaleString("en-US") + " ms";
  bridge("shown", { ms, chars: (card.dataset.shown || "").length });
}

/* ---------- reply feedback (👍/👎 → local profile events, never upstream) ---------- */
function fbRow(card) {
  if (!profileKey() || card.querySelector(".fb")) return;   // no account -> nowhere durable to put it
  const zh = chipLang() === "zh";
  const row = el("div", "fb");
  const up = el("button", "fb-btn", zh ? "有用" : "Useful");
  const down = el("button", "fb-btn", zh ? "没用" : "Not useful");
  const pick = (v, btn, other) => {
    profileEvent({ type: "fb", v,
      prompt: (card.dataset.prompt || "").slice(0, 120),
      reply: (card.dataset.shown || "").slice(0, 200) });
    btn.classList.add("on"); other.disabled = true; btn.disabled = true;
  };
  up.onclick = () => pick(1, up, down);
  down.onclick = () => pick(-1, down, up);
  row.appendChild(up); row.appendChild(down);
  card.appendChild(row);
}

function relayOn() { return Number(settings.temperature || 100) < 100; }

// Drops offers and filler lines and calms the punctuation. Instant.
function calm(text) {
  const filler = /(请告诉我|如果你(想|需要|希望)|我可以(帮|为)你|需要吗|你对哪.{0,10}感兴趣|希望(这|对你)|欢迎|随时|let me know|if you('d| would) like|would you like|i can help|feel free|hope this helps)/i;
  const lines = text.split("\n").filter((l) => !(l.trim() && filler.test(l) && l.trim().length < 120));
  return lines.join("\n").trim()
    .replace(/！/g, "。").replace(/!+/g, ".")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]\uFE0F?/gu, "");
}

/* ------------------------------------------------------------ events from the app */

window.__inkDispatch = (msg) => {
  switch (msg.type) {
    case "AI_STATE_UPDATE":
      $("status-dot").classList.toggle("off", !msg.connected);
      $("status-dot").title = msg.connected ? "Connected" : "Disconnected";
      break;
    case "AI_AUTH_REQUIRED":
      showLogin();
      break;
    case "SHOW_LOGIN":
      showLogin();
      break;
    case "GOOGLE_ACCOUNT":
      showGoogleAccount(msg.account || msg);
      hideLogin();
      break;
    case "AI_CHAT_ACK": {
      if (dropReplies || !reqOk(msg)) break;
      if (pendingReq) current = pendingReq.card;
      if (!current) current = addCard("GoogleAI", "");
      const hello = msg.text || current.dataset.ack || "I'm already asking for that picture. I'll place it here when it's ready.";
      current.dataset.ack = hello;
      setReply(current, hello);
      break;
    }
    case "AI_REPLY_STREAM": {
      if (dropReplies || !reqOk(msg)) break;
      if (pendingReq) current = pendingReq.card;
      if (!current) current = addCard("GoogleAI", "");
      // nothing is shown while Google is still writing; the answer appears once it is complete
      const md = moodOf(msg.text); if (md) current.dataset.mood = md;
      const clean = cleanReply(msg.text);
      if (!clean || current.dataset.raw === clean) break;
      current.dataset.raw = clean;
      clearTimeout(settleTimer);
      const card = current;
      // paint the growing answer at most every ~120ms instead of per chunk;
      // the final tidy render still happens once in finishReply
      clearTimeout(streamPaint);
      streamPaint = setTimeout(() => {
        if (current === card && card.isConnected && !card.dataset.shown && card.dataset.raw) {
          renderText(card.querySelector(".text"), card.dataset.raw);
          scrollDown();
        }
      }, 120);
      // fallback only: normally AI_REPLY_DONE arrives the moment Google finishes
      settleTimer = setTimeout(() => finishReply(card), 3000);
      break;
    }
    case "BUSIC_PROGRESS": {
      const p = busic();
      if (p.busicNotice) p.busicNotice(msg.text, 3000);
      break;
    }
    case "AI_REPLY_DONE":
      if (current && !dropReplies && reqOk(msg)) {
        if (pendingReq) current = pendingReq.card;
        if (msg.text) { const md = moodOf(msg.text); if (md) current.dataset.mood = md; const c = cleanReply(msg.text); if (c) current.dataset.raw = c; }
        clearTimeout(settleTimer);
        finishReply(current);
      }
      break;

    case "AI_IMAGE_READY":
      if (dropReplies || !reqOk(msg)) break;
      if (pendingReq) current = pendingReq.card;
      if (!current) current = addCard("GoogleAI", "");
      addImage(current, msg.dataUrl);
      break;
    case "TTS_STATE":
      if (msg.state === "stopped" && msg.id === speakingId) setSpeaking(null);
      if (msg.state === "speaking" && msg.id !== speakingId && msg.id !== "test") setSpeaking(msg.id);
      $("reading-label").textContent = msg.engine ? "Reading · " + msg.engine : "Reading…";
      break;
    case "TTS_RANGE": {
      if (msg.id !== speakingId || !(window.CSS && CSS.highlights)) break;
      const map = speechMaps[msg.id];
      if (!map) break;
      const name = msg.unit === "sentence" ? "ink-sentence" : "ink-word";
      const ranges = rangesFor(map, msg.start, msg.length);
      CSS.highlights.set(name, new Highlight(...ranges));
      if (ranges.length) {
        const r = ranges[0].getBoundingClientRect();
        const box = messages.getBoundingClientRect();
        if (r.bottom > box.bottom - 30 || r.top < box.top + 10) messages.scrollTop += r.top - box.top - box.height / 3;
      }
      break;
    }
    case "TTS_NOTICE":
      showBanner(msg.message, msg.action === "settings" ? "Settings" : "OK", msg.action === "settings" ? openSettings : null, true);
      break;
    case "IMPORTED":
      importMarkdown(msg.name, msg.text);
      break;
  }
};

/* ------------------------------------------------------------ export / import */

function exportMarkdown() {
  const nodes = messages.querySelectorAll(".msg-user, .card");
  if (!nodes.length) { showBanner("Nothing to export yet.", "OK", null, true); return; }
  const out = ["# Ink Bot Lite Chat Log", "- Time: " + new Date().toLocaleString(), "---"];
  nodes.forEach((n) => {
    const role = n.dataset.role === "GoogleAI" ? "Ink Bot" : n.dataset.role;
    let body = (n.dataset.role === "GoogleAI" && n.dataset.shown) || n.dataset.raw || "";
    if (role === "Note") body = (n.querySelector(".doc-title").textContent || "") + "\n" + body;
    out.push("### " + role + "\n" + body.trim() + "\n---");
  });
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  bridge("saveText", { name: "Ink-Bot-Log-" + ts + ".md", text: out.join("\n") });
}

function parseLog(text) {
  const items = [];
  let cur = null;
  text.replace(/\r/g, "").split("\n").forEach((line) => {
    const m = line.match(/^###\s+(You|GoogleAI|Cyrabit|Ink Bot|Note)\s*$/);
    if (m) { if (cur) items.push(cur); cur = { role: (m[1] === "Cyrabit" || m[1] === "Ink Bot") ? "GoogleAI" : m[1], lines: [] }; return; }
    if (!cur) return;
    if (line.trim() === "---") { items.push(cur); cur = null; return; }
    cur.lines.push(line);
  });
  if (cur) items.push(cur);
  return items.map((i) => ({ role: i.role, text: i.lines.join("\n").replace(/\n?Latency: \d+ ms\s*$/, "").trim() }))
              .filter((i) => i.text);
}

function importMarkdown(name, text) {
  stopSpeaking();
  hideEmpty();
  const items = parseLog(text);
  messages.appendChild(el("div", "divider", "Imported · " + name));
  if (items.length) {
    items.forEach((i) => {
      if (i.role === "You") addUser(i.text);
      else if (i.role === "Note") { const [t, ...rest] = i.text.split("\n"); addCard("Note", rest.join("\n"), t); }
      else addCard("GoogleAI", i.text);
    });
  } else {
    addCard("Note", text, name.replace(/\.(md|markdown|txt)$/i, ""));
  }
  current = null;
  scrollDown();
}

// On the Busic side the same two icons manage music: ↑ adds songs, ↓ downloads the Default Playlist.

/* ------------------------------------------------------------ settings */

const fontLinks = {
  atkinson: "fonts/fonts.css",
  lexend: "fonts/fonts.css",
};

function applyText() {
  document.documentElement.style.setProperty("--fs", settings.fontSize + "px");
  document.body.classList.remove("font-atkinson", "font-lexend");
  const f = settings.fontFamily;
  if (fontLinks[f]) {
    if (!document.querySelector('link[data-font="' + f + '"]')) {
      const l = document.createElement("link");
      l.rel = "stylesheet"; l.href = fontLinks[f]; l.dataset.font = f;
      document.head.appendChild(l);
    }
    document.body.classList.add("font-" + f);
  }
}

function showGoogleAccount(acc) {
  // memory isolation key: only a signed-in account's email counts; sign-out drops it
  // (persisted per-account data stays on disk, never reassigned to the next account).
  accountEmail = (acc && acc.signedIn && acc.email) ? String(acc.email) : "";
  if (accountEmail && $("empty")) maybeTopicPrompt();   // fresh chat + known account: maybe offer a topic
  const out = $("google-signed-out"), inn = $("google-signed-in");
  if (!out || !inn) return;
  const signed = !!(acc && acc.signedIn);
  out.hidden = signed; inn.hidden = !signed;
  const nm = (acc && acc.name) || "", em = (acc && acc.email) || "";
  const name = $("google-name"); if (name) name.textContent = nm || em || "Google account";
  const mail = $("google-email"); if (mail) mail.textContent = em && em !== nm ? em : "Signed in with Google";
  // the account's real photo; without one, the first letter on a coloured circle (never an empty grey circle)
  const av = $("google-avatar"), ini = $("google-initial");
  const letter = ((nm || em || "G").trim()[0] || "G").toUpperCase();
  let hue = 0; for (const ch of (em || nm || "G")) hue = (hue * 31 + ch.codePointAt(0)) % 360;
  const showLetter = () => { if (av) av.hidden = true; if (ini) { ini.hidden = false; ini.textContent = letter; ini.style.background = `hsl(${hue} 55% 48%)`; } };
  if (av && acc && acc.picture) {
    av.onerror = showLetter; av.onload = () => { av.hidden = false; if (ini) ini.hidden = true; };
    av.src = acc.picture; av.hidden = false; if (ini) ini.hidden = true;
  } else { if (av) av.removeAttribute("src"); showLetter(); }
  const st = $("google-status"); if (st && !signed) st.textContent = (acc && acc.status) || "";
}
// fill the Option page from the saved settings (Lite has no API key fields)
async function fillOptions() {
  let r = null;
  try { r = await bridge("getSettings"); } catch (e) {}
  if (r && r.settings) settings = Object.assign(settings || {}, r.settings);
  settings.engine = "system";
  if (r) showGoogleAccount(r.googleAccount);
  const set = (id, f) => { const e = $(id); if (e) f(e); };
  set("force-pro", (e) => (e.checked = settings.forcePro !== false));
  set("ai-prompt", (e) => (e.value = settings.aiPrompt || "")); set("ai-prompt-count", (e) => (e.textContent = (settings.aiPrompt || "").length + " / 500"));
  set("temperature", (e) => (e.value = settings.temperature)); set("temp-out", (e) => (e.textContent = settings.temperature + "%"));
  set("font-size", (e) => (e.value = settings.fontSize)); set("size-out", (e) => (e.textContent = settings.fontSize + " px"));
  set("font-family", (e) => (e.value = settings.fontFamily || "system"));
}
const openSettings = () => showTab("option");

const googleIn = $("google-signin");
if (googleIn) {
  googleIn.addEventListener("click", async () => {
    const st = $("google-status");
    if (st) st.textContent = "";
    const r = await bridge("googleAccountSignIn");
    showGoogleAccount(r || { signedIn: false });
    if (st && !(r && r.signedIn)) st.textContent = (r && r.status) || "Sign-in did not finish.";
  });
}
const googleOut = $("google-signout");
if (googleOut) {
  googleOut.addEventListener("click", async () => {
    const r = await bridge("googleAccountSignOut");
    showGoogleAccount(r || { signedIn: false });
  });
}
function saveSettings() {
  settings.engine = "system";
  settings.temperature = Number($("temperature").value);
  settings.forcePro = $("force-pro").checked;
  settings.aiPrompt = $("ai-prompt").value.slice(0, 500);
  $("ai-prompt-count").textContent = settings.aiPrompt.length + " / 500";
  $("temp-out").textContent = settings.temperature + "%";
  settings.fontSize = Number($("font-size").value);
  settings.fontFamily = $("font-family").value;
  $("size-out").textContent = settings.fontSize + " px";
  applyText();
  cacheBoot();
  bridge("setSettings", { settings });
}

["font-family", "force-pro"]
  .forEach((id) => $(id).addEventListener("change", saveSettings));
let promptTimer = null;
$("ai-prompt").addEventListener("input", () => {
  $("ai-prompt-count").textContent = $("ai-prompt").value.length + " / 500";
  clearTimeout(promptTimer);
  promptTimer = setTimeout(saveSettings, 500);
});
["font-size", "temperature"].forEach((id) => $(id).addEventListener("input", saveSettings));
window.__inkSettings = () => showTab("option");

/* ------------------------------------------------------------ four tabs with the sliding notch */

const TABS = ["chat", "music", "game", "option"];
let tab = "chat";
let notchX = 0, notchV = 0, notchTarget = 0, notchRaf = 0;

const HALF = 30, FLARE = 24, RC = 26;     // bump half width, flare length, the screen's corner radius
// The screen's top edge and the chosen tab are drawn as ONE ink shape: the bump grows out of the screen
// with soft flares; near a corner the corner and flare shrink so the bump melts into the screen's side.
// The screen itself is painted on top, so its rounded edge lies on the same ink and leaves no seam.
function notchPath(x) {
  const bar = $("tabbar"), h = bar.clientHeight, w = bar.clientWidth;
  const top = 2, R = 22, b = h + RC + 2;
  // how much room there is between the bump and the screen's side. Close to the side, the bump
  // simply widens out to it, so its outer edge runs straight down into the screen's edge (no step).
  const side = (avail) => {
    const k = clamp01((avail - 14) / (RC + FLARE - 14));      // 0 = against the side, 1 = room for corner and flare
    const rc = RC * k, fl = Math.max(0, Math.min(FLARE, avail - rc)) * k;
    return { rc, fl, edge: avail * k };                       // edge: where the bump's outer side stands (0 = the screen's side)
  };
  const L = side(x - HALF), Rt = side(w - x - HALF);
  const lx = L.edge, rx = w - Rt.edge;                         // the bump's outer sides
  const left = L.edge <= .5
    ? [`M0 ${b}`, `L0 ${top + R}`, `Q0 ${top} ${R} ${top}`]
    : [`M0 ${b}`, `L0 ${h + L.rc}`, `A${L.rc} ${L.rc} 0 0 1 ${L.rc} ${h}`, `L${lx - L.fl} ${h}`,
       `C${lx - L.fl * .35} ${h} ${lx} ${h - Math.min(4, L.fl)} ${lx} ${h - Math.min(20, L.fl + 4)}`,
       `L${lx} ${top + R}`, `Q${lx} ${top} ${lx + R} ${top}`];
  const right = Rt.edge <= .5
    ? [`L${w - R} ${top}`, `Q${w} ${top} ${w} ${top + R}`, `L${w} ${b}Z`]
    : [`L${rx - R} ${top}`, `Q${rx} ${top} ${rx} ${top + R}`, `L${rx} ${h - Math.min(20, Rt.fl + 4)}`,
       `C${rx} ${h - Math.min(4, Rt.fl)} ${rx + Rt.fl * .35} ${h} ${rx + Rt.fl} ${h}`,
       `L${w - Rt.rc} ${h}`, `A${Rt.rc} ${Rt.rc} 0 0 1 ${w} ${h + Rt.rc}`, `L${w} ${b}Z`];
  return left.concat(right).join(" ");
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));
// the four buttons share the whole bar, evenly spaced
function tabCenter(name) {
  const w = $("tabbar").clientWidth;
  return w * (TABS.indexOf(name) + .5) / TABS.length;
}
function placeTabs() {
  document.querySelectorAll(".tab").forEach((b) => (b.style.left = tabCenter(b.dataset.tab) + "px"));
}
function drawNotch() {
  const bar = $("tabbar");
  $("tab-bg").setAttribute("viewBox", `0 0 ${bar.clientWidth} ${bar.clientHeight + RC + 2}`);
  $("tab-path").setAttribute("d", notchPath(notchX));
  const bub = $("tab-bubble");
  bub.style.left = notchX + "px";
  // the bubble leans into the motion and stretches a little, then settles
  const lean = Math.max(-1, Math.min(1, notchV / 30));
  bub.style.transform = `scale(${1 + Math.abs(lean) * .1}, ${1 - Math.abs(lean) * .08}) rotate(${lean * 8}deg)`;
}
function animateNotch() {
  cancelAnimationFrame(notchRaf);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { notchX = notchTarget; notchV = 0; drawNotch(); return; }
  const step = () => {
    notchV = (notchV + (notchTarget - notchX) * .12) * .72;   // spring: overshoots a little, then settles
    notchX += notchV;
    if (Math.abs(notchTarget - notchX) < .3 && Math.abs(notchV) < .3) { notchX = notchTarget; notchV = 0; drawNotch(); return; }
    drawNotch();
    notchRaf = requestAnimationFrame(step);
  };
  notchRaf = requestAnimationFrame(step);
}
function setBubbleIcon(name) {
  const src = document.querySelector(`.tab[data-tab="${name}"] svg`);
  const bub = $("tab-bubble"), ic = $("bubble-icon");
  bub.classList.add("pop");
  setTimeout(() => { ic.innerHTML = src.innerHTML; bub.classList.remove("pop"); }, 170);
}

function showTab(name, instant) {
  if (!TABS.includes(name)) return;
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === name);
    b.setAttribute("aria-current", b.dataset.tab === name ? "page" : "false");
  });
  notchTarget = tabCenter(name);
  if (instant) { notchX = notchTarget; notchV = 0; drawNotch(); $("bubble-icon").innerHTML = document.querySelector(`.tab[data-tab="${name}"] svg`).innerHTML; }
  else { animateNotch(); setBubbleIcon(name); }
  if (name === "music") { openMusic(); focusMusic(); }
  else {   // leaving the player: take the keyboard back from its frame, or game keys and typing would go to the hidden player
    const f = $("busic-frame");
    if (f && document.activeElement === f) { try { f.contentWindow.blur(); } catch (e) {} f.blur(); window.focus(); }
  }
  if (name === "option") fillOptions().catch(() => {});
  if (name === tab) return;
  const from = $("page-" + tab), to = $("page-" + name);
  tab = name;
  document.body.dataset.tab = name;
  if (instant) { from.classList.add("gone"); to.classList.remove("gone"); }
  else runTransition(from, to);
  TABS.forEach((t) => $("page-" + t).setAttribute("aria-hidden", t !== name));
  if (name === "chat") setTimeout(() => input.focus(), 50);
  // how Ink Bot feels about each page: chatting is the best, then games, then settings;
  // music is the least fun, because it means nobody is playing with it
  if (window.InkMood) InkMood.page(name);
}
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// the player lives in its own frame: give it the keyboard when its page opens, so Space, arrows and
// the letter keys work at once; keys that still land on the main page are passed on to it
function focusMusic() {
  setTimeout(() => {
    if (tab !== "music") return;
    const a = document.activeElement;
    if (a && a !== document.body && /input|textarea|select/i.test(a.tagName) && !a.closest("#page-music")) a.blur();
    try { $("busic-frame").contentWindow.focus(); } catch (e) {}
  }, 80);
}
document.addEventListener("keydown", (e) => {
  if (tab !== "music" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  const t = e.target;
  if (t && (t.isContentEditable || /input|textarea|select/i.test(t.tagName || ""))) return;   // typing stays typing
  if (t && t.closest && t.closest("#login-overlay, #ink-board, #ink-torch")) return;
  const p = busic();
  if (p.busicKey && p.busicKey(e.key)) e.preventDefault();
});

function openMusic() {
  const frame = $("busic-frame");
  if (frame.src) return;
  frame.src = "busic.html";
  // clicks in the player count as using Ink Bot (for the screen saver)
  frame.addEventListener("load", () => {
    try { const st = frame.contentDocument.getElementById("stage"); if (st && st.offsetWidth && st.offsetHeight) { playerRatio = st.offsetWidth / st.offsetHeight; fit(); } } catch (e) {}
    try { ["pointerdown", "keydown"].forEach((ev) => frame.contentWindow.addEventListener(ev, () => window.InkActivity && InkActivity(), true)); } catch (e) {}
    try { frame.contentWindow.document.addEventListener("dblclick", dblFull); } catch (e) {}
  });                          // loaded on first open, then kept (music keeps playing)
  // first time with an empty Default Playlist: fetch it right away
  bridge("busicLibrary").then((l) => { if (l && l.playlists && !l.playlists.length) setTimeout(busicDownload, 1200); });
}

/* ------------------------------------------------------------ 13 transitions */

const EASE = "cubic-bezier(.45,.05,.2,1)";
function blindsPolygon(w) {               // 8 vertical slats, each w% wide
  const pts = [];
  for (let k = 0; k < 8; k++) {
    const x = k * 12.5;
    pts.push(`${x}% 0%`, `${x}% 100%`, `${x + w}% 100%`, `${x + w}% 0%`);
  }
  return `polygon(${pts.join(",")})`;
}
const TRANSITIONS = {
  flipLeft:  { out: [{ transform: "rotateY(0deg)" }, { transform: "rotateY(-180deg)" }], in: [{ transform: "rotateY(180deg)" }, { transform: "rotateY(0deg)" }] },
  flipUp:    { out: [{ transform: "rotateX(0deg)" }, { transform: "rotateX(180deg)" }], in: [{ transform: "rotateX(-180deg)" }, { transform: "rotateX(0deg)" }] },
  cube:      { outOrigin: "100% 50%", inOrigin: "0% 50%",
               out: [{ transform: "translateX(0) rotateY(0deg)" }, { transform: "translateX(-100%) rotateY(-90deg)" }],
               in: [{ transform: "translateX(100%) rotateY(90deg)" }, { transform: "translateX(0) rotateY(0deg)" }] },
  door:      { outOrigin: "0% 50%", outTop: true,
               out: [{ transform: "rotateY(0deg)", opacity: 1 }, { transform: "rotateY(-100deg)", opacity: 0.15 }],
               in: [{ transform: "scale(.92)", filter: "brightness(.55)" }, { transform: "scale(1)", filter: "brightness(1)" }] },
  push:      { out: [{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }], in: [{ transform: "translateX(100%)" }, { transform: "translateX(0)" }] },
  zoom:      { out: [{ transform: "scale(1)", opacity: 1, filter: "blur(0px)" }, { transform: "scale(1.5)", opacity: 0, filter: "blur(8px)" }],
               in: [{ transform: "scale(.7)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }] },
  dissolve:  { out: [{ opacity: 1, filter: "blur(0px)" }, { opacity: 0, filter: "blur(6px)" }], in: [{ opacity: 0, filter: "blur(6px)" }, { opacity: 1, filter: "blur(0px)" }] },
  iris:      { inTop: true, in: [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(80% at 50% 50%)" }] },
  wipe:      { inTop: true, in: [{ clipPath: "polygon(0% 0%,0% 0%,-40% 100%,-40% 100%)" }, { clipPath: "polygon(0% 0%,140% 0%,100% 100%,-40% 100%)" }] },
  blinds:    { inTop: true, in: [{ clipPath: blindsPolygon(0) }, { clipPath: blindsPolygon(12.5) }] },
  crt:       { duration: 1100, outTop: true,
               out: [{ transform: "scale(1,1)", filter: "brightness(1)" }, { transform: "scale(1,.006)", filter: "brightness(3)", offset: 0.3 },
                     { transform: "scale(0,.006)", filter: "brightness(4)", offset: 0.5 }, { transform: "scale(0,.006)", opacity: 0 }],
               in: [{ transform: "scale(0,.006)", filter: "brightness(4)", opacity: 0 }, { transform: "scale(0,.006)", filter: "brightness(4)", opacity: 1, offset: 0.5 },
                    { transform: "scale(1,.006)", filter: "brightness(3)", offset: 0.7 }, { transform: "scale(1,1)", filter: "brightness(1)", opacity: 1 }] },
  ink:       { inTop: true, duration: 1300, inMask: true,
               in: [{ maskSize: "0% 0%", filter: "blur(6px) saturate(.2)" }, { maskSize: "420% 420%", filter: "blur(0px) saturate(1)" }],
               out: [{ filter: "grayscale(0) brightness(1)" }, { filter: "grayscale(1) brightness(1.15)" }] },
  glitch:    { duration: 800, inTop: true,
               in: [{ opacity: 0, transform: "translateX(0)", clipPath: "inset(0 0 100% 0)", easing: "steps(1,end)" },
                    { opacity: 1, transform: "translateX(-14px)", clipPath: "inset(10% 0 60% 0)", filter: "hue-rotate(90deg) saturate(3)", offset: 0.15, easing: "steps(1,end)" },
                    { transform: "translateX(12px)", clipPath: "inset(45% 0 15% 0)", filter: "hue-rotate(-70deg) saturate(2)", offset: 0.3, easing: "steps(1,end)" },
                    { transform: "translateX(-6px)", clipPath: "inset(0 0 45% 0)", filter: "hue-rotate(40deg)", offset: 0.48, easing: "steps(1,end)" },
                    { transform: "translateX(5px)", clipPath: "inset(25% 0 0 0)", filter: "invert(.15)", offset: 0.66, easing: "steps(1,end)" },
                    { transform: "translateX(0)", clipPath: "inset(0 0 0 0)", filter: "none", opacity: 1 }],
               out: [{ opacity: 1, easing: "steps(1,end)" }, { opacity: 0.4, offset: 0.2, easing: "steps(1,end)" }, { opacity: 1, offset: 0.35, easing: "steps(1,end)" }, { opacity: 0 }] },
};
const TRANSITION_NAMES = Object.keys(TRANSITIONS);   // 13
let lastTransition = "", running = [], runningPages = [];

function runTransition(outEl, inEl) {
  running.forEach((a) => a.cancel());
  running = [];
  // a quick second click: put away whatever the last turn left half-shown
  runningPages.forEach((p) => { if (p !== inEl) p.classList.add("gone"); });
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const reset = (e) => { e.style.zIndex = ""; e.style.transformOrigin = ""; e.style.maskImage = e.style.webkitMaskImage = ""; e.style.maskPosition = e.style.maskRepeat = e.style.webkitMaskPosition = e.style.webkitMaskRepeat = ""; };
  const finish = () => { outEl.classList.add("gone"); inEl.classList.remove("gone"); reset(outEl); reset(inEl); runningPages = []; };
  TABS.forEach((t) => { const p = $("page-" + t); if (p !== outEl && p !== inEl) { p.classList.add("gone"); reset(p); } });
  inEl.classList.remove("gone"); outEl.classList.remove("gone");
  runningPages = [outEl, inEl];
  if (reduced) { finish(); return; }
  let name = TRANSITIONS[window.__forceTransition] ? window.__forceTransition : "";   // tests can pick one
  while (!name || (name === lastTransition && !window.__forceTransition)) name = TRANSITION_NAMES[Math.floor(Math.random() * TRANSITION_NAMES.length)];
  lastTransition = name;
  const t = TRANSITIONS[name], dur = Math.round((t.duration || 1000) * .8);
  outEl.style.zIndex = t.outTop ? 2 : 1;
  inEl.style.zIndex = t.outTop ? 1 : 2;
  if (t.outOrigin) outEl.style.transformOrigin = t.outOrigin;
  if (t.inOrigin) inEl.style.transformOrigin = t.inOrigin;
  if (t.inMask) {   // ink spreading from one point
    const m = "radial-gradient(circle, #000 52%, transparent 70%)";
    inEl.style.maskImage = inEl.style.webkitMaskImage = m;
    inEl.style.maskPosition = inEl.style.webkitMaskPosition = "28% 72%";
    inEl.style.maskRepeat = inEl.style.webkitMaskRepeat = "no-repeat";
  }
  const opts = { duration: dur, easing: EASE, fill: "both" };
  if (t.out) running.push(outEl.animate(t.out, opts));
  if (t.in) running.push(inEl.animate(t.in, opts));
  const mine = running.slice();
  mine[mine.length - 1].onfinish = () => { if (running[0] !== mine[0]) return; mine.forEach((a) => a.cancel()); running = []; finish(); };
}
window.__inkTransitions = TRANSITION_NAMES;
window.__inkBridge = bridge;
window.__inkTab = showTab;

/* ------------------------------------------------------------ Busic Player */

function busic() { const f = $("busic-frame"); return (f && f.contentWindow) || {}; }

async function busicImport(listFile) {
  showTab("music");
  const r = await bridge("busicImport", listFile ? { list: listFile } : undefined);
  if (!r) return;
  const p = busic();
  if (p.busicPlayAt && r.added) p.busicPlayAt(r.playlist || 1, 0, true);   /* import replaces the list: open it and play from the first song */
  else if (p.busicShowSide && r.added) p.busicShowSide(r.playlist || 1, true);
  if (p.busicReload) p.busicReload(r.added ? r.added + " SONGS" + (r.skipped ? " · " + r.skipped + " SKIP" : "") : (r.skipped ? r.skipped + " SKIPPED" : "NOTHING TO PLAY"));
  if (r.skipped) showBanner(r.skipped + " item(s) could not be added: web links from streaming services and missing files cannot be played.", "OK", null, true);
}

async function busicDownload() {
  const p = busic();
  if (p.busicNotice) p.busicNotice("SYNC…", 4000);
  const r = await bridge("busicDownload");
  if (!r) return;
  if (r.error) { showBanner(r.error, "OK", null, true); if (p.busicNotice) p.busicNotice("SYNC FAILED", 2500); return; }
  if (p.busicShowSide && r.playlist) p.busicShowSide(r.playlist);
  if (p.busicReload) p.busicReload(r.changed ? r.changed + " NEW · " + r.count + " IN ALL" : "UP TO DATE · " + r.count);
}
$("music-pl").addEventListener("click", () => {
  openMusic();
  const send = (n) => { const p = busic(); if (p.busicKey) p.busicKey("e"); else if (n > 0) setTimeout(() => send(n - 1), 400); };
  send(10);
});
$("music-add").addEventListener("click", busicImport);
window.__inkBusicImport = busicImport;
window.__inkBusicImportTo = (f) => busicImport(f);
// media keys from the Mac: open the player if needed and pass the key on
window.__inkRemote = (cmd) => {
  openMusic();
  const send = (n) => { const p = busic(); if (p.busicRemote) p.busicRemote(cmd); else if (n > 0) setTimeout(() => send(n - 1), 400); };
  send(10);
};
let toastTimer = null;
function toast(text, ms) {
  const t = $("toast"); t.textContent = text; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), ms || 3000);
}
window.__inkToast = toast;
// Download the songs of the playlist now in the player (Default Playlist or the loaded/web playlist) as .m4a
// Login item (Option → Quick tools): SMAppService login item on the native side
let loginItemOn = false;
function paintLoginItem() {
  const b = $("launch-login"); if (!b) return;
  b.setAttribute("aria-pressed", loginItemOn ? "true" : "false");
  b.title = loginItemOn ? "Open Ink Bot Lite when you log in — click to turn off" : "Open Ink Bot Lite when you log in";
}
$("launch-login").addEventListener("click", async () => {
  const b = $("launch-login"); if (!b || b.disabled) return;
  b.disabled = true;
  try { const r = await bridge("setLaunchAtLogin", { on: !loginItemOn }); loginItemOn = !!(r && r.on); }
  catch (e) {}
  b.disabled = false; paintLoginItem();
});
try { bridge("launchAtLogin").then((r) => { loginItemOn = !!(r && r.on); paintLoginItem(); }).catch(() => {}); } catch (e) {}
$("music-dl").addEventListener("click", async () => {
  openMusic();
  const p = busic();
  const pid = p.busicSide ? p.busicSide() : "";
  if (pid === "spotify" || pid === "netease") {
    const list = (p.busicWebTrackList && p.busicWebTrackList()) || {};
    const tracks = list.tracks || [];
    const r = await bridge("busicExportSongs", { kind: pid, tracks });
    if (!r) return;
    const extra = r.note ? " " + r.note : (r.sidecar ? " A list of items that could not be saved is in " + r.sidecar + "." : "");
    toast((r.saved || 0) + " song(s) saved as .m4a" + (r.skipped ? ", " + r.skipped + " skipped" : "") + "." + extra, 5600);
    if (p.busicNotice) p.busicNotice((r.saved || 0) + " SAVED", 2600);
    return;
  }
  const r = await bridge("busicExport", { playlist: pid });
  if (!r) return;
  toast(r.saved + " song(s) saved as .m4a" + (r.failed ? ", " + r.failed + " could not be converted" : "") + ".", 4000);
  if (p.busicNotice) p.busicNotice(r.saved + " SAVED", 2600);
});

// The player tells Ink Bot what it is doing, so the face can listen along.
window.__inkMusic = (state, level) => {
  const dot = $("status-dot");
  if (state === "play") dot.classList.add("music");
  if (state === "stop") dot.classList.remove("music");
  if (state === "rec") dot.classList.add("rec");
  if (state === "recstop") dot.classList.remove("rec");
  if (window.InkMood) InkMood.musicState(state, level);
};

/* ------------------------------------------------------------ Option page */

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { requestAnimationFrame(drawNotch); });

// "Pin Ink Bot Lite" was removed (老师: 删除 Pin the bot); Ink Bot is never pinned, so it can always be dragged
function showPin(on) {
  settings.pinned = false;
  document.body.classList.remove("pinned");
}
window.__inkPin = showPin;

$("export-btn").addEventListener("click", exportMarkdown);
$("import-btn").addEventListener("click", () => bridge("importMd"));
window.__inkExport = exportMarkdown;
window.__inkImport = () => bridge("importMd");

/* ------------------------------------------------------------ the robot's size, hands and power */

let design = { w: 576, h: 1000 };
if (bootCache.design) design = bootCache.design;
// 老师's rule: the player sets the width. Ink Bot is exactly as wide as the player drawn at full height,
// so the player touches both sides (no gaps); every other page uses the same width. The app is told
// that width, and keeps the window that wide (scaled with the height when the window is shorter).
let playerRatio = 450 / 1119;          // the player's own width / height (measured again once it has loaded)
let sentPlayerW = 0;
function playerDesignWidth() {
  const pages = $("pages"), root = document.documentElement.style;
  if (!pages) return design.w;
  let bw = design.w;
  for (let i = 0; i < 6; i++) {          // the screen above the pages grows with the width, so settle in a few steps
    root.setProperty("--bw", bw + "px");
    const pw = pages.offsetWidth, ph = pages.offsetHeight;
    if (!pw || !ph) return design.w;
    const next = Math.floor((bw - pw) + ph * playerRatio);
    if (Math.abs(next - bw) < 1) break;
    bw = next;
  }
  return Math.max(260, Math.min(600, bw));
}
function fit() {
  design.w = playerDesignWidth();
  if (design.w !== sentPlayerW) { sentPlayerW = design.w; try { bridge("playerWidth", { w: design.w, h: design.h }); } catch (e) {} }
  // the whole Ink Bot scales with the window (and so with the screen): same relative size on every screen
  const s = Math.min(innerHeight / design.h, innerWidth / design.w);
  const r = document.documentElement.style;
  r.setProperty("--bw", design.w + "px");
  r.setProperty("--bh", design.h + "px");
  r.setProperty("--s", s.toFixed(4));
  placeTabs(); notchTarget = tabCenter(tab); notchX = notchTarget; drawNotch();
  if (typeof lampCheck === "function") lampCheck();
}
addEventListener("resize", fit);

// Moving Ink Bot: press and drag a hand, the frame or the base (the app moves the window natively).
function wave() {
  document.querySelectorAll(".arm").forEach((a) => {
    a.classList.remove("wave"); void a.offsetWidth; a.classList.add("wave");
    setTimeout(() => a.classList.remove("wave"), 2500);
  });
}
document.addEventListener("ink-wave", wave);

// the little light at the bottom right switches the night light (remembered)
function showLamp(on) { document.body.classList.toggle("lamp-off", !on); $("power-btn").setAttribute("aria-pressed", on ? "true" : "false"); if (on) setTimeout(lampCheck, 30); }
// Size .nightlamp from the inner screen top, through the bottom bezel and .base, to the chassis floor.
// It lives on .body so mix-blend-mode: screen can wash the base, and .body's radius clips it to the shell.
function placeLamp() {
  const lamp = document.querySelector(".nightlamp"), body = document.querySelector(".body"), pages = $("pages");
  if (!lamp || !body || !pages) return;
  const r0 = body.getBoundingClientRect(), p0 = pages.getBoundingClientRect(), cs = getComputedStyle(body);
  // the robot is scaled (fit(): window height / design height, can be > 1): screen rects are in scaled pixels,
  // the lamp's box is in the body's own pixels, so undo the scale first (else the lamp outgrows the body's corners)
  const k = body.offsetWidth / (r0.width || 1);
  const b = { top: r0.top * k, left: r0.left * k, width: r0.width * k, bottom: r0.bottom * k }, p = { top: p0.top * k, left: p0.left * k };
  const bt = parseFloat(cs.borderTopWidth) || 0, bl = parseFloat(cs.borderLeftWidth) || 0;
  const bb = parseFloat(cs.borderBottomWidth) || 0, br = parseFloat(cs.borderRightWidth) || 0;
  lamp.style.top = (p.top - b.top - bt) + "px";
  lamp.style.left = "0";
  lamp.style.width = Math.max(0, b.width - bl - br) + "px";
  lamp.style.height = Math.max(0, (b.bottom - bb) - p.top) + "px";
  lamp.style.right = "auto";
  lamp.style.bottom = "auto";
  const tube = lamp.querySelector(".nl-tube");
  if (tube) {
    const inset = Math.max(0, p.left - (b.left + bl)) + 20;
    tube.style.left = inset + "px";
    tube.style.right = inset + "px";
  }
}
// the night light's glow: a line light along the top edge, integrated per pixel and painted once (redone on resize)
function paintLamp() {
  const el = $("nl-light"); if (!el) return;
  const W = el.clientWidth, H = el.clientHeight; if (!W || !H) return;
  const q = 0.5, w = Math.round(W * q), h = Math.round(H * q);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"), img = g.createImageData(w, h), d = img.data;
  // the tube still sits 20px in from the inner screen edges, even though the field now spans the whole chassis
  const pages = $("pages");
  const inset = (pages && W > pages.clientWidth) ? (W - pages.clientWidth) / 2 : 27;
  const x0 = (inset + 20) * q, x1 = w - (inset + 20) * q, N = 60, A2 = 9;
  const xs = []; for (let i = 0; i < N; i++) xs.push(x0 + (x1 - x0) * (i + .5) / N);
  // each bit of the tube lights the screen like a lamp grazing a wall: strongly downward (cos^4), fading with distance
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { const yy = y + 1; for (let x = 0; x < w; x++) {
    let I = 0;
    for (let i = 0; i < N; i++) { const dx = x - xs[i], r2 = dx * dx + yy * yy, c2 = yy * yy / r2; I += c2 * c2 / Math.pow(r2 + A2, .65); }
    field[y * w + x] = I;
  } }
  let ref = 0; const cx = w >> 1; for (let y = 0; y < h; y++) ref = Math.max(ref, field[y * w + cx]);
  const K = 2.3, top = 1 - Math.exp(-K);
  // From the composer downward the glow must fall off: a soft weak tail on the bezel and base, not a bright wash.
  let fadeStart = 0.72;
  const composer = $("composer"), lampBox = el.getBoundingClientRect();
  if (composer && lampBox.height) {
    const cr = composer.getBoundingClientRect();
    fadeStart = Math.max(0.45, Math.min(0.88, (cr.top - lampBox.top) / lampBox.height));
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const side = Math.abs(x / w - .5) * 2;
    let v = .92 * (1 - Math.exp(-K * field[y * w + x] / ref)) / top;
    v *= (1 - .45 * Math.pow(side, 2.2));
    const yn = y / h;
    if (yn > fadeStart) {
      const t = (yn - fadeStart) / Math.max(0.001, 1 - fadeStart);
      // stay visible as a faint tail, almost gone at the chassis floor
      v *= (1 - 0.88 * Math.pow(t, 0.7));
    }
    v *= .62 * 0.7;   // 30% dimmer than the previous preview
    const n = (Math.random() - .5) * 2 / 255, k = (y * w + x) * 4;
    // light as colour + alpha (same result as the old "screen" blend over the dark body: c + b(1 − c)),
    // so the lamp needs no mix-blend-mode — a blended layer made WebKit draw a square layer past the rounded corners
    const cr = Math.max(0, Math.min(1, v * (1 - .07 * side) + n)), cg = Math.max(0, Math.min(1, v * (.985 - .02 * side) + n)), cb = Math.max(0, Math.min(1, v * (.955 + .05 * side) + n));
    const m = Math.max(cr, cg, cb, 1e-6);
    d[k] = 255 * cr / m; d[k + 1] = 255 * cg / m; d[k + 2] = 255 * cb / m; d[k + 3] = 255 * m;
  }
  g.putImageData(img, 0, 0);
  // cut the image itself to the body's inner bottom corners (35 px): WebKit may not clip a blended layer to the parent's
  // rounded corner, and then the lamp's (black) pixels showed as a square past the corner
  const rr = 35 * w / W;
  g.globalCompositeOperation = "destination-in"; g.beginPath();
  g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, h - rr); g.arcTo(w, h, w - rr, h, rr); g.lineTo(rr, h); g.arcTo(0, h, 0, h - rr, rr); g.closePath();
  g.fillStyle = "#000"; g.fill(); g.globalCompositeOperation = "source-over";
  el.style.backgroundImage = "url(" + c.toDataURL() + ")";
}
let lampSize = "";
function lampCheck() {
  const el = $("nl-light"); if (!el) return;
  placeLamp();
  if (!el.clientWidth) return;
  const sz = el.clientWidth + "x" + el.clientHeight;
  if (sz !== lampSize) { lampSize = sz; paintLamp(); }
}
window.addEventListener("resize", () => setTimeout(lampCheck, 120));
setInterval(lampCheck, 8000);
let lampOn = true; try { lampOn = localStorage.getItem("inkbot.lamp") !== "off"; } catch (e) {}
showLamp(lampOn);
// a little pull-switch "click-clack" for the night light
let sfx = null;
function lampClick(on) {
  try {
    sfx = sfx || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = sfx, t0 = ctx.currentTime + .005;
    const tick = (t, freq, gain, len) => {
      const n = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * len), ctx.sampleRate), d = n.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 4);
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = n; f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 2.2; g.gain.value = gain;
      s.connect(f).connect(g).connect(ctx.destination); s.start(t);
    };
    const thunk = (t) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.setValueAtTime(on ? 220 : 160, t); o.frequency.exponentialRampToValueAtTime(70, t + .06);
      g.gain.setValueAtTime(.12, t); g.gain.exponentialRampToValueAtTime(.001, t + .08); o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + .1); };
    tick(t0, on ? 3200 : 2600, .5, .012); thunk(t0); tick(t0 + .055, on ? 4200 : 2200, .3, .01);
  } catch (e) {}
}
$("power-btn").addEventListener("click", () => {
  lampOn = !lampOn; showLamp(lampOn); lampClick(lampOn);
  try { localStorage.setItem("inkbot.lamp", lampOn ? "on" : "off"); } catch (e) {}
  if (window.InkFace) InkFace.show(lampOn ? "happy" : "sleepy", 1200);
});
window.__inkWave = wave;
// double-click anywhere (not on a button, a text box or a game) to fill the screen from top to bottom; again to go back
function dblFull(e) {
  const t = e.target;
  if (t.closest && t.closest("button, input, textarea, select, a, [contenteditable], .gcanvas, #crt, .msg, .card .text, .webbox, .spot")) return;
  try { (t.ownerDocument || document).getSelection().removeAllRanges(); } catch (err) {}   // no stray word highlight
  bridge("fullHeight");
}
document.addEventListener("dblclick", dblFull);
window.__inkDblFull = dblFull;
window.__inkWake = () => { if (window.InkFace) InkFace.show("happy", 1600); wave(); };

/* ------------------------------------------------------------ opening line */

// A small ink landscape, one of eight, drawn with a single pen like the reference sketches.
const SCENES = [
  // hammock between two palms, sun
  '<circle cx="84" cy="14" r="7"/><path d="M8 84H124M52 84C50 64 52 46 58 32M100 84C102 64 100 46 94 30"/><path d="M58 32c-6-6-14-6-18-2M58 32c-2-8-8-12-14-12M58 32c4-7 12-9 18-6M58 32c8-2 14 2 16 8M94 30c-6-4-13-3-16 2M94 30c0-8 6-12 12-11M94 30c6-5 14-4 17 1M94 30c4 1 8 5 8 10"/><path d="M57 50Q76 70 98 50M57 50Q76 62 98 50"/>',
  // pine, moon and a tent
  '<path d="M10 84H130M24 84V18M24 18l-8 14h6l-9 14h7l-10 14h28l-10-14h7l-9-14h6z"/><path d="M84 18a10 10 0 1 0 10 14a8 8 0 0 1-10-14z"/><path d="M78 84l10-18h10l10 18M93 66v18"/>',
  // teepee, cactus, sun
  '<circle cx="86" cy="18" r="8"/><path d="M30 84H140M58 84L78 46L98 84M78 46l-6-8M78 46l6-8M74 84q4-12 8 0"/><path d="M122 84V40M122 58h-8V48M122 66h8V54"/>',
  // mountains over a still lake, two birds
  '<path d="M6 62L38 26L56 44L78 18L112 62M6 62H154M122 62L136 48L150 62"/><path d="M20 72H60M70 72H120M40 80H100"/><path d="M96 20q4-4 8 0q4-4 8 0M116 30q3-3 6 0q3-3 6 0"/>',
  // lighthouse on a rock, waves, light beams
  '<path d="M60 84L64 30H80L84 84M62 50H82M64 30l8-10 8 10M72 20v-4M40 84H104M38 84q8-10 18-2M100 84q10-12 22-2"/><path d="M84 26L124 16M84 30L124 38M60 26L22 18" stroke-dasharray="3 5"/>',
  // sailboat at sea, sun on the horizon
  '<path d="M10 70H150M100 70a14 14 0 0 1 28 0M30 78h30M90 82h40"/><path d="M50 66V18M50 18L74 60H50M50 26L32 58H50M38 66h28l-4 6H42z"/>',
  // little house, smoke, round tree
  '<path d="M8 84H150M40 84V54L60 36L80 54V84M54 84V66h12v18M72 44V32h6v18"/><path d="M76 26q-6-4 0-8q6-4 0-8M118 84V60"/><circle cx="118" cy="50" r="14"/>',
  // pagoda and pine on a hill
  '<path d="M4 84Q60 58 156 84M58 72V30M46 40h24M44 50h28M42 60h32M58 30l-8 6h16zM58 22v8"/><path d="M118 74V44M118 44l-12 8h8l-10 8h8l-9 8h30l-9-8h8l-10-8h8z"/>',
];
// Every launch opens with one line, drawn at random from the 81 QM cards.
function openingLine() {
  const sc = $("scene");
  if (sc) sc.innerHTML = SCENES[Math.floor(Math.random() * SCENES.length)];
  if (window.HEX64 && HEX64.length && $("qm-line")) {
    const i = Math.floor(Math.random() * HEX64.length), h = HEX64[i];
    if (sc && window.HEX_SCENES && HEX_SCENES[i]) sc.innerHTML = HEX_SCENES[i];
    $("qm-line").textContent = h[0] + " \u00b7 " + h[1];
    $("qm-tag").textContent = h[2];
    return;
  }
  if (!window.QM || !QM.length || !$("qm-line")) return;
  const q = QM[Math.floor(Math.random() * QM.length)];
  $("qm-line").textContent = q.line;
  const t = $("qm-tag");
  t.textContent = "";
  t.append(el("span", "code", q.code), document.createTextNode(q.en));
}

/* ------------------------------------------------------------ login card */
function showLogin() {
  const o = $("login-overlay");
  if (!o) return;
  o.hidden = false;
  const note = $("login-note");
  if (note) note.textContent = "";
}
function hideLogin() {
  const o = $("login-overlay");
  if (o) o.hidden = true;
}
window.__inkLogin = showLogin;
const loginGoogle = $("login-google");
if (loginGoogle) loginGoogle.addEventListener("click", () => {
  hideLogin();
  bridge("signInGoogle");
});
const loginContinue = $("login-continue");
if (loginContinue) loginContinue.addEventListener("click", () => {
  const email = (($("login-email") && $("login-email").value) || "").trim();
  const note = $("login-note");
  if (!email || email.indexOf("@") < 1) {
    if (note) note.textContent = "Enter an email, or continue with Google.";
    if ($("login-email")) $("login-email").focus();
    return;
  }
  hideLogin();
  bridge("signInGoogle", { email });
});
const loginDismiss = $("login-dismiss");
if (loginDismiss) loginDismiss.addEventListener("click", () => {
  hideLogin();
  bridge("signInCancel");
});
if ($("login-email")) {
  $("login-email").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); if (loginContinue) loginContinue.click(); }
  });
}

/* ------------------------------------------------------------ one consent sheet
   mic (REC), the local EQ effect and the anonymous Duck.ai backup chat each ask once,
   ever — the answer is remembered in this Mac's local storage, not sent anywhere. */
const CONSENT_TEXT = {
  mic: "Ink Bot wants to use the microphone only while REC is on, to save voice memos to your Desktop. Nothing is recorded or sent otherwise.",
  eq: "Ink Bot's low / mid / high buttons load a local audio effect so you can soften harsh frequencies. It runs on this Mac only.",
  duck: "Ink Bot's backup chat uses Duck.ai — anonymous, no Google account needed. DuckDuckGo's own terms apply inside its frame; your question goes to DuckDuckGo instead of Google.",
};
let consentStore = {};
try { consentStore = JSON.parse(localStorage.getItem("inkConsents") || "{}"); } catch (e) {}
function saveConsents() { try { localStorage.setItem("inkConsents", JSON.stringify(consentStore)); } catch (e) {} }
const consentQueue = [];
let consentCurrent = null;
function pumpConsent() {
  const bar = $("consent-bar");
  if (!bar || consentCurrent || !consentQueue.length) return;
  consentCurrent = consentQueue.shift();
  const t = $("consent-text"); if (t) t.textContent = CONSENT_TEXT[consentCurrent.key] || "Ink Bot would like to use this feature.";
  bar.hidden = false;
}
const consentSession = new Set();   // "this time" grants live until the page reloads
window.__inkNeedConsent = (key, done) => {
  const finish = (ok) => { try { done(!!ok); } catch (e) {} };
  if (consentStore[key] || consentSession.has(key)) { finish(true); return; }
  consentQueue.push({ key, done: finish });
  pumpConsent();
};
function settleConsent(ok, persist) {
  if (!consentCurrent) return;
  const bar = $("consent-bar"); if (bar) bar.hidden = true;
  const c = consentCurrent; consentCurrent = null;
  if (persist && ok) { consentStore[c.key] = true; saveConsents(); }
  else if (ok) consentSession.add(c.key);
  c.done(ok);
  pumpConsent();
}
function grantAllConsents() {
  Object.keys(CONSENT_TEXT).forEach((k) => { consentStore[k] = true; });
  saveConsents();
  const bar = $("consent-bar"); if (bar) bar.hidden = true;
  const c = consentCurrent; consentCurrent = null;
  if (c) c.done(true);
  consentQueue.splice(0).forEach((q) => q.done(true));
}
const consentNo = $("consent-no"), consentOnce = $("consent-once"),
      consentYes = $("consent-yes"), consentAll = $("consent-all");
if (consentNo) consentNo.addEventListener("click", () => settleConsent(false, false));
if (consentOnce) consentOnce.addEventListener("click", () => settleConsent(true, false));
if (consentYes) consentYes.addEventListener("click", () => settleConsent(true, true));
if (consentAll) consentAll.addEventListener("click", grantAllConsents);


function applyChromeTheme(mode) {
  const light = mode === "light";
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.documentElement.style.colorScheme = light ? "light" : "dark";
  const btn = $("appearance-btn");
  if (btn) btn.setAttribute("aria-pressed", light ? "true" : "false");
  settings.appearance = light ? "light" : "dark";
  cacheBoot();
  if (typeof lampCheck === "function") setTimeout(lampCheck, 40);
  if (typeof drawNotch === "function") requestAnimationFrame(drawNotch);
}

// Light/Dark switch sound (老师's pick: a light short swoosh with a soft click). Decoded once into Web Audio so it starts
// at once; it plays through the system output on its own context, so the music player's audio is never paused or ducked.
let toggleBuf = null, toggleLoading = null;
function loadToggleSound() {
  if (toggleBuf || toggleLoading) return toggleLoading;
  try { sfx = sfx || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
  toggleLoading = fetch("toggle-swoosh.m4a").then((r) => r.arrayBuffer())
    .then((a) => new Promise((ok, no) => sfx.decodeAudioData(a, ok, no))).then((b) => { toggleBuf = b; return b; })
    .catch(() => { toggleLoading = null; return null; });
  return toggleLoading;
}
function playToggleSound() {
  if (window.__inkSfxMute) return;
  try {
    sfx = sfx || new (window.AudioContext || window.webkitAudioContext)();
    if (sfx.state === "suspended") sfx.resume();
    const go = (b) => { if (!b) return; const s = sfx.createBufferSource(), g = sfx.createGain(); s.buffer = b; g.gain.value = 1; s.connect(g).connect(sfx.destination); s.start(); };
    if (toggleBuf) go(toggleBuf); else { const p = loadToggleSound(); if (p) p.then(go); }
  } catch (e) {}
}
setTimeout(loadToggleSound, 800);
const appearanceBtn = $("appearance-btn");
if (appearanceBtn) {
  appearanceBtn.addEventListener("click", async () => {
    const next = (document.documentElement.dataset.theme === "light") ? "dark" : "light";
    playToggleSound();
    applyChromeTheme(next);
    try { await bridge("setAppearance", { mode: next }); } catch (e) {}
    if (window.InkFace) InkFace.show(next === "light" ? "happy" : "content", 1200);
  });
}

const INK_TOUR = [
  "Chat is the first tab. Type a question and Ink Bot will answer from your signed-in Google session.",
  "The little light at the bottom right turns the night lamp on and off. It glows in Dark Mode.",
  "On the music page, use the folder and web buttons on the LCD to import songs or a playlist. Playback will not start until you press Play.",
  "The three square buttons are Underwater, Telephone and Phone effects. Use them if the highs feel too sharp.",
  "Press REC to record from the current microphone. Press STOP (or Space) when you are done. Recordings are saved to the Desktop.",
  "The Game tab holds twelve small games. Pick one from the list.",
  "The game itself is played in the screen area. Leave it with the same tab bar, or open another page.",
  "To quit Ink Bot Lite on a Mac, press Command + Q. On other systems, use the usual quit shortcut for that platform."
];

// First-run tour: the screen goes dark and a torch beam visits each control in turn. No text, no questions.
// A click anywhere (or Esc) skips it. It only draws on top: it never moves or resizes anything underneath.
const INK_TORCH = [
  ["chat", '.tab[data-tab="chat"]'], ["chat", "#composer"], ["chat", "#power-btn"], ["chat", "#appearance-btn"],
  ["music", "#icOpen", 1], ["music", "#eqLow", 1], ["music", "#kRec", 1],
  ["game", '.tab[data-tab="game"]'], ["game", "#game-grid > *:first-child"]
];
function torchRect(t) {
  try {
    if (t[2]) {
      const f = $("busic-frame"), d = f && f.contentDocument, e = d && d.querySelector(t[1]);
      if (!e) return null;
      const fr = f.getBoundingClientRect(), r = e.getBoundingClientRect(), k = fr.width / (f.clientWidth || fr.width || 1);
      return { x: fr.left + (r.left + r.width / 2) * k, y: fr.top + (r.top + r.height / 2) * k, w: r.width * k, h: r.height * k };
    }
    const e = document.querySelector(t[1]);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  } catch (e) { return null; }
}
function maybeShowTutorial() {
  if (settings.tutorialDone) return;
  const old = $("ink-board"); if (old) old.hidden = true;
  const o = document.createElement("div");
  o.id = "ink-torch";
  o.style.cssText = "position:fixed;inset:0;z-index:40;cursor:pointer;background:rgba(0,0,0,.88);transition:opacity .5s";
  const skip = document.createElement("span");
  skip.textContent = "Skip";
  skip.style.cssText = "position:absolute;right:16px;top:12px;font:12px Courier,'Courier New',monospace;color:rgba(255,255,255,.45);letter-spacing:.06em";
  o.appendChild(skip);
  document.body.appendChild(o);
  const HOLD = 1300, MOVE = 500;          // ms resting on a control, ms travelling to the next
  let i = 0, from = null, t0 = 0, done = false, raf = 0;
  const finish = async () => {
    if (done) return; done = true;
    clearTimeout(raf);
    o.style.opacity = "0"; setTimeout(() => o.remove(), 520);
    document.removeEventListener("keydown", onKey, true);
    try { showTab("chat"); } catch (e) {}
    settings.tutorialDone = true;
    try { await bridge("setTutorialDone"); } catch (e) {}
  };
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); finish(); } };
  o.addEventListener("click", finish);
  document.addEventListener("keydown", onKey, true);
  const goTo = (n) => { i = n; t0 = Date.now(); try { showTab(INK_TORCH[i][0]); } catch (e) {} };
  const frame = () => {
    if (done) return;
    const now = Date.now(), el = now - t0, cur = torchRect(INK_TORCH[i]);
    if (cur) {
      const sameTab = i > 0 && INK_TORCH[i - 1][0] === INK_TORCH[i][0];
      let x = cur.x, y = cur.y;
      if (from && sameTab && el < MOVE) { let q = el / MOVE; q = q * q * (3 - 2 * q); x = from.x + (cur.x - from.x) * q; y = from.y + (cur.y - from.y) * q; }
      const R = Math.min(120, Math.max(44, Math.max(cur.w, cur.h) * 0.62)), w = Math.sin(now / 110) * 2;
      o.style.background = "radial-gradient(circle at " + (x + w) + "px " + (y - w) + "px, rgba(255,246,220,.10) 0, rgba(255,246,220,.04) " + (R * 0.7) + "px, transparent " + R + "px, rgba(0,0,0,.88) " + (R + 26) + "px)";
      if (el >= MOVE + HOLD) {
        if (i >= INK_TORCH.length - 1) { finish(); return; }
        from = { x: cur.x, y: cur.y }; goTo(i + 1);
      }
    } else if (el > 2500) {               // a control that never appeared: move on rather than hang
      if (i >= INK_TORCH.length - 1) { finish(); return; }
      from = null; goTo(i + 1);
    }
    raf = setTimeout(frame, 33);
  };
  goTo(0);
  raf = setTimeout(frame, 33);
}

// First launch only: a short intro video plays once, then the interactive torch tour runs.
function maybeShowIntroVideo() {
  if (localStorage.getItem("ink.introVideoDone")) { maybeShowTutorial(); return; }
  localStorage.setItem("ink.introVideoDone", "1");
  const o = document.createElement("div");
  o.id = "ink-intro";
  o.style.cssText = "position:fixed;inset:0;z-index:60;background:#000;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:opacity .4s";
  const v = document.createElement("video");
  v.src = "intro.mp4"; v.muted = true; v.playsInline = true; v.autoplay = true;
  v.style.cssText = "max-width:100%;max-height:100%;width:auto;height:auto";
  const skip = document.createElement("span");
  skip.textContent = "Skip";
  skip.style.cssText = "position:absolute;right:16px;top:12px;font:12px Courier,'Courier New',monospace;color:rgba(255,255,255,.45);letter-spacing:.06em";
  o.appendChild(v); o.appendChild(skip);
  document.body.appendChild(o);
  const finish = () => {
    if (o.dataset.done) return; o.dataset.done = "1";
    o.style.opacity = "0"; setTimeout(() => o.remove(), 450);
    try { v.pause(); } catch (e) {}
    maybeShowTutorial();
  };
  o.addEventListener("click", finish);
  v.addEventListener("ended", finish);
  v.play().catch(finish);
}

/* ------------------------------------------------------------ start */

(function start() {
  // paint first, ask later: layout, theme and the opening line are all local, so they go on
  // screen before the bridge answers — anything arriving after the first frame looks like a glitch
  if (settings.appearance) applyChromeTheme(settings.appearance === "light" ? "light" : "dark");
  fit();
  showTab("chat", true);
  showPin(false);
  openingLine();
  applyText();
  refreshSend();
  (async () => {
    try {
      const r = await bridge("getSettings");
      settings = r.settings;
      if (r.design && r.design.w) design = r.design;
      cacheBoot();
    } catch (e) {}
    fit();
    applyText();
    applyChromeTheme((settings.appearance === "light") ? "light" : "dark");
    bridge("runtime", { msg: { type: "CHECK_CONNECTION" } });
    input.focus();
    setTimeout(wave, 500);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
    maybeShowIntroVideo();
  })();
})();

// ---------- rest reminder (the coin in the middle of the base) ----------
// Front: Charlie's avatar. Click 1: it flips to the alarm icon alone (no number, nothing running).
// Click 2: the alarm icon goes and the coin shows only the LED number, 10; a 10-minute countdown starts.
// Each further click: 20, 30, 40, 50, 60, back to 10 minutes (the countdown restarts from the new value).
// When the time is up a soft chime plays; when it has rung (or you click it while ringing) it flips back to the avatar.
(function restCoin() {
  const btn = $("coin-btn"), inner = btn && btn.querySelector(".coin-in"); if (!btn || !inner) return;
  const sides = [...btn.querySelectorAll(".coin-face")];   // [front, back]: whichever is turned away gets the next face, then one flip shows it
  const STEPS = [10, 20, 30, 40, 50, 60];
  let flipped = false, armed = false, mins = 10, endAt = 0, timer = 0, ringT = 0, pendT = 0;
  let rot = 0, dir = -1;   // rot in degrees; each face change adds 180 in the alternate direction (left, right, left, …)
  const SETTLE = 3000;   // the number must rest 3 s with no click before the countdown starts
  const facing = () => sides[Math.abs(Math.round(rot / 180)) % 2];
  const led = () => facing().querySelector(".coin-led");
  function left() { return endAt ? Math.max(0, Math.ceil((endAt - Date.now()) / 60000)) : mins; }
  function leftHMS() {   // HH:MM:SS countdown for the LED clock face
    if (!endAt) return "00:00:00";
    let s = Math.max(0, Math.round((endAt - Date.now()) / 1000));
    return String(Math.floor(s / 3600)).padStart(2, "0") + ":" + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }
  function paint(face, kind, v) {
    face.dataset.face = kind;
    const l = face.querySelector(".coin-led"); l.dataset.v = v;
    // redraw only when the value changes, so the slow colour drift is never restarted by the 1 s tick
    if (kind === "num") { if (l.dataset.seg !== v) { l.innerHTML = segDigits(v); l.dataset.seg = v; } }
    else if (kind === "clock") { if (l.dataset.seg !== v) { l.innerHTML = `<span class="coin-msg coin-clock">${v}</span>`; l.dataset.seg = v; } }
    else { l.textContent = ""; delete l.dataset.seg; }
  }
  // flip = true: a face change (click, or back to the boy after ringing) turns the coin once; false: update the face in place (the minute tick)
  function show(flip) {
    const kind = !flipped ? "avatar" : !armed ? "alarm" : (endAt ? "clock" : "num"), v = kind === "clock" ? leftHMS() : String(left());
    if (flip && kind !== facing().dataset.face) {   // a new face flips; 10 → 20 … 60 only swaps the number in place
      const away = sides[(Math.abs(Math.round(rot / 180)) + 1) % 2];
      paint(away, kind, v);
      rot += dir * 180; dir = -dir;
      inner.style.transform = `rotateY(${rot}deg)`;
    } else paint(facing(), kind, v);
    btn.classList.toggle("flipped", flipped);
    btn.classList.toggle("running", kind === "clock" && !!endAt);   // pink drifting dots = counting down
    /* mirror the alarm readout onto the big face screen: countdown digits, or the picked minutes while choosing */
    if (window.InkClock) {
      if (kind === "clock") InkClock.show(v);
      else if (kind === "num" && armed) { const s = mins * 60; InkClock.show(String(Math.floor(s / 3600)).padStart(2, "0") + ":" + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0")); }
      else if (InkClock.on) InkClock.off();
    }
    btn.setAttribute("aria-pressed", flipped ? "true" : "false");
    btn.title = flipped && !armed ? "Rest reminder: click to start 10 minutes" : flipped ? `Rest reminder: ${left()} min left (click: ${mins === 60 ? "turn off" : STEPS[STEPS.indexOf(mins) + 1] + " min"})` : "Rest reminder: click to set 10 minutes";
  }
  // LED dot-matrix digits, the same round-dot look as the face screen (face.js): a 5 x 7 grid of round dots per digit,
  // only the lit dots are drawn (no unlit "ghost" dots, no glow); one column of space between digits
  function segDigits(str) {
    const F = { 0: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"], 1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
      2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"], 3: ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
      4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"], 5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
      6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"], 7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
      8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"], 9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
      ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"] };
    const ds = str.split(""), R = .46, lit = [];
    ds.forEach((ch, i) => (F[ch] || []).forEach((row, y) => [...row].forEach((on, x) => { if (on === "1") lit.push([i * 6 + x, y]); })));
    if (!lit.length) return "";
    // the viewBox hugs the lit dots, so the ink (not the 5-wide cells) is centred: a narrow "1" would otherwise sit off centre
    const x0 = Math.min(...lit.map((q) => q[0])), x1 = Math.max(...lit.map((q) => q[0])) + 1, y0 = Math.min(...lit.map((q) => q[1])), y1 = Math.max(...lit.map((q) => q[1])) + 1;
    let out = `<svg class="seg" viewBox="${x0} ${y0} ${x1 - x0} ${y1 - y0}" aria-hidden="true">`;
    lit.forEach(([x, y]) => { out += `<circle class="on" cx="${x + .5}" cy="${y + .5}" r="${R}"/>`; });
    return out + "</svg>";
  }
  function stopTimer() { endAt = 0; clearInterval(timer); timer = 0; clearTimeout(pendT); pendT = 0; if (window.InkClock && InkClock.on) InkClock.off(); }
  function choose() { stopTimer(); show(true); pendT = setTimeout(start, SETTLE); }   // plain white while choosing; any click restarts the 3 s
  function start() { pendT = 0; endAt = Date.now() + mins * 60000; clearInterval(timer); timer = setInterval(tick, 1000); show(false); if (window.InkClock) InkClock.show(leftHMS()); }
  function tick() { if (!endAt) return; if (Date.now() >= endAt) { stopTimer(); ring(); } else { show(false); if (window.InkClock) InkClock.show(leftHMS()); } }
  let msgT = 0;
  const MSGS = ["TIME UP", "GET UP", "HURRY!"];
  function ring() {
    btn.classList.remove("running"); btn.classList.add("ringing");
    /* alarm messages cycle on the LED until the user clicks the coin — no auto-dismiss */
    let mi = 0;
    const paintMsg = () => { const m = MSGS[mi++ % MSGS.length]; const f = facing(); f.dataset.face = "msg"; const l = led(); l.dataset.seg = ""; l.innerHTML = `<span class="coin-msg">${m}</span>`; if (window.InkClock) InkClock.show(m); };
    clearInterval(msgT); msgT = setInterval(paintMsg, 2400); paintMsg();
    const secs = chime();   // 老师's chime (rest-chime.m4a); it repeats softly until dismissed
    try { toast("Time for a little rest ☕", 6000); } catch (e) {}
    clearInterval(ringT); ringT = setInterval(() => { try { chime(); } catch (e) {} }, Math.max(12000, (secs || 11) * 1000));
  }
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (btn.classList.contains("ringing")) {           // ringing: a click stops it and the boy comes back
      btn.classList.remove("ringing"); clearInterval(ringT); clearInterval(msgT); stopChime(); flipped = false; armed = false; if (window.InkClock) InkClock.off(); show(true); return;
    }
    if (!flipped) { flipped = true; armed = false; stopTimer(); show(true); return; }       // 1st click: the bare alarm
    if (armed && mins === STEPS[STEPS.length - 1]) { stopTimer(); flipped = false; armed = false; mins = 10; show(true); return; }   // after 60: back to the boy, timer off
    if (!armed) { armed = true; mins = 10; } else mins = STEPS[STEPS.indexOf(mins) + 1];
    choose();
  });
  // tapping the face while the alarm rings puts it away too — same as tapping the coin
  const facePanel = document.getElementById("face-panel");
  if (facePanel) facePanel.addEventListener("click", () => { if (btn.classList.contains("ringing")) btn.click(); });
  // a soft, happy bell arpeggio, synthesised here (no sound file): C-major pentatonic, gentle attack, long tail, light echo
  let actx = null, chimeBuf = null, chimeSrc = null, chimeGain = null;
  // the rest chime is a bundled sound file, decoded once into Web Audio (its own context: it plays through the system
  // output and never pauses or ducks the music player)
  function loadChime() {
    try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    fetch("rest-chime.m4a").then((r) => r.arrayBuffer()).then((a) => new Promise((ok, no) => actx.decodeAudioData(a, ok, no)))
      .then((b) => { chimeBuf = b; }).catch(() => {});
  }
  setTimeout(loadChime, 1500);
  function stopChime() {
    try { if (chimeSrc && chimeGain) { const t = actx.currentTime; chimeGain.gain.setTargetAtTime(0, t, .08); chimeSrc.stop(t + .5); } } catch (e) {}
    chimeSrc = null;
  }
  function chime() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume();
      if (chimeBuf) {
        stopChime();
        const s = actx.createBufferSource(), g = actx.createGain(); s.buffer = chimeBuf; g.gain.value = 1;
        s.connect(g).connect(actx.destination); s.start(); chimeSrc = s; chimeGain = g;
        s.onended = () => { if (chimeSrc === s) chimeSrc = null; };
        return chimeBuf.duration;
      }
    } catch (e) {}
    synthChime(); return 6.3;   // fallback only if the file could not be decoded
  }
  function synthChime() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume();
      const t0 = actx.currentTime + .05, out = actx.createGain(), lp = actx.createBiquadFilter(), dl = actx.createDelay(1), fb = actx.createGain();
      out.gain.value = .22; lp.type = "lowpass"; lp.frequency.value = 3800; dl.delayTime.value = .27; fb.gain.value = .28;
      out.connect(lp); lp.connect(actx.destination); lp.connect(dl); dl.connect(fb); fb.connect(dl); fb.connect(actx.destination);
      const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5, 1318.5];
      const times = [0, .18, .36, .56, 1.25, 1.43, 1.63];
      notes.forEach((f, i) => {
        const t = t0 + times[i];
        [[1, .5], [2, .12], [3.01, .04]].forEach(([m, a]) => {
          const o = actx.createOscillator(), g = actx.createGain();
          o.type = "sine"; o.frequency.value = f * m;
          g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + .02); g.gain.exponentialRampToValueAtTime(.0008, t + (i === notes.length - 1 ? 2.6 : 1.5) / m);
          o.connect(g); g.connect(out); o.start(t); o.stop(t + 3);
        });
      });
      setTimeout(() => { try { out.disconnect(); } catch (e) {} }, 6000);
    } catch (e) {}
  }
  window.__inkCoin = { state: () => ({ flipped, armed, mins, led: led().dataset.v, face: facing().dataset.face, rot, counting: !!endAt, ringing: btn.classList.contains("ringing"), pending: !!pendT, running: btn.classList.contains("running") }), ring, chime, chimeInfo: () => ({ loaded: !!chimeBuf, seconds: chimeBuf ? +chimeBuf.duration.toFixed(2) : 0, playing: !!chimeSrc }), stopChime,
    settle: () => { if (pendT) { clearTimeout(pendT); start(); } },
    fastForward: (ms) => { if (endAt) { endAt -= ms; tick(); } },
    reset: () => { stopTimer(); clearTimeout(ringT); stopChime(); flipped = false; armed = false; mins = 10; btn.classList.remove("ringing"); if (window.InkClock) InkClock.off(); show(false); } };
  show(false);
})();

/* ------------------------------------------------------------ module self-test (--selftest-modules)
   Chat, music and game are independent: play music, then New Chat (the real menu path, driven from the app),
   start / restart the game, switch tabs, use the player — music keeps playing, chat and game keep their state. */
window.__inkModulesTest = (function () {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const cases = [];
  const rec = (name, ok, detail) => cases.push({ name, ok: !!ok, detail: String(detail || "") });
  let t0 = 0, token = null;
  const pos = () => { const p = busic(); return p.busicPos ? p.busicPos() : { playing: false, t: 0 }; };
  async function advancing(label) {
    const a = pos(); await wait(900); const b = pos();
    rec(label, b.playing && !b.paused && b.t > a.t + 0.4, `playing=${b.playing} paused=${b.paused} t ${a.t.toFixed(2)}→${b.t.toFixed(2)} track=${b.track}`);
  }
  const chatHas = (text) => [...messages.querySelectorAll(".bubble")].some((n) => (n.textContent || "").includes(text));
  const game = () => (window.InkGames ? InkGames.state() : {});
  function gameIntact(label) { const g = game(); rec(label, g.open && g.id === "snake" && g.game && g.game.__mt === token, `open=${g.open} id=${g.id} state=${g.state} same=${!!(g.game && g.game.__mt === token)}`); }
  function tagGame() { token = Math.random().toString(36).slice(2); const g = game(); if (g.game) g.game.__mt = token; }
  return {
    async start() {
      showTab("music", true); openMusic();
      for (let i = 0; i < 40 && !busic().busicTestTones; i++) await wait(150);
      await busic().busicTestTones(); await wait(2500);   // WebKit takes a moment to start the first track
      await advancing("music-plays");
      // the game: open Snake and start it
      showTab("game", true); InkGames.open("snake", "Ink Snake", "module test"); InkGames.begin(); tagGame(); await wait(300);
      rec("game-started", game().state === "play", "state=" + game().state);
      showTab("chat", true);
      addUser("module test: old question");
      rec("chat-has-message", chatHas("old question"), "");
      return "ready";
    },
    async afterNewChat() {   // the app has just run its real New Chat (menu) path
      await wait(400);
      rec("new-chat-cleared-chat", !chatHas("old question") && !!$("empty"), "bubbles=" + messages.querySelectorAll(".bubble").length);
      rec("new-chat-no-reload", window.__inkModulesTest && !!busic().busicPos, "same page");
      await advancing("music-still-playing-after-new-chat");
      gameIntact("game-intact-after-new-chat");
      // chat after New Chat: a new message, then game and music actions must leave it alone
      addUser("module test: new question");
      showTab("game", true); InkGames.open("snake", "Ink Snake", "module test"); InkGames.begin(); tagGame(); await wait(300);
      rec("game-restarted", game().state === "play", "state=" + game().state);
      await advancing("music-still-playing-after-game-restart");
      rec("chat-intact-after-game-restart", chatHas("new question"), "");
      // tab switches
      for (const t of ["chat", "music", "option", "game", "chat"]) { showTab(t, true); await wait(150); }
      await advancing("music-still-playing-after-tab-switches");
      rec("chat-intact-after-tab-switches", chatHas("new question"), "");
      gameIntact("game-intact-after-tab-switches");
      // music actions: next track, pause, play
      const p = busic();
      p.busicRemote("next"); await wait(900);
      p.busicRemote("pause"); await wait(500);
      rec("music-pause-works", !pos().playing, "playing=" + pos().playing);
      await wait(400); p.busicRemote("play"); await wait(2500);   // WebKit needs a moment to restart the audio after a pause
      await advancing("music-resumes");
      rec("chat-intact-after-music-actions", chatHas("new question"), "");
      gameIntact("game-intact-after-music-actions");
      // keys on the music page must not reach the game: an idle game ignores Space while the music page is shown
      showTab("game", true); InkGames.open("snake", "Ink Snake", "module test"); tagGame();
      showTab("music", true); await wait(200);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
      await wait(200);
      rec("music-keys-do-not-start-game", game().state === "ready", "state=" + game().state);
      // sending a chat message (no network: the reply is dropped) must not touch music or game
      showTab("chat", true); input.value = "module test send"; send(); await wait(600);
      await advancing("music-still-playing-after-send");
      gameIntact("game-intact-after-send");
      // the rest chime: the bundled file is decoded and plays, and the music keeps playing under it
      const ci0 = __inkCoin.chimeInfo();
      rec("rest-chime-file-loaded", ci0.loaded && ci0.seconds > 5, `loaded=${ci0.loaded} seconds=${ci0.seconds}`);
      window.__inkSfxMute = true; __inkCoin.ring(); await wait(400);
      const ci1 = __inkCoin.chimeInfo();
      rec("rest-chime-plays", ci1.playing && __inkCoin.state().ringing, `playing=${ci1.playing} ringing=${__inkCoin.state().ringing}`);
      await advancing("music-still-playing-during-chime");
      __inkCoin.reset();
      return JSON.stringify({ ok: cases.length > 0 && cases.every((c) => c.ok), cases });
    },
  };
})();
