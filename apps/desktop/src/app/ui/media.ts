import { t } from "../i18n";
import { forgetMotion, refreshProfileMotion, watchMotion } from "../motion";
import { bindEvent } from "../dom";
import { sessionMediaCache } from "../mediaCache";
import { uiContext } from "../state";
import { openImageLightbox } from "./messageView";
import { hydrateChannelEmojis } from "./channelEmojis";
import { bindMotionImage } from "./motionImage";

export function hydrateMedia(fragment: ParentNode): void {
  hydrateChannelEmojis(fragment);
  refreshProfileMotion(fragment);
  const images = sessionMediaCache(uiContext.httpClient);
  fragment.querySelectorAll<HTMLDivElement>(".attach-image").forEach((slot) => {
    const path = slot.dataset.mediaUrl;
    if (!path) return;
    bindEvent(slot, "click", () => openImageLightbox(slot), "attachment-lightbox");
    if (slot.querySelector("img")) return;
    images.hydrate(slot, path, "preview", () => slot.dataset.mediaUrl === path, (media, cache) => {
      const img = document.createElement("img");
      img.alt = "";
      slot.replaceChildren(img);
      bindMotionImage(cache, img, media, "content");
    }, () => {
      const loader = slot.querySelector(".attach-image-loader");
      if (loader) loader.textContent = t("chat.ui.loadFailed");
    });
  });

  fragment.querySelectorAll<HTMLElement>(".avatar-pic.has-media, .ws-rail-icon[data-avatar-media]").forEach((slot) => {
    const mediaId = slot.dataset.avatarMedia;
    if (!mediaId || slot.querySelector("img")) return;
    const path = `/api/v1/media/${mediaId}`;
    images.hydrate(slot, path, "avatar", () => slot.dataset.avatarMedia === mediaId, (media, cache) => {
      const rail = slot.matches(".ws-rail-icon");
      const img = document.createElement("img");
      img.className = rail ? "ws-rail-img" : "avatar-img";
      img.alt = "";
      slot.prepend(img);
      bindMotionImage(cache, img, media, rail ? "server" : "profile");
    });
  });

  fragment.querySelectorAll<HTMLElement>("[data-banner-media]").forEach((slot) => {
    const mediaId = slot.dataset.bannerMedia;
    if (!mediaId || slot.dataset.bannerLoaded === mediaId) return;
    const path = `/api/v1/media/${mediaId}`;
    images.hydrate(slot, path, "banner", () => slot.dataset.bannerMedia === mediaId, (media, cache) => {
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
      slot.style.backgroundSize = "cover";
      slot.style.backgroundPosition = "center";
      slot.dataset.bannerLoaded = mediaId;
    });
  });
}
