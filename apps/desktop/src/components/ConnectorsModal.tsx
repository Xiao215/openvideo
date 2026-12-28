import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  LogOut,
  Mail,
  Plug,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { ConnectorConfig, Project } from "@video-editor/shared";
import {
  disconnectGoogleOAuth,
  getConnectorsState,
  importFromConnector,
  saveConnectors,
  saveGoogleOAuthConfig,
  startGoogleOAuth,
  testMcpConnection,
  type GoogleOAuthStatus,
} from "../api/studioApi";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

interface ConnectorsModalProps {
  connectors: ConnectorConfig[];
  initialTab?: "gdrive" | "gmail" | "mcp";
  projectDir?: string | null;
  onConnectorsChange: (next: ConnectorConfig[]) => void;
  onImportedProject: (
    project: Project,
    summary: string,
    requestedProjectDir: string | null
  ) => void;
  onClose: () => void;
}

function GoogleLogoSvg() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3.01h3.87c2.26-2.08 3.56-5.15 3.56-8.66z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.94H1.29v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29v-3.1H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1c.94-2.83 3.59-4.94 6.71-4.94z"
      />
    </svg>
  );
}

export function ConnectorsModal({
  connectors,
  initialTab = "gdrive",
  projectDir,
  onConnectorsChange,
  onImportedProject,
  onClose,
}: ConnectorsModalProps) {
  const [items, setItems] = useState<ConnectorConfig[]>(connectors);
  const [googleOAuth, setGoogleOAuth] = useState<GoogleOAuthStatus>({
    configured: false,
    clientIdPreview: "",
    redirectUri: "http://127.0.0.1:4242/api/oauth/google/callback",
  });
  const [selectedId, setSelectedId] = useState<string>(
    connectors.find((c) => c.kind === initialTab)?.id ?? connectors[0]?.id ?? "gdrive"
  );
  const [panelDir, setPanelDir] = useState<"none" | "up" | "down">("none");
  const [showOAuthSetup, setShowOAuthSetup] = useState(false);
  const [clientIdInput, setClientIdInput] = useState("");
  const [clientSecretInput, setClientSecretInput] = useState("");
  const [showAdvancedMcp, setShowAdvancedMcp] = useState(initialTab === "mcp");
  const [copiedUri, setCopiedUri] = useState(false);

  const [authorizing, setAuthorizing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importQuery, setImportQuery] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const credFileRef = useRef<HTMLInputElement | null>(null);
  const popupPollRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(true, dialogRef);

  const clearPopupPoll = () => {
    if (popupPollRef.current !== null) {
      window.clearInterval(popupPollRef.current);
      popupPollRef.current = null;
    }
  };

  useEffect(() => () => clearPopupPoll(), []);

  const refreshState = async () => {
    try {
      const st = await getConnectorsState();
      setItems(st.connectors);
      setGoogleOAuth(st.googleOAuth);
      onConnectorsChange(st.connectors);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshState();
  }, []);

  // Listen for OAuth popup completion via window.postMessage
  useEffect(() => {
    const allowedOrigins = new Set<string>([
      window.location.origin,
      "http://127.0.0.1:4242",
      "http://localhost:4242",
    ]);
    const onMessage = (e: MessageEvent) => {
      if (!allowedOrigins.has(e.origin)) return;
      if (!e.data || e.data.type !== "cutgraph-oauth-done") return;
      clearPopupPoll();
      setAuthorizing(false);
      if (e.data.ok) {
        setErrMsg(null);
        setShowOAuthSetup(false);
        setStatusMsg(
          `Signed in with Google${e.data.email ? ` as ${e.data.email}` : ""}!`
        );
        void refreshState();
      } else {
        setErrMsg(e.data.error || "Google sign-in was cancelled.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const active = items.find((c) => c.id === selectedId) ?? items[0];
  const isGoogleConnector = active?.kind === "gdrive" || active?.kind === "gmail";

  const updateActive = (patch: Partial<ConnectorConfig>) => {
    if (!active) return;
    setItems((prev) =>
      prev.map((c) => (c.id === active.id ? { ...c, ...patch } : c))
    );
  };

  const launchGoogleSignIn = async (kind: "gdrive" | "gmail") => {
    setErrMsg(null);
    setStatusMsg(null);
    setAuthorizing(true);
    try {
      const res = await startGoogleOAuth(kind);
      if (res.needsSetup || !res.authUrl) {
        setAuthorizing(false);
        setShowOAuthSetup(true);
        return;
      }
      const popup = window.open(
        res.authUrl,
        "cutgraph-google-oauth",
        "width=520,height=660,menubar=no,toolbar=no,location=yes,status=no"
      );
      if (!popup) {
        setAuthorizing(false);
        setErrMsg("Popup was blocked by the browser — allow popups for OpenVideo and try again.");
      } else {
        clearPopupPoll();
        popupPollRef.current = window.setInterval(() => {
          if (popup.closed) {
            clearPopupPoll();
            setAuthorizing(false);
          }
        }, 400);
      }
    } catch (err) {
      setAuthorizing(false);
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveOAuthAppAndSignIn = async () => {
    if (!clientIdInput.trim()) {
      setErrMsg("Paste your Google OAuth Client ID (or upload credentials.json).");
      return;
    }
    setErrMsg(null);
    try {
      await saveGoogleOAuthConfig({
        clientId: clientIdInput.trim(),
        clientSecret: clientSecretInput.trim(),
      });
      await refreshState();
      setShowOAuthSetup(false);
      if (active && (active.kind === "gdrive" || active.kind === "gmail")) {
        await launchGoogleSignIn(active.kind);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCredentialsJsonUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const block = parsed.installed || parsed.web || parsed;
        if (!block.client_id) {
          setErrMsg("Could not find client_id in that JSON file.");
          return;
        }
        setClientIdInput(String(block.client_id));
        setClientSecretInput(String(block.client_secret || ""));
        setStatusMsg("Loaded Google OAuth credentials — click Save & Sign in with Google!");
        setErrMsg(null);
      } catch {
        setErrMsg("Invalid JSON file.");
      }
    };
    reader.readAsText(file);
  };

  const handleDisconnectGoogle = async () => {
    if (!active || (active.kind !== "gdrive" && active.kind !== "gmail")) return;
    setErrMsg(null);
    try {
      const res = await disconnectGoogleOAuth(active.kind);
      setItems(res.connectors);
      onConnectorsChange(res.connectors);
      setStatusMsg(`Disconnected ${active.name}.`);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddCustomMcp = () => {
    const id = `mcp-${Date.now()}`;
    const created: ConnectorConfig = {
      id,
      name: "Custom MCP Server",
      kind: "mcp",
      description: "Connect an external tool or document server.",
      enabled: true,
      mcpUrl: "http://127.0.0.1:8080/mcp",
      authToken: "",
      tools: [],
      status: "disconnected",
    };
    setItems((prev) => [...prev, created]);
    setSelectedId(id);
    setShowAdvancedMcp(true);
    setStatusMsg(null);
    setErrMsg(null);
  };

  const handleRemoveCustom = (id: string) => {
    const next = items.filter((c) => c.id !== id);
    setItems(next);
    setSelectedId(next[0]?.id ?? "gdrive");
    void saveConnectors(next).then(onConnectorsChange).catch(() => {});
  };

  const handleSaveAndTestMcp = async () => {
    if (!active) return;
    if (!active.mcpUrl.trim()) {
      setErrMsg("Enter an MCP Server URL (e.g. http://127.0.0.1:8931/mcp).");
      return;
    }
    setTesting(true);
    setStatusMsg(null);
    setErrMsg(null);
    try {
      const res = await testMcpConnection({
        mcpUrl: active.mcpUrl.trim(),
        authToken: active.authToken.trim(),
      });
      const nextList = items.map((c) =>
        c.id === active.id
          ? { ...c, enabled: true, status: "connected" as const, tools: res.tools }
          : c
      );
      setItems(nextList);
      const saved = await saveConnectors(nextList);
      onConnectorsChange(saved);
      setStatusMsg(
        `Connected MCP server! Discovered ${res.tools.length} tool${
          res.tools.length === 1 ? "" : "s"
        }.`
      );
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
      setItems((prev) =>
        prev.map((c) => (c.id === active.id ? { ...c, status: "error" as const } : c))
      );
    } finally {
      setTesting(false);
    }
  };

  const handleQuickImport = async () => {
    if (!active || (active.kind !== "gdrive" && active.kind !== "gmail")) return;
    const requestedProjectDir = projectDir ?? null;
    setImporting(true);
    setStatusMsg(null);
    setErrMsg(null);
    try {
      const res = await importFromConnector({
        kind: active.kind,
        query: importQuery.trim(),
        mcpUrl: active.mcpUrl.trim() || undefined,
        projectDir: requestedProjectDir ?? undefined,
      });
      if (res.project && res.asset) {
        onImportedProject(
          res.project,
          `Imported "${res.asset.filename}" from ${active.name} into project Data bin.`,
          requestedProjectDir
        );
        setStatusMsg(`Imported ${res.asset.filename} into Data bin!`);
      } else {
        setStatusMsg(`Fetched results from ${active.name}.`);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} data-testid="connectors-modal">
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Connectors & MCP Servers"
        style={{ width: 680, maxWidth: "94vw", overflowX: "hidden" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 14 }}>
            <Plug size={15} color="var(--accent)" />
            Connectors & MCP Servers
          </div>
          <button className="btn btn-sm" onClick={onClose} aria-label="Close connectors modal">
            <X size={13} />
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "185px 1fr", gap: 14 }}>
          {/* Left Connector List */}
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {items.map((c) => {
              const Icon =
                c.kind === "gdrive" ? HardDrive : c.kind === "gmail" ? Mail : Plug;
              const isSel = c.id === active?.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    if (c.id !== active?.id) {
                      const prevIdx = items.findIndex((x) => x.id === active?.id);
                      const nextIdx = items.findIndex((x) => x.id === c.id);
                      setPanelDir(nextIdx > prevIdx ? "down" : "up");
                    }
                    setSelectedId(c.id);
                    setShowAdvancedMcp(c.kind === "mcp");
                    setStatusMsg(null);
                    setErrMsg(null);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 9px",
                    borderRadius: 7,
                    textAlign: "left",
                    background: isSel ? "rgba(255, 255, 255, 0.08)" : "var(--bg-2)",
                    border: `1px solid ${isSel ? "rgba(255, 255, 255, 0.24)" : "var(--border)"}`,
                    color: "var(--text-1)",
                    transition: "background 110ms ease, border-color 110ms ease, color 110ms ease",
                  }}
                >
                  <Icon
                    size={14}
                    color={c.status === "connected" ? "var(--green)" : "var(--text-2)"}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {c.name}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        color:
                          c.status === "connected"
                            ? "var(--green)"
                            : c.status === "error"
                            ? "var(--red)"
                            : "var(--text-3)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {c.status === "connected"
                        ? c.accountEmail || (c.tools.length > 0 ? `${c.tools.length} tools` : "Connected")
                        : "Set up"}
                    </div>
                  </div>
                </button>
              );
            })}
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginTop: 4, justifyContent: "center" }}
              onClick={handleAddCustomMcp}
            >
              <Plus size={12} /> Add Custom MCP
            </button>
          </div>

          {/* Right Panel */}
          {active && (
            <div
              key={active.id}
              className={panelDir !== "none" ? `ui-tab-panel ui-tab-panel--${panelDir}` : undefined}
              style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, minWidth: 0 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{active.name}</div>
                  <div style={{ fontSize: 11.5, color: "var(--text-2)", marginTop: 2, overflowWrap: "anywhere" }}>
                    {active.description}
                  </div>
                </div>
                {active.kind === "mcp" && (
                  <button
                    type="button"
                    className="btn btn-red btn-sm"
                    onClick={() => handleRemoveCustom(active.id)}
                    title="Remove server"
                    aria-label="Remove MCP server"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>

              {/* PRIMARY OAUTH SIGN-IN CARD FOR GOOGLE DRIVE & GMAIL */}
              {isGoogleConnector && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 9,
                    background: "var(--bg-2)",
                    border: `1px solid ${
                      active.status === "connected"
                        ? "rgba(48, 209, 136, 0.4)"
                        : "var(--border-strong)"
                    }`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    minWidth: 0,
                    maxWidth: "100%",
                  }}
                >
                  {active.status === "connected" && !active.mcpUrl ? (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                        {active.accountPicture ? (
                          <img
                            src={active.accountPicture}
                            alt=""
                            style={{ width: 28, height: 28, borderRadius: "50%" }}
                          />
                        ) : (
                          <CheckCircle2 size={18} color="var(--green)" />
                        )}
                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--green)" }}>
                            Connected to {active.name}
                          </div>
                          {active.accountEmail && (
                            <div style={{ fontSize: 11, color: "var(--text-2)" }}>
                              {active.accountEmail}
                            </div>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void handleDisconnectGoogle()}
                      >
                        <LogOut size={11} /> Disconnect
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="google-signin-btn"
                        onClick={() => void launchGoogleSignIn(active.kind as "gdrive" | "gmail")}
                        disabled={authorizing}
                        data-testid="google-signin-btn"
                      >
                        <GoogleLogoSvg />
                        <span>
                          {authorizing
                            ? "Waiting for Google sign-in..."
                            : `Sign in with Google for ${active.name}`}
                        </span>
                      </button>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                          gap: 6,
                          fontSize: 11,
                          color: "var(--text-3)",
                          minWidth: 0,
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <ShieldCheck size={12} color="var(--green)" />
                          Private read-only access · stays local
                        </span>
                        <button
                          type="button"
                          style={{ fontSize: 10.5, color: "var(--accent)" }}
                          onClick={() => setShowOAuthSetup((v) => !v)}
                        >
                          {googleOAuth.configured ? "OAuth App ✓" : "Configure OAuth App"}
                        </button>
                      </div>
                    </>
                  )}

                  {/* One-time local Google Cloud OAuth App setup (only shown when needed or toggled) */}
                  {showOAuthSetup && (
                    <div
                      style={{
                        borderTop: "1px solid var(--border)",
                        paddingTop: 10,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        minWidth: 0,
                        maxWidth: "100%",
                      }}
                      data-testid="google-oauth-setup-box"
                    >
                      <div style={{ fontSize: 11.5, color: "var(--text-2)", lineHeight: 1.4, overflowWrap: "anywhere" }}>
                        Add your Google Cloud OAuth Client ID once (or upload{" "}
                        <code>credentials.json</code>) using this redirect URI:
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}>
                        <code
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontSize: 10.5,
                            padding: "5px 7px",
                            borderRadius: 6,
                            background: "var(--bg-1)",
                            border: "1px solid var(--border)",
                            color: "var(--text-1)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                          title={googleOAuth.redirectUri}
                        >
                          {googleOAuth.redirectUri}
                        </code>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ flexShrink: 0 }}
                          onClick={() => {
                            void navigator.clipboard.writeText(googleOAuth.redirectUri);
                            setCopiedUri(true);
                            setTimeout(() => setCopiedUri(false), 1800);
                          }}
                        >
                          <Copy size={11} /> {copiedUri ? "Copied" : "Copy"}
                        </button>
                        <a
                          href="https://console.cloud.google.com/apis/credentials"
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-sm"
                          style={{ textDecoration: "none", flexShrink: 0 }}
                        >
                          <ExternalLink size={11} /> Console
                        </a>
                      </div>

                      <input
                        ref={credFileRef}
                        type="file"
                        accept=".json,application/json"
                        style={{ display: "none" }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (f) handleCredentialsJsonUpload(f);
                        }}
                      />
                      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 6, minWidth: 0 }}>
                        <input
                          type="text"
                          aria-label="Google OAuth Client ID"
                          style={{ width: "100%", minWidth: 0 }}
                          placeholder="Google OAuth Client ID (...apps.googleusercontent.com)"
                          value={clientIdInput}
                          onChange={(e) => setClientIdInput(e.target.value)}
                        />
                        <input
                          type="password"
                          aria-label="Google OAuth Client Secret"
                          style={{ width: "100%", minWidth: 0 }}
                          placeholder="Client Secret (optional for Desktop app)"
                          value={clientSecretInput}
                          onChange={(e) => setClientSecretInput(e.target.value)}
                        />
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleSaveOAuthAppAndSignIn()}
                        >
                          Save & Sign in with Google
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => credFileRef.current?.click()}
                        >
                          <Upload size={11} /> Upload credentials.json
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* SEARCH & IMPORT BAR (enabled once connected via Google Sign-In or MCP) */}
              {isGoogleConnector && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: "var(--bg-2)",
                    border: "1px solid var(--border)",
                    opacity: active.status === "connected" ? 1 : 0.6,
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 6 }}>
                    {active.kind === "gdrive"
                      ? "Search & Import Large Doc / CSV from Google Drive"
                      : "Search & Import Travel Bookings / Briefs from Gmail"}
                  </div>
                  <div style={{ display: "flex", gap: 6, minWidth: 0 }}>
                    <input
                      type="text"
                      placeholder={
                        active.kind === "gdrive"
                          ? "e.g. Script.md or Data.csv..."
                          : "e.g. flight OR train OR itinerary"
                      }
                      value={importQuery}
                      onChange={(e) => setImportQuery(e.target.value)}
                      style={{ flex: 1, minWidth: 0 }}
                      disabled={active.status !== "connected"}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleQuickImport()}
                      disabled={importing || active.status !== "connected"}
                    >
                      <Download size={12} />
                      {importing ? "Importing..." : "Import"}
                    </button>
                  </div>
                </div>
              )}

              {/* COLLAPSIBLE ADVANCED MCP SERVER SECTION (always open for Custom MCP servers) */}
              <div>
                {isGoogleConnector && (
                  <button
                    type="button"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: 11.5,
                      color: "var(--text-3)",
                      padding: "2px 0",
                    }}
                    onClick={() => setShowAdvancedMcp((v) => !v)}
                  >
                    {showAdvancedMcp ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    Advanced: Connect via custom MCP Server URL instead
                  </button>
                )}

                {(!isGoogleConnector || showAdvancedMcp) && (
                  <div
                    style={{
                      marginTop: isGoogleConnector ? 8 : 0,
                      padding: 10,
                      borderRadius: 8,
                      background: "var(--bg-2)",
                      border: "1px solid var(--border)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    {active.kind === "mcp" && (
                      <div>
                        <label className="field-label">Server Name</label>
                        <input
                          type="text"
                          value={active.name}
                          onChange={(e) => updateActive({ name: e.target.value })}
                          style={{ width: "100%" }}
                        />
                      </div>
                    )}
                    <div>
                      <label className="field-label">
                        MCP Server URL (Streamable HTTP / JSON-RPC)
                      </label>
                      <input
                        type="text"
                        placeholder="http://127.0.0.1:8931/mcp"
                        value={active.mcpUrl}
                        onChange={(e) => updateActive({ mcpUrl: e.target.value })}
                        style={{ width: "100%" }}
                      />
                    </div>
                    <div>
                      <label className="field-label">Bearer Token / API Key (optional)</label>
                      <input
                        type="password"
                        placeholder="Optional MCP auth header"
                        value={active.authToken}
                        onChange={(e) => updateActive({ authToken: e.target.value })}
                        style={{ width: "100%" }}
                      />
                    </div>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleSaveAndTestMcp()}
                        disabled={testing}
                      >
                        <RefreshCw size={12} className={testing ? "spin-live" : ""} />
                        {testing ? "Testing MCP..." : "Connect MCP Server"}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {active.tools.length > 0 && (
                <div
                  style={{
                    padding: 8,
                    borderRadius: 7,
                    background: "var(--bg-2)",
                    border: "1px solid var(--border)",
                    maxHeight: 96,
                    overflowY: "auto",
                  }}
                >
                  <div style={{ fontSize: 10.5, color: "var(--text-3)", marginBottom: 4 }}>
                    DISCOVERED MCP TOOLS ({active.tools.length})
                  </div>
                  {active.tools.map((t) => (
                    <div key={t.name} style={{ fontSize: 11, color: "var(--text-1)", marginBottom: 2 }}>
                      <code style={{ color: "var(--accent)" }}>{t.name}</code>
                      {t.description ? ` — ${t.description.slice(0, 75)}` : ""}
                    </div>
                  ))}
                </div>
              )}

              {statusMsg && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 11.5,
                    color: "var(--green)",
                  }}
                >
                  <CheckCircle2 size={13} />
                  {statusMsg}
                </div>
              )}
              {errMsg && (
                <div style={{ fontSize: 11.5, color: "var(--red)" }}>{errMsg}</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
