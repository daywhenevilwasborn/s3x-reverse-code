"""Russian speech → text for REVERSE: GigaAM-v3 e2e_rnnt (Sber, MIT) on this PC, kept loaded in a small local server.

127.0.0.1 only, secret token. POST /stt with the recording (webm/ogg/wav bytes) answers {"text": "..."} with
punctuation. Unlike Whisper it does not invent words on silence or noise: nothing heard → empty text.
The weights come from the Hugging Face mirror (ai-sage/GigaAM-v3, branch e2e_rnnt) and are built with the local
gigaam package; the mirror's own modeling code is never run.
"""
import hashlib
import json
import os
import sys
import tempfile
import warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
from omegaconf import OmegaConf
from gigaam.model import GigaAMASR

warnings.filterwarnings("ignore")
MODEL_DIR = os.environ["S3X_STT_MODEL_DIR"]
TOKEN = os.environ["S3X_STT_TOKEN"]
TARGETS = {
    "modeling_gigaam.FeatureExtractor": "gigaam.preprocess.FeatureExtractor",
    "modeling_gigaam.ConformerEncoder": "gigaam.encoder.ConformerEncoder",
    "modeling_gigaam.RNNTHead": "gigaam.decoder.RNNTHead",
    "modeling_gigaam.RNNTGreedyDecoding": "gigaam.decoding.RNNTGreedyDecoding",
}


def md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def load():
    cfg_all = json.load(open(os.path.join(MODEL_DIR, "config.json"), encoding="utf-8"))["cfg"]["model"]["cfg"]
    tok = os.path.join(MODEL_DIR, "tokenizer.model")
    want = cfg_all.get("hashes", {}).get("tokenizer")
    if want and md5(tok) != want:
        raise RuntimeError("tokenizer checksum mismatch")
    raw = json.dumps(cfg_all)
    for a, b in TARGETS.items():
        raw = raw.replace(a, b)
    cfg = OmegaConf.create(json.loads(raw))
    cfg.decoding.model_path = tok
    m = GigaAMASR(cfg)
    sd = torch.load(os.path.join(MODEL_DIR, "pytorch_model.bin"), map_location="cpu", weights_only=True)
    sd = {k[len("model."):] if k.startswith("model.") else k: v for k, v in sd.items()}
    missing, unexpected = m.load_state_dict(sd, strict=False)
    if missing or unexpected:
        raise RuntimeError(f"weights do not fit: {missing[:3]} {unexpected[:3]}")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    m = m.eval().to(device)
    if device == "cuda":
        m.encoder = m.encoder.half()
    return m


model = load()


def transcribe(path):
    with torch.inference_mode():
        r = model.transcribe(path)
    return (getattr(r, "text", r) or "").strip()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        return

    def _send(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("X-Token") != TOKEN:
            return self._send(403, {"error": "token"})
        self._send(200, {"ok": True})

    def do_POST(self):
        if self.headers.get("X-Token") != TOKEN or self.path != "/stt":
            return self._send(403, {"error": "token"})
        ext = (self.headers.get("X-Ext") or "webm").strip(".")[:5]
        audio = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        fd, path = tempfile.mkstemp(suffix="." + ext)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(audio)
            self._send(200, {"text": transcribe(path)})
        except Exception as error:  # the app falls back to Whisper
            self._send(500, {"error": str(error)[:300]})
        finally:
            try:
                os.remove(path)
            except OSError:
                pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    print("READY", server.server_address[1], flush=True)
    sys.stdout.flush()
    server.serve_forever()
