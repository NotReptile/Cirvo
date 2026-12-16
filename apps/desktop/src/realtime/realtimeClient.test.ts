import { beforeEach, describe, expect, it, vi } from "vitest";

import { RealtimeClient, type RealtimeEvent } from "./realtimeClient";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emit(event: RealtimeEvent): void {
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  send(value: string): void {
    this.sent.push(value);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
  clear(): void { this.values.clear(); }
}

function tokenFor(subject: string): string {
  const payload = btoa(JSON.stringify({ sub: subject })).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `header.${payload}.signature`;
}

describe("RealtimeClient cursor", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("localStorage", new MemoryStorage());
  });

  it("deduplicates durable events and advances on sync.ready", async () => {
    const client = new RealtimeClient("ws://example.test/ws", async () => "ticket");
    const received: string[] = [];
    client.subscribe((event) => received.push(event.event));
    client.setAccessToken(tokenFor("user-a"));

    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));

    const ws = FakeWebSocket.instances[0];
    ws.open();
    const durable: RealtimeEvent = { version: 2, seq: 7, eventId: "event-7", occurredAt: new Date().toISOString(), event: "message.created", payload: {} };
    ws.emit(durable);
    ws.emit(durable);
    ws.emit({ version: 2, event: "sync.ready", payload: { cursor: 10 } });
    ws.emit({ ...durable, seq: 9, eventId: "event-9" });

    expect(received).toEqual(["message.created", "sync.ready"]);
    client.disconnect();
  });

  it("принимает запоздалый выход бота после выхода человека без отката курсора", async () => {
    const endpoint = "ws://example.test/ws";
    const client = new RealtimeClient(endpoint, async () => "ticket");
    const received: number[] = [];
    client.subscribe(event => { if (event.seq) received.push(event.seq); });
    client.setAccessToken(tokenFor("user-a"));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.emit({ version: 2, event: "sync.ready", payload: { cursor: 98 } });
    const left = { version: 2, seq: 100, event: "voice.left", workspaceId: "w", channelId: "room",
      payload: { bot: "music", channelId: "room", userId: "lyra", sessionId: "old", membershipId: "old" } };
    ws.emit({ ...left, seq: 101, payload: { channelId: "room", sessionId: "human" } });
    ws.emit(left);
    ws.emit(left);
    ws.emit({ ...left, seq: 99, event: "voice.joined" });
    ws.emit({ ...left, seq: 99, payload: { ...left.payload, membershipId: undefined } });
    ws.emit({ ...left, seq: 99, payload: { ...left.payload, bot: undefined } });
    expect(received).toEqual([101, 100]);
    expect(localStorage.getItem("cirvo:realtime-cursor:" + endpoint + ":user-a")).toBe("101");
    ws.emit({ ...left, seq: 102, event: "voice.joined", payload: { ...left.payload, sessionId: "new", membershipId: "new" } });
    ws.emit(left);
    expect(received).toEqual([101, 100, 102]);
    client.disconnect();
  });

  it("подтверждение HTTP опережает журнал, при этом новая сессия доступна", async () => {
    const endpoint = "ws://example.test/ws";
    const client = new RealtimeClient(endpoint, async () => "ticket");
    const received: string[] = [];
    client.subscribe(event => received.push(event.event));
    client.setAccessToken(tokenFor("user-a"));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    ws.open();
    const target = { userId: "lyra", sessionId: "m", membershipId: "m" };
    const payload = { ...target, bot: "music", channelId: "room" };
    const joined = { version: 2, seq: 1, event: "voice.joined", workspaceId: "w", channelId: "room", payload };
    client.confirmMusicDeparture("w", "room", target);
    ws.emit(joined);
    ws.emit({ ...joined, seq: 2, event: "voice.left" });
    ws.emit({ ...joined, seq: 3, payload: { ...payload, sessionId: "next", membershipId: "next" } });
    expect(received).toEqual(["voice.left", "voice.joined"]);
    expect(localStorage.getItem("cirvo:realtime-cursor:" + endpoint + ":user-a")).toBe("3");
    client.disconnect();
  });

  it("применяет итоговые позиции при возврате и не задерживает живой перенос", async () => {
    const endpoint = "ws://example.test/ws";
    localStorage.setItem("cirvo:realtime-cursor:" + endpoint + ":user-a", "7");
    const client = new RealtimeClient(endpoint, async () => "ticket");
    const received: RealtimeEvent[] = [];
    client.subscribe(event => received.push(event));
    client.setAccessToken(tokenFor("user-a"));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0];
    ws.open();
    const emit = (seq: number, event: string, id = "one") =>
      ws.emit({ version: 2, seq, event, payload: { id, position: seq } });
    emit(8, "category.updated");
    emit(9, "channel.updated");
    emit(10, "channel.updated", "two");
    emit(11, "message.created");
    emit(12, "category.updated");
    emit(13, "channel.updated");
    expect(received).toHaveLength(0);
    ws.emit({ version: 2, event: "sync.ready", payload: { cursor: 15 } });
    expect(received.filter(e => e.replayed).map(e => e.seq)).toEqual([10, 11, 12, 13]);
    emit(16, "channel.updated");
    expect(received.at(-1)?.seq).toBe(16);
    expect(received.at(-1)?.replayed).toBeFalsy();
    client.disconnect();
  });

  it("шлёт keepalive ping и логирует причину закрытия", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = new RealtimeClient("wss://example.test/ws", async () => "t");
      client.setAccessToken(tokenFor("user-hb"));
      await vi.advanceTimersByTimeAsync(0);
      const ws = FakeWebSocket.instances[0];
      ws.open();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(ws.sent.map((s) => JSON.parse(s).event)).toEqual(["ping"]);
      (ws.onclose as unknown as (e: object) => void)({ code: 1006, reason: "", wasClean: false });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("code=1006"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ws.sent).toHaveLength(1);
      client.disconnect();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("renews only the current voice generation using the same realtime ping", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = new RealtimeClient("wss://example.test/ws", async () => "ticket");
      client.setAccessToken(tokenFor("voice"));
      await vi.advanceTimersByTimeAsync(0);
      const first = FakeWebSocket.instances[0];
      first.open();
      client.setVoiceLease("first", "client");
      expect(JSON.parse(first.sent[0])).toEqual({ event: "ping", payload: { voiceMembershipId: "first", voiceLeaseOwner: "client" } });
      first.onclose?.();
      await vi.advanceTimersByTimeAsync(500);
      const second = FakeWebSocket.instances[1];
      second.open();
      expect(JSON.parse(second.sent[0]).payload.voiceMembershipId).toBe("first");
      client.setVoiceLease("moved", "client");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(JSON.parse(second.sent.at(-1)!).payload.voiceMembershipId).toBe("moved");
      client.setVoiceLease(null);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(JSON.parse(second.sent.at(-1)!)).toEqual({ event: "ping", payload: {} });
      client.disconnect();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("uses a one-time ticket when available", async () => {
    const client = new RealtimeClient("wss://example.test/ws", async () => "ticket-value");
    client.setAccessToken(tokenFor("user-b"));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const url = new URL(FakeWebSocket.instances[0].url);
    expect(url.searchParams.get("ticket")).toBe("ticket-value");
    expect(url.searchParams.has("access_token")).toBe(false);
    client.disconnect();
  });

  it("retries a ticket failure without opening a socket or leaking the token", async () => {
    vi.useFakeTimers();
    try {
      const issue = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("retry-ticket");
      const client = new RealtimeClient("wss://example.test/ws", issue);
      client.setAccessToken(tokenFor("user-c"));
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(client.getConnectionState()).toBe("reconnecting");
      await vi.advanceTimersByTimeAsync(500);
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(new URL(FakeWebSocket.instances[0].url).searchParams.get("ticket")).toBe("retry-ticket");
      expect(FakeWebSocket.instances[0].url).not.toContain("access_token");
      client.disconnect();
    } finally { vi.useRealTimers(); }
  });

  it("does not connect after logout while a ticket request is pending", async () => {
    let resolveTicket!: (value: string) => void;
    const client = new RealtimeClient("wss://example.test/ws", () => new Promise(resolve => { resolveTicket = resolve; }));
    client.setAccessToken(tokenFor("user-d"));
    client.setAccessToken(null);
    resolveTicket("late-ticket");
    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(client.getConnectionState()).toBe("offline");
  });
});
