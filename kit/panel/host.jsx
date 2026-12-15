// ExtendScript (ES3) side: talks to Premiere. Returns 'OK|...' or 'ERR|CODE' strings;
// the panel translates codes to messages (keeps this file ASCII-only).
// Tested on Premiere Pro CC 2019 (13.1.2).

var SC_TICKS = 254016000000; // ticks per second
// Matches a clip this panel generated as a caption/subtitle picture (current prefix, the
// one used before it was renamed, and the even older .srt-based captions).
var SC_CAP_RE = /^(subs-\d+\.srt|__sc_sub_[0-9a-z_]+\.png|s-\d+\.png)$/;

var sc_tol = 0.05;         // widened to one source frame for low-frame-rate media
function sc_near(a, b) { return Math.abs(a - b) < sc_tol; }

// Premiere floors a requested source time to the source's frame grid, then floors the
// placed clip to the sequence's frame grid. Re-sending a clip's own in/out therefore
// lands one frame earlier every time (measured on 13.1.2: 30 fps media in a 29.97
// sequence). Adding just under one frame of the finer grid makes re-sending a no-op.
function sc_nudge(seq, item) {
  var seqFrame = Number(seq.timebase) / SC_TICKS, srcFrame = 0;
  try { srcFrame = 1 / item.getFootageInterpretation().frameRate; } catch (e) {}
  if (!(srcFrame > 0) || srcFrame > 1) srcFrame = seqFrame;   // audio-only or unknown
  sc_tol = Math.max(0.05, srcFrame * 1.05);
  return Math.max(0, Math.min(seqFrame, srcFrame) - 0.0005);
}

// The selected clip plus its neighbours cut from the same source file that butt
// up against it: the "run". Cutting replaces the whole run, so cuts compose.
var sc_lastRun = null;   // the run sc_run() last resolved from a real selection — see sc_runResume()
function sc_run() {
  var seq = app.project.activeSequence;
  if (!seq) return null;
  var groups = [seq.videoTracks, seq.audioTracks];
  for (var g = 0; g < 2; g++) {
    for (var t = 0; t < groups[g].numTracks; t++) {
      var tr = groups[g][t], n = tr.clips.numItems;
      for (var c = 0; c < n; c++) {
        // a selected caption clip (this panel's own) is never "the video" — skip it so
        // selecting only captions falls through to NO_SELECTION instead of misreading a
        // caption picture's own file as the source media.
        if (!tr.clips[c].isSelected() || (g === 0 && SC_CAP_RE.test(tr.clips[c].name))) continue;
        var item = tr.clips[c].projectItem;
        if (!item) return { seq: seq, clips: [], item: null };
        var a = c, b = c;
        while (a > 0 && tr.clips[a - 1].projectItem && tr.clips[a - 1].projectItem.nodeId === item.nodeId &&
               sc_near(tr.clips[a - 1].end.seconds, tr.clips[a].start.seconds)) a--;
        while (b < n - 1 && tr.clips[b + 1].projectItem && tr.clips[b + 1].projectItem.nodeId === item.nodeId &&
               sc_near(tr.clips[b + 1].start.seconds, tr.clips[b].end.seconds)) b++;
        var clips = [];
        for (var i = a; i <= b; i++) clips.push(tr.clips[i]);
        sc_lastRun = { tr: tr, g: g, t: t, nodeId: item.nodeId };
        return { seq: seq, track: tr, trackIndex: t, firstIndex: a, isVideo: g === 0, other: groups[1 - g], item: item, clips: clips };
      }
    }
  }
  return { seq: seq, clips: [], item: null, none: true };
}

// A full placement is several sc_addSubs() calls spanning minutes, each re-reading the
// selection — one stray click in between would fail the rest with NO_SELECTION and leave
// the caption track half-updated. Follow-up calls therefore reuse the run the first call
// resolved. Only they do: a first call with nothing selected still reports NO_SELECTION, so
// no other command ever acts on a clip the user didn't actually select.
function sc_runResume() {
  var r = sc_run();
  if (!sc_lastRun || !r || (r.item && !r.none)) return r;
  try {
    var tr = sc_lastRun.tr, n = tr.clips.numItems, seq = app.project.activeSequence;
    for (var c = 0; c < n; c++) {
      if (!tr.clips[c].projectItem || tr.clips[c].projectItem.nodeId !== sc_lastRun.nodeId) continue;
      var item = tr.clips[c].projectItem, b = c, i;
      while (b < n - 1 && tr.clips[b + 1].projectItem && tr.clips[b + 1].projectItem.nodeId === item.nodeId &&
             sc_near(tr.clips[b + 1].start.seconds, tr.clips[b].end.seconds)) b++;
      var clips = [];
      for (i = c; i <= b; i++) clips.push(tr.clips[i]);
      return { seq: seq, track: tr, trackIndex: sc_lastRun.t, firstIndex: c, isVideo: sc_lastRun.g === 0,
        other: sc_lastRun.g === 0 ? seq.audioTracks : seq.videoTracks, item: item, clips: clips };
    }
  } catch (eResume) {}
  return r;
}

// Caption clips (this panel's own, by name) currently selected on the timeline — lets the
// panel narrow the Text tab's line list and edits down to just those, on top of whichever
// video run establishes the time base below. Reported as the clip's own [start, end] on the
// timeline (not its name) — the JS side maps that through timelineToSrc() and overlaps it
// against each line's own [start, end], which works regardless of whether a line's picture
// was ever stamped with a placedKey (older, already-placed lines never were).
function sc_selectedCaps(seq) {
  var out = [];
  for (var t = 0; t < seq.videoTracks.numTracks; t++) {
    var cl = seq.videoTracks[t].clips;
    for (var c = 0; c < cl.numItems; c++) {
      if (cl[c].isSelected() && SC_CAP_RE.test(cl[c].name)) out.push(cl[c].start.seconds + ',' + cl[c].end.seconds);
    }
  }
  return out;
}

function sc_seqId(seq) { try { return seq.sequenceID || seq.name || ''; } catch (e) { return ''; } }

// Which sequence is open, so saved cut history can be tied to the right one (the same clip
// can sit in several sequences, each cut its own way). 'OK|<id>'.
function sc_seqKey() {
  try {
    var seq = app.project.activeSequence;
    return seq ? 'OK|' + sc_seqId(seq) : 'ERR|NO_SEQUENCE';
  } catch (e) { return 'ERR|' + e.toString(); }
}

// The last video run sc_run() actually found (pieces + file), kept across calls so that
// selecting ONLY caption clips on the timeline — drag-select, Ctrl+A, shift-click, all of
// which naturally never re-select the underlying video clip too — still has a time base to
// filter against, instead of reading as "nothing selected" and blanking the Text tab.
var sc_lastInfo = null;   // {pieces, file, seqId}
// 'OK|tlStart,tlEnd,srcIn,srcOut;...|capName;...|mediaPath'
function sc_info() {
  try {
    var r = sc_run();
    if (!r) return 'ERR|NO_SEQUENCE';
    var seqId = sc_seqId(r.seq);
    if (sc_lastInfo && sc_lastInfo.seqId !== seqId) sc_lastInfo = null;   // switched sequences
    var caps = sc_selectedCaps(r.seq);
    if (!r.none && r.item) {
      var p = r.item.getMediaPath();
      if (!p) return 'ERR|NO_MEDIA';
      var parts = [];
      for (var i = 0; i < r.clips.length; i++) {
        var c = r.clips[i];
        parts.push([c.start.seconds, c.end.seconds, c.inPoint.seconds, c.outPoint.seconds].join(','));
      }
      sc_lastInfo = { pieces: parts.join(';'), file: p, seqId: seqId };
    }
    if (!sc_lastInfo) return 'ERR|NO_SELECTION';
    return 'OK|' + sc_lastInfo.pieces + '|' + caps.join(';') + '|' + sc_lastInfo.file;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Adobe's docs disagree on whether these take seconds or ticks, so try both
// and trust only a value we can read back. The form that worked is tried first next time.
var sc_form = 0;
function sc_set(item, isIn, sec) {
  for (var k = 0; k < 2; k++) {
    var f = (sc_form + k) % 2, v = f === 0 ? sec : String(Math.round(sec * SC_TICKS));
    try {
      if (isIn) item.setInPoint(v, 4); else item.setOutPoint(v, 4);
      var got = isIn ? item.getInPoint().seconds : item.getOutPoint().seconds;
      if (sc_near(got, sec)) { sc_form = f; return true; }
    } catch (e) {}
  }
  return false;
}

function sc_range(item, a, b) {
  if (sc_set(item, false, b) && sc_set(item, true, a)) return true;   // usual case: 4 calls
  try { item.clearInPoint(); item.clearOutPoint(); } catch (e) {}      // old range was in the way
  return sc_set(item, false, b) && sc_set(item, true, a);
}

function sc_clipAt(track, sec, guess) {
  var cl = track.clips;
  if (guess !== undefined && guess < cl.numItems && sc_near(cl[guess].start.seconds, sec)) return cl[guess];
  for (var c = 0; c < cl.numItems; c++) {
    if (sc_near(cl[c].start.seconds, sec)) return cl[c];
  }
  return null;
}

// Caption clips this panel placed over [start, end]: they no longer match once the
// picture is re-cut, so they are removed. Returns how many were removed.
function sc_dropSubs(seq, start, end) {
  var n = 0;
  for (var t = 0; t < seq.videoTracks.numTracks; t++) {
    var cl = seq.videoTracks[t].clips;
    for (var c = cl.numItems - 1; c >= 0; c--) {
      if (SC_CAP_RE.test(cl[c].name) && cl[c].start.seconds < end - 0.01 && cl[c].end.seconds > start + 0.01) {
        try { cl[c].remove(false, false); n++; } catch (e) {}
      }
    }
  }
  return n;
}

// segs: [[srcIn, srcOut], ...] in source seconds. Replaces the run with those
// pieces laid end to end from the run's start, and leaves the first one selected.
// Returns 'OK|pieces|captionClipsRemoved'.
// ponytail: effects/speed on the original clips are lost, and clips after the run are
// not rippled (a gap is left). Upgrade path: QE razor + ripple delete in place.
function sc_apply(segs, batch) {
  var item = null, oldIn = null, oldOut = null;
  try {
    var r = sc_run();
    if (!r) return 'ERR|NO_SEQUENCE';
    if (r.none || !r.item) return 'ERR|NO_SELECTION';
    item = r.item;
    var start = r.clips[0].start.seconds, runEnd = r.clips[r.clips.length - 1].end.seconds;
    var nudge = sc_nudge(r.seq, item);
    try { oldIn = item.getInPoint().seconds; oldOut = item.getOutPoint().seconds; } catch (e) { return 'ERR|NO_GETPOINT'; }

    // prove we can set source in/out BEFORE touching the timeline
    if (!sc_range(item, segs[0][0] + nudge, segs[0][1] + nudge)) { sc_range(item, oldIn, oldOut); return 'ERR|SETPOINT'; }

    // the run + the linked audio/video partner of each clip in it. Partners are matched
    // by start time against a bucket map built once (one pass over r.clips), instead of
    // a linear scan of r.clips per candidate clip — O(otherClips + runClips) instead of
    // O(otherClips * runClips), which mattered once a clip had been cut into many pieces.
    //
    // What gets collected is track INDICES, never the TrackItem handles: the first removal
    // re-indexes its track and leaves every handle taken beforehand dangling, which kills
    // the whole script at a level try/catch can't catch. It only bites once a run has been
    // cut into enough pieces — exactly what repeated silence cuts produce. Removing high
    // index first means a removal only ever shifts clips already dealt with.
    var i, t, c;
    var startBucket = {};                                // round(start / sc_tol) -> true
    for (i = 0; i < r.clips.length; i++) startBucket[Math.round(r.clips[i].start.seconds / sc_tol)] = true;
    var partners = [];                                   // [{tr: track, idx: [ascending]}]
    for (t = 0; t < r.other.numTracks; t++) {
      var cl = r.other[t].clips, hit = null;
      for (c = 0; c < cl.numItems; c++) {
        if (!cl[c].projectItem || cl[c].projectItem.nodeId !== item.nodeId) continue;
        var bucket = Math.round(cl[c].start.seconds / sc_tol);
        if (!(startBucket[bucket] || startBucket[bucket - 1] || startBucket[bucket + 1])) continue;
        if (!hit) { hit = { tr: r.other[t], idx: [] }; partners.push(hit); }
        hit.idx.push(c);
      }
    }
    try {
      for (i = 0; i < partners.length; i++) {
        for (c = partners[i].idx.length - 1; c >= 0; c--) partners[i].tr.clips[partners[i].idx[c]].remove(false, false);
      }
      for (i = r.firstIndex + r.clips.length - 1; i >= r.firstIndex; i--) r.track.clips[i].remove(false, false);
    } catch (e) { sc_range(item, oldIn, oldOut); return 'ERR|NO_REMOVE'; }

    sc_applyState = { item: item, track: r.track, firstIndex: r.firstIndex, nudge: nudge,
      cursor: start, oldIn: oldIn, oldOut: oldOut, subs: sc_dropSubs(r.seq, start, runEnd) };
    return sc_applyPlace(segs, 0, batch);
  } catch (e) {
    if (item && oldIn !== null) sc_range(item, oldIn, oldOut);
    sc_applyState = null;
    return 'ERR|' + e.toString();
  }
}

// Continuation of a cut whose pieces were too many for one evalScript call — see
// sc_applyPlace(). Only ever reached after sc_apply() answered 'MORE|'.
function sc_applyNext(segs, from, batch) {
  if (!sc_applyState) return 'ERR|NO_STATE';
  return sc_applyPlace(segs, from, batch);
}

// Lays segs[from..] end to end from the cursor the last call left behind. `batch` > 0 stops
// after that many pieces and answers 'MORE|nextIndex' so the panel can come back for the
// rest: thousands of pieces in a single evalScript run long enough for Premiere's own
// watchdog to kill the script mid-cut. A few hundred still go in one pass — splitting those
// would only add round trips to the case that is already fast.
var sc_applyState = null;
function sc_applyPlace(segs, from, batch) {
  var st = sc_applyState;
  try {
    var to = batch > 0 ? Math.min(segs.length, from + batch) : segs.length;
    for (var i = from; i < to; i++) {
      if (!sc_range(st.item, segs[i][0] + st.nudge, segs[i][1] + st.nudge)) { sc_range(st.item, st.oldIn, st.oldOut); sc_applyState = null; return 'ERR|SETPOINT_MID|' + i; }
      st.track.overwriteClip(st.item, st.cursor);
      var placed = sc_clipAt(st.track, st.cursor, st.firstIndex + i);   // clips stay in time order
      if (!placed) { sc_range(st.item, st.oldIn, st.oldOut); sc_applyState = null; return 'ERR|PLACE|' + i; }
      st.cursor = placed.end.seconds;   // Premiere snaps to frames; follow the real end so pieces butt together
    }
    if (to < segs.length) return 'MORE|' + to;
    sc_range(st.item, st.oldIn, st.oldOut);
    // by index, not a handle kept since the first piece was placed: everything laid down
    // after it re-indexed this track.
    try { st.track.clips[st.firstIndex].setSelected(true, true); } catch (eSel) {}
    sc_applyState = null;
    return 'OK|' + segs.length + '|' + st.subs;
  } catch (e) {
    try { sc_range(st.item, st.oldIn, st.oldOut); } catch (e2) {}
    sc_applyState = null;
    return 'ERR|' + e.toString();
  }
}

// Move the playhead to a timeline time (seconds).
function sc_goto(sec) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    seq.setPlayerPosition(String(Math.round(sec * SC_TICKS)));
    return 'OK';
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Where the playhead is right now (seconds), for the Text tab's playback-following
// preview. Returns 'OK|<seconds>'.
function sc_playhead() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    return 'OK|' + Number(seq.getPlayerPosition().ticks) / SC_TICKS;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Frame size of the active sequence: 'OK|width|height'.
function sc_size() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    return 'OK|' + seq.frameSizeHorizontal + '|' + seq.frameSizeVertical;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Captions as one transparent picture per sentence (Premiere 2019 scripts cannot style
// real caption clips). dir holds s-0000.png, s-0001.png, ...; cues[i] = [start, length]
// in seconds from the run's start. They go on the first video track above the run that
// is free over the run, replacing captions placed earlier. Returns 'OK|Vn|count'.
// True when any clip in any sequence of the project still uses an item from `bin`.
function sc_binInUse(bin) {
  var ids = {}, i;
  for (i = 0; i < bin.children.numItems; i++) ids[bin.children[i].nodeId] = true;
  var seqs = app.project.sequences;
  for (var s = 0; s < seqs.numSequences; s++) {
    var groups = [seqs[s].videoTracks, seqs[s].audioTracks];
    for (var g = 0; g < 2; g++) {
      for (var t = 0; t < groups[g].numTracks; t++) {
        var cl = groups[g][t].clips;
        for (var c = 0; c < cl.numItems; c++) {
          try { if (cl[c].projectItem && ids[cl[c].projectItem.nodeId]) return true; } catch (e) {}
        }
      }
    }
  }
  return false;
}

// Appends a line to <dir>\import-log.txt — so one run in Premiere shows exactly what
// importFiles did, without needing a debugger attached to the ExtendScript engine.
function sc_log(dir, msg) {
  try {
    var f = new File(dir + '\\import-log.txt');
    f.open('a');
    f.writeln(new Date().toString() + '  ' + msg);
    f.close();
  } catch (e) {}
}

// names[i] is the filename (inside dir) to place at spans[i] = [start, duration] seconds
// from the run's start — content-hash names from a stable per-clip folder, so a name
// already imported by an earlier call doesn't need re-importing, only the new ones do.
// The bin name is derived from dir too, so it's the same bin every call for this clip:
// reused (not recreated), so we're never asking Premiere to import a file into a second
// bin when it's already linked in the first — that silently drops the import instead of
// duplicating it. Imports happen in small chunks and success is checked by name, not by
// counting bin.children before/after: word-highlight mode can mean hundreds of files in
// one call, and a raw count was wrong whenever Premiere's project panel didn't reflect
// every import before the next line of script ran.
//
// Each new slot is matched against whatever caption clip already sits at (near enough)
// the same position, regardless of index or total count on either side: editing one
// line can change how many word-highlight cues that line alone splits into, which used
// to shift every cue after it out of index alignment and make the whole array look
// different, forcing a full replace on every edit. Matching by position means only the
// slots that actually moved or changed picture are touched; a real re-cut (every
// position shifts) still ends up replacing everything, just through the same per-slot
// path instead of a separate all-or-nothing branch. The match tolerance is sc_tol,
// refreshed here via sc_nudge() for this sequence's actual frame length, instead of a
// flat 0.02s that was tighter than a single frame on anything slower than ~27fps and
// so flagged ordinary frame-snapped positions as "changed" on their own.
//
// ranges, if given ([[start, end], ...] in the same run-relative seconds as spans),
// restricts all of this to those windows: slots outside them are left completely alone
// (not even compared), for "update only the edited lines" — never touches anything else
// regardless of what its hash happens to be.
// Returns 'OK|V<track>|<total>|<clips touched>|<clips that existed before this call>'.
function sc_addSubs(dir, names, spans, ranges, resume) {
  var sc_t0 = new Date().getTime();
  function sc_t() { return (new Date().getTime() - sc_t0) + 'ms'; }
  try {
    var r = resume ? sc_runResume() : sc_run();
    if (!r) return 'ERR|NO_SEQUENCE';
    if (r.none || !r.item) return 'ERR|NO_SELECTION';
    var start = r.clips[0].start.seconds, end = r.clips[r.clips.length - 1].end.seconds, vt = r.seq.videoTracks, t, c, i, j;
    sc_nudge(r.seq, r.item);          // refreshes sc_tol for this sequence's frame length
    var TOL = sc_tol;
    var root = app.project.rootItem, binName = 'Silence Cut subs ' + dir.replace(/[:\\\/]/g, '_').slice(-50), bin = null;
    for (i = 0; i < root.children.numItems; i++) {
      if (root.children[i].type === ProjectItemType.BIN && root.children[i].name === binName) { bin = root.children[i]; break; }
    }
    // any other leftover "Silence Cut subs" bin (a different clip's, or a stray one from
    // before this panel reused bins) that nothing on any timeline still points to can go.
    for (i = root.children.numItems - 1; i >= 0; i--) {
      var ch = root.children[i];
      if (ch !== bin && ch.type === ProjectItemType.BIN && /^Silence Cut subs /.test(ch.name) && !sc_binInUse(ch)) {
        try { ch.deleteBin(); } catch (eDel) {}
      }
    }
    // a track is a candidate if everything overlapping the run is either empty or one of
    // our own caption clips — that's what lets us land on the same track we used before
    // and compare against what's already sitting there, instead of always clearing first.
    for (t = (r.isVideo ? r.trackIndex + 1 : 0); t < vt.numTracks; t++) {
      var clean = true;
      for (c = 0; c < vt[t].clips.numItems; c++) {
        var cl0 = vt[t].clips[c];
        if (cl0.start.seconds < end - 0.01 && cl0.end.seconds > start + 0.01 && !SC_CAP_RE.test(cl0.name)) { clean = false; break; }
      }
      if (clean) break;
    }
    if (t >= vt.numTracks) return 'ERR|NO_FREE_TRACK';

    function within(relSec) {
      if (!ranges) return true;
      for (var k = 0; k < ranges.length; k++) if (relSec >= ranges[k][0] - TOL && relSec < ranges[k][1] + TOL) return true;
      return false;
    }

    var old = [];
    for (c = 0; c < vt[t].clips.numItems; c++) {
      var cl = vt[t].clips[c];
      if (cl.start.seconds < end - 0.01 && cl.end.seconds > start + 0.01 && SC_CAP_RE.test(cl.name)) {
        // the track INDEX, deliberately not the TrackItem: those handles go stale the
        // moment anything is removed from the track, and reaching through a stale one
        // later kills the script at a level try/catch can't catch.
        old.push({ idx: c, startRel: cl.start.seconds - start, dur: cl.end.seconds - cl.start.seconds,
          name: cl.projectItem ? cl.projectItem.name : cl.name });
      }
    }

    // Single forward pass matching new slots to old clips by position: both lists are
    // already chronological (names/spans built in cue order; old built in clip-index
    // order, which Premiere keeps time-sorted), so one shared pointer through `old` that
    // only ever advances replaces what used to be an O(names * old) nested scan.
    var usedOld = {}, plan = [], oldPtr = 0;
    for (i = 0; i < names.length; i++) {
      if (!within(spans[i][0])) { plan.push(null); continue; }   // outside the requested ranges: untouched
      while (oldPtr < old.length && old[oldPtr].startRel < spans[i][0] - TOL) oldPtr++;
      var bestIdx = -1;
      if (oldPtr < old.length && Math.abs(old[oldPtr].startRel - spans[i][0]) <= TOL && Math.abs(old[oldPtr].dur - spans[i][1]) <= TOL) {
        bestIdx = oldPtr;
      }
      if (bestIdx >= 0) { usedOld[bestIdx] = true; oldPtr++; }
      plan.push(bestIdx);
    }
    // An old clip inside the touched area that matched no new slot is a stale leftover (the
    // edit moved or removed that line). Only MARKED here, not removed: every removal shifts
    // the track indices of everything after it, so all of them come off together in one
    // descending pass further down, immediately before placing.
    var kill = [], killCount = 0;
    for (j = 0; j < old.length; j++) {
      kill[j] = !usedOld[j] && within(old[j].startRel);
      if (kill[j]) killCount++;
    }
    sc_log(dir, '[' + sc_t() + '] addSubs: names=' + names.length + ' existingOnTrack=' + old.length + ' ranged=' + !!ranges + ' stale=' + killCount);

    sc_log(dir, 'binName="' + binName + '" binExisted=' + !!bin);
    if (!bin) bin = root.createBin(binName);
    var byName = {};
    for (j = 0; j < bin.children.numItems; j++) byName[bin.children[j].name] = bin.children[j];
    // A bin item can be offline with its file sitting right there: deleting subs/ and
    // answering "Offline All" on Premiere's Link Media prompt does exactly that, and the
    // redraw puts the same filenames back. Nothing below would notice — the name still
    // matches, so the slot counts as already done and the clip stays Media Offline.
    var reonlined = 0;
    for (i = 0; i < names.length; i++) {
      if (!within(spans[i][0])) continue;
      var it = byName[names[i]];
      if (!it) continue;
      try { if (it.isOffline()) { it.refreshMedia(); reonlined++; } } catch (eOff) {}
    }
    if (reonlined) sc_log(dir, 'relink: ' + reonlined + ' offline items refreshed');
    function slotReady(i) { return plan[i] >= 0 && old[plan[i]].name === names[i]; }
    var missing = [];
    for (i = 0; i < names.length; i++) {
      if (plan[i] === null || slotReady(i)) continue;
      if (!byName[names[i]]) missing.push(names[i]);
    }
    sc_log(dir, 'to import=' + missing.length);

    var CHUNK = 150;
    for (i = 0; i < missing.length; i += CHUNK) {
      var batch = missing.slice(i, i + CHUNK), paths = [];
      for (j = 0; j < batch.length; j++) paths.push(dir + '\\' + batch[j]);
      var beforeCount = bin.children.numItems, ok = app.project.importFiles(paths, true, bin, false);
      // importFiles() returns before the project panel has necessarily finished registering
      // every item in a big batch — a single fixed wait (previously 80ms, one shot) was a race
      // that lost more often under load (a big batch, or several chunks back-to-back right
      // after rendering hundreds of PNGs): this was the real cause of "sometimes refuses to
      // import". Poll instead, stopping as soon as the whole batch has actually landed.
      var gotThisChunk = 0, attempt = 0;
      for (attempt = 0; attempt < 15; attempt++) {
        try { $.sleep(100); } catch (eSleep) {}
        byName = {};
        for (j = 0; j < bin.children.numItems; j++) byName[bin.children[j].name] = bin.children[j];
        gotThisChunk = 0;
        for (j = 0; j < batch.length; j++) if (byName[batch[j]]) gotThisChunk++;
        if (gotThisChunk === batch.length) break;
      }
      sc_log(dir, '[' + sc_t() + '] chunk ' + (Math.floor(i / CHUNK) + 1) + ': sent=' + batch.length + ' importFiles()=' + ok +
        ' binCount ' + beforeCount + '->' + bin.children.numItems + ' matchedByName=' + gotThisChunk + '/' + batch.length +
        ' waited=' + ((attempt + 1) * 100) + 'ms');
    }

    var stillMissing = [];
    for (i = 0; i < names.length; i++) {
      if (plan[i] === null || slotReady(i)) continue;
      if (!byName[names[i]]) stillMissing.push(names[i]);
    }
    sc_log(dir, '[' + sc_t() + '] import done: missing=' + stillMissing.length + (stillMissing.length ? ' e.g. ' + stillMissing.slice(0, 5).join(', ') : ' (all placed)'));
    if (stillMissing.length) return 'ERR|SRT_IMPORT|' + stillMissing.length;

    // A slot whose picture changed loses its old clip too. Every removal happens here, in
    // one pass walking the track BACKWARDS so a removal only shifts indices already dealt
    // with — removing per-slot inside the placement loop killed the whole run instead: the
    // first removal invalidated the rest of the indices in `old`, later removals silently
    // failed, and placement went on overwriting slots that were still occupied.
    for (i = 0; i < names.length; i++) {
      if (plan[i] === null || plan[i] < 0 || slotReady(i)) continue;
      if (!kill[plan[i]]) { kill[plan[i]] = true; killCount++; }
    }
    var removed = 0;
    for (j = old.length - 1; j >= 0; j--) {
      if (!kill[j]) continue;
      try { vt[t].clips[old[j].idx].remove(false, false); removed++; } catch (eRm) {}
    }
    sc_log(dir, '[' + sc_t() + '] cleared ' + removed + '/' + killCount + ' old clips');

    var touched = 0;
    for (i = 0; i < names.length; i++) {
      if (plan[i] === null || slotReady(i)) continue;   // outside range, or this slot's picture hasn't changed: leave the clip alone
      var item = byName[names[i]];
      sc_range(item, 0, Math.max(0.1, spans[i][1]));
      vt[t].overwriteClip(item, start + spans[i][0]);
      touched++;
    }
    // Whatever is still on the track that isn't one of this run's own pictures is a leftover
    // the ranges we were handed never covered. The panel deletes unused __sc_sub_*.png files
    // after a full placement, going purely by the name list — so it has to be told when
    // something out there is still using a picture that isn't on that list, or it deletes the
    // file out from under a clip and that clip is Media Offline from then on, permanently.
    var wanted = {}, strays = 0;
    for (i = 0; i < names.length; i++) wanted[names[i]] = true;
    for (c = 0; c < vt[t].clips.numItems; c++) {
      var cl2 = vt[t].clips[c];
      if (cl2.start.seconds < end - 0.01 && cl2.end.seconds > start + 0.01 && SC_CAP_RE.test(cl2.name) &&
        !wanted[cl2.projectItem ? cl2.projectItem.name : cl2.name]) strays++;
    }
    sc_log(dir, '[' + sc_t() + '] placed: touched=' + touched + '/' + names.length + ' strays=' + strays + ' — sc_addSubs total ' + sc_t());
    return 'OK|V' + (t + 1) + '|' + names.length + '|' + touched + '|' + old.length + '|' + strays;
  } catch (e) { sc_log(dir, 'EXCEPTION: ' + e.toString()); return 'ERR|' + e.toString(); }
}

// Every style change renames every picture, so this bin only ever gained items — another
// ~5,000 per round, which is why imports kept getting slower and why Premiere started
// nagging with a Link Media prompt for thousands of items whose files the sweep had quite
// correctly deleted. There's no API to delete a single project item, so the documented route
// is to move them into a throwaway bin and delete that. Only ever called after a FULL
// placement that reported no strays, and it still re-checks the sequence itself first:
// anything any video track actually shows is kept no matter what the name list says.
// Returns 'OK|removed|rescued'.
function sc_purgeSubBin(dir, names) {
  try {
    var root = app.project.rootItem, binName = 'Silence Cut subs ' + dir.replace(/[:\\\/]/g, '_').slice(-50);
    var bin = null, i, j;
    for (i = root.children.numItems - 1; i >= 0; i--) {
      var top = root.children[i];
      if (top.type !== ProjectItemType.BIN) continue;
      if (top.name === binName) bin = top;
      else if (top.name === '__sc_trash') { try { top.deleteBin(); } catch (eOld) {} }   // a purge that died halfway
    }
    if (!bin) return 'OK|0|0';

    var keep = {};
    for (i = 0; i < names.length; i++) keep[names[i]] = true;
    // Whatever is actually on a track outranks the name list, always. This is the guard that
    // makes the purge safe: a picture still showing somewhere never gets deleted, however
    // stale the caller thinks it is.
    var seq = app.project.activeSequence, rescued = 0;
    if (seq) {
      for (i = 0; i < seq.videoTracks.numTracks; i++) {
        var tr = seq.videoTracks[i];
        for (j = 0; j < tr.clips.numItems; j++) {
          var pi = tr.clips[j].projectItem;
          if (pi && !keep[pi.name]) { keep[pi.name] = true; rescued++; }
        }
      }
    }

    // indices, not item handles — same reason as the track clips in sc_addSubs: moving an
    // item out of a bin re-indexes it, and a handle taken beforehand can't be trusted after.
    var killIdx = [];
    for (i = 0; i < bin.children.numItems; i++) {
      var ch = bin.children[i];
      if (ch.type !== ProjectItemType.BIN && /^__sc_sub_/.test(ch.name) && !keep[ch.name]) killIdx.push(i);
    }
    if (!killIdx.length) return 'OK|0|' + rescued;

    var trash = root.createBin('__sc_trash'), moved = 0;
    for (i = killIdx.length - 1; i >= 0; i--) {    // descending: a move only shifts indices already done
      try { bin.children[killIdx[i]].moveBin(trash); moved++; } catch (eMove) {}
    }
    try { trash.deleteBin(); } catch (eDel) { sc_log(dir, 'bin purge: trash bin would not delete'); return 'ERR|TRASH'; }
    sc_log(dir, 'bin purge: removed ' + moved + '/' + killIdx.length + ' old items, kept ' + bin.children.numItems +
      (rescued ? ' (' + rescued + ' kept because a track still uses them)' : ''));
    return 'OK|' + moved + '|' + rescued;
  } catch (e) { sc_log(dir, 'bin purge EXCEPTION: ' + e.toString()); return 'ERR|' + e.toString(); }
}

// True when the ExtendScript Track object reports itself locked. Defensive about whether
// isLocked is a method or a plain boolean, since that varies by Premiere version — and
// about it throwing at all, which some builds do on an unsupported property.
function sc_trackLocked(track) {
  try {
    var locked = (typeof track.isLocked === 'function') ? track.isLocked() : track.isLocked;
    return !!locked;
  } catch (e) { return false; }
}

// Put a sound effect at the playhead, on the first audio track from A2 up that is free
// for its length and not locked. Returns 'OK|An'.
function sc_sfx(path) {
  try {
    if (!app.project.activeSequence) return 'ERR|NO_SEQUENCE';
    var item = sc_item(path);
    if (!item) return 'ERR|IMPORT';
    // sc_item may import the file, and importing has been seen to switch the active
    // sequence/tab on some builds — re-fetch rather than trust the sequence looked up
    // before the import call.
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    try { item.clearInPoint(); item.clearOutPoint(); } catch (e) {}
    var pos = Number(seq.getPlayerPosition().ticks) / SC_TICKS, len = 5;
    try { len = item.getOutPoint().seconds - item.getInPoint().seconds; } catch (e2) {}
    if (!(len > 0)) len = 5;
    for (var t = 1; t < seq.audioTracks.numTracks; t++) {
      var track = seq.audioTracks[t];
      if (sc_trackLocked(track)) continue;
      var cl = track.clips, busy = false;
      for (var c = 0; c < cl.numItems; c++) {
        if (cl[c].start.seconds < pos + len - 0.01 && cl[c].end.seconds > pos + 0.01) { busy = true; break; }
      }
      if (busy) continue;
      var placed = track.overwriteClip(item, pos);
      if (placed === false || !sc_clipAt(track, pos)) continue;   // rejected or silently dropped: try the next track
      return 'OK|A' + (t + 1) + '|' + pos.toFixed(2);
    }
    return 'ERR|NO_FREE_TRACK';
  } catch (e) { return 'ERR|' + e.toString(); }
}

// ---------------------------------------------------------------- feature set 2

// Replace the sequence markers this panel made ("Highlight N") with `list`:
// [[startSec, endSec, name], ...] in timeline seconds.
// This panel's own highlight markers, so the Highlight tab can come back to a list it
// already found instead of making the user search again after a reload. The markers are
// saved with the project, so they outlive the panel. 'OK|start,end;...'
function sc_getMarks() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    var out = [];
    for (var m = seq.markers.getFirstMarker(); m; m = seq.markers.getNextMarker(m)) {
      if (/^Highlight \d+$/.test(m.name)) out.push(m.start.seconds + ',' + m.end.seconds);
    }
    return 'OK|' + out.join(';');
  } catch (e) { return 'ERR|' + e.toString(); }
}

function sc_marks(list) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    // Find one, delete it, start the walk over. Collecting every marker up front and then
    // deleting them one by one reaches through handles taken before the collection changed
    // under them — the same pattern that killed the script outright on track clips. The
    // Markers collection has no index to walk backwards with, so re-walking is the way;
    // there are only ever a handful of these, and the guard stops a runaway loop.
    var mk = seq.markers, m, hit, i, guard = 0;
    while (guard++ < 500) {
      hit = null;
      for (m = mk.getFirstMarker(); m; m = mk.getNextMarker(m)) {
        if (/^Highlight \d+$/.test(m.name)) { hit = m; break; }
      }
      if (!hit) break;
      mk.deleteMarker(hit);
    }
    for (i = 0; i < list.length; i++) {
      m = mk.createMarker(list[i][0]);
      m.name = list[i][2];
      m.end = list[i][1];
    }
    return 'OK|' + list.length;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Motion > Scale of a clip (component/property order is fixed; names are localised).
function sc_motion(clip, n) {
  for (var i = 0; i < clip.components.numItems; i++) {
    if (clip.components[i].matchName === 'AE.ADBE Motion') return clip.components[i].properties[n];
  }
  return null;
}
function sc_scale(clip) { return sc_motion(clip, 1); }

// A scale property's resting value: its first keyframe when it is animated.
function sc_base(p) {
  try { if (p.isTimeVarying()) return p.getValueAtKey(p.getKeys()[0]); } catch (e) {}
  return p.getValue();
}

// Multiply a property by f, keyframes included.
function sc_mul(p, f) {
  var ks = null;
  try { if (p.isTimeVarying()) ks = p.getKeys(); } catch (e) {}
  if (!ks || !ks.length) { p.setValue(p.getValue() * f, true); return; }
  for (var i = 0; i < ks.length; i++) p.setValueAtKey(ks[i], p.getValueAtKey(ks[i]) * f, true);
}

// True when a track has nothing between a and b (seconds).
function sc_free(track, a, b) {
  for (var c = 0; c < track.clips.numItems; c++) {
    if (track.clips[c].start.seconds < b - 0.01 && track.clips[c].end.seconds > a + 0.01) return false;
  }
  return true;
}

// Punch in on every second piece of the run so jump cuts read as camera changes; with
// slow, every piece instead creeps from its normal size to pct over its length.
// pct = 100 clears it. Sizes are relative to the first piece, which is never zoomed,
// so footage the user already scaled to fit the frame keeps that size.
// Returns 'OK|piecesZoomed'.
function sc_zoom(pct, slow) {
  try {
    var r = sc_run();
    if (!r) return 'ERR|NO_SEQUENCE';
    if (r.none || !r.item) return 'ERR|NO_SELECTION';
    if (!r.isVideo) return 'ERR|NOT_VIDEO';
    var n = 0, first = sc_scale(r.clips[0]), base = first ? sc_base(first) : 100;
    for (var i = 0; i < r.clips.length; i++) {
      var sc = sc_scale(r.clips[i]), on = pct !== 100 && (slow || i % 2);
      if (!sc) continue;
      try { sc.setTimeVarying(false); } catch (e1) {}
      sc.setValue(on && !slow ? base * pct / 100 : base, true);
      if (on && slow) {                                      // keyframe times are in source seconds
        var a = r.clips[i].inPoint.seconds, b = r.clips[i].outPoint.seconds;
        sc.setTimeVarying(true);
        sc.addKey(a); sc.setValueAtKey(a, base, true);
        sc.addKey(b); sc.setValueAtKey(b, base * pct / 100, true);
      }
      if (on) n++;
    }
    return 'OK|' + n;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Copy seconds [a, b] of the active sequence into a 1080x1920 one of its own, scaled
// to fill the height, and open it. (Only that range is copied: rendering a range that
// starts late in a long sequence was measured at six times slower than the same range
// in a short one.) srcH = pixel height of the selected
// clip's file: its pieces are sized from that, so they fill the frame even when the
// footage is smaller or larger than the sequence. srcW and fx (0 = left edge of the
// picture, 1 = right) say which part of it to keep in view. Captions are shrunk to the
// new width. Returns 'OK|name|id of the sequence it was copied from'.
// ponytail: fx is chosen by the user; finding the speaker's face needs a detector.
// Project items as they stand, and the one that appeared since. This panel's own caption
// bins are skipped: they hold thousands of pictures, never a sequence, and walking them
// would make this slow for nothing.
function sc_itemIds(node, out, depth) {
  for (var i = 0; i < node.children.numItems; i++) {
    var ch = node.children[i];
    if (ch.type === ProjectItemType.BIN) {
      if (depth < 3 && !/^Silence Cut /.test(ch.name)) sc_itemIds(ch, out, depth + 1);
      continue;
    }
    try { out[ch.nodeId] = true; } catch (e) {}
  }
  return out;
}
function sc_findNewItem(node, before, depth) {
  for (var i = 0; i < node.children.numItems; i++) {
    var ch = node.children[i];
    if (ch.type === ProjectItemType.BIN) {
      if (depth < 3 && !/^Silence Cut /.test(ch.name)) {
        var hit = sc_findNewItem(ch, before, depth + 1);
        if (hit) return hit;
      }
      continue;
    }
    try { if (!before[ch.nodeId]) return ch; } catch (e) {}
  }
  return null;
}

function sc_vertical(a, b, name, srcH, srcW, fx) {
  try {
    var p = app.project, s = p.activeSequence;
    if (!s) return 'ERR|NO_SEQUENCE';
    var H = Number(s.frameSizeVertical), W = Number(s.frameSizeHorizontal);
    if (Number(s.frameSizeHorizontal) <= H) return 'ERR|ALREADY_VERTICAL';
    var r = sc_run(), id = r && r.item ? r.item.nodeId : null, base = 100;
    if (id && r.isVideo && sc_scale(r.clips[0])) base = sc_base(sc_scale(r.clips[0]));
    var had = {}, ns = null, q;                             // the copy is not always last in the list
    for (q = 0; q < p.sequences.numSequences; q++) had[p.sequences[q].sequenceID] = true;
    var before = sc_itemIds(p.rootItem, {}, 0);             // to spot the project item it adds
    var oi = Number(s.getInPoint()), oo = Number(s.getOutPoint());
    // start just past a frame boundary: from anywhere else the copy begins one frame
    // late and the render opens on a black frame (measured on 13.1.2)
    var tb = Number(s.timebase), a1 = Math.ceil(a * SC_TICKS / tb) * tb / SC_TICKS + 0.001;
    s.setInPoint(a1); s.setOutPoint(b);
    var made = null;
    try { made = s.createSubsequence(true); } catch (eSub) { made = null; }   // true: every track, not just targeted ones
    s.setInPoint(oi >= 0 ? oi : 0); s.setOutPoint(oo >= 0 ? oo : Number(s.end) / SC_TICKS);
    try { if (made && made.sequenceID) ns = made; } catch (eMade) {}
    if (!ns) for (q = 0; q < p.sequences.numSequences; q++) if (!had[p.sequences[q].sequenceID]) ns = p.sequences[q];
    if (!ns) return 'ERR|CLONE';
    ns.name = name;
    var st = ns.getSettings();
    st.videoFrameWidth = 1080; st.videoFrameHeight = 1920;
    st.previewFrameWidth = 1080; st.previewFrameHeight = 1920;
    try { ns.setSettings(st); } catch (eSet) {}
    for (var t = 0; t < ns.videoTracks.numTracks; t++) {
      var cl = ns.videoTracks[t].clips;
      for (var c = 0; c < cl.numItems; c++) {
        var sc = sc_scale(cl[c]);
        if (!sc) continue;
        // this panel's caption pictures are as wide as the old frame: shrink them to fit
        if (/^(__sc_sub_[0-9a-z_]+\.png|s-\d+\.png)$/.test(cl[c].name)) { sc.setValue(sc.getValue() * 1080 / W, true); continue; }
        // a logo keeps its size (ponytail: it is not re-positioned for the narrower frame)
        if (/\.(srt|png|jpe?g|gif|psd|tiff?|bmp)$/i.test(cl[c].name)) continue;
        var mine = srcH > 0 && id && cl[c].projectItem && cl[c].projectItem.nodeId === id;
        // mine: fill 1920 from the file's own height, keeping any zoom relative to the first piece
        sc_mul(sc, mine ? 192000 / srcH / base : 1920 / H);
        if (mine && srcW > 0 && fx >= 0) {                   // slide sideways, never past the picture's edge
          var shown = srcW * 1920 / srcH / 1080, lim = Math.max(0, (shown - 1) / 2), dx = (0.5 - fx) * shown;
          var pos = sc_motion(cl[c], 0), pv = pos.getValue();
          pos.setValue([0.5 + Math.max(-lim, Math.min(lim, dx)), pv[1]], true);
        }
      }
    }
    ns.setInPoint(0); ns.setOutPoint(Number(ns.end) / SC_TICKS);

    // Everything below is checked rather than assumed. The first version of this guarded
    // ProjectItem.isSequence() and Project.openSequence() with try/catch and carried on
    // either way — so on a version that has neither, the panel cheerfully reported a
    // vertical sequence that had not moved anywhere and had not opened.
    var binName = 'Silence Cut shorts', bin = null, k, binOk = 0, openOk = 0, vertOk = 0, hasOpen = 0;
    for (k = 0; k < p.rootItem.children.numItems; k++) {
      var ch = p.rootItem.children[k];
      if (ch.type === ProjectItemType.BIN && ch.name === binName) { bin = ch; break; }
    }
    if (!bin) { try { bin = p.rootItem.createBin(binName); } catch (eBin) { bin = null; } }
    // Where createSubsequence puts the copy is Premiere's business, and isSequence() can't
    // be counted on here — so find it as "the project item that wasn't there a moment ago".
    var seqItem = null;
    try { seqItem = ns.projectItem || null; } catch (eProj) { seqItem = null; }
    if (!seqItem) seqItem = sc_findNewItem(p.rootItem, before, 0);
    if (bin && seqItem) {
      try { seqItem.moveBin(bin); } catch (eMove) {}
      for (k = 0; k < bin.children.numItems; k++) if (bin.children[k].name === name) { binOk = 1; break; }
    }
    // setSettings can quietly do nothing: read the frame back rather than trust it, or the
    // "vertical" sequence is a horizontal one that looks identical to the one it came from.
    try { vertOk = Number(ns.frameSizeVertical) > Number(ns.frameSizeHorizontal) ? 1 : 0; } catch (eSize) {}
    // activeSequence alone only marks it current; openSequence is what brings it up in the
    // Timeline panel — when this version has it.
    try { p.activeSequence = ns; } catch (eAct) {}
    try { hasOpen = typeof p.openSequence === 'function' ? 1 : 0; } catch (eHas) {}
    if (hasOpen) { try { p.openSequence(String(ns.sequenceID)); } catch (eOpen) { hasOpen = 0; } }
    try { openOk = String(p.activeSequence.sequenceID) === String(ns.sequenceID) ? 1 : 0; } catch (eRead) {}
    // a1: the panel needs the exact moment this copy starts at to time captions of its own
    // against it (sequence time here is original timeline time minus a1)
    return 'OK|' + name + '|' + s.sequenceID + '|' + a1 + '|' + (binOk ? binName : '') +
      '|' + openOk + '|' + vertOk + '|' + hasOpen;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Render the active sequence (its in/out range if set) to an H.264 .mp4 next to the
// project file, inside Premiere: no Media Encoder needed. Premiere is busy until done.
function sc_export() {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    var preset = app.path + 'MediaIO\\systempresets\\4E49434B_48323634\\01 - Match Source - High bitrate.epr';
    if (!new File(preset).exists) return 'ERR|NO_PRESET';
    var dir = app.project.path;                             // '\\?\C:\...\name.prproj'
    if (dir.indexOf('\\\\?\\') === 0) dir = dir.substr(4);
    dir = dir.substr(0, dir.lastIndexOf('\\'));
    var safe = seq.name.replace(new RegExp('[\\\\/:*?"<>|]+', 'g'), '_');
    var out = dir + '\\' + safe + '-' + new Date().getTime() + '.mp4';
    var res = seq.exportAsMediaDirect(out, preset, 1);     // 1 = in to out
    return res === 'No Error' ? 'OK|' + out : 'ERR|EXPORT|' + res;
  } catch (e) { return 'ERR|' + e.toString(); }
}

function sc_norm(x) { return String(x).replace(new RegExp('/', 'g'), '\\').toLowerCase(); }

// The project item for a file, importing it the first time.
function sc_item(path) {
  var root = app.project.rootItem, i;
  for (i = 0; i < root.children.numItems; i++) {
    try { if (sc_norm(root.children[i].getMediaPath()) === sc_norm(path)) return root.children[i]; } catch (e) {}
  }
  var before = root.children.numItems;
  if (!app.project.importFiles([path], true, root, false) || root.children.numItems <= before) return null;
  return root.children[root.children.numItems - 1];
}

function sc_empty(track) { return track.clips.numItems === 0; }

// Channel furniture. kind: 'intro' (inserted at the start, everything moves right),
// 'outro' (after the last clip), 'music' (first empty audio track, trimmed to the
// sequence), 'logo' (empty video track on top, whole sequence, top-right corner;
// w/h = image size in pixels). Returns 'OK|track'.
function sc_place(kind, path, w, h) {
  var item = null;
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    item = sc_item(path);
    if (!item) return 'ERR|IMPORT';
    var len = Number(seq.end) / SC_TICKS, t;
    try { item.clearInPoint(); item.clearOutPoint(); } catch (e) {}
    if (kind === 'intro') {
      // insertClip moves V1 and its audio only, and 13.1 has no call to shift other
      // clips: captions, logo and music placed earlier would slip out of sync.
      for (t = 1; t < seq.videoTracks.numTracks; t++) if (!sc_empty(seq.videoTracks[t])) return 'ERR|INTRO_FIRST';
      for (t = 1; t < seq.audioTracks.numTracks; t++) if (!sc_empty(seq.audioTracks[t])) return 'ERR|INTRO_FIRST';
      seq.videoTracks[0].insertClip(item, 0);
      return 'OK|V1';
    }
    if (kind === 'outro') { seq.videoTracks[0].overwriteClip(item, len); return 'OK|V1'; }
    if (kind === 'music') {
      for (t = 0; t < seq.audioTracks.numTracks && !sc_empty(seq.audioTracks[t]); t++) {}
      if (t === seq.audioTracks.numTracks) return 'ERR|NO_FREE_TRACK';
      sc_range(item, 0, len);                                // shorter than the sequence: stays whole
      seq.audioTracks[t].overwriteClip(item, 0);
      try { item.clearInPoint(); item.clearOutPoint(); } catch (e) {}
      return 'OK|A' + (t + 1);
    }
    t = seq.videoTracks.numTracks - 1;                       // logo: must sit above everything
    if (!sc_empty(seq.videoTracks[t])) return 'ERR|NO_FREE_TRACK';
    while (t > 0 && sc_empty(seq.videoTracks[t - 1])) t--;
    sc_range(item, 0, len);
    seq.videoTracks[t].overwriteClip(item, 0);
    try { item.clearInPoint(); item.clearOutPoint(); } catch (e) {}
    var clip = seq.videoTracks[t].clips[0], W = Number(seq.frameSizeHorizontal), H = Number(seq.frameSizeVertical);
    var shown = 0.15 * W, margin = 0.03 * W;                 // logo width and gap from the edges, in pixels
    for (var i = 0; i < clip.components.numItems; i++) {
      if (clip.components[i].matchName !== 'AE.ADBE Motion') continue;
      clip.components[i].properties[1].setValue(shown / w * 100, true);
      clip.components[i].properties[0].setValue([(W - margin - shown / 2) / W, (margin + shown * h / w / 2) / H], true);
    }
    return 'OK|V' + (t + 1);
  } catch (e) {
    try { if (item) { item.clearInPoint(); item.clearOutPoint(); } } catch (e2) {}
    return 'ERR|' + e.toString();
  }
}

// ---------------------------------------------------------------- feature set 3

// Open the sequence with this id again (after sc_vertical switched away from it).
function sc_activate(id) {
  try {
    for (var i = 0; i < app.project.sequences.numSequences; i++) {
      if (String(app.project.sequences[i].sequenceID) === String(id)) { app.project.activeSequence = app.project.sequences[i]; return 'OK'; }
    }
    return 'ERR|NO_SEQUENCE';
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Build and export every highlight into its own vertical-sequence .mp4, one call
// instead of three evalScript round trips (vertical, export, activate) per highlight.
// items: [[a,b,name,srcH,srcW,fx], ...], same args sc_vertical takes per highlight.
// Returns 'OK|' + exported paths joined by '|' (paths can't contain '|' on Windows),
// or 'ERR|CODE[|msg]|i' for the highlight that failed (i = its index) — whatever
// exported before it stays on disk and the original sequence is left active.
// What the vertical captions cost once a few shorts have been made: a picture per cue per
// attempt, none of which anything removes. The only safe authority on "still needed" is the
// project itself — every clip sitting on a track of ANY sequence — so that is what gets
// asked, not the name list of whatever happens to be on screen. Items not on any timeline
// are moved to a throwaway bin and deleted with it (there is no API for deleting one item),
// which must happen BEFORE their files go, or Premiere marks them offline on the way out.
// Returns 'OK|removed|kept|name;name;...' — the names still in use, for the panel to keep.
// Undo for a caption placement: take this panel's captions back off the run. Reuses the
// same removal the cut path has always used, so it is already index-safe. Note it clears
// the captions over the run rather than restoring an older set — there is no copy of the
// previous one to put back, and the panel says so when it happens. 'OK|removed'.
function sc_undoSubs() {
  try {
    var r = sc_run();
    if (!r) return 'ERR|NO_SEQUENCE';
    if (r.none || !r.item) return 'ERR|NO_SELECTION';
    var start = r.clips[0].start.seconds, end = r.clips[r.clips.length - 1].end.seconds;
    return 'OK|' + sc_dropSubs(r.seq, start, end);
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Undo for a vertical highlight: delete the sequence it made. Only ever looks inside this
// panel's own shorts bin and only for that exact name, so nothing else can be caught by it.
// The exported .mp4 is left alone — it is a finished file, not part of the project.
function sc_deleteShort(name) {
  try {
    var p = app.project, root = p.rootItem, i, bin = null;
    for (i = 0; i < root.children.numItems; i++) {
      var ch = root.children[i];
      if (ch.type === ProjectItemType.BIN && ch.name === 'Silence Cut shorts') { bin = ch; break; }
    }
    if (!bin) return 'ERR|NOT_FOUND';
    var at = -1;
    for (i = 0; i < bin.children.numItems; i++) if (bin.children[i].name === name) { at = i; break; }
    if (at < 0) return 'ERR|NOT_FOUND';
    var trash = root.createBin('__sc_trash');
    try { bin.children[at].moveBin(trash); } catch (eMove) { try { trash.deleteBin(); } catch (e2) {} return 'ERR|MOVE'; }
    try { trash.deleteBin(); } catch (eDel) { return 'ERR|TRASH'; }
    return 'OK|' + name;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Every caption picture of this panel's that is actually sitting on a track SOMEWHERE in
// the project — across all sequences, not just the open one. The only authority on "still
// needed": a clip's name is its file's name, so this needs no path lookups and stays quick
// even with thousands of captions. 'OK|name;name;...'
function sc_usedCaps() {
  try {
    var p = app.project, seen = {}, out = [], i, t, c;
    for (i = 0; i < p.sequences.numSequences; i++) {
      var sq = p.sequences[i];
      for (t = 0; t < sq.videoTracks.numTracks; t++) {
        var cl = sq.videoTracks[t].clips;
        for (c = 0; c < cl.numItems; c++) {
          var nm = cl[c].name;
          if (/^__sc_v?sub_/.test(nm) && !seen[nm]) { seen[nm] = true; out.push(nm); }
        }
      }
    }
    return 'OK|' + out.join(';');
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Items in one of this panel's own caption bins that no sequence uses. There is no API for
// deleting a single project item, so they go into a throwaway bin which is then deleted.
// Always run this BEFORE deleting the files, or what's left is an offline clip and a Link
// Media prompt. 'OK|removed|kept'.
function sc_purgeBinUnused(dir, kind) {
  try {
    var p = app.project, root = p.rootItem, i;
    var list = sc_usedCaps();
    if (list.indexOf('OK|') !== 0) return list;
    var names = list.substr(3).split(';'), used = {};
    for (i = 0; i < names.length; i++) if (names[i]) used[names[i]] = true;
    var binName = (kind === 'vsubs' ? 'Silence Cut vsubs ' : 'Silence Cut subs ') + dir.replace(/[:\\\/]/g, '_').slice(-50);
    var bin = null;
    for (i = root.children.numItems - 1; i >= 0; i--) {
      var top = root.children[i];
      if (top.type !== ProjectItemType.BIN) continue;
      if (top.name === binName) bin = top;
      else if (top.name === '__sc_trash') { try { top.deleteBin(); } catch (eOld) {} }
    }
    if (!bin) return 'OK|0|0';
    var killIdx = [], kept = 0;
    for (i = 0; i < bin.children.numItems; i++) {
      var ch = bin.children[i];
      if (ch.type === ProjectItemType.BIN || !/^__sc_v?sub_/.test(ch.name)) continue;
      if (used[ch.name]) kept++; else killIdx.push(i);
    }
    var removed = 0;
    if (killIdx.length) {
      var trash = root.createBin('__sc_trash');
      for (i = killIdx.length - 1; i >= 0; i--) {      // descending: a move only shifts what's done
        try { bin.children[killIdx[i]].moveBin(trash); removed++; } catch (eMove) {}
      }
      try { trash.deleteBin(); } catch (eDel) { return 'ERR|TRASH'; }
    }
    sc_log(dir, 'junk purge (' + kind + '): removed ' + removed + ' unused items, kept ' + kept);
    return 'OK|' + removed + '|' + kept;
  } catch (e) { return 'ERR|' + e.toString(); }
}

// Captions drawn for THIS vertical frame, into the vertical sequence that is active now.
// The horizontal ones rode along when the subsequence was made: those come off first, by
// index and back to front, so no removal shifts an index still waiting its turn. Placement
// resumes through `from` the way sc_apply does, so a long highlight can't park Premiere in
// one endless evalScript. Returns 'OK|Vn|placed' or 'MORE|nextIndex'.
var sc_vsubState = null;
function sc_vsubs(dir, names, spans, from, batch) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    var vt = seq.videoTracks, t, c, i, j;
    if (from > 0) {
      if (!sc_vsubState) return 'ERR|NO_STATE';
      return sc_vsubPlace(sc_vsubState, names, spans, from, batch, dir);
    }

    // Take off the horizontal captions that rode along with the subsequence, remembering
    // which track they were on: that track is where ours belong too.
    var capTrack = -1, removed = 0;
    for (t = 0; t < vt.numTracks; t++) {
      var cl = vt[t].clips, kill = [];
      for (c = 0; c < cl.numItems; c++) if (SC_CAP_RE.test(cl[c].name)) kill.push(c);
      if (kill.length && capTrack < 0) capTrack = t;
      for (c = kill.length - 1; c >= 0; c--) { try { cl[kill[c]].remove(false, false); removed++; } catch (eRm) {} }
    }
    var free = capTrack;
    if (free < 1) { for (t = vt.numTracks - 1; t >= 1; t--) if (vt[t].clips.numItems === 0) free = t; }
    if (free < 1) free = vt.numTracks - 1;          // overwriteClip replaces whatever is there
    if (free < 1) return 'ERR|NO_FREE_TRACK';       // nothing above the picture to put them on

    // A hidden track is the one way captions can be placed perfectly and still be invisible,
    // and a subsequence inherits the eye toggle from the sequence it was cut out of — so a
    // caption track switched off back there (while checking something, say) silently
    // swallows everything put here. Switch it back on, and say that we did.
    var wasHidden = 0;
    try { if (vt[free].isMuted()) { wasHidden = 1; vt[free].setMute(0); } } catch (eMute) {}

    // its own bin and its own folder, so the horizontal captions' sweep and bin purge can
    // never reach these and vice versa
    var root = app.project.rootItem, binName = 'Silence Cut vsubs ' + dir.replace(/[:\\\/]/g, '_').slice(-50), bin = null;
    for (i = 0; i < root.children.numItems; i++) {
      if (root.children[i].type === ProjectItemType.BIN && root.children[i].name === binName) { bin = root.children[i]; break; }
    }
    if (!bin) bin = root.createBin(binName);
    var byName = {}, uniq = [], want = {}, missing = [];
    for (j = 0; j < bin.children.numItems; j++) byName[bin.children[j].name] = bin.children[j];
    for (i = 0; i < names.length; i++) if (!want[names[i]]) { want[names[i]] = true; uniq.push(names[i]); }
    for (i = 0; i < uniq.length; i++) if (!byName[uniq[i]]) missing.push(uniq[i]);
    var CHUNK = 150;
    for (i = 0; i < missing.length; i += CHUNK) {
      var part = missing.slice(i, i + CHUNK), paths = [];
      for (j = 0; j < part.length; j++) paths.push(dir + '\\' + part[j]);
      app.project.importFiles(paths, true, bin, false);
      for (var attempt = 0; attempt < 15; attempt++) {
        try { $.sleep(100); } catch (eSleep) {}
        byName = {};
        for (j = 0; j < bin.children.numItems; j++) byName[bin.children[j].name] = bin.children[j];
        var got = 0;
        for (j = 0; j < part.length; j++) if (byName[part[j]]) got++;
        if (got === part.length) break;
      }
    }
    var ready = 0;
    for (i = 0; i < uniq.length; i++) if (byName[uniq[i]]) ready++;
    sc_log(dir, 'vsubs: seq="' + seq.name + '" tracks=' + vt.numTracks + ' capTrack=' + (capTrack + 1) +
      ' removed=' + removed + ' target=V' + (free + 1) + ' wasHidden=' + wasHidden +
      ' cues=' + names.length + ' pictures=' + ready + '/' + uniq.length + ' seqEnd=' + (Number(seq.end) / SC_TICKS).toFixed(2));
    if (!ready) return 'ERR|VSUB_IMPORT';
    sc_vsubState = { track: free, byName: byName, hidden: wasHidden, seq: seq };
    return sc_vsubPlace(sc_vsubState, names, spans, 0, batch, dir);
  } catch (e) { sc_vsubState = null; sc_log(dir, 'vsubs EXCEPTION: ' + e.toString()); return 'ERR|' + e.toString(); }
}
// Counting what the loop did is not proof: the only answer that matters is what ended up on
// the track afterwards, so that is what gets counted and reported.
// 'OK|Vn|onTrack|wasHidden|firstAt|lastEnd|seqEnd'
function sc_vsubPlace(st, names, spans, from, batch, dir) {
  try {
    var track = st.seq.videoTracks[st.track];
    var to = batch > 0 ? Math.min(names.length, from + batch) : names.length, i;
    for (i = from; i < to; i++) {
      var item = st.byName[names[i]];
      if (!item) continue;
      sc_range(item, 0, Math.max(0.1, spans[i][1]));
      try { track.overwriteClip(item, spans[i][0]); } catch (ePlace) {
        sc_log(dir, 'vsubs: overwriteClip failed at cue ' + i + ' t=' + spans[i][0] + ' — ' + ePlace.toString());
      }
    }
    if (to < names.length) return 'MORE|' + to;
    var onTrack = 0, firstAt = -1, lastEnd = 0;
    for (i = 0; i < track.clips.numItems; i++) {
      var cp = track.clips[i];
      if (!/^__sc_vsub_/.test(cp.name)) continue;
      onTrack++;
      if (firstAt < 0) firstAt = cp.start.seconds;
      lastEnd = cp.end.seconds;
    }
    var seqEnd = Number(st.seq.end) / SC_TICKS;
    sc_log(dir, 'vsubs placed: onTrack=' + onTrack + '/' + names.length + ' V' + (st.track + 1) +
      ' from ' + firstAt.toFixed(2) + 's to ' + lastEnd.toFixed(2) + 's (sequence is ' + seqEnd.toFixed(2) + 's)');
    var hidden = st.hidden;
    sc_vsubState = null;
    return 'OK|V' + (st.track + 1) + '|' + onTrack + '|' + hidden + '|' + firstAt.toFixed(2) + '|' +
      lastEnd.toFixed(2) + '|' + seqEnd.toFixed(2);
  } catch (e) { sc_vsubState = null; sc_log(dir, 'vsubs place EXCEPTION: ' + e.toString()); return 'ERR|' + e.toString(); }
}

// Put a picture (a title) at the playhead for secs seconds, on the first video track
// from V2 up that is free there. Returns 'OK|Vn'.
function sc_still(path, secs) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    var item = sc_item(path);
    if (!item) return 'ERR|IMPORT';
    var pos = Number(seq.getPlayerPosition().ticks) / SC_TICKS;
    for (var t = 1; t < seq.videoTracks.numTracks; t++) {
      if (!sc_free(seq.videoTracks[t], pos, pos + secs)) continue;
      sc_range(item, 0, secs);
      seq.videoTracks[t].overwriteClip(item, pos);
      return 'OK|V' + (t + 1);
    }
    return 'ERR|NO_FREE_TRACK';
  } catch (e) { return 'ERR|' + e.toString(); }
}

// The same sound effect on every cut of the selected run, on the first audio track from
// A2 up that is free over the whole run. A run with hundreds of cuts is the same shape of
// problem as the subtitle placer: one evalScript per clip would run long enough for
// Premiere to kill it, so placement resumes in chunks through sc_sfxCutsNext, the same way
// sc_apply/sc_vsubs do. Returns 'OK|An|count|s|e' or 'MORE|nextIndex|total'.
var sc_sfxState = null;
function sc_sfxCuts(path, batch) {
  try {
    var r = sc_run();
    if (!r) return 'ERR|NO_SEQUENCE';
    if (r.none || !r.item) return 'ERR|NO_SELECTION';
    var item = sc_item(path);
    if (!item) return 'ERR|IMPORT';
    // same re-fetch concern as sc_sfx: sc_item's import can switch the active sequence.
    var seq2 = app.project.activeSequence;
    if (!seq2 || String(seq2.sequenceID) !== String(r.seq.sequenceID)) return 'ERR|NO_SEQUENCE';
    try { item.clearInPoint(); item.clearOutPoint(); } catch (e) {}
    var at = r.seq.audioTracks, s = r.clips[0].start.seconds, e2 = r.clips[r.clips.length - 1].end.seconds;
    var track = -1;
    for (var t = 1; t < at.numTracks; t++) { if (!sc_trackLocked(at[t]) && sc_free(at[t], s, e2)) { track = t; break; } }
    if (track < 0) return 'ERR|NO_FREE_TRACK';
    var times = [];
    for (var i = 1; i < r.clips.length; i++) times.push(r.clips[i].start.seconds);
    sc_sfxState = { track: track, item: item, times: times, placed: 0, failed: 0, s: s, e: e2 };
    if (!times.length) return 'OK|A' + (track + 1) + '|0|' + s.toFixed(3) + '|' + e2.toFixed(3) + '|0';
    return sc_sfxCutsNext(path, 0, batch);
  } catch (e3) { sc_sfxState = null; return 'ERR|' + e3.toString(); }
}
function sc_sfxCutsNext(path, from, batch) {
  try {
    if (!sc_sfxState) return 'ERR|NO_STATE';
    var st = sc_sfxState, seq = app.project.activeSequence;
    if (!seq) { sc_sfxState = null; return 'ERR|NO_SEQUENCE'; }
    var track = seq.audioTracks[st.track];
    var to = batch > 0 ? Math.min(st.times.length, from + batch) : st.times.length;
    // Only overwriteClip's own false return is checked here. Verifying each placement by
    // looking the clip up afterwards rescans the whole track, so a 1000-cut run spent its
    // time re-reading clips it had just placed; and a sound effect longer than the gap to
    // the next cut legitimately overwrites its neighbour, so neither a lookup nor a clip
    // count can tell that apart from a failure anyway.
    for (var i = from; i < to; i++) {
      if (track.overwriteClip(st.item, st.times[i]) === false) st.failed++;
      else st.placed++;
    }
    if (to < st.times.length) return 'MORE|' + to + '|' + st.times.length;
    var n = st.placed, trk = st.track, s = st.s, e = st.e, failed = st.failed;
    sc_sfxState = null;
    return 'OK|A' + (trk + 1) + '|' + n + '|' + s.toFixed(3) + '|' + e.toFixed(3) + '|' + failed;
  } catch (e4) { sc_sfxState = null; return 'ERR|' + e4.toString(); }
}
// Undoes sc_sfxCuts: removes just the sfx clips placed on that one track inside [s,e],
// matched by media path (same normalized-path match sc_duck uses), high index to low so no
// removal shifts an index still waiting its turn. Returns 'OK|removed'.
function sc_sfxCutsUndo(path, trackNum, s, e) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    var at = seq.audioTracks, ti = trackNum - 1;
    if (ti < 0 || ti >= at.numTracks) return 'ERR|BAD_TRACK';
    var track = at[ti], want = sc_norm(path), cls = track.clips, kill = [], i;
    for (i = 0; i < cls.numItems; i++) {
      var cl = cls[i], same = false;
      try { same = sc_norm(cl.projectItem.getMediaPath()) === want; } catch (e1) {}
      if (!same) continue;
      var a = cl.start.seconds;
      if (a < s - 0.01 || a > e + 0.01) continue;
      kill.push(i);
    }
    for (i = kill.length - 1; i >= 0; i--) { try { cls[kill[i]].remove(false, false); } catch (eRm) {} }
    return 'OK|' + kill.length;
  } catch (e2) { return 'ERR|' + e2.toString(); }
}

// Turn the music (every timeline clip of the file at path) down by db (a negative number)
// while the selected run plays, with half-second fades; db = 0 puts it back to normal.
// Level 0.5 is 0 dB and the scale is linear (measured on 13.1.2). Returns 'OK|n|fails' for a
// reset, or 'OK|n|fails|s|e' for a dip (s/e are the run range, so the caller can push an undo
// entry without having to re-derive it). One malformed clip (missing components[0], a nested
// sequence, odd channel layout, ...) is caught per-clip so it can't abort the whole sweep —
// fails counts how many were skipped that way.
// s0/e0, if given with db===0, limit the reset to clips overlapping that range only (used by
// undo, so undoing one duck doesn't have to re-scan/re-reset the whole sequence); omit them
// to keep the original full-sequence reset ("reset" button etc.) exactly as it always worked.
// ponytail: one dip over the whole run, not one per pause; add pause ranges if needed.
function sc_duck(path, db, s0, e0) {
  try {
    var seq = app.project.activeSequence;
    if (!seq) return 'ERR|NO_SEQUENCE';
    var s = 0, e = 0, n = 0, fails = 0, low = 0.5 * Math.pow(10, db / 20), want = sc_norm(path);
    var limitReset = false;
    if (db < 0) {
      var r = sc_run();
      if (r.none || !r.item) return 'ERR|NO_SELECTION';
      s = r.clips[0].start.seconds; e = r.clips[r.clips.length - 1].end.seconds;
    } else if (s0 !== undefined && e0 !== undefined) {
      s = s0; e = e0; limitReset = true;
    }
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
      var cls = seq.audioTracks[t].clips;
      for (var c = 0; c < cls.numItems; c++) {
        var cl = cls[c], same = false;
        try { same = sc_norm(cl.projectItem.getMediaPath()) === want; } catch (e1) {}
        if (!same) continue;
        var a = cl.start.seconds, b = cl.end.seconds;
        if (limitReset && (b <= s || a >= e)) continue;   // targeted undo: skip clips outside that range
        try {
          var lv = cl.components[0].properties[1];
          try { lv.setTimeVarying(false); } catch (e2) {}
          lv.setValue(0.5, true);
          n++;
          if (!(db < 0) || b <= s || a >= e) continue;
          var keys = [[a, s <= a ? low : 0.5]];
          if (s > a) { keys.push([Math.max(a + 0.01, s - 0.5), 0.5]); keys.push([s, low]); }
          if (e < b) { keys.push([e, low]); keys.push([Math.min(b - 0.01, e + 0.5), 0.5]); }
          keys.push([b, e >= b ? low : 0.5]);
          lv.setTimeVarying(true);
          for (var k = 0; k < keys.length; k++) {              // keyframe times are in source seconds
            var tm = cl.inPoint.seconds + keys[k][0] - a;
            lv.addKey(tm); lv.setValueAtKey(tm, keys[k][1], true);
          }
        } catch (eClip) { fails++; }
      }
    }
    return db < 0 ? ('OK|' + n + '|' + fails + '|' + s.toFixed(3) + '|' + e.toFixed(3)) : ('OK|' + n + '|' + fails);
  } catch (e3) { return 'ERR|' + e3.toString(); }
}
