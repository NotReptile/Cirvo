import { usesNativeNotifications } from "./tauriNotifications";

// Оверлей Windows показывается поверх выбранного пользователем значка.
// Значок самого приложения и закреплённый ярлык остаются неизменными.
let desired = 0;
let applied = 0;
let busy = false;

export function syncTaskbarUnread(unread: number): void {
  if (!usesNativeNotifications() || !/Windows/i.test(navigator.userAgent)) return;
  desired = Math.min(10, Math.max(0, unread));
  if (!busy && desired !== applied) void flushBadge();
}

async function flushBadge(): Promise<void> {
  busy = true;
  let next = desired;
  try {
    const [{ getCurrentWindow }, { Image }] = await Promise.all([
      import("@tauri-apps/api/window"), import("@tauri-apps/api/image"),
    ]);
    const target = getCurrentWindow();
    while (applied !== desired) {
      next = desired;
      if (!next) {
        await target.setOverlayIcon();
      } else {
        const size = 48;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = "#dc263d";
        ctx.beginPath();
        ctx.arc(24, 24, 24, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `bold ${next > 9 ? 28 : 36}px "Segoe UI", sans-serif`;
        ctx.fillText(next > 9 ? "9+" : String(next), 24, 23);
        const pixels = ctx.getImageData(0, 0, size, size).data;
        const image = await Image.new(new Uint8Array(pixels.buffer), size, size);
        try { await target.setOverlayIcon(image); }
        finally { await image.close(); }
      }
      applied = next;
    }
  } catch {
    // Если оболочка Windows ещё не создала кнопку, не блокируем чат.
    applied = -1;
  } finally {
    busy = false;
  }
}
