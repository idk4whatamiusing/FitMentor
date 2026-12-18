"""Regenerate exercise voice clips with Kokoro ONNX.

Requires: pip install kokoro-onnx soundfile, ffmpeg, and the Kokoro v1.0 model
and voices files. Run with: python scripts/generate-exercise-narration.py MODEL VOICES
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

import soundfile as sf
from kokoro_onnx import Kokoro


ROOT = Path(__file__).resolve().parent.parent
NARRATIONS = json.loads((ROOT / "scripts/exercise-narrations.json").read_text())
OUTPUT = ROOT / "assets/exercise-narration"


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("Usage: generate-exercise-narration.py MODEL.onnx VOICES.bin")
    OUTPUT.mkdir(parents=True, exist_ok=True)
    kokoro = Kokoro(sys.argv[1], sys.argv[2])
    with tempfile.TemporaryDirectory() as directory:
        for slug, cue in NARRATIONS.items():
            samples, sample_rate = kokoro.create(
                cue, voice="af_heart", speed=1.05, lang="en-us"
            )
            wav = Path(directory) / f"{slug}.wav"
            sf.write(wav, samples, sample_rate)
            subprocess.run(
                [
                    "ffmpeg", "-loglevel", "error", "-y", "-i", str(wav),
                    "-c:a", "aac", "-b:a", "96k", str(OUTPUT / f"{slug}.m4a"),
                ],
                check=True,
            )
            print(f"{slug}: {len(samples) / sample_rate:.1f}s")


if __name__ == "__main__":
    main()
