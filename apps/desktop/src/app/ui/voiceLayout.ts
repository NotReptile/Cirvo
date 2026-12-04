// Раскладка плиток голосового канала.
// Выбор сохраняется при обновлениях комнаты и сбрасывается при навигации.

export interface StreamLayoutInput {
  sessionId: string;
  sharing: boolean;
}

export type StreamLayout =
  | { mode: "grid" }
  | { mode: "single"; primary: string }
  | { mode: "selected"; primary: string }
  | { mode: "pinned"; primary: string }
  | { mode: "multi"; streams: string[]; columns: number };

let pinnedSessionId: string | null = null;
let selectedSessionId: string | null = null;
let stageKey = "";

export function getPinnedSession(): string | null {
  return pinnedSessionId;
}

export function selectStream(sessionId: string): void {
  selectedSessionId = selectedSessionId === sessionId ? null : sessionId;
}

// Повторное закрепление того же стрима снимает закрепление.
export function togglePinnedSession(sessionId: string): void {
  pinnedSessionId = pinnedSessionId === sessionId ? null : sessionId;
  selectedSessionId = null;
}

// Сбрасывает ссылки на участников, которые вышли или перестали делиться.
export function pruneLayoutState(sharingIds: string[]): void {
  if (pinnedSessionId && !sharingIds.includes(pinnedSessionId)) pinnedSessionId = null;
  if (selectedSessionId && !sharingIds.includes(selectedSessionId)) selectedSessionId = null;
}

export function setStageContext(key: string): boolean {
  if (stageKey === key) return false;
  stageKey = key;
  resetLayoutState();
  return true;
}

export function resetLayoutState(): void {
  pinnedSessionId = null;
  selectedSessionId = null;
}

// Выбор раскладки: один стрим — крупно; закреплённый — крупно, остальные
// в полосе; несколько стримов — сетка равных плиток.
export function planStreamLayout(participants: StreamLayoutInput[]): StreamLayout {
  const streams = participants.filter((p) => p.sharing).map((p) => p.sessionId);
  if (streams.length === 0) return { mode: "grid" };
  if (streams.length > 1 && selectedSessionId && streams.includes(selectedSessionId)) {
    return { mode: "selected", primary: selectedSessionId };
  }
  if (pinnedSessionId && streams.includes(pinnedSessionId)) {
    return { mode: "pinned", primary: pinnedSessionId };
  }
  if (streams.length === 1) return { mode: "single", primary: streams[0]! };
  return { mode: "multi", streams, columns: Math.ceil(Math.sqrt(streams.length)) };
}
