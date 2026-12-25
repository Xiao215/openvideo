import React from "react";

export type MotionPreviewKind =
  | "route_progress"
  | "callout"
  | "combo"
  | "lower_third"
  | "kinetic_intro"
  | "stinger_wipe"
  | "paper_tear"
  | "particles"
  | "ui_mockup"
  | "data_chart"
  | "map_route"
  | "photo_stack"
  | "word_pop"
  | "chapter_bumper"
  | "viewfinder"
  | "title"
  | "split_screen"
  | "glitch"
  | "light_leak"
  | "pacing"
  | "palette"
  | "minimal";

/** Extract any hex color mentioned inside an option label (e.g. "#f5b642") or pick a semantic default. */
export function inferAccentColor(text: string, kind: MotionPreviewKind): string {
  const hexMatch = text.match(/#[0-9a-fA-F]{6}\b/);
  if (hexMatch) return hexMatch[0];
  const lower = text.toLowerCase();
  if (/gold|amber|warm|金|暖/.test(lower)) return "#f5b642";
  if (/red|crimson|rose|红|粉/.test(lower)) return "#ff5c72";
  if (/green|emerald|teal|绿|青/.test(lower)) return "#30d188";
  if (/purple|violet|紫/.test(lower)) return "#a855f7";
  if (/cyan|sky|blue|蓝/.test(lower)) return "#38bdf8";

  switch (kind) {
    case "stinger_wipe":
    case "paper_tear":
      return "#ff5c72";
    case "route_progress":
    case "combo":
    case "data_chart":
      return "#30d188";
    case "callout":
    case "ui_mockup":
      return "#38bdf8";
    case "light_leak":
    case "title":
    case "map_route":
    case "photo_stack":
    case "word_pop":
      return "#f5b642";
    case "particles":
    case "chapter_bumper":
      return "#a855f7";
    case "viewfinder":
      return "#ff445c";
    default:
      return "#6c8cff";
  }
}

/** Deterministically match any English or Chinese option text to a live 16:9 mini-SVG motion illustration. */
export function inferMotionPreview(
  optionText: string,
  questionText = ""
): MotionPreviewKind {
  const opt = optionText.toLowerCase();
  const full = `${opt} ${questionText.toLowerCase()}`;

  // Combo (e.g. "Both: a roadmap bar plus a pin callout")
  if (
    (/\bboth\b|plus|combine|all of|两者|结合|都要|全部/.test(opt) &&
      /route|roadmap|pin|callout|map|路线|标注/.test(full)) ||
    (/roadmap|route/.test(opt) && /pin|callout/.test(opt))
  ) {
    return "combo";
  }
  if (/paper.?tear|torn|ripped|collage wipe|撕纸|纸张|剪贴转场/.test(opt)) {
    return "paper_tear";
  }
  if (/ui.?mockup|browser|terminal|saas|apple|bento|dashboard|cursor|软件|界面|终端|发布会|窗口/.test(opt)) {
    return "ui_mockup";
  }
  if (/data.?chart|bar.?chart|graph|stats|metric|explainer|vox|图表|数据|柱状|科普|解说/.test(opt)) {
    return "data_chart";
  }
  if (/map.?route|flight|globe|cartograph|地图|航线|轨迹|打卡/.test(opt)) {
    return "map_route";
  }
  if (/photo.?stack|polaroid|collage|album|拍立得|照片墙|拼贴/.test(opt)) {
    return "photo_stack";
  }
  if (/word.?pop|karaoke|highlight.?caption|subtitle.?pop|逐词|单词弹出|弹出字幕|花字|弹窗字幕|爆款字幕/.test(opt)) {
    return "word_pop";
  }
  if (/particle|ember|spark|snow|bokeh|dust|atmosphere|粒子|火星|飘雪|光斑|氛围特效/.test(opt)) {
    return "particles";
  }
  if (/route_progress|roadmap|route|progress bar|journey|路线|进度条|节点/.test(opt)) {
    return "route_progress";
  }
  if (/callout|pin|coordinate|pointer|arrow|beacon|标注|坐标|锚点|指示/.test(opt)) {
    return "callout";
  }
  if (/kinetic_intro|kinetic|geometric|ring|burst|logo|masked|环|光环|砸字|动态排版|遮罩|开场动画/.test(opt)) {
    return "kinetic_intro";
  }
  if (/stinger_wipe|stinger|whip.?pan|shutter|ribbon|diagonal|wipe|sweep|彩带|甩镜|百叶窗|扫过|过场|转场/.test(opt)) {
    return "stinger_wipe";
  }
  if (/chapter_bumper|chapter|bumper|act |章节|幕|过场卡/.test(opt)) {
    return "chapter_bumper";
  }
  if (/viewfinder|rec\b|camera|hud|timecode|取景框|摄像机|相机/.test(opt)) {
    return "viewfinder";
  }
  if (/lower.?third|nameplate|bottom.?left|caption bar|左下角|人名条|角标/.test(opt)) {
    return "lower_third";
  }
  if (/split.?screen|side.?by.?side|pip|picture.?in.?picture|分屏|画中画/.test(opt)) {
    return "split_screen";
  }
  if (/glitch|rgb|shake|impact|punch|故障|抖动|冲击|色散/.test(opt)) {
    return "glitch";
  }
  if (/light.?leak|bloom|flare|35mm|film burn|漏光|暖光|光晕/.test(opt)) {
    return "light_leak";
  }
  if (/minimal|subtle|clean|simple|fade|淡入|简约|极简|轻/.test(opt)) {
    return "minimal";
  }
  if (/cinematic|letterbox|title|headline|大标题|电影感|黑边/.test(opt)) {
    return "title";
  }
  if (/#[0-9a-f]{6}|teal|orange|gold|blue|red|palette|color|tone|色调|配色|金色|蓝紫/.test(opt)) {
    return "palette";
  }
  if (/\d+(\.\d+)?\s*(s|sec|秒)|fast|slow|snappy|calm|pace|duration|时长|节奏|短|慢/.test(opt)) {
    return "pacing";
  }
  // Fallback using question context
  if (/map|location|route|地点|地图/.test(full)) return "route_progress";
  if (/intro|opening|开场/.test(full)) return "kinetic_intro";
  if (/transition|bridge|转场|承上启下/.test(full)) return "stinger_wipe";
  return "title";
}

interface MotionPreviewThumbProps {
  kind: MotionPreviewKind;
  accent?: string;
  compact?: boolean;
}

export const MotionPreviewThumb: React.FC<MotionPreviewThumbProps> = ({
  kind,
  accent = "#6c8cff",
  compact = false,
}) => {
  const w = compact ? 44 : 68;
  const h = compact ? 26 : 40;

  return (
    <div
      className={`motion-thumb ${compact ? "compact" : ""}`}
      style={{ width: w, height: h }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 68 40" width="100%" height="100%" fill="none">
        {/* Subtle dark studio frame backdrop */}
        <rect width="68" height="40" fill="#090c14" />
        {/* Faint scenic horizon silhouette for realistic video framing */}
        <path
          d="M0 30 Q17 24 34 28 T68 25 L68 40 L0 40 Z"
          fill="rgba(255,255,255,0.035)"
        />

        {kind === "route_progress" && (
          <>
            <rect x="6" y="7" width="56" height="14" rx="4" fill="rgba(16,22,34,0.9)" stroke="rgba(255,255,255,0.12)" strokeWidth="0.8" />
            <line x1="15" y1="13" x2="53" y2="13" stroke="rgba(255,255,255,0.22)" strokeWidth="1.6" strokeLinecap="round" />
            <line x1="15" y1="13" x2="36" y2="13" stroke={accent} strokeWidth="1.8" strokeLinecap="round" className="svg-route-fill" />
            <circle cx="15" cy="13" r="2.3" fill={accent} />
            <circle cx="34" cy="13" r="2.3" fill={accent} />
            <circle cx="53" cy="13" r="2.1" fill="#4f5a72" />
            <circle cx="34" cy="13" r="4.5" fill={accent} opacity="0.28" className="svg-pulse-dot" />
            <rect x="11" y="17.5" width="8" height="1.4" rx="0.7" fill="rgba(255,255,255,0.65)" />
            <rect x="30" y="17.5" width="8" height="1.4" rx="0.7" fill="rgba(255,255,255,0.85)" />
            <rect x="49" y="17.5" width="8" height="1.4" rx="0.7" fill="rgba(255,255,255,0.35)" />
          </>
        )}

        {kind === "callout" && (
          <>
            <circle cx="21" cy="26" r="5.5" fill={accent} opacity="0.22" className="svg-pulse-dot" />
            <circle cx="21" cy="26" r="2.5" fill={accent} />
            <circle cx="21" cy="26" r="1.1" fill="#ffffff" />
            <polyline points="23,24 31,15 36,15" stroke={accent} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
            <rect x="36" y="9" width="26" height="13" rx="3" fill="rgba(16,22,34,0.92)" stroke={accent} strokeWidth="0.9" />
            <rect x="40" y="12.5" width="16" height="2" rx="1" fill="#ffffff" />
            <rect x="40" y="16.5" width="12" height="1.4" rx="0.7" fill="rgba(180,200,230,0.65)" />
          </>
        )}

        {kind === "combo" && (
          <>
            {/* Top route bar */}
            <rect x="7" y="4" width="54" height="9" rx="3" fill="rgba(16,22,34,0.88)" stroke="rgba(255,255,255,0.12)" strokeWidth="0.7" />
            <line x1="14" y1="8.5" x2="54" y2="8.5" stroke="rgba(255,255,255,0.22)" strokeWidth="1.2" />
            <line x1="14" y1="8.5" x2="35" y2="8.5" stroke={accent} strokeWidth="1.4" />
            <circle cx="14" cy="8.5" r="1.8" fill={accent} />
            <circle cx="34" cy="8.5" r="1.8" fill={accent} />
            <circle cx="54" cy="8.5" r="1.6" fill="#525f78" />
            {/* Bottom pin callout */}
            <circle cx="20" cy="30" r="4.5" fill="#38bdf8" opacity="0.25" className="svg-pulse-dot" />
            <circle cx="20" cy="30" r="2.1" fill="#38bdf8" />
            <polyline points="22,28 29,22 34,22" stroke="#38bdf8" strokeWidth="1.1" />
            <rect x="34" y="17.5" width="26" height="10" rx="2.5" fill="rgba(16,22,34,0.92)" stroke="#38bdf8" strokeWidth="0.8" />
            <rect x="38" y="20.5" width="15" height="1.7" rx="0.8" fill="#ffffff" />
            <rect x="38" y="23.8" width="10" height="1.2" rx="0.6" fill="rgba(180,200,230,0.65)" />
          </>
        )}

        {kind === "kinetic_intro" && (
          <>
            {/* Corner brackets */}
            <path d="M5 10 V5 H10 M58 5 H63 V10 M5 30 V35 H10 M58 35 H63 V30" stroke={accent} strokeWidth="1.1" opacity="0.85" />
            {/* Rotating dashed outer ring + solid inner ring */}
            <circle cx="34" cy="20" r="14" stroke="rgba(255,255,255,0.28)" strokeWidth="0.9" strokeDasharray="4 3" className="svg-ring-spin" />
            <circle cx="34" cy="20" r="10" stroke={accent} strokeWidth="1.1" opacity="0.85" />
            {/* Headline slam + hairline */}
            <rect x="20" y="15.5" width="28" height="3.2" rx="1.4" fill="#ffffff" />
            <line x1="16" y1="21.5" x2="52" y2="21.5" stroke={accent} strokeWidth="1.1" />
            <rect x="24" y="24" width="20" height="1.7" rx="0.8" fill="rgba(210,224,250,0.72)" />
          </>
        )}

        {kind === "stinger_wipe" && (
          <>
            <g className="svg-stinger-sweep">
              <polygon points="10,0 24,0 14,40 0,40" fill="#182032" />
              <polygon points="22,0 28,0 18,40 12,40" fill="#ffffff" opacity="0.92" />
              <polygon points="27,0 50,0 40,40 17,40" fill={accent} />
            </g>
            <rect x="23" y="18.2" width="18" height="3.4" rx="1.2" fill="#ffffff" />
          </>
        )}

        {kind === "paper_tear" && (
          <>
            <rect x="0" y="0" width="68" height="40" fill="#1b1c22" />
            <polygon
              points="18,0 42,0 39,7 44,14 40,21 45,28 41,35 43,40 16,40 19,33 15,26 20,19 16,12 20,5"
              fill="#f1ece1"
            />
            <polygon
              points="21,0 39,0 36,7 41,14 37,21 42,28 38,35 40,40 19,40 22,33 18,26 23,19 19,12 23,5"
              fill={accent}
              opacity="0.88"
            />
          </>
        )}

        {kind === "particles" && (
          <>
            <circle cx="14" cy="12" r="2.2" fill={accent} opacity="0.85" className="svg-pulse-dot" />
            <circle cx="28" cy="24" r="3.6" fill="#f5b642" opacity="0.55" />
            <circle cx="44" cy="10" r="1.8" fill="#ffffff" opacity="0.9" />
            <circle cx="53" cy="26" r="4.5" fill={accent} opacity="0.32" className="svg-pulse-dot" />
            <circle cx="38" cy="30" r="1.6" fill="#ff8c3a" opacity="0.9" />
            <circle cx="20" cy="31" r="2" fill="#ffffff" opacity="0.7" />
            <circle cx="57" cy="14" r="2.1" fill="#f5b642" opacity="0.82" />
          </>
        )}

        {kind === "ui_mockup" && (
          <>
            <rect x="8" y="6" width="52" height="28" rx="3.5" fill="#131724" stroke="rgba(255,255,255,0.22)" strokeWidth="0.9" />
            <rect x="8" y="6" width="52" height="6" rx="3" fill="#1d2233" />
            <circle cx="12" cy="9" r="1.1" fill="#ff5f57" />
            <circle cx="15.2" cy="9" r="1.1" fill="#febc2e" />
            <circle cx="18.4" cy="9" r="1.1" fill="#28c840" />
            <rect x="12" y="15" width="18" height="15" rx="2" fill={`${accent}33`} stroke={accent} strokeWidth="0.7" />
            <rect x="33" y="15" width="23" height="6.5" rx="1.8" fill="rgba(255,255,255,0.09)" />
            <rect x="33" y="23.5" width="23" height="6.5" rx="1.8" fill="rgba(255,255,255,0.09)" />
            {/* Animated cursor + click dot */}
            <circle cx="25" cy="22" r="3.2" stroke={accent} strokeWidth="0.8" opacity="0.65" className="svg-pulse-dot" />
            <polygon points="24,21 24,28 26.2,26.2 28.2,29 29.2,28.4 27.2,25.6 29.5,25.6" fill="#ffffff" />
          </>
        )}

        {kind === "data_chart" && (
          <>
            <rect x="7" y="6" width="54" height="28" rx="3" fill="#171a22" stroke="rgba(255,255,255,0.12)" strokeWidth="0.7" />
            <line x1="12" y1="29" x2="56" y2="29" stroke="rgba(255,255,255,0.22)" strokeWidth="0.8" />
            <rect x="15" y="21" width="6" height="8" rx="1" fill="rgba(255,255,255,0.32)" />
            <rect x="25" y="17" width="6" height="12" rx="1" fill="rgba(255,255,255,0.48)" />
            <rect x="35" y="14" width="6" height="15" rx="1" fill={accent} opacity="0.72" />
            <rect x="45" y="9" width="6" height="20" rx="1" fill={accent} />
          </>
        )}

        {kind === "map_route" && (
          <>
            <rect x="6" y="6" width="56" height="28" rx="3" fill="#101827" stroke="rgba(255,255,255,0.14)" strokeWidth="0.8" />
            <path d="M14 26 Q34 8 54 17" stroke={accent} strokeWidth="1.6" strokeDasharray="3 2" fill="none" />
            <circle cx="14" cy="26" r="2.4" fill={accent} />
            <circle cx="54" cy="17" r="2.6" fill={accent} />
            <circle cx="54" cy="17" r="5" fill={accent} opacity="0.25" className="svg-pulse-dot" />
            <rect x="10" y="18" width="12" height="3.2" rx="1.2" fill="rgba(255,255,255,0.85)" />
            <rect x="44" y="9" width="14" height="3.2" rx="1.2" fill="rgba(255,255,255,0.9)" />
          </>
        )}

        {kind === "photo_stack" && (
          <>
            <g transform="rotate(-9 23 21)">
              <rect x="13" y="9" width="20" height="23" rx="1.5" fill="#f1ece1" />
              <rect x="15" y="11" width="16" height="15" fill="#2b4560" />
            </g>
            <g transform="rotate(8 45 21)">
              <rect x="35" y="9" width="20" height="23" rx="1.5" fill="#f1ece1" />
              <rect x="37" y="11" width="16" height="15" fill="#6b3e4f" />
            </g>
            <rect x="24" y="7" width="20" height="24" rx="1.5" fill="#faf7f0" stroke="rgba(0,0,0,0.22)" strokeWidth="0.6" />
            <rect x="26" y="9" width="16" height="16" fill={accent} opacity="0.82" />
          </>
        )}

        {kind === "word_pop" && (
          <>
            <rect x="7" y="15" width="14" height="10" rx="2.5" fill="rgba(255,255,255,0.16)" />
            <rect x="24" y="13" width="21" height="14" rx="3.5" fill={accent} />
            <rect x="28" y="18.2" width="13" height="3.5" rx="1.2" fill="#090c14" />
            <rect x="48" y="15" width="13" height="10" rx="2.5" fill="rgba(255,255,255,0.14)" />
          </>
        )}

        {kind === "chapter_bumper" && (
          <>
            <rect x="0" y="11" width="68" height="18" fill="rgba(16,20,32,0.9)" />
            <line x1="0" y1="11" x2="68" y2="11" stroke="rgba(255,255,255,0.14)" strokeWidth="0.7" />
            <line x1="0" y1="29" x2="68" y2="29" stroke="rgba(255,255,255,0.14)" strokeWidth="0.7" />
            <rect x="20" y="15" width="28" height="3" rx="1.2" fill="#ffffff" />
            <rect x="25" y="20" width="18" height="1.6" rx="0.8" fill="rgba(195,210,238,0.7)" />
            <rect x="14" y="25" width="40" height="1.6" rx="0.8" fill="rgba(255,255,255,0.18)" />
            <rect x="14" y="25" width="24" height="1.6" rx="0.8" fill={accent} />
          </>
        )}

        {kind === "viewfinder" && (
          <>
            <path d="M5 11 V5 H11 M57 5 H63 V11 M5 29 V35 H11 M57 35 H63 V29" stroke="rgba(255,255,255,0.8)" strokeWidth="1.2" />
            <circle cx="11" cy="10" r="2.2" fill="#ff445c" className="svg-pulse-dot" />
            <rect x="15" y="8.8" width="9" height="2.2" rx="0.8" fill="#ffffff" />
            <rect x="44" y="8.8" width="14" height="2.2" rx="0.8" fill="#38bdf8" opacity="0.85" />
            {/* Center crosshair */}
            <path d="M31 20 H33 M35 20 H37 M34 17 V19 M34 21 V23" stroke="rgba(255,255,255,0.55)" strokeWidth="0.9" />
            <rect x="9" y="30" width="18" height="1.6" rx="0.8" fill="rgba(215,228,250,0.65)" />
          </>
        )}

        {kind === "lower_third" && (
          <>
            <rect x="6" y="24" width="38" height="11" rx="2.5" fill="rgba(16,22,34,0.92)" stroke="rgba(255,255,255,0.12)" strokeWidth="0.7" />
            <rect x="6" y="24" width="2.6" height="11" rx="1.2" fill={accent} />
            <rect x="12" y="27" width="22" height="2.1" rx="1" fill="#ffffff" />
            <rect x="12" y="31" width="15" height="1.4" rx="0.7" fill="rgba(180,200,230,0.65)" />
          </>
        )}

        {kind === "title" && (
          <>
            <rect x="0" y="0" width="68" height="5" fill="#040508" />
            <rect x="0" y="35" width="68" height="5" fill="#040508" />
            <rect x="17" y="14.5" width="34" height="3.4" rx="1.4" fill="#ffffff" />
            <line x1="21" y1="20.5" x2="47" y2="20.5" stroke={accent} strokeWidth="1.2" />
            <rect x="23" y="23.5" width="22" height="1.8" rx="0.9" fill="rgba(210,224,250,0.68)" />
          </>
        )}

        {kind === "split_screen" && (
          <>
            <rect x="3" y="4" width="29.5" height="32" rx="2" fill="rgba(56,189,248,0.16)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.8" />
            <rect x="35.5" y="4" width="29.5" height="32" rx="2" fill="rgba(245,182,66,0.16)" stroke="rgba(245,182,66,0.4)" strokeWidth="0.8" />
            <line x1="34" y1="3" x2="34" y2="37" stroke="#ffffff" strokeWidth="1.2" opacity="0.85" />
          </>
        )}

        {kind === "glitch" && (
          <>
            <rect x="14" y="14" width="36" height="4" rx="1" fill="#ff3b6b" opacity="0.7" />
            <rect x="18" y="14" width="36" height="4" rx="1" fill="#38bdf8" opacity="0.7" />
            <rect x="16" y="14" width="36" height="4" rx="1" fill="#ffffff" opacity="0.92" />
            <rect x="10" y="23" width="24" height="2.4" rx="1" fill="#ff3b6b" opacity="0.65" />
            <rect x="36" y="25" width="22" height="2.4" rx="1" fill="#38bdf8" opacity="0.65" />
          </>
        )}

        {kind === "light_leak" && (
          <>
            <defs>
              <radialGradient id="cg-leak" cx="18%" cy="35%" r="70%">
                <stop offset="0%" stopColor="#ffb84d" stopOpacity="0.92" />
                <stop offset="48%" stopColor="#ff6b35" stopOpacity="0.38" />
                <stop offset="100%" stopColor="#090c14" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="68" height="40" fill="url(#cg-leak)" className="svg-pulse-dot" />
            <rect x="20" y="18" width="28" height="2.5" rx="1.2" fill="#ffffff" opacity="0.85" />
          </>
        )}

        {kind === "palette" && (
          <>
            <rect x="8" y="11" width="12" height="18" rx="2.5" fill={accent} />
            <rect x="22" y="11" width="12" height="18" rx="2.5" fill="#1e3a5f" />
            <rect x="36" y="11" width="12" height="18" rx="2.5" fill="#f5b642" opacity="0.85" />
            <rect x="50" y="11" width="10" height="18" rx="2.5" fill="#222c42" />
          </>
        )}

        {kind === "pacing" && (
          <>
            <rect x="6" y="16" width="12" height="8" rx="2" fill={accent} opacity="0.9" />
            <rect x="20" y="16" width="8" height="8" rx="2" fill={accent} opacity="0.65" />
            <rect x="30" y="16" width="15" height="8" rx="2" fill={accent} opacity="0.85" />
            <rect x="47" y="16" width="15" height="8" rx="2" fill={accent} opacity="0.55" />
            <line x1="25" y1="8" x2="25" y2="32" stroke="#ff5c72" strokeWidth="1.2" />
          </>
        )}

        {kind === "minimal" && (
          <>
            <rect x="16" y="27" width="36" height="7" rx="3" fill="rgba(16,22,34,0.86)" stroke="rgba(255,255,255,0.14)" strokeWidth="0.7" />
            <rect x="22" y="29.6" width="24" height="1.8" rx="0.9" fill="#ffffff" opacity="0.88" />
          </>
        )}
      </svg>
    </div>
  );
};
