export function supportsCirvoScreenPip(): boolean {
  return "__TAURI_INTERNALS__" in window && navigator.userAgent.includes("Windows");
}

export function openCirvoScreenPip(onClose: () => void) {
  // The native handler opens the same-origin page in an always-on-top WebView2 window.
  // Sharing the DOM lets the existing video track play there without a second connection.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, "0")).join("");
  const popup = window.open(`/screen-pip.html?${id}`, "_blank", "popup");
  if (!popup) return null;
  const nativeApi = supportsCirvoScreenPip() ? import("@tauri-apps/api/core") : null;
  const controlWindow = (command: "close_screen_pip" | "move_screen_pip", anchor?: { anchorX: number; anchorY: number }) =>
    nativeApi?.then(({ invoke }) => invoke(command, { id, ...anchor }));

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.clearInterval(watch);
    const closeWebView = () => { if (!popup.closed) popup.close(); };
    // WebView2's window.close() can destroy the webview and leave the native frame behind.
    const nativeClose = controlWindow("close_screen_pip");
    if (nativeClose) void nativeClose.catch(closeWebView);
    else closeWebView();
  };
  const watch = window.setInterval(() => {
    if (!popup.closed) return;
    close();
    onClose();
  }, 200);

  const player = async (): Promise<HTMLVideoElement | null> => {
    const deadline = performance.now() + 4000;
    while (!closed && !popup.closed && performance.now() < deadline) {
      try {
        const video = popup.document.querySelector("video");
        if (video) {
          const dismiss = () => {
            if (closed) return;
            close();
            onClose();
          };
          popup.document.querySelector("[data-pip-close]")?.addEventListener("click", dismiss);
          const caption = popup.document.querySelector<HTMLElement>("[data-pip-caption]");
          if (caption && nativeApi) {
            let anchor: { anchorX: number; anchorY: number } | null = null;
            let screenX = 0;
            let screenY = 0;
            caption.addEventListener("pointerdown", event => {
              if (!event.isPrimary || event.button !== 0) return;
              anchor = { anchorX: event.clientX, anchorY: event.clientY };
              ({ screenX, screenY } = event);
              caption.setPointerCapture(event.pointerId);
            });
            caption.addEventListener("pointermove", event => {
              if (!anchor || !caption.hasPointerCapture(event.pointerId) ||
                  (event.screenX === screenX && event.screenY === screenY)) return;
              ({ screenX, screenY } = event);
              void controlWindow("move_screen_pip", anchor)?.catch(() => {});
            });
            caption.addEventListener("lostpointercapture", () => { anchor = null; });
          }
          popup.addEventListener("keydown", event => {
            if (event.key === "Escape") dismiss();
          });
          popup.addEventListener("pagehide", () => {
            dismiss();
          }, { once: true });
          return video;
        }
      } catch {
        break;
      }
      await new Promise(resolve => window.setTimeout(resolve, 40));
    }
    return null;
  };

  return { player, close };
}
