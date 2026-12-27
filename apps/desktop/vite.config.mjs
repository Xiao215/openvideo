import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, "package.json"), "utf8")
);

function resolveBuildCommit() {
  const fromEnv = (process.env.OPENVIDEO_BUILD_COMMIT || "").trim();
  if (fromEnv) return fromEnv.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", {
      cwd: __dirname,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString("utf8")
      .trim();
  } catch {
    return "dev";
  }
}

export default {
  plugins: [react()],
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version || "0.1.0"),
    __APP_COMMIT__: JSON.stringify(resolveBuildCommit()),
  },
  server: {
    port: 1425,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4242",
        changeOrigin: true,
      },
    },
  },
  build: {
    target: "es2022",
  },
};
