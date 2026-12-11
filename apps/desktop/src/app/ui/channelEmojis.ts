import { t } from "../i18n";
import type { EmojiLibrary, LibraryEmoji } from "../emojiPicker";
import { mediaBlobCache } from "../mediaCache";
import { uiContext } from "../state";
import type { PendingUpload } from "../types";
import { canWorkspace } from "./capabilities";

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

const pendingEmojiImages = new Map<string, Promise<string>>();
export function hydrateChannelEmojis(fragment: ParentNode): void {
  const targets = fragment instanceof HTMLElement && fragment.matches("[data-emoji-media], [data-server-icon]")
    ? [fragment] : Array.from(fragment.querySelectorAll<HTMLElement>("[data-emoji-media], [data-server-icon]"));
  if (!targets.length) return;
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  targets.forEach((slot) => {
    if (slot.querySelector("img") || slot.dataset.emojiLoading) return;
    const url = slot.dataset.serverIcon ? `/api/v1/media/${slot.dataset.serverIcon}` : `/api/v1/emojis/${slot.dataset.emojiMedia}`;
    const apply = (src: string) => {
      if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId || !slot.isConnected) return;
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      slot.replaceChildren(img);
    };
    const cached = mediaBlobCache.get(url);
    if (cached) {
      apply(cached);
      return;
    }
    const key = `${sessionId}:${url}`;
    let request = pendingEmojiImages.get(key);
    if (!request) {
      request = client.getBlob(url).then((blob) => {
        if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId) return "";
        const src = URL.createObjectURL(blob);
        mediaBlobCache.set(url, src);
        return src;
      }).finally(() => pendingEmojiImages.delete(key));
      pendingEmojiImages.set(key, request);
    }
    slot.dataset.emojiLoading = "true";
    void request.then((src) => { if (src) apply(src); }).catch(() => {
      slot.title = t("emoji.unavailable");
    }).finally(() => { delete slot.dataset.emojiLoading; });
  });
}
