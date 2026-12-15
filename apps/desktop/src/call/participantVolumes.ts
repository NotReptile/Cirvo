// Локальные громкости участников голосового канала. Хранятся на этом клиенте
// по userId (не по sessionId: sessionId меняется при каждом входе в канал).
// Голос и экран независимы (0–200%). Для музыки храним положение регулятора
// от 0 до 1. Перевод в коэффициент усиления происходит только в аудиографе.

export type VolumeKind = "voice" | "screen" | "music";

export const VOLUME_MIN = 0;
export const VOLUME_MAX = 2;
export const VOLUME_DEFAULT = 1;
export const MUSIC_DEFAULT = 0.38;

// 38% даёт примерно прежние 2%, 47% — 5%. Тихая часть шкалы имеет
// мелкий шаг без потери точности из-за округления линейного коэффициента.
export function musicGain(position: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(position) ? position : MUSIC_DEFAULT)) ** 4;
}

function musicPosition(value: number): number {
  return Number.isFinite(value) ? Math.min(1, clampVolume(value)) : MUSIC_DEFAULT;
}

const STORAGE_KEY = "rucord.participantVolumes.v1";

export interface VolumeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type Entry = Partial<Record<VolumeKind, number>> & { muted?: true };

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return VOLUME_DEFAULT;
  const clamped = Math.min(VOLUME_MAX, Math.max(VOLUME_MIN, value));
  // Шаг 1% — убираем float-шум после деления слайдера на 100.
  return Math.round(clamped * 100) / 100;
}

function parseStored(raw: string | null): Record<string, Entry> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, Entry> = {};
    for (const [userId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const entry: Entry = {};
      for (const kind of ["voice", "screen", "music"] as const) {
        const v = (value as Record<string, unknown>)[kind];
        if (typeof v === "number" && Number.isFinite(v)) entry[kind] = kind === "music" ? musicPosition(v) : clampVolume(v);
      }
      if ((value as Record<string, unknown>).muted === true) entry.muted = true;
      if (Object.keys(entry).length) out[userId] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

export function createParticipantVolumeStore(storage: VolumeStorage | null) {
  let cache: Record<string, Entry> | null = null;

  const load = (): Record<string, Entry> => {
    if (cache) return cache;
    try {
      cache = parseStored(storage ? storage.getItem(STORAGE_KEY) : null);
    } catch {
      cache = {};
    }
    return cache;
  };

  const save = (): void => {
    if (!storage || !cache) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(cache));
    } catch {
      // Заблокированное хранилище: громкость живёт до перезагрузки.
    }
  };

  const setEntry = (userId: string, entry: Entry): void => {
    const data = load();
    if (Object.keys(entry).length) data[userId] = entry;
    else delete data[userId];
    save();
  };

  return {
    get(userId: string, kind: VolumeKind): number {
      const entry = load()[userId];
      if (kind !== "music") return entry?.[kind] ?? VOLUME_DEFAULT;
      // Учитываем старую ручную настройку только для подтверждённого бота.
      // Округление вниз не делает запись громче после обновления клиента.
      return entry?.music ?? (entry?.voice === undefined ? MUSIC_DEFAULT
        : Math.floor(Math.min(1, entry.voice) ** 0.25 * 100) / 100);
    },
    set(userId: string, kind: VolumeKind, value: number): void {
      const data = load();
      const entry: Entry = { ...(data[userId] ?? {}) };
      if (kind === "music") {
        entry.music = musicPosition(value);
      } else {
        const clamped = clampVolume(value);
        if (clamped === VOLUME_DEFAULT) delete entry[kind];
        else entry[kind] = clamped;
      }
      setEntry(userId, entry);
    },
    isMuted(userId: string): boolean {
      return load()[userId]?.muted === true;
    },
    setMuted(userId: string, value: boolean): void {
      const entry = { ...load()[userId] };
      if (value) entry.muted = true;
      else delete entry.muted;
      setEntry(userId, entry);
    },
    reset(userId: string): void {
      const data = load();
      if (!(userId in data)) return;
      delete data[userId];
      save();
    },
  };
}

function defaultStorage(): VolumeStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export const participantVolumes = createParticipantVolumeStore(defaultStorage());
