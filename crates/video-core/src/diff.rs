use crate::schema::{
    DiffHunk, DiffHunkKind, DiffHunkStatus, Project, StylePatch, TimeRange, Timeline, TimelineDiff,
};
use anyhow::{anyhow, Result};

/// Compute a visual TimelineDiff between a base timeline and a proposed timeline.
pub fn compute_timeline_diff(
    diff_id: impl Into<String>,
    prompt: impl Into<String>,
    base: &Timeline,
    proposed: &Timeline,
) -> TimelineDiff {
    let mut hunks: Vec<DiffHunk> = Vec::new();
    let mut seq = 1usize;

    // 1. Video clip removals & modifications
    for old_clip in &base.video_clips {
        match proposed.video_clips.iter().find(|c| c.id == old_clip.id) {
            None => {
                hunks.push(DiffHunk {
                    id: format!("hunk-{seq:02}"),
                    kind: DiffHunkKind::RemoveClip,
                    summary: format!("Remove clip '{}'", clip_label(old_clip)),
                    reason: "Trimmed or replaced in proposed cut".to_string(),
                    time_range: TimeRange {
                        start: old_clip.timeline_start,
                        end: old_clip.timeline_start + old_clip.duration,
                    },
                    status: DiffHunkStatus::Pending,
                    target_id: Some(old_clip.id.clone()),
                    before_clip: Some(old_clip.clone()),
                    after_clip: None,
                    after_overlay: None,
                    after_audio: None,
                    after_style: None,
                });
                seq += 1;
            }
            Some(new_clip) if new_clip != old_clip => {
                hunks.push(DiffHunk {
                    id: format!("hunk-{seq:02}"),
                    kind: DiffHunkKind::ModifyClip,
                    summary: format!(
                        "Update '{}' ({:.1}s -> {:.1}s)",
                        clip_label(new_clip),
                        old_clip.duration,
                        new_clip.duration
                    ),
                    reason: "Adjusted timing, motion, or asset selection".to_string(),
                    time_range: TimeRange {
                        start: new_clip.timeline_start.min(old_clip.timeline_start),
                        end: (new_clip.timeline_start + new_clip.duration)
                            .max(old_clip.timeline_start + old_clip.duration),
                    },
                    status: DiffHunkStatus::Pending,
                    target_id: Some(old_clip.id.clone()),
                    before_clip: Some(old_clip.clone()),
                    after_clip: Some(new_clip.clone()),
                    after_overlay: None,
                    after_audio: None,
                    after_style: None,
                });
                seq += 1;
            }
            _ => {}
        }
    }

    // 2. Video clip additions
    for new_clip in &proposed.video_clips {
        if !base.video_clips.iter().any(|c| c.id == new_clip.id) {
            hunks.push(DiffHunk {
                id: format!("hunk-{seq:02}"),
                kind: DiffHunkKind::AddClip,
                summary: format!(
                    "Add '{}' ({:.1}s @ {:.1}s)",
                    clip_label(new_clip),
                    new_clip.duration,
                    new_clip.timeline_start
                ),
                reason: "Added by agent assembly".to_string(),
                time_range: TimeRange {
                    start: new_clip.timeline_start,
                    end: new_clip.timeline_start + new_clip.duration,
                },
                status: DiffHunkStatus::Pending,
                target_id: Some(new_clip.id.clone()),
                before_clip: None,
                after_clip: Some(new_clip.clone()),
                after_overlay: None,
                after_audio: None,
                after_style: None,
            });
            seq += 1;
        }
    }

    // 3. Overlay additions & removals
    for old_ov in &base.overlays {
        if !proposed.overlays.iter().any(|o| o.id == old_ov.id) {
            hunks.push(DiffHunk {
                id: format!("hunk-{seq:02}"),
                kind: DiffHunkKind::RemoveOverlay,
                summary: format!("Remove overlay '{}'", old_ov.text),
                reason: "Overlay removed".to_string(),
                time_range: TimeRange {
                    start: old_ov.timeline_start,
                    end: old_ov.timeline_start + old_ov.duration,
                },
                status: DiffHunkStatus::Pending,
                target_id: Some(old_ov.id.clone()),
                before_clip: None,
                after_clip: None,
                after_overlay: None,
                after_audio: None,
                after_style: None,
            });
            seq += 1;
        }
    }
    for new_ov in &proposed.overlays {
        if base.overlays.iter().find(|o| o.id == new_ov.id) != Some(new_ov) {
            let label = if new_ov.text.trim().is_empty() {
                format!("{:?}", new_ov.kind)
            } else {
                new_ov.text.clone()
            };
            hunks.push(DiffHunk {
                id: format!("hunk-{seq:02}"),
                kind: DiffHunkKind::AddOverlay,
                summary: format!("Add overlay '{label}'"),
                reason: "Styled title/caption overlay".to_string(),
                time_range: TimeRange {
                    start: new_ov.timeline_start,
                    end: new_ov.timeline_start + new_ov.duration,
                },
                status: DiffHunkStatus::Pending,
                target_id: Some(new_ov.id.clone()),
                before_clip: None,
                after_clip: None,
                after_overlay: Some(new_ov.clone()),
                after_audio: None,
                after_style: None,
            });
            seq += 1;
        }
    }

    // 4. Audio removals / additions / updates
    for old_au in &base.audio_clips {
        if !proposed.audio_clips.iter().any(|a| a.id == old_au.id) {
            hunks.push(DiffHunk {
                id: format!("hunk-{seq:02}"),
                kind: DiffHunkKind::RemoveAudio,
                summary: format!("Remove audio track '{}'", old_au.asset_id),
                reason: "Soundtrack removed".to_string(),
                time_range: TimeRange {
                    start: old_au.timeline_start,
                    end: old_au.timeline_start + old_au.duration,
                },
                status: DiffHunkStatus::Pending,
                target_id: Some(old_au.id.clone()),
                before_clip: None,
                after_clip: None,
                after_overlay: None,
                after_audio: None,
                after_style: None,
            });
            seq += 1;
        }
    }
    for new_au in &proposed.audio_clips {
        if base.audio_clips.iter().find(|a| a.id == new_au.id) != Some(new_au) {
            hunks.push(DiffHunk {
                id: format!("hunk-{seq:02}"),
                kind: DiffHunkKind::ModifyAudio,
                summary: format!("Update audio track '{}'", new_au.asset_id),
                reason: "Audio timing, ducking, or fade update".to_string(),
                time_range: TimeRange {
                    start: new_au.timeline_start,
                    end: new_au.timeline_start + new_au.duration,
                },
                status: DiffHunkStatus::Pending,
                target_id: Some(new_au.id.clone()),
                before_clip: None,
                after_clip: None,
                after_overlay: None,
                after_audio: Some(new_au.clone()),
                after_style: None,
            });
            seq += 1;
        }
    }

    // 5. Timeline-level style / aspect changes
    let mut style_changes: Vec<String> = Vec::new();
    let mut patch = StylePatch::default();
    if proposed.width != base.width || proposed.height != base.height {
        patch.width = Some(proposed.width);
        patch.height = Some(proposed.height);
        style_changes.push(format!("{}x{}", proposed.width, proposed.height));
    }
    if proposed.fps != base.fps {
        patch.fps = Some(proposed.fps);
        style_changes.push(format!("{}fps", proposed.fps));
    }
    if proposed.color_look != base.color_look {
        patch.color_look = Some(proposed.color_look);
        style_changes.push(format!("{:?}", proposed.color_look));
    }
    if proposed.lut_preset != base.lut_preset {
        patch.lut_preset = Some(proposed.lut_preset);
        style_changes.push(format!("LUT {:?}", proposed.lut_preset));
    }
    if proposed.lut_path != base.lut_path {
        patch.lut_path = Some(proposed.lut_path.clone().unwrap_or_default());
        style_changes.push(if proposed.lut_path.is_some() {
            "custom LUT".to_string()
        } else {
            "clear custom LUT".to_string()
        });
    }
    if proposed.letterbox != base.letterbox {
        patch.letterbox = Some(proposed.letterbox);
        style_changes.push(if proposed.letterbox {
            "2.39:1 on".to_string()
        } else {
            "2.39:1 off".to_string()
        });
    }
    if proposed.vignette != base.vignette {
        patch.vignette = Some(proposed.vignette);
        style_changes.push(if proposed.vignette {
            "vignette on".to_string()
        } else {
            "vignette off".to_string()
        });
    }
    if (proposed.film_grain - base.film_grain).abs() > 0.01 {
        patch.film_grain = Some(proposed.film_grain);
        style_changes.push(format!("grain {:.2}", proposed.film_grain));
    }
    if proposed.chapter_bar != base.chapter_bar {
        patch.chapter_bar = Some(proposed.chapter_bar);
        style_changes.push(if proposed.chapter_bar {
            "chapter bar on".to_string()
        } else {
            "chapter bar off".to_string()
        });
    }
    if proposed.sound_fx != base.sound_fx {
        patch.sound_fx = Some(proposed.sound_fx);
        style_changes.push(if proposed.sound_fx {
            "SFX on".to_string()
        } else {
            "SFX off".to_string()
        });
    }
    if proposed.voice_enhance != base.voice_enhance {
        patch.voice_enhance = Some(proposed.voice_enhance);
        style_changes.push(if proposed.voice_enhance {
            "voice EQ on".to_string()
        } else {
            "voice EQ off".to_string()
        });
    }
    if proposed.track_states != base.track_states {
        patch.track_states = Some(proposed.track_states.clone());
        style_changes.push("track mute/lock".to_string());
    }
    if proposed.markers != base.markers {
        patch.markers = Some(proposed.markers.clone());
        style_changes.push(format!("markers ({})", proposed.markers.len()));
    }
    if !style_changes.is_empty() {
        hunks.push(DiffHunk {
            id: format!("hunk-{seq:02}"),
            kind: DiffHunkKind::ModifyStyle,
            summary: format!("Style: {}", style_changes.join(", ")),
            reason: "Global look, framing, or finishing change".to_string(),
            time_range: TimeRange {
                start: 0.0,
                end: proposed.total_duration().max(base.total_duration()),
            },
            status: DiffHunkStatus::Pending,
            target_id: Some("style".to_string()),
            before_clip: None,
            after_clip: None,
            after_overlay: None,
            after_audio: None,
            after_style: Some(patch),
        });
    }

    TimelineDiff {
        id: diff_id.into(),
        prompt: prompt.into(),
        base_branch: base.name.clone(),
        hunks,
    }
}

/// Apply all Accepted (and optionally Pending, for live After preview) hunks onto a base timeline.
pub fn materialize_diff(
    base: &Timeline,
    diff: &TimelineDiff,
    include_pending: bool,
) -> Timeline {
    let mut out = base.clone();

    for hunk in &diff.hunks {
        let should_apply = match hunk.status {
            DiffHunkStatus::Accepted => true,
            DiffHunkStatus::Pending => include_pending,
            DiffHunkStatus::Rejected => false,
        };
        if !should_apply {
            continue;
        }
        match hunk.kind {
            DiffHunkKind::RemoveClip => {
                if let Some(tid) = &hunk.target_id {
                    out.video_clips.retain(|c| &c.id != tid);
                }
            }
            DiffHunkKind::AddClip => {
                if let Some(clip) = &hunk.after_clip {
                    out.video_clips.retain(|c| c.id != clip.id);
                    out.video_clips.push(clip.clone());
                }
            }
            DiffHunkKind::ModifyClip => {
                if let Some(clip) = &hunk.after_clip {
                    if let Some(slot) = out.video_clips.iter_mut().find(|c| c.id == clip.id) {
                        *slot = clip.clone();
                    } else {
                        out.video_clips.push(clip.clone());
                    }
                }
            }
            DiffHunkKind::RemoveOverlay => {
                if let Some(tid) = &hunk.target_id {
                    out.overlays.retain(|o| &o.id != tid);
                }
            }
            DiffHunkKind::AddOverlay => {
                if let Some(ov) = &hunk.after_overlay {
                    out.overlays.retain(|o| o.id != ov.id);
                    out.overlays.push(ov.clone());
                }
            }
            DiffHunkKind::RemoveAudio => {
                if let Some(tid) = &hunk.target_id {
                    out.audio_clips.retain(|a| &a.id != tid);
                }
            }
            DiffHunkKind::ModifyAudio => {
                if let Some(au) = &hunk.after_audio {
                    out.audio_clips.retain(|a| a.id != au.id);
                    out.audio_clips.push(au.clone());
                }
            }
            DiffHunkKind::ModifyStyle => {
                if let Some(st) = &hunk.after_style {
                    if let Some(w) = st.width {
                        out.width = w;
                    }
                    if let Some(h) = st.height {
                        out.height = h;
                    }
                    if let Some(fps) = st.fps {
                        out.fps = fps;
                    }
                    if let Some(look) = st.color_look {
                        out.color_look = look;
                    }
                    if let Some(lut) = st.lut_preset {
                        out.lut_preset = lut;
                    }
                    if let Some(lp) = &st.lut_path {
                        out.lut_path = if lp.is_empty() { None } else { Some(lp.clone()) };
                    }
                    if let Some(lb) = st.letterbox {
                        out.letterbox = lb;
                    }
                    if let Some(vig) = st.vignette {
                        out.vignette = vig;
                    }
                    if let Some(fg) = st.film_grain {
                        out.film_grain = fg;
                    }
                    if let Some(cb) = st.chapter_bar {
                        out.chapter_bar = cb;
                    }
                    if let Some(sfx) = st.sound_fx {
                        out.sound_fx = sfx;
                    }
                    if let Some(ve) = st.voice_enhance {
                        out.voice_enhance = ve;
                    }
                    if let Some(ts) = &st.track_states {
                        out.track_states = ts.clone();
                    }
                    if let Some(ms) = &st.markers {
                        out.markers = ms.clone();
                    }
                }
            }
        }
    }

    out.video_clips.sort_by(|a, b| {
        a.track
            .cmp(&b.track)
            .then_with(|| a.timeline_start.total_cmp(&b.timeline_start))
    });
    out.overlays
        .sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));
    out.audio_clips
        .sort_by(|a, b| a.timeline_start.total_cmp(&b.timeline_start));

    out
}

/// Commit accepted hunks from pending_diff into the active branch and clear resolved diff.
pub fn commit_pending_diff(project: &mut Project) -> Result<usize> {
    let diff = project
        .pending_diff
        .take()
        .ok_or_else(|| anyhow!("No pending diff to commit"))?;
    if diff.base_branch != project.active_branch {
        let target_branch = diff.base_branch.clone();
        project.pending_diff = Some(diff);
        return Err(anyhow!(
            "Cannot commit pending diff for branch '{target_branch}' while active branch is '{}'",
            project.active_branch
        ));
    }
    let Some(base) = project.active_timeline() else {
        project.pending_diff = Some(diff);
        return Err(anyhow!("Missing active branch '{}'", project.active_branch));
    };
    let accepted_count = diff
        .hunks
        .iter()
        .filter(|h| h.status == DiffHunkStatus::Accepted)
        .count();
    let updated = materialize_diff(base, &diff, false);
    if let Some(slot) = project.active_timeline_mut() {
        *slot = updated;
    }
    Ok(accepted_count)
}

/// Create a new timeline branch from the active branch (zero media duplication).
pub fn create_branch(
    project: &mut Project,
    new_name: impl Into<String>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<()> {
    let new_name = new_name.into();
    if project.branches.contains_key(&new_name) {
        return Err(anyhow!("Branch '{new_name}' already exists"));
    }
    let mut cloned = project
        .active_timeline()
        .ok_or_else(|| anyhow!("Missing active branch"))?
        .clone();
    cloned.id = format!("tl-{new_name}");
    cloned.name = new_name.clone();
    if let Some(w) = width {
        cloned.width = w;
    }
    if let Some(h) = height {
        cloned.height = h;
    }
    project.branches.insert(new_name.clone(), cloned);
    project.active_branch = new_name;
    project.pending_diff = None;
    Ok(())
}

fn clip_label(c: &crate::schema::VideoClip) -> &str {
    if c.label.is_empty() {
        &c.asset_id
    } else {
        &c.label
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{ColorGrade, MotionSpec, TransitionKind, VideoClip};

    fn sample_clip(id: &str, asset: &str, start: f64, dur: f64) -> VideoClip {
        VideoClip {
            id: id.to_string(),
            asset_id: asset.to_string(),
            track: 1,
            timeline_start: start,
            duration: dur,
            source_in: 0.0,
            motion: MotionSpec::default(),
            transition_in: TransitionKind::Cut,
            transition_sec: 0.0,
            color: ColorGrade::default(),
            speed: 1.0,
            volume: 1.0,
            label: asset.to_string(),
            alternatives: vec![],
            reverse: false,
            flip_h: false,
            blur: 0.0,
            freeze_frame: false,
            layout: crate::schema::ClipLayout::Full,
            camera_shake: 0.0,
            rgb_glitch: 0.0,
            light_leak: false,
            zoom_punch: false,
            j_cut_sec: 0.0,
            ..VideoClip::default()
        }
    }

    #[test]
    fn diff_and_selective_accept_reject() {
        let mut base = Timeline::new("main", 1920, 1080, 30);
        base.video_clips.push(sample_clip("c1", "m01", 0.0, 3.0));
        base.video_clips.push(sample_clip("c2", "m02", 3.0, 3.0));

        let mut proposed = base.clone();
        proposed.video_clips[0].duration = 2.5;
        proposed.video_clips.remove(1);
        proposed.video_clips.push(sample_clip("c3", "m03", 2.5, 4.0));

        let mut diff = compute_timeline_diff("d1", "Tighten cut", &base, &proposed);
        assert_eq!(diff.hunks.len(), 3);

        // Preview with pending matches proposed
        let after = materialize_diff(&base, &diff, true);
        assert_eq!(after.video_clips.len(), 2);
        assert_eq!(after.video_clips[0].duration, 2.5);
        assert_eq!(after.video_clips[1].id, "c3");

        // Reject removal of c2, accept modify c1 and add c3
        for h in &mut diff.hunks {
            if h.kind == DiffHunkKind::RemoveClip {
                h.status = DiffHunkStatus::Rejected;
            } else {
                h.status = DiffHunkStatus::Accepted;
            }
        }
        let selective = materialize_diff(&base, &diff, false);
        assert_eq!(selective.video_clips.len(), 3);
        assert_eq!(selective.video_clips[0].duration, 2.5);
    }

    #[test]
    fn diff_modify_style_roundtrip() {
        use crate::schema::ColorLook;
        let base = Timeline::new("main", 1920, 1080, 30);
        let mut proposed = base.clone();
        proposed.width = 1080;
        proposed.height = 1920;
        proposed.color_look = ColorLook::NoirBw;
        proposed.letterbox = true;
        proposed.vignette = true;
        proposed.film_grain = 0.25;
        proposed.chapter_bar = true;

        let diff = compute_timeline_diff("d-style", "Vertical noir cut", &base, &proposed);
        assert_eq!(diff.hunks.len(), 1);
        assert_eq!(diff.hunks[0].kind, DiffHunkKind::ModifyStyle);
        let applied = materialize_diff(&base, &diff, true);
        assert_eq!(applied.width, 1080);
        assert_eq!(applied.height, 1920);
        assert_eq!(applied.color_look, ColorLook::NoirBw);
        assert!(applied.letterbox);
        assert!(applied.vignette);
        assert!(applied.chapter_bar);
        assert!((applied.film_grain - 0.25).abs() < 1e-6);
    }

    #[test]
    fn branch_creation_preserves_original() {
        let mut proj = Project::new("Trip", "/tmp", "/tmp/.vproj");
        proj.active_timeline_mut()
            .unwrap()
            .video_clips
            .push(sample_clip("c1", "m01", 0.0, 3.0));
        create_branch(&mut proj, "shorts-9x16", Some(1080), Some(1920)).unwrap();
        assert_eq!(proj.active_branch, "shorts-9x16");
        assert_eq!(proj.active_timeline().unwrap().width, 1080);
        assert_eq!(proj.branches["main"].width, 1920);
    }

    #[test]
    fn diff_clearing_custom_lut_path_roundtrips() {
        let mut base = Timeline::new("main", 1920, 1080, 30);
        base.lut_path = Some("film.cube".to_string());

        let mut proposed = base.clone();
        proposed.lut_path = None;

        let diff = compute_timeline_diff("d-clear-lut", "Remove custom LUT", &base, &proposed);
        assert_eq!(diff.hunks.len(), 1);
        assert_eq!(diff.hunks[0].kind, DiffHunkKind::ModifyStyle);
        assert_eq!(
            diff.hunks[0]
                .after_style
                .as_ref()
                .and_then(|s| s.lut_path.as_deref()),
            Some(""),
            "clearing lut_path must emit the empty-string clear sentinel"
        );

        let applied = materialize_diff(&base, &diff, true);
        assert_eq!(applied.lut_path, None);

        // Also verify setting a custom LUT from None -> Some works
        let mut with_lut = applied.clone();
        with_lut.lut_path = Some("kodak.cube".to_string());
        let set_diff = compute_timeline_diff("d-set-lut", "Apply custom LUT", &applied, &with_lut);
        let reapplied = materialize_diff(&applied, &set_diff, true);
        assert_eq!(reapplied.lut_path.as_deref(), Some("kodak.cube"));
    }

    #[test]
    fn commit_pending_diff_rejects_branch_mismatch_and_create_branch_clears_pending() {
        let mut proj = Project::new("Trip", "/tmp", "/tmp/.vproj");
        proj.active_timeline_mut()
            .unwrap()
            .video_clips
            .push(sample_clip("c1", "m01", 0.0, 3.0));

        let base = proj.active_timeline().unwrap().clone();
        let mut proposed = base.clone();
        proposed.video_clips.push(sample_clip("c2", "m02", 3.0, 4.0));
        let mut diff = compute_timeline_diff("d-branch", "Add clip on main", &base, &proposed);
        for h in &mut diff.hunks {
            h.status = DiffHunkStatus::Accepted;
        }
        proj.pending_diff = Some(diff.clone());

        // Switching to another branch must prevent committing a diff targeting 'main'
        proj.branches.insert(
            "alt".to_string(),
            Timeline::new("alt", 1080, 1920, 30),
        );
        proj.active_branch = "alt".to_string();

        let err = commit_pending_diff(&mut proj).unwrap_err();
        assert!(
            err.to_string().contains("main") && err.to_string().contains("alt"),
            "unexpected error message: {err}"
        );
        assert!(
            proj.pending_diff.is_some(),
            "pending_diff must be restored when commit fails due to branch mismatch"
        );
        assert!(
            proj.branches["alt"].video_clips.is_empty(),
            "target branch must not be mutated on branch mismatch"
        );

        // Switching back to 'main' allows commit cleanly
        proj.active_branch = "main".to_string();
        assert_eq!(commit_pending_diff(&mut proj).unwrap(), 1);
        assert!(proj.pending_diff.is_none());
        assert_eq!(proj.branches["main"].video_clips.len(), 2);

        // create_branch must clear any stale pending_diff
        proj.pending_diff = Some(diff);
        // Failed duplicate branch creation preserves pending_diff
        assert!(create_branch(&mut proj, "alt", None, None).is_err());
        assert!(proj.pending_diff.is_some());

        create_branch(&mut proj, "shorts-9x16", Some(1080), Some(1920)).unwrap();
        assert_eq!(proj.active_branch, "shorts-9x16");
        assert!(proj.pending_diff.is_none());
    }

    #[test]
    fn diff_and_materialize_cover_overlays_audio_markers_and_commit_error_paths() {
        use crate::schema::{AudioClip, OverlayAnimation, OverlayClip, OverlayKind, TimelineMarker};

        let mut base = Timeline::new("main", 1920, 1080, 30);
        base.video_clips.push(VideoClip {
            id: "c1".into(),
            asset_id: "v1".into(),
            track: 1,
            timeline_start: 0.0,
            duration: 4.0,
            ..VideoClip::default()
        });
        base.overlays.push(OverlayClip {
            id: "ov1".into(),
            kind: OverlayKind::Title,
            timeline_start: 0.0,
            duration: 2.0,
            text: "Old".into(),
            subtext: None,
            x: 0.5,
            y: 0.5,
            font_size: 44,
            color: "#FFFFFF".into(),
            bg_color: "transparent".into(),
            animation: OverlayAnimation::Fade,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });
        base.audio_clips.push(AudioClip {
            id: "au1".into(),
            asset_id: "bgm1".into(),
            track: 2,
            timeline_start: 0.0,
            duration: 8.0,
            source_in: 0.0,
            volume: 0.8,
            fade_in: 0.5,
            fade_out: 0.8,
            duck_under_speech: true,
            volume_keyframes: None,
        });

        // Identical timelines yield empty hunks
        let empty = compute_timeline_diff("d0", "No-op", &base, &base);
        assert!(empty.hunks.is_empty());

        let mut proposed = base.clone();
        proposed.overlays[0].text = "Updated".into();
        proposed.overlays.push(OverlayClip {
            id: "ov2".into(),
            kind: OverlayKind::LowerThird,
            timeline_start: 2.0,
            duration: 2.0,
            text: "Speaker".into(),
            subtext: None,
            x: 0.2,
            y: 0.8,
            font_size: 32,
            color: "#FFFFFF".into(),
            bg_color: "rgba(0,0,0,0.6)".into(),
            animation: OverlayAnimation::SlideUp,
            accent_color: None,
            box_width: None,
            box_height: None,
            render_code: None,
            template_id: None,
            template_props: None,
            ..OverlayClip::default()
        });
        proposed.audio_clips.clear();
        proposed.audio_clips.push(AudioClip {
            id: "au2".into(),
            asset_id: "vo1".into(),
            track: 1,
            timeline_start: 0.5,
            duration: 3.5,
            source_in: 0.0,
            volume: 1.0,
            fade_in: 0.1,
            fade_out: 0.1,
            duck_under_speech: false,
            volume_keyframes: None,
        });
        proposed.voice_enhance = true;
        proposed.sound_fx = true;
        proposed.markers.push(TimelineMarker {
            id: "m1".into(),
            time: 2.0,
            label: "Beat".into(),
            kind: "beat".into(),
        });

        let mut diff = compute_timeline_diff("d1", "Full edit", &base, &proposed);
        assert!(diff.hunks.iter().any(|h| h.kind == DiffHunkKind::AddOverlay));
        assert!(diff.hunks.iter().any(|h| h.kind == DiffHunkKind::RemoveAudio));
        assert!(diff.hunks.iter().any(|h| h.kind == DiffHunkKind::ModifyAudio));
        assert!(diff.hunks.iter().any(|h| h.kind == DiffHunkKind::ModifyStyle));

        // Rejecting all hunks reproduces base cleanly
        let mut rejected = diff.clone();
        for h in &mut rejected.hunks {
            h.status = DiffHunkStatus::Rejected;
        }
        let mat_rej = materialize_diff(&base, &rejected, true);
        assert_eq!(mat_rej.overlays.len(), 1);
        assert_eq!(mat_rej.overlays[0].text, "Old");
        assert_eq!(mat_rej.audio_clips[0].id, "au1");
        assert!(!mat_rej.voice_enhance);

        // Accepting all hunks reproduces proposed
        for h in &mut diff.hunks {
            h.status = DiffHunkStatus::Accepted;
        }
        let mat_acc = materialize_diff(&base, &diff, false);
        assert_eq!(mat_acc.overlays.len(), 2);
        assert_eq!(mat_acc.overlays[0].text, "Updated");
        assert_eq!(mat_acc.audio_clips.len(), 1);
        assert_eq!(mat_acc.audio_clips[0].id, "au2");
        assert!(mat_acc.voice_enhance);
        assert!(mat_acc.sound_fx);
        assert_eq!(mat_acc.markers.len(), 1);

        // commit_pending_diff errors cleanly when pending_diff is None
        let mut proj = Project::new("DiffErr", "/r", "/p");
        assert!(commit_pending_diff(&mut proj).is_err());

        // All-rejected diff commits 0 accepted hunks and clears pending_diff
        proj.branches.insert("main".into(), base);
        proj.pending_diff = Some(rejected);
        assert_eq!(commit_pending_diff(&mut proj).unwrap(), 0);
        assert!(proj.pending_diff.is_none());
    }

    #[test]
    fn style_patch_diffs_and_materializes_fps_changes() {
        let base = Timeline::new("main", 1920, 1080, 30);
        let mut proposed = base.clone();
        proposed.fps = 60;

        let mut diff = compute_timeline_diff("d-fps", "Switch to 60fps", &base, &proposed);
        assert_eq!(diff.hunks.len(), 1);
        assert_eq!(diff.hunks[0].kind, DiffHunkKind::ModifyStyle);
        assert_eq!(diff.hunks[0].after_style.as_ref().and_then(|s| s.fps), Some(60));

        // Rejected keeps 30fps
        let mut rej = diff.clone();
        rej.hunks[0].status = DiffHunkStatus::Rejected;
        assert_eq!(materialize_diff(&base, &rej, true).fps, 30);

        // Accepted applies 60fps
        diff.hunks[0].status = DiffHunkStatus::Accepted;
        assert_eq!(materialize_diff(&base, &diff, false).fps, 60);
    }
}

