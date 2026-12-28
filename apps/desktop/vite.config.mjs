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

/**
 * @fontsource-variable/* v6 packages bundle all unicode subsets (including Nushu, Adlam,
 * Syriac, Tifinagh, Canadian Aboriginal, etc.) inside each axis CSS file. Filter `@font-face`
 * blocks down to the requested subsets so unused `.woff2` files are never emitted into `dist/`.
 */
function filterFontsourceSubsets(allowedSubsets) {
  const subsetPattern = new RegExp(`-(?:${allowedSubsets.join("|")})-[a-z0-9-]+\\.woff2`, "i");
  return {
    name: "filter-fontsource-subsets",
    enforce: "pre",
    transform(code, id) {
      const normalized = id.replace(/\\/g, "/");
      if (!normalized.includes("@fontsource-variable/") || !normalized.endsWith(".css")) {
        return null;
      }
      const blocks = code.match(/@font-face\s*\{[\s\S]*?\}/g);
      if (!blocks || blocks.length === 0) return null;
      const kept = blocks.filter((block) => subsetPattern.test(block));
      return {
        code: kept.join("\n\n") + "\n",
        map: null,
      };
    },
  };
}

export default {
  plugins: [filterFontsourceSubsets(["latin", "latin-ext"]), react()],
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
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("node_modules/three/")) return "vendor-three";
          if (
            normalized.includes("node_modules/react-dom/") ||
            normalized.includes("node_modules/react/")
          ) {
            return "vendor-react";
          }
          if (normalized.includes("node_modules/lucide-react/")) return "vendor-icons";
          if (normalized.includes("node_modules/acorn/")) return "vendor-acorn";
          if (normalized.includes("/packages/shared/src/")) return "shared-engine";
          if (
            normalized.includes("/apps/desktop/src/scene3d/TravelGlobeRenderer.ts") ||
            normalized.includes("/apps/desktop/src/scene3d/vehicles3d.ts") ||
            normalized.includes("/apps/desktop/src/scene3d/SceneRenderHarness.tsx")
          ) {
            return "scene3d-globe";
          }
          if (normalized.includes("/apps/desktop/src/scene3d/")) return "studio-canvas";
          return undefined;
        },
      },
    },
  },
};
