from pathlib import Path
from shutil import copyfileobj
from urllib.request import urlopen

MODEL_ID = "speechbrain/spkrec-ecapa-voxceleb"
REVISION = "0f99f2d0ebe89ac095bcc5903c4dd8f72b367286"
MODEL_DIR = Path(__file__).resolve().parent / "models" / "ecapa"
FILES = (
    "hyperparams.yaml", "embedding_model.ckpt", "mean_var_norm_emb.ckpt",
    "classifier.ckpt", "label_encoder.txt",
)


def download():
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    for filename in FILES:
        target = MODEL_DIR / filename
        if target.is_file() and target.stat().st_size:
            continue
        partial = target.with_suffix(target.suffix + ".part")
        url = f"https://huggingface.co/{MODEL_ID}/resolve/{REVISION}/{filename}"
        try:
            with urlopen(url, timeout=90) as response, partial.open("wb") as result:
                copyfileobj(response, result)
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)


if __name__ == "__main__":
    download()
    print("Speaker model files are ready.")
