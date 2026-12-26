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
    name: "Beat Montage",
    tagline: "Music-synced cut rhythm, scene variety & smooth motion pacing",
    defaultDurationSec: 36,
    systemDirectives: `CRAFT FORMAT: BEAT MONTAGE (NEUTRAL ON AESTHETIC — MATCH THE USER'S PROMPT & FOOTAGE TONE)
- Open with a strong 2.2-3.0s visual hook and concise title matching the user's mood (never impose a default theme or genre).
- Build a cohesive pacing arc: Opening Hook -> Progression -> Peak/Climax -> Clean Closing Beat.
- SCENE VARIETY RULE: NEVER place two clips from the same scene_group back-to-back. Record close runner-ups in "alternatives" and surface Close-Call DuelCards when appropriate.
- PACING & MUSIC SYNC: When an audio track with beats & energy_curve is present, align cut lengths to musical phrasing (longer holds in calm sections, tighter cuts on peaks).
- MOTION VARIETY: Alternate subtle, smooth Ken Burns framing across still photos (<= 1.14 scale unless zoomed on a Spatial Pin). Interleave distinct highlight windows when video clips are present.
- TRANSITIONS & FX: Favor crisp hard cuts on beats (60%+); only layer stingers, light leaks, or collages when they genuinely serve the user's requested mood and style rules.
- DO-NO-HARM: Never select assets marked culled=true. Keep color natural unless the prompt requests a look.`,
  },
  editorial_explainer: {
    id: "editorial_explainer",
    name: "Visual Explainer",
    tagline: "Multi-act motion graphics, diagrams, maps & varied visual metaphors",
    defaultDurationSec: 28,
    systemDirectives: `CRAFT FORMAT: VISUAL EXPLAINER (DOCUMENTARY & MOTION-GRAPHIC STRUCTURE)
- Build structured multi-act visual storytelling using full-frame "custom_canvas" scenes powered by \`fx\` helpers (diagrams, charts, maps, callouts, timelines, quote cards, kinetic typography).
- Structure every explainer into 3-5 distinct visual acts (4-7s each) with varied visual metaphors — NEVER repeat the same layout twice — and bridge acts cleanly.
- Match palette, typography, and tone strictly to the user's subject matter and Style Rules (do not force a single dark/paper aesthetic unless fitting).
- Pure-animation projects (0 video clips) are first-class: sequence full-screen custom_canvas overlays cleanly from t=0 with zero overlap or black gaps and crisp CJK/Latin typography.`,
  },
  product_launch: {
    id: "product_launch",
    name: "Showcase / Launch",
    tagline: "Crisp product reveals, UI mockups, feature grids & kinetic type",
    defaultDurationSec: 24,
    systemDirectives: `CRAFT FORMAT: PRODUCT SHOWCASE & LAUNCH
- Structure into tight, high-craft visual beats (4-6s each):
  1. Hero Reveal: strong masked kinetic title + clean visual backdrop matching the brand's tone (light, dark, minimal, or editorial — follow the user's prompt).
  2. Interface / Proof Beat: crisp browser/device/terminal mockups or real product footage/screenshots with focused cursor/zoom highlights.
  3. Feature & Metric Beat: clean bento grid or concise metric callouts with staggered spring motion and generous negative space.
- Keep typography razor-sharp, high contrast, zero clutter, and smooth rhythmic bridges.`,
  },
  talking_head: {
    id: "talking_head",
    name: "Dialogue + B-Roll",
    tagline: "Tightens speech pauses, covers jump cuts with B-roll & ducks music",
    defaultDurationSec: 60,
    systemDirectives: `CRAFT FORMAT: DIALOGUE + B-ROLL
- Anchor narrative flow on speech segments; remove dead pauses while preserving 0.15s natural breath padding.
- Cover awkward jump cuts either with semantically matching B-roll clips or a subtle 1.12x punch-in zoom on the speaker.
- Keep music volume gentle (0.20-0.30) with duck_under_speech=true so speech stays crystal clear.
- Add crisp lower-third topic headers when shifting chapters and readable bottom subtitles.`,
  },
  screen_demo: {
    id: "screen_demo",
    name: "Screen Demo",
    tagline: "Trims idle pauses, zooms smoothly onto active UI & adds concise callouts",
    defaultDurationSec: 45,
    systemDirectives: `CRAFT FORMAT: SCREEN RECORDING & DEMO
- Prioritize clarity and momentum: trim long idle loading/typing pauses cleanly.
- Use smooth ease_in_out MotionSpec zooms (1.0 -> 1.45-1.75) targeting key UI areas or user spatial pins.
- Pair key moments with short 3-6 word callout overlays positioned away from the zoomed focal point.
- Keep cuts crisp (hard cuts) with subtle background music if provided.`,
  },
  custom: {
    id: "custom",
    name: "Auto",
    tagline: "Adapts structure, pacing & aesthetics directly to your prompt and footage",
    defaultDurationSec: 35,
    systemDirectives: `CRAFT FORMAT: AUTO DIRECTOR (UNBIASED — DRIVEN BY USER PROMPT, FOOTAGE & STYLE RULES)
- Infer the ideal pacing, rhythm, visual style, and editing grammar directly from the user's prompt, footage signals, and any attached references or Style Rules — NEVER force a generic genre template.
- Enforce universal filmmaking craft: zero black gaps, no culled/blurry shots, no back-to-back duplicate scene_groups, smooth audio fades, legible typography, and intentional visual variety.`,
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
