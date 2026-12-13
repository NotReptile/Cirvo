import { t } from "../i18n";

// Only disconnect the local player. The sender and PiP keep the original tracks.
const previews = new WeakMap<HTMLVideoElement, MediaStream>();
let listening = false;
let blurred = false;

export function previewNotice(screen = true): string {
  return `<span class="voice-preview-paused" hidden>
    ${screen ? `<strong>${t("voice.stage.share_continues")}</strong>` : ""}
    <span>${t("voice.stage.preview_paused")}</span>
  </span>`;
}

function syncPreview(video: HTMLVideoElement): void {
  const stream = previews.get(video);
  const paused = !!stream && (document.hidden || blurred);
  const notice = video.parentElement?.querySelector<HTMLElement>(".voice-preview-paused");
  if (notice) notice.hidden = !paused;
  video.autoplay = !paused;
  const source = paused ? null : stream ?? null;
  if (paused && !video.paused) video.pause();
  if (video.srcObject !== source) video.srcObject = source;
  if (source && video.paused) void video.play().catch(() => {});
}

export function bindLocalPreview(video: HTMLVideoElement, stream: MediaStream | null): void {
  if (!listening) {
    listening = true;
    blurred = !document.hasFocus();
    const update = (lostFocus: boolean) => {
      blurred = lostFocus;
      for (const player of document.querySelectorAll<HTMLVideoElement>("video[data-local-preview]")) {
        syncPreview(player);
      }
    };
    window.addEventListener("blur", () => update(true));
    window.addEventListener("focus", () => update(false));
    document.addEventListener("visibilitychange", () => update(!document.hasFocus()));
  }
  video.dataset.localPreview = "";
  if (stream) previews.set(video, stream);
  else previews.delete(video);
  syncPreview(video);
}
