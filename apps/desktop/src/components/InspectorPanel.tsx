import { memo, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Film,
  Layers,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Volume2,
  X,
} from "lucide-react";
import {
  LUT_PRESETS,
  MOTION_TEMPLATES,
  buildSpeedRampSpec,
  compileMotionTemplateToCode,
  isMotionTemplateId,
  type AudioClip,
  type LutPreset,
  type MediaAsset,
  type OverlayAnimation,
  type OverlayClip,
  type OverlayKind,
  type SpeedRampPreset,
  type TransitionKind,
  type VideoClip,
} from "@video-editor/shared";
import { StudioSelect } from "./StudioSelect";
import { StudioSwitch } from "./StudioSwitch";

export interface InspectorPanelProps {
  selectedOverlay: OverlayClip | null;
  selectedClip: VideoClip | null;
  selectedAudio: AudioClip | null;
  assets: MediaAsset[];
  onUpdateOverlay: (ov: OverlayClip) => void;
  onDeleteOverlay: (id: string) => void;
  onDuplicateOverlay?: (id: string) => void;
  onUpdateClip: (clip: VideoClip) => void;
  onDeleteClip: (id: string) => void;
  onDetachAudio?: (clipId: string) => void;
  onUpdateAudio: (au: AudioClip) => void;
  onDeleteAudio: (id: string) => void;
  onAskAgent: (promptText: string) => void;
  onClearSelection: () => void;
}

const TEXT_COLOR_SWATCHES = ["#ffffff", "#f8fafc", "#111827", "#6ea8fe", "#34d399", "#fbbf24", "#f87171"];
const ACCENT_COLOR_SWATCHES = ["#6ea8fe", "#a78bfa", "#34d399", "#fbbf24", "#f87171", "#f4f4f6"];

function normalizeHex(color: string | null | undefined, fallback: string): string {
  const c = (color || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  }
  return fallback;
}

export const InspectorPanel = memo(function InspectorPanel({
  selectedOverlay,
  selectedClip,
  selectedAudio,
  assets,
  onUpdateOverlay,
  onDeleteOverlay,
  onDuplicateOverlay,
  onUpdateClip,
  onDeleteClip,
  onDetachAudio,
  onUpdateAudio,
  onDeleteAudio,
  onAskAgent,
  onClearSelection,
}: InspectorPanelProps) {
  const [animOpen, setAnimOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  // ── 1. Overlay / Text / AI Motion Template Inspector ────────────────────────
  if (selectedOverlay) {
    const isCustomCanvas = selectedOverlay.kind === "custom_canvas";
    const templateId =
      selectedOverlay.template_id && isMotionTemplateId(selectedOverlay.template_id)
        ? selectedOverlay.template_id
        : null;
    const templateDef = templateId ? MOTION_TEMPLATES[templateId] : null;
    const headerTitle = templateDef
      ? templateDef.label
      : isCustomCanvas
      ? "AI Graphic"
      : "Text";
    const bgMode: "none" | "dark" | "glass" =
      !selectedOverlay.bg_color || selectedOverlay.bg_color === "transparent"
        ? "none"
        : selectedOverlay.bg_color.includes("0.3") || selectedOverlay.bg_color.includes("0.28")
        ? "glass"
        : "dark";

    return (
      <aside className="inspector-panel" data-testid="studio-inspector-panel">
        <div className="inspector-header">
          <div className="inspector-header-title">
            {isCustomCanvas ? <Layers size={13} /> : <Type size={13} />}
            <span>{headerTitle}</span>
            <span className="inspector-id-chip">{selectedOverlay.id.slice(0, 12)}</span>
          </div>
          <div className="inspector-header-actions">
            {onDuplicateOverlay && (
              <button
                type="button"
                className="icon-btn"
                title="Duplicate overlay (⌘D)"
                aria-label="Duplicate overlay"
                onClick={() => onDuplicateOverlay(selectedOverlay.id)}
              >
                <Copy size={12} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn danger"
              title="Delete overlay (Del)"
              aria-label="Delete overlay"
              onClick={() => onDeleteOverlay(selectedOverlay.id)}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Deselect"
              aria-label="Deselect overlay"
              onClick={onClearSelection}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="inspector-scroll">
          {/* A. Typed AI Motion Template structured properties */}
          {templateId && templateDef && (() => {
            const curProps = {
              ...templateDef.defaultProps,
              ...(selectedOverlay.template_props ?? {}),
            };
            const patchProp = (key: string, val: unknown) => {
              const nextProps = { ...curProps, [key]: val };
              onUpdateOverlay({
                ...selectedOverlay,
                text:
                  key === "title" || key === "headline" || key === "label"
                    ? String(val || selectedOverlay.text).slice(0, 80)
                    : selectedOverlay.text,
                template_props: nextProps,
                render_code: compileMotionTemplateToCode(templateId, nextProps),
              });
            };
            return (
              <section className="inspector-section" data-testid="inspector-template-props">
                <div className="inspector-section-title">Template Properties</div>
                <div className="inspector-fields">
                  {templateDef.fields.map((f) => (
                    <div className="inspector-field" key={f.key}>
                      <label className="inspector-label">{f.label}</label>
                      {f.type === "boolean" ? (
                        <StudioSwitch
                          checked={Boolean(curProps[f.key])}
                          onChange={() => patchProp(f.key, !curProps[f.key])}
                          ariaLabel={f.label}
                        />
                      ) : f.type === "select" && f.options ? (
                        <StudioSelect
                          ariaLabel={f.label}
                          value={String(curProps[f.key] ?? f.options[0]!.value)}
                          options={f.options}
                          onChange={(nv) => patchProp(f.key, nv)}
                        />
                      ) : f.type === "number" ? (
                        <input
                          type="number"
                          className="inspector-input"
                          min={f.min}
                          max={f.max}
                          step={f.step ?? 1}
                          value={Number(curProps[f.key] ?? 0)}
                          onChange={(e) => patchProp(f.key, Number(e.target.value))}
                        />
                      ) : f.type === "color" ? (
                        <div className="inspector-color-row">
                          <input
                            type="color"
                            className="inspector-color-picker"
                            value={normalizeHex(String(curProps[f.key] || ""), "#6ea8fe")}
                            onChange={(e) => patchProp(f.key, e.target.value)}
                          />
                          <input
                            type="text"
                            className="inspector-input mono"
                            value={String(curProps[f.key] ?? "")}
                            onChange={(e) => patchProp(f.key, e.target.value)}
                          />
                        </div>
                      ) : (
                        <input
                          type="text"
                          className="inspector-input"
                          value={String(curProps[f.key] ?? "")}
                          onChange={(e) => patchProp(f.key, e.target.value)}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </section>
            );
          })()}

          {/* B. Plain Text / Lower-Third / Subtitle Typography controls */}
          {!isCustomCanvas && (
            <>
              <section className="inspector-section">
                <div className="inspector-section-title">Text</div>
                <textarea
                  className="inspector-textarea"
                  rows={2}
                  aria-label="Overlay text"
                  placeholder="Type your text…"
                  value={selectedOverlay.text}
                  onChange={(e) =>
                    onUpdateOverlay({ ...selectedOverlay, text: e.target.value })
                  }
                  data-testid="inspector-text-input"
                />
                <input
                  type="text"
                  className="inspector-input"
                  aria-label="Subtitle"
                  placeholder="Optional subtitle…"
                  value={selectedOverlay.subtext ?? ""}
                  onChange={(e) =>
                    onUpdateOverlay({
                      ...selectedOverlay,
                      subtext: e.target.value || null,
                    })
                  }
                />
                <div className="inspector-hint">
                  Tip: Double-click text on the video preview to type directly on-canvas.
                </div>
              </section>

              <section className="inspector-section">
                <div className="inspector-section-title">Appearance</div>
                <div className="inspector-fields">
                  <div className="inspector-field">
                    <div className="inspector-row-between">
                      <label className="inspector-label">Size</label>
                      <span className="inspector-value-mono">
                        {Math.round(selectedOverlay.font_size || 52)}px
                      </span>
                    </div>
                    <input
                      type="range"
                      className="inspector-slider"
                      aria-label="Font size"
                      min={18}
                      max={140}
                      step={1}
                      value={Math.round(selectedOverlay.font_size || 52)}
                      onChange={(e) =>
                        onUpdateOverlay({
                          ...selectedOverlay,
                          font_size: Number(e.target.value),
                        })
                      }
                      data-testid="inspector-font-size-slider"
                    />
                  </div>

                  <div className="inspector-field">
                    <label className="inspector-label">Text Color</label>
                    <div className="inspector-color-row">
                      <input
                        type="color"
                        aria-label="Text color picker"
                        className="inspector-color-picker"
                        value={normalizeHex(selectedOverlay.color, "#ffffff")}
                        onChange={(e) =>
                          onUpdateOverlay({ ...selectedOverlay, color: e.target.value })
                        }
                      />
                      <div className="inspector-swatches">
                        {TEXT_COLOR_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            className={`inspector-swatch ${
                              normalizeHex(selectedOverlay.color, "#ffffff").toLowerCase() === hex
                                ? "active"
                                : ""
                            }`}
                            style={{ background: hex }}
                            aria-label={`Set text color ${hex}`}
                            onClick={() => onUpdateOverlay({ ...selectedOverlay, color: hex })}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="inspector-field">
                    <label className="inspector-label">Accent</label>
                    <div className="inspector-color-row">
                      <input
                        type="color"
                        aria-label="Accent color picker"
                        className="inspector-color-picker"
                        value={normalizeHex(selectedOverlay.accent_color, "#6ea8fe")}
                        onChange={(e) =>
                          onUpdateOverlay({ ...selectedOverlay, accent_color: e.target.value })
                        }
                      />
                      <div className="inspector-swatches">
                        {ACCENT_COLOR_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            className={`inspector-swatch ${
                              normalizeHex(selectedOverlay.accent_color, "#6ea8fe").toLowerCase() ===
                              hex
                                ? "active"
                                : ""
                            }`}
                            style={{ background: hex }}
                            aria-label={`Set accent color ${hex}`}
                            onClick={() =>
                              onUpdateOverlay({ ...selectedOverlay, accent_color: hex })
                            }
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="inspector-field">
                    <label className="inspector-label">Backdrop</label>
                    <div className="inspector-seg">
                      {(
                        [
                          ["none", "None", "transparent"],
                          ["glass", "Soft", "rgba(10,12,18,0.32)"],
                          ["dark", "Pill", "rgba(10,12,18,0.72)"],
                        ] as const
                      ).map(([id, lbl, bgVal]) => (
                        <button
                          key={id}
                          type="button"
                          className={bgMode === id ? "active" : ""}
                          onClick={() =>
                            onUpdateOverlay({ ...selectedOverlay, bg_color: bgVal })
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="inspector-field">
                    <label className="inspector-label">Layout</label>
                    <div className="inspector-seg">
                      {(
                        [
                          ["title", "Title"],
                          ["lower_third", "Lower Third"],
                          ["subtitle", "Caption"],
                        ] as Array<[OverlayKind, string]>
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={selectedOverlay.kind === k ? "active" : ""}
                          onClick={() =>
                            onUpdateOverlay({
                              ...selectedOverlay,
                              kind: k,
                              y: k === "lower_third" ? 0.82 : k === "subtitle" ? 0.88 : selectedOverlay.y,
                            })
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {/* C. Raw AI Custom Canvas label */}
          {isCustomCanvas && !templateDef && (
            <section className="inspector-section">
              <div className="inspector-section-title">Graphic Label</div>
              <input
                type="text"
                className="inspector-input"
                aria-label="Graphic label"
                value={selectedOverlay.text}
                onChange={(e) =>
                  onUpdateOverlay({ ...selectedOverlay, text: e.target.value })
                }
              />
            </section>
          )}

          {/* D. Position & Timing (shared across all overlays) */}
          <section className="inspector-section">
            <div className="inspector-row-between">
              <div className="inspector-section-title" style={{ marginBottom: 0 }}>
                Position &amp; Timing
              </div>
              <button
                type="button"
                className="inspector-link-btn"
                onClick={() => onUpdateOverlay({ ...selectedOverlay, x: 0.5, y: 0.5 })}
                title="Center on canvas"
              >
                <RotateCcw size={10} /> Center
              </button>
            </div>
            <div className="inspector-grid-2">
              <div className="inspector-field">
                <label className="inspector-label">X (%)</label>
                <input
                  type="number"
                  className="inspector-input mono"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round((selectedOverlay.x ?? 0.5) * 100)}
                  onChange={(e) =>
                    onUpdateOverlay({
                      ...selectedOverlay,
                      x: Math.max(0, Math.min(1, Number(e.target.value) / 100)),
                    })
                  }
                />
              </div>
              <div className="inspector-field">
                <label className="inspector-label">Y (%)</label>
                <input
                  type="number"
                  className="inspector-input mono"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round((selectedOverlay.y ?? 0.5) * 100)}
                  onChange={(e) =>
                    onUpdateOverlay({
                      ...selectedOverlay,
                      y: Math.max(0, Math.min(1, Number(e.target.value) / 100)),
                    })
                  }
                />
              </div>
              <div className="inspector-field">
                <label className="inspector-label">Start (s)</label>
                <input
                  type="number"
                  className="inspector-input mono"
                  min={0}
                  step={0.1}
                  value={Number(selectedOverlay.timeline_start.toFixed(2))}
                  onChange={(e) =>
                    onUpdateOverlay({
                      ...selectedOverlay,
                      timeline_start: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
              <div className="inspector-field">
                <label className="inspector-label">Duration (s)</label>
                <input
                  type="number"
                  className="inspector-input mono"
                  min={0.3}
                  step={0.1}
                  value={Number(selectedOverlay.duration.toFixed(2))}
                  onChange={(e) =>
                    onUpdateOverlay({
                      ...selectedOverlay,
                      duration: Math.max(0.3, Number(e.target.value) || 0.3),
                    })
                  }
                />
              </div>
            </div>
          </section>

          {/* E. Collapsible Animation section for plain text */}
          {!isCustomCanvas && (
            <section className="inspector-section">
              <button
                type="button"
                className="inspector-collapse-toggle"
                onClick={() => setAnimOpen((v) => !v)}
              >
                {animOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>Animation</span>
                <span className="inspector-collapse-meta">
                  {(selectedOverlay.animation ?? "fade").replace("_", " ")}
                </span>
              </button>
              {animOpen && (
                <div className="inspector-fields" style={{ marginTop: 8 }}>
                  <StudioSelect
                    ariaLabel="Overlay animation"
                    value={selectedOverlay.animation ?? "fade"}
                    options={[
                      { value: "fade", label: "Fade" },
                      { value: "slide_up", label: "Slide Up" },
                      { value: "pop", label: "Pop" },
                      { value: "typewriter", label: "Typewriter" },
                    ]}
                    onChange={(v) =>
                      onUpdateOverlay({
                        ...selectedOverlay,
                        animation: v as OverlayAnimation,
                      })
                    }
                  />
                </div>
              )}
            </section>
          )}

          {/* F. AI Refine shortcut & optional code preview for custom_canvas */}
          <section className="inspector-section">
            <button
              type="button"
              className="btn btn-sm inspector-ai-btn"
              onClick={() =>
                onAskAgent(
                  `Refine overlay @${selectedOverlay.id} ("${(selectedOverlay.text || headerTitle).slice(0, 40)}"): `
                )
              }
              data-testid="inspector-ask-agent-btn"
            >
              <Sparkles size={12} />
              <span>Ask Agent to Refine…</span>
            </button>

            {templateId && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: "100%", justifyContent: "center", marginTop: 6 }}
                onClick={() =>
                  onUpdateOverlay({
                    ...selectedOverlay,
                    template_id: null,
                    template_props: null,
                  })
                }
              >
                <Code2 size={12} />
                <span>Convert to Custom Code</span>
              </button>
            )}

            {isCustomCanvas && selectedOverlay.render_code && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="inspector-collapse-toggle"
                  onClick={() => setCodeOpen((v) => !v)}
                >
                  {codeOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>Render Code</span>
                  <span className="inspector-collapse-meta">
                    {selectedOverlay.render_code.split("\n").length} lines
                  </span>
                </button>
                {codeOpen && (
                  <pre className="inspector-code-preview">{selectedOverlay.render_code}</pre>
                )}
              </div>
            )}
          </section>
        </div>
      </aside>
    );
  }

  // ── 2. Video Clip Inspector ─────────────────────────────────────────────────
  if (selectedClip) {
    const clipAsset = assetMap.get(selectedClip.asset_id);
    const clipColor = selectedClip.color ?? {
      brightness: 0,
      contrast: 1,
      saturation: 1,
    };
    const speedVal =
      selectedClip.speed_ramp?.preset && selectedClip.speed_ramp.preset !== "none"
        ? `ramp:${selectedClip.speed_ramp.preset}`
        : String(selectedClip.speed || 1);

    return (
      <aside className="inspector-panel" data-testid="studio-inspector-panel">
        <div className="inspector-header">
          <div className="inspector-header-title">
            <Film size={13} />
            <span>{selectedClip.label || clipAsset?.filename || "Video Clip"}</span>
          </div>
          <div className="inspector-header-actions">
            <button
              type="button"
              className="icon-btn danger"
              title="Delete clip"
              aria-label="Delete clip"
              onClick={() => onDeleteClip(selectedClip.id)}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Deselect"
              aria-label="Deselect clip"
              onClick={onClearSelection}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="inspector-scroll">
          <section className="inspector-section">
            <div className="inspector-section-title">Timing &amp; Motion</div>
            <div className="inspector-fields">
              <div className="inspector-grid-2">
                <div className="inspector-field">
                  <label className="inspector-label">Start (s)</label>
                  <div className="inspector-static-val mono">
                    {selectedClip.timeline_start.toFixed(2)}s
                  </div>
                </div>
                <div className="inspector-field">
                  <label className="inspector-label">Duration (s)</label>
                  <input
                    type="number"
                    className="inspector-input mono"
                    min={0.3}
                    step={0.1}
                    value={Number(selectedClip.duration.toFixed(2))}
                    onChange={(e) =>
                      onUpdateClip({
                        ...selectedClip,
                        duration: Math.max(0.3, Number(e.target.value) || 0.3),
                      })
                    }
                  />
                </div>
              </div>

              <div className="inspector-field">
                <label className="inspector-label">Speed / Ramp</label>
                <StudioSelect
                  ariaLabel="Clip speed"
                  value={speedVal}
                  options={[
                    { value: "0.5", label: "0.5× Slow" },
                    { value: "0.75", label: "0.75×" },
                    { value: "1", label: "1.0× Normal" },
                    { value: "1.5", label: "1.5×" },
                    { value: "2", label: "2.0× Fast" },
                    { value: "ramp:beat_drop", label: "Ramp: Beat Drop" },
                    { value: "ramp:hero_slowmo", label: "Ramp: Hero Slow-Mo" },
                    { value: "ramp:whip_in", label: "Ramp: Whip In" },
                  ]}
                  onChange={(v) => {
                    if (v.startsWith("ramp:")) {
                      const preset = v.slice(5) as SpeedRampPreset;
                      onUpdateClip({
                        ...selectedClip,
                        speed: 1,
                        speed_ramp: buildSpeedRampSpec(preset, selectedClip.duration),
                      });
                    } else {
                      onUpdateClip({
                        ...selectedClip,
                        speed: Number(v) || 1,
                        speed_ramp: null,
                      });
                    }
                  }}
                />
              </div>

              <div className="inspector-field">
                <label className="inspector-label">Transition In</label>
                <StudioSelect
                  ariaLabel="Transition in"
                  value={selectedClip.transition_in || "cut"}
                  options={[
                    { value: "cut", label: "Cut" },
                    { value: "crossfade", label: "Crossfade" },
                    { value: "dip_black", label: "Dip to Black" },
                    { value: "whip_left", label: "Whip Pan" },
                    { value: "zoom_in", label: "Zoom In" },
                  ]}
                  onChange={(v) =>
                    onUpdateClip({
                      ...selectedClip,
                      transition_in: v as TransitionKind,
                    })
                  }
                />
              </div>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-title">Transform &amp; Video</div>
            <div className="inspector-fields">
              <div className="inspector-field">
                <div className="inspector-row-between">
                  <label className="inspector-label">Opacity</label>
                  <span className="inspector-value-mono">
                    {Math.round((selectedClip.opacity ?? 1) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  className="inspector-slider"
                  min={0}
                  max={1}
                  step={0.05}
                  value={selectedClip.opacity ?? 1}
                  onChange={(e) =>
                    onUpdateClip({ ...selectedClip, opacity: Number(e.target.value) })
                  }
                />
              </div>
              <div className="inspector-row-between">
                <label className="inspector-label">Flip Horizontal</label>
                <StudioSwitch
                  checked={Boolean(selectedClip.flip_h)}
                  onChange={() =>
                    onUpdateClip({ ...selectedClip, flip_h: !selectedClip.flip_h })
                  }
                  ariaLabel="Flip horizontal"
                />
              </div>
              <div className="inspector-row-between">
                <label className="inspector-label">Stabilize</label>
                <StudioSwitch
                  checked={Boolean(selectedClip.stabilize)}
                  onChange={() =>
                    onUpdateClip({ ...selectedClip, stabilize: !selectedClip.stabilize })
                  }
                  ariaLabel="Stabilize footage"
                />
              </div>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-row-between">
              <div className="inspector-section-title" style={{ marginBottom: 0 }}>
                Color &amp; Look
              </div>
              <button
                type="button"
                className="inspector-link-btn"
                onClick={() =>
                  onUpdateClip({
                    ...selectedClip,
                    color: {
                      brightness: 0,
                      contrast: 1,
                      saturation: 1,
                      temperature: 0,
                      tint: 0,
                      exposure: 0,
                      highlights: 0,
                      shadows: 0,
                      lut_preset: "none",
                      lut_path: null,
                    },
                  })
                }
              >
                <RotateCcw size={10} /> Reset
              </button>
            </div>
            <div className="inspector-fields" style={{ marginTop: 8 }}>
              <div className="inspector-field">
                <label className="inspector-label">Film LUT</label>
                <StudioSelect
                  ariaLabel="Film LUT"
                  value={clipColor.lut_preset || "none"}
                  options={Object.values(LUT_PRESETS).map((l) => ({ value: l.id, label: l.label }))}
                  onChange={(v) =>
                    onUpdateClip({
                      ...selectedClip,
                      color: { ...clipColor, lut_preset: v as LutPreset },
                    })
                  }
                />
              </div>
              {(
                [
                  ["Exposure", "exposure", -1, 1, 0.05, 0],
                  ["Contrast", "contrast", 0.65, 1.45, 0.05, 1],
                  ["Saturation", "saturation", 0, 1.8, 0.05, 1],
                  ["Temperature", "temperature", -1, 1, 0.05, 0],
                ] as const
              ).map(([lbl, field, minV, maxV, stepV, defV]) => {
                const val = Number(clipColor[field] ?? defV);
                return (
                  <div className="inspector-field" key={field}>
                    <div className="inspector-row-between">
                      <label className="inspector-label">{lbl}</label>
                      <span className="inspector-value-mono">{val.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      className="inspector-slider"
                      min={minV}
                      max={maxV}
                      step={stepV}
                      value={val}
                      onChange={(e) =>
                        onUpdateClip({
                          ...selectedClip,
                          color: { ...clipColor, [field]: Number(e.target.value) },
                        })
                      }
                    />
                  </div>
                );
              })}
            </div>
          </section>

          {clipAsset?.has_audio && (
            <section className="inspector-section">
              <div className="inspector-section-title">Clip Audio</div>
              <div className="inspector-fields">
                <div className="inspector-field">
                  <div className="inspector-row-between">
                    <label className="inspector-label">Volume</label>
                    <span className="inspector-value-mono">
                      {Math.round((selectedClip.volume ?? 1) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    className="inspector-slider"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={selectedClip.volume ?? 1}
                    onChange={(e) =>
                      onUpdateClip({ ...selectedClip, volume: Number(e.target.value) })
                    }
                  />
                </div>
                {onDetachAudio && selectedClip.volume > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ width: "100%", justifyContent: "center" }}
                    onClick={() => onDetachAudio(selectedClip.id)}
                  >
                    <Scissors size={12} />
                    <span>Detach Audio (⌥⌘B)</span>
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </aside>
    );
  }

  // ── 3. Audio Clip Inspector ─────────────────────────────────────────────────
  if (selectedAudio) {
    const auAsset = assetMap.get(selectedAudio.asset_id);
    const trackLabel =
      selectedAudio.track === 1
        ? "A1 Voice"
        : selectedAudio.track === 3
        ? "A3 SFX"
        : "A2 Music";

    return (
      <aside className="inspector-panel" data-testid="studio-inspector-panel">
        <div className="inspector-header">
          <div className="inspector-header-title">
            <Volume2 size={13} />
            <span>{trackLabel}</span>
            <span className="inspector-id-chip">
              {(auAsset?.filename || selectedAudio.asset_id).slice(0, 16)}
            </span>
          </div>
          <div className="inspector-header-actions">
            <button
              type="button"
              className="icon-btn danger"
              title="Remove audio clip"
              aria-label="Remove audio clip"
              onClick={() => onDeleteAudio(selectedAudio.id)}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Deselect"
              aria-label="Deselect audio"
              onClick={onClearSelection}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        <div className="inspector-scroll">
          <section className="inspector-section">
            <div className="inspector-section-title">Mix &amp; Fades</div>
            <div className="inspector-fields">
              <div className="inspector-field">
                <div className="inspector-row-between">
                  <label className="inspector-label">Volume</label>
                  <span className="inspector-value-mono">
                    {Math.round(selectedAudio.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  className="inspector-slider"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={selectedAudio.volume}
                  onChange={(e) =>
                    onUpdateAudio({ ...selectedAudio, volume: Number(e.target.value) })
                  }
                />
              </div>

              <div className="inspector-grid-2">
                <div className="inspector-field">
                  <label className="inspector-label">Fade In (s)</label>
                  <input
                    type="number"
                    className="inspector-input mono"
                    min={0}
                    max={8}
                    step={0.1}
                    value={Number(selectedAudio.fade_in.toFixed(1))}
                    onChange={(e) =>
                      onUpdateAudio({
                        ...selectedAudio,
                        fade_in: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </div>
                <div className="inspector-field">
                  <label className="inspector-label">Fade Out (s)</label>
                  <input
                    type="number"
                    className="inspector-input mono"
                    min={0}
                    max={8}
                    step={0.1}
                    value={Number(selectedAudio.fade_out.toFixed(1))}
                    onChange={(e) =>
                      onUpdateAudio({
                        ...selectedAudio,
                        fade_out: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </div>
              </div>

              {selectedAudio.track === 2 && (
                <div className="inspector-row-between">
                  <label className="inspector-label">Lower for Voice</label>
                  <StudioSwitch
                    checked={Boolean(selectedAudio.duck_under_speech)}
                    onChange={() =>
                      onUpdateAudio({
                        ...selectedAudio,
                        duck_under_speech: !selectedAudio.duck_under_speech,
                      })
                    }
                    ariaLabel="Lower music under voice"
                  />
                </div>
              )}
            </div>
          </section>
        </div>
      </aside>
    );
  }

  // ── 4. Clean Empty State ────────────────────────────────────────────────────
  return (
    <aside className="inspector-panel inspector-empty" data-testid="studio-inspector-panel">
      <div className="inspector-empty-body">
        <SlidersHorizontal size={22} className="inspector-empty-icon" />
        <div className="inspector-empty-title">Nothing selected</div>
        <div className="inspector-empty-sub">
          Click any text, AI graphic, video clip, or audio track to inspect and adjust its properties.
        </div>
      </div>
    </aside>
  );
});
