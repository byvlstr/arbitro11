"""Generate every spoken line into one audio file plus an index of where each line sits.

Usage: python3 scripts/autoref/build-voices.py <model.onnx> <voices.bin> [language]
Voices: Kokoro-82M (Apache-2.0), https://huggingface.co/hexgrad/Kokoro-82M, run through kokoro-onnx (MIT).
Needs: pip install kokoro-onnx pyworld scipy, and ffmpeg.
To add a language: write src/autoref/audio/lines.<lang>.json and run this with that language.
"""
import json, subprocess, sys, pathlib
import numpy as np
import pyworld as pw
from scipy.ndimage import gaussian_filter1d
from kokoro_onnx import Kokoro

root = pathlib.Path(__file__).resolve().parents[2]
lang = sys.argv[3] if len(sys.argv) > 3 else 'en'
spec = json.loads((root / f'src/autoref/audio/lines.{lang}.json').read_text())
k = Kokoro(sys.argv[1], sys.argv[2])
SR, gap = 24000, np.zeros(int(24000 * 0.12), np.float32)
chunks, index, at = [], {}, 0.0


def shout(a, pitch, force, seed):
    """Turn a spoken line into a yell by resynthesising the voice (WORLD vocoder), not just filtering it.

    What sets a shout apart from loud speech: the pitch jumps and swings much more, the mouth opens (the
    lowest resonance rises), the voice strains (energy moves up to 1-4 kHz) and the vocal folds go rough.
    `pitch` is the typical pitch to reach in Hz, `force` 0-1 how far everything is pushed.
    """
    rng = np.random.default_rng(seed)
    x = a.astype(np.float64)
    f0, t = pw.harvest(x, SR, f0_floor=60, f0_ceil=420, frame_period=5)
    sp, ap = pw.cheaptrick(x, f0, t, SR), pw.d4c(x, f0, t, SR)
    voiced = f0 > 0
    level = gaussian_filter1d(np.sqrt(sp.sum(1)), 6)
    level = level / np.percentile(level, 95)
    lf = np.log(np.where(voiced, f0, np.nan))
    mid = np.nanmedian(lf)
    # Loud syllables are thrown upwards; the line falls away a little at the end as breath runs out.
    swing = np.clip((lf - mid) * (1.25 + 0.35 * force), -0.38, 0.38) + (0.12 + 0.16 * force) * (np.clip(level, 0, 1.2) - 0.6)
    drift = 0.05 - 0.12 * np.linspace(0, 1, len(f0)) ** 2
    jitter = gaussian_filter1d(rng.normal(size=len(f0)), 1.0) * (0.014 + 0.016 * force)
    nf = np.where(voiced, np.exp(np.log(pitch) + np.nan_to_num(swing) + drift + jitter), 0.0)
    # Open mouth: resonances move up, the lowest one most.
    hz = np.linspace(0, SR / 2, sp.shape[1])
    up = 1.05 + (0.10 + 0.05 * force) * np.exp(-((hz / 1100) ** 2))
    tilt = np.interp(hz, [0, 250, 700, 1400, 3400, 5000, 12000], np.array([-7, -5, 1, 7, 9, 4, -3]) * (0.75 + 0.35 * force))
    gain = 10 ** (tilt / 10)
    sp = np.stack([np.interp(hz / up, hz, row) for row in sp]) * gain
    ap = np.clip(ap + (0.05 + 0.08 * force) * np.clip(level, 0, 1)[:, None], 1e-6, 1 - 1e-6)
    y = pw.synthesize(nf, sp.copy(order='C'), ap.copy(order='C'), SR, 5)
    # Rough, straining throat: every other pulse of the voice is weaker, in bursts on the loud syllables.
    n = np.arange(len(y)) / SR
    fi = np.interp(n, t, np.where(nf > 0, nf, pitch))
    lv = np.interp(n, t, np.clip(level, 0, 1.1) * voiced)
    burst = np.interp(n, t, np.clip(gaussian_filter1d(rng.normal(size=len(t)), 14) * 5 + 0.75, 0.25, 1))
    phase = 2 * np.pi * np.cumsum(fi) / SR
    rough = (0.22 + 0.24 * force) * lv * burst
    y = y * (1 - rough * (0.5 + 0.5 * np.sin(phase / 2)) - rough * 0.4 * (0.5 + 0.5 * np.sin(phase / 3 + 1)))
    y /= np.abs(y).max() + 1e-9
    f = ('highpass=f=170,acompressor=threshold=0.05:ratio=8:attack=2:release=70:makeup=6,asoftclip=type=tanh:threshold=0.7,'
         'equalizer=f=2600:t=q:w=0.9:g=3,lowpass=f=9500')
    r = subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-af', f, '-f', 'f32le', '-ac', '1', '-'],
                       input=y.astype('<f4').tobytes(), capture_output=True, check=True)
    return np.frombuffer(r.stdout, '<f4').copy()


for role, r in spec.items():
    for key, texts in r['lines'].items():
        for n, text in enumerate(texts):
            # Assistants need every line in every voice; the rest are spread across the cast.
            cast = r['voices'] if role == 'assistant' else [r['voices'][(n + i * 2 + len(key)) % len(r['voices'])] for i in range(min(2, len(r['voices'])))]
            for v in dict.fromkeys(cast):
                a, sr = k.create(text.lower() if r.get('shout') else text, voice=v, speed=r['speed'], lang='en-gb' if v[0] == 'b' else 'en-us')
                assert sr == SR
                loud = np.flatnonzero(np.abs(a) > 0.01)
                a = a[max(0, loud[0] - 400): loud[-1] + 1800]
                if r.get('shout'):
                    calm = key == 'calmed'
                    a = shout(a, r['pitch'][v] * (0.86 if calm else 1), 0.45 if calm else 1.0, len(chunks))
                a = a / max(0.05, np.sqrt(np.mean(a ** 2))) * (0.36 if r.get('shout') else 0.13)
                a = np.tanh(a * 1.2).astype(np.float32)
                d = len(a) / SR
                index.setdefault(f'{role}.{key}', []).append({'at': round(at, 3), 'len': round(d, 3), 'voice': v, 'text': text})
                chunks += [a, gap]
                at += d + 0.12
out = root / f'public/autoref/voice/{lang}'
out.mkdir(parents=True, exist_ok=True)
pcm = np.concatenate(chunks).astype('<f4').tobytes()
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-b:a', '56k', str(out / 'voices.mp3')], input=pcm, check=True)
(out / 'index.json').write_text(json.dumps(index))
print(f'{sum(map(len, index.values()))} clips, {at:.0f}s')
