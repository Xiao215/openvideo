import { defaultMusicSourceIn } from "./resourceScout";
import { validateCustomCanvasSandbox } from "./canvasSandbox";
import {
  auditAudioMix,
  auditCustomCanvasCode,
  hasDetectedSpeech,
  isSourcedBrollAsset,
} from "./critic";
import {
  buildSpeedRampSpec,
  evaluateKeyframeTrack,
} from "./keyframes";
import {
  compileMotionTemplateToCode,
  isMotionTemplateId,
  MOTION_TEMPLATES,
} from "./motionTemplates";
import {
  assetById,
  computeTimelineDiff,
  createTimelineBranch,
  detachAudioFromClip,
  duplicateClipInTimeline,
  repackV1Timeline,
  snapTimelineToBeats,
  splitClipAtTime,
  tightenSpeechTimeline,
  timelineDuration,
} from "./diffUtils";
import {
  autoColorMatchTimeline,
  autoMatchBRollCutaways,
  buildTimelineTranscript,
  deleteTranscriptRange,
  detectMusicDrops,
  findHighlightMoments,
  forkHighlightBranch,
  generateSourceCreditOverlays,
  generateWordCaptions,
  polishPacingWithDropsAndJLCuts,
  removeFillerWordsFromTimeline,
  smartAutoReframeTimeline,
  syncTimelineAndSubtitlesToVoiceover,
} from "./studioFeatures";
import { assembleBestTakesPlan } from "./bestTake";
import {
  applyLocalizedBranch,
  extractLocalizableContent,
  type LocalizedVoiceoverReplacement,
  type OverlayTranslationPatch,
} from "./localize";
import {
  buildPrivacyBlurOverlay,
  parseVlmPrivacyDetections,
} from "./privacyRedaction";
import {
  buildStyleBlueprintFromFingerprint,
  formatStyleBlueprintForDirector,
  normalizeStyleBlueprint,
  summarizeFingerprintToMarkdown,
} from "./styleBlueprint";
import type {
  AudioClip,
  CaptionStyle,
  ClarifyQuestion,
  ClipKeyframes,
  ColorLook,
  KeyframePoint,
  LintReport,
  MediaAsset,
  MotionTemplateId,
  OverlayClip,
  OverlayKind,
  ReferenceVideoFingerprint,
  RenderedFrameSample,
  SpeedRampPreset,
  SpeedRampSpec,
  StyleBlueprint,
  StyleBlueprintEditorialNotes,
  Timeline,
  TimelineMarker,
  VideoClip,
} from "./types";
import { parseSubtitleCues, searchProjectMedia } from "./agent";
import {
  autoFixTimelineLocal,
  buildClipFromInput,
  buildCompactTimelineOverview,
  clamp,
  coerceBool,
  coerceFiniteNum,
  isTrackLocked,
  nextUniqueId,
  normalizeCrudOp,
  round2,
  runLocalFallbackLinter,
  sanitizeBlurStrength,
  sanitizeKeyframeList,
  sanitizeLutPreset,
  sanitizeOverlayAnimation,
  sanitizeOverlayKind,
  sanitizePrivacyStyle,
  sanitizePrivacyTrackList,
} from "./agentTools/helpers";
import { mcpSafeToolName } from "./agentTools/schemas";
import type {
  DirectorToolContext,
  ScoutMediaTaskInput,
  ToolExecutionResult,
} from "./agentTools/types";

export type {
  DirectorHostHooks,
  DirectorToolContext,
  DirectorToolLogEntry,
  ScoutMediaTaskInput,
  ToolExecutionResult,
} from "./agentTools/types";
export { buildCompactTimelineOverview } from "./agentTools/helpers";
export { buildDirectorToolDefinitions } from "./agentTools/schemas";

/**
 * Execute a single Director tool call against the mutable `DirectorToolContext`.
 * Every tool returns structured JSON feedback so the LLM can verify its work or self-correct.
 */
export async function executeDirectorTool(
  ctx: DirectorToolContext,
  toolName: string,
  rawArgs: Record<string, unknown>
): Promise<ToolExecutionResult> {
  const startedAt = Date.now();
  const finish = (res: ToolExecutionResult): ToolExecutionResult => {
    ctx.toolLog.push({
      name: toolName,
      label: res.label,
      ok: res.ok,
      summary: res.summary,
      durationMs: Math.max(1, Date.now() - startedAt),
      ...(res.readOnly ? { readOnly: true } : {}),
    });
    return res;
  };

  try {
    // Dynamic MCP tool dispatch
    if (toolName.startsWith("mcp__") && ctx.hosts?.callMcpTool) {
      const connectors = (ctx.hosts.mcpConnectors ?? []).filter(
        (c) => c.enabled && c.status === "connected"
      );
      for (const conn of connectors) {
        for (const t of conn.tools) {
          if (mcpSafeToolName(conn.id, t.name) === toolName) {
            const payload =
              rawArgs.args && typeof rawArgs.args === "object"
                ? (rawArgs.args as Record<string, unknown>)
                : rawArgs;
            const out = await ctx.hosts.callMcpTool(conn, t.name, payload);
            return finish({
              ok: true,
              label: `MCP · ${conn.name}: ${t.name}`,
              summary: `Called ${t.name} on ${conn.name}`,
              data: { ok: true, result: out },
            });
          }
        }
      }
      return finish({
        ok: false,
        label: `MCP tool not found`,
        summary: `Unknown MCP tool ${toolName}`,
        data: { ok: false, error: `MCP tool '${toolName}' is not connected.` },
      });
    }

    switch (toolName) {
      case "get_timeline_overview": {
        const overview = buildCompactTimelineOverview(ctx.timeline, ctx.project.assets);
        return finish({
          ok: true,
          label: "Inspected timeline state",
          summary: `${ctx.timeline.video_clips.length} clips · ${ctx.timeline.overlays.length} overlays · ${overview.total_duration_sec}s`,
          data: { ok: true, timeline: overview },
        });
      }

      case "search_project_media": {
        const res = searchProjectMedia(ctx.project.assets, {
          query: typeof rawArgs.query === "string" ? rawArgs.query : undefined,
          kind:
            rawArgs.kind === "video" ||
            rawArgs.kind === "photo" ||
            rawArgs.kind === "audio" ||
            rawArgs.kind === "data" ||
            rawArgs.kind === "any"
              ? rawArgs.kind
              : undefined,
          usability:
            rawArgs.usability === "hero" ||
            rawArgs.usability === "usable" ||
            rawArgs.usability === "marginal" ||
            rawArgs.usability === "reject"
              ? rawArgs.usability
              : undefined,
          editorial_role:
            typeof rawArgs.editorial_role === "string" ? rawArgs.editorial_role : undefined,
          shot_scale: typeof rawArgs.shot_scale === "string" ? rawArgs.shot_scale : undefined,
          audio_class:
            rawArgs.audio_class === "speech" ||
            rawArgs.audio_class === "music" ||
            rawArgs.audio_class === "ambient" ||
            rawArgs.audio_class === "silent"
              ? rawArgs.audio_class
              : undefined,
          min_stability: coerceFiniteNum(rawArgs.min_stability),
          limit: coerceFiniteNum(rawArgs.limit),
        });
        return finish({
          ok: true,
          label: `Searched Media Bin (${res.matches.length}/${res.total_matches})`,
          summary:
            res.matches.length > 0
              ? res.matches.slice(0, 6).map((m) => String(m.id)).join(", ")
              : "No matching assets",
          data: {
            ok: true,
            total_matches: res.total_matches,
            matches: res.matches,
          },
        });
      }

      case "inspect_asset_details": {
        const ids = Array.isArray(rawArgs.asset_ids) ? rawArgs.asset_ids.map(String).slice(0, 6) : [];
        const details = ids.map((id) => {
          const a = assetById(ctx.project.assets, id);
          if (!a) return { id, error: "Asset not found" };
          return {
            id: a.id,
            filename: a.filename,
            kind: a.kind,
            resolution: `${a.width}x${a.height}`,
            duration_sec: round2(a.duration_sec),
            fps: round2(a.fps),
            has_audio: a.has_audio,
            captured_at: a.captured_at ?? null,
            orientation: a.signals.orientation,
            quality_score: Math.round(a.signals.quality_score),
            scene_group: a.signals.scene_group,
            culled: a.signals.culled,
            cull_reason: a.signals.cull_reason ?? null,
            visual_indexed: Boolean(a.signals.visual_indexed),
            usability: a.signals.usability ?? null,
            usability_reason: a.signals.usability_reason ?? null,
            editorial_role: a.signals.editorial_role ?? null,
            shot_scale: a.signals.shot_scale ?? null,
            camera_motion: a.signals.camera_motion ?? null,
            camera_stability: a.signals.camera_stability ?? null,
            hook_score: a.signals.hook_score ?? null,
            audio_class: a.signals.audio_class ?? null,
            bgm_has_vocals: a.signals.bgm_has_vocals ?? null,
            audio_mood: a.signals.audio_mood ?? null,
            take_group: a.signals.take_group ?? null,
            recommended_subclips: a.signals.recommended_subclips ?? [],
            photometry: {
              brightness: round2(a.signals.brightness),
              contrast: round2(a.signals.contrast),
              saturation: round2(a.signals.saturation),
              sharpness: round2(a.signals.sharpness),
              dominant_hex: a.signals.dominant_hex,
              lighting: a.signals.lighting,
            },
            focal_point: a.signals.focal_point,
            safe_zone: a.signals.safe_zone,
            caption: a.signals.visual_caption,
            tags: a.signals.tags,
            keyframes: (a.keyframes ?? []).map((k) => ({
              time: round2(k.time),
              caption: k.caption,
              sharpness: k.sharpness ?? undefined,
              brightness: k.brightness ?? undefined,
              motion_delta: k.motion_delta ?? undefined,
            })),
            bpm: a.signals.bpm,
            beats: a.signals.beats.slice(0, 240),
            music_drops_sec: a.kind === "audio" ? detectMusicDrops(a) : [],
            energy_curve:
              a.kind === "audio" && a.signals.energy_curve.length > 0
                ? a.signals.energy_curve.slice(0, 120).map((v) => round2(v))
                : undefined,
            speech_segments: a.signals.speech_segments.slice(0, 80),
            transcript: a.signals.transcript,
            transcript_words_count: a.signals.transcript_words?.length ?? 0,
            filler_words: (a.signals.transcript_words ?? [])
              .filter((w) => w.filler)
              .slice(0, 40),
            data_preview: a.data_preview ? a.data_preview.slice(0, 4000) : undefined,
          };
        });
        return finish({
          ok: true,
          label: `Inspected ${details.length} asset${details.length === 1 ? "" : "s"}`,
          summary: ids.join(", "),
          data: { ok: true, assets: details },
        });
      }

      case "inspect_item_details": {
        const ids = Array.isArray(rawArgs.ids) ? rawArgs.ids.map(String).slice(0, 8) : [];
        const found: Record<string, unknown>[] = [];
        for (const id of ids) {
          const vc = ctx.timeline.video_clips.find((c) => c.id === id);
          if (vc) {
            found.push({ item_type: "video_clip", ...vc });
            continue;
          }
          const ov = ctx.timeline.overlays.find((o) => o.id === id);
          if (ov) {
            found.push({ item_type: "overlay", ...ov });
            continue;
          }
          const au = ctx.timeline.audio_clips.find((a) => a.id === id);
          if (au) {
            found.push({ item_type: "audio_clip", ...au });
            continue;
          }
          found.push({ id, error: "Not found on active timeline" });
        }
        return finish({
          ok: true,
          label: `Inspected ${ids.join(", ")}`,
          summary: `Loaded full details for ${ids.length} item(s)`,
          data: { ok: true, items: found },
        });
      }

      case "run_timeline_linter": {
        const autofix = Boolean(rawArgs.autofix);
        let report: LintReport;
        if (ctx.hosts?.runLinter) {
          const out = await ctx.hosts.runLinter(ctx.timeline, autofix);
          ctx.timeline = out.timeline;
          report = out.report;
          // Merge static canvas, audio-mix, and source-EOF audit issues AND recompute score/passed accurately
          const canvasIssues = auditCustomCanvasCode(ctx.timeline);
          const audioIssues = auditAudioMix(ctx.timeline, ctx.project.assets);
          const eofIssues: LintReport["issues"] = [];
          for (const vc of ctx.timeline.video_clips) {
            if (vc.is_adjustment_layer || vc.freeze_frame) continue;
            const a = assetById(ctx.project.assets, vc.asset_id);
            if (!a || a.kind !== "video" || a.duration_sec <= 0.5) continue;
            const endNeeded = vc.source_in + vc.duration * Math.max(0.25, vc.speed || 1);
            if (endNeeded > a.duration_sec + 0.2) {
              eofIssues.push({
                code: "SOURCE_EOF_OVERRUN",
                severity: "warning",
                message: `Clip '${vc.id}' reads to ${endNeeded.toFixed(1)}s of '${a.filename}' (only ${a.duration_sec.toFixed(1)}s long) — will freeze on the last frame.`,
                time: vc.timeline_start,
                clip_id: vc.id,
                auto_fixable: true,
              });
            }
          }
          const extraIssues: LintReport["issues"] = [
            ...canvasIssues.map((ci) => ({
              code: "CANVAS_AUDIT",
              severity: (ci.severity === "critical" ? "error" : "warning") as "error" | "warning",
              message: `${ci.observation} Fix: ${ci.fix_directive}`,
              time: ci.timestamp_sec,
              auto_fixable: false,
            })),
            ...audioIssues.map((ai) => ({
              code: /duck_under_speech/i.test(ai.observation) ? "UNDUCKED_BGM_UNDER_VO" : "AUDIO_MIX_CLASH",
              severity: (ai.severity === "critical" ? "error" : "warning") as "error" | "warning",
              message: `${ai.observation} Fix: ${ai.fix_directive}`,
              time: ai.timestamp_sec,
              auto_fixable: true,
            })),
            ...eofIssues,
          ];
          if (extraIssues.length > 0) {
            const mergedIssues = [...report.issues, ...extraIssues];
            const errCount = mergedIssues.filter((i) => i.severity === "error").length;
            const warnCount = mergedIssues.filter((i) => i.severity === "warning").length;
            const infoCount = mergedIssues.filter((i) => i.severity === "info").length;
            const recomputedScore = Math.max(0, 100 - errCount * 30 - warnCount * 8 - infoCount * 2);
            report = {
              passed: errCount === 0,
              score: Math.min(report.score, recomputedScore),
              issues: mergedIssues,
            };
          }
        } else {
          if (autofix) {
            ctx.timeline = autoFixTimelineLocal(ctx.timeline, ctx.project.assets);
          }
          report = runLocalFallbackLinter(ctx.timeline, ctx.project.assets);
        }
        return finish({
          ok: true,
          label: `Timeline Linter (${report.score}/100)`,
          summary: `${report.issues.length} issue${report.issues.length === 1 ? "" : "s"} · score ${report.score}/100`,
          data: { ok: true, report },
        });
      }

      case "inspect_preview_frames": {
        if (!ctx.hosts?.captureFrames) {
          return finish({
            ok: false,
            label: "Preview capture unavailable",
            summary: "No live canvas available in this environment",
            data: { ok: false, error: "Preview frame capture is not available in headless mode." },
          });
        }
        const total = Math.max(0.5, timelineDuration(ctx.timeline));
        const rawTs = Array.isArray(rawArgs.timestamps) ? rawArgs.timestamps : [];
        const timestamps = rawTs
          .map((t) => clamp(round2(Number(t) || 0), 0.05, Math.max(0.1, total - 0.05)))
          .slice(0, 6);
        if (timestamps.length === 0) {
          timestamps.push(round2(total * 0.15), round2(total * 0.5), round2(total * 0.85));
        }
        const frames = await ctx.hosts.captureFrames(ctx.timeline, timestamps);
        ctx.pendingVisualFrames.push(...frames);
        return finish({
          ok: true,
          label: `Inspected ${frames.length} preview frame${frames.length === 1 ? "" : "s"}`,
          summary: `Captured at ${timestamps.map((t) => `${t}s`).join(", ")}`,
          data: {
            ok: true,
            captured_timestamps: frames.map((f) => f.timestamp_sec),
            note: "Rendered frames are attached in the next user message for visual inspection.",
          },
          frames,
        });
      }

      case "index_project_media": {
        if (!ctx.hosts?.indexProjectMedia) {
          return finish({
            ok: false,
            label: "Media indexing unavailable",
            summary: "Visual media indexer is not available in this environment",
            data: { ok: false, error: "Visual media indexing is unavailable." },
          });
        }
        const assetIds = Array.isArray(rawArgs.asset_ids)
          ? rawArgs.asset_ids.map(String).filter(Boolean)
          : undefined;
        const includeKeyframes = rawArgs.include_keyframes !== false;
        const idxRes = await ctx.hosts.indexProjectMedia({ assetIds, includeKeyframes });
        ctx.project = idxRes.project;
        const indexedAssets = ctx.project.assets
          .filter(
            (a) =>
              (a.kind === "photo" || a.kind === "video") &&
              (!assetIds || assetIds.includes(a.id))
          )
          .map((a) => ({
            id: a.id,
            filename: a.filename,
            kind: a.kind,
            duration_sec: round2(a.duration_sec),
            captured_at: a.captured_at ?? null,
            usability: a.signals.usability ?? null,
            usability_reason: a.signals.usability_reason ?? null,
            editorial_role: a.signals.editorial_role ?? null,
            shot_scale: a.signals.shot_scale ?? null,
            camera_motion: a.signals.camera_motion ?? null,
            hook_score: a.signals.hook_score ?? null,
            visual_caption: a.signals.visual_caption ?? null,
            tags: a.signals.tags ?? [],
            lighting: a.signals.lighting ?? null,
            safe_zone: a.signals.safe_zone ?? null,
            best_windows: (a.signals.recommended_subclips ?? []).map((sc) => ({
              start: sc.start,
              end: sc.end,
              score: sc.score,
              label: sc.label,
            })),
            keyframes: (a.keyframes ?? [])
              .filter((k) => Boolean(k.caption))
              .map((k) => ({ t: round2(k.time), caption: k.caption })),
          }));
        return finish({
          ok: true,
          label: `Indexed ${idxRes.captionedCount} shot${idxRes.captionedCount === 1 ? "" : "s"} & ${idxRes.keyframedVideosCount} video${idxRes.keyframedVideosCount === 1 ? "" : "s"}`,
          summary: idxRes.summary,
          data: {
            ok: true,
            captioned_count: idxRes.captionedCount,
            keyframed_videos_count: idxRes.keyframedVideosCount,
            summary: idxRes.summary,
            assets: indexedAssets,
          },
        });
      }

      case "inspect_asset_frames": {
        if (!ctx.hosts?.inspectAssetFrames) {
          return finish({
            ok: false,
            label: "Source Monitor unavailable",
            summary: "Raw asset frame inspection is unavailable in this environment",
            data: { ok: false, error: "inspect_asset_frames host hook unavailable." },
          });
        }
        const assetId = String(rawArgs.asset_id || "").trim();
        const asset = assetById(ctx.project.assets, assetId);
        if (!asset) {
          return finish({
            ok: false,
            label: `Asset ${assetId} not found`,
            summary: "Unknown asset_id",
            data: { ok: false, error: `Asset '${assetId}' not found in Media Bin.` },
          });
        }
        const startSec = coerceFiniteNum(rawArgs.start_sec) ?? 0;
        const endSec = coerceFiniteNum(rawArgs.end_sec) ?? 0;
        const count = Math.max(1, Math.min(9, Math.round(coerceFiniteNum(rawArgs.count) ?? 6)));
        const shot = await ctx.hosts.inspectAssetFrames({
          assetId: asset.id,
          startSec: Math.max(0, startSec),
          endSec: Math.max(0, endSec),
          count,
        });
        if (!shot || !shot.dataUrl) {
          return finish({
            ok: false,
            label: `Could not inspect ${asset.id}`,
            summary: "Frame extraction returned no image",
            data: { ok: false, error: `Failed to capture frames for ${asset.id}.` },
          });
        }
        const sample: RenderedFrameSample = {
          timestamp_sec: shot.timestamps[0] ?? startSec,
          label: shot.label,
          data_url: shot.dataUrl,
        };
        ctx.pendingVisualFrames.push(sample);
        return finish({
          ok: true,
          label: `Source Monitor: ${asset.id} (${shot.timestamps.length} frame${shot.timestamps.length === 1 ? "" : "s"})`,
          summary: shot.timestamps.map((t) => `${t.toFixed(1)}s`).join(", "),
          data: {
            ok: true,
            asset_id: asset.id,
            filename: asset.filename,
            duration_sec: round2(asset.duration_sec),
            timestamps: shot.timestamps,
            note: "Contact sheet attached in the next message with burned-in #N timestamp badges.",
          },
          frames: [sample],
        });
      }

      case "read_data_asset": {
        const assetId = String(rawArgs.asset_id || "").trim();
        const asset = assetById(ctx.project.assets, assetId);
        if (!asset) {
          return finish({
            ok: false,
            label: `Data asset ${assetId} not found`,
            summary: "Unknown asset_id",
            data: { ok: false, error: `Asset '${assetId}' not found.` },
          });
        }
        const startLine = Math.max(1, Math.round(coerceFiniteNum(rawArgs.start_line) ?? 1));
        const limit = Math.max(1, Math.min(300, Math.round(coerceFiniteNum(rawArgs.limit) ?? 120)));
        const query = typeof rawArgs.query === "string" && rawArgs.query.trim() ? rawArgs.query.trim() : undefined;
        const wantSubs = coerceBool(rawArgs.parse_subtitles) ?? /\.(srt|vtt)$/i.test(asset.filename);
        if (ctx.hosts?.readDataAsset) {
          const res = await ctx.hosts.readDataAsset({
            assetId: asset.id,
            startLine,
            limit,
            query,
            parseSubtitles: wantSubs,
          });
          return finish({
            ok: res.ok,
            label: `Read ${asset.filename} (L${res.startLine}–${res.endLine}/${res.totalLines})`,
            summary: res.cues?.length ? `${res.cues.length} subtitle cues` : `${res.totalLines} lines`,
            data: res,
          });
        }
        const rawText = asset.data_preview ?? "";
        const allLines = rawText.length > 0 ? rawText.split("\n") : [];
        const filtered = query
          ? allLines.filter((l) => l.toLowerCase().includes(query.toLowerCase()))
          : allLines;
        const slice = filtered.slice(startLine - 1, startLine - 1 + limit);
        const endLine = slice.length > 0 ? startLine + slice.length - 1 : 0;
        const cues = wantSubs ? parseSubtitleCues(rawText) : undefined;
        return finish({
          ok: true,
          label: `Read ${asset.filename}`,
          summary: cues?.length ? `${cues.length} subtitle cues` : `${slice.length} lines`,
          data: {
            ok: true,
            filename: asset.filename,
            totalLines: filtered.length,
            startLine: slice.length > 0 ? startLine : 0,
            endLine,
            content: slice.join("\n"),
            cues,
          },
        });
      }

      case "browse_local_folder": {
        if (!ctx.hosts?.browseLocalFolder) {
          return finish({
            ok: false,
            label: "Local folder browse unavailable",
            summary: "Host hook unavailable",
            data: { ok: false, error: "browse_local_folder is unavailable in this environment." },
          });
        }
        const dirPath = String(rawArgs.dir_path || "").trim();
        if (!dirPath) {
          return finish({
            ok: false,
            label: "Missing folder path",
            summary: "dir_path required",
            data: { ok: false, error: "dir_path is required." },
          });
        }
        const res = await ctx.hosts.browseLocalFolder({ dirPath });
        return finish({
          ok: res.ok,
          label: `Listed ${res.files.length} file${res.files.length === 1 ? "" : "s"} in folder`,
          summary: res.dirPath,
          data: res,
        });
      }

      case "import_local_media": {
        if (!ctx.hosts?.importLocalMedia) {
          return finish({
            ok: false,
            label: "Local media import unavailable",
            summary: "Host hook unavailable",
            data: { ok: false, error: "import_local_media is unavailable in this environment." },
          });
        }
        const paths = Array.isArray(rawArgs.paths)
          ? rawArgs.paths.map((p) => String(p || "").trim()).filter(Boolean).slice(0, 20)
          : [];
        if (paths.length === 0) {
          return finish({
            ok: false,
            label: "No paths provided",
            summary: "paths array empty",
            data: { ok: false, error: "Provide at least one file path in paths." },
          });
        }
        const res = await ctx.hosts.importLocalMedia({ paths });
        if (res.project) ctx.project = res.project;
        return finish({
          ok: res.ok,
          label: `Imported ${res.assets.length} local file${res.assets.length === 1 ? "" : "s"}`,
          summary: res.assets.map((a) => `${a.id}:${a.filename}`).join(", "),
          data: {
            ok: res.ok,
            imported: res.assets.map((a) => ({
              id: a.id,
              filename: a.filename,
              kind: a.kind,
              duration_sec: round2(a.duration_sec),
              quality_score: Math.round(a.signals.quality_score),
              audio_class: a.signals.audio_class ?? null,
            })),
          },
        });
      }

      case "transcribe_assets": {
        if (!ctx.hosts?.transcribeAssets) {
          return finish({
            ok: false,
            label: "Batch transcription unavailable",
            summary: "Transcription host hook unavailable",
            data: { ok: false, error: "transcribe_assets is unavailable in this environment." },
          });
        }
        const assetIds = Array.isArray(rawArgs.asset_ids)
          ? rawArgs.asset_ids.map(String).filter(Boolean)
          : undefined;
        const trRes = await ctx.hosts.transcribeAssets({ assetIds });
        ctx.project = trRes.project;
        const transcripts = ctx.project.assets
          .filter(
            (a) =>
              Boolean(a.signals.transcript) &&
              (!assetIds || assetIds.includes(a.id))
          )
          .map((a) => ({
            id: a.id,
            filename: a.filename,
            duration_sec: round2(a.duration_sec),
            take_group: a.signals.take_group ?? null,
            transcript: a.signals.transcript!.slice(0, 600),
            word_count: a.signals.transcript_words?.length ?? 0,
            filler_count: (a.signals.transcript_words ?? []).filter((w) => w.filler).length,
          }));
        return finish({
          ok: true,
          label: `Transcribed ${trRes.transcribedCount} clip${trRes.transcribedCount === 1 ? "" : "s"}`,
          summary: trRes.summary,
          data: {
            ok: true,
            transcribed_count: trRes.transcribedCount,
            summary: trRes.summary,
            transcripts,
          },
        });
      }

      case "remove_filler_words": {
        const lockedTracks: string[] = [];
        if (isTrackLocked(ctx.timeline, "V", 1)) lockedTracks.push("V1");
        if (ctx.timeline.audio_clips.some((a) => a.track === 1) && isTrackLocked(ctx.timeline, "A", 1)) {
          lockedTracks.push("A1");
        }
        if (lockedTracks.length > 0) {
          return finish({
            ok: false,
            label: `Track ${lockedTracks.join("/")} is locked`,
            summary: `Cannot remove filler words while ${lockedTracks.join("/")} is locked`,
            data: {
              ok: false,
              error: `Track ${lockedTracks.join("/")} is locked; unlock it via edit_audio_and_style before removing filler words.`,
            },
          });
        }
        const res = removeFillerWordsFromTimeline(ctx.timeline, ctx.project.assets);
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Removed ${res.removedCount} filler word${res.removedCount === 1 ? "" : "s"}`,
          summary:
            res.removedCount > 0
              ? `Trimmed ${res.removedCount} fillers (-${res.removedSec}s)`
              : "No filler words detected in current timeline transcripts",
          data: {
            ok: true,
            removed_count: res.removedCount,
            removed_sec: res.removedSec,
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
          },
        });
      }

      case "cut_transcript_or_silences": {
        const mode = rawArgs.mode === "delete_range" ? "delete_range" : "remove_silences";
        const lockedTracks: string[] = [];
        if (isTrackLocked(ctx.timeline, "V", 1)) lockedTracks.push("V1");
        if (
          mode === "delete_range" &&
          ctx.timeline.audio_clips.some((a) => a.track === 1) &&
          isTrackLocked(ctx.timeline, "A", 1)
        ) {
          lockedTracks.push("A1");
        }
        if (lockedTracks.length > 0) {
          return finish({
            ok: false,
            label: `Track ${lockedTracks.join("/")} is locked`,
            summary: `Cannot cut timeline while ${lockedTracks.join("/")} is locked`,
            data: {
              ok: false,
              error: `Track ${lockedTracks.join("/")} is locked; unlock it via edit_audio_and_style before cutting speech or silences.`,
            },
          });
        }
        if (mode === "remove_silences") {
          const res = tightenSpeechTimeline(ctx.timeline, ctx.project.assets);
          ctx.timeline = res.timeline;
          return finish({
            ok: true,
            label: `Tightened speech (-${res.removedSec}s)`,
            summary: `Removed ${res.removedSec}s of silence across ${res.cutsCreated} cuts${res.cutsCreated > 0 || res.removedSec > 0 ? " + Voice EQ on" : ""}`,
            data: {
              ok: true,
              removed_sec: res.removedSec,
              cuts_created: res.cutsCreated,
              total_duration_sec: round2(timelineDuration(ctx.timeline)),
            },
          });
        }
        const startSec = Number(rawArgs.start_sec);
        const endSec = Number(rawArgs.end_sec);
        if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec + 0.06) {
          return finish({
            ok: false,
            label: "Invalid transcript cut range",
            summary: "start_sec must be >= 0 and less than end_sec",
            data: { ok: false, error: "Provide valid 0 <= start_sec < end_sec (at least 0.08s apart)." },
          });
        }
        ctx.timeline = deleteTranscriptRange(ctx.timeline, ctx.project.assets, startSec, endSec);
        return finish({
          ok: true,
          label: `Cut ${startSec.toFixed(1)}s–${endSec.toFixed(1)}s`,
          summary: `Removed ${round2(endSec - startSec)}s and rippled timeline`,
          data: {
            ok: true,
            cut_range: [round2(startSec), round2(endSec)],
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
          },
        });
      }

      case "generate_word_captions": {
        const style: CaptionStyle =
          rawArgs.style === "pop" || rawArgs.style === "cinema" || rawArgs.style === "bilingual"
            ? rawArgs.style
            : "clean";
        const segments = buildTimelineTranscript(ctx.timeline, ctx.project.assets);
        if (segments.length === 0) {
          return finish({
            ok: false,
            label: "No speech transcript found",
            summary: "No transcribed speech on timeline to caption",
            data: {
              ok: false,
              error:
                "No transcript found on A1 voiceover or V1 clips. Either synthesize voiceover first or add manual subtitle overlays.",
            },
          });
        }
        const res = generateWordCaptions(ctx.timeline, ctx.project.assets, style);
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Generated ${res.count} ${style} captions`,
          summary: `Created ${res.count} word-synced fx.wordCaption overlays`,
          data: {
            ok: true,
            style,
            caption_count: res.count,
          },
        });
      }

      case "smart_auto_reframe": {
        const lockedV = Array.from(new Set(ctx.timeline.video_clips.map((c) => c.track)))
          .filter((t) => isTrackLocked(ctx.timeline, "V", t))
          .map((t) => `V${t}`);
        if (lockedV.length > 0) {
          return finish({
            ok: false,
            label: `Track ${lockedV.join(", ")} is locked`,
            summary: `Cannot auto-reframe while ${lockedV.join(", ")} is locked`,
            data: {
              ok: false,
              error: `Track ${lockedV.join(", ")} is locked; unlock it via edit_audio_and_style before reframing.`,
            },
          });
        }
        const ar =
          rawArgs.aspect_ratio === "9:16" || rawArgs.aspect_ratio === "1:1"
            ? rawArgs.aspect_ratio
            : "16:9";
        const dims =
          ar === "9:16"
            ? { w: 1080, h: 1920 }
            : ar === "1:1"
            ? { w: 1080, h: 1080 }
            : { w: 1920, h: 1080 };
        ctx.timeline = smartAutoReframeTimeline(ctx.timeline, ctx.project.assets, dims.w, dims.h);
        return finish({
          ok: true,
          label: `Smart Reframe → ${ar}`,
          summary: `Reframed timeline to ${dims.w}×${dims.h} with subject focal tracking`,
          data: {
            ok: true,
            aspect_ratio: ar,
            width: dims.w,
            height: dims.h,
            clip_count: ctx.timeline.video_clips.length,
          },
        });
      }

      case "auto_color_match": {
        const lockedV = Array.from(new Set(ctx.timeline.video_clips.map((c) => c.track)))
          .filter((t) => isTrackLocked(ctx.timeline, "V", t))
          .map((t) => `V${t}`);
        if (lockedV.length > 0) {
          return finish({
            ok: false,
            label: `Track ${lockedV.join(", ")} is locked`,
            summary: `Cannot color-match while ${lockedV.join(", ")} is locked`,
            data: {
              ok: false,
              error: `Track ${lockedV.join(", ")} is locked; unlock it via edit_audio_and_style before auto color matching.`,
            },
          });
        }
        const refId = typeof rawArgs.reference_clip_id === "string" ? rawArgs.reference_clip_id : undefined;
        const res = autoColorMatchTimeline(ctx.timeline, ctx.project.assets, refId);
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Matched color across ${res.matchedCount} clips`,
          summary: `Normalized exposure, contrast & saturation using photometry`,
          data: {
            ok: true,
            matched_count: res.matchedCount,
            reference_label: res.referenceLabel,
          },
        });
      }

      case "auto_match_broll": {
        if (isTrackLocked(ctx.timeline, "V", 2)) {
          return finish({
            ok: false,
            label: "Track V2 is locked",
            summary: "Cannot place B-roll cutaways on locked track V2",
            data: {
              ok: false,
              error: "Track V2 is locked; unlock it via edit_audio_and_style before auto-matching B-roll.",
            },
          });
        }
        const layout = rawArgs.layout === "pip" ? "pip" : "full";
        const maxCutaways = clamp(Math.round(Number(rawArgs.max_cutaways) || 5), 1, 8);
        const res = autoMatchBRollCutaways(ctx.timeline, ctx.project.assets, {
          layout,
          maxCutaways,
        });
        ctx.timeline = res.timeline;
        return finish({
          ok: true,
          label: `Matched ${res.addedCount} B-roll cutaways`,
          summary:
            res.addedCount > 0
              ? `Placed ${res.addedCount} semantic V2 cutaways (${layout})`
              : "No additional unused visual assets matched spoken beats",
          data: {
            ok: true,
            added_count: res.addedCount,
            matches: res.matches,
          },
        });
      }

      case "find_and_fork_highlights": {
        const count = clamp(Math.round(Number(rawArgs.count) || 3), 1, 4);
        const targetDur = clamp(Number(rawArgs.target_duration_sec) || 15, 6, 60);
        const cands = findHighlightMoments(ctx.timeline, ctx.project.assets, count, targetDur);
        ctx.highlights = cands;
        let forkedBranch: string | undefined;
        if (rawArgs.fork_top_as_short && cands.length > 0) {
          const vertical = rawArgs.vertical_9x16 !== false;
          const forkedProj = forkHighlightBranch(
            ctx.project,
            cands[0]!,
            vertical,
            undefined,
            ctx.timeline
          );
          ctx.project = forkedProj;
          forkedBranch = forkedProj.active_branch;
          ctx.branchForked = forkedBranch;
          ctx.timeline = forkedProj.branches[forkedBranch]
            ? (JSON.parse(JSON.stringify(forkedProj.branches[forkedBranch]!)) as Timeline)
            : ctx.timeline;
        }
        return finish({
          ok: true,
          label: forkedBranch
            ? `Forked highlight → ${forkedBranch}`
            : `Found ${cands.length} highlights`,
          summary: forkedBranch
            ? `Created branch "${forkedBranch}" (${cands[0]!.start_sec}s–${cands[0]!.end_sec}s)`
            : `Ranked top ${cands.length} highlight windows`,
          data: {
            ok: true,
            highlights: cands,
            forked_branch: forkedBranch,
          },
        });
      }

      case "polish_pacing": {
        if (isTrackLocked(ctx.timeline, "V", 1)) {
          return finish({
            ok: false,
            label: "Track V1 is locked",
            summary: "Cannot polish pacing while V1 is locked",
            data: {
              ok: false,
              error: "Track V1 is locked; unlock it via edit_audio_and_style before polishing pacing.",
            },
          });
        }
        const paced = polishPacingWithDropsAndJLCuts(ctx.timeline, ctx.project.assets);
        let nextTl = paced.timeline;
        if (rawArgs.snap_to_beats !== false) {
          nextTl = snapTimelineToBeats(nextTl, ctx.project.assets);
        }
        let creditsAdded = 0;
        if (rawArgs.add_source_credits) {
          const cr = generateSourceCreditOverlays(nextTl, ctx.project.assets);
          nextTl = cr.timeline;
          creditsAdded = cr.addedCount;
        }
        ctx.timeline = nextTl;
        return finish({
          ok: true,
          label: "Polished pacing & beat drops",
          summary: `${paced.dropsAligned} drop alignments · ${paced.jCutsApplied} J-cuts${creditsAdded > 0 ? ` · ${creditsAdded} credits` : ""}`,
          data: {
            ok: true,
            drops_aligned: paced.dropsAligned,
            j_cuts_applied: paced.jCutsApplied,
            credits_added: creditsAdded,
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
          },
        });
      }

      case "synthesize_voiceover": {
        if (isTrackLocked(ctx.timeline, "A", 1)) {
          return finish({
            ok: false,
            label: "Track A1 is locked",
            summary: "Cannot synthesize voiceover onto locked track A1",
            data: {
              ok: false,
              error: "Track A1 is locked; unlock it via edit_audio_and_style before synthesizing voiceover.",
            },
          });
        }
        if (!ctx.hosts?.synthesizeVoiceover) {
          return finish({
            ok: false,
            label: "Voiceover TTS unavailable",
            summary: "Voiceover synthesis host is not connected",
            data: { ok: false, error: "Voiceover synthesis is not available in this environment." },
          });
        }
        const rawSegs = Array.isArray(rawArgs.segments) ? rawArgs.segments : [];
        const segments = rawSegs
          .map((s) => {
            const obj = s as Record<string, unknown>;
            return {
              start_sec: Math.max(0, Number(obj?.start_sec) || 0),
              text: String(obj?.text || "").trim(),
            };
          })
          .filter((s) => s.text.length > 0)
          .slice(0, 80);
        if (segments.length === 0) {
          return finish({
            ok: false,
            label: "Empty voiceover segments",
            summary: "No narration text provided",
            data: { ok: false, error: "Provide at least 1 non-empty segment with start_sec and text." },
          });
        }
        let tts;
        try {
          tts = await ctx.hosts.synthesizeVoiceover({
            voice: typeof rawArgs.voice === "string" ? rawArgs.voice : "auto",
            speed: typeof rawArgs.speed === "number" && Number.isFinite(rawArgs.speed) ? rawArgs.speed : undefined,
            segments,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return finish({
            ok: false,
            label: "Voiceover synthesis failed",
            summary: msg,
            data: { ok: false, error: msg },
          });
        }
        if (!tts) {
          return finish({
            ok: false,
            label: "Voiceover synthesis failed",
            summary: "TTS provider returned no audio",
            data: { ok: false, error: "Voiceover TTS synthesis failed." },
          });
        }
        ctx.project = { ...ctx.project, assets: tts.project.assets };
        const existingNonVo = ctx.timeline.audio_clips
          .filter((a) => a.track !== 1)
          .map((a) => ({ ...a, duck_under_speech: true }));
        const voClip: AudioClip = {
          id: `au_vo_${Date.now().toString(36).slice(-4)}`,
          asset_id: tts.asset.id,
          track: 1,
          timeline_start: 0,
          duration: tts.total_duration_sec,
          source_in: 0,
          volume: 1.0,
          fade_in: 0.05,
          fade_out: 0.15,
          duck_under_speech: false,
        };
        ctx.lockedVo = {
          clip: voClip,
          cues: tts.cues,
          totalSec: tts.total_duration_sec,
        };
        const withVo: Timeline = {
          ...ctx.timeline,
          audio_clips: [voClip, ...existingNonVo],
        };
        ctx.timeline = syncTimelineAndSubtitlesToVoiceover(
          withVo,
          tts.cues,
          tts.total_duration_sec,
          segments.map((s) => s.start_sec),
          ctx.project.assets
        );
        return finish({
          ok: true,
          label: `Synthesized ${segments.length}-cue voiceover`,
          summary: `${round2(tts.total_duration_sec)}s broadcast VO on A1 + synced timeline`,
          data: {
            ok: true,
            asset_id: tts.asset.id,
            total_duration_sec: round2(tts.total_duration_sec),
            measured_cues: tts.cues.map((c) => ({
              start_sec: round2(c.start_sec),
              end_sec: round2(c.end_sec),
              text: c.text.slice(0, 60),
            })),
          },
        });
      }

      case "synthesize_sfx": {
        if (isTrackLocked(ctx.timeline, "A", 3)) {
          return finish({
            ok: false,
            label: "Track A3 is locked",
            summary: "Cannot place synthesized SFX onto locked track A3",
            data: {
              ok: false,
              error: "Track A3 is locked; unlock it via edit_audio_and_style before synthesizing SFX.",
            },
          });
        }
        if (!ctx.hosts?.synthesizeSfx) {
          return finish({
            ok: false,
            label: "Procedural SFX synthesizer unavailable",
            summary: "SFX synthesis host is not connected",
            data: { ok: false, error: "Procedural SFX synthesis is not available in this environment." },
          });
        }
        const rawCues = Array.isArray(rawArgs.cues) ? rawArgs.cues : [];
        const finiteOpt = (v: unknown): number | undefined =>
          typeof v === "number" && Number.isFinite(v) ? v : undefined;
        const cues = rawCues
          .map((c) => {
            const obj = c as Record<string, unknown>;
            const rawT = Number(obj?.time_sec);
            return {
              time_sec: Number.isFinite(rawT) ? Math.max(0, rawT) : 0,
              kind: String(obj?.kind || "pop").trim(),
              pitch: finiteOpt(obj?.pitch),
              gain: finiteOpt(obj?.gain),
              duration_sec: finiteOpt(obj?.duration_sec),
              pan: finiteOpt(obj?.pan),
            };
          })
          .filter((c) => c.kind.length > 0)
          .slice(0, 128);
        if (cues.length === 0) {
          return finish({
            ok: false,
            label: "Empty SFX cues",
            summary: "No SFX cues provided",
            data: { ok: false, error: "Provide at least 1 cue with time_sec and kind." },
          });
        }
        let sfx;
        try {
          sfx = await ctx.hosts.synthesizeSfx({
            name: typeof rawArgs.name === "string" ? rawArgs.name : "motion_sfx",
            duration_sec: finiteOpt(rawArgs.duration_sec),
            room_reverb: finiteOpt(rawArgs.room_reverb),
            cues,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return finish({
            ok: false,
            label: "SFX synthesis failed",
            summary: msg,
            data: { ok: false, error: msg },
          });
        }
        if (!sfx) {
          return finish({
            ok: false,
            label: "SFX synthesis failed",
            summary: "SFX host returned no audio",
            data: { ok: false, error: "Procedural SFX synthesis failed." },
          });
        }
        ctx.project = { ...ctx.project, assets: sfx.project.assets };
        const vol = Math.max(
          0.1,
          Math.min(1.2, typeof rawArgs.volume === "number" && Number.isFinite(rawArgs.volume) ? rawArgs.volume : 0.85)
        );
        const prevSfxIds = new Set(
          ctx.project.assets
            .filter((a) => a.signals?.tags?.includes("motion_sfx"))
            .map((a) => a.id)
        );
        const keptAudio = ctx.timeline.audio_clips.filter(
          (a) => !(a.track === 3 && prevSfxIds.has(a.asset_id))
        );
        const sfxClip: AudioClip = {
          id: `au_sfx_${Date.now().toString(36).slice(-4)}`,
          asset_id: sfx.asset.id,
          track: 3,
          timeline_start: 0,
          duration: sfx.duration_sec,
          source_in: 0,
          volume: vol,
          fade_in: 0,
          fade_out: 0.08,
          duck_under_speech: false,
        };
        ctx.timeline = {
          ...ctx.timeline,
          audio_clips: [...keptAudio, sfxClip],
        };
        return finish({
          ok: true,
          label: `Synthesized ${sfx.cue_count} synced SFX cues (${round2(sfx.duration_sec)}s)`,
          summary: `Placed stereo foley stem on Track A3 (${sfx.cue_count} cues)`,
          data: {
            ok: true,
            asset_id: sfx.asset.id,
            track: 3,
            duration_sec: round2(sfx.duration_sec),
            cue_count: sfx.cue_count,
          },
        });
      }

      case "scout_online_media": {
        if (!ctx.hosts?.scoutMedia) {
          return finish({
            ok: false,
            label: "Online media scouting disabled",
            summary: "Local-only media policy or scouting unavailable",
            data: { ok: false, error: "Online media scouting is disabled (local-only mode)." },
          });
        }
        const rawTasks = Array.isArray(rawArgs.tasks) ? rawArgs.tasks : [];
        const tasks: ScoutMediaTaskInput[] = rawTasks
          .map((t) => {
            const o = t as Record<string, unknown>;
            const kind =
              o.kind === "audio_bgm" || o.kind === "audio_sfx" || o.kind === "photo"
                ? o.kind
                : "video";
            return {
              kind: kind as ScoutMediaTaskInput["kind"],
              query: String(o.query || "").trim(),
              role: String(o.role || "B-roll").trim(),
              orientation:
                o.orientation === "portrait" || o.orientation === "landscape"
                  ? (o.orientation as "landscape" | "portrait")
                  : undefined,
              search_mode:
                o.search_mode === "named_subject" || o.search_mode === "stock_broll"
                  ? (o.search_mode as "stock_broll" | "named_subject")
                  : undefined,
            };
          })
          .filter((t) => t.query.length > 0)
          .slice(0, 8);
        if (tasks.length === 0) {
          return finish({
            ok: false,
            label: "No scout queries",
            summary: "Empty scout task list",
            data: { ok: false, error: "Provide at least one scout task with query and role." },
          });
        }
        const out = await ctx.hosts.scoutMedia(tasks);
        ctx.project = out.project;
        ctx.sourcedResources.push(...out.imported);
        if (out.imported.length === 0 && out.error) {
          return finish({
            ok: false,
            label: "Online media scouting failed",
            summary: out.error.slice(0, 140),
            data: {
              ok: false,
              error: out.error,
              imported: [],
              notes: out.notes,
            },
          });
        }
        return finish({
          ok: true,
          label: `Imported ${out.imported.length} online asset${out.imported.length === 1 ? "" : "s"}`,
          summary: out.imported.map((r) => `${r.assetId} (${r.kind})`).join(", ") || "No matches imported",
          data: {
            ok: true,
            imported: out.imported.map((r) => ({
              asset_id: r.assetId,
              kind: r.kind,
              title: r.title,
              role: r.role,
              duration_sec: r.durationSec,
              source: r.source,
              visual_caption: r.visualCaption,
              lighting: r.lighting,
              has_subtle_bars: r.hasSubtleBars || undefined,
              bpm: r.bpm,
              has_vocals: r.hasVocals,
              audio_mood: r.audioMood,
              suggested_source_in_sec: r.suggestedSourceInSec,
            })),
            notes: out.notes,
          },
        });
      }

      case "edit_video_clips": {
        const ops = Array.isArray(rawArgs.ops) ? (rawArgs.ops as Array<Record<string, unknown>>) : [];
        if (ops.length === 0) {
          return finish({
            ok: false,
            label: "No clip operations",
            summary: "ops array was empty",
            data: { ok: false, error: "Provide at least one clip op in ops[]." },
          });
        }
        const validVisual = new Set(
          ctx.project.assets.filter((a) => a.kind !== "audio" && a.kind !== "data").map((a) => a.id)
        );
        let tl = { ...ctx.timeline, video_clips: [...ctx.timeline.video_clips], audio_clips: [...ctx.timeline.audio_clips] };
        const changedIds: string[] = [];
        const warnings: string[] = [];
        let v1Touched = false;
        let preserveV1Order = false;

        const hasActiveAudioTrack = tl.audio_clips.some((a) => a.volume > 0.05);
        for (const opObj of ops) {
          const op = normalizeCrudOp(opObj.op);
          if (op === "replace_all_v1" && Array.isArray(opObj.clips)) {
            if (isTrackLocked(tl, "V", 1)) {
              warnings.push("Track V1 is locked; unlock it via edit_audio_and_style before replacing V1 clips.");
              continue;
            }
            const other = tl.video_clips.filter((c) => c.track !== 1);
            const ids = new Set(other.map((c) => c.id));
            const nextV1: VideoClip[] = [];
            for (const rawClip of opObj.clips as Array<Record<string, unknown>>) {
              const cid =
                typeof rawClip.id === "string" && rawClip.id.trim() && !ids.has(rawClip.id.trim())
                  ? rawClip.id.trim()
                  : nextUniqueId(ids, "c");
              ids.add(cid);
              const built = buildClipFromInput(
                { ...rawClip, track: 1 },
                cid,
                validVisual,
                undefined,
                ctx.project.assets,
                hasActiveAudioTrack
              );
              if (built) {
                nextV1.push(built);
                changedIds.push(built.id);
              } else {
                warnings.push(`Skipped invalid asset_id '${String(rawClip.asset_id)}'`);
              }
            }
            if (nextV1.length > 0) {
              tl.video_clips = [...nextV1, ...other];
              v1Touched = true;
              preserveV1Order = true;
            }
          } else if (op === "add") {
            const ids = new Set(tl.video_clips.map((c) => c.id));
            const cid =
              typeof opObj.id === "string" && opObj.id.trim() && !ids.has(opObj.id.trim())
                ? opObj.id.trim()
                : nextUniqueId(ids, "c");
            const built = buildClipFromInput(
              opObj,
              cid,
              validVisual,
              undefined,
              ctx.project.assets,
              hasActiveAudioTrack
            );
            if (!built) {
              warnings.push(`Cannot add clip: invalid or missing asset_id '${String(opObj.asset_id)}'.`);
              continue;
            }
            if (isTrackLocked(tl, "V", built.track)) {
              warnings.push(`Track V${built.track} is locked; skipped adding clip '${built.id}'.`);
              continue;
            }
            if (built.track === 1) {
              const v1 = tl.video_clips.filter((c) => c.track === 1).sort((a, b) => a.timeline_start - b.timeline_start);
              const other = tl.video_clips.filter((c) => c.track !== 1);
              const insertIdx = coerceFiniteNum(opObj.insert_index);
              const idx =
                insertIdx !== undefined
                  ? clamp(Math.floor(insertIdx), 0, v1.length)
                  : v1.length;
              v1.splice(idx, 0, built);
              tl.video_clips = [...v1, ...other];
              v1Touched = true;
              preserveV1Order = true;
            } else {
              tl.video_clips.push(built);
            }
            changedIds.push(built.id);
          } else if (op === "update") {
            const id = String(opObj.id || "");
            const idx = tl.video_clips.findIndex((c) => c.id === id);
            if (idx < 0) {
              warnings.push(`Clip '${id}' not found.`);
              continue;
            }
            const cur = tl.video_clips[idx]!;
            if (isTrackLocked(tl, "V", cur.track)) {
              warnings.push(`Track V${cur.track} is locked; skipped updating clip '${cur.id}'.`);
              continue;
            }
            const updated = buildClipFromInput(
              opObj,
              cur.id,
              validVisual,
              cur,
              ctx.project.assets,
              hasActiveAudioTrack
            );
            if (!updated) {
              warnings.push(`Invalid asset_id update for clip '${id}'.`);
              continue;
            }
            if (isTrackLocked(tl, "V", updated.track)) {
              warnings.push(
                `Destination track V${updated.track} is locked; skipped moving clip '${cur.id}'.`
              );
              continue;
            }
            tl.video_clips[idx] = updated;
            const v1LayoutChanged =
              (cur.track === 1 || updated.track === 1) &&
              (cur.track !== updated.track ||
                Math.abs(cur.timeline_start - updated.timeline_start) > 0.01 ||
                Math.abs(cur.duration - updated.duration) > 0.01);
            if (v1LayoutChanged) {
              v1Touched = true;
              preserveV1Order = true;
            }
            changedIds.push(updated.id);
          } else if (op === "remove") {
            const id = String(opObj.id || "");
            const target = tl.video_clips.find((c) => c.id === id);
            if (!target) {
              warnings.push(`Clip '${id}' not found.`);
              continue;
            }
            if (isTrackLocked(tl, "V", target.track)) {
              warnings.push(`Track V${target.track} is locked; skipped removing clip '${target.id}'.`);
              continue;
            }
            tl.video_clips = tl.video_clips.filter((c) => c.id !== id);
            if (target.track === 1) {
              v1Touched = true;
              preserveV1Order = true;
            }
            changedIds.push(id);
          } else if (op === "batch_update") {
            const targetTrack = coerceFiniteNum(opObj.track);
            const explicitIds = Array.isArray(opObj.clip_ids)
              ? new Set(opObj.clip_ids.map(String))
              : null;
            const filterMode = String(opObj.filter || "all").toLowerCase();
            let matchedCount = 0;
            tl.video_clips = tl.video_clips.map((cur) => {
              if (explicitIds && !explicitIds.has(cur.id)) return cur;
              if (targetTrack !== undefined && cur.track !== Math.round(targetTrack)) return cur;
              const asset = assetById(ctx.project.assets, cur.asset_id);
              if (filterMode === "sourced_broll" && !isSourcedBrollAsset(asset)) return cur;
              if (filterMode === "non_speech" && hasDetectedSpeech(asset)) return cur;
              if (isTrackLocked(tl, "V", cur.track)) {
                warnings.push(`Track V${cur.track} is locked; skipped batch_update on '${cur.id}'.`);
                return cur;
              }
              const patch: Record<string, unknown> = { ...opObj };
              delete patch.op;
              delete patch.clip_ids;
              delete patch.filter;
              delete patch.id;
              delete patch.track;
              const updated = buildClipFromInput(
                patch,
                cur.id,
                validVisual,
                cur,
                ctx.project.assets,
                hasActiveAudioTrack
              );
              if (!updated) return cur;
              matchedCount++;
              changedIds.push(updated.id);
              const v1LayoutChanged =
                cur.track === 1 &&
                (Math.abs(cur.timeline_start - updated.timeline_start) > 0.01 ||
                  Math.abs(cur.duration - updated.duration) > 0.01);
              if (v1LayoutChanged) {
                v1Touched = true;
                preserveV1Order = true;
              }
              return updated;
            });
            if (matchedCount === 0) {
              warnings.push(`batch_update matched 0 clips (filter='${filterMode}').`);
            }
          } else if (op === "split") {
            const splitSec = coerceFiniteNum(
              opObj.split_at_sec ?? opObj.split_time ?? opObj.at_sec ?? opObj.time_sec ?? opObj.timeline_start
            );
            const explicitId = typeof opObj.id === "string" && opObj.id.trim() ? opObj.id.trim() : null;
            const explicitClip = explicitId ? tl.video_clips.find((c) => c.id === explicitId) : undefined;
            if (explicitClip && explicitClip.track >= 2) {
              if (isTrackLocked(tl, "V", explicitClip.track)) {
                warnings.push(`Track V${explicitClip.track} is locked; skipped splitting '${explicitClip.id}'.`);
                continue;
              }
              if (
                splitSec !== undefined &&
                splitSec > explicitClip.timeline_start + 0.4 &&
                splitSec < explicitClip.timeline_start + explicitClip.duration - 0.4
              ) {
                const leftDur = round2(splitSec - explicitClip.timeline_start);
                const rightDur = round2(explicitClip.duration - leftDur);
                const spd = explicitClip.speed || 1;
                const ids = new Set(tl.video_clips.map((c) => c.id));
                const rightId = nextUniqueId(ids, `${explicitClip.id}_b`);
                const leftClip = { ...explicitClip, duration: leftDur };
                const rightClip = {
                  ...explicitClip,
                  id: rightId,
                  timeline_start: round2(splitSec),
                  duration: rightDur,
                  source_in: round2(explicitClip.source_in + leftDur * spd),
                  transition_in: "cut" as const,
                  transition_sec: 0,
                };
                tl.video_clips = tl.video_clips.flatMap((c) =>
                  c.id === explicitClip.id ? [leftClip, rightClip] : [c]
                );
                changedIds.push(leftClip.id, rightClip.id);
              } else {
                warnings.push(`Could not split V${explicitClip.track} clip '${explicitClip.id}' at ${splitSec}s.`);
              }
            } else {
              if (isTrackLocked(tl, "V", 1)) {
                warnings.push("Track V1 is locked; skipped splitting V1 clip.");
                continue;
              }
              const splitTl =
                splitSec !== undefined ? splitClipAtTime(tl, splitSec, ctx.project.assets) : null;
              if (splitTl) {
                tl = splitTl;
                v1Touched = true;
                preserveV1Order = true;
                changedIds.push(`split@${round2(splitSec!)}s`);
              } else {
                warnings.push(`Could not split V1 clip at ${splitSec}s (must be >0.45s inside a clip).`);
              }
            }
          } else if (op === "duplicate") {
            const id = String(opObj.id || "");
            const target = tl.video_clips.find((c) => c.id === id);
            if (!target) {
              warnings.push(`Clip '${id}' not found to duplicate.`);
              continue;
            }
            if (isTrackLocked(tl, "V", target.track)) {
              warnings.push(`Track V${target.track} is locked; skipped duplicating '${id}'.`);
              continue;
            }
            const beforeLen = tl.video_clips.length;
            tl = duplicateClipInTimeline(tl, id);
            if (tl.video_clips.length > beforeLen) {
              if (target.track === 1) {
                v1Touched = true;
                preserveV1Order = true;
              }
              changedIds.push(id);
            } else {
              warnings.push(`Clip '${id}' not found to duplicate.`);
            }
          } else if (op === "detach_audio") {
            const id = String(opObj.id || "");
            const target = tl.video_clips.find((c) => c.id === id);
            if (target && isTrackLocked(tl, "V", target.track)) {
              warnings.push(`Track V${target.track} is locked; skipped detaching audio from '${id}'.`);
              continue;
            }
            const det = detachAudioFromClip(tl, id, ctx.project.assets);
            if (det) {
              if (isTrackLocked(tl, "A", det.audioClip.track)) {
                warnings.push(
                  `Destination track A${det.audioClip.track} is locked; skipped detaching audio from '${id}'.`
                );
                continue;
              }
              tl = det.timeline;
              changedIds.push(id, det.audioClip.id);
            } else {
              warnings.push(`Could not detach audio from clip '${id}' (no embedded audio or clip missing).`);
            }
          } else if (op === "reorder" && Array.isArray(opObj.order_ids)) {
            if (isTrackLocked(tl, "V", 1)) {
              warnings.push("Track V1 is locked; skipped reordering V1 clips.");
              continue;
            }
            const order = opObj.order_ids.map(String);
            const v1Map = new Map(tl.video_clips.filter((c) => c.track === 1).map((c) => [c.id, c]));
            const other = tl.video_clips.filter((c) => c.track !== 1);
            const ordered: VideoClip[] = [];
            for (const cid of order) {
              const hit = v1Map.get(cid);
              if (hit) {
                ordered.push(hit);
                v1Map.delete(cid);
              }
            }
            for (const leftover of v1Map.values()) {
              ordered.push(leftover);
            }
            tl.video_clips = [...ordered, ...other];
            v1Touched = true;
            preserveV1Order = true;
            changedIds.push(...ordered.map((c) => c.id));
          } else {
            warnings.push(
              `Unknown clip op '${String(opObj.op)}'. Supported ops: add, update, batch_update, remove, split, reorder, duplicate, detach_audio, replace_all_v1.`
            );
          }
        }

        if (v1Touched && rawArgs.repack_v1 !== false) {
          tl = repackV1Timeline(tl, preserveV1Order);
        }
        ctx.timeline = tl;

        const opSucceeded = changedIds.length > 0 || warnings.length === 0;
        return finish({
          ok: opSucceeded,
          label: `Edited ${changedIds.length} clip${changedIds.length === 1 ? "" : "s"}`,
          summary: `${changedIds.slice(0, 5).join(", ")}${changedIds.length > 5 ? ` +${changedIds.length - 5} more` : ""}`,
          data: {
            ok: opSucceeded,
            changed_ids: changedIds,
            warnings: warnings.length > 0 ? warnings : undefined,
            total_duration_sec: round2(timelineDuration(ctx.timeline)),
            v1_count: ctx.timeline.video_clips.filter((c) => c.track === 1).length,
            v2_count: ctx.timeline.video_clips.filter((c) => c.track !== 1).length,
          },
        });
      }

      case "edit_overlays": {
        const ops = Array.isArray(rawArgs.ops) ? (rawArgs.ops as Array<Record<string, unknown>>) : [];
        if (ops.length === 0) {
          return finish({
            ok: false,
            label: "No overlay operations",
            summary: "ops array was empty",
            data: { ok: false, error: "Provide at least one overlay op in ops[]." },
          });
        }
        const overlays = [...ctx.timeline.overlays];
        const ids = new Set(overlays.map((o) => o.id));
        const changedIds: string[] = [];
        const warnings: string[] = [];

        for (const opObj of ops) {
          const op = normalizeCrudOp(opObj.op);
          if (op === "clear") {
            const count = overlays.length;
            overlays.length = 0;
            ids.clear();
            if (count > 0) changedIds.push(`cleared:${count}`);
          } else if (op === "duplicate") {
            const id = String(opObj.id || "");
            const src = overlays.find((o) => o.id === id);
            if (!src) {
              warnings.push(`Overlay '${id}' not found to duplicate.`);
              continue;
            }
            const dupId = nextUniqueId(ids, "ov");
            ids.add(dupId);
            const start = coerceFiniteNum(opObj.timeline_start) ?? round2(src.timeline_start + Math.min(1.5, src.duration));
            overlays.push({ ...src, id: dupId, timeline_start: Math.max(0, round2(start)) });
            changedIds.push(dupId);
          } else if (op === "remove") {
            const id = String(opObj.id || "");
            const idx = overlays.findIndex((o) => o.id === id);
            if (idx >= 0) {
              overlays.splice(idx, 1);
              ids.delete(id);
              changedIds.push(id);
            } else {
              warnings.push(`Overlay '${id}' not found.`);
            }
          } else if (op === "add" || op === "update") {
            const existingIdx =
              typeof opObj.id === "string" ? overlays.findIndex((o) => o.id === opObj.id) : -1;
            const existing = existingIdx >= 0 ? overlays[existingIdx] : undefined;
            if (op === "update" && !existing) {
              warnings.push(`Overlay '${String(opObj.id)}' not found.`);
              continue;
            }
            const id =
              existing?.id ??
              (typeof opObj.id === "string" && opObj.id.trim() && !ids.has(opObj.id.trim())
                ? opObj.id.trim()
                : nextUniqueId(ids, "ov"));
            ids.add(id);

            let renderCode =
              opObj.render_code !== undefined
                ? typeof opObj.render_code === "string" && opObj.render_code.trim().length > 0
                  ? opObj.render_code.trim()
                  : null
                : existing?.render_code ?? null;
            if (renderCode) {
              const sandboxRes = validateCustomCanvasSandbox(renderCode);
              if (!sandboxRes.ok) {
                warnings.push(
                  `Blocked unsafe render_code for overlay '${id}': ${sandboxRes.reason}. Use pure Canvas2D / fx.* helpers or add_or_update_motion_template.`
                );
                renderCode = null;
                continue;
              }
            }
            const kind: OverlayKind = renderCode
              ? "custom_canvas"
              : opObj.kind !== undefined
              ? sanitizeOverlayKind(opObj.kind)
              : existing?.kind ?? "title";

            const isPrivacy = kind === "privacy_blur";
            const rawBoxW = opObj.box_width === null ? null : coerceFiniteNum(opObj.box_width);
            const rawBoxH = opObj.box_height === null ? null : coerceFiniteNum(opObj.box_height);
            const resolvedDuration = clamp(
              round2(coerceFiniteNum(opObj.duration) ?? existing?.duration ?? 3.0),
              isPrivacy ? 0.1 : kind === "custom_canvas" || kind === "stinger_wipe" ? 0.35 : 0.6,
              180
            );
            const sanitizedPrivacyTrack =
              opObj.motion_track !== undefined
                ? sanitizePrivacyTrackList(opObj.motion_track, resolvedDuration)
                : existing?.motion_track;
            const ov: OverlayClip = {
              id,
              kind,
              timeline_start: Math.max(
                0,
                round2(coerceFiniteNum(opObj.timeline_start) ?? existing?.timeline_start ?? 0)
              ),
              duration: resolvedDuration,
              text:
                opObj.text !== undefined
                  ? String(opObj.text).trim().slice(0, 320)
                  : existing?.text ?? "",
              subtext:
                opObj.subtext !== undefined
                  ? opObj.subtext
                    ? String(opObj.subtext).slice(0, 320)
                    : null
                  : existing?.subtext ?? null,
              x: clamp(
                coerceFiniteNum(opObj.x) ?? existing?.x ?? 0.5,
                isPrivacy ? 0 : 0.08,
                isPrivacy ? 1 : 0.92
              ),
              y: clamp(
                coerceFiniteNum(opObj.y) ?? existing?.y ?? (isPrivacy ? 0.5 : 0.8),
                isPrivacy ? 0 : 0.08,
                isPrivacy ? 1 : 0.92
              ),
              font_size: Math.round(
                clamp(coerceFiniteNum(opObj.font_size) ?? existing?.font_size ?? (isPrivacy ? 16 : 46), 14, 84)
              ),
              color: typeof opObj.color === "string" ? opObj.color : existing?.color ?? "#FFFFFF",
              bg_color:
                typeof opObj.bg_color === "string"
                  ? opObj.bg_color
                  : existing?.bg_color ?? "rgba(10,12,18,0.58)",
              animation:
                opObj.animation !== undefined
                  ? sanitizeOverlayAnimation(opObj.animation)
                  : existing?.animation ?? "slide_up",
              accent_color:
                opObj.accent_color !== undefined
                  ? opObj.accent_color
                    ? String(opObj.accent_color)
                    : null
                  : existing?.accent_color ?? null,
              box_width:
                opObj.box_width !== undefined
                  ? rawBoxW === null
                    ? null
                    : rawBoxW !== undefined
                    ? clamp(rawBoxW, isPrivacy ? 0.02 : 0.08, isPrivacy ? 1 : 0.9)
                    : existing?.box_width ?? (isPrivacy ? 0.18 : null)
                  : existing?.box_width ?? (isPrivacy ? 0.18 : null),
              box_height:
                opObj.box_height !== undefined
                  ? rawBoxH === null
                    ? null
                    : rawBoxH !== undefined
                    ? clamp(rawBoxH, isPrivacy ? 0.02 : 0.08, isPrivacy ? 1 : 0.9)
                    : existing?.box_height ?? (isPrivacy ? 0.12 : null)
                  : existing?.box_height ?? (isPrivacy ? 0.12 : null),
              render_code: renderCode,
              // Preserve MOGRT template linkage on timing/position updates so Inspector Props never break!
              ...(existing?.template_id && opObj.render_code === undefined && kind === "custom_canvas"
                ? {
                    template_id: existing.template_id,
                    template_props: existing.template_props,
                  }
                : {}),
              // Preserve or update privacy_blur fields cleanly
              ...(isPrivacy
                ? {
                    privacy_style:
                      opObj.privacy_style !== undefined
                        ? opObj.privacy_style === null
                          ? null
                          : sanitizePrivacyStyle(opObj.privacy_style)
                        : existing?.privacy_style ?? "pixelate",
                    blur_strength:
                      opObj.blur_strength !== undefined
                        ? opObj.blur_strength === null
                          ? null
                          : sanitizeBlurStrength(opObj.blur_strength, existing?.blur_strength ?? 0.65)
                        : existing?.blur_strength ?? 0.65,
                    ...(sanitizedPrivacyTrack && sanitizedPrivacyTrack.length > 0
                      ? { motion_track: sanitizedPrivacyTrack }
                      : {}),
                  }
                : {}),
            };

            if (existingIdx >= 0) overlays[existingIdx] = ov;
            else overlays.push(ov);
            changedIds.push(ov.id);
          } else if (op === "import_subtitles") {
            let rawCues: Array<{ start: number; end: number; text: string }> = [];
            if (Array.isArray(opObj.cues)) {
              rawCues = (opObj.cues as Array<Record<string, unknown>>)
                .map((c) => ({
                  start: coerceFiniteNum(c.start) ?? 0,
                  end: coerceFiniteNum(c.end) ?? 0,
                  text: String(c.text || "").trim(),
                }))
                .filter((c) => c.text.length > 0 && c.end > c.start);
            } else if (typeof opObj.asset_id === "string") {
              if (ctx.hosts?.readDataAsset) {
                try {
                  const fullRes = await ctx.hosts.readDataAsset({
                    assetId: opObj.asset_id,
                    startLine: 1,
                    limit: 500,
                    parseSubtitles: true,
                  });
                  if (Array.isArray(fullRes.cues) && fullRes.cues.length > 0) {
                    rawCues = fullRes.cues;
                  } else if (typeof fullRes.content === "string" && fullRes.content.trim()) {
                    rawCues = parseSubtitleCues(fullRes.content);
                  }
                } catch {
                  // fall back to data_preview
                }
              }
              if (rawCues.length === 0) {
                rawCues = parseSubtitleCues(assetById(ctx.project.assets, opObj.asset_id)?.data_preview ?? "");
              }
            }
            if (rawCues.length === 0) {
              warnings.push("import_subtitles found 0 valid cues (pass cues[] or an .srt/.vtt asset_id).");
              continue;
            }
            if (coerceBool(opObj.replace_existing) !== false) {
              for (let k = overlays.length - 1; k >= 0; k--) {
                if (overlays[k]!.kind === "subtitle") overlays.splice(k, 1);
              }
            }
            const usedIds = new Set(overlays.map((o) => o.id));
            for (const cue of rawCues.slice(0, 240)) {
              const cid = nextUniqueId(usedIds, "sub");
              usedIds.add(cid);
              overlays.push({
                id: cid,
                kind: "subtitle",
                timeline_start: round2(Math.max(0, cue.start)),
                duration: clamp(round2(cue.end - cue.start), 0.4, 30),
                text: cue.text.slice(0, 240),
                subtext: null,
                x: 0.5,
                y: 0.86,
                font_size: 36,
                color: "#FFFFFF",
                bg_color: "rgba(10,12,18,0.68)",
                animation: "fade",
                accent_color: null,
              });
              changedIds.push(cid);
            }
          } else {
            warnings.push(
              `Unknown overlay op '${String(opObj.op)}'. Supported ops: add, update, remove, duplicate, clear, import_subtitles.`
            );
          }
        }

        overlays.sort((a, b) => a.timeline_start - b.timeline_start);
        ctx.timeline = { ...ctx.timeline, overlays };

        // Immediate Canvas2D static code hygiene feedback so the agent fixes shadow/random bugs on the spot!
        const auditAlerts = auditCustomCanvasCode(ctx.timeline)
          .filter((a) => changedIds.some((id) => a.observation.includes(id)))
          .map((a) => `[${a.severity.toUpperCase()}] ${a.observation} -> ${a.fix_directive}`);

        const ovOk = changedIds.length > 0 || warnings.length === 0;
        return finish({
          ok: ovOk,
          label: `Updated ${changedIds.length} overlay${changedIds.length === 1 ? "" : "s"}`,
          summary: changedIds.slice(0, 5).join(", "),
          data: {
            ok: ovOk,
            changed_ids: changedIds,
            overlay_count: overlays.length,
            warnings: [...warnings, ...auditAlerts].length > 0 ? [...warnings, ...auditAlerts] : undefined,
          },
        });
      }

      case "set_keyframes": {
        if (typeof rawArgs.audio_id === "string" && rawArgs.audio_id.trim()) {
          const aid = rawArgs.audio_id.trim();
          const idx = ctx.timeline.audio_clips.findIndex((a) => a.id === aid);
          if (idx < 0) {
            return finish({
              ok: false,
              label: "Audio clip not found",
              summary: `Audio '${aid}' not found`,
              data: { ok: false, error: `Audio clip '${aid}' not found.` },
            });
          }
          const cur = ctx.timeline.audio_clips[idx]!;
          if (isTrackLocked(ctx.timeline, "A", cur.track)) {
            return finish({
              ok: false,
              label: `Track A${cur.track} is locked`,
              summary: `Cannot edit keyframes on locked track A${cur.track}`,
              data: {
                ok: false,
                error: `Track A${cur.track} is locked; unlock it via edit_audio_and_style before editing keyframes on '${aid}'.`,
              },
            });
          }
          const nextVolKf = rawArgs.clear
            ? undefined
            : sanitizeKeyframeList(rawArgs.volume_keyframes, 0, 1.5);
          const nextAudio = [...ctx.timeline.audio_clips];
          nextAudio[idx] = { ...cur, volume_keyframes: nextVolKf };
          ctx.timeline = { ...ctx.timeline, audio_clips: nextAudio };
          return finish({
            ok: true,
            label: `Keyframed audio ${aid}`,
            summary: rawArgs.clear
              ? `Cleared volume keyframes on ${aid}`
              : `Set ${nextVolKf?.length ?? 0} volume keyframes on ${aid}`,
            data: { ok: true, audio_id: aid, count: nextVolKf?.length ?? 0 },
          });
        }

        const cid = typeof rawArgs.clip_id === "string" ? rawArgs.clip_id.trim() : "";
        const idx = ctx.timeline.video_clips.findIndex((c) => c.id === cid);
        if (idx < 0) {
          return finish({
            ok: false,
            label: "Clip not found for keyframes",
            summary: `Clip '${cid}' not found`,
            data: { ok: false, error: `Video clip '${cid}' not found.` },
          });
        }
        const cur = ctx.timeline.video_clips[idx]!;
        if (isTrackLocked(ctx.timeline, "V", cur.track)) {
          return finish({
            ok: false,
            label: `Track V${cur.track} is locked`,
            summary: `Cannot edit keyframes on locked track V${cur.track}`,
            data: {
              ok: false,
              error: `Track V${cur.track} is locked; unlock it via edit_audio_and_style before editing keyframes on '${cid}'.`,
            },
          });
        }
        let nextKfs: ClipKeyframes | undefined;
        if (rawArgs.clear) {
          nextKfs = undefined;
        } else {
          const merged: ClipKeyframes = { ...(cur.keyframes ?? {}) };
          const minScale = cur.track >= 2 ? 0.15 : 1.0;
          if (rawArgs.scale !== undefined) merged.scale = sanitizeKeyframeList(rawArgs.scale, minScale, 2.5);
          if (rawArgs.x !== undefined) merged.x = sanitizeKeyframeList(rawArgs.x, 0.05, 0.95);
          if (rawArgs.y !== undefined) merged.y = sanitizeKeyframeList(rawArgs.y, 0.05, 0.95);
          if (rawArgs.rotation_deg !== undefined) merged.rotation_deg = sanitizeKeyframeList(rawArgs.rotation_deg, -360, 360);
          if (rawArgs.opacity !== undefined) merged.opacity = sanitizeKeyframeList(rawArgs.opacity, 0, 1);
          if (rawArgs.blur !== undefined) merged.blur = sanitizeKeyframeList(rawArgs.blur, 0, 1);
          nextKfs = merged;
        }
        const nextClips = [...ctx.timeline.video_clips];
        nextClips[idx] = { ...cur, keyframes: nextKfs };
        ctx.timeline = { ...ctx.timeline, video_clips: nextClips };
        const props = nextKfs
          ? Object.entries(nextKfs)
              .filter(([, v]) => Array.isArray(v) && v.length > 0)
              .map(([k, v]) => `${k}(${(v as KeyframePoint[]).length})`)
          : [];
        return finish({
          ok: true,
          label: `Keyframed ${cid}`,
          summary: rawArgs.clear ? `Cleared keyframes on ${cid}` : props.join(", ") || "Updated keyframes",
          data: { ok: true, clip_id: cid, tracks: props },
        });
      }

      case "add_or_update_motion_template": {
        const batchItems: Array<Record<string, unknown>> =
          Array.isArray(rawArgs.ops) && rawArgs.ops.length > 0
            ? (rawArgs.ops as Array<Record<string, unknown>>)
            : [rawArgs];
        const overlays = [...ctx.timeline.overlays];
        const applied: Array<{
          id: string;
          template_id: string;
          label: string;
          timeline_start: number;
          duration: number;
        }> = [];
        const tplWarnings: string[] = [];

        for (const item of batchItems) {
          const tid = item.template_id;
          if (!isMotionTemplateId(tid)) {
            tplWarnings.push(`Unknown template_id '${String(tid)}'.`);
            continue;
          }
          const def = MOTION_TEMPLATES[tid];
          const existingIdx =
            typeof item.id === "string"
              ? overlays.findIndex((o) => o.id === item.id)
              : -1;
          const existing = existingIdx >= 0 ? overlays[existingIdx] : undefined;
          const ids = new Set(overlays.map((o) => o.id));
          const id =
            existing?.id ??
            (typeof item.id === "string" && item.id.trim() && !ids.has(item.id.trim())
              ? item.id.trim()
              : nextUniqueId(ids, "tpl"));

          const incomingProps =
            item.props && typeof item.props === "object"
              ? (item.props as Record<string, unknown>)
              : {};
          // Preserve only caller-supplied & prior custom props so compileMotionTemplateToCode's
          // `hasCustom` / `"eyebrow" in raw` / auto-`cols` guards prevent default-copy leaks!
          const mergedProps: Record<string, unknown> = {
            ...(existing?.template_id === tid ? existing.template_props ?? {} : {}),
            ...incomingProps,
          };
          const compiledCode = compileMotionTemplateToCode(tid as MotionTemplateId, mergedProps);
          const labelText =
            typeof item.text === "string" && item.text.trim()
              ? item.text.trim().slice(0, 80)
              : String(
                  mergedProps.title ??
                    mergedProps.headline ??
                    mergedProps.label ??
                    existing?.text ??
                    def.label
                ).slice(0, 80);

          const nextOv: OverlayClip = {
            id,
            kind: "custom_canvas",
            timeline_start: Math.max(
              0,
              round2(coerceFiniteNum(item.timeline_start) ?? existing?.timeline_start ?? 0)
            ),
            duration: clamp(
              round2(coerceFiniteNum(item.duration) ?? existing?.duration ?? def.defaultDuration),
              0.4,
              60
            ),
            text: labelText,
            subtext: existing?.subtext ?? null,
            x: existing?.x ?? 0.5,
            y: existing?.y ?? 0.5,
            font_size: existing?.font_size ?? 46,
            color: existing?.color ?? "#FFFFFF",
            bg_color: existing?.bg_color ?? "rgba(10,12,18,0.58)",
            animation: existing?.animation ?? "fade",
            accent_color:
              typeof item.accent_color === "string"
                ? item.accent_color
                : typeof mergedProps.accentColor === "string"
                ? mergedProps.accentColor
                : typeof mergedProps.strokeColor === "string"
                ? mergedProps.strokeColor
                : existing?.accent_color ??
                  (typeof def.defaultProps.accentColor === "string"
                    ? def.defaultProps.accentColor
                    : "#6ea8fe"),
            box_width: existing?.box_width ?? null,
            box_height: existing?.box_height ?? null,
            render_code: compiledCode,
            template_id: tid,
            template_props: mergedProps,
          };

          if (existingIdx >= 0) overlays[existingIdx] = nextOv;
          else overlays.push(nextOv);
          applied.push({
            id,
            template_id: tid,
            label: labelText,
            timeline_start: nextOv.timeline_start,
            duration: nextOv.duration,
          });
        }

        if (applied.length === 0) {
          return finish({
            ok: false,
            label: "Unknown motion template",
            summary: tplWarnings[0] ?? "Invalid template_id",
            data: { ok: false, error: tplWarnings.join(" ") || "No valid motion templates." },
          });
        }

        overlays.sort((a, b) => a.timeline_start - b.timeline_start);
        ctx.timeline = { ...ctx.timeline, overlays };

        const first = applied[0]!;
        return finish({
          ok: true,
          label:
            applied.length === 1
              ? `Motion template: ${first.label}`
              : `Applied ${applied.length} motion templates`,
          summary:
            applied.length === 1
              ? `${first.id} (${first.timeline_start}s–${round2(first.timeline_start + first.duration)}s)`
              : applied.map((a) => `${a.id}:${a.template_id}`).join(", "),
          data: {
            ok: true,
            id: first.id,
            template_id: first.template_id,
            timeline_start: first.timeline_start,
            duration: first.duration,
            applied,
            warnings: tplWarnings.length > 0 ? tplWarnings : undefined,
          },
        });
      }

      case "apply_speed_ramp": {
        const cid = typeof rawArgs.clip_id === "string" ? rawArgs.clip_id.trim() : "";
        const idx = ctx.timeline.video_clips.findIndex((c) => c.id === cid);
        if (idx < 0) {
          return finish({
            ok: false,
            label: "Clip not found for speed ramp",
            summary: `Clip '${cid}' not found`,
            data: { ok: false, error: `Video clip '${cid}' not found.` },
          });
        }
        const cur = ctx.timeline.video_clips[idx]!;
        if (isTrackLocked(ctx.timeline, "V", cur.track)) {
          return finish({
            ok: false,
            label: `Track V${cur.track} is locked`,
            summary: `Cannot apply speed ramp on locked track V${cur.track}`,
            data: {
              ok: false,
              error: `Track V${cur.track} is locked; unlock it via edit_audio_and_style before applying a speed ramp to '${cid}'.`,
            },
          });
        }
        const presetRaw = String(rawArgs.preset || (Array.isArray(rawArgs.points) ? "custom" : "beat_drop"));
        let nextRamp: SpeedRampSpec | null = null;
        if (presetRaw === "none") {
          nextRamp = null;
        } else if (Array.isArray(rawArgs.points) && rawArgs.points.length >= 2) {
          const pts = sanitizeKeyframeList(rawArgs.points, 0.25, 4.0) ?? [];
          nextRamp = pts.length >= 2 ? { preset: "custom", points: pts } : null;
        } else {
          const p =
            presetRaw === "hero_slowmo" ||
            presetRaw === "beat_drop" ||
            presetRaw === "fast_in" ||
            presetRaw === "fast_out"
              ? (presetRaw as SpeedRampPreset)
              : "beat_drop";
          nextRamp = buildSpeedRampSpec(p, cur.duration);
        }

        const nextClips = [...ctx.timeline.video_clips];
        const nextSmoothSlowmo =
          rawArgs.smooth_slowmo !== undefined
            ? Boolean(rawArgs.smooth_slowmo)
            : cur.smooth_slowmo ?? (nextRamp?.preset === "hero_slowmo");
        nextClips[idx] = {
          ...cur,
          speed_ramp: nextRamp,
          speed: nextRamp ? 1 : cur.speed,
          smooth_slowmo: nextSmoothSlowmo,
        };
        ctx.timeline = { ...ctx.timeline, video_clips: nextClips };
        const sampleMid = nextRamp
          ? round2(evaluateKeyframeTrack(nextRamp.points, cur.duration * 0.5, 1))
          : 1;
        return finish({
          ok: true,
          label: nextRamp ? `Applied ${nextRamp.preset} speed ramp` : `Cleared speed ramp on ${cid}`,
          summary: nextRamp
            ? `${cid} (${nextRamp.points.length} ramp points · mid ${sampleMid}×)`
            : `Reset ${cid} to flat speed`,
          data: {
            ok: true,
            clip_id: cid,
            preset: nextRamp?.preset ?? "none",
            point_count: nextRamp?.points.length ?? 0,
          },
        });
      }

      case "add_adjustment_layer": {
        const targetTrack =
          rawArgs.track !== undefined
            ? clamp(Math.round(coerceFiniteNum(rawArgs.track) ?? 3), 2, 8)
            : 3;
        if (isTrackLocked(ctx.timeline, "V", targetTrack)) {
          return finish({
            ok: false,
            label: `Track V${targetTrack} is locked`,
            summary: `Cannot add adjustment layer on locked track V${targetTrack}`,
            data: {
              ok: false,
              error: `Track V${targetTrack} is locked; unlock it via edit_audio_and_style or choose another upper track.`,
            },
          });
        }
        const ids = new Set(ctx.timeline.video_clips.map((c) => c.id));
        const id = nextUniqueId(ids, "adj");
        const built = buildClipFromInput(
          {
            ...rawArgs,
            is_adjustment_layer: true,
            track: targetTrack,
            label: typeof rawArgs.label === "string" && rawArgs.label.trim() ? rawArgs.label : "Adjustment Layer",
          },
          id,
          new Set<string>()
        );
        if (!built) {
          return finish({
            ok: false,
            label: "Failed to add adjustment layer",
            summary: "Invalid parameters",
            data: { ok: false, error: "Could not create adjustment layer." },
          });
        }
        ctx.timeline = {
          ...ctx.timeline,
          video_clips: [...ctx.timeline.video_clips, built],
        };
        return finish({
          ok: true,
          label: `Added Adjustment Layer (${built.label})`,
          summary: `V${built.track} · ${built.timeline_start}s–${round2(built.timeline_start + built.duration)}s`,
          data: {
            ok: true,
            id: built.id,
            track: built.track,
            timeline_start: built.timeline_start,
            duration: built.duration,
          },
        });
      }

      case "edit_audio_and_style": {
        let tl = {
          ...ctx.timeline,
          audio_clips: [...ctx.timeline.audio_clips],
          markers: [...(ctx.timeline.markers ?? [])],
        };
        const changes: string[] = [];
        const warnings: string[] = [];

        if (rawArgs.style && typeof rawArgs.style === "object") {
          const st = rawArgs.style as Record<string, unknown>;
          if (
            st.color_look === "natural" ||
            st.color_look === "warm_golden" ||
            st.color_look === "cool_cinema" ||
            st.color_look === "teal_orange" ||
            st.color_look === "noir_bw"
          ) {
            tl.color_look = st.color_look as ColorLook;
            changes.push(`look:${st.color_look}`);
          }
          if (st.lut_preset !== undefined) {
            tl.lut_preset = sanitizeLutPreset(st.lut_preset);
            changes.push(`lut:${tl.lut_preset}`);
          }
          if (st.lut_path !== undefined) {
            tl.lut_path = st.lut_path ? String(st.lut_path) : null;
            changes.push(`lut_path:${tl.lut_path ? "set" : "cleared"}`);
          }
          const letterboxB = coerceBool(st.letterbox);
          if (letterboxB !== undefined) {
            tl.letterbox = letterboxB;
            changes.push(`letterbox:${tl.letterbox}`);
          }
          const vignetteB = coerceBool(st.vignette);
          if (vignetteB !== undefined) {
            tl.vignette = vignetteB;
            changes.push(`vignette:${tl.vignette}`);
          }
          const grainN = coerceFiniteNum(st.film_grain);
          if (grainN !== undefined) {
            tl.film_grain = clamp(round2(grainN), 0, 1);
            changes.push(`grain:${tl.film_grain}`);
          }
          const chapterBarB = coerceBool(st.chapter_bar);
          if (chapterBarB !== undefined) {
            tl.chapter_bar = chapterBarB;
            changes.push(`chapter_bar:${tl.chapter_bar}`);
          }
          const soundFxB = coerceBool(st.sound_fx);
          if (soundFxB !== undefined) {
            tl.sound_fx = soundFxB;
            changes.push(`sound_fx:${tl.sound_fx}`);
          }
          const voiceEnhB = coerceBool(st.voice_enhance);
          if (voiceEnhB !== undefined) {
            tl.voice_enhance = voiceEnhB;
            changes.push(`voice_enhance:${tl.voice_enhance}`);
          }
        }

        if (Array.isArray(rawArgs.audio_ops)) {
          const validAudio = new Set(
            ctx.project.assets
              .filter((a) => a.kind === "audio" || (a.kind === "video" && a.has_audio))
              .map((a) => a.id)
          );
          const ids = new Set(tl.audio_clips.map((a) => a.id));
          for (const rawOp of rawArgs.audio_ops as Array<Record<string, unknown>>) {
            const op = normalizeCrudOp(rawOp.op);
            if (op === "remove") {
              const id = String(rawOp.id || "");
              const existingAu = tl.audio_clips.find((a) => a.id === id);
              if (!existingAu) {
                warnings.push(`Audio clip '${id}' not found to remove.`);
                continue;
              }
              if (isTrackLocked(tl, "A", existingAu.track)) {
                warnings.push(`Track A${existingAu.track} is locked; skipped removing audio '${id}'.`);
                continue;
              }
              tl.audio_clips = tl.audio_clips.filter((a) => a.id !== id);
              changes.push(`-audio:${id}`);
            } else if (op === "split") {
              const id = String(rawOp.id || "");
              const splitSec = coerceFiniteNum(
                rawOp.split_at_sec ?? rawOp.split_time ?? rawOp.at_sec ?? rawOp.time_sec ?? rawOp.timeline_start
              );
              const cur = tl.audio_clips.find((a) => a.id === id);
              if (!cur) {
                warnings.push(`Audio clip '${id}' not found to split.`);
                continue;
              }
              if (isTrackLocked(tl, "A", cur.track)) {
                warnings.push(`Track A${cur.track} is locked; skipped splitting audio '${id}'.`);
                continue;
              }
              if (
                splitSec === undefined ||
                splitSec <= cur.timeline_start + 0.3 ||
                splitSec >= cur.timeline_start + cur.duration - 0.3
              ) {
                warnings.push(`Cannot split audio '${id}' at ${splitSec}s (must be >0.3s inside clip).`);
                continue;
              }
              const leftDur = round2(splitSec - cur.timeline_start);
              const rightDur = round2(cur.duration - leftDur);
              const rightId = nextUniqueId(ids, `${cur.id}_b`);
              ids.add(rightId);
              const leftAu: AudioClip = { ...cur, duration: leftDur, fade_out: Math.min(cur.fade_out, 0.15) };
              const rightAu: AudioClip = {
                ...cur,
                id: rightId,
                timeline_start: round2(splitSec),
                duration: rightDur,
                source_in: round2(cur.source_in + leftDur),
                fade_in: Math.min(cur.fade_in, 0.15),
              };
              tl.audio_clips = tl.audio_clips.flatMap((a) => (a.id === cur.id ? [leftAu, rightAu] : [a]));
              changes.push(`split:${cur.id}->${rightId}`);
            } else if (op === "duplicate") {
              const id = String(rawOp.id || "");
              const cur = tl.audio_clips.find((a) => a.id === id);
              if (!cur) {
                warnings.push(`Audio clip '${id}' not found to duplicate.`);
                continue;
              }
              if (isTrackLocked(tl, "A", cur.track)) {
                warnings.push(`Track A${cur.track} is locked; skipped duplicating audio '${id}'.`);
                continue;
              }
              const dupId = nextUniqueId(ids, "au");
              ids.add(dupId);
              const dupStart = coerceFiniteNum(rawOp.timeline_start) ?? round2(cur.timeline_start + cur.duration);
              tl.audio_clips.push({ ...cur, id: dupId, timeline_start: Math.max(0, round2(dupStart)) });
              changes.push(`+audio:${dupId}`);
            } else if (op === "add" || op === "update") {
              const idx =
                typeof rawOp.id === "string"
                  ? tl.audio_clips.findIndex((a) => a.id === rawOp.id)
                  : -1;
              const cur = idx >= 0 ? tl.audio_clips[idx] : undefined;
              if (op === "update" && !cur) {
                warnings.push(`Audio clip '${String(rawOp.id || "")}' not found to update.`);
                continue;
              }
              const targetTrack =
                rawOp.track !== undefined
                  ? clamp(Math.round(coerceFiniteNum(rawOp.track) ?? cur?.track ?? 2), 1, 6)
                  : cur?.track ?? 2;
              if (cur && isTrackLocked(tl, "A", cur.track)) {
                warnings.push(`Track A${cur.track} is locked; skipped audio update.`);
                continue;
              }
              if (isTrackLocked(tl, "A", targetTrack)) {
                warnings.push(`Destination track A${targetTrack} is locked; skipped audio update.`);
                continue;
              }
              const assetId =
                typeof rawOp.asset_id === "string" ? rawOp.asset_id : cur?.asset_id;
              if (!assetId || !validAudio.has(assetId)) {
                warnings.push(`Invalid audio asset_id '${String(rawOp.asset_id)}'.`);
                continue;
              }
              const id =
                cur?.id ??
                (typeof rawOp.id === "string" && rawOp.id.trim() && !ids.has(rawOp.id.trim())
                  ? rawOp.id.trim()
                  : nextUniqueId(ids, "au"));
              ids.add(id);
              const nextAu: AudioClip = {
                id,
                asset_id: assetId,
                track: targetTrack,
                timeline_start: Math.max(
                  0,
                  round2(Number(rawOp.timeline_start ?? cur?.timeline_start ?? 0) || 0)
                ),
                duration: Math.max(
                  0.5,
                  round2(Number(rawOp.duration ?? cur?.duration ?? Math.max(10, timelineDuration(tl))) || 15)
                ),
                source_in: Math.max(
                  0,
                  round2(
                    Number(
                      rawOp.source_in ??
                        cur?.source_in ??
                        // New music clips default to where the measured music body starts (skips near-silent intros)
                        defaultMusicSourceIn(ctx.project.assets.find((a) => a.id === assetId))
                    ) || 0
                  )
                ),
                volume: clamp(
                  rawOp.volume !== undefined ? Number(rawOp.volume) : cur?.volume ?? 0.85,
                  0,
                  1.5
                ),
                fade_in: clamp(
                  rawOp.fade_in !== undefined ? Number(rawOp.fade_in) : cur?.fade_in ?? 0.6,
                  0,
                  8
                ),
                fade_out: clamp(
                  rawOp.fade_out !== undefined ? Number(rawOp.fade_out) : cur?.fade_out ?? 1.6,
                  0,
                  8
                ),
                duck_under_speech:
                  rawOp.duck_under_speech !== undefined
                    ? Boolean(rawOp.duck_under_speech)
                    : cur?.duck_under_speech ?? true,
                ...(cur?.volume_keyframes ? { volume_keyframes: cur.volume_keyframes } : {}),
              };
              if (idx >= 0) tl.audio_clips[idx] = nextAu;
              else tl.audio_clips.push(nextAu);
              changes.push(`audio:${nextAu.id}`);
            } else {
              warnings.push(`Unknown audio op '${String(rawOp.op)}'. Supported ops: add, update, remove, split, duplicate.`);
            }
          }
        }

        if (rawArgs.track_states && typeof rawArgs.track_states === "object" && !Array.isArray(rawArgs.track_states)) {
          const nextStates = { ...(tl.track_states ?? {}) };
          for (const [rawKey, rawVal] of Object.entries(rawArgs.track_states as Record<string, unknown>)) {
            const match = /^([va])(\d+)$/i.exec(rawKey.trim());
            if (!match || !rawVal || typeof rawVal !== "object") continue;
            const key = `${match[1]!.toUpperCase()}${match[2]}`;
            const curSt = nextStates[key] ?? { muted: false, locked: false };
            const patchObj = rawVal as Record<string, unknown>;
            const mutedB = coerceBool(patchObj.muted);
            const lockedB = coerceBool(patchObj.locked);
            nextStates[key] = {
              muted: mutedB !== undefined ? mutedB : curSt.muted,
              locked: lockedB !== undefined ? lockedB : curSt.locked,
            };
            changes.push(
              `track:${key}(${nextStates[key]!.muted ? "muted" : "active"}${nextStates[key]!.locked ? ",locked" : ""})`
            );
          }
          tl.track_states = nextStates;
        }

        if (Array.isArray(rawArgs.marker_ops)) {
          const mIds = new Set(tl.markers.map((m) => m.id));
          for (const rawM of rawArgs.marker_ops as Array<Record<string, unknown>>) {
            const op = normalizeCrudOp(rawM.op);
            if (op === "remove") {
              const id = String(rawM.id || "");
              const idx = tl.markers.findIndex((m) => m.id === id);
              if (idx < 0) {
                warnings.push(`Marker '${id}' not found to remove.`);
                continue;
              }
              tl.markers.splice(idx, 1);
              mIds.delete(id);
              changes.push(`-marker:${id}`);
            } else if (op === "update") {
              const id = String(rawM.id || "");
              const idx = tl.markers.findIndex((m) => m.id === id);
              if (idx < 0) {
                warnings.push(`Marker '${id}' not found to update.`);
                continue;
              }
              const curM = tl.markers[idx]!;
              const nextTime = coerceFiniteNum(rawM.time);
              tl.markers[idx] = {
                ...curM,
                time: nextTime !== undefined ? Math.max(0, round2(nextTime)) : curM.time,
                label: typeof rawM.label === "string" ? rawM.label.slice(0, 60) : curM.label,
                kind: typeof rawM.kind === "string" ? rawM.kind.slice(0, 24) : curM.kind,
              };
              changes.push(`~marker:${id}`);
            } else if (op === "add") {
              const id =
                typeof rawM.id === "string" && rawM.id.trim() && !mIds.has(rawM.id.trim())
                  ? rawM.id.trim()
                  : nextUniqueId(mIds, "mk");
              mIds.add(id);
              const mk: TimelineMarker = {
                id,
                time: Math.max(0, round2(Number(rawM.time) || 0)),
                label: String(rawM.label || "Marker").slice(0, 60),
                kind: String(rawM.kind || "chapter").slice(0, 24),
              };
              tl.markers.push(mk);
              changes.push(`+marker:${mk.label}`);
            } else {
              warnings.push(`Unknown marker op '${String(rawM.op)}'. Supported ops: add, update, remove.`);
            }
          }
          tl.markers.sort((a, b) => a.time - b.time);
        }

        ctx.timeline = tl;
        const audioOk = changes.length > 0 || warnings.length === 0;
        return finish({
          ok: audioOk,
          label: "Updated audio & finishing",
          summary: changes.join(", ") || "No changes",
          data: {
            ok: audioOk,
            changes,
            warnings: warnings.length > 0 ? warnings : undefined,
          },
        });
      }

      case "manage_branches": {
        const action = String(rawArgs.action || "list").toLowerCase();
        const branchNames = Object.keys(ctx.project.branches);
        if (action === "list") {
          return finish({
            ok: true,
            label: `Listed ${branchNames.length} branch${branchNames.length === 1 ? "" : "es"}`,
            summary: `Active: ${ctx.project.active_branch}`,
            data: {
              ok: true,
              active_branch: ctx.project.active_branch,
              branches: branchNames.map((name) => {
                const b = ctx.project.branches[name]!;
                return {
                  name,
                  duration_sec: round2(timelineDuration(b)),
                  resolution: `${b.width}x${b.height}`,
                  clips: b.video_clips.length,
                };
              }),
            },
          });
        }
        const rawName = String(rawArgs.branch_name || "").trim();
        const safeName = rawName.replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase().slice(0, 40);
        if (!safeName) {
          return finish({
            ok: false,
            label: "Invalid branch name",
            summary: "Provide a non-empty branch_name",
            data: { ok: false, error: "Provide a valid branch_name (letters, numbers, -, _)." },
          });
        }
        const findBranchKey = (name: string): string | undefined =>
          ctx.project.branches[name]
            ? name
            : branchNames.find((b) => b.toLowerCase() === name.toLowerCase());

        if (action === "create") {
          const existingKey = findBranchKey(safeName);
          if (existingKey) {
            return finish({
              ok: false,
              label: `Branch '${safeName}' already exists`,
              summary: "Branch already exists",
              data: {
                ok: false,
                error: "Branch already exists; use action='switch' or pick a new name.",
                branches: branchNames,
              },
            });
          }
          // Clone ctx.timeline directly into the new branch WITHOUT mutating the committed active branch
          const created = createTimelineBranch(ctx.project, safeName, undefined, ctx.timeline);
          const createdBranch = created.active_branch;
          const createdTl = created.branches[createdBranch];
          if (createdBranch !== safeName || !createdTl) {
            return finish({
              ok: false,
              label: `Failed to create branch '${safeName}'`,
              summary: "Could not clone timeline into new branch",
              data: { ok: false, error: `Could not create branch '${safeName}'.` },
            });
          }
          const clonedTimeline = JSON.parse(JSON.stringify(createdTl)) as Timeline;
          ctx.project = created;
          ctx.timeline = clonedTimeline;
          ctx.branchForked = createdBranch;
          return finish({
            ok: true,
            label: `Created branch '${createdBranch}'`,
            summary: `Switched active branch to ${createdBranch}`,
            data: { ok: true, active_branch: createdBranch, branches: Object.keys(created.branches) },
          });
        }
        if (action === "switch") {
          const targetKey = findBranchKey(safeName);
          if (!targetKey || !ctx.project.branches[targetKey]) {
            return finish({
              ok: false,
              label: `Branch '${safeName}' not found`,
              summary: `Available: ${branchNames.join(", ")}`,
              data: { ok: false, error: `Branch '${safeName}' does not exist.`, branches: branchNames },
            });
          }
          const currentCommitted = ctx.project.branches[ctx.project.active_branch];
          const unsavedDiff = currentCommitted
            ? computeTimelineDiff("check-unsaved", "", currentCommitted, ctx.timeline)
            : null;
          const unsavedWarning =
            unsavedDiff && unsavedDiff.hunks.length > 0
              ? `Switched branches; ${unsavedDiff.hunks.length} unsaved edit(s) on '${ctx.project.active_branch}' were discarded.`
              : undefined;
          const clonedTarget = JSON.parse(JSON.stringify(ctx.project.branches[targetKey]!)) as Timeline;
          ctx.project = { ...ctx.project, active_branch: targetKey };
          ctx.timeline = clonedTarget;
          ctx.branchForked = targetKey;
          return finish({
            ok: true,
            label: `Switched to branch '${targetKey}'`,
            summary: `${round2(timelineDuration(ctx.timeline))}s timeline`,
            data: {
              ok: true,
              active_branch: targetKey,
              ...(unsavedWarning ? { warning: unsavedWarning } : {}),
            },
          });
        }
        return finish({
          ok: false,
          label: `Unknown branch action '${action}'`,
          summary: "Use list, create, or switch",
          data: { ok: false, error: "Supported actions: list, create, switch." },
        });
      }

      case "ask_clarification": {
        const rawQs = Array.isArray(rawArgs.questions) ? rawArgs.questions : [];
        const cleanQs: ClarifyQuestion[] = rawQs
          .map((q) => {
            const o = q as Record<string, unknown>;
            const opts = Array.isArray(o.options)
              ? o.options.map(String).filter(Boolean).slice(0, 4)
              : [];
            const recIdx =
              typeof o.recommended_index === "number" &&
              o.recommended_index >= 0 &&
              o.recommended_index < opts.length
                ? Math.floor(o.recommended_index)
                : 0;
            return {
              question: String(o.question || "").trim(),
              options: opts,
              recommended_index: recIdx,
              recommended_reason:
                typeof o.recommended_reason === "string" && o.recommended_reason.trim()
                  ? o.recommended_reason.trim()
                  : undefined,
            };
          })
          .filter((q) => q.question.length > 0 && q.options.length >= 2)
          .slice(0, 3);

        if (cleanQs.length === 0) {
          return finish({
            ok: false,
            label: "Invalid clarification questions",
            summary: "Need at least 1 question with 2+ options",
            data: {
              ok: false,
              error: "Provide at least 1 clarification question with a non-empty prompt and at least 2 options.",
            },
          });
        }

        ctx.clarify = cleanQs;
        ctx.clarifyReply =
          typeof rawArgs.reply === "string" && rawArgs.reply.trim()
            ? rawArgs.reply.trim()
            : "Quick confirmation before I build this:";
        return finish({
          ok: true,
          label: "Confirming creative direction",
          summary: `${cleanQs.length} question${cleanQs.length === 1 ? "" : "s"}`,
          data: { ok: true, presented_to_user: true },
          terminateLoop: true,
        });
      }

      case "propose_direction": {
        const executionPrompt = String(rawArgs.execution_prompt || "").trim();
        if (!executionPrompt) {
          return finish({
            ok: false,
            label: "Incomplete creative proposal",
            summary: "execution_prompt is required",
            data: {
              ok: false,
              error: "Provide a non-empty execution_prompt so the approved direction can be built.",
            },
          });
        }
        ctx.proposal = {
          title: String(rawArgs.title || "Creative Direction").trim() || "Creative Direction",
          style_summary: String(rawArgs.style_summary || ""),
          animations: Array.isArray(rawArgs.animations)
            ? rawArgs.animations.map(String).slice(0, 6)
            : [],
          pacing_and_audio: String(rawArgs.pacing_and_audio || ""),
          execution_prompt: executionPrompt,
        };
        ctx.proposalReply =
          typeof rawArgs.reply === "string" && rawArgs.reply.trim()
            ? rawArgs.reply.trim()
            : "Here is the visual & animation plan — click Approve to build:";
        return finish({
          ok: true,
          label: "Drafted creative proposal",
          summary: ctx.proposal.title,
          data: { ok: true, presented_to_user: true },
          terminateLoop: true,
        });
      }

      case "assemble_best_takes": {
        if (isTrackLocked(ctx.timeline, "V", 1)) {
          return finish({
            ok: false,
            label: "Track V1 is locked",
            summary: "Cannot assemble best takes onto locked track V1",
            data: {
              ok: false,
              error: "Track V1 is locked; unlock it via edit_audio_and_style before assembling best takes.",
            },
          });
        }
        const filterIds = Array.isArray(rawArgs.asset_ids)
          ? rawArgs.asset_ids.map(String).map((s) => s.trim()).filter(Boolean)
          : null;
        const candidateAssets = filterIds
          ? ctx.project.assets.filter((a) => filterIds.includes(a.id))
          : ctx.project.assets;
        if (filterIds && candidateAssets.length === 0) {
          return finish({
            ok: false,
            label: "No matching assets for best takes",
            summary: "None of the requested asset_ids were found",
            data: {
              ok: false,
              error: `None of the requested asset_ids (${filterIds.join(", ")}) exist in the Media Bin.`,
            },
          });
        }

        const plan = assembleBestTakesPlan(candidateAssets, ctx.timeline);
        if (plan.groups.length === 0) {
          return finish({
            ok: false,
            label: "No transcribed takes found",
            summary: "Transcribe video clips before assembling best takes",
            data: {
              ok: false,
              error:
                "No video assets with spoken transcripts or take_group metadata were found. Run transcribe_assets first so repeated takes can be clustered and scored.",
            },
          });
        }
        if (plan.multi_take_group_count === 0) {
          return finish({
            ok: false,
            label: "No multi-take groups found",
            summary: `Detected ${plan.groups.length} single take${plan.groups.length === 1 ? "" : "s"} with no repeated takes`,
            data: {
              ok: false,
              error:
                "Only single takes were found (0 multi-take groups with 2+ matching takes). Run transcribe_assets on remaining clips if some takes lack transcripts, or arrange single takes directly with edit_clips.",
              single_take_groups: plan.groups.map((g) => ({
                id: g.id,
                label: g.label,
                asset_id: g.best_asset_id,
                score: g.ranked[0]?.score ?? null,
              })),
            },
          });
        }

        // Persist signals.take_group onto matched assets immutably
        const assetTakeGroupMap = new Map<string, string>();
        for (const group of plan.groups) {
          for (const aid of group.asset_ids) {
            assetTakeGroupMap.set(aid, group.id);
          }
        }
        const nextAssets = ctx.project.assets.map((a) => {
          const assigned = assetTakeGroupMap.get(a.id);
          if (!assigned) return a;
          return {
            ...a,
            signals: {
              ...a.signals,
              take_group: a.signals.take_group?.trim() || assigned,
            },
          };
        });

        const includeDuels = coerceBool(rawArgs.include_duel_cards) !== false;
        const existingNonTakeDuels = (ctx.project.duel_cards ?? []).filter(
          (d) => !d.id.startsWith("duel-take-")
        );
        const nextDuels = includeDuels
          ? [...existingNonTakeDuels, ...plan.duel_cards]
          : ctx.project.duel_cards;

        ctx.project = {
          ...ctx.project,
          assets: nextAssets,
          duel_cards: nextDuels,
        };
        ctx.timeline = plan.proposed_timeline;

        return finish({
          ok: true,
          label: `Assembled ${plan.selected_asset_ids.length} best take${plan.selected_asset_ids.length === 1 ? "" : "s"} (${plan.multi_take_group_count} multi-take group${plan.multi_take_group_count === 1 ? "" : "s"})`,
          summary: plan.summary,
          data: {
            ok: true,
            summary: plan.summary,
            multi_take_group_count: plan.multi_take_group_count,
            selected_asset_ids: plan.selected_asset_ids,
            duel_card_count: includeDuels ? plan.duel_cards.length : 0,
            groups: plan.groups.map((g) => ({
              id: g.id,
              label: g.label,
              clip_id: g.clip_id ?? null,
              best_asset_id: g.best_asset_id,
              runner_up_ids: g.runner_up_ids,
              scores: g.ranked.map((r) => ({
                asset_id: r.asset_id,
                score: r.score,
                reason: r.reason,
              })),
            })),
          },
        });
      }

      case "localize_timeline": {
        const mode = String(rawArgs.mode || "").trim().toLowerCase();
        if (mode !== "extract" && mode !== "apply") {
          return finish({
            ok: false,
            label: "Invalid localize_timeline mode",
            summary: "mode must be 'extract' or 'apply'",
            data: { ok: false, error: "mode must be 'extract' or 'apply'." },
          });
        }

        if (mode === "extract") {
          const extracted = extractLocalizableContent(ctx.timeline, ctx.project.assets);
          return finish({
            ok: true,
            readOnly: true,
            label: `Extracted localizable content (${extracted.overlays.length} overlays, ${extracted.speech_segments.length} speech)`,
            summary: `${extracted.total_items} localizable item${extracted.total_items === 1 ? "" : "s"}`,
            data: {
              ok: true,
              mode: "extract",
              ...extracted,
            },
          });
        }

        // mode === "apply"
        const language = typeof rawArgs.language === "string" ? rawArgs.language.trim() : "";
        if (!language) {
          return finish({
            ok: false,
            label: "Missing target language",
            summary: "language is required for mode='apply'",
            data: { ok: false, error: "Provide a non-empty 'language' (e.g. 'en', 'ja', 'es') for mode='apply'." },
          });
        }

        const rawOverlayPatches = Array.isArray(rawArgs.overlay_translations)
          ? rawArgs.overlay_translations
          : [];
        const overlayTranslations: OverlayTranslationPatch[] = [];
        for (const item of rawOverlayPatches) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const overlay_id = typeof rec.overlay_id === "string" ? rec.overlay_id.trim() : "";
          if (!overlay_id) continue;
          const patch: OverlayTranslationPatch = { overlay_id };
          if (typeof rec.text === "string") patch.text = rec.text;
          if (rec.subtext !== undefined) {
            patch.subtext = rec.subtext === null ? null : String(rec.subtext);
          }
          if (rec.template_props && typeof rec.template_props === "object" && !Array.isArray(rec.template_props)) {
            patch.template_props = rec.template_props as Record<string, unknown>;
          }
          overlayTranslations.push(patch);
        }

        const rawVoSegs = Array.isArray(rawArgs.voiceover_segments)
          ? rawArgs.voiceover_segments
          : [];
        const voiceoverRequests = rawVoSegs
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
          .map((s) => ({
            timeline_start: Math.max(0, coerceFiniteNum(s.timeline_start) ?? 0),
            target_duration_sec: coerceFiniteNum(s.target_duration_sec),
            text: String(s.text || "").trim(),
            voice: typeof s.voice === "string" && s.voice.trim() ? s.voice.trim() : "auto",
            speed: coerceFiniteNum(s.speed),
          }))
          .filter((s) => s.text.length > 0)
          .slice(0, 40);

        const synthesizedReplacements: LocalizedVoiceoverReplacement[] = [];
        const extraAssets: MediaAsset[] = [];
        const warnings: string[] = [];

        if (voiceoverRequests.length > 0) {
          if (!ctx.hosts?.synthesizeVoiceover) {
            if (overlayTranslations.length === 0) {
              return finish({
                ok: false,
                label: "Voiceover synthesis unavailable",
                summary: "TTS host hook unavailable for localized voiceover",
                data: {
                  ok: false,
                  error:
                    "Voiceover synthesis host is unavailable and no overlay_translations were supplied.",
                },
              });
            }
            warnings.push(
              "Voiceover synthesis host unavailable; applied overlay translations only."
            );
          } else {
            for (const seg of voiceoverRequests) {
              const clampedSpeed =
                seg.speed !== undefined ? round2(clamp(seg.speed, 0.75, 1.35)) : undefined;
              try {
                let tts = await ctx.hosts.synthesizeVoiceover({
                  voice: seg.voice,
                  speed: clampedSpeed,
                  segments: [{ start_sec: 0, text: seg.text }],
                });
                if (
                  tts &&
                  tts.asset &&
                  seg.target_duration_sec !== undefined &&
                  seg.target_duration_sec > 0 &&
                  tts.total_duration_sec > seg.target_duration_sec * 1.12
                ) {
                  const firstSpeed = clampedSpeed ?? 1.0;
                  const adaptiveSpeed = round2(
                    clamp(
                      firstSpeed * (tts.total_duration_sec / seg.target_duration_sec),
                      0.75,
                      1.35
                    )
                  );
                  if (Math.abs(adaptiveSpeed - firstSpeed) >= 0.02) {
                    const retried = await ctx.hosts.synthesizeVoiceover({
                      voice: seg.voice,
                      speed: adaptiveSpeed,
                      segments: [{ start_sec: 0, text: seg.text }],
                    });
                    if (retried && retried.asset) {
                      tts = retried;
                    }
                  }
                }
                if (!tts || !tts.asset) {
                  warnings.push(`Voiceover synthesis returned empty audio for segment @ ${seg.timeline_start}s.`);
                  continue;
                }
                for (const a of tts.project.assets) {
                  if (!extraAssets.some((x) => x.id === a.id)) extraAssets.push(a);
                }
                if (!extraAssets.some((x) => x.id === tts.asset.id)) {
                  extraAssets.push(tts.asset);
                }
                synthesizedReplacements.push({
                  asset_id: tts.asset.id,
                  timeline_start: seg.timeline_start,
                  target_duration_sec:
                    seg.target_duration_sec !== undefined && seg.target_duration_sec > 0
                      ? seg.target_duration_sec
                      : tts.total_duration_sec,
                  audio_duration_sec: tts.total_duration_sec,
                });
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                warnings.push(`Voiceover synthesis failed @ ${seg.timeline_start}s: ${msg}`);
              }
            }
          }
        }

        // Fork from the current working timeline WITHOUT overwriting the committed source branch
        const snapshotProject = {
          ...ctx.project,
          branches: {
            ...ctx.project.branches,
            [ctx.project.active_branch]: ctx.timeline,
          },
        };
        const branchOverride =
          typeof rawArgs.branch_name === "string" && rawArgs.branch_name.trim().length > 0
            ? rawArgs.branch_name.trim()
            : undefined;
        const localized = applyLocalizedBranch(snapshotProject, {
          targetLanguage: language,
          branchName: branchOverride,
          overlayTranslations,
          voiceoverClips: synthesizedReplacements,
          newAssets: extraAssets,
        });

        let finalTimeline = JSON.parse(
          JSON.stringify(localized.nextProject.branches[localized.branchName]!)
        ) as Timeline;

        let generatedCaptionCount = 0;
        const wantCaptions = coerceBool(rawArgs.generate_captions) !== false;
        const captionStyle: CaptionStyle =
          rawArgs.caption_style === "pop" || rawArgs.caption_style === "cinema"
            ? rawArgs.caption_style
            : "clean";
        if (
          wantCaptions &&
          synthesizedReplacements.length > 0 &&
          buildTimelineTranscript(finalTimeline, localized.nextProject.assets).length > 0
        ) {
          const capRes = generateWordCaptions(
            finalTimeline,
            localized.nextProject.assets,
            captionStyle
          );
          finalTimeline = capRes.timeline;
          generatedCaptionCount = capRes.count;
        }

        // Preserve original committed branches untouched and register the new localized branch
        ctx.project = {
          ...ctx.project,
          assets: localized.nextProject.assets,
          branches: {
            ...ctx.project.branches,
            [localized.branchName]: JSON.parse(JSON.stringify(finalTimeline)) as Timeline,
          },
          active_branch: localized.branchName,
          pending_diff: null,
        };
        ctx.timeline = finalTimeline;
        ctx.branchForked = localized.branchName;

        return finish({
          ok: true,
          label: `Localized timeline → ${localized.branchName}`,
          summary: `${localized.updatedOverlays} overlays · ${localized.updatedAudioClips} VO clips${generatedCaptionCount > 0 ? ` · ${generatedCaptionCount} captions` : ""}`,
          data: {
            ok: true,
            mode: "apply",
            language,
            branch_name: localized.branchName,
            updated_overlays: localized.updatedOverlays,
            updated_audio_clips: localized.updatedAudioClips,
            audio_fits: localized.audioFits,
            generated_captions: generatedCaptionCount,
            ...(warnings.length > 0 ? { warnings } : {}),
          },
        });
      }

      case "analyze_reference_video": {
        const action = String(rawArgs.action || "analyze").trim().toLowerCase();
        if (action !== "analyze" && action !== "list_recipes" && action !== "save_recipe") {
          return finish({
            ok: false,
            label: "Invalid analyze_reference_video action",
            summary: "action must be 'analyze', 'list_recipes', or 'save_recipe'",
            data: { ok: false, error: "action must be 'analyze', 'list_recipes', or 'save_recipe'." },
          });
        }

        if (action === "list_recipes") {
          if (!ctx.hosts?.listStyleRecipes) {
            return finish({
              ok: false,
              label: "Style recipe storage unavailable",
              summary: "listStyleRecipes host hook unavailable",
              data: { ok: false, error: "listStyleRecipes host hook is unavailable in this environment." },
            });
          }
          const recipes = await ctx.hosts.listStyleRecipes();
          return finish({
            ok: true,
            readOnly: true,
            label: `Listed ${recipes.length} style recipe${recipes.length === 1 ? "" : "s"}`,
            summary: recipes.length > 0 ? recipes.map((r) => r.name).slice(0, 4).join(", ") : "No saved recipes",
            data: {
              ok: true,
              action: "list_recipes",
              count: recipes.length,
              recipes: recipes.map((bp) => ({
                id: bp.id,
                name: bp.name,
                source_filename: bp.source_filename,
                tags: bp.tags ?? [],
                director_guidance: formatStyleBlueprintForDirector(bp),
              })),
            },
          });
        }

        const parseEditorialNotes = (raw: unknown): StyleBlueprintEditorialNotes | undefined => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
          const obj = raw as Record<string, unknown>;
          const out: StyleBlueprintEditorialNotes = {};
          for (const k of [
            "pacing_summary",
            "framing_and_layout",
            "typography_style",
            "color_and_lighting",
            "audio_and_rhythm",
            "do_not_copy",
          ] as const) {
            if (typeof obj[k] === "string" && obj[k]!.trim().length > 0) {
              out[k] = obj[k]!.trim();
            }
          }
          return Object.keys(out).length > 0 ? out : undefined;
        };
        const parseTags = (raw: unknown): string[] | undefined =>
          Array.isArray(raw)
            ? raw.map(String).map((s) => s.trim()).filter(Boolean)
            : undefined;

        if (action === "save_recipe") {
          if (!ctx.hosts?.saveStyleRecipe) {
            return finish({
              ok: false,
              label: "Style recipe storage unavailable",
              summary: "saveStyleRecipe host hook unavailable",
              data: { ok: false, error: "saveStyleRecipe host hook is unavailable in this environment." },
            });
          }
          let fp: ReferenceVideoFingerprint | null = null;
          if (rawArgs.fingerprint && typeof rawArgs.fingerprint === "object") {
            const normalized = normalizeStyleBlueprint({
              id: "tmp",
              name: "tmp",
              created_at: new Date().toISOString(),
              source_filename: "",
              fingerprint: rawArgs.fingerprint,
            });
            fp = normalized?.fingerprint ?? null;
          } else if (ctx.lastReferenceFingerprint) {
            fp = ctx.lastReferenceFingerprint;
          }
          if (!fp) {
            return finish({
              ok: false,
              label: "No reference fingerprint to save",
              summary: "Analyze a reference video before saving a recipe",
              data: {
                ok: false,
                error:
                  "No analyzed reference video fingerprint found in this session. Call analyze_reference_video with action='analyze' and file_path first, or pass a valid fingerprint object.",
              },
            });
          }
          const recipeName =
            typeof rawArgs.recipe_name === "string" && rawArgs.recipe_name.trim().length > 0
              ? rawArgs.recipe_name.trim()
              : undefined;
          const bp = buildStyleBlueprintFromFingerprint(fp, {
            name: recipeName,
            editorial_notes: parseEditorialNotes(rawArgs.editorial_notes),
            tags: parseTags(rawArgs.tags),
          });
          const saved = await ctx.hosts.saveStyleRecipe(bp);
          if (!saved) {
            return finish({
              ok: false,
              label: "Failed to save style recipe",
              summary: "Storage hook returned null",
              data: { ok: false, error: "Failed to persist style blueprint recipe." },
            });
          }
          return finish({
            ok: true,
            label: `Saved style recipe "${saved.name}"`,
            summary: `Recipe ${saved.id} saved`,
            data: {
              ok: true,
              action: "save_recipe",
              recipe: saved,
              director_guidance: formatStyleBlueprintForDirector(saved),
            },
          });
        }

        // action === "analyze"
        const filePath = typeof rawArgs.file_path === "string" ? rawArgs.file_path.trim() : "";
        if (!filePath) {
          return finish({
            ok: false,
            label: "Missing reference file_path",
            summary: "file_path is required for action='analyze'",
            data: { ok: false, error: "Provide a non-empty local 'file_path' for action='analyze'." },
          });
        }
        if (!ctx.hosts?.analyzeReferenceVideo) {
          return finish({
            ok: false,
            label: "Reference analyzer unavailable",
            summary: "analyzeReferenceVideo host hook unavailable",
            data: { ok: false, error: "analyzeReferenceVideo host hook is unavailable in this environment." },
          });
        }

        const maxFramesRaw = coerceFiniteNum(rawArgs.max_frames);
        const maxFrames =
          maxFramesRaw !== undefined ? Math.max(3, Math.min(12, Math.round(maxFramesRaw))) : undefined;
        const analyzed = await ctx.hosts.analyzeReferenceVideo({ filePath, maxFrames });
        if (!analyzed || !analyzed.fingerprint) {
          return finish({
            ok: false,
            label: "Reference video analysis failed",
            summary: `Could not analyze ${filePath}`,
            data: { ok: false, error: `Failed to analyze reference video at '${filePath}'.` },
          });
        }

        ctx.lastReferenceFingerprint = analyzed.fingerprint;
        const summaryMd = summarizeFingerprintToMarkdown(analyzed.fingerprint);
        const frames: RenderedFrameSample[] = [];
        if (
          typeof analyzed.contactSheetDataUrl === "string" &&
          analyzed.contactSheetDataUrl.trim().length > 0
        ) {
          const sample: RenderedFrameSample = {
            timestamp_sec: analyzed.fingerprint.sampled_timestamps?.[0] ?? 0,
            label: `Reference Contact Sheet: ${analyzed.fingerprint.filename}`,
            data_url: analyzed.contactSheetDataUrl,
          };
          ctx.pendingVisualFrames.push(sample);
          frames.push(sample);
        }

        let savedRecipe: StyleBlueprint | null = null;
        const inlineRecipeName =
          typeof rawArgs.recipe_name === "string" ? rawArgs.recipe_name.trim() : "";
        if (inlineRecipeName && ctx.hosts?.saveStyleRecipe) {
          const bp = buildStyleBlueprintFromFingerprint(analyzed.fingerprint, {
            name: inlineRecipeName,
            editorial_notes: parseEditorialNotes(rawArgs.editorial_notes),
            tags: parseTags(rawArgs.tags),
          });
          savedRecipe = await ctx.hosts.saveStyleRecipe(bp);
        }

        return finish({
          ok: true,
          readOnly: !savedRecipe,
          label: savedRecipe
            ? `Analyzed & saved style recipe "${savedRecipe.name}"`
            : `Analyzed reference video "${analyzed.fingerprint.filename}"`,
          summary: `${analyzed.fingerprint.shot_count} shots · ${round2(analyzed.fingerprint.avg_shot_sec)}s avg shot · ${analyzed.fingerprint.aspect_ratio}`,
          data: {
            ok: true,
            action: "analyze",
            summary_markdown: summaryMd,
            fingerprint: analyzed.fingerprint,
            has_contact_sheet: frames.length > 0,
            ...(savedRecipe
              ? {
                  saved_recipe: savedRecipe,
                  director_guidance: formatStyleBlueprintForDirector(savedRecipe),
                }
              : {}),
            note:
              frames.length > 0
                ? "Reference contact sheet is attached for visual inspection. Extract structural pacing/layout rules without copying reference subject matter."
                : "No contact sheet image was returned; rely on the objective fingerprint metrics above.",
          },
          ...(frames.length > 0 ? { frames } : {}),
        });
      }

      case "detect_and_redact_privacy": {
        const mode = String(rawArgs.mode || "").trim().toLowerCase();
        if (mode !== "sample" && mode !== "apply") {
          return finish({
            ok: false,
            label: "Invalid detect_and_redact_privacy mode",
            summary: "mode must be 'sample' or 'apply'",
            data: { ok: false, error: "mode must be 'sample' or 'apply'." },
          });
        }

        if (mode === "sample") {
          const assetId = typeof rawArgs.asset_id === "string" ? rawArgs.asset_id.trim() : "";
          if (assetId) {
            const asset = assetById(ctx.project.assets, assetId);
            if (!asset) {
              return finish({
                ok: false,
                label: `Asset ${assetId} not found`,
                summary: "Unknown asset_id",
                data: { ok: false, error: `Asset '${assetId}' not found in Media Bin.` },
              });
            }
            if (!ctx.hosts?.inspectAssetFrames) {
              return finish({
                ok: false,
                label: "Source Monitor unavailable",
                summary: "inspectAssetFrames host hook unavailable",
                data: { ok: false, error: "inspectAssetFrames host hook unavailable." },
              });
            }
            const startSec = Math.max(0, coerceFiniteNum(rawArgs.start_sec) ?? 0);
            const endSec = Math.max(0, coerceFiniteNum(rawArgs.end_sec) ?? 0);
            const count = Math.max(1, Math.min(9, Math.round(coerceFiniteNum(rawArgs.count) ?? 6)));
            const shot = await ctx.hosts.inspectAssetFrames({
              assetId: asset.id,
              startSec,
              endSec,
              count,
            });
            if (!shot || !shot.dataUrl) {
              return finish({
                ok: false,
                label: `Could not sample ${asset.id}`,
                summary: "Frame extraction returned no image",
                data: { ok: false, error: `Failed to sample frames for asset '${asset.id}'.` },
              });
            }
            const sample: RenderedFrameSample = {
              timestamp_sec: shot.timestamps[0] ?? startSec,
              label: shot.label,
              data_url: shot.dataUrl,
            };
            ctx.pendingVisualFrames.push(sample);
            return finish({
              ok: true,
              readOnly: true,
              label: `Sampled ${shot.timestamps.length} privacy frame${shot.timestamps.length === 1 ? "" : "s"} (${asset.id})`,
              summary: shot.timestamps.map((t) => `${t.toFixed(1)}s`).join(", "),
              data: {
                ok: true,
                mode: "sample",
                asset_id: asset.id,
                timestamps: shot.timestamps,
                note: "Sampled frames are attached. Locate sensitive regions in normalized 0..1 coordinates and call detect_and_redact_privacy with mode='apply'.",
              },
              frames: [sample],
            });
          }

          if (!ctx.hosts?.captureFrames) {
            return finish({
              ok: false,
              label: "Preview capture unavailable",
              summary: "captureFrames host hook unavailable",
              data: { ok: false, error: "Preview frame capture host hook is unavailable." },
            });
          }
          const total = Math.max(0.5, timelineDuration(ctx.timeline));
          const startSec = clamp(coerceFiniteNum(rawArgs.start_sec) ?? 0, 0, Math.max(0, total - 0.1));
          const endSec = clamp(coerceFiniteNum(rawArgs.end_sec) ?? total, startSec + 0.1, total);
          const count = Math.max(1, Math.min(6, Math.round(coerceFiniteNum(rawArgs.count) ?? 4)));
          const timestamps: number[] = [];
          if (count === 1) {
            timestamps.push(round2(clamp((startSec + endSec) / 2, 0.05, Math.max(0.1, total - 0.05))));
          } else {
            for (let i = 0; i < count; i++) {
              const frac = (i + 0.5) / count;
              timestamps.push(
                round2(clamp(startSec + (endSec - startSec) * frac, 0.05, Math.max(0.1, total - 0.05)))
              );
            }
          }
          const frames = await ctx.hosts.captureFrames(ctx.timeline, timestamps);
          ctx.pendingVisualFrames.push(...frames);
          return finish({
            ok: true,
            readOnly: true,
            label: `Sampled ${frames.length} privacy frame${frames.length === 1 ? "" : "s"}`,
            summary: `Captured at ${timestamps.map((t) => `${t}s`).join(", ")}`,
            data: {
              ok: true,
              mode: "sample",
              captured_timestamps: frames.map((f) => f.timestamp_sec),
              note: "Composited timeline frames are attached. Locate sensitive regions in normalized 0..1 coordinates and call detect_and_redact_privacy with mode='apply'.",
            },
            frames,
          });
        }

        // mode === "apply"
        const rawRegions = Array.isArray(rawArgs.regions) ? rawArgs.regions : [];
        if (rawRegions.length === 0) {
          return finish({
            ok: false,
            label: "No privacy regions provided",
            summary: "regions[] must be non-empty for mode='apply'",
            data: {
              ok: false,
              error: "Provide at least one region in regions[] when calling detect_and_redact_privacy with mode='apply'.",
            },
          });
        }

        const maxRequestedEnd = rawRegions.reduce((m, r) => {
          const end = r && typeof r === "object" ? coerceFiniteNum((r as Record<string, unknown>).end_sec) : undefined;
          return end !== undefined ? Math.max(m, end) : m;
        }, 0);
        const durationBound = Math.max(1, timelineDuration(ctx.timeline), maxRequestedEnd);
        const validatedRegions = parseVlmPrivacyDetections(rawRegions, durationBound);
        if (validatedRegions.length === 0) {
          return finish({
            ok: false,
            label: "Invalid privacy region coordinates",
            summary: "All supplied regions had malformed coordinates",
            data: {
              ok: false,
              error:
                "No valid privacy regions remained after validation (x, y must be in 0..1 and box_width, box_height > 0).",
            },
          });
        }

        const replaceExisting = coerceBool(rawArgs.replace_existing) === true;
        const baseOverlays = replaceExisting
          ? ctx.timeline.overlays.filter((o) => o.kind !== "privacy_blur")
          : [...ctx.timeline.overlays];
        const usedIds = new Set(baseOverlays.map((o) => o.id));

        const created: OverlayClip[] = [];
        for (let i = 0; i < validatedRegions.length; i++) {
          const built = buildPrivacyBlurOverlay(validatedRegions[i]!, i);
          if (usedIds.has(built.id)) {
            built.id = nextUniqueId(usedIds, "ov_priv_");
          }
          usedIds.add(built.id);
          created.push(built);
        }

        ctx.timeline = {
          ...ctx.timeline,
          overlays: [...baseOverlays, ...created],
        };

        return finish({
          ok: true,
          label: `Applied ${created.length} privacy redaction${created.length === 1 ? "" : "s"}`,
          summary: created.map((c) => `${c.id} (${c.text})`).slice(0, 4).join(", "),
          data: {
            ok: true,
            mode: "apply",
            created_count: created.length,
            replaced_existing: replaceExisting,
            overlay_ids: created.map((c) => c.id),
            overlays: created.map((c) => ({
              id: c.id,
              label: c.text,
              timeline_start: c.timeline_start,
              duration: c.duration,
              privacy_style: c.privacy_style ?? "pixelate",
              blur_strength: c.blur_strength ?? 0.65,
              tracked_points: c.motion_track?.length ?? 0,
            })),
          },
        });
      }

      default:
        return finish({
          ok: false,
          label: `Unknown tool: ${toolName}`,
          summary: `Tool '${toolName}' is not registered`,
          data: { ok: false, error: `Unknown tool '${toolName}'.` },
        });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return finish({
      ok: false,
      label: `Tool failed: ${toolName}`,
      summary: msg.slice(0, 120),
      data: { ok: false, error: msg },
    });
  }
}

