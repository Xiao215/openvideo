import { describe, expect, it } from "vitest";
import {
  buildMentionItems,
  detectActiveTrigger,
  expandPromptSlashCommand,
  filterMentionItems,
  filterSlashCommands,
  replaceTriggerToken,
} from "./composerCommands";

describe("composerCommands", () => {
  it("detects leading slash triggers and ignores mid-sentence slashes", () => {
    expect(detectActiveTrigger("/", 1)).toEqual({
      kind: "slash",
      query: "",
      start: 0,
      end: 1,
    });
    expect(detectActiveTrigger("/rev", 4)).toEqual({
      kind: "slash",
      query: "rev",
      start: 0,
      end: 4,
    });
    expect(detectActiveTrigger("make 9/16 video", 9)).toBeNull();
    expect(detectActiveTrigger("/voiceover warm tone", 20)).toBeNull();
  });

  it("detects @ mention triggers at start or mid-sentence", () => {
    expect(detectActiveTrigger("@", 1)).toEqual({
      kind: "mention",
      query: "",
      start: 0,
      end: 1,
    });
    expect(detectActiveTrigger("add stinger at @now", 19)).toEqual({
      kind: "mention",
      query: "now",
      start: 15,
      end: 19,
    });
    expect(detectActiveTrigger("make @ov01 brighter", 10)).toEqual({
      kind: "mention",
      query: "ov01",
      start: 5,
      end: 10,
    });
    expect(detectActiveTrigger("email@example.com", 17)).toBeNull();
  });

  it("replaces trigger token cleanly while preserving surrounding text", () => {
    const val = "add a wipe at @no and fade out";
    const trig = detectActiveTrigger(val, 17)!;
    const res = replaceTriggerToken(val, trig, "@00:08.4");
    expect(res.nextValue).toBe("add a wipe at @00:08.4 and fade out");
    expect(res.nextCaret).toBe(22);
  });

  it("filters slash commands and expands video slash actions", () => {
    const rev = filterSlashCommands("rev");
    expect(rev[0]?.command).toBe("/review");
    const vo = filterSlashCommands("voice");
    expect(vo[0]?.command).toBe("/voiceover");
    const set = filterSlashCommands("set");
    expect(set[0]?.command).toBe("/settings");
    const cred = filterSlashCommands("cred");
    expect(cred[0]?.command).toBe("/credits");
    const comp = filterSlashCommands("comp");
    expect(comp[0]?.command).toBe("/compact");

    expect(expandPromptSlashCommand("/voiceover", "calm bilingual narrator")).toContain(
      "calm bilingual narrator"
    );
    expect(expandPromptSlashCommand("/map", "Tokyo to Kyoto")).toContain("Tokyo to Kyoto");
    expect(filterSlashCommands("temp")[0]?.command).toBe("/template");
    expect(filterSlashCommands("ramp")[0]?.command).toBe("/ramp");
    expect(filterSlashCommands("lut")[0]?.command).toBe("/lut");
    expect(expandPromptSlashCommand("/template", "chapter card Act 2")).toContain(
      "add_or_update_motion_template"
    );
    expect(expandPromptSlashCommand("/ramp", "hero_slowmo")).toContain("apply_speed_ramp");
    expect(expandPromptSlashCommand("/lut", "kodak_2383")).toContain("LUT");

    expect(filterSlashCommands("local")[0]?.command).toBe("/localize");
    expect(filterSlashCommands("best")[0]?.command).toBe("/besttakes");
    expect(filterSlashCommands("blue")[0]?.command).toBe("/blueprint");
    expect(filterSlashCommands("red")[0]?.command).toBe("/redact");

    expect(expandPromptSlashCommand("/localize", "ja")).toContain("localize_timeline");
    expect(expandPromptSlashCommand("/localize", "ja")).toContain("ja");
    expect(expandPromptSlashCommand("/besttakes", "")).toContain("assemble_best_takes");
    expect(expandPromptSlashCommand("/blueprint", "list")).toContain("list_recipes");
    expect(expandPromptSlashCommand("/blueprint", "/tmp/ref.mp4")).toContain(
      "analyze_reference_video"
    );
    expect(expandPromptSlashCommand("/blueprint", "/tmp/ref.mp4")).toContain("/tmp/ref.mp4");
    expect(expandPromptSlashCommand("/redact", "faces and plates")).toContain(
      "detect_and_redact_privacy"
    );
    expect(expandPromptSlashCommand("/redact", "faces and plates")).toContain("faces and plates");
    expect(expandPromptSlashCommand("/unknown", "")).toBeNull();
  });

  it("builds and filters @ mention items including playhead, selected clip, overlays & assets", () => {
    const items = buildMentionItems(
      [
        {
          id: "p01",
          kind: "photo",
          path: "/tmp/a.jpg",
          filename: "skyline.jpg",
          proxy_path: "/tmp/a_proxy.jpg",
          thumb_path: "/tmp/a_thumb.jpg",
          width: 1920,
          height: 1080,
          duration_sec: 0,
          fps: 0,
          has_audio: false,
          signals: {
            sharpness: 0.9,
            brightness: 0.55,
            contrast: 0.65,
            saturation: 0.6,
            quality_score: 0.85,
            orientation: "landscape",
            scene_group: 1,
            culled: false,
            dominant_hex: "#334455",
            beats: [],
            energy_curve: [],
            speech_segments: [],
            tags: [],
          },
        },
      ],
      {
        id: "main",
        name: "main",
        width: 1920,
        height: 1080,
        fps: 30,
        video_clips: [
          {
            id: "c01",
            asset_id: "p01",
            track: 1,
            timeline_start: 0,
            duration: 3.2,
            source_in: 0,
            speed: 1,
            volume: 1,
            motion: {
              start_scale: 1,
              end_scale: 1.08,
              start_x: 0.5,
              start_y: 0.5,
              end_x: 0.5,
              end_y: 0.5,
              easing: "ease_in_out",
            },
            transition_in: "cut",
            transition_sec: 0,
            color: { brightness: 0, contrast: 1, saturation: 1 },
            label: "Opening Hook",
            alternatives: [],
          },
        ],
        audio_clips: [],
        markers: [],
        overlays: [
          {
            id: "ov01",
            kind: "title",
            timeline_start: 0.5,
            duration: 3,
            text: "OPENING TITLE",
            x: 0.5,
            y: 0.5,
            font_size: 56,
            color: "#ffffff",
            bg_color: "transparent",
            animation: "fade",
          },
        ],
        color_look: "natural",
        letterbox: false,
        vignette: false,
        film_grain: 0,
        chapter_bar: false,
        sound_fx: false,
        voice_enhance: false,
      },
      8.4,
      "c01"
    );

    expect(items[0]?.token).toBe("@00:08.4");
    expect(items[1]?.label).toContain("@selected");
    expect(filterMentionItems(items, "ov01")[0]?.token).toBe("@ov01");
    expect(filterMentionItems(items, "p01")[0]?.token).toBe("@p01 (skyline.jpg)");
    expect(filterMentionItems(items, "skyline").map((i) => i.token)).toEqual([
      "@c01",
      "@p01 (skyline.jpg)",
    ]);
  });

  it("formats mention timestamps without 00:60.0 rollover or NaN and enforces unique slash commands", async () => {
    const { formatMentionTime, SLASH_COMMANDS } = await import("./composerCommands");
    expect(formatMentionTime(59.96)).toBe("01:00.0");
    expect(formatMentionTime(119.99)).toBe("02:00.0");
    expect(formatMentionTime(Number.NaN)).toBe("00:00.0");
    expect(formatMentionTime(-3)).toBe("00:00.0");
    expect(formatMentionTime(65.4)).toBe("01:05.4");

    const cmds = SLASH_COMMANDS.map((c) => c.command);
    expect(new Set(cmds).size).toBe(cmds.length);
    for (const c of SLASH_COMMANDS) {
      expect(c.command.startsWith("/")).toBe(true);
      expect(c.label.trim().length).toBeGreaterThan(0);
      expect(c.description.trim().length).toBeGreaterThan(0);
    }
  });
});
