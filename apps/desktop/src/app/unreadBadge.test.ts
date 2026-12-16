import { describe, expect, it, vi } from "vitest";
import type { AppState, NotificationItem } from "./types";
import { unreadBadgeCount } from "./unreadBadge";

describe("панель задач", () => {
  it("суммирует каналы и ЛС, исключает дубли и заглушённые каналы", () => {
    const item = (id: string, channelId: string, messageId = id) =>
      ({id,kind:"mention",payload:{channelId,messageId}} as NotificationItem);
    const state = {
      unread: { text:3, direct:2, muted:5, mentions:10 },
      dms: [{channelId:"direct",unreadCount:2} as AppState["dms"][number]],
      notifications: [item("1","text"), item("2","muted"), item("3","mentions"), item("4","mentions","3"),
        {...item("5","mentions"),readAt:new Date().toISOString()}],
    };
    expect(unreadBadgeCount(state, id => id === "mentions" ? "mentions" : id === "muted" ? "none" : "all")).toBe(6);
  });

  it("очищает оверлей после чтения, даже если его установка ещё в очереди", async () => {
    const close = vi.fn();
    const image = {close};
    const setOverlayIcon = vi.fn();
    vi.doMock("./tauriNotifications", () => ({ usesNativeNotifications: () => true }));
    vi.doMock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({setOverlayIcon}) }));
    vi.doMock("@tauri-apps/api/image", () => ({ Image: { new: async () => image } }));
    vi.stubGlobal("navigator", {userAgent:"Windows NT"});
    vi.stubGlobal("document", {createElement: () => ({getContext: () => ({
      beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), fillText: vi.fn(),
      getImageData: () => ({data:new Uint8ClampedArray(48*48*4)}),
    })})});
    try {
      const { syncTaskbarUnread } = await import("./tauriTaskbar");
      setOverlayIcon.mockImplementationOnce(() => syncTaskbarUnread(0));
      syncTaskbarUnread(4);
      syncTaskbarUnread(4);
      await vi.waitFor(() => expect(setOverlayIcon).toHaveBeenCalledTimes(2));
      expect(setOverlayIcon).toHaveBeenNthCalledWith(1, image);
      expect(setOverlayIcon).toHaveBeenNthCalledWith(2);
      expect(close).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });
});
