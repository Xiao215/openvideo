#!/usr/bin/env node
/**
 * Cross-platform launcher for OpenVideo local web studio.
 * Starts the local API daemon (127.0.0.1:4242) alongside Vite (localhost:1425)
 * directly via Node (no pnpm wrapper grandchildren) and cleanly tears down both.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");

const api = spawn(process.execPath, [path.join(desktopDir, "server/devServer.mjs")], {
  cwd: desktopDir,
  stdio: "inherit",
});

const viteBin = path.join(desktopDir, "node_modules/vite/bin/vite.js");
const vite = fs.existsSync(viteBin)
  ? spawn(
      process.execPath,
      [viteBin, "--port", "1425", "--strictPort", "--configLoader", "native"],
      {
        cwd: desktopDir,
        stdio: "inherit",
      }
    )
  : spawn(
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
  // Give child processes a brief window to release ports cleanly before exiting
  setTimeout(() => process.exit(code), 150).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
api.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});
vite.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 0);
});
