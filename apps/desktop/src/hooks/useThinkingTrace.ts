import { useCallback, useRef, useState } from "react";
import type { AgentThinkingStep, AgentThinkingTrace, TokenUsage } from "@video-editor/shared";

export interface LiveThinkingState {
  startedAt: number;
  steps: AgentThinkingStep[];
  reasoning: string;
  streamText?: string;
}

export function sanitizeStepDetail(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/Command failed:\s*\S+[^\n]*/gi, "Command failed")
    .replace(/\/Users\/[^\s"']+/g, "…")
    .replace(/\/home\/[^\s"']+/g, "…")
    .replace(/[A-Za-z]:\\Users\\[^\s"']+/g, "…")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 96 ? `${cleaned.slice(0, 93)}…` : cleaned;
}

/**
 * Clean state hook encapsulating the Director's live thinking status, deduplicated
 * tool-step timeline, live streamed prose, and final TokenUsage telemetry trace.
 */
export function useThinkingTrace() {
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [liveThinking, setLiveThinking] = useState<LiveThinkingState | null>(null);
  const thinkingRef = useRef<{
    startedAt: number;
    stepStartedAt: number;
    steps: AgentThinkingStep[];
    reasoning: string;
    streamText: string;
  } | null>(null);

  const startThinking = useCallback((initialLabel: string) => {
    const now = Date.now();
    const next = {
      startedAt: now,
      stepStartedAt: now,
      steps: [{ label: initialLabel, status: "running" as const }],
      reasoning: "",
      streamText: "",
    };
    thinkingRef.current = next;
    setBusyLabel(initialLabel);
    setLiveThinking({ startedAt: now, steps: next.steps, reasoning: "", streamText: "" });
  }, []);

  const stepThinking = useCallback(
    (nextLabel: string, detail?: string, status?: "running" | "done" | "error") => {
      const now = Date.now();
      const cur = thinkingRef.current;
      const cleanDetail = sanitizeStepDetail(detail);
      if (!cur) {
        startThinking(nextLabel);
        return;
      }
      const last = cur.steps[cur.steps.length - 1];

      if (status === "done" || status === "error") {
        const durMs = Math.max(50, now - cur.stepStartedAt);
        const updatedSteps: AgentThinkingStep[] =
          last && last.status === "running"
            ? cur.steps.map((s, idx) =>
                idx === cur.steps.length - 1
                  ? {
                      label: nextLabel,
                      status,
                      durationMs: durMs,
                      ...(cleanDetail ? { detail: cleanDetail } : {}),
                    }
                  : s
              )
            : [
                ...cur.steps,
                {
                  label: nextLabel,
                  status,
                  durationMs: durMs,
                  ...(cleanDetail ? { detail: cleanDetail } : {}),
                },
              ];
        const updated = {
          ...cur,
          stepStartedAt: now,
          steps: updatedSteps,
          streamText: "",
        };
        thinkingRef.current = updated;
        setBusyLabel("Thinking…");
        setLiveThinking({
          startedAt: updated.startedAt,
          steps: updated.steps,
          reasoning: updated.reasoning,
          streamText: "",
        });
        return;
      }

      if (last && last.status === "running" && last.label === nextLabel) {
        if (cleanDetail && cleanDetail !== last.detail) {
          const updatedSame = {
            ...cur,
            steps: cur.steps.map((s, idx) =>
              idx === cur.steps.length - 1 ? { ...s, detail: cleanDetail } : s
            ),
          };
          thinkingRef.current = updatedSame;
          setLiveThinking({
            startedAt: updatedSame.startedAt,
            steps: updatedSame.steps,
            reasoning: updatedSame.reasoning,
            streamText: updatedSame.streamText,
          });
        }
        return;
      }
      const doneSteps = cur.steps.map((s, idx) =>
        idx === cur.steps.length - 1 && s.status === "running"
          ? {
              ...s,
              status: "done" as const,
              durationMs: Math.max(50, now - cur.stepStartedAt),
              ...(cleanDetail ? { detail: cleanDetail } : {}),
            }
          : s
      );
      const updated = {
        ...cur,
        stepStartedAt: now,
        steps: [...doneSteps, { label: nextLabel, status: "running" as const }],
        streamText: "",
      };
      thinkingRef.current = updated;
      setBusyLabel(nextLabel);
      setLiveThinking({
        startedAt: updated.startedAt,
        steps: updated.steps,
        reasoning: updated.reasoning,
        streamText: "",
      });
    },
    [startThinking]
  );

  const setThinkingStreamText = useCallback((textSoFar: string) => {
    const cur = thinkingRef.current;
    if (!cur || cur.streamText === textSoFar) return;
    cur.streamText = textSoFar;
    setLiveThinking({
      startedAt: cur.startedAt,
      steps: cur.steps,
      reasoning: cur.reasoning,
      streamText: textSoFar,
    });
  }, []);

  const addThinkingReasoning = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const cur = thinkingRef.current;
    if (!cur) return;
    const nextReasoning = cur.reasoning
      ? cur.reasoning.includes(trimmed)
        ? cur.reasoning
        : `${cur.reasoning}\n\n${trimmed}`
      : trimmed;
    cur.reasoning = nextReasoning;
    setLiveThinking({
      startedAt: cur.startedAt,
      steps: cur.steps,
      reasoning: nextReasoning,
      streamText: cur.streamText,
    });
  }, []);

  const finalizeThinking = useCallback(
    (finalDetail?: string, usage?: TokenUsage): AgentThinkingTrace | undefined => {
      const cur = thinkingRef.current;
      thinkingRef.current = null;
      setLiveThinking(null);
      if (!cur) return undefined;
      const now = Date.now();
      const steps: AgentThinkingStep[] = cur.steps.map((s, idx) =>
        idx === cur.steps.length - 1 && s.status === "running"
          ? {
              ...s,
              status: "done" as const,
              durationMs: Math.max(50, now - cur.stepStartedAt),
              ...(finalDetail ? { detail: finalDetail } : {}),
            }
          : s
      );
      return {
        durationMs: Math.max(100, now - cur.startedAt),
        steps,
        reasoning: cur.reasoning || undefined,
        usage: usage && usage.total_tokens > 0 ? usage : undefined,
      };
    },
    []
  );

  return {
    busy,
    setBusy,
    busyLabel,
    setBusyLabel,
    liveThinking,
    setLiveThinking,
    thinkingRef,
    startThinking,
    stepThinking,
    setThinkingStreamText,
    addThinkingReasoning,
    finalizeThinking,
  };
}
