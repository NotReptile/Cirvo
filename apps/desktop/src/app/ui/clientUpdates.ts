import { queueRender } from "../runtime";
import { uiContext } from "../state";
import { checkForUpdate, supportsClientUpdates } from "../tauriUpdater";

let timer: number | undefined;
let generation = 0;

function refreshSettings(): void {
  if (uiContext.state.modal === "settings" && uiContext.state.settings.tab === "server")
    queueRender("modal");
}

export async function refreshClientUpdate(): Promise<void> {
  if (!supportsClientUpdates() || !["idle", "current", "unavailable"].includes(uiContext.updatePhase)) return;
  const { httpClient } = uiContext;
  const session = httpClient.getTokens();
  if (!session) return;
  const server = httpClient.baseUrl;
  const attempt = ++generation;
  uiContext.updatePhase = "checking";
  refreshSettings();
  const update = await checkForUpdate(server, session.accessToken);
  if (attempt !== generation) return;
  if (server !== uiContext.httpClient.baseUrl || session.sessionId !== uiContext.httpClient.getTokens()?.sessionId) {
    uiContext.updatePhase = "idle";
    return;
  }
  uiContext.updateHandle = update ?? null;
  uiContext.updatePhase = update ? "available" : update === null ? "current" : "unavailable";
  if (update) queueRender("all");
  else refreshSettings();
}

export function startClientUpdates(): void {
  if (!supportsClientUpdates() || timer !== undefined) return;
  void refreshClientUpdate();
  timer = window.setInterval(() => void refreshClientUpdate(), 6 * 3600 * 1000);
}

export function stopClientUpdates(): void {
  ++generation;
  if (timer !== undefined) window.clearInterval(timer);
  timer = undefined;
  uiContext.updateHandle = null;
  uiContext.updatePhase = "idle";
  uiContext.updatePct = null;
}
