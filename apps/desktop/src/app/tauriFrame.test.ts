import { afterEach, expect, it, vi } from "vitest";
import { finishVoiceBeforeClose } from "./tauriFrame";

afterEach(() => { vi.useRealTimers(); });

it("waits for the voice leave request before allowing a normal window close", async () => {
  vi.useFakeTimers();
  let sent!: () => void;
  let closed = false;
  const pending = finishVoiceBeforeClose(() => new Promise(resolve => { sent = resolve; }))
    .then(() => { closed = true; });
  await vi.advanceTimersByTimeAsync(250);
  expect(closed).toBe(false);
  sent();
  await pending;
  expect(vi.getTimerCount()).toBe(0);
});

it("a stalled or failed network request still lets the native window close", async () => {
  vi.useFakeTimers();
  const pending = finishVoiceBeforeClose(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(2000);
  await expect(pending).resolves.toBeUndefined();
  await expect(finishVoiceBeforeClose(() => Promise.reject(new Error("offline")))).resolves.toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
