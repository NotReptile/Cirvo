import { forgetMotion, watchMotion } from "../motion";
import { sessionMediaCache } from "../mediaCache";
import { uiContext } from "../state";

export function hydrateBackground(slot: HTMLElement): void {
  const mediaId = slot.dataset.bannerMedia;
  if (!mediaId || slot.dataset.bannerLoaded === mediaId) return;
  const path = `/api/v1/media/${encodeURIComponent(mediaId)}`;
  const variant = slot.matches(".assistant-avatar, .music-avatar") ? "avatar"
    : slot.classList.contains("voice-card-banner") ? "voiceCard" : "banner";
  sessionMediaCache(uiContext.httpClient).hydrate(slot, path, variant, () => slot.dataset.bannerMedia === mediaId, (media, cache) => {
    const [src, still] = cache.bind(slot, media.still ? [media.image, media.still] : [media.image], () => {
      forgetMotion(slot);
      if (slot.dataset.bannerLoaded !== mediaId) return;
      slot.style.removeProperty("background-image");
      delete slot.dataset.bannerLoaded;
    }, () => slot.dataset.bannerMedia === mediaId);
    const paint = (play: boolean) => {
      const url = play || !still ? src : still;
      if (slot.style.backgroundImage !== `url("${url}")`) slot.style.backgroundImage = `url("${url}")`;
    };
    if (still) watchMotion(slot, "profile", paint);
    else { forgetMotion(slot); paint(true); }
    slot.dataset.bannerLoaded = mediaId;
  });
}
