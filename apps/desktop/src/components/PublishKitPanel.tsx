import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Tag,
  Type,
} from "lucide-react";
import {
  buildFallbackPublishCopy,
  chatCompletionJson,
  formatChapterTimestamp,
  formatPublishKitMarkdown,
  generateChapterTimestamps,
  selectCoverFrameCandidates,
  type ChapterTimestamp,
  type OpenAiConfig,
  type Project,
  type PublishKit,
  type PublishTitleHook,
  type Timeline,
} from "@video-editor/shared";
import { wrapCjkLatinLines } from "../scene3d/motionPhysicsToolkit";

export type CoverPosterTheme = "contrast_dark" | "clean_light" | "accent_banner";

export interface CoverPosterRenderOptions {
  width: number;
  height: number;
  headline: string;
  subtitle?: string;
  theme: CoverPosterTheme;
  accentColor?: string;
  badgeText?: string;
  frameImage?: CanvasImageSource | null;
  frameWidth?: number;
  frameHeight?: number;
}

export interface PublishKitPanelProps {
  project: Project;
  timeline: Timeline;
  onCaptureFrameAt?: (timeSec: number) => Promise<string | null>;
  aiConfig?: OpenAiConfig;
  aiConnected?: boolean;
}

const COVER_FONT_SANS =
  '"Google Sans Flex Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", "PingFang SC", "Noto Sans CJK SC", sans-serif';

const COVER_THEMES: Array<{ id: CoverPosterTheme; label: string }> = [
  { id: "contrast_dark", label: "Contrast Dark" },
  { id: "clean_light", label: "Clean Light" },
  { id: "accent_banner", label: "Accent Banner" },
];

function sanitizeDisplayString(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim();
}

function resolveAccentHex(raw: string | undefined): string {
  const c = (raw || "").trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) return c;
  return "#5b8cff";
}

/**
 * Pure, deterministic 16:9 Cover Poster Canvas2D renderer used by both the live
 * preview canvas and crisp 1280x720 PNG export.
 * Guarantees balanced `ctx.save()` / `ctx.restore()` and zero NaN/undefined draws.
 */
export function renderCoverPosterCanvas(
  ctx: CanvasRenderingContext2D,
  opts: CoverPosterRenderOptions
): void {
  const w = Number.isFinite(opts.width) ? Math.floor(opts.width) : 0;
  const h = Number.isFinite(opts.height) ? Math.floor(opts.height) : 0;
  if (w <= 0 || h <= 0) return;

  const s = Math.min(w, h) / 720;
  const theme: CoverPosterTheme =
    opts.theme === "clean_light" || opts.theme === "accent_banner"
      ? opts.theme
      : "contrast_dark";
  const accent = resolveAccentHex(opts.accentColor);
  const headline = sanitizeDisplayString(opts.headline) || "Untitled Cut";
  const subtitle = sanitizeDisplayString(opts.subtitle);
  const badgeText = sanitizeDisplayString(opts.badgeText);

  ctx.save();
  try {
    // 1. Background: captured frame (cover-fit) or clean themed fallback backdrop
    const fw = typeof opts.frameWidth === "number" && Number.isFinite(opts.frameWidth) ? opts.frameWidth : 0;
    const fh = typeof opts.frameHeight === "number" && Number.isFinite(opts.frameHeight) ? opts.frameHeight : 0;
    let drewFrame = false;
    if (opts.frameImage && fw > 0 && fh > 0 && typeof ctx.drawImage === "function") {
      try {
        const scale = Math.max(w / fw, h / fh);
        const dw = fw * scale;
        const dh = fh * scale;
        ctx.drawImage(opts.frameImage, (w - dw) / 2, (h - dh) / 2, dw, dh);
        drewFrame = true;
      } catch {
        drewFrame = false;
      }
    }

    if (!drewFrame) {
      const bg = ctx.createLinearGradient(0, 0, w, h);
      if (theme === "clean_light") {
        bg.addColorStop(0, "#eef2f7");
        bg.addColorStop(1, "#cbd5e1");
      } else if (theme === "accent_banner") {
        bg.addColorStop(0, "#0f172a");
        bg.addColorStop(1, "#1e293b");
      } else {
        bg.addColorStop(0, "#0c1018");
        bg.addColorStop(1, "#1b2333");
      }
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    }

    const padX = Math.round(64 * s);
    const padY = Math.round(52 * s);
    const maxTextW = Math.max(120, w - padX * 2 - (theme === "contrast_dark" ? 28 * s : 0));
    const headFontPx = Math.max(24, Math.round(66 * s));
    const subFontPx = Math.max(14, Math.round(28 * s));

    ctx.font = `800 ${headFontPx}px ${COVER_FONT_SANS}`;
    const headLines = wrapCjkLatinLines(
      headline,
      maxTextW,
      (str) => ctx.measureText(str).width,
      2
    );
    ctx.font = `500 ${subFontPx}px ${COVER_FONT_SANS}`;
    const subLines = subtitle
      ? wrapCjkLatinLines(subtitle, maxTextW, (str) => ctx.measureText(str).width, 1)
      : [];

    const headLineH = headFontPx * 1.14;
    const subBlockH = subLines.length > 0 ? subFontPx * 1.55 : 0;
    const textBlockH = headLines.length * headLineH + subBlockH;

    // 2. Theme-specific contrast scrim / layout frame
    if (theme === "contrast_dark") {
      const scrim = ctx.createLinearGradient(0, h * 0.25, 0, h);
      scrim.addColorStop(0, "rgba(8, 10, 16, 0.04)");
      scrim.addColorStop(0.55, "rgba(8, 10, 16, 0.56)");
      scrim.addColorStop(1, "rgba(8, 10, 16, 0.90)");
      ctx.fillStyle = scrim;
      ctx.fillRect(0, 0, w, h);

      const barW = Math.max(4, Math.round(7 * s));
      const blockTop = h - padY - textBlockH;
      ctx.fillStyle = accent;
      ctx.fillRect(padX, blockTop + 4 * s, barW, Math.max(24, textBlockH - 6 * s));

      const textX = padX + barW + Math.round(20 * s);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `800 ${headFontPx}px ${COVER_FONT_SANS}`;
      ctx.fillStyle = "#ffffff";
      ctx.save();
      try {
        ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
        ctx.shadowBlur = Math.round(18 * s);
        ctx.shadowOffsetY = Math.round(4 * s);
        for (let i = 0; i < headLines.length; i++) {
          ctx.fillText(headLines[i]!, textX, blockTop + i * headLineH);
        }
      } finally {
        ctx.restore();
      }
      if (subLines.length > 0) {
        ctx.font = `500 ${subFontPx}px ${COVER_FONT_SANS}`;
        ctx.fillStyle = "rgba(226, 232, 240, 0.88)";
        ctx.fillText(subLines[0]!, textX, blockTop + headLines.length * headLineH + 10 * s);
      }
    } else if (theme === "clean_light") {
      const bandPad = Math.round(32 * s);
      const bandH = Math.min(h * 0.46, textBlockH + bandPad * 2);
      const bandY = h - bandH;
      ctx.fillStyle = "rgba(248, 250, 252, 0.93)";
      ctx.fillRect(0, bandY, w, bandH);
      ctx.fillStyle = accent;
      ctx.fillRect(0, bandY, w, Math.max(3, Math.round(5 * s)));

      const blockTop = bandY + Math.max(16 * s, (bandH - textBlockH) / 2);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `800 ${headFontPx}px ${COVER_FONT_SANS}`;
      ctx.fillStyle = "#0f172a";
      for (let i = 0; i < headLines.length; i++) {
        ctx.fillText(headLines[i]!, padX, blockTop + i * headLineH);
      }
      if (subLines.length > 0) {
        ctx.font = `500 ${subFontPx}px ${COVER_FONT_SANS}`;
        ctx.fillStyle = "#334155";
        ctx.fillText(subLines[0]!, padX, blockTop + headLines.length * headLineH + 8 * s);
      }
    } else {
      // "accent_banner"
      const veil = ctx.createLinearGradient(0, h * 0.35, 0, h);
      veil.addColorStop(0, "rgba(6, 8, 14, 0.06)");
      veil.addColorStop(1, "rgba(6, 8, 14, 0.68)");
      ctx.fillStyle = veil;
      ctx.fillRect(0, 0, w, h);

      const ribbonPadX = Math.round(30 * s);
      const ribbonPadY = Math.round(22 * s);
      const ribbonW = Math.min(w - padX * 2, maxTextW + ribbonPadX * 2);
      const ribbonH = Math.min(h * 0.44, textBlockH + ribbonPadY * 2);
      const ribbonX = padX;
      const ribbonY = h - padY - ribbonH;
      const radius = Math.min(18 * s, ribbonH / 4);

      ctx.save();
      try {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.roundRect(ribbonX, ribbonY, ribbonW, ribbonH, radius);
        ctx.fill();
      } finally {
        ctx.restore();
      }

      const textX = ribbonX + ribbonPadX;
      const blockTop = ribbonY + Math.max(12 * s, (ribbonH - textBlockH) / 2);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `800 ${headFontPx}px ${COVER_FONT_SANS}`;
      ctx.fillStyle = "#ffffff";
      for (let i = 0; i < headLines.length; i++) {
        ctx.fillText(headLines[i]!, textX, blockTop + i * headLineH);
      }
      if (subLines.length > 0) {
        ctx.font = `600 ${subFontPx}px ${COVER_FONT_SANS}`;
        ctx.fillStyle = "rgba(255, 255, 255, 0.90)";
        ctx.fillText(subLines[0]!, textX, blockTop + headLines.length * headLineH + 8 * s);
      }
    }

    // 3. Optional crisp top-left badge pill (e.g. timestamp / aspect info)
    if (badgeText) {
      ctx.save();
      try {
        const badgeFontPx = Math.max(12, Math.round(18 * s));
        ctx.font = `700 ${badgeFontPx}px ${COVER_FONT_SANS}`;
        const bw = Math.min(w - padX * 2, ctx.measureText(badgeText).width + 28 * s);
        const bh = Math.round(badgeFontPx + 16 * s);
        const bx = padX;
        const by = Math.round(36 * s);
        ctx.fillStyle =
          theme === "clean_light" ? "rgba(15, 23, 42, 0.85)" : "rgba(10, 14, 22, 0.78)";
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, Math.min(10 * s, bh / 2));
        ctx.fill();
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, bx + 14 * s, by + bh / 2);
      } finally {
        ctx.restore();
      }
    }
  } finally {
    ctx.restore();
  }
}

export function formatChaptersPlainText(chapters: ChapterTimestamp[]): string {
  return chapters.map((c) => `${c.timestamp} ${c.title}`).join("\n");
}

export function parseChaptersText(raw: string): ChapterTimestamp[] {
  const lines = raw.split(/\r?\n/);
  const out: ChapterTimestamp[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$/);
    if (!match) continue;
    const ts = match[1]!;
    const title = match[2]!.trim();
    const parts = ts.split(":").map((p) => Number(p));
    let timeSec = 0;
    if (parts.length === 2) {
      timeSec = parts[0]! * 60 + parts[1]!;
    } else if (parts.length === 3) {
      timeSec = parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
    }
    if (!Number.isFinite(timeSec) || !title) continue;
    out.push({
      time_sec: Math.max(0, timeSec),
      timestamp: formatChapterTimestamp(timeSec),
      title,
      source: "marker",
    });
  }
  return out.sort((a, b) => a.time_sec - b.time_sec);
}

interface AiEnhancedPublishPayload {
  title_hooks?: Array<{ angle?: string; title?: string }>;
  description?: string;
  tags?: string[];
}

function triggerFileDownload(href: string, filename: string): void {
  if (typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export const PublishKitPanel = memo(function PublishKitPanel({
  project,
  timeline,
  onCaptureFrameAt,
  aiConfig,
  aiConnected = false,
}: PublishKitPanelProps) {
  const idPrefix = useId();
  const baseKit = useMemo(
    () => buildFallbackPublishCopy(project, timeline),
    [project, timeline]
  );
  const coverCandidates = useMemo(
    () => selectCoverFrameCandidates(timeline, project.assets, 3),
    [timeline, project.assets]
  );
  const initialChapters = useMemo(
    () => generateChapterTimestamps(timeline, project.assets),
    [timeline, project.assets]
  );

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [headline, setHeadline] = useState(() => baseKit.title_hooks[0]?.title || project.name || "Untitled Cut");
  const [subtitle, setSubtitle] = useState(() =>
    initialChapters.length > 1
      ? `${initialChapters.length} Chapters · ${formatChapterTimestamp(baseKit.duration_sec)}`
      : `${formatChapterTimestamp(baseKit.duration_sec)} · ${baseKit.aspect_ratio}`
  );
  const [badgeText, setBadgeText] = useState("");
  const [theme, setTheme] = useState<CoverPosterTheme>("contrast_dark");
  const [titleHooks, setTitleHooks] = useState<PublishTitleHook[]>(() => baseKit.title_hooks);
  const [activeHookIdx, setActiveHookIdx] = useState(0);
  const [description, setDescription] = useState(() => baseKit.description);
  const [chaptersText, setChaptersText] = useState(() => formatChaptersPlainText(initialChapters));
  const [tagsText, setTagsText] = useState(() => baseKit.tags.join(", "));

  const [capturedFrames, setCapturedFrames] = useState<Record<string, string>>({});
  const [capturingKey, setCapturingKey] = useState<string | null>(null);
  const [copiedWhich, setCopiedWhich] = useState<"chapters" | "markdown" | "hook" | null>(null);
  const [enhancingAi, setEnhancingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedImageRef = useRef<{ url: string; img: HTMLImageElement } | null>(null);
  const attemptedCaptureKeysRef = useRef<Set<string>>(new Set());
  const captureGenRef = useRef(0);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const [imageVersion, setImageVersion] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      captureGenRef.current += 1;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      aiAbortRef.current?.abort();
      aiAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    captureGenRef.current += 1;
    attemptedCaptureKeysRef.current.clear();
    setCapturedFrames({});
    setCapturingKey(null);
  }, [timeline.id, project.project_dir]);

  const activeCandidate = coverCandidates[selectedIdx] ?? coverCandidates[0] ?? null;
  const activeFrameKey = activeCandidate ? activeCandidate.time_sec.toFixed(2) : null;
  const activeFrameDataUrl = activeFrameKey ? capturedFrames[activeFrameKey] ?? null : null;

  const captureCandidateFrame = useCallback(
    async (timeSec: number) => {
      if (!onCaptureFrameAt) return;
      const key = timeSec.toFixed(2);
      if (attemptedCaptureKeysRef.current.has(key)) return;
      attemptedCaptureKeysRef.current.add(key);
      const gen = captureGenRef.current;
      setCapturingKey(key);
      try {
        const dataUrl = await onCaptureFrameAt(timeSec);
        if (!mountedRef.current || captureGenRef.current !== gen) return;
        if (dataUrl) {
          setCapturedFrames((prev) => ({ ...prev, [key]: dataUrl }));
        }
      } catch {
        // Fallback gradient cover remains active cleanly
      } finally {
        if (mountedRef.current && captureGenRef.current === gen) {
          setCapturingKey((cur) => (cur === key ? null : cur));
        }
      }
    },
    [onCaptureFrameAt]
  );

  // Auto-capture initial top candidate when frame capture callback is provided
  useEffect(() => {
    if (activeCandidate && onCaptureFrameAt) {
      void captureCandidateFrame(activeCandidate.time_sec);
    }
  }, [activeCandidate, captureCandidateFrame, onCaptureFrameAt]);

  // Decode captured data URL into an HTMLImageElement for synchronous Canvas2D drawing
  useEffect(() => {
    if (!activeFrameDataUrl || typeof Image === "undefined") {
      loadedImageRef.current = null;
      setImageVersion((v) => v + 1);
      return;
    }
    if (loadedImageRef.current?.url === activeFrameDataUrl) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      loadedImageRef.current = { url: activeFrameDataUrl, img };
      setImageVersion((v) => v + 1);
    };
    img.onerror = () => {
      if (cancelled) return;
      loadedImageRef.current = null;
      setImageVersion((v) => v + 1);
    };
    img.src = activeFrameDataUrl;
    return () => {
      cancelled = true;
    };
  }, [activeFrameDataUrl]);

  // Redraw 1280x720 Cover Poster Canvas on any state or frame change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const imgEntry =
      loadedImageRef.current && loadedImageRef.current.url === activeFrameDataUrl
        ? loadedImageRef.current.img
        : null;
    renderCoverPosterCanvas(ctx, {
      width: canvas.width,
      height: canvas.height,
      headline,
      subtitle,
      theme,
      badgeText: badgeText.trim() || undefined,
      frameImage: imgEntry,
      frameWidth: imgEntry?.naturalWidth ?? 0,
      frameHeight: imgEntry?.naturalHeight ?? 0,
    });
  }, [activeFrameDataUrl, badgeText, headline, imageVersion, subtitle, theme]);

  const currentKit = useMemo<PublishKit>(() => {
    const parsedChapters = parseChaptersText(chaptersText);
    const parsedTags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    return {
      ...baseKit,
      title_hooks: titleHooks,
      description,
      chapters: parsedChapters.length > 0 ? parsedChapters : initialChapters,
      tags: parsedTags,
      cover_candidates: coverCandidates,
    };
  }, [baseKit, chaptersText, coverCandidates, description, initialChapters, tagsText, titleHooks]);

  const copyText = useCallback(async (text: string, which: "chapters" | "markdown" | "hook") => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      if (!mountedRef.current) return;
      setCopiedWhich(which);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (!mountedRef.current) return;
        setCopiedWhich((cur) => (cur === which ? null : cur));
      }, 1600);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  }, []);

  const handleDownloadCoverPng = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const dataUrl = canvas.toDataURL("image/png");
      const safeName = (project.name || "cover")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "cover";
      triggerFileDownload(dataUrl, `${safeName}_cover_1280x720.png`);
    } catch {
      // Ignore canvas export error if tainted
    }
  }, [project.name]);

  const handleDownloadMarkdown = useCallback(() => {
    const md = formatPublishKitMarkdown(currentKit);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    triggerFileDownload(url, "publish_kit.md");
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [currentKit]);

  const handleEnhanceWithAi = useCallback(async () => {
    if (!aiConnected || !aiConfig || enhancingAi) return;
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setEnhancingAi(true);
    setAiError(null);
    try {
      const usedAssetIds = new Set([
        ...timeline.video_clips.map((c) => c.asset_id),
        ...timeline.audio_clips.map((a) => a.asset_id),
      ]);
      const transcriptExcerpt = project.assets
        .filter((a) => usedAssetIds.has(a.id) && a.signals?.transcript)
        .map((a) => a.signals.transcript)
        .join(" ")
        .slice(0, 1400);

      const overlaySummary = timeline.overlays
        .filter((o) => o.kind !== "privacy_blur" && o.kind !== "stinger_wipe" && o.text)
        .slice(0, 12)
        .map((o) => [o.text, o.subtext].filter(Boolean).join(" — "))
        .join(" | ");

      const promptContext = JSON.stringify({
        project_name: project.name,
        duration: formatChapterTimestamp(baseKit.duration_sec),
        aspect_ratio: baseKit.aspect_ratio,
        story_plan: project.story_plan ?? null,
        overlays: overlaySummary,
        chapters: chaptersText,
        transcript_excerpt: transcriptExcerpt,
        current_title_hooks: titleHooks,
        current_description: description,
      });

      const refined = await chatCompletionJson<AiEnhancedPublishPayload>(
        aiConfig,
        [
          {
            role: "system",
            content:
              "You refine video publishing metadata strictly from the provided project context, overlays, chapters, and transcript. Match the project's exact language and tone without adding fabricated facts or generic hype clichés. Return ONLY JSON: {\"title_hooks\": [{\"angle\":\"direct\",\"title\":\"...\"},{\"angle\":\"curiosity\",\"title\":\"...\"},{\"angle\":\"value\",\"title\":\"...\"}], \"description\": \"...\", \"tags\": [\"...\"]}.",
          },
          {
            role: "user",
            content: `Refine title hooks, concise description, and relevant tags for this finished cut:\n${promptContext}`,
          },
        ],
        { maxTokens: 700, signal: controller.signal }
      );
      if (!mountedRef.current || controller.signal.aborted) return;

      if (Array.isArray(refined.title_hooks) && refined.title_hooks.length > 0) {
        const angles: Array<PublishTitleHook["angle"]> = ["direct", "curiosity", "value"];
        const nextHooks: PublishTitleHook[] = refined.title_hooks
          .slice(0, 3)
          .map((item, idx) => ({
            angle:
              item.angle === "direct" || item.angle === "curiosity" || item.angle === "value"
                ? item.angle
                : angles[idx] ?? "direct",
            title: sanitizeDisplayString(item.title) || titleHooks[idx]?.title || baseKit.project_name,
          }));
        setTitleHooks(nextHooks);
        if (nextHooks[0]?.title) {
          setHeadline(nextHooks[0].title);
          setActiveHookIdx(0);
        }
      }
      if (typeof refined.description === "string" && refined.description.trim()) {
        setDescription(refined.description.trim());
      }
      if (Array.isArray(refined.tags) && refined.tags.length > 0) {
        const cleanTags = refined.tags
          .map((t) => sanitizeDisplayString(t))
          .filter(Boolean)
          .slice(0, 12);
        if (cleanTags.length > 0) {
          setTagsText(cleanTags.join(", "));
        }
      }
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setAiError(err instanceof Error ? err.message : "Failed to enhance publishing copy.");
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      if (mountedRef.current) {
        setEnhancingAi(false);
      }
    }
  }, [aiConfig, aiConnected, baseKit.aspect_ratio, baseKit.duration_sec, baseKit.project_name, chaptersText, description, enhancingAi, project.assets, project.name, project.story_plan, timeline.audio_clips, timeline.overlays, timeline.video_clips, titleHooks]);

  const headlineId = `${idPrefix}-cover-headline`;
  const subtitleId = `${idPrefix}-cover-subtitle`;
  const badgeId = `${idPrefix}-cover-badge`;
  const chaptersId = `${idPrefix}-chapters`;
  const descId = `${idPrefix}-desc`;
  const tagsId = `${idPrefix}-tags`;

  return (
    <div
      data-testid="publish-kit-panel"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 14,
        color: "var(--text-1)",
        fontSize: 12,
      }}
    >
      {/* 1. Cover Frame Studio */}
      <section
        style={{
          background: "var(--bg-2)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
            <ImageIcon size={14} />
            <span>Cover Frame Studio (1280×720)</span>
          </div>
          <button
            type="button"
            data-testid="publish-download-cover-btn"
            onClick={handleDownloadCoverPng}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "5px 10px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--accent)",
              color: "#ffffff",
              fontSize: 11,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <Download size={12} />
            <span>Download Cover PNG</span>
          </button>
        </div>

        {/* 16:9 Live Poster Canvas */}
        <div
          style={{
            position: "relative",
            width: "100%",
            aspectRatio: "16 / 9",
            borderRadius: 8,
            overflow: "hidden",
            border: "1px solid var(--border)",
            background: "#0b0e14",
          }}
        >
          <canvas
            ref={canvasRef}
            width={1280}
            height={720}
            style={{ width: "100%", height: "100%", display: "block" }}
          />
          {capturingKey && (
            <div
              style={{
                position: "absolute",
                top: 8,
                right: 8,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "4px 8px",
                borderRadius: 6,
                background: "rgba(10, 14, 22, 0.84)",
                color: "#e2e8f0",
                fontSize: 11,
              }}
            >
              <Loader2 size={12} />
              <span>Capturing frame...</span>
            </div>
          )}
        </div>

        {/* Top-3 Candidate Timestamp Picker */}
        {coverCandidates.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6 }}>
            {coverCandidates.map((cand, idx) => {
              const active = idx === selectedIdx;
              return (
                <button
                  key={`${cand.clip_id}-${cand.time_sec}`}
                  type="button"
                  data-testid="publish-cover-candidate"
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedIdx(idx);
                    void captureCandidateFrame(cand.time_sec);
                  }}
                  style={{
                    textAlign: "left",
                    padding: "7px 8px",
                    borderRadius: 7,
                    border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
                    background: active ? "rgba(91, 140, 255, 0.14)" : "var(--bg-3, rgba(255,255,255,0.03))",
                    color: "var(--text-1)",
                    cursor: "pointer",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 4,
                      fontWeight: 600,
                      fontSize: 11,
                    }}
                  >
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {cand.label}
                    </span>
                    <span style={{ fontFamily: "monospace", opacity: 0.85, flexShrink: 0 }}>
                      {formatChapterTimestamp(cand.time_sec)}
                    </span>
                  </div>
                  <div
                    style={{
                      marginTop: 2,
                      fontSize: 10,
                      color: "var(--text-2, #94a3b8)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={cand.reason}
                  >
                    Score {Math.round(cand.score)} · {cand.reason}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Cover Typography & Theme Controls */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor={headlineId} style={{ fontSize: 11, color: "var(--text-2, #94a3b8)" }}>
              Headline
            </label>
            <input
              id={headlineId}
              type="text"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              placeholder="Cover headline"
              style={{
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-1, rgba(0,0,0,0.22))",
                color: "var(--text-1)",
                fontSize: 12,
              }}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label htmlFor={subtitleId} style={{ fontSize: 11, color: "var(--text-2, #94a3b8)" }}>
              Subtitle
            </label>
            <input
              id={subtitleId}
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="Optional subtitle"
              style={{
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-1, rgba(0,0,0,0.22))",
                color: "var(--text-1)",
                fontSize: 12,
              }}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, gridColumn: "1 / -1" }}>
            <label htmlFor={badgeId} style={{ fontSize: 11, color: "var(--text-2, #94a3b8)" }}>
              Corner Badge (optional)
            </label>
            <input
              id={badgeId}
              type="text"
              value={badgeText}
              onChange={(e) => setBadgeText(e.target.value)}
              placeholder="Leave blank for clean cover (e.g. EP 04)"
              data-testid="publish-cover-badge-input"
              style={{
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-1, rgba(0,0,0,0.22))",
                color: "var(--text-1)",
                fontSize: 12,
              }}
            />
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, color: "var(--text-2, #94a3b8)", marginRight: 4 }}>
            Theme
          </span>
          {COVER_THEMES.map((t) => {
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                data-testid={`publish-theme-${t.id}`}
                onClick={() => setTheme(t.id)}
                style={{
                  padding: "4px 9px",
                  borderRadius: 6,
                  border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
                  background: active ? "rgba(91, 140, 255, 0.16)" : "transparent",
                  color: "var(--text-1)",
                  fontSize: 11,
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Title Hooks, Description & Tags */}
      <section
        style={{
          background: "var(--bg-2)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
            <Type size={14} />
            <span>Title Hooks &amp; Copy</span>
          </div>
          {aiConnected && aiConfig && (
            <button
              type="button"
              data-testid="publish-enhance-ai-btn"
              disabled={enhancingAi}
              onClick={() => void handleEnhanceWithAi()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "4px 9px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "rgba(91, 140, 255, 0.14)",
                color: "var(--text-1)",
                fontSize: 11,
                fontWeight: 600,
                cursor: enhancingAi ? "wait" : "pointer",
              }}
            >
              {enhancingAi ? <Loader2 size={12} /> : <Sparkles size={12} />}
              <span>{enhancingAi ? "Enhancing..." : "Enhance with AI"}</span>
            </button>
          )}
        </div>

        {aiError && (
          <div style={{ fontSize: 11, color: "#f87171" }}>{aiError}</div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {titleHooks.map((hook, idx) => {
            const active = idx === activeHookIdx;
            return (
              <button
                key={`${hook.angle}-${idx}`}
                type="button"
                data-testid={`publish-title-hook-${hook.angle}`}
                aria-pressed={active}
                onClick={() => {
                  setActiveHookIdx(idx);
                  setHeadline(hook.title);
                  void copyText(hook.title, "hook");
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "6px 9px",
                  borderRadius: 6,
                  border: active ? "1px solid var(--accent)" : "1px solid var(--border)",
                  background: active ? "rgba(91, 140, 255, 0.12)" : "var(--bg-1, rgba(0,0,0,0.18))",
                  color: "var(--text-1)",
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    fontSize: 12,
                  }}
                >
                  {hook.title}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    textTransform: "uppercase",
                    letterSpacing: "0.04em",
                    color: "var(--text-2, #94a3b8)",
                    flexShrink: 0,
                  }}
                >
                  {hook.angle}
                </span>
              </button>
            );
          })}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label htmlFor={descId} style={{ fontSize: 11, color: "var(--text-2, #94a3b8)" }}>
            Description
          </label>
          <textarea
            id={descId}
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            style={{
              padding: "7px 8px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-1, rgba(0,0,0,0.22))",
              color: "var(--text-1)",
              fontSize: 12,
              resize: "vertical",
              lineHeight: 1.45,
            }}
          />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label
            htmlFor={tagsId}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontSize: 11,
              color: "var(--text-2, #94a3b8)",
            }}
          >
            <Tag size={11} />
            <span>Tags (comma-separated)</span>
          </label>
          <input
            id={tagsId}
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            style={{
              padding: "6px 8px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-1, rgba(0,0,0,0.22))",
              color: "var(--text-1)",
              fontSize: 12,
            }}
          />
        </div>
      </section>

      {/* 3. Chapters (00:00) */}
      <section
        style={{
          background: "var(--bg-2)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <label
            htmlFor={chaptersId}
            style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}
          >
            <Film size={14} />
            <span>Chapters (00:00)</span>
          </label>
          <button
            type="button"
            data-testid="publish-copy-chapters-btn"
            onClick={() => void copyText(chaptersText, "chapters")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: "4px 8px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "transparent",
              color: "var(--text-1)",
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            {copiedWhich === "chapters" ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedWhich === "chapters" ? "Copied" : "Copy Chapters"}</span>
          </button>
        </div>
        <textarea
          id={chaptersId}
          data-testid="publish-chapters-list"
          rows={Math.max(3, Math.min(8, initialChapters.length + 1))}
          value={chaptersText}
          onChange={(e) => setChaptersText(e.target.value)}
          style={{
            padding: "7px 8px",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "var(--bg-1, rgba(0,0,0,0.22))",
            color: "var(--text-1)",
            fontFamily: "monospace",
            fontSize: 11.5,
            lineHeight: 1.5,
            resize: "vertical",
          }}
        />
      </section>

      {/* 4. Export Markdown Actions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <button
          type="button"
          data-testid="publish-copy-md-btn"
          onClick={() => void copyText(formatPublishKitMarkdown(currentKit), "markdown")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 12px",
            borderRadius: 7,
            border: "1px solid var(--border)",
            background: "var(--bg-2)",
            color: "var(--text-1)",
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {copiedWhich === "markdown" ? <Check size={13} /> : <Copy size={13} />}
          <span>{copiedWhich === "markdown" ? "Copied Markdown" : "Copy All Markdown"}</span>
        </button>
        <button
          type="button"
          data-testid="publish-download-md-btn"
          onClick={handleDownloadMarkdown}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 12px",
            borderRadius: 7,
            border: "1px solid var(--border)",
            background: "var(--accent)",
            color: "#ffffff",
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <FileText size={13} />
          <span>Download publish_kit.md</span>
        </button>
      </div>
    </div>
  );
});
