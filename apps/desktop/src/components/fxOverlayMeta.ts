import type { OverlayClip } from "@video-editor/shared";
import { inferAccentColor, inferMotionPreview, type MotionPreviewKind } from "./MotionPreviewThumb";

export type FxCategory = "stinger" | "vfx" | "title" | "map" | "data" | "graphic";

export interface FxOverlayMeta {
  category: FxCategory;
  categoryLabel: string;
  previewKind: MotionPreviewKind;
  accent: string;
  bg: string;
  bgActive: string;
  border: string;
  borderActive: string;
  badgeBg: string;
  badgeColor: string;
  summary: string;
}

/**
 * Semantically classify any timeline FX overlay (built-in or custom_canvas)
 * so the FX tracks are color/icon-scannable at a glance and drive a live hover preview card.
 */
export function classifyFxOverlay(ov: OverlayClip): FxOverlayMeta {
  const code = (ov.render_code || "").toLowerCase();
  const text = `${ov.text || ""} ${ov.subtext || ""}`.trim();
  // For custom_canvas overlays, classify primarily by render_code + template_id rather than user prose
  const codeHay = `${ov.template_id || ""} ${code}`.toLowerCase();

  let category: FxCategory = "graphic";
  let categoryLabel = "Graphic";
  let previewKind: MotionPreviewKind = inferMotionPreview(`${ov.kind} ${ov.template_id || ""} ${code}`);
  let summary = "Animated motion graphic overlay";

  if (ov.kind === "stinger_wipe") {
    category = "stinger";
    categoryLabel = "Stinger";
    previewKind = "stinger_wipe";
    summary = "Motion transition bridge between shots";
  } else if (ov.kind === "viewfinder") {
    category = "vfx";
    categoryLabel = "HUD";
    previewKind = "viewfinder";
    summary = "Camera REC viewfinder HUD frame";
  } else if (ov.kind === "privacy_blur") {
    category = "vfx";
    categoryLabel = "Privacy";
    previewKind = "viewfinder";
    summary = "Editable, trackable privacy redaction region";
  } else if (ov.kind === "route_progress") {
    category = "map";
    categoryLabel = "Map";
    previewKind = "route_progress";
    summary = "Animated journey milestone progress bar";
  } else if (ov.kind === "stat_counter") {
    category = "data";
    categoryLabel = "Data";
    previewKind = "data_chart";
    summary = "Animated data visualization / metric callout";
  } else if (
    ov.kind === "title" ||
    ov.kind === "kinetic_intro" ||
    ov.kind === "lower_third" ||
    ov.kind === "subtitle" ||
    ov.kind === "chapter_bumper"
  ) {
    category = "title";
    categoryLabel =
      ov.kind === "lower_third"
        ? "Lower-Third"
        : ov.kind === "subtitle"
        ? "Subtitle"
        : ov.kind === "chapter_bumper"
        ? "Chapter"
        : "Title";
    if (ov.kind === "kinetic_intro") {
      previewKind = "kinetic_intro";
      summary = "Kinetic masked typography reveal";
    } else if (ov.kind === "lower_third") {
      previewKind = "lower_third";
      summary = "Clean lower-third speaker/location bar";
    } else if (ov.kind === "chapter_bumper") {
      previewKind = "chapter_bumper";
      summary = "Full-beat chapter title card";
    } else {
      previewKind = "title";
      summary = "Animated editorial title overlay";
    }
  } else if (ov.kind === "callout" || ov.kind === "spotlight") {
    category = "graphic";
    categoryLabel = ov.kind === "spotlight" ? "Spotlight" : "Callout";
    previewKind = "callout";
    summary = "Animated pointer callout & highlight";
  } else if (
    /fx\.stinger\s*\(|film_burn|whip_pan|paper_tear|ink_sweep|shutter_wipe|iris_portal|glitch_cut|flash_cut|stinger/.test(
      codeHay
    )
  ) {
    category = "stinger";
    categoryLabel = "Stinger";
    if (/paper_tear/.test(codeHay)) {
      previewKind = "paper_tear";
      summary = "Torn-paper animated transition wipe";
    } else if (/film_burn|light_leak/.test(codeHay)) {
      previewKind = "light_leak";
      summary = "Analog film-burn flash transition";
    } else if (/glitch/.test(codeHay)) {
      previewKind = "glitch";
      summary = "Chromatic RGB glitch cut transition";
    } else {
      previewKind = "stinger_wipe";
      summary = "Motion transition bridge between shots";
    }
  } else if (
    /fx\.vfx\s*\(|light_leak|film_gate|particles|atmosphere|bokeh|dust|snow|embers|vignette|grain/.test(
      codeHay
    )
  ) {
    category = "vfx";
    categoryLabel = "Atmosphere";
    if (/viewfinder|rec\b/.test(codeHay)) {
      previewKind = "viewfinder";
      summary = "Camera REC viewfinder HUD frame";
    } else if (/light_leak|warm/.test(codeHay)) {
      previewKind = "light_leak";
      summary = "Soft analog light-leak atmosphere wash";
    } else {
      previewKind = "particles";
      summary = "Ambient floating particle & light VFX";
    }
  } else if (/fx\.maproute|fx\.tacticalmap|map_route|tactical.?map|roadmap/.test(codeHay)) {
    category = "map";
    categoryLabel = "Map";
    previewKind = "map_route";
    summary = "Animated route & location map graphic";
  } else if (
    /fx\.datachart|fx\.metriccallout|fx\.bentogrid|fx\.pictogramcard|fx\.flowdiagram|fx\.scalecompare|fx\.rotarydial|fx\.timelineribbon|comparison_bars|process_flow|bento_grid/.test(
      codeHay
    )
  ) {
    category = "data";
    categoryLabel = "Data";
    previewKind = /browserwindow|terminalcard|bentogrid|bento_grid|cursor/.test(codeHay)
      ? "ui_mockup"
      : "data_chart";
    summary = "Animated data visualization / metric callout";
  } else if (
    /fx\.kinetictitle|fx\.wordpop|fx\.editorialtext|fx\.docheader|fx\.subtitlebar|fx\.chapterpanel|fx\.chaptercard|kinetic_title|chapter_card/.test(
      codeHay
    )
  ) {
    category = "title";
    categoryLabel = /chaptercard|chapter_card|chapterpanel/.test(codeHay) ? "Chapter" : "Title";
    if (/kinetictitle|kinetic_title/.test(codeHay)) {
      previewKind = "kinetic_intro";
      summary = "Kinetic masked typography reveal";
    } else if (/wordpop/.test(codeHay)) {
      previewKind = "word_pop";
      summary = "Dynamic word-by-word highlight caption";
    } else {
      previewKind = "title";
      summary = "Animated editorial title overlay";
    }
  } else if (/fx\.browserwindow|fx\.terminalcard|fx\.cursor|browser_window|terminal_card/.test(codeHay)) {
    category = "graphic";
    categoryLabel = "UI Mockup";
    previewKind = "ui_mockup";
    summary = "Animated macOS app / terminal UI frame";
  } else if (/fx\.photostack|fx\.photocard|photo_stack/.test(codeHay)) {
    category = "graphic";
    categoryLabel = "Collage";
    previewKind = "photo_stack";
    summary = "Animated Polaroid / archival photo frame";
  }

  const accent = ov.accent_color || inferAccentColor(text || categoryLabel, previewKind);

  switch (category) {
    case "stinger":
      return {
        category,
        categoryLabel,
        previewKind,
        accent,
        bg: "linear-gradient(180deg, rgba(245, 182, 66, 0.22), rgba(217, 119, 6, 0.13))",
        bgActive: "rgba(245, 182, 66, 0.34)",
        border: "rgba(251, 191, 36, 0.44)",
        borderActive: "rgba(253, 224, 71, 0.85)",
        badgeBg: "rgba(245, 182, 66, 0.18)",
        badgeColor: "#fcd34d",
        summary,
      };
    case "vfx":
      return {
        category,
        categoryLabel,
        previewKind,
        accent,
        bg: "linear-gradient(180deg, rgba(56, 189, 248, 0.19), rgba(14, 116, 144, 0.12))",
        bgActive: "rgba(56, 189, 248, 0.30)",
        border: "rgba(56, 189, 248, 0.40)",
        borderActive: "rgba(125, 211, 252, 0.82)",
        badgeBg: "rgba(56, 189, 248, 0.16)",
        badgeColor: "#7dd3fc",
        summary,
      };
    case "map":
      return {
        category,
        categoryLabel,
        previewKind,
        accent,
        bg: "linear-gradient(180deg, rgba(52, 211, 153, 0.19), rgba(5, 150, 105, 0.12))",
        bgActive: "rgba(52, 211, 153, 0.30)",
        border: "rgba(52, 211, 153, 0.40)",
        borderActive: "rgba(110, 231, 183, 0.82)",
        badgeBg: "rgba(52, 211, 153, 0.16)",
        badgeColor: "#6ee7b7",
        summary,
      };
    case "title":
      return {
        category,
        categoryLabel,
        previewKind,
        accent,
        bg: "linear-gradient(180deg, rgba(110, 168, 254, 0.21), rgba(59, 130, 246, 0.12))",
        bgActive: "rgba(110, 168, 254, 0.32)",
        border: "rgba(147, 197, 253, 0.40)",
        borderActive: "rgba(191, 219, 254, 0.85)",
        badgeBg: "rgba(110, 168, 254, 0.18)",
        badgeColor: "#93c5fd",
        summary,
      };
    case "data":
      return {
        category,
        categoryLabel,
        previewKind,
        accent,
        bg: "linear-gradient(180deg, rgba(192, 132, 252, 0.20), rgba(147, 51, 234, 0.12))",
        bgActive: "rgba(192, 132, 252, 0.32)",
        border: "rgba(216, 180, 254, 0.40)",
        borderActive: "rgba(233, 213, 255, 0.85)",
        badgeBg: "rgba(192, 132, 252, 0.18)",
        badgeColor: "#d8b4fe",
        summary,
      };
    default:
      return {
        category,
        categoryLabel,
        previewKind,
        accent,
        bg: "linear-gradient(180deg, rgba(167, 139, 250, 0.17), rgba(139, 92, 246, 0.10))",
        bgActive: "rgba(167, 139, 250, 0.28)",
        border: "rgba(196, 181, 253, 0.34)",
        borderActive: "rgba(221, 214, 254, 0.78)",
        badgeBg: "rgba(167, 139, 250, 0.16)",
        badgeColor: "#c4b5fd",
        summary,
      };
  }
}
