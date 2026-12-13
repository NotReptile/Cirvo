import { t } from "../i18n";
import type { EmojiLibrary, LibraryEmoji } from "../emojiPicker";
import { sessionMediaCache } from "../mediaCache";
import { uiContext } from "../state";
import type { PendingUpload } from "../types";
import { canWorkspace } from "./capabilities";
import { bindMotionImage } from "./motionImage";

export function channelEmojiLibrary(): EmojiLibrary {
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const destinations = uiContext.state.workspaces
    .filter((workspace) => canWorkspace("workspace.update", workspace.id))
    .map(({id, name}) => ({id, name}));
  const preferredWorkspaceId = uiContext.state.selectedWorkspaceId ?? undefined;
  const isCurrentSession = () => uiContext.httpClient === client && client.getTokens()?.sessionId === sessionId;
  const uploaded = new WeakMap<File, PendingUpload>();
  return {
    destinations,
    preferredWorkspaceId,
    load: async () => {
      const page = await client.get<{items: LibraryEmoji[]; destinations?: typeof destinations}>("/api/v1/emojis");
      if (!isCurrentSession()) return [];
      if (page.destinations) destinations.splice(0, destinations.length, ...page.destinations);
      return page.items ?? [];
    },
    create: async (file, workspaceId) => {
      if (!destinations.some((channel) => channel.id === workspaceId)) throw new Error(t("emoji.availableServer"));
      if (!isCurrentSession()) throw new Error(t("emoji.sessionChanged"));
      let upload = uploaded.get(file);
      if (!upload) {
        const prepared = await prepareEmojiFile(file);
        if (!isCurrentSession()) throw new Error(t("emoji.sessionChanged"));
        upload = await client.uploadFile<PendingUpload>("/api/v1/uploads", prepared);
        uploaded.set(file, upload);
      }
      if (!isCurrentSession()) throw new Error(t("emoji.sessionChanged"));
      return client.post<LibraryEmoji>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/emojis`, {mediaId: upload.id});
    },
    serverIcon: (id) => uiContext.state.workspaces.find(w => w.id === id)?.avatarMediaId,
    hydrate: hydrateChannelEmojis,
  };
}

async function prepareEmojiFile(file: File): Promise<File> {
  const limit = 2 * 1024 * 1024;
  if (file.type === "image/gif") {
    if (file.size > limit) throw new Error(t("emoji.gifLimit"));
    return file;
  }
  if (!["image/png", "image/jpeg"].includes(file.type)) throw new Error(t("emoji.formats"));
  const bitmap = await createImageBitmap(file);
  try {
    if (file.size <= limit && Math.max(bitmap.width, bitmap.height) <= 256) return file;
    const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("emoji.imageError"));
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.9));
    if (!blob) throw new Error(t("emoji.imageError"));
    return new File([blob], file.name, {type: blob.type});
  } finally {
    bitmap.close();
  }
}

export function hydrateChannelEmojis(fragment: ParentNode): void {
  const selector = "[data-emoji-media], [data-server-icon]";
  const targets = fragment instanceof HTMLElement && fragment.matches(selector)
    ? [fragment] : Array.from(fragment.querySelectorAll<HTMLElement>(selector));
  if (!targets.length) return;
  const images = sessionMediaCache(uiContext.httpClient);
  targets.forEach((slot) => {
    if (slot.querySelector("img")) return;
    const id = slot.dataset.serverIcon ?? slot.dataset.emojiMedia;
    if (!id) return;
    const server = !!slot.dataset.serverIcon;
    const url = server ? `/api/v1/media/${id}` : `/api/v1/emojis/${id}`;
    images.hydrate(slot, url, server ? "avatar" : "emoji", () =>
      id === (server ? slot.dataset.serverIcon : slot.dataset.emojiMedia),
    (media, cache) => {
      const img = document.createElement("img");
      img.alt = "";
      slot.replaceChildren(img);
      bindMotionImage(cache, img, media, server ? "server" : "content");
      if (slot.title === t("emoji.unavailable")) slot.removeAttribute("title");
    }, () => {
      slot.title = t("emoji.unavailable");
    });
  });
}
