export type TravelMode = "Flight" | "Train" | "Bus" | "Car" | "Unknown";
export type TravelGlobeStyle = "wrapped" | "editorial" | "modern" | "journal";

export interface GeoPoint {
  name: string;
  lat: number;
  lon: number;
  country: string; // ISO-2 code e.g. CA, US, JP, HK, CN, KR
}

export interface TravelLeg {
  index: number; // 1-based verified journey number (0 for dotted gap connectors)
  date: string; // YYYY-MM-DD
  monthIndex: number; // 0..11
  mode: TravelMode;
  from: GeoPoint;
  to: GeoPoint;
  fromAirport?: string;
  toAirport?: string;
  service: string;
  distanceKm: number;
  cumDistanceBeforeKm: number;
  cumDistanceAfterKm: number;
  cumCitiesAfter?: number;
  startSec: number;
  endSec: number;
  verified: boolean;
  isGapConnector?: boolean;
  corridorOffset: number; // subtle lane offset so repeated routes fan cleanly
  waypoints?: Array<[number, number]>; // optional [lat, lon] highway/rail corridor geometry
}

export interface TravelGlobeSummary {
  totalJourneys: number;
  totalDistanceKm: number;
  timesAroundEarth: number;
  flights: number;
  buses: number;
  trains: number;
  cars: number;
  uniqueCities: number;
  countries: string[]; // ordered by first visit
  longestLeg: { from: string; to: string; distanceKm: number };
  mostVisitedCity: { name: string; arrivals: number };
}

export interface TravelGlobeSceneConfig {
  template: "travel_globe_3d";
  style: TravelGlobeStyle;
  personName: string;
  titleTop: string;
  titleMain: string;
  year: string;
  subtitle: string;
  durationSec: number;
  introEndSec: number;
  outroStartSec: number;
  legs: TravelLeg[];
  summary: TravelGlobeSummary;
}

const CITY_DB: Record<string, { lat: number; lon: number; country: string }> = {
  // North America
  vancouver: { lat: 49.1947, lon: -123.1792, country: "CA" },
  toronto: { lat: 43.6777, lon: -79.6248, country: "CA" },
  ottawa: { lat: 45.4215, lon: -75.6972, country: "CA" },
  halifax: { lat: 44.8808, lon: -63.5086, country: "CA" },
  calgary: { lat: 51.1215, lon: -114.0076, country: "CA" },
  montreal: { lat: 45.4706, lon: -73.7408, country: "CA" },
  quebec: { lat: 46.8139, lon: -71.208, country: "CA" },
  "new york": { lat: 40.7769, lon: -73.874, country: "US" },
  newark: { lat: 40.6895, lon: -74.1745, country: "US" },
  atlanta: { lat: 33.6407, lon: -84.4277, country: "US" },
  chicago: { lat: 41.9742, lon: -87.9073, country: "US" },
  "los angeles": { lat: 33.9416, lon: -118.4085, country: "US" },
  "san francisco": { lat: 37.6213, lon: -122.379, country: "US" },
  honolulu: { lat: 21.3187, lon: -157.9225, country: "US" },
  "new orleans": { lat: 29.9934, lon: -90.258, country: "US" },
  "las vegas": { lat: 36.084, lon: -115.1537, country: "US" },
  seattle: { lat: 47.4502, lon: -122.3088, country: "US" },
  boston: { lat: 42.3656, lon: -71.0096, country: "US" },
  miami: { lat: 25.7959, lon: -80.287, country: "US" },
  washington: { lat: 38.9072, lon: -77.0369, country: "US" },
  // East & SE Asia
  tokyo: { lat: 35.5494, lon: 139.7798, country: "JP" },
  osaka: { lat: 34.4347, lon: 135.244, country: "JP" },
  kyoto: { lat: 35.0116, lon: 135.7681, country: "JP" },
  sapporo: { lat: 43.0618, lon: 141.3545, country: "JP" },
  "hong kong": { lat: 22.308, lon: 113.9185, country: "HK" },
  shanghai: { lat: 31.1443, lon: 121.8083, country: "CN" },
  beijing: { lat: 40.0799, lon: 116.6031, country: "CN" },
  shenzhen: { lat: 22.6393, lon: 113.8107, country: "CN" },
  chengdu: { lat: 30.5785, lon: 103.9471, country: "CN" },
  seoul: { lat: 37.4602, lon: 126.4407, country: "KR" },
  taipei: { lat: 25.0797, lon: 121.2342, country: "TW" },
  singapore: { lat: 1.3644, lon: 103.9915, country: "SG" },
  jakarta: { lat: -6.1256, lon: 106.6559, country: "ID" },
  bangkok: { lat: 13.69, lon: 100.7501, country: "TH" },
  bali: { lat: -8.7482, lon: 115.1672, country: "ID" },
  // Europe / Middle East / Oceania
  london: { lat: 51.47, lon: -0.4543, country: "GB" },
  paris: { lat: 49.0097, lon: 2.5479, country: "FR" },
  rome: { lat: 41.8003, lon: 12.2389, country: "IT" },
  milan: { lat: 45.6306, lon: 8.7281, country: "IT" },
  zurich: { lat: 47.4647, lon: 8.5492, country: "CH" },
  frankfurt: { lat: 50.0379, lon: 8.5622, country: "DE" },
  amsterdam: { lat: 52.3105, lon: 4.7683, country: "NL" },
  barcelona: { lat: 41.2974, lon: 2.0833, country: "ES" },
  madrid: { lat: 40.4983, lon: -3.5676, country: "ES" },
  dubai: { lat: 25.2532, lon: 55.3657, country: "AE" },
  sydney: { lat: -33.9399, lon: 151.1753, country: "AU" },
};

const AIRPORT_OVERRIDES: Record<string, { lat: number; lon: number; country: string }> = {
  YVR: { lat: 49.1947, lon: -123.1792, country: "CA" },
  YYZ: { lat: 43.6777, lon: -79.6248, country: "CA" },
  YUL: { lat: 45.4706, lon: -73.7408, country: "CA" },
  LGA: { lat: 40.7769, lon: -73.874, country: "US" },
  JFK: { lat: 40.6413, lon: -73.7781, country: "US" },
  EWR: { lat: 40.6895, lon: -74.1745, country: "US" },
  ATL: { lat: 33.6407, lon: -84.4277, country: "US" },
  ORD: { lat: 41.9742, lon: -87.9073, country: "US" },
  LAX: { lat: 33.9416, lon: -118.4085, country: "US" },
  SFO: { lat: 37.6213, lon: -122.379, country: "US" },
  SEA: { lat: 47.4502, lon: -122.3088, country: "US" },
  BOS: { lat: 42.3656, lon: -71.0096, country: "US" },
  LHR: { lat: 51.47, lon: -0.4543, country: "GB" },
  CDG: { lat: 49.0097, lon: 2.5479, country: "FR" },
  FRA: { lat: 50.0379, lon: 8.5622, country: "DE" },
  AMS: { lat: 52.3105, lon: 4.7683, country: "NL" },
  DXB: { lat: 25.2532, lon: 55.3657, country: "AE" },
  SIN: { lat: 1.3644, lon: 103.9915, country: "SG" },
  NRT: { lat: 35.772, lon: 140.3929, country: "JP" },
  HND: { lat: 35.5494, lon: 139.7798, country: "JP" },
  HKG: { lat: 22.308, lon: 113.9185, country: "HK" },
  PVG: { lat: 31.1443, lon: 121.8083, country: "CN" },
  PEK: { lat: 40.0799, lon: 116.6031, country: "CN" },
  ICN: { lat: 37.4602, lon: 126.4407, country: "KR" },
  SYD: { lat: -33.9399, lon: 151.1753, country: "AU" },
};

const AIRLINE_PREFIX: Record<string, string> = {
  AC: "Air Canada",
  DL: "Delta",
  UA: "United",
  AA: "American",
  BA: "British Airways",
  AF: "Air France",
  LH: "Lufthansa",
  EK: "Emirates",
  KE: "Korean Air",
  CA: "Air China",
  NH: "ANA",
  JL: "JAL",
  CX: "Cathay Pacific",
  SQ: "Singapore Airlines",
  QF: "Qantas",
};

export function prettifyService(raw: string, mode: TravelMode): string {
  const s = raw.trim();
  if (!s) {
    if (mode === "Flight") return "Flight";
    if (mode === "Train") return "Rail";
    if (mode === "Bus") return "Intercity Coach";
    if (mode === "Car") return "Road Trip";
    return "Transfer";
  }
  const m = s.match(/^([A-Z0-9]{2})(\d{2,4})$/i);
  if (m) {
    const code = m[1]!.toUpperCase();
    const num = m[2]!;
    const airline = AIRLINE_PREFIX[code];
    return airline ? `${airline} ${code} ${num}` : `${code} ${num}`;
  }
  return s;
}

export function resolveGeoPoint(cityName: string, airportCode?: string): GeoPoint {
  const clean = cityName.trim();
  const ap = (airportCode ?? "").trim().toUpperCase();
  if (ap && AIRPORT_OVERRIDES[ap]) {
    const g = AIRPORT_OVERRIDES[ap]!;
    return { name: clean, lat: g.lat, lon: g.lon, country: g.country };
  }
  const key = clean.toLowerCase();
  if (CITY_DB[key]) {
    const g = CITY_DB[key]!;
    return { name: clean, lat: g.lat, lon: g.lon, country: g.country };
  }
  // Partial match fallback (require >= 3 chars so empty or 1-2 char inputs never falsely match)
  if (key.length >= 3) {
    const found = Object.entries(CITY_DB).find(([k]) => key.includes(k) || k.includes(key));
    if (found) {
      return { name: clean, lat: found[1].lat, lon: found[1].lon, country: found[1].country };
    }
  }
  return { name: clean, lat: 0, lon: 0, country: "" };
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Curated major highway & high-speed rail corridor waypoints ([lat, lon]) so ground journeys
 * follow realistic land corridors (e.g. Shinkansen Tokyo->Kyoto->Osaka, Eurostar Paris->London,
 * Northeast Corridor New York->Boston) instead of cutting across water.
 */
const GROUND_CORRIDORS: Record<string, Array<[number, number]>> = {
  "new york::boston": [
    [40.7128, -74.006],
    [41.05, -73.54],
    [41.31, -72.92],
    [41.82, -71.41],
    [42.3656, -71.0096],
  ],
  "paris::london": [
    [48.8566, 2.3522],
    [49.89, 2.30],
    [50.63, 3.06],
    [50.95, 1.85],
    [51.13, 1.31],
    [51.47, -0.4543],
  ],
  "toronto::montreal": [
    [43.6777, -79.6248],
    [43.89, -78.86],
    [44.17, -77.38],
    [44.26, -76.50],
    [44.60, -75.66],
    [45.03, -74.73],
    [45.4706, -73.7408],
  ],
  "tokyo::kyoto": [
    [35.6762, 139.6503],
    [35.44, 139.63],
    [35.10, 138.86],
    [34.97, 138.38],
    [34.71, 137.73],
    [35.17, 136.88],
    [35.0116, 135.7681],
  ],
  "tokyo::osaka": [
    [35.6762, 139.6503],
    [35.44, 139.63],
    [34.97, 138.38],
    [35.17, 136.88],
    [35.01, 135.76],
    [34.6937, 135.5023],
  ],
  "kyoto::osaka": [
    [35.0116, 135.7681],
    [34.86, 135.63],
    [34.6937, 135.5023],
  ],
};

function resolveGroundWaypoints(from: GeoPoint, to: GeoPoint, mode: TravelMode): Array<[number, number]> | undefined {
  if (mode === "Flight" || mode === "Unknown") return undefined;
  const fKey = from.name.toLowerCase();
  const tKey = to.name.toLowerCase();
  const direct = GROUND_CORRIDORS[`${fKey}::${tKey}`];
  if (direct) return direct;
  const rev = GROUND_CORRIDORS[`${tKey}::${fKey}`];
  if (rev) return [...rev].reverse();
  return undefined;
}

/** RFC-4180 compliant CSV parser handling quoted commas cleanly. */
export function parseCsvRows(csvText: string): Record<string, string>[] {
  const lines: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || (ch === "\r" && next === "\n")) {
      if (ch === "\r") i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) lines.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) lines.push(row);
  }

  if (lines.length < 2) return [];
  const headers = lines[0]!.map((h) => h.replace(/^\uFEFF/, "").trim());
  return lines.slice(1).map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? "";
    });
    return obj;
  });
}

function normalizeMode(raw: string): TravelMode {
  const s = raw.trim().toLowerCase();
  if (s.includes("flight") || s.includes("air") || s.includes("plane")) return "Flight";
  if (s.includes("train") || s.includes("rail")) return "Train";
  if (s.includes("bus") || s.includes("coach")) return "Bus";
  if (s.includes("car") || s.includes("drive")) return "Car";
  return "Unknown";
}

export interface BuildTravelGlobeOptions {
  personName?: string;
  year?: string;
  style?: TravelGlobeStyle;
  includeUnconfirmed?: boolean;
  targetDurationSec?: number;
}

/**
 * Parse a travel itinerary CSV into a complete, cinematographically choreographed
 * 3D Travel Globe SceneConfig ready for CutGraph's live WebGL2 preview and 60fps MP4 renderer.
 */
export function buildTravelGlobeConfigFromCsv(
  csvText: string,
  options?: BuildTravelGlobeOptions
): TravelGlobeSceneConfig {
  const rows = parseCsvRows(csvText);
  const includeUnconfirmed = options?.includeUnconfirmed ?? false;

  const verifiedRows = rows.filter((r) => {
    const status = (r["Status"] ?? "Verified").toLowerCase();
    const numStr = (r["Journey #"] ?? "").trim();
    if (!includeUnconfirmed) {
      if (status !== "verified" && !numStr) return false;
      if (status.includes("inferred") || status.includes("unconfirmed")) return false;
    }
    return Boolean((r["From"] ?? "").trim() && (r["To"] ?? "").trim());
  });

  const firstYear =
    options?.year ||
    (verifiedRows[0]?.["Date"]?.slice(0, 4) ?? "2026");
  const personName = options?.personName ?? "Traveler";
  const style: TravelGlobeStyle = options?.style ?? "wrapped";

  // Summary counters (computed strictly from verified journeys!)
  let totalDistanceKm = 0;
  let flights = 0;
  let buses = 0;
  let trains = 0;
  let cars = 0;
  const citySet = new Set<string>();
  const countryOrder: string[] = [];
  const arrivalCounts = new Map<string, number>();
  let longest = { from: "", to: "", distanceKm: 0 };

  // Track corridor repetitions to stagger parallel arcs cleanly
  const corridorCount = new Map<string, number>();

  interface RawLeg {
    index: number;
    date: string;
    monthIndex: number;
    mode: TravelMode;
    from: GeoPoint;
    to: GeoPoint;
    fromAirport?: string;
    toAirport?: string;
    service: string;
    distanceKm: number;
    verified: boolean;
    isGapConnector?: boolean;
    corridorOffset: number;
    rawWeight: number;
  }

  const rawLegs: RawLeg[] = [];
  let seq = 0;

  for (const r of verifiedRows) {
    seq += 1;
    const mode = normalizeMode(r["Mode"] ?? "");
    const fromAp = (r["Departure airport"] ?? "").trim();
    const toAp = (r["Arrival airport"] ?? "").trim();
    const from = resolveGeoPoint(r["From"] ?? "", fromAp);
    const to = resolveGeoPoint(r["To"] ?? "", toAp);
    const parsedDist = parseFloat(r["Distance (km)"] ?? "");
    const distanceKm = Number.isFinite(parsedDist) && parsedDist > 0 ? parsedDist : Math.round(haversineKm(from, to) * 10) / 10;
    const date = (r["Date"] ?? `${firstYear}-01-01`).trim();
    const monthIndex = Math.max(0, Math.min(11, (parseInt(date.slice(5, 7), 10) || 1) - 1));
    const service = prettifyService(r["Service"] ?? "", mode);

    // Insert a subtle dotted transfer connector if there's a large geographical jump (> 65 km) from previous arrival
    const prev = rawLegs[rawLegs.length - 1];
    if (prev && !prev.isGapConnector) {
      const gapKm = haversineKm(prev.to, from);
      if (gapKm > 65) {
        rawLegs.push({
          index: seq - 1,
          date,
          monthIndex,
          mode: "Unknown",
          from: prev.to,
          to: from,
          service: "Unrecorded transfer",
          distanceKm: 0,
          verified: false,
          isGapConnector: true,
          corridorOffset: 0,
          rawWeight: 0.42,
        });
      }
    }

    totalDistanceKm += distanceKm;
    if (mode === "Flight") flights++;
    else if (mode === "Bus") buses++;
    else if (mode === "Train") trains++;
    else if (mode === "Car") cars++;

    citySet.add(from.name);
    citySet.add(to.name);
    if (from.country && !countryOrder.includes(from.country)) countryOrder.push(from.country);
    if (to.country && !countryOrder.includes(to.country)) countryOrder.push(to.country);
    arrivalCounts.set(to.name, (arrivalCounts.get(to.name) ?? 0) + 1);
    if (distanceKm > longest.distanceKm) {
      longest = { from: from.name, to: to.name, distanceKm };
    }

    const pairKey = [from.name, to.name].sort().join("::");
    const seenCount = corridorCount.get(pairKey) ?? 0;
    corridorCount.set(pairKey, seenCount + 1);
    // Alternating subtle offset (0, +1, -1, +2, -2...) capped cleanly
    const sign = seenCount % 2 === 0 ? 1 : -1;
    const corridorOffset = seenCount === 0 ? 0 : sign * Math.min(4, Math.ceil(seenCount / 2));

    // Pacing weight: long-haul international arcs get majestic screen time; repeated short commuter loops flow crisply
    let weight = 1.0;
    if (distanceKm >= 5000) weight = 2.4;
    else if (distanceKm >= 2200) weight = 1.65;
    else if (distanceKm >= 900) weight = 1.25;
    else if (distanceKm >= 350) weight = 0.92;
    else weight = seenCount >= 3 ? 0.52 : 0.72;

    rawLegs.push({
      index: seq,
      date,
      monthIndex,
      mode,
      from,
      to,
      fromAirport: fromAp || undefined,
      toAirport: toAp || undefined,
      service,
      distanceKm,
      verified: true,
      corridorOffset,
      rawWeight: weight,
    });
  }

  let mostVisitedCity = { name: "Home", arrivals: 0 };
  for (const [name, arrivals] of arrivalCounts.entries()) {
    if (arrivals > mostVisitedCity.arrivals) {
      mostVisitedCity = { name, arrivals };
    }
  }

  const introEndSec = 5.0;
  const outroDurSec = 11.0;
  const targetDurationSec = Math.max(45, Math.min(120, options?.targetDurationSec ?? 84));
  const journeyBudgetSec = Math.max(24, targetDurationSec - introEndSec - outroDurSec);
  const totalWeight = rawLegs.reduce((acc, l) => acc + l.rawWeight, 0) || 1;

  let cursor = introEndSec;
  let cumKm = 0;
  const seenCitiesSoFar = new Set<string>();
  const legs: TravelLeg[] = rawLegs.map((rl) => {
    const dur = Math.max(0.36, (rl.rawWeight / totalWeight) * journeyBudgetSec);
    const startSec = Math.round(cursor * 1000) / 1000;
    cursor += dur;
    const endSec = Math.round(cursor * 1000) / 1000;
    const before = Math.round(cumKm * 10) / 10;
    if (rl.verified) {
      cumKm += rl.distanceKm;
      seenCitiesSoFar.add(rl.from.name);
      seenCitiesSoFar.add(rl.to.name);
    }
    const after = Math.round(cumKm * 10) / 10;
    return {
      index: rl.index,
      date: rl.date,
      monthIndex: rl.monthIndex,
      mode: rl.mode,
      from: rl.from,
      to: rl.to,
      fromAirport: rl.fromAirport,
      toAirport: rl.toAirport,
      service: rl.service,
      distanceKm: Math.round(rl.distanceKm * 10) / 10,
      cumDistanceBeforeKm: before,
      cumDistanceAfterKm: after,
      cumCitiesAfter: seenCitiesSoFar.size,
      startSec,
      endSec,
      verified: rl.verified,
      isGapConnector: rl.isGapConnector,
      corridorOffset: rl.corridorOffset,
      waypoints: rl.isGapConnector ? undefined : resolveGroundWaypoints(rl.from, rl.to, rl.mode),
    };
  });

  const outroStartSec = Math.round(cursor * 1000) / 1000;
  const durationSec = Math.round((outroStartSec + outroDurSec) * 1000) / 1000;
  const roundedTotalKm = Math.round(totalDistanceKm);

  return {
    template: "travel_globe_3d",
    style,
    personName,
    titleTop: `${personName.toUpperCase()}’S`,
    titleMain: "Travel Wrapped",
    year: firstYear,
    subtitle: `${seq} journeys · ${countryOrder.length} countries & territories`,
    durationSec,
    introEndSec,
    outroStartSec,
    legs,
    summary: {
      totalJourneys: seq,
      totalDistanceKm: roundedTotalKm,
      timesAroundEarth: Math.round((roundedTotalKm / 40075) * 10) / 10,
      flights,
      buses,
      trains,
      cars,
      uniqueCities: citySet.size,
      countries: countryOrder,
      longestLeg: {
        from: longest.from,
        to: longest.to,
        distanceKm: Math.round(longest.distanceKm),
      },
      mostVisitedCity,
    },
  };
}
