import { Mic, Music, Trash2, Volume2, X, Zap } from "lucide-react";
import type { AudioClip, MediaAsset } from "@video-editor/shared";
import { StudioSelect } from "../StudioSelect";
import { StudioSwitch } from "../StudioSwitch";

export interface AudioInspectorBarProps {
  primaryAudio: AudioClip;
  audioAsset: MediaAsset | undefined;
  extraAudioTracks: Array<{ track: number; clips: AudioClip[] }>;
  contentDur: number;
  guardTrackLock: (trackKey: string) => boolean;
  onUpdateAudio: (audio: AudioClip) => void;
  onDeleteAudio: (audioId: string) => void;
  onClearAudioSelection: () => void;
}

export function AudioInspectorBar({
  primaryAudio,
  audioAsset,
  extraAudioTracks,
  contentDur,
  guardTrackLock,
  onUpdateAudio,
  onDeleteAudio,
  onClearAudioSelection,
}: AudioInspectorBarProps) {
  const isDetachedOrExtra =
    audioAsset?.kind === "video" ||
    primaryAudio.track >= 3 ||
    extraAudioTracks.some((t) => t.clips.some((c) => c.id === primaryAudio.id));
  const isVoClip = !isDetachedOrExtra && primaryAudio.track === 1;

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
      <StudioSelect
        ariaLabel={isVoClip ? "Voiceover volume" : isDetachedOrExtra ? "Clip audio volume" : "Music volume"}
        prefix="Vol:"
        direction="up"
        minMenuWidth={110}
        value={(() => {
          const pct = Math.round(primaryAudio.volume * 100);
          const presets = [25, 40, 55, 75, 85, 100];
          const closest = presets.reduce((a, b) =>
            Math.abs(b - pct) < Math.abs(a - pct) ? b : a
          );
          return String(closest);
        })()}
        options={[
          { value: "25", label: "25%" },
          { value: "40", label: "40%" },
          { value: "55", label: "55%" },
          { value: "75", label: "75%" },
          { value: "85", label: "85%" },
          { value: "100", label: "100%" },
        ]}
        onChange={(v) => onUpdateAudio({ ...primaryAudio, volume: Number(v) / 100 })}
      />
      <StudioSelect
        ariaLabel="Audio fade in"
        prefix="Fade In:"
        direction="up"
        minMenuWidth={100}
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
        onChange={(v) => onUpdateAudio({ ...primaryAudio, fade_in: Number(v) })}
      />
      <StudioSelect
        ariaLabel="Audio fade out"
        prefix="Fade Out:"
        direction="up"
        minMenuWidth={100}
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
        onChange={(v) => onUpdateAudio({ ...primaryAudio, fade_out: Number(v) })}
      />
      <div className="pill-group" title="Adjust song start offset (source_in)">
        <button
          className="pill-btn"
          style={{ padding: "2px 6px" }}
          onClick={() =>
            onUpdateAudio({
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
          onClick={() =>
            onUpdateAudio({
              ...primaryAudio,
              source_in: Math.min(
                Math.max(0, (audioAsset?.duration_sec ?? 60) - Math.max(contentDur, 1)),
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
          onClick={() => {
            const curve = audioAsset!.signals.energy_curve;
            const maxStart = Math.max(
              1,
              Math.min(
                curve.length - 1,
                Math.floor((audioAsset!.duration_sec || curve.length) - Math.max(contentDur, 1))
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
            onUpdateAudio({ ...primaryAudio, source_in: targetIn });
          }}
          title="Jump soundtrack start right before its highest-energy musical drop"
          data-testid="jump-peak-drop-btn"
        >
          <Zap size={11} color="var(--amber)" /> Jump to Peak Drop
        </button>
      )}
      <label
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontSize: 11.5,
          color: "var(--text-2)",
          padding: "0 4px",
          cursor: "pointer",
        }}
      >
        <span>Auto-Duck</span>
        <StudioSwitch
          checked={Boolean(primaryAudio.duck_under_speech)}
          onChange={() =>
            onUpdateAudio({
              ...primaryAudio,
              duck_under_speech: !primaryAudio.duck_under_speech,
            })
          }
          ariaLabel="Auto-Duck under speech"
        />
      </label>
      <button
        className="btn btn-red btn-sm"
        onClick={() => {
          const matchedExtra = extraAudioTracks.find((t) =>
            t.clips.some((c) => c.id === primaryAudio.id)
          );
          const resolvedTrackKey = matchedExtra
            ? `A${matchedExtra.track}`
            : `A${primaryAudio.track}`;
          if (guardTrackLock(resolvedTrackKey)) return;
          onDeleteAudio(primaryAudio.id);
          onClearAudioSelection();
        }}
        title={isVoClip ? "Remove voiceover" : isDetachedOrExtra ? "Remove audio clip" : "Remove soundtrack"}
      >
        <Trash2 size={11} />
      </button>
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
