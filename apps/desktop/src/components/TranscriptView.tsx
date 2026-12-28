import { memo, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Captions,
  Film,
  Mic,
  Scissors,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  buildTimelineTranscript,
  type CaptionStyle,
  type MediaAsset,
  type Timeline,
} from "@video-editor/shared";

interface TranscriptViewProps {
  timeline: Timeline | null;
  assets: MediaAsset[];
  currentTime: number;
  onSeek: (time: number) => void;
  onDeleteRange: (startSec: number, endSec: number) => void;
  onRemoveFillers: () => void;
  onGenerateCaptions: (style: CaptionStyle) => void;
  onAutoMatchBRoll: () => void;
  onTranscribeSpeech: (scriptText?: string) => Promise<void>;
  onSynthesizeScript?: (scriptText: string) => Promise<void>;
  defaultCaptionStyle?: CaptionStyle;
  busy?: boolean;
}

function fmtMmSs(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${r.toFixed(1).padStart(4, "0")}`;
}

export const TranscriptView = memo(function TranscriptView({
  timeline,
  assets,
  currentTime,
  onSeek,
  onDeleteRange,
  onRemoveFillers,
  onGenerateCaptions,
  onAutoMatchBRoll,
  onTranscribeSpeech,
  onSynthesizeScript,
  defaultCaptionStyle = "clean",
  busy = false,
}: TranscriptViewProps) {
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(defaultCaptionStyle);
  useEffect(() => {
    setCaptionStyle(defaultCaptionStyle);
  }, [defaultCaptionStyle]);
  const hasExistingCaptions = useMemo(
    () =>
      Boolean(
        timeline?.overlays.some(
          (o) => o.id.startsWith("cap_") || (o.subtext || "").startsWith("caption:")
        )
      ),
    [timeline]
  );
  const [selectedStart, setSelectedStart] = useState<number | null>(null);
  const [selectedEnd, setSelectedEnd] = useState<number | null>(null);
  const [scriptOpen, setScriptOpen] = useState(false);
  const [scriptDraft, setScriptDraft] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    const onOpenScript = () => setScriptOpen(true);
    window.addEventListener("cutgraph:open-transcript-script", onOpenScript);
    return () => window.removeEventListener("cutgraph:open-transcript-script", onOpenScript);
  }, []);

  const segments = useMemo(
    () => (timeline ? buildTimelineTranscript(timeline, assets) : []),
    [timeline, assets]
  );

  const fillerCount = useMemo(
    () => segments.reduce((sum, seg) => sum + seg.words.filter((w) => w.filler).length, 0),
    [segments]
  );

  const hasSpeechSource = useMemo(() => {
    if (!timeline) return false;
    const hasVo = timeline.audio_clips.some((a) => a.track === 1);
    const hasSpokenVideo = timeline.video_clips.some((c) => {
      const a = assets.find((x) => x.id === c.asset_id);
      return a?.kind === "video" && a.has_audio;
    });
    return hasVo || hasSpokenVideo;
  }, [timeline, assets]);

  const handleWordClick = (start: number, end: number, shiftKey: boolean) => {
    onSeek(start);
    if (shiftKey && selectedStart !== null) {
      setSelectedStart(Math.min(selectedStart, start));
      setSelectedEnd(Math.max(selectedEnd ?? end, end));
    } else {
      setSelectedStart(start);
      setSelectedEnd(end);
    }
  };

  const handleCutSelection = () => {
    if (selectedStart === null || selectedEnd === null) return;
    onDeleteRange(selectedStart, selectedEnd);
    setSelectedStart(null);
    setSelectedEnd(null);
  };

  const handleSyncScript = async () => {
    const clean = scriptDraft.trim();
    if (!clean) return;
    setTranscribing(true);
    setErrMsg(null);
    try {
      if (hasSpeechSource) {
        await onTranscribeSpeech(clean);
      } else if (onSynthesizeScript) {
        await onSynthesizeScript(clean);
      }
      setScriptOpen(false);
      setScriptDraft("");
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setTranscribing(false);
    }
  };

  return (
    <div className="transcript-view" data-testid="transcript-view">
      <div className="transcript-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {selectedStart !== null && selectedEnd !== null && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleCutSelection}
              title="Delete the selected words from your video timeline (⌘Z to undo)"
              data-testid="transcript-cut-selection-btn"
            >
              <Trash2 size={11} />
              Cut {fmtMmSs(selectedStart)}–{fmtMmSs(selectedEnd)}
            </button>
          )}

          {fillerCount > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onRemoveFillers}
              title="Automatically cut all detected filler words (um, uh, etc.)"
              data-testid="transcript-cut-fillers-btn"
            >
              <Scissors size={11} />
              Cut {fillerCount} {fillerCount === 1 ? "Filler" : "Fillers"}
            </button>
          )}

          {segments.length > 0 && (
            <>
              <div className="pill-group" title="Caption style (updates live if captions exist)">
                {(["clean", "pop", "cinema"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`pill-btn ${captionStyle === s ? "active" : ""}`}
                    aria-label={`Caption style: ${s}`}
                    aria-pressed={captionStyle === s}
                    style={{ padding: "2px 7px", fontSize: 10.5, textTransform: "capitalize" }}
                    onClick={() => {
                      setCaptionStyle(s);
                      if (hasExistingCaptions) {
                        onGenerateCaptions(s);
                      }
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{
                  borderColor: "rgba(108, 140, 255, 0.45)",
                  background: "rgba(108, 140, 255, 0.16)",
                  color: "#dbe5ff",
                }}
                onClick={() => onGenerateCaptions(captionStyle)}
                title="Generate word-synced animated captions from this transcript"
                data-testid="transcript-generate-captions-btn"
              >
                <Captions size={11} />
                Auto-Captions
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onAutoMatchBRoll}
                title="Match spoken phrases to visual B-roll clips on V2"
                data-testid="transcript-match-broll-btn"
              >
                <Film size={11} />
                Match B-Roll
              </button>
            </>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {hasSpeechSource && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || transcribing}
              onClick={async () => {
                setTranscribing(true);
                setErrMsg(null);
                try {
                  await onTranscribeSpeech();
                } catch (e) {
                  setErrMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setTranscribing(false);
                }
              }}
              data-testid="transcript-auto-btn"
            >
              <Sparkles size={11} />
              {transcribing ? "Transcribing..." : "Transcribe Audio"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setScriptOpen((v) => !v)}
            data-testid="transcript-script-toggle-btn"
          >
            <Mic size={11} />
            {hasSpeechSource ? "Sync Script" : "Add Narration"}
          </button>
        </div>
      </div>

      {errMsg && (
        <div
          className="transcript-error-bar"
          role="alert"
          data-testid="transcript-error-bar"
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <AlertTriangle size={12} style={{ flexShrink: 0 }} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{errMsg}</span>
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setErrMsg(null)}
            aria-label="Dismiss transcript error"
            style={{ padding: "1px 4px", flexShrink: 0 }}
          >
            <X size={11} />
          </button>
        </div>
      )}

      {scriptOpen && (
        <div className="transcript-script-box" data-testid="transcript-script-box">
          <textarea
            rows={2}
            aria-label={hasSpeechSource ? "Spoken script to align" : "Narration script to synthesize"}
            value={scriptDraft}
            onChange={(e) => setScriptDraft(e.target.value)}
            placeholder={
              hasSpeechSource
                ? "Paste your spoken script here to align word-level timestamps & captions..."
                : "Type narration to generate a voiceover track + word-synced captions..."
            }
          />
          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginTop: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => setScriptOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!scriptDraft.trim() || transcribing || busy}
              onClick={() => void handleSyncScript()}
              data-testid="transcript-sync-submit-btn"
            >
              {transcribing
                ? "Working..."
                : hasSpeechSource
                ? "Sync Words"
                : "Generate VO + Transcript"}
            </button>
          </div>
        </div>
      )}

      {segments.length === 0 ? (
        <div className="transcript-empty">
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-1)" }}>
            No transcript yet
          </div>
          <div style={{ fontSize: 11, color: "var(--text-3)", maxWidth: 420 }}>
            {hasSpeechSource
              ? "Click Transcribe Audio or paste a script to edit video by deleting words and add word-synced captions."
              : "Click Add Narration (or type /voiceover in chat) to generate timed speech, edit by text, and add word-level captions."}
          </div>
        </div>
      ) : (
        <div className="transcript-body">
          {segments.map((seg) => (
            <div key={seg.id} className="transcript-segment">
              <div className="transcript-seg-meta">
                <button
                  type="button"
                  className="transcript-time-btn"
                  aria-label={`Jump playhead to ${fmtMmSs(seg.timeline_start)}`}
                  onClick={() => onSeek(seg.timeline_start)}
                >
                  {fmtMmSs(seg.timeline_start)}
                </button>
                <span className="transcript-seg-label">{seg.label}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ padding: "1px 5px", marginLeft: "auto" }}
                  onClick={() => onDeleteRange(seg.timeline_start, seg.timeline_end)}
                  title="Cut this entire sentence from the timeline"
                  aria-label="Cut sentence"
                >
                  <Scissors size={10} />
                </button>
              </div>
              <div className="transcript-words">
                {seg.words.map((w) => {
                  const isActive =
                    currentTime >= w.timeline_start - 0.04 &&
                    currentTime <= w.timeline_end + 0.04;
                  const isSelected =
                    selectedStart !== null &&
                    selectedEnd !== null &&
                    w.timeline_start >= selectedStart - 0.02 &&
                    w.timeline_end <= selectedEnd + 0.02;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      className={`transcript-word ${isActive ? "active" : ""} ${
                        isSelected ? "selected" : ""
                      } ${w.filler ? "filler" : ""}`}
                      onClick={(e) => handleWordClick(w.timeline_start, w.timeline_end, e.shiftKey)}
                      title={`${fmtMmSs(w.timeline_start)} · Click to jump · Shift-click to select range`}
                    >
                      {w.word}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
