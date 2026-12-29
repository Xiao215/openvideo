use crate::schema::{OverlayAnimation, OverlayClip, OverlayKind};
use anyhow::{anyhow, Context, Result};
use rayon::prelude::*;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Rendered transparent RGBA animated motion-graphic clip with exact placement coordinates.
#[derive(Debug, Clone)]
pub struct AnimatedGraphicAsset {
    pub path: PathBuf,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Pure-Rust programmatic motion graphics renderer (100% deterministic vector/glyph code,
/// zero AI-generated pixels). Renders a tight bounding-box transparent RGBA `.mov` clip
/// in parallel across CPU cores via Rayon (<300ms for a 3-second 30fps animated title!).
pub fn render_animated_overlay_mov(
    ov: &OverlayClip,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
    out_path: &Path,
) -> Result<AnimatedGraphicAsset> {
    let needs_unicode = !ov.text.is_ascii()
        || ov.subtext.as_deref().map(|s| !s.is_ascii()).unwrap_or(false);
    let font_path = find_system_font_for(needs_unicode)
        .ok_or_else(|| anyhow!("No TrueType font found"))?;
    let font_bytes = fs::read(&font_path)?;
    let font = fontdue::Font::from_bytes(font_bytes, fontdue::FontSettings::default())
        .map_err(|e| anyhow!("Failed to parse font: {e}"))?;

    let scale = ((canvas_w.min(canvas_h) as f32) / 720.0).max(0.6);
    let dur = ov.duration.max(0.4);
    let total_frames = ((dur * fps as f64).round() as usize).max(2);

    // Full-frame kinetic motion graphics & bridging stingers span the full canvas
    let is_full_frame = matches!(
        ov.kind,
        OverlayKind::Spotlight
            | OverlayKind::KineticIntro
            | OverlayKind::StingerWipe
            | OverlayKind::ChapterBumper
            | OverlayKind::Viewfinder
            | OverlayKind::CustomCanvas
    );

    let mut px = match ov.kind {
        OverlayKind::Title | OverlayKind::StatCounter => {
            (ov.font_size.max(50) as f32 * scale).clamp(32.0, 108.0)
        }
        OverlayKind::KineticIntro | OverlayKind::ChapterBumper => {
            (ov.font_size.max(64) as f32 * scale).clamp(42.0, 128.0)
        }
        OverlayKind::RouteProgress => (ov.font_size.clamp(22, 34) as f32 * scale).clamp(18.0, 44.0),
        OverlayKind::LowerThird => (ov.font_size.clamp(28, 44) as f32 * scale).clamp(24.0, 72.0),
        _ => (ov.font_size.clamp(26, 48) as f32 * scale).clamp(22.0, 72.0),
    };

    let max_text_w = (canvas_w as f32 * 0.82).max(180.0);
    let measured_w = measure_tracked_width(&font, &ov.text, px, tracking_for(ov.kind, scale));
    if measured_w > max_text_w && measured_w > 1.0 {
        px = (px * (max_text_w / measured_w)).max(20.0);
    }

    let sub_text = ov.subtext.as_deref().unwrap_or("").trim();
    let has_sub = !sub_text.is_empty();
    let sub_px = (px * 0.44).max(16.0);
    let accent_rgba = parse_hex_rgba(ov.accent_color.as_deref().unwrap_or("#6c8cff"), 245);

    // Compute tight bounding box for non-full-frame graphics (10x faster than full 1080p!)
    let (bx, by, bw, bh) = if is_full_frame {
        (0i32, 0i32, even_dim(canvas_w), even_dim(canvas_h))
    } else if ov.kind == OverlayKind::RouteProgress {
        let box_w = even_dim(
            ((canvas_w as f32 * 0.82).round() as u32).clamp(420.min(canvas_w), canvas_w),
        );
        let box_h = even_dim((116.0 * scale).round() as u32);
        let x0 = ((canvas_w as i32 - box_w as i32) / 2).max(0);
        let cy = (ov.y.clamp(0.14, 0.86) * canvas_h as f64) as i32;
        let y0 = (cy - box_h as i32 / 2).clamp(0, (canvas_h as i32 - box_h as i32).max(0));
        (x0, y0, box_w, box_h)
    } else {
        let track = tracking_for(ov.kind, scale);
        let title_sample = if ov.animation == OverlayAnimation::Typewriter {
            format!("{}|", ov.text)
        } else {
            ov.text.clone()
        };
        let title_w = measure_tracked_width(&font, &title_sample, px, track).ceil() as i32;
        let sub_w = if has_sub {
            measure_tracked_width(&font, sub_text, sub_px, track * 1.4).ceil() as i32
        } else {
            0
        };
        let content_w = title_w.max(sub_w);
        let pad_x = (76.0 * scale) as i32;
        let callout_extra = if ov.kind == OverlayKind::Callout {
            (54.0 * scale) as i32
        } else {
            0
        };
        let box_w = even_dim(((content_w + pad_x * 2 + callout_extra).min(canvas_w as i32)).max(180) as u32);
        let extra_v = match ov.kind {
            OverlayKind::LowerThird | OverlayKind::Callout | OverlayKind::Subtitle => 42.0 * scale,
            _ => 72.0 * scale,
        };
        let box_h = even_dim(
            (((px * 1.35) + if has_sub { sub_px * 1.75 } else { 0.0 } + extra_v)
                .min(canvas_h as f32 * 0.45)
                .max(84.0)) as u32,
        );
        let cx = (ov.x.clamp(0.12, 0.88) * canvas_w as f64) as i32;
        let cy = (ov.y.clamp(0.12, 0.88) * canvas_h as f64) as i32;
        let x0 = (cx - box_w as i32 / 2).clamp(0, (canvas_w as i32 - box_w as i32).max(0));
        let y0 = (cy - box_h as i32 / 2).clamp(0, (canvas_h as i32 - box_h as i32).max(0));
        (x0, y0, box_w, box_h)
    };

    // Parse optional stat counter numeric target (e.g. "28 CLIPS" -> prefix "", target 28, suffix " CLIPS")
    let stat_parts = if ov.kind == OverlayKind::StatCounter {
        extract_stat_number(&ov.text)
    } else {
        None
    };

    // Stream frames to FFmpeg in bounded parallel batches to prevent multi-GB RAM spikes.
    stream_rgba_frames_to_mov(total_frames, bw, bh, fps, out_path, |f_idx| {
        let t = f_idx as f64 / fps as f64;
        let remain = (dur - t).max(0.0);
        let out_alpha = ease_out_cubic((remain / 0.30).clamp(0.0, 1.0));
        let mut img = image::RgbaImage::from_pixel(bw, bh, image::Rgba([0, 0, 0, 0]));

        if is_full_frame {
            match ov.kind {
                OverlayKind::Spotlight => draw_spotlight_frame(
                    &mut img,
                    &font,
                    ov,
                    px,
                    scale,
                    t,
                    out_alpha,
                    accent_rgba,
                ),
                OverlayKind::KineticIntro => draw_kinetic_intro_frame(
                    &mut img,
                    &font,
                    &ov.text,
                    sub_text,
                    px,
                    sub_px,
                    scale,
                    t,
                    dur,
                    out_alpha,
                    accent_rgba,
                ),
                OverlayKind::StingerWipe => draw_stinger_wipe_frame(
                    &mut img,
                    &font,
                    &ov.text,
                    px,
                    scale,
                    t,
                    dur,
                    accent_rgba,
                ),
                OverlayKind::ChapterBumper => draw_chapter_bumper_frame(
                    &mut img,
                    &font,
                    &ov.text,
                    sub_text,
                    px,
                    sub_px,
                    scale,
                    t,
                    dur,
                    out_alpha,
                    accent_rgba,
                ),
                OverlayKind::Viewfinder => draw_viewfinder_hud_frame(
                    &mut img,
                    &font,
                    &ov.text,
                    scale,
                    t + ov.timeline_start,
                    out_alpha,
                    accent_rgba,
                ),
                _ => {}
            }
        } else if ov.kind == OverlayKind::RouteProgress {
            draw_route_progress_frame(
                &mut img,
                &font,
                &ov.text,
                px,
                scale,
                t,
                dur,
                out_alpha,
                accent_rgba,
            );
        } else {
            let frame_text: String = if let Some((pre, target, decimals, suf)) = &stat_parts {
                let prog = ease_out_cubic((t / 0.95).clamp(0.0, 1.0));
                let val = target * prog;
                let num_str = if *decimals > 0 {
                    format!("{val:.prec$}", prec = *decimals)
                } else {
                    format!("{}", val.round() as i64)
                };
                format!("{pre}{num_str}{suf}")
            } else if ov.animation == OverlayAnimation::Typewriter {
                let chars: Vec<char> = ov.text.chars().collect();
                if chars.is_empty() {
                    String::new()
                } else {
                    let reveal_d = (dur * 0.42).clamp(0.45, 1.15);
                    let p = (t / reveal_d).clamp(0.0, 1.0);
                    let n = ((chars.len() as f64 * p).ceil() as usize).clamp(1, chars.len());
                    let shown: String = chars[..n].iter().collect();
                    let blink = ((t * 3.2) as u32).is_multiple_of(2);
                    if p < 1.0 || blink {
                        format!("{shown}|")
                    } else {
                        shown
                    }
                }
            } else {
                ov.text.clone()
            };

            match ov.kind {
                OverlayKind::Title | OverlayKind::StatCounter => {
                    draw_cinematic_title_frame(
                        &mut img,
                        &font,
                        &frame_text,
                        sub_text,
                        px,
                        sub_px,
                        scale,
                        t,
                        out_alpha,
                        ov.animation,
                        accent_rgba,
                    );
                }
                OverlayKind::LowerThird => {
                    draw_kinetic_lower_third_frame(
                        &mut img,
                        &font,
                        &frame_text,
                        sub_text,
                        px,
                        sub_px,
                        scale,
                        t,
                        out_alpha,
                        ov.kind,
                        accent_rgba,
                    );
                }
                OverlayKind::Callout => {
                    draw_vector_callout_frame(
                        &mut img,
                        &font,
                        &frame_text,
                        sub_text,
                        px,
                        sub_px,
                        scale,
                        t,
                        out_alpha,
                        accent_rgba,
                    );
                }
                OverlayKind::Subtitle => {
                    draw_creator_subtitle_frame(
                        &mut img,
                        &font,
                        &frame_text,
                        px,
                        scale,
                        t,
                        out_alpha,
                        accent_rgba,
                    );
                }
                OverlayKind::Spotlight
                | OverlayKind::KineticIntro
                | OverlayKind::StingerWipe
                | OverlayKind::ChapterBumper
                | OverlayKind::RouteProgress
                | OverlayKind::Viewfinder
                | OverlayKind::CustomCanvas
                | OverlayKind::PrivacyBlur => {}
            }
        }

        img.into_raw()
    })?;

    Ok(AnimatedGraphicAsset {
        path: out_path.to_path_buf(),
        x: bx,
        y: by,
        width: bw,
        height: bh,
    })
}

/// Render a sleek animated minimalist Chapter Progress Bar along the bottom edge of the video.
pub fn render_chapter_progress_mov(
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
    total_dur: f64,
    chapter_cuts: &[f64],
    letterbox: bool,
    out_path: &Path,
) -> Result<AnimatedGraphicAsset> {
    let bw = even_dim(canvas_w);
    let bh = 24u32;
    let bar_y = if letterbox {
        ((canvas_h as f64) * 0.895).round() as i32 - bh as i32 - 4
    } else {
        canvas_h as i32 - bh as i32 - 12
    }
    .max(0);

    // Render at 15fps (ultra-fast, silky smooth for a thin progress bar!)
    let bar_fps = fps.min(15);
    let total_frames = ((total_dur * bar_fps as f64).round() as usize).max(2);
    let margin_x = (bw as f64 * 0.05) as i32;
    let track_w = (bw as i32 - margin_x * 2).max(100);
    let track_y0 = 10i32;
    let track_y1 = 14i32;

    let cut_xs: Vec<i32> = chapter_cuts
        .iter()
        .filter(|&&ct| ct > 0.4 && ct < total_dur - 0.4)
        .map(|&ct| margin_x + ((ct / total_dur.max(0.1)) * track_w as f64).round() as i32)
        .collect();

    stream_rgba_frames_to_mov(total_frames, bw, bh, bar_fps, out_path, |f_idx| {
        let progress = (f_idx as f64 / (total_frames - 1).max(1) as f64).clamp(0.0, 1.0);
        let fill_x = margin_x + (progress * track_w as f64).round() as i32;
        let mut img = image::RgbaImage::from_pixel(bw, bh, image::Rgba([0, 0, 0, 0]));

        // Base translucent track + glowing progress fill
        for y in track_y0..=track_y1 {
            for x in margin_x..(margin_x + track_w) {
                let col = if x <= fill_x {
                    image::Rgba([116, 152, 255, 225])
                } else {
                    image::Rgba([255, 255, 255, 58])
                };
                img.put_pixel(x as u32, y as u32, col);
            }
        }

        // Chapter divider ticks
        for &cx in &cut_xs {
            for y in (track_y0 - 2)..=(track_y1 + 2) {
                for dx in -1..=1 {
                    let px_x = (cx + dx).clamp(0, bw as i32 - 1) as u32;
                    img.put_pixel(px_x, y as u32, image::Rgba([10, 12, 18, 210]));
                }
            }
        }

        // Glowing circular playhead dot
        let dot_r = 5i32;
        let dot_cy = (track_y0 + track_y1) / 2;
        for dy in -dot_r..=dot_r {
            for dx in -dot_r..=dot_r {
                if dx * dx + dy * dy <= dot_r * dot_r {
                    let px_x = (fill_x + dx).clamp(0, bw as i32 - 1) as u32;
                    let px_y = (dot_cy + dy).clamp(0, bh as i32 - 1) as u32;
                    img.put_pixel(px_x, px_y, image::Rgba([255, 255, 255, 245]));
                }
            }
        }

        img.into_raw()
    })?;

    Ok(AnimatedGraphicAsset {
        path: out_path.to_path_buf(),
        x: 0,
        y: bar_y,
        width: bw,
        height: bh,
    })
}

/// Cinematic Split-Reveal Title: expanding center hairline rule + clip-masked upward headline reveal
/// + staggered tracked subtitle + soft radial scrim (zero harsh boxes!).
#[allow(clippy::too_many_arguments)]
fn draw_cinematic_title_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    subtext: &str,
    px: f32,
    sub_px: f32,
    scale: f32,
    t: f64,
    out_alpha: f64,
    anim: OverlayAnimation,
    accent: [u8; 4],
) {
    let bw = img.width() as i32;
    let bh = img.height() as i32;
    let has_sub = !subtext.is_empty();

    let in_p = ease_out_cubic((t / 0.48).clamp(0.0, 1.0));
    let rule_p = ease_out_cubic((t / 0.40).clamp(0.0, 1.0));
    let sub_p = ease_out_cubic(((t - 0.16) / 0.42).clamp(0.0, 1.0));
    let master_a = (in_p * out_alpha).clamp(0.0, 1.0);

    let track = tracking_for(OverlayKind::Title, scale);
    let title_w = measure_tracked_width(font, text, px, track).ceil() as i32;
    let sub_track = track * 1.6;
    let sub_w = if has_sub {
        measure_tracked_width(font, subtext, sub_px, sub_track).ceil() as i32
    } else {
        0
    };
    let rule_y = if has_sub {
        (bh as f32 * 0.60) as i32
    } else {
        (bh as f32 * 0.72) as i32
    };
    let rule_h = (2.5 * scale).round().max(2.0) as i32;

    // 1. Tight, symmetrically balanced dark frosted-glass scrim with subtle 1px top sheen
    let pill_w = (title_w.max(sub_w) + (68.0 * scale) as i32).min(bw - 8);
    let rx0 = (bw - pill_w) / 2;
    let rx1 = rx0 + pill_w;
    let pad_v = (18.0 * scale) as i32;
    let ry0 = (rule_y - (px * 1.05) as i32 - pad_v).max(4);
    let ry1 = if has_sub {
        (rule_y + rule_h + (sub_px * 1.45) as i32 + pad_v).min(bh - 4)
    } else {
        (rule_y + rule_h + pad_v).min(bh - 4)
    };
    let radius = (14.0 * scale) as i32;
    let scrim_a = (156.0 * master_a) as u8;
    let sheen_a = (44.0 * master_a) as u8;
    for y in ry0..ry1 {
        for x in rx0..rx1 {
            if inside_rounded_rect(x, y, rx0, ry0, rx1, ry1, radius) {
                let is_top = y == ry0 || y == ry0 + 1;
                let col = if is_top {
                    image::Rgba([255, 255, 255, sheen_a])
                } else {
                    image::Rgba([8, 11, 18, scrim_a])
                };
                img.put_pixel(x as u32, y as u32, col);
            }
        }
    }

    // 2. Expanding center accent hairline rule (programmatic vector motion!)
    let max_rule_half = ((title_w as f64 * 0.48).max(40.0)).min(bw as f64 * 0.42) as i32;
    let cur_half = (max_rule_half as f64 * rule_p).round() as i32;
    let rule_a = (accent[3] as f64 * out_alpha) as u8;
    for y in rule_y..(rule_y + rule_h).min(bh) {
        for x in (bw / 2 - cur_half).max(0)..(bw / 2 + cur_half).min(bw) {
            blend_pixel(img, x, y, [accent[0], accent[1], accent[2], rule_a]);
        }
    }

    // 3. Headline with true clip-mask reveal rising from the hairline!
    let slide_offset = match anim {
        OverlayAnimation::SlideUp => ((1.0 - in_p) * (px as f64 * 0.65)).round() as i32,
        OverlayAnimation::Pop => {
            let pop = ease_out_back((t / 0.42).clamp(0.0, 1.0));
            ((1.0 - pop) * (px as f64 * 0.35)).round() as i32
        }
        _ => 0,
    };
    let start_x = (bw - title_w) / 2;
    let base_y = rule_y - (14.0 * scale) as i32 + slide_offset;
    let clip_bottom = if anim == OverlayAnimation::SlideUp {
        rule_y - 2
    } else {
        bh
    };
    draw_tracked_text(
        img,
        font,
        text,
        px,
        track,
        start_x,
        base_y,
        [255, 255, 255, (255.0 * master_a) as u8],
        Some(clip_bottom),
    );

    // 4. Staggered tracked subtitle below rule
    if has_sub && sub_p > 0.01 {
        let sub_track = track * 1.6;
        let sub_w = measure_tracked_width(font, subtext, sub_px, sub_track).ceil() as i32;
        let sub_x = (bw - sub_w) / 2;
        let sub_slide = ((1.0 - sub_p) * (sub_px as f64 * 0.45)).round() as i32;
        let sub_y = rule_y + rule_h + (sub_px * 1.15) as i32 + sub_slide;
        let sub_a = (225.0 * sub_p * out_alpha) as u8;
        draw_tracked_text(
            img,
            font,
            subtext,
            sub_px,
            sub_track,
            sub_x,
            sub_y,
            [205, 218, 245, sub_a],
            None,
        );
    }
}

/// Kinetic Lower-Third / Callout: accent stripe grows vertically -> glass card wipes left-to-right ->
/// typography slides cleanly in.
#[allow(clippy::too_many_arguments)]
fn draw_kinetic_lower_third_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    subtext: &str,
    px: f32,
    sub_px: f32,
    scale: f32,
    t: f64,
    out_alpha: f64,
    kind: OverlayKind,
    accent: [u8; 4],
) {
    let bw = img.width() as i32;
    let bh = img.height() as i32;
    let has_sub = !subtext.is_empty();

    let bar_p = ease_out_cubic((t / 0.28).clamp(0.0, 1.0));
    let wipe_p = ease_out_cubic(((t - 0.08) / 0.38).clamp(0.0, 1.0));
    let text_p = ease_out_cubic(((t - 0.16) / 0.36).clamp(0.0, 1.0));

    let pad = (10.0 * scale) as i32;
    let rx0 = pad;
    let ry0 = pad;
    let full_rx1 = bw - pad;
    let ry1 = bh - pad;
    let cur_rx1 = rx0 + ((full_rx1 - rx0) as f64 * wipe_p).round() as i32;
    let radius = (12.0 * scale) as i32;

    // 1. Wiping dark glass card + subtle top sheen border
    let bg_a = (186.0 * out_alpha) as u8;
    for y in ry0..ry1 {
        for x in rx0..cur_rx1 {
            if inside_rounded_rect(x, y, rx0, ry0, full_rx1, ry1, radius) {
                let is_top_edge = y == ry0 || y == ry0 + 1;
                let col = if is_top_edge {
                    image::Rgba([255, 255, 255, (42.0 * out_alpha) as u8])
                } else {
                    image::Rgba([11, 14, 22, bg_a])
                };
                img.put_pixel(x as u32, y as u32, col);
            }
        }
    }

    // 2. Growing glowing left accent stripe
    let stripe_w = (7.0 * scale).round().max(4.0) as i32;
    let stripe_h = ((ry1 - ry0) as f64 * bar_p).round() as i32;
    let stripe_a = (accent[3] as f64 * out_alpha) as u8;
    for y in ry0..(ry0 + stripe_h).min(ry1) {
        for x in rx0..(rx0 + stripe_w).min(bw) {
            if inside_rounded_rect(x, y, rx0, ry0, full_rx1, ry1, radius) {
                img.put_pixel(x as u32, y as u32, image::Rgba([accent[0], accent[1], accent[2], stripe_a]));
            }
        }
    }

    // 3. Headline + optional subtitle sliding subtly rightward from stripe
    let track = tracking_for(kind, scale);
    let slide_x = ((1.0 - text_p) * (-18.0 * scale as f64)).round() as i32;
    let text_x = rx0 + stripe_w + (20.0 * scale) as i32 + slide_x;
    let base_y = if has_sub {
        ry0 + ((ry1 - ry0) as f32 * 0.50) as i32
    } else {
        ry0 + ((ry1 - ry0) as f32 * 0.68) as i32
    };
    let text_a = (255.0 * text_p * out_alpha) as u8;
    draw_tracked_text(
        img,
        font,
        text,
        px,
        track,
        text_x,
        base_y,
        [255, 255, 255, text_a],
        None,
    );

    if has_sub {
        let sub_y = base_y + (sub_px * 1.32) as i32;
        draw_tracked_text(
            img,
            font,
            subtext,
            sub_px,
            track * 1.2,
            text_x,
            sub_y,
            [185, 204, 238, (220.0 * text_p * out_alpha) as u8],
            None,
        );
    }
}

/// Vector Callout Badge: glowing anchor dot + animated leader hairline + frosted glass badge.
#[allow(clippy::too_many_arguments)]
fn draw_vector_callout_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    subtext: &str,
    px: f32,
    sub_px: f32,
    scale: f32,
    t: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let bw = img.width() as i32;
    let bh = img.height() as i32;
    let has_sub = !subtext.is_empty();

    let dot_p = ease_out_back((t / 0.28).clamp(0.0, 1.0));
    let line_p = ease_out_cubic(((t - 0.08) / 0.28).clamp(0.0, 1.0));
    let card_p = ease_out_cubic(((t - 0.14) / 0.34).clamp(0.0, 1.0));

    let cy = bh / 2;
    let dot_cx = (18.0 * scale).round() as i32;
    let outer_r = ((10.0 * scale) * dot_p as f32).round().max(2.0) as i32;
    let inner_r = ((5.0 * scale) * dot_p as f32).round().max(1.0) as i32;

    // 1. Glowing anchor dot with soft outer ring
    for dy in -(outer_r + 3)..=(outer_r + 3) {
        for dx in -(outer_r + 3)..=(outer_r + 3) {
            let d2 = dx * dx + dy * dy;
            let x = dot_cx + dx;
            let y = cy + dy;
            if x < 0 || x >= bw || y < 0 || y >= bh {
                continue;
            }
            if d2 <= inner_r * inner_r {
                img.put_pixel(x as u32, y as u32, image::Rgba([255, 255, 255, (250.0 * out_alpha) as u8]));
            } else if d2 <= outer_r * outer_r {
                img.put_pixel(x as u32, y as u32, image::Rgba([accent[0], accent[1], accent[2], (235.0 * out_alpha) as u8]));
            } else if d2 <= (outer_r + 3) * (outer_r + 3) {
                img.put_pixel(x as u32, y as u32, image::Rgba([accent[0], accent[1], accent[2], (72.0 * out_alpha) as u8]));
            }
        }
    }

    // 2. Leader line extending from dot to pill card
    let line_x0 = dot_cx + outer_r + 2;
    let pill_x0 = (dot_cx + (38.0 * scale) as i32).min(bw / 3);
    let line_x1 = line_x0 + ((pill_x0 - line_x0) as f64 * line_p).round() as i32;
    let line_a = (225.0 * out_alpha) as u8;
    for y in (cy - 1).max(0)..=(cy + 1).min(bh - 1) {
        for x in line_x0.max(0)..line_x1.min(bw) {
            img.put_pixel(x as u32, y as u32, image::Rgba([accent[0], accent[1], accent[2], line_a]));
        }
    }

    // 3. Frosted glass callout pill
    let pad_y = (10.0 * scale) as i32;
    let ry0 = pad_y;
    let ry1 = bh - pad_y;
    let rx1 = bw - (10.0 * scale) as i32;
    let cur_rx1 = pill_x0 + ((rx1 - pill_x0) as f64 * card_p).round() as i32;
    let radius = (10.0 * scale) as i32;
    let bg_a = (196.0 * card_p * out_alpha) as u8;
    let border_a = (190.0 * card_p * out_alpha) as u8;

    for y in ry0..ry1 {
        for x in pill_x0..cur_rx1.min(bw) {
            if inside_rounded_rect(x, y, pill_x0, ry0, rx1, ry1, radius) {
                let on_border = !inside_rounded_rect(x, y, pill_x0 + 2, ry0 + 2, rx1 - 2, ry1 - 2, (radius - 2).max(1));
                let col = if on_border {
                    image::Rgba([accent[0], accent[1], accent[2], border_a])
                } else {
                    image::Rgba([10, 14, 24, bg_a])
                };
                img.put_pixel(x as u32, y as u32, col);
            }
        }
    }

    let track = tracking_for(OverlayKind::Callout, scale);
    let text_x = pill_x0 + (16.0 * scale) as i32;
    let base_y = if has_sub {
        ry0 + ((ry1 - ry0) as f32 * 0.48) as i32
    } else {
        ry0 + ((ry1 - ry0) as f32 * 0.66) as i32
    };
    let text_a = (255.0 * card_p * out_alpha) as u8;
    draw_tracked_text(img, font, text, px, track, text_x, base_y, [255, 255, 255, text_a], None);
    if has_sub {
        let sub_y = base_y + (sub_px * 1.28) as i32;
        draw_tracked_text(
            img,
            font,
            subtext,
            sub_px,
            track,
            text_x,
            sub_y,
            [196, 214, 248, (220.0 * card_p * out_alpha) as u8],
            None,
        );
    }
}

/// Modern Pro Creator Subtitle Pill: tight centered frosted caption pill with subtle accent bottom line.
#[allow(clippy::too_many_arguments)]
fn draw_creator_subtitle_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    px: f32,
    scale: f32,
    t: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let bw = img.width() as i32;
    let bh = img.height() as i32;
    let in_p = ease_out_cubic((t / 0.22).clamp(0.0, 1.0));
    let master_a = (in_p * out_alpha).clamp(0.0, 1.0);

    let track = tracking_for(OverlayKind::Subtitle, scale);
    let tw = measure_tracked_width(font, text, px, track).ceil() as i32;
    let pad_x = (22.0 * scale) as i32;
    let pad_y = (10.0 * scale) as i32;
    let pill_w = (tw + pad_x * 2).min(bw - 8);
    let pill_h = ((px * 1.55) as i32 + pad_y).min(bh - 8);
    let rx0 = (bw - pill_w) / 2;
    let ry0 = (bh - pill_h) / 2;
    let rx1 = rx0 + pill_w;
    let ry1 = ry0 + pill_h;
    let radius = (11.0 * scale) as i32;

    let bg_a = (205.0 * master_a) as u8;
    for y in ry0..ry1 {
        for x in rx0..rx1 {
            if inside_rounded_rect(x, y, rx0, ry0, rx1, ry1, radius) {
                let is_bottom = y >= ry1 - 3;
                let col = if is_bottom {
                    image::Rgba([accent[0], accent[1], accent[2], (200.0 * master_a) as u8])
                } else {
                    image::Rgba([8, 10, 16, bg_a])
                };
                img.put_pixel(x as u32, y as u32, col);
            }
        }
    }

    let text_x = (bw - tw) / 2;
    let base_y = ry0 + (pill_h as f32 * 0.68) as i32;
    draw_tracked_text(
        img,
        font,
        text,
        px,
        track,
        text_x,
        base_y,
        [255, 255, 255, (255.0 * master_a) as u8],
        None,
    );
}

/// Kinetic Brand/Opening Intro Animation ("开场动画"):
/// Dark frosted radial backdrop + expanding concentric geometric rings + animated corner brackets +
/// elastic-overshoot headline slam + sweeping accent rule + tracked subtext.
#[allow(clippy::too_many_arguments)]
fn draw_kinetic_intro_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    subtext: &str,
    px: f32,
    sub_px: f32,
    scale: f32,
    t: f64,
    dur: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let w = img.width() as i32;
    let h = img.height() as i32;
    let cx = w / 2;
    let cy = h / 2;
    let in_p = ease_out_cubic((t / 0.42).clamp(0.0, 1.0));
    let spring = ease_out_back(((t - 0.10) / 0.45).clamp(0.0, 1.0));
    let sub_p = ease_out_cubic(((t - 0.34) / 0.40).clamp(0.0, 1.0));
    let exit_p = ease_out_cubic(((dur - t) / 0.35).clamp(0.0, 1.0));
    let master = (in_p * out_alpha * exit_p).clamp(0.0, 1.0);

    // 1. Sleek radial dark studio veil so opening animation pops over footage OR black
    let max_d = ((w * w + h * h) as f64).sqrt() * 0.55;
    for y in 0..h {
        for x in 0..w {
            let dx = (x - cx) as f64;
            let dy = (y - cy) as f64;
            let dist = (dx * dx + dy * dy).sqrt() / max_d;
            let a = ((0.68 + 0.24 * dist.min(1.0)) * 255.0 * master) as u8;
            img.put_pixel(x as u32, y as u32, image::Rgba([8, 11, 18, a]));
        }
    }

    // 2. Expanding concentric geometric vector rings
    let ring_p = ease_out_cubic((t / 0.95).clamp(0.0, 1.0));
    let base_r = (h as f64 * 0.24) * (0.45 + 0.70 * ring_p);
    let r2 = base_r * 1.38;
    let ring_a1 = (175.0 * (1.0 - 0.35 * ring_p) * master) as u8;
    let ring_a2 = (95.0 * master) as u8;
    let thick = (2.5 * scale as f64).max(2.0);
    let r_bound = (r2 + 8.0) as i32;
    for y in (cy - r_bound).max(0)..(cy + r_bound).min(h) {
        for x in (cx - r_bound).max(0)..(cx + r_bound).min(w) {
            let dx = (x - cx) as f64;
            let dy = (y - cy) as f64;
            let d = (dx * dx + dy * dy).sqrt();
            if (d - base_r).abs() <= thick {
                blend_pixel(img, x, y, [accent[0], accent[1], accent[2], ring_a1]);
            } else if (d - r2).abs() <= thick * 0.75 {
                let angle = dy.atan2(dx) + t * 0.9;
                if (angle * 4.0).sin() > -0.2 {
                    blend_pixel(img, x, y, [255, 255, 255, ring_a2]);
                }
            }
        }
    }

    // 3. Animated geometric corner frame ticks snapping inward
    let margin = ((70.0 + (1.0 - in_p) * 60.0) * scale as f64) as i32;
    let arm = (36.0 * scale) as i32;
    let stroke = (3.0 * scale).max(2.0) as i32;
    let brk_a = (210.0 * master) as u8;
    let corners = [
        (margin, margin, 1, 1),
        (w - margin, margin, -1, 1),
        (margin, h - margin, 1, -1),
        (w - margin, h - margin, -1, -1),
    ];
    for &(ox, oy, sx, sy) in &corners {
        for k in 0..arm {
            for s in 0..stroke {
                blend_pixel(img, ox + sx * k, oy + sy * s, [accent[0], accent[1], accent[2], brk_a]);
                blend_pixel(img, ox + sx * s, oy + sy * k, [accent[0], accent[1], accent[2], brk_a]);
            }
        }
    }

    // 4. Sweeping center hairline + elastic headline slam
    let rule_p = ease_out_cubic(((t - 0.14) / 0.42).clamp(0.0, 1.0));
    let half_rule = ((w as f64 * 0.22) * rule_p) as i32;
    let rule_y = cy + (px * 0.34) as i32;
    for y in rule_y..(rule_y + (3.0 * scale).max(2.0) as i32).min(h) {
        for x in (cx - half_rule).max(0)..(cx + half_rule).min(w) {
            blend_pixel(img, x, y, [accent[0], accent[1], accent[2], (235.0 * master) as u8]);
        }
    }

    let label = if text.trim().is_empty() { "INTRO" } else { text };
    let cur_px = (px * (0.78 + 0.22 * spring as f32)).max(20.0);
    let track = 5.5 * scale;
    let tw = measure_tracked_width(font, label, cur_px, track).ceil() as i32;
    let tx = (w - tw) / 2;
    let ty = cy + (cur_px * 0.14) as i32 - ((1.0 - spring) * 28.0 * scale as f64) as i32;
    draw_tracked_text(
        img,
        font,
        label,
        cur_px,
        track,
        tx,
        ty,
        [255, 255, 255, (255.0 * master) as u8],
        None,
    );

    if !subtext.is_empty() {
        let sub_track = 3.2 * scale;
        let sw = measure_tracked_width(font, subtext, sub_px, sub_track).ceil() as i32;
        let sx = (w - sw) / 2;
        let sy = rule_y + (sub_px * 1.45) as i32 + ((1.0 - sub_p) * 14.0) as i32;
        draw_tracked_text(
            img,
            font,
            subtext,
            sub_px,
            sub_track,
            sx,
            sy,
            [205, 222, 252, (235.0 * sub_p * master) as u8],
            None,
        );
    }
}

/// 3-Layer Geometric Stinger Wipe ("承上启下过场小动画"):
/// Three skewed colored ribbons sweep across the full screen at staggered cubic velocities
/// to bridge cuts with kinetic energy + optional center flash label.
#[allow(clippy::too_many_arguments)]
fn draw_stinger_wipe_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    px: f32,
    scale: f32,
    t: f64,
    dur: f64,
    accent: [u8; 4],
) {
    let w = img.width() as i32;
    let h = img.height() as i32;
    let p = (t / dur.max(0.25)).clamp(0.0, 1.0);
    let skew = (w as f64) * 0.16;

    // 3 staggered sweeping diagonal ribbons: accent -> crisp white -> deep studio slate
    let ribbons: [([u8; 4], f64, f64); 3] = [
        ([accent[0], accent[1], accent[2], 245], 0.0, 0.42),
        ([245, 248, 255, 238], 0.10, 0.16),
        ([12, 16, 26, 250], 0.16, 0.48),
    ];

    for &(col, delay, width_frac) in &ribbons {
        let lp = ((p - delay) / (1.0 - delay).max(0.1)).clamp(0.0, 1.0);
        // Smooth ease-in-out sweep across full width (-width -> 1 + skew)
        let eased = if lp < 0.5 {
            4.0 * lp * lp * lp
        } else {
            1.0 - (-2.0 * lp + 2.0).powi(3) / 2.0
        };
        let rw = (w as f64) * width_frac;
        let head_x = -skew + eased * ((w as f64) + rw + skew * 2.0);
        let tail_x = head_x - rw;

        for y in 0..h {
            let y_shift = ((y as f64) / h.max(1) as f64) * skew;
            let x0 = (tail_x - y_shift).round() as i32;
            let x1 = (head_x - y_shift).round() as i32;
            if x1 <= 0 || x0 >= w {
                continue;
            }
            for x in x0.max(0)..x1.min(w) {
                img.put_pixel(x as u32, y as u32, image::Rgba(col));
            }
        }
    }

    // Optional punchy center bridge word appearing at peak ribbon coverage (p in 0.25..0.75)
    if !text.trim().is_empty() && p > 0.22 && p < 0.78 {
        let peak = 1.0 - ((p - 0.5).abs() / 0.28).clamp(0.0, 1.0);
        let a = (ease_out_cubic(peak) * 255.0) as u8;
        let track = 5.0 * scale;
        let tw = measure_tracked_width(font, text, px, track).ceil() as i32;
        draw_tracked_text(
            img,
            font,
            text,
            px,
            track,
            (w - tw) / 2,
            h / 2 + (px * 0.32) as i32,
            [255, 255, 255, a],
            None,
        );
    }
}

/// Editorial Chapter Bumper ("章节过场动画"):
/// Frosted panel slides in cleanly with chapter headline, subtitle, and live filling progress rule.
#[allow(clippy::too_many_arguments)]
fn draw_chapter_bumper_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    subtext: &str,
    px: f32,
    sub_px: f32,
    scale: f32,
    t: f64,
    dur: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let w = img.width() as i32;
    let h = img.height() as i32;
    let in_p = ease_out_cubic((t / 0.38).clamp(0.0, 1.0));
    let exit_p = ease_out_cubic(((dur - t) / 0.34).clamp(0.0, 1.0));
    let master = (in_p * out_alpha * exit_p).clamp(0.0, 1.0);
    let fill_p = (t / dur.max(0.3)).clamp(0.0, 1.0);

    // Sweeping horizontal dark glass band across the middle 38% of frame
    let band_h = ((h as f64) * 0.36) as i32;
    let band_y0 = (h - band_h) / 2;
    let band_y1 = band_y0 + band_h;
    let cur_w = ((w as f64) * in_p) as i32;
    let x_start = (w - cur_w) / 2;
    for y in band_y0..band_y1 {
        let is_edge = y == band_y0 || y == band_y1 - 1;
        for x in x_start.max(0)..(x_start + cur_w).min(w) {
            let col = if is_edge {
                [accent[0], accent[1], accent[2], (190.0 * master) as u8]
            } else {
                [10, 13, 22, (215.0 * master) as u8]
            };
            img.put_pixel(x as u32, y as u32, image::Rgba(col));
        }
    }

    // Animated progress rule filling left-to-right at bottom of bumper band
    let rule_margin = (w as f64 * 0.18) as i32;
    let rule_w = w - rule_margin * 2;
    let rule_y = band_y1 - (26.0 * scale) as i32;
    let filled = rule_margin + (rule_w as f64 * fill_p) as i32;
    for y in rule_y..(rule_y + (4.0 * scale).max(3.0) as i32).min(h) {
        for x in rule_margin..(rule_margin + rule_w).min(w) {
            let col = if x <= filled {
                [accent[0], accent[1], accent[2], (240.0 * master) as u8]
            } else {
                [255, 255, 255, (48.0 * master) as u8]
            };
            img.put_pixel(x as u32, y as u32, image::Rgba(col));
        }
    }

    let label = if text.trim().is_empty() { "NEXT CHAPTER" } else { text };
    let track = 4.2 * scale;
    let tw = measure_tracked_width(font, label, px, track).ceil() as i32;
    let slide_y = ((1.0 - in_p) * 20.0 * scale as f64) as i32;
    let ty = h / 2 - (if subtext.is_empty() { 0 } else { (sub_px * 0.6) as i32 }) + slide_y;
    draw_tracked_text(
        img,
        font,
        label,
        px,
        track,
        (w - tw) / 2,
        ty,
        [255, 255, 255, (255.0 * master) as u8],
        None,
    );

    if !subtext.is_empty() {
        let sub_track = 2.6 * scale;
        let sw = measure_tracked_width(font, subtext, sub_px, sub_track).ceil() as i32;
        draw_tracked_text(
            img,
            font,
            subtext,
            sub_px,
            sub_track,
            (w - sw) / 2,
            ty + (sub_px * 1.5) as i32,
            [196, 214, 248, (225.0 * master) as u8],
            None,
        );
    }
}

/// Animated Multi-Node Story Route Progress Connector ("承上启下路线进度条"):
/// Parses nodes from `text` separated by `|` / `->` / `·` (e.g. "DAY · DUSK · NIGHT")
/// and animates a glowing progress bar connecting each pulsing milestone dot.
#[allow(clippy::too_many_arguments)]
fn draw_route_progress_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    px: f32,
    scale: f32,
    t: f64,
    dur: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let bw = img.width() as i32;
    let bh = img.height() as i32;
    let in_p = ease_out_cubic((t / 0.35).clamp(0.0, 1.0));
    let master = (in_p * out_alpha).clamp(0.0, 1.0);
    let travel_p = ease_out_cubic(((t - 0.15) / (dur * 0.65).max(0.3)).clamp(0.0, 1.0));

    // Rounded glass capsule
    let pad = (8.0 * scale) as i32;
    let radius = (14.0 * scale) as i32;
    for y in pad..(bh - pad) {
        for x in pad..(bw - pad) {
            if inside_rounded_rect(x, y, pad, pad, bw - pad, bh - pad, radius) {
                img.put_pixel(x as u32, y as u32, image::Rgba([10, 14, 24, (198.0 * master) as u8]));
            }
        }
    }

    let raw_nodes: Vec<&str> = text
        .split(['|', '·', '→'])
        .flat_map(|s| s.split("->"))
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(5)
        .collect();
    let nodes: Vec<&str> = if raw_nodes.len() >= 2 {
        raw_nodes
    } else {
        vec!["START", "JOURNEY", "FINALE"]
    };

    let line_y = (bh as f32 * 0.36) as i32;
    let left_x = (bw as f32 * 0.14) as i32;
    let right_x = (bw as f32 * 0.86) as i32;
    let span = (right_x - left_x).max(40);
    let fill_x = left_x + (span as f64 * travel_p) as i32;

    for y in (line_y - 2).max(0)..=(line_y + 2).min(bh - 1) {
        for x in left_x..=right_x {
            let col = if x <= fill_x {
                [accent[0], accent[1], accent[2], (240.0 * master) as u8]
            } else {
                [255, 255, 255, (60.0 * master) as u8]
            };
            img.put_pixel(x as u32, y as u32, image::Rgba(col));
        }
    }

    let dot_r = (8.0 * scale).round().max(5.0) as i32;
    let count = nodes.len();
    for (i, label) in nodes.iter().enumerate() {
        let frac = i as f64 / (count - 1).max(1) as f64;
        let nx = left_x + (span as f64 * frac).round() as i32;
        let reached = travel_p + 0.02 >= frac;
        for dy in -dot_r..=dot_r {
            for dx in -dot_r..=dot_r {
                let d2 = dx * dx + dy * dy;
                if d2 <= dot_r * dot_r {
                    let col = if reached && d2 <= (dot_r / 2) * (dot_r / 2) {
                        [255, 255, 255, (250.0 * master) as u8]
                    } else if reached {
                        [accent[0], accent[1], accent[2], (245.0 * master) as u8]
                    } else {
                        [90, 102, 128, (200.0 * master) as u8]
                    };
                    blend_pixel(img, nx + dx, line_y + dy, col);
                }
            }
        }
        let tw = measure_tracked_width(font, label, px, 1.5 * scale).ceil() as i32;
        let tx = (nx - tw / 2).clamp(pad + 8, (bw - pad - tw - 8).max(pad + 8));
        let col = if reached {
            [255, 255, 255, (245.0 * master) as u8]
        } else {
            [165, 178, 204, (175.0 * master) as u8]
        };
        draw_tracked_text(img, font, label, px, 1.5 * scale, tx, line_y + (px * 1.45) as i32, col, None);
    }
}

/// Camera REC Viewfinder HUD ("摄像机取景框特效"):
/// Vector corner L-brackets, blinking red REC dot, live ticking timecode, and center crosshair.
fn draw_viewfinder_hud_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    scale: f32,
    abs_time: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let w = img.width() as i32;
    let h = img.height() as i32;
    let m = (38.0 * scale) as i32;
    let arm = (34.0 * scale) as i32;
    let stroke = (3.0 * scale).max(2.0) as i32;
    let a = (210.0 * out_alpha) as u8;

    let corners = [
        (m, m, 1, 1),
        (w - m, m, -1, 1),
        (m, h - m, 1, -1),
        (w - m, h - m, -1, -1),
    ];
    for &(ox, oy, sx, sy) in &corners {
        for k in 0..arm {
            for s in 0..stroke {
                blend_pixel(img, ox + sx * k, oy + sy * s, [255, 255, 255, a]);
                blend_pixel(img, ox + sx * s, oy + sy * k, [255, 255, 255, a]);
            }
        }
    }

    // Center subtle crosshair
    let cx = w / 2;
    let cy = h / 2;
    let ch_r = (14.0 * scale) as i32;
    for k in -ch_r..=ch_r {
        if k.abs() > 3 {
            blend_pixel(img, cx + k, cy, [255, 255, 255, (125.0 * out_alpha) as u8]);
            blend_pixel(img, cx, cy + k, [255, 255, 255, (125.0 * out_alpha) as u8]);
        }
    }

    // Smoothly pulsing red REC dot + soft glow halo top-left
    let pulse = 0.68 + 0.32 * (abs_time * 5.0).sin();
    let dot_r = (7.0 * scale).max(4.0) as i32;
    let glow_r = (13.0 * scale).max(7.0) as i32;
    let dot_x = m + (22.0 * scale) as i32;
    let dot_y = m + (22.0 * scale) as i32;
    for dy in -glow_r..=glow_r {
        for dx in -glow_r..=glow_r {
            let d2 = dx * dx + dy * dy;
            if d2 <= dot_r * dot_r {
                blend_pixel(
                    img,
                    dot_x + dx,
                    dot_y + dy,
                    [255, 68, 92, (250.0 * pulse * out_alpha) as u8],
                );
            } else if d2 <= glow_r * glow_r {
                let falloff = 1.0 - (d2 as f64).sqrt() / glow_r as f64;
                blend_pixel(
                    img,
                    dot_x + dx,
                    dot_y + dy,
                    [255, 68, 92, (110.0 * falloff * pulse * out_alpha) as u8],
                );
            }
        }
    }
    let hud_px = (22.0 * scale).max(15.0);
    draw_tracked_text(
        img,
        font,
        "REC",
        hud_px,
        2.0 * scale,
        dot_x + dot_r + (10.0 * scale) as i32,
        dot_y + (hud_px * 0.34) as i32,
        [255, 255, 255, (235.0 * out_alpha) as u8],
        None,
    );

    // Live timecode top-right
    let mins = (abs_time / 60.0).floor() as u32;
    let secs = (abs_time % 60.0).floor() as u32;
    let frames = ((abs_time.fract()) * 30.0).floor() as u32;
    let tc = format!("00:{mins:02}:{secs:02}:{frames:02}");
    let tcw = measure_tracked_width(font, &tc, hud_px, 1.5 * scale).ceil() as i32;
    draw_tracked_text(
        img,
        font,
        &tc,
        hud_px,
        1.5 * scale,
        w - m - tcw - (12.0 * scale) as i32,
        dot_y + (hud_px * 0.34) as i32,
        [accent[0], accent[1], accent[2], (230.0 * out_alpha) as u8],
        None,
    );

    // Optional lens metadata bottom-left
    let meta = if text.trim().is_empty() { "24MM · F/1.8 · 4K" } else { text };
    draw_tracked_text(
        img,
        font,
        meta,
        hud_px * 0.85,
        1.8 * scale,
        m + (14.0 * scale) as i32,
        h - m - (14.0 * scale) as i32,
        [220, 232, 252, (200.0 * out_alpha) as u8],
        None,
    );
}

/// Animated Spotlight Focus Frame (Screen Demos & Tutorials): dims surrounding frame gently,
/// springs a glowing focus rectangle around the target UI region, and displays a callout label.
#[allow(clippy::too_many_arguments)]
fn draw_spotlight_frame(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    ov: &OverlayClip,
    px: f32,
    scale: f32,
    t: f64,
    out_alpha: f64,
    accent: [u8; 4],
) {
    let w = img.width() as i32;
    let h = img.height() as i32;
    let spring = ease_out_back((t / 0.42).clamp(0.0, 1.0));
    let dim_p = ease_out_cubic((t / 0.30).clamp(0.0, 1.0)) * out_alpha;

    let target_w = ov.box_width.unwrap_or(0.30).clamp(0.10, 0.85) * w as f64;
    let target_h = ov.box_height.unwrap_or(0.24).clamp(0.10, 0.85) * h as f64;
    let cur_scale = 0.86 + 0.14 * spring;
    let bw = (target_w * cur_scale).round() as i32;
    let bh = (target_h * cur_scale).round() as i32;
    let cx = (ov.x.clamp(0.12, 0.88) * w as f64) as i32;
    let cy = (ov.y.clamp(0.12, 0.88) * h as f64) as i32;
    let bx0 = (cx - bw / 2).clamp(12, (w - bw - 12).max(12));
    let by0 = (cy - bh / 2).clamp(12, (h - bh - 12).max(12));
    let bx1 = (bx0 + bw).min(w - 1);
    let by1 = (by0 + bh).min(h - 1);
    let r = (14.0 * scale) as i32;
    let border = (4.0 * scale).round().max(3.0) as i32;

    let dim_a = (96.0 * dim_p) as u8;
    let border_a = (245.0 * dim_p) as u8;

    for y in 0..h {
        for x in 0..w {
            let in_outer = inside_rounded_rect(x, y, bx0, by0, bx1, by1, r);
            if !in_outer {
                img.put_pixel(x as u32, y as u32, image::Rgba([4, 6, 12, dim_a]));
            } else {
                let in_inner = inside_rounded_rect(
                    x,
                    y,
                    bx0 + border,
                    by0 + border,
                    bx1 - border,
                    by1 - border,
                    (r - border).max(2),
                );
                if !in_inner {
                    img.put_pixel(
                        x as u32,
                        y as u32,
                        image::Rgba([accent[0], accent[1], accent[2], border_a]),
                    );
                }
            }
        }
    }

    // Crisp callout pill anchored above (or below) the focus box
    if !ov.text.trim().is_empty() {
        let label_px = (px * 0.65).clamp(20.0, 42.0);
        let tw = measure_tracked_width(font, &ov.text, label_px, 0.6 * scale).ceil() as i32;
        let pad_x = (18.0 * scale) as i32;
        let pad_y = (10.0 * scale) as i32;
        let pill_h = label_px as i32 + pad_y * 2;
        let pill_y0 = if by0 > pill_h + 18 {
            by0 - pill_h - 12
        } else {
            (by1 + 12).min(h - pill_h - 8)
        };
        let pill_x0 = (cx - (tw + pad_x * 2) / 2).clamp(16, (w - tw - pad_x * 2 - 16).max(16));
        let pill_x1 = (pill_x0 + tw + pad_x * 2).min(w - 1);
        let pill_y1 = (pill_y0 + pill_h).min(h - 1);
        for y in pill_y0..=pill_y1 {
            for x in pill_x0..=pill_x1 {
                if inside_rounded_rect(x, y, pill_x0, pill_y0, pill_x1, pill_y1, (10.0 * scale) as i32) {
                    img.put_pixel(
                        x as u32,
                        y as u32,
                        image::Rgba([accent[0], accent[1], accent[2], (235.0 * dim_p) as u8]),
                    );
                }
            }
        }
        draw_tracked_text(
            img,
            font,
            &ov.text,
            label_px,
            0.6 * scale,
            pill_x0 + pad_x,
            pill_y0 + pad_y + (label_px * 0.82) as i32,
            [255, 255, 255, (255.0 * dim_p) as u8],
            None,
        );
    }
}

fn stream_rgba_frames_to_mov<F>(
    total_frames: usize,
    w: u32,
    h: u32,
    fps: u32,
    out_path: &Path,
    render_frame: F,
) -> Result<()>
where
    F: Fn(usize) -> Vec<u8> + Sync,
{
    let mut child = Command::new("ffmpeg")
        .args([
            "-y",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            &format!("{w}x{h}"),
            "-r",
            &fps.to_string(),
            "-i",
            "pipe:0",
            "-c:v",
            "png",
            "-pix_fmt",
            "rgba",
        ])
        .arg(out_path)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("Failed to spawn ffmpeg for programmatic motion graphic")?;

    const BATCH_SIZE: usize = 16;
    let mut write_err: Option<std::io::Error> = None;
    if let Some(mut stdin) = child.stdin.take() {
        let mut start = 0usize;
        while start < total_frames {
            let end = (start + BATCH_SIZE).min(total_frames);
            let batch: Vec<Vec<u8>> = (start..end)
                .into_par_iter()
                .map(&render_frame)
                .collect();
            for frame in batch {
                if let Err(e) = stdin.write_all(&frame) {
                    write_err = Some(e);
                    break;
                }
            }
            if write_err.is_some() {
                break;
            }
            start = end;
        }
    }

    let output = child.wait_with_output()?;
    if !output.status.success() {
        return Err(anyhow!(
            "Programmatic graphic encode failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    if let Some(e) = write_err {
        return Err(e.into());
    }
    Ok(())
}

fn tracking_for(kind: OverlayKind, scale: f32) -> f32 {
    match kind {
        OverlayKind::Title | OverlayKind::StatCounter => 2.2 * scale,
        OverlayKind::LowerThird => 1.0 * scale,
        _ => 0.4 * scale,
    }
}

fn measure_tracked_width(font: &fontdue::Font, text: &str, px: f32, tracking: f32) -> f32 {
    let mut total = 0.0f32;
    let count = text.chars().count();
    for (i, ch) in text.chars().enumerate() {
        total += font.metrics(ch, px).advance_width;
        if i + 1 < count {
            total += tracking;
        }
    }
    total
}

#[allow(clippy::too_many_arguments)]
fn draw_tracked_text(
    img: &mut image::RgbaImage,
    font: &fontdue::Font,
    text: &str,
    px: f32,
    tracking: f32,
    start_x: i32,
    baseline_y: i32,
    color: [u8; 4],
    clip_bottom_y: Option<i32>,
) {
    if color[3] == 0 {
        return;
    }
    let mut pen_x = start_x as f32;
    let alpha_scale = color[3] as f32 / 255.0;
    for ch in text.chars() {
        let (m, bm) = font.rasterize(ch, px);
        let gx = pen_x.round() as i32 + m.xmin;
        let gy = baseline_y - m.height as i32 - m.ymin;
        for row in 0..m.height {
            let py = gy + row as i32;
            if let Some(cb) = clip_bottom_y {
                if py >= cb {
                    continue;
                }
            }
            for col in 0..m.width {
                let cov = bm[row * m.width + col];
                if cov == 0 {
                    continue;
                }
                let a = (cov as f32 * alpha_scale).round().clamp(0.0, 255.0) as u8;
                // Soft drop shadow
                blend_pixel(img, gx + col as i32 + 2, py + 2, [0, 0, 0, (a as u16 * 150 / 255) as u8]);
                blend_pixel(img, gx + col as i32, py, [color[0], color[1], color[2], a]);
            }
        }
        pen_x += m.advance_width + tracking;
    }
}

pub fn extract_stat_number(text: &str) -> Option<(String, f64, usize, String)> {
    let bytes = text.as_bytes();
    let start = bytes.iter().position(|b| b.is_ascii_digit())?;
    let mut end = start;
    let mut saw_dot = false;
    while end < bytes.len() {
        let b = bytes[end];
        if b.is_ascii_digit() {
            end += 1;
        } else if b == b'.' && !saw_dot && end + 1 < bytes.len() && bytes[end + 1].is_ascii_digit() {
            saw_dot = true;
            end += 1;
        } else {
            break;
        }
    }
    let num_str = &text[start..end];
    let val: f64 = num_str.parse().ok()?;
    let decimals = num_str
        .split_once('.')
        .map(|(_, frac)| frac.len())
        .unwrap_or(0);
    Some((
        text[..start].to_string(),
        val,
        decimals,
        text[end..].to_string(),
    ))
}

fn parse_hex_rgba(hex: &str, alpha: u8) -> [u8; 4] {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 && clean.is_ascii() && clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return [r, g, b, alpha];
        }
    }
    [108, 140, 255, alpha]
}

fn even_dim(v: u32) -> u32 {
    (v.max(4) + 1) & !1
}

fn ease_out_cubic(t: f64) -> f64 {
    let u = 1.0 - t.clamp(0.0, 1.0);
    1.0 - u * u * u
}

fn ease_out_back(t: f64) -> f64 {
    let c1 = 1.70158;
    let c3 = c1 + 1.0;
    let u = t.clamp(0.0, 1.0) - 1.0;
    1.0 + c3 * u * u * u + c1 * u * u
}

fn inside_rounded_rect(x: i32, y: i32, x0: i32, y0: i32, x1: i32, y1: i32, r: i32) -> bool {
    if x < x0 || x > x1 || y < y0 || y > y1 {
        return false;
    }
    let r = r.min((x1 - x0) / 2).min((y1 - y0) / 2).max(0);
    let dx = if x < x0 + r {
        (x0 + r) - x
    } else if x > x1 - r {
        x - (x1 - r)
    } else {
        0
    };
    let dy = if y < y0 + r {
        (y0 + r) - y
    } else if y > y1 - r {
        y - (y1 - r)
    } else {
        0
    };
    dx * dx + dy * dy <= r * r
}

fn blend_pixel(img: &mut image::RgbaImage, x: i32, y: i32, src: [u8; 4]) {
    if x < 0 || y < 0 || x >= img.width() as i32 || y >= img.height() as i32 {
        return;
    }
    let dst = img.get_pixel(x as u32, y as u32).0;
    let sa = src[3] as f32 / 255.0;
    let da = dst[3] as f32 / 255.0;
    let out_a = sa + da * (1.0 - sa);
    if out_a <= 1e-5 {
        return;
    }
    let mix = |sc: u8, dc: u8| -> u8 {
        ((sc as f32 * sa + dc as f32 * da * (1.0 - sa)) / out_a)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    img.put_pixel(
        x as u32,
        y as u32,
        image::Rgba([
            mix(src[0], dst[0]),
            mix(src[1], dst[1]),
            mix(src[2], dst[2]),
            (out_a * 255.0).round().clamp(0.0, 255.0) as u8,
        ]),
    );
}

pub fn find_system_font() -> Option<String> {
    find_system_font_for(false)
}

pub fn find_system_font_for(needs_unicode: bool) -> Option<String> {
    let win_fonts = std::env::var("WINDIR")
        .map(|d| PathBuf::from(d).join("Fonts"))
        .unwrap_or_else(|_| PathBuf::from(r"C:\Windows\Fonts"));

    let mut unicode_candidates: Vec<PathBuf> = vec![
        PathBuf::from("/System/Library/Fonts/Supplemental/Arial Unicode.ttf"),
        PathBuf::from("/System/Library/Fonts/STHeiti Medium.ttc"),
        PathBuf::from("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"),
    ];
    for name in [
        "msyhbd.ttc",
        "msyh.ttc",
        "simhei.ttf",
        "YuGothB.ttc",
        "malgunbd.ttf",
        "arialuni.ttf",
    ] {
        unicode_candidates.push(win_fonts.join(name));
    }

    let mut latin_candidates: Vec<PathBuf> = vec![
        PathBuf::from("/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
        PathBuf::from("/System/Library/Fonts/SFNS.ttf"),
        PathBuf::from("/System/Library/Fonts/Supplemental/Arial Unicode.ttf"),
        PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
        PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
    ];
    for name in [
        "segoeuib.ttf",
        "segoeui.ttf",
        "arialbd.ttf",
        "arial.ttf",
        "calibrib.ttf",
        "calibri.ttf",
        "msyh.ttc",
        "simhei.ttf",
    ] {
        latin_candidates.push(win_fonts.join(name));
    }

    if needs_unicode {
        if let Some(hit) = unicode_candidates.iter().find(|p| p.exists()) {
            return Some(hit.to_string_lossy().to_string());
        }
    }
    latin_candidates
        .iter()
        .find(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn extracts_stat_numbers_cleanly() {
        assert_eq!(
            extract_stat_number("2.4x FASTER"),
            Some(("".into(), 2.4, 1, "x FASTER".into()))
        );
        assert_eq!(
            extract_stat_number("NORTH 35.6N"),
            Some(("NORTH ".into(), 35.6, 1, "N".into()))
        );
    }

    #[test]
    fn renders_animated_cinematic_title_and_progress_bar_mov() {
        let dir = tempdir().unwrap();
        let title_mov = dir.path().join("title.mov");
        let ov = OverlayClip {
            id: "ov1".into(),
            kind: OverlayKind::Title,
            timeline_start: 0.5,
            duration: 1.0,
            text: "AUTUMN LIGHT".into(),
            subtext: Some("GOLDEN HOUR".into()),
            x: 0.5,
            y: 0.78,
            font_size: 54,
            color: "#FFFFFF".into(),
            bg_color: "rgba(10,12,18,0.6)".into(),
            animation: OverlayAnimation::SlideUp,
            accent_color: Some("#6c8cff".into()),
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        };
        let asset = render_animated_overlay_mov(&ov, 1280, 720, 15, &title_mov).unwrap();
        assert!(fs::metadata(&asset.path).unwrap().len() > 2000);
        assert!(asset.width <= 1280 && asset.height <= 720);

        let bar_mov = dir.path().join("bar.mov");
        let bar = render_chapter_progress_mov(1280, 720, 15, 4.0, &[1.5, 3.0], true, &bar_mov).unwrap();
        assert!(fs::metadata(&bar.path).unwrap().len() > 1000);

        let intro_mov = dir.path().join("intro.mov");
        let intro_ov = OverlayClip {
            id: "ov_intro".into(),
            kind: OverlayKind::KineticIntro,
            timeline_start: 0.0,
            duration: 1.0,
            text: "STUDIO · 启程".into(),
            subtext: Some("CITY LIGHTS".into()),
            x: 0.5,
            y: 0.5,
            font_size: 72,
            color: "#FFFFFF".into(),
            bg_color: "rgba(10,12,18,0.6)".into(),
            animation: OverlayAnimation::Pop,
            accent_color: Some("#6c8cff".into()),
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        };
        let intro = render_animated_overlay_mov(&intro_ov, 1280, 720, 12, &intro_mov).unwrap();
        assert!(fs::metadata(&intro.path).unwrap().len() > 2000);

        let stinger_mov = dir.path().join("stinger.mov");
        let stinger_ov = OverlayClip {
            kind: OverlayKind::StingerWipe,
            text: "PART II".into(),
            subtext: None,
            ..intro_ov
        };
        let stinger = render_animated_overlay_mov(&stinger_ov, 1280, 720, 12, &stinger_mov).unwrap();
        assert!(fs::metadata(&stinger.path).unwrap().len() > 2000);
    }

    #[test]
    fn typewriter_with_empty_text_does_not_panic() {
        let dir = tempdir().unwrap();
        let out_mov = dir.path().join("empty_typewriter.mov");
        let ov = OverlayClip {
            id: "ov_empty".into(),
            kind: OverlayKind::Title,
            timeline_start: 0.0,
            duration: 0.6,
            text: String::new(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 48,
            color: "#FFFFFF".into(),
            bg_color: "rgba(10,12,18,0.6)".into(),
            animation: OverlayAnimation::Typewriter,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        };
        let asset = render_animated_overlay_mov(&ov, 640, 360, 12, &out_mov).unwrap();
        assert!(fs::metadata(&asset.path).unwrap().len() > 500);
    }

    #[test]
    fn parse_hex_rgba_guards_non_ascii_six_byte_strings_without_panicking() {
        // "红色" is 6 UTF-8 bytes; slicing [0..2] without an ASCII check panics on a char boundary.
        assert_eq!("红色".len(), 6);
        assert_eq!(parse_hex_rgba("红色", 245), [108, 140, 255, 245]);
        assert_eq!(parse_hex_rgba("#红色", 200), [108, 140, 255, 200]);
        assert_eq!(parse_hex_rgba("zzzzzz", 180), [108, 140, 255, 180]);
        assert_eq!(parse_hex_rgba("#ff8020", 245), [255, 128, 32, 245]);
        assert_eq!(parse_hex_rgba("  #0A1b2C ", 128), [10, 27, 44, 128]);
    }

    #[test]
    fn extract_stat_number_and_geometry_helpers_handle_boundaries() {
        // UTF-8 prefix, pure integer, trailing dot not treated as decimal, no digits
        assert_eq!(
            extract_stat_number("里程 420km"),
            Some(("里程 ".into(), 420.0, 0, "km".into()))
        );
        assert_eq!(
            extract_stat_number("12. DONE"),
            Some(("".into(), 12.0, 0, ". DONE".into()))
        );
        assert_eq!(extract_stat_number("NO NUMBERS"), None);

        // even_dim always returns >= 4 and even
        assert_eq!(even_dim(0), 4);
        assert_eq!(even_dim(3), 4);
        assert_eq!(even_dim(5), 6);
        assert_eq!(even_dim(1080), 1080);

        // inside_rounded_rect rejects outside & sharp corners, accepts center & edge midpoints
        assert!(inside_rounded_rect(50, 50, 0, 0, 100, 100, 20));
        assert!(inside_rounded_rect(50, 0, 0, 0, 100, 100, 20));
        assert!(!inside_rounded_rect(0, 0, 0, 0, 100, 100, 20));
        assert!(!inside_rounded_rect(-1, 50, 0, 0, 100, 100, 20));

        // blend_pixel: out-of-bounds is no-op; alpha over transparent preserves color; 50% blends
        let mut img = image::RgbaImage::from_pixel(4, 4, image::Rgba([0, 0, 0, 0]));
        blend_pixel(&mut img, -1, 0, [255, 0, 0, 255]);
        blend_pixel(&mut img, 4, 4, [255, 0, 0, 255]);
        blend_pixel(&mut img, 1, 1, [200, 100, 50, 255]);
        assert_eq!(img.get_pixel(1, 1).0, [200, 100, 50, 255]);
        blend_pixel(&mut img, 1, 1, [0, 0, 0, 128]);
        assert!(img.get_pixel(1, 1).0[0] < 110);
        assert_eq!(img.get_pixel(1, 1).0[3], 255);
    }

    #[test]
    fn renders_lower_third_spotlight_route_progress_and_viewfinder_overlays() {
        let dir = tempdir().unwrap();
        let cases = [
            (OverlayKind::LowerThird, "SPEAKER NAME", Some("DIRECTOR")),
            (OverlayKind::Spotlight, "KEY DETAIL", None),
            (OverlayKind::RouteProgress, "TOKYO -> KYOTO -> OSAKA", None),
            (OverlayKind::Viewfinder, "REC 24FPS", None),
        ];

        for (idx, (kind, text, subtext)) in cases.into_iter().enumerate() {
            let out = dir.path().join(format!("ov_{idx}.mov"));
            let ov = OverlayClip {
                id: format!("ov_{idx}"),
                kind,
                timeline_start: 0.0,
                duration: 0.5,
                text: text.into(),
                subtext: subtext.map(String::from),
                x: 0.5,
                y: 0.72,
                font_size: 40,
                color: "#FFFFFF".into(),
                bg_color: "rgba(10,12,18,0.6)".into(),
                animation: OverlayAnimation::SlideUp,
                accent_color: Some("#38bdf8".into()),
                box_width: Some(0.32),
                box_height: Some(0.24),
                render_code: None,
                template_id: None,
                template_props: None,
                ..OverlayClip::default()
            };
            let rendered = render_animated_overlay_mov(&ov, 640, 360, 10, &out).unwrap();
            assert!(
                fs::metadata(&rendered.path).unwrap().len() > 500,
                "expected non-empty mov for {kind:?}"
            );
            assert!(rendered.width.is_multiple_of(2) && rendered.height.is_multiple_of(2));
        }
    }
}
