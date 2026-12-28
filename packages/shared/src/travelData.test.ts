import { describe, expect, it } from "vitest";
import {
  buildTravelGlobeConfigFromCsv,
  haversineKm,
  parseCsvRows,
  prettifyService,
  resolveGeoPoint,
} from "./travelData";

describe("travelData CSV parser, geo resolver, and globe config builder", () => {
  it("parses CSV with UTF-8 BOM, CRLF, quoted commas, and escaped double quotes", () => {
    const csv =
      '\uFEFF"From","To","Mode","Notes"\r\n' +
      '"Tokyo, Japan","Osaka, Japan",Rail,"Shinkansen ""Nozomi"" 1"\r\n' +
      'London,Paris,Rail,"Eurostar, direct"\r\n';
    const rows = parseCsvRows(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      From: "Tokyo, Japan",
      To: "Osaka, Japan",
      Mode: "Rail",
      Notes: 'Shinkansen "Nozomi" 1',
    });
    expect(rows[1]?.Notes).toBe("Eurostar, direct");
    expect(parseCsvRows("")).toEqual([]);
    expect(parseCsvRows("OnlyHeader")).toEqual([]);
  });

  it("resolves airports and cities accurately without falsely matching empty or 1-2 char inputs", () => {
    const nrt = resolveGeoPoint("Tokyo", "NRT");
    expect(nrt.country).toBe("JP");
    expect(nrt.lat).toBeCloseTo(35.77, 1);

    const kyoto = resolveGeoPoint("Kyoto");
    expect(kyoto.country).toBe("JP");
    expect(kyoto.lat).toBeCloseTo(35.01, 1);

    // Regression guard: empty or 1-2 char strings must NEVER match CITY_DB[0] (Vancouver)
    expect(resolveGeoPoint("")).toEqual({ name: "", lat: 0, lon: 0, country: "" });
    expect(resolveGeoPoint("a")).toEqual({ name: "a", lat: 0, lon: 0, country: "" });
    expect(resolveGeoPoint("va")).toEqual({ name: "va", lat: 0, lon: 0, country: "" });
    expect(resolveGeoPoint("Unknown Atlantis")).toEqual({
      name: "Unknown Atlantis",
      lat: 0,
      lon: 0,
      country: "",
    });
  });

  it("computes accurate haversine distances including zero distance and antipodes", () => {
    const tokyo = resolveGeoPoint("Tokyo");
    const osaka = resolveGeoPoint("Osaka");
    expect(haversineKm(tokyo, tokyo)).toBe(0);
    const tokyoOsaka = haversineKm(tokyo, osaka);
    expect(tokyoOsaka).toBeGreaterThan(380);
    expect(tokyoOsaka).toBeLessThan(460);

    const antipode = haversineKm(
      { name: "N", lat: 0, lon: 0, country: "" },
      { name: "S", lat: 0, lon: 180, country: "" }
    );
    expect(antipode).toBeGreaterThan(20000);
    expect(antipode).toBeLessThan(20030);
  });

  it("formats airline flight codes and falls back cleanly on blank service strings", () => {
    expect(prettifyService("NH115", "Flight")).toBe("ANA NH 115");
    expect(prettifyService("JL12", "Flight")).toBe("JAL JL 12");
    expect(prettifyService("ZZ999", "Flight")).toBe("ZZ 999");
    expect(prettifyService("", "Train")).toBe("Rail");
    expect(prettifyService("", "Bus")).toBe("Intercity Coach");
  });

  it("builds multi-leg travel globe configs with ground corridor waypoints and empty-CSV safety", () => {
    const csv = [
      "Journey #,Date,From,To,From_Airport,To_Airport,Mode,Service,Status",
      "1,2026-04-01,Vancouver,Tokyo,YVR,NRT,Flight,NH115,Verified",
      "2,2026-04-04,Tokyo,Osaka,,,Train,Shinkansen,Verified",
      "3,2026-04-06,Osaka,Tokyo,,,Train,Shinkansen,Unconfirmed",
    ].join("\n");

    const cfg = buildTravelGlobeConfigFromCsv(csv, { includeUnconfirmed: false });
    expect(cfg.legs).toHaveLength(2);
    expect(cfg.legs[0]?.mode).toBe("Flight");
    expect(cfg.legs[0]?.service).toBe("ANA NH 115");
    expect(cfg.legs[1]?.mode).toBe("Train");
    expect((cfg.legs[1]?.waypoints ?? []).length).toBeGreaterThan(0);
    expect(cfg.summary.flights).toBe(1);
    expect(cfg.summary.trains).toBe(1);
    expect(cfg.summary.totalDistanceKm).toBeGreaterThan(7500);

    const emptyCfg = buildTravelGlobeConfigFromCsv("Date,From,To\n");
    expect(emptyCfg.legs).toEqual([]);
    expect(emptyCfg.summary.totalDistanceKm).toBe(0);
  });
});
