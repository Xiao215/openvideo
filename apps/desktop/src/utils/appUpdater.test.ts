import { describe, expect, it, vi } from "vitest";
import {
  APP_VERSION,
  GITHUB_BETA_RELEASE_API,
  compareSemver,
  createAppUpdaterController,
  defaultUpdateChannelForVersion,
  extractCommitFromReleaseNotes,
  extractReleaseVersion,
  isNewerVersion,
  pickPlatformAssetUrl,
  type GithubReleaseAsset,
} from "./appUpdater";

describe("appUpdater semver & asset helpers", () => {
  it("compares semantic versions accurately including v-prefixes and prereleases", () => {
    expect(compareSemver("v0.2.0", "0.1.0")).toBe(1);
    expect(compareSemver("0.1.0", "0.1.0")).toBe(0);
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("1.0.0", "1.0.0-beta.1")).toBe(1);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.1")).toBe(1);
    expect(compareSemver("1.0.0-alpha.1", "1.0.0-beta.1")).toBe(-1);
    expect(compareSemver("0.10.0", "0.9.9")).toBe(1);

    expect(isNewerVersion("v0.1.1", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.1-beta.12", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.1-beta.13", "0.1.1-beta.12")).toBe(true);
    expect(isNewerVersion("0.1.1", "0.1.1-beta.99")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
    expect(isNewerVersion("0.0.9", "0.1.0")).toBe(false);
  });

  it("extracts versions from both semver tags and rolling beta releases", () => {
    expect(extractReleaseVersion({ tag_name: "v0.2.0" })).toBe("0.2.0");
    expect(
      extractReleaseVersion({
        tag_name: "beta",
        name: "OpenVideo Beta v0.1.1-beta.42",
      })
    ).toBe("0.1.1-beta.42");
    expect(
      extractReleaseVersion({
        tag_name: "beta",
        assets: [
          {
            name: "OpenVideo_0.1.1-beta.43_aarch64.dmg",
            browser_download_url: "https://example.com/beta.dmg",
          },
        ],
      })
    ).toBe("0.1.1-beta.43");
  });

  it("defaults to beta update channel and extracts build commits from release notes", () => {
    expect(defaultUpdateChannelForVersion("0.1.1-beta.12")).toBe("beta");
    expect(defaultUpdateChannelForVersion("0.1.0")).toBe("beta");
    expect(defaultUpdateChannelForVersion("0.2.0")).toBe("beta");
    expect(
      extractCommitFromReleaseNotes("Rolling Beta build **v0.1.1-beta.12** from `main` (`6ec2405`).")
    ).toBe("6ec2405");
    expect(extractCommitFromReleaseNotes("No commit hash here")).toBeNull();
  });

  it("picks the right platform installer asset from GitHub Releases", () => {
    const assets: GithubReleaseAsset[] = [
      {
        name: "OpenVideo_0.2.0_aarch64.dmg",
        browser_download_url: "https://example.com/aarch64.dmg",
      },
      {
        name: "OpenVideo_0.2.0_x64.dmg",
        browser_download_url: "https://example.com/x64.dmg",
      },
      {
        name: "OpenVideo_0.2.0_x64-setup.exe",
        browser_download_url: "https://example.com/setup.exe",
      },
      {
        name: "OpenVideo_0.2.0_amd64.AppImage",
        browser_download_url: "https://example.com/appimage",
      },
    ];

    expect(pickPlatformAssetUrl(assets, "macos", "aarch64")).toBe(
      "https://example.com/aarch64.dmg"
    );
    expect(pickPlatformAssetUrl(assets, "macos", "x86_64")).toBe(
      "https://example.com/x64.dmg"
    );
    expect(pickPlatformAssetUrl(assets, "windows", "x86_64")).toBe(
      "https://example.com/setup.exe"
    );
    expect(pickPlatformAssetUrl(assets, "linux", "x86_64")).toBe(
      "https://example.com/appimage"
    );
  });
});

describe("createAppUpdaterController", () => {
  it("detects a newer release from GitHub Releases API and allows dismissing it", async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          tag_name: "v99.0.0",
          html_url: "https://github.com/Xiao215/openvideo/releases/tag/v99.0.0",
          body: "Added restart-to-update support.",
          published_at: "2026-12-26T00:00:00Z",
          assets: [
            {
              name: "OpenVideo_99.0.0_aarch64.dmg",
              browser_download_url: "https://github.com/Xiao215/openvideo/releases/download/v99.0.0/OpenVideo_99.0.0_aarch64.dmg",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const controller = createAppUpdaterController({ fetchImpl: mockFetch });
    const phases: string[] = [];
    const unsub = controller.subscribe((s) => phases.push(s.phase));

    const result = await controller.checkForUpdates({ silent: false });
    expect(result.phase).toBe("available");
    expect(result.update?.version).toBe("99.0.0");
    expect(result.update?.releaseNotes).toContain("restart-to-update");
    expect(phases).toEqual(["checking", "available"]);

    controller.dismissUpdate();
    expect(controller.getState().dismissedVersion).toBe("99.0.0");

    unsub();
    await controller.dispose();
  });

  it("reports up_to_date when the latest release matches the current version", async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          tag_name: `v${APP_VERSION}`,
          html_url: `https://github.com/Xiao215/openvideo/releases/tag/v${APP_VERSION}`,
          body: "Current release",
          assets: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const controller = createAppUpdaterController({ fetchImpl: mockFetch });
    const result = await controller.checkForUpdates({ silent: false });
    expect(result.phase).toBe("up_to_date");
    expect(result.update).toBeNull();
    await controller.dispose();
  });

  it("suppresses network errors during silent checks but reports them during manual checks", async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error("Network offline");
    }) as unknown as typeof fetch;

    const controller = createAppUpdaterController({ fetchImpl: failingFetch });

    const silentResult = await controller.checkForUpdates({ silent: true });
    expect(silentResult.phase).toBe("idle");
    expect(silentResult.error).toBeNull();

    const manualResult = await controller.checkForUpdates({ silent: false });
    expect(manualResult.phase).toBe("error");
    expect(manualResult.error).toContain("Network offline");

    await controller.dispose();
  });

  it("checks the rolling beta release endpoint when channel is beta", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(GITHUB_BETA_RELEASE_API);
      return new Response(
        JSON.stringify({
          tag_name: "beta",
          name: "OpenVideo Beta v99.0.1-beta.7",
          html_url: "https://github.com/Xiao215/openvideo/releases/tag/beta",
          body: "Rolling beta build from main.",
          prerelease: true,
          assets: [
            {
              name: "OpenVideo_99.0.1-beta.7_aarch64.dmg",
              browser_download_url: "https://example.com/beta7.dmg",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const controller = createAppUpdaterController({
      fetchImpl: mockFetch,
      initialChannel: "beta",
    });

    const res = await controller.checkForUpdates({ channel: "beta", silent: false });
    expect(res.phase).toBe("available");
    expect(res.channel).toBe("beta");
    expect(res.update?.channel).toBe("beta");
    expect(res.update?.version).toBe("99.0.1-beta.7");
    await controller.dispose();
  });

  it("does not swallow a channel switch when another check is already in flight", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const urls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (urls.length === 1) {
        await firstGate;
        return new Response(
          JSON.stringify({ tag_name: `v${APP_VERSION}`, html_url: "https://example.com", assets: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          tag_name: "beta",
          name: "OpenVideo Beta v99.2.0-beta.1",
          html_url: "https://example.com/beta",
          prerelease: true,
          assets: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const controller = createAppUpdaterController({ fetchImpl: mockFetch, initialChannel: "stable" });
    const stablePromise = controller.checkForUpdates({ channel: "stable", silent: false });
    const betaPromise = controller.checkForUpdates({ channel: "beta", silent: false });
    releaseFirst();

    await stablePromise;
    const betaRes = await betaPromise;
    expect(urls.length).toBe(2);
    expect(urls[1]).toBe(GITHUB_BETA_RELEASE_API);
    expect(betaRes.channel).toBe("beta");
    expect(betaRes.update?.version).toBe("99.2.0-beta.1");
    await controller.dispose();
  });
});
