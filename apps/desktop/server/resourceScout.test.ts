import { describe, expect, it } from "vitest";
// @ts-expect-error ESM server module tested directly by Vitest
import { inferResourceSearchMode } from "./resourceScout.mjs";

describe("Server Resource Scout search mode inference", () => {
  it("distinguishes named_subject vs stock_broll cleanly across genres and respects explicit overrides", () => {
    expect(inferResourceSearchMode("sunset ocean waves", "video", "named_subject")).toBe("named_subject");
    expect(inferResourceSearchMode("Apollo 11 launch", "video", "stock_broll")).toBe("stock_broll");

    // Named subjects (games, films, products, specific landmarks, soundtracks)
    expect(inferResourceSearchMode("Hollow Knight Greenpath gameplay", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Interstellar docking scene trailer", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Apple WWDC Keynote demo", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Kyoto Fushimi Inari", "video")).toBe("named_subject");
    expect(inferResourceSearchMode("Zelda Breath of the Wild OST", "audio_bgm")).toBe("named_subject");
    expect(inferResourceSearchMode("genshin liyue", "video")).toBe("named_subject");

    // Generic scenic/lifestyle stock B-roll & SFX
    expect(inferResourceSearchMode("sunset ocean waves", "video")).toBe("stock_broll");
    expect(inferResourceSearchMode("city street night rain", "video")).toBe("stock_broll");
    expect(inferResourceSearchMode("warm acoustic instrumental", "audio_bgm")).toBe("stock_broll");
    expect(inferResourceSearchMode("rain on window", "audio_sfx")).toBe("stock_broll");
  });
});
