import * as THREE from "three";
import type {
  GeoPoint,
  TravelGlobeSceneConfig,
  TravelLeg,
  TravelMode,
} from "@video-editor/shared";
import { createVehicleFleet } from "./vehicles3d";
import {
  drawTravelGlobeHud,
  MODE_HEX,
  type ProjectedCityPin,
} from "./travelGlobeHud";

const EARTH_RADIUS = 1.0;

/** Convert geographic (lat, lon) in degrees to Three.js SphereGeometry-aligned unit XYZ. */
export function latLonToVec3(lat: number, lon: number, radius = EARTH_RADIUS): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

/** SLERP between two unit vectors cleanly across Pacific/antimeridian crossings. */
function slerpUnit(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  const dot = Math.max(-1, Math.min(1, a.dot(b)));
  const omega = Math.acos(dot);
  if (omega < 1e-4) {
    return a.clone().lerp(b, t).normalize();
  }
  const sinO = Math.sin(omega);
  const w1 = Math.sin((1 - t) * omega) / sinO;
  const w2 = Math.sin(t * omega) / sinO;
  return a.clone().multiplyScalar(w1).addScaledVector(b, w2).normalize();
}

const EARTH_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vPosWorld;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPosWorld = wp.xyz;
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Photorealistic GLSL Earth Shader:
 * - 4K NASA Blue Marble Day + 4K NASA Black Marble Night Lights + Specular Ocean Mask
 * - Infinite-resolution 3D spherical domain-warped fBM volumetric clouds (ZERO blocky pixels or pole seams!)
 * - Soft cloud shadows, golden solar terminator, ocean sun-glint, Rayleigh Fresnel rim, ACES filmic tone map
 */
const EARTH_FRAG = /* glsl */ `
  uniform sampler2D uDayMap;
  uniform sampler2D uNightMap;
  uniform sampler2D uWaterMap;
  uniform vec3 uSunDir;
  uniform float uCloudDrift;
  uniform float uNightBoost;
  uniform float uCloudOpacity;
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vPosWorld;

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float vnoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);
    return mix(nxy0, nxy1, f.z);
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * vnoise(p);
      p = p * 2.06 + vec3(11.3, 7.1, 19.7);
      a *= 0.5;
    }
    return v;
  }

  float sampleCloud(vec3 dir, float drift) {
    float ca = cos(drift), sa = sin(drift);
    vec3 p = vec3(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);
    // Domain-warped synoptic weather swirls (infinite resolution, zero tile blocks!)
    vec3 q = vec3(
      fbm(p * 2.6 + vec3(1.7, 9.2, 3.4)),
      fbm(p * 2.6 + vec3(8.3, 2.8, 6.1)),
      fbm(p * 2.6 + vec3(4.2, 5.5, 1.9))
    );
    float raw = fbm(p * 4.4 + q * 2.1);
    return smoothstep(0.51, 0.80, raw);
  }

  vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  void main() {
    vec3 N = normalize(vNormalWorld);
    vec3 V = normalize(cameraPosition - vPosWorld);
    vec3 L = normalize(uSunDir);

    vec3 dayTex = texture2D(uDayMap, vUv).rgb;
    vec3 nightTex = texture2D(uNightMap, vUv).rgb;
    float water = texture2D(uWaterMap, vUv).r;

    float nl = dot(N, L);
    float dayMask = smoothstep(-0.20, 0.36, nl);

    // Rich cinema Earth surface: crisp natural land with subtle procedural micro-relief for sharp close-ups + deep space-doc oceans
    float lum = dot(dayTex, vec3(0.2126, 0.7152, 0.0722));
    float microRelief = fbm(N * 68.0) - 0.5;
    float fineRelief = vnoise(N * 185.0) - 0.5;
    float landDetail = 1.0 + (microRelief * 0.22 + fineRelief * 0.12) * (1.0 - water);
    vec3 landCol = mix(vec3(lum), dayTex, 1.04) * vec3(0.94, 0.96, 0.92) * landDetail;
    vec3 oceanCol = mix(vec3(0.005, 0.018, 0.052), dayTex * vec3(0.32, 0.56, 0.92), 0.44);
    vec3 surface = mix(landCol, oceanCol, smoothstep(0.2, 0.8, water) * 0.88);

    // Smooth infinite-res volumetric clouds + subtle directional shadow
    float cloud = sampleCloud(N, uCloudDrift) * uCloudOpacity;
    float cloudShadow = sampleCloud(normalize(N + L * 0.010), uCloudDrift) * uCloudOpacity;
    surface *= (1.0 - cloudShadow * 0.34 * (1.0 - cloud));

    vec3 litDay = surface * (0.08 + 1.22 * max(nl, 0.0));

    // Specular ocean glint
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 72.0) * water * (1.0 - cloud * 0.92) * smoothstep(0.0, 0.3, nl);
    litDay += vec3(0.75, 0.88, 1.0) * spec * 0.22;

    // Soft sunlit clouds
    vec3 cloudCol = vec3(0.92, 0.95, 1.0) * (0.14 + 0.96 * max(nl, 0.0));
    litDay = mix(litDay, cloudCol, cloud * 0.62);

    // Glowing warm golden NASA Black Marble city lights on night side
    vec3 nightLights = pow(nightTex, vec3(1.06)) * vec3(1.55, 1.16, 0.68) * (3.2 * uNightBoost);
    vec3 nightBase = surface * vec3(0.022, 0.038, 0.082) + nightLights * (1.0 - cloud * 0.40);

    vec3 col = mix(nightBase, litDay, dayMask);

    // Subtle twilight amber band along solar terminator
    float dusk = smoothstep(-0.22, 0.02, nl) * (1.0 - smoothstep(0.02, 0.24, nl));
    col += vec3(0.38, 0.17, 0.06) * dusk * 0.24;

    // Razor-crisp orbital Fresnel Rayleigh atmospheric rim (NASA documentary look!)
    float nv = max(dot(N, V), 0.0);
    float fresnel = pow(1.0 - nv, 4.4);
    float sunRim = smoothstep(-0.35, 0.55, nl);
    vec3 atmoColor = mix(vec3(0.10, 0.28, 0.78), vec3(0.38, 0.76, 1.0), sunRim);
    col += atmoColor * fresnel * (0.28 + 0.92 * sunRim);

    col = aces(col * 1.12);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const ATMO_VERT = /* glsl */ `
  varying vec3 vNormalWorld;
  varying vec3 vPosWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPosWorld = wp.xyz;
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ATMO_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  varying vec3 vNormalWorld;
  varying vec3 vPosWorld;
  void main() {
    vec3 N = normalize(vNormalWorld);
    vec3 V = normalize(cameraPosition - vPosWorld);
    float rim = pow(clamp(0.62 - dot(N, V), 0.0, 1.0), 4.8);
    float day = smoothstep(-0.35, 0.55, dot(N, normalize(uSunDir)));
    vec3 col = mix(vec3(0.14, 0.42, 0.98), vec3(0.50, 0.84, 1.0), day);
    gl_FragColor = vec4(col * rim * (0.35 + 0.95 * day), rim * 0.88);
  }
`;

interface BuiltLegVisual {
  leg: TravelLeg;
  points: THREE.Vector3[];
  coreMesh: THREE.Mesh;
  glowMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
  totalIndices: number;
}

const TUBULAR_SEGS = 48;
const RADIAL_SEGS = 6;

export class TravelGlobeRenderer {
  private webglCanvas: HTMLCanvasElement;
  private hudCanvas: HTMLCanvasElement;
  private hudCtx: CanvasRenderingContext2D;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private earthUniforms: {
    uDayMap: { value: THREE.Texture };
    uNightMap: { value: THREE.Texture };
    uWaterMap: { value: THREE.Texture };
    uSunDir: { value: THREE.Vector3 };
    uCloudDrift: { value: number };
    uNightBoost: { value: number };
    uCloudOpacity: { value: number };
  };
  private atmoUniforms: { uSunDir: { value: THREE.Vector3 } };
  private stars: THREE.Points;
  private routesGroup: THREE.Group;
  private vehicles: Record<TravelMode, THREE.Group>;
  private cometHead: THREE.Mesh;
  private rippleRing: THREE.Mesh;
  private legVisuals: BuiltLegVisual[] = [];
  private config: TravelGlobeSceneConfig | null = null;
  private width: number;
  private height: number;
  private readyPromise: Promise<void>;
  private isReady = false;
  private disposed = false;

  constructor(width: number, height: number, textureBaseUrl = "/textures/earth") {
    this.width = width;
    this.height = height;

    this.webglCanvas = document.createElement("canvas");
    this.webglCanvas.width = width;
    this.webglCanvas.height = height;

    this.hudCanvas = document.createElement("canvas");
    this.hudCanvas.width = width;
    this.hudCanvas.height = height;
    const hctx = this.hudCanvas.getContext("2d");
    if (!hctx) throw new Error("Failed to create 2D HUD canvas context");
    this.hudCtx = hctx;

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.webglCanvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true,
    });
    this.renderer.setSize(width, height, false);
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x03050b, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, width / height, 0.02, 120);
    this.camera.position.set(0, 1.4, 5.2);

    // Cinematic 3-point PBR vehicle lighting
    const ambient = new THREE.AmbientLight(0x9fc2f5, 1.05);
    this.scene.add(ambient);
    const sunLight = new THREE.DirectionalLight(0xfff9ee, 2.5);
    sunLight.position.set(5, 4, 6);
    this.scene.add(sunLight);
    const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.25);
    rimLight.position.set(-4, -2, -4);
    this.scene.add(rimLight);

    // 1. Multi-Scale 3D Starfield
    this.stars = this.buildStarfield();
    this.scene.add(this.stars);

    // 2. Photorealistic 3D Earth (Custom GLSL Shader + Infinite-Res fBM Clouds!)
    const loader = new THREE.TextureLoader();
    const loadTex = (file: string) =>
      new Promise<THREE.Texture>((resolve, reject) => {
        loader.load(
          `${textureBaseUrl}/${file}`,
          (tex) => {
            tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            resolve(tex);
          },
          undefined,
          reject
        );
      });

    const placeholder = new THREE.DataTexture(new Uint8Array([10, 20, 40, 255]), 1, 1);
    placeholder.needsUpdate = true;

    this.earthUniforms = {
      uDayMap: { value: placeholder },
      uNightMap: { value: placeholder },
      uWaterMap: { value: placeholder },
      uSunDir: { value: new THREE.Vector3(0.6, 0.35, 0.72).normalize() },
      uCloudDrift: { value: 0 },
      uNightBoost: { value: 1.0 },
      uCloudOpacity: { value: 0.78 },
    };

    const earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_RADIUS, 96, 64),
      new THREE.ShaderMaterial({
        vertexShader: EARTH_VERT,
        fragmentShader: EARTH_FRAG,
        uniforms: this.earthUniforms,
      })
    );
    this.scene.add(earthMesh);

    // 3. Volumetric Outer Atmosphere Halo
    this.atmoUniforms = {
      uSunDir: { value: this.earthUniforms.uSunDir.value },
    };
    const atmoMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_RADIUS * 1.044, 64, 48),
      new THREE.ShaderMaterial({
        vertexShader: ATMO_VERT,
        fragmentShader: ATMO_FRAG,
        uniforms: this.atmoUniforms,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      })
    );
    this.scene.add(atmoMesh);

    // 4. Routes Group + 3D Vehicle Fleet + Comet Head + Arrival Shockwave Ring
    this.routesGroup = new THREE.Group();
    this.scene.add(this.routesGroup);

    this.vehicles = createVehicleFleet();
    Object.values(this.vehicles).forEach((v) => {
      v.visible = false;
      this.scene.add(v);
    });

    this.cometHead = new THREE.Mesh(
      new THREE.SphereGeometry(0.0055, 12, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.cometHead.visible = false;
    this.scene.add(this.cometHead);

    this.rippleRing = new THREE.Mesh(
      new THREE.RingGeometry(0.008, 0.015, 32),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.rippleRing.visible = false;
    this.scene.add(this.rippleRing);

    this.readyPromise = Promise.all([
      loadTex("earth_day.jpg"),
      loadTex("earth_night.jpg"),
      loadTex("earth_water.png"),
      this.loadCountryBorders(`${textureBaseUrl}/countries_110m.geojson`),
    ])
      .then(([day, night, water]) => {
        if (this.disposed) return;
        this.earthUniforms.uDayMap.value = day;
        this.earthUniforms.uNightMap.value = night;
        this.earthUniforms.uWaterMap.value = water;
        this.isReady = true;
      })
      .catch((err) => {
        console.warn("[TravelGlobeRenderer] texture load warning:", err);
        this.isReady = true;
      });
  }

  public waitUntilReady(): Promise<void> {
    return this.readyPromise;
  }

  public get ready(): boolean {
    return this.isReady;
  }

  public resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.webglCanvas.width = width;
    this.webglCanvas.height = height;
    this.hudCanvas.width = width;
    this.hudCanvas.height = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private buildStarfield(): THREE.Points {
    const count = 4200;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    let seed = 42197;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let i = 0; i < count; i++) {
      const u = rand() * 2 - 1;
      const phi = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const r = 18 + rand() * 38;
      pos[i * 3] = r * s * Math.cos(phi);
      pos[i * 3 + 1] = r * u;
      pos[i * 3 + 2] = r * s * Math.sin(phi);
      const tint = rand();
      const bright = 0.35 + Math.pow(rand(), 2.2) * 0.65;
      col[i * 3] = bright * (tint > 0.68 ? 1.0 : 0.78);
      col[i * 3 + 1] = bright * 0.88;
      col[i * 3 + 2] = bright * (tint < 0.35 ? 1.0 : 0.86);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));

    // Soft circular radial star sprite (eliminates square WebGL points!)
    const spr = document.createElement("canvas");
    spr.width = 32;
    spr.height = 32;
    const sctx = spr.getContext("2d")!;
    const rg = sctx.createRadialGradient(16, 16, 0, 16, 16, 15);
    rg.addColorStop(0, "rgba(255,255,255,1)");
    rg.addColorStop(0.28, "rgba(235,245,255,0.85)");
    rg.addColorStop(0.65, "rgba(180,210,255,0.22)");
    rg.addColorStop(1, "rgba(0,0,0,0)");
    sctx.fillStyle = rg;
    sctx.fillRect(0, 0, 32, 32);
    const starTex = new THREE.CanvasTexture(spr);

    return new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        size: 0.24,
        map: starTex,
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
        depthWrite: false,
      })
    );
  }

  private async loadCountryBorders(url: string): Promise<void> {
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const geojson = (await res.json()) as {
        features?: Array<{
          geometry?: { type: string; coordinates: unknown };
        }>;
      };
      const verts: number[] = [];
      const pushRing = (ring: number[][]) => {
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i]!;
          const b = ring[i + 1]!;
          if (a.length < 2 || b.length < 2) continue;
          const va = latLonToVec3(a[1]!, a[0]!, EARTH_RADIUS * 1.0018);
          const vb = latLonToVec3(b[1]!, b[0]!, EARTH_RADIUS * 1.0018);
          verts.push(va.x, va.y, va.z, vb.x, vb.y, vb.z);
        }
      };
      for (const f of geojson.features ?? []) {
        const g = f.geometry;
        if (!g) continue;
        if (g.type === "Polygon") {
          for (const ring of g.coordinates as number[][][]) pushRing(ring);
        } else if (g.type === "MultiPolygon") {
          for (const poly of g.coordinates as number[][][][]) {
            for (const ring of poly) pushRing(ring);
          }
        }
      }
      if (verts.length > 0 && !this.disposed) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
        const lines = new THREE.LineSegments(
          geo,
          new THREE.LineBasicMaterial({
            color: 0xe0f2fe,
            transparent: true,
            opacity: 0.18,
            depthWrite: false,
          })
        );
        this.scene.add(lines);
      }
    } catch {
      // non-fatal
    }
  }

  public setConfig(config: TravelGlobeSceneConfig) {
    this.config = config;
    for (const lv of this.legVisuals) {
      this.routesGroup.remove(lv.coreMesh);
      this.routesGroup.remove(lv.glowMesh);
      lv.coreMesh.geometry.dispose();
      lv.glowMesh.geometry.dispose();
      lv.coreMat.dispose();
      lv.glowMat.dispose();
    }
    this.legVisuals = [];

    for (const leg of config.legs) {
      const a = latLonToVec3(leg.from.lat, leg.from.lon, 1.0);
      const b = latLonToVec3(leg.to.lat, leg.to.lon, 1.0);
      const angle = Math.acos(Math.max(-1, Math.min(1, a.dot(b))));

      const lateral = new THREE.Vector3().crossVectors(a, b);
      if (lateral.lengthSq() > 1e-6) lateral.normalize();
      else lateral.set(0, 1, 0);

      const isFlight = leg.mode === "Flight";
      const maxArcHeight = isFlight
        ? Math.min(0.145, Math.max(0.012, angle * 0.095)) + Math.abs(leg.corridorOffset) * 0.0035
        : leg.isGapConnector
        ? Math.min(0.024, angle * 0.03)
        : 0.0036 + Math.abs(leg.corridorOffset) * 0.0006;

      const lateralAmp = isFlight
        ? leg.corridorOffset * 0.0042
        : leg.corridorOffset * 0.0020 + (leg.mode === "Bus" ? 0.0022 : -0.0016);

      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= TUBULAR_SEGS; i++) {
        const u = i / TUBULAR_SEGS;
        const dir = slerpUnit(a, b, u);
        const arch = Math.sin(Math.PI * u);
        const r = EARTH_RADIUS + 0.0025 + maxArcHeight * arch;
        const p = dir.multiplyScalar(r);
        if (Math.abs(lateralAmp) > 1e-6) {
          p.addScaledVector(lateral, lateralAmp * arch);
          p.normalize().multiplyScalar(r);
        }
        pts.push(p);
      }

      const curve = new THREE.CatmullRomCurve3(pts);
      // Razor-sharp luminous core + subtle dual-layer bloom aura
      const coreRadius = leg.isGapConnector
        ? 0.0009
        : isFlight
        ? Math.min(0.0026, Math.max(0.0013, angle * 0.002))
        : 0.0012;
      const glowRadius = coreRadius * 2.6;

      const coreGeo = new THREE.TubeGeometry(curve, TUBULAR_SEGS, coreRadius, RADIAL_SEGS, false);
      const glowGeo = new THREE.TubeGeometry(curve, TUBULAR_SEGS, glowRadius, RADIAL_SEGS, false);
      const totalIndices = coreGeo.index ? coreGeo.index.count : 0;
      coreGeo.setDrawRange(0, 0);
      glowGeo.setDrawRange(0, 0);

      const baseCol = new THREE.Color(MODE_HEX[leg.mode] ?? "#38bdf8");
      const brightCoreCol = baseCol.clone().lerp(new THREE.Color(0xffffff), 0.45);

      const coreMat = new THREE.MeshBasicMaterial({
        color: brightCoreCol,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const glowMat = new THREE.MeshBasicMaterial({
        color: baseCol,
        transparent: true,
        opacity: 0.36,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      const glowMesh = new THREE.Mesh(glowGeo, glowMat);
      coreMesh.visible = false;
      glowMesh.visible = false;
      this.routesGroup.add(coreMesh);
      this.routesGroup.add(glowMesh);

      this.legVisuals.push({
        leg,
        points: pts,
        coreMesh,
        glowMesh,
        coreMat,
        glowMat,
        totalIndices,
      });
    }
  }

  /** Compute smoothed orbital camera direction & altitude for any timestamp `t`. */
  private computeCameraPose(t: number): {
    camPos: THREE.Vector3;
    lookAt: THREE.Vector3;
    sunDir: THREE.Vector3;
    nightBoost: number;
    cloudOpacity: number;
  } {
    const cfg = this.config!;
    const firstCity = cfg.legs[0]?.from ?? { name: "Vancouver", lat: 49.19, lon: -123.18, country: "CA" };
    const startDir = latLonToVec3(firstCity.lat, firstCity.lon, 1.0);
    const portraitFactor = this.height > this.width ? 1.52 : 1.0;

    // 1. Opening sequence: dramatic dark-side space-documentary Earth with glowing golden cities & razor-blue upper horizon!
    if (t < cfg.introEndSec) {
      const p = easeInOutCubic(t / cfg.introEndSec);
      const introStart = latLonToVec3(26, -82, 1.0); // Americas centered cleanly in space
      const dir = slerpUnit(introStart, startDir, Math.pow(p, 1.65));
      const dist = (3.55 - p * 1.15) * portraitFactor;
      const camPos = dir.clone().multiplyScalar(dist);
      // Back-top grazing solar rim on Intro -> golden city lights shine brightly, then smoothly illuminates North America on zoom-in!
      const sunStart = latLonToVec3(68, -82 + 128, 1.0);
      const sunEnd = latLonToVec3(34, -123 + 42, 1.0);
      const sunDir = slerpUnit(sunStart, sunEnd, Math.pow(p, 1.35)).normalize();
      return {
        camPos,
        lookAt: new THREE.Vector3(0, 0, 0),
        sunDir,
        nightBoost: 2.1 - p * 0.85,
        cloudOpacity: 0.24 + p * 0.16,
      };
    }

    // 2. Grand Finale: zoom smoothly out to dramatic twilight/night orbital space so ALL glowing routes shine like constellations!
    if (t >= cfg.outroStartSec) {
      const outroDur = Math.max(1, cfg.durationSec - cfg.outroStartSec);
      const p = Math.max(0, Math.min(1, (t - cfg.outroStartSec) / outroDur));
      const zoomP = easeOutCubic(Math.min(1, p * 2.4));
      const lastPt = cfg.legs[cfg.legs.length - 1]?.to ?? firstCity;
      const fromDir = latLonToVec3(lastPt.lat, lastPt.lon, 1.0);
      const sweepLon = -124 + p * 40;
      const targetDir = latLonToVec3(34, sweepLon, 1.0);
      const dir = slerpUnit(fromDir, targetDir, zoomP);
      const dist = (2.45 + zoomP * 1.48) * portraitFactor;
      const camPos = dir.clone().multiplyScalar(dist);
      const up = new THREE.Vector3(0, 1, 0);
      const camRight = new THREE.Vector3().crossVectors(up, dir).normalize();
      const camUp = new THREE.Vector3().crossVectors(dir, camRight).normalize();
      const lookAt = camUp.clone().multiplyScalar(-0.74 * zoomP);
      // Grazing twilight rim on Outro so glowing route network & city lights look breathtaking!
      const sunDir = latLonToVec3(58, sweepLon + 115, 1.0);
      return {
        camPos,
        lookAt,
        sunDir,
        nightBoost: 1.85,
        cloudOpacity: 0.26,
      };
    }

    // 3. Active Journey Continuous Camera (5-tap Gaussian temporal smoothing -> silky cinema gimbal!)
    const sampleFocus = (ts: number): { dir: THREE.Vector3; alt: number } => {
      const clamped = Math.max(cfg.introEndSec, Math.min(cfg.outroStartSec - 0.001, ts));
      let found = cfg.legs[0]!;
      for (const l of cfg.legs) {
        if (clamped >= l.startSec && clamped <= l.endSec) {
          found = l;
          break;
        }
        if (clamped > l.endSec) found = l;
      }
      const u = easeInOutCubic(
        (clamped - found.startSec) / Math.max(0.05, found.endSec - found.startSec)
      );
      const a = latLonToVec3(found.from.lat, found.from.lon, 1.0);
      const b = latLonToVec3(found.to.lat, found.to.lon, 1.0);
      const dir = slerpUnit(a, b, u);
      const km = found.distanceKm;
      let baseAlt = 1.44;
      if (km >= 6000) baseAlt = 2.85;
      else if (km >= 2800) baseAlt = 2.42;
      else if (km >= 1100) baseAlt = 2.02;
      else if (km >= 450) baseAlt = 1.66;
      else baseAlt = 1.38;
      // Scale orbital distance cleanly for 9:16 portrait FOV so long flights show the entire glowing arc + space!
      const alt = (baseAlt + Math.sin(Math.PI * u) * (km >= 1500 ? 0.24 : 0.04)) * (1 + (portraitFactor - 1) * 0.72);
      return { dir, alt };
    };

    const offsets = [-0.85, -0.42, 0, 0.42, 0.85];
    const weights = [0.12, 0.22, 0.32, 0.22, 0.12];
    const avgDir = new THREE.Vector3();
    let avgAlt = 0;
    offsets.forEach((dt, idx) => {
      const s = sampleFocus(t + dt);
      avgDir.addScaledVector(s.dir, weights[idx]!);
      avgAlt += s.alt * weights[idx]!;
    });
    avgDir.normalize();

    const camPos = avgDir.clone().multiplyScalar(avgAlt);
    // Subtle cinematic oblique tilt so flight arcs and Earth curvature read with true 3D depth!
    const worldUp = new THREE.Vector3(0, 1, 0);
    const camRight = new THREE.Vector3().crossVectors(worldUp, avgDir);
    if (camRight.lengthSq() > 1e-4) {
      camRight.normalize();
      const camUp = new THREE.Vector3().crossVectors(avgDir, camRight).normalize();
      const tiltAmt = Math.max(0.02, Math.min(0.16, (avgAlt - 1.35) * 0.08));
      camPos.addScaledVector(camUp, -tiltAmt);
    }
    const lonDeg = (Math.atan2(avgDir.z, -avgDir.x) * 180) / Math.PI - 180;
    const sunDir = latLonToVec3(34, lonDeg + 46, 1.0);
    // Keep regional terrain crisp & unobstructed by clouds
    const cloudOpacity = Math.max(0.14, Math.min(0.42, (avgAlt - 1.6) * 0.22 + 0.16));
    return {
      camPos,
      lookAt: avgDir.clone().multiplyScalar(0.18),
      sunDir,
      nightBoost: 1.15,
      cloudOpacity,
    };
  }

  private projectToScreen(pt: GeoPoint): { x: number; y: number } | null {
    const world = latLonToVec3(pt.lat, pt.lon, EARTH_RADIUS * 1.005);
    const toCam = this.camera.position.clone().sub(world).normalize();
    const surfaceNormal = world.clone().normalize();
    if (surfaceNormal.dot(toCam) < 0.16) return null;
    const ndc = world.clone().project(this.camera);
    if (ndc.z < -1 || ndc.z > 1) return null;
    return {
      x: (ndc.x * 0.5 + 0.5) * this.width,
      y: (-ndc.y * 0.5 + 0.5) * this.height,
    };
  }

  public renderAt(timeSec: number, targetCtx: CanvasRenderingContext2D) {
    if (!this.config) return;
    const cfg = this.config;
    const t = Math.max(0, Math.min(cfg.durationSec, timeSec));

    const pose = this.computeCameraPose(t);
    this.camera.position.copy(pose.camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(pose.lookAt);
    this.camera.updateMatrixWorld(true);

    this.earthUniforms.uSunDir.value.copy(pose.sunDir);
    this.earthUniforms.uCloudDrift.value = t * 0.008;
    this.earthUniforms.uNightBoost.value = pose.nightBoost;
    this.earthUniforms.uCloudOpacity.value = pose.cloudOpacity;
    this.stars.rotation.y = t * 0.004;

    Object.values(this.vehicles).forEach((v) => {
      v.visible = false;
    });
    this.cometHead.visible = false;
    this.rippleRing.visible = false;

    let activeLeg: TravelLeg | null = null;
    let legProgress = 0;
    const unlockedCountries: string[] = [];
    const pushCountry = (cc: string) => {
      if (cc && !unlockedCountries.includes(cc)) unlockedCountries.push(cc);
    };

    const isOutro = t >= cfg.outroStartSec;
    const isIntro = t < cfg.introEndSec;

    for (const lv of this.legVisuals) {
      const { leg, coreMesh, glowMesh, coreMat, glowMat, totalIndices, points } = lv;
      if (t < leg.startSec) {
        coreMesh.visible = false;
        glowMesh.visible = false;
        continue;
      }

      pushCountry(leg.from.country);
      if (t >= leg.endSec) {
        pushCountry(leg.to.country);
        coreMesh.visible = true;
        glowMesh.visible = !leg.isGapConnector;
        coreMesh.geometry.setDrawRange(0, totalIndices);
        glowMesh.geometry.setDrawRange(0, totalIndices);
        coreMat.opacity = leg.isGapConnector ? 0.12 : isOutro ? 0.34 : 0.18;
        glowMat.opacity = leg.isGapConnector ? 0.0 : isOutro ? 0.13 : 0.055;
      } else {
        activeLeg = leg;
        const rawU = (t - leg.startSec) / Math.max(0.05, leg.endSec - leg.startSec);
        legProgress = easeInOutCubic(rawU);
        const segIdx = Math.max(1, Math.floor(legProgress * TUBULAR_SEGS));
        // Each tubular segment uses RADIAL_SEGS * 6 triangle indices
        const drawCount = Math.min(totalIndices, segIdx * RADIAL_SEGS * 6);
        coreMesh.visible = true;
        glowMesh.visible = true;
        coreMesh.geometry.setDrawRange(0, drawCount);
        glowMesh.geometry.setDrawRange(0, drawCount);
        coreMat.opacity = leg.isGapConnector ? 0.42 : 1.0;
        glowMat.opacity = leg.isGapConnector ? 0.12 : 0.46;

        // Place animated 3D PBR vehicle smoothly along curve
        const fIdx = Math.min(points.length - 1.001, legProgress * (points.length - 1));
        const i0 = Math.floor(fIdx);
        const i1 = Math.min(points.length - 1, i0 + 1);
        const frac = fIdx - i0;
        const pos = points[i0]!.clone().lerp(points[i1]!, frac);
        const lookIdx = Math.min(points.length - 1, i0 + 2);
        const ahead = points[lookIdx]!;
        const forward = ahead.clone().sub(pos);
        if (forward.lengthSq() < 1e-8) {
          forward.copy(points[points.length - 1]!).sub(points[0]!);
        }
        forward.normalize();
        const surfaceUp = pos.clone().normalize();
        const right = new THREE.Vector3().crossVectors(surfaceUp, forward).normalize();
        const orthoUp = new THREE.Vector3().crossVectors(forward, right).normalize();
        const basis = new THREE.Matrix4().makeBasis(right, orthoUp, forward);
        const camDist = this.camera.position.distanceTo(pos);

        if (!leg.isGapConnector) {
          if (leg.mode === "Flight") {
            // Crisp glossy 3D commercial jetliner flying cleanly ahead of its contrail (NO blob covering the plane!)
            const vehicle = this.vehicles.Flight;
            vehicle.visible = true;
            vehicle.position.copy(pos);
            vehicle.quaternion.setFromRotationMatrix(basis);
            const vScale = Math.max(0.032, Math.min(0.125, camDist * 0.046));
            vehicle.scale.setScalar(vScale);
          } else {
            // Refined compact ground vehicle + subtle glowing beacon (never an oversized grey brick!)
            const vehicle = this.vehicles[leg.mode];
            vehicle.visible = true;
            vehicle.position.copy(pos);
            vehicle.quaternion.setFromRotationMatrix(basis);
            const vScale = Math.max(0.015, Math.min(0.042, camDist * 0.020));
            vehicle.scale.setScalar(vScale);

            this.cometHead.visible = true;
            this.cometHead.position.copy(pos);
            (this.cometHead.material as THREE.MeshBasicMaterial).color.set(
              MODE_HEX[leg.mode] ?? "#f59e0b"
            );
            this.cometHead.scale.setScalar(Math.max(0.4, camDist * 0.32));
          }
        }

        // Expanding arrival ripple ring on final 25% of leg
        if (rawU > 0.75) {
          const rp = (rawU - 0.75) / 0.25;
          const destPos = latLonToVec3(leg.to.lat, leg.to.lon, EARTH_RADIUS * 1.004);
          this.rippleRing.visible = true;
          this.rippleRing.position.copy(destPos);
          this.rippleRing.lookAt(destPos.clone().multiplyScalar(2));
          const rScale = (0.45 + rp * 3.6) * Math.max(0.65, camDist * 0.38);
          this.rippleRing.scale.setScalar(rScale);
          const rm = this.rippleRing.material as THREE.MeshBasicMaterial;
          rm.color.set(MODE_HEX[leg.mode] ?? "#38bdf8");
          rm.opacity = (1 - rp) * 0.92;
        }
      }
    }

    const projectedPins: ProjectedCityPin[] = [];
    if (!isIntro) {
      if (isOutro) {
        const hubs = ["Toronto", "Vancouver", "Tokyo", "Los Angeles", "San Francisco", "Honolulu", "Guangzhou", "Zhengzhou", "Orlando", "New York"];
        const seen = new Set<string>();
        for (const lv of this.legVisuals) {
          for (const pt of [lv.leg.from, lv.leg.to]) {
            if (seen.has(pt.name) || !hubs.includes(pt.name)) continue;
            seen.add(pt.name);
            const scr = this.projectToScreen(pt);
            if (!scr) continue;
            const isMost = pt.name === cfg.summary.mostVisitedCity.name;
            projectedPins.push({
              name: pt.name,
              country: pt.country,
              x: scr.x,
              y: scr.y,
              priority: isMost ? 100 : 50 - hubs.indexOf(pt.name),
              highlight: isMost,
              ring: isMost,
            });
          }
        }
      } else if (activeLeg) {
        const pFrom = this.projectToScreen(activeLeg.from);
        if (pFrom) {
          projectedPins.push({
            name: activeLeg.from.name,
            country: activeLeg.from.country,
            x: pFrom.x,
            y: pFrom.y,
            priority: 90,
            highlight: false,
            ring: false,
          });
        }
        const pTo = this.projectToScreen(activeLeg.to);
        if (pTo) {
          projectedPins.push({
            name: activeLeg.to.name,
            country: activeLeg.to.country,
            x: pTo.x,
            y: pTo.y,
            priority: 100,
            highlight: true,
            ring: true,
          });
        }
      }
    }

    this.renderer.render(this.scene, this.camera);

    drawTravelGlobeHud(this.hudCtx, this.width, this.height, cfg, {
      timeSec: t,
      activeLeg,
      legProgress,
      unlockedCountries: isOutro ? cfg.summary.countries : unlockedCountries,
      projectedPins,
    });

    targetCtx.drawImage(this.webglCanvas, 0, 0, this.width, this.height);
    targetCtx.drawImage(this.hudCanvas, 0, 0, this.width, this.height);
  }

  public dispose() {
    this.disposed = true;
    this.renderer.dispose();
  }
}
