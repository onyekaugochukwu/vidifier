"""Deterministic narration with word timings, no network and no ASR model.

Each beat is split into phrase chunks at punctuation. Each chunk is synthesised separately with
Kokoro, its edge silence trimmed, and chunks are joined with fixed pauses. So every chunk's start
time is exact by construction. A word inside a chunk is placed by its share of the chunk's letters.

usage: tts.py <request.json> <out_dir>
request: {"text": str, "voice": str, "speed": float, "lang": str, "pronounce": [[term, spoken]] (optional),
          "clausePause": float, "sentencePause": float, "model": path, "voices": path}
writes:  out_dir/audio.wav, out_dir/words.json
"""
import json
import re
import sys

import os

# Determinism: pin every math library to one thread BEFORE importing them. With more threads, sums are
# added in a different order and the audio changes by a sample step, so output would depend on the CPU count.
for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "ORT_INTRA_OP_NUM_THREADS"):
    os.environ[_v] = "1"

import numpy as np
import onnxruntime as rt
import soundfile as sf
from kokoro_onnx import Kokoro

req = json.load(open(sys.argv[1]))
out = sys.argv[2]

_opts = rt.SessionOptions()
_opts.intra_op_num_threads = 1
_opts.inter_op_num_threads = 1
_opts.execution_mode = rt.ExecutionMode.ORT_SEQUENTIAL
_session = rt.InferenceSession(req["model"], sess_options=_opts, providers=["CPUExecutionProvider"])
tts = Kokoro.from_session(_session, req["voices"])
SR = 24000
THRESH = 0.004  # amplitude below this counts as silence

def trim(a):
    idx = np.where(np.abs(a) > THRESH)[0]
    if len(idx) == 0:
        return a[:0]
    pad = int(0.02 * SR)
    return a[max(0, idx[0] - pad): min(len(a), idx[-1] + pad)]

# Pronunciations: [[term, spoken], ...], longest first. Only the audio changes; word timings and
# anchors still use the written words, spread over the chunk by letter share as before.
_PRON = [(re.compile(r"(?<![A-Za-z0-9])" + re.escape(t) + r"(?![A-Za-z0-9])", re.I), say) for t, say in req.get("pronounce", [])]

def spoken(text):
    for rx, say in _PRON:
        text = rx.sub(say, text)
    return text

# chunks: (text, trailing punctuation)
chunks = [(m.group(1).strip(), m.group(2)) for m in re.finditer(r"([^.,;:!?]+)([.,;:!?]*)", req["text"]) if m.group(1).strip()]

pieces, words, t = [], [], 0.0
for i, (text, punct) in enumerate(chunks):
    audio, sr = tts.create(spoken(text), voice=req["voice"], speed=req["speed"], lang=req["lang"], trim=False)
    assert sr == SR, sr
    audio = trim(np.asarray(audio, dtype=np.float32))
    dur = len(audio) / SR
    toks = text.split()
    weights = [max(1, len(re.sub(r"[^A-Za-z0-9]", "", w))) + 1 for w in toks]
    total = float(sum(weights))
    acc = 0.0
    for w, wt in zip(toks, weights):
        words.append({"word": w, "start": round(t + dur * acc / total, 3), "end": round(t + dur * (acc + wt) / total, 3), "chunk": i})
        acc += wt
    pieces.append(audio)
    t += dur
    if i < len(chunks) - 1:
        gap = req["sentencePause"] if any(c in punct for c in ".!?") else req["clausePause"]
        pieces.append(np.zeros(int(round(gap * SR)), dtype=np.float32))
        t += round(gap * SR) / SR

audio = np.concatenate(pieces) if pieces else np.zeros(1, dtype=np.float32)
sf.write(f"{out}/audio.wav", audio, SR, subtype="PCM_16")
json.dump({"duration": round(len(audio) / SR, 4), "words": words, "chunks": len(chunks)}, open(f"{out}/words.json", "w"), indent=1)
print(json.dumps({"duration": round(len(audio) / SR, 3), "chunks": len(chunks)}))
