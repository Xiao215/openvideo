import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJsonAtomic } from "./jsonAtomic.mjs";

const CONFIG_DIR = path.join(os.homedir(), ".cutgraph");
const OAUTH_APP_FILE = path.join(CONFIG_DIR, "google-oauth-app.json");
const REDIRECT_URI = "http://127.0.0.1:4242/api/oauth/google/callback";
const DEFAULT_STUDIO_ORIGIN = "http://localhost:1425";

// In-memory pending PKCE sessions keyed by `state`
const pendingStates = new Map();

function isAllowedStudioOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  return (
    /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin) ||
    /^tauri:\/\/localhost$/i.test(origin) ||
    /^https?:\/\/tauri\.localhost$/i.test(origin)
  );
}

function resolveStudioOrigin(origin) {
  return isAllowedStudioOrigin(origin) ? origin : DEFAULT_STUDIO_ORIGIN;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeInlineJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function base64Url(buf) {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function loadGoogleOAuthApp() {
  const envId = (process.env.GOOGLE_CLIENT_ID || process.env.CUTGRAPH_GOOGLE_CLIENT_ID || "").trim();
  const envSecret = (
    process.env.GOOGLE_CLIENT_SECRET ||
    process.env.CUTGRAPH_GOOGLE_CLIENT_SECRET ||
    ""
  ).trim();
  if (envId) {
    return { clientId: envId, clientSecret: envSecret, source: "env", redirectUri: REDIRECT_URI };
  }
  try {
    if (fs.existsSync(OAUTH_APP_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OAUTH_APP_FILE, "utf8"));
      if (parsed?.clientId) {
        return {
          clientId: String(parsed.clientId).trim(),
          clientSecret: String(parsed.clientSecret || "").trim(),
          source: "saved",
          redirectUri: REDIRECT_URI,
        };
      }
    }
  } catch {
    // ignore
  }
  return { clientId: "", clientSecret: "", source: "none", redirectUri: REDIRECT_URI };
}

export function saveGoogleOAuthApp({ clientId, clientSecret = "" }) {
  const payload = {
    clientId: String(clientId || "").trim(),
    clientSecret: String(clientSecret || "").trim(),
  };
  writeJsonAtomic(OAUTH_APP_FILE, payload, { mode: 0o600, dirMode: 0o700 });
  return { ...payload, source: "saved", redirectUri: REDIRECT_URI };
}

export function createGoogleAuthSession(connectorKind, openerOrigin = DEFAULT_STUDIO_ORIGIN) {
  const app = loadGoogleOAuthApp();
  if (!app.clientId) {
    return { needsSetup: true, redirectUri: REDIRECT_URI };
  }
  const state = base64Url(crypto.randomBytes(24));
  const codeVerifier = base64Url(crypto.randomBytes(48));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const targetOrigin = resolveStudioOrigin(openerOrigin);

  const scopes = [
    "openid",
    "email",
    "profile",
    connectorKind === "gmail"
      ? "https://www.googleapis.com/auth/gmail.readonly"
      : "https://www.googleapis.com/auth/drive.readonly",
  ];

  pendingStates.set(state, {
    connectorKind,
    codeVerifier,
    targetOrigin,
    createdAt: Date.now(),
  });

  // Prune stale states older than 15 minutes
  for (const [k, v] of pendingStates.entries()) {
    if (Date.now() - v.createdAt > 15 * 60_000) pendingStates.delete(k);
  }

  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
  });

  return {
    needsSetup: false,
    authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    state,
    redirectUri: REDIRECT_URI,
  };
}

export async function completeGoogleAuthCallback({ code, state, error }) {
  const session = pendingStates.get(state);
  const targetOrigin = resolveStudioOrigin(session?.targetOrigin);
  if (error) {
    if (session) pendingStates.delete(state);
    const err = new Error(`Google authorization declined: ${error}`);
    err.targetOrigin = targetOrigin;
    throw err;
  }
  if (!session) {
    const err = new Error("OAuth session expired or invalid state. Please click Sign in with Google again.");
    err.targetOrigin = DEFAULT_STUDIO_ORIGIN;
    throw err;
  }
  pendingStates.delete(state);

  const app = loadGoogleOAuthApp();
  const body = new URLSearchParams({
    client_id: app.clientId,
    code,
    code_verifier: session.codeVerifier,
    grant_type: "authorization_code",
    redirect_uri: REDIRECT_URI,
  });
  if (app.clientSecret) {
    body.set("client_secret", app.clientSecret);
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData?.error_description || tokenData?.error || `Token exchange failed (${tokenRes.status})`
    );
  }

  let profile = { email: "", name: "", picture: "" };
  try {
    const uRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (uRes.ok) {
      const u = await uRes.json();
      profile = {
        email: String(u.email || ""),
        name: String(u.name || ""),
        picture: String(u.picture || ""),
      };
    }
  } catch {
    // non-fatal
  }

  return {
    connectorKind: session.connectorKind,
    targetOrigin,
    accessToken: String(tokenData.access_token),
    refreshToken: tokenData.refresh_token ? String(tokenData.refresh_token) : "",
    expiresAt: Date.now() + (Number(tokenData.expires_in) || 3500) * 1000,
    profile,
  };
}

export async function refreshGoogleAccessToken(refreshToken) {
  const app = loadGoogleOAuthApp();
  if (!app.clientId || !refreshToken) {
    throw new Error("Cannot refresh Google token — please sign in with Google again.");
  }
  const body = new URLSearchParams({
    client_id: app.clientId,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (app.clientSecret) {
    body.set("client_secret", app.clientSecret);
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data?.error_description || "Google token refresh failed — please sign in again.");
  }
  return {
    accessToken: String(data.access_token),
    expiresAt: Date.now() + (Number(data.expires_in) || 3500) * 1000,
  };
}

export function renderOAuthCallbackHtml({ ok, connectorKind, email, error, targetOrigin, nonce }) {
  const safeOrigin = resolveStudioOrigin(targetOrigin);
  const payload = safeInlineJson({
    type: "cutgraph-oauth-done",
    ok: Boolean(ok),
    connectorKind: connectorKind === "gmail" ? "gmail" : "gdrive",
    email: String(email || ""),
    error: String(error || ""),
  });
  const originLiteral = safeInlineJson(safeOrigin);
  const safeEmailHtml = escapeHtml(email || "");
  const safeErrorHtml = escapeHtml(error || "Authorization was not completed.");
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>OpenVideo — Google Sign-In</title>
  <style${nonceAttr}>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,sans-serif; background:#0b0f19; color:#eef2ff; display:flex; align-items:center; justify-content:center; height:100vh; }
    .card { background:#131926; border:1px solid rgba(255,255,255,0.12); border-radius:14px; padding:26px 28px; max-width:380px; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,0.6); }
    h2 { margin:0 0 8px; font-size:17px; }
    p { margin:0; font-size:13px; color:#9aa7c0; line-height:1.45; }
    .ok { color:#30d188; } .err { color:#ff5c72; }
  </style>
</head>
<body>
  <div class="card">
    <h2 class="${ok ? "ok" : "err"}">${ok ? "Connected to OpenVideo" : "Sign-In Failed"}</h2>
    <p>${
      ok
        ? `Authorized ${connectorKind === "gmail" ? "Gmail" : "Google Drive"}${
            safeEmailHtml ? ` as <strong>${safeEmailHtml}</strong>` : ""
          }. You can close this window.`
        : safeErrorHtml
    }</p>
  </div>
  <script${nonceAttr}>
    try { window.opener && window.opener.postMessage(${payload}, ${originLiteral}); } catch (e) {}
    ${ok ? "setTimeout(() => window.close(), 1100);" : ""}
  </script>
</body>
</html>`;
}
