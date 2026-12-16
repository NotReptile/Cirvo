import { isApiError } from "../../network/httpClient";
import { MediaCache, sessionMediaCache, type CachedMedia } from "../mediaCache";
import type { uiContext } from "../state";
import type { PendingUpload } from "../types";
import { bindMotionImage } from "./motionImage";
import { profileCopy } from "./profileSettingsCopy";

type Kind = "avatar" | "banner" | "voiceCard";

// Staged images never enter the shared session cache before the server
// confirms the update. A failed PUT can reuse the previous upload ID.
export class StagedImage {
  private uploadId?: string;

  private constructor(
    private file: File,
    private kind: Kind,
    private cache: MediaCache,
    private preview: CachedMedia,
  ) {}

  static async prepare(file: File, kind: Kind): Promise<StagedImage> {
    const cache = new MediaCache({ getBlob: async () => file });
    try {
      const preview = await cache.load(kind, kind, file);
      if (preview.image === file && !preview.still) {
        const bitmap = await createImageBitmap(file);
        bitmap.close();
      }
      return new StagedImage(file, kind, cache, preview);
    } catch {
      cache.clear();
      throw new Error(profileCopy().invalidImage);
    }
  }

  attach(slot: HTMLElement): void {
    if (slot.querySelector("[data-profile-local]")) return;
    const img = document.createElement("img");
    img.alt = "";
    img.dataset.profileLocal = slot.classList.contains("voice-card-banner") ? "voiceCard" : this.kind;
    img.className = this.kind === "avatar" ? "avatar-img" : "profile-local-banner";
    slot.prepend(img);
    bindMotionImage(this.cache, img, this.preview, "profile");
  }

  dispose(): void { this.cache.clear(); }

  // Several images can be committed together by one settings request.
  async upload(client: typeof uiContext.httpClient, active: () => boolean): Promise<string | undefined> {
    if (!active()) return;
    if (!this.uploadId) {
      const upload = await client.uploadFile<PendingUpload>("/api/v1/uploads", this.file);
      if (!active()) return;
      this.uploadId = upload.id;
    }
    return this.uploadId;
  }

  async publish<T>(
    client: typeof uiContext.httpClient, path: string, active: () => boolean,
    body: (mediaId: string) => Record<string, string> = mediaId => ({ mediaId }),
  ): Promise<T | undefined> {
    const mediaId = await this.upload(client, active);
    if (!mediaId || !active()) return;
    try {
      const updated = await client.put<T>(path, body(mediaId));
      if (!active()) return;
      await sessionMediaCache(client).load(`/api/v1/media/${mediaId}`, this.kind, this.file).catch(() => undefined);
      return updated;
    } catch (error) {
      if (isApiError(error) && error.status === 404) this.uploadId = undefined;
      throw error;
    }
  }
}
