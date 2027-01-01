"""Rook's medium voice, run locally: Qwen3-TTS 0.6B, cloning Rook's own voices.

On an Apple Silicon Mac it runs on MLX. On Linux it runs qwentts.cpp (GGML) on an NVIDIA GPU through CUDA.
It answers on loopback with the same HTTP interface as the remote medium voice server.
  GET  /health   -> {"loaded": bool, "model": ..., "default_voice": ..., "voices": [...], "temperature": {...},
                     "custom_voices": [...], "custom_voices_dir": "..."}
  POST /load     {"voice": "sound-engineer"} -> load the model and warm the named voice
  POST /unload   -> free its memory
  POST /tts      {"text": "...", "voice": "sound-engineer", "language": "English", "temperature": 0.9}
                 -> streamed 24 kHz mono 16-bit WAV; the first byte is the first audio

  python medium_voice.py             serve on 127.0.0.1:8090 (ROOK_MEDIUM_PORT)
  python medium_voice.py --download  fetch the pinned model and exit (the installer runs this)
"""

import contextlib
import gc
import json
import multiprocessing as mp
import os
import re
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

import desk
from settings import MEDIUM_VOICE_RENAMES

VOICE_DIR = Path(__file__).resolve().parent.parent / "assets/voices/medium"
# A voice reference says this line, unless a <voice>.txt beside its clip holds its own words.
# The voices were designed with Qwen3-TTS VoiceDesign.
REF_TEXT = ("Morning. I went through the overnight logs and nothing is on fire. "
            "The deploy can wait until after coffee, and honestly, so can the inbox.")
VOICES = {path.stem: path for path in sorted(VOICE_DIR.glob("*.wav"))}
REF_TEXTS = {name: text.read_text().strip() if (text := path.with_suffix(".txt")).exists() else REF_TEXT
             for name, path in VOICES.items()}
DEFAULT_VOICE = "sound-engineer"
# Measured on an M4 Pro (2026-11-25): 8-bit runs at RTF 0.27 and 4-bit at 0.23, and both read back at 99%.
MODELS = {
    "8bit": ("mlx-community/Qwen3-TTS-12Hz-0.6B-Base-8bit", "50f45ef0047cde7e84c2ef04326acb8ada2436a7"),
    "4bit": ("mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit", "0d6bb6fe33f92d47a507e23b9148940e8366ab5b"),
}
# Linux: GGUF builds for qwentts.cpp. Measured on an RTX 5090 (2026-11-25): BF16 and Q8_0 both run at RTF 0.07
# with the first audio in 0.05 s, 4 times faster than the torch CUDA-graph route of the remote server.
GGUF = ("Serveurperso/Qwen3-TTS-GGUF", "b7ee2e8c7459c3bea99da23e3d178125a7d1713c")
MAC = sys.platform == "darwin"
QUANT = os.environ.get("ROOK_MEDIUM_QUANT", "8bit" if MAC else "BF16")
MODEL_NAME = MODELS[QUANT][0] if MAC else f"{GGUF[0]}:{QUANT}"
SAMPLE_RATE = 24000
CACHE = desk.LazyPath(lambda: Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") / "rook/medium-voice/models")
PORT = int(os.environ.get("ROOK_MEDIUM_PORT", "8090"))
CHUNK_SECONDS = 0.32  # 4 codec steps per chunk, as on the remote server.
MAX_TEXT = 2000
TEMPERATURE = {"default": 0.9, "min": 0.5, "max": 1.2}  # The same limits as the remote server.
CLIP_FADE_MS = 30
# Qwen3-TTS sampling on every engine (2027-01-01). The model often picks its end code while the last sound is still
# loud, and the causal codec decoder cannot add the release, so the last syllable stops short ("remind" for
# "reminder"). One more frame after the first end code lets the talker finish the sound. mlx-audio also forces a 1.5
# repetition penalty on cloned voices, which doubles those cuts, so Rook uses the model's own 1.05. qwentts.cpp
# samples natively: it gets the penalty but not the hold.
QWEN_REPETITION_PENALTY = 1.05
QWEN_END_HOLD_FRAMES = 1
# Cap MLX's reusable Metal buffer pool on Mac so buffers stay warm between sentences without growing unbounded.
MLX_CACHE_LIMIT_BYTES = 256 * 1024 * 1024
# The user's own voices: <name>.wav or <name>/ref.wav (or .mp3) in custom_voice_dir(), each with an optional .txt of
# the clip's exact words, else the words in default.txt there. Without words a voice clones from the speaker embedding
# alone, a looser likeness.
CUSTOM_RESCAN_SECONDS = 2.0
CUSTOM_CLIP_TYPES = (".wav", ".mp3")  # A .wav wins when both hold one name. ffmpeg decodes an .mp3.
CUSTOM_LUFS = -22.5  # A clip's loudness sets its voice's loudness. The built-in clips sit at -20 to -24 LUFS.
CUSTOM_PEAK = 10 ** (-1 / 20)  # A -1 dBFS sample-peak ceiling. A gentle limiter holds it when the gain would clip.
_custom = {"at": float("-inf"), "dir": None, "voices": {}}


def custom_voice_dir():
    return Path(os.environ.get("ROOK_CUSTOM_VOICES_DIR") or desk.config_dir() / "rook/voices").expanduser()


def custom_voices():
    """{name: clip} for the user's own voices, read again at most every CUSTOM_RESCAN_SECONDS. A name is the file or
    folder name in lowercase with hyphens. A name that a built-in voice or a retired voice holds is skipped."""
    folder = custom_voice_dir()
    if _custom["dir"] == folder and time.monotonic() - _custom["at"] < CUSTOM_RESCAN_SECONDS:
        return _custom["voices"]
    found = {}
    with contextlib.suppress(OSError):
        for entry in sorted(folder.iterdir(), key=lambda e: (e.stem, e.suffix.lower() != ".wav", e.name)):
            clip = next((entry / f"ref{t}" for t in CUSTOM_CLIP_TYPES if (entry / f"ref{t}").is_file()),
                        entry) if entry.is_dir() else entry
            name = re.sub(r"[^a-z0-9]+", "-", (entry.name if entry.is_dir() else entry.stem).lower().replace("'", ""))
            name = name.strip("-")
            if (clip.suffix.lower() in CUSTOM_CLIP_TYPES and clip.is_file() and name and name not in found
                    and name not in VOICES and name not in MEDIUM_VOICE_RENAMES):
                found[name] = clip
    _custom.update(at=time.monotonic(), dir=folder, voices=found)
    return found


def custom_voice(name):
    """(clip, words or None) for the user's voice name, or None when there is none. The first use writes a copy at
    24 kHz mono 16-bit and CUSTOM_LUFS to the cache. The user's own file never changes."""
    import wave
    clip = custom_voices().get(name)
    if clip is None:
        return None
    words = clip.with_suffix(".txt")
    words = words.read_text().strip() if words.is_file() else ""
    shared = custom_voice_dir() / "default.txt"  # One set of words for every voice whose own .txt is missing or empty.
    words = words or (shared.read_text().strip() if shared.is_file() else "")
    size, mtime = clip.stat().st_size, clip.stat().st_mtime_ns
    cache = desk.cache_dir() / "rook/custom-voices"
    out = cache / f"{name}.{size}-{mtime}.wav"
    if not out.exists():
        audio = level(*(read_mp3(clip) if clip.suffix.lower() == ".mp3" else read_wav(clip)))
        cache.mkdir(parents=True, exist_ok=True)
        for old in cache.glob(f"{name}.*.wav"):  # A name holds only letters, digits and hyphens, so the dot ends it.
            old.unlink(missing_ok=True)
        part = out.with_suffix(f".{os.getpid()}-{threading.get_ident()}.part")
        with wave.open(str(part), "wb") as copy:
            copy.setnchannels(1)
            copy.setsampwidth(2)
            copy.setframerate(SAMPLE_RATE)
            copy.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
        os.replace(part, out)
    return str(out), words or None


def read_mp3(path):
    """(mono float32 samples, SAMPLE_RATE) from an MP3 file, decoded by ffmpeg."""
    import subprocess
    name = Path(path).name
    try:
        done = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "1",
                               "-ar", str(SAMPLE_RATE), "-"], capture_output=True, check=True)
    except FileNotFoundError:
        raise ValueError(f"Rook needs ffmpeg to read {name}. Install ffmpeg or save the clip as a WAV file.") from None
    except subprocess.CalledProcessError as error:
        raise ValueError(f"ffmpeg cannot read {name}: {error.stderr.decode(errors='replace').strip()}") from None
    if len(done.stdout) < 4:
        raise ValueError(f"{name} holds no audio")
    return np.frombuffer(done.stdout[:len(done.stdout) // 4 * 4], "<f4").copy(), SAMPLE_RATE


def read_wav(path):
    """(mono float32 samples, sample rate) from a PCM or float WAV file."""
    data = Path(path).read_bytes()
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError(f"{Path(path).name} is not a WAV file")
    pos, fmt, size = 12, None, 0
    while pos + 8 <= len(data):
        kind, size = data[pos:pos + 4], struct.unpack_from("<I", data, pos + 4)[0]
        if kind == b"fmt ":
            tag, channels, rate, _, _, bits = struct.unpack_from("<HHIIHH", data, pos + 8)
            fmt = struct.unpack_from("<H", data, pos + 32)[0] if tag == 0xFFFE else tag, channels, rate, bits
        elif kind == b"data" and fmt:
            break
        pos += 8 + size + (size & 1)
    else:
        raise ValueError(f"{Path(path).name} holds no audio")
    tag, channels, rate, bits = fmt
    frame = bits // 8 * channels
    raw = data[pos + 8:pos + 8 + size]
    raw = raw[:len(raw) // frame * frame]
    if tag == 3 and bits in (32, 64):
        audio = np.frombuffer(raw, f"<f{bits // 8}").astype(np.float32)
    elif tag == 1 and bits == 8:
        audio = (np.frombuffer(raw, np.uint8).astype(np.float32) - 128) / 128
    elif tag == 1 and bits in (16, 32):
        audio = np.frombuffer(raw, f"<i{bits // 8}").astype(np.float32) / 2 ** (bits - 1)
    elif tag == 1 and bits == 24:
        b = np.frombuffer(raw, np.uint8).reshape(-1, 3).astype(np.int32)
        audio = (b[:, 0] | b[:, 1] << 8 | (b[:, 2] ^ 128) - 128 << 16).astype(np.float32) / 2 ** 23
    else:
        raise ValueError(f"Rook cannot read {Path(path).name}. Save it as a 16-bit PCM WAV file.")
    return audio.reshape(-1, channels).mean(axis=1), rate


def resample(audio, rate, to):
    if rate == to:
        return audio
    unit = rate // np.gcd(rate, to)  # Padded to unit times a power of two, both FFT lengths stay fast.
    padded = unit * 2 ** int(np.ceil(np.log2(max(1, len(audio) / unit))))
    n = padded * to // rate
    return np.fft.irfft(np.fft.rfft(audio, padded)[:n // 2 + 1], n)[:round(len(audio) * to / rate)] * (n / padded)


def loudness(audio, rate):
    """Integrated loudness in LUFS by ITU-R BS.1770 for one channel, or None for silence. The K-weighting filters
    apply in the frequency domain, so numpy alone measures it."""
    size = 2 ** int(np.ceil(np.log2(len(audio) + rate)))  # A fast FFT length, with a second of room for the filters.
    spectrum = np.fft.rfft(audio, size)
    back = np.exp(-2j * np.pi * np.fft.rfftfreq(size, 1 / rate) / rate)  # z^-1 at each bin
    for gain, q, corner, shelf in ((4.0, 2 ** -0.5, 1500.0, True), (0.0, 0.5, 38.0, False)):
        w0 = 2 * np.pi * corner / rate
        cos, alpha = np.cos(w0), np.sin(w0) / (2 * q)
        if shelf:
            a = 10 ** (gain / 40)
            r = 2 * np.sqrt(a) * alpha
            num = (a * ((a + 1) + (a - 1) * cos + r), -2 * a * ((a - 1) + (a + 1) * cos), a * ((a + 1) + (a - 1) * cos - r))
            den = ((a + 1) - (a - 1) * cos + r, 2 * ((a - 1) - (a + 1) * cos), (a + 1) - (a - 1) * cos - r)
        else:
            num, den = ((1 + cos) / 2, -(1 + cos), (1 + cos) / 2), (1 + alpha, -2 * cos, 1 - alpha)
        spectrum *= np.abs(np.polyval(num[::-1], back) / np.polyval(den[::-1], back))
    weighted = np.fft.irfft(spectrum, size)[:len(audio)]
    block, step = int(0.4 * rate), int(0.1 * rate)
    power = np.concatenate([[0.0], np.cumsum(weighted ** 2)])
    starts = np.arange(0, len(weighted) - block + 1, step)
    blocks = (power[starts + block] - power[starts]) / block
    blocks = blocks[blocks > 10 ** ((-70 + 0.691) / 10)]  # The absolute gate, -70 LUFS.
    if not len(blocks):
        return None
    blocks = blocks[blocks > blocks.mean() / 10]  # The relative gate, 10 LU under the mean.
    return -0.691 + 10 * np.log10(blocks.mean())


def limit(audio, ceiling, rate):
    """Hold every sample under ceiling with a smooth gain: the lowest needed gain within 10 ms, averaged over 20 ms."""
    gain = np.minimum(1.0, ceiling / np.maximum(np.abs(audio), 1e-12))
    if gain.min() >= 1.0:
        return audio
    radius, span, step = int(rate * 0.01), 0, 1
    while span < radius:  # A running minimum over radius samples each side, doubling its reach each pass.
        k = min(step, radius - span)
        ones = np.ones(k)
        gain = np.minimum(gain, np.minimum(np.concatenate([gain[k:], ones]), np.concatenate([ones, gain[:-k]])))
        span, step = span + k, step * 2
    total = np.concatenate([[0.0], np.cumsum(np.pad(gain, radius, mode="edge"))])
    gain = (total[2 * radius + 1:] - total[:len(audio)]) / (2 * radius + 1)
    return np.clip(audio * gain, -ceiling, ceiling)


def level(audio, rate):
    """The clip at SAMPLE_RATE and CUSTOM_LUFS, its peaks under CUSTOM_PEAK."""
    audio = resample(audio, rate, SAMPLE_RATE)
    loud = loudness(audio, SAMPLE_RATE)
    if loud is None:
        raise ValueError("the clip is silent or shorter than half a second")
    return limit(audio * 10 ** ((CUSTOM_LUFS - loud) / 20), CUSTOM_PEAK, SAMPLE_RATE)


def _configure_mlx_cache():
    """Set a bounded MLX Metal cache limit so buffers reuse cleanly across /tts calls."""
    try:
        import mlx.core as mx
    except ImportError:
        return
    setter = getattr(mx, "set_cache_limit", None) or getattr(getattr(mx, "metal", None), "set_cache_limit", None)
    if callable(setter):
        setter(MLX_CACHE_LIMIT_BYTES)


@contextlib.contextmanager
def _keep_metal_cache():
    """Suppress mlx-audio's per-request mx.clear_cache() during /tts while keeping unload() able to clear cache."""
    try:
        import mlx.core as mx
    except ImportError:
        yield
        return
    clear = getattr(mx, "clear_cache", None)
    if not callable(clear):
        yield
        return
    mx.clear_cache = lambda: None
    try:
        yield
    finally:
        mx.clear_cache = clear


def _cache_speaker_embeddings(model, refs):
    """Cache extract_speaker_embedding() per loaded reference clip; mlx-audio 0.6.8 skips caching it on /tts."""
    extract = getattr(model, "extract_speaker_embedding", None)
    if not callable(extract):
        return
    cache = {}

    def cached(audio, sr=SAMPLE_RATE):
        key = (id(audio), sr)
        entry = cache.get(key)
        if entry is not None and entry[0] is audio:
            return entry[1]
        embed = extract(audio, sr)
        if any(ref is audio for ref in refs.values()):
            for old in [k for k, (kept, _) in cache.items() if not any(ref is kept for ref in refs.values())]:
                del cache[old]  # A user's voice that refs let go.
            cache[key] = (audio, embed)
        return embed

    model.extract_speaker_embedding = cached


def _hold_the_end(model):
    """Give an mlx-audio Qwen3-TTS talker QWEN_REPETITION_PENALTY, and QWEN_END_HOLD_FRAMES more frames after its
    first end code, drawn with the end code masked."""
    sample = getattr(model, "_sample_token", None)
    eos = getattr(getattr(getattr(model, "config", None), "talker_config", None), "codec_eos_token_id", None)
    if not callable(sample) or not isinstance(eos, int):
        return
    left = [None]  # Frames still to make after this take's first end code, or None before it.

    def talker_sample(logits, *args, suppress_tokens=None, **kw):
        if suppress_tokens is None or args:  # The code predictor's other codebooks.
            return sample(logits, *args, suppress_tokens=suppress_tokens, **kw)
        kw["repetition_penalty"] = QWEN_REPETITION_PENALTY
        if not kw.get("generated_tokens"):  # A take's first frame.
            left[0] = None
        if left[0] == 0:
            import mlx.core as mx
            tok = sample(logits, suppress_tokens=suppress_tokens, **kw)
            return mx.full(tok.shape, eos, dtype=tok.dtype)
        if left[0] is None:
            tok = sample(logits, suppress_tokens=suppress_tokens, **kw)
            if int(tok[0, 0]) != eos or QWEN_END_HOLD_FRAMES < 1:
                return tok
            left[0] = QWEN_END_HOLD_FRAMES
        left[0] -= 1
        return sample(logits, suppress_tokens=[*suppress_tokens, eos], **kw)

    model._sample_token = talker_sample


def max_audio_seconds(text):
    """Per-request audio safety ceiling (>2x normal English TTS speed plus 6 s cushion) for missed EOS."""
    return max(8.0, len(text) / 8.0 + 6.0)


def model_path(download=False):
    from huggingface_hub import hf_hub_download, snapshot_download
    if not MAC:  # The talker and the codec, as two GGUF files.
        return [Path(hf_hub_download(GGUF[0], name, revision=GGUF[1], cache_dir=str(CACHE), local_files_only=not download))
                for name in (f"qwen-talker-0.6b-base-{QUANT}.gguf", f"qwen-tokenizer-12hz-{QUANT}.gguf")]
    repo, revision = MODELS[QUANT]
    return Path(snapshot_download(repo, revision=revision, cache_dir=str(CACHE), local_files_only=not download))


def load_ggml():
    import ctypes

    import nvidia  # The CUDA runtime and cuBLAS come from pip wheels, so the system needs only the NVIDIA driver.
    base = Path(list(nvidia.__path__)[0])
    for lib in ("cuda_runtime/lib/libcudart.so.12", "cublas/lib/libcublasLt.so.12", "cublas/lib/libcublas.so.12"):
        ctypes.CDLL(str(base / lib), mode=ctypes.RTLD_GLOBAL)
    from qwentts_cpp import QwenTTS
    return QwenTTS(*model_path(), log_level="error")


def load_ref(model, path):
    path = str(path)
    if MAC:
        from mlx_audio.utils import load_audio
        return load_audio(path, sample_rate=model.sample_rate)
    import wave
    # The clips, and the copies of the user's own, are 24 kHz mono 16-bit. Add 0.5 s of silence as upstream does.
    with wave.open(path) as clip:
        audio = np.frombuffer(clip.readframes(clip.getnframes()), "<i2").astype(np.float32) / 32768
    return model.extract_voice_ref(np.concatenate([audio, np.zeros(SAMPLE_RATE // 2, np.float32)]))


class Engine:
    def __init__(self):
        self.lock = threading.Lock()  # ponytail: one request at a time, as on the remote server.
        self.model = None
        self.refs = {}

    def load(self, voice=None):
        if self.model is not None:
            return
        refs = {}
        if MAC:
            from mlx_audio.tts.utils import load_model
            _configure_mlx_cache()
            model = load_model(model_path())
            _cache_speaker_embeddings(model, refs)
            _hold_the_end(model)
        else:
            model = load_ggml()
        if not isinstance(voice, str) or voice not in VOICES:
            voice = DEFAULT_VOICE
        for _ in self.speak({"text": "Ready.", "voice": voice, "language": "English", "temperature": 0.9},
                            model, refs):
            pass
        self.model, self.refs = model, refs  # /health says loaded only once the warm-up is done.

    def unload(self):
        import mlx.core as mx
        self.model, self.refs = None, {}
        gc.collect()
        mx.clear_cache()

    def speak(self, req, model=None, refs=None):
        model, refs = model if model is not None else self.model, refs if refs is not None else self.refs
        voice = req["voice"]
        clip, words = req.get("custom") or (VOICES[voice], REF_TEXTS[voice])
        key = clip if "custom" in req else voice  # A replaced clip gets a new copy, so a new key.
        if key not in refs:
            if "custom" in req:  # One of the user's own voices stays ready at a time, beside the built-in ones.
                for old in [k for k in refs if k not in VOICES]:
                    del refs[old]
            refs[key] = load_ref(model, clip)
        limit = max(1, int(max_audio_seconds(req["text"]) * SAMPLE_RATE))
        emitted = 0

        def bounded(stream):
            nonlocal emitted
            for audio in stream:
                arr = np.asarray(audio, dtype=np.float32).reshape(-1)
                if emitted + len(arr) >= limit:
                    keep = max(0, limit - emitted)
                    if keep:
                        tail = np.array(arr[:keep], dtype=np.float32, copy=True)
                        fade = min(len(tail), max(1, int(SAMPLE_RATE * CLIP_FADE_MS / 1000)))
                        tail[-fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32) if fade > 1 else 0.0
                        yield tail
                    print(f"The medium voice clipped runaway audio at {limit / SAMPLE_RATE:.1f} s",
                          file=sys.stderr, flush=True)
                    return
                emitted += len(arr)
                yield arr

        if not MAC:
            ref = refs[key]
            codes = {"ref_codes": ref.ref_codes, "ref_text": words} if words else {}  # No words: the embedding alone.
            yield from bounded(audio for audio, _ in model.stream(
                text=req["text"], lang=req["language"].lower(), ref_spk_emb=ref.ref_spk_emb,
                temperature=req["temperature"], repetition_penalty=QWEN_REPETITION_PENALTY,
                codec_chunk_sec=CHUNK_SECONDS, **codes))
            return
        with _keep_metal_cache():  # With ref_text None, mlx-audio clones from the speaker embedding alone.
            yield from bounded(result.audio for result in model.generate(
                text=req["text"], ref_audio=refs[key], ref_text=words,
                lang_code=req["language"].lower(), temperature=req["temperature"],
                stream=True, streaming_interval=CHUNK_SECONDS))


def child(conn, cancel, voice):
    engine = Engine()
    engine.load(voice)
    conn.send("ready")
    while True:
        req = conn.recv()
        cancel.clear()
        try:
            for audio in engine.speak(req):
                if cancel.is_set():
                    break
                conn.send(audio)
            conn.send(None)
        except Exception as error:
            conn.send(f"{error!r}")


class ChildEngine:
    """Linux: the model runs in a child process, so /unload gives back all graphics memory and a crash in
    the native library cannot take the server down. The design is the same as the remote server's."""

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = self.conn = None
        self.cancel = mp.get_context("spawn").Event()

    @property
    def model(self):
        return self.proc if self.proc is not None and self.proc.is_alive() else None

    def load(self, voice=None):
        if self.model is not None:
            return
        ctx = mp.get_context("spawn")
        self.conn, end = ctx.Pipe()
        self.proc = ctx.Process(target=child, args=(end, self.cancel, voice), daemon=True)
        self.proc.start()
        end.close()  # A crash in the child now raises EOFError here instead of hanging.
        if self.conn.recv() != "ready":
            raise RuntimeError("the model child did not start")

    def unload(self):
        if self.proc is not None:
            self.proc.kill()
            self.proc.join()
        self.proc = self.conn = None

    def speak(self, req):
        self.conn.send(req)
        finished = False
        try:
            while isinstance(item := self.conn.recv(), np.ndarray):
                yield item
            finished = True
        finally:  # A stop: tell the child, then read to its end, so the pipe is clean for the next request.
            if not finished:
                self.cancel.set()
                while isinstance(self.conn.recv(), np.ndarray):
                    pass
        if item is not None:  # The child's error, as text.
            raise RuntimeError(item)


ENGINE = Engine() if MAC else ChildEngine()


def wav_header(sr):
    # Unknown length: data size 0xFFFFFFFF. Players and decoders read to EOF.
    return (b"RIFF" + struct.pack("<I", 0xFFFFFFFF) + b"WAVEfmt "
            + struct.pack("<IHHIIHH", 16, 1, 1, sr, sr * 2, 2, 16)
            + b"data" + struct.pack("<I", 0xFFFFFFFF))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):  # Request lines would log nothing useful; replies never log their text.
        pass

    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/health":
            return self.reply(404, {"error": "not found"})
        custom = custom_voices()
        self.reply(200, {"loaded": ENGINE.model is not None, "model": MODEL_NAME, "default_voice": DEFAULT_VOICE,
                         "voices": sorted([*VOICES, *custom]), "temperature": TEMPERATURE,
                         "custom_voices": sorted(custom), "custom_voices_dir": str(custom_voice_dir())})

    def do_POST(self):
        if self.path in ("/load", "/unload"):
            voice = None
            if self.path == "/load":
                try:
                    body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                except ValueError:
                    return self.reply(400, {"error": "body must be JSON"})
                if isinstance(body, dict):
                    voice = body.get("voice")
            with ENGINE.lock:
                try:
                    ENGINE.load(voice) if self.path == "/load" else ENGINE.unload()
                except Exception as error:
                    print(f"The medium voice failed to load: {error!r}", file=sys.stderr, flush=True)
                    ENGINE.unload()
                    return self.reply(500, {"error": "model failed to load, see the server log"})
            return self.reply(200, {"loaded": ENGINE.model is not None})
        if self.path != "/tts":
            return self.reply(404, {"error": "not found"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            text = str(body.get("text", "")).strip()
        except (ValueError, AttributeError):
            return self.reply(400, {"error": "body must be JSON with a text field"})
        if not text or len(text) > MAX_TEXT:
            return self.reply(400, {"error": f"text must be 1 to {MAX_TEXT} characters"})
        voice = body.get("voice") or DEFAULT_VOICE
        custom = None
        if isinstance(voice, str) and voice not in VOICES:
            try:
                custom = custom_voice(voice)
            except (OSError, ValueError) as error:
                print(f"The voice {voice!r} could not be prepared: {error}", file=sys.stderr, flush=True)
        # A saved voice this server no longer has, such as a retired one, speaks as the default.
        if voice not in VOICES and custom is None:
            print(f"There is no voice {voice!r}, so {DEFAULT_VOICE} speaks.", file=sys.stderr, flush=True)
            voice = DEFAULT_VOICE
        temp = body.get("temperature")
        temp = TEMPERATURE["default"] if temp is None else temp
        if isinstance(temp, bool) or not isinstance(temp, (int, float)) or temp != temp:
            return self.reply(400, {"error": "temperature must be a number"})
        temp = min(max(float(temp), TEMPERATURE["min"]), TEMPERATURE["max"])
        req = {"text": text, "voice": voice, "language": str(body.get("language") or "English"), "temperature": temp}
        if custom:
            req["custom"] = custom
        with ENGINE.lock:
            if ENGINE.model is None:  # speech.py loads first; a bare /tts gets the same 503 a cold server gives.
                return self.reply(503, {"error": "the model is not loaded; POST /load first"})
            started = False
            try:
                for audio in ENGINE.speak(req):
                    if not started:  # Headers wait for the first chunk: first byte = first audio.
                        self.send_response(200)
                        self.send_header("Content-Type", "audio/wav")
                        self.send_header("X-TTS-Temperature", str(temp))
                        self.end_headers()
                        self.wfile.write(wav_header(SAMPLE_RATE))
                        started = True
                    self.wfile.write((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
                    self.wfile.flush()
            except OSError:
                pass  # The client went away (a stop): leaving the loop stops the generation.
            except Exception as error:
                print(f"The medium voice failed mid-request: {error!r}", file=sys.stderr, flush=True)
                if not started:
                    self.reply(500, {"error": "tts failed, see the server log"})


PINNED = Path(__file__).resolve().parent.parent / "install/medium-voice-model-8bit.json"


def check_end_hold():
    """The talker makes QWEN_END_HOLD_FRAMES frames past its first end code, then ends, at the model's penalty."""
    from types import SimpleNamespace
    from unittest.mock import patch
    eos, picks, calls = 7, [], []

    def sample(logits, suppress_tokens=None, **kw):
        calls.append((suppress_tokens, kw.get("repetition_penalty")))
        return np.array([[eos if suppress_tokens is not None and eos not in suppress_tokens and picks.pop(0) else 3]])

    talker = SimpleNamespace(codec_eos_token_id=eos)
    model = SimpleNamespace(_sample_token=sample, config=SimpleNamespace(talker_config=talker))
    _hold_the_end(model)
    fake_mx = SimpleNamespace(full=np.full)
    with patch.dict(sys.modules, {"mlx": SimpleNamespace(core=fake_mx), "mlx.core": fake_mx}):
        for _ in range(2):  # The second take starts fresh.
            picks[:] = [False, False, True, False]
            made = [int(model._sample_token(None, suppress_tokens=[9], repetition_penalty=1.5,
                                            generated_tokens=list(range(step)) or None)[0, 0]) for step in range(4)]
            assert made == [3, 3, 3, eos], made  # The end code on frame 2 became a hold frame, and frame 3 ends.
        assert calls[2] == ([9], 1.05) and calls[3] == ([9, eos], 1.05), calls
        assert int(model._sample_token(None, temperature=0.9)[0, 0]) == 3 and calls[-1] == (None, None)


def check_load():
    """Exercise HTTP load, voice switching and the user's own voices with stand-in MLX and GGML models."""
    import tempfile
    import wave
    from http.client import HTTPConnection
    from types import SimpleNamespace
    from unittest.mock import Mock, patch

    # The user's own voices: a quiet 44.1 kHz stereo clip under a folded name, one in a folder, and two names a
    # built-in or a retired voice holds, which are skipped.
    scratch = Path(tempfile.mkdtemp())
    own = scratch / "voices"
    rate = 44100
    tone = 0.02 * np.sin(2 * np.pi * 220 * np.arange(2 * rate) / rate) * (1.5 + np.sin(2 * np.pi * 3 * np.arange(2 * rate) / rate))
    for name in ("My_Voice.wav", "Desk Lamp/ref.wav", f"{DEFAULT_VOICE.replace('-', ' ').title()}.wav", "ember.wav"):
        (own / name).parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(own / name), "wb") as clip:
            clip.setnchannels(2)
            clip.setsampwidth(2)
            clip.setframerate(rate)
            clip.writeframes((np.repeat(tone, 2) * 32767).astype("<i2").tobytes())
    for name in ("Radio Host.mp3", "My_Voice.mp3"):  # A stand-in ffmpeg decodes them. The .wav of my-voice wins.
        (own / name).write_bytes(b"ID3")
    decoded = SimpleNamespace(stdout=tone[::2].astype("<f4").tobytes())

    other = next(name for name in VOICES if name != DEFAULT_VOICE)
    audio = np.array([0.25, -0.25], dtype=np.float32)
    other_audio = np.array([0.5, -0.5], dtype=np.float32)
    clear_calls = []
    cache_limits = []
    fake_mx = SimpleNamespace(clear_cache=lambda: clear_calls.append("clear"),
                              set_cache_limit=lambda n: cache_limits.append(n))
    spk_extract = Mock(side_effect=lambda ref, sr=SAMPLE_RATE: ("spk", id(ref), sr))
    model = Mock(sample_rate=SAMPLE_RATE)

    def fake_generate(**kw):
        model.extract_speaker_embedding(kw["ref_audio"])
        yield SimpleNamespace(audio=audio)
        fake_mx.clear_cache()

    model.generate.side_effect = fake_generate
    model.stream.side_effect = lambda **_kw: iter([(audio, None)])
    model.extract_voice_ref.return_value = SimpleNamespace(ref_spk_emb="embedding", ref_codes="codes")
    mlx_ref = Mock(side_effect=lambda path, **_kw: other_audio if other in path else audio)
    imports = {"mlx": SimpleNamespace(core=fake_mx), "mlx.core": fake_mx,
               "mlx_audio.tts.utils": SimpleNamespace(load_model=Mock(return_value=model)),
               "mlx_audio.utils": SimpleNamespace(load_audio=mlx_ref)}
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()

    def request(method, path, body=None):
        conn = HTTPConnection(*srv.server_address, timeout=2)
        try:
            conn.request(method, path, None if body is None else json.dumps(body))
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    try:
        for mac in (True, False):
            model.reset_mock()
            model.extract_speaker_embedding = spk_extract
            spk_extract.reset_mock()
            mlx_ref.reset_mock()
            clear_calls.clear()
            cache_limits.clear()
            engine = Engine()
            with patch.dict(globals(), MAC=mac, ENGINE=engine), patch.dict(sys.modules, imports), \
                    patch(__name__ + ".load_ggml", return_value=model), patch(__name__ + ".model_path"):
                assert request("POST", "/load", {"voice": other})[0] == 200
                assert list(engine.refs) == [other]
                ref_loader, synthesis = (mlx_ref, model.generate) if mac else (model.extract_voice_ref, model.stream)
                assert ref_loader.call_count == synthesis.call_count == 1
                assert synthesis.call_args.kwargs["text"] == "Ready."
                if mac:
                    assert spk_extract.call_count == 1 and cache_limits == [MLX_CACHE_LIMIT_BYTES]
                    assert clear_calls == []
                health = json.loads(request("GET", "/health")[1])
                assert health["loaded"] is True and health["voices"] == sorted(VOICES)
                status, wav = request("POST", "/tts", {"voice": DEFAULT_VOICE, "text": "Hello."})
                assert status == 200 and wav[:4] == b"RIFF" and len(wav) == 48
                assert list(engine.refs) == [other, DEFAULT_VOICE] and ref_loader.call_count == 2
                assert synthesis.call_args.kwargs["text"] == "Hello."
                assert request("POST", "/tts", {"voice": DEFAULT_VOICE, "text": "Again."})[0] == 200
                assert ref_loader.call_count == 2
                cache = scratch / f"cache-{mac}"
                with patch.dict(os.environ, ROOK_CUSTOM_VOICES_DIR=str(own), XDG_CACHE_HOME=str(cache)):
                    health = json.loads(request("GET", "/health")[1])
                    assert health["custom_voices"] == ["desk-lamp", "my-voice", "radio-host"], health["custom_voices"]
                    assert health["voices"] == sorted([*VOICES, "desk-lamp", "my-voice", "radio-host"])
                    assert health["custom_voices_dir"] == str(own)
                    assert not cache.exists() and list(engine.refs) == [other, DEFAULT_VOICE]  # Not prepared yet.
                    assert request("POST", "/tts", {"voice": "my-voice", "text": "Mine."})[0] == 200
                    copy = next((cache / "rook/custom-voices").glob("my-voice.*.wav"))
                    assert custom_voices()["my-voice"].suffix == ".wav"
                    assert list(engine.refs) == [other, DEFAULT_VOICE, str(copy)] and ref_loader.call_count == 3
                    leveled, copy_rate = read_wav(copy)
                    assert copy_rate == SAMPLE_RATE and abs(loudness(leveled, SAMPLE_RATE) - CUSTOM_LUFS) < 0.3
                    spoken = synthesis.call_args.kwargs  # No words: the speaker embedding alone.
                    assert spoken["ref_text"] is None if mac else "ref_text" not in spoken and "ref_codes" not in spoken
                    (own / "My_Voice.txt").write_text("These are my words.\n")
                    assert request("POST", "/tts", {"voice": "my-voice", "text": "Mine again."})[0] == 200
                    assert ref_loader.call_count == 3 and synthesis.call_args.kwargs["ref_text"] == "These are my words."
                    (own / "default.txt").write_text("Shared words.\n")  # The voice's own words still win.
                    assert request("POST", "/tts", {"voice": "my-voice", "text": "Mine."})[0] == 200
                    assert synthesis.call_args.kwargs["ref_text"] == "These are my words."
                    (own / "My_Voice.txt").write_text("\n")  # An empty .txt falls back to default.txt.
                    assert request("POST", "/tts", {"voice": "my-voice", "text": "Mine."})[0] == 200
                    assert synthesis.call_args.kwargs["ref_text"] == "Shared words."
                    (own / "My_Voice.txt").unlink()
                    assert "default" not in json.loads(request("GET", "/health")[1])["custom_voices"]
                    with patch("subprocess.run", side_effect=FileNotFoundError):  # No ffmpeg: the default speaks.
                        assert request("POST", "/tts", {"voice": "radio-host", "text": "Hi."})[0] == 200
                    assert not list((cache / "rook/custom-voices").glob("radio-host.*"))
                    with patch("subprocess.run", return_value=decoded) as ffmpeg:
                        assert request("POST", "/tts", {"voice": "radio-host", "text": "Hi."})[0] == 200
                    assert ffmpeg.call_args.args[0][:1] == ["ffmpeg"] and str(SAMPLE_RATE) in ffmpeg.call_args.args[0]
                    leveled, _ = read_wav(next((cache / "rook/custom-voices").glob("radio-host.*.wav")))
                    assert abs(loudness(leveled, SAMPLE_RATE) - CUSTOM_LUFS) < 0.3
                    assert synthesis.call_args.kwargs["ref_text"] == "Shared words."
                    assert request("POST", "/tts", {"voice": "desk-lamp", "text": "Lamp."})[0] == 200
                    assert synthesis.call_args.kwargs["ref_text"] == "Shared words."
                    (own / "default.txt").unlink()
                    assert request("POST", "/tts", {"voice": "desk-lamp", "text": "Lamp."})[0] == 200
                    assert len(list(engine.refs)) == 3 and "desk-lamp" in list(engine.refs)[-1]  # One custom at a time.
                if mac:
                    assert spk_extract.call_count == 2, spk_extract.call_count  # Cached on repeat /tts.
                    assert clear_calls == [], clear_calls  # Suppressed during /tts.
                    assert request("POST", "/unload")[0] == 200
                    assert clear_calls == ["clear"], clear_calls  # Restored for /unload.
                for body in (None, {"voice": "retired"}):
                    model.extract_speaker_embedding = spk_extract
                    fresh = Engine()
                    with patch.dict(globals(), ENGINE=fresh):
                        assert request("POST", "/load", body)[0] == 200 and list(fresh.refs) == [DEFAULT_VOICE]
    finally:
        srv.shutdown()
        srv.server_close()
        thread.join()
        import shutil
        shutil.rmtree(scratch, ignore_errors=True)

    ctx, parent, end = Mock(), Mock(), Mock()
    ctx.Pipe.return_value = parent, end
    parent.recv.return_value = "ready"
    with patch.object(mp, "get_context", return_value=ctx):
        client = ChildEngine()
        client.load(other)
    ctx.Process.assert_called_once_with(target=child, args=(end, client.cancel, other), daemon=True)
    parent.recv.side_effect = EOFError
    voice_engine = Mock()
    with patch(__name__ + ".Engine", return_value=voice_engine):
        try:
            child(parent, client.cancel, other)
        except EOFError:
            pass
    voice_engine.load.assert_called_once_with(other)
    parent.send.assert_called_once_with("ready")
    print("Medium voice load and voice switching passed.")


def drop_bad(path):
    """Delete a bad model file and the cache blob behind it, so the next download fetches it again."""
    if path.is_dir() and not path.is_symlink():
        sys.exit(f"{path} is a folder where the medium voice expects a model file. Move it away, then run the install "
                 "again.")
    blob = path.resolve() if path.is_symlink() else None
    path.unlink(missing_ok=True)
    if blob is not None and blob.name and blob.parent.name == "blobs":
        blob.unlink(missing_ok=True)


def model_problem(folder, drop=False):
    """On a Mac with the 8-bit model: the first file in folder that is missing or differs from its pinned size and
    SHA-256, as a sentence, or None. With drop, a file that differs is deleted with its cache blob. Other builds have
    no pinned table."""
    import hashlib
    if not (MAC and QUANT == "8bit"):
        return None
    for name, (size, sha) in json.loads(PINNED.read_text())["files"].items():
        path = Path(folder) / name
        if not path.is_file() or path.stat().st_size != size:
            if drop and path.exists():
                drop_bad(path)
            return f"The medium voice's model file {name} is missing or the wrong size."
        digest = hashlib.sha256()
        with open(path, "rb") as data:
            for block in iter(lambda: data.read(1 << 20), b""):
                digest.update(block)
        if digest.hexdigest() != sha:
            if drop:
                drop_bad(path)
            return f"The medium voice's model file {name} does not match its pinned SHA-256."
    return None


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        desk.refuse_real_state()
        check_end_hold()
        check_load()
    elif sys.argv[1:] == ["--download"]:
        folder = model_path(download=True)
        if problem := model_problem(folder, drop=True):
            sys.exit(problem + " It was deleted, so running the install again fetches it fresh.")
        print(folder)
    else:
        ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
