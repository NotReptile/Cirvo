export interface MicProcessing {
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
}

export type ProcessingFlag = keyof MicProcessing;
const keys: ProcessingFlag[] = ["noiseSuppression", "echoCancellation", "autoGainControl"];

function reading(settings: MediaTrackSettings, key: ProcessingFlag): boolean | undefined {
  const value = settings[key];
  if (key === "echoCancellation" && typeof value === "string") return true;
  return typeof value === "boolean" ? value : undefined;
}

export function activeProcessing(settings: MediaTrackSettings, fallback: MicProcessing): MicProcessing {
  return {
    noiseSuppression: reading(settings, "noiseSuppression") ?? fallback.noiseSuppression,
    echoCancellation: reading(settings, "echoCancellation") ?? fallback.echoCancellation,
    autoGainControl: reading(settings, "autoGainControl") ?? fallback.autoGainControl,
  };
}

// Отдельные аудиодрайверы фиксируют один из флагов (например, АРУ). Это
// не должно отменять смену шумоподавления или вызывать лишнее переоткрытие.
export async function changeMicProcessing(
  mic: MediaStreamTrack,
  before: MicProcessing,
  requested: MicProcessing,
  stale: () => boolean,
  adopt: (replacement: MediaStream, track: MediaStreamTrack) => void,
): Promise<ProcessingFlag[]> {
  const changed = keys.filter(key => before[key] !== requested[key]);
  if (!changed.length || stale()) return [];
  const original = mic.getSettings();
  const matches = (settings: MediaTrackSettings, key: ProcessingFlag) => {
    const actual = reading(settings, key);
    return actual === undefined || actual === requested[key];
  };
  let rejected = false;
  const failed = () => {
    const current = mic.getSettings();
    return changed.filter(key => !matches(current, key) || (rejected && reading(current, key) === undefined));
  };
  // Даже если один флаг не поддерживается, остальные применяем независимо.
  const flags: MediaTrackConstraints = { ...requested };
  for (const key of changed) flags[key] = { exact: requested[key] };
  const constraints = mic.getConstraints();
  try {
    await mic.applyConstraints({ ...constraints, ...flags });
  } catch {
    if (stale()) return [];
    await mic.applyConstraints({ ...constraints, ...requested }).catch(() => { rejected = true; });
  }
  if (stale() || mic.readyState !== "live") return [];
  const unresolved = failed();
  if (!unresolved.length || !original.deviceId) return unresolved;

  // При смене встроенного DSP Chromium иногда подтверждает команду, но
  // оставляет прежнюю обработку. Пробуем тот же вход, сохраняя исходный звук
  // до подключения проверенной замены к тому же выходу Web Audio.
  let candidate: MediaStream | undefined;
  try {
    candidate = await navigator.mediaDevices.getUserMedia({
      audio: { ...flags, deviceId: { exact: original.deviceId } }, video: false,
    });
    if (stale()) return [];
    const fresh = candidate.getAudioTracks()[0];
    if (!fresh || fresh.readyState !== "live") return failed();
    const settings = fresh.getSettings();
    if (settings.deviceId !== original.deviceId ||
        unresolved.some(key => reading(settings, key) !== requested[key]) ||
        changed.some(key => !matches(settings, key)) ||
        keys.some(key => matches(original, key) && !matches(settings, key))) return failed();
    adopt(candidate, fresh);
    candidate = undefined;
    mic.stop();
    return [];
  } catch {
    return stale() ? [] : failed();
  } finally {
    candidate?.getTracks().forEach(track => track.stop());
  }
}
