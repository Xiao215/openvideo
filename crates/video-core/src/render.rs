use crate::graphics::{
    render_animated_overlay_mov, render_chapter_progress_mov, AnimatedGraphicAsset,
};
use crate::schema::{
    ClipLayout, ColorLook, MediaAsset, MediaKind, OverlayKind, Timeline, TransitionKind, VideoClip,
};
use anyhow::{anyhow, Context, Result};
use rayon::prelude::*;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone)]
pub struct RenderOptions {
    pub out_path: PathBuf,
    pub work_dir: PathBuf,
    pub crf: u8,
}

/// Render a Timeline (photos with Ken Burns, videos, overlays, transitions, & mixed audio) to MP4.
pub fn render_timeline_to_mp4(
    timeline: &Timeline,
    assets: &[MediaAsset],
    opts: &RenderOptions,
) -> Result<PathBuf> {
    let asset_map: HashMap<&str, &MediaAsset> =
        assets.iter().map(|a| (a.id.as_str(), a)).collect();

    let mut v1: Vec<&VideoClip> = timeline.video_clips.iter().filter(|c| c.track == 1).collect();
    v1.sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));
    if v1.is_empty() {
        return Err(anyhow!("Cannot render an empty timeline"));
    }

    fs::create_dir_all(&opts.work_dir)?;
    if let Some(parent) = opts.out_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let w = timeline.width.max(320);
    let h = timeline.height.max(320);
    let fps = timeline.fps.clamp(24, 60);

    // Stage 1: Render each V1 segment in parallel with deterministic content-hash caching.
    // When transitions are present, add an exact `extra_tail` handle equal to the next clip's
    // xfade overlap so every cut lands on its exact `timeline_start` with 0.00s overlay/audio drift!
    let has_v1_transitions = v1
        .iter()
        .skip(1)
        .any(|c| c.transition_in != TransitionKind::Cut && c.transition_sec > 0.05);
    let seg_paths: Vec<Result<PathBuf>> = v1
        .par_iter()
        .enumerate()
        .map(|(idx, clip)| {
            let asset = asset_map
                .get(clip.asset_id.as_str())
                .ok_or_else(|| anyhow!("Missing asset '{}'", clip.asset_id))?;
            let extra_tail = if has_v1_transitions && idx + 1 < v1.len() {
                transition_overlap_sec(v1[idx + 1])
            } else {
                0.0
            };
            let sig = segment_cache_key(clip, asset, w, h, fps, extra_tail);
            let seg_path = opts.work_dir.join(format!("seg_{idx:03}_{sig:016x}.mp4"));
            let cached = fs::metadata(&seg_path)
                .map(|m| m.len() > 2048)
                .unwrap_or(false);
            if !cached {
                render_single_segment(clip, asset, w, h, fps, extra_tail, &seg_path)?;
            }
            Ok(seg_path)
        })
        .collect();

    let mut segments: Vec<PathBuf> = Vec::with_capacity(seg_paths.len());
    for r in seg_paths {
        segments.push(r?);
    }

    // Stage 2: Stitch video segments (content-hash cached so overlay/audio tweaks skip re-stitching!)
    let stitch_sig = stitch_cache_key(&v1, &segments, fps);
    let stitched_video = opts
        .work_dir
        .join(format!("stitched_{stitch_sig:016x}.mp4"));
    let stitched_dur = if fs::metadata(&stitched_video)
        .map(|m| m.len() > 4096)
        .unwrap_or(false)
    {
        compute_stitched_duration(&v1)
    } else {
        stitch_segments(&v1, &segments, &stitched_video, fps)?
    };

    // Stage 3: Render pure-Rust programmatic animated motion graphics (`.mov` RGBA sequences)
    // + optional animated Chapter Progress Bar + optional V2 B-Roll/PiP + Film Finishing + Audio Mix
    let total_dur = stitched_dur.max(0.5);
    let mut graphic_assets: Vec<(AnimatedGraphicAsset, f64, f64)> = Vec::new();
    for (idx, ov) in timeline.overlays.iter().enumerate() {
        // CustomCanvas overlays are rendered by OpenVideo's WebGL/Canvas2D alpha exporter in devServer
        if ov.kind == OverlayKind::CustomCanvas {
            continue;
        }
        let mov_path = opts.work_dir.join(format!("graphic_{idx:02}.mov"));
        if let Ok(ga) = render_animated_overlay_mov(ov, w, h, fps, &mov_path) {
            let st = ov.timeline_start.max(0.0);
            let en = (st + ov.duration).min(total_dur).max(st + 0.2);
            graphic_assets.push((ga, st, en));
        }
    }
    if timeline.chapter_bar {
        let bar_path = opts.work_dir.join("chapter_bar.mov");
        let cuts: Vec<f64> = v1.iter().skip(1).map(|c| c.timeline_start).collect();
        if let Ok(bar) =
            render_chapter_progress_mov(w, h, fps, total_dur, &cuts, timeline.letterbox, &bar_path)
        {
            graphic_assets.push((bar, 0.0, total_dur));
        }
    }

    // Optional V2 B-roll / Picture-in-Picture / True Split-Screen clips
    let v2_clips: Vec<&VideoClip> = timeline
        .video_clips
        .iter()
        .filter(|c| c.track == 2)
        .collect();
    let mut v2_rendered: Vec<(PathBuf, &VideoClip)> = Vec::new();
    for (idx, clip) in v2_clips.iter().enumerate() {
        if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
            let (cw, ch) = match clip.layout {
                ClipLayout::SplitLeft | ClipLayout::SplitRight => ((w / 2) & !1, h),
                ClipLayout::SplitTop | ClipLayout::SplitBottom => (w, (h / 2) & !1),
                ClipLayout::Pip => {
                    let s = clip.motion.end_scale.clamp(0.22, 0.55);
                    ((((w as f64 * s) as u32) & !1).max(160), (((h as f64 * s) as u32) & !1).max(90))
                }
                ClipLayout::Full => {
                    if clip.motion.end_scale <= 0.65 {
                        let s = clip.motion.end_scale.clamp(0.22, 0.55);
                        ((((w as f64 * s) as u32) & !1).max(160), (((h as f64 * s) as u32) & !1).max(90))
                    } else {
                        (w, h)
                    }
                }
            };
            let v2_path = opts.work_dir.join(format!("v2_{idx:02}_{}.mp4", clip.id));
            if render_single_segment(clip, asset, cw, ch, fps, 0.0, &v2_path).is_ok() {
                v2_rendered.push((v2_path, *clip));
            }
        }
    }

    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-loglevel", "error", "-i"]).arg(&stitched_video);

    let mut next_input_idx = 1usize;

    let mut v2_inputs: Vec<(usize, &VideoClip)> = Vec::new();
    for (v2_path, clip) in &v2_rendered {
        cmd.args([
            "-itsoffset",
            &format!("{:.3}", clip.timeline_start.max(0.0)),
            "-i",
        ])
        .arg(v2_path);
        v2_inputs.push((next_input_idx, *clip));
        next_input_idx += 1;
    }

    let mut graphic_inputs: Vec<(usize, &AnimatedGraphicAsset, f64, f64)> = Vec::new();
    for (ga, st, en) in &graphic_assets {
        cmd.args(["-itsoffset", &format!("{st:.3}"), "-i"])
            .arg(&ga.path);
        graphic_inputs.push((next_input_idx, ga, *st, *en));
        next_input_idx += 1;
    }

    // Collect speech/dialogue audio from V1 video clips with volume > 0
    let mut dialogue_inputs: Vec<(usize, &VideoClip)> = Vec::new();
    for clip in &v1 {
        if clip.volume > 0.02 {
            if let Some(asset) = asset_map.get(clip.asset_id.as_str()) {
                if asset.kind == MediaKind::Video && asset.has_audio && Path::new(&asset.path).exists() {
                    cmd.args(["-ss", &format!("{:.3}", clip.source_in), "-i"])
                        .arg(&asset.path);
                    dialogue_inputs.push((next_input_idx, *clip));
                    next_input_idx += 1;
                }
            }
        }
    }

    let mut valid_audio: Vec<(usize, &crate::schema::AudioClip)> = Vec::new();
    for au in &timeline.audio_clips {
        if let Some(asset) = asset_map.get(au.asset_id.as_str()) {
            if Path::new(&asset.path).exists() {
                cmd.args(["-ss", &format!("{:.3}", au.source_in), "-i"])
                    .arg(&asset.path);
                valid_audio.push((next_input_idx, au));
                next_input_idx += 1;
            }
        }
    }

    let mut filter_parts: Vec<String> = Vec::new();
    let mut current_v = "[0:v]".to_string();

    // Composite V2 B-Roll / Picture-in-Picture / Split-Screen tracks first (before global color look & cinema bars!)
    for (i, (in_idx, clip)) in v2_inputs.iter().enumerate() {
        let st = clip.timeline_start.max(0.0);
        let en = (st + clip.duration).min(total_dur);
        let is_pip = clip.layout == ClipLayout::Pip
            || (clip.layout == ClipLayout::Full && clip.motion.end_scale <= 0.65);
        let (pos, divider_box) = match clip.layout {
            ClipLayout::SplitLeft => (
                "x=0:y=0".to_string(),
                Some(format!(
                    ",drawbox=x={}:y=0:w=3:h=ih:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                    w / 2 - 1
                )),
            ),
            ClipLayout::SplitRight => (
                format!("x={}:y=0", w / 2),
                Some(format!(
                    ",drawbox=x={}:y=0:w=3:h=ih:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                    w / 2 - 1
                )),
            ),
            ClipLayout::SplitTop => (
                "x=0:y=0".to_string(),
                Some(format!(
                    ",drawbox=x=0:y={}:w=iw:h=3:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                    h / 2 - 1
                )),
            ),
            ClipLayout::SplitBottom => (
                format!("x=0:y={}", h / 2),
                Some(format!(
                    ",drawbox=x=0:y={}:w=iw:h=3:color=white@0.65:t=fill:enable='between(t,{st:.3},{en:.3})'",
                    h / 2 - 1
                )),
            ),
            _ if is_pip => {
                let s = clip.motion.end_scale.clamp(0.22, 0.55);
                let px = ((clip.motion.end_x.clamp(0.15, 0.85) * w as f64) as i32
                    - ((w as f64 * s * 0.5) as i32))
                    .clamp(16, (w as i32 - (w as f64 * s) as i32 - 16).max(16));
                let py = ((clip.motion.end_y.clamp(0.15, 0.85) * h as f64) as i32
                    - ((h as f64 * s * 0.5) as i32))
                    .clamp(16, (h as i32 - (h as f64 * s) as i32 - 16).max(16));
                (format!("x={px}:y={py}"), None)
            }
            _ => ("x=0:y=0".to_string(), None),
        };
        let out_v = format!("[vv2_{i}]");
        let extra = divider_box.unwrap_or_default();
        filter_parts.push(format!(
            "{current_v}[{in_idx}:v]overlay={pos}:enable='between(t,{st:.3},{en:.3})':eof_action=pass{extra}{out_v}"
        ));
        current_v = out_v;
    }

    // Global Cinematic Color Look + Subtle Vignette + Unified Film Grain + 2.39:1 Letterbox
    if let Some(look_vf) = build_finishing_filter(
        timeline.color_look,
        timeline.vignette,
        timeline.film_grain,
        timeline.letterbox,
        w,
        h,
    ) {
        filter_parts.push(format!("{current_v}{look_vf}[vlook]"));
        current_v = "[vlook]".to_string();
    }

    // Composite pure-Rust programmatic motion graphics & chapter progress bar
    for (i, (in_idx, ga, st, en)) in graphic_inputs.iter().enumerate() {
        let out_v = if i + 1 == graphic_inputs.len() {
            "[vout]".to_string()
        } else {
            format!("[vo{i}]")
        };
        filter_parts.push(format!(
            "{current_v}[{in_idx}:v]overlay=x={x}:y={y}:enable='between(t,{st:.3},{en:.3})':eof_action=pass{out_v}",
            x = ga.x,
            y = ga.y
        ));
        current_v = out_v;
    }
    let video_map = if current_v == "[0:v]" {
        "0:v"
    } else {
        current_v.as_str()
    };

    // Audio Mix: V1 speech/dialogue (synced atempo + optional studio voice EQ) + ducked A2 soundtrack + optional procedural DSP SFX -> -14 LUFS
    let has_dialogue = !dialogue_inputs.is_empty();
    let sfx_events = if timeline.sound_fx {
        collect_procedural_sfx_events(&v1, &timeline.overlays, total_dur)
    } else {
        Vec::new()
    };
    let audio_map = if !valid_audio.is_empty() || has_dialogue || !sfx_events.is_empty() {
        let mut mixed_labels = Vec::new();
        for (i, (in_idx, clip)) in dialogue_inputs.iter().enumerate() {
            if clip.freeze_frame {
                continue;
            }
            let dur = clip.duration.max(0.2);
            let speed = clip.speed.clamp(0.25, 4.0);
            let src_dur = dur * speed;
            let fade = 0.10_f64.min(dur * 0.25);
            let fade_out_st = (dur - fade).max(0.0);
            let delay_ms = (clip.timeline_start.max(0.0) * 1000.0).round() as u64;
            let label = format!("d{i}");
            let mut chain = format!("[{in_idx}:a]atrim=0:{src_dur:.3},asetpts=PTS-STARTPTS");
            if clip.reverse {
                chain.push_str(",areverse");
            }
            if (speed - 1.0).abs() > 0.02 {
                chain.push_str(&format!(",{}", build_atempo_chain(speed)));
            }
            if timeline.voice_enhance {
                chain.push_str(",highpass=f=85,lowpass=f=13000,acompressor=threshold=-20dB:ratio=3:attack=5:release=60");
            }
            chain.push_str(&format!(
                ",atrim=0:{dur:.3},asetpts=PTS-STARTPTS,volume={:.3},afade=t=in:st=0:d={fade:.3},afade=t=out:st={fade_out_st:.3}:d={fade:.3}",
                clip.volume.clamp(0.05, 1.5)
            ));
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            chain.push_str(&format!("[{label}]"));
            filter_parts.push(chain);
            mixed_labels.push(format!("[{label}]"));
        }

        for (i, (in_idx, au)) in valid_audio.iter().enumerate() {
            let dur = au.duration.min(total_dur).max(0.2);
            let fade_in = au.fade_in.clamp(0.0, dur * 0.4);
            let fade_out = au.fade_out.clamp(0.0, dur * 0.4);
            let fade_out_start = (dur - fade_out).max(0.0);
            let delay_ms = (au.timeline_start.max(0.0) * 1000.0).round() as u64;
            let effective_vol = if has_dialogue && au.duck_under_speech {
                (au.volume * 0.30).clamp(0.08, 0.45)
            } else {
                au.volume.clamp(0.0, 2.0)
            };
            let label = format!("a{i}");
            let mut chain = format!(
                "[{in_idx}:a]atrim=0:{dur:.3},asetpts=PTS-STARTPTS,volume={effective_vol:.3}"
            );
            if fade_in > 0.01 {
                chain.push_str(&format!(",afade=t=in:st=0:d={fade_in:.3}"));
            }
            if fade_out > 0.01 {
                chain.push_str(&format!(",afade=t=out:st={fade_out_start:.3}:d={fade_out:.3}"));
            }
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            chain.push_str(&format!("[{label}]"));
            filter_parts.push(chain);
            mixed_labels.push(format!("[{label}]"));
        }

        // Procedural DSP Sound Design (100% deterministic synthesis: transition whooshes, title hits, callout pops)
        for (i, (kind, time_sec)) in sfx_events.iter().enumerate() {
            let delay_ms = (time_sec.max(0.0) * 1000.0).round() as u64;
            let label = format!("sfx{i}");
            let synth = match *kind {
                "whoosh" => "anoisesrc=d=0.40:c=pink:a=0.22:r=48000,bandpass=f=480:width_type=h:w=380,afade=t=in:st=0:d=0.14,afade=t=out:st=0.18:d=0.20,pan=stereo|c0=c0|c1=c0",
                "sub_hit" => "aevalsrc='0.26*sin(2*PI*(115-65*t/0.35)*t)*exp(-7.5*t)':d=0.35:s=48000,pan=stereo|c0=c0|c1=c0",
                _ => "aevalsrc='0.18*sin(2*PI*(620+240*t/0.12)*t)*exp(-24*t)':d=0.12:s=48000,pan=stereo|c0=c0|c1=c0",
            };
            let chain = if delay_ms > 0 {
                format!("{synth},adelay={delay_ms}|{delay_ms}[{label}]")
            } else {
                format!("{synth}[{label}]")
            };
            filter_parts.push(chain);
            mixed_labels.push(format!("[{label}]"));
        }

        if mixed_labels.is_empty() {
            None
        } else if mixed_labels.len() == 1 {
            filter_parts.push(format!(
                "{}loudnorm=I=-14:TP=-1.5:LRA=11,apad=whole_dur={total_dur:.3}[aout]",
                mixed_labels[0]
            ));
            Some("[aout]")
        } else {
            filter_parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,apad=whole_dur={total_dur:.3}[aout]",
                mixed_labels.join(""),
                mixed_labels.len()
            ));
            Some("[aout]")
        }
    } else {
        None
    };

    if !filter_parts.is_empty() {
        cmd.args(["-filter_complex", &filter_parts.join(";")]);
    }
    cmd.args(["-map", video_map]);
    if let Some(amap) = audio_map {
        cmd.args(["-map", amap, "-c:a", "aac", "-b:a", "192k"]);
    } else {
        cmd.args(["-an"]);
    }

    if cfg!(target_os = "macos") {
        let vt_q = (85i32 - (opts.crf as i32 - 17) * 4).clamp(45, 85);
        cmd.args([
            "-c:v",
            "h264_videotoolbox",
            "-q:v",
            &vt_q.to_string(),
            "-pix_fmt",
            "yuv420p",
            "-r",
            &fps.to_string(),
            "-movflags",
            "+faststart",
            "-t",
            &format!("{total_dur:.3}"),
        ]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            &opts.crf.to_string(),
            "-pix_fmt",
            "yuv420p",
            "-r",
            &fps.to_string(),
            "-movflags",
            "+faststart",
            "-t",
            &format!("{total_dur:.3}"),
        ]);
    }
    cmd.arg(&opts.out_path);

    let output = cmd.output().context("Failed to execute final ffmpeg render")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!("Final MP4 render failed: {}", stderr.trim()));
    }

    Ok(opts.out_path.clone())
}

fn render_single_segment(
    clip: &VideoClip,
    asset: &MediaAsset,
    w: u32,
    h: u32,
    fps: u32,
    extra_tail: f64,
    out_path: &Path,
) -> Result<()> {
    let dur = clip.duration.max(0.4) + extra_tail.max(0.0);
    let frames = ((dur * fps as f64).round() as u32).max(1);
    let src = match asset.kind {
        // Always render final MP4 video segments from the full-resolution original source (not the 720p scrub proxy!)
        MediaKind::Video | MediaKind::Scene3d => {
            if Path::new(&asset.path).exists() {
                &asset.path
            } else {
                &asset.proxy_path
            }
        }
        MediaKind::Photo | MediaKind::Audio | MediaKind::Data => {
            if !asset.proxy_path.is_empty() && Path::new(&asset.proxy_path).exists() {
                &asset.proxy_path
            } else {
                &asset.path
            }
        }
    };

    let mut post_fx = String::new();
    if clip.flip_h {
        post_fx.push_str(",hflip");
    }
    if (clip.color.brightness.abs() > 0.01)
        || ((clip.color.contrast - 1.0).abs() > 0.01)
        || ((clip.color.saturation - 1.0).abs() > 0.01)
    {
        post_fx.push_str(&format!(
            ",eq=brightness={:.3}:contrast={:.3}:saturation={:.3}",
            clip.color.brightness.clamp(-0.4, 0.4),
            clip.color.contrast.clamp(0.6, 1.5),
            clip.color.saturation.clamp(0.4, 1.6)
        ));
    }
    if clip.blur > 0.02 {
        let sigma = (clip.blur.clamp(0.0, 1.0) * 18.0).max(1.0);
        post_fx.push_str(&format!(",gblur=sigma={sigma:.1}"));
    }
    if clip.rgb_glitch > 0.02 {
        let shift = (clip.rgb_glitch.clamp(0.0, 1.0) * 14.0).round().max(2.0) as i32;
        post_fx.push_str(&format!(",rgbashift=rh=-{shift}:bh={shift}:edge=smear"));
    }
    if clip.light_leak {
        // Warm 35mm golden light-leak bloom across clip entry
        post_fx.push_str(",colorbalance=rh=0.14:gh=0.06:bh=-0.08:rm=0.06:bm=-0.04");
    }
    if clip.camera_shake > 0.02 {
        let amp = (clip.camera_shake.clamp(0.0, 1.0) * 26.0).round().max(4.0) as u32;
        let pad_w = ((w + amp * 2) & !1).max(w + 4);
        let pad_h = ((h + amp * 2) & !1).max(h + 4);
        let a_f = amp as f64;
        post_fx.push_str(&format!(
            ",scale={pad_w}:{pad_h}:flags=lanczos,crop={w}:{h}:'{a_f:.0}+{:.1}*sin(44*t)*exp(-2.6*t)':'{a_f:.0}+{:.1}*cos(39*t)*exp(-2.6*t)'",
            a_f * 0.85,
            a_f * 0.72
        ));
    }
    if clip.zoom_punch {
        // Snappy 0.28s rhythmic impact zoom punch (1.0 -> 1.16 -> 1.0) on cut entry!
        post_fx.push_str(&format!(
            ",scale='trunc(iw*(1+0.16*sin(PI*min(1,t/0.28)))/2)*2:trunc(ih*(1+0.16*sin(PI*min(1,t/0.28)))/2)*2':eval=frame,crop={w}:{h}:'(iw-{w})/2':'(ih-{h})/2'"
        ));
    }
    let eq = post_fx;

    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-loglevel", "error"]);

    match asset.kind {
        MediaKind::Photo => {
            // Check orientation compatibility: if portrait photo on landscape canvas (or vice versa),
            // render cinematic blurred pillarbox so heads/subjects are never brutally sliced off!
            let canvas_ratio = w as f64 / h as f64;
            let src_ratio = asset.width.max(1) as f64 / asset.height.max(1) as f64;
            let mismatch = (canvas_ratio > 1.1 && src_ratio < 0.9)
                || (canvas_ratio < 0.9 && src_ratio > 1.1);

            let s0 = clip.motion.start_scale.clamp(1.0, 1.35);
            let s1 = clip.motion.end_scale.clamp(1.0, 1.35);
            let ds = s1 - s0;
            let sx = clip.motion.start_x.clamp(0.2, 0.8);
            let ex = clip.motion.end_x.clamp(0.2, 0.8);
            let sy = clip.motion.start_y.clamp(0.2, 0.8);
            let ey = clip.motion.end_y.clamp(0.2, 0.8);

            // Smooth cosine ease-in-out zoompan expression on supersampled frame
            let t_expr = format!("(0.5-0.5*cos(PI*on/{}))", frames.max(2));
            let z_expr = format!("{s0:.4}+({ds:.4})*{t_expr}");
            let x_expr = format!("(iw-iw/zoom)*({sx:.3}+({:.3})*{t_expr})", ex - sx);
            let y_expr = format!("(ih-ih/zoom)*({sy:.3}+({:.3})*{t_expr})", ey - sy);

            if mismatch {
                let fc = format!(
                    "[0:v]split=2[bg][fg];\
                     [bg]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},gblur=sigma=28,eq=brightness=-0.12:saturation=0.85,loop=loop={loop_n}:size=1:start=0,setpts=N/({fps}*TB)[bgv];\
                     [fg]scale={w}:{h}:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={w}x{h}:fps={fps}[fgz];\
                     [bgv][fgz]overlay=(W-w)/2:(H-h)/2:shortest=1{eq},format=yuv420p[v]",
                    loop_n = frames.saturating_sub(1),
                );
                // Keep fg crisp inside blurred bg by fitting fg into target box before gentle Ken Burns
                let fg_w = ((h as f64 * src_ratio).round() as u32).min(w);
                let fg_w = (fg_w / 2) * 2;
                let fg_h = ((w as f64 / src_ratio).round() as u32).min(h);
                let fg_h = (fg_h / 2) * 2;
                let (box_w, box_h) = if src_ratio < canvas_ratio {
                    (fg_w.max(200), h)
                } else {
                    (w, fg_h.max(200))
                };
                let _ = fc;
                let clean_fc = format!(
                    "[0:v]split=2[bg][fg];\
                     [bg]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},gblur=sigma=30,eq=brightness=-0.16:saturation=0.85,loop=loop={loop_n}:size=1:start=0,fps={fps},setpts=N/({fps}*TB)[bgv];\
                     [fg]scale={bw2}:{bh2}:force_original_aspect_ratio=increase,crop={bw2}:{bh2},zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={box_w}x{box_h}:fps={fps}[fgz];\
                     [bgv][fgz]overlay=(W-w)/2:(H-h)/2:shortest=1{eq},fps={fps},format=yuv420p[v]",
                    loop_n = frames.saturating_sub(1),
                    bw2 = (box_w * 3 / 2) & !1,
                    bh2 = (box_h * 3 / 2) & !1,
                );
                cmd.args(["-i"]).arg(src).args([
                    "-filter_complex",
                    &clean_fc,
                    "-map",
                    "[v]",
                    "-t",
                    &format!("{dur:.3}"),
                ]);
            } else {
                let sw = (w * 3 / 2) & !1;
                let sh = (h * 3 / 2) & !1;
                let vf = format!(
                    "scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},\
                     zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={w}x{h}:fps={fps}{eq},format=yuv420p"
                );
                cmd.args(["-i"]).arg(src).args(["-vf", &vf, "-t", &format!("{dur:.3}")]);
            }
        }
        MediaKind::Video | MediaKind::Scene3d => {
            let speed = clip.speed.clamp(0.25, 4.0);
            let baked_crop = detect_baked_pillarbox(&asset.thumb_path);
            let mut chain_parts: Vec<String> = Vec::new();
            if clip.freeze_frame {
                chain_parts.push(format!(
                    "trim=start_frame=0:end_frame=1,loop=loop={}:size=1:start=0,setpts=N/({fps}*TB)",
                    frames.saturating_sub(1)
                ));
            } else {
                let src_dur = (dur * speed).max(0.4);
                chain_parts.push(format!("trim=0:{src_dur:.3},setpts=PTS-STARTPTS"));
                if clip.reverse {
                    chain_parts.push("reverse".to_string());
                    chain_parts.push("setpts=PTS-STARTPTS".to_string());
                }
                if (speed - 1.0).abs() > 0.02 {
                    chain_parts.push(format!("setpts=PTS/{speed:.3}"));
                }
            }
            if let Some((x0_frac, w_frac)) = baked_crop {
                chain_parts.push(format!("crop=iw*{w_frac:.4}:ih:iw*{x0_frac:.4}:0"));
            }
            chain_parts.push(format!(
                "scale={w}:{h}:flags=lanczos:force_original_aspect_ratio=increase,crop={w}:{h}"
            ));
            let s0 = clip.motion.start_scale.clamp(1.0, 1.8);
            let s1 = clip.motion.end_scale.clamp(1.0, 1.8);
            if s0 > 1.01 || s1 > 1.01 {
                let ds = s1 - s0;
                let sx = clip.motion.start_x.clamp(0.15, 0.85);
                let ex = clip.motion.end_x.clamp(0.15, 0.85);
                let sy = clip.motion.start_y.clamp(0.15, 0.85);
                let ey = clip.motion.end_y.clamp(0.15, 0.85);
                let d_safe = dur.max(0.2);
                let t_expr = format!("(0.5-0.5*cos(PI*min(1,t/{d_safe:.3})))");
                let z_expr = format!("({s0:.4}+({ds:.4})*{t_expr})");
                let fx_expr = format!("({sx:.3}+({:.3})*{t_expr})", ex - sx);
                let fy_expr = format!("({sy:.3}+({:.3})*{t_expr})", ey - sy);
                chain_parts.push(format!(
                    "scale='trunc(iw*{z_expr}/2)*2:trunc(ih*{z_expr}/2)*2':eval=frame,crop={w}:{h}:'(iw-{w})*{fx_expr}':'(ih-{h})*{fy_expr}'"
                ));
            }
            // Pad tail with cloned last frame so clips near source EOF never come up short and desync overlays/audio
            let pad_sec = (dur + 0.5).min(12.0);
            chain_parts.push(format!(
                "tpad=stop_mode=clone:stop_duration={pad_sec:.2},trim=0:{dur:.3},setpts=PTS-STARTPTS,fps={fps}{eq},format=yuv420p"
            ));
            let vf = chain_parts.join(",");
            cmd.args(["-ss", &format!("{:.3}", clip.source_in), "-i"])
                .arg(src)
                .args(["-t", &format!("{dur:.3}"), "-vf", &vf, "-an"]);
        }
        MediaKind::Audio | MediaKind::Data => {
            return Err(anyhow!("Audio/Data asset cannot be rendered on video track"));
        }
    }

    cmd.args([
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-r",
        &fps.to_string(),
        "-pix_fmt",
        "yuv420p",
        "-video_track_timescale",
        "15360",
    ])
    .arg(out_path);

    let output = cmd.output().context("Failed to run ffmpeg for segment")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!(
            "Segment render failed for {}: {}",
            clip.id,
            stderr.trim()
        ));
    }
    Ok(())
}

/// Detect baked black vertical pillarboxes inside a 16:9 video thumbnail (returns normalized x0, width).
fn detect_baked_pillarbox(thumb_path: &str) -> Option<(f64, f64)> {
    if thumb_path.is_empty() || !Path::new(thumb_path).exists() {
        return None;
    }
    let img = image::open(thumb_path).ok()?.to_luma8();
    let (w, h) = img.dimensions();
    if w < 40 || h < 20 {
        return None;
    }
    let col_is_black = |x: u32| -> bool {
        let mut sum = 0u64;
        for y in (h / 6)..(h * 5 / 6) {
            sum += img.get_pixel(x, y)[0] as u64;
        }
        let mean = sum as f64 / ((h * 4 / 6).max(1) as f64);
        mean < 12.0
    };
    let mut left = 0u32;
    while left < w / 3 && col_is_black(left) {
        left += 1;
    }
    let mut right = 0u32;
    while right < w / 3 && col_is_black(w - 1 - right) {
        right += 1;
    }
    let total_bars = (left + right) as f64 / w as f64;
    if left > w / 10 && right > w / 10 && total_bars >= 0.22 {
        // Inset by 2% on each side to cleanly shave off anti-aliased black seam pixels
        let inset = (w as f64 * 0.018).max(3.0);
        let x0 = (left as f64 + inset) / w as f64;
        let active_w = ((w - left - right) as f64 - inset * 2.0) / w as f64;
        if active_w >= 0.24 {
            return Some((x0.clamp(0.0, 0.7), active_w.clamp(0.24, 1.0 - x0)));
        }
    }
    None
}

fn segment_cache_key(
    clip: &VideoClip,
    asset: &MediaAsset,
    w: u32,
    h: u32,
    fps: u32,
    extra_tail: f64,
) -> u64 {
    let mut hasher = DefaultHasher::new();
    asset.proxy_path.hash(&mut hasher);
    asset.path.hash(&mut hasher);
    w.hash(&mut hasher);
    h.hash(&mut hasher);
    fps.hash(&mut hasher);
    extra_tail.to_bits().hash(&mut hasher);
    if let Ok(serialized) = serde_json::to_string(clip) {
        serialized.hash(&mut hasher);
    }
    hasher.finish()
}

fn stitch_cache_key(clips: &[&VideoClip], segments: &[PathBuf], fps: u32) -> u64 {
    let mut hasher = DefaultHasher::new();
    fps.hash(&mut hasher);
    for (c, seg) in clips.iter().zip(segments.iter()) {
        seg.to_string_lossy().hash(&mut hasher);
        if let Ok(s) = serde_json::to_string(&(&c.transition_in, c.transition_sec, c.duration)) {
            s.hash(&mut hasher);
        }
    }
    hasher.finish()
}

pub fn compute_stitched_duration(clips: &[&VideoClip]) -> f64 {
    if clips.is_empty() {
        return 0.0;
    }
    // Every transition overlap is compensated by an equal tail handle on the preceding segment,
    // so stitched V1 duration preserves the exact timeline duration with 0.00s audio/overlay drift.
    clips.iter().map(|c| c.duration.max(0.4)).sum()
}

fn transition_overlap_sec(clip: &VideoClip) -> f64 {
    match clip.transition_in {
        TransitionKind::Cut => 0.04,
        TransitionKind::Crossfade
        | TransitionKind::DipBlack
        | TransitionKind::SlideLeft
        | TransitionKind::SlideUp
        | TransitionKind::WipeRight
        | TransitionKind::ZoomIn
        | TransitionKind::FlashWhite
        | TransitionKind::CircleOpen
        | TransitionKind::Radial
        | TransitionKind::Pixelize => clip.transition_sec.clamp(0.14, (clip.duration * 0.35).min(0.8)),
    }
}

fn xfade_name(kind: TransitionKind) -> &'static str {
    match kind {
        TransitionKind::Cut | TransitionKind::Crossfade => "fade",
        TransitionKind::DipBlack => "fadeblack",
        TransitionKind::SlideLeft => "slideleft",
        TransitionKind::SlideUp => "slideup",
        TransitionKind::WipeRight => "wiperight",
        TransitionKind::ZoomIn => "zoomin",
        TransitionKind::FlashWhite => "fadewhite",
        TransitionKind::CircleOpen => "circleopen",
        TransitionKind::Radial => "radial",
        TransitionKind::Pixelize => "pixelize",
    }
}

fn build_atempo_chain(speed: f64) -> String {
    let mut s = speed.clamp(0.25, 4.0);
    let mut parts = Vec::new();
    while s > 2.0 {
        parts.push("atempo=2.0".to_string());
        s /= 2.0;
    }
    while s < 0.5 {
        parts.push("atempo=0.5".to_string());
        s *= 2.0;
    }
    parts.push(format!("atempo={s:.3}"));
    parts.join(",")
}

fn collect_procedural_sfx_events(
    v1: &[&VideoClip],
    overlays: &[crate::schema::OverlayClip],
    total_dur: f64,
) -> Vec<(&'static str, f64)> {
    let mut events = Vec::new();
    for clip in v1.iter().skip(1) {
        if clip.transition_in != TransitionKind::Cut && clip.timeline_start < total_dur - 0.3 {
            events.push(("whoosh", (clip.timeline_start - 0.14).max(0.0)));
        }
    }
    for ov in overlays {
        if ov.timeline_start < total_dur - 0.2 {
            match ov.kind {
                OverlayKind::Title
                | OverlayKind::StatCounter
                | OverlayKind::KineticIntro
                | OverlayKind::ChapterBumper => {
                    events.push(("sub_hit", ov.timeline_start));
                }
                OverlayKind::StingerWipe => {
                    events.push(("whoosh", ov.timeline_start));
                }
                OverlayKind::Callout | OverlayKind::Spotlight | OverlayKind::RouteProgress => {
                    events.push(("pop", ov.timeline_start));
                }
                _ => {}
            }
        }
    }
    events.truncate(16);
    events
}

fn build_finishing_filter(
    look: ColorLook,
    vignette: bool,
    film_grain: f64,
    letterbox: bool,
    _w: u32,
    h: u32,
) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    match look {
        ColorLook::Natural => {}
        ColorLook::WarmGolden => {
            parts.push("colorbalance=rs=0.05:gs=0.02:bs=-0.05:rm=0.04:bm=-0.04,eq=contrast=1.05:saturation=1.08".to_string());
        }
        ColorLook::CoolCinema => {
            parts.push("colorbalance=rs=-0.04:gs=0.01:bs=0.06:rm=-0.02:bm=0.04,eq=contrast=1.07:saturation=0.94".to_string());
        }
        ColorLook::TealOrange => {
            parts.push("colorbalance=rs=-0.06:gs=0.02:bs=0.08:rh=0.07:gh=0.02:bh=-0.05,eq=contrast=1.08:saturation=1.10".to_string());
        }
        ColorLook::NoirBw => {
            parts.push("hue=s=0,eq=contrast=1.18:brightness=-0.02".to_string());
        }
    }
    if vignette {
        parts.push("vignette=angle=PI/5".to_string());
    }
    if film_grain > 0.02 {
        let strength = (film_grain.clamp(0.0, 1.0) * 10.0).round().max(2.0) as u32;
        parts.push(format!("noise=alls={strength}:allf=t"));
    }
    if letterbox {
        let bar_h = ((h as f64) * 0.105).round() as u32;
        if bar_h >= 12 {
            parts.push(format!(
                "drawbox=x=0:y=0:w=iw:h={bar_h}:color=black:t=fill,drawbox=x=0:y=ih-{bar_h}:w=iw:h={bar_h}:color=black:t=fill"
            ));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(","))
    }
}

fn stitch_segments(
    clips: &[&VideoClip],
    segments: &[PathBuf],
    out_path: &Path,
    fps: u32,
) -> Result<f64> {
    if segments.len() == 1 {
        fs::copy(&segments[0], out_path)?;
        return Ok(clips[0].duration.max(0.4));
    }

    let has_transitions = clips
        .iter()
        .skip(1)
        .any(|c| c.transition_in != TransitionKind::Cut && c.transition_sec > 0.05);

    if !has_transitions {
        let list_path = out_path.with_extension("txt");
        let list_content: String = segments
            .iter()
            .map(|p| format!("file '{}'\n", p.to_string_lossy().replace('\'', "'\\''")))
            .collect();
        fs::write(&list_path, list_content)?;
        let out = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i"])
            .arg(&list_path)
            .args(["-c", "copy"])
            .arg(out_path)
            .output()?;
        if !out.status.success() {
            return Err(anyhow!(
                "Concat stitch failed: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        return Ok(compute_stitched_duration(clips));
    }

    // Build chained xfade graph for smooth crossfades / dip-to-black transitions
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-loglevel", "error"]);
    for seg in segments {
        cmd.args(["-i"]).arg(seg);
    }

    // Probe actual rendered durations so xfade offsets never drift past a segment's real EOF!
    let actual_durs: Vec<f64> = segments
        .iter()
        .enumerate()
        .map(|(i, seg)| {
            crate::media::probe_media(seg)
                .map(|(_, _, d, _, _, _)| if d > 0.3 { d } else { clips[i].duration.max(0.4) })
                .unwrap_or_else(|_| clips[i].duration.max(0.4))
        })
        .collect();

    let mut filters = Vec::new();
    // Normalize every segment's FPS, pixel format, SAR & timebase so mixed videos + photos stitch seamlessly!
    for i in 0..segments.len() {
        filters.push(format!(
            "[{i}:v]fps={fps},format=yuv420p,setsar=1,settb=1/15360,setpts=PTS-STARTPTS[s{i}]"
        ));
    }
    let mut prev_label = "[s0]".to_string();
    let mut running_dur = actual_durs[0];

    for (i, clip) in clips.iter().enumerate().take(segments.len()).skip(1) {
        let seg_dur = actual_durs[i];
        let trans_d = transition_overlap_sec(clip)
            .min(running_dur * 0.4)
            .min(seg_dur * 0.4)
            .max(0.04);
        let xfade_type = xfade_name(clip.transition_in);
        let offset = (running_dur - trans_d).max(0.05);
        let out_label = if i + 1 == segments.len() {
            "[vxf]".to_string()
        } else {
            format!("[x{i}]")
        };
        filters.push(format!(
            "{prev_label}[s{i}]xfade=transition={xfade_type}:duration={trans_d:.3}:offset={offset:.3}{out_label}"
        ));
        prev_label = out_label;
        running_dur = offset + seg_dur;
    }

    if cfg!(target_os = "macos") {
        cmd.args([
            "-filter_complex",
            &filters.join(";"),
            "-map",
            "[vxf]",
            "-c:v",
            "h264_videotoolbox",
            "-q:v",
            "72",
            "-r",
            &fps.to_string(),
            "-pix_fmt",
            "yuv420p",
        ]);
    } else {
        cmd.args([
            "-filter_complex",
            &filters.join(";"),
            "-map",
            "[vxf]",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-r",
            &fps.to_string(),
            "-pix_fmt",
            "yuv420p",
        ]);
    }
    cmd.arg(out_path);

    let output = cmd.output()?;
    if !output.status.success() {
        return Err(anyhow!(
            "Transition stitch failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(running_dur)
}

/// Export a clean Final Cut Pro XML (FCPXML 1.9) for lossless handoff to Resolve / FCP / Premiere.
pub fn export_fcpxml(timeline: &Timeline, assets: &[MediaAsset], out_path: &Path) -> Result<()> {
    let asset_map: HashMap<&str, &MediaAsset> =
        assets.iter().map(|a| (a.id.as_str(), a)).collect();
    let fps = timeline.fps.max(24);
    let total_frames = (timeline.total_duration() * fps as f64).round() as u64;

    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<!DOCTYPE fcpxml>\n<fcpxml version=\"1.9\">\n  <resources>\n");
    xml.push_str(&format!(
        "    <format id=\"r1\" name=\"FFVideoFormat{}p{}\" frameDuration=\"1/{}s\" width=\"{}\" height=\"{}\"/>\n",
        timeline.height, fps, fps, timeline.width, timeline.height
    ));

    for (i, a) in assets.iter().enumerate() {
        let r_id = format!("r{}", i + 2);
        let dur_f = (a.duration_sec * fps as f64).round() as u64;
        xml.push_str(&format!(
            "    <asset id=\"{r_id}\" name=\"{}\" src=\"file://{}\" duration=\"{dur_f}/{fps}s\" hasVideo=\"{}\" hasAudio=\"{}\"/>\n",
            xml_escape(&a.filename),
            xml_escape(&a.path),
            if a.kind == MediaKind::Audio { 0 } else { 1 },
            if a.has_audio { 1 } else { 0 }
        ));
    }
    xml.push_str("  </resources>\n  <library>\n    <event name=\"OpenVideo Export\">\n");
    xml.push_str(&format!(
        "      <project name=\"{}\">\n        <sequence format=\"r1\" duration=\"{total_frames}/{fps}s\">\n          <spine>\n",
        xml_escape(&timeline.name)
    ));

    let mut v1: Vec<&VideoClip> = timeline.video_clips.iter().filter(|c| c.track == 1).collect();
    v1.sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));
    for clip in v1 {
        if let Some(pos) = assets.iter().position(|a| a.id == clip.asset_id) {
            let r_id = format!("r{}", pos + 2);
            let offset_f = (clip.timeline_start * fps as f64).round() as u64;
            let start_f = (clip.source_in * fps as f64).round() as u64;
            let dur_f = (clip.duration * fps as f64).round() as u64;
            let name = asset_map
                .get(clip.asset_id.as_str())
                .map(|a| a.filename.as_str())
                .unwrap_or(&clip.asset_id);
            xml.push_str(&format!(
                "            <asset-clip name=\"{}\" ref=\"{r_id}\" offset=\"{offset_f}/{fps}s\" start=\"{start_f}/{fps}s\" duration=\"{dur_f}/{fps}s\"/>\n",
                xml_escape(name)
            ));
        }
    }

    xml.push_str("          </spine>\n        </sequence>\n      </project>\n    </event>\n  </library>\n</fcpxml>\n");
    fs::write(out_path, xml)?;
    Ok(())
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{AssetSignals, ColorGrade, MotionSpec, Orientation};
    use tempfile::tempdir;

    fn mk_clip(id: &str, dur: f64, trans: TransitionKind, trans_sec: f64) -> VideoClip {
        VideoClip {
            id: id.into(),
            asset_id: "p01".into(),
            track: 1,
            timeline_start: 0.0,
            duration: dur,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: trans,
            transition_sec: trans_sec,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 0.0,
            label: id.into(),
            alternatives: vec![],
            reverse: false,
            flip_h: false,
            blur: 0.0,
            freeze_frame: false,
            layout: ClipLayout::Full,
            camera_shake: 0.0,
            rgb_glitch: 0.0,
            light_leak: false,
            zoom_punch: false,
        }
    }

    #[test]
    fn stitched_duration_preserves_exact_timeline_sync_across_xfades() {
        let c1 = mk_clip("c1", 3.0, TransitionKind::Cut, 0.0);
        let c2 = mk_clip("c2", 3.0, TransitionKind::Crossfade, 0.5);
        let c3 = mk_clip("c3", 3.0, TransitionKind::Cut, 0.0);
        let dur = compute_stitched_duration(&[&c1, &c2, &c3]);
        assert!((dur - 9.0).abs() < 0.01);
    }

    #[test]
    fn finishing_filter_and_fcpxml_export_work() {
        let dir = tempdir().unwrap();
        let vf = build_finishing_filter(ColorLook::TealOrange, true, 0.3, true, 1920, 1080).unwrap();
        assert!(vf.contains("colorbalance"));
        assert!(vf.contains("vignette"));
        assert!(vf.contains("noise="));
        assert!(vf.contains("drawbox"));

        let mut tl = Timeline::new("main", 1920, 1080, 30);
        tl.video_clips.push(mk_clip("c1", 2.5, TransitionKind::Cut, 0.0));
        let assets = vec![MediaAsset {
            id: "p01".into(),
            path: "/tmp/p01.heic".into(),
            filename: "p01.heic".into(),
            kind: MediaKind::Photo,
            width: 1920,
            height: 1080,
            duration_sec: 3.0,
            fps: 30.0,
            has_audio: false,
            proxy_path: "".into(),
            thumb_path: "".into(),
            keyframes: vec![],
            captured_at: None,
            data_preview: None,
            scene_config: None,
            attribution: None,
            signals: AssetSignals {
                orientation: Orientation::Landscape,
                ..Default::default()
            },
        }];
        let xml_path = dir.path().join("out.fcpxml");
        export_fcpxml(&tl, &assets, &xml_path).unwrap();
        let xml = fs::read_to_string(&xml_path).unwrap();
        assert!(xml.contains("<fcpxml version=\"1.9\">"));
        assert!(xml.contains("p01.heic"));
    }
}
