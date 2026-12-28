import { describe, expect, it } from "vitest";
// @ts-expect-error ESM server module tested directly by Vitest
import {
  BGM_AUDIO_CAP_SEC,
  chooseSmartClipWindow,
  inferResourceSearchMode,
  scoreYouTubeCandidate,
} from "./resourceScout.mjs";

describe("Server Resource Scout search mode inference & smart clip slicing", () => {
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

  it("picks exact chapter match, Most-Replayed heatmap peak, or golden-third window cleanly", () => {
    // 1. Chapter match skips 2s fade-in and ignores intro chapters
    const chapWin = chooseSmartClipWindow(
      {
        duration: 600,
        chapters: [
          { title: "Intro", start_time: 0, end_time: 20 },
          { title: "Liyue Harbor Night Market", start_time: 140, end_time: 240 },
          { title: "Credits", start_time: 580, end_time: 600 },
        ],
      },
      "Liyue Harbor scenery",
      16
    );
    expect(chapWin.startSec).toBe(142);
    expect(chapWin.endSec).toBe(158);
    expect(chapWin.reason).toContain("chapter:");

    // 2. Heatmap peak skips opening 8% intro & closing 10% outro
    const heatWin = chooseSmartClipWindow(
      {
        duration: 200,
        heatmap: [
          { start_time: 0, end_time: 10, value: 1.0 }, // intro spike ignored (< 8%)
          { start_time: 40, end_time: 50, value: 0.3 },
          { start_time: 110, end_time: 120, value: 0.92 }, // real peak!
          { start_time: 190, end_time: 200, value: 0.99 }, // outro ignored (> 88%)
        ],
      },
      "unmatched query",
      16
    );
    expect(heatWin.reason).toBe("heatmap_peak");
    expect(heatWin.startSec).toBeGreaterThanOrEqual(105);
    expect(heatWin.endSec - heatWin.startSec).toBeCloseTo(16, 1);

    // 3. Golden-third fallback skips intros/logos when no chapters/heatmap exist
    const goldWin = chooseSmartClipWindow({ duration: 120 }, "", 16);
    expect(goldWin.reason).toBe("golden_third");
    expect(goldWin.startSec).toBeGreaterThanOrEqual(20);
    expect(goldWin.endSec - goldWin.startSec).toBeCloseTo(16, 1);

    // 4. Short videos keep full duration
    const shortWin = chooseSmartClipWindow({ duration: 15 }, "", 16);
    expect(shortWin.startSec).toBe(0);
    expect(shortWin.endSec).toBe(15);
  });

  it("caps BGM audio at 150s and scores YouTube candidates with orientation awareness", () => {
    expect(BGM_AUDIO_CAP_SEC).toBe(150);

    const shortsEntry = {
      title: "Neon Tokyo Rain Walk #shorts",
      uploader: "StreetWalker",
      url: "https://www.youtube.com/shorts/abc123",
      view_count: 150_000,
      duration: 30,
    };
    const wideEntry = {
      title: "Neon Tokyo Rain Walk 4K Cinematic",
      uploader: "StreetWalker",
      url: "https://www.youtube.com/watch?v=xyz789",
      view_count: 150_000,
      duration: 180,
    };
    const optsBase = { qTokens: ["tokyo", "rain"], isNamedSubject: false };

    // Landscape heavily penalizes vertical Shorts
    const landShorts = scoreYouTubeCandidate(shortsEntry, { ...optsBase, orientation: "landscape" });
    const landWide = scoreYouTubeCandidate(wideEntry, { ...optsBase, orientation: "landscape" });
    expect(landWide).toBeGreaterThan(landShorts + 60);

    // Portrait welcomes vertical/Shorts instead of penalizing them
    const portShorts = scoreYouTubeCandidate(shortsEntry, { ...optsBase, orientation: "portrait" });
    expect(portShorts).toBeGreaterThan(landShorts + 80);
  });
});
