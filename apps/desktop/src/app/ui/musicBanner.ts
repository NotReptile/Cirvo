export const MUSIC_BANNERS = ["vinyl", "orbit", "spectrum", "wave"] as const;
export type MusicBotBanner = (typeof MUSIC_BANNERS)[number];
export const DEFAULT_MUSIC_BANNER: MusicBotBanner = "vinyl";

export function bannerOrDefault(value?: string): MusicBotBanner {
  return MUSIC_BANNERS.find(option => option === value) ?? DEFAULT_MUSIC_BANNER;
}

// Each artwork has a still path as well as an optional live path. The path
// topology stays fixed so the browser can smooth the meter's 100 ms updates.
const width = 640;
const center = 120;
const bands = 20;
const points = 40;
const bins = new Float32Array(256);

function bars(level: (band: number) => number): string {
  let d = "";
  for (let i = 0; i < bands; i++) {
    const height = 4 + Math.round(92 * level(i));
    const x = 27.5 + 15 * i;
    d += `M${x} ${center - height}V${center + height}M${width - x} ${center - height}V${center + height}`;
  }
  return d;
}

function wave(point: (i: number) => number): string {
  const step = width / points;
  let y = center + Math.round(point(0));
  let d = `M0 ${y}`;
  for (let i = 1; i <= points; i++) {
    const next = center + Math.round(point(i));
    d += `Q${(i - 1) * step} ${y} ${(i - 0.5) * step} ${(y + next) / 2}`;
    y = next;
  }
  return d + `T${width} ${y}`;
}

const stillBars = bars(i => 0.13 + 0.75 * Math.abs(Math.sin(i * 0.42) * Math.cos(i * 0.81)));
const stillWave = wave(i => 85 * Math.sin(i * 0.42 - 0.9) * Math.sin(i * 0.24));

export function isReactiveMusicBanner(banner: MusicBotBanner): boolean {
  return banner === "spectrum" || banner === "wave";
}

export function musicGeometry(banner: MusicBotBanner): string {
  if (!isReactiveMusicBanner(banner)) return "";
  const d = banner === "wave" ? stillWave : stillBars;
  return `<svg class="music-scope" viewBox="0 0 ${width} ${2 * center}" preserveAspectRatio="none">
    ${banner === "wave" ? `<path class="music-echo" transform="translate(0 196) scale(1 -.63)" d="${d}"/>` : ""}
    <path d="${d}"/>
  </svg>`;
}

function spectrum(analyser: AnalyserNode): string {
  // Increasing bandwidth keeps bass and midrange distinct with a 512-point FFT.
  analyser.getFloatFrequencyData(bins);
  let start = 1;
  return bars(i => {
    const end = Math.min(bins.length, Math.max(start + 1, Math.round(2 ** ((i + 1) * 0.38))));
    let peak = -80;
    for (; start < end; start++) peak = Math.max(peak, bins[start]);
    return Math.min(1, (peak + 80) / 74);
  });
}

function waveform(samples: Float32Array): string {
  // Smooth short sections of the real time-domain signal, preserving sign.
  return wave(i => {
    const start = Math.round(i / points * (samples.length - 8));
    let sum = 0;
    for (let j = start; j < start + 8; j++) sum += samples[j];
    return 102 * Math.tanh(sum * 0.44);
  });
}

export function resetMusicBanners(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>(".music-banner[data-playing]")) {
    el.removeAttribute("data-playing");
    el.style.removeProperty("--music-path");
  }
}

// The existing speaking meter supplies both the analyser and the samples.
// Never connect to the playback path, run a second timer or read FFT data for
// a hidden banner. A profile and its tile share one sample.
export function paintMusicBanners(
  root: ParentNode, channelId: string, analyser: AnalyserNode, samples: Float32Array,
): void {
  if (document.documentElement.hasAttribute("data-motion-paused")) return;
  const visible = root.querySelectorAll<HTMLElement>(`.music-banner[data-music-channel="${CSS.escape(channelId)}"][data-motion-playing]`);
  if (!visible.length) return;
  const path = visible[0].dataset.musicBanner === "spectrum" ? spectrum(analyser) : waveform(samples);
  for (const el of visible) {
    el.style.setProperty("--music-path", `path("${path}")`);
    el.toggleAttribute("data-playing", true);
  }
}
