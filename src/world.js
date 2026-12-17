// Builds the voxel world on the CPU from sprite-stacking slice strips (ground slice on the left).
// Axes: x right, y towards the viewer at yaw 0, z up.

const S = 2; // voxels per layout unit; LAYOUT, pond and path are written in units (192 across)
const N = 192 * S, H = 80 * S, BRICK = 8;
const WALL = 5 * S, RIM = 27 * S, GROUND = 11 * S;
const MAT = { MATTE: 255, WATER: 200, GLOW: 150 };
const SEASONS = ["spring", "summer", "autumn", "winter"];

// turn = quarter turns, so strips stay pixel-exact. x, y = centre on the ground.
// An array of names is one strip per season, spring first.
const CHERRY = [168, 90], KAKI = [40, 149]; // also in shaders.js, where their leaves fall
const BUSH = ["bush", "bush_summer", "bush_autumn", "bush_winter"];
const LAYOUT = [
  ["wall", 27, 14, 0], ["wall", 72, 14, 0], ["wall", 117, 14, 0], ["wall", 162, 14, 0],
  ["wall", 14, 44, 1], ["wall", 14, 89, 1],
  ["house", 64, 67, 0], ["pavilion", 150, 47, 0], ["pine", 112, 38, 0],
  [["kaki_spring", "kaki_summer", "kaki", "kaki_winter"], ...KAKI, 0],
  [["cherry", "cherry_summer", "cherry_autumn", "cherry_winter"], ...CHERRY, 0],
  ["bridge", 131, 135, 0], ["jars", 39, 119, 0],
  [["bench_spring", "bench", "bench_autumn", "bench_winter"], 75, 163, 0], ["cat", 96, 144, 0],
  ["lantern", 104, 109, 0], ["lantern", 171, 165, 0], ["rocks", 177, 122, 0], ["rocks", 101, 171, 1],
  [BUSH, 112, 75, 0], [BUSH, 176, 143, 0], [BUSH, 18, 177, 0],
];
const stripOf = (name, season) => Array.isArray(name) ? name[season] : name;
/** Whether a prop looks different in the two seasons. */
const changes = (id, a, b) => stripOf(LAYOUT[id][0], a) !== stripOf(LAYOUT[id][0], b);

// fallen petals and leaves: tree, colours
const LITTER = {
  spring: [[CHERRY, [[250, 190, 212], [244, 168, 198]]]],
  autumn: [[CHERRY, [[196, 30, 18], [232, 140, 24]]], [KAKI, [[206, 120, 30], [150, 96, 36]]]],
};
const GLOW = {
  house: (r, g, b) => r > 215 && b > 170,   // hanji paper doors
  lantern: (r, g, b) => r > 235 && b < 130, // lamp windows
};

async function pixels(name) {
  const bmp = new Image();
  bmp.src = ASSETS.images[name];
  await bmp.decode();
  const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
  c.drawImage(bmp, 0, 0);
  return c.getImageData(0, 0, bmp.width, bmp.height);
}

const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
const ellipse = (x, y, cx, cy, rx, ry) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry);
const pond = (x, y) => Math.min(ellipse(x, y, 142, 113, 29, 20), ellipse(x, y, 120, 159, 16, 15), ellipse(x, y, 131, 135, 12, 24))
  + Math.sin(x * 0.34) + Math.sin(y * 0.45);
const segment = (x, y, ax, ay, bx, by) => {
  const k = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
  return Math.hypot(x - ax - k * (bx - ax), y - ay - k * (by - ay));
};
const path = (x, y) => Math.min(segment(x, y, 64, 104, 80, 131), segment(x, y, 80, 131, 80, 189), segment(x, y, 80, 131, 112, 134),
  segment(x, y, 149, 135, 157, 135)) - 8;

async function loadImages() {
  const names = Object.keys(ASSETS.images);
  const list = await Promise.all(names.map(pixels));
  const images = Object.fromEntries(names.map((n, i) => [n, list[i]]));
  for (const [n, [w, l, h]] of Object.entries(ASSETS.manifest)) {
    if (images[n]?.width !== w * h || images[n].height !== l) throw new Error(`strip mismatch: ${n}`);
  }
  return images;
}

/** season: 0 spring .. 3 winter */
function buildWorld(images, season) {
  const { path: stone, wood } = images, grass = images[season === 1 ? "grass" : `grass_${SEASONS[season]}`];
  const litter = LITTER[SEASONS[season]] ?? [];
  const vol = new Uint8ClampedArray(N * N * H * 4);
  const owner = new Int8Array(N * N).fill(-1); // prop standing on each column, for the pop-up animation
  const at = (x, y, z) => ((z * N + y) * N + x) * 4;
  const set = (x, y, z, r, g, b, m = MAT.MATTE) => { const i = at(x, y, z); vol[i] = r; vol[i + 1] = g; vol[i + 2] = b; vol[i + 3] = m; };
  const tile = (t, u, v, k = 1) => {
    const i = ((v % t.height) * t.width + (u % t.width)) * 4;
    return [t.data[i] * k, t.data[i + 1] * k, t.data[i + 2] * k];
  };

  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const edge = Math.min(x, y, N - 1 - x, N - 1 - y);
    if (edge < WALL) {
      const along = Math.min(x, N - 1 - x) < WALL ? y : x;
      for (let z = 0; z < RIM; z++) set(x, y, z, ...tile(wood, along, z * 2, z === RIM - 1 ? 1.25 : 1));
      continue;
    }
    const p = pond(x / S, y / S), onPath = path(x / S, y / S) < 0 && p > 2;
    const top = p < 0 ? GROUND - 4 * S : GROUND - 1;
    for (let z = 0; z < top; z++) set(x, y, z, 104, 76, 50);
    if (p < 0) { set(x, y, top, 40, 110, 120, MAT.WATER); continue; }
    if (p < 2) set(x, y, top, ...(hash(x, y) < 0.5 ? [186, 170, 132] : [168, 150, 112]));
    else if (onPath) set(x, y, top, ...tile(stone, x, y));
    else {
      set(x, y, top, ...tile(grass, x, y, season === 1 ? 1.15 : 0.95));
      if (hash(x + 9, y) < 0.03) set(x, y, GROUND, ...tile(grass, x, y, 1.2));
    }
    for (const [[cx, cy], colours] of litter) {
      if (hash(x, y + 5) < 0.42 * (1 - Math.hypot(x / S - cx, y / S - cy) / 42)) set(x, y, top, ...colours[hash(x + 3, y) < 0.5 ? 0 : 1]);
    }
  }

  LAYOUT.forEach(([names, cx, cy, turn], id) => {
    const name = stripOf(names, season), [w, l, h] = ASSETS.manifest[name], src = images[name].data, stride = w * h;
    const [tw, tl] = turn % 2 ? [l, w] : [w, l];
    const x0 = cx * S - (tw >> 1), y0 = cy * S - (tl >> 1), glows = GLOW[name];
    for (let z = 0; z < h && GROUND + z < H; z++) for (let v = 0; v < l; v++) for (let u = 0; u < w; u++) {
      const i = (v * stride + z * w + u) * 4;
      if (!src[i + 3]) continue;
      const [a, b] = turn === 1 ? [l - 1 - v, u] : [u, v];
      const x = x0 + a, y = y0 + b;
      const over = GROUND + z >= RIM ? 0 : WALL; // treetops may reach over the rim
      if (x < over || y < over || x >= N - over || y >= N - over) continue;
      const r = src[i], g = src[i + 1], bl = src[i + 2];
      set(x, y, GROUND + z, r, g, bl, glows?.(r, g, bl) ? MAT.GLOW : MAT.MATTE);
      owner[y * N + x] = id;
    }
  });

  // Exposed faces: each gets one slot in the light cache. index = first slot << 6 | exposed-face mask.
  const index = new Uint32Array(N * N * H), top = new Uint8Array(N * N);
  // bricks of 8 voxels: rays leap over the empty ones
  const bn = N / BRICK, bricks = new Uint8Array(bn * bn * (H / BRICK));
  const faces = new Uint32Array(4e6), lights = [];
  let count = 0;
  for (let z = 0, i = 0; z < H; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, i++) {
    const m = vol[i * 4 + 3];
    if (!m) continue;
    top[y * N + x] = z;
    bricks[((z >> 3) * bn + (y >> 3)) * bn + (x >> 3)] = 1;
    let mask = 0;
    if (x === N - 1 || !vol[(i + 1) * 4 + 3]) mask |= 1;
    if (x === 0 || !vol[(i - 1) * 4 + 3]) mask |= 2;
    if (y === N - 1 || !vol[(i + N) * 4 + 3]) mask |= 4;
    if (y === 0 || !vol[(i - N) * 4 + 3]) mask |= 8;
    if (z === H - 1 || !vol[(i + N * N) * 4 + 3]) mask |= 16;
    if (z > 0 && !vol[(i - N * N) * 4 + 3]) mask |= 32;
    index[i] = (count << 6) | mask;
    for (let f = 0; f < 6; f++) if (mask >> f & 1) {
      const packed = x | (y << 9) | (z << 18) | (f << 26);
      if (m === MAT.GLOW) lights.push(packed);
      faces[count++] = packed;
    }
  }
  return { vol, index, top, owner, bricks, faces: faces.slice(0, count), lights: new Uint32Array(lights) };
}
