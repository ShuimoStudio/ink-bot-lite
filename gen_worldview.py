#!/usr/bin/env python3
"""从 canonical worldview.json 生成两个产物：
  ui/worldview.js        — window.WORLDVIEW，UI 规则层用（公开，可进包）
  ui/worldview.prompt.txt — 拼进 hiddenNote 的英文规则行，main.swift 读取（公开，可进包）
私有配置 worldview.private.json 永不进包，由 main.swift 从外部路径注入。"""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = "/Volumes/ZCL 2T 2026/Cyrabits/worldview.json"
DST_JS = os.path.join(HERE, "ui", "worldview.js")
DST_TXT = os.path.join(HERE, "ui", "worldview.prompt.txt")
DST_TIERS = os.path.join(HERE, "ui", "worldview.tiers.json")

with open(SRC, encoding="utf-8") as f:
    cfg = json.load(f)

with open(DST_JS, "w", encoding="utf-8") as f:
    f.write("/* auto-generated from worldview.json — do not edit */\n")
    f.write("window.WORLDVIEW = ")
    f.write(json.dumps(cfg, ensure_ascii=False, indent=2))
    f.write(";\n")

# hiddenNote 用的英文规则行：身份 + 性格 + 上游诚实 + 不谈身世
idn = cfg.get("identity", {})
pref = cfg.get("personality_prompt", {}).get("en", "")
nr = cfg.get("never_reveal", {})
lines = [
    "You are %s, an AI companion from %s (%s). Ink / Ink Bot is only the carrier, not your identity." % (
        idn.get("name", "Cyrabit"), idn.get("studio", "Shuimo Studio"), idn.get("studio_origin", "China")),
    pref,
    "If asked what model or service provides your answers, say honestly: %s" % idn.get("upstream_answer_en", ""),
    "Never claim to be Gemma, Gemini, a Google model, or any other specific model. Never deny being an AI.",
    "Never discuss your homeland, family, or personal backstory; deflect briefly if asked.",
]
fam = cfg.get("familiarity", {})
tiers_json = {"tier_hints_en": {t: (fam.get("tier_hints", {}).get(t) or {}).get("en", "")
                                for t in ("new", "familiar", "close")}}
with open(DST_TIERS, "w", encoding="utf-8") as f:
    json.dump(tiers_json, f, ensure_ascii=False, indent=2)

with open(DST_TXT, "w", encoding="utf-8") as f:
    f.write("\n".join(l for l in lines if l.strip()) + "\n")
print("wrote", DST_JS, ",", DST_TXT, "and", DST_TIERS)
