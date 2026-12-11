import { bindEvent } from "../dom";
import { icon } from "../icons";
import { getLocale, onLocaleChange, t } from "../i18n";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { attachMusicResize } from "./musicPlayerResize";
import { setSliderFill } from "./shell";

import { attachMusicWheel } from "./musicWheel";
import { bindMusicCovers, coverImage } from "./musicCovers";

interface Track { id: string; title: string; source: string; provider?: string; sourcePage?: string; license?: string; artwork?: string; durationMs?: number; entryId?: string }
interface Playback extends Track { positionMs: number; state: "playing" | "loading" | "paused"; startedAt?: string }
interface MusicState { items: Track[]; queue: Track[]; playing?: Playback; onlineUnavailable?: boolean }

export async function moveMusicBot(fromChannelId: string, toChannelId: string, membershipId: string): Promise<void> {
  await uiContext.httpClient.post(`/api/v1/channels/${encodeURIComponent(fromChannelId)}/music/move`, { toChannelId, membershipId });
}

let configScope = "";
let available = false;
let configRetryAt = 0;
let active: { scope: string; dialog: HTMLDialogElement } | null = null;
let playerPosition: { x: number; y: number } | undefined;

function enableDragging(dialog: HTMLDialogElement, handle: HTMLElement, signal: AbortSignal) {
  function place(x: number, y: number) {
    x = Math.max(6, Math.min(innerWidth - dialog.offsetWidth - 6, x));
    const top = document.querySelector(".window-frame")?.getBoundingClientRect().bottom ?? 0;
    y = Math.max(top + 6, Math.min(innerHeight - dialog.offsetHeight - 6, y));
    Object.assign(dialog.style, { left: x + "px", top: y + "px", bottom: "auto", right: "auto" });
    playerPosition = { x, y };
  }
  attachMusicResize(dialog, place);
  if (playerPosition) place(playerPosition.x, playerPosition.y);
  let drag: { id: number; x: number; y: number } | undefined;
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    const rect = dialog.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.x, y: event.clientY - rect.y };
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointermove = event => {
    if (drag?.id === event.pointerId) place(event.clientX - drag.x, event.clientY - drag.y);
  };
  handle.onlostpointercapture = () => { drag = undefined; };
  handle.onkeydown = event => {
    const moves: Record<string, number[]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
    const delta = moves[event.key];
    if (!delta) return;
    event.preventDefault();
    const rect = dialog.getBoundingClientRect();
    place(rect.x + delta[0], rect.y + delta[1]);
  };
  const reposition = () => { if (playerPosition) place(playerPosition.x, playerPosition.y); };
  const observer = new ResizeObserver(reposition);
  observer.observe(dialog);
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  window.addEventListener("resize", reposition, { signal });
}

export function renderMusicButton(): string {
  return `<button class="music-launch" type="button" aria-haspopup="dialog" hidden>
    <span>${t("voice.music")}</span>${icon("chevron-down", { size: 14 })}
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
      if (active) active.dialog.close();
      else if (available) openPlayer(channelId, scope);
    }, "open-channel-music");
  }
}

function timestamp(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function sourceBadge(track: Track): string {
  const local = track.source === "local";
  const className = "music-origin " + (local ? "local" : "online");
  const label = t(local ? "music.local" : "music.online");
  if (!track.sourcePage || !/^https:\/\/(?:commons\.wikimedia\.org\/wiki\/File:|archive\.org\/details\/|rutube\.ru\/video\/|www\.youtube\.com\/watch\?v=)/.test(track.sourcePage)) {
    return `<span class="${className}">${label}</span>`;
  }
  const credit = [t("music.credit"), track.provider, track.license].filter(Boolean).join(" · ");
  return `<a class="${className}" href="${escapeHtml(track.sourcePage)}" title="${escapeHtml(credit)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

function openPlayer(channel: string, scope: string): void {
  const endpoint = `/api/v1/channels/${encodeURIComponent(channel)}/music`;
  const client = uiContext.httpClient;
  const dialog = document.createElement("dialog");
  active = { scope, dialog };
  dialog.className = "music-dialog";
  dialog.innerHTML = `<div class="music-window-body"><header class="music-current"><div tabindex="0" data-grip data-label-key="music.move"><div class="music-sleeve"><i class="vinyl-disc" aria-hidden="true"></i><span data-current-cover></span></div><div class="music-track-info"><small data-state role="status"></small><strong data-playing></strong><span data-position></span><small data-up-next></small></div></div>
      <div class="music-window-actions"><button data-action="remove_current" hidden data-title-key="music.removeCurrent" data-label-key="music.removeCurrent">${icon("trash",{size:14})}</button><button data-collapse aria-expanded="true" data-label-key="music.collapse" data-title-key="music.collapse">${icon("minimize", {size:15})}</button><button data-close data-label-key="music.close" data-title-key="music.close">${icon("x", {size:15})}</button></div></header>
    <input class="music-timeline" type="range" min="0" step="1000" hidden data-label-key="music.seek">
    <div class="music-controls" hidden><button data-action="seek" data-step="-15" data-label-key="music.back" data-title-key="music.back">${icon("rewind")}<small>15</small></button><button data-action="pause"></button><button data-action="seek" data-step="15" data-label-key="music.forward" data-title-key="music.forward">${icon("forward")}<small>15</small></button><button data-action="skip" data-label-key="music.skip" data-title-key="music.skip">${icon("track-next")}</button>
      <form class="music-seek"><input data-label-key="music.seek" placeholder="0:00" pattern="[0-9]{1,4}:[0-5][0-9]" required size="4"><button data-label-key="music.seek" data-title-key="music.seek">↵</button></form></div>
    <div class="music-columns"><section class="music-discovery">
    <div class="music-search">${icon("search", { size: 16 })}<input type="search" data-label-key="music.search" data-placeholder-key="music.search"></div>
    <div class="music-search-progress" role="status" hidden><i aria-hidden="true"></i><span data-text-key="music.searching"></span></div>
    <div class="music-feedback" hidden><span role="status"></span> <button data-retry data-text-key="common.retry"></button></div><small class="music-provider-state" role="status" hidden></small><ul class="music-results"></ul></section>
    <section class="music-queue"><div><h3><span data-text-key="music.queue"></span> <span data-count></span></h3><span data-wheel-position></span><button data-wheel="-1" data-label-key="music.prevCard">⌃</button><button data-wheel="1" data-label-key="music.nextCard">⌄</button><button data-action="clear" hidden data-text-key="music.clear"></button></div><ol tabindex="0" data-label-key="music.queue"></ol><small data-empty data-text-key="music.empty"></small></section></div></div>`;
  document.body.append(dialog);
  const el = <T extends HTMLElement = HTMLElement>(q: string) => dialog.querySelector<T>(q)!;
  const search = el<HTMLInputElement>("[type=search]");
  const lifetime = new AbortController();
  const wheel = attachMusicWheel(el<HTMLOListElement>(".music-queue ol"), el("[data-wheel-position]"), lifetime.signal);
  const covers = bindMusicCovers(dialog, key => client.getBlob(endpoint + "/covers/" + encodeURIComponent(key)), lifetime.signal);
  let catalogError = "", stateError = "", actionError = "";
  const feedback = () => {
    const message = actionError || catalogError || stateError;
    el(".music-feedback span").textContent = message ? t(message) : "";
    el(".music-feedback").hidden = !message;
    el("[data-retry]").hidden = !!actionError;
  };
  let last: MusicState = { items: [], queue: [] };
  let catalogQuery = "";
  const adding = new Map<string, Track>();
  const confirmed = new Map<string, ReturnType<typeof setTimeout>>();
  let commandTail = Promise.resolve();
  let busy = false, loadId = 0, searching = false;
  let receivedAt = performance.now();
  let debounce: ReturnType<typeof setTimeout>;
  function setSearching(value: boolean) {
    searching = value;
    el(".music-results").hidden = value;
    el(".music-results").setAttribute("aria-busy", String(value));
    el(".music-search-progress").hidden = !value;
    if (value) el(".music-provider-state").hidden = true;
  }
  const position = () => (last.playing?.positionMs ?? 0) + (last.playing?.state === "playing" ? performance.now() - receivedAt : 0);
  function paint() {
    const track = last.playing;
    const sending = adding.values().next().value;
    el("[data-playing]").textContent = track?.title || sending?.title || t("music.idle");
    const artKey = (track || sending)?.artwork || "";
    const sleeve = el("[data-current-cover]");
    if (sleeve.dataset.key !== artKey) { sleeve.dataset.key = artKey; sleeve.innerHTML = artKey ? coverImage(artKey) : ""; }
    const duration = track?.durationMs || 0;
    const timeline = el<HTMLInputElement>(".music-timeline");
    timeline.hidden = !duration;
    timeline.max = String(duration);
    if (!duration || timeline.dataset.entry !== track?.entryId || !timeline.matches(":active")) {
      timeline.value = String(duration ? position() : 0);
    }
    timeline.dataset.entry = track?.entryId ?? "";
    setSliderFill(timeline);
    el("[data-action=remove_current]").hidden = !track?.entryId;
    const stateLabel = track ? t(track.state === "loading" ? "music.prepare" : track.state === "paused" ? "music.paused" : "music.now") : sending ? t("music.adding") : "";
    const stateEl = el("[data-state]");
    if (stateEl.textContent !== stateLabel) stateEl.textContent = stateLabel;
    dialog.toggleAttribute("data-preparing", track?.state === "loading" || (!track && !!sending));
    el("[data-position]").textContent = track && track.state !== "loading" ? timestamp(position()) : "";
    el("[data-up-next]").textContent = last.queue.length ? t("music.queue") + " · " + last.queue[0].title : "";
    dialog.toggleAttribute("data-playing", track?.state === "playing");
    el(".music-controls").hidden = !track;
    const toggle = el<HTMLButtonElement>("[data-action=pause],[data-action=resume]");
    toggle.dataset.action = track?.state === "paused" ? "resume" : "pause";
    toggle.title = t(track?.state === "paused" ? "music.resume" : "music.pause");
    toggle.setAttribute("aria-label", toggle.title);
    toggle.innerHTML = icon(track?.state === "paused" ? "play" : "pause");
    const results = last.items;
    let rows = results.map(track => {
      return `<li>${coverImage(track.artwork)}<div class="music-result-copy"><span>${escapeHtml(track.title)}</span>
        <div class="music-result-meta">${sourceBadge(track)}</div>
        </div><button data-add="${escapeHtml(track.id)}" aria-label="${t("music.add")}: ${escapeHtml(track.title)}"></button></li>`;
    }).join("");
    if (!rows && !catalogError && !last.onlineUnavailable) rows = `<li>${t(search.value.trim() ? "music.noResults" : "music.searchHint")}</li>`;
    const providerState = el(".music-provider-state");
    providerState.hidden = !last.onlineUnavailable;
    providerState.textContent = last.onlineUnavailable ? t("music.onlineError") : "";
    const list = el(".music-results");
    if (list.dataset.rows !== rows) { list.innerHTML = rows; list.dataset.rows = rows; }
    for (const button of list.querySelectorAll<HTMLButtonElement>("[data-add]")) {
      const id = button.dataset.add!;
      const state = confirmed.has(id) ? "added" : adding.has(id) ? "sending" : "ready";
      if (button.dataset.enqueueState === state) continue;
      button.dataset.enqueueState = state;
      button.disabled = state === "sending";
      const label = t(state === "sending" ? "music.adding" : state === "added" ? "music.added" : "music.enqueue");
      button.innerHTML = (state === "sending" ? '<i class="music-spinner"></i>' : icon(state === "added" ? "check" : "queue-track", {size:15})) + `<span>${label}</span>`;
      button.title = label;
    }
    const queue = el(".music-queue ol");
    const signature = JSON.stringify([getLocale(), last.queue]);
    if (queue.dataset.rows !== signature) {
      queue.innerHTML = last.queue.map((track, i) => `<li><div class="music-plaque"><small>${String(i+1).padStart(2,"0")}</small>${coverImage(track.artwork)}<span class="music-wheel-title" title="${escapeHtml(track.title)}">${escapeHtml(track.title)}</span>${track.entryId ? `<button data-play-now="${escapeHtml(track.entryId)}" title="${t("music.playNow")}" aria-label="${t("music.playNow")}: ${escapeHtml(track.title)}">${icon("play",{size:14})}</button><button data-remove="${escapeHtml(track.entryId)}" aria-label="${t("music.remove")}: ${escapeHtml(track.title)}">${icon("x",{size:14})}</button>` : ""}</div></li>`).join("");
      queue.dataset.rows = signature;
      wheel.draw();
    }
    covers();
    el("[data-empty]").hidden = !!last.queue.length;
    el("[data-count]").textContent = last.queue.length ? String(last.queue.length) : "";
    const clear = el<HTMLButtonElement>("[data-action=clear]");
    if (!last.queue.length && clear === document.activeElement) search.focus({ preventScroll: true });
    clear.hidden = !last.queue.length;
    el<HTMLButtonElement>("[data-action=clear]").disabled = busy || !last.queue.length;
  }
  async function refresh(includeCatalog = false) {
    if (!includeCatalog && searching) return;
    if (includeCatalog) setSearching(true);
    const id = ++loadId;
    const query = search.value;
    try {
      const value = await client.get<MusicState>(includeCatalog ? endpoint + "?query=" + encodeURIComponent(query) : endpoint);
      if (id !== loadId || !dialog.open) return;
      stateError = "";
      if (includeCatalog) catalogError = "";
      feedback();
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
    } catch {
      if (dialog.open && id === loadId) {
        if (includeCatalog) { catalogError = "music.catalogError"; last.items = []; }
        else stateError = "music.stateError";
        feedback(); paint();
      }
    } finally {
      if (includeCatalog && id === loadId) setSearching(false);
    }
  }
  function enqueue(id: string) {
    const track = last.items.find(item => item.id === id);
    if (!track || adding.has(id)) return;
    const query = catalogQuery;
    clearTimeout(confirmed.get(id));
    confirmed.delete(id);
    adding.set(id, track);
    actionError = ""; feedback(); paint();
    commandTail = commandTail.then(async () => {
      try {
        await client.put(endpoint, {id, query});
        if (!dialog.open) return;
        confirmed.set(id, setTimeout(() => { confirmed.delete(id); if (dialog.open) paint(); }, 2400));
        paint();
        await refresh();
      } catch {
        actionError = "music.addError"; feedback();
      } finally {
        adding.delete(id);
        if (dialog.open) paint();
      }
    });
  }
  function command(action: string, positionMs?: number, entryId?: string) {
    if (busy) return;
    busy = true;
    actionError = ""; feedback();
    commandTail = commandTail.then(async () => {
      try {
        await client.patch(endpoint, { action, positionMs, entryId });
        if (dialog.open) await refresh();
      } catch {
        actionError = "music.actionError"; feedback();
      } finally { busy = false; if (dialog.open) paint(); }
    });
  }
  search.oninput = () => {
    ++loadId;
    setSearching(true);
    catalogError = ""; actionError = ""; feedback();
    clearTimeout(debounce);
    debounce = setTimeout(() => refresh(true), 300);
  };
  dialog.onclick = event => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    if (button.hasAttribute("data-retry")) { void refresh(true); return; }
    if (button.hasAttribute("data-collapse")) {
      const compact = dialog.toggleAttribute("data-compact");
      button.title = t(compact ? "music.expand" : "music.collapse");
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-expanded", String(!compact));
      button.innerHTML = icon(compact ? "maximize" : "minimize", {size:15});
      return;
    }
    if (button.hasAttribute("data-close")) { dialog.close(); return; }
    if (button.dataset.wheel) { wheel.by(Number(button.dataset.wheel)); return; }
    if (button.dataset.playNow) { command("play_now", undefined, button.dataset.playNow); return; }
    if (button.dataset.remove) { command("remove", undefined, button.dataset.remove); return; }
    if (button.dataset.action === "remove_current") { command("remove_current",undefined,last.playing?.entryId); return; }
    if (button.dataset.add) enqueue(button.dataset.add);
    if (button.dataset.action) {
      const next = Math.max(0, Math.round(position() + Number(button.dataset.step || 0) * 1000));
      void command(button.dataset.action, button.dataset.action === "seek" ? next : undefined);
    }
  };
  el<HTMLFormElement>("form").onsubmit = event => {
    event.preventDefault();
    const [minutes, seconds] = el<HTMLInputElement>("form input").value.split(":").map(Number);
    void command("seek", (minutes * 60 + seconds) * 1000);
  };
  el<HTMLInputElement>(".music-timeline").onchange = e => command("seek", Number((e.target as HTMLInputElement).value));
  function translateControls() {
    dialog.setAttribute("aria-label", t("voice.music"));
    el("[data-collapse]").dataset.labelKey = el("[data-collapse]").dataset.titleKey =
      dialog.hasAttribute("data-compact") ? "music.expand" : "music.collapse";
    for (const node of dialog.querySelectorAll<HTMLElement>("[data-text-key]")) node.textContent = t(node.dataset.textKey!);
    for (const node of dialog.querySelectorAll<HTMLElement>("[data-label-key]")) node.setAttribute("aria-label", t(node.dataset.labelKey!));
    for (const node of dialog.querySelectorAll<HTMLElement>("[data-title-key]")) node.title = t(node.dataset.titleKey!);
    search.placeholder = t(search.dataset.placeholderKey!);
  }
  translateControls();
  el("[data-playing]").textContent = t("music.loading");
  const unsubscribe = onLocaleChange(() => {
    translateControls();
    feedback();
    paint();
  });
  lifetime.signal.addEventListener("abort", unsubscribe, {once: true});
  dialog.show();
  enableDragging(dialog, el("[data-grip]"), lifetime.signal);
  const focused = () => dialog.toggleAttribute("data-focused", document.hasFocus() && !document.hidden);
  focused();
  window.addEventListener("focus", focused, { signal: lifetime.signal });
  window.addEventListener("blur", () => dialog.removeAttribute("data-focused"), { signal: lifetime.signal });
  document.addEventListener("visibilitychange", focused, { signal: lifetime.signal });
  dialog.onkeydown = event => {
    if (event.key === "Escape") { event.stopPropagation(); dialog.close(); }
  };
  void refresh(true);
  const timer = setInterval(() => {
    if (uiContext.state.voiceSnapshot?.channelId !== channel || !uiContext.state.me) { dialog.close(); return; }
    if (!document.hidden && !busy) void refresh();
  }, 1800);
  dialog.onclose = () => {
    lifetime.abort();
    for (const timer of confirmed.values()) clearTimeout(timer);
    clearInterval(timer); clearTimeout(debounce); dialog.remove();
    if (active?.dialog === dialog) active = null;
  };
}
