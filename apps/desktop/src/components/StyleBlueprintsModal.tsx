import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Film,
  Layers,
  Loader2,
  Palette,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  buildStyleBlueprintFromFingerprint,
  formatStyleBlueprintForDirector,
  type ReferenceVideoFingerprint,
  type StyleBlueprint,
} from "@video-editor/shared";
import {
  analyzeLocalReferenceVideo,
  deleteStyleRecipe,
  listStyleRecipes,
  saveStyleRecipe,
} from "../api/studioApi";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

export interface StyleBlueprintsModalProps {
  projectDir?: string;
  onApplyBlueprint: (directive: string, recipe: StyleBlueprint) => void;
  onClose: () => void;
}

export const StyleBlueprintsModal = memo(function StyleBlueprintsModal({
  projectDir,
  onApplyBlueprint,
  onClose,
}: StyleBlueprintsModalProps) {
  const idPrefix = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  useModalFocusTrap(true, dialogRef);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [filePath, setFilePath] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeErr, setAnalyzeErr] = useState<string | null>(null);
  const [analyzedFp, setAnalyzedFp] = useState<ReferenceVideoFingerprint | null>(null);
  const [contactSheetUrl, setContactSheetUrl] = useState<string | null>(null);
  const [recipeName, setRecipeName] = useState("");
  const [saving, setSaving] = useState(false);

  const [recipes, setRecipes] = useState<StyleBlueprint[]>([]);
  const [loadingRecipes, setLoadingRecipes] = useState(true);
  const [recipesErr, setRecipesErr] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const refreshRecipes = useCallback(async () => {
    setLoadingRecipes(true);
    setRecipesErr(null);
    try {
      const list = await listStyleRecipes();
      if (!mountedRef.current) return;
      setRecipes(list);
    } catch (err) {
      if (!mountedRef.current) return;
      setRecipesErr(err instanceof Error ? err.message : "Failed to load saved recipes.");
    } finally {
      if (mountedRef.current) {
        setLoadingRecipes(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshRecipes();
  }, [refreshRecipes]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const handleAnalyze = async () => {
    const trimmed = filePath.trim();
    if (!trimmed || analyzing) return;
    setAnalyzing(true);
    setAnalyzeErr(null);
    try {
      const res = await analyzeLocalReferenceVideo({
        filePath: trimmed,
        projectDir,
        maxFrames: 9,
      });
      if (!mountedRef.current) return;
      if (!res?.ok || !res.fingerprint) {
        throw new Error("Reference analysis returned an empty fingerprint.");
      }
      setAnalyzedFp(res.fingerprint);
      setContactSheetUrl(res.contactSheetDataUrl ?? null);
      const stem = (res.fingerprint.filename || "")
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .trim();
      setRecipeName(stem ? `${stem} Style` : "Reference Style");
    } catch (err) {
      if (!mountedRef.current) return;
      setAnalyzeErr(err instanceof Error ? err.message : "Failed to analyze reference video.");
    } finally {
      if (mountedRef.current) {
        setAnalyzing(false);
      }
    }
  };

  const handleSaveRecipe = async () => {
    if (!analyzedFp || saving) return;
    const trimmedName =
      recipeName.trim() || `${(analyzedFp.filename || "Reference").replace(/\.[^.]+$/, "")} Style`;
    setSaving(true);
    setAnalyzeErr(null);
    try {
      const bp = buildStyleBlueprintFromFingerprint(analyzedFp, { name: trimmedName });
      await saveStyleRecipe(bp);
      if (!mountedRef.current) return;
      await refreshRecipes();
    } catch (err) {
      if (!mountedRef.current) return;
      setAnalyzeErr(err instanceof Error ? err.message : "Failed to save style recipe.");
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setRecipesErr(null);
    try {
      await deleteStyleRecipe(id);
      if (!mountedRef.current) return;
      setRecipes((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      if (!mountedRef.current) return;
      setRecipesErr(err instanceof Error ? err.message : "Failed to delete recipe.");
    } finally {
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const pathInputId = `${idPrefix}-ref-path`;
  const recipeNameId = `${idPrefix}-recipe-name`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-card blueprint-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Reference Style Blueprints"
        data-testid="style-blueprints-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="export-modal-header">
          <div className="export-modal-title-wrap">
            <Layers size={15} color="var(--accent)" />
            <span className="export-modal-title">Reference Style Blueprints</span>
            <span className="export-spec-pill">Pacing · Palette · Rhythm DNA</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        <div className="blueprint-modal-body">
          {/* Section 1: Extract Style DNA from Reference Video */}
          <section className="blueprint-section">
            <div className="blueprint-section-title">
              <Film size={13} />
              <span>Extract Style DNA from Reference Video</span>
            </div>
            <p className="blueprint-section-hint">
              Analyze a local video&apos;s cut cadence, luminance/color balance, and audio tempo without copying its content.
            </p>
            <div className="blueprint-input-row">
              <label htmlFor={pathInputId} className="sr-only">
                Local reference video path
              </label>
              <input
                id={pathInputId}
                data-autofocus
                type="text"
                className="inspector-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder="/path/to/reference.mp4"
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAnalyze();
                  }
                }}
                data-testid="blueprint-path-input"
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={analyzing || !filePath.trim()}
                onClick={() => void handleAnalyze()}
                data-testid="blueprint-analyze-btn"
              >
                {analyzing ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />}
                <span>{analyzing ? "Analyzing..." : "Analyze Reference"}</span>
              </button>
            </div>

            {analyzeErr && <div className="blueprint-error">{analyzeErr}</div>}

            {analyzedFp && (
              <div className="blueprint-result-card" data-testid="blueprint-analysis-result">
                {contactSheetUrl && (
                  <img
                    src={contactSheetUrl}
                    alt={`Contact sheet for ${analyzedFp.filename}`}
                    className="blueprint-contact-sheet"
                  />
                )}
                <div className="blueprint-metrics-grid">
                  <div className="blueprint-metric">
                    <span className="blueprint-metric-label">Shots</span>
                    <span className="blueprint-metric-val">
                      {Number.isFinite(analyzedFp.shot_count) ? analyzedFp.shot_count : 0} (
                      {Number.isFinite(analyzedFp.cuts_per_minute)
                        ? analyzedFp.cuts_per_minute.toFixed(1)
                        : "0.0"}{" "}
                      cuts/min)
                    </span>
                  </div>
                  <div className="blueprint-metric">
                    <span className="blueprint-metric-label">Avg Shot</span>
                    <span className="blueprint-metric-val">
                      {Number.isFinite(analyzedFp.avg_shot_sec)
                        ? analyzedFp.avg_shot_sec.toFixed(2)
                        : "0.00"}
                      s ({analyzedFp.aspect_ratio || "16:9"})
                    </span>
                  </div>
                  <div className="blueprint-metric">
                    <span className="blueprint-metric-label">Tone</span>
                    <span className="blueprint-metric-val">
                      Luma{" "}
                      {Math.round(
                        (Number.isFinite(analyzedFp.avg_brightness) ? analyzedFp.avg_brightness : 0.5) *
                          100
                      )}
                      % · Contrast{" "}
                      {Math.round(
                        (Number.isFinite(analyzedFp.avg_contrast) ? analyzedFp.avg_contrast : 0.5) *
                          100
                      )}
                      %
                    </span>
                  </div>
                  <div className="blueprint-metric">
                    <span className="blueprint-metric-label">Audio</span>
                    <span className="blueprint-metric-val">
                      {analyzedFp.has_audio
                        ? `${analyzedFp.audio_class || "audio"}${
                            typeof analyzedFp.bpm === "number" && Number.isFinite(analyzedFp.bpm)
                              ? ` · ~${Math.round(analyzedFp.bpm)} BPM`
                              : ""
                          }`
                        : "Silent"}
                    </span>
                  </div>
                </div>

                {analyzedFp.dominant_palette.length > 0 && (
                  <div className="blueprint-palette-row">
                    <Palette size={12} color="var(--text-3)" />
                    <div className="blueprint-swatches">
                      {analyzedFp.dominant_palette.slice(0, 6).map((hex) => (
                        <span
                          key={hex}
                          className="blueprint-swatch"
                          style={{ background: hex }}
                          title={hex}
                        />
                      ))}
                    </div>
                  </div>
                )}

                <div className="blueprint-save-row">
                  <label htmlFor={recipeNameId} className="sr-only">
                    Recipe name
                  </label>
                  <input
                    id={recipeNameId}
                    type="text"
                    className="inspector-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder="Recipe name"
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    data-testid="blueprint-recipe-name-input"
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={saving || !recipeName.trim()}
                    onClick={() => void handleSaveRecipe()}
                    data-testid="blueprint-save-recipe-btn"
                  >
                    {saving ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
                    <span>Save Recipe</span>
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Section 2: Saved Style Recipes */}
          <section className="blueprint-section">
            <div className="blueprint-section-title">
              <Palette size={13} />
              <span>Saved Style Recipes ({recipes.length})</span>
            </div>

            {recipesErr && <div className="blueprint-error">{recipesErr}</div>}

            {loadingRecipes ? (
              <div className="blueprint-empty">
                <Loader2 size={13} className="spin" />
                <span>Loading saved recipes...</span>
              </div>
            ) : recipes.length === 0 ? (
              <div className="blueprint-empty">
                No saved style recipes yet. Analyze any local reference video above and click Save Recipe.
              </div>
            ) : (
              <div className="blueprint-recipes-list" data-testid="blueprint-recipes-list">
                {recipes.map((recipe) => {
                  const fp = recipe.fingerprint;
                  const cpm =
                    typeof fp?.cuts_per_minute === "number" && Number.isFinite(fp.cuts_per_minute)
                      ? fp.cuts_per_minute.toFixed(1)
                      : "0.0";
                  const avgShot =
                    typeof fp?.avg_shot_sec === "number" && Number.isFinite(fp.avg_shot_sec)
                      ? fp.avg_shot_sec.toFixed(1)
                      : "0.0";
                  const aspect = fp?.aspect_ratio || "16:9";
                  const bpmLabel =
                    typeof fp?.bpm === "number" && Number.isFinite(fp.bpm)
                      ? ` · ~${Math.round(fp.bpm)} BPM`
                      : "";
                  const palette = Array.isArray(fp?.dominant_palette) ? fp.dominant_palette : [];
                  return (
                    <div
                      key={recipe.id}
                      className="blueprint-recipe-card"
                      data-testid="blueprint-recipe-card"
                    >
                      <div className="blueprint-recipe-top">
                        <div className="blueprint-recipe-info">
                          <div className="blueprint-recipe-name" title={recipe.name}>
                            {recipe.name}
                          </div>
                          <div className="blueprint-recipe-meta">
                            {cpm} cuts/min · avg {avgShot}s · {aspect}
                            {bpmLabel}
                          </div>
                        </div>
                        <div className="blueprint-swatches">
                          {palette.slice(0, 5).map((hex) => (
                            <span
                              key={hex}
                              className="blueprint-swatch"
                              style={{ background: hex }}
                              title={hex}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="blueprint-recipe-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          data-testid="blueprint-apply-btn"
                          onClick={() =>
                            onApplyBlueprint(formatStyleBlueprintForDirector(recipe), recipe)
                          }
                        >
                          <Sparkles size={12} />
                          <span>Apply in Director</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={deletingId === recipe.id}
                          aria-label={`Delete recipe ${recipe.name}`}
                          data-testid="blueprint-delete-btn"
                          onClick={() => void handleDelete(recipe.id)}
                        >
                          <Trash2 size={12} />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="export-modal-footer">
          <div />
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
});
