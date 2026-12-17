#!/usr/bin/env python3
"""Generated 1024px textures -> small palettised tiles, 1 px per voxel: textures.py SRC_DIR DST_DIR"""
import sys
from PIL import Image
for name, px, colours in (("grass", 340, 7), ("grass_spring", 340, 8), ("grass_autumn", 340, 8), ("grass_winter", 340, 8),
                          ("path", 172, 8), ("wood", 172, 8)):
    im = Image.open(f"{sys.argv[1]}/{name}.png").convert("RGB").resize((px, px), Image.BOX)
    if name == "grass_spring":  # came out almost white
        im = im.point(lambda v: round(255 * (v / 255) ** 2.1))
    im.quantize(colours, Image.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB").save(f"{sys.argv[2]}/{name}.png")
