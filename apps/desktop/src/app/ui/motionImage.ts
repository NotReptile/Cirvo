import type { CachedMedia, MediaCache } from "../mediaCache";
import { watchMotion, type MotionKind } from "../motion";

export function bindMotionImage(
  cache: MediaCache, img: HTMLImageElement, media: CachedMedia, kind: MotionKind,
): void {
  const [src, still] = cache.bind(img, media.still ? [media.image, media.still] : [media.image], () => {
    img.remove();
  });
  if (!still) {
    img.src = src;
    return;
  }
  img.src = still;
  watchMotion(img, kind, play => {
    const url = play ? src : still;
    if (img.src !== url) img.src = url;
  });
}
