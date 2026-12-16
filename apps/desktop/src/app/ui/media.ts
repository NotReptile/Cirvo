import { t } from "../i18n";
import { refreshProfileMotion } from "../motion";
import { hydrateBackground } from "./mediaBackground";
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

  fragment.querySelectorAll<HTMLElement>("[data-banner-media]").forEach(hydrateBackground);
}
