import { t } from "../app/i18n";
import { icon } from "../app/icons";
import { escapeHtml } from "../app/util/html";
// K.5: Discord-like picker для screen-share. Если есть Tauri-side capture
// (`tauriScreenCapture.isAvailable()`), показываем собственный modal с
// thumbnail'ами окон и экранов через `screen_list_sources` Rust-команду,
// после выбора стартуем pipeline через `startCapture` (без getDisplayMedia,
// без браузерной плашки — K.9). Если Tauri недоступен (web-сборка,
// Firefox/Safari, ошибка плагина) — фоллбэк на стандартный
// `navigator.mediaDevices.getDisplayMedia` с системным picker'ом.
//
// Модуль работает по тому же self-contained DOM-паттерну, что и dialogs.ts —
// ему не нужен access к render()-циклу основного приложения.

import {
  isAvailable as isTauriCaptureAvailable,
  listSources,
  startCapture,
  stopCapture,
  updateNativeCapture,
  type ScreenSource
} from "./tauriScreenCapture";
import {
  DEFAULT_SCREEN_SHARE_OPTIONS,
  type ScreenShareOptions
} from "./screenShareTuning";
import {
  isAudioAvailable as isScreenAudioAvailable,
  startScreenAudio,
  stopScreenAudio
} from "./screenAudio";

export interface ScreenShareQuality {
  width: number;
  height: number;
  frameRate: number;
}

interface AcquireResult {
  stream: MediaStream;
  audioNotice?: string;
  // true если стрим пришёл из Tauri-pipeline (нужно явно stopCapture'нуть
  // при выключении screen-share); false если из getDisplayMedia (стрим
  // останавливается через track.stop() как раньше).
  fromTauri: boolean;
  // K.5(c): true если в stream добавлен audio-track системного звука
  // (WASAPI process loopback). При выключении нужно вызвать stopScreenAudio().
  hasSystemAudio: boolean;
}

interface PickerChoice {
  source: ScreenSource;
  includeAudio: boolean;
}

// The Cirvo picker provides its own capture indication. Browser capture keeps its system controls.
export async function acquireScreenShareStream(
  quality?: ScreenShareQuality,
  options: ScreenShareOptions = DEFAULT_SCREEN_SHARE_OPTIONS
): Promise<AcquireResult> {
  const desktop = await isTauriCaptureAvailable();
  if (!desktop || options.capture === "native") {
    return acquireDisplayMedia(quality, desktop && await isScreenAudioAvailable());
  }
  return acquireTauriCapture(quality);
}

export function isScreenShareCancelled(err: unknown): boolean {
  return err instanceof Error && ["AbortError", "NotAllowedError"].includes(err.name);
}

async function acquireTauriCapture(quality: ScreenShareQuality | undefined): Promise<AcquireResult> {
  const sources = await listSources();
  if (sources.length === 0) {
    throw new DOMException(t("share.noSources"), "NotFoundError");
  }
  const audioAvailable = await isScreenAudioAvailable();
  const picked = await chooseScreenSource(sources, audioAvailable);
  if (!picked) {
    throw new DOMException(t("share.cancelled"), "AbortError");
  }
  // The transport scales the native source to the selected preset. The
  // compatibility backend also uses that preset for its intermediate JPEG.
  const fps = quality?.frameRate ?? 15;
  const jpegQuality = quality ? presetToJpegQuality(quality.height) : 65;
  const stream = await startCapture(picked.source.id, fps, jpegQuality, picked.source);
  let hasSystemAudio = false;
  let audioNotice: string | undefined;
  if (picked.includeAudio) {
    try {
      const audioTrack = await startScreenAudio(picked.source.id, picked.source.pid);
      stream.addTrack(audioTrack);
      hasSystemAudio = true;
    } catch (err) {
      console.warn("[screen-share] system audio failed, продолжаем без него", err);
      audioNotice = t("share.audioUnavailable");
    }
  }
  const video = stream.getVideoTracks()[0];
  if (!video || video.readyState === "ended") {
    if (video) releaseScreenShare(video, stream.getAudioTracks()[0] ?? null);
    for (const track of stream.getTracks()) track.stop();
    throw new Error(t("share.closed"));
  }
  return { stream, fromTauri: true, hasSystemAudio, audioNotice };
}

// Останавливаем именно ресурсы этой демонстрации, включая нативный захват.
export function releaseScreenShare(video: MediaStreamTrack | null, audio: MediaStreamTrack | null): void {
  if (video) stopCapture(video);
  if (audio) void stopScreenAudio(audio);
}

export function watchScreenAudio(track: MediaStreamTrack, onLost: (notice: string) => void): void {
  const ended = () => onLost(t("share.audioLost"));
  if (track.readyState === "ended") ended();
  else track.addEventListener("ended", ended, { once: true });
}

function presetToJpegQuality(height: number): number {
  if (height <= 540) return 50;
  if (height <= 720) return 60;
  if (height <= 1080) return 70;
  return 80;
}

function captureConstraints(quality: ScreenShareQuality): MediaTrackConstraints {
  return {
    width: { ideal: quality.width, max: quality.width },
    height: { ideal: quality.height, max: quality.height },
    frameRate: { ideal: quality.frameRate, max: quality.frameRate }
  };
}

export async function updateScreenCaptureQuality(track: MediaStreamTrack, quality: ScreenShareQuality): Promise<void> {
  if (updateNativeCapture(track, quality.frameRate, presetToJpegQuality(quality.height))) return;
  await track.applyConstraints({ ...track.getConstraints(), ...captureConstraints(quality) });
}

async function acquireDisplayMedia(quality?: ScreenShareQuality, isolatedAudio = false): Promise<AcquireResult> {
  // frameRate: ideal просит нужный FPS, max не даёт драйверу захвата
  // выдавать лишнее (на 144 Гц мониторе иначе кодер получал бы 144 кадра/с).
  // cursor: курсор рисуется в кадре, а не отдельным слоем.
  const videoConstraints: MediaTrackConstraints & { cursor?: string } = quality
    ? {
        ...captureConstraints(quality),
        cursor: "always"
      }
    : {};
  const options = { video: videoConstraints, audio: isolatedAudio, systemAudio: "include",
    windowAudio: "exclude", surfaceSwitching: "exclude" } as DisplayMediaStreamOptions;
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  // Отметка в системном диалоге разрешает звук, но его дорожка может
  // содержать собеседников. Её нельзя отправлять даже при сбое WASAPI.
  const deviceTracks = stream.getAudioTracks();
  for (const track of deviceTracks) {
    stream.removeTrack(track);
    track.stop();
  }
  const monitor = stream.getVideoTracks()[0]?.getSettings().displaySurface === "monitor";
  if (isolatedAudio && monitor && deviceTracks.length) {
    try {
      stream.addTrack(await startScreenAudio("monitor"));
      return { stream, fromTauri: false, hasSystemAudio: true };
    } catch (err) {
      console.warn("[screen-share] isolated monitor audio unavailable", err);
    }
  }
  const audioNotice = isolatedAudio && !monitor
    ? t("share.windowAudio")
    : isolatedAudio && deviceTracks.length
      ? t("share.screenAudio")
      : undefined;
  return { stream, fromTauri: false, hasSystemAudio: false, audioNotice };
}

type Tab = "screen" | "window";

export function chooseScreenSource(sources: ScreenSource[], audioAvailable: boolean): Promise<PickerChoice | null> {
  return new Promise((resolve) => {
    const firstSource = sources.find((s) => s.kind === "screen") ?? sources[0];
    let tab: Tab = firstSource?.kind ?? "screen";
    let selectedId: string | null = firstSource?.id ?? null;
    let includeAudio = audioAvailable; // по умолчанию включено если доступно
    const previousFocus = document.activeElement;

    const host = document.createElement("div");
    host.className = "ssp-backdrop";
    document.body.appendChild(host);

    let finished = false;
    const finishPick = (id: string | null): void => {
      if (id === null) {
        finish(null);
        return;
      }
      const src = sources.find((s) => s.id === id);
      if (src) finish({ source: src, includeAudio });
    };
    const finish = (v: PickerChoice | null): void => {
      if (finished) return;
      finished = true;
      host.classList.add("dlg-fade-out");
      setTimeout(() => {
        host.remove();
        document.removeEventListener("keydown", onKey, true);
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
          previousFocus.focus();
        resolve(v);
      }, document.documentElement.hasAttribute("data-motion-paused") ? 0 : 120);
    };

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finishPick(null);
        return;
      }
      if (e.key === "Tab") {
        const controls = card.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)");
        const first = controls[0];
        const last = controls[controls.length - 1];
        const focused = document.activeElement;
        if (
          focused === card || !card.contains(focused) ||
          (e.shiftKey ? focused === first : focused === last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
        return;
      }
      if (e.target instanceof HTMLButtonElement && e.key.startsWith("Arrow")) {
        const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight";
        const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
        if (grid.contains(e.target)) {
          e.preventDefault();
          const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
          const tiles = Array.from(grid.querySelectorAll<HTMLButtonElement>(".ssp-source"));
          const delta = horizontal ? 1 : columns;
          tiles[tiles.indexOf(e.target) + (forward ? delta : -delta)]?.focus();
          return;
        }
        if (horizontal && e.target.matches(".ssp-tab")) {
          e.preventDefault();
          const target = tabs[forward ? 1 : 0];
          target.focus();
          target.click();
          return;
        }
      }
      if (e.key !== "Enter") return;
      if (e.target === card) {
        e.preventDefault();
        finishPick(selectedId);
      } else if (e.target instanceof HTMLButtonElement && grid.contains(e.target)) {
        e.preventDefault();
        finishPick(e.target.dataset.sourceId ?? null);
      }
    };

    const renderGrid = (): string => {
      const visible = sources.filter((s) => s.kind === tab);
      if (visible.length === 0) {
        return `<div class="ssp-empty">${t("share.emptyTab")}</div>`;
      }
      return visible
        .map(
          (s) => {
            const name = escapeHtml(s.kind === "screen" ? t("share.display", { name: s.name }) : s.name);
            const size = s.width > 0 && s.height > 0 ? Math.round(s.width) + " × " + Math.round(s.height) : "";
            return `
            <button type="button" class="ssp-source" data-source-id="${escapeHtml(s.id)}" aria-label="${name}">
              <div class="ssp-thumb">
                ${s.thumbnail ? `<img src="data:image/jpeg;base64,${escapeHtml(s.thumbnail)}" alt="" loading="lazy" decoding="async" draggable="false">` : icon(s.kind === "screen" ? "screen" : "panel", {size:28})}
                <span class="ssp-mark">${icon("check", {size:14})}</span>
              </div>
              <span class="ssp-name" data-tooltip="${name}" dir="auto">${name}</span>
              ${size ? `<small>${size}</small>` : ""}
            </button>`;
          }
        )
        .join("");
    };

    host.innerHTML = `
        <div class="ssp-card" role="dialog" aria-modal="true" aria-labelledby="ssp-title" tabindex="-1">
          <header class="ssp-header">
            <h2 id="ssp-title">${t("voice.screen.start")}</h2>
            <button type="button" class="ssp-close" aria-label="${t("common.close")}">${icon("x",{size:17})}</button>
          </header>
          <div class="ssp-tabs">
            <button type="button" class="ssp-tab" data-tab="screen">${icon("screen",{size:16})}${t("share.screens")}</button>
            <button type="button" class="ssp-tab" data-tab="window">${icon("panel",{size:16})}${t("share.windows")}</button>
          </div>
          <div class="ssp-grid"></div>
          ${audioAvailable
            ? `<label class="ssp-audio-toggle settings-check">
                 <input type="checkbox" id="ssp-audio" ${includeAudio ? "checked" : ""} />
                 <span>${t("share.sourceAudio")}</span>
               </label>`
            : ""}
          <footer class="ssp-footer">
            <button type="button" class="ssp-cancel ghost">${t("common.cancel")}</button>
            <button type="button" class="ssp-confirm primary">${icon("screen",{size:16})}${t("share.confirm")}</button>
          </footer>
        </div>
      `;
    const card = host.querySelector<HTMLElement>(".ssp-card")!;
    const grid = card.querySelector<HTMLElement>(".ssp-grid")!;
    const confirm = card.querySelector<HTMLButtonElement>(".ssp-confirm")!;
    const tabs = card.querySelectorAll<HTMLButtonElement>(".ssp-tab");
    const renderSelection = (): void => {
      for (const button of grid.querySelectorAll<HTMLButtonElement>(".ssp-source")) {
        const active = button.dataset.sourceId === selectedId;
        button.classList.toggle("selected", active);
        button.setAttribute("aria-pressed", String(active));
      }
      confirm.disabled = selectedId === null;
    };
    const renderTab = (): void => {
      for (const button of tabs) {
        const active = button.dataset.tab === tab;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      }
      grid.innerHTML = renderGrid();
      grid.scrollTop = 0;
      renderSelection();
    };

    card.querySelector<HTMLButtonElement>(".ssp-close")?.addEventListener("click", () => finishPick(null));
    card.querySelector<HTMLButtonElement>(".ssp-cancel")?.addEventListener("click", () => finishPick(null));
    confirm.addEventListener("click", () => finishPick(selectedId));
    card.querySelector<HTMLInputElement>("#ssp-audio")?.addEventListener("change", (e) => {
      includeAudio = (e.currentTarget as HTMLInputElement).checked;
    });
    for (const button of tabs) {
      button.addEventListener("click", () => {
        const nextTab = button.dataset.tab as Tab;
        if (nextTab === tab) return;
        tab = nextTab;
        selectedId = sources.find((s) => s.kind === tab)?.id ?? null;
        renderTab();
      });
    }
    grid.addEventListener("click", (e) => {
      const source = (e.target as Element).closest<HTMLButtonElement>(".ssp-source");
      if (!source) return;
      selectedId = source.dataset.sourceId ?? null;
      renderSelection();
    });
    grid.addEventListener("dblclick", (e) => {
      const source = (e.target as Element).closest<HTMLButtonElement>(".ssp-source");
      if (source) finishPick(source.dataset.sourceId ?? null);
    });
    host.addEventListener("click", (e) => {
      if (e.target === host) finishPick(null);
    });

    renderTab();
    document.addEventListener("keydown", onKey, true);
    card.focus();
  });
}
