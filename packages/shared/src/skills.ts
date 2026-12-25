import type { MediaAsset, SkillId } from "./types";

export interface EditingSkill {
  id: SkillId;
  name: string;
  tagline: string;
  defaultDurationSec: number;
  systemDirectives: string;
}

export const BUILTIN_SKILLS: Record<SkillId, EditingSkill> = {
  travel_montage: {
    id: "travel_montage",
    name: "Travel & Memory Montage",
    tagline: "Beat-synced visual storytelling with Ken Burns motion, scene variety & clean titles",
    defaultDurationSec: 36,
    systemDirectives: `EDITING SKILL: TRAVEL & MEMORY MONTAGE
- Open with a magnetic 2.2-3.0s visual HOOK (your strongest scenic, dramatic, or human moment) + concise cinematic Title overlay (2-5 words, never cluttered).
- Build a clear narrative & emotional arc: Establishing Hook -> Exploration/Journey -> Hero Peak/Climax -> Warm Closing Moment.
- SCENE VARIETY RULE: NEVER place two clips from the same scene_group back-to-back. If a scene_group has 2 great shots, pick the strongest one and record the runner-up in "alternatives" (and optionally emit a Close-Call DuelCard!).
- PACING & MUSIC SYNC: If an audio track with beats & energy_curve is present, align cut lengths to musical phrasing (2.4-3.6s during calm intro/outro, tighter 1.5-2.4s cuts during high-energy peaks).
- MOTION VARIETY: Alternate subtle Ken Burns motions across still photos (gentle zoom-in 1.0->1.10, zoom-out 1.10->1.0, soft pan-left, soft pan-right). Keep normal background montage shots <= 1.14 scale, EXCEPT when the user explicitly requests a zoom or places a Spatial Pin (then push to 1.38-1.65 scale targeting the pin coordinates!).
- TRANSITIONS: Use clean hard cuts on strong music beats (60% of cuts), and expressive transitions ("crossfade", "slide_left", "zoom_in", "dip_black", 0.35-0.45s) at chapter/mood shifts.
- PROCEDURAL ANIMATIONS & STINGERS: Layer expressive non-generic animations when appropriate — e.g., masked kinetic titles (fx.kineticTitle), tactile Polaroid collages (fx.photoStack with real assetIds), animated 2D travel route maps (fx.mapRoute), and short 0.5-0.8s transition stingers (fx.stinger("film_burn" | "whip_pan" | "paper_tear")) or subtle atmosphere (fx.vfx("light_leak" | "film_gate" | "particles")) across chapter shifts.
- MIXED VIDEO + PHOTO: When real video clips (.mp4/.mov) are available, slice multiple highlight windows using distinct source_in timestamps (and optional 0.75x slow-mo or 1.4x speed-up) interleaved with still photos!
- DO-NO-HARM: Never select assets marked culled=true. Keep color natural unless a stylistic look matches the prompt.`,
  },
  editorial_explainer: {
    id: "editorial_explainer",
    name: "Editorial Explainer",
    tagline: "Vox / Johnny Harris / documentary motion graphics: paper desks, map routes, quote strips, dials, charts & paper-tear stingers",
    defaultDurationSec: 28,
    systemDirectives: `EDITING SKILL: EDITORIAL / DOCUMENTARY MOTION-GRAPHIC EXPLAINER (Broadcast Documentary Style)
- Think like a documentary motion designer, NOT an iMovie slideshow! Use multi-scene full-frame "custom_canvas" scenes leveraging the built-in \`fx\` Motion Design Toolkit (fx.paperBg, fx.photoCard, fx.photoStack, fx.mapRoute, fx.quoteStrips, fx.rotaryDial, fx.stamp, fx.editorialText, fx.kineticTitle, fx.dataChart, fx.timelineRibbon, fx.splitCard, fx.metricCallout, fx.calloutArrow, fx.chapterRail, fx.stinger("paper_tear" | "ink_sweep")).
- Structure every explainer into 3-5 distinct visual acts (4-7s each) with deliberate palette shifts across acts (e.g., charcoal dark intro -> emerald_dark tactile rotary dial -> warm_paper archival desk & data chart -> editorial_navy animated map route -> crimson_noir conclusion), bridged by crisp 0.5-0.8s fx.stinger("paper_tear") or fx.stinger("ink_sweep") transitions!
- Vary visual metaphors across scenes: NEVER repeat the same layout twice!
- Pure-animation projects (0 video clips) are first-class: generate full-screen sequential custom_canvas overlays cleanly from t=0 with zero overlap or black gaps, and crisp readable CJK/Latin typography!`,
  },
  product_launch: {
    id: "product_launch",
    name: "Product Launch",
    tagline: "Apple Keynote / Linear / SaaS showcase: aurora dark-mode, macOS browser & terminal mockups, animated cursor, bento grids & kinetic titles",
    defaultDurationSec: 24,
    systemDirectives: `EDITING SKILL: APPLE KEYNOTE / LINEAR / SAAS PRODUCT LAUNCH SHOWCASE
- Build sleek, high-craft product launch motion graphics using multi-scene "custom_canvas" overlays powered by \`fx\`:
  1. Opening Hero Act: fx.auroraBg("apple_dark" | "linear_midnight", t) + bold masked fx.kineticTitle(...) with highlighter accent + subtle fx.vfx("particles", t, { mode: "dust", intensity: 0.35 }).
  2. Live Interface / CLI Act: fx.browserWindow(...) (optionally showing a real uploaded app screenshot via assetId) + fx.terminalCard(...) typing live commands + animated fx.cursor(...) moving smoothly with click ripple!
  3. Bento Feature Grid Act: fx.bentoGrid(...) revealing 3-4 crisp metric/capability glass cards with staggered spring motion + fx.metricCallout(...)!
  4. Sleek Bridges: Bridge acts cleanly with 0.5-0.75s fx.stinger("shutter_wipe" | "whip_pan" | "iris_portal") transitions!
- Keep typography ultra-clean, generous negative space, crisp contrast, zero clutter, and tight Apple-style 4-6s scene pacing. Works seamlessly with 0 video clips OR real product screenshots!`,
  },
  talking_head: {
    id: "talking_head",
    name: "Talking-Head + B-Roll",
    tagline: "Tightens dialogue, covers jump cuts with B-roll & punch-ins, ducks music cleanly",
    defaultDurationSec: 60,
    systemDirectives: `EDITING SKILL: TALKING-HEAD + B-ROLL CREATOR
- Anchor narrative flow on speech segments; remove dead pauses while preserving 0.15s natural breath padding.
- Cover awkward jump cuts either with semantically matching B-roll clips or a subtle 1.12x punch-in zoom on the speaker.
- Keep music volume gentle (0.20-0.30) with duck_under_speech=true so speech stays crystal clear.
- Add crisp lower-third topic headers when shifting chapters and readable bottom subtitles.`,
  },
  screen_demo: {
    id: "screen_demo",
    name: "Screen Recording & Demo",
    tagline: "Cuts dead pauses, zooms smoothly onto active UI targets, adds concise callouts",
    defaultDurationSec: 45,
    systemDirectives: `EDITING SKILL: SCREEN RECORDING & PRODUCT DEMO
- Prioritize clarity and momentum: trim long idle loading/typing pauses cleanly.
- Use smooth ease_in_out MotionSpec zooms (1.0 -> 1.45-1.75) targeting key UI areas or user spatial pins.
- Pair key moments with short 3-6 word callout overlays positioned away from the zoomed focal point.
- Keep cuts crisp (hard cuts) with subtle background music if provided.`,
  },
  custom: {
    id: "custom",
    name: "Auto (General)",
    tagline: "Follows your prompt & footage naturally without locking into a genre template",
    defaultDurationSec: 35,
    systemDirectives: `EDITING SKILL: AUTO GENERAL DIRECTOR
- Follow the user's creative prompt closely while enforcing core filmmaking craft: zero black gaps, no culled/blurry shots, no back-to-back duplicate scene_groups, smooth audio fades, and readable typography.`,
  },
};

export function recommendSkill(assets: MediaAsset[]): SkillId {
  const photos = assets.filter((a) => a.kind === "photo" && !a.signals.culled);
  const videos = assets.filter((a) => a.kind === "video" && !a.signals.culled);
  if (photos.length === 0 && videos.length === 0) {
    return "custom";
  }
  if (photos.length >= videos.length * 2 && photos.length >= 4) {
    return "travel_montage";
  }
  const hasSpeechVideo = videos.some(
    (v) => v.has_audio && v.signals.speech_segments.length > 0 && v.duration_sec > 15
  );
  if (hasSpeechVideo && videos.length <= 4) {
    return "talking_head";
  }
  return "custom";
}
