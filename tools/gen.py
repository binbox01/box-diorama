#!/usr/bin/env python3
"""ComfyUI client (stdlib only, runs on the image server).

  gen.py image [--model klein|sdxl] [--seed-add N] [name ...]   text -> out/<model>/<name>.png
  gen.py mesh  [--image-dir DIR] [name ...]                     out/klein/<name>.png -> out/mesh/<name>.glb
"""
import argparse, json, os, shutil, time, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.environ.get("COMFY_URL", "http://127.0.0.1:8188")
OUT = os.path.join(HERE, "out")
COMFY = os.path.expanduser("~/image_gen/ComfyUI")


def call(path, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(BASE + path, data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read().decode(errors='replace')[:3000]}")


def run(graph):
    t0 = time.time()
    pid = json.loads(call("/prompt", {"prompt": graph}))["prompt_id"]
    while True:
        h = json.loads(call("/history/" + pid)).get(pid)
        if h and h["status"].get("status_str") == "error":
            raise SystemExit("generation failed: " + json.dumps(h["status"]["messages"][-1])[:3000])
        if h and h["status"].get("completed"):
            return h["outputs"], time.time() - t0
        time.sleep(0.5)


def node(cls, **inputs):
    return {"class_type": cls, "inputs": inputs}


def sdxl(prompt, negative, seed):
    return {
        "m": node("CheckpointLoaderSimple", ckpt_name="sd_xl_base_1.0.safetensors"),
        "p": node("CLIPTextEncode", text=prompt, clip=["m", 1]),
        "n": node("CLIPTextEncode", text=negative, clip=["m", 1]),
        "l": node("EmptyLatentImage", width=1024, height=1024, batch_size=1),
        "k": node("KSampler", model=["m", 0], positive=["p", 0], negative=["n", 0], latent_image=["l", 0], seed=seed,
                  steps=30, cfg=6.5, sampler_name="dpmpp_2m", scheduler="karras", denoise=1.0),
        "d": node("VAEDecode", samples=["k", 0], vae=["m", 2]),
        "save": node("SaveImage", images=["d", 0], filename_prefix="boxdio/sdxl"),
    }


def klein(prompt, _negative, seed):
    return {
        "m": node("UNETLoader", unet_name="flux-2-klein-4b.safetensors", weight_dtype="default"),
        "c": node("CLIPLoader", clip_name="qwen_3_4b.safetensors", type="flux2", device="default"),
        "v": node("VAELoader", vae_name="flux2-vae.safetensors"),
        "p": node("CLIPTextEncode", text=prompt, clip=["c", 0]),
        "n": node("ConditioningZeroOut", conditioning=["p", 0]),
        "g": node("CFGGuider", model=["m", 0], positive=["p", 0], negative=["n", 0], cfg=1.0),
        "r": node("RandomNoise", noise_seed=seed),
        "s": node("KSamplerSelect", sampler_name="euler"),
        "t": node("Flux2Scheduler", steps=4, width=1024, height=1024),
        "l": node("EmptyFlux2LatentImage", width=1024, height=1024, batch_size=1),
        "k": node("SamplerCustomAdvanced", noise=["r", 0], guider=["g", 0], sampler=["s", 0], sigmas=["t", 0], latent_image=["l", 0]),
        "d": node("VAEDecode", samples=["k", 0], vae=["v", 0]),
        "save": node("SaveImage", images=["d", 0], filename_prefix="boxdio/klein"),
    }


def edit(graph, image):
    """Turn a klein graph into an image edit: the source picture becomes a reference latent."""
    graph.update({
        "src": node("LoadImage", image=image),
        "enc": node("VAEEncode", pixels=["src", 0], vae=["v", 0]),
        "rp": node("ReferenceLatent", conditioning=["p", 0], latent=["enc", 0]),
        "rn": node("ReferenceLatent", conditioning=["n", 0], latent=["enc", 0]),
    })
    graph["g"]["inputs"].update(positive=["rp", 0], negative=["rn", 0])
    return graph


def upload(model, name):
    src = f"boxdio_{name}.png"
    shutil.copy(os.path.join(OUT, model, name + ".png"), os.path.join(COMFY, "input", src))
    return src


def mesh(image, seed):
    """TRELLIS.2 image -> vertex-coloured mesh; sampler settings from ComfyUI's bundled pixal3d/trellis2 template."""
    return {
        "img": node("LoadImage", image=image),
        "bgm": node("LoadBackgroundRemovalModel", bg_removal_name="birefnet.safetensors"),
        "mask": node("RemoveBackground", bg_removal_model=["bgm", 0], image=["img", 0], resolution=1024),
        "crop": node("ImageCropToMask", images=["img", 0], masks=["mask", 0], width=1024, height=1024, pad_factor=1.1,
                     grow_mask=0, background="#000000"),
        "cv": node("CLIPVisionLoader", clip_name="dino_v3_L_naf_fp32.safetensors"),
        # TRELLIS.2 conditioning gives upright, axis-aligned objects; Pixal3D follows the camera and comes out tilted
        "cond": node("Trellis2Conditioning", clip_vision_model=["cv", 0], image=["crop", 0]),
        "unet": node("UNETLoader", unet_name="trellis_2_int8_convrot.safetensors", weight_dtype="default"),
        "svae": node("VAELoader", vae_name="trellis_2_shape_vae_bf16.safetensors"),
        "tvae": node("VAELoader", vae_name="trellis_2_texture_vae_bf16.safetensors"),
        # sparse structure
        "o1": node("CFGOverride", model=["unet", 0], cfg=1.0, start_percent=0.667, end_percent=1.0),
        "r1": node("RescaleCFG", model=["o1", 0], multiplier=0.7),
        "s1": node("ModelSamplingSD3", model=["r1", 0], shift=5.0),
        "l1": node("EmptyTrellis2LatentStructure", batch_size=1),
        "k1": node("KSampler", model=["s1", 0], positive=["cond", 0], negative=["cond", 1], latent_image=["l1", 0],
                   seed=seed, steps=12, cfg=7.5, sampler_name="euler", scheduler="normal", denoise=1.0),
        "vox": node("VaeDecodeStructureTrellis2", samples=["k1", 0], vae=["svae", 0], resolution="32"),
        # shape
        "o2": node("CFGOverride", model=["unet", 0], cfg=1.0, start_percent=0.769, end_percent=1.0),
        "r2": node("RescaleCFG", model=["o2", 0], multiplier=0.5),
        "shape": node("Trellis2ShapeStage", positive=["cond", 0], negative=["cond", 1], voxel=["vox", 0]),
        "k2": node("KSampler", model=["r2", 0], positive=["shape", 0], negative=["shape", 1], latent_image=["shape", 2],
                   seed=seed, steps=20, cfg=7.5, sampler_name="euler", scheduler="normal", denoise=1.0),
        # the 512 stage already has ~9 samples per final voxel edge, so the 1024 upsample stage is skipped
        "dec": node("VaeDecodeShapeTrellis", samples=["k2", 0], vae=["svae", 0]),
        # texture
        "tex": node("Trellis2TextureStage", positive=["shape", 0], negative=["shape", 1], shape_latent=["k2", 0]),
        "k4": node("KSampler", model=["unet", 0], positive=["tex", 0], negative=["tex", 1], latent_image=["tex", 2],
                   seed=seed, steps=12, cfg=1.0, sampler_name="euler", scheduler="normal", denoise=1.0),
        "col": node("VaeDecodeTextureTrellis", samples=["k4", 0], vae=["tvae", 0], shape_subdivides=["dec", 1]),
        "paint": node("PaintMesh", mesh=["dec", 0], voxel_colors=["col", 0]),
        "save": node("SaveGLB", mesh=["paint", 0], filename_prefix="boxdio/mesh"),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("what", choices=["image", "mesh"])
    p.add_argument("names", nargs="*")
    p.add_argument("--model", choices=["klein", "sdxl"], default="klein")
    p.add_argument("--seed-add", type=int, default=0)
    a = p.parse_intermixed_args()
    spec = json.load(open(os.path.join(HERE, "props.json"), encoding="utf-8"))
    items = dict(spec["props"])
    if a.what == "image":
        items.update(spec["textures"])
    for name in a.names or items:
        it = items[name]
        seed = it["seed"] + a.seed_add
        if a.what == "image":
            if "from" in it:  # seasonal variant: edit of an existing picture
                outputs, dt = run(edit(klein(it["prompt"], None, seed), upload("klein", it["from"])))
            else:
                prompt = it["prompt"] + (", " + spec["style"] if name in spec["props"] else "")
                outputs, dt = run((klein if a.model == "klein" else sdxl)(prompt, spec["negative"], seed))
            f, dest = outputs["save"]["images"][0], os.path.join(OUT, a.model, name + ".png")
        else:
            outputs, dt = run(mesh(upload(a.model, name), seed))
            f, dest = next(v[0] for v in outputs["save"].values() if isinstance(v, list)), os.path.join(OUT, "mesh", name + ".glb")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        data = call("/view?" + urllib.parse.urlencode({k: f[k] for k in ("filename", "subfolder", "type")}))
        open(dest, "wb").write(data)
        print(f"{name}: {dt:.1f}s {len(data) / 1e6:.1f}MB {dest}", flush=True)


if __name__ == "__main__":
    main()
