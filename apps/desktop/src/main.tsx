import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { SceneRenderHarness } from "./scene3d/SceneRenderHarness";
import "./styles.css";

const isSceneRender =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("sceneRender") === "1";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isSceneRender ? <SceneRenderHarness /> : <App />}
  </React.StrictMode>
);
