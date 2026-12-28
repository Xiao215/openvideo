import { useRef } from "react";
import { Lock, Mic, Music, Volume2, VolumeX, X, Zap } from "lucide-react";
import type { AudioClip, MediaAsset } from "@video-editor/shared";
import { StudioSelect } from "../StudioSelect";
import { StudioSwitch } from "../StudioSwitch";

export interface AudioInspectorBarProps {
  primaryAudio: AudioClip;
  audioAsset: MediaAsset | undefined;
  extraAudioTracks: Array<{ track: number; clips: AudioClip[] }>;
  contentDur: number;
  isLocked?: boolean;
  onUpdateAudio: (audio: AudioClip) => void;
  onClearAudioSelection: () => void;
}

export function AudioInspectorBar({
  primaryAudio,
  audioAsset,
  extraAudioTracks,
  isLocked = false,
  onUpdateAudio,
  onClearAudioSelection,
}: AudioInspectorBarProps) {
  const isDetachedOrExtra =
    audioAsset?.kind === "video" ||
    primaryAudio.track >= 3 ||
    extraAudioTracks.some((t) => t.clips.some((c) => c.id === primaryAudio.id));
  const isVoClip = !isDetachedOrExtra && primaryAudio.track === 1;

  const lastNonZeroVolRef = useRef(primaryAudio.volume > 0.005 ? primaryAudio.volume : 0.75);
  if (primaryAudio.volume > 0.005) {
    lastNonZeroVolRef.current = primaryAudio.volume;
  }

  const volPct = Math.round(Math.max(0, Math.min(1.5, primaryAudio.volume)) * 100);
  const isMuted = volPct === 0;
  const clipDurForClamp = Math.max(primaryAudio.duration, 1);

  const safeUpdateAudio = (next: AudioClip) => {
    if (isLocked) return;
    onUpdateAudio(next);
  };

  return (
    <div className="inspector-bar" data-testid="audio-inspector-bar">
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          fontWeight: 600,
          color: isVoClip ? "#38bdf8" : "var(--green)",
        }}
      >
        {isVoClip ? (
          <Mic size={12} strokeWidth={2.1} />
        ) : isDetachedOrExtra ? (
          <Volume2 size={12} strokeWidth={2.1} />
        ) : (
          <Music size={12} strokeWidth={2.1} />
        )}
        {audioAsset?.filename ?? primaryAudio.asset_id}
      </span>

      {isLocked && (
        <span
          className="inspector-locked-pill"
          title={`Track A${primaryAudio.track} is locked — right-click A${primaryAudio.track} header to unlock`}
          data-testid="audio-inspector-locked-pill"
        >
          <Lock size={10} />
          <span>Locked</span>
        </span>
      )}

      <div
        className={`audio-inspector-vol${isLocked ? " disabled" : ""}`}
        title={
          isLocked
            ? `Track A${primaryAudio.track} is locked`
            : `${isVoClip ? "Voiceover" : isDetachedOrExtra ? "Clip audio" : "Music"} volume (${volPct}%)`
        }
      >
        <button
          type="button"
          className={`btn btn-ghost btn-sm audio-inspector-mute-btn${isMuted ? " muted" : ""}`}
          disabled={isLocked}
          aria-label={isMuted ? "Unmute audio clip" : "Mute audio clip"}
          title={isMuted ? "Unmute audio clip" : "Mute audio clip"}
          data-testid="audio-inspector-mute-btn"
          onClick={() =>
            safeUpdateAudio({
              ...primaryAudio,
              volume: isMuted ? Math.max(0.1, Math.min(1.5, lastNonZeroVolRef.current || 0.75)) : 0,
            })
          }
        >
          {isMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
        </button>
        <input
          type="range"
          min={0}
          max={150}
          step={1}
          value={volPct}
          disabled={isLocked}
          aria-label={isVoClip ? "Voiceover volume" : isDetachedOrExtra ? "Clip audio volume" : "Music volume"}
          className="audio-inspector-vol-slider"
          data-testid="audio-inspector-vol-slider"
          onChange={(e) => {
            const pct = Number(e.target.value);
            safeUpdateAudio({
              ...primaryAudio,
              volume: Math.round(Math.max(0, Math.min(150, pct))) / 100,
            });
          }}
        />
        <span className="audio-inspector-vol-readout" data-testid="audio-inspector-vol-readout">
          {volPct}%
        </span>
      </div>

      <StudioSelect
        ariaLabel="Audio fade in"
        prefix="Fade In:"
        direction="up"
        minMenuWidth={100}
        disabled={isLocked}
        value={(() => {
          const cur = primaryAudio.fade_in || 0;
          const presets = [0, 0.5, 1, 1.5, 2, 3];
          const closest = presets.reduce((a, b) =>
            Math.abs(b - cur) < Math.abs(a - cur) ? b : a
          );
          return String(closest);
        })()}
        options={[
          { value: "0", label: "0s" },
          { value: "0.5", label: "0.5s" },
          { value: "1", label: "1.0s" },
          { value: "1.5", label: "1.5s" },
          { value: "2", label: "2.0s" },
          { value: "3", label: "3.0s" },
        ]}
        onChange={(v) => safeUpdateAudio({ ...primaryAudio, fade_in: Number(v) })}
      />
      <StudioSelect
        ariaLabel="Audio fade out"
        prefix="Fade Out:"
        direction="up"
        minMenuWidth={100}
        disabled={isLocked}
        value={(() => {
          const cur = primaryAudio.fade_out || 0;
          const presets = [0, 0.5, 1, 1.5, 2, 3];
          const closest = presets.reduce((a, b) =>
            Math.abs(b - cur) < Math.abs(a - cur) ? b : a
          );
          return String(closest);
        })()}
        options={[
          { value: "0", label: "0s" },
          { value: "0.5", label: "0.5s" },
          { value: "1", label: "1.0s" },
          { value: "1.5", label: "1.5s" },
          { value: "2", label: "2.0s" },
          { value: "3", label: "3.0s" },
        ]}
        onChange={(v) => safeUpdateAudio({ ...primaryAudio, fade_out: Number(v) })}
      />
      <div className="pill-group" title="Adjust song start offset (source_in)">
        <button
          className="pill-btn"
          style={{ padding: "2px 6px" }}
          disabled={isLocked}
          aria-label="Shift audio start earlier by 5 seconds"
          onClick={() =>
            safeUpdateAudio({
              ...primaryAudio,
              source_in: Math.max(0, Math.round((primaryAudio.source_in - 5) * 10) / 10),
            })
          }
        >
          −5s
        </button>
        <span style={{ fontSize: 10.5, padding: "2px 6px", color: "var(--text-2)" }}>
          Start {primaryAudio.source_in.toFixed(0)}s
        </span>
        <button
          className="pill-btn"
          style={{ padding: "2px 6px" }}
          disabled={isLocked}
          aria-label="Shift audio start later by 5 seconds"
          onClick={() =>
            safeUpdateAudio({
              ...primaryAudio,
              source_in: Math.min(
                Math.max(0, (audioAsset?.duration_sec ?? 60) - clipDurForClamp),
                Math.round((primaryAudio.source_in + 5) * 10) / 10
              ),
            })
          }
        >
          +5s
        </button>
      </div>
      {(audioAsset?.signals.energy_curve?.length ?? 0) > 4 && (
        <button
          className="btn btn-sm"
          disabled={isLocked}
          onClick={() => {
            const curve = audioAsset!.signals.energy_curve;
            const maxStart = Math.max(
              1,
              Math.min(
                curve.length - 1,
                Math.floor((audioAsset!.duration_sec || curve.length) - clipDurForClamp)
              )
            );
            let peakIdx = 0;
            let peakVal = -1;
            for (let i = 0; i <= maxStart; i++) {
              if ((curve[i] ?? 0) > peakVal) {
                peakVal = curve[i] ?? 0;
                peakIdx = i;
              }
            }
            const targetIn = Math.max(0, peakIdx - 2);
            safeUpdateAudio({ ...primaryAudio, source_in: targetIn });
          }}
          title="Jump soundtrack start right before its highest-energy musical drop"
          data-testid="jump-peak-drop-btn"
        >
          <Zap size={11} color="var(--amber)" /> Jump to Peak Drop
        </button>
      )}
      {!isVoClip && (
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11.5,
            color: "var(--text-2)",
            padding: "0 4px",
            cursor: isLocked ? "not-allowed" : "pointer",
            opacity: isLocked ? 0.55 : 1,
          }}
          title="Automatically lower this track's volume whenever voiceover or dialogue speaks"
        >
          <span>Lower for Voice</span>
          <StudioSwitch
            checked={Boolean(primaryAudio.duck_under_speech)}
            disabled={isLocked}
            onChange={() =>
              safeUpdateAudio({
                ...primaryAudio,
                duck_under_speech: !primaryAudio.duck_under_speech,
              })
            }
            ariaLabel="Lower music volume automatically during speech"
          />
        </label>
      )}
      <button
        className="btn btn-sm"
        style={{ marginLeft: "auto" }}
        onClick={onClearAudioSelection}
        aria-label="Close audio inspector"
      >
        <X size={11} />
      </button>
    </div>
  );
}
