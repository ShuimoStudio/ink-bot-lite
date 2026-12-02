/* Ink Bot Lite — 本地世界观规则层（纯逻辑，无 DOM）。
   由 app.js 在发送前/显示前调用；node 可直接 require 做单元测试。
   配置来源：window.WORLDVIEW（公开，打包内）+ window.WORLDVIEW_PRIVATE（私有，外部注入，可缺省）。 */
(function (g) {
  "use strict";

  const InkRules = {
    wv: null,
    wvp: null,
    memory: null,
    _lastPrivacy: -1,

    configure(opts) {
      opts = opts || {};
      this.wv = opts.worldview || this.wv || {};
      this.wvp = opts.private || this.wvp || {};
    },

    lang(text) {
      const t = text || "";
      return /[぀-ヿ]/.test(t) ? "ja" : /[가-힯ᄀ-ᇿ]/.test(t) ? "ko"
        : /[一-鿿]/.test(t) ? "zh" : "en";
    },

    pick(pool, langKey, avoidIdx) {
      const p = (pool && pool[langKey]) || [];
      if (!p.length) return "";
      let i = Math.floor(Math.random() * p.length);
      if (p.length > 1 && i === avoidIdx) i = (i + 1) % p.length;
      this._lastPrivacy = i;
      return p[i];
    },

    /* ---------- 记忆指令 ---------- */
    memoryCommand(text) {
      const t = (text || "").trim();
      let m;
      if ((m = t.match(/^(?:请)?(?:帮我)?记住[：:，,\s]*(.+)$/i)))
        return { type: "add", arg: m[1].trim() };
      if ((m = t.match(/^(?:请)?(?:帮我)?忘掉[：:，,\s]*(.+)$/i)) ||
          (m = t.match(/^(?:请)?(?:帮我)?忘记[：:，,\s]*(.+)$/i)))
        return { type: "remove", arg: m[1].trim() };
      if (/^(?:清空|删除|清除)(?:所有|全部)?记忆$/.test(t) ||
          /^(?:clear|delete|wipe) (?:all )?memories?$/i.test(t))
        return { type: "clear" };
      if (/你记得什么|你记得我什么|你都记得什么|what do you remember/i.test(t))
        return { type: "list" };
      return { type: "none" };
    },

    /* 主动分享识别：只算普通偏好/有效话题，不算隐私披露或痛苦经历 */
    isShare(text) {
      const t = text || "";
      if (/(失眠|抑郁|焦虑|崩溃|难过|痛苦|病了|绝症|创伤|想死|自杀)/.test(t)) return false;
      if (/(身份证|银行卡|密码|密钥|api.?key|token|住址|地址|电话|手机号|病历|小区|栋|单元|室|号楼)/i.test(t)) return false;
      return /(我叫|叫我|我的名字|我喜欢|我讨厌|我爱|我住|我在.{0,6}(工作|上班|读书|上学)|我的工作|我的爱好|我想学|我打算|我计划)/.test(t);
    },

    /* ---------- 熟悉度 ---------- */
    familiarityScore(st) {
      const f = (this.wv||{}).familiarity || {};
      const rw = f.round_weight || 2, sw = f.share_weight || 2, cap = f.share_cap || 20;
      const shares = Math.min((st && st.sharePoints) || 0, cap);
      return Math.min(100, ((st && st.exchanges) || 0) * rw + shares);
    },
    familiarityTier(st) {
      const score = this.familiarityScore(st);
      const tiers = ((this.wv||{}).familiarity && (this.wv||{}).familiarity.tiers) || [];
      for (const t of tiers) if (score <= t.max) return t.key;
      return tiers.length ? "close" : "new";
    },
    newState() {
      return { exchanges: 0, sharePoints: 0, facts: [], topics: [], loreAsks: 0, updatedAt: 0 };
    },
    /* 记忆状态存 localStorage；不存聊天原文/密钥/敏感信息 */
    loadState(storage) {
      try {
        const raw = storage && storage.getItem("cyrabit.memory.v1");
        const st = raw ? JSON.parse(raw) : null;
        if (st && typeof st === "object") {
          const base = this.newState();
          return Object.assign(base, st, {
            facts: Array.isArray(st.facts) ? st.facts : [],
            topics: Array.isArray(st.topics) ? st.topics : [],
          });
        }
      } catch (e) { /* 损坏数据按空状态处理 */ }
      return this.newState();
    },
    saveState(storage, st) {
      try { st.updatedAt = Date.now(); storage && storage.setItem("cyrabit.memory.v1", JSON.stringify(st)); } catch (e) {}
    },
    /* 只在上游回复成功展示后调用一次；重试/取消不重复计数由调用方保证 */
    recordExchange(st) { st.exchanges = (st.exchanges || 0) + 1; return st; },
    /* 分享加成：每次 +share_weight，累计封顶 share_cap（点数即权重后值） */
    recordShare(st) {
      const f = (this.wv||{}).familiarity || {};
      const w = f.share_weight || 2, cap = f.share_cap || 20;
      st.sharePoints = Math.min((st.sharePoints || 0) + w, cap);
      return st;
    },
    addMemory(st, text, kind) {
      const item = { text: String(text).slice(0, 200), kind: kind || "fact", ts: Date.now() };
      st.facts.push(item);
      return item;
    },
    /* 忘掉 X：按子串匹配删除单条；返回是否删除成功 */
    removeMemory(st, arg) {
      const key = String(arg || "").trim().toLowerCase();
      if (!key) return false;
      const i = st.facts.findIndex((f) => String(f.text).toLowerCase().includes(key));
      if (i === -1) return false;
      st.facts.splice(i, 1);
      return true;
    },
    /* 清空记忆：事实+话题+熟悉度全部归零（不含 exchanges? —— 按确认：归零） */
    clearMemory(st) { Object.assign(st, this.newState()); return st; },
    listMemory(st) { return (st.facts || []).map((f) => f.text); },
    tierHint(tier, langKey) {
      const h = ((((this.wv||{}).familiarity || {}).tier_hints || {})[tier] || {});
      return h[langKey] || h.en || "";
    },

    /* ---------- 身份 ---------- */
    whoAmIIntent(text) {
      const t = (text || "").trim().toLowerCase()
        .replace(/[?？!！。.,，\s]+$/g, "");
      const intro = /^(你是谁|你是什么|你叫什么(名字)?|你是哪位|介绍一下你自己|你是什么东西|你是干什么的|你能做什么|who are you|what are you|what('|’)?s your name|what is your name|introduce yourself|who am i talking to)$/;
      if (intro.test(t)) return "intro";
      const upstream = /(什么模型|哪个模型|什么上游|底层(模型|是什么)|你是谁做的|who (made|built|created) you|what model|which model|what('s| is) your (model|backend|upstream))/i;
      if (upstream.test(t)) return "upstream";
      return null;
    },
    identityAnswer(kind, langKey) {
      const id = (this.wv||{}).identity || {};
      if (kind === "upstream") {
        return langKey === "zh" ? (id.upstream_answer_zh || "当前无法确认具体上游。")
                                 : (id.upstream_answer_en || "I can't confirm the exact upstream.");
      }
      return langKey === "zh" ? (id.short_zh || "我是 Cyrabit，来自中国的水墨 Studio。")
                               : (id.short_en || "I'm Cyrabit, from Shuimo Studio in China.");
    },

    /* ---------- 隐私名单 ---------- */
    privacyHit(text) {
      const names = ((this.wvp || {}).privacy && this.wvp.privacy.names) ||
                    ((this.wv || {}).privacy && (this.wv||{}).privacy && (this.wv||{}).privacy.names) || [];
      const t = text || "";
      return names.some((n) => n && t.toLowerCase().includes(String(n).toLowerCase()));
    },
    privacyReply(langKey) {
      const pool = ((this.wv || {}).privacy || {});
      const r = this.pick({ zh: pool.replies_zh, en: pool.replies_en },
                          langKey === "zh" ? "zh" : "en", this._lastPrivacy);
      return r || (langKey === "zh" ? "查无此人。" : "No such person on file.");
    },

    /* ---------- 身世回避（不谈故乡/家庭/私人身世） ---------- */
    loreHit(text) {
      const t = (text || "").toLowerCase();
      const nr = (this.wv || {}).never_reveal || {};
      const topics = [...(nr.public_topics_zh || []), ...(nr.public_topics_en || [])];
      const priv = (((this.wvp || {}).never_reveal || {}).topics) || [];
      const cctx = (nr.cyrabit_context || ["你", "cyrabit"]).some((c) => t.includes(c.toLowerCase()));
      for (const tp of topics) if (t.includes(tp.toLowerCase())) return true;
      // 私有题材：拉丁名（Zenmon 等）需 Cyrabit 语境或“X是谁”式提问才拦，防误伤正常讨论
      for (const tp of priv) {
        const s = tp.toLowerCase();
        if (/^[a-z]/.test(s)) {
          const about = new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
            "[^?？!！]{0,12}(是谁|是什么|介绍|who is|what is|tell me)", "i");
          if ((cctx && t.includes(s)) || about.test(t)) return true;
        }
        else if (t.includes(s)) return true;
      }
      return false;
    },
    loreReply(langKey, repeated) {
      const nr = (this.wv || {}).never_reveal || {};
      if (langKey === "zh") return repeated ? (nr.displeased_zh || nr.deflect_zh || "……行了，别问了。")
                                            : (nr.deflect_zh || "这事我不想谈。");
      return repeated ? (nr.displeased_en || nr.deflect_en || "...Enough. Drop it.")
                      : (nr.deflect_en || "I'd rather not get into that.");
    },

    /* ---------- 回复后置检查：第一人称自指身份冲突 ---------- */
    identityConflict(text) {
      const t = text || "";
      // 只匹配"我/I'm + 具体模型/厂商名"的自指句式；
      // “我是 AI 助手/语言模型”是诚实表述不算冲突，正常讨论 Gemma/Google 也不误伤
      return /(我是|我叫|我乃|本人是|I am|I'm|I am a|my name is|as (a|an) (gemma|gemini|google))/i
        .test(t) && /(gemma|gemini|google|bard|gpt|claude|llama|mistral|qwen|deepseek)/i.test(t);
    },
    conflictFallback(langKey) {
      const id = (this.wv||{}).identity || {};
      return langKey === "zh" ? (id.conflict_fallback_zh || "刚才那条身份表述有误。我是 Cyrabit，来自中国的水墨 Studio。")
                               : (id.conflict_fallback_en || "That reply misstated my identity. I'm Cyrabit, from Shuimo Studio in China.");
    }
  };

  // node 测试环境导出
  if (typeof module !== "undefined" && module.exports) module.exports = InkRules;
  g.InkRules = InkRules;
})(typeof window !== "undefined" ? window : globalThis);
