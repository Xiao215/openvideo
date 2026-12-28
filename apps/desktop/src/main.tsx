import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/google-sans-flex/opsz.css";
import "@fontsource-variable/google-sans-code";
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
