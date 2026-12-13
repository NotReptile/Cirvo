import { onLocaleChange, t } from "./i18n";
import { watchMotion } from "./motion";
// Wave 2: lightbox для превью изображений. Клик по картинке в чате →
// полноэкранное затемнение с оригиналом, «Скачать» и закрытие по
// Esc / клику мимо / ✕. Self-contained DOM-контейнер как dialogs.ts —
// живёт вне render()-цикла ui.ts, ре-рендеры чата его не трогают.
//
// Загрузка полного изображения — через переданный loadFull() (object-URL):
// media-endpoint'ы требуют Authorization-header, голый <img src="/api/...">
// получил бы 401. Пока оригинал едет, показываем уже загруженный thumb.

export interface LightboxOpts {
  /** object-URL превью для мгновенного показа (null — сразу спиннер). */
  thumbUrl: string | null;
  /** Загрузчик оригинала → object-URL (кешируется снаружи). */
  loadFull: () => Promise<{ url: string; still?: string }>;
  filename: string;
}

let unsubscribeLocale: (() => void) | null = null;
let containerEl: HTMLDivElement | null = null;
let keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

function ensureContainer(): HTMLDivElement {
  if (containerEl && document.body.contains(containerEl)) return containerEl;
  containerEl = document.createElement("div");
  containerEl.id = "cirvo-lightbox";
  document.body.appendChild(containerEl);
  return containerEl;
}

export function closeLightbox(): void {
  if (keydownHandler) {
    window.removeEventListener("keydown", keydownHandler, true);
    keydownHandler = null;
  }
  unsubscribeLocale?.();
  unsubscribeLocale = null;
  containerEl?.replaceChildren();
}

export function openLightbox(opts: LightboxOpts): void {
  closeLightbox();
  const root = ensureContainer();
  root.innerHTML = `
    <div class="lb-backdrop">
      <figure class="lb-figure">
        <div class="lb-stage">
          ${opts.thumbUrl
            ? `<img class="lb-img loading" src="${opts.thumbUrl}" alt="" draggable="false" />`
            : `<div class="lb-spinner"></div>`}
        </div>
        <figcaption class="lb-caption">
          <span class="lb-filename" data-tooltip="${escapeAttr(opts.filename)}">${escapeText(opts.filename)}</span>
          <button class="lb-download" disabled>${t("chat.ui.download")}</button>
          <button class="lb-close" aria-label="${t("common.close")}">✕</button>
        </figcaption>
      </figure>
    </div>
  `;

  const backdrop = root.querySelector<HTMLDivElement>(".lb-backdrop")!;
  const stage = root.querySelector<HTMLDivElement>(".lb-stage")!;
  const downloadBtn = root.querySelector<HTMLButtonElement>(".lb-download")!;

  const closeBtn = root.querySelector<HTMLButtonElement>(".lb-close")!;
  unsubscribeLocale = onLocaleChange(() => {
    downloadBtn.textContent = t("chat.ui.download");
    closeBtn.setAttribute("aria-label", t("common.close"));
    const error = stage.querySelector(".lb-error");
    if (error) error.textContent = t("chat.ui.loadImageFailed");
  });

  // Клик мимо картинки (по backdrop или пустой части figure) — закрытие.
  backdrop.addEventListener("mousedown", (ev) => {
    const t = ev.target as HTMLElement;
    if (!t.closest(".lb-img") && !t.closest(".lb-caption")) closeLightbox();
  });
  closeBtn.addEventListener("click", closeLightbox);

  keydownHandler = (ev) => {
    if (ev.key === "Escape") {
      ev.stopPropagation();
      closeLightbox();
    }
  };
  // capture=true — Esc не должен долетать до hotkey-dispatcher'а / модалок ui.ts.
  window.addEventListener("keydown", keydownHandler, true);

  let fullUrl: string | null = null;
  void opts
    .loadFull()
    .then(({ url, still }) => {
      fullUrl = url;
      // Лайтбокс могли уже закрыть, пока оригинал ехал.
      if (!stage.isConnected) return;
      const img = document.createElement("img");
      img.className = "lb-img";
      img.alt = "";
      img.draggable = false;
      img.src = still ?? url;
      stage.replaceChildren(img);
      if (still) watchMotion(img, "content", play => {
        const next = play ? url : still;
        if (img.src !== next) img.src = next;
      });
      downloadBtn.disabled = false;
    })
    .catch(() => {
      if (stage.isConnected) {
        // Хотя бы thumb остаётся, если был; иначе — текст ошибки.
        if (!stage.querySelector("img")) stage.innerHTML = `<div class="lb-error">${t("chat.ui.loadImageFailed")}</div>`;
        else stage.querySelector("img")?.classList.remove("loading");
      }
    });

  downloadBtn.addEventListener("click", () => {
    if (!fullUrl) return;
    const a = document.createElement("a");
    a.href = fullUrl;
    a.download = opts.filename;
    a.click();
  });
}

function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;");
}
