// Pure logic: no Premiere, no DOM. Loaded by index.html and by test.js.
// A "piece" is one clip on the timeline: [tlStart, tlEnd, srcIn, srcOut] in seconds.

// Silent stretches in a loudness envelope. `db[i]` is the RMS level (dBFS) of the
// i-th window of `hop` seconds, the first starting at source time `t0`. Returns
// [[start, end], ...] where the level stays under `thr` for at least `minDur`.
// Working from an envelope means thresholds can change without re-reading the file.
function computeSilences(db, hop, t0, thr, minDur) {
  var out = [], start = -1, n = db.length;
  for (var i = 0; i <= n; i++) {
    var quiet = i < n && db[i] < thr;
    if (quiet && start < 0) start = i;
    else if (!quiet && start >= 0) {
      if ((i - start) * hop >= minDur) out.push([t0 + start * hop, t0 + i * hop]);
      start = -1;
    }
  }
  return out;
}

// Parts of the source range [inPt, outPt] to keep after removing `removals`
// ([[start, end], ...] sorted, source seconds). `pad` seconds of each removal are
// kept on both sides so words are not clipped; kept parts shorter than `minKeep`
// (blips between two removals) are dropped.
function keepSegments(inPt, outPt, removals, pad, minKeep) {
  var keep = [], cur = inPt;
  removals.forEach(function (x) {
    var s = x[0] + pad, e = x[1] - pad;
    // Under 0.1s is not worth a cut, and it is what frame snapping leaves at the
    // edges of pieces that were already cut: skipping it makes re-running a no-op.
    if (Math.min(e, outPt) - Math.max(s, inPt) < 0.1) return;
    if (s - cur >= minKeep) keep.push([cur, s]);
    cur = Math.max(cur, e);
  });
  if (outPt - cur >= minKeep) keep.push([cur, outPt]);
  return keep;
}

// Same, applied to every piece already on the timeline, so cuts compose:
// silence cut, then text cut, then silence cut again all work.
function cutPieces(pieces, removals, pad, minKeep) {
  var out = [];
  pieces.forEach(function (p) { out = out.concat(keepSegments(p[2], p[3], removals, pad, minKeep)); });
  return out;
}

// Timeline time of source time t, or null if that moment was cut out.
function srcToTimeline(pieces, t) {
  for (var i = 0; i < pieces.length; i++) {
    if (t >= pieces[i][2] - 0.001 && t <= pieces[i][3] + 0.001) return pieces[i][0] + (t - pieces[i][2]);
  }
  return null;
}

// Does any of [s, e] (source seconds) survive on the timeline?
function overlapsPieces(pieces, s, e) {
  var need = Math.min(0.1, (e - s) / 2); // 0.1s absorbs frame snapping; very short lines still count
  return pieces.some(function (p) { return Math.min(e, p[3]) - Math.max(s, p[2]) > need; });
}

// Source time of timeline time t (inverse of srcToTimeline), or null if t is outside
// every piece — used to find which transcript line is under the playhead.
function timelineToSrc(pieces, t) {
  for (var i = 0; i < pieces.length; i++) {
    if (t >= pieces[i][0] - 0.001 && t <= pieces[i][1] + 0.001) return pieces[i][2] + (t - pieces[i][0]);
  }
  return null;
}

// Caption cues for transcript segments [{start, end, text, hi?, style?}] (source seconds),
// re-timed to the pieces on the timeline: [{a, b, text, hi?, style?}] in seconds from the
// first piece's start. style (colour/box override for this one line) passes through as-is.
function subCues(pieces, segments) {
  if (!pieces.length) return [];
  var base = pieces[0][0], out = [];
  segments.forEach(function (seg) {
    var a = null, b = null;
    pieces.forEach(function (p) {
      var s = Math.max(seg.start, p[2]), e = Math.min(seg.end, p[3]);
      if (e - s <= Math.min(0.1, (seg.end - seg.start) / 2)) return;
      if (a === null) a = p[0] + (s - p[2]);
      b = p[0] + (e - p[2]);
    });
    // words rides along unused by the horizontal renderer (one line, never wrapped) — the
    // vertical one needs real word boundaries to break a long Thai line at.
    if (a !== null) out.push({ a: a - base, b: b - base, text: seg.text, hi: seg.hi, style: seg.style, words: seg.words });
  });
  return out;
}

function assTime(t) {
  var cs = Math.max(0, Math.round(t * 100));
  function z(n) { return ('0' + n).slice(-2); }
  return Math.floor(cs / 360000) + ':' + z(Math.floor(cs / 6000) % 60) + ':' + z(Math.floor(cs / 100) % 60) + '.' + z(cs % 100);
}

// '#rrggbb' + opacity 0..1 -> ASS '&HAABBGGRR' (ASS alpha is inverted: 00 = solid).
function assColour(hex, opacity) {
  function h(n) { return ('0' + n.toString(16)).slice(-2).toUpperCase(); }
  return '&H' + h(Math.round((1 - opacity) * 255)) + hex.slice(5, 7).toUpperCase() + hex.slice(3, 5).toUpperCase() + hex.slice(1, 3).toUpperCase();
}

// One [V4+ Styles] "Style:" line for `style` (font/size/colour/outline/shadow/box/bold/
// top/align/marginV — see buildAss), named `name`, scaled for an h-tall frame (k = h/1080).
function styleLine(name, style, w, h, k) {
  return 'Style: ' + name + ',' + style.font.replace(/,/g, ' ') + ',' + Math.round(style.size * k) + ',' +
    assColour(style.colour, 1) + ',' + assColour(style.colour, 1) + ',' +
    (style.box ? assColour('#000000', 0.65) : assColour('#000000', 1)) + ',' + assColour('#000000', 0.5) + ',' +
    (style.bold ? -1 : 0) + ',0,0,0,100,100,0,0,' + (style.box ? 3 : 1) + ',' + (style.outline * k).toFixed(1) + ',' +
    (style.box ? 0 : (style.shadow * k).toFixed(1)) + ',' + (style.align || (style.top ? 8 : 2)) + ',' +
    Math.round(0.04 * w) + ',' + Math.round(0.04 * w) + ',' + Math.round((style.marginV || 0.07) * h) + ',1';
}

// An .ass subtitle file for a w x h frame. A cue with hi = [offset, length] shows that
// part of its text in style.hi; a cue with its own `style` (colour/box override on top of
// the global one) gets its own named ASS style instead of sharing "Default" — real per-
// style box/colour, not an inline-tag trick, so it works the same regardless of how
// thorough the renderer's inline-override support is. align (numpad position, 1-9) and
// marginV (share of the height) are for titles. style: {font, size (pixels at 1080p),
// colour, hi, outline (pixels at 1080p), shadow, box (true = solid plate), bold, top}.
function buildAss(cues, style, w, h) {
  var k = h / 1080;
  var styles = { Default: style }, lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: ' + w, 'PlayResY: ' + h, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding'
  ];
  // braces start override tags and \N is a line break in ASS: neutralise both
  function clean(x) { return x.replace(/[{}]/g, '').replace(/\\/g, '/').replace(/\r?\n/g, ' '); }
  var events = cues.map(function (c) {
    var st = style, name = 'Default';
    if (c.style) {                                          // per-line override: its own named style
      st = Object.assign({}, style, c.style);
      name = 'C' + Object.keys(styles).length;
      styles[name] = st;
    }
    var text = clean(c.text);
    if (c.hi && st.hi) {                                    // one word in the highlight colour
      text = clean(c.text.slice(0, c.hi[0])) + '{\\1c' + assColour(st.hi, 1).replace('&H00', '&H') + '&}' +
             clean(c.text.substr(c.hi[0], c.hi[1])) + '{\\1c' + assColour(st.colour, 1).replace('&H00', '&H') + '&}' +
             clean(c.text.slice(c.hi[0] + c.hi[1]));
    }
    return 'Dialogue: 0,' + assTime(c.a) + ',' + assTime(c.b) + ',' + name + ',,0,0,0,,' + text;
  });
  Object.keys(styles).forEach(function (name) { lines.push(styleLine(name, styles[name], w, h, k)); });
  lines.push('', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
  return lines.concat(events).join('\n') + '\n';
}

// A short, stable, deterministic id for a cue's rendered appearance (text + highlighted
// word + effective style): same inputs always give the same key, so a PNG already on
// disk under this name can be reused instead of re-rendering it.
function cueKey(text, hi, style) {
  var s = text + '|' + (hi ? hi.join(',') : '') + '|' + JSON.stringify(style);
  // Two independent 32-bit hashes (different seed/multiplier), not one: a single 32-bit hash
  // collides unrelated lines once in a while over a project's life (two different lines would
  // then share — and silently reuse — the wrong cached picture); ~64 bits makes that
  // astronomically unlikely instead of just unlikely.
  var h1 = 0, h2 = 5381;
  for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); h1 = (h1 * 31 + c) | 0; h2 = (h2 * 33 + c) | 0; }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

// Lines that look like a first attempt at the line right after them (the speaker stopped
// and said it again): most of the earlier line's letter pairs turn up in the next line,
// which starts within 5 s and is not much shorter. Returns the indexes of the earlier
// takes, the ones to drop.
// ponytail: compares neighbours only, by spelling; a retake two lines later is missed.
function findRepeats(lines) {
  function pairs(t) {
    t = t.replace(/\s+/g, '');
    var out = [];
    for (var i = 0; i + 1 < t.length; i++) out.push(t.substr(i, 2));
    return out;
  }
  var out = [];
  for (var i = 0; i + 1 < lines.length; i++) {
    var a = pairs(lines[i].text), b = pairs(lines[i + 1].text), hit = 0;
    if (a.length < 4 || b.length < a.length * 0.7 || lines[i + 1].start - lines[i].end > 5) continue;
    a.forEach(function (p) { var at = b.indexOf(p); if (at >= 0) { hit++; b.splice(at, 1); } });
    if (hit / a.length >= 0.7) out.push(i);
  }
  return out;
}

// Lines as they should read now: words whose audio was cut out (filler words, say) are
// taken out of the text, so captions never show a word nobody hears. Lines without
// word times come back unchanged.
function liveLines(pieces, lines) {
  return lines.map(function (ln) {
    if (!ln.words) return ln;
    var text = ln.text, from = 0, words = [];
    ln.words.forEach(function (w) {
      var at = text.indexOf(w[2], from);
      if (!w[2] || at < 0) return;
      // a word with no length of its own counts as present if its instant is
      var alive = w[1] - w[0] < 0.02 ? srcToTimeline(pieces, w[0]) !== null : overlapsPieces(pieces, w[0], w[1]);
      if (alive) { words.push(w); from = at + w[2].length; }
      else text = text.slice(0, at) + text.slice(at + w[2].length);
    });
    if (words.length === ln.words.length) return ln;
    return { start: ln.start, end: ln.end, text: text.replace(/\s+/g, ' ').trim(), words: words, approx: ln.approx, style: ln.style };
  }).filter(function (ln) { return ln.text; });
}

// One segment per spoken word, each showing its whole line with that word marked
// (hi = [offset, length] in the line's text), for captions that light up word by word.
// lines: [{start, end, text, words?: [[start, end, word], ...]}]; a line without words
// stays one plain segment.
function wordSegs(lines) {
  var out = [], missed = 0;
  lines.forEach(function (ln) {
    var ws = ln.words || [], from = 0, segs = [];
    ws.forEach(function (w, j) {
      var at = ln.text.indexOf(w[2], from);
      if (!w[2] || at < 0) { if (w[2]) missed++; return; }   // word text no longer found in the line: skipped, not highlighted
      from = at + w[2].length;
      segs.push({ start: segs.length ? w[0] : ln.start, end: ln.end, text: ln.text, hi: [at, w[2].length], style: ln.style });
      if (segs.length > 1) segs[segs.length - 2].end = w[0];
    });
    out = out.concat(segs.length ? segs : [{ start: ln.start, end: ln.end, text: ln.text, style: ln.style }]);
  });
  out.missed = missed;
  return out;
}

// Filler words in a transcript with word times. fillers: ['เอ่อ', 'แบบว่า', ...]; a filler
// may span up to three consecutive words. Returns [{start, end, text, line, approx}]
// (source seconds; line = index into lines), in order.
function findFillers(lines, fillers) {
  var out = [];
  lines.forEach(function (ln, i) {
    var ws = ln.words || [];
    for (var j = 0; j < ws.length; j++) {
      var matched = false;
      for (var n = 3; n >= 1; n--) {
        if (j + n > ws.length) continue;
        var joined = '';
        for (var k = 0; k < n; k++) joined += ws[j + k][2];
        if (fillers.indexOf(joined) < 0) continue;
        out.push({ start: ws[j][0], end: ws[j + n - 1][1], text: joined, line: i, approx: !!ln.approx, kind: 'filler' });
        j += n - 1;
        matched = true;
        break;
      }
      // stutter: the same word said twice right after itself ("ผม ผม ไป") — not in the
      // filler list, but still a word nobody meant to leave in; flag the first copy.
      if (!matched && j + 1 < ws.length && ws[j][2] && ws[j][2] === ws[j + 1][2]) {
        out.push({ start: ws[j][0], end: ws[j][1], text: ws[j][2], line: i, approx: !!ln.approx, kind: 'stutter' });
      }
    }
  });
  return out;
}

// The silences that would really cut something out of the pieces on the timeline, as
// [{s, e, at, len}]: source range, timeline time where the cut starts, seconds removed.
function silenceHits(pieces, silences, pad) {
  var out = [];
  silences.forEach(function (x) {
    var len = 0, at = null;
    pieces.forEach(function (p) {
      var a = Math.max(x[0] + pad, p[2]), b = Math.min(x[1] - pad, p[3]);
      if (b - a < 0.1) return;
      if (at === null) at = p[0] + (a - p[2]);
      len += b - a;
    });
    if (at !== null) out.push({ s: x[0], e: x[1], at: at, len: len });
  });
  return out;
}

// Family name of a .ttf/.otf font (name table, id 1: "Noto Sans Thai"), which is what the
// subtitle renderer looks fonts up by; regular and bold files share it, and the renderer
// picks between them by weight. `buf` is a Node Buffer. null if unreadable.
function fontName(buf) {
  try {
    var n = buf.readUInt16BE(4), i, t = -1;
    for (i = 0; i < n; i++) if (buf.toString('latin1', 12 + i * 16, 16 + i * 16) === 'name') t = buf.readUInt32BE(12 + i * 16 + 8);
    if (t < 0) return null;
    var count = buf.readUInt16BE(t + 2), strings = t + buf.readUInt16BE(t + 4), best = null;
    for (i = 0; i < count; i++) {
      var r = t + 6 + i * 12, platform = buf.readUInt16BE(r);
      if (buf.readUInt16BE(r + 6) !== 1) continue;
      var raw = buf.slice(strings + buf.readUInt16BE(r + 10), strings + buf.readUInt16BE(r + 10) + buf.readUInt16BE(r + 8));
      if (platform === 3) {                                // Windows: UTF-16BE, preferred
        var out = '';
        for (var k = 0; k + 1 < raw.length; k += 2) out += String.fromCharCode(raw.readUInt16BE(k));
        return out;
      }
      if (platform === 1 && !best) best = raw.toString('latin1');
    }
    return best;
  } catch (e) { return null; }
}

// The `count` best non-overlapping windows of `len` seconds in an activity curve
// (`act[i]` >= 0 per `hop` seconds: how far above the noise floor the sound is).
// Returns [[startSeconds, score], ...], best first. Windows with no activity are skipped.
function pickHighlights(act, hop, len, count) {
  var w = Math.round(len / hop), step = Math.max(1, Math.round(1 / hop)), pre = [0], cands = [], out = [], i;
  for (i = 0; i < act.length; i++) pre.push(pre[i] + act[i]);
  for (i = 0; i + w <= act.length; i += step) cands.push([i * hop, (pre[i + w] - pre[i]) / w]);
  cands.sort(function (a, b) { return b[1] - a[1]; });
  for (i = 0; i < cands.length && out.length < count && cands[i][1] > 0; i++) {
    var c = cands[i];
    if (out.every(function (o) { return Math.abs(o[0] - c[0]) >= len; })) out.push(c);
  }
  return out;
}

if (typeof module !== 'undefined') module.exports = {
  computeSilences: computeSilences, pickHighlights: pickHighlights, keepSegments: keepSegments, cutPieces: cutPieces,
  srcToTimeline: srcToTimeline, timelineToSrc: timelineToSrc, overlapsPieces: overlapsPieces, subCues: subCues,
  buildAss: buildAss, fontName: fontName, cueKey: cueKey,
  wordSegs: wordSegs, findFillers: findFillers, silenceHits: silenceHits, liveLines: liveLines, findRepeats: findRepeats
};
