from contextlib import asynccontextmanager
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

import numpy as np
import soundfile as sf
import torch
import torchaudio
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from speechbrain.inference.speaker import EncoderClassifier
from speechbrain.utils.fetching import LocalStrategy

from .download_model import FILES, MODEL_DIR

VOICEPRINT = Path(__file__).resolve().parent / "voiceprints" / "owner.npy"
SAMPLE_RATE = 16_000
MIN_SAMPLES = 5
MAX_SAMPLES = 11
MAX_BYTES = 2 * 1024 * 1024


def unit_vector(vector):
    norm = np.linalg.norm(vector)
    if not np.isfinite(norm) or norm < 1e-8:
        raise HTTPException(422, detail="invalid_audio")
    return vector / norm


async def read_wav(request):
    if request.headers.get("content-type", "").split(";", 1)[0].strip() != "audio/wav":
        raise HTTPException(415, detail="invalid_audio")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, detail="invalid_audio")
        body.extend(chunk)
    return body


class SpeakerService:
    def __init__(self, model, voiceprint=VOICEPRINT):
        self.model = model
        self.voiceprint = voiceprint
        self.samples = []
        self.lock = Lock()

    def embedding(self, wav):
        try:
            with sf.SoundFile(BytesIO(wav)) as source:
                if (source.format not in ("WAV", "WAVEX") or source.channels not in (1, 2)
                        or not 8_000 <= source.samplerate <= 96_000
                        or not .4 <= source.frames / source.samplerate <= 10):
                    raise HTTPException(422, detail="invalid_audio")
                rate = source.samplerate
                samples = source.read(dtype="float32", always_2d=True).mean(axis=1)
        except (RuntimeError, ValueError):
            raise HTTPException(422, detail="invalid_audio") from None
        if not np.isfinite(samples).all() or np.sqrt(np.mean(samples * samples)) < .002:
            raise HTTPException(422, detail="invalid_audio")
        audio = torch.from_numpy(samples)
        if rate != SAMPLE_RATE:
            audio = torchaudio.functional.resample(audio, rate, SAMPLE_RATE)
        with torch.inference_mode():
            vector = self.model.encode_batch(audio.unsqueeze(0)).cpu().numpy().reshape(-1)
        return unit_vector(vector)

    def health(self):
        with self.lock:
            return {"status": "ok", "count": len(self.samples), "enrolled": self.voiceprint.is_file()}

    def sample(self, wav):
        with self.lock:
            if len(self.samples) >= MAX_SAMPLES:
                raise HTTPException(409, detail="sample_limit")
            self.samples.append(self.embedding(wav))
            return {"count": len(self.samples)}

    def finish(self):
        with self.lock:
            if len(self.samples) < MIN_SAMPLES:
                raise HTTPException(409, detail="insufficient_samples")
            centroid = unit_vector(np.mean(self.samples, axis=0))
            self.voiceprint.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=self.voiceprint.parent, delete=False) as handle:
                temporary = Path(handle.name)
                try:
                    np.save(handle, centroid, allow_pickle=False)
                    handle.close()
                    temporary.replace(self.voiceprint)
                finally:
                    handle.close()
                    temporary.unlink(missing_ok=True)
            count = len(self.samples)
            self.samples.clear()
            return {"count": count}

    def verify(self, wav, threshold):
        with self.lock:
            if not self.voiceprint.is_file():
                raise HTTPException(409, detail="not_enrolled")
            existing = np.load(self.voiceprint, allow_pickle=False)
            score = float(np.clip(np.dot(existing, self.embedding(wav)), -1, 1))
            return {"score": score, "accepted": score >= threshold}


@asynccontextmanager
async def lifespan(app, voiceprint=VOICEPRINT):
    if not all((MODEL_DIR / filename).is_file() for filename in FILES):
        raise RuntimeError("Download the speaker model with python -m speaker.download_model")
    torch.set_num_threads(2)
    model = EncoderClassifier.from_hparams(
        source=str(MODEL_DIR), savedir=str(MODEL_DIR), local_strategy=LocalStrategy.COPY,
        overrides={"pretrained_path": str(MODEL_DIR)},
        run_opts={"device": "cpu"},
    )
    app.state.speaker = SpeakerService(model, voiceprint=voiceprint)
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/health")
def health(request: Request):
    return request.app.state.speaker.health()


@app.post("/enroll/sample")
async def add_sample(request: Request):
    wav = await read_wav(request)
    return await run_in_threadpool(request.app.state.speaker.sample, wav)


@app.post("/enroll/finish")
def finish(request: Request):
    return request.app.state.speaker.finish()


@app.post("/verify")
async def verify(request: Request, threshold: float = Query(.35, ge=-1, le=1)):
    wav = await read_wav(request)
    return await run_in_threadpool(request.app.state.speaker.verify, wav, threshold)
