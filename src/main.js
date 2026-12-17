const $ = (id) => document.getElementById(id);
const canvas = $("view");
const ease = (x) => 1 - (1 - clamp(x)) ** 3;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// --- place and weather ---
const SEOUL = { lat: 37.57, lon: 126.98, name: "서울" };
let place = JSON.parse(localStorage.getItem("place") ?? "null") ?? SEOUL;
let real = weatherFromCode(1), preview = null; // preview = weather chosen by hand
let note = "날씨를 불러오는 중", notice = ""; // notice outranks the weather line for a few seconds
const weather = () => preview ?? real;

async function refreshWeather() {
  try {
    real = await fetchWeather(place);
    note = "";
  } catch (e) {
    console.error(e);
    note = "날씨를 불러오지 못했어요";
  }
  label();
}

// --- time and season: null follows the clock and the calendar ---
let minutes = null, month = null;
function now() {
  const d = new Date();
  if (month !== null) d.setMonth(month, 15);
  if (minutes !== null) d.setHours(0, minutes, 0, 0);
  return d;
}
/** 0 spring .. 3 winter; turned around south of the equator */
const seasonAt = (d) => (Math.floor((d.getMonth() + 10) % 12 / 3) + (place.lat < 0 ? 2 : 0)) % 4;
function label() {
  const d = now(), w = weather();
  $("clock").textContent = d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
  $("date").textContent = d.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" });
  const temp = !preview && w.temp !== null ? ` ${Math.round(w.temp)}°` : "";
  $("weather").textContent = `${place.name} · ${notice || (preview ? `${w.label} (미리보기)` : note || w.label + temp)}`;
  $("now").hidden = minutes === null && month === null;
  if (minutes === null) $("time").value = d.getHours() * 60 + d.getMinutes();
}

$("time").addEventListener("input", (e) => { minutes = +e.target.value; hurry(); label(); });
$("now").addEventListener("click", () => { minutes = month = null; $("season").value = "real"; hurry(); label(); });
$("season").addEventListener("change", (e) => {
  // mid-season month, so the sun's path and day length match too
  month = e.target.value === "real" ? null : ([3, 6, 9, 0][e.target.value] + (place.lat < 0 ? 6 : 0)) % 12;
  hurry(); label();
});
$("sky").addEventListener("change", (e) => {
  preview = e.target.value === "real" ? null : weatherFromCode(+e.target.value, { cover: 0.1 });
  hurry(); label();
});
$("locate").addEventListener("click", () => {
  if (place.name !== SEOUL.name) {
    place = SEOUL; localStorage.removeItem("place"); locateLabel(); refreshWeather(); return;
  }
  $("locate").disabled = true;
  navigator.geolocation.getCurrentPosition((p) => {
    place = { lat: +p.coords.latitude.toFixed(2), lon: +p.coords.longitude.toFixed(2), name: "내 위치" };
    localStorage.setItem("place", JSON.stringify(place));
    $("locate").disabled = false; locateLabel(); hurry(); refreshWeather();
  }, () => {
    $("locate").disabled = false;
    notice = "위치를 확인할 수 없어 서울로 보여드려요"; label();
    setTimeout(() => { notice = ""; label(); }, 6000);
  }, { timeout: 10000 });
});
const locateLabel = () => { $("locate").textContent = place.name === SEOUL.name ? "내 위치로" : "서울로"; };

// --- camera ---
let yaw = -0.55, pitch = 0.62, spin = 0, zoom = 1, drag = null, touched = -1e9;
canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
  spin = dx * 0.007;
  yaw += spin; pitch = clamp(pitch + dy * 0.005, 0.35, 1.35);
  touched = performance.now();
});
const release = () => { if (drag && drag.moved < 5) openBox(); drag = null; };
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", () => { drag = null; });
canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoom = clamp(zoom * Math.exp(-e.deltaY * 0.001), 0.8, 2.5); }, { passive: false });
canvas.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: [0.12, 0], ArrowRight: [-0.12, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[e.key];
  if (step) { e.preventDefault(); yaw += step[0]; pitch = clamp(pitch + step[1], 0.35, 1.35); touched = performance.now(); }
});

// --- opening ---
let opened = null;
function openBox() {
  if (opened !== null) return;
  opened = performance.now();
  $("open").hidden = true;
  $("panel").hidden = false;
}
$("open").addEventListener("click", openBox);

// After a sudden change of light the cache follows quickly for a moment, then slows down for a still image.
let hurryUntil = 0;
const hurry = () => { hurryUntil = performance.now() + 1500; };

function failed(message) {
  $("open").hidden = true; $("panel").hidden = true;
  $("error").hidden = false; $("error").textContent = message;
}

async function start() {
  const images = await loadImages();
  const gpu = await createRenderer(canvas, images.wood);
  gpu.lost.then((i) => { if (i.reason !== "destroyed") failed("그래픽 장치 연결이 끊겼어요. 새로고침해 주세요."); });
  let season = seasonAt(now()), world = buildWorld(images, season);
  gpu.setWorld(world);

  // depth(id) = how far each prop is sunk, 1 = out of sight
  const sink = (depth) => {
    const d = LAYOUT.map((_, id) => Math.round((H - GROUND) * clamp(depth(id))));
    gpu.setColumns((i) => (world.owner[i] < 0 ? 0 : d[world.owner[i]]));
  };
  const INTRO_END = 0.7 + LAYOUT.length * 0.07 + 0.95;
  let move = "intro", since = 0, from = season, target = season; // intro -> still -> sink -> grow -> still
  sink(() => 1);
  function animate(ms) {
    if (opened === null) { // still boxed: swap without a show
      if (seasonAt(now()) !== season) { season = seasonAt(now()); world = buildWorld(images, season); gpu.setWorld(world); sink(() => 1); }
      return;
    }
    if (move === "intro") {
      const t = (ms - opened) / 1000;
      sink((id) => 1 - ease((t - 0.7 - id * 0.07) / 0.9));
      if (t > INTRO_END) move = "still";
    } else if (move === "still") {
      const next = seasonAt(now());
      if (next === season) return;
      move = "sink"; since = ms; from = season; target = next;
    } else {
      const t = (ms - since) / 1000;
      const moved = (id) => changes(id, from, target);
      if (move === "sink") {
        sink((id) => (moved(id) ? clamp(t / 0.45) ** 2 : 0));
        if (t < 0.45) return;
        world = buildWorld(images, target); season = target;
        gpu.setWorld(world); gpu.warmUp(64);
        sink((id) => (moved(id) ? 1 : 0));
        move = "grow"; since = performance.now();
      } else {
        sink((id) => (moved(id) ? 1 - ease(t / 0.9) : 0));
        if (t > 0.95) move = "still";
      }
    }
  }
  // Slow graphics: draw coarser pixels and refresh the light less often, rather than stutter.
  let coarser = 0, frames = 0, spent = 0;
  let snow = null, wet = 0, last = performance.now(), shown = null;

  function tick(ms) {
    requestAnimationFrame(tick);
    const dt = Math.min((ms - last) / 1000, 0.1);
    last = ms;
    if (move === "still" && !document.hidden) {
      spent += dt;
      if (++frames === 90) { if (spent / 90 > 1 / 35 && coarser < 2) coarser++; frames = spent = 0; }
    }
    const t = opened === null ? 0 : (ms - opened) / 1000;
    animate(ms);

    if (!drag) {
      yaw += spin; spin *= Math.exp(-dt * 5);
      if (!calm && ms - touched > 4000) yaw += dt * 0.05;
    }
    const w = weather(), s = skyAt(now(), place, w);
    // snow builds up while it falls and melts afterwards; measured snow depth sets the floor
    const floor = clamp(w.snowDepth / 0.05);
    snow = snow === null ? floor : clamp(snow + (w.snow > 0 ? w.snow * dt / 25 : -dt / 15), floor, 0.96);
    wet = clamp(wet + (w.rain > 0 ? dt / 3 : -dt / 12));

    const dpr = devicePixelRatio || 1;
    // fit = screen pixels per voxel; px = screen pixels per art pixel, never coarser than a voxel unless the GPU needs it
    const fit = Math.max(0.5, Math.min(innerWidth * dpr / 666, innerHeight * dpr / 546));
    const px = Math.max(1, Math.floor(fit + 0.15)) + coarser, viewScale = fit / px;
    const W = Math.ceil(innerWidth * dpr / px), Hh = Math.ceil(innerHeight * dpr / px);
    gpu.resize(W, Hh);
    canvas.style.width = `${W * px / dpr}px`; canvas.style.height = `${Hh * px / dpr}px`;

    gpu.uniforms.set([
      W, Hh, yaw, pitch,
      ms / 1000 % 3600, 0, clamp(t / 1.5), move === "still" ? 0 : 1,
      ...s.dir, wet,
      ...s.light, snow,
      ...s.top, w.cover,
      ...s.hor, w.fog,
      s.lamps * 5, world.faces.length, world.lights.length, ms < hurryUntil ? 0.06 : 0.008,
      ...w.wind, w.rain, w.snow,
      ...s.sun, ...s.moon,
      s.phase, s.stars, s.exposure, zoom * viewScale,
      season, season === 1 && w.rain === 0 ? 1 : 0, 4 << coarser, S * viewScale,
    ]);
    gpu.draw();

    const minute = now().getMinutes();
    if (minute !== shown) { shown = minute; label(); }
  }
  hurry();
  requestAnimationFrame(tick);
  $("open").disabled = false;
  $("open").textContent = "상자 열기";
}

locateLabel();
label();
refreshWeather();
setInterval(refreshWeather, 15 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { hurry(); refreshWeather(); } });
start().catch((e) => {
  console.error(e);
  failed(e.message === "no-webgpu"
    ? "이 브라우저에서는 WebGPU를 쓸 수 없어요. 최신 Chrome, Edge, Safari에서 열어 주세요."
    : "상자를 준비하지 못했어요. 새로고침해 주세요.");
});
