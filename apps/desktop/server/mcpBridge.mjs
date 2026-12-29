import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { writeJsonAtomic } from "./jsonAtomic.mjs";
import { assertSafeOutboundUrl, safeFetch } from "./safeFetch.mjs";

const CONFIG_DIR = path.join(os.homedir(), ".cutgraph");
const CONFIG_FILE = path.join(CONFIG_DIR, "connectors.json");

export function loadConnectorConfigs() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
      if (parsed && Array.isArray(parsed.connectors)) {
        return parsed.connectors;
      }
    }
  } catch {
    // fallback to defaults
  }
  return [
    {
      id: "gdrive",
      name: "Google Drive",
      kind: "gdrive",
      description: "Import large docs, CSVs, briefs, and media from Google Drive via MCP or OAuth token.",
      enabled: false,
      mcpUrl: "",
      authToken: "",
      tools: [],
      status: "disconnected",
    },
    {
      id: "gmail",
      name: "Gmail",
      kind: "gmail",
      description: "Search travel bookings, itineraries, and scripts in Gmail via MCP or OAuth token.",
      enabled: false,
      mcpUrl: "",
      authToken: "",
      tools: [],
      status: "disconnected",
    },
  ];
}

export function saveConnectorConfigs(connectors) {
  writeJsonAtomic(CONFIG_FILE, { connectors }, { mode: 0o600, dirMode: 0o700 });
  return connectors;
}

async function mcpJsonRpc(endpointUrl, method, params = {}, authToken = "") {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (authToken && authToken.trim()) {
    headers["Authorization"] = authToken.startsWith("Bearer ")
      ? authToken
      : `Bearer ${authToken.trim()}`;
  }
  const res = await safeFetch(
    endpointUrl,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method,
        params,
      }),
    },
    {
      allowLocalhost: true,
      serverPort: Number(process.env.STUDIO_API_PORT || 4242),
      timeoutMs: 30_000,
      maxBytes: 10 * 1024 * 1024,
    }
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  // Support both direct JSON and SSE `data: {...}` responses from Streamable HTTP MCP servers
  if (text.trim().startsWith("{")) {
    const parsed = JSON.parse(text);
    if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error));
    return parsed.result;
  }
  const dataLines = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((l) => l && l !== "[DONE]");
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(dataLines[i]);
      if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error));
      if (parsed.result !== undefined) return parsed.result;
    } catch {
      // continue scanning SSE events
    }
  }
  throw new Error("MCP server returned an empty or non-JSON-RPC response");
}

/** Test an MCP Streamable HTTP server (`initialize` + `tools/list`) and return discovered tools. */
export async function testMcpServer(mcpUrl, authToken = "") {
  if (!mcpUrl || (!mcpUrl.startsWith("http://") && !mcpUrl.startsWith("https://"))) {
    throw new Error("MCP URL must start with http:// or https://");
  }
  await assertSafeOutboundUrl(mcpUrl, { allowLocalhost: true });
  let serverInfo = null;
  try {
    const init = await mcpJsonRpc(
      mcpUrl,
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "OpenVideo", version: "0.1.0" },
      },
      authToken
    );
    serverInfo = init?.serverInfo ?? null;
  } catch {
    // Some stateless MCP gateways skip initialize and answer tools/list directly
  }
  const listed = await mcpJsonRpc(mcpUrl, "tools/list", {}, authToken);
  const tools = Array.isArray(listed?.tools)
    ? listed.tools.map((t) => ({
        name: String(t.name || ""),
        description: String(t.description || ""),
      }))
    : [];
  return { ok: true, serverInfo, tools };
}

/** Call a tool on a configured MCP server. */
export async function callMcpTool(mcpUrl, toolName, args = {}, authToken = "") {
  const result = await mcpJsonRpc(
    mcpUrl,
    "tools/call",
    { name: toolName, arguments: args },
    authToken
  );
  const textParts = Array.isArray(result?.content)
    ? result.content
        .filter((c) => c && c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
    : [];
  const text = textParts.length > 0 ? textParts.join("\n") : JSON.stringify(result, null, 2);
  return { ok: true, result, text };
}

/** Direct Google Drive API v3 search/read fallback when user supplies a Google OAuth Bearer token. */
export async function queryGoogleDriveDirect(query, authToken) {
  const token = authToken.replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new Error("Provide a Google Drive MCP URL or OAuth Bearer token.");
  const q = query.trim()
    ? `name contains '${query.replace(/'/g, "\\'")}' and trashed = false`
    : "trashed = false";
  const url = `https://www.googleapis.com/drive/v3/files?pageSize=12&fields=files(id,name,mimeType,size,modifiedTime)&q=${encodeURIComponent(
    q
  )}`;
  const res = await safeFetch(
    url,
    { headers: { Authorization: `Bearer ${token}` } },
    { allowLocalhost: false, timeoutMs: 25_000, maxBytes: 10 * 1024 * 1024 }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Google Drive API HTTP ${res.status}`);
  }
  const files = Array.isArray(data.files) ? data.files : [];
  const lines = [
    `# Google Drive Search: "${query || "recent"}" (${files.length} files)`,
    "",
    ...files.map(
      (f) => `- **${f.name}** (${f.mimeType}, id=${f.id}, modified=${f.modifiedTime || "?"})`
    ),
  ];
  // If top match is a Google Doc or CSV/text file, fetch its text content automatically!
  const top = files[0];
  let fetchedText = "";
  if (top) {
    try {
      const dlUrl =
        top.mimeType === "application/vnd.google-apps.document"
          ? `https://www.googleapis.com/drive/v3/files/${top.id}/export?mimeType=text/plain`
          : top.mimeType === "application/vnd.google-apps.spreadsheet"
          ? `https://www.googleapis.com/drive/v3/files/${top.id}/export?mimeType=text/csv`
          : top.mimeType?.startsWith("text/") || /\.(csv|md|txt|json)$/i.test(top.name || "")
          ? `https://www.googleapis.com/drive/v3/files/${top.id}?alt=media`
          : "";
      if (dlUrl) {
        const dlRes = await safeFetch(
          dlUrl,
          { headers: { Authorization: `Bearer ${token}` } },
          { allowLocalhost: false, timeoutMs: 25_000, maxBytes: 10 * 1024 * 1024 }
        );
        if (dlRes.ok) {
          fetchedText = (await dlRes.text()).slice(0, 60_000);
        }
      }
    } catch {
      // non-fatal
    }
  }
  const content = fetchedText
    ? `${lines.join("\n")}\n\n## Top Match Content (${top.name})\n\n${fetchedText}`
    : lines.join("\n");
  return {
    filename: top?.name ? `gdrive_${top.name.replace(/[^a-zA-Z0-9._-]/g, "_")}.md` : `gdrive_search_${Date.now()}.md`,
    content,
    matchCount: files.length,
  };
}

/** Direct Gmail API v1 search/read fallback when user supplies a Google OAuth Bearer token. */
export async function queryGmailDirect(query, authToken) {
  const token = authToken.replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new Error("Provide a Gmail MCP URL or OAuth Bearer token.");
  const q = query.trim() || "flight OR hotel OR train OR itinerary OR booking";
  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=12&q=${encodeURIComponent(
    q
  )}`;
  const listRes = await safeFetch(
    listUrl,
    { headers: { Authorization: `Bearer ${token}` } },
    { allowLocalhost: false, timeoutMs: 25_000, maxBytes: 10 * 1024 * 1024 }
  );
  const listData = await listRes.json();
  if (!listRes.ok) {
    throw new Error(listData?.error?.message || `Gmail API HTTP ${listRes.status}`);
  }
  const msgs = Array.isArray(listData.messages) ? listData.messages.slice(0, 10) : [];
  const rows = [`# Gmail Import: "${q}" (${msgs.length} messages)`, ""];
  for (const m of msgs) {
    try {
      const mRes = await safeFetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=From`,
        { headers: { Authorization: `Bearer ${token}` } },
        { allowLocalhost: false, timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 }
      );
      if (!mRes.ok) continue;
      const md = await mRes.json();
      const hdrs = md?.payload?.headers ?? [];
      const getH = (name) => hdrs.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
      rows.push(
        `- **${getH("Date")}** | ${getH("From")} | **${getH("Subject")}**\n  ${md.snippet || ""}`
      );
    } catch {
      // skip
    }
  }
  return {
    filename: `gmail_import_${Date.now()}.md`,
    content: rows.join("\n"),
    matchCount: msgs.length,
  };
}
