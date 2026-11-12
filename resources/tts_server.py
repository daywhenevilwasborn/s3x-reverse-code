# Local Russian voice for REVERSE (Silero v4). Listens on 127.0.0.1 only and wants a secret token.
# Started and stopped by the app; the model is loaded once and kept.
import io
import json
import os
import re
import sys
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch

MODEL = os.environ["S3X_TTS_MODEL"]
TOKEN = os.environ["S3X_TTS_TOKEN"]
RATE = 48000
SPEAKERS = ("xenia", "kseniya", "baya", "aidar", "eugene")
EDGE_VOICES = {"svetlana": "ru-RU-SvetlanaNeural", "dmitry": "ru-RU-DmitryNeural"}
# without network the local voice of the same sex answers instead
EDGE_FALLBACK = {"svetlana": "xenia", "dmitry": "aidar"}

torch.set_num_threads(max(2, (os.cpu_count() or 4) // 2))
model = torch.package.PackageImporter(MODEL).load_pickle("tts_models", "model")
model.to(torch.device("cpu"))

NAMES = {
    "lelouch": "лелуш", "llivel": "лливель", "reverse": "реверс", "mirra": "мирра", "okwiat": "оквят", "kreska": "крэска",
    "ciemnia": "чемня", "velvet": "вельвет", "shear": "шир", "veilcast": "вэйлкаст", "ostrze": "острже", "doba": "доба",
    "northlot": "нортлот", "halden": "холдэн", "groq": "грок", "gemini": "джемини", "ollama": "оллама", "whisper": "виспер",
    "obsidian": "обсидиан", "qwen": "квен", "meetco": "митко", "claude": "клод", "openai": "оупен эй ай", "ok": "окей",
    "ai": "эй ай", "api": "эй пи ай", "url": "юэрэл", "seo": "сео", "qa": "кью эй", "ui": "ю ай", "ux": "ю икс",
    "wroclaw": "вроцлав", "wrocław": "вроцлав", "s3x": "эс три икс",
}
LAT = {
    "a": "а", "b": "б", "c": "к", "d": "д", "e": "е", "f": "ф", "g": "г", "h": "х", "i": "и", "j": "дж", "k": "к", "l": "л", "m": "м",
    "n": "н", "o": "о", "p": "п", "q": "к", "r": "р", "s": "с", "t": "т", "u": "у", "v": "в", "w": "в", "x": "кс", "y": "и", "z": "з",
}
ONES = ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать", "двенадцать",
        "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"]
TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
HUND = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"]


def number_words(n):
    if n < 20:
        return ONES[n]
    if n < 100:
        return TENS[n // 10] + ("" if n % 10 == 0 else " " + ONES[n % 10])
    if n < 1000:
        return HUND[n // 100] + ("" if n % 100 == 0 else " " + number_words(n % 100))
    if n < 1000000:
        t = n // 1000
        last = t % 10
        word = "тысяча" if last == 1 and t % 100 != 11 else "тысячи" if last in (2, 3, 4) and not 11 <= t % 100 <= 14 else "тысяч"
        head = number_words(t).replace("один", "одна").replace("два", "две") if t % 100 not in range(11, 20) else number_words(t)
        return head + " " + word + ("" if n % 1000 == 0 else " " + number_words(n % 1000))
    return " ".join(ONES[int(d)] for d in str(n))


def prepare(text):
    text = text.replace(" ", " ")
    text = re.sub(r"[A-Za-z][A-Za-z0-9.]*", lambda m: NAMES.get(m.group(0).lower().rstrip("."), "".join(LAT.get(c, "") for c in m.group(0).lower() if c.isalpha()) or ""), text)
    text = re.sub(r"\d+", lambda m: number_words(int(m.group(0))) if len(m.group(0)) <= 6 else m.group(0), text)
    text = re.sub(r"[^\w\s.,!?;:\-—()]", " ", text, flags=re.UNICODE)
    return re.sub(r"\s+", " ", text).strip()


def chunks(text, limit=380):
    parts, cur = [], ""
    for s in re.split(r"(?<=[.!?;])\s+", text):
        if len(cur) + len(s) + 1 > limit and cur:
            parts.append(cur)
            cur = s
        else:
            cur = (cur + " " + s).strip()
    if cur:
        parts.append(cur)
    out = []
    for p in parts:
        while len(p) > limit:
            cut = p.rfind(" ", 0, limit)
            cut = cut if cut > 40 else limit
            out.append(p[:cut])
            p = p[cut:].strip()
        if p:
            out.append(p)
    return out


def synth(text, speaker):
    speaker = speaker if speaker in SPEAKERS else "xenia"
    pieces = []
    pause = torch.zeros(int(RATE * 0.18))
    for part in chunks(prepare(text)):
        if not re.search(r"[а-яё]", part, flags=re.I):
            continue
        pieces.append(model.apply_tts(text=part, speaker=speaker, sample_rate=RATE, put_accent=True, put_yo=True))
        pieces.append(pause)
    if not pieces:
        raise ValueError("nothing to say")
    audio = torch.cat(pieces)
    pcm = (audio.clamp(-1, 1) * 32767).to(torch.int16).numpy().tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm)
    return buf.getvalue()


def edge_synth(text, voice):
    """Microsoft neural voice (cloud): the text goes to Microsoft's speech service. Returns mp3 bytes."""
    import asyncio
    import edge_tts

    async def run():
        out = b""
        async for chunk in edge_tts.Communicate(" ".join(chunks(prepare(text))), voice, rate="-3%").stream():
            if chunk["type"] == "audio":
                out += chunk["data"]
        return out

    data = asyncio.run(run())
    if not data:
        raise ValueError("edge returned nothing")
    return data


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        return

    def _deny(self):
        self.send_response(403)
        self.end_headers()

    def do_GET(self):
        if self.headers.get("X-Token") != TOKEN:
            return self._deny()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ok")

    def do_POST(self):
        if self.headers.get("X-Token") != TOKEN or self.path != "/tts":
            return self._deny()
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            text = str(body.get("text", ""))[:1500]
            speaker = str(body.get("speaker", "xenia"))
            kind = "audio/wav"
            if speaker in EDGE_VOICES:
                try:
                    wav = edge_synth(text, EDGE_VOICES[speaker])
                    kind = "audio/mpeg"
                except Exception:  # no network: the local voice answers instead
                    wav = synth(text, EDGE_FALLBACK[speaker])
            else:
                wav = synth(text, speaker)
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(wav)))
            self.end_headers()
            self.wfile.write(wav)
        except Exception as error:  # the app falls back to the Windows voice
            msg = str(error).encode("utf-8")[:300]
            self.send_response(500)
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)


if __name__ == "__main__":
    synth("Голос готов.", "xenia")  # warm up before saying READY
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    print("READY", server.server_address[1], flush=True)
    sys.stdout.flush()
    server.serve_forever()
