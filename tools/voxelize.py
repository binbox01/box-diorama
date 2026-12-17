#!/usr/bin/env python3
"""Vertex-coloured GLB -> sprite-stacking slice strip (ground slice on the left, object front facing down).

  voxelize.py in.glb out.png --size 48 [--axis height|width] [--colours 20] [--yaw DEG] [--gamma G]
"""
import argparse, json, struct
import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.cluster.vq import kmeans2

DT = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read_glb(path):
    b = open(path, "rb").read()
    n = struct.unpack_from("<I", b, 12)[0]
    g, base = json.loads(b[20:20 + n]), 20 + n + 8

    def acc(i):
        a = g["accessors"][i]
        v = g["bufferViews"][a["bufferView"]]
        dt, c = np.dtype(DT[a["componentType"]]), NC[a["type"]]
        x = np.frombuffer(b, dt, a["count"] * c, base + v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, c)
        return x.astype(np.float32) / np.iinfo(dt).max if a.get("normalized") else x

    p = g["meshes"][0]["primitives"][0]
    pos, idx, col = acc(p["attributes"]["POSITION"]), acc(p["indices"]).reshape(-1, 3), acc(p["attributes"]["COLOR_0"])[:, :3]
    return pos.astype(np.float64), idx.astype(np.int64), col.astype(np.float64)


def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def rot(deg):
    a = np.radians(deg)
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def voxelize(pos, idx, col, size, axis="height", colours=20):
    """-> uint8 RGBA [Z up, Y towards viewer, X]. pos is glTF: +y up, +z front."""
    # three barycentric samples per triangle on top of the vertices: no pinholes even where triangles are stretched
    tri, tc = pos[idx], col[idx]
    w = np.array([[1, 1, 1], [4, 1, 1], [1, 4, 1], [1, 1, 4]], float)
    w /= w.sum(1, keepdims=True)
    p = np.concatenate([pos] + [np.einsum("k,fkc->fc", k, tri) for k in w])
    c = np.concatenate([col] + [np.einsum("k,fkc->fc", k, tc) for k in w])
    lo, hi = p.min(0), p.max(0)
    ext = hi - lo
    s = size / (ext[1] if axis == "height" else ext[0]) * 0.9999
    dims = np.maximum(1, np.ceil(ext * s - 1e-6).astype(int))
    q = np.floor((p - (lo + hi) / 2) * s + dims / 2).astype(int).clip(0, dims - 1)
    W, H, L = dims
    key = (q[:, 1] * L + q[:, 2]) * W + q[:, 0]
    rng = np.random.default_rng(0)
    pal, _ = kmeans2(c[rng.choice(len(c), min(len(c), 60000), replace=False)], colours, iter=30, minit="++", seed=1)
    lab = np.empty(len(c), int)
    for i in range(0, len(c), 1 << 18):
        lab[i:i + (1 << 18)] = ((c[i:i + (1 << 18), None] - pal[None]) ** 2).sum(-1).argmin(1)
    # Colour only from samples that touch outside air: leaf clumps are hollow shells and their inner side has junk colour.
    F = 3
    f = np.floor(((p - (lo + hi) / 2) * s + dims / 2) * F).astype(int).clip(0, dims * F - 1) + 1
    fine = np.zeros(dims * F + 2, bool)
    fine[tuple(f.T)] = True
    air, _ = ndimage.label(~fine)
    outer = ndimage.binary_dilation(air == air[0, 0, 0], np.ones((3, 3, 3)))[tuple(f.T)]
    n = np.bincount(key, minlength=H * L * W)
    votes = np.ones((H * L * W, colours), np.int32)
    np.add.at(votes, (key, lab), 1)
    votes[np.bincount(key[outer], minlength=H * L * W) > 0] = 0
    np.add.at(votes, (key[outer], lab[outer]), 1)
    solid = n >= max(1, 0.12 * np.median(n[n > 0]))  # cells the surface merely grazes are dropped
    vol = np.zeros((H * L * W, 4), np.uint8)
    vol[solid, :3] = np.round(pal[votes.argmax(1)] * 255).clip(0, 255)[solid]
    vol[solid, 3] = 255
    vol, solid = vol.reshape(H, L, W, 4), solid.reshape(H, L, W)
    parts, k = ndimage.label(solid, np.ones((3, 3, 3)))
    if k > 1:  # floating crumbs
        cnt = np.bincount(parts.ravel())
        solid &= (cnt >= 0.01 * cnt[1:].max())[parts]
    inner = ndimage.binary_fill_holes(solid) & ~solid
    near = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    vol[inner] = vol[tuple(i[inner] for i in near)]
    vol[~(solid | inner)] = 0
    return vol


def main():
    a = argparse.ArgumentParser()
    a.add_argument("src"); a.add_argument("dst")
    a.add_argument("--size", type=int, default=48)
    a.add_argument("--axis", choices=["height", "width"], default="height")
    a.add_argument("--colours", type=int, default=20)
    a.add_argument("--yaw", type=float, default=0)
    a.add_argument("--gamma", type=float, default=1, help="> 1 deepens colours that came out washed out")
    a = a.parse_args()
    pos, idx, col = read_glb(a.src)
    pos = pos @ rot(a.yaw).T
    # twice: PaintMesh stores pow(c, 2.2), and TRELLIS.2 base colour is itself already linear
    vol = voxelize(pos, idx, to_srgb(to_srgb(col)) ** a.gamma, a.size, a.axis, a.colours)
    H, L, W, _ = vol.shape
    Image.fromarray(vol.transpose(1, 0, 2, 3).reshape(L, H * W, 4)).save(a.dst)
    print(json.dumps({"name": a.dst.split("/")[-1][:-4], "w": W, "l": L, "h": H, "voxels": int((vol[..., 3] > 0).sum())}))


if __name__ == "__main__":
    main()
