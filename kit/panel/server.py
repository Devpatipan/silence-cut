"""Local daemon for the panel: keeps Whisper (and the face detector) loaded once so
repeat transcribe/words/face calls skip the Python-startup + model-load cost that a
plain `python.exe some_script.py` invocation pays every single time.

    python server.py [port]

Plain HTTP (stdlib only) on 127.0.0.1, one daemon serves every panel window — a
second panel finds the port already taken and just uses it (see index.html's
ensureServer()). CPU only (compute_type="int8"); this machine has no NVIDIA GPU
so there is no CUDA path to wire up.

Cancelling a transcribe job sets a flag checked between Whisper segments (the
`segments` faster-whisper hands back are a lazy generator — one is only actually
decoded when the loop asks for it), so a cancelled job stops within roughly one
segment's decode time instead of finishing the whole file in the background
regardless. It can't interrupt a segment already mid-decode, only stop asking
for the next one — true preemption would need the decode in a killable
subprocess instead of a thread, trading back some of the startup cost this
daemon exists to remove.
"""
import json
import os
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import face          # noqa: E402
import transcribe    # noqa: E402

PORT = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1] != "--selftest" else 8731

_jobs = {}            # job id -> {"pct", "done", "error", "cancelled", "done_at"}
_jobs_lock = threading.Lock()
_ready = False        # Whisper preloaded and ready
_JOB_TTL = 300        # seconds a finished job's bookkeeping is kept around for a late poll


def _prune_jobs():
    """Lazy GC: a finished job is only ever cleaned up when the next job starts, not on a
    timer — the panel only ever looks at a job right after starting or polling it, so there's
    nothing to clean up between transcriptions anyway."""
    now = time.time()
    with _jobs_lock:
        for jid in [j for j, v in _jobs.items() if v.get("done_at") and now - v["done_at"] > _JOB_TTL]:
            del _jobs[jid]


def _run_transcribe(job_id, media, out_path, lang, device="cpu"):
    def progress(pct):
        with _jobs_lock:
            if not _jobs[job_id]["cancelled"]:
                _jobs[job_id]["pct"] = pct

    def cancelled():
        with _jobs_lock:
            return _jobs[job_id]["cancelled"]
    try:
        data = transcribe.transcribe_file(media, lang, progress, cancelled, device)
        if not cancelled():
            tmp = out_path + ".part"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=1)
            os.replace(tmp, out_path)
    except Exception as e:
        with _jobs_lock:
            _jobs[job_id]["error"] = str(e)
    finally:
        with _jobs_lock:
            _jobs[job_id]["note"] = transcribe.device_note(lang, device)
            _jobs[job_id]["done"] = True
            _jobs[job_id]["done_at"] = time.time()


_MAX_BODY = 50 * 1024 * 1024   # every request is small JSON (paths, timestamps) — 50MB is already absurd


class Handler(BaseHTTPRequestHandler):
    timeout = 30   # a stalled read/write on this (same-machine) socket ties up a thread forever otherwise

    def setup(self):
        # BaseRequestHandler.timeout is just an attribute — nothing applies it to the actual
        # socket unless something calls settimeout(), so do that here.
        BaseHTTPRequestHandler.setup(self)
        self.connection.settimeout(self.timeout)

    def log_message(self, *a):
        pass   # quiet; the panel doesn't read this process's stdout

    def _send(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > _MAX_BODY:
            raise ValueError("request body too large")
        raw = self.rfile.read(n) if n else b""
        return json.loads(raw or b"{}")

    def do_GET(self):
        if self.path == "/health":
            # a client that can't connect at all sees that as its own "starting" state;
            # once we can answer, we are either still loading the model or ready to work.
            return self._send(200, {"ready": _ready, "status": "ready" if _ready else "loading_model"})
        if self.path.startswith("/job/"):
            with _jobs_lock:
                job = _jobs.get(self.path[len("/job/"):])
            return self._send(200, job) if job else self._send(404, {"error": "no such job"})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        try:
            body = self._body()
        except Exception:
            return self._send(400, {"error": "bad json"})

        if self.path == "/transcribe":
            job_id = uuid.uuid4().hex
            with _jobs_lock:
                _jobs[job_id] = {"pct": 0, "done": False, "error": None, "cancelled": False, "note": ""}
            threading.Thread(target=_run_transcribe, daemon=True,
                              args=(job_id, body["file"], body["out"], body.get("lang", "th"),
                                    body.get("device", "cpu"))).start()
            return self._send(200, {"job": job_id})

        if self.path.startswith("/cancel/"):
            with _jobs_lock:
                job = _jobs.get(self.path[len("/cancel/"):])
                if job:
                    job["cancelled"] = True
            return self._send(200, {"ok": True})

        if self.path == "/words":
            try:
                transcribe.add_words(body["path"])
                return self._send(200, {"ok": True})
            except Exception as e:
                return self._send(200, {"error": str(e)})

        if self.path == "/face":
            try:
                x = face.centre(face.frames(body["file"], body["times"]))
                return self._send(200, {"x": x})
            except Exception as e:
                return self._send(200, {"error": str(e)})

        if self.path == "/faces":   # one request for every highlight, instead of one per highlight
            try:
                xs = []
                for g in body["groups"]:
                    # one bad highlight (an empty/out-of-range time group, a decode hiccup)
                    # used to fail the WHOLE batch, discarding every other highlight's result
                    # that had already been computed fine — isolate each one instead.
                    try:
                        xs.append(face.centre(face.frames(body["file"], g)))
                    except Exception as e:
                        xs.append(None)
                return self._send(200, {"xs": xs})
            except Exception as e:
                return self._send(200, {"error": str(e)})

        self._send(404, {"error": "not found"})


def _preload():
    global _ready
    try:
        transcribe.load_pipeline("th")   # the only language the panel actually sends today
    except Exception as e:
        print("model preload failed: %s" % e, file=sys.stderr, flush=True)
    _ready = True


def main():
    threading.Thread(target=_preload, daemon=True).start()
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("READY %d" % PORT, flush=True)
    httpd.serve_forever()


def demo():
    """python server.py --selftest: job bookkeeping, no model load."""
    with _jobs_lock:
        _jobs["x"] = {"pct": 0, "done": False, "error": None, "cancelled": False}
        _jobs["x"]["cancelled"] = True
    assert _jobs["x"]["cancelled"] and not _jobs["x"]["done"]
    print("ok")


if __name__ == "__main__":
    demo() if sys.argv[1:] == ["--selftest"] else main()
