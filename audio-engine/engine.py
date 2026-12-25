"""Yerel ses motoru. Ham float32 stereo 44,1 kHz dosyalarla çalışır (dönüşümü FFmpeg yapar).

engine.py separate <parça klasörü> <girdi> <vokal> <müzik>
engine.py dereverb <model> <girdi> <çıktı>
engine.py lead <model> <vokal> <müzik> <6 kanallı çıktı: solist, arka vokal, müzik>
İlerleme stdout'a satır satır 0-1 arası yazılır.
"""
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import onnxruntime as ort


def report(v):
    print(f"{v:.4f}", flush=True)


def open_model(path, gpu=True, fusion=True):
    opt = ort.SessionOptions()
    opt.log_severity_level = 3
    if not gpu:
        return ort.InferenceSession(path, opt, providers=["CPUExecutionProvider"])
    # DirectML bu iki ayarı zorunlu tutar
    opt.enable_mem_pattern = False
    opt.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    if not fusion:
        opt.add_session_config_entry("ep.dml.disable_graph_fusion", "1")
    return ort.InferenceSession(path, opt, providers=["DmlExecutionProvider", "CPUExecutionProvider"])


def overlap_add(mix, chunk, before, main, after, overlap=2):
    """Parçaları yumuşak geçişle birleştirir; ek yerleri duyulmaz.

    before ve after işlemcide, main ekran kartında çalışır. Üçü art arda parçalar için
    aynı anda yürür; böylece kart boş beklemez.
    """
    step = chunk // overlap
    n = mix.shape[1]
    window = np.sin(np.pi * (np.arange(chunk, dtype=np.float32) + 0.5) / chunk) ** 2
    out = np.zeros((2, n), np.float32)
    weight = np.zeros(n, np.float32)
    jobs = []
    for s in range(-(chunk - step), n, step):
        a, b = max(0, s), min(n, s + chunk)
        weight[a:b] += window[a - s:b - s]
        # Tam sessiz parça modele gitmesin
        if np.abs(mix[:, a:b]).max() > 1e-5:
            jobs.append((s, a, b))

    def prepare(job):
        s, a, b = job
        part = np.zeros((2, chunk), np.float32)
        part[:, a - s:b - s] = mix[:, a:b]
        return part, before(part)

    def finish(job, part, y):
        s, a, b = job
        out[:, a:b] += after(part, y)[:, a - s:b - s] * window[a - s:b - s]

    with ThreadPoolExecutor(1) as head, ThreadPoolExecutor(1) as tail:
        ready = head.submit(prepare, jobs[0]) if jobs else None
        done = []
        for k, job in enumerate(jobs):
            part, x = ready.result()
            if k + 1 < len(jobs):
                ready = head.submit(prepare, jobs[k + 1])
            y = main(x)
            if done:
                done.pop().result()
            done.append(tail.submit(finish, job, part, y))
            report((k + 1) / (len(jobs) + 1))
        if done:
            done.pop().result()
    report(1)
    return out / np.maximum(weight, 1e-6)


def separate(folder, src, vocals, music):
    mix = np.fromfile(src, np.float32).reshape(-1, 2).T
    with open(os.path.join(folder, "parts.json")) as f:
        cfg = json.load(f)
    path = lambda n: os.path.join(folder, n + ".onnx")
    head, tail = open_model(path("head"), gpu=False), open_model(path("tail"), gpu=False)
    layers = [(open_model(path(f"layer{i}{k}")), size) for i in range(cfg["layers"]) for k, size in (("t", cfg["time"]), ("f", cfg["freq"]))]
    # Birleştirme açıkken DirectML bu parçayı hatasız görünüp yanlış hesaplıyor
    mask = open_model(path("mask"), fusion=False)
    name = lambda s: s.get_inputs()[0].name
    mask_in = next(i.name for i in tail.get_inputs() if i.name != "mix")

    def main(x):
        for s, size in layers:
            i = name(s)
            x = np.concatenate([s.run(None, {i: x[a:a + size]})[0] for a in range(0, len(x), size)]).transpose(1, 0, 2)
        return mask.run(None, {name(mask): x.transpose(1, 0, 2)})[0]

    voice = overlap_add(
        mix, 352800,
        lambda part: head.run(None, {"mix": part[None]})[0],
        main,
        lambda part, m: tail.run(None, {"mix": part[None], mask_in: m})[0][0, 0],
    )
    voice.T.astype(np.float32).tofile(vocals)
    # Kalan = kaynak - vokal: ikisinin toplamı orijinalle birebir aynı kalır
    (mix - voice).T.astype(np.float32).tofile(music)


def mdx(model, mix, n_fft, bins, frames):
    """MDX-Net ailesi: spektrogram alır, ayırdığı sesin spektrogramını verir."""
    hop = 1024
    chunk = hop * (frames - 1)
    s = open_model(model)
    name = s.get_inputs()[0].name
    win = np.hanning(n_fft + 1)[:-1].astype(np.float32)
    idx = np.arange(n_fft)[None] + hop * np.arange(frames)[:, None]
    norm = np.zeros(chunk + n_fft, np.float32)
    for t in range(frames):
        norm[t * hop:t * hop + n_fft] += win**2

    def before(x):
        pad = np.pad(x, ((0, 0), (n_fft // 2, n_fft // 2)), mode="reflect")
        spec = np.fft.rfft(pad[:, idx] * win, axis=-1).transpose(0, 2, 1)[:, :bins]
        return np.stack([spec[0].real, spec[0].imag, spec[1].real, spec[1].imag])[None].astype(np.float32)

    def after(_, o):
        full = np.zeros((2, n_fft // 2 + 1, frames), np.complex64)
        full[0, :bins], full[1, :bins] = o[0] + 1j * o[1], o[2] + 1j * o[3]
        seg = np.fft.irfft(full.transpose(0, 2, 1), n=n_fft, axis=-1).astype(np.float32) * win
        y = np.zeros((2, chunk + n_fft), np.float32)
        for t in range(frames):
            y[:, t * hop:t * hop + n_fft] += seg[:, t]
        return (y / np.maximum(norm, 1e-6))[:, n_fft // 2:n_fft // 2 + chunk]

    return overlap_add(mix, chunk, before, lambda x: s.run(None, {name: x})[0][0], after)


read = lambda src: np.fromfile(src, np.float32).reshape(-1, 2).T


def dereverb(model, src, dst):
    mix = read(src)
    # Modelin çıktısı yankının kendisidir
    (mix - mdx(model, mix, 6144, 3072, 512) * 1.035).T.astype(np.float32).tofile(dst)


def lead(model, vocals, music, dst):
    voice, rest = read(vocals), read(music)
    # Model solisti çıkarıp geriye kalanı verir; vokale uygulanınca kalan arka vokaldir
    backing = mdx(model, voice, 5120, 2048, 256) * 1.065
    n = min(voice.shape[1], rest.shape[1])
    np.concatenate([voice - backing, backing, rest[:, :n]])[:, :n].T.astype(np.float32).tofile(dst)


if __name__ == "__main__":
    {"separate": separate, "dereverb": dereverb, "lead": lead}[sys.argv[1]](*sys.argv[2:])
