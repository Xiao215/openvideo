import type { PinnedTarget } from "../components/PreviewCanvas";

/**
 * Draw crisp Set-of-Mark hollow crosshair reticles (`Pin 1`, `Pin 2`, ...) onto a captured
 * video frame JPEG so Vision LLMs inspect the exact pixels inside each target ring.
 */
export async function stampPinsOnImageDataUrl(
  dataUrl: string,
  pins: PinnedTarget[]
): Promise<string> {
  if (!dataUrl || pins.length === 0) return dataUrl;
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || 960;
        const h = img.naturalHeight || 540;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const scale = Math.max(0.75, Math.min(1.6, w / 960));
        for (const pin of pins) {
          const px = Math.max(6, Math.min(w - 6, pin.x * w));
          const py = Math.max(6, Math.min(h - 6, pin.y * h));
          const ringR = Math.round(18 * scale);

          ctx.save();
          ctx.beginPath();
          ctx.arc(px, py, ringR, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
          ctx.lineWidth = Math.max(4, 5 * scale);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(px, py, ringR, 0, Math.PI * 2);
          ctx.strokeStyle = "#5b8cff";
          ctx.lineWidth = Math.max(2.5, 3 * scale);
          ctx.stroke();

          const tickIn = ringR + 2 * scale;
          const tickOut = ringR + 9 * scale;
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = Math.max(1.5, 2 * scale);
          for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as const) {
            ctx.beginPath();
            ctx.moveTo(px + dx * tickIn, py + dy * tickIn);
            ctx.lineTo(px + dx * tickOut, py + dy * tickOut);
            ctx.stroke();
          }

          ctx.beginPath();
          ctx.arc(px, py, Math.max(2.2, 2.6 * scale), 0, Math.PI * 2);
          ctx.fillStyle = "#ff4d6d";
          ctx.fill();

          const label = `Pin ${pin.index}`;
          const fontPx = Math.round(13 * scale);
          ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, sans-serif`;
          const tw = ctx.measureText(label).width;
          const padX = Math.round(8 * scale);
          const badgeW = tw + padX * 2;
          const badgeH = Math.round(22 * scale);
          const placeLeft = px + ringR + 12 * scale + badgeW > w - 8;
          const placeBelow = py - ringR - 8 * scale - badgeH < 8;
          const bx = Math.max(
            8,
            Math.min(
              w - badgeW - 8,
              placeLeft ? px - ringR - 12 * scale - badgeW : px + ringR + 12 * scale
            )
          );
          const by = Math.max(
            8,
            Math.min(
              h - badgeH - 8,
              placeBelow ? py + ringR + 8 * scale : py - ringR - 8 * scale - badgeH
            )
          );

          const anchorX = placeLeft ? bx + badgeW : bx;
          const anchorY = by + badgeH / 2;
          const angle = Math.atan2(anchorY - py, anchorX - px);
          ctx.beginPath();
          ctx.moveTo(px + Math.cos(angle) * ringR, py + Math.sin(angle) * ringR);
          ctx.lineTo(anchorX, anchorY);
          ctx.strokeStyle = "#5b8cff";
          ctx.lineWidth = Math.max(1.5, 2 * scale);
          ctx.stroke();

          const br = Math.round(6 * scale);
          ctx.beginPath();
          ctx.roundRect(bx, by, badgeW, badgeH, br);
          ctx.fillStyle = "rgba(12, 16, 26, 0.9)";
          ctx.fill();
          ctx.strokeStyle = "#5b8cff";
          ctx.lineWidth = Math.max(1.5, 1.8 * scale);
          ctx.stroke();

          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(label, bx + badgeW / 2, by + badgeH / 2 + 0.5);
          ctx.restore();
        }
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
