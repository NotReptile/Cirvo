import { uiContext } from "../state";
import type { AssistantArtwork } from "../types";
import { escapeHtml } from "../util/html";
import { hydrateBackground } from "./mediaBackground";

export const ASSISTANT_BANNERS = ["valley", "aurora"] as const;
type Bot = "assistant" | "music";
type Art = { scope: string; avatar?: string; preset?: string; banner?: string };
const active: Partial<Record<Bot, Art>> = {};

function scope(): string {
  return JSON.stringify([uiContext.httpClient.baseUrl, uiContext.state.me?.id]);
}

function current(bot: Bot): Art | undefined {
  const saved = active[bot];
  return saved && saved.scope === scope() ? saved : undefined;
}

export function mediaAttribute(mediaId?: string): string {
  return mediaId ? ` data-banner-media="${escapeHtml(mediaId)}"` : "";
}

export function botAvatarAttrs(bot: Bot): string {
  return mediaAttribute(current(bot)?.avatar);
}

export function botBannerMedia(bot: Bot): string | undefined {
  return current(bot)?.banner;
}

// Already mounted chat rows may outlive a settings update. Rebind the media
// without replacing message content, scrolling the chat or touching drafts.
function refreshBackground(slot: HTMLElement, mediaId?: string): void {
  if ((slot.dataset.bannerMedia || "") === (mediaId || "")) return;
  slot.style.removeProperty("background-image");
  delete slot.dataset.bannerLoaded;
  if (mediaId) {
    slot.dataset.bannerMedia = mediaId;
    hydrateBackground(slot);
  } else delete slot.dataset.bannerMedia;
}

export function setBotArtwork(bot: Bot, avatar?: string, banner?: string, preset?: string): void {
  const previous = current(bot);
  active[bot] = { scope: scope(), avatar, banner, preset };
  // Keep the landscape in existing replies in sync. A custom GIF only
  // belongs in the profile, never repeat it for every answer in the feed.
  if (bot === "assistant") {
    const landscape = assistantPreset(preset);
    if (uiContext.rootEl.dataset.assistantLandscape !== landscape) uiContext.rootEl.dataset.assistantLandscape = landscape;
  }
  if (previous?.avatar !== avatar) {
    uiContext.rootEl.querySelectorAll<HTMLElement>(`.${bot}-avatar:not([data-art-preview])`)
      .forEach(slot => refreshBackground(slot, avatar));
  }
  if (bot === "assistant" && (previous?.banner !== banner || previous?.preset !== preset)) {
    const slot = uiContext.rootEl.querySelector<HTMLElement>(".assistant-profile [data-assistant-banner]");
    if (slot) {
      slot.dataset.assistantBanner = assistantPreset(preset);
      refreshBackground(slot, banner);
    }
  }
}

function assistantPreset(value?: string) {
  return value === "aurora" ? "aurora" : "valley";
}

export function renderAssistantBanner(preview?: AssistantArtwork): string {
  const saved = current("assistant");
  const preset = assistantPreset(preview ? preview.assistantBanner : saved?.preset);
  const media = preview ? preview.assistantBannerMediaId : saved?.banner;
  return `<span class="assistant-banner" aria-hidden="true" data-assistant-banner="${preset}"${mediaAttribute(media)}></span>`;
}
