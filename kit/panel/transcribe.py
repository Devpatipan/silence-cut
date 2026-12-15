"""Panel transcriber: media file -> transcript.json, fully on this machine.

    python transcribe.py <media> <out.json> [lang]

Runs with Dev-Cut's Python and its already-downloaded Thai Whisper model, but with
batched decoding (Dev-Cut's own pipeline stalled for minutes on short clips).
Prints "P <percent>" lines on stdout so the panel can draw a progress bar.
"""
import collections
import json
import os
import re
import sys

MODELS = {"th": "Thaweewat/whisper-th-medium-ct2"}   # anything else -> "small"
MAX_CHARS, MAX_SECS, MAX_GAP = 42, 6.0, 0.6          # one subtitle line


Word = collections.namedtuple("Word", "word start end prob")


def _passthrough(words):
    # normalizes faster-whisper's own Word (field is named .probability) to ours (.prob),
    # for the paths below that give back words unprocessed.
    return [Word(w.word, w.start, w.end, getattr(w, "probability", 1.0)) for w in words]


def real_words(words):
    """Whisper's Thai "words" are arbitrary chunks of characters (Thai has no spaces), so
    breaking a line between them can land mid-word. Re-cut the same text at real word
    boundaries with pythainlp, timing each word from the characters it covers. Each output
    word keeps a confidence (prob, 0-1): the lowest of the original Whisper chunks it spans
    \u2014 used later to flag words worth double-checking by ear."""
    text = "".join(w.word for w in words)
    if not re.search("[\u0e00-\u0e7f]", text):
        return _passthrough(words)
    try:
        from pythainlp.tokenize import word_tokenize
        toks = word_tokenize(text, keep_whitespace=True)
    except Exception:
        return _passthrough(words)                     # no tokenizer: old behaviour
    if "".join(toks) != text:
        return _passthrough(words)
    times, probs = [], []                               # (start, end) and confidence of every character
    for w in words:
        step = (w.end - w.start) / max(1, len(w.word))
        times += [(w.start + i * step, w.start + (i + 1) * step) for i in range(len(w.word))]
        probs += [getattr(w, "probability", 1.0)] * len(w.word)
    out, pos, space = [], 0, ""
    for tok in toks:
        if tok.strip():
            out.append(Word(space + tok, times[pos][0], times[pos + len(tok) - 1][1], min(probs[pos:pos + len(tok)])))
            space = ""
        else:
            space += tok                               # keep the space, in front of the next word
        pos += len(tok)
    return out


def to_lines(segments, on_progress=lambda t: None, should_stop=lambda: False):
    """Whisper segments -> short subtitle lines, split on pauses / length using word times.
    `segments` is a lazy generator: faster-whisper only actually decodes one as the loop
    asks for it. Checking should_stop() before each one is the real cancel point — it
    can't interrupt a segment already being decoded, but it stops asking for the next
    one, so a cancelled job returns in roughly one segment's time instead of running the
    whole file to completion in the background regardless."""
    out = []
    for seg in segments:
        if should_stop():
            break
        cur = None
        for w in real_words(seg.words or []):
            # The last word before a pause or music sometimes gets a timestamp stretched over
            # the whole gap (seen: 2 characters lasting 12s), which would make cutting that
            # line remove far too much. No spoken word is that slow: cap it.
            w = Word(w.word.replace("\ufffd", ""), w.start, min(w.end, w.start + 0.6 + 0.4 * len(w.word.strip())), w.prob)
            if cur and (w.start - cur["end"] > MAX_GAP or len(cur["text"]) + len(w.word) > MAX_CHARS
                        or w.end - cur["start"] > MAX_SECS):
                out.append(cur)
                cur = None
            if cur is None:
                cur = {"start": w.start, "end": w.end, "text": w.word.strip(), "words": []}
            else:
                cur["end"] = w.end
                cur["text"] += w.word
            cur["words"].append([round(w.start, 3), round(w.end, 3), w.word.strip(), round(w.prob, 3)])
        if cur:
            out.append(cur)
        elif not seg.words and seg.text.strip():
            out.append({"start": seg.start, "end": seg.end, "text": seg.text.strip()})
        on_progress(seg.end)
    out.sort(key=lambda l: l["start"])                    # batches can overlap by a few frames
    return [dict({"start": round(l["start"], 3), "end": round(l["end"], 3), "text": l["text"].strip()},
                 **({"words": l["words"]} if l.get("words") else {}))
            for l in out if l["text"].strip() and l["end"] - l["start"] >= 0.05]   # zero-length = hallucinated


def guess_words(seg):
    """Word times for a line that has none (transcribed before words were kept, or its text
    was edited): real word boundaries, time shared out by length. Good enough to light up
    words in a caption; marked approx because it is not good enough to cut audio by."""
    text = seg["text"]
    try:
        from pythainlp.tokenize import word_tokenize
        toks = [x for x in word_tokenize(text, keep_whitespace=False) if x.strip()]
    except Exception:
        toks = text.split()
    total = sum(len(x) for x in toks) or 1
    t, span, out = seg["start"], seg["end"] - seg["start"], []
    for x in toks:
        d = span * len(x) / total
        out.append([round(t, 3), round(t + d, 3), x])
        t += d
    seg["words"], seg["approx"] = out, True


_PIPELINES = {}      # (lang, device) -> BatchedInferencePipeline, kept loaded for the life of the process
_DEVICE_NOTES = {}   # (lang, device) -> why that device was not used, when it had to be swapped


def device_note(lang, device):
    """Why `device` was not honoured for `lang`, or "" when it was. Read after a job."""
    return _DEVICE_NOTES.get((lang, device), "")


def load_pipeline(lang, device="cpu"):
    """Load (once per process+device) and cache the batched Whisper pipeline for `lang`."""
    key = (lang, device)
    if key in _PIPELINES:
        return _PIPELINES[key]
    kit_models = os.path.join(os.path.dirname(sys.prefix), "models")   # <dev-cut>/.venv -> <dev-cut>/models
    if os.path.isdir(kit_models):
        os.environ.setdefault("HF_HOME", kit_models)
    from faster_whisper import WhisperModel, BatchedInferencePipeline

    threads = max(2, (os.cpu_count() or 4) // 2)       # leave half the cores for Premiere
    name = MODELS.get(lang, "small")
    model = None
    if device == "cuda":
        # float16 is the compute type CUDA is actually fast at. Every way this can fail —
        # no NVIDIA card, no CUDA/cuDNN libraries installed, too little VRAM — is a reason to
        # quietly use the CPU instead of failing the job; device_note() tells the panel so.
        err = None
        for local_only in (True, False):               # on disk first, then allow the one-time download
            try:
                model = WhisperModel(name, device="cuda", compute_type="float16",
                                     local_files_only=local_only)
                break
            except Exception as e:
                err = e
                if "cuda" in str(e).lower():   # the model files are not the problem, so don't go to the network for them
                    break
        if model is None:
            _DEVICE_NOTES[key] = str(err)
            print("cuda unavailable (%s) - using cpu" % err, file=sys.stderr, flush=True)
        else:
            _DEVICE_NOTES.pop(key, None)
    if model is None:                                  # the CPU path, unchanged
        try:                                           # model already on disk: no network at all
            model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads, local_files_only=True)
        except Exception:                              # first use of this model: download it once
            print("downloading model %s" % name, file=sys.stderr, flush=True)
            model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads)
    pipe = _PIPELINES[key] = BatchedInferencePipeline(model=model)
    return pipe


def transcribe_file(media, lang, on_progress=lambda pct: None, should_stop=lambda: False,
                    device="cpu"):
    """media -> {"language", "duration", "segments"}, using the cached pipeline for `lang`."""
    try:
        return _decode(media, lang, on_progress, should_stop, device)
    except Exception as e:
        if device != "cuda" or should_stop():
            raise
        # CUDA loaded but died partway through (driver reset, VRAM, a kernel it can't run
        # here). Starting over on the CPU costs the time already spent, which still beats
        # handing back a failed job.
        _DEVICE_NOTES[(lang, "cuda")] = str(e)
        _PIPELINES.pop((lang, "cuda"), None)
        print("cuda failed mid-run (%s) - retrying on cpu" % e, file=sys.stderr, flush=True)
        on_progress(0)
        return _decode(media, lang, on_progress, should_stop, "cpu")


def _decode(media, lang, on_progress, should_stop, device):
    pipe = load_pipeline(lang, device)
    # Batched decoding: measured ~4x faster than one-window-at-a-time on CPU for the same model.
    segments, info = pipe.transcribe(media, language=lang, word_timestamps=True, batch_size=8)
    total = info.duration or 1.0
    lines = to_lines(segments, lambda t: on_progress(min(99, int(t / total * 100))), should_stop)
    return {"language": lang, "duration": total, "segments": lines}


def add_words(path):
    """python transcribe.py --words <transcript.json>: fill in missing word times in place."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for seg in data["segments"]:
        if not seg.get("words"):
            guess_words(seg)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)


def main():
    if sys.argv[1] == "--words":
        return add_words(sys.argv[2])
    media, out_path = sys.argv[1], sys.argv[2]
    lang = sys.argv[3] if len(sys.argv) > 3 else "th"
    print("P 0", flush=True)
    data = transcribe_file(media, lang, lambda pct: print("P %d" % pct, flush=True))
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print("P 100", flush=True)


def demo():
    """python transcribe.py --selftest"""
    class W:  # noqa: E701
        def __init__(self, word, start, end): self.word, self.start, self.end = word, start, end
    class S:  # noqa: E701
        def __init__(self, words, text=""): self.words, self.text = words, text; self.start, self.end = 0, 9
    plain = S(None, " plain ")
    plain.start = 5                                                         # lines come back in time order
    lines = to_lines([S([W("a", 0, 1), W(" b", 1, 2), W(" c", 3, 4)]), plain])
    assert [l["text"] for l in lines] == ["a b", "c", "plain"], lines      # pause > 0.6s splits
    assert lines[0]["words"] == [[0, 1, "a", 1.0], [1, 2, "b", 1.0]] and "words" not in lines[2], lines
    g = {"start": 10.0, "end": 12.0, "text": "ab cdef"}
    guess_words(g)
    assert g["approx"] and [w[2] for w in g["words"]] == ["ab", "cdef"], g
    assert g["words"][0][0] == 10.0 and abs(g["words"][-1][1] - 12.0) < 0.01 and g["words"][0][1] == g["words"][1][0], g
    long = to_lines([S([W("x" * 30, 0, 1), W("y" * 30, 1, 2)])])
    assert len(long) == 2, long                                             # too long for one line splits
    # Thai chunks that split mid-word ("...กว่าน" + "ี้ไหม") must come back as whole words
    th = real_words([W("ตัดคลิปเองทีไรหมดไปครึ่งคืนมีวิธีเร็วกว่าน", 0, 4), W("ี้ไหม", 4, 5)])
    if len(th) != 2 or th[-1].word != "ี้ไหม":                              # pythainlp present: real re-segmentation happened
        assert [w.word for w in th][-2:] == ["นี้", "ไหม"], th
        assert th[0].start == 0 and th[-1].end == 5 and all(a.end <= b.start + 1e-9 for a, b in zip(th, th[1:])), th
        assert all(0 <= w.prob <= 1 for w in th), th
    assert to_lines([S([W("ab", 0, 12)])])[0]["end"] == 1.4                  # stretched timestamp capped
    assert to_lines([S([W("a", 1, 1)])]) == []                              # zero-length line dropped
    print("ok")


if __name__ == "__main__":
    demo() if sys.argv[1:] == ["--selftest"] else main()
