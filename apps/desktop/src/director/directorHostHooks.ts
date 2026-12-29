import {
  detectRepeatedTakeGroups,
  getActiveTtsConfig,
  type AppSettings,
  type ConnectorConfig,
  type DirectorHostHooks,
  type MediaAsset,
  type OpenAiConfig,
  type Project,
  type RenderedFrameSample,
  type Timeline,
} from "@video-editor/shared";
import {
  analyzeLocalReferenceVideo,
  browseLocalFolder,
  buildAssetContactSheet,
  callMcpToolApi,
  fetchCandidateThumbnails,
  importLocalMediaPaths,
  importOnlineResource,
  listStyleRecipes,
  readProjectDataAsset,
  readThumbBase64,
  saveStyleRecipe,
  searchOnlineResources,
  synthesizeSfx,
  synthesizeVoiceover,
  transcribeAsset,
} from "../api/studioApi";
import { createScoutMediaHost } from "../scout/scoutMediaHost";

export interface DirectorHostApi {
  readThumbBase64: typeof readThumbBase64;
  buildAssetContactSheet: typeof buildAssetContactSheet;
  transcribeAsset: typeof transcribeAsset;
  readProjectDataAsset: typeof readProjectDataAsset;
  browseLocalFolder: typeof browseLocalFolder;
  importLocalMediaPaths: typeof importLocalMediaPaths;
  synthesizeVoiceover: typeof synthesizeVoiceover;
  synthesizeSfx: typeof synthesizeSfx;
  searchOnlineResources: typeof searchOnlineResources;
  fetchCandidateThumbnails: typeof fetchCandidateThumbnails;
  importOnlineResource: typeof importOnlineResource;
  analyzeLocalReferenceVideo: typeof analyzeLocalReferenceVideo;
  listStyleRecipes: typeof listStyleRecipes;
  saveStyleRecipe: typeof saveStyleRecipe;
  callMcpTool: typeof callMcpToolApi;
}

const DEFAULT_HOST_API: DirectorHostApi = {
  readThumbBase64,
  buildAssetContactSheet,
  transcribeAsset,
  readProjectDataAsset,
  browseLocalFolder,
  importLocalMediaPaths,
  synthesizeVoiceover,
  synthesizeSfx,
  searchOnlineResources,
  fetchCandidateThumbnails,
  importOnlineResource,
  analyzeLocalReferenceVideo,
  listStyleRecipes,
  saveStyleRecipe,
  callMcpTool: callMcpToolApi,
};

export interface DirectorHostDeps {
  projectDir: string;
  initialProject: Project;
  /** Returns the current live project if it still matches `projectDir`, or null if switched. */
  getLiveProject: () => Project | null;
  persistProject: (next: Project, recordHistory?: boolean) => Promise<unknown>;
  flushProjectSaves: () => Promise<void>;
  mergeTranscriptIntoProject: (live: Project, updatedAsset: MediaAsset) => Project;
  appendAsset: (assets: MediaAsset[], asset: MediaAsset) => MediaAsset[];
  appendAssets: (assets: MediaAsset[], incoming: ReadonlyArray<MediaAsset>) => MediaAsset[];
  discardSourcedAsset: (assetId: string) => Promise<Project | null>;
  aiConfig: OpenAiConfig;
  aiConnected: boolean;
  signal: AbortSignal;
  briefContext: string;
  sourcingPolicy: AppSettings["director"]["onlineSourcing"];
  audioSettings: AppSettings["audio"];
  integrations: AppSettings["integrations"];
  connectors: ConnectorConfig[];
  progress: {
    step: (label: string) => void;
    reasoning: (text: string) => void;
  };
  captureCompositedFrames?: (tl: Timeline, timestamps: number[]) => Promise<RenderedFrameSample[]>;
  runVisualDailiesIndexing?: (params: {
    baseProject: Project;
    assetIds?: string[];
    includeKeyframes: boolean;
    signal: AbortSignal;
    onProgress: (label: string) => void;
  }) => ReturnType<NonNullable<DirectorHostHooks["indexProjectMedia"]>>;
  api?: Partial<DirectorHostApi>;
}

/**
 * Builds the `DirectorHostHooks` object for a single Director turn:
 * Source Monitor inspection, transcription + repeated-take grouping, data/local file I/O,
 * TTS/SFX synthesis, online media scouting, and MCP tool calls.
 * Extracted from App.tsx so every hook is concise, isolated, and unit-testable.
 */
export function createDirectorHostHooks(deps: DirectorHostDeps): DirectorHostHooks {
  const api: DirectorHostApi = { ...DEFAULT_HOST_API, ...(deps.api ?? {}) };
  const currentProjectOrFallback = () => deps.getLiveProject() ?? deps.initialProject;

  return {
    captureFrames: deps.captureCompositedFrames,
    indexProjectMedia:
      deps.aiConnected && deps.runVisualDailiesIndexing
        ? async ({ assetIds, includeKeyframes = true }) =>
            deps.runVisualDailiesIndexing!({
              baseProject: currentProjectOrFallback(),
              assetIds,
              includeKeyframes,
              signal: deps.signal,
              onProgress: deps.progress.step,
            })
        : undefined,
    inspectAssetFrames: async ({ assetId, startSec = 0, endSec = 0, count = 6 }) => {
      const curProj = currentProjectOrFallback();
      const asset = curProj.assets.find((a) => a.id === assetId);
      if (!asset) return null;
      deps.progress.step(
        `Source Monitor: inspecting ${asset.id}${endSec > startSec ? ` (${startSec.toFixed(1)}s–${endSec.toFixed(1)}s)` : ""}...`
      );
      if (asset.kind === "photo") {
        const srcThumb = asset.thumb_path || asset.proxy_path;
        if (!srcThumb) return null;
        const b64 = await api.readThumbBase64(srcThumb);
        return {
          dataUrl: `data:image/jpeg;base64,${b64}`,
          timestamps: [0],
          label: `Source Monitor: ${asset.id} (${asset.filename})`,
        };
      }
      const cs = await api.buildAssetContactSheet({
        projectDir: deps.projectDir,
        assetId: asset.id,
        startSec,
        endSec,
        count,
      });
      if (!cs.ok || !cs.base64) return null;
      return {
        dataUrl: `data:image/jpeg;base64,${cs.base64}`,
        timestamps: cs.timestamps,
        label: `Source Monitor: ${asset.id} (${asset.filename}) [${cs.timestamps.map((t) => `${t.toFixed(1)}s`).join(", ")}]`,
      };
    },
    transcribeAssets: async ({ assetIds }) => {
      let curProj = currentProjectOrFallback();
      const allowed = assetIds && assetIds.length > 0 ? new Set(assetIds) : null;
      const candidates = curProj.assets.filter((a) => {
        if (a.kind !== "video" && a.kind !== "audio") return false;
        if (!a.has_audio || a.signals.culled) return false;
        if (allowed) return allowed.has(a.id);
        if (a.signals.transcript && a.signals.transcript.trim().length > 0) return false;
        if (a.attribution && a.kind === "video") return false;
        return a.signals.audio_class === "speech" || a.signals.speech_segments.length > 0;
      });
      let transcribedCount = 0;
      for (let i = 0; i < candidates.length; i++) {
        if (deps.signal.aborted) break;
        if (!deps.getLiveProject()) break;
        const target = candidates[i]!;
        deps.progress.step(`Transcribing ${target.id} (${i + 1}/${candidates.length})...`);
        try {
          const tr = await api.transcribeAsset({
            projectDir: deps.projectDir,
            assetId: target.id,
            openaiBaseUrl: deps.aiConfig.baseUrl,
            openaiApiKey: deps.aiConfig.apiKey,
            model: deps.aiConfig.model,
          });
          const liveProj = deps.getLiveProject();
          if (!liveProj) break;
          const updatedAsset =
            tr.asset ?? tr.project?.assets.find((a) => a.id === target.id) ?? null;
          if (updatedAsset) {
            curProj = deps.mergeTranscriptIntoProject(liveProj, updatedAsset);
            transcribedCount += 1;
            await deps.persistProject(curProj, false);
          }
        } catch {
          // skip clips that fail transcription cleanly
        }
      }
      const liveAfter = deps.getLiveProject();
      if (!liveAfter) {
        return {
          project: curProj,
          transcribedCount,
          summary: "Transcription stopped because the active project changed.",
        };
      }
      curProj = liveAfter;
      const takeGroups = detectRepeatedTakeGroups(curProj.assets);
      if (takeGroups.size > 0) {
        curProj = {
          ...curProj,
          assets: curProj.assets.map((a) => {
            const tg = takeGroups.get(a.id);
            return tg ? { ...a, signals: { ...a.signals, take_group: tg } } : a;
          }),
        };
        await deps.persistProject(curProj, false);
      }
      return {
        project: curProj,
        transcribedCount,
        summary:
          transcribedCount === 0
            ? "No untranscribed speech clips found."
            : `Transcribed ${transcribedCount} clip(s)${takeGroups.size > 0 ? ` and grouped ${takeGroups.size} repeated takes` : ""}.`,
      };
    },
    readDataAsset: async ({ assetId, startLine, limit, query, parseSubtitles }) =>
      api.readProjectDataAsset({
        projectDir: deps.projectDir,
        assetId,
        startLine,
        limit,
        query,
        parseSubtitles,
      }),
    browseLocalFolder: async ({ dirPath }) => {
      deps.progress.step(`Browsing local folder ${dirPath}...`);
      return api.browseLocalFolder({ dirPath });
    },
    importLocalMedia: async ({ paths }) => {
      deps.progress.step(`Importing ${paths.length} local file${paths.length === 1 ? "" : "s"}...`);
      await deps.flushProjectSaves();
      const res = await api.importLocalMediaPaths({
        projectDir: deps.projectDir,
        paths,
      });
      const liveProj = deps.getLiveProject();
      if (!liveProj) return res;
      const merged: Project = {
        ...liveProj,
        assets: deps.appendAssets(liveProj.assets, res.assets ?? []),
      };
      await deps.persistProject(merged, false);
      return { ...res, project: merged };
    },
    synthesizeVoiceover: async (voReq) => {
      const ttsCfg = getActiveTtsConfig(deps.audioSettings);
      const resolvedVoice = voReq.voice && voReq.voice !== "auto" ? voReq.voice : ttsCfg.voice;
      const resolvedSpeed =
        typeof voReq.speed === "number" && voReq.speed !== 1.0 ? voReq.speed : ttsCfg.speed;
      const ttsOut = await api.synthesizeVoiceover({
        projectDir: deps.projectDir,
        segments: voReq.segments,
        provider: ttsCfg.provider,
        baseUrl: ttsCfg.baseUrl,
        apiKey: ttsCfg.apiKey,
        model: ttsCfg.model,
        voice: resolvedVoice,
        style: ttsCfg.style,
        speed: resolvedSpeed,
      });
      if (!ttsOut.ok || !ttsOut.asset) return null;
      const liveProj = deps.getLiveProject();
      const mergedProj = liveProj
        ? { ...liveProj, assets: deps.appendAsset(liveProj.assets, ttsOut.asset) }
        : ttsOut.project;
      return {
        project: mergedProj,
        asset: ttsOut.asset,
        cues: ttsOut.cues ?? [],
        total_duration_sec: ttsOut.total_duration_sec,
      };
    },
    synthesizeSfx: async (sfxReq) => {
      const sfxOut = await api.synthesizeSfx({
        projectDir: deps.projectDir,
        name: sfxReq.name,
        durationSec: sfxReq.duration_sec,
        roomReverb: sfxReq.room_reverb,
        cues: sfxReq.cues as Parameters<typeof synthesizeSfx>[0]["cues"],
      });
      if (!sfxOut.ok || !sfxOut.asset) return null;
      const liveProj = deps.getLiveProject();
      const mergedProj = liveProj
        ? { ...liveProj, assets: deps.appendAsset(liveProj.assets, sfxOut.asset) }
        : sfxOut.project;
      return {
        project: mergedProj,
        asset: sfxOut.asset,
        duration_sec: sfxOut.duration_sec,
        cue_count: sfxOut.cue_count,
      };
    },
    scoutMedia:
      deps.sourcingPolicy !== "local_only"
        ? createScoutMediaHost({
            projectDir: deps.projectDir,
            aiConfig: deps.aiConfig,
            aiConnected: deps.aiConnected,
            signal: deps.signal,
            briefContext: deps.briefContext,
            progress: deps.progress,
            api: {
              searchOnlineResources: api.searchOnlineResources,
              fetchCandidateThumbnails: api.fetchCandidateThumbnails,
              importOnlineResource: api.importOnlineResource,
              readThumbBase64: api.readThumbBase64,
            },
            isStale: () => !deps.getLiveProject(),
            initialProject: currentProjectOrFallback(),
            pexelsKey: deps.integrations.pexelsApiKey || "",
            pixabayKey: deps.integrations.pixabayApiKey || "",
            commitAsset: async (asset) => {
              const live = deps.getLiveProject();
              if (!live) return null;
              const next = { ...live, assets: deps.appendAsset(live.assets, asset) };
              await deps.persistProject(next, false);
              return next;
            },
            discardAsset: deps.discardSourcedAsset,
          })
        : undefined,
    analyzeReferenceVideo: async ({ filePath, maxFrames }) => {
      deps.progress.step(`Analyzing reference video style: ${filePath}...`);
      const out = await api.analyzeLocalReferenceVideo({
        filePath,
        projectDir: deps.projectDir,
        maxFrames,
      });
      if (!out?.ok || !out.fingerprint) return null;
      return {
        fingerprint: out.fingerprint,
        contactSheetDataUrl: out.contactSheetDataUrl ?? null,
      };
    },
    listStyleRecipes: async () => {
      deps.progress.step("Loading saved style blueprints...");
      return api.listStyleRecipes();
    },
    saveStyleRecipe: async (recipe) => {
      deps.progress.step(`Saving style blueprint "${recipe.name}"...`);
      return api.saveStyleRecipe(recipe);
    },
    mcpConnectors: deps.connectors,
    callMcpTool: async (conn, toolName, args) => {
      const out = await api.callMcpTool({
        mcpUrl: conn.mcpUrl,
        toolName,
        args,
        authToken: conn.authToken,
      });
      if (!out.ok) throw new Error(out.error || `MCP tool ${toolName} failed`);
      return out.result;
    },
  };
}
