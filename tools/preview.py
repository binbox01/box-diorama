#!/usr/bin/env python3
"""Sprite-stack check sheet: preview.py out.png strip.png:SLICES ...  (one row per strip: 4 turns at 3/4 pitch, then front)"""
import sys
import numpy as np
from PIL import Image

def render(vol, deg, squash=0.6, lift=0.8):
    H, L, W, _ = vol.shape
    R = int(np.hypot(L, W)) + 4
    out = np.zeros((int(R * squash + H * lift) + 6, R, 4), np.uint8)
    out[..., 3] = 0
    a = np.radians(deg); c, s = np.cos(a), np.sin(a)
    for z in range(H):
        for o in (0, .5):
            yy, xx = np.mgrid[0:out.shape[0], 0:R]
            X = xx - R / 2; Y = (yy - (out.shape[0] - 3 - R * squash / 2 - (z + o) * lift)) / squash
            u = np.floor(c * X + s * Y + W / 2).astype(int); v = np.floor(-s * X + c * Y + L / 2).astype(int)
            ok = (u >= 0) & (u < W) & (v >= 0) & (v < L)
            px = np.zeros_like(out); px[ok] = vol[z, v[ok], u[ok]]
            m = px[..., 3] > 0
            shade = 0.72 if o == 0 else 1.0
            out[m] = px[m]; out[m, :3] = (px[m, :3] * shade).astype(np.uint8)
    return out

rows = []
for spec in sys.argv[2:]:
    p, n = spec.rsplit(":", 1); im = np.array(Image.open(p).convert("RGBA")); n = int(n)
    L, W = im.shape[0], im.shape[1] // n
    vol = im.reshape(L, n, W, 4).transpose(1, 0, 2, 3)
    tiles = [render(vol, d) for d in (0, 45, 135, 225, 315)] + [render(vol, 0, 0.02, 1.0)]
    h = max(t.shape[0] for t in tiles); w = max(t.shape[1] for t in tiles)
    row = np.full((h, w * len(tiles), 3), 235, np.uint8)
    for i, t in enumerate(tiles):
        sub = row[h - t.shape[0]:, i * w:i * w + t.shape[1]]; m = t[..., 3] > 0; sub[m] = t[m, :3]
    rows.append(row)
W = max(r.shape[1] for r in rows); sheet = np.full((sum(r.shape[0] for r in rows), W, 3), 235, np.uint8); y = 0
for r in rows: sheet[y:y + r.shape[0], :r.shape[1]] = r; y += r.shape[0]
k = max(1, min(4, 1600 // W)); Image.fromarray(sheet).resize((W * k, sheet.shape[0] * k), 0).save(sys.argv[1])
