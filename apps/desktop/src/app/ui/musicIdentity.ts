import { uiContext } from "../state";
import { queueRender } from "../runtime";
import { escapeHtml } from "../util/html";
import { DEFAULT_MUSIC_BANNER, bannerOrDefault, isReactiveMusicBanner, musicGeometry, type MusicBotBanner } from "./musicBanner";
import "./musicBanner.css";

export const DEFAULT_MUSIC_NAME = "Lyra";
let configured: { server: string; name: string } | undefined;

let artwork: { server: string; banner: MusicBotBanner } | undefined;

export function musicBotBanner(): MusicBotBanner {
  return artwork && artwork.server === uiContext.httpClient.baseUrl ? artwork.banner : DEFAULT_MUSIC_BANNER;
}

export function setMusicBotBanner(value?: string): void {
  const banner = bannerOrDefault(value);
  const previous = musicBotBanner();
  artwork = value ? { server: uiContext.httpClient.baseUrl, banner } : undefined;
  if (previous === banner) return;
  if (uiContext.rootEl.querySelector(".music-tile")) queueRender("voice");
  if (uiContext.rootEl.querySelector(".music-profile")) queueRender("modal");
}

// Without a channel, the settings preview is always a still.
export function renderMusicBanner(value?: string, channelId?: string): string {
  const banner = bannerOrDefault(value);
  const live = channelId && isReactiveMusicBanner(banner)
    ? ` data-music-channel="${escapeHtml(channelId)}"` : "";
  return `<span aria-hidden="true" class="music-banner" data-music-banner="${banner}"${live}>${musicGeometry(banner)}</span>`;
}

export function setMusicBotName(value?: string): void {
  const name = value?.trim();
  configured = name ? { server: uiContext.httpClient.baseUrl, name } : undefined;
  if (name) {
    for (const label of uiContext.rootEl.querySelectorAll<HTMLElement>("[data-music-name]")) {
      label.textContent = name;
    }
  }
}

export function musicBotName(displayName?: string): string {
  if (configured && configured.server === uiContext.httpClient.baseUrl) return configured.name;
  const label = displayName?.trim();
  // Older instances supplied a translated role as the display name.
  return label && !/^(?:музыкальный бот|music bot|music)$/i.test(label) ? label : DEFAULT_MUSIC_NAME;
}

export function musicAvatar(size: number, profile = false): string {
  return `<span aria-hidden="true" class="avatar-pic music-avatar${profile ? " user-profile-avatar" : ""}" style="width:${size}px;height:${size}px"></span>`;
}
