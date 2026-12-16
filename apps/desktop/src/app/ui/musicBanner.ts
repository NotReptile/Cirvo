// Preset IDs are persisted by the server, including on earlier clients.
export const MUSIC_BANNERS = ["vinyl", "orbit", "spectrum", "wave"] as const;
export type MusicBotBanner = (typeof MUSIC_BANNERS)[number];
export const DEFAULT_MUSIC_BANNER: MusicBotBanner = "vinyl";

export function bannerOrDefault(value?: string): MusicBotBanner {
  return MUSIC_BANNERS.find(option => option === value) ?? DEFAULT_MUSIC_BANNER;
}

export function isReactiveMusicBanner(banner: MusicBotBanner): boolean {
  return banner === "spectrum" || banner === "wave";
}

// Illuminate the existing illustration. Each layer has the cover crop of its
// backdrop, even when the profile header is much wider than the call tile.
export function musicLighting(banner: MusicBotBanner): string {
  return isReactiveMusicBanner(banner)
    ? '<span class="music-light music-low"></span><span class="music-light music-mid"></span><span class="music-light music-high"></span>'
    : "";
}

const bins = new Float32Array(256);
const bands = ["--music-low", "--music-mid", "--music-high"] as const;
// Keep quiet bands from amplifying the noise floor. Treble usually carries
// less energy, so the existing glint can pick up subtle high notes.
const floor = [0.00012, 0.00008, 0.00001];
const envelopes = new WeakMap<AnalyserNode, { time: number; peaks: number[] }>();

// Integrate energy across stable bands. The analyser smooths between reads
// and the CSS layers interpolate the resulting light at the display rate.
function lightLevels(analyser: AnalyserNode): string[] {
  analyser.getFloatFrequencyData(bins);
  const step = analyser.context.sampleRate / analyser.fftSize;
  let bass = 0, mid = 0, treble = 0;
  for (let i = 1; i < bins.length && i * step <= 14000; i++) {
    const power = 10 ** (bins[i] / 10);
    if (i * step < 280) bass += power;
    else if (i * step < 2400) mid += power;
    else treble += power;
  }
  // Follow each track's recent peaks so a loud mix still has dynamic range.
  // The audio clock advances even if no banner was visible for a while.
  const now = analyser.context.currentTime;
  const envelope = envelopes.get(analyser) ?? { time: now, peaks: [0, 0, 0] };
  const decay = Math.exp((envelope.time - now) / 1.8);
  envelope.time = now;
  envelopes.set(analyser, envelope);
  return [bass, mid, treble].map((value, i) => {
    const peak = envelope.peaks[i] = Math.max(value, envelope.peaks[i] * decay);
    return (value / (peak + floor[i])).toFixed(3);
  });
}

export function resetMusicBanners(root: ParentNode): void {
  for (const el of root.querySelectorAll<HTMLElement>(".music-banner[data-playing]")) {
    el.removeAttribute("data-playing");
    for (const band of bands) el.style.removeProperty(band);
  }
}

// A profile and its tile share one sample. No additional timer, audio graph
// or spectrum work when the app is in the background or the banner is hidden.
export function paintMusicBanners(root: ParentNode, channelId: string, analyser: AnalyserNode): void {
  if (document.documentElement.hasAttribute("data-motion-paused")) return;
  const visible = root.querySelectorAll<HTMLElement>(`.music-banner[data-music-channel="${CSS.escape(channelId)}"][data-motion-playing]`);
  if (!visible.length) return;
  const levels = lightLevels(analyser);
  for (const el of visible) {
    bands.forEach((name, i) => el.style.setProperty(name, levels[i]));
    el.toggleAttribute("data-playing", true);
  }
}
