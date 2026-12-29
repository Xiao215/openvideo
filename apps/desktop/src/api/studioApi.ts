import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  sanitizeSessionMemory,
  type AgentMessage,
  type AgentThinkingStep,
  type AppSettings,
  type ConnectorConfig,
  type LintReport,
  type MediaAsset,
  type Project,
  type ProjectSettingsOverride,
  type ReferenceVideoFingerprint,
  type ResourceCandidate,
  type SessionMemory,
  type StyleBlueprint,
  type UpdateChannel,
} from "@video-editor/shared";

function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

export function isDesktopApp(): boolean {
  return isTauri();
}

export async function pickFolderDialog(title = "Select Media Folder"): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  return typeof selected === "string" ? selected : null;
}

const LOCAL_BRIDGE_ORIGIN = "http://127.0.0.1:4242";

function apiUrl(path: string): string {
  return isTauri() ? `${LOCAL_BRIDGE_ORIGIN}${path}` : path;
}

export function mediaUrl(filePath: string): string {
  if (!filePath) return "";
  if (isTauri()) {
    return convertFileSrc(filePath);
  }
  return `/api/media?path=${encodeURIComponent(filePath)}`;
}

export function downloadMediaUrl(filePath: string): string {
  const url = mediaUrl(filePath);
  if (!url) return "";
  if (
    isTauri() ||
    url.startsWith("asset:") ||
    url.startsWith("tauri:") ||
    url.startsWith("http://asset.localhost") ||
    url.startsWith("https://asset.localhost")
  ) {
    return url;
  }
  return `${url}${url.includes("?") ? "&" : "?"}download=1`;
}

async function readJsonResponse<T>(res: Response): Promise<T> {
  const rawText = await res.text();
  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const serverErr =
      parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : "";
    const trimmed = rawText.trim();
    const textHint = trimmed && !trimmed.startsWith("<") ? trimmed.slice(0, 180) : "";
    const statusLabel = `${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
    throw new Error(serverErr || textHint || `Request failed (${statusLabel})`);
  }
  if (parsed === null && rawText.trim()) {
    throw new Error(`Unexpected non-JSON response (${res.status})`);
  }
  return (parsed ?? {}) as T;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(apiUrl(url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readJsonResponse<T>(res);
}

export interface ProjectSummary {
  name: string;
  projectDir: string;
  assetCount: number;
  clipCount?: number;
  overlayCount?: number;
  hasPoster?: boolean;
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: number;
  branchCount?: number;
  updatedAt?: number;
  thumbPath?: string | null;
  thumbUpdatedAt?: number;
}

export async function getHealth(): Promise<{
  ok: boolean;
  defaultProjectDir: string | null;
  projects?: ProjectSummary[];
  ffmpegAvailable?: boolean;
  ytDlpAvailable?: boolean;
}> {
  if (isTauri()) {
    return invoke<{
      ok: boolean;
      defaultProjectDir: string | null;
      projects: ProjectSummary[];
      ffmpegAvailable: boolean;
      ytDlpAvailable: boolean;
    }>("get_health");
  }
  const res = await fetch("/api/health");
  return readJsonResponse<{
    ok: boolean;
    defaultProjectDir: string | null;
    projects?: ProjectSummary[];
    ffmpegAvailable?: boolean;
    ytDlpAvailable?: boolean;
  }>(res);
}

export async function indexFolder(params: {
  rootDir: string;
  projectDir?: string;
  name?: string;
  minName?: string;
  maxFiles?: number;
  width?: number;
  height?: number;
  fps?: number;
}): Promise<Project> {
  if (isTauri()) {
    return invoke<Project>("index_folder", {
      rootDir: params.rootDir,
      projectDir: params.projectDir ?? null,
      name: params.name ?? null,
      minName: params.minName ?? null,
      maxFiles: params.maxFiles ?? null,
      width: params.width ?? null,
      height: params.height ?? null,
      fps: params.fps ?? null,
    });
  }
  return postJson<Project>("/api/index", params);
}

export async function createBlankProject(params: {
  name?: string;
  width?: number;
  height?: number;
  fps?: number;
}): Promise<Project> {
  if (isTauri()) {
    return invoke<Project>("create_blank_project", {
      name: params.name ?? null,
      width: params.width ?? null,
      height: params.height ?? null,
      fps: params.fps ?? null,
    });
  }
  return postJson<Project>("/api/project/create-blank", params);
}

export async function loadProject(projectDir: string): Promise<Project> {
  if (isTauri()) {
    return invoke<Project>("open_project", { projectDir });
  }
  return postJson<Project>("/api/project/load", { projectDir });
}

export async function saveProject(project: Project): Promise<void> {
  if (isTauri()) {
    await invoke("write_project", { project });
    return;
  }
  await postJson("/api/project/save", { project });
}

export async function renameProject(
  projectDir: string,
  name: string
): Promise<Project> {
  if (isTauri()) {
    return invoke<Project>("rename_project", { projectDir, name });
  }
  const res = await postJson<{ ok: boolean; project: Project }>("/api/project/rename", {
    projectDir,
    name,
  });
  return res.project;
}

export async function duplicateProject(
  projectDir: string,
  name?: string
): Promise<Project> {
  if (isTauri()) {
    return invoke<Project>("duplicate_project", { projectDir, name: name ?? null });
  }
  const res = await postJson<{ ok: boolean; project: Project }>("/api/project/duplicate", {
    projectDir,
    name,
  });
  return res.project;
}

export async function deleteProject(projectDir: string): Promise<void> {
  if (isTauri()) {
    await invoke("delete_project", { projectDir });
    return;
  }
  await postJson("/api/project/delete", { projectDir });
}

export async function addAudioUrl(
  projectDir: string,
  url: string
): Promise<MediaAsset> {
  if (isTauri()) {
    return invoke<MediaAsset>("add_audio_url", { projectDir, url });
  }
  return postJson<MediaAsset>("/api/audio/url", { projectDir, url });
}

export async function addAudioFile(
  projectDir: string,
  filePath: string
): Promise<MediaAsset> {
  if (isTauri()) {
    return invoke<MediaAsset>("add_audio_file", { projectDir, filePath });
  }
  return postJson<MediaAsset>("/api/audio/file", { projectDir, filePath });
}

export async function lintAndFixProject(
  projectDir: string,
  autofix: boolean
): Promise<{ project: Project; report: LintReport }> {
  if (isTauri()) {
    const [project, report] = await invoke<[Project, LintReport]>("lint_and_fix", {
      projectDir,
      autofix,
    });
    return { project, report };
  }
  return postJson<{ project: Project; report: LintReport }>("/api/lint", {
    projectDir,
    autofix,
  });
}

export interface RenderProgressEvent {
  status?: "running" | "done" | "error";
  percent: number;
  stage: string;
  detail?: string;
  elapsedSec?: number;
  etaSec?: number | null;
}

export async function renderMp4(params: {
  projectDir: string;
  outPath?: string;
  exportDir?: string;
  fileName?: string;
  crf?: number;
  duckMultiplier?: number;
  audioMasterLoudnorm?: boolean;
  onProgress?: (ev: RenderProgressEvent) => void;
}): Promise<{ ok: boolean; output: string; duration_sec?: number }> {
  const { onProgress, ...payload } = params;
  // In Tauri desktop builds, prefer the local OpenVideo render server whenever running so
  // custom_canvas / MOGRTs / pure-motion timelines / live progress / exportDir all work identically;
  // fall back seamlessly to direct Rust `render_mp4` when offline/standalone!
  if (isTauri()) {
    let sidecarReady = false;
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 350);
      const probe = await fetch(apiUrl("/api/health"), { signal: ac.signal });
      clearTimeout(t);
      sidecarReady = probe.ok;
    } catch {
      sidecarReady = false;
    }
    if (!sidecarReady) {
      onProgress?.({
        status: "running",
        percent: 0,
        stage: "Rendering MP4 via video-cli…",
        detail: "Encoding timeline & audio mix",
        etaSec: null,
      });
      const resolvedDir = payload.exportDir?.trim()
        ? payload.exportDir.trim().replace(/\/+$/, "")
        : `${payload.projectDir}/exports`;
      const rawName = (payload.fileName?.trim() || "cut.mp4").replace(/[\\/]+/g, "_");
      const safeName = /\.mp4$/i.test(rawName) ? rawName : `${rawName}.mp4`;
      const output = await invoke<string>("render_mp4", {
        projectDir: payload.projectDir,
        outPath: payload.outPath || `${resolvedDir}/${safeName}`,
        crf: payload.crf ?? 19,
        audioMasterLoudnorm: payload.audioMasterLoudnorm ?? true,
        duckMultiplier: payload.duckMultiplier ?? null,
      });
      onProgress?.({ status: "done", percent: 100, stage: "Export complete", etaSec: 0 });
      return { ok: true, output };
    }
  }

  const renderId = `rnd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  if (onProgress) {
    const poll = async () => {
      if (stopped) return;
      try {
        const res = await fetch(apiUrl(`/api/render/progress?id=${encodeURIComponent(renderId)}`));
        if (!res.ok || stopped) return;
        const data = (await res.json()) as RenderProgressEvent & { found?: boolean };
        if (data.found) {
          onProgress({
            status: data.status,
            percent: Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0))),
            stage: data.stage || "Rendering…",
            detail: data.detail || "",
            elapsedSec: data.elapsedSec,
            etaSec: data.etaSec ?? null,
          });
        }
      } catch {
        // Non-fatal transient poll error
      }
    };
    timer = setInterval(() => void poll(), 450);
  }
  try {
    const res = await postJson<{ ok: boolean; output: string; duration_sec?: number }>("/api/render", {
      ...payload,
      renderId,
    });
    onProgress?.({ status: "done", percent: 100, stage: "Export complete", etaSec: 0 });
    return res;
  } finally {
    stopped = true;
    if (timer) clearInterval(timer);
  }
}

export async function exportFcpxml(params: {
  projectDir: string;
  outPath?: string;
  exportDir?: string;
}): Promise<{ ok: boolean; output: string }> {
  if (isTauri()) {
    const resolvedDir = params.exportDir?.trim()
      ? params.exportDir.trim().replace(/[\\/]+$/, "")
      : `${params.projectDir.replace(/[\\/]+$/, "")}/exports`;
    const output = await invoke<string>("export_xml", {
      projectDir: params.projectDir,
      outPath: params.outPath?.trim() || `${resolvedDir}/cut_${Date.now()}.fcpxml`,
    });
    return { ok: true, output };
  }
  return postJson("/api/export-fcpxml", params);
}

export async function readThumbBase64(thumbPath: string): Promise<string> {
  if (isTauri()) {
    return invoke<string>("read_file_base64", { path: thumbPath });
  }
  const res = await fetch(
    `/api/thumb-base64?path=${encodeURIComponent(thumbPath)}`
  );
  if (!res.ok) throw new Error("Failed to read thumbnail");
  const data = (await res.json()) as { base64: string };
  return data.base64;
}

export async function buildAssetContactSheet(params: {
  projectDir: string;
  assetId: string;
  startSec?: number;
  endSec?: number;
  count?: number;
}): Promise<{ ok: boolean; base64: string; timestamps: number[]; width?: number; height?: number }> {
  if (isTauri()) {
    return invoke<{
      ok: boolean;
      base64: string;
      timestamps: number[];
      width?: number;
      height?: number;
    }>("build_asset_contact_sheet", {
      projectDir: params.projectDir,
      assetId: params.assetId,
      startSec: params.startSec ?? 0,
      endSec: params.endSec ?? 0,
      count: params.count ?? 6,
    });
  }
  return postJson("/api/media/contact-sheet", params);
}

export async function readProjectDataAsset(params: {
  projectDir: string;
  assetId: string;
  startLine?: number;
  limit?: number;
  query?: string;
  parseSubtitles?: boolean;
}): Promise<{
  ok: boolean;
  filename: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  content: string;
  matchedLines?: number;
  cues?: Array<{ start: number; end: number; text: string }>;
}> {
  if (isTauri()) {
    return invoke("read_project_data_asset", {
      projectDir: params.projectDir,
      assetId: params.assetId,
      startLine: params.startLine ?? 1,
      limit: params.limit ?? 120,
      query: params.query ?? null,
      parseSubtitles: params.parseSubtitles ?? null,
    });
  }
  return postJson("/api/project/read-data-asset", params);
}

export async function browseLocalFolder(params: {
  dirPath: string;
}): Promise<{
  ok: boolean;
  dirPath: string;
  files: Array<{ name: string; path: string; kind: string; sizeBytes: number; mtimeIso?: string }>;
  truncated?: boolean;
}> {
  if (isTauri()) {
    return invoke("browse_local_folder", { dirPath: params.dirPath });
  }
  return postJson("/api/local/browse-folder", params);
}

export async function importLocalMediaPaths(params: {
  projectDir: string;
  paths: string[];
}): Promise<{ ok: boolean; assets: MediaAsset[]; project: Project }> {
  if (isTauri()) {
    return importProjectFilePaths(params);
  }
  return postJson("/api/project/import-local-media", params);
}

export async function uploadProjectFile(params: {
  projectDir: string;
  filename: string;
  mimeType: string;
  base64: string;
  width?: number;
  height?: number;
}): Promise<{ ok: boolean; asset: MediaAsset; project: Project; textExcerpt?: string }> {
  if (isTauri()) {
    return invoke<{ ok: boolean; asset: MediaAsset; project: Project; textExcerpt?: string }>(
      "upload_project_file",
      {
        projectDir: params.projectDir,
        filename: params.filename,
        mimeType: params.mimeType,
        base64Data: params.base64,
      }
    );
  }
  return postJson("/api/project/upload", params);
}

async function readFileAsBase64(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      resolve(raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw);
    };
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export async function uploadProjectFileRaw(
  projectDir: string,
  file: File
): Promise<{ ok: boolean; asset: MediaAsset; project: Project; textExcerpt?: string }> {
  if (isTauri()) {
    const base64 = await readFileAsBase64(file);
    return uploadProjectFile({
      projectDir,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      base64,
    });
  }
  const qs = new URLSearchParams({
    projectDir,
    fileName: file.name,
  });
  if (file.type) {
    qs.set("mimeType", file.type);
  }
  const res = await fetch(apiUrl(`/api/project/upload-raw?${qs.toString()}`), {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-OpenVideo-Upload": "1",
    },
    body: file,
  });
  if (res.status === 404) {
    const base64 = await readFileAsBase64(file);
    return uploadProjectFile({
      projectDir,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      base64,
    });
  }
  return readJsonResponse<{ ok: boolean; asset: MediaAsset; project: Project; textExcerpt?: string }>(
    res
  );
}

export async function importProjectFilePaths(params: {
  projectDir: string;
  paths: string[];
}): Promise<{ ok: boolean; assets: MediaAsset[]; project: Project }> {
  if (isTauri()) {
    return invoke<{ ok: boolean; assets: MediaAsset[]; project: Project }>(
      "import_project_paths",
      {
        projectDir: params.projectDir,
        paths: params.paths,
      }
    );
  }
  throw new Error("Native path import is only available in the desktop app");
}

export interface GoogleOAuthStatus {
  configured: boolean;
  clientIdPreview: string;
  redirectUri: string;
}

export async function listConnectors(): Promise<ConnectorConfig[]> {
  if (isTauri()) return [];
  const res = await fetch("/api/connectors");
  if (!res.ok) return [];
  const data = (await res.json()) as { connectors?: ConnectorConfig[] };
  return data.connectors ?? [];
}

export async function getConnectorsState(): Promise<{
  connectors: ConnectorConfig[];
  googleOAuth: GoogleOAuthStatus;
}> {
  if (isTauri()) {
    return {
      connectors: [],
      googleOAuth: {
        configured: false,
        clientIdPreview: "",
        redirectUri: "http://127.0.0.1:4242/api/oauth/google/callback",
      },
    };
  }
  const res = await fetch("/api/connectors");
  if (!res.ok) throw new Error("Failed to load connectors");
  return res.json();
}

export async function startGoogleOAuth(kind: "gdrive" | "gmail"): Promise<{
  needsSetup: boolean;
  authUrl?: string;
  redirectUri: string;
}> {
  return postJson("/api/oauth/google/start", { kind });
}

export async function saveGoogleOAuthConfig(params: {
  clientId: string;
  clientSecret?: string;
}): Promise<{ ok: boolean; configured: boolean; redirectUri: string }> {
  return postJson("/api/oauth/google/config", params);
}

export async function disconnectGoogleOAuth(
  kind: "gdrive" | "gmail"
): Promise<{ ok: boolean; connectors: ConnectorConfig[] }> {
  return postJson("/api/oauth/google/disconnect", { kind });
}

export async function saveConnectors(connectors: ConnectorConfig[]): Promise<ConnectorConfig[]> {
  const data = await postJson<{ ok: boolean; connectors: ConnectorConfig[] }>(
    "/api/connectors/save",
    { connectors }
  );
  return data.connectors;
}

export async function testMcpConnection(params: {
  mcpUrl: string;
  authToken?: string;
}): Promise<{
  ok: boolean;
  serverInfo?: { name?: string; version?: string } | null;
  tools: Array<{ name: string; description: string }>;
}> {
  return postJson("/api/mcp/test", params);
}

export async function callMcpToolApi(params: {
  mcpUrl: string;
  toolName: string;
  args?: Record<string, unknown>;
  authToken?: string;
}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return postJson("/api/mcp/call", params);
}

export async function importFromConnector(params: {
  kind: "gdrive" | "gmail";
  query: string;
  mcpUrl?: string;
  authToken?: string;
  projectDir?: string;
}): Promise<{ ok: boolean; asset?: MediaAsset; project?: Project; content?: string }> {
  const endpoint =
    params.kind === "gmail"
      ? "/api/connectors/gmail/import"
      : "/api/connectors/gdrive/import";
  return postJson(endpoint, params);
}

export interface ReferenceVideoAnalysis {
  ok: boolean;
  url: string;
  title?: string;
  uploader?: string;
  duration_sec?: number;
  tags?: string[];
  chapters?: Array<{ title: string; start_time: number; end_time: number }>;
  description?: string;
  thumbnailDataUrl?: string | null;
  error?: string;
}

export async function analyzeReferenceVideo(url: string): Promise<ReferenceVideoAnalysis> {
  if (isTauri()) {
    return invoke<ReferenceVideoAnalysis>("analyze_reference_video", { url });
  }
  return postJson("/api/reference/analyze", { url });
}

export interface VoiceoverCue {
  text: string;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

export interface ProceduralSfxCue {
  time_sec: number;
  kind:
    | "bounce"
    | "boing"
    | "thump"
    | "sub_hit"
    | "pop"
    | "morph"
    | "tick"
    | "click"
    | "key_tap"
    | "ui_click"
    | "whoosh"
    | "wipe"
    | "riser"
    | "swell"
    | "chime"
    | "resolve"
    | "glitch"
    | "shutter"
    | "page_turn"
    | "room_tone";
  pitch?: number;
  gain?: number;
  duration_sec?: number;
  pan?: number;
}

export async function synthesizeSfx(params: {
  projectDir: string;
  name?: string;
  durationSec?: number;
  roomReverb?: number;
  cues: ProceduralSfxCue[];
}): Promise<{
  ok: boolean;
  asset: MediaAsset;
  project: Project;
  duration_sec: number;
  cue_count: number;
}> {
  if (isTauri()) {
    return invoke("synthesize_sfx", {
      projectDir: params.projectDir,
      name: params.name ?? null,
      durationSec: params.durationSec ?? null,
      roomReverb: params.roomReverb ?? null,
      cues: params.cues,
    });
  }
  return postJson("/api/audio/sfx", params);
}

export async function synthesizeVoiceover(params: {
  projectDir: string;
  segments: Array<{ text: string; start_sec?: number; voice?: string }>;
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  style?: string;
  speed?: number;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
}): Promise<{
  ok: boolean;
  asset: MediaAsset;
  project: Project;
  total_duration_sec: number;
  cues: VoiceoverCue[];
}> {
  if (isTauri()) {
    return invoke("synthesize_voiceover", { params });
  }
  return postJson("/api/audio/tts", params);
}

export async function transcribeAsset(params: {
  projectDir: string;
  assetId: string;
  scriptText?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  model?: string;
}): Promise<{
  ok: boolean;
  needsScript?: boolean;
  engine: string;
  text: string;
  words: Array<{ word: string; start: number; end: number; filler?: boolean }>;
  asset: MediaAsset;
  project: Project;
}> {
  if (isTauri()) {
    return invoke("transcribe_asset", { params });
  }
  return postJson("/api/audio/transcribe", params);
}

export function mapSnapshotUrl(
  lat: number,
  lon: number,
  zoom = 11,
  style: "dark" | "voyager" | "light" | "terrain" = "voyager"
): string {
  return apiUrl(
    `/api/map/snapshot?lat=${encodeURIComponent(
      String(lat)
    )}&lon=${encodeURIComponent(String(lon))}&zoom=${encodeURIComponent(
      String(zoom)
    )}&style=${encodeURIComponent(style)}`
  );
}

export async function searchOnlineResources(params: {
  kind: "audio_bgm" | "audio_sfx" | "video" | "photo";
  query: string;
  orientation?: "landscape" | "portrait";
  limit?: number;
  searchMode?: "stock_broll" | "named_subject" | "auto";
  pexelsKey?: string;
  pixabayKey?: string;
}): Promise<{ ok: boolean; query: string; kind: string; searchMode?: string; candidates: ResourceCandidate[] }> {
  if (isTauri()) {
    return invoke("search_online_resources", {
      kind: params.kind,
      query: params.query,
      orientation: params.orientation ?? null,
      limit: params.limit ?? null,
      searchMode: params.searchMode ?? null,
      pexelsKey: params.pexelsKey ?? null,
      pixabayKey: params.pixabayKey ?? null,
    });
  }
  return postJson("/api/resources/search", params);
}

export async function fetchCandidateThumbnails(
  urls: string[]
): Promise<Record<string, string>> {
  const clean = urls.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, 6);
  if (clean.length === 0) return {};
  try {
    if (isTauri()) {
      const res = await invoke<{ ok: boolean; thumbnails?: Record<string, string> }>(
        "fetch_candidate_thumbnails",
        { urls: clean }
      );
      return res?.thumbnails ?? {};
    }
    const res = await postJson<{ ok: boolean; thumbnails?: Record<string, string> }>(
      "/api/resources/thumbnails",
      { urls: clean }
    );
    return res?.thumbnails ?? {};
  } catch {
    return {};
  }
}

export async function importOnlineResource(params: {
  projectDir: string;
  url: string;
  kind?: "auto" | "audio" | "video" | "photo";
  title?: string;
  source?: string;
  creator?: string;
  license?: string;
  pageUrl?: string;
  startSec?: number;
  endSec?: number;
  roleHint?: string;
}): Promise<{ ok: boolean; asset: MediaAsset; project: Project }> {
  if (isTauri()) {
    return invoke("import_online_resource", { params });
  }
  return postJson("/api/resources/import", params);
}

export async function removeProjectAsset(params: {
  projectDir: string;
  assetId: string;
}): Promise<{ ok: boolean; project: Project }> {
  if (isTauri()) {
    return invoke<{ ok: boolean; project: Project }>("remove_project_asset", {
      projectDir: params.projectDir,
      assetId: params.assetId,
    });
  }
  return postJson("/api/project/remove-asset", params);
}

export interface StudioSettingsPayload {
  user: AppSettings | null;
  project: ProjectSettingsOverride | null;
  settingsPath: string;
  projectSettingsPath: string;
}

export async function getStudioSettings(projectDir?: string): Promise<StudioSettingsPayload> {
  if (isTauri()) {
    return invoke<StudioSettingsPayload>("get_studio_settings", {
      projectDir: projectDir ?? null,
    });
  }
  const qs = projectDir ? `?projectDir=${encodeURIComponent(projectDir)}` : "";
  const res = await fetch(apiUrl(`/api/settings${qs}`));
  if (!res.ok) throw new Error("Failed to load settings");
  return res.json();
}

export async function saveStudioSettings(params: {
  user?: AppSettings;
  projectDir?: string;
  project?: ProjectSettingsOverride;
}): Promise<StudioSettingsPayload & { ok: boolean }> {
  if (isTauri()) {
    return invoke<StudioSettingsPayload & { ok: boolean }>("save_studio_settings", {
      user: params.user ?? null,
      projectDir: params.projectDir ?? null,
      project: params.project ?? null,
    });
  }
  return postJson("/api/settings", params);
}

export interface ProjectWorkspaceState {
  messages: AgentMessage[];
  memory: string;
  sessionMemory: SessionMemory;
  memoryPath: string;
}

export function sanitizeMessagesForStorage(messages: AgentMessage[]): AgentMessage[] {
  return messages.slice(-100).map((m) => ({
    ...m,
    attachments: m.attachments?.map((att) =>
      att.dataUrl && att.dataUrl.length > 2048 ? { ...att, dataUrl: undefined } : att
    ),
    visual_review: m.visual_review
      ? {
          ...m.visual_review,
          sampled_frames: (m.visual_review.sampled_frames ?? []).map((f) => ({
            ...f,
            data_url: f.data_url && f.data_url.length > 2048 ? "" : f.data_url,
          })),
        }
      : undefined,
  }));
}

function projectStorageKey(prefix: string, projectDir: string): string {
  return `openvideo.${prefix}.${projectDir}`;
}

export interface ActiveRunSnapshot {
  prompt: string;
  startedAt: number;
  steps: AgentThinkingStep[];
  reasoning?: string;
}

export function saveActiveRunSnapshot(
  projectDir: string | null | undefined,
  snapshot: ActiveRunSnapshot | null
): void {
  if (!projectDir) return;
  try {
    const key = projectStorageKey("activeRun", projectDir);
    if (!snapshot) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(
        key,
        JSON.stringify({
          prompt: snapshot.prompt,
          startedAt: snapshot.startedAt,
          steps: (snapshot.steps ?? []).slice(-24),
          reasoning: snapshot.reasoning ? snapshot.reasoning.slice(-1600) : undefined,
        })
      );
    }
  } catch {
    // ignore storage errors
  }
}

export function loadActiveRunSnapshot(
  projectDir: string | null | undefined
): ActiveRunSnapshot | null {
  if (!projectDir) return null;
  try {
    const raw = localStorage.getItem(projectStorageKey("activeRun", projectDir));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveRunSnapshot> | null;
    if (!parsed || typeof parsed.prompt !== "string" || !parsed.prompt.trim()) return null;
    return {
      prompt: parsed.prompt,
      startedAt: Number(parsed.startedAt) || Date.now(),
      steps: Array.isArray(parsed.steps) ? parsed.steps : [],
      reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Reconcile persisted chat messages on project load/hydration:
 * If a previous generation was cut off mid-flight (page reload, HMR, crash) leaving either an
 * unresolved activeRun snapshot or a dangling trailing user turn with no assistant response,
 * append a clean `run_status: "interrupted"` notice so the user sees what happened and can retry.
 */
export function reconcileInterruptedMessages(
  messages: AgentMessage[],
  activeRun: ActiveRunSnapshot | null
): AgentMessage[] {
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0 && !activeRun) return list;

  const last = list[list.length - 1];
  const hasNewerActiveRun = Boolean(
    activeRun &&
      activeRun.prompt.trim() &&
      (!last || activeRun.startedAt >= last.timestamp)
  );

  // Already reconciled or has an assistant reply and no activeRun matching a newer turn
  if (last && last.role !== "user" && !hasNewerActiveRun) {
    return list;
  }

  const effectiveActiveRun = hasNewerActiveRun ? activeRun : null;
  const promptText = (
    effectiveActiveRun?.prompt ||
    (last?.role === "user" ? last.content : "") ||
    ""
  ).trim();
  if (!promptText) return list;

  const startedAt = effectiveActiveRun?.startedAt ?? last?.timestamp ?? Date.now();
  const normalizedSteps: AgentThinkingStep[] = (effectiveActiveRun?.steps ?? []).map((s) =>
    s.status === "running" ? { ...s, status: "error" as const } : s
  );

  const syntheticUserMsg: AgentMessage | null =
    hasNewerActiveRun && last?.role !== "user"
      ? {
          id: `m-user-recovered-${startedAt}`,
          role: "user",
          content: promptText,
          timestamp: startedAt,
        }
      : null;

  const interruptedNotice: AgentMessage = {
    id: `m-interrupted-${startedAt}`,
    role: "assistant",
    content: "",
    timestamp: Math.max(Date.now(), startedAt + 1),
    run_status: "interrupted",
    retry_prompt: promptText,
    ...(normalizedSteps.length > 0 || effectiveActiveRun?.reasoning
      ? {
          thinking: {
            durationMs: Math.max(100, Date.now() - startedAt),
            steps: normalizedSteps,
            reasoning: effectiveActiveRun?.reasoning || undefined,
          },
        }
      : {}),
  };

  return syntheticUserMsg
    ? [...list, syntheticUserMsg, interruptedNotice]
    : [...list, interruptedNotice];
}

export async function loadProjectWorkspaceState(
  projectDir: string
): Promise<ProjectWorkspaceState> {
  const fallbackMemoryPath = `${projectDir.replace(/\/+$/, "")}/OPENVIDEO.md`;
  let localMessages: AgentMessage[] = [];
  let localMemory = "";
  let localSessionMem = sanitizeSessionMemory(null);
  try {
    const rawChat = localStorage.getItem(projectStorageKey("chat", projectDir));
    if (rawChat) {
      const parsed = JSON.parse(rawChat);
      if (Array.isArray(parsed)) localMessages = parsed as AgentMessage[];
    }
    localMemory = localStorage.getItem(projectStorageKey("memory", projectDir)) || "";
    const rawSm = localStorage.getItem(projectStorageKey("sessionMemory", projectDir));
    if (rawSm) {
      localSessionMem = sanitizeSessionMemory(JSON.parse(rawSm));
    }
  } catch {
    // ignore storage read errors
  }

  try {
    let data: Partial<ProjectWorkspaceState> | null = null;
    if (isTauri()) {
      data = await invoke<Partial<ProjectWorkspaceState>>("load_project_workspace_state", {
        projectDir,
      });
    } else {
      const res = await fetch(
        apiUrl(`/api/project/state?projectDir=${encodeURIComponent(projectDir)}`)
      );
      if (res.ok) {
        data = (await res.json()) as Partial<ProjectWorkspaceState>;
      }
    }
    if (data) {
      const serverMsgs = Array.isArray(data.messages) ? data.messages : [];
      const serverMem = typeof data.memory === "string" ? data.memory : "";
      const serverSm = data.sessionMemory ? sanitizeSessionMemory(data.sessionMemory) : null;
      return {
        messages: serverMsgs.length > 0 ? serverMsgs : localMessages,
        memory: serverMem || localMemory,
        sessionMemory: serverSm && serverSm.updated_at >= localSessionMem.updated_at ? serverSm : localSessionMem,
        memoryPath: data.memoryPath || fallbackMemoryPath,
      };
    }
  } catch {
    // offline / fallback to localStorage
  }
  return {
    messages: localMessages,
    memory: localMemory,
    sessionMemory: localSessionMem,
    memoryPath: fallbackMemoryPath,
  };
}

export async function saveProjectWorkspaceState(
  projectDir: string,
  patch: { messages?: AgentMessage[]; memory?: string; sessionMemory?: SessionMemory }
): Promise<void> {
  const localSanitized = patch.messages ? sanitizeMessagesForStorage(patch.messages) : undefined;
  try {
    if (localSanitized !== undefined) {
      localStorage.setItem(projectStorageKey("chat", projectDir), JSON.stringify(localSanitized));
    }
    if (patch.memory !== undefined) {
      localStorage.setItem(projectStorageKey("memory", projectDir), patch.memory);
    }
    if (patch.sessionMemory !== undefined) {
      localStorage.setItem(
        projectStorageKey("sessionMemory", projectDir),
        JSON.stringify(patch.sessionMemory)
      );
    }
  } catch {
    // ignore localStorage quota errors
  }

  // Send recent visual_review frames intact so the server saves them as lightweight .jpg files on disk!
  const serverMessages = patch.messages
    ? patch.messages.slice(-100).map((m, idx, arr) => {
        const keepReviewThumbs = idx >= arr.length - 12;
        return {
          ...m,
          attachments: m.attachments?.map((att) =>
            att.dataUrl && att.dataUrl.length > 2048 ? { ...att, dataUrl: undefined } : att
          ),
          visual_review: m.visual_review
            ? {
                ...m.visual_review,
                sampled_frames: (m.visual_review.sampled_frames ?? []).map((f) => ({
                  ...f,
                  data_url:
                    !keepReviewThumbs && f.data_url && f.data_url.length > 2048 ? "" : f.data_url,
                })),
              }
            : undefined,
        };
      })
    : undefined;

  try {
    if (isTauri()) {
      await invoke("save_project_workspace_state", {
        projectDir,
        messages: serverMessages ?? null,
        memory: patch.memory ?? null,
        sessionMemory: patch.sessionMemory ?? null,
      });
    } else {
      await postJson("/api/project/state", {
        projectDir,
        ...(serverMessages !== undefined ? { messages: serverMessages } : {}),
        ...(patch.memory !== undefined ? { memory: patch.memory } : {}),
        ...(patch.sessionMemory !== undefined ? { sessionMemory: patch.sessionMemory } : {}),
      });
    }
  } catch {
    // localStorage copy still preserved
  }
}

export async function saveProjectPoster(
  projectDir: string,
  dataUrl: string
): Promise<string | null> {
  if (!projectDir || !dataUrl) return null;
  try {
    if (isTauri()) {
      return await invoke<string>("save_project_poster", { projectDir, dataUrl });
    }
    const res = await postJson<{ ok: boolean; thumbPath?: string }>("/api/project/poster", {
      projectDir,
      dataUrl,
    });
    return res.thumbPath || null;
  } catch {
    // non-fatal: gallery falls back gracefully if poster save fails
    return null;
  }
}

export async function discardEmptyProject(projectDir: string): Promise<boolean> {
  if (!projectDir) return false;
  try {
    if (isTauri()) {
      return await invoke<boolean>("discard_empty_project", { projectDir });
    }
    const res = await postJson<{ ok: boolean; discarded?: boolean }>("/api/project/discard-if-empty", {
      projectDir,
    });
    return Boolean(res.discarded);
  } catch {
    return false;
  }
}

export interface RenderCacheStats {
  totalBytes: number;
  fileCount: number;
  directories: number;
  folders?: string[];
}

export async function getRenderCacheStats(projectDir?: string): Promise<RenderCacheStats> {
  if (isTauri()) {
    try {
      return await invoke<RenderCacheStats>("get_render_cache_stats", {
        projectDir: projectDir ?? null,
      });
    } catch {
      return { totalBytes: 0, fileCount: 0, directories: 0, folders: [] };
    }
  }
  const qs = projectDir ? `?projectDir=${encodeURIComponent(projectDir)}` : "";
  const res = await fetch(apiUrl(`/api/cache/stats${qs}`));
  if (!res.ok) return { totalBytes: 0, fileCount: 0, directories: 0 };
  return res.json();
}

export async function clearRenderCacheApi(projectDir?: string): Promise<{
  ok: boolean;
  freedBytes: number;
  removedFiles: number;
  removedCount?: number;
  stats: RenderCacheStats;
}> {
  if (isTauri()) {
    return invoke<{
      ok: boolean;
      freedBytes: number;
      removedFiles: number;
      removedCount?: number;
      stats: RenderCacheStats;
    }>("clear_render_cache", {
      projectDir: projectDir ?? null,
    });
  }
  return postJson("/api/cache/clear", { projectDir: projectDir ?? "" });
}

export interface TtsProbeResult {
  ok: boolean;
  connected: boolean;
  provider: string;
  providerLabel: string;
  statusText: string;
  models: string[];
  voices: Array<{ value: string; label: string; meta?: string }>;
  error?: string;
}

export async function probeVoiceoverProvider(params: {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
}): Promise<TtsProbeResult> {
  if (isTauri()) {
    return invoke("probe_voiceover_provider", { params });
  }
  return postJson("/api/audio/tts-probe", params);
}

export async function previewVoiceoverTts(params: {
  text?: string;
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  style?: string;
  speed?: number;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
}): Promise<{
  ok: boolean;
  mimeType: string;
  base64: string;
  durationSec: number;
  engine: string;
  engineLabel?: string;
  voiceUsed?: string;
}> {
  if (isTauri()) {
    return invoke("preview_voiceover_tts", { params });
  }
  return postJson("/api/audio/tts-preview", params);
}

export interface UpdaterStatusPayload {
  currentVersion: string;
  buildCommit?: string;
  nativeUpdaterConfigured: boolean;
  platform: string;
  arch: string;
}

export async function getUpdaterStatus(
  fallbackVersion: string,
  fallbackCommit = "dev"
): Promise<UpdaterStatusPayload> {
  if (isTauri()) {
    try {
      return await invoke<UpdaterStatusPayload>("get_updater_status");
    } catch {
      // fall through to client-side fallback
    }
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const platform = /Mac/i.test(ua)
    ? "macos"
    : /Win/i.test(ua)
    ? "windows"
    : /Linux/i.test(ua)
    ? "linux"
    : "unknown";
  const arch = /arm64|aarch64/i.test(ua) ? "aarch64" : "x86_64";
  return {
    currentVersion: fallbackVersion,
    buildCommit: fallbackCommit,
    nativeUpdaterConfigured: false,
    platform,
    arch,
  };
}

export interface ChannelUpdateMetaPayload {
  version: string;
  currentVersion: string;
  date: string | null;
  body: string | null;
  channel: UpdateChannel;
}

export type NativeDownloadEvent =
  | { event: "Started"; data: { contentLength?: number | null } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export async function checkChannelUpdateNative(
  channel: UpdateChannel
): Promise<ChannelUpdateMetaPayload | null> {
  if (!isTauri()) return null;
  return invoke<ChannelUpdateMetaPayload | null>("check_channel_update", { channel });
}

export async function downloadChannelUpdateNative(
  onEvent: (event: NativeDownloadEvent) => void
): Promise<void> {
  if (!isTauri()) return;
  const channel = new Channel<NativeDownloadEvent>();
  channel.onmessage = (msg) => onEvent(msg);
  await invoke("download_channel_update", { onEvent: channel });
}

export async function installChannelUpdateNative(opts?: {
  relaunch?: boolean;
}): Promise<{ relaunching: boolean }> {
  if (!isTauri()) return { relaunching: false };
  const result = await invoke<{ relaunching?: boolean } | null>("install_channel_update", {
    relaunch: opts?.relaunch ?? false,
  });
  return { relaunching: Boolean(result?.relaunching) };
}

export async function clearStagedUpdateNative(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke("clear_staged_update");
  } catch {
    // ignore cleanup error
  }
}

export async function revealInFolder(
  filePath: string,
  opts?: { preferDownloads?: boolean }
): Promise<void> {
  const trimmed = filePath.trim();
  if (!trimmed) return;
  if (isTauri()) {
    await invoke("reveal_in_folder", { filePath: trimmed });
    return;
  }
  await postJson("/api/reveal-file", {
    path: trimmed,
    preferDownloads: Boolean(opts?.preferDownloads),
  });
}

export function getRevealInFolderLabel(): string {
  if (typeof navigator === "undefined") return "Show in Folder";
  const ua = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
  if (ua.includes("mac")) return "Show in Finder";
  if (ua.includes("win")) return "Show in Explorer";
  return "Show in Folder";
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  if (isTauri()) {
    try {
      await invoke("open_external_url", { url: trimmed });
      return;
    } catch {
      // fall back to window.open
    }
  }
  if (typeof window !== "undefined") {
    window.open(trimmed, "_blank", "noopener,noreferrer");
  }
}

export async function analyzeLocalReferenceVideo(params: {
  filePath: string;
  projectDir?: string;
  maxFrames?: number;
}): Promise<{
  ok: boolean;
  fingerprint: ReferenceVideoFingerprint;
  contactSheetDataUrl?: string | null;
}> {
  if (isTauri()) {
    return invoke("analyze_local_reference_video", {
      filePath: params.filePath,
      projectDir: params.projectDir ?? null,
      maxFrames: params.maxFrames ?? null,
    });
  }
  return postJson("/api/reference/analyze-local", params);
}

export async function listStyleRecipes(): Promise<StyleBlueprint[]> {
  if (isTauri()) {
    return invoke<StyleBlueprint[]>("list_style_recipes");
  }
  const res = await fetch(apiUrl("/api/reference/recipes"));
  const data = await readJsonResponse<{ ok?: boolean; recipes?: StyleBlueprint[] }>(res);
  return Array.isArray(data.recipes) ? data.recipes : [];
}

export async function saveStyleRecipe(recipe: StyleBlueprint): Promise<StyleBlueprint> {
  if (isTauri()) {
    return invoke<StyleBlueprint>("save_style_recipe", { recipe });
  }
  const data = await postJson<{ ok?: boolean; recipe?: StyleBlueprint }>(
    "/api/reference/recipes",
    { recipe }
  );
  return data.recipe ?? recipe;
}

export async function deleteStyleRecipe(id: string): Promise<boolean> {
  if (isTauri()) {
    return invoke<boolean>("delete_style_recipe", { id });
  }
  const data = await postJson<{ ok?: boolean; deleted?: boolean }>(
    "/api/reference/recipes/delete",
    { id }
  );
  return Boolean(data.deleted);
}
