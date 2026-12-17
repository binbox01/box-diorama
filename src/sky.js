// Real sun, moon and weather -> light parameters.

const RAD = Math.PI / 180, DAY = 86400000;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const smooth = (a, b, x) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };

/** Low-precision ephemeris (about 1 degree), after the Astronomical Almanac formulas. */
function position(kind, date, lat, lon) {
  const d = date / DAY - 10957.5; // days since J2000
  const tilt = 23.439 * RAD;
  let lng, b = 0;
  if (kind === "sun") {
    const g = (357.529 + 0.98560028 * d) * RAD;
    lng = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  } else {
    const m = (134.963 + 13.064993 * d) * RAD;
    lng = (218.316 + 13.176396 * d + 6.289 * Math.sin(m)) * RAD;
    b = 5.128 * Math.sin((93.272 + 13.22935 * d) * RAD) * RAD;
  }
  const ra = Math.atan2(Math.sin(lng) * Math.cos(tilt) - Math.tan(b) * Math.sin(tilt), Math.cos(lng));
  const dec = Math.asin(Math.sin(b) * Math.cos(tilt) + Math.cos(b) * Math.sin(tilt) * Math.sin(lng));
  const ha = (280.46062 + 360.98564737 * d + lon) * RAD - ra;
  const phi = lat * RAD;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)); // 0 = south, + = west
  return { alt: alt / RAD, az, lng };
}

// altitude, zenith colour, horizon colour, sunlight (linear RGB)
const KEYS = [
  [-18, [0.006, 0.009, 0.028], [0.014, 0.022, 0.055], [0, 0, 0]],
  [-7, [0.03, 0.045, 0.14], [0.2, 0.12, 0.2], [0, 0, 0]],
  [-1, [0.1, 0.15, 0.36], [0.85, 0.36, 0.2], [0, 0, 0]],
  [4, [0.16, 0.26, 0.55], [0.95, 0.56, 0.3], [2.6, 1.15, 0.45]],
  [14, [0.17, 0.36, 0.76], [0.66, 0.7, 0.74], [3.1, 2.2, 1.4]],
  [35, [0.15, 0.38, 0.86], [0.5, 0.72, 0.92], [3.3, 2.95, 2.5]],
];

function skyAt(date, place, w) {
  const sun = position("sun", date, place.lat, place.lon), moon = position("moon", date, place.lat, place.lon);
  let i = 0;
  while (i < KEYS.length - 2 && sun.alt > KEYS[i + 1][0]) i++;
  const a = KEYS[i], b = KEYS[i + 1], k = clamp((sun.alt - a[0]) / (b[0] - a[0]));
  let [top, hor, light] = [1, 2, 3].map((c) => mix(a[c], b[c], k));
  const grey = smooth(0.4, 1, w.cover);
  const lum = (c) => c[0] * 0.3 + c[1] * 0.5 + c[2] * 0.2;
  top = mix(top, [0.82, 0.92, 1.06].map((v) => v * lum(hor) * 0.75), grey * 0.85);
  hor = mix(hor, [0.92, 0.97, 1.04].map((v) => v * lum(hor) * 0.8), grey * 0.85);
  light = light.map((v) => v * (1 - 0.93 * grey));

  const phase = (((moon.lng - sun.lng) / (2 * Math.PI)) % 1 + 1) % 1; // 0 new, 0.5 full
  const isNight = sun.alt < -2;
  let src = sun;
  if (isNight) {
    src = moon;
    const m = smooth(0, 12, moon.alt) * smooth(-2, -8, sun.alt) * (0.25 + 0.75 * (1 - Math.cos(phase * 2 * Math.PI)) / 2) * (1 - 0.9 * grey);
    light = [0.16, 0.21, 0.36].map((v) => v * m);
  }
  // Lights never graze flatter than 12 degrees, or the box walls would swallow every sunset.
  const alt = Math.max(src.alt, 12) * RAD;
  // South is the viewer's side at yaw 0, so the midday sun lights the house front.
  const dir = [-Math.sin(src.az) * Math.cos(alt), Math.cos(src.az) * Math.cos(alt), Math.sin(alt)];
  const disc = (p) => [0.5 - p.az / Math.PI * 0.8, 0.22 + p.alt / 90 * 0.9]; // the viewer faces north: east right, west left; y = height above the bottom
  return {
    top, hor, light, dir, phase, sun: disc(sun), moon: moon.alt > -3 ? disc(moon) : [-9, -9], sunAlt: sun.alt,
    lamps: Math.max(smooth(5, -3, sun.alt), 0.35 * grey * smooth(30, 8, sun.alt)),
    stars: smooth(-4, -12, sun.alt) * (1 - smooth(0.3, 0.9, w.cover)),
    exposure: 0.56 + 1.52 * smooth(6, -10, sun.alt),
  };
}

const KIND = { // WMO weather codes: label, rain, snow, fog, least cloud cover
  0: ["맑음"], 1: ["대체로 맑음"], 2: ["구름 조금"], 3: ["흐림", 0, 0, 0, 0.9], 45: ["안개", 0, 0, 1, 0.6], 48: ["서리 안개", 0, 0, 1, 0.6],
  51: ["약한 이슬비", 0.15, 0, 0, 0.8], 53: ["이슬비", 0.25, 0, 0, 0.8], 55: ["짙은 이슬비", 0.35, 0, 0.2, 0.9],
  56: ["어는 이슬비", 0.2, 0, 0.1, 0.9], 57: ["어는 이슬비", 0.35, 0, 0.1, 0.9],
  61: ["약한 비", 0.4, 0, 0, 0.9], 63: ["비", 0.7, 0, 0.1, 1], 65: ["강한 비", 1, 0, 0.2, 1], 66: ["어는 비", 0.4, 0, 0, 0.9], 67: ["어는 비", 0.8, 0, 0.1, 1],
  71: ["약한 눈", 0, 0.35, 0, 0.9], 73: ["눈", 0, 0.65, 0.1, 1], 75: ["많은 눈", 0, 1, 0.25, 1], 77: ["싸락눈", 0, 0.4, 0, 0.9],
  80: ["소나기", 0.5, 0, 0, 0.7], 81: ["소나기", 0.8, 0, 0, 0.85], 82: ["거센 소나기", 1, 0, 0.1, 1],
  85: ["소낙눈", 0, 0.6, 0, 0.8], 86: ["거센 소낙눈", 0, 1, 0.2, 1], 95: ["뇌우", 1, 0, 0.1, 1], 96: ["우박 뇌우", 1, 0, 0.1, 1], 99: ["우박 뇌우", 1, 0, 0.1, 1],
};

function weatherFromCode(code, { cover = 0.15, temp = null, wind = 8, windFrom = 270, snowDepth = 0 } = {}) {
  const [label, rain = 0, snow = 0, fog = 0, least = 0] = KIND[code] ?? ["알 수 없는 날씨"];
  const a = windFrom * RAD, v = Math.min(wind, 60) / 60;
  return { code, label, rain, snow, fog, cover: Math.max(cover, least), temp, snowDepth, wind: [Math.sin(a) * -v, Math.cos(a) * v] };
}

async function fetchWeather({ lat, lon }) {
  const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
    latitude: lat.toFixed(2), longitude: lon.toFixed(2), // ~1 km is plenty
    current: "temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,snow_depth",
  });
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Open-Meteo ${r.status}`);
  const c = (await r.json()).current;
  return weatherFromCode(c.weather_code, { cover: c.cloud_cover / 100, temp: c.temperature_2m, wind: c.wind_speed_10m, windFrom: c.wind_direction_10m, snowDepth: c.snow_depth ?? 0 });
}
