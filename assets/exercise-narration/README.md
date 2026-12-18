Exercise coaching cues were generated using the `af_heart` voice from
[Kokoro v1.0](https://huggingface.co/hexgrad/Kokoro-82M), whose model weights
are released under Apache 2.0. The generation script is
[`scripts/generate-exercise-narration.py`](../../scripts/generate-exercise-narration.py).
These small AAC files are committed so routine site builds do not download a
speech model or rely on an external speech API.
