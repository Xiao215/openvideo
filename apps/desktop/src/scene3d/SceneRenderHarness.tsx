import { useEffect, useRef } from "react";
import type { OverlayClip, TravelGlobeSceneConfig } from "@video-editor/shared";
import { TravelGlobeRenderer } from "./TravelGlobeRenderer";
import { renderOverlayOnCanvas } from "./renderOverlayOnCanvas";

declare global {
  interface Window {
    __initCutGraphScene?: (
      config: TravelGlobeSceneConfig,
      width: number,
      height: number
    ) => Promise<{ ok: boolean; durationSec: number }>;
    __renderCutGraphFrame?: (timeSec: number) => boolean;
    __initCutGraphOverlay?: (
      overlay: OverlayClip,
      width: number,
      height: number,
      assetUrls?: Record<string, string>
    ) => Promise<{ ok: boolean }>;
    __renderCutGraphOverlayFrame?: (localTimeSec: number) => boolean;
    __cutgraphHarnessMounted?: boolean;
  }
}

/**
 * Headless GPU Scene & Transparent Custom-Canvas Overlay Render Harness mounted at `/?sceneRender=1`.
 * Used by CutGraph's Metal-GPU WebGL2 3D exporter AND transparent-alpha custom_canvas MP4 compositor!
 */
export function SceneRenderHarness() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<TravelGlobeRenderer | null>(null);
  const overlayRef = useRef<OverlayClip | null>(null);
  const overlayImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());

  useEffect(() => {
    window.__initCutGraphScene = async (config, width, height) => {
      const canvas = canvasRef.current;
      if (!canvas) throw new Error("Render canvas missing");
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      if (rendererRef.current) {
        rendererRef.current.dispose();
        rendererRef.current = null;
      }
      const r = new TravelGlobeRenderer(width, height, "/textures/earth");
      rendererRef.current = r;
      r.setConfig(config);
      await Promise.all([
        r.waitUntilReady(),
        document.fonts?.ready?.catch(() => {}) ?? Promise.resolve(),
      ]);
      return { ok: true, durationSec: config.durationSec };
    };

    window.__renderCutGraphFrame = (timeSec: number) => {
      const canvas = canvasRef.current;
      const r = rendererRef.current;
      if (!canvas || !r) return false;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      r.renderAt(timeSec, ctx);
      return true;
    };

    window.__initCutGraphOverlay = async (overlay, width, height, assetUrls) => {
      const canvas = canvasRef.current;
      if (!canvas) throw new Error("Render canvas missing");
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      overlayRef.current = overlay;
      const imgMap = new Map<string, HTMLImageElement>();
      if (assetUrls) {
        await Promise.all(
          Object.entries(assetUrls).map(
            ([id, url]) =>
              new Promise<void>((resolve) => {
                const img = new Image();
                img.crossOrigin = "anonymous";
                img.onload = () => {
                  imgMap.set(id, img);
                  resolve();
                };
                img.onerror = () => resolve();
                img.src = url;
              })
          )
        );
      }
      overlayImagesRef.current = imgMap;
      await (document.fonts?.ready?.catch(() => {}) ?? Promise.resolve());
      return { ok: true };
    };

    window.__renderCutGraphOverlayFrame = (localTimeSec: number) => {
      const canvas = canvasRef.current;
      const ov = overlayRef.current;
      if (!canvas || !ov) return false;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      renderOverlayOnCanvas(
        ctx,
        ov,
        canvas.width,
        canvas.height,
        localTimeSec,
        (ov.timeline_start || 0) + localTimeSec,
        overlayImagesRef.current
      );
      return true;
    };

    window.__cutgraphHarnessMounted = true;
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  return (
    <div
      style={{
        margin: 0,
        padding: 0,
        background: "transparent",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
      }}
    >
      <canvas
        id="render-canvas"
        ref={canvasRef}
        style={{ display: "block", margin: 0, padding: 0, background: "transparent" }}
      />
    </div>
  );
}
