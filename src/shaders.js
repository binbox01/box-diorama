// Orthographic voxel ray tracing at art-pixel resolution, lit from a light cache that lives on voxel faces.
// The cache is independent of the camera, so turning the box never shows noise.

const common = /* wgsl */ `
const S = 2.; // voxels per layout unit, as in world.js
const N = 384;
const H = 160;
const GROUND = 22;
const SIZE = vec3f(384., 384., 160.);
const MID = vec3f(192., 192., 58.);
const CLOUDS = 224.;
const FAR = 692.;
const PI = 3.14159265;

struct U {
  view: vec4f,    // art resolution xy, yaw, pitch
  time: vec4f,    // seconds, frame, lid 0..1, pop-up running
  sun: vec4f,     // direction to the light, wetness
  light: vec4f,   // sun or moon colour, snow cover
  top: vec4f,     // zenith colour, cloud cover
  hor: vec4f,     // horizon colour, fog
  gi: vec4f,      // lamp strength, face count, lamp count, slowest blend
  air: vec4f,     // wind xy, rain, snow
  discs: vec4f,   // sun xy, moon xy on screen
  extra: vec4f,   // moon phase, stars, exposure, zoom
  misc: vec4f,    // season 0..3, fireflies, light cache refreshed every n-th frame, art pixels per layout unit
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var vol: texture_3d<f32>;
@group(0) @binding(2) var slots: texture_3d<u32>;
@group(0) @binding(3) var<storage, read> columns: array<u32>; // top voxel z | pop-up offset << 8
@group(0) @binding(7) var bricks: texture_3d<u32>; // 8-voxel blocks: 0 = empty

struct Hit { ok: bool, cell: vec3i, face: i32, t: f32, vox: vec4f }

fn normal(f: i32) -> vec3f {
  let s = select(1., -1., (f & 1) == 1);
  return vec3f(select(0., s, f < 2), select(0., s, f == 2 || f == 3), select(0., s, f > 3));
}
fn hash(p: vec3u) -> f32 {
  var h = p.x * 374761393u + p.y * 668265263u + p.z * 2147483647u + 1274126177u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = (h ^ (h >> 16u)) * 2246822519u;
  return f32((h ^ (h >> 15u)) >> 8u) / 16777216.;
}
fn column(p: vec2i) -> u32 { return columns[u32(p.y * N + p.x)]; }
fn voxel(p: vec3i, rising: bool) -> vec4f {
  var q = p;
  if (rising && q.z >= GROUND) {
    q.z += i32(column(q.xy) >> 8u);
    if (q.z >= H) { return vec4f(0.); }
  }
  return textureLoad(vol, q, 0);
}
fn linear(c: vec3f) -> vec3f { return pow(c, vec3f(2.2)); }

/** Amanatides-Woo walk through the voxel grid, leaping over empty bricks. */
fn trace(o: vec3f, d0: vec3f, limit: i32, rising: bool) -> Hit {
  var h: Hit;
  let d = select(d0, vec3f(1e-6), abs(d0) < vec3f(1e-6));
  let inv = 1. / d;
  let a = -o * inv;
  let b = (SIZE - o) * inv;
  let near = min(a, b);
  let far = max(a, b);
  let t0 = max(max(near.x, near.y), max(near.z, 0.));
  if (t0 >= min(far.x, min(far.y, far.z))) { return h; }
  var p = vec3i(clamp(floor(o + d * (t0 + 1e-4)), vec3f(0.), SIZE - 1.));
  let step = vec3i(sign(d));
  let delta = abs(inv);
  var next = (vec3f(p) + max(sign(d), vec3f(0.)) - o) * inv;
  var axis = 2;
  if (near.x >= near.y && near.x >= near.z) { axis = 0; } else if (near.y >= near.z) { axis = 1; }
  var t = t0;
  let ahead = max(sign(d), vec3f(0.));
  var seen = vec3i(-1);
  for (var i = 0; i < limit; i++) {
    let b = p >> vec3u(3u);
    if (!rising && any(b != seen)) {
      seen = b;
      if (textureLoad(bricks, b, 0).r == 0u) {
        let exit = ((vec3f(b) + ahead) * 8. - o) * inv;
        if (exit.x < exit.y && exit.x < exit.z) { axis = 0; } else if (exit.y < exit.z) { axis = 1; } else { axis = 2; }
        t = exit[axis];
        p = clamp(vec3i(floor(o + d * t)), b * 8, b * 8 + 7);
        p[axis] = select(b[axis] * 8 - 1, b[axis] * 8 + 8, step[axis] > 0);
        if (p[axis] < 0 || p[axis] >= vec3i(SIZE)[axis]) { return h; }
        next = (vec3f(p) + ahead - o) * inv;
        continue;
      }
    }
    let v = voxel(p, rising);
    if (v.a > 0.) {
      h.ok = true; h.cell = p; h.t = t; h.vox = v;
      h.face = axis * 2 + select(0, 1, step[axis] > 0);
      return h;
    }
    if (next.x < next.y && next.x < next.z) { axis = 0; } else if (next.y < next.z) { axis = 1; } else { axis = 2; }
    t = next[axis];
    next[axis] += delta[axis];
    p[axis] += step[axis];
    if (p[axis] < 0 || p[axis] >= vec3i(SIZE)[axis]) { return h; }
  }
  return h;
}

fn slot(cell: vec3i, face: i32) -> u32 {
  let s = textureLoad(slots, cell, 0).r;
  return (s >> 6u) + countOneBits(s & ((1u << u32(face)) - 1u));
}

fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let w = f * f * (3. - 2. * f);
  let c = vec3u(vec2u(vec2i(i) + 4096), 7u);
  return mix(mix(hash(c), hash(c + vec3u(1, 0, 0)), w.x), mix(hash(c + vec3u(0, 1, 0)), hash(c + vec3u(1, 1, 0)), w.x), w.y);
}
/** Puffy clouds drifting over the box: > 0 inside, in blocks of two voxels. */
fn cloud(p: vec2f) -> f32 {
  let drift = (u.air.xy * 5. + vec2f(1.2, 0.3)) * u.time.x * 0.5;
  let q = floor(p / S) - floor(drift);
  return noise(q / 35.) * 0.68 + noise(q / 13. + 40.) * 0.32 - mix(0.82, 0.44, u.top.w);
}

fn skyColour(d: vec3f) -> vec3f {
  return mix(u.hor.rgb, u.top.rgb, sqrt(clamp(d.z, 0., 1.))) * select(1., 0.35, d.z < 0.);
}
fn sunlight(p: vec3f, n: vec3f, rising: bool) -> vec3f {
  let c = dot(n, u.sun.xyz);
  if (c <= 0. || u.light.r + u.light.b < 1e-4) { return vec3f(0.); }
  // starting 4.5 voxels out keeps small bumps from peppering roofs and walls with their own shadows
  if (trace(p + u.sun.xyz * 4.5, u.sun.xyz, 600, rising).ok) { return vec3f(0.); }
  let above = p + u.sun.xyz * (CLOUDS - p.z) / max(u.sun.z, 0.1);
  return u.light.rgb * c * select(1., 0.45, cloud(above.xy) > 0.);
}
fn faceCentre(cell: vec3i, n: vec3f) -> vec3f { return vec3f(cell) + 0.5 + n * 0.502; }

/** Surface colour including weather: wet ground darkens, snow settles on whatever sees the sky. */
fn surface(h: Hit) -> vec3f {
  var c = linear(h.vox.rgb);
  if (h.face == 4 && h.vox.a > 0.9) {
    let col = column(h.cell.xy);
    if (h.cell.z + i32(col >> 8u) == i32(col & 255u)) {
      c *= 1. - 0.45 * u.sun.w;
      // settles in patches that grow together, with ragged edges
      let patchy = noise(vec2f(h.cell.xy) / 9.) * 0.75 + hash(vec3u(vec2u(h.cell.xy), 3u)) * 0.25;
      if (patchy < u.light.w) { c = vec3f(0.8, 0.85, 0.93); }
    }
  }
  return c;
}
`;

const lightShader = common + /* wgsl */ `
@group(0) @binding(4) var<storage, read> faces: array<u32>;
@group(0) @binding(5) var<storage, read> lamps: array<u32>;
@group(0) @binding(6) var<storage, read_write> cache: array<vec4f>; // bounced light rgb, sample count

fn cellOf(f: u32) -> vec3i { return vec3i(vec3u(f, f >> 9u, f >> 18u) & vec3u(511u, 511u, 255u)); }

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {
  // only every n-th face per frame, a different set each time
  let i = (id.x + id.y * groups.x * 64u) * u32(u.misc.z) + u32(u.time.y) % u32(u.misc.z);
  if (i >= u32(u.gi.y)) { return; }
  let f = faces[i];
  let n = normal(i32(f >> 26u));
  let p = faceCentre(cellOf(f), n);
  let frame = u32(u.time.y);
  let r = vec4f(hash(vec3u(i, frame, 0u)), hash(vec3u(i, frame, 1u)), hash(vec3u(i, frame, 2u)), hash(vec3u(i, frame, 3u)));

  // one cosine-weighted bounce; further bounces arrive through the cache itself
  let z = 1. - 2. * r.x;
  let s = sqrt(max(0., 1. - z * z));
  let d = normalize(n * 1.001 + vec3f(s * cos(2. * PI * r.y), s * sin(2. * PI * r.y), z));
  var got: vec3f;
  let h = trace(p, d, 320, false);
  if (h.ok) {
    let hn = normal(h.face);
    got = surface(h) * (sunlight(faceCentre(h.cell, hn), hn, false) + cache[slot(h.cell, h.face)].rgb);
  } else {
    got = skyColour(d);
  }

  // one lamp voxel sampled directly
  if (u.gi.x > 0. && u.gi.z > 0.) {
    let l = lamps[min(u32(r.z * u.gi.z), u32(u.gi.z) - 1u)];
    let ln = normal(i32(l >> 26u));
    let to = faceCentre(cellOf(l), ln) - p;
    let d2 = max(dot(to, to), 6.);
    let dir = normalize(to);
    let g = dot(n, dir) * -dot(ln, dir);
    if (dot(n, dir) > 0. && g > 0.) {
      let q = trace(p, dir, 700, false);
      if (q.ok && all(q.cell == cellOf(l))) { got += vec3f(1., 0.5, 0.16) * u.gi.x * u.gi.z * g / (PI * d2); }
    }
  }
  let old = cache[i];
  let k = max(1. / (old.w + 1.), u.gi.w);
  cache[i] = vec4f(mix(old.rgb, min(got, vec3f(8.)), k), min(old.w + 1., 4096.));
}
`;

const viewShader = common + /* wgsl */ `
@group(0) @binding(4) var<storage, read> cache: array<vec4f>;
@group(0) @binding(5) var wood: texture_2d<f32>;

struct Out { @location(0) colour: vec4f, @location(1) depth: f32 }

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4. - 1., f32(i >> 1u) * 4. - 1., 0., 1.);
}

struct Cam { o: vec3f, d: vec3f, h: vec3f }
fn camera(px: vec2f) -> Cam {
  let s = (px - u.view.xy * vec2f(0.5, 0.5)) / u.extra.w;
  let yaw = u.view.z;
  let h = vec3f(sin(yaw), -cos(yaw), 0.);
  let right = vec3f(cos(yaw), sin(yaw), 0.);
  let d = h * cos(u.view.w) - vec3f(0., 0., sin(u.view.w));
  let up = h * sin(u.view.w) + vec3f(0., 0., cos(u.view.w));
  return Cam(MID + right * s.x - up * s.y - d * FAR, d, h);
}

fn shade(h: Hit, rising: bool) -> vec3f {
  let n = normal(h.face);
  var cell = h.cell;
  if (rising && cell.z >= GROUND) { cell.z += i32(column(cell.xy) >> 8u); }
  var c = surface(h) * (sunlight(faceCentre(h.cell, n), n, rising) + cache[slot(cell, h.face)].rgb);
  if (h.vox.a > 0.5 && h.vox.a < 0.65) { c += linear(h.vox.rgb) * vec3f(1., 0.66, 0.3) * u.gi.x * 0.3; }
  return c;
}

@fragment fn fs(@builtin(position) pos: vec4f) -> Out {
  let cam = camera(pos.xy);
  let rising = u.time.w > 0.;
  var depth = 1e9;
  var c = vec3f(0.);
  let h = trace(cam.o, cam.d, 1100, rising);
  if (h.ok) {
    depth = h.t;
    if (h.vox.a > 0.7 && h.vox.a < 0.85 && h.face == 4) {
      // water: rippled mirror over a dark bed
      let cell = vec2f(h.cell.xy) / S;
      let t = u.time.x;
      let amp = 0.025 + 0.03 * length(u.air.xy) + 0.09 * u.air.z;
      let n = normalize(vec3f(sin(cell.x * 0.7 + cell.y * 0.35 + t * 1.3), cos(cell.y * 0.8 - cell.x * 0.2 + t * 1.1), 0.) * amp + vec3f(0., 0., 1.));
      let r = reflect(cam.d, n);
      let q = trace(vec3f(h.cell) + vec3f(0.5, 0.5, 1.01), r, 540, rising);
      var mirror = skyColour(r);
      if (q.ok) { mirror = shade(q, rising); }
      let sparkle = pow(max(dot(r, u.sun.xyz), 0.), 180.) * 5.;
      c = mix(shade(h, rising), mirror, 0.28 + 0.5 * pow(1. + cam.d.z, 2.)) + u.light.rgb * sparkle;
    } else {
      c = shade(h, rising);
    }
    // ground mist
    let y = f32(h.cell.z);
    let drift = noise(vec2f(h.cell.xy) / 58. + u.time.x * 0.08);
    c = mix(c, skyColour(vec3f(0., 0., 0.2)), u.hor.w * clamp(1.15 - y / 122., 0.15, 1.) * (0.45 + 0.45 * drift));
  }

  // lid: lifts straight up and dissolves
  let lift = u.time.z * u.time.z * 320.;
  if (u.time.z < 1.) {
    let lo = vec3f(-6., -6., 54. + lift);
    let hi = vec3f(390., 390., 70. + lift);
    let a = (lo - cam.o) / cam.d;
    let b = (hi - cam.o) / cam.d;
    let near = min(a, b);
    let t = max(near.x, max(near.y, near.z));
    let far = max(a, b);
    if (t < min(far.x, min(far.y, far.z)) && t < depth) {
      let p = floor(cam.o + cam.d * (t + 0.01));
      if (hash(vec3u(vec3i(p) + 8)) >= u.time.z * 1.6 - 0.5) {
        var n = vec3f(0., 0., 1.);
        var uv = p.xy;
        if (near.x == t) { n = vec3f(-sign(cam.d.x), 0., 0.); uv = p.yz; } else if (near.y == t) { n = vec3f(0., -sign(cam.d.y), 0.); uv = p.xz; }
        var k = 1.;
        let e = min(min(p.x + 6., 389. - p.x), min(p.y + 6., 389. - p.y));
        if (n.z > 0. && (e < 2. || (e > 21. && e < 24.))) { k = 0.55; } else if (n.z > 0. && e < 22.) { k = 1.2; }
        c = linear(textureLoad(wood, (vec2i(uv) + 172) % 172, 0).rgb) * k * (u.light.rgb * max(dot(n, u.sun.xyz), 0.) + skyColour(n) * 0.9 + 0.02);
        depth = t;
      }
    }
  }

  // clouds hover behind the box centre as seen from here, so they never cover the view
  if (u.time.z > 0.6) {
    let a = (CLOUDS + 16. - cam.o.z) / cam.d.z;
    for (var i = 0; i < 16; i++) {
      let t = a + f32(i) / -cam.d.z;
      if (t > depth) { break; }
      let p = cam.o + cam.d * t;
      let q = (p.xy - MID.xy) / S;
      let away = max(abs(q.x), abs(q.y)) / 96.;
      let front = smoothstep(35., -8., dot(q, cam.h.xy));
      let bulge = abs(f32(i) - 9.) * 0.01;
      if (away < 1. && cloud(p.xy) - bulge - front - max(away - 0.75, 0.) > (1. - u.time.z) * 0.6) {
        let lit = 1. - f32(i) / 16.;
        c = (u.light.rgb * 0.42 * (0.35 + 0.65 * lit) + mix(u.hor.rgb, u.top.rgb, 0.4) * (0.55 + 0.4 * lit)) * (1. - 0.35 * max(u.air.z, u.air.w * 0.3));
        depth = t;
        break;
      }
    }
  }
  return Out(vec4f(c, 1.), depth);
}

// --- rain, snow, petals, leaves and fireflies: stateless instanced quads, depth-tested against the ray-traced image ---
@group(1) @binding(0) var depthMap: texture_2d<f32>;

struct Drop { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) colour: vec4f, @location(1) @interpolate(flat) t: f32 }

@vertex fn dropVs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Drop {
  var o: Drop;
  o.pos = vec4f(2., 2., 0., 1.);
  let r = vec4f(hash(vec3u(i, 1u, 9u)), hash(vec3u(i, 2u, 9u)), hash(vec3u(i, 3u, 9u)), hash(vec3u(i, 4u, 9u)));
  let t = u.time.x;
  var p: vec3f;
  var size = vec2f(1.);
  let sky = mix(u.hor.rgb, u.top.rgb, 0.3) + u.light.rgb * 0.15;
  if (i < 2000u) { // rain
    if (f32(i) >= u.air.z * 2000.) { return o; }
    let fall = fract(r.z + t * (1.1 + r.w * 0.3));
    let floorZ = f32((column(vec2i((5. + r.xy * 182.) * S)) & 255u) + 1u) / S;
    p = vec3f(5. + r.xy * 182., CLOUDS / S * (1. - fall));
    size = vec2f(1., 11.);
    o.colour = vec4f(sky * 1.3 + 0.02, 0.5);
    if (p.z < floorZ) {
      if (p.z < floorZ - 2.5) { return o; }
      p.z = floorZ; size = vec2f(4., 1.);
      o.colour.a = 0.7;
    }
  } else if (i < 4000u) { // snow
    if (f32(i - 2000u) >= u.air.w * 2000.) { return o; }
    let fall = fract(r.z + t * (0.07 + r.w * 0.05));
    let sway = vec2f(sin(t * 0.9 + r.x * 40.), cos(t * 0.7 + r.y * 40.)) * 3.;
    p = vec3f(5. + fract(r.xy + u.air.xy * t * 0.05) * 182. + sway, CLOUDS / S * (1. - fall));
    let c = vec2i(floor(p.xy * S));
    if (any(c < vec2i(0)) || any(c >= vec2i(N)) || p.z * S < f32(column(c) & 255u)) { return o; }
    size = vec2f(select(2., 3., r.w > 0.7));
    o.colour = vec4f(sky * 1.5 + 0.06, 0.95);
  } else if (i < 4160u) { // cherry petals in spring, leaves of both trees in autumn
    let spring = u.misc.x == 0.;
    if ((!spring && u.misc.x != 2.) || u.time.w > 0.) { return o; }
    let kaki = !spring && r.w > 0.6;
    let tree = select(vec2f(168., 90.), vec2f(40., 149.), kaki);
    let fall = fract(r.z + t * (0.045 + r.w * 0.03));
    let a = r.x * 6.28;
    let sway = vec2f(sin(t * 1.3 + r.x * 40.), cos(t * 1.1 + r.y * 40.)) * 3.;
    p = vec3f(tree + vec2f(cos(a), sin(a)) * sqrt(r.y) * 24. + (u.air.xy * 60. + vec2f(-10., 12.)) * fall + sway, 58. - fall * 50.);
    let c = vec2i(floor(p.xy * S));
    if (any(c < vec2i(10)) || any(c >= vec2i(N - 10))) { return o; }
    // only once it has left the crown, and not through roofs
    let roof = f32(column(c) & 255u) / S;
    if (p.z < roof && ((p.z < f32(GROUND) / S || p.z > 40.) || distance(p.xy, tree) > 26.)) { return o; }
    size = vec2f(select(2., 3., r.x > 0.5), 2.);
    var tint = vec3f(0.95, 0.48, 0.62);
    if (!spring) { tint = select(vec3f(0.62, 0.05, 0.02), vec3f(0.75, 0.28, 0.03), r.y > 0.5 || kaki); }
    o.colour = vec4f(tint * (u.light.rgb * 0.5 + mix(u.hor.rgb, u.top.rgb, 0.4) * 0.8 + 0.02), 1.);
  } else { // fireflies on summer nights
    if (u.misc.y == 0. || u.extra.y < 0.3) { return o; }
    size = vec2f(3.);
    let a = r * 6.28 + t * (0.15 + r.yzwx * 0.2);
    p = vec3f(96. + sin(a.x) * 40. + r.y * 80. - 40., 112. + cos(a.y) * 33. + r.x * 80. - 40., 21. + 8. * sin(a.z) + r.w * 14.);
    o.colour = vec4f(0.5, 0.85, 0.06, pow(max(sin(t * (0.8 + r.x) + r.y * 6.), 0.), 2.));
  }
  let yaw = u.view.z;
  let q = p * S - MID;
  let h = vec3f(sin(yaw), -cos(yaw), 0.);
  let sx = dot(q, vec3f(cos(yaw), sin(yaw), 0.));
  let sy = dot(q, h) * sin(u.view.w) + q.z * cos(u.view.w);
  let corner = vec2f(f32(v & 1u), f32(v >> 1u));
  let px = floor(u.view.xy * vec2f(0.5, 0.5) + vec2f(sx, -sy) * u.extra.w) + corner * size * max(1., round(u.extra.w));
  o.pos = vec4f(px / u.view.xy * vec2f(2., -2.) + vec2f(-1., 1.), 0., 1.);
  o.t = dot(q, h) * cos(u.view.w) - q.z * sin(u.view.w) + FAR;
  return o;
}
@fragment fn dropFs(d: Drop) -> @location(0) vec4f {
  if (textureLoad(depthMap, vec2i(d.pos.xy), 0).r < d.t - 2.) { discard; }
  return d.colour;
}
`;

const finishShader = common + /* wgsl */ `
@group(1) @binding(0) var image: texture_2d<f32>;
@group(1) @binding(1) var depthMap: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4. - 1., f32(i >> 1u) * 4. - 1., 0., 1.);
}
fn depthAt(p: vec2i) -> f32 { return textureLoad(depthMap, clamp(p, vec2i(0), vec2i(u.view.xy) - 1), 0).r; }

fn backdrop(p: vec2f) -> vec3f {
  let res = u.view.xy;
  let up = 1. - p.y / res.y;
  // ordered dither between a few flat bands
  let b = vec2u(p) % 4u;
  let bayer = f32((array<u32, 16>(0u, 8u, 2u, 10u, 12u, 4u, 14u, 6u, 3u, 11u, 1u, 9u, 15u, 7u, 13u, 5u))[b.y * 4u + b.x]) / 16.;
  let band = floor(clamp(up, 0., 1.) * 14. + bayer) / 14.;
  var c = mix(u.hor.rgb, u.top.rgb, smoothstep(0., 0.95, band));
  let star = hash(vec3u(vec2u(p / u.misc.w), 5u));
  if (star > 0.9975) { c += vec3f(0.55, 0.6, 0.75) * u.extra.y * (0.6 + 0.4 * sin(u.time.x * (0.5 + star * 2000. % 2.) + star * 9000.)) * up; }
  let at = vec2f(p.x - res.x * 0.5, res.y - p.y) / u.misc.w;
  let sun = at - vec2f((u.discs.x - 0.5) * res.x, u.discs.y * res.y) / u.misc.w;
  let clear = 1. - smoothstep(0.5, 0.95, u.top.w);
  let glow = max(u.light.r, 0.4) * clear * step(-0.05, u.discs.y);
  if (length(sun) < 9.) { c = mix(c, vec3f(3., 2.3, 1.3), clear); }
  c += vec3f(0.5, 0.3, 0.14) * glow * 0.5 * floor(exp(-length(sun) / 34.) * 6. + bayer) / 6.;
  let moon = floor((at - vec2f((u.discs.z - 0.5) * res.x, u.discs.w * res.y) / u.misc.w) * u.misc.w) / u.misc.w;
  if (length(moon) < 7.5) {
    let limb = sqrt(max(0., 56. - moon.y * moon.y)) * cos(u.extra.x * 2. * PI);
    let lit = select((moon.x < -limb), (moon.x > limb), (u.extra.x < 0.5));
    let crater = 1. - 0.18 * step(0.62, noise(moon / 3. + 20.));
    c = mix(c, select(u.top.rgb * 1.25, vec3f(1.15, 1.1, 0.95) * crater, lit), clear * smoothstep(0.1, 0.5, u.extra.y + 0.25));
  }
  let q = floor(p / vec2f(3., 2.)) / u.misc.w;
  let wisps = noise(vec2f(q.x / 22. + u.time.x * 0.012, q.y / 7.)) * 0.65 + noise(vec2f(q.x / 8. + u.time.x * 0.02, q.y / 3.)) * 0.35;
  let dense = wisps - mix(0.86, 0.4, u.top.w);
  if (dense > 0.) { c = mix(c, (u.hor.rgb * 0.75 + u.light.rgb * 0.16) * select(0.86, 1., dense > 0.07), 0.7); }
  return c;
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let d = depthAt(p);
  var c = textureLoad(image, p, 0).rgb;
  if (d > 1e8) {
    c = c + backdrop(pos.xy); // c holds only weather drawn in front of the sky
  } else {
    // one-pixel outline at the silhouette, a softer one where depth jumps
    var jump = 0.;
    for (var i = 0; i < 4; i++) {
      let q = depthAt(p + array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1))[i]);
      jump = max(jump, q - d);
    }
    c *= select(select(1., 0.72, jump > 18.), 0.35, jump > 1e6);
  }
  // glow around anything brighter than white
  var bloom = vec3f(0.);
  for (var i = 1; i <= 48; i++) {
    let r = sqrt(f32(i)) * 2.9;
    let a = f32(i) * 2.39996;
    let s = textureLoad(image, clamp(p + vec2i(round(vec2f(cos(a), sin(a)) * r)), vec2i(0), vec2i(u.view.xy) - 1), 0).rgb;
    bloom += max(s * u.extra.z - 1.1, vec3f(0.)) * exp(-r * 0.12);
  }
  c = c * u.extra.z + min(bloom * 0.032, vec3f(0.6));
  c = c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14);
  return vec4f(pow(clamp(c, vec3f(0.), vec3f(1.)), vec3f(1. / 2.2)), 1.);
}
`;
