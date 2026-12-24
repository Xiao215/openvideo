#!/usr/bin/env node
/**
 * Cross-platform launcher for OpenVideo local web studio.
 * Starts the local Rust-backed API daemon (127.0.0.1:4242) alongside Vite (localhost:1425)
 * and cleanly terminates both child processes on Ctrl+C / SIGTERM.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");

const api = spawn(process.execPath, [path.join(desktopDir, "server/devServer.mjs")], {
  cwd: desktopDir,
  stdio: "inherit",
});

const vite = spawn(
  process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  ["exec", "vite", "--port", "1425", "--strictPort", "--configLoader", "native"],
  {
    cwd: desktopDir,
    stdio: "inherit",
  }
);

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (!api.killed) api.kill("SIGTERM");
  if (!vite.killed) vite.kill("SIGTERM");
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
api.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});
vite.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 0);
});
