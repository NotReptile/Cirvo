import { bindEvent } from "../dom";
import { confirmDialog } from "../dialogs";
import { icon } from "../icons";
import { getLocale, onLocaleChange, t } from "../i18n";
import { watchForeground, watchMotion } from "../motion";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { isApiError } from "../../network/httpClient";
import { attachMusicResize } from "./musicPlayerResize";
import { attachMusicTimeline } from "./musicTimeline";
import { setMusicBotBanner, setMusicBotName } from "./musicIdentity";
import type { MusicArtwork } from "../types";
import { musicText, type LibraryError } from "./musicPlayerText";
import { attachMusicFilters, libraryControls, libraryPages } from "./musicPlayerFilters";
import { attachMusicCatalog, timestamp, type Track, type Download } from "./musicPlayerLibrary";
import { attachMusicWheel } from "./musicWheel";
import { bindMusicCovers, coverImage } from "./musicCovers";
import "./musicPlayer.css";

interface Playback extends Track { positionMs: number; state: "playing" | "loading" | "paused"; startedAt?: string }
interface MusicState {
  items: Track[];
  queue: Track[];
  playing?: Playback;
  onlineUnavailable?: boolean;
  downloads?: Download[];
  libraryRevision?: string;
  musicShowUploader?: boolean;
  musicAutoSave?: boolean;
  musicCacheAvailable?: boolean;
}

export async function moveMusicBot(fromChannelId: string, toChannelId: string, membershipId: string): Promise<void> {
  await uiContext.httpClient.post(`/api/v1/channels/${encodeURIComponent(fromChannelId)}/music/move`, { toChannelId, membershipId });
}

let configScope = "";
let available = false;
let configRetryAt = 0;
let configRequest = 0;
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
    // Keep focus on the last keyboard control. The title is a drag handle,
    // not a selectable block of text or a draggable cover image.
    event.preventDefault();
    const rect = dialog.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.x, y: event.clientY - rect.y };
    handle.dataset.dragging = "";
    handle.setPointerCapture(event.pointerId);
  };
  handle.onpointermove = event => {
    if (drag?.id === event.pointerId) place(event.clientX - drag.x, event.clientY - drag.y);
  };
  handle.onlostpointercapture = () => { drag = undefined; delete handle.dataset.dragging; };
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
    ${icon("music", { size: 18 })}<span>${t("voice.music")}</span>${icon("chevron-down", { size: 14 })}
  </button>`;
}

function currentScope() {
  const voice = uiContext.state.voiceSnapshot;
  const account = uiContext.state.me?.id;
  return voice?.channelId && voice.state === "active" && account
    ? JSON.stringify([uiContext.httpClient.baseUrl, account, voice.channelId]) : "";
}

export function showMusicPlayer(): boolean {
  const scope = currentScope();
  const channelId = uiContext.state.voiceSnapshot?.channelId;
  if (!scope || scope !== configScope || !available || !channelId) return false;
  if (active?.scope === scope && active.dialog.open) {
    if (active.dialog.hasAttribute("data-compact")) active.dialog.querySelector<HTMLButtonElement>("[data-collapse]")?.click();
    active.dialog.querySelector<HTMLInputElement>("[type=search]")?.focus({ preventScroll: true });
  } else openPlayer(channelId, scope);
  return true;
}

// A settings write takes priority over an older in-flight public response.
type MusicIdentity = MusicArtwork & {musicBotName?: string; musicBotBanner?: string};

export function updateMusicIdentity(settings: MusicIdentity): void {
  configRequest++;
  configRetryAt = 0;
  setMusicBotName(settings.musicBotName);
  setMusicBotBanner(settings.musicBotBanner, settings);
}

function musicScope(): string {
  const account = uiContext.state.me?.id;
  // A listener can open the bot profile from the channel list before joining.
  return currentScope() || (account && uiContext.rootEl.querySelector("[data-music-name]")
    ? JSON.stringify([uiContext.httpClient.baseUrl, account]) : "");
}

export function attachMusicPlayer(): void {
  const scope = currentScope();
  if (active && active.scope !== scope) active.dialog.close();
  const identity = musicScope();
  if (configScope !== identity) {
    configScope = identity;
    configRequest++;
    configRetryAt = 0;
    available = false;
    if (!identity) {
      setMusicBotName(undefined);
      setMusicBotBanner(undefined);
    }
  }
  if (!identity) return;
  const buttons = uiContext.rootEl.querySelectorAll<HTMLButtonElement>(".music-launch");
  if (Date.now() >= configRetryAt) {
    configRetryAt = Date.now() + 60_000;
    const request = ++configRequest;
    void uiContext.httpClient.get<MusicIdentity & { enabled: boolean }>("/api/v1/music/config").then(config => {
      if (request !== configRequest || configScope !== identity || musicScope() !== identity) return;
      available = !!scope && !!config.enabled;
      setMusicBotName(config.musicBotName);
      setMusicBotBanner(config.musicBotBanner, config);
      uiContext.rootEl.querySelectorAll<HTMLButtonElement>(".music-launch").forEach(button => { button.hidden = !available; });
    }).catch(() => {});
  }
  for (const button of buttons) {
    button.hidden = !available;
    bindEvent(button, "click", () => {
      if (active) active.dialog.close();
      else showMusicPlayer();
    }, "open-channel-music");
  }
}

function openPlayer(channel: string, scope: string): void {
  const endpoint = `/api/v1/channels/${encodeURIComponent(channel)}/music`;
  const client = uiContext.httpClient;
  const dialog = document.createElement("dialog");
  active = { scope, dialog };
  dialog.className = "music-dialog";
  dialog.innerHTML = `<div class="music-window-body">
    <header class="music-current">
      <div tabindex="0" data-grip data-label-key="music.move">
        <div class="music-sleeve">
          <i class="vinyl-disc" aria-hidden="true"></i>
          <span data-current-cover></span>
        </div>
        <div class="music-track-info">
          <small data-state role="status"></small>
          <strong data-playing dir="auto"></strong>
          <span data-position></span><small data-up-next></small>
        </div>
      </div>
      <div class="music-window-actions">
        <button data-action="remove_current" hidden data-title-key="music.removeCurrent" data-label-key="music.removeCurrent">${icon("trash",{size:15})}</button>
        <button data-collapse aria-expanded="true" data-label-key="music.collapse" data-title-key="music.collapse">${icon("minimize", {size:15})}</button>
        <button data-close data-label-key="music.close" data-title-key="music.close">${icon("x", {size:16})}</button>
      </div>
    </header>
    <input class="music-timeline" type="range" min="0" step="1000" hidden data-label-key="music.timeline">
    <div class="music-controls" hidden>
      <button data-action="seek" data-step="-15" data-label-key="music.back" data-title-key="music.back">${icon("rewind")}<small>15</small></button>
      <button data-action="pause"></button>
      <button data-action="seek" data-step="15" data-label-key="music.forward" data-title-key="music.forward">${icon("forward")}<small>15</small></button>
      <button data-action="skip" data-label-key="music.skip" data-title-key="music.skip">${icon("track-next")}</button>
    </div>
    <div class="music-feedback" hidden>
      <span role="status"></span>
      <button type="button" data-retry>${icon("retry", { size: 14 })}<span data-text-key="common.retry"></span></button>
    </div>
    <div class="music-columns">
      <section class="music-discovery">
        <div class="music-search">
          ${icon("search", { size: 16 })}
          <input type="search" data-label-key="music.search" data-placeholder-key="music.search">
          <button type="button" data-filters aria-expanded="false" hidden>${icon("sliders", { size: 16 })}</button>
        </div>
        ${libraryControls}
        <div class="music-search-progress" role="status" hidden><i class="music-spinner" aria-hidden="true"></i><span data-text-key="music.searching"></span></div>
        <small class="music-provider-state" role="status" hidden></small>
        <ul class="music-results"></ul>
        ${libraryPages}
      </section>
      <section class="music-queue">
        <div class="music-queue-header">
          <h3 data-text-key="music.queue"></h3>
          <span class="music-count" hidden><span data-wheel-position></span> / <span data-count></span></span>
          <button data-wheel="-1" data-label-key="music.prevCard" data-title-key="music.prevCard">${icon("chevron-down", {size: 16})}</button>
          <button data-wheel="1" data-label-key="music.nextCard" data-title-key="music.nextCard">${icon("chevron-down", {size: 16})}</button>
          <button data-action="clear" hidden>${icon("trash",{size:14})}<span data-text-key="music.clear"></span></button>
        </div>
        <ol tabindex="0" data-label-key="music.queue"></ol>
        <div class="music-queue-empty">${icon("queue-track", {size: 22})}<span data-empty data-text-key="music.empty"></span></div>
      </section>
    </div>
  </div>`;
  document.body.append(dialog);
  const el = <T extends HTMLElement = HTMLElement>(q: string) => dialog.querySelector<T>(q)!;
  const setText = (selector: string, value: string) => {
    const node = el(selector);
    if (node.textContent !== value) node.textContent = value;
  };
  const search = el<HTMLInputElement>("[type=search]");
  const lifetime = new AbortController();
  const queue = el<HTMLOListElement>(".music-queue ol");
  const wheel = attachMusicWheel(queue, el("[data-wheel-position]"), lifetime.signal);
  const covers = bindMusicCovers(dialog, key => client.getBlob(endpoint + "/covers/" + encodeURIComponent(key)), lifetime.signal);
  const catalog = attachMusicCatalog(el(".music-results"), lifetime.signal);
  const filters = attachMusicFilters(el(".music-discovery"), () => paint());
  const requestQuery = () => filters.local ? "" : search.value.trim();
  let catalogError = "", stateError = "", actionError = "";
  let deleteError: LibraryError | undefined;
  const feedback = () => {
    const message = actionError || catalogError || stateError;
    setText(".music-feedback [role=status]", deleteError ? musicText(deleteError) : message ? t(message) : "");
    el(".music-feedback").hidden = !message && !deleteError;
    el("[data-retry]").hidden = !!actionError || !!deleteError;
  };
  let last: MusicState = { items: [], queue: [] };
  let catalogQuery = "";
  const adding = new Map<string, Track>();
  const confirmed = new Map<string, ReturnType<typeof setTimeout>>();
  let commandTail = Promise.resolve();
  let busy = false, loadId = 0, searching = false, loading = false;
  let queueSignature = "";
  let receivedAt = performance.now();
  let debounce: ReturnType<typeof setTimeout>;
  function setSearching(value: boolean) {
    searching = value;
    el(".music-discovery").toggleAttribute("data-searching", value);
    el(".music-results").hidden = value;
    el(".music-results").setAttribute("aria-busy", String(value));
    el(".music-search-progress").hidden = !value;
    if (value) el(".music-provider-state").hidden = true;
  }
  // Consecutive seeks share the playback revision. A PATCH rotates this ID
  // even when a song is paused. Never retarget a queued seek from a GET poll.
  type Seek = { position: number; playback: { entryId?: string }; replacingEntry?: boolean; applied?: boolean };
  let pendingSeek: Seek | undefined;
  function position() {
    if (pendingSeek) return pendingSeek.position;
    const elapsed = last.playing?.state === "playing" ? performance.now() - receivedAt : 0;
    return (last.playing?.positionMs ?? 0) + elapsed;
  }
  const timeline = attachMusicTimeline(el(".music-timeline"), el("[data-position]"), () => ({
    duration: last.playing?.durationMs ?? 0,
    position: position(),
    showTime: !!last.playing && (last.playing.state !== "loading" || !!last.playing.durationMs),
  }), ms => command("seek", ms));
  function paint() {
    const track = last.playing;
    const sending = adding.values().next().value;
    const title = track?.title || sending?.title || t("music.idle");
    const current = el("[data-playing]");
    if (current.textContent !== title) current.textContent = title;
    const artKey = (track || sending)?.artwork || "";
    const sleeve = el("[data-current-cover]");
    const artChanged = sleeve.dataset.key !== artKey;
    if (artChanged) { sleeve.dataset.key = artKey; sleeve.innerHTML = artKey ? coverImage(artKey) : ""; }
    timeline.render();
    el("[data-action=remove_current]").hidden = !track?.entryId;
    const stateLabel = track ? t(track.state === "loading" ? "music.prepare" : track.state === "paused" ? "music.paused" : "music.now") : sending ? t("music.adding") : "";
    setText("[data-state]", stateLabel);
    dialog.toggleAttribute("data-preparing", track?.state === "loading" || (!track && !!sending));
    setText("[data-up-next]", last.queue.length ? t("music.queue") + " · " + last.queue[0].title : "");
    dialog.toggleAttribute("data-playing", track?.state === "playing");
    el(".music-controls").hidden = !track;
    const toggle = el<HTMLButtonElement>("[data-action=pause],[data-action=resume]");
    const action = track?.state === "paused" ? "resume" : "pause";
    if (toggle.dataset.action !== action || !toggle.firstElementChild) {
      toggle.dataset.action = action;
      toggle.innerHTML = icon(action === "resume" ? "play" : "pause");
    }
    toggle.title = t(action === "resume" ? "music.resume" : "music.pause");
    toggle.setAttribute("aria-label", toggle.title);
    const providerState = el(".music-provider-state");
    providerState.hidden = !last.onlineUnavailable;
    setText(".music-provider-state", last.onlineUnavailable ? t("music.onlineError") : "");
    const showUploader = last.musicShowUploader === true;
    const page = filters.render(last.items, catalogQuery, last.musicShowUploader);
    const catalogChanged = catalog({
      results: page.results,
      downloads: catalogQuery || filters.local ? [] : last.downloads ?? [],
      empty: catalogError || last.onlineUnavailable ? "" : t(catalogQuery || filters.local ? "music.noResults" : "music.searchHint"),
      query: page.key, adding, confirmed,
      showUploader,
      autoSave: last.musicAutoSave === true && last.musicCacheAvailable === true,
    });

    const signature = JSON.stringify([getLocale(), last.queue]);
    const queueChanged = signature !== queueSignature;
    if (queueChanged) {
      queueSignature = signature;
      const focused = queue.contains(document.activeElement);
      queue.innerHTML = last.queue.map((track, i) => {
        const title = escapeHtml(track.title);
        const id = escapeHtml(track.entryId || "");
        return `<li data-entry="${id}">
          <div class="music-plaque">
            ${coverImage(track.artwork, track.id)}
            <div class="music-wheel-copy">
              <span class="music-wheel-title" title="${title}" dir="auto">${title}</span>
              <small><span class="music-wheel-index">${String(i+1).padStart(2,"0")}</span>
                ${track.durationMs ? `<span class="music-duration">${timestamp(track.durationMs)}</span>` : ""}
              </small>
            </div>
            <span class="music-queue-actions">
              ${id ? `<button data-play-now="${id}" title="${t("music.playNow")}" aria-label="${t("music.playNow")}: ${title}">${icon("play",{size:16})}</button>
                <button data-remove="${id}" title="${t("music.remove")}" aria-label="${t("music.remove")}: ${title}">${icon("x",{size:15})}</button>` : ""}
            </span>
          </div>
        </li>`;
      }).join("");
      wheel.draw();
      if (focused) (last.queue.length ? queue : search).focus({preventScroll:true});
    }
    if (artChanged || queueChanged || catalogChanged) covers();
    el(".music-queue-empty").hidden = !!last.queue.length;
    el(".music-count").hidden = !last.queue.length;
    setText("[data-count]", last.queue.length ? String(last.queue.length) : "");
    for (const button of queue.parentElement!.querySelectorAll<HTMLButtonElement>("[data-wheel]")) {
      button.hidden = last.queue.length < 2;
    }
    const clear = el<HTMLButtonElement>("[data-action=clear]");
    if (!last.queue.length && clear === document.activeElement) search.focus({ preventScroll: true });
    clear.hidden = !last.queue.length;
    clear.disabled = busy || !last.queue.length;
  }
  let lastCatalogAt = 0, recentOnlineUntil = 0;
  async function refresh(mode: "state" | "catalog" | "sync" = "state"): Promise<void> {
    if (!dialog.open || (mode !== "catalog" && searching)) return;
    if (mode === "catalog") setSearching(true);
    loading = true;
    const includeCatalog = mode !== "state";
    const id = ++loadId;
    const query = requestQuery();
    const acknowledgedSeek = pendingSeek?.applied ? pendingSeek : undefined;
    try {
      const suffix = query ? "?query=" + encodeURIComponent(query) : "?query=&library=all";
      const value = await client.get<MusicState>(includeCatalog ? endpoint + suffix : endpoint);
      if (id !== loadId || !dialog.open) return;
      stateError = "";
      if (includeCatalog) {
        catalogError = "";
        catalogQuery = query;
        lastCatalogAt = Date.now();
      }
      if (value.playing?.source === "remote" && value.playing.id !== last.playing?.id) {
        recentOnlineUntil = Date.now() + 120_000;
      }
      // A revision is cheap to obtain with the regular playback poll. Older
      // servers have no revision, so check only briefly after an online play.
      const changed = value.musicShowUploader !== last.musicShowUploader || (value.libraryRevision !== undefined
        ? value.libraryRevision !== last.libraryRevision
        : value.musicAutoSave === undefined && Date.now() < recentOnlineUntil && Date.now() - lastCatalogAt >= 16_000);
      feedback();
      // Only a GET issued after PATCH can confirm the target. An older poll
      // can already see a rotated entryId while the PATCH response is in flight.
      if (value.playing?.id !== last.playing?.id ||
          (!pendingSeek?.replacingEntry && value.playing?.entryId !== last.playing?.entryId)) {
        pendingSeek = undefined;
        timeline.cancel();
      } else if (pendingSeek === acknowledgedSeek) pendingSeek = undefined;
      if (!value.playing?.durationMs) timeline.cancel();
      last = {
        items: includeCatalog ? value.items ?? [] : last.items,
        queue: value.queue ?? [],
        playing: value.playing,
        downloads: value.downloads,
        musicShowUploader: value.musicShowUploader,
        musicAutoSave: value.musicAutoSave,
        musicCacheAvailable: value.musicCacheAvailable,
        libraryRevision: includeCatalog ? value.libraryRevision : last.libraryRevision,
        onlineUnavailable: includeCatalog ? value.onlineUnavailable : last.onlineUnavailable,
      };
      const start = value.playing?.startedAt ? Date.parse(value.playing.startedAt) : NaN;
      const elapsed = value.playing?.state === "playing" && Number.isFinite(start) ? Math.max(0, Date.now() - start) : 0;
      receivedAt = performance.now() - elapsed;
      if (mode === "catalog") setSearching(false);
      paint();
      if (!includeCatalog && !query && changed && !catalogError) await refresh("sync");
    } catch {
      if (dialog.open && id === loadId) {
        if (includeCatalog) {
          catalogError = "music.catalogError";
          if (mode === "catalog") last.items = [];
        } else stateError = "music.stateError";
        feedback(); paint();
      }
    } finally {
      if (id === loadId) {
        loading = false;
        if (mode === "catalog" && searching) setSearching(false);
      }
    }
  }

  let deleting = false;
  async function deleteFromServer(id: string) {
    const track = last.items.find(item => item.id === id && item.source === "local" && item.canDelete);
    if (!track || deleting) return;
    deleting = true;
    const confirmed = await confirmDialog({
      title: musicText("confirmDelete"),
      body: track.title,
      confirmLabel: musicText("delete"),
      danger: true,
    });
    if (!confirmed || !dialog.open || currentScope() !== scope) {
      deleting = false;
      return;
    }
    actionError = ""; deleteError = undefined; feedback();
    commandTail = commandTail.then(async () => {
      try {
        if (!dialog.open || currentScope() !== scope) return;
        await client.del<void>(endpoint + "/library/" + encodeURIComponent(id));
        if (!dialog.open) return;
        last.items = last.items.filter(item => item.id !== id);
        paint();
        if (!requestQuery()) await refresh("sync");
      } catch (error) {
        if (!dialog.open) return;
        const status = isApiError(error) ? error.status : 0;
        deleteError = status === 409 ? "inUse" : status === 403 ? "denied" : status === 404 ? "missing" : "failed";
        if (status === 404) last.items = last.items.filter(item => item.id !== id);
        feedback(); paint();
      } finally {
        deleting = false;
      }
    });
  }
  function enqueue(id: string) {
    const track = last.items.find(item => item.id === id);
    if (!track || adding.has(id)) return;
    const query = catalogQuery;
    clearTimeout(confirmed.get(id));
    confirmed.delete(id);
    adding.set(id, track);
    actionError = ""; deleteError = undefined; feedback(); paint();
    commandTail = commandTail.then(async () => {
      try {
        if (currentScope() !== scope) return;
        await client.put(endpoint, {id, query});
        if (!dialog.open) return;
        if (track.source === "remote") recentOnlineUntil = Date.now() + 120_000;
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
    const seek: Seek | undefined = action === "seek" && positionMs !== undefined
      ? {
          position: positionMs,
          playback: pendingSeek?.playback ?? { entryId: last.playing?.entryId },
          replacingEntry: pendingSeek?.replacingEntry,
        } : undefined;
    if (busy && !(seek && pendingSeek)) return;
    pendingSeek = seek;
    busy = true;
    if (seek) timeline.render();
    actionError = ""; deleteError = undefined; feedback();
    commandTail = commandTail.then(async () => {
      try {
        if (currentScope() !== scope || (seek && (!dialog.open || seek !== pendingSeek))) return;
        if (seek) seek.replacingEntry = true;
        const result = await client.patch<{ entryId?: string } | undefined>(endpoint, {
          action, positionMs, entryId: seek ? seek.playback.entryId : entryId,
        });
        if (seek) {
          if (result?.entryId) seek.playback.entryId = result.entryId;
          seek.applied = true;
        }
        if (seek && seek !== pendingSeek) return;
        if (dialog.open) await refresh();
      } catch (error) {
        if (seek && seek.playback === pendingSeek?.playback && isApiError(error) && error.status === 409) {
          pendingSeek = undefined;
          timeline.cancel();
          actionError = "music.playbackChanged";
          feedback();
          if (dialog.open) await refresh();
        } else if (!seek || seek === pendingSeek) {
          pendingSeek = undefined;
          actionError = "music.actionError"; feedback();
        }
      } finally {
        if (!pendingSeek || pendingSeek === seek) busy = false;
        if (dialog.open) paint();
      }
    });
  }
  search.oninput = () => {
    if (filters.local) { paint(); return; }
    ++loadId;
    setSearching(true);
    catalogError = ""; actionError = ""; deleteError = undefined; feedback();
    clearTimeout(debounce);
    debounce = setTimeout(() => refresh("catalog"), search.value.trim() ? 300 : 0);
  };
  dialog.onclick = event => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    if (button.hasAttribute("data-retry")) { void refresh("catalog"); return; }
    if (button.dataset.deleteTrack) { void deleteFromServer(button.dataset.deleteTrack); return; }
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
      if (button.dataset.action !== "seek") { command(button.dataset.action); return; }
      if (!last.playing) return;
      const next = Math.max(0, Math.round(position() + Number(button.dataset.step || 0) * 1000));
      command("seek", last.playing.durationMs ? Math.min(next, last.playing.durationMs) : next);
    }
  };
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
  watchMotion(el(".vinyl-disc"), "content", playing => dialog.toggleAttribute("data-vinyl", playing));
  dialog.onkeydown = event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      if (!timeline.cancel() && !filters.close()) dialog.close();
    }
  };
  void refresh("catalog");
  let timer: ReturnType<typeof setInterval> | undefined;
  const poll = () => {
    if (currentScope() !== scope) { dialog.close(); return; }
    if (!busy && !loading && !searching) void refresh();
  };
  const unwatch = watchForeground(foreground => {
    dialog.toggleAttribute("data-focused", foreground);
    clearInterval(timer);
    if (!foreground) timeline.cancel();
    if (foreground) {
      if (timer !== undefined) poll();
      timer = setInterval(poll, 1800);
    }
  });
  lifetime.signal.addEventListener("abort", unwatch, { once: true });
  dialog.onclose = () => {
    lifetime.abort();
    for (const timer of confirmed.values()) clearTimeout(timer);
    clearInterval(timer); clearTimeout(debounce); dialog.remove();
    if (active?.dialog === dialog) active = null;
  };
}
