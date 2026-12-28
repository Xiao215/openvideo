import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
// Fontsource v6 variable packages expose single axis CSS files; vite.config.mjs filters
// these down to latin + latin-ext subsets so unused script .woff2 files are not bundled.
import "@fontsource-variable/google-sans-flex/opsz.css";
import "@fontsource-variable/google-sans-code/wght.css";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";

const SceneRenderHarness = lazy(() =>
  import("./scene3d/SceneRenderHarness").then((m) => ({ default: m.SceneRenderHarness }))
);

const isSceneRender =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("sceneRender") === "1";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isSceneRender ? (
      <ErrorBoundary title="3D Scene Renderer Error">
        <Suspense fallback={null}>
          <SceneRenderHarness />
        </Suspense>
      </ErrorBoundary>
    ) : (
      <ErrorBoundary title="OpenVideo Studio encountered an error">
        <App />
      </ErrorBoundary>
    )}
  </React.StrictMode>
);
