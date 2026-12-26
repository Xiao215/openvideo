import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  ConnectorConfig,
  LintReport,
  MediaAsset,
  Project,
  ResourceCandidate,
} from "@video-editor/shared";

function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

export function mediaUrl(filePath: string): string {
  if (!filePath) return "";
  if (isTauri()) {
    return convertFileSrc(filePath);
  }
  return `/api/media?path=${encodeURIComponent(filePath)}`;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export interface ProjectSummary {
  name: string;
  projectDir: string;
  assetCount: number;
}

export async function getHealth(): Promise<{
  ok: boolean;
  defaultProjectDir: string | null;
  projects?: ProjectSummary[];
}> {
  if (isTauri()) return { ok: true, defaultProjectDir: null, projects: [] };
  const res = await fetch("/api/health");
  return res.json();
}

export async function indexFolder(params: {
  rootDir: string;
  projectDir?: string;
  name?: string;
  minName?: string;
  maxFiles?: number;
}): Promise<Project> {
  if (isTauri()) {
    return invoke<Project>("index_folder", {
      rootDir: params.rootDir,
      projectDir: params.projectDir || `${params.rootDir}/.vproj`,
      name: params.name ?? null,
      minName: params.minName ?? null,
      maxFiles: params.maxFiles ?? null,
    });
  }
  return postJson<Project>("/api/index", params);
}

export async function createBlankProject(params: {
  name?: string;
  width?: number;
  height?: number;
}): Promise<Project> {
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

export async function renderMp4(params: {
  projectDir: string;
  outPath?: string;
  crf?: number;
}): Promise<{ ok: boolean; output: string; duration_sec?: number }> {
  if (isTauri()) {
    const output = await invoke<string>("render_mp4", {
      projectDir: params.projectDir,
      outPath: params.outPath || `${params.projectDir}/exports/cut.mp4`,
      crf: params.crf ?? 19,
    });
    return { ok: true, output };
  }
  return postJson("/api/render", params);
}

export async function exportFcpxml(params: {
  projectDir: string;
  outPath?: string;
}): Promise<{ ok: boolean; output: string }> {
  if (isTauri()) {
    const output = await invoke<string>("export_xml", {
      projectDir: params.projectDir,
      outPath: params.outPath || `${params.projectDir}/exports/cut.fcpxml`,
    });
    return { ok: true, output };
  }
  return postJson("/api/export-fcpxml", params);
}

export async function readThumbBase64(thumbPath: string): Promise<string> {
  const res = await fetch(
    `/api/thumb-base64?path=${encodeURIComponent(thumbPath)}`
  );
  if (!res.ok) throw new Error("Failed to read thumbnail");
  const data = (await res.json()) as { base64: string };
  return data.base64;
}

export async function uploadProjectFile(params: {
  projectDir: string;
  filename: string;
  mimeType: string;
  base64: string;
  width?: number;
  height?: number;
}): Promise<{ ok: boolean; asset: MediaAsset; project: Project; textExcerpt?: string }> {
  return postJson("/api/project/upload", params);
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
  return postJson("/api/reference/analyze", { url });
}

export interface VoiceoverCue {
  text: string;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
}

export async function synthesizeVoiceover(params: {
  projectDir: string;
  segments: Array<{ text: string; start_sec?: number; voice?: string }>;
  voice?: string;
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
  return postJson("/api/audio/tts", params);
}

export async function transcribeAsset(params: {
  projectDir: string;
  assetId: string;
  scriptText?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
}): Promise<{
  ok: boolean;
  needsScript?: boolean;
  engine: string;
  text: string;
  words: Array<{ word: string; start: number; end: number; filler?: boolean }>;
  asset: MediaAsset;
  project: Project;
}> {
  return postJson("/api/audio/transcribe", params);
}

export function mapSnapshotUrl(
  lat: number,
  lon: number,
  zoom = 11,
  style: "dark" | "voyager" | "light" | "terrain" = "voyager"
): string {
  return `/api/map/snapshot?lat=${encodeURIComponent(
    String(lat)
  )}&lon=${encodeURIComponent(String(lon))}&zoom=${encodeURIComponent(
    String(zoom)
  )}&style=${encodeURIComponent(style)}`;
}

export async function searchOnlineResources(params: {
  kind: "audio_bgm" | "audio_sfx" | "video" | "photo";
  query: string;
  orientation?: "landscape" | "portrait";
  limit?: number;
  pexelsKey?: string;
  pixabayKey?: string;
}): Promise<{ ok: boolean; query: string; kind: string; candidates: ResourceCandidate[] }> {
  return postJson("/api/resources/search", params);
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
}): Promise<{ ok: boolean; asset: MediaAsset; project: Project }> {
  return postJson("/api/resources/import", params);
}

export async function removeProjectAsset(params: {
  projectDir: string;
  assetId: string;
}): Promise<{ ok: boolean; project: Project }> {
  return postJson("/api/project/remove-asset", params);
}
