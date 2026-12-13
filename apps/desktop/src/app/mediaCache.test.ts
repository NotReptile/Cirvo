import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpClient, type AuthTokens } from "../network/httpClient";
import { MediaCache, sessionMediaCache } from "./mediaCache";

const blob = (size = 1, type = "application/octet-stream") => new Blob([new Uint8Array(size)], { type });
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const slot = () => ({ isConnected: true }) as HTMLElement;

function mockDom() {
  let observeRemoval: MutationCallback;
  const observer = {
    observe: vi.fn(),
    disconnect: vi.fn(),
  };
  vi.stubGlobal("MutationObserver", class {
    constructor(callback: MutationCallback) { observeRemoval = callback; }
    observe = observer.observe;
    disconnect = observer.disconnect;
  });
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: vi.fn((resolve: (value: Blob) => void, type: string) => resolve(blob(2, type))),
  };
  vi.stubGlobal("document", { createElement: () => canvas });
  const bitmap = { width: 1000, height: 500, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
  return {
    canvas, bitmap,
    attributeChanged() {
      observeRemoval([{ type: "attributes", removedNodes: [] } as unknown as MutationRecord], observer as unknown as MutationObserver);
    },
    remove(element: HTMLElement) {
      Object.assign(element, { isConnected: false });
      observeRemoval([{ removedNodes: [element] } as unknown as MutationRecord], observer as unknown as MutationObserver);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MediaCache", () => {
  it("fills each copy of an avatar with one request and one thumbnail", async () => {
    const { canvas, bitmap } = mockDom();
    const source = blob(5, "image/jpeg");
    const client = { getBlob: vi.fn(async () => source) };
    const cache = new MediaCache(client);
    const first = slot();
    const second = slot();
    const apply = vi.fn();
    cache.hydrate(first, "/avatar", "avatar", () => true, apply);
    cache.hydrate(first, "/avatar", "avatar", () => true, apply);
    cache.hydrate(second, "/avatar", "avatar", () => true, apply);
    const original = cache.load("/avatar", "original");
    await tick();
    expect((await original).image).toBe(source);
    expect(client.getBlob).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0][0]).toBe(apply.mock.calls[1][0]);
    expect(canvas.toBlob).toHaveBeenCalledTimes(1);
    expect([canvas.width, canvas.height]).toEqual([192, 96]);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("keeps GIF animation and limits the size and cache budget of the still frame", async () => {
    const { canvas } = mockDom();
    const source = blob(5, "image/gif");
    const client = { getBlob: vi.fn(async () => source) };
    const cache = new MediaCache(client, 7);
    const first = await cache.load("/one", "avatar");
    expect(first.image).toBe(source);
    expect(first.still?.type).toBe("image/png");
    expect([canvas.width, canvas.height]).toEqual([192, 96]);
    expect(await cache.load("/one", "avatar")).toBe(first);
    await cache.load("/two", "avatar");
    expect(await cache.load("/one", "avatar")).not.toBe(first);
    expect(client.getBlob).toHaveBeenCalledTimes(3);
  });

  it.each(["emoji", "banner", "preview", "original"] as const)("keeps a still for animated %s without replacing the original", async variant => {
    mockDom();
    const image = blob(5, "image/gif");
    const cache = new MediaCache({ getBlob: vi.fn(async () => image) });
    const result = await cache.load("/moving", variant);
    expect(result.image).toBe(image);
    expect(result.still?.type).toBe("image/png");
  });

  it("keeps a shared object URL through eviction until the final element is removed", async () => {
    const dom = mockDom();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const cache = new MediaCache({ getBlob: vi.fn(async () => blob()) }, 1);
    const first = slot();
    const second = slot();
    const { image } = await cache.load("/one", "original");
    const [url] = cache.bind(first, [image]);
    expect(cache.bind(second, [image])).toEqual([url]);
    await cache.load("/two", "original");
    expect(revoke).not.toHaveBeenCalled();
    dom.remove(first);
    expect(revoke).not.toHaveBeenCalled();
    dom.remove(second);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("reuses a cached avatar URL when a new element mounts", async () => {
    const dom = mockDom();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const cache = new MediaCache({ getBlob: vi.fn(async () => blob()) }, 1);
    const first = slot();
    const { image } = await cache.load("/avatar", "avatar");
    const [url] = cache.bind(first, [image]);
    dom.remove(first);
    expect(revoke).not.toHaveBeenCalled();
    const second = slot();
    expect(cache.bind(second, [image])).toEqual([url]);
    dom.remove(second);
    await cache.load("/other", "avatar");
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("releases a current banner URL if its connected slot is reused", async () => {
    const dom = mockDom();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const cache = new MediaCache({ getBlob: vi.fn(async () => blob()) }, 0);
    const target = slot();
    const removed = vi.fn();
    let matches = true;
    const { image } = await cache.load("/banner", "banner");
    const [url] = cache.bind(target, [image], removed, () => matches);
    matches = false;
    dom.attributeChanged();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    expect(removed).toHaveBeenCalledOnce();
  });

  it("preserves APNG served as image/png", async () => {
    mockDom();
    const png = new Uint8Array(16);
    png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    new DataView(png.buffer).setUint32(12, 0x6163544c); // acTL chunk
    const source = new Blob([png], { type: "image/png" });
    const cache = new MediaCache({ getBlob: vi.fn(async () => source) });
    expect((await cache.load("/animated", "preview")).image).toBe(source);
    expect((await cache.load("/animated", "avatar")).still?.type).toBe("image/png");
  });

  it("retries after a shared failure and ignores detached or retargeted elements", async () => {
    const source = blob();
    const client = { getBlob: vi.fn<(path: string) => Promise<Blob>>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue(source) };
    const cache = new MediaCache(client);
    await expect(cache.load("/avatar", "avatar")).rejects.toThrow("network");

    const detached = slot();
    const apply = vi.fn();
    cache.hydrate(detached, "/avatar", "avatar", () => true, apply);
    Object.assign(detached, { isConnected: false });
    cache.hydrate(slot(), "/avatar", "avatar", () => false, apply);
    cache.hydrate(slot(), "/avatar", "avatar", () => true, apply);
    await tick();

    expect(client.getBlob).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0].image).toBe(source);
  });

  it("preserves refresh, cancels old account results and releases old active URLs", async () => {
    mockDom();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const token = (sessionId: string, accessToken = "initial"): AuthTokens => ({
      sessionId, accessToken, refreshToken: "refresh", accessExpiresAt: "2099-01-01",
    });
    const client = new HttpClient("https://example.test", { read: () => token("one"), write() {} });
    const oldBlob = blob();
    const newBlob = blob();
    let finishOld!: (image: Blob) => void;
    vi.spyOn(client, "getBlob")
      .mockResolvedValueOnce(oldBlob)
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValueOnce(newBlob);

    const previous = sessionMediaCache(client);
    const { image } = await previous.load("/avatar", "original");
    const removed = vi.fn();
    const [url] = previous.bind(slot(), [image], removed);
    const oldRequest = previous.load("/pending", "original");
    client.setTokens(token("one", "refreshed"));
    expect(sessionMediaCache(client)).toBe(previous);
    expect(previous.load("/pending", "original")).toBe(oldRequest);
    expect(revoke).not.toHaveBeenCalled();

    client.setTokens(token("two"));
    const next = sessionMediaCache(client);
    expect(next).not.toBe(previous);
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
    expect(removed).toHaveBeenCalledOnce();
    finishOld(oldBlob);
    await expect(oldRequest).rejects.toMatchObject({ name: "AbortError" });
    expect((await next.load("/pending", "original")).image).toBe(newBlob);
  });
});
