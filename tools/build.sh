#!/bin/bash
# meshes -> slice strips + manifest.json; sizes come from props.json
cd "$(dirname "$0")"; mkdir -p out/strips
python3 -c 'import json;[print(n,p["size"],p["axis"],p.get("yaw",0),p.get("gamma",1)) for n,p in json.load(open("props.json"))["props"].items()]' |
  xargs -P4 -L1 sh -c '~/image_gen/ComfyUI/.venv/bin/python voxelize.py out/mesh/$0.glb out/strips/$0.png --size $1 --axis $2 --yaw $3 --gamma $4' |
  python3 -c 'import json,sys;r=[json.loads(l) for l in sys.stdin];json.dump({x["name"]:[x["w"],x["l"],x["h"]] for x in r},open("out/strips/manifest.json","w"))'
