"""Run the real speaker API on an isolated port with public rehearsal audio."""
import json
import socket
import sys
from functools import partial
from pathlib import Path
from threading import Thread
from urllib.request import urlopen

import soundfile as sf
import uvicorn

from speaker.app import app, lifespan
from speaker.download_model import MODEL_DIR, MODEL_ID, REVISION


def fixture(name):
    folder = MODEL_DIR.parent / "rehearsal"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    if not path.is_file():
        url = f"https://huggingface.co/{MODEL_ID}/resolve/{REVISION}/{name}"
        with urlopen(url, timeout=30) as response:
            audio = response.read()
        path.write_bytes(audio)
    return sf.read(path, dtype="float32")


def main(directory):
    directory = Path(directory)
    owner, rate = fixture("example1.wav")
    stranger, stranger_rate = fixture("example2.flac")
    # Keep the first and last regions separate for enrollment and verification.
    end = int(len(owner) * .56)
    window = round(rate * 1.3)
    for i in range(11):
        start = (end - window) * i // 10
        sf.write(directory / f"enroll-{i}.wav", owner[start:start + window], rate, subtype="PCM_16")
    sf.write(directory / "owner.wav", owner[end:], rate, subtype="PCM_16")
    sf.write(directory / "stranger.wav", stranger, stranger_rate, subtype="PCM_16")

    app.router.lifespan_context = partial(lifespan, voiceprint=directory / "voiceprint.npy")
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        print(json.dumps({"port": listener.getsockname()[1]}), flush=True)

        def stop_on_close():
            sys.stdin.read()
            server.should_exit = True

        Thread(target=stop_on_close, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main(sys.argv[1])
