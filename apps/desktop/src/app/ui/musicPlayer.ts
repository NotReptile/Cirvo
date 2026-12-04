import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { icon } from "../icons";
import { t } from "../i18n";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";

interface Track { id: string; title: string; source: string; provider?: string; sourcePage?: string; license?: string }
interface Playback extends Track { positionMs: number; state: "playing" | "loading" | "paused"; startedAt?: string }
interface MusicState { items: Track[]; queue: Track[]; playing?: Playback; onlineUnavailable?: boolean }

export async function moveMusicBot(fromChannelId: string, toChannelId: string, membershipId: string): Promise<void> {
  await uiContext.httpClient.post(`/api/v1/channels/${encodeURIComponent(fromChannelId)}/music/move`, { toChannelId, membershipId });
}

let configScope = "";
let available = false;
let configRetryAt = 0;
let active: { scope: string; dialog: HTMLDialogElement } | null = null;

export function renderMusicButton(): string {
  return `<button class="music-launch" type="button" aria-haspopup="dialog" hidden>
    ${icon("music", { size: 17 })}<span>${t("voice.music")}</span>${icon("chevron-down", { size: 14 })}
  </button>`;
}

export function attachMusicPlayer(): void {
  const voice = uiContext.state.voiceSnapshot;
  const account = uiContext.state.me?.id;
  const scope = voice?.channelId && voice.state === "active" && account
    ? JSON.stringify([uiContext.httpClient.baseUrl, account, voice.channelId]) : "";
  if (active && active.scope !== scope) active.dialog.close();
  if (!scope) { configScope = ""; available = false; return; }
  const buttons = uiContext.rootEl.querySelectorAll<HTMLButtonElement>(".music-launch");
  if (!buttons.length || !voice?.channelId) return;
  const channelId = voice.channelId;
  if (scope !== configScope || Date.now() >= configRetryAt) {
    if (scope !== configScope) available = false;
    configScope = scope;
    configRetryAt = Date.now() + 60_000;
    void uiContext.httpClient.get<{ enabled: boolean }>("/api/v1/music/config").then(config => {
      if (configScope !== scope) return;
      available = !!config.enabled;
      uiContext.rootEl.querySelectorAll<HTMLButtonElement>(".music-launch").forEach(button => { button.hidden = !available; });
    }).catch(() => {});
  }
  for (const button of buttons) {
    button.hidden = !available;
    bindEvent(button, "click", () => {
      if (available && !active) openPlayer(channelId, scope);
    }, "open-channel-music");
  }
}

function timestamp(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function trackSource(track: Track): string {
  const label = escapeHtml(track.provider || (track.source === "local" ? "На сервере" : "Онлайн"));
  if (!track.sourcePage?.startsWith("https://commons.wikimedia.org/wiki/File:")) return label;
  return `<a href="${escapeHtml(track.sourcePage)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(track.license ?? "")}">${label}</a>`;
}

function openPlayer(channel: string, scope: string): void {
  const endpoint = `/api/v1/channels/${encodeURIComponent(channel)}/music`;
  const client = uiContext.httpClient;
  const dialog = document.createElement("dialog");
  active = { scope, dialog };
  dialog.className = "music-dialog";
  dialog.setAttribute("aria-label", "Музыка канала");
  dialog.innerHTML = `<header><div>${icon("music")}<h2>Музыка канала</h2></div><button type="button" class="ghost" data-close aria-label="Закрыть">${icon("x")}</button></header>
    <section class="music-current"><strong data-playing>Загрузка…</strong><span data-position></span>
      <div class="music-controls" hidden><button data-action="pause"></button><button data-action="skip">Следующий</button>
      <button data-action="seek" data-step="-15" aria-label="Назад на 15 секунд">−15 с</button><button data-action="seek" data-step="15" aria-label="Вперёд на 15 секунд">+15 с</button>
      <form class="music-seek"><label>Перейти к <input aria-label="Позиция в минутах и секундах" placeholder="0:00" pattern="[0-9]{1,4}:[0-5][0-9]" required size="5"></label><button>Перейти</button></form></div>
    </section>
    <div class="music-search"><input type="search" aria-label="Искать музыку" placeholder="Песня или исполнитель" autofocus>
      <select aria-label="Источник"><option value="">Все источники</option><option value="local">На сервере</option><option value="remote">Онлайн</option></select></div>
    <p class="music-error" role="status"></p><p class="music-provider-state" role="status" hidden></p><ul class="music-results"></ul>
    <section class="music-queue"><div><h3>Очередь</h3><button data-action="clear">Очистить</button></div><ol></ol></section>`;
  document.body.append(dialog);
  const el = <T extends HTMLElement = HTMLElement>(q: string) => dialog.querySelector<T>(q)!;
  const search = el<HTMLInputElement>("[type=search]");
  const source = el<HTMLSelectElement>("select");
  let last: MusicState = { items: [], queue: [] };
  let catalogQuery = "";
  let busy = false, loadId = 0, searching = false;
  let receivedAt = performance.now();
  let debounce: ReturnType<typeof setTimeout>;
  const position = () => (last.playing?.positionMs ?? 0) + (last.playing?.state === "playing" ? performance.now() - receivedAt : 0);
  function paint() {
    const track = last.playing;
    el("[data-playing]").textContent = track?.title || "Сейчас ничего не играет";
    el("[data-position]").textContent = track?.state === "loading"
      ? "Подготовка аудио…"
      : track ? timestamp(position()) + (track.state === "paused" ? " · Пауза" : "") : "";
    el(".music-controls").hidden = !track;
    const toggle = el<HTMLButtonElement>("[data-action=pause],[data-action=resume]");
    toggle.dataset.action = track?.state === "paused" ? "resume" : "pause";
    toggle.textContent = track?.state === "paused" ? "Продолжить" : "Пауза";
    const results = last.items.filter(t => !source.value || t.source === source.value);
    const rows = results.map(t => `<li><span>${escapeHtml(t.title)}<small>${trackSource(t)}</small></span><button data-add="${escapeHtml(t.id)}" aria-label="Добавить в очередь: ${escapeHtml(t.title)}">+</button></li>`).join("") || "<li>Ничего не найдено</li>";
    const providerState = el(".music-provider-state");
    providerState.hidden = !last.onlineUnavailable;
    providerState.textContent = last.onlineUnavailable ? "Онлайн-каталог временно недоступен" : "";
    const list = el(".music-results");
    if (list.dataset.rows !== rows) { list.innerHTML = rows; list.dataset.rows = rows; }
    el(".music-queue ol").innerHTML = last.queue.map(t => `<li>${escapeHtml(t.title)}</li>`).join("") || "<li>Очередь пуста</li>";
    el<HTMLButtonElement>("[data-action=clear]").disabled = busy || !last.queue.length;
  }
  async function refresh(includeCatalog = false) {
    if (!includeCatalog && searching) return;
    if (includeCatalog) searching = true;
    const id = ++loadId;
    const query = search.value;
    try {
      const value = await client.get<MusicState>(includeCatalog ? endpoint + "?query=" + encodeURIComponent(query) : endpoint);
      if (id !== loadId || !dialog.open) return;
      if (includeCatalog) catalogQuery = query;
      last = {
        items: includeCatalog ? value.items ?? [] : last.items,
        queue: value.queue ?? [],
        playing: value.playing,
        onlineUnavailable: includeCatalog ? value.onlineUnavailable : last.onlineUnavailable,
      };
      const start = value.playing?.startedAt ? Date.parse(value.playing.startedAt) : NaN;
      const elapsed = value.playing?.state === "playing" && Number.isFinite(start) ? Math.max(0, Date.now() - start) : 0;
      receivedAt = performance.now() - elapsed;
      paint();
    } catch (error) {
      if (dialog.open && id === loadId) el(".music-error").textContent = describeError(error);
    } finally {
      if (includeCatalog && id === loadId) searching = false;
    }
  }
  async function command(action: string, id?: string, positionMs?: number) {
    if (busy) return;
    busy = true;
    el(".music-error").textContent = "";
    try {
      if (id) await client.put(endpoint, { id, query: catalogQuery });
      else await client.patch(endpoint, { action, positionMs });
      await refresh();
    } catch (error) {
      el(".music-error").textContent = describeError(error);
    } finally { busy = false; if (dialog.open) paint(); }
  }
  search.oninput = () => { ++loadId; clearTimeout(debounce); debounce = setTimeout(() => refresh(true), 180); };
  source.onchange = paint;
  dialog.onclick = event => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    if (button.hasAttribute("data-close")) { dialog.close(); return; }
    if (button.dataset.add) void command("enqueue", button.dataset.add);
    if (button.dataset.action) {
      const next = Math.max(0, Math.round(position() + Number(button.dataset.step || 0) * 1000));
      void command(button.dataset.action, undefined, button.dataset.action === "seek" ? next : undefined);
    }
  };
  el<HTMLFormElement>("form").onsubmit = event => {
    event.preventDefault();
    const [minutes, seconds] = el<HTMLInputElement>("form input").value.split(":").map(Number);
    void command("seek", undefined, (minutes * 60 + seconds) * 1000);
  };
  dialog.showModal();
  void refresh(true);
  const timer = setInterval(() => {
    if (uiContext.state.voiceSnapshot?.channelId !== channel || !uiContext.state.me) { dialog.close(); return; }
    if (!document.hidden && !busy) void refresh();
  }, 1800);
  dialog.onclose = () => {
    clearInterval(timer); clearTimeout(debounce); dialog.remove();
    if (active?.dialog === dialog) active = null;
  };
}
