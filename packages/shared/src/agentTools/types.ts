import type { VoiceoverRequest } from "../agent";
import type {
  AudioClip,
  ClarifyQuestion,
  ConnectorConfig,
  DirectionProposal,
  HighlightCandidate,
  LintReport,
  MediaAsset,
  Project,
  ReferenceVideoFingerprint,
  RenderedFrameSample,
  SourcedResourceSummary,
  SpatialPin,
  StyleBlueprint,
  Timeline,
} from "../types";

export interface ScoutMediaTaskInput {
  kind: "audio_bgm" | "audio_sfx" | "video" | "photo";
  query: string;
  role: string;
  orientation?: "landscape" | "portrait";
  /** "named_subject" preserves exact entity names verbatim (games, films, products, specific places/events) without stock B-roll suffixes; "stock_broll" searches generic scenic/lifestyle stock. */
  search_mode?: "stock_broll" | "named_subject";
}

export interface DirectorHostHooks {
  /** Run deterministic Rust/local linter (optionally with autofix) on the working timeline. */
  runLinter?: (
    timeline: Timeline,
    autofix: boolean
  ) => Promise<{ timeline: Timeline; report: LintReport }>;
  /** Render & capture up to 4 live preview frames at specific timestamps so the Director can see pixels mid-turn. */
  captureFrames?: (
    timeline: Timeline,
    timestamps: number[]
  ) => Promise<RenderedFrameSample[]>;
  /** Synthesize spoken voiceover (TTS) onto track A1 VO and measure exact cue timings. */
  synthesizeVoiceover?: (req: VoiceoverRequest) => Promise<{
    project: Project;
    asset: MediaAsset;
    cues: Array<{ text: string; start_sec: number; end_sec: number; duration_sec?: number }>;
    total_duration_sec: number;
  } | null>;
  /** Synthesize a frame-accurate procedural Motion-SFX / Foley WAV stem onto Track A3+. */
  synthesizeSfx?: (req: {
    name?: string;
    duration_sec?: number;
    room_reverb?: number;
    cues: Array<{
      time_sec: number;
      kind: string;
      pitch?: number;
      gain?: number;
      duration_sec?: number;
      pan?: number;
    }>;
  }) => Promise<{
    project: Project;
    asset: MediaAsset;
    duration_sec: number;
    cue_count: number;
  } | null>;
  /** On-demand visual dailies indexing of unindexed photos/videos via contact sheets & film grammar. */
  indexProjectMedia?: (opts: {
    assetIds?: string[];
    includeKeyframes?: boolean;
  }) => Promise<{
    project: Project;
    captionedCount: number;
    keyframedVideosCount: number;
    summary: string;
  }>;
  /** Source Monitor: capture a crisp timestamped contact sheet (or full photo) of a raw Media Bin asset BEFORE placing it. */
  inspectAssetFrames?: (opts: {
    assetId: string;
    startSec?: number;
    endSec?: number;
    count?: number;
  }) => Promise<{
    dataUrl: string;
    timestamps: number[];
    label: string;
  } | null>;
  /** Batch speech transcription on speech-bearing raw clips + automatic repeated-take grouping. */
  transcribeAssets?: (opts: {
    assetIds?: string[];
  }) => Promise<{
    project: Project;
    transcribedCount: number;
    summary: string;
  }>;
  /** Read, search, paginate, or parse subtitles from a full local data/document asset (CSV/MD/PDF/DOCX/SRT/VTT). */
  readDataAsset?: (opts: {
    assetId: string;
    startLine?: number;
    limit?: number;
    query?: string;
    parseSubtitles?: boolean;
  }) => Promise<{
    ok: boolean;
    filename: string;
    totalLines: number;
    startLine: number;
    endLine: number;
    content: string;
    matchedLines?: number;
    cues?: Array<{ start: number; end: number; text: string }>;
  }>;
  /** Read-only listing of supported media/data files in a user-named local folder (blocks sensitive OS/key dirs). */
  browseLocalFolder?: (opts: {
    dirPath: string;
  }) => Promise<{
    ok: boolean;
    dirPath: string;
    files: Array<{ name: string; path: string; kind: string; sizeBytes: number; mtimeIso?: string }>;
    truncated?: boolean;
  }>;
  /** Import specific user-requested local files into the active project via unified Rust ingestion. */
  importLocalMedia?: (opts: {
    paths: string[];
  }) => Promise<{
    ok: boolean;
    project: Project;
    assets: MediaAsset[];
  }>;
  /** Search and import verified royalty-free online media into the project's Media Bin. */
  scoutMedia?: (tasks: ScoutMediaTaskInput[]) => Promise<{
    project: Project;
    imported: SourcedResourceSummary[];
    notes: string[];
    error?: string;
  }>;
  /** Extract objective pacing, visual, color, and audio metrics + contact sheet from a reference video file. */
  analyzeReferenceVideo?: (opts: {
    filePath: string;
    maxFrames?: number;
  }) => Promise<{
    fingerprint: ReferenceVideoFingerprint;
    contactSheetDataUrl?: string | null;
  } | null>;
  /** List saved reusable style blueprints/recipes from local storage. */
  listStyleRecipes?: () => Promise<StyleBlueprint[]>;
  /** Persist a reusable style blueprint/recipe to local storage. */
  saveStyleRecipe?: (recipe: StyleBlueprint) => Promise<StyleBlueprint | null>;
  /** Invoke a tool on a connected Streamable HTTP MCP server. */
  callMcpTool?: (
    connector: ConnectorConfig,
    toolName: string,
    args: Record<string, unknown>
  ) => Promise<unknown>;
  /** Currently connected & enabled MCP connectors whose tools should be exposed to the Director. */
  mcpConnectors?: ConnectorConfig[];
}

export interface DirectorToolLogEntry {
  name: string;
  label: string;
  ok: boolean;
  summary: string;
  durationMs: number;
  /** True when this specific tool invocation was purely read-only (no timeline/project mutations). */
  readOnly?: boolean;
}

export interface DirectorToolContext {
  project: Project;
  timeline: Timeline;
  activePin?: SpatialPin | null;
  allowDialogue: boolean;
  hosts?: DirectorHostHooks;
  /** Captured side-channel payloads returned to the UI */
  clarify?: ClarifyQuestion[];
  clarifyReply?: string;
  proposal?: DirectionProposal;
  proposalReply?: string;
  highlights?: HighlightCandidate[];
  sourcedResources: SourcedResourceSummary[];
  lockedVo?: {
    clip: AudioClip;
    cues: Array<{ text: string; start_sec: number; end_sec: number; duration_sec?: number }>;
    totalSec: number;
  };
  branchForked?: string;
  /** Cached fingerprint from the most recent analyze_reference_video call in this session */
  lastReferenceFingerprint?: ReferenceVideoFingerprint | null;
  /** Frames captured mid-turn via inspect_preview_frames (injected as multimodal follow-up images) */
  pendingVisualFrames: RenderedFrameSample[];
  toolLog: DirectorToolLogEntry[];
}

export interface ToolExecutionResult {
  ok: boolean;
  label: string;
  summary: string;
  data: Record<string, unknown>;
  /** If true, the Director loop should stop immediately (e.g., clarify or propose returned to user) */
  terminateLoop?: boolean;
  /** Optional images to attach on the next LLM turn (from inspect_preview_frames / inspect_asset_frames / reference contact sheets) */
  frames?: RenderedFrameSample[];
  /** True when this specific tool invocation was purely read-only (no timeline/project mutations). */
  readOnly?: boolean;
}

