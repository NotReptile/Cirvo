export interface RealtimeEvent {
  version?: number;
  seq?: number;
  eventId?: string;
  occurredAt?: string;
  /** Из журнала при восстановлении соединения. Не воспроизводить старые оповещения. */
  replayed?: boolean;
  event: string;
  workspaceId?: string;
  channelId?: string;
  payload: unknown;
}

const HEARTBEAT_INTERVAL_MS = 20_000;

// Each music membership is unique, including after moves and restarts.
function musicMembership(event: RealtimeEvent): string | undefined {
  if (event.event !== "voice.left" && event.event !== "voice.joined") return;
  const p = event.payload as { bot?: string; channelId?: string; membershipId?: string; sessionId?: string } | null;
  if (p?.bot === "music" && p.channelId && p.channelId === event.channelId && p.sessionId &&
      typeof p.membershipId === "string" && p.membershipId) return p.membershipId;
}

type Listener =(event: RealtimeEvent) => void;

// Каждый update несёт полное состояние. Применяем последнее расположение
// каждого канала/категории в порядке журнала, сохраняя все сообщения.
function latestPositions(events: RealtimeEvent[]): RealtimeEvent[] {
  const seen = new Set<string>();
  const result: RealtimeEvent[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const item = events[i];
    if (item.event === "channel.updated" || item.event === "category.updated") {
      const id = (item.payload as { id?: string } | null)?.id;
      if (id) {
        const key = item.event + ":" + id;
        if (seen.has(key)) continue;
        seen.add(key);
      }
    }
    result.push(item);
  }
  return result.reverse();
}

// Wave 0: состояние WS-соединения для индикатора в UI и resync-логики.
// "offline" — нет токена / manual disconnect; "connecting" — первое
// подключение; "reconnecting" — соединение упало, ждём/пробуем повторно;
// "connected" — сокет открыт.
export type ConnectionState = "offline" | "connecting" | "reconnecting" | "connected";

type StateListener = (state: ConnectionState) => void;

export class RealtimeClient {
  private socket: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private accessToken: string | null = null;
  private reconnectAttempts = 0;
  private manualClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connState: ConnectionState = "offline";
  private stateListeners = new Set<StateListener>();
  private cursor = 0;
  private cursorKey: string | null = null;
  private tokenSubject: string | null = null;
  private connecting = false;
  private connectGeneration = 0;
  private snapshotGeneration = 0;
  private pendingSnapshotId: number | null = null;
  private pendingEvents: RealtimeEvent[] = [];
  private departedMusic = new Set<string>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private voiceLease: { voiceMembershipId: string; voiceLeaseOwner: string } | null = null;

  constructor(
    readonly endpoint: string,
    private readonly issueTicket?: () => Promise<string | null>
  ) {}

  getConnectionState(): ConnectionState {
    return this.connState;
  }

  onConnectionStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private setConnState(next: ConnectionState): void {
    if (this.connState === next) return;
    this.connState = next;
    for (const l of this.stateListeners) l(next);
  }

  setAccessToken(token: string | null): void {
    const nextSubject = token ? subjectFromToken(token) : null;
    if (this.tokenSubject && nextSubject && this.tokenSubject !== nextSubject) {
      this.disconnect();
    }
    this.accessToken = token;
    this.tokenSubject = nextSubject;
    if (!token) {
      this.cursor = 0;
      this.cursorKey = null;
      this.disconnect();
      return;
    }
    this.cursorKey = `cirvo:realtime-cursor:${this.endpoint}:${nextSubject ?? "unknown"}`;
    this.cursor = readCursor(this.cursorKey);
    void this.connect();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(event: string, payload: unknown): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify({ event, payload }));
      return true;
    } catch {
      return false;
    }
  }

  setVoiceLease(membershipId: string | null, owner?: string): void {
    this.voiceLease = membershipId && owner ? { voiceMembershipId: membershipId, voiceLeaseOwner: owner } : null;
    if (this.voiceLease) this.send("ping", this.voiceLease);
  }

  acknowledgeCursor(cursor: number): void {
    if (!Number.isSafeInteger(cursor) || cursor < 0) return;
    this.cursor = cursor;
    if (!this.cursorKey) return;
    try {
      localStorage.setItem(this.cursorKey, String(cursor));
    } catch {
      // Storage can be disabled; in-memory resume still works this session.
    }
  }

  completeSnapshot(cursor = this.cursor): void {
    this.acknowledgeCursor(cursor);
    this.pendingSnapshotId = null;
    const pending = this.pendingEvents
      .splice(0, this.pendingEvents.length)
      .filter((event) => typeof event.seq === "number" && event.seq > this.cursor)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    for (const event of pending) {
      this.acknowledgeCursor(event.seq!);
      this.notify(event);
    }
  }

  beginSnapshot(): void {
    this.pendingSnapshotId = ++this.snapshotGeneration;
    this.pendingEvents = [];
  }

  getPendingSnapshotId(): number | null {
    return this.pendingSnapshotId;
  }

  // A successful HTTP disconnect can precede both journal events. Notify
  // the active room and the sidebar together, without advancing the cursor.
  confirmMusicDeparture(workspaceId: string, channelId: string, target: { userId: string; sessionId: string; membershipId: string }): void {
    this.notify({ event: "voice.left", workspaceId, channelId, payload: { ...target, channelId, bot: "music" } });
  }

  private notify(event: RealtimeEvent): void {
    const membership = musicMembership(event);
    if (membership) {
      if (this.departedMusic.has(membership)) return;
      if (event.event === "voice.left") {
        this.departedMusic.add(membership);
        if (this.departedMusic.size > 64) this.departedMusic.delete(this.departedMusic.values().next().value!);
      }
    }
    for (const listener of this.listeners) listener(event);
  }

  private async connect(): Promise<void> {
    if (!this.accessToken) return;
    if (this.connecting) return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.connecting = true;
    const generation = ++this.connectGeneration;
    this.manualClose = false;
    this.setConnState(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");
    let ticket: string | null = null;
    if (this.issueTicket) {
      try {
        ticket = await this.issueTicket();
      } catch {
        // Never put a reusable token in the URL when ticket issuance fails.
      }
    }
    if (generation !== this.connectGeneration) return;
    if (!this.accessToken || this.manualClose) {
      this.connecting = false;
      return;
    }
    const url = new URL(this.endpoint);
    if (!ticket) {
      this.connecting = false;
      this.scheduleReconnect();
      return;
    }
    url.searchParams.delete("access_token");
    url.searchParams.set("ticket", ticket);
    if (this.cursor > 0) url.searchParams.set("cursor", String(this.cursor));
    const socket = new WebSocket(url.toString());
    // Сервер заканчивает ограниченную выборку журнала событием sync.ready.
    // Не подтверждаем промежуточный курсор до получения выборки целиком.
    let replay: RealtimeEvent[] | null = this.cursor > 0 ? [] : null;
    this.connecting = false;
    this.socket = socket;
    socket.onopen = () => {
      this.reconnectAttempts = 0;
      this.startHeartbeat(socket);
      this.setConnState("connected");
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      let parsed: RealtimeEvent | null = null;
      try {
        parsed = JSON.parse(event.data) as RealtimeEvent;
      } catch {
        return;
      }
      if (!parsed) return;
      if (parsed.event === "sync.required") {
        replay = null;
        this.beginSnapshot();
      }
      if (parsed.event === "sync.ready") {
        const batch = replay;
        replay = null;
        if (batch?.length) {
          for (const item of latestPositions(batch)) {
            if (item.seq! <= this.cursor) continue;
            this.cursor = item.seq!;
            this.notify({ ...item, replayed: true });
          }
        }
        const next = Number((parsed.payload as { cursor?: unknown } | null)?.cursor);
        if (Number.isSafeInteger(next) && next >= 0) {
          this.pendingSnapshotId = null;
          this.pendingEvents = [];
          this.acknowledgeCursor(next);
        }
      }
      if (parsed.version === 2 && typeof parsed.seq === "number") {
        if (parsed.seq <= this.cursor) {
          // A direct human leave can overtake the bot's transactional outbox.
          // Only a terminal event for an exact membership is safe out of order.
          if (!replay && this.pendingSnapshotId === null && parsed.seq < this.cursor &&
              parsed.event === "voice.left" && musicMembership(parsed)) this.notify(parsed);
          return;
        }
        if (replay) {
          replay.push(parsed);
          return;
        }
        if (this.pendingSnapshotId !== null) {
          this.pendingEvents.push(parsed);
          return;
        }
        this.acknowledgeCursor(parsed.seq);
      }
      this.notify(parsed);
    };
    socket.onclose = (closeEvent?: { code?: number; reason?: string; wasClean?: boolean }) => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = null;
      this.pendingSnapshotId = null;
      this.pendingEvents = [];
      if (!this.manualClose) {
        // Причина обрыва нужна для диагностики ложных «Соединение потеряно».
        console.warn(
          `[realtime] соединение закрыто: code=${closeEvent?.code ?? "?"} reason="${closeEvent?.reason ?? ""}" clean=${closeEvent?.wasClean ?? "?"}`,
        );
      }
      if (this.manualClose || !this.accessToken) {
        this.setConnState("offline");
        return;
      }
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      socket.close();
    };
  }

  // Прикладной keepalive: браузерный WebSocket не шлёт данных сам, а прокси и
  // серверные таймауты чтения считают такое соединение простаивающим.
  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat();
    if (this.voiceLease) this.send("ping", this.voiceLease);
    this.heartbeatTimer = setInterval(() => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.send(JSON.stringify({ event: "ping", payload: this.voiceLease ?? {} }));
      } catch {
        // onclose отработает переподключение.
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  // Вернулась сеть / окно снова видно: не ждём backoff, пробуем сразу.
  reconnectNow(): void {
    if (!this.accessToken || this.manualClose) return;
    if (this.connState === "connected" || this.connecting) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.connect();
  }

  private scheduleReconnect(): void {
    if (this.manualClose || !this.accessToken || this.reconnectTimer) return;
    this.setConnState("reconnecting");
    const delay = Math.min(30_000, 500 * 2 ** this.reconnectAttempts++);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  // G.6.b: попросить сервер перечитать workspace-membership без разрыва
  // соединения (вступили в воркспейс / создали новый). Сервер подтверждает
  // свежим presence.snapshot. Если сокет не открыт — no-op: ближайший
  // connect() и так загрузит актуальный membership из БД.
  refreshSubscriptions(): void {
    this.send("subscription.refresh", {});
  }

  disconnect(): void {
    this.manualClose = true;
    this.departedMusic.clear();
    this.connectGeneration += 1;
    this.connecting = false;
    this.pendingSnapshotId = null;
    this.pendingEvents = [];
    this.voiceLease = null;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.setConnState("offline");
  }
}

function readCursor(key: string): number {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function subjectFromToken(token: string): string | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const normalized = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const payload = JSON.parse(atob(normalized)) as { sub?: unknown };
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}
