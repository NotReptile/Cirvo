import type { HttpClient } from "../network/httpClient";

export const MEDIA_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 256;
const thumbnailEdge = { avatar: 192, emoji: 128, preview: 768, banner: 960, voiceCard: 1280 } as const;
export type MediaVariant = keyof typeof thumbnailEdge | "original";

export interface CachedMedia {
  image: Blob;
  still?: Blob;
}

interface SourceRequest {
  blob: Promise<Blob>;
  users: number;
}

interface BoundMedia {
  blobs: Blob[];
  onClear?: () => void;
  matches?: () => boolean;
}

export class MediaCache {
  private entries = new Map<string, CachedMedia>();
  private cachedBlobs = new Map<Blob, number>();
  private pending = new Map<string, Promise<CachedMedia>>();
  private sources = new Map<string, SourceRequest>();
  private loading = new WeakMap<Element, { key: string }>();
  private bytes = 0;
  private active = true;
  private bindings = new Map<Element, BoundMedia>();
  private urls = new Map<Blob, { url: string; users: number }>();
  private observer: MutationObserver | undefined;

  constructor(
    private readonly client: Pick<HttpClient, "getBlob">,
    private readonly byteLimit = MEDIA_CACHE_BYTES,
  ) {}

  get isActive(): boolean {
    return this.active;
  }

  load(path: string, variant: MediaVariant, uploaded?: Blob): Promise<CachedMedia> {
    if (!this.active) return Promise.reject(new DOMException("Media session ended", "AbortError"));
    const key = variant + ":" + path;
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return Promise.resolve(cached);
    }
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;

    let source = this.sources.get(path);
    if (!source) {
      const known = uploaded ?? this.entries.get("original:" + path)?.image;
      source = { blob: known ? Promise.resolve(known) : this.client.getBlob(path), users: 0 };
      this.sources.set(path, source);
    }
    source.users++;
    const shared = source;
    const request = shared.blob.then(async (blob) => {
      if (!this.active) throw new DOMException("Media session ended", "AbortError");
      const media = await prepareMedia(blob, variant);
      if (!this.active) throw new DOMException("Media session ended", "AbortError");
      this.remember(key, media);
      return media;
    }).finally(() => {
      this.pending.delete(key);
      if (--shared.users === 0) this.sources.delete(path);
    });
    this.pending.set(key, request);
    return request;
  }

  hydrate(
    slot: HTMLElement,
    path: string,
    variant: MediaVariant,
    matches: () => boolean,
    apply: (media: CachedMedia, cache: MediaCache) => void,
    fail?: () => void,
  ): void {
    const key = variant + ":" + path;
    if (this.loading.get(slot)?.key === key) return;
    const request = { key };
    this.loading.set(slot, request);
    const current = () => this.active && slot.isConnected && matches() && this.loading.get(slot) === request;
    void this.load(path, variant).then((media) => {
      if (current()) apply(media, this);
    }).catch(() => {
      if (current()) fail?.();
    }).finally(() => {
      if (this.loading.get(slot) === request) this.loading.delete(slot);
    });
  }

  private remember(key: string, media: CachedMedia): void {
    const size = media.image.size + (media.still?.size ?? 0);
    if (size > this.byteLimit) return;
    this.entries.set(key, media);
    for (const blob of mediaBlobs(media)) {
      this.cachedBlobs.set(blob, (this.cachedBlobs.get(blob) ?? 0) + 1);
    }
    this.bytes += size;
    while (this.bytes > this.byteLimit || this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      const [oldKey, oldMedia] = oldest;
      this.entries.delete(oldKey);
      for (const blob of mediaBlobs(oldMedia)) {
        const remaining = this.cachedBlobs.get(blob)! - 1;
        if (remaining > 0) this.cachedBlobs.set(blob, remaining);
        else this.cachedBlobs.delete(blob);
        this.bytes -= blob.size;
        this.releaseUnusedUrl(blob);
      }
    }
  }

  // Retain a URL while its Blob is cached or displayed by at least one node.
  bind(owner: Element, blobs: Blob[], onClear?: () => void, matches?: () => boolean): string[] {
    if (!this.active) throw new DOMException("Media session ended", "AbortError");
    const urls = blobs.map((blob) => {
      let entry = this.urls.get(blob);
      if (!entry) {
        entry = { url: URL.createObjectURL(blob), users: 0 };
        this.urls.set(blob, entry);
      }
      entry.users++;
      return entry.url;
    });
    this.unbind(owner);
    this.bindings.set(owner, { blobs, onClear, matches });
    if (!this.observer) {
      this.observer = new MutationObserver((changes) => {
        if (!changes.some((change) => change.removedNodes.length || change.type === "attributes")) return;
        for (const [element, binding] of this.bindings) {
          if (!element.isConnected) this.unbind(element);
          else if (binding.matches?.() === false) {
            this.unbind(element);
            binding.onClear?.();
          }
        }
        if (!this.bindings.size) {
          this.observer?.disconnect();
          this.observer = undefined;
        }
      });
      this.observer.observe(document, {
        childList: true,
        subtree: true,
        attributeFilter: ["data-banner-media"],
      });
    }
    return urls;
  }

  boundImage(owner: Element): CachedMedia | undefined {
    const blobs = this.bindings.get(owner)?.blobs;
    return blobs?.[0] ? { image: blobs[0], still: blobs[1] } : undefined;
  }

  private unbind(owner: Element): void {
    const binding = this.bindings.get(owner);
    if (!binding) return;
    this.bindings.delete(owner);
    for (const blob of binding.blobs) {
      const entry = this.urls.get(blob);
      if (!entry) continue;
      entry.users--;
      this.releaseUnusedUrl(blob);
    }
  }

  private releaseUnusedUrl(blob: Blob): void {
    const entry = this.urls.get(blob);
    if (!entry || entry.users !== 0 || this.cachedBlobs.has(blob)) return;
    URL.revokeObjectURL(entry.url);
    this.urls.delete(blob);
  }

  clear(): void {
    this.active = false;
    this.entries.clear();
    this.cachedBlobs.clear();
    this.pending.clear();
    this.sources.clear();
    this.bytes = 0;
    this.observer?.disconnect();
    this.observer = undefined;
    for (const [owner, binding] of this.bindings) {
      this.unbind(owner);
      if (owner.isConnected) binding.onClear?.();
    }
    for (const blob of this.urls.keys()) this.releaseUnusedUrl(blob);
  }
}

let observedClient: HttpClient | undefined;
let unsubscribe: (() => void) | undefined;
let sessionId: string | undefined;
let cache: MediaCache;

export function sessionMediaCache(client: HttpClient): MediaCache {
  if (observedClient !== client) {
    unsubscribe?.();
    cache?.clear();
    observedClient = client;
    cache = new MediaCache(client);
    sessionId = client.getTokens()?.sessionId;
    unsubscribe = client.onTokensChanged((tokens) => {
      const next = tokens?.sessionId;
      if (next === sessionId) return;
      sessionId = next;
      cache.clear();
      cache = new MediaCache(client);
    });
  }
  return cache;
}

function mediaBlobs(media: CachedMedia): Blob[] {
  return media.still ? [media.image, media.still] : [media.image];
}

async function prepareMedia(blob: Blob, variant: MediaVariant): Promise<CachedMedia> {
  // A participant card can stay visible for hours. Always prepare a still
  // for smart playback. Never fall back to a looping original on failure.
  if (variant === "voiceCard") {
    const animated = await isAnimated(blob);
    const flatten = animated || !["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(blob.type);
    const resized = await resizeImage(blob, thumbnailEdge.voiceCard, flatten);
    if (flatten && !resized) throw new Error("Could not render a static banner");
    return animated ? { image: blob, still: resized } : { image: resized ?? blob };
  }
  try {
    const animated = await isAnimated(blob);
    if (animated) {
      const still = await resizeImage(blob, thumbnailEdge[variant === "original" ? "preview" : variant], true);
      return { image: blob, still };
    }
    if (variant === "original") return { image: blob };
    if (!["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(blob.type)) return { image: blob };
    return { image: (await resizeImage(blob, thumbnailEdge[variant], false)) ?? blob };
  } catch {
    return { image: blob };
  }
}

export async function isAnimated(blob: Blob): Promise<boolean> {
  if (blob.type === "image/gif" || blob.type === "image/apng") return true;
  if (blob.type === "image/webp") {
    const header = new Uint8Array(await blob.slice(12, 21).arrayBuffer());
    return header.length === 9 && String.fromCharCode(...header.subarray(0, 4)) === "VP8X" &&
      (header[8] & 0x02) !== 0;
  }
  if (blob.type !== "image/png") return false;
  const header = new DataView(await blob.slice(0, 64 * 1024).arrayBuffer());
  for (let offset = 8; offset + 8 <= header.byteLength;) {
    const kind = header.getUint32(offset + 4);
    if (kind === 0x6163544c) return true; // acTL, до первого IDAT
    if (kind === 0x49444154) return false; // IDAT
    offset += 12 + header.getUint32(offset);
  }
  // With unusually large metadata, preserve the original to avoid flattening APNG.
  return true;
}

async function resizeImage(blob: Blob, edge: number, still: boolean): Promise<Blob | undefined> {
  const bitmap = await createImageBitmap(blob);
  try {
    const ratio = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    if (!still && ratio === 1) return undefined;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return (await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, still ? "image/png" : "image/webp", 0.88);
    })) ?? undefined;
  } finally {
    bitmap.close();
  }
}
