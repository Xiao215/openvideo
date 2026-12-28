import { coerceFiniteNum } from "./agentTools/helpers";
import type { MotionTemplateId } from "./types";

export interface TemplateFieldSchema {
  key: string;
  label: string;
  type: "text" | "number" | "color" | "select" | "boolean";
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  step?: number;
}

export interface MotionTemplateDef {
  id: MotionTemplateId;
  label: string;
  category: "editorial" | "data" | "map" | "showcase" | "vector";
  tagline: string;
  defaultDuration: number;
  defaultProps: Record<string, unknown>;
  /** Key inspector fields rendered cleanly in the Graphic Inspector Props popover */
  fields: TemplateFieldSchema[];
}

export const MOTION_TEMPLATES: Record<MotionTemplateId, MotionTemplateDef> = {
  chapter_card: {
    id: "chapter_card",
    label: "Chapter Card",
    category: "editorial",
    tagline: "Clean chapter numeral, hairline divider & title lockup",
    defaultDuration: 4.0,
    defaultProps: {
      num: "01",
      title: "THE BEGINNING",
      eyebrow: "PART ONE",
      subtitle: "",
      theme: "dark",
      accentColor: "#6ea8fe",
      backdropDim: 0.72,
      showRadar: false,
    },
    fields: [
      { key: "num", label: "Number", type: "text" },
      { key: "title", label: "Title", type: "text" },
      { key: "eyebrow", label: "Eyebrow", type: "text" },
      { key: "subtitle", label: "Subtitle", type: "text" },
      {
        key: "theme",
        label: "Theme",
        type: "select",
        options: [
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ],
      },
      { key: "accentColor", label: "Accent", type: "color" },
      { key: "backdropDim", label: "Dim Veil", type: "number", min: 0, max: 0.95, step: 0.05 },
      { key: "showRadar", label: "Radar HUD", type: "boolean" },
    ],
  },
  diagonal_split: {
    id: "diagonal_split",
    label: "Diagonal Split",
    category: "editorial",
    tagline: "75° glowing slash comparing two Media Bin shots",
    defaultDuration: 4.5,
    defaultProps: {
      leftTitle: "BEFORE",
      leftEyebrow: "OPTION A",
      leftAssetId: "",
      rightTitle: "AFTER",
      rightEyebrow: "OPTION B",
      rightAssetId: "",
      centerBadge: "VS",
      angleDeg: 14,
    },
    fields: [
      { key: "leftTitle", label: "Left Title", type: "text" },
      { key: "leftAssetId", label: "Left Asset ID", type: "text" },
      { key: "rightTitle", label: "Right Title", type: "text" },
      { key: "rightAssetId", label: "Right Asset ID", type: "text" },
      { key: "centerBadge", label: "Center Badge", type: "text" },
      { key: "angleDeg", label: "Angle°", type: "number", min: 4, max: 24, step: 1 },
    ],
  },
  comparison_bars: {
    id: "comparison_bars",
    label: "Comparison Bars",
    category: "data",
    tagline: "Animated multi-bar metric comparison card",
    defaultDuration: 4.8,
    defaultProps: {
      title: "KEY COMPARISON",
      subtitle: "",
      source: "",
      theme: "dark",
      accentColor: "#6ea8fe",
      backdropDim: 0.74,
      items: [
        { label: "Option A", value: 24, unit: "%" },
        { label: "Option B", value: 48, unit: "%", highlight: true },
      ],
    },
    fields: [
      { key: "title", label: "Title", type: "text" },
      { key: "subtitle", label: "Subtitle", type: "text" },
      { key: "source", label: "Source", type: "text" },
      {
        key: "theme",
        label: "Theme",
        type: "select",
        options: [
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ],
      },
      { key: "accentColor", label: "Accent", type: "color" },
      { key: "backdropDim", label: "Dim Veil", type: "number", min: 0, max: 0.95, step: 0.05 },
    ],
  },
  process_flow: {
    id: "process_flow",
    label: "Process Flow",
    category: "data",
    tagline: "Step-by-step horizontal cards linked by animated connectors",
    defaultDuration: 5.0,
    defaultProps: {
      title: "HOW IT WORKS",
      subtitle: "",
      theme: "dark",
      accentColor: "#6ea8fe",
      backdropDim: 0.74,
      showDots: false,
      steps: [
        { num: "01", title: "Step One", subtitle: "First stage", connector: "Then" },
        { num: "02", title: "Step Two", subtitle: "Second stage", connector: "Next" },
        { num: "03", title: "Step Three", subtitle: "Final result" },
      ],
    },
    fields: [
      { key: "title", label: "Title", type: "text" },
      { key: "subtitle", label: "Subtitle", type: "text" },
      {
        key: "theme",
        label: "Theme",
        type: "select",
        options: [
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ],
      },
      { key: "accentColor", label: "Accent", type: "color" },
      { key: "backdropDim", label: "Dim Veil", type: "number", min: 0, max: 0.95, step: 0.05 },
      { key: "showDots", label: "Progress Dots", type: "boolean" },
    ],
  },
  map_route: {
    id: "map_route",
    label: "Map Route",
    category: "map",
    tagline: "Real street/dark/terrain map tiles with animated route path",
    defaultDuration: 5.0,
    defaultProps: {
      title: "JOURNEY ROUTE",
      accentColor: "#38bdf8",
      theme: "dark",
      lat: 35.6762,
      lon: 139.6503,
      zoom: 11,
      mapStyle: "dark",
      points: [
        { x: 0.24, y: 0.66, label: "Origin" },
        { x: 0.74, y: 0.34, label: "Destination" },
      ],
    },
    fields: [
      { key: "title", label: "Map Title", type: "text" },
      { key: "lat", label: "Latitude", type: "number", min: -80, max: 80, step: 0.05 },
      { key: "lon", label: "Longitude", type: "number", min: -180, max: 180, step: 0.05 },
      { key: "zoom", label: "Zoom", type: "number", min: 3, max: 15, step: 1 },
      {
        key: "mapStyle",
        label: "Tile Style",
        type: "select",
        options: [
          { value: "dark", label: "Dark" },
          { value: "voyager", label: "Voyager" },
          { value: "light", label: "Light" },
          { value: "terrain", label: "Terrain" },
        ],
      },
      { key: "accentColor", label: "Route Color", type: "color" },
    ],
  },
  bento_grid: {
    id: "bento_grid",
    label: "Bento Grid",
    category: "showcase",
    tagline: "Staggered multi-card feature & metric grid",
    defaultDuration: 4.5,
    defaultProps: {
      theme: "dark",
      cols: 3,
      cards: [
        { badge: "FAST", metric: "60fps", title: "Live Preview", subtitle: "Hardware accelerated", accent: "#6ea8fe" },
        { badge: "LOCAL", metric: "100%", title: "Private", subtitle: "Footage stays on device", accent: "#34d399", highlight: true },
        { badge: "PRO", metric: "4K", title: "Crisp Export", subtitle: "MP4 & FCPXML", accent: "#fbbf24" },
      ],
    },
    fields: [
      {
        key: "theme",
        label: "Theme",
        type: "select",
        options: [
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ],
      },
      { key: "cols", label: "Columns", type: "number", min: 2, max: 4, step: 1 },
    ],
  },
  browser_window: {
    id: "browser_window",
    label: "Browser Mockup",
    category: "showcase",
    tagline: "macOS browser window framing an asset or UI preview",
    defaultDuration: 4.2,
    defaultProps: {
      url: "https://openvideo.studio",
      title: "OpenVideo Studio",
      assetId: "",
      theme: "dark",
      accentColor: "#6ea8fe",
      badge: "LIVE",
    },
    fields: [
      { key: "title", label: "Window Title", type: "text" },
      { key: "url", label: "URL", type: "text" },
      { key: "assetId", label: "Asset ID", type: "text" },
      { key: "badge", label: "Badge", type: "text" },
      {
        key: "theme",
        label: "Theme",
        type: "select",
        options: [
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ],
      },
      { key: "accentColor", label: "Accent", type: "color" },
    ],
  },
  terminal_card: {
    id: "terminal_card",
    label: "Terminal Card",
    category: "showcase",
    tagline: "Animated typing developer terminal window",
    defaultDuration: 4.0,
    defaultProps: {
      title: "zsh — openvideo",
      lines: ["$ openvideo render --crf 18", "✓ Composited 1080p60 MP4"],
      accentColor: "#34d399",
      charsPerSec: 28,
    },
    fields: [
      { key: "title", label: "Window Title", type: "text" },
      { key: "accentColor", label: "Accent", type: "color" },
      { key: "charsPerSec", label: "Typing Speed", type: "number", min: 10, max: 80, step: 4 },
    ],
  },
  photo_stack: {
    id: "photo_stack",
    label: "Photo Stack",
    category: "editorial",
    tagline: "Fanned Polaroid archival photo collage from Media Bin",
    defaultDuration: 4.5,
    defaultProps: {
      showTape: true,
      cards: [
        { assetId: "", title: "Moment 1", caption: "Day 1", angleDeg: -8 },
        { assetId: "", title: "Moment 2", caption: "Day 2", angleDeg: 5 },
      ],
    },
    fields: [
      { key: "showTape", label: "Archival Tape", type: "boolean" },
      { key: "cardW", label: "Card Width", type: "number", min: 0.14, max: 0.55, step: 0.02 },
      { key: "cardH", label: "Card Height", type: "number", min: 0.2, max: 0.85, step: 0.02 },
      { key: "spread", label: "Fan Spread", type: "number", min: 0.1, max: 0.45, step: 0.02 },
    ],
  },
  kinetic_title: {
    id: "kinetic_title",
    label: "Kinetic Title",
    category: "editorial",
    tagline: "Baseline-masked rising editorial typography",
    defaultDuration: 3.5,
    defaultProps: {
      headline: "BUILT FOR CREATORS",
      subline: "ZERO COMPROMISE",
      highlightWord: "CREATORS",
      accentColor: "#6ea8fe",
      align: "center",
    },
    fields: [
      { key: "headline", label: "Headline", type: "text" },
      { key: "subline", label: "Second Line", type: "text" },
      { key: "highlightWord", label: "Highlight Word", type: "text" },
      { key: "accentColor", label: "Accent", type: "color" },
      {
        key: "align",
        label: "Align",
        type: "select",
        options: [
          { value: "center", label: "Center" },
          { value: "left", label: "Left" },
        ],
      },
    ],
  },
  svg_draw_on: {
    id: "svg_draw_on",
    label: "Vector Trim-Path",
    category: "vector",
    tagline: "After Effects style SVG stroke draw-on animation with fill resolve",
    defaultDuration: 3.6,
    defaultProps: {
      label: "OPENVIDEO",
      sublabel: "VECTOR MOTION",
      strokeColor: "#6ea8fe",
      fillResolve: true,
      strokeWidth: 4,
      backdropDim: 0.45,
      /** Default crisp play-aperture SVG path in 0..100 viewBox coordinates (replaceable with any SVG `d` path!) */
      paths: [
        "M 50 8 A 42 42 0 1 1 49.9 8 Z",
        "M 40 32 L 70 50 L 40 68 Z",
      ],
    },
    fields: [
      { key: "label", label: "Title", type: "text" },
      { key: "sublabel", label: "Subtitle", type: "text" },
      { key: "strokeColor", label: "Stroke Color", type: "color" },
      { key: "strokeWidth", label: "Stroke Width", type: "number", min: 1, max: 12, step: 0.5 },
      { key: "fillResolve", label: "Fill Resolve", type: "boolean" },
      { key: "backdropDim", label: "Dim Veil", type: "number", min: 0, max: 0.9, step: 0.05 },
    ],
  },
};

export function isMotionTemplateId(v: unknown): v is MotionTemplateId {
  return typeof v === "string" && v in MOTION_TEMPLATES;
}

function pickStr(...vals: unknown[]): string {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return "";
}

function pickOptStr(raw: Record<string, unknown>, keys: string[], fallback?: string): string {
  for (const k of keys) {
    if (k in raw) {
      const v = raw[k];
      if (v === null || v === undefined) return "";
      return String(v).trim();
    }
  }
  return fallback ?? "";
}

/**
 * Compile a typed MOGRT Motion Template + props into guaranteed-safe, shadow-hygienic
 * deterministic Canvas2D `fx.*` code for 100% WYSIWYG parity between PreviewCanvas and MP4 export!
 */
export function compileMotionTemplateToCode(
  templateId: MotionTemplateId,
  rawProps?: Record<string, unknown> | null
): string {
  const def = MOTION_TEMPLATES[templateId];
  const raw = rawProps && typeof rawProps === "object" ? rawProps : {};
  const hasCustom = Object.keys(raw).length > 0;
  const props = { ...def.defaultProps, ...raw };

  switch (templateId) {
    case "chapter_card": {
      const num = JSON.stringify(pickStr(raw.num, raw.number, raw.index, props.num) || "01");
      const title = JSON.stringify(pickStr(raw.title, raw.headline, raw.text, props.title) || "CHAPTER");
      // Avoid leaking English default "ACT ONE" when caller supplied a custom title without an eyebrow
      const eyebrowStr = pickOptStr(
        raw,
        ["eyebrow", "kicker", "label"],
        hasCustom ? "" : String(def.defaultProps.eyebrow ?? "")
      );
      const subtitleStr = pickOptStr(raw, ["subtitle", "subtext", "desc"], "");
      const opts = JSON.stringify({
        backdropDim: coerceFiniteNum(raw.backdropDim) ?? coerceFiniteNum(def.defaultProps.backdropDim) ?? 0.72,
        theme: props.theme === "light" ? "light" : "dark",
        accentColor: String(props.accentColor ?? "#6ea8fe"),
        showRadar: props.showRadar === true,
        showBaseline: true,
        subtitle: subtitleStr || undefined,
      });
      return `fx.chapterCard(${num}, ${title}, ${JSON.stringify(eyebrowStr)}, t, dur, ${opts});`;
    }

    case "diagonal_split": {
      const left = JSON.stringify({
        title: pickStr(raw.leftTitle, props.leftTitle) || "BEFORE",
        eyebrow: pickOptStr(raw, ["leftEyebrow"], hasCustom ? "" : String(def.defaultProps.leftEyebrow ?? "")),
        subtitle: pickOptStr(raw, ["leftSubtitle"], "") || undefined,
        assetId: pickOptStr(raw, ["leftAssetId"], "") || undefined,
      });
      const right = JSON.stringify({
        title: pickStr(raw.rightTitle, props.rightTitle) || "AFTER",
        eyebrow: pickOptStr(raw, ["rightEyebrow"], hasCustom ? "" : String(def.defaultProps.rightEyebrow ?? "")),
        subtitle: pickOptStr(raw, ["rightSubtitle"], "") || undefined,
        assetId: pickOptStr(raw, ["rightAssetId"], "") || undefined,
      });
      const opts = JSON.stringify({
        angleDeg: coerceFiniteNum(raw.angleDeg) ?? coerceFiniteNum(def.defaultProps.angleDeg) ?? 14,
        centerBadge: String(props.centerBadge ?? "VS"),
        inactiveSide: props.inactiveSide === "left" || props.inactiveSide === "right" ? props.inactiveSide : undefined,
      });
      return `fx.diagonalSplit(${left}, ${right}, p, ${opts});`;
    }

    case "comparison_bars": {
      const rawItems = Array.isArray(raw.items)
        ? raw.items
        : Array.isArray(props.items)
        ? props.items
        : (def.defaultProps.items as unknown[]);
      const normalizedItems = rawItems.map((entry, idx) => {
        const it = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        const val = coerceFiniteNum(it.value ?? it.metric ?? it.score) ?? 0;
        return {
          ...it,
          label: pickStr(it.label, it.title, it.name, `Item ${idx + 1}`),
          value: val,
          unit: pickStr(it.unit, it.suffix) || undefined,
          sublabel: pickStr(it.sublabel, it.subtitle, it.desc) || undefined,
        };
      });
      // Avoid leaking English default "Year-over-year growth" when caller passes custom title/items without subtitle
      const subtitleStr = pickOptStr(
        raw,
        ["subtitle", "subtext"],
        hasCustom ? "" : String(def.defaultProps.subtitle ?? "")
      );
      const sourceStr = pickOptStr(raw, ["source"], "");
      const opts = JSON.stringify({
        title: pickStr(raw.title, raw.headline, props.title),
        subtitle: subtitleStr || undefined,
        source: sourceStr || undefined,
        theme: props.theme === "light" ? "light" : "dark",
        accentColor: pickStr(raw.accentColor, props.accentColor) || undefined,
        backdropDim: coerceFiniteNum(raw.backdropDim) ?? coerceFiniteNum(def.defaultProps.backdropDim) ?? 0.74,
      });
      return `fx.comparisonBars(${JSON.stringify(normalizedItems)}, w*0.07, h*0.09, w*0.86, h*0.82, p, ${opts});`;
    }

    case "process_flow": {
      const rawSteps = Array.isArray(raw.steps)
        ? raw.steps
        : Array.isArray(raw.nodes)
        ? raw.nodes
        : Array.isArray(raw.items)
        ? raw.items
        : (def.defaultProps.steps as unknown[]);
      const normalizedSteps = rawSteps.map((entry, idx) => {
        if (typeof entry === "string") {
          return { num: `0${idx + 1}`, title: entry };
        }
        const st = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        return {
          ...st,
          num: pickStr(st.num, st.number, st.step) || `0${idx + 1}`,
          title: pickStr(st.title, st.label, st.name, st.text, `Step ${idx + 1}`),
          subtitle: pickStr(st.subtitle, st.subtext, st.desc, st.description) || undefined,
          connector: pickStr(st.connector, st.arrow) || undefined,
        };
      });
      const subtitleStr = pickOptStr(raw, ["subtitle", "subtext"], "");
      const opts = JSON.stringify({
        title: pickStr(raw.title, raw.headline, props.title),
        subtitle: subtitleStr || undefined,
        theme: props.theme === "light" ? "light" : "dark",
        accentColor: pickStr(raw.accentColor, props.accentColor) || undefined,
        backdropDim: coerceFiniteNum(raw.backdropDim) ?? coerceFiniteNum(def.defaultProps.backdropDim) ?? 0.74,
        showDots: props.showDots === true,
      });
      return `fx.processFlow(${JSON.stringify(normalizedSteps)}, p, ${opts});`;
    }

    case "map_route": {
      const pts = JSON.stringify(Array.isArray(props.points) ? props.points : def.defaultProps.points);
      const geo = {
        lat: coerceFiniteNum(raw.lat) ?? coerceFiniteNum(def.defaultProps.lat) ?? 35.6762,
        lon: coerceFiniteNum(raw.lon) ?? coerceFiniteNum(def.defaultProps.lon) ?? 139.6503,
        zoom: coerceFiniteNum(raw.zoom) ?? coerceFiniteNum(def.defaultProps.zoom) ?? 11,
        style: String(props.mapStyle ?? "dark"),
      };
      // Emit explicit `geo: { lat: ..., lon: ..., zoom: ..., style: "..." }` so extractGeoMapRequests matches cleanly!
      const theme = JSON.stringify(String(props.theme ?? "dark"));
      const accentColor = JSON.stringify(String(props.accentColor ?? "#38bdf8"));
      const title = JSON.stringify(pickStr(raw.title, props.title) || "ROUTE");
      return `fx.mapRoute(${pts}, w*0.08, h*0.10, w*0.84, h*0.80, p, { theme: ${theme}, accentColor: ${accentColor}, title: ${title}, geo: { lat: ${geo.lat}, lon: ${geo.lon}, zoom: ${geo.zoom}, style: ${JSON.stringify(geo.style)} } });`;
    }

    case "bento_grid": {
      const rawCards = Array.isArray(raw.cards)
        ? raw.cards
        : Array.isArray(raw.items)
        ? raw.items
        : (def.defaultProps.cards as unknown[]);
      const normalizedCards = rawCards.map((entry, idx) => {
        if (typeof entry === "string") {
          return { title: entry };
        }
        const c = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        return {
          ...c,
          badge: pickStr(c.badge, c.tag, c.eyebrow) || undefined,
          metric: pickStr(c.metric, c.value, c.stat, c.number) || undefined,
          title: pickStr(c.title, c.label, c.name, c.heading, `Card ${idx + 1}`),
          subtitle: pickStr(c.subtitle, c.subtext, c.desc, c.description) || undefined,
          accent: pickStr(c.accent, c.accentColor, c.color) || undefined,
        };
      });
      const defaultCols = normalizedCards.length <= 3 ? Math.max(1, normalizedCards.length) : normalizedCards.length === 4 ? 2 : 3;
      const rawCols = coerceFiniteNum(raw.cols);
      const cols = Math.max(
        1,
        Math.min(
          6,
          Math.round(
            rawCols !== undefined && rawCols >= 1
              ? rawCols
              : hasCustom
              ? defaultCols
              : coerceFiniteNum(def.defaultProps.cols) ?? 3
          )
        )
      );
      const opts = JSON.stringify({
        cols,
        theme: props.theme === "light" ? "light" : "dark",
      });
      return `fx.bentoGrid(w*0.07, h*0.12, w*0.86, h*0.76, ${JSON.stringify(normalizedCards)}, p, ${opts});`;
    }

    case "browser_window": {
      const opts = JSON.stringify({
        url: pickStr(raw.url, props.url) || "https://openvideo.studio",
        title: pickStr(raw.title, props.title) || "OpenVideo",
        assetId: pickStr(raw.assetId, props.assetId) || undefined,
        theme: props.theme === "light" ? "light" : "dark",
        accentColor: String(props.accentColor ?? "#6ea8fe"),
        badge: pickOptStr(raw, ["badge"], hasCustom ? "" : String(def.defaultProps.badge ?? "")) || undefined,
      });
      return `fx.browserWindow(w*0.10, h*0.10, w*0.80, h*0.80, Object.assign(${opts}, { progress: p }));`;
    }

    case "terminal_card": {
      const rawLines = raw.lines ?? raw.commands ?? raw.code;
      const linesArr = Array.isArray(rawLines)
        ? rawLines.map((l) => String(l ?? ""))
        : typeof rawLines === "string"
        ? rawLines.split("\n").filter(Boolean)
        : (def.defaultProps.lines as string[]);
      const opts = JSON.stringify({
        title: pickStr(raw.title, props.title) || "terminal",
        charsPerSec: coerceFiniteNum(raw.charsPerSec) ?? coerceFiniteNum(def.defaultProps.charsPerSec) ?? 28,
        accentColor: String(props.accentColor ?? "#34d399"),
      });
      return `fx.terminalCard(w*0.14, h*0.16, w*0.72, h*0.66, ${JSON.stringify(linesArr)}, t, Object.assign(${opts}, { progress: p }));`;
    }

    case "photo_stack": {
      const rawCards = Array.isArray(raw.cards)
        ? raw.cards
        : Array.isArray(raw.items)
        ? raw.items
        : (def.defaultProps.cards as unknown[]);
      const normalizedCards = rawCards.map((entry) => {
        const c = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        return {
          ...c,
          assetId: pickStr(c.assetId, c.asset_id),
          title: pickStr(c.title, c.label) || undefined,
          caption: pickStr(c.caption, c.subtitle) || undefined,
        };
      });
      const optsObj: Record<string, unknown> = {
        showTape: props.showTape !== false,
      };
      const cardW = coerceFiniteNum(raw.cardW);
      const cardH = coerceFiniteNum(raw.cardH);
      const spread = coerceFiniteNum(raw.spread);
      if (cardW !== undefined && cardW >= 100) optsObj.cardW = cardW;
      if (cardH !== undefined && cardH >= 120) optsObj.cardH = cardH;
      if (spread !== undefined && spread >= 40) optsObj.spread = spread;
      const opts = JSON.stringify(optsObj);
      return `fx.photoStack(${JSON.stringify(normalizedCards)}, w*0.5, h*0.5, p, ${opts});`;
    }

    case "kinetic_title": {
      const rawLines = Array.isArray(raw.lines)
        ? raw.lines
            .map((l) => (typeof l === "string" ? l.trim() : pickStr((l as Record<string, unknown>)?.text, (l as Record<string, unknown>)?.title)))
            .filter(Boolean)
        : [];
      const headlineStr =
        pickStr(raw.headline, raw.title, raw.text, rawLines[0]) ||
        (hasCustom ? "" : String(def.defaultProps.headline ?? "HEADLINE")) ||
        "HEADLINE";
      const sublineStr = pickOptStr(
        raw,
        ["subline", "subtitle", "subtext"],
        rawLines[1] ?? (hasCustom ? "" : String(def.defaultProps.subline ?? ""))
      );
      const highlightStr = pickOptStr(
        raw,
        ["highlightWord", "highlight"],
        hasCustom ? "" : String(def.defaultProps.highlightWord ?? "")
      );
      const lines = [
        {
          text: headlineStr,
          delay: 0.05,
          size: 78,
          weight: 800,
          color: "#ffffff",
          highlightWord: highlightStr || undefined,
          highlightColor: String(props.accentColor ?? "#6ea8fe"),
        },
        ...(sublineStr.trim()
          ? [
              {
                text: sublineStr.trim(),
                delay: 0.24,
                size: 46,
                weight: 600,
                color: "rgba(255,255,255,0.82)",
              },
            ]
          : []),
      ];
      const align = props.align === "left" ? "left" : "center";
      const xExpr = align === "left" ? "w*0.10" : "w*0.50";
      const opts = JSON.stringify({
        align,
        lineGap: 18,
        accentRule: true,
        accentColor: String(props.accentColor ?? "#6ea8fe"),
      });
      return `fx.kineticTitle(${JSON.stringify(lines)}, ${xExpr}, h*0.44, t, ${opts});`;
    }

    case "svg_draw_on": {
      const paths = JSON.stringify(Array.isArray(props.paths) ? props.paths : def.defaultProps.paths);
      const labelStr = pickOptStr(
        raw,
        ["label", "title", "headline"],
        hasCustom ? "" : String(def.defaultProps.label ?? "")
      );
      const sublabelStr = pickOptStr(
        raw,
        ["sublabel", "subtitle", "subtext"],
        hasCustom ? "" : String(def.defaultProps.sublabel ?? "")
      );
      const opts = JSON.stringify({
        label: labelStr,
        sublabel: sublabelStr,
        strokeColor: String(props.strokeColor ?? "#6ea8fe"),
        strokeWidth: coerceFiniteNum(raw.strokeWidth) ?? coerceFiniteNum(def.defaultProps.strokeWidth) ?? 4,
        fillResolve: props.fillResolve !== false,
        backdropDim: coerceFiniteNum(raw.backdropDim) ?? coerceFiniteNum(def.defaultProps.backdropDim) ?? 0.45,
      });
      return `fx.svgDrawOn(${paths}, w*0.5, h*0.44, Math.min(w, h)*0.28, p, ${opts});`;
    }
  }
}
