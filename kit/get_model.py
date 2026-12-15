"""Fetch the Thai Whisper model into <dev-cut>/models, where transcribe.py looks for it.

Run with the kit's venv python. Already there -> prints "cached" and downloads nothing, so
re-running install.bat costs one quick check instead of 1.5 GB.
"""
import os
import sys

REPO = "Thaweewat/whisper-th-medium-ct2"


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    models = os.path.join(here, "dev-cut", "models")
    os.makedirs(models, exist_ok=True)
    os.environ["HF_HOME"] = models          # the same variable transcribe.py sets

    from huggingface_hub import snapshot_download

    try:                                     # already on disk: no network at all
        snapshot_download(repo_id=REPO, local_files_only=True)
        print("cached")
        return 0
    except Exception:
        pass

    print("downloading %s (about 1.5 GB, first time only)" % REPO, flush=True)
    snapshot_download(repo_id=REPO)          # prints its own progress bars
    print("downloaded")
    return 0


if __name__ == "__main__":
    sys.exit(main())
