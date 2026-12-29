import { afterEach, describe, expect, it, vi } from "vitest";
import {
  auditImportedAsset,
  buildSourcedResourceSummary,
  describeSourcedSummary,
  importCandidatesWithQc,
  inspectAndEnrichImportedAsset,
  type SourcedImportContext,
} from "./sourcedImport";
import { makeAsset, makeResourceCandidate, TEST_AI_CONFIG } from "../test/fixtures";

function makeContext(overrides: Partial<SourcedImportContext> = {}): {
  ctx: SourcedImportContext;
  discardAsset: ReturnType<typeof vi.fn>;
  steps: string[];
  reasonings: string[];
} {
  const steps: string[] = [];
  const reasonings: string[] = [];
  const discardAsset = vi.fn(async () => {});
  const controller = new AbortController();
  const ctx: SourcedImportContext = {
    projectDir: "/tmp/proj.vproj",
    aiConfig: TEST_AI_CONFIG,
    aiConnected: false,
    signal: controller.signal,
    briefContext: "Cinematic ocean documentary",
    progress: {
      step: (s) => steps.push(s),
      reasoning: (r) => reasonings.push(r),
    },
    api: {
      importOnlineResource: vi.fn(async ({ title }) => ({
        asset: makeAsset({ id: `a_${title}`, kind: "video" }),
      })) as unknown as SourcedImportContext["api"]["importOnlineResource"],
      readThumbBase64: vi.fn(async () => "BASE64_FRAME"),
    },
    discardAsset,
    isStale: () => false,
    ...overrides,
  };
  return { ctx, discardAsset, steps, reasonings };
}

describe("sourcedImport download -> QC -> discard/accept pipeline", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("enforces strict vs lenient VLM QC policies and discards rejected assets cleanly", async () => {
    // VLM returns hard-fail watermark on first candidate, pass on second
    let vlmCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        vlmCalls += 1;
        const payload =
          vlmCalls === 1
            ? {
                hasWatermark: true,
                hasHeavyBars: false,
                hasClutter: false,
                matchesBrief: true,
                qualityScore: 4,
                reason: "Visible stock watermark",
                visualCaption: "Watermarked harbor",
              }
            : {
                hasWatermark: false,
                hasHeavyBars: false,
                hasClutter: false,
                matchesBrief: true,
                qualityScore: 9,
                reason: "Crisp clean shot",
                visualCaption: "Clean ocean horizon",
                lighting: "golden_hour",
              };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const { ctx, discardAsset, reasonings } = makeContext({ aiConnected: true });
    const c1 = makeResourceCandidate({ id: "c1", title: "Bad Clip" });
    const c2 = makeResourceCandidate({ id: "c2", title: "Good Clip" });

    const res = await importCandidatesWithQc(ctx, {
      candidates: [c1, c2],
      role: "Opening ocean shot",
      policy: "strict",
    });

    expect(res.accepted?.candidate.id).toBe("c2");
    expect(res.rejectedIds.has("c1")).toBe(true);
    expect(discardAsset).toHaveBeenCalledTimes(1);
    expect(reasonings.some((r) => r.includes("watermark:"))).toBe(true);

    // Lenient policy keeps final candidate with warning even on hard fail when no alternates remain
    vlmCalls = 0;
    const lenientCtx = makeContext({ aiConnected: true });
    const lenientRes = await importCandidatesWithQc(lenientCtx.ctx, {
      candidates: [c1],
      role: "User picked clip",
      policy: "lenient",
    });
    expect(lenientRes.accepted?.candidate.id).toBe("c1");
    expect(lenientRes.accepted?.reason).toContain("Kept despite QC warning");
    expect(lenientCtx.discardAsset).not.toHaveBeenCalled();
  });

  it("rejects vocal BGM in favor of instrumental alternate unless the brief explicitly requests vocals", async () => {
    const vocalCand = makeResourceCandidate({ id: "bgm_vocal", kind: "audio", title: "Pop Vocal" });
    const instCand = makeResourceCandidate({ id: "bgm_inst", kind: "audio", title: "Ambient Piano" });

    const makeAudioImporter = () =>
      vi.fn(async ({ url }: { url: string }) => ({
        asset: makeAsset({
          id: url.includes("vocal") ? "au_vocal" : "au_inst",
          kind: "audio",
          signals: {
            bgm_has_vocals: url.includes("vocal"),
            energy_curve: [0.01, 0.01, 0.6, 0.7],
          },
        }),
      })) as unknown as SourcedImportContext["api"]["importOnlineResource"];

    const { ctx, discardAsset } = makeContext({
      briefContext: "Calm narrated documentary",
      api: {
        importOnlineResource: makeAudioImporter(),
        readThumbBase64: vi.fn(async () => ""),
      },
    });
    const res = await importCandidatesWithQc(ctx, {
      candidates: [vocalCand, instCand],
      role: "Background score",
      policy: "strict",
      auditBgmVocals: true,
    });
    expect(res.accepted?.candidate.id).toBe("bgm_inst");
    expect(res.rejectedIds.has("bgm_vocal")).toBe(true);
    expect(discardAsset).toHaveBeenCalledWith("au_vocal");

    // Brief explicitly asking for a song with lyrics accepts vocal candidate directly
    const vocalBriefCtx = makeContext({
      briefContext: "Upbeat montage with a vocal pop song and lyrics",
      api: {
        importOnlineResource: makeAudioImporter(),
        readThumbBase64: vi.fn(async () => ""),
      },
    });
    const vocalAllowed = await importCandidatesWithQc(vocalBriefCtx.ctx, {
      candidates: [vocalCand, instCand],
      role: "Theme song",
      policy: "strict",
      auditBgmVocals: true,
    });
    expect(vocalAllowed.accepted?.candidate.id).toBe("bgm_vocal");
    expect(vocalBriefCtx.discardAsset).not.toHaveBeenCalled();
  });

  it("discards newly downloaded assets and aborts cleanly when project becomes stale mid-download", async () => {
    let stale = false;
    const { ctx, discardAsset } = makeContext({
      isStale: () => stale,
      api: {
        importOnlineResource: vi.fn(async () => {
          stale = true; // User switched project while download was in flight
          return { asset: makeAsset({ id: "orphan_asset", kind: "video" }) };
        }) as unknown as SourcedImportContext["api"]["importOnlineResource"],
        readThumbBase64: vi.fn(async () => ""),
      },
    });

    const res = await importCandidatesWithQc(ctx, {
      candidates: [makeResourceCandidate({ id: "c1" })],
      role: "Hero",
      policy: "strict",
    });

    expect(res.accepted).toBeNull();
    expect(discardAsset).toHaveBeenCalledWith("orphan_asset");
  });

  it("handles download errors, claim deduplication, and formats sourced summaries accurately", async () => {
    const { ctx } = makeContext({
      api: {
        importOnlineResource: vi.fn(async ({ url }: { url: string }) => {
          if (url.includes("fail")) throw new Error("HTTP 404");
          return { asset: makeAsset({ id: "ok_1", kind: "video", duration_sec: 15 }) };
        }) as unknown as SourcedImportContext["api"]["importOnlineResource"],
        readThumbBase64: vi.fn(async () => ""),
      },
    });

    const cSkip = makeResourceCandidate({ id: "skip" });
    const cFail = makeResourceCandidate({ id: "fail" });
    const cOk = makeResourceCandidate({ id: "ok" });

    const res = await importCandidatesWithQc(ctx, {
      candidates: [cSkip, cFail, cOk],
      role: "B-roll",
      policy: "strict",
      claim: (c) => c.id !== "skip",
    });

    expect(res.accepted?.asset.id).toBe("ok_1");
    expect(res.lastError).toBe("HTTP 404");

    const summary = buildSourcedResourceSummary(res.accepted!, "B-roll", []);
    const note = describeSourcedSummary({
      ...summary,
      visualCaption: "Ocean waves",
      hasSubtleBars: true,
      hasVocals: true,
      suggestedSourceInSec: 4.5,
    });
    expect(note).toContain("Ocean waves");
    expect(note).toContain("[subtle cinema letterbox bars]");
    expect(note).toContain("[contains vocals]");
    expect(note).toContain("music starts ~4.5s");
  });

  it("audits silent/over-long SFX and mismatched orientation, and enriches direct URL imports without rejecting", async () => {
    const silentSfx = makeAsset({
      id: "sfx_silent",
      kind: "audio",
      duration_sec: 3,
      signals: { audio_class: "silent" },
    });
    const longSfx = makeAsset({
      id: "sfx_long",
      kind: "audio",
      duration_sec: 90,
      signals: { audio_class: "ambient" },
    });
    const landscapeClip = makeAsset({ id: "v_land", kind: "video", width: 1920, height: 1080 });

    expect(auditImportedAsset(silentSfx, { auditSfx: true }, true)).toContain("silent");
    expect(auditImportedAsset(longSfx, { auditSfx: true }, true)).toContain("90s long");
    expect(auditImportedAsset(landscapeClip, { orientation: "portrait" }, true)).toContain("portrait was requested");
    expect(auditImportedAsset(landscapeClip, { orientation: "landscape" }, true)).toBeNull();

    const { ctx } = makeContext({ aiConnected: false });
    const directRes = await inspectAndEnrichImportedAsset(ctx, landscapeClip, "Direct URL");
    expect(directRes.asset.id).toBe("v_land");
    expect(directRes.qc).toBeNull();
  });
});
