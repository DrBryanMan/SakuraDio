/**
 * Shared Audio Visualizer Engine & Configuration for SakuraDio WinUI.
 * Powers both the live persistent player bar (real Web Audio AnalyserNode FFT/TimeDomain)
 * and the Premium Visualizer Studio (/settings/visualizer).
 */

export const LS_VISUALIZER_CONFIG = "sakuradio:visualizer-config";
export const LS_VISUALIZER_FAVS = "sakuradio:visualizer-favorites";

export const BIN_COUNT = 48;
export const WAVE_COUNT = 96;

export const DEFAULT_VISUALIZER_CONFIG = Object.freeze({
  placement: "center",
  style: "bars",
  intensity: 0.9,
});

export const SEASONAL_VISUALIZER_STYLES = Object.freeze(new Set(["winterSakura", "garlandLights", "frostAurora"]));
export const TIER1_VISUALIZER_STYLES = Object.freeze(new Set(["bars", "horizon", "prisms"]));

export function getVisualizerStyleTier(styleId) {
  if (SEASONAL_VISUALIZER_STYLES.has(styleId)) return 0;
  return TIER1_VISUALIZER_STYLES.has(styleId) ? 1 : 2;
}

export function canUseVisualizerStyle(styleId, tierRank) {
  const rank = typeof tierRank === "boolean" ? (tierRank ? 2 : 0) : Number(tierRank || 0);
  return rank >= getVisualizerStyleTier(styleId);
}

export const VISUALIZER_PLACEMENTS = Object.freeze([
  {
    id: "center",
    name: "По центру",
    badge: "Стандарт",
    short: "Окремий слот між треком і кнопками",
    pros: "Нуль перекриття з текстом, чіткий спектр.",
    cons: "Зменшує ширину назви треку, ховається на малих екранах.",
    mobile: "Ховається при < 520px",
  },
  {
    id: "backdrop",
    name: "На весь задній фон",
    badge: "Повна ширина",
    short: "Під усіма елементами плеєра від краю до краю",
    pros: "Максимальний вау-ефект і ширина; звільняє місце для довгих назв.",
    cons: "Потрібна делікатна прозорість для читабельності тексту.",
    mobile: "Працює навіть на телефоні",
  },
  {
    id: "bottom-edge",
    name: "Нижній край",
    badge: "Охайний",
    short: "Уздовж усієї нижньої кромки панелі",
    pros: "Зберігає читабельність тексту, виглядає як частина скла WinUI.",
    cons: "Менша висота піків, ніж у повного фону.",
    mobile: "Чудово працює на всіх ширинах",
  },
  {
    id: "progress-edge",
    name: "Лінія прогресу",
    badge: "2-в-1",
    short: "Оживляє верхню смугу прогресу треку",
    pros: "Максимальний мінімалізм; яскрава частина показує прогрес треку.",
    cons: "Делікатний ефект — менш видовищний, ніж великий спектр.",
    mobile: "Ідеально на всіх ширинах",
  },
  {
    id: "cover-halo",
    name: "Ореол обкладинки",
    badge: "Радіальний",
    short: "Світіння й імпульси навколо постера зліва",
    pros: "Атмосферний акцент на обкладинці аніме, не заважає кнопкам.",
    cons: "Локальний ефект лише в лівій зоні плеєра.",
    mobile: "Працює на всіх ширинах",
  },
  {
    id: "crown",
    name: "Корона над плеєром",
    badge: "Ззовні",
    short: "Хвилі здіймаються з верхньої грані панелі",
    pros: "Жодного перекриття всередині плеєра, ефект «випромінювання звуку».",
    cons: "Займає ~28px простору над плеєром (приглушується при черзі).",
    mobile: "Працює над панеллю",
  },
]);

export const VISUALIZER_STYLES = Object.freeze([
  {
    id: "bars",
    name: "Смуги спектру",
    tag: "Класика",
    desc: "Закруглені смуги з піками й легким віддзеркаленням",
    tech: "Web Audio FFT",
  },
  {
    id: "silk",
    name: "Шовкові хвилі",
    tag: "Fluent",
    desc: "3 напівпрозорі плавні стрічки (бас, середні, високі) з м'яким сяйвом",
    tech: "Bezier + 3-band FFT",
  },
  {
    id: "horizon",
    name: "Горизонт / Силует",
    tag: "Чистий",
    desc: "Суцільний градієнтний силует спектру з чіткою світловою лінією гребеня",
    tech: "Path + Linear Gradient",
  },
  {
    id: "pills",
    name: "Симетричні пілюлі",
    tag: "Сучасний",
    desc: "Дзеркальні капсули від центральної осі — як голосові хвилі",
    tech: "Mirrored Capsule EQ",
  },
  {
    id: "led",
    name: "LED-матриця",
    tag: "Hi-Fi",
    desc: "Сегментовані світлодіодні блоки з плавним загасанням піків",
    tech: "Segmented Peak Hold",
  },
  {
    id: "oscilloscope",
    name: "Неонова струна",
    tag: "Живий звук",
    desc: "Реальна осцилограма звукової хвилі з гармонійним шлейфом",
    tech: "TimeDomain Waveform",
  },
  {
    id: "aura",
    name: "Дихаюча аура",
    tag: "Атмосфера",
    desc: "М'які світлові плями, що дихають і переливаються в такт басу",
    tech: "Radial Mesh + Bass",
  },
  {
    id: "dots",
    name: "Сакура-частинки",
    tag: "Тематичний",
    desc: "Сяючі точки вздовж хвилі та легкі іскри, що злітають на бітах",
    tech: "Particles + FFT",
  },
  {
    id: "sakura",
    name: "Пелюстки сакури",
    tag: "Фірмовий",
    desc: "Ніжні пелюстки сакури летять за вітром і прискорюються на ударах басу",
    tech: "Sakura Physics + Beat",
  },
  {
    id: "helix",
    name: "Подвійна спіраль",
    tag: "Гармоніка",
    desc: "Дві переплетені неонові стрічки з перетинками, що дихають від вокалу",
    tech: "Dual-Phase Harmonic",
  },
  {
    id: "vu",
    name: "Аналоговий VU-метр",
    tag: "Retro Hi-Fi",
    desc: "Теплі стерео-шкали зі стрілками та червоною зоною піків у стилі City Pop",
    tech: "Ballistic Stereo VU",
  },
  {
    id: "pulse",
    name: "Електро-імпульс (ЕКГ)",
    tag: "Mecha HUD",
    desc: "Лазерний промінь-кардіограма з гострими басовими піками та шлейфом",
    tech: "Phosphor Sweep Buffer",
  },
  {
    id: "prisms",
    name: "Скляні призми",
    tag: "WinUI 3",
    desc: "Широкі напівпрозорі скляні грані зі світловим кантом під Mica/Acrylic",
    tech: "Fluent Glass Panes",
  },
  {
    id: "constellation",
    name: "Зоряне сузір'я",
    tag: "Атмосфера",
    desc: "Частотні зірки, з'єднані делікатною світловою сіткою та мерехтінням",
    tech: "Triangulated Star Mesh",
  },
  {
    id: "winterSakura",
    name: "Зимова Сакура",
    tag: "Сезонний",
    desc: "Кришталеві сніжинки й пелюстки сакури кружляють у такт басу над морозною хвилею",
    tech: "Snow + Petals FFT",
    seasonal: true,
  },
  {
    id: "garlandLights",
    name: "Святкова гірлянда",
    tag: "Сезонний",
    desc: "Нитка світлових крапель-вогників, де кожна лампочка спалахує в ритм своєї частоти",
    tech: "Audio-Reactive Bulbs",
    seasonal: true,
  },
  {
    id: "frostAurora",
    name: "Північне сяйво",
    tag: "Сезонний",
    desc: "Переливчасті зимові штори аврори з крижаними іскрами на високих нотах",
    tech: "Iridescent Aurora FFT",
    seasonal: true,
  },
]);

export const VISUALIZER_CURATED_PRESETS = Object.freeze([
  {
    id: "curated-silk-bg",
    title: "Шовковий фон (Fluent Glass)",
    subtitle: "Плавні напівпрозорі хвилі по всій ширині за текстом — ідеально під WinUI 3",
    placement: "backdrop",
    style: "silk",
    tag: "Рекомендовано",
  },
  {
    id: "curated-sakura-bg",
    title: "Політ пелюсток сакури",
    subtitle: "Фірмовий стиль SakuraDio — пелюстки пливуть на фоні й розлітаються в такт басу",
    placement: "backdrop",
    style: "sakura",
    tag: "Фірмовий",
  },
  {
    id: "curated-horizon-bottom",
    title: "Нижній горизонт",
    subtitle: "Чіткий силует спектру вздовж нижнього краю, не заважає читати назву треку",
    placement: "bottom-edge",
    style: "horizon",
    tag: "Чистий баланс",
  },
  {
    id: "curated-helix-bg",
    title: "Подвійна спіраль на фоні",
    subtitle: "ДНК-хвиля двох гармонійних тонів простягається через весь плеєр",
    placement: "backdrop",
    style: "helix",
    tag: "Гармоніка",
  },
  {
    id: "curated-prisms-bottom",
    title: "Скляні призми WinUI",
    subtitle: "Напівпрозорі архітектурні скляні грані вздовж нижньої кромки панелі",
    placement: "bottom-edge",
    style: "prisms",
    tag: "WinUI 3",
  },
  {
    id: "curated-constellation-bg",
    title: "Зоряне сузір'я",
    subtitle: "Світлова павутинка зоряних вузлів під склом плеєра у стилі Макото Шінкая",
    placement: "backdrop",
    style: "constellation",
    tag: "Атмосфера",
  },
  {
    id: "curated-vu-center",
    title: "Аналоговий VU-метр (Hi-Fi)",
    subtitle: "Класичні стерео-стрілки по центру плеєра — теплий вайб японського касетника",
    placement: "center",
    style: "vu",
    tag: "City Pop",
  },
  {
    id: "curated-pulse-bg",
    title: "Електро-імпульс ЕКГ",
    subtitle: "Фосфорна лінія серцебиття треку з лазерним сканером по всій ширині",
    placement: "backdrop",
    style: "pulse",
    tag: "Mecha HUD",
  },
  {
    id: "curated-crown-horizon",
    title: "Корона над плеєром",
    subtitle: "Спектр виходить вгору з верхньої грані плеєра — нуль візуального шуму всередині",
    placement: "crown",
    style: "horizon",
    tag: "Вау-ефект",
  },
  {
    id: "curated-progress-silk",
    title: "Жива лінія прогресу",
    subtitle: "Верхня смуга прогресу пульсує в ритм музики — ультра-мінімалізм 2-в-1",
    placement: "progress-edge",
    style: "silk",
    tag: "Мінімалізм",
  },
  {
    id: "curated-halo-cover",
    title: "Ореол навколо постера",
    subtitle: "Радіальні хвилі та басове світіння навколо обкладинки аніме зліва",
    placement: "cover-halo",
    style: "silk",
    tag: "Фокус на обкладинці",
  },
  {
    id: "curated-pills-center",
    title: "Симетричні пілюлі (по центру)",
    subtitle: "Оновлена заміна поточним смугам у тому ж центральному слоті",
    placement: "center",
    style: "pills",
    tag: "Апгрейд стандарту",
  },
  {
    id: "curated-winter-sakura",
    title: "Зимова Сакура (Сезонний)",
    subtitle: "Сніжинки та рожеві пелюстки кружляють у плеєрі — безкоштовно на свята",
    placement: "center",
    style: "winterSakura",
    tag: "❄️ Сезонний",
  },
  {
    id: "curated-garland-lights",
    title: "Святкова гірлянда (Сезонний)",
    subtitle: "Вогники гірлянди переливаються й гойдаються синхронно з частотами треку",
    placement: "center",
    style: "garlandLights",
    tag: "❄️ Сезонний",
  },
  {
    id: "curated-frost-aurora",
    title: "Північне сяйво (Сезонний)",
    subtitle: "М'які стрічки зимової аврори та кришталеві іскри на високих частотах",
    placement: "backdrop",
    style: "frostAurora",
    tag: "❄️ Сезонний",
  },
]);

export const PREVIEW_MOODS = Object.freeze([
  { id: "live", label: "Живий етер", bpm: 0, energy: 0, title: "", sub: "", durationSec: 0 },
  { id: "op", label: "Аніме OP", bpm: 148, energy: 1.0, title: "IDOL (Oshi no Ko OP)", sub: "YOASOBI · Oshi no Ko", durationSec: 213 },
  { id: "synth", label: "Синтвейв", bpm: 124, energy: 0.88, title: "Unravel (Neon Remix)", sub: "TK from Ling tosite sigure · Tokyo Ghoul", durationSec: 242 },
  { id: "lofi", label: "Спокійний OST", bpm: 80, energy: 0.52, title: "Sparkle (Movie Ver.)", sub: "RADWIMPS · Your Name.", durationSec: 409 },
  { id: "idle", label: "Пауза", bpm: 0, energy: 0.0, title: "Етер на паузі", sub: "Перевірка стану спокою візуалізатора", durationSec: 213 },
]);

const VALID_PLACEMENTS = new Set(VISUALIZER_PLACEMENTS.map((p) => p.id));
const VALID_STYLES = new Set(VISUALIZER_STYLES.map((s) => s.id));
const PLACEMENT_MAP = new Map(VISUALIZER_PLACEMENTS.map((p) => [p.id, p]));
const STYLE_MAP = new Map(VISUALIZER_STYLES.map((s) => [s.id, s]));

const changeListeners = new Set();

export function getPlacementMeta(id) {
  return PLACEMENT_MAP.get(id) || PLACEMENT_MAP.get(DEFAULT_VISUALIZER_CONFIG.placement);
}

export function getStyleMeta(id) {
  return STYLE_MAP.get(id) || STYLE_MAP.get(DEFAULT_VISUALIZER_CONFIG.style);
}

export function formatVisualizerComboLabel(placementId, styleId) {
  return `${getStyleMeta(styleId).name} · ${getPlacementMeta(placementId).name}`;
}

export function normalizeVisualizerConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const placement = VALID_PLACEMENTS.has(src.placement) ? src.placement : DEFAULT_VISUALIZER_CONFIG.placement;
  const style = VALID_STYLES.has(src.style) ? src.style : DEFAULT_VISUALIZER_CONFIG.style;
  const numIntensity = Number(src.intensity);
  const intensity = Number.isFinite(numIntensity)
    ? Math.round(Math.min(1.35, Math.max(0.35, numIntensity)) * 100) / 100
    : DEFAULT_VISUALIZER_CONFIG.intensity;
  return { placement, style, intensity };
}

export function getVisualizerConfig() {
  try {
    const raw = localStorage.getItem(LS_VISUALIZER_CONFIG);
    if (!raw) return { ...DEFAULT_VISUALIZER_CONFIG };
    return normalizeVisualizerConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_VISUALIZER_CONFIG };
  }
}

export function getEffectiveVisualizerConfig(access) {
  const rank = typeof access === "boolean" ? (access ? 2 : 0) : Number(access || 0);
  const cfg = getVisualizerConfig();
  if (rank < 1) {
    if (SEASONAL_VISUALIZER_STYLES.has(cfg.style)) {
      return { ...DEFAULT_VISUALIZER_CONFIG, style: cfg.style, intensity: cfg.intensity };
    }
    return { ...DEFAULT_VISUALIZER_CONFIG };
  }
  if (!canUseVisualizerStyle(cfg.style, rank)) {
    return { ...cfg, style: DEFAULT_VISUALIZER_CONFIG.style };
  }
  return cfg;
}

function emitVisualizerChange(cfg) {
  changeListeners.forEach((fn) => {
    try {
      fn(cfg);
    } catch (err) {
      console.error("Visualizer listener error:", err);
    }
  });
}

export function onVisualizerChange(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

export function applyVisualizerConfig(patch, { silent = false } = {}) {
  const prev = getVisualizerConfig();
  const next = normalizeVisualizerConfig({ ...prev, ...(patch || {}) });
  try {
    localStorage.setItem(LS_VISUALIZER_CONFIG, JSON.stringify(next));
  } catch {}
  const changed =
    prev.placement !== next.placement ||
    prev.style !== next.style ||
    prev.intensity !== next.intensity;
  if (!silent && changed) emitVisualizerChange(next);
  return next;
}

export function resetVisualizerConfig({ silent = false } = {}) {
  const prev = getVisualizerConfig();
  try {
    localStorage.removeItem(LS_VISUALIZER_CONFIG);
  } catch {}
  const next = { ...DEFAULT_VISUALIZER_CONFIG };
  const changed =
    prev.placement !== next.placement ||
    prev.style !== next.style ||
    prev.intensity !== next.intensity;
  if (!silent && changed) emitVisualizerChange(next);
  return next;
}

export function getVisualizerFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_VISUALIZER_FAVS) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((key) => {
      if (typeof key !== "string") return false;
      const [p, s] = key.split(":");
      return VALID_PLACEMENTS.has(p) && VALID_STYLES.has(s);
    });
  } catch {
    return [];
  }
}

export function toggleVisualizerFavorite(comboKey) {
  const [p, s] = String(comboKey || "").split(":");
  if (!VALID_PLACEMENTS.has(p) || !VALID_STYLES.has(s)) return getVisualizerFavorites();
  const list = getVisualizerFavorites();
  const idx = list.indexOf(comboKey);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(comboKey);
  try {
    localStorage.setItem(LS_VISUALIZER_FAVS, JSON.stringify(list));
  } catch {}
  return list;
}

export function clearVisualizerFavorites() {
  try {
    localStorage.removeItem(LS_VISUALIZER_FAVS);
  } catch {}
  return [];
}

// Cross-tab storage sync
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === LS_VISUALIZER_CONFIG) {
      emitVisualizerChange(getVisualizerConfig());
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════
// AUDIO FRAME STATE (Real AnalyserNode + Procedural Simulator)
// ═══════════════════════════════════════════════════════════════════════

export function createAudioFrameState() {
  return {
    bins: new Float32Array(BIN_COUNT),
    peaks: new Float32Array(BIN_COUNT),
    wave: new Float32Array(WAVE_COUNT),
    bass: 0,
    mid: 0,
    high: 0,
    prevBass: 0,
    beatPulse: 0,
    time: 0,
    lastBeatIdx: -1,
  };
}

function decayFrame(frame, dt) {
  const decay = Math.exp(-dt * 7.5);
  for (let i = 0; i < BIN_COUNT; i++) {
    frame.bins[i] *= decay;
    frame.peaks[i] = Math.max(0, frame.peaks[i] - dt * 0.85);
  }
  for (let i = 0; i < WAVE_COUNT; i++) frame.wave[i] *= decay;
  frame.bass *= decay;
  frame.mid *= decay;
  frame.high *= decay;
  frame.beatPulse *= decay;
}

const analyserRangeCache = new Map();

function getAnalyserBinRanges(nyquist, binCount) {
  const key = `${Math.round(nyquist)}:${binCount}`;
  let cached = analyserRangeCache.get(key);
  if (cached) return cached;

  const binHz = nyquist / binCount;
  const minFreq = 42;
  const maxFreq = Math.min(15500, nyquist * 0.92);
  const logMin = Math.log(minFreq);
  const logSpan = Math.log(maxFreq) - logMin;

  const starts = new Int16Array(BIN_COUNT);
  const ends = new Int16Array(BIN_COUNT);
  const tilts = new Float32Array(BIN_COUNT);

  for (let i = 0; i < BIN_COUNT; i++) {
    const f0 = Math.exp(logMin + (i / BIN_COUNT) * logSpan);
    const f1 = Math.exp(logMin + ((i + 1) / BIN_COUNT) * logSpan);
    const idx0 = Math.max(0, Math.min(binCount - 1, Math.floor(f0 / binHz)));
    const idx1 = Math.max(idx0, Math.min(binCount - 1, Math.ceil(f1 / binHz)));
    starts[i] = idx0;
    ends[i] = idx1;
    tilts[i] = 0.88 + (i / BIN_COUNT) * 0.34;
  }

  cached = { starts, ends, tilts };
  analyserRangeCache.set(key, cached);
  return cached;
}

/**
 * Sample real Web Audio API AnalyserNode (logarithmic frequency spacing + time-domain wave).
 */
export function updateFrameFromAnalyser(frame, analyser, freqBuf, timeBuf, dt, active) {
  frame.time += dt;
  if (!active || !analyser || !freqBuf || !timeBuf) {
    decayFrame(frame, dt);
    return;
  }

  analyser.getByteFrequencyData(freqBuf);
  analyser.getByteTimeDomainData(timeBuf);

  const nyquist = (analyser.context?.sampleRate || 48000) / 2;
  const { starts, ends, tilts } = getAnalyserBinRanges(nyquist, freqBuf.length);

  let bassSum = 0;
  let midSum = 0;
  let highSum = 0;
  const smooth = Math.exp(-dt * 18);

  for (let i = 0; i < BIN_COUNT; i++) {
    const idx0 = starts[i];
    const idx1 = ends[i];

    let peakVal = 0;
    let avgSum = 0;
    const count = idx1 - idx0 + 1;
    for (let k = idx0; k <= idx1; k++) {
      const v = freqBuf[k] / 255;
      if (v > peakVal) peakVal = v;
      avgSum += v;
    }
    const raw = Math.min(1, (peakVal * 0.6 + (avgSum / count) * 0.4) * tilts[i]);
    const prev = frame.bins[i];
    const next = raw > prev ? prev + (raw - prev) * 0.65 : prev * smooth + raw * (1 - smooth);
    frame.bins[i] = next;

    if (next >= frame.peaks[i]) {
      frame.peaks[i] = next;
    } else {
      frame.peaks[i] = Math.max(next, frame.peaks[i] - dt * 0.44);
    }

    if (i < 10) bassSum += next;
    else if (i < 28) midSum += next;
    else highSum += next;
  }

  frame.prevBass = frame.bass;
  frame.bass = bassSum / 10;
  frame.mid = midSum / 18;
  frame.high = highSum / (BIN_COUNT - 28);

  const bassDelta = Math.max(0, frame.bass - frame.prevBass);
  if (bassDelta > 0.065 && frame.bass > 0.32) {
    frame.beatPulse = Math.min(1, frame.beatPulse + bassDelta * 3.8);
  } else {
    frame.beatPulse *= Math.exp(-dt * 6);
  }

  const step = timeBuf.length / WAVE_COUNT;
  for (let i = 0; i < WAVE_COUNT; i++) {
    const sample = (timeBuf[Math.min(timeBuf.length - 1, Math.floor(i * step))] - 128) / 128;
    const env = Math.sin((i / (WAVE_COUNT - 1)) * Math.PI);
    frame.wave[i] = Math.max(-1, Math.min(1, sample * 1.45)) * env;
  }
}

/**
 * Procedural musical FFT + waveform generator for Visualizer Studio preview moods.
 */
export function updateFrameFromSimulator(frame, moodId, dt) {
  const moodObj = PREVIEW_MOODS.find((m) => m.id === moodId) || PREVIEW_MOODS[1];
  frame.time += dt;

  if (moodObj.energy <= 0.001) {
    decayFrame(frame, dt);
    return;
  }

  const t = frame.time;
  const bps = moodObj.bpm / 60;
  const beatPhase = (t * bps) % 1;
  const beatIdx = Math.floor(t * bps);
  const halfBeatPhase = (t * bps * 2) % 1;

  const kick = Math.pow(Math.max(0, 1 - beatPhase * 3.8), 2.2) * (beatIdx % 4 === 0 ? 1.15 : 0.92);
  const snare = beatIdx % 2 === 1 ? Math.pow(Math.max(0, 1 - beatPhase * 5.2), 2.0) * 0.85 : 0;
  const hihat = Math.pow(Math.max(0, 1 - halfBeatPhase * 8.5), 2.5) * (moodObj.id === "lofi" ? 0.35 : 0.65);

  const melodyCenter = 0.28 + 0.24 * Math.sin(t * 1.15) + 0.12 * Math.sin(t * 2.7);
  const vocalCenter = 0.48 + 0.16 * Math.cos(t * 0.85);
  const e = moodObj.energy;

  if (beatIdx !== frame.lastBeatIdx) {
    frame.lastBeatIdx = beatIdx;
    frame.beatPulse = Math.min(1, 0.72 * e + kick * 0.35);
  } else {
    frame.beatPulse *= Math.exp(-dt * 5.5);
  }

  let bassSum = 0;
  let midSum = 0;
  let highSum = 0;
  const smooth = Math.exp(-dt * 14);

  for (let i = 0; i < BIN_COUNT; i++) {
    const u = i / (BIN_COUNT - 1);
    const b1 = Math.exp(-Math.pow((u - 0.08) / 0.11, 2)) * (0.28 + kick * 0.82);
    const b2 = Math.exp(-Math.pow((u - 0.20) / 0.12, 2)) * (0.20 + 0.32 * (0.5 + 0.5 * Math.sin(t * 3.1 + i * 0.4)));
    const m1 = Math.exp(-Math.pow((u - melodyCenter) / 0.13, 2)) * (0.26 + 0.42 * Math.abs(Math.sin(t * 4.2 + u * 6)));
    const m2 = Math.exp(-Math.pow((u - vocalCenter) / 0.16, 2)) * (0.16 + snare * 0.62);
    const h1 = Math.exp(-Math.pow((u - 0.78) / 0.18, 2)) * (0.10 + hihat * 0.55 + 0.14 * Math.sin(t * 13.7 + i * 1.9));
    const jitter = 0.045 * Math.sin(t * 17 + i * 3.1) + 0.035 * Math.cos(t * 11.3 - i * 2.3);

    const target = Math.max(0.02, Math.min(1, (b1 + b2 + m1 + m2 + h1 + jitter) * e));
    const prev = frame.bins[i];
    const next = target > prev ? prev + (target - prev) * 0.52 : prev * smooth + target * (1 - smooth);
    frame.bins[i] = next;

    if (next >= frame.peaks[i]) {
      frame.peaks[i] = next;
    } else {
      frame.peaks[i] = Math.max(next, frame.peaks[i] - dt * 0.42);
    }

    if (i < 10) bassSum += next;
    else if (i < 28) midSum += next;
    else highSum += next;
  }

  frame.bass = bassSum / 10;
  frame.mid = midSum / 18;
  frame.high = highSum / (BIN_COUNT - 28);

  const f1 = 2.0 + frame.bass * 1.2;
  const f2 = 5.5 + frame.mid * 2.4;
  const f3 = 13.0 + frame.high * 4.0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    const x = i / (WAVE_COUNT - 1);
    const env = Math.sin(x * Math.PI);
    const s =
      Math.sin(x * Math.PI * 2 * f1 - t * 6.5) * (0.45 * frame.bass + 0.15) +
      Math.sin(x * Math.PI * 2 * f2 + t * 9.2) * (0.36 * frame.mid) +
      Math.sin(x * Math.PI * 2 * f3 - t * 15.0) * (0.22 * frame.high);
    frame.wave[i] = s * env * e;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// COLOR PALETTE & CANVAS 2D RENDERER
// ═══════════════════════════════════════════════════════════════════════

function hslaFromHue(hueDeg, sat, light, alpha = 1) {
  const h = ((Number(hueDeg) % 360) + 360) % 360;
  return `hsla(${h}, ${sat}%, ${light}%, ${alpha})`;
}

export function buildVisualizerPalette(hueDeg, isLight) {
  const h = Number.isFinite(Number(hueDeg)) ? Number(hueDeg) : 355;
  return {
    isLight: Boolean(isLight),
    primary: (a = 1) => hslaFromHue(h, isLight ? 78 : 88, isLight ? 48 : 72, a),
    bright: (a = 1) => hslaFromHue(h - 14, isLight ? 85 : 95, isLight ? 56 : 82, a),
    companion: (a = 1) => hslaFromHue(h + 44, isLight ? 72 : 84, isLight ? 52 : 70, a),
    idleLine: isLight ? "rgba(0,0,0,0.14)" : "rgba(255,255,255,0.14)",
  };
}

const particlePools = new WeakMap();
const sakuraPools = new WeakMap();
const winterPools = new WeakMap();
const vuStates = new WeakMap();
const pulseStates = new WeakMap();

function getParticles(keyObj) {
  if (!keyObj) return [];
  let arr = particlePools.get(keyObj);
  if (!arr) {
    arr = Array.from({ length: 28 }, (_, i) => ({
      x: (i + 0.5) / 28,
      y: Math.random(),
      vy: 0.18 + Math.random() * 0.35,
      r: 1.1 + Math.random() * 1.9,
      phase: Math.random() * Math.PI * 2,
    }));
    particlePools.set(keyObj, arr);
  }
  return arr;
}

function getSakuraPetals(keyObj) {
  if (!keyObj) return [];
  let arr = sakuraPools.get(keyObj);
  if (!arr) {
    arr = Array.from({ length: 22 }, (_, i) => ({
      x: (i + Math.random()) / 22,
      y: Math.random(),
      vx: 0.055 + Math.random() * 0.09,
      vy: -0.025 + Math.random() * 0.05,
      size: 3.4 + Math.random() * 3.8,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 2.4,
      phase: Math.random() * Math.PI * 2,
      tone: i % 3,
    }));
    sakuraPools.set(keyObj, arr);
  }
  return arr;
}

function getVuState(keyObj) {
  if (!keyObj) return { left: 0, right: 0, peakL: 0, peakR: 0 };
  let st = vuStates.get(keyObj);
  if (!st) {
    st = { left: 0, right: 0, peakL: 0, peakR: 0 };
    vuStates.set(keyObj, st);
  }
  return st;
}

const PULSE_POINTS = 96;
const HELIX_PTS = 48;
const HELIX_YA = new Float32Array(HELIX_PTS + 1);
const HELIX_YB = new Float32Array(HELIX_PTS + 1);

function getPulseState(keyObj) {
  if (!keyObj) return { buf: new Float32Array(PULSE_POINTS), head: 0, accum: 0 };
  let st = pulseStates.get(keyObj);
  if (!st) {
    st = { buf: new Float32Array(PULSE_POINTS), head: 0, accum: 0 };
    pulseStates.set(keyObj, st);
  }
  return st;
}

function getWinterParticles(keyObj) {
  if (!keyObj) return [];
  let arr = winterPools.get(keyObj);
  if (!arr) {
    arr = Array.from({ length: 26 }, (_, i) => ({
      x: (i + Math.random()) / 26,
      y: Math.random(),
      vx: 0.03 + Math.random() * 0.055,
      vy: 0.07 + Math.random() * 0.12,
      size: 2.2 + Math.random() * 2.8,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 1.9,
      phase: Math.random() * Math.PI * 2,
      isPetal: i % 5 < 2,
    }));
    winterPools.set(keyObj, arr);
  }
  return arr;
}

const SQRT3_HALF = 0.8660254037844386;

function drawSnowflakeCrystal(ctx, x, y, r, angle) {
  const c0 = Math.cos(angle) * r;
  const s0 = Math.sin(angle) * r;
  const c1 = 0.5 * c0 - SQRT3_HALF * s0;
  const s1 = SQRT3_HALF * c0 + 0.5 * s0;
  const c2 = -0.5 * c0 - SQRT3_HALF * s0;
  const s2 = SQRT3_HALF * c0 - 0.5 * s0;
  ctx.beginPath();
  ctx.moveTo(x - c0, y - s0);
  ctx.lineTo(x + c0, y + s0);
  ctx.moveTo(x - c1, y - s1);
  ctx.lineTo(x + c1, y + s1);
  ctx.moveTo(x - c2, y - s2);
  ctx.lineTo(x + c2, y + s2);
  ctx.stroke();
}

function drawFourPointSparkle(ctx, x, y, r) {
  const inner = r * 0.28;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + inner, y - inner, x + r, y);
  ctx.quadraticCurveTo(x + inner, y + inner, x, y + r);
  ctx.quadraticCurveTo(x - inner, y + inner, x - r, y);
  ctx.quadraticCurveTo(x - inner, y - inner, x, y - r);
  ctx.closePath();
  ctx.fill();
}

const GARLAND_BULB_RGB_DARK = [
  "rgb(255,224,138)", // warm champagne gold
  "rgb(255,146,199)", // winter sakura
  "rgb(147,221,255)", // frost crystal
  "rgb(255,196,128)", // soft amber
];
const GARLAND_BULB_RGB_LIGHT = [
  "rgb(208,132,0)",   // rich gold
  "rgb(214,58,128)",  // deep sakura
  "rgb(14,132,199)",  // crisp frost blue
  "rgb(217,108,22)",  // warm amber
];
const GARLAND_BX = new Float32Array(24);
const GARLAND_BY = new Float32Array(24);
const GARLAND_VAL = new Float32Array(24);

function drawPetalShape(ctx, x, y, size, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.72);
  ctx.bezierCurveTo(size * 0.82, -size * 0.65, size * 0.92, size * 0.35, 0, size * 0.85);
  ctx.bezierCurveTo(-size * 0.92, size * 0.35, -size * 0.82, -size * 0.65, 0, -size * 0.72);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function stepPulseState(st, frame, dt) {
  const rate = 44; // points per second across the bar
  st.accum += dt * rate;
  const steps = Math.min(6, Math.floor(st.accum));
  if (steps <= 0) return st;
  st.accum -= steps;
  for (let s = 0; s < steps; s++) {
    st.head = (st.head + 1) % PULSE_POINTS;
    const waveSample = frame.wave[(st.head * 3) % WAVE_COUNT] || 0;
    const spike = frame.beatPulse > 0.28
      ? (st.head % 2 === 0 ? 1 : -0.78) * Math.min(1, frame.beatPulse * 1.15)
      : waveSample * (0.55 + frame.mid * 0.75);
    st.buf[st.head] = Math.max(-1, Math.min(1, spike));
  }
  return st;
}

function stepVuState(st, frame, dt) {
  const targetL = Math.min(1, frame.bass * 0.78 + frame.mid * 0.34);
  const targetR = Math.min(1, frame.mid * 0.64 + frame.high * 0.56);
  const attack = 1 - Math.exp(-dt * 22);
  const release = 1 - Math.exp(-dt * 6.5);
  st.left += (targetL - st.left) * (targetL > st.left ? attack : release);
  st.right += (targetR - st.right) * (targetR > st.right ? attack : release);
  st.peakL = st.left >= st.peakL ? st.left : Math.max(st.left, st.peakL - dt * 0.45);
  st.peakR = st.right >= st.peakR ? st.right : Math.max(st.right, st.peakR - dt * 0.45);
  return st;
}

function drawSingleVuDial(ctx, x, y, dw, dh, level, peak, label, pal, alpha) {
  const r = Math.min(dw * 0.46, dh * 0.88);
  const cx = x + dw * 0.5;
  const cy = y + dh - 3;
  const startA = -Math.PI * 0.84;
  const endA = -Math.PI * 0.16;
  const redStartA = startA + (endA - startA) * 0.72;

  // Soft warm dial plate
  roundRectPath(ctx, x, y, dw, dh, 6);
  ctx.fillStyle = pal.isLight ? `rgba(0,0,0,${(0.035 * alpha).toFixed(3)})` : `rgba(255,210,175,${(0.055 * alpha).toFixed(3)})`;
  ctx.fill();
  ctx.strokeStyle = pal.primary(alpha * 0.26);
  ctx.lineWidth = 1;
  ctx.stroke();

  // Normal scale arc & ticks
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.78, startA, redStartA);
  ctx.strokeStyle = pal.isLight ? `rgba(0,0,0,${(0.24 * alpha).toFixed(3)})` : `rgba(255,255,255,${(0.28 * alpha).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Red overload zone (+0..+3 dB)
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.78, redStartA, endA);
  ctx.strokeStyle = `rgba(255, 86, 118, ${Math.min(1, alpha * 0.95).toFixed(3)})`;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Tick marks
  const ticks = 9;
  for (let i = 0; i <= ticks; i++) {
    const u = i / ticks;
    const a = startA + (endA - startA) * u;
    const inner = r * (i % 3 === 0 ? 0.64 : 0.70);
    const outer = r * 0.82;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
    ctx.strokeStyle = u > 0.72 ? `rgba(255, 96, 128, ${(alpha * 0.85).toFixed(3)})` : pal.primary(alpha * 0.45);
    ctx.lineWidth = i % 3 === 0 ? 1.4 : 0.9;
    ctx.stroke();
  }

  // Peak ghost tick
  if (peak > 0.04) {
    const pa = startA + (endA - startA) * Math.min(1, peak);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(pa) * (r * 0.62), cy + Math.sin(pa) * (r * 0.62));
    ctx.lineTo(cx + Math.cos(pa) * (r * 0.86), cy + Math.sin(pa) * (r * 0.86));
    ctx.strokeStyle = pal.bright(alpha * 0.65);
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Analog needle
  const na = startA + (endA - startA) * Math.min(1, level);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(na) * (r * 0.84), cy + Math.sin(na) * (r * 0.84));
  ctx.strokeStyle = level > 0.76 ? `rgba(255, 118, 148, ${Math.min(1, alpha * 1.15).toFixed(3)})` : pal.bright(Math.min(1, alpha * 1.1));
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  ctx.stroke();

  // Pivot cap
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fillStyle = pal.primary(Math.min(1, alpha * 1.1));
  ctx.fill();

  if (dw >= 74 && dh >= 28) {
    ctx.fillStyle = pal.isLight ? `rgba(0,0,0,${(0.45 * alpha).toFixed(3)})` : `rgba(255,255,255,${(0.48 * alpha).toFixed(3)})`;
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(label, x + 7, y + 12);
  }
}

function sampleArray(arr, u) {
  const idx = Math.min(arr.length - 1, Math.max(0, u * (arr.length - 1)));
  const i0 = Math.floor(idx);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  const frac = idx - i0;
  return arr[i0] * (1 - frac) + arr[i1] * frac;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawCoverHalo(ctx, w, h, style, pal, alpha, isIdle, frame, cx, baseR, dt, canvas) {
  const cy = h * 0.5;
  if (isIdle && frame.bass < 0.015) {
    ctx.beginPath();
    ctx.arc(cx, cy, baseR + 3, 0, Math.PI * 2);
    ctx.strokeStyle = pal.primary(0.2);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    return;
  }

  const glowR = 46 + frame.bass * 36;
  const g = ctx.createRadialGradient(cx, cy, baseR * 0.6, cx, cy, glowR);
  g.addColorStop(0, pal.primary(alpha * (0.48 + frame.bass * 0.35)));
  g.addColorStop(0.55, pal.companion(alpha * 0.22));
  g.addColorStop(1, pal.primary(0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  if (style === "aura") {
    for (let k = 0; k < 2; k++) {
      const rr = baseR + 5 + k * 9 + (k === 0 ? frame.bass : frame.mid) * 14;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.strokeStyle = (k === 0 ? pal.bright : pal.companion)(alpha * (0.55 - k * 0.2));
      ctx.lineWidth = 2.2 - k * 0.6;
      ctx.stroke();
    }
    return;
  }

  if (style === "sakura") {
    const petals = getSakuraPetals(canvas);
    const wind = 0.65 + frame.bass * 1.85 + frame.beatPulse * 1.4;
    for (let i = 0; i < Math.min(14, petals.length); i++) {
      const p = petals[i];
      p.x = (p.x + (0.14 + p.vx * 0.8) * dt * wind) % 1;
      p.phase += (0.55 + p.vx * 2.2) * dt;
      p.angle += p.spin * dt * (0.9 + wind * 0.45);
      const dist = baseR + 4 + p.x * 26;
      const px = cx + Math.cos(p.phase) * dist;
      const py = cy + Math.sin(p.phase) * dist;
      const fade = Math.sin(p.x * Math.PI);
      ctx.fillStyle = p.tone === 0 ? pal.bright(alpha * fade) : p.tone === 1 ? pal.primary(alpha * fade) : pal.companion(alpha * fade * 0.85);
      drawPetalShape(ctx, px, py, p.size * 0.72, p.angle);
    }
    return;
  }

  if (style === "helix") {
    const pts = 36;
    for (let strand = 0; strand < 2; strand++) {
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const a = u * Math.PI * 2 + frame.time * 0.9;
        const amp = sampleArray(frame.bins, Math.abs(u * 2 - 1) * 0.8) * 10;
        const osc = Math.sin(u * Math.PI * 8 + frame.time * 3.5 + strand * Math.PI) * (3.5 + amp * 0.65);
        const rr = baseR + 9 + osc;
        const x = cx + Math.cos(a) * rr;
        const y = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = (strand === 0 ? pal.bright : pal.companion)(alpha * 0.95);
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    return;
  }

  if (style === "vu") {
    const st = stepVuState(getVuState(canvas), frame, dt);
    const startA = -Math.PI * 0.62;
    const endA = Math.PI * 0.62;
    const redA = startA + (endA - startA) * 0.72;
    const r = baseR + 10;
    ctx.beginPath();
    ctx.arc(cx, cy, r, startA, redA);
    ctx.strokeStyle = pal.primary(alpha * 0.55);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r, redA, endA);
    ctx.strokeStyle = `rgba(255, 86, 118, ${Math.min(1, alpha * 0.95).toFixed(3)})`;
    ctx.lineWidth = 2.6;
    ctx.stroke();
    const na = startA + (endA - startA) * Math.min(1, (st.left + st.right) * 0.58);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(na) * (baseR + 2), cy + Math.sin(na) * (baseR + 2));
    ctx.lineTo(cx + Math.cos(na) * (r + 7), cy + Math.sin(na) * (r + 7));
    ctx.strokeStyle = pal.bright(Math.min(1, alpha * 1.2));
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.stroke();
    return;
  }

  if (style === "pulse") {
    const st = stepPulseState(getPulseState(canvas), frame, dt);
    const r = baseR + 8;
    for (let i = 0; i < PULSE_POINTS; i++) {
      const age = (st.head - i + PULSE_POINTS) % PULSE_POINTS;
      const fade = Math.pow(1 - age / PULSE_POINTS, 1.8);
      if (fade < 0.04) continue;
      const a0 = (i / PULSE_POINTS) * Math.PI * 2 - Math.PI / 2;
      const a1 = ((i + 1) / PULSE_POINTS) * Math.PI * 2 - Math.PI / 2;
      const r0 = r + st.buf[i] * 9;
      const r1 = r + st.buf[(i + 1) % PULSE_POINTS] * 9;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0);
      ctx.lineTo(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1);
      ctx.strokeStyle = pal.bright(alpha * fade);
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    const ha = (st.head / PULSE_POINTS) * Math.PI * 2 - Math.PI / 2;
    const hr = r + st.buf[st.head] * 9;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ha) * hr, cy + Math.sin(ha) * hr, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    return;
  }

  if (style === "prisms") {
    const sectors = 10;
    const slice = (Math.PI * 2) / sectors;
    for (let i = 0; i < sectors; i++) {
      const val = sampleArray(frame.bins, (i % 5) / 5);
      const a0 = i * slice + frame.time * 0.25;
      const a1 = a0 + slice * 0.78;
      const outer = baseR + 6 + val * 16;
      ctx.beginPath();
      ctx.arc(cx, cy, outer, a0, a1);
      ctx.arc(cx, cy, baseR + 2, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = (i % 2 === 0 ? pal.primary : pal.companion)(alpha * 0.36);
      ctx.fill();
      ctx.strokeStyle = pal.bright(alpha * 0.65);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    return;
  }

  if (style === "constellation") {
    const n = 12;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + frame.time * 0.35;
      const val = sampleArray(frame.bins, (i % 6) / 6);
      const rr = baseR + 5 + val * 15;
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, val]);
    }
    ctx.strokeStyle = pal.bright(alpha * 0.42);
    ctx.lineWidth = 1;
    for (let i = 0; i < n; i++) {
      const next = pts[(i + 1) % n];
      const skip = pts[(i + 2) % n];
      ctx.beginPath();
      ctx.moveTo(pts[i][0], pts[i][1]);
      ctx.lineTo(next[0], next[1]);
      if (pts[i][2] > 0.42) {
        ctx.moveTo(pts[i][0], pts[i][1]);
        ctx.lineTo(skip[0], skip[1]);
      }
      ctx.stroke();
    }
    for (const [px, py, val] of pts) {
      ctx.beginPath();
      ctx.arc(px, py, 1.4 + val * 1.8, 0, Math.PI * 2);
      ctx.fillStyle = val > 0.55 ? "#ffffff" : pal.bright(alpha);
      ctx.fill();
    }
    return;
  }

  if (style === "winterSakura") {
    const items = getWinterParticles(canvas);
    const wind = 0.65 + frame.bass * 1.65 + frame.beatPulse * 1.25;
    const petalCol = pal.bright(1);
    const snowCol = pal.isLight ? "rgb(14,132,199)" : "rgb(224,245,255)";
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = snowCol;
    ctx.fillStyle = petalCol;
    for (let i = 0; i < Math.min(16, items.length); i++) {
      const p = items[i];
      p.x = (p.x + (0.12 + p.vx * 0.7) * dt * wind) % 1;
      p.phase += (0.55 + p.vx * 2.1) * dt;
      p.angle += p.spin * dt * (0.85 + wind * 0.4);
      const dist = baseR + 4 + p.x * 26;
      const px = cx + Math.cos(p.phase) * dist;
      const py = cy + Math.sin(p.phase) * dist;
      const fade = Math.sin(p.x * Math.PI);
      if (p.isPetal) {
        ctx.globalAlpha = Math.min(1, alpha * fade);
        drawPetalShape(ctx, px, py, p.size * 0.75, p.angle);
      } else {
        ctx.globalAlpha = Math.min(1, alpha * fade * (pal.isLight ? 0.9 : 0.95));
        drawSnowflakeCrystal(ctx, px, py, p.size * 0.85, p.angle);
      }
    }
    ctx.globalAlpha = 1;
    return;
  }

  if (style === "garlandLights") {
    const bulbs = 12;
    const r = baseR + 9;
    const rgbCols = pal.isLight ? GARLAND_BULB_RGB_LIGHT : GARLAND_BULB_RGB_DARK;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = pal.isLight ? "rgb(100,116,139)" : "rgb(226,232,240)";
    ctx.globalAlpha = alpha * (pal.isLight ? 0.35 : 0.3);
    ctx.lineWidth = 1;
    ctx.stroke();
    for (let i = 0; i < bulbs; i++) {
      const a = (i / bulbs) * Math.PI * 2 + frame.time * 0.25;
      const val = sampleArray(frame.bins, (i % 6) / 6);
      const bx = cx + Math.cos(a) * (r + val * 5);
      const by = cy + Math.sin(a) * (r + val * 5);
      const col = rgbCols[i % rgbCols.length];
      const haloR = 5.5 + val * 7 + frame.beatPulse * 2.5;
      ctx.fillStyle = col;
      // Outer + inner concentric glow (zero createRadialGradient allocations per frame)
      ctx.globalAlpha = Math.min(1, alpha * (0.14 + val * 0.16));
      ctx.beginPath();
      ctx.arc(bx, by, haloR, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = Math.min(1, alpha * (0.34 + val * 0.28));
      ctx.beginPath();
      ctx.arc(bx, by, haloR * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = Math.min(1, alpha * 1.15);
      ctx.beginPath();
      ctx.arc(bx, by, 1.8 + val * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    return;
  }

  if (style === "frostAurora") {
    const ribbons = 3;
    const pts = 32;
    for (let k = 0; k < ribbons; k++) {
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const a = u * Math.PI * 2 + frame.time * (0.35 + k * 0.14);
        const val = sampleArray(frame.bins, Math.abs(u * 2 - 1) * 0.85);
        const rr = baseR + 5 + k * 4.5 + val * (10 + k * 3) + Math.sin(u * Math.PI * 6 + frame.time * 2 + k) * 2.5;
        const x = cx + Math.cos(a) * rr;
        const y = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle =
        k === 0
          ? pal.bright(alpha * 0.78)
          : k === 1
          ? (pal.isLight ? `rgba(14,132,199,${(alpha * 0.6).toFixed(3)})` : `rgba(125,211,252,${(alpha * 0.65).toFixed(3)})`)
          : (pal.isLight ? `rgba(208,132,0,${(alpha * 0.5).toFixed(3)})` : `rgba(253,230,138,${(alpha * 0.52).toFixed(3)})`);
      ctx.lineWidth = 2 - k * 0.35;
      ctx.stroke();
    }
    return;
  }

  const spokes = style === "led" ? 20 : style === "dots" ? 24 : 32;
  if (style === "silk" || style === "horizon" || style === "oscilloscope") {
    ctx.beginPath();
    for (let i = 0; i <= spokes; i++) {
      const a = (i / spokes) * Math.PI * 2 + frame.time * (style === "oscilloscope" ? 1.4 : 0.6);
      const u = Math.abs(((i % spokes) / spokes) * 2 - 1);
      const amp =
        style === "oscilloscope"
          ? Math.abs(frame.wave[Math.floor(u * (WAVE_COUNT - 1))]) * 16
          : sampleArray(frame.bins, u * 0.8) * 15;
      const rr = baseR + 3 + amp;
      const x = cx + Math.cos(a) * rr;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = pal.bright(Math.min(1, alpha * 1.1));
    ctx.lineWidth = 2;
    ctx.stroke();
    if (style === "horizon" || style === "silk") {
      ctx.fillStyle = pal.primary(alpha * 0.22);
      ctx.fill();
    }
    return;
  }

  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2 - Math.PI / 2;
    const val = sampleArray(frame.bins, (i % (spokes / 2)) / (spokes / 2));
    const len = 3 + val * 18;
    const x1 = cx + Math.cos(a) * (baseR + 2);
    const y1 = cy + Math.sin(a) * (baseR + 2);
    const x2 = cx + Math.cos(a) * (baseR + 2 + len);
    const y2 = cy + Math.sin(a) * (baseR + 2 + len);

    if (style === "dots") {
      ctx.beginPath();
      ctx.arc(x2, y2, 1.4 + val * 1.8, 0, Math.PI * 2);
      ctx.fillStyle = pal.bright(alpha);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = val > 0.55 ? pal.bright(alpha) : pal.primary(alpha * 0.9);
      ctx.lineWidth = style === "led" ? 3 : 2.2;
      ctx.lineCap = style === "led" ? "butt" : "round";
      ctx.stroke();
    }
  }
}

function drawProgressEdge(ctx, w, h, style, pal, alpha, isIdle, frame, progress01, dt, canvas) {
  const clampedProg = Math.max(0, Math.min(1, Number(progress01) || 0));
  const splitX = Math.max(clampedProg > 0 ? 12 : 0, w * clampedProg);

  ctx.fillStyle = pal.idleLine;
  ctx.fillRect(splitX, 0, Math.max(0, w - splitX), 2.5);

  if (splitX <= 0) return;

  const baseG = ctx.createLinearGradient(0, 0, splitX, 0);
  baseG.addColorStop(0, pal.companion(0.85));
  baseG.addColorStop(1, pal.bright(1));
  ctx.fillStyle = baseG;
  ctx.fillRect(0, 0, splitX, 3);

  if (isIdle && frame.bass < 0.015) return;

  const tipR = 14 + frame.bass * 16;
  const tipG = ctx.createRadialGradient(splitX, 2, 0, splitX, 2, tipR);
  tipG.addColorStop(0, pal.bright(0.95));
  tipG.addColorStop(1, pal.primary(0));
  ctx.fillStyle = tipG;
  ctx.fillRect(splitX - tipR, 0, tipR * 2, h);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, splitX + 4, h);
  ctx.clip();

  if (style === "bars" || style === "pills" || style === "led") {
    const count = Math.max(12, Math.floor(splitX / 7));
    const step = splitX / count;
    const bw = Math.max(2, step * 0.56);
    for (let i = 0; i < count; i++) {
      const val = sampleArray(frame.bins, i / Math.max(1, count - 1));
      const bh = 2 + val * (h - 3);
      ctx.fillStyle = val > 0.55 ? pal.bright(alpha * 0.85) : pal.primary(alpha * 0.65);
      roundRectPath(ctx, i * step, 1.5, bw, bh, style === "led" ? 1 : bw / 2);
      ctx.fill();
    }
  } else if (style === "vu") {
    // Classic retro segmented dB meter along the top progress bar
    const segs = Math.max(14, Math.floor(splitX / 9));
    const sw = splitX / segs;
    const lit = Math.round(segs * Math.min(1, 0.32 + frame.bass * 0.55 + frame.mid * 0.35));
    for (let i = 0; i < segs; i++) {
      const u = i / Math.max(1, segs - 1);
      const isLit = i < lit;
      ctx.fillStyle = !isLit
        ? pal.primary(alpha * 0.16)
        : u > 0.78
        ? `rgba(255, 86, 118, ${(alpha * 0.95).toFixed(3)})`
        : u > 0.55
        ? pal.bright(alpha * 0.9)
        : pal.primary(alpha * 0.82);
      roundRectPath(ctx, i * sw + 1, 2.5, Math.max(2, sw - 2.5), 6.5, 1.4);
      ctx.fill();
    }
  } else if (style === "sakura") {
    const petals = getSakuraPetals(canvas);
    const wind = 0.7 + frame.bass * 2.2;
    for (let i = 0; i < Math.min(14, petals.length); i++) {
      const p = petals[i];
      p.x = (p.x + p.vx * dt * wind) % 1;
      p.angle += p.spin * dt * 1.4;
      const px = p.x * splitX;
      const py = 4 + ((Math.sin(frame.time * 2 + p.phase) * 0.5 + 0.5) * (h - 7));
      ctx.fillStyle = p.tone === 0 ? pal.bright(alpha * 0.9) : pal.primary(alpha * 0.82);
      drawPetalShape(ctx, px, py, p.size * 0.62, p.angle);
    }
  } else if (style === "helix") {
    const pts = 36;
    for (let s = 0; s < 2; s++) {
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const amp = sampleArray(frame.bins, u * 0.8) * (h * 0.34);
        const y = h * 0.42 + Math.sin(u * Math.PI * 6 + frame.time * 4 + s * Math.PI) * (2 + amp);
        if (i === 0) ctx.moveTo(u * splitX, y);
        else ctx.lineTo(u * splitX, y);
      }
      ctx.strokeStyle = (s === 0 ? pal.bright : pal.companion)(alpha * 0.95);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  } else if (style === "pulse") {
    const st = stepPulseState(getPulseState(canvas), frame, dt);
    ctx.beginPath();
    for (let i = 0; i < PULSE_POINTS; i++) {
      const x = (i / (PULSE_POINTS - 1)) * splitX;
      const y = h * 0.48 + st.buf[i] * (h * 0.40);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = pal.bright(Math.min(1, alpha * 1.1));
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else if (style === "prisms") {
    const panes = Math.max(6, Math.floor(splitX / 24));
    const pw = splitX / panes;
    for (let i = 0; i < panes; i++) {
      const val = sampleArray(frame.bins, i / Math.max(1, panes - 1));
      const ph = 4 + val * (h - 5);
      ctx.fillStyle = (i % 2 === 0 ? pal.primary : pal.companion)(alpha * 0.45);
      roundRectPath(ctx, i * pw + 1.5, 2, Math.max(4, pw - 3), ph, 2);
      ctx.fill();
      ctx.strokeStyle = pal.bright(alpha * 0.65);
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  } else if (style === "constellation") {
    const n = Math.max(7, Math.floor(splitX / 28));
    const pts = [];
    for (let i = 0; i < n; i++) {
      const u = i / Math.max(1, n - 1);
      const val = sampleArray(frame.bins, u);
      pts.push([u * splitX, 3.5 + val * (h - 7), val]);
    }
    ctx.beginPath();
    for (let i = 0; i < pts.length - 1; i++) {
      ctx.moveTo(pts[i][0], pts[i][1]);
      ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
    }
    ctx.strokeStyle = pal.bright(alpha * 0.55);
    ctx.lineWidth = 1;
    ctx.stroke();
    for (const [px, py, val] of pts) {
      ctx.beginPath();
      ctx.arc(px, py, 1.3 + val * 1.5, 0, Math.PI * 2);
      ctx.fillStyle = pal.bright(alpha * 0.95);
      ctx.fill();
    }
  } else if (style === "dots") {
    const count = Math.max(10, Math.floor(splitX / 10));
    for (let i = 0; i < count; i++) {
      const u = i / Math.max(1, count - 1);
      const val = sampleArray(frame.bins, u);
      ctx.beginPath();
      ctx.arc(u * splitX, 3 + val * (h - 6), 1.3 + val * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = pal.bright(alpha * 0.9);
      ctx.fill();
    }
  } else if (style === "winterSakura") {
    const items = getWinterParticles(canvas);
    const wind = 0.7 + frame.bass * 1.5;
    ctx.fillStyle = pal.bright(1);
    ctx.strokeStyle = pal.isLight ? "rgb(14,132,199)" : "rgb(224,245,255)";
    ctx.lineWidth = 1;
    for (let i = 0; i < Math.min(18, items.length); i++) {
      const p = items[i];
      p.x = (p.x + p.vx * dt * wind) % 1;
      p.phase += 1.8 * dt;
      p.angle += p.spin * dt;
      const px = p.x * splitX;
      const py = 3 + ((p.y + Math.sin(p.phase) * 0.14 + 1) % 1) * Math.max(1, h - 6);
      if (p.isPetal) {
        ctx.globalAlpha = Math.min(1, alpha * 0.9);
        drawPetalShape(ctx, px, py, p.size * 0.72, p.angle);
      } else {
        ctx.globalAlpha = Math.min(1, alpha * (pal.isLight ? 0.85 : 0.9));
        drawSnowflakeCrystal(ctx, px, py, p.size * 0.8, p.angle);
      }
    }
    ctx.globalAlpha = 1;
  } else if (style === "garlandLights") {
    const rgbCols = pal.isLight ? GARLAND_BULB_RGB_LIGHT : GARLAND_BULB_RGB_DARK;
    const count = Math.max(8, Math.floor(splitX / 24));
    ctx.beginPath();
    for (let i = 0; i <= count * 2; i++) {
      const u = i / (count * 2);
      const x = u * splitX;
      const y = 3.5 + Math.abs(Math.sin(u * Math.PI * Math.max(2, Math.round(count / 4)))) * 4.5;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = pal.isLight ? "rgb(100,116,139)" : "rgb(226,232,240)";
    ctx.globalAlpha = alpha * (pal.isLight ? 0.42 : 0.35);
    ctx.lineWidth = 1;
    ctx.stroke();
    for (let i = 0; i < count; i++) {
      const u = (i + 0.5) / count;
      const val = sampleArray(frame.bins, u * 0.9);
      const x = u * splitX;
      const y = Math.min(Math.max(2, h - 2), 4 + val * Math.max(2, h - 8));
      ctx.fillStyle = rgbCols[i % rgbCols.length];
      ctx.globalAlpha = Math.min(1, alpha * (0.25 + val * 0.35));
      ctx.beginPath();
      ctx.arc(x, y, 3.8 + val * 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = Math.min(1, alpha * 1.1);
      ctx.beginPath();
      ctx.arc(x, y, 1.5 + val * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (style === "frostAurora") {
    const aurG = ctx.createLinearGradient(0, 0, splitX, 0);
    aurG.addColorStop(0, pal.primary(alpha * 0.72));
    aurG.addColorStop(0.5, pal.isLight ? `rgba(14,132,199,${(alpha * 0.65).toFixed(3)})` : `rgba(125,211,252,${(alpha * 0.72).toFixed(3)})`);
    aurG.addColorStop(1, pal.isLight ? `rgba(208,132,0,${(alpha * 0.72).toFixed(3)})` : `rgba(253,230,138,${(alpha * 0.78).toFixed(3)})`);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    const pts = 32;
    for (let i = 0; i <= pts; i++) {
      const u = i / pts;
      const val = sampleArray(frame.bins, u * 0.88);
      const y = 3 + val * (h - 5) + Math.sin(u * Math.PI * 5 + frame.time * 2.4) * 2;
      ctx.lineTo(u * splitX, Math.max(2, Math.min(h - 1, y)));
    }
    ctx.lineTo(splitX, 0);
    ctx.closePath();
    ctx.fillStyle = aurG;
    ctx.fill();
    ctx.fillStyle = pal.isLight ? `rgba(208,132,0,${alpha.toFixed(3)})` : `rgba(255,255,255,${Math.min(1, alpha * 1.1).toFixed(3)})`;
    drawFourPointSparkle(ctx, Math.max(3, splitX - 2), 4 + frame.high * 4, 2.8 + frame.beatPulse * 1.8);
  } else if (style === "aura") {
    const auraG = ctx.createLinearGradient(0, 0, 0, h);
    auraG.addColorStop(0, pal.primary(alpha * (0.45 + frame.bass * 0.45)));
    auraG.addColorStop(1, pal.primary(0));
    ctx.fillStyle = auraG;
    ctx.fillRect(0, 0, splitX, h);
  } else {
    const pts = 36;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let i = 0; i <= pts; i++) {
      const u = i / pts;
      const x = u * splitX;
      const val =
        style === "oscilloscope"
          ? Math.abs(frame.wave[Math.floor(u * (WAVE_COUNT - 1))]) * 1.25
          : sampleArray(frame.bins, u * 0.85);
      ctx.lineTo(x, 2.5 + val * (h - 4));
    }
    ctx.lineTo(splitX, 0);
    ctx.closePath();

    const wg = ctx.createLinearGradient(0, 0, 0, h);
    wg.addColorStop(0, pal.bright(alpha * 0.72));
    wg.addColorStop(1, pal.primary(0.05));
    ctx.fillStyle = wg;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i <= pts; i++) {
      const u = i / pts;
      const x = u * splitX;
      const val =
        style === "oscilloscope"
          ? Math.abs(frame.wave[Math.floor(u * (WAVE_COUNT - 1))]) * 1.25
          : sampleArray(frame.bins, u * 0.85);
      const y = 2.5 + val * (h - 4);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = pal.bright(Math.min(1, alpha * 1.1));
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawVisualizerFrame(
  ctx,
  w,
  h,
  dpr,
  {
    placement,
    style,
    intensity = 0.9,
    progress = 0.46,
    isIdle = false,
    isCompact = false,
    coverCenterX = null,
    coverRadius = null,
    palette,
    frame,
    dt = 0.016,
    canvas = null,
  },
) {
  if (!ctx || w < 4 || h < 4 || !palette || !frame) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const baseAlpha =
    placement === "backdrop"
      ? (palette.isLight ? 0.34 : 0.40) * intensity
      : placement === "bottom-edge"
      ? (palette.isLight ? 0.52 : 0.62) * intensity
      : placement === "crown"
      ? (palette.isLight ? 0.68 : 0.78) * intensity
      : placement === "cover-halo"
      ? (palette.isLight ? 0.62 : 0.76) * intensity
      : 0.92 * intensity;
  const clampedAlpha = Math.min(1, Math.max(0.12, baseAlpha));

  if (placement === "cover-halo") {
    const cx = coverCenterX ?? (isCompact ? 29 : 36);
    const cr = coverRadius ?? (isCompact ? 19 : 23);
    drawCoverHalo(ctx, w, h, style, palette, clampedAlpha, isIdle, frame, cx, cr, dt, canvas);
    return;
  }

  if (placement === "progress-edge") {
    drawProgressEdge(ctx, w, h, style, palette, clampedAlpha, isIdle, frame, progress, dt, canvas);
    return;
  }

  if (isIdle && frame.bass < 0.015) {
    if (placement === "center") {
      const g = ctx.createLinearGradient(0, 0, w, 0);
      g.addColorStop(0, "transparent");
      g.addColorStop(0.2, palette.idleLine);
      g.addColorStop(0.8, palette.idleLine);
      g.addColorStop(1, "transparent");
      ctx.fillStyle = g;
      ctx.fillRect(0, h / 2 - 1, w, 2);
    } else if (placement === "bottom-edge" || placement === "crown") {
      ctx.fillStyle = palette.primary(0.16);
      ctx.fillRect(0, h - 1.5, w, 1.5);
    }
    return;
  }

  const padX = placement === "center" ? 2 : 0;
  const drawW = w - padX * 2;
  const bottomAnchored = placement === "bottom-edge" || placement === "crown" || placement === "backdrop";

  switch (style) {
    case "bars": {
      const barCount = Math.max(18, Math.min(54, Math.floor(drawW / (placement === "center" ? 7 : 10))));
      const step = drawW / barCount;
      const bw = Math.max(2.5, step * 0.62);
      const reflex = placement === "center" ? 0.22 : 0;
      const baseline = h * (1 - reflex);

      const grad = ctx.createLinearGradient(0, 0, 0, baseline);
      grad.addColorStop(0, palette.bright(clampedAlpha));
      grad.addColorStop(0.5, palette.primary(clampedAlpha));
      grad.addColorStop(1, palette.companion(clampedAlpha * 0.85));

      for (let i = 0; i < barCount; i++) {
        const u = i / (barCount - 1);
        const val = sampleArray(frame.bins, u);
        const pk = sampleArray(frame.peaks, u);
        const bh = Math.max(2, val * baseline * (placement === "backdrop" ? 0.82 : 0.92));
        const x = padX + i * step + (step - bw) / 2;
        const y = baseline - bh;

        ctx.fillStyle = grad;
        roundRectPath(ctx, x, y, bw, bh, bw * 0.45);
        ctx.fill();

        const py = baseline - Math.max(3, pk * baseline * (placement === "backdrop" ? 0.82 : 0.92)) - 2.5;
        ctx.fillStyle = palette.bright(Math.min(1, clampedAlpha * 1.15));
        roundRectPath(ctx, x, Math.max(1, py), bw, 2, 1);
        ctx.fill();

        if (reflex > 0) {
          const rh = bh * 0.28;
          ctx.fillStyle = palette.primary(clampedAlpha * 0.24);
          roundRectPath(ctx, x, baseline + 1.5, bw, rh, bw * 0.35);
          ctx.fill();
        }
      }
      break;
    }

    case "silk": {
      const layers = [
        { shift: 0.0, amp: 0.95, freq: 1.0, col: palette.primary, alpha: clampedAlpha * 0.72, stroke: 1.6 },
        { shift: 0.16, amp: 0.78, freq: 1.18, col: palette.companion, alpha: clampedAlpha * 0.52, stroke: 1.3 },
        { shift: -0.12, amp: 0.62, freq: 0.86, col: palette.bright, alpha: clampedAlpha * 0.46, stroke: 1.1 },
      ];
      const pts = 32;
      const t = frame.time;
      for (const L of layers) {
        const coords = [];
        for (let i = 0; i <= pts; i++) {
          const u = i / pts;
          const edgeFade = placement === "center" ? Math.sin(u * Math.PI) : 0.35 + 0.65 * Math.sin(u * Math.PI);
          const binVal = sampleArray(frame.bins, (u * 0.85 + Math.abs(L.shift)) % 1);
          const waveMod = 0.5 + 0.5 * Math.sin(u * Math.PI * 3.2 * L.freq + t * (2.2 + L.shift * 4));
          const amp = (binVal * 0.72 + waveMod * (0.14 + frame.bass * 0.26)) * L.amp * edgeFade;
          const x = padX + u * drawW;
          const y = bottomAnchored
            ? h - Math.max(2, amp * h * 0.88)
            : h * 0.5 + Math.sin(u * Math.PI * 2.5 + t * 2.6 + L.shift * 8) * amp * h * 0.46;
          coords.push([x, y]);
        }

        ctx.beginPath();
        ctx.moveTo(coords[0][0], bottomAnchored ? h : h * 0.5);
        ctx.lineTo(coords[0][0], coords[0][1]);
        for (let i = 0; i < coords.length - 1; i++) {
          const mx = (coords[i][0] + coords[i + 1][0]) * 0.5;
          const my = (coords[i][1] + coords[i + 1][1]) * 0.5;
          ctx.quadraticCurveTo(coords[i][0], coords[i][1], mx, my);
        }
        const last = coords[coords.length - 1];
        ctx.lineTo(last[0], last[1]);
        ctx.lineTo(last[0], bottomAnchored ? h : h * 0.5);
        ctx.closePath();

        const fillG = ctx.createLinearGradient(0, 0, 0, h);
        fillG.addColorStop(0, L.col(L.alpha * 0.85));
        fillG.addColorStop(1, L.col(0.02));
        ctx.fillStyle = fillG;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(coords[0][0], coords[0][1]);
        for (let i = 0; i < coords.length - 1; i++) {
          const mx = (coords[i][0] + coords[i + 1][0]) * 0.5;
          const my = (coords[i][1] + coords[i + 1][1]) * 0.5;
          ctx.quadraticCurveTo(coords[i][0], coords[i][1], mx, my);
        }
        ctx.lineTo(last[0], last[1]);
        ctx.strokeStyle = L.col(Math.min(1, L.alpha * 1.45));
        ctx.lineWidth = L.stroke;
        ctx.stroke();
      }
      break;
    }

    case "horizon": {
      const pts = 44;
      const coords = [];
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const su = Math.abs(u - 0.5) * 1.75;
        const val = sampleArray(frame.bins, Math.min(1, su * 0.82 + 0.04)) * (0.7 + 0.3 * Math.sin(u * Math.PI));
        const x = padX + u * drawW;
        const y = h - Math.max(2, val * h * (placement === "backdrop" ? 0.78 : 0.90));
        coords.push([x, y]);
      }

      ctx.beginPath();
      ctx.moveTo(coords[0][0], h);
      ctx.lineTo(coords[0][0], coords[0][1]);
      for (let i = 0; i < coords.length - 1; i++) {
        const mx = (coords[i][0] + coords[i + 1][0]) * 0.5;
        const my = (coords[i][1] + coords[i + 1][1]) * 0.5;
        ctx.quadraticCurveTo(coords[i][0], coords[i][1], mx, my);
      }
      const last = coords[coords.length - 1];
      ctx.lineTo(last[0], last[1]);
      ctx.lineTo(last[0], h);
      ctx.closePath();

      const fillG = ctx.createLinearGradient(0, h * 0.1, 0, h);
      fillG.addColorStop(0, palette.primary(clampedAlpha * 0.72));
      fillG.addColorStop(0.55, palette.companion(clampedAlpha * 0.30));
      fillG.addColorStop(1, palette.primary(0.03));
      ctx.fillStyle = fillG;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(coords[0][0], coords[0][1]);
      for (let i = 0; i < coords.length - 1; i++) {
        const mx = (coords[i][0] + coords[i + 1][0]) * 0.5;
        const my = (coords[i][1] + coords[i + 1][1]) * 0.5;
        ctx.quadraticCurveTo(coords[i][0], coords[i][1], mx, my);
      }
      ctx.lineTo(last[0], last[1]);
      const strokeG = ctx.createLinearGradient(0, 0, w, 0);
      strokeG.addColorStop(0, palette.companion(clampedAlpha * 0.55));
      strokeG.addColorStop(0.5, palette.bright(Math.min(1, clampedAlpha * 1.25)));
      strokeG.addColorStop(1, palette.companion(clampedAlpha * 0.55));
      ctx.strokeStyle = strokeG;
      ctx.lineWidth = 1.75;
      ctx.stroke();
      break;
    }

    case "pills": {
      const count = Math.max(20, Math.min(60, Math.floor(drawW / 7.5)));
      const step = drawW / count;
      const pw = Math.max(2.6, Math.min(4.5, step * 0.52));
      const midY = placement === "crown" || placement === "bottom-edge" ? h * 0.62 : h * 0.5;

      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, palette.companion(clampedAlpha * 0.85));
      grad.addColorStop(0.5, palette.bright(clampedAlpha));
      grad.addColorStop(1, palette.primary(clampedAlpha * 0.85));
      ctx.fillStyle = grad;

      for (let i = 0; i < count; i++) {
        const u = i / (count - 1);
        const mirrorU = Math.abs(u - 0.5) * 2;
        const val = sampleArray(frame.bins, mirrorU * 0.85);
        const ph = Math.max(4, val * h * (placement === "backdrop" ? 0.72 : 0.88));
        const x = padX + i * step + (step - pw) / 2;
        const y = placement === "crown" || placement === "bottom-edge" ? h - ph : midY - ph / 2;
        roundRectPath(ctx, x, y, pw, ph, pw / 2);
        ctx.fill();
      }
      break;
    }

    case "led": {
      const cols = Math.max(16, Math.min(44, Math.floor(drawW / 10)));
      const step = drawW / cols;
      const bw = Math.max(4, step * 0.68);
      const segH = placement === "bottom-edge" || placement === "crown" ? 3.5 : 4;
      const segGap = 2;
      const rows = Math.max(4, Math.floor((h - 4) / (segH + segGap)));

      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1);
        const val = sampleArray(frame.bins, u);
        const pk = sampleArray(frame.peaks, u);
        const lit = Math.round(val * rows);
        const pkRow = Math.min(rows - 1, Math.round(pk * rows));
        const x = padX + c * step + (step - bw) / 2;

        for (let r = 0; r < rows; r++) {
          const y = h - 2 - (r + 1) * segH - r * segGap;
          if (r < lit) {
            const ratio = r / Math.max(1, rows - 1);
            ctx.fillStyle =
              ratio > 0.72
                ? palette.bright(clampedAlpha)
                : ratio > 0.35
                ? palette.primary(clampedAlpha * 0.92)
                : palette.companion(clampedAlpha * 0.82);
            roundRectPath(ctx, x, y, bw, segH, 1.3);
            ctx.fill();
          } else if (r === pkRow && pk > 0.08) {
            ctx.fillStyle = palette.bright(Math.min(1, clampedAlpha * 1.15));
            roundRectPath(ctx, x, y, bw, segH, 1.3);
            ctx.fill();
          } else if (placement === "center") {
            ctx.fillStyle = palette.isLight ? "rgba(0,0,0,0.045)" : "rgba(255,255,255,0.045)";
            roundRectPath(ctx, x, y, bw, segH, 1.3);
            ctx.fill();
          }
        }
      }
      break;
    }

    case "oscilloscope": {
      const midY = placement === "crown" ? h * 0.65 : placement === "bottom-edge" ? h * 0.56 : h * 0.5;
      const ampY = h * (placement === "backdrop" ? 0.38 : 0.44);

      ctx.beginPath();
      for (let i = 0; i < WAVE_COUNT; i++) {
        const u = i / (WAVE_COUNT - 1);
        const x = padX + u * drawW;
        const y = midY + frame.wave[(i + 5) % WAVE_COUNT] * ampY * 0.72;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = palette.companion(clampedAlpha * 0.45);
      ctx.lineWidth = 3.2;
      ctx.lineCap = "round";
      ctx.stroke();

      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, palette.companion(clampedAlpha * 0.35));
      grad.addColorStop(0.25, palette.primary(clampedAlpha));
      grad.addColorStop(0.5, palette.bright(Math.min(1, clampedAlpha * 1.25)));
      grad.addColorStop(0.75, palette.primary(clampedAlpha));
      grad.addColorStop(1, palette.companion(clampedAlpha * 0.35));

      ctx.beginPath();
      for (let i = 0; i < WAVE_COUNT; i++) {
        const u = i / (WAVE_COUNT - 1);
        const x = padX + u * drawW;
        const y = midY + frame.wave[i] * ampY;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      // Soft glow pass (avoids slow Canvas 2D ctx.shadowBlur)
      ctx.strokeStyle = palette.primary(clampedAlpha * 0.28);
      ctx.lineWidth = 6.0;
      ctx.stroke();

      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.0;
      ctx.stroke();
      break;
    }

    case "aura": {
      const t = frame.time;
      const blobs = [
        { x: w * (0.22 + 0.08 * Math.sin(t * 0.9)), y: h * 0.65, r: Math.max(w * 0.28, 70) * (0.75 + frame.bass * 0.55), col: palette.primary, a: 0.75 },
        { x: w * (0.54 + 0.10 * Math.cos(t * 0.7)), y: h * 0.48, r: Math.max(w * 0.26, 65) * (0.70 + frame.mid * 0.55), col: palette.companion, a: 0.62 },
        { x: w * (0.80 + 0.07 * Math.sin(t * 1.2 + 1)), y: h * 0.58, r: Math.max(w * 0.22, 55) * (0.68 + frame.high * 0.65), col: palette.bright, a: 0.58 },
      ];
      for (const b of blobs) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        g.addColorStop(0, b.col(clampedAlpha * b.a));
        g.addColorStop(0.55, b.col(clampedAlpha * b.a * 0.35));
        g.addColorStop(1, b.col(0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      if (frame.beatPulse > 0.15) {
        const sheen = ctx.createLinearGradient(0, 0, w, 0);
        sheen.addColorStop(0, "transparent");
        sheen.addColorStop(0.5, palette.bright(clampedAlpha * frame.beatPulse * 0.55));
        sheen.addColorStop(1, "transparent");
        ctx.fillStyle = sheen;
        ctx.fillRect(0, h - 2.5, w, 2.5);
      }
      break;
    }

    case "dots": {
      const cols = Math.max(22, Math.min(54, Math.floor(drawW / 11)));
      const step = drawW / cols;

      for (let i = 0; i < cols; i++) {
        const u = i / (cols - 1);
        const val = sampleArray(frame.bins, u);
        const x = padX + i * step + step * 0.5;
        const y = h - 4 - val * (h - 10);
        const r = 1.6 + val * 2.2;

        ctx.fillStyle = palette.primary(clampedAlpha * 0.22);
        ctx.fillRect(x - 0.5, y, 1, h - y);

        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = val > 0.55 ? palette.bright(clampedAlpha) : palette.primary(clampedAlpha * 0.9);
        ctx.fill();
      }

      const particles = getParticles(canvas);
      const speedMul = 0.35 + frame.bass * 1.45;
      for (const p of particles) {
        p.y -= p.vy * dt * speedMul;
        if (p.y < -0.05) {
          p.y = 1.05;
          p.x = Math.random();
        }
        const px = padX + p.x * drawW + Math.sin(frame.time * 2.5 + p.phase) * 4;
        const py = p.y * h;
        const alpha = Math.sin(Math.max(0, Math.min(1, p.y)) * Math.PI) * clampedAlpha * (0.45 + frame.high * 0.65);
        ctx.beginPath();
        ctx.arc(px, py, p.r, 0, Math.PI * 2);
        ctx.fillStyle = palette.bright(alpha);
        ctx.fill();
      }
      break;
    }

    case "sakura": {
      // Soft breeze glow behind petals
      const breezeG = ctx.createRadialGradient(w * 0.42, h * 0.6, 4, w * 0.42, h * 0.6, Math.max(w * 0.36, 90));
      breezeG.addColorStop(0, palette.primary(clampedAlpha * (0.24 + frame.bass * 0.24)));
      breezeG.addColorStop(1, palette.primary(0));
      ctx.fillStyle = breezeG;
      ctx.fillRect(0, 0, w, h);

      // Delicate breeze streamline
      ctx.beginPath();
      const windPts = 24;
      for (let i = 0; i <= windPts; i++) {
        const u = i / windPts;
        const x = padX + u * drawW;
        const y = h * 0.54 + Math.sin(u * Math.PI * 2.4 - frame.time * 2.0) * (h * 0.22) * (0.45 + frame.mid * 0.7);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = palette.bright(clampedAlpha * 0.26);
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Drifting sakura petals boosted by bass beats
      const petals = getSakuraPetals(canvas);
      const gust = 0.75 + frame.bass * 1.9 + frame.beatPulse * 1.65;
      for (const p of petals) {
        p.x += p.vx * dt * gust;
        p.y += (p.vy + Math.sin(frame.time * 2.2 + p.phase) * 0.06) * dt * (0.8 + frame.mid);
        p.angle += p.spin * dt * (0.8 + frame.bass * 1.5);
        if (p.x > 1.06) {
          p.x = -0.06;
          p.y = 0.12 + Math.random() * 0.76;
        }
        if (p.y < -0.1) p.y = 1.08;
        if (p.y > 1.1) p.y = -0.08;

        const px = padX + p.x * drawW;
        const py = p.y * h;
        const edgeFade = Math.sin(Math.max(0, Math.min(1, p.x)) * Math.PI);
        const a = Math.min(1, clampedAlpha * (0.45 + edgeFade * 0.65));
        ctx.fillStyle =
          p.tone === 0 ? palette.bright(a) : p.tone === 1 ? palette.primary(a * 0.92) : palette.companion(a * 0.78);
        const sz = p.size * (placement === "bottom-edge" || placement === "crown" ? 0.78 : 0.96) * (0.88 + frame.beatPulse * 0.28);
        drawPetalShape(ctx, px, py, sz, p.angle);
      }

      // Treble blossom sparkles
      if (frame.high > 0.14) {
        const sparkCount = 10;
        for (let i = 0; i < sparkCount; i++) {
          const u = ((i * 0.113 + frame.time * 0.08) % 1);
          const sx = padX + u * drawW;
          const sy = (0.18 + 0.64 * Math.abs(Math.sin(i * 4.7 + frame.time * 1.3))) * h;
          const sr = 0.9 + frame.high * 1.8 * Math.abs(Math.sin(frame.time * 6 + i * 2.1));
          ctx.beginPath();
          ctx.arc(sx, sy, sr, 0, Math.PI * 2);
          ctx.fillStyle = palette.bright(clampedAlpha * frame.high * 0.95);
          ctx.fill();
        }
      }
      break;
    }

    case "helix": {
      const midY = placement === "crown" ? h * 0.58 : h * 0.5;
      const maxAmp = h * (placement === "backdrop" ? 0.36 : 0.42);
      const pts = HELIX_PTS;
      const turns = Math.max(2.2, Math.min(4.2, drawW / 120));
      const t = frame.time * 2.8;

      const yA = HELIX_YA;
      const yB = HELIX_YB;
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const env = 0.28 + 0.72 * Math.sin(u * Math.PI);
        const val = sampleArray(frame.bins, Math.abs(u - 0.5) * 1.6);
        const amp = (0.28 + val * 0.85) * maxAmp * env;
        const phase = u * Math.PI * 2 * turns - t;
        yA[i] = midY + Math.sin(phase) * amp;
        yB[i] = midY + Math.sin(phase + Math.PI) * amp;
      }

      // Vertical harmonic rungs
      ctx.lineWidth = 1.1;
      for (let i = 2; i < pts - 1; i += 3) {
        const x = padX + (i / pts) * drawW;
        const dist = Math.abs(yA[i] - yB[i]);
        if (dist < 3) continue;
        ctx.beginPath();
        ctx.moveTo(x, yA[i]);
        ctx.lineTo(x, yB[i]);
        ctx.strokeStyle = palette.bright(clampedAlpha * 0.32);
        ctx.stroke();
      }

      // Two intertwined glowing ribbons
      const drawStrand = (arr, colorStart, colorMid) => {
        const g = ctx.createLinearGradient(0, 0, w, 0);
        g.addColorStop(0, colorStart(clampedAlpha * 0.32));
        g.addColorStop(0.5, colorMid(Math.min(1, clampedAlpha * 1.1)));
        g.addColorStop(1, colorStart(clampedAlpha * 0.32));
        ctx.beginPath();
        for (let i = 0; i <= pts; i++) {
          const x = padX + (i / pts) * drawW;
          if (i === 0) ctx.moveTo(x, arr[i]);
          else ctx.lineTo(x, arr[i]);
        }
        ctx.strokeStyle = g;
        ctx.lineWidth = 2.0;
        ctx.stroke();
      };
      drawStrand(yB, palette.primary, palette.companion);
      drawStrand(yA, palette.companion, palette.bright);

      // Luminous crest nodes
      for (let i = 4; i < pts - 3; i += 6) {
        const x = padX + (i / pts) * drawW;
        ctx.beginPath();
        ctx.arc(x, yA[i], 1.7 + frame.beatPulse * 1.1, 0, Math.PI * 2);
        ctx.fillStyle = palette.bright(Math.min(1, clampedAlpha * 1.15));
        ctx.fill();
      }
      break;
    }

    case "vu": {
      const st = stepVuState(getVuState(canvas), frame, dt);
      const twin = drawW >= 164;
      const dialH = Math.max(22, h - 4);
      if (twin) {
        const gap = 8;
        const maxGroupW = placement === "center" ? drawW : Math.min(drawW * 0.62, 290);
        const dialW = (maxGroupW - gap) * 0.5;
        const startX = padX + (drawW - maxGroupW) * 0.5;
        drawSingleVuDial(ctx, startX, h - dialH - 2, dialW, dialH, st.left, st.peakL, "L · dB", palette, clampedAlpha);
        drawSingleVuDial(ctx, startX + dialW + gap, h - dialH - 2, dialW, dialH, st.right, st.peakR, "R · dB", palette, clampedAlpha);
      } else {
        const dialW = Math.min(drawW, 130);
        const startX = padX + (drawW - dialW) * 0.5;
        const avg = (st.left + st.right) * 0.55;
        const pk = Math.max(st.peakL, st.peakR);
        drawSingleVuDial(ctx, startX, h - dialH - 2, dialW, dialH, avg, pk, "VU", palette, clampedAlpha);
      }
      break;
    }

    case "pulse": {
      const st = stepPulseState(getPulseState(canvas), frame, dt);
      const midY = placement === "crown" ? h * 0.62 : h * 0.5;
      const ampY = h * (placement === "backdrop" ? 0.38 : 0.44);

      // Faint technical HUD grid
      if (placement === "center" || placement === "backdrop") {
        ctx.strokeStyle = palette.isLight ? "rgba(0,0,0,0.05)" : "rgba(255,255,255,0.045)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padX, midY);
        ctx.lineTo(padX + drawW, midY);
        for (let gx = 1; gx < 6; gx++) {
          const x = padX + (gx / 6) * drawW;
          ctx.moveTo(x, 0);
          ctx.lineTo(x, h);
        }
        ctx.stroke();
      }

      // Phosphor trace batched into 8 opacity bands (reduces ~95 strokes to <= 8 per frame)
      ctx.lineCap = "round";
      const BANDS = 8;
      for (let b = 0; b < BANDS; b++) {
        const minAge = Math.floor((b / BANDS) * PULSE_POINTS);
        const maxAge = Math.floor(((b + 1) / BANDS) * PULSE_POINTS);
        const midAge = (minAge + maxAge) * 0.5;
        const fade = Math.pow(1 - midAge / PULSE_POINTS, 1.9);
        if (fade < 0.03) continue;

        ctx.beginPath();
        let hasSeg = false;
        for (let age = minAge; age < maxAge; age++) {
          const i = (st.head - age + PULSE_POINTS) % PULSE_POINTS;
          if (i === PULSE_POINTS - 1 || i === st.head) continue;
          const x0 = padX + (i / (PULSE_POINTS - 1)) * drawW;
          const x1 = padX + ((i + 1) / (PULSE_POINTS - 1)) * drawW;
          ctx.moveTo(x0, midY - st.buf[i] * ampY);
          ctx.lineTo(x1, midY - st.buf[i + 1] * ampY);
          hasSeg = true;
        }
        if (!hasSeg) continue;
        ctx.strokeStyle = b === 0 ? palette.bright(Math.min(1, clampedAlpha * 1.25 * fade)) : palette.primary(clampedAlpha * fade);
        ctx.lineWidth = b === 0 ? 2.2 : 1.5;
        ctx.stroke();
      }

      // Glowing laser scan head
      const hx = padX + (st.head / (PULSE_POINTS - 1)) * drawW;
      const hy = midY - st.buf[st.head] * ampY;
      const headG = ctx.createRadialGradient(hx, hy, 0, hx, hy, 10);
      headG.addColorStop(0, palette.bright(Math.min(1, clampedAlpha * 1.2)));
      headG.addColorStop(1, palette.primary(0));
      ctx.fillStyle = headG;
      ctx.beginPath();
      ctx.arc(hx, hy, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(hx, hy, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = palette.isLight ? palette.bright(1) : "#ffffff";
      ctx.fill();
      break;
    }

    case "prisms": {
      const count = Math.max(7, Math.min(15, Math.floor(drawW / 32)));
      const gap = 4;
      const pw = (drawW - gap * (count - 1)) / count;

      for (let i = 0; i < count; i++) {
        const u = i / Math.max(1, count - 1);
        const val = sampleArray(frame.bins, u * 0.9);
        const ph = Math.max(6, (0.14 + val * 0.82) * h);
        const x = padX + i * (pw + gap);
        const y = h - ph;
        const col = i % 2 === 0 ? palette.primary : palette.companion;

        const paneG = ctx.createLinearGradient(x, y, x, h);
        paneG.addColorStop(0, col(clampedAlpha * 0.56));
        paneG.addColorStop(0.55, col(clampedAlpha * 0.24));
        paneG.addColorStop(1, col(clampedAlpha * 0.04));

        roundRectPath(ctx, x, y, pw, ph + 2, 4);
        ctx.fillStyle = paneG;
        ctx.fill();

        // Crisp Fluent specular glass rim
        ctx.strokeStyle = palette.bright(clampedAlpha * (0.28 + val * 0.45));
        ctx.lineWidth = 1;
        ctx.stroke();

        // Top highlight glint bar
        ctx.fillStyle = palette.bright(Math.min(1, clampedAlpha * (0.45 + val * 0.55)));
        roundRectPath(ctx, x + 2, y + 1, Math.max(2, pw - 4), 1.6, 1);
        ctx.fill();
      }
      break;
    }

    case "constellation": {
      const count = Math.max(9, Math.min(18, Math.floor(drawW / 32)));
      const nodes = [];
      for (let i = 0; i < count; i++) {
        const u = i / Math.max(1, count - 1);
        const val = sampleArray(frame.bins, u * 0.92);
        const baseY = i % 2 === 0 ? 0.72 : 0.42;
        const x = padX + u * drawW + Math.sin(frame.time * 1.1 + i * 1.7) * 5;
        const y = Math.max(5, Math.min(h - 5, h * baseY - val * h * 0.48 + Math.cos(frame.time * 1.4 + i) * 3));
        nodes.push([x, y, val]);
      }

      // Faint triangular shimmer fills on active triplets
      for (let i = 0; i < nodes.length - 2; i++) {
        const energy = (nodes[i][2] + nodes[i + 1][2] + nodes[i + 2][2]) / 3;
        if (energy < 0.22) continue;
        ctx.beginPath();
        ctx.moveTo(nodes[i][0], nodes[i][1]);
        ctx.lineTo(nodes[i + 1][0], nodes[i + 1][1]);
        ctx.lineTo(nodes[i + 2][0], nodes[i + 2][1]);
        ctx.closePath();
        ctx.fillStyle = (i % 2 === 0 ? palette.primary : palette.companion)(clampedAlpha * energy * 0.24);
        ctx.fill();
      }

      // Delicate star-web connecting lines
      ctx.lineWidth = 1;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j <= Math.min(nodes.length - 1, i + 2); j++) {
          const e = (nodes[i][2] + nodes[j][2]) * 0.5;
          ctx.beginPath();
          ctx.moveTo(nodes[i][0], nodes[i][1]);
          ctx.lineTo(nodes[j][0], nodes[j][1]);
          ctx.strokeStyle = palette.bright(clampedAlpha * (0.18 + e * 0.52));
          ctx.stroke();
        }
      }

      // Glowing star cores
      for (const [nx, ny, val] of nodes) {
        const r = 1.5 + val * 2.4;
        if (val > 0.45) {
          ctx.beginPath();
          ctx.arc(nx, ny, r * 2.4, 0, Math.PI * 2);
          ctx.fillStyle = palette.primary(clampedAlpha * 0.28);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(nx, ny, r, 0, Math.PI * 2);
        ctx.fillStyle = val > 0.62 && !palette.isLight ? "#ffffff" : palette.bright(Math.min(1, clampedAlpha * 1.1));
        ctx.fill();
      }
      break;
    }

    case "winterSakura": {
      // Soft frost-to-sakura undulating horizon ribbon along the base
      const pts = 36;
      const waveH = h * (placement === "backdrop" ? 0.56 : 0.66);
      ctx.beginPath();
      ctx.moveTo(padX, h);
      for (let i = 0; i <= pts; i++) {
        const u = i / pts;
        const val = sampleArray(frame.bins, u * 0.88);
        const y = h - Math.max(3, val * waveH + Math.sin(u * Math.PI * 4 + frame.time * 1.9) * 2.5);
        ctx.lineTo(padX + u * drawW, y);
      }
      ctx.lineTo(padX + drawW, h);
      ctx.closePath();
      const baseG = ctx.createLinearGradient(0, h - waveH, 0, h);
      baseG.addColorStop(0, palette.isLight ? `rgba(14,132,199,${(clampedAlpha * 0.34).toFixed(3)})` : `rgba(186,230,253,${(clampedAlpha * 0.42).toFixed(3)})`);
      baseG.addColorStop(0.55, palette.primary(clampedAlpha * 0.26));
      baseG.addColorStop(1, palette.primary(0.03));
      ctx.fillStyle = baseG;
      ctx.fill();

      // Swirling snow crystals + pink sakura petals accelerated by bass & beats
      const items = getWinterParticles(canvas);
      const wind = 0.6 + frame.bass * 1.65 + frame.beatPulse * 1.35;
      const petalBright = palette.bright(1);
      const petalPrimary = palette.primary(1);
      const snowStroke = palette.isLight ? "rgb(14,132,199)" : "rgb(232,247,255)";
      ctx.strokeStyle = snowStroke;
      ctx.lineWidth = 1.05;
      for (let i = 0; i < items.length; i++) {
        const p = items[i];
        p.x += p.vx * dt * wind;
        p.y += p.vy * dt * (0.65 + frame.mid * 0.9);
        p.phase += (1.1 + frame.mid * 1.6) * dt;
        p.angle += p.spin * dt * (0.75 + frame.bass * 0.85);
        if (p.x > 1.05) p.x = -0.05;
        if (p.y > 1.08) {
          p.y = -0.06;
          p.x = Math.random();
        }
        const px = padX + p.x * drawW;
        const py = p.y * h + Math.sin(p.phase) * 3;
        const energy = sampleArray(frame.bins, Math.min(1, Math.max(0, p.x)) * 0.9);
        const sc = (0.78 + energy * 0.48) * (isCompact ? 0.82 : 1);
        const pAlpha = Math.min(1, clampedAlpha * (0.55 + energy * 0.55));
        if (p.isPetal) {
          ctx.fillStyle = i % 2 === 0 ? petalBright : petalPrimary;
          ctx.globalAlpha = i % 2 === 0 ? pAlpha : pAlpha * 0.92;
          drawPetalShape(ctx, px, py, p.size * 1.05 * sc, p.angle);
        } else {
          ctx.globalAlpha = pAlpha;
          drawSnowflakeCrystal(ctx, px, py, p.size * 1.08 * sc, p.angle);
        }
      }
      ctx.globalAlpha = 1;
      break;
    }

    case "garlandLights": {
      const rgbCols = palette.isLight ? GARLAND_BULB_RGB_LIGHT : GARLAND_BULB_RGB_DARK;
      const bulbCount = Math.max(9, Math.min(19, Math.floor(drawW / 28)));
      const scallops = Math.max(2, Math.round(bulbCount / 5));
      const wireTop = Math.max(3, h * 0.14);
      const wireSag = Math.min(12, h * 0.28);

      const evalWireY = (u) => {
        const seg = (u * scallops) % 1;
        return wireTop + Math.sin(seg * Math.PI) * wireSag;
      };

      // Delicate silky catenary wire
      ctx.beginPath();
      const wireSteps = 48;
      for (let i = 0; i <= wireSteps; i++) {
        const u = i / wireSteps;
        const x = padX + u * drawW;
        const y = evalWireY(u);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = palette.isLight ? "rgb(71,85,105)" : "rgb(226,232,240)";
      ctx.globalAlpha = clampedAlpha * (palette.isLight ? 0.45 : 0.34);
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // Precompute bulb positions into reusable typed arrays and batch ALL filaments into 1 stroke() pass
      const maxDrop = Math.max(7, h * 0.34);
      ctx.beginPath();
      for (let i = 0; i < bulbCount; i++) {
        const u = (i + 0.5) / bulbCount;
        const val = sampleArray(frame.bins, u * 0.92);
        const ax = padX + u * drawW;
        const ay = evalWireY(u);
        const dropLen = (4 + (i % 3) * 2.2) * (isCompact ? 0.72 : 1) + val * maxDrop * 0.42;
        const sway = Math.sin(frame.time * 2.3 + i * 0.9) * (1.2 + val * 3.4);
        const bx = ax + sway;
        const by = Math.max(2, Math.min(h - 3, ay + dropLen));
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by - 2);
        GARLAND_BX[i] = bx;
        GARLAND_BY[i] = by;
        GARLAND_VAL[i] = val;
      }
      ctx.strokeStyle = palette.isLight ? "rgb(100,116,139)" : "rgb(255,244,218)";
      ctx.globalAlpha = clampedAlpha * (palette.isLight ? 0.42 : 0.36);
      ctx.lineWidth = 0.85;
      ctx.stroke();

      // Audio-reactive glow drops using layered translucent discs (zero per-bulb allocations)
      const haloScale = isCompact ? 0.8 : 1;
      const coreScale = isCompact ? 0.85 : 1;
      for (let i = 0; i < bulbCount; i++) {
        const bx = GARLAND_BX[i];
        const by = GARLAND_BY[i];
        const val = GARLAND_VAL[i];
        const haloR = (6 + val * 11 + frame.beatPulse * 3.5) * haloScale;
        ctx.fillStyle = rgbCols[i % rgbCols.length];

        ctx.globalAlpha = Math.min(1, clampedAlpha * (0.11 + val * 0.14));
        ctx.beginPath();
        ctx.arc(bx, by, haloR, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = Math.min(1, clampedAlpha * (0.26 + val * 0.24));
        ctx.beginPath();
        ctx.arc(bx, by, haloR * 0.5, 0, Math.PI * 2);
        ctx.fill();

        const coreR = (1.9 + val * 1.45) * coreScale;
        ctx.globalAlpha = Math.min(1, clampedAlpha * (0.85 + val * 0.35));
        ctx.beginPath();
        ctx.arc(bx, by, coreR, 0, Math.PI * 2);
        ctx.fill();

        if (!palette.isLight && val > 0.35) {
          ctx.fillStyle = "#ffffff";
          ctx.globalAlpha = Math.min(1, 0.55 + val * 0.4);
          ctx.beginPath();
          ctx.arc(bx - coreR * 0.28, by - coreR * 0.28, coreR * 0.36, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      break;
    }

    case "frostAurora": {
      const ribbons = Math.max(18, Math.min(34, Math.floor(drawW / 16)));
      const rw = drawW / ribbons;
      const isL = palette.isLight;

      // 3 shared vertical aurora gradients instead of 34 per-ribbon gradients/frame (~11x fewer allocations)
      const makeCurtainGrad = (topCol, midCol) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, topCol);
        g.addColorStop(0.48, midCol);
        g.addColorStop(1, palette.primary(0.02));
        return g;
      };
      const curtainGrads = [
        makeCurtainGrad(
          isL ? "rgba(14,132,199,0.14)" : "rgba(125,211,252,0.18)",
          palette.primary(0.85),
        ),
        makeCurtainGrad(
          isL ? "rgba(208,132,0,0.14)" : "rgba(253,230,138,0.18)",
          isL ? "rgba(14,132,199,0.78)" : "rgba(103,232,249,0.82)",
        ),
        makeCurtainGrad(
          isL ? "rgba(208,132,0,0.14)" : "rgba(253,230,138,0.18)",
          palette.primary(0.82),
        ),
      ];

      // Vertical iridescent Northern Lights curtains driven by FFT + wave phase
      for (let i = 0; i < ribbons; i++) {
        const u = i / Math.max(1, ribbons - 1);
        const val = sampleArray(frame.bins, u * 0.9);
        const drift = Math.sin(u * Math.PI * 3.5 + frame.time * 1.4) * 0.5 + 0.5;
        const rh = Math.max(h * 0.24, (0.28 + val * 0.68 + drift * 0.14) * h);
        const x = padX + i * rw;
        const topY = bottomAnchored ? h - rh : (h - rh) * 0.5;

        ctx.fillStyle = curtainGrads[i % 2 === 1 ? 1 : i % 3 === 0 ? 0 : 2];
        ctx.globalAlpha = Math.min(1, clampedAlpha * (0.36 + val * 0.52));
        ctx.fillRect(x - rw * 0.35, topY, rw * 1.7, rh);
      }
      ctx.globalAlpha = 1;

      // Luminous shimmering aurora crest + high-frequency frost star glints
      ctx.beginPath();
      const crestPts = 40;
      for (let i = 0; i <= crestPts; i++) {
        const u = i / crestPts;
        const val = sampleArray(frame.bins, u * 0.9);
        const x = padX + u * drawW;
        const y = h - Math.max(4, (0.22 + val * 0.62) * h) + Math.sin(u * Math.PI * 4 + frame.time * 1.8) * 3;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = isL ? "rgb(14,132,199)" : "rgb(224,247,255)";
      ctx.globalAlpha = clampedAlpha * (isL ? 0.65 : 0.78);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = isL ? "rgb(208,132,0)" : "rgb(255,248,220)";
      ctx.globalAlpha = Math.min(1, clampedAlpha * (isL ? 0.95 : 1.1));
      for (let i = 1; i < ribbons; i += 3) {
        const u = i / ribbons;
        const val = sampleArray(frame.bins, u * 0.9);
        if (val < 0.38) continue;
        const sx = padX + u * drawW;
        const sy = Math.max(4, h - (0.26 + val * 0.62) * h);
        drawFourPointSparkle(ctx, sx, sy, 2.2 + val * 2.6 + frame.beatPulse * 1.2);
      }
      ctx.globalAlpha = 1;
      break;
    }
  }
}
