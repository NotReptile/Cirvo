import { onLocaleChange, t } from "./i18n";
import { icon } from "./icons";

export function setFrameTitle(title: string): void {
  const caption = document.querySelector<HTMLElement>("#frame-caption");
  if (caption && caption.textContent !== title) caption.textContent = title;
}

export async function finishVoiceBeforeClose(leaveVoice: () => Promise<void> | undefined): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const leave = leaveVoice();
    if (leave) await Promise.race([
      leave,
      new Promise<void>(resolve => { timeout = setTimeout(resolve, 2000); }),
    ]);
  } catch {
    // The server also expires lost connections when the client cannot reach it.
  } finally {
    clearTimeout(timeout);
  }
}

export async function installWindowFrame(leaveVoice: () => Promise<void> | undefined): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window) || !navigator.userAgent.includes("Windows")) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  let closing = false;
  await win.onCloseRequested(async event => {
    if (closing) { event.preventDefault(); return; }
    closing = true;
    await finishVoiceBeforeClose(leaveVoice);
  });
  const bar = document.createElement("header");
  bar.className = "window-frame";
  bar.innerHTML = `<span class="frame-brand" data-tauri-drag-region><i></i>Cirvo</span>
    <div class="frame-drag" data-tauri-drag-region><span id="frame-caption" data-tauri-drag-region>Cirvo</span></div>
    <div class="frame-actions"><button data-window="min">−</button><button data-window="max">${icon("maximize", { size: 13 })}</button><button data-window="close">${icon("x", { size: 15 })}</button></div>`;
  const updateLabels = () => {
    bar.querySelector('[data-window="min"]')?.setAttribute("aria-label", t("chat.ui.minimize"));
    bar.querySelector('[data-window="max"]')?.setAttribute("aria-label", t("chat.ui.maximize"));
    bar.querySelector('[data-window="close"]')?.setAttribute("aria-label", t("chat.ui.closeWindow"));
  };
  updateLabels();
  bar.onclick = event => {
    const action = (event.target as Element).closest<HTMLElement>("[data-window]")?.dataset.window;
    const operation = action === "min" ? win.minimize() : action === "max" ? win.toggleMaximize() : action === "close" ? win.close() : null;
    void operation?.catch(() => {});
  };
  document.body.prepend(bar);
  try {
    await win.setDecorations(false);
    document.documentElement.classList.add("custom-frame");
    onLocaleChange(updateLabels);
    updateLabels();
  } catch { bar.remove(); }
}
