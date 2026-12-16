import { getLocale, t } from "../i18n";
import { icon } from "../icons";
import { musicText } from "./musicPlayerText";
import type { Track } from "./musicPlayerLibrary";

const pageSize = 80;
const defaults = { artist: "", uploader: "", days: "", order: "" };
const normalize = (text: string) => text.trim().toLowerCase().replaceAll("ё", "е");

function filterTracks(items: Track[], query: string, filter: typeof defaults, today: number) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const artist = normalize(filter.artist);
  const after = new Date(today);
  if (filter.days) after.setDate(after.getDate() - Number(filter.days) + 1);
  const results = items.filter(track => {
    if (track.source !== "local") return false;
    if (filter.uploader && (track.addedBy?.id || "-") !== filter.uploader) return false;
    if (artist && !normalize(track.artist || "").includes(artist)) return false;
    if (filter.days && !(Date.parse(track.addedAt || "") >= after.getTime())) return false;
    if (!words.length) return true;
    const title = normalize(track.title + " " + (track.artist || ""));
    return words.every(word => title.includes(word));
  });
  const sort = filter.order;
  if (!sort) return results;
  const byTime = sort === "newest" || sort === "oldest";
  const direction = sort === "newest" || sort === "longest" ? -1 : 1;
  // Compute each key once. Unknown dates and durations always stay at the end.
  return results.map(track => {
    const value = byTime ? Date.parse(track.addedAt || "") : track.durationMs;
    return { track, key: value && Number.isFinite(value) ? direction * value : Infinity };
  }).sort((a, b) => a.key - b.key).map(item => item.track);
}

export const libraryControls = `
  <div class="music-filters" hidden>
    <div class="music-filter-options">
      <label><span></span><input data-artist list="music-artists" autocomplete="off"></label>
      <datalist id="music-artists"></datalist>
      <label><span></span><select data-uploader></select></label>
      <label><span></span><select data-days></select></label>
      <label class="music-sort"><span></span><select data-order></select></label>
    </div>
    <div><button type="button" data-filter-reset></button><button type="button" data-filter-show></button></div>
  </div>
  <div class="music-filter-status" hidden>
    <span role="status"></span>
    <button type="button" data-filter-reset>${icon("x", {size: 13})}</button>
  </div>`;

export const libraryPages = `
  <div class="music-pages" hidden>
    <button type="button" data-page-prev>${icon("chevron-down", { size: 15 })}</button>
    <select data-page></select>
    <button type="button" data-page-next>${icon("chevron-down", { size: 15 })}</button>
  </div>`;

export function attachMusicFilters(root: HTMLElement, changed: () => void) {
  const el = <T extends HTMLElement = HTMLElement>(q: string) => root.querySelector<T>(q)!;
  const search = el<HTMLInputElement>("[type=search]");
  const panel = el(".music-filters");
  const open = el<HTMLButtonElement>("[data-filters]");
  const artist = el<HTMLInputElement>("[data-artist]");
  const uploader = el<HTMLSelectElement>("[data-uploader]");
  const days = el<HTMLSelectElement>("[data-days]");
  const order = el<HTMLSelectElement>("[data-order]");
  const pages = el<HTMLSelectElement>("[data-page]");
  const previous = el<HTMLButtonElement>("[data-page-prev]");
  const next = el<HTMLButtonElement>("[data-page-next]");
  const status = el(".music-filter-status");
  let local = false, page = 0;
  let filter = { ...defaults };
  let artists: string[] = [];
  let previousItems: Track[] | undefined;
  let previousSettings = "", previousFilter = "", previousPages = "";
  let matches: Track[] = [];
  const selected = () => Object.values(filter).some(Boolean);

  function suggest() {
    const q = normalize(artist.value);
    const names: HTMLOptionElement[] = [];
    for (const name of artists) {
      if (!q || normalize(name).includes(q)) names.push(new Option(name));
      if (names.length >= 40) break;
    }
    el("datalist").replaceChildren(...names);
  }

  function options(items: Track[], showUploader: boolean) {
    const authors = new Map<string, string>();
    const names = new Set<string>();
    let dates = false, duration = false;
    for (const item of items) {
      if (item.source !== "local") continue;
      if (showUploader) authors.set(item.addedBy?.id || "-", item.addedBy?.displayName || musicText("unknown"));
      if (item.artist?.trim()) names.add(item.artist.trim());
      dates ||= Number.isFinite(Date.parse(item.addedAt || ""));
      duration ||= (item.durationMs || 0) > 0;
    }
    if (authors.size < 2) filter.uploader = "";
    const collator = new Intl.Collator(getLocale(), { numeric: true, sensitivity: "base" });
    artists = [...names].sort(collator.compare);
    artist.value = filter.artist;
    artist.placeholder = musicText("all");
    suggest();
    uploader.replaceChildren(new Option(musicText("all"), ""),
      ...[...authors].sort((a,b) => collator.compare(a[1],b[1])).map(([id,name]) => new Option(name, id)));
    days.replaceChildren(new Option(musicText("anyTime"), ""), new Option(musicText("today"), "1"),
      new Option(musicText("lastWeek"), "7"), new Option(musicText("lastMonth"), "30"));
    const sorts = [new Option(musicText("default"), "")];
    if (dates) sorts.push(new Option(musicText("newest"), "newest"), new Option(musicText("oldest"), "oldest"));
    if (duration) sorts.push(new Option(musicText("shortest"), "shortest"), new Option(musicText("longest"), "longest"));
    order.replaceChildren(...sorts);
    for (const control of [uploader, days, order] as const) {
      const field = control === uploader ? "uploader" : control === days ? "days" : "order";
      control.value = filter[field];
      if (!control.value) filter[field] = control.value = "";
    }
    function label(input: HTMLElement, name: "artist" | "uploader" | "added" | "sort", enabled: boolean) {
      input.previousElementSibling!.textContent = musicText(name);
      input.parentElement!.hidden = !enabled;
    }
    label(artist, "artist", !!artists.length || !!filter.artist);
    label(uploader, "uploader", showUploader && authors.size > 1);
    label(days, "added", dates || !!filter.days);
    label(order, "sort", sorts.length > 1);
    // В небольшой библиотеке без тегов часто доступна одна сортировка.
    // Она применяется сразу и оставляет список и онлайн-поиск открытыми.
    const simple = sorts.length > 1 && !artists.length && !filter.artist &&
      authors.size < 2 && !dates && !filter.days;
    const host = simple ? el(".music-search") : el(".music-filter-options");
    const labelElement = order.parentElement!;
    if (labelElement.parentElement !== host) host.append(labelElement);
    order.setAttribute("aria-label", musicText("sort"));
    if (simple && !panel.hidden) {
      panel.hidden = true;
      open.setAttribute("aria-expanded", "false");
      local = !!search.value.trim();
    }
    open.title = musicText("filters");
    open.setAttribute("aria-label", open.title);
    open.hidden = simple || (!local && !el(".music-filter-options label:not([hidden])"));
    el(".music-filters [data-filter-reset]").textContent = musicText("reset");
    const reset = el(".music-filter-status [data-filter-reset]");
    reset.title = musicText("reset");
    reset.setAttribute("aria-label", reset.title);
    previous.title = musicText("previous");
    previous.setAttribute("aria-label", previous.title);
    next.title = musicText("next");
    next.setAttribute("aria-label", next.title);
    pages.setAttribute("aria-label", musicText("page"));
  }

  function close() {
    if (panel.hidden) return false;
    panel.hidden = true;
    open.setAttribute("aria-expanded", "false");
    local = selected() || !!search.value.trim();
    changed();
    (open.hidden ? search : open).focus({preventScroll:true});
    return true;
  }
  open.onclick = () => {
    if (close()) return;
    panel.hidden = false;
    open.setAttribute("aria-expanded", "true");
    local = true;
    changed();
    panel.querySelector<HTMLElement>("label:not([hidden]) :is(input, select)")?.focus();
  };
  el("[data-filter-show]").onclick = close;
  for (const reset of root.querySelectorAll<HTMLButtonElement>("[data-filter-reset]")) {
    reset.onclick = () => {
      filter = { ...defaults };
      search.value = "";
      previousItems = undefined;
      local = !panel.hidden;
      changed();
      if (panel.hidden) search.focus();
    };
  }
  artist.oninput = () => { filter.artist = artist.value; suggest(); changed(); };
  uploader.onchange = () => { filter.uploader = uploader.value; changed(); };
  days.onchange = () => { filter.days = days.value; changed(); };
  order.onchange = () => { filter.order = order.value; changed(); };
  previous.onclick = () => { --page; changed(); };
  next.onclick = () => { ++page; changed(); };
  pages.onchange = () => { page = pages.selectedIndex; changed(); };

  function render(items: Track[], serverQuery: string, showUploader?: boolean) {
    const query = local ? search.value.trim() : serverQuery;
    const today = filter.days ? new Date().setHours(0,0,0,0) : 0;
    const settings = JSON.stringify([showUploader, getLocale(), !!serverQuery]);
    const updated = items !== previousItems || settings !== previousSettings;
    if (updated) {
      previousItems = items;
      previousSettings = settings;
      // Only offer collection controls on the complete library, never the
      // server's short combined list of local and online search results.
      // Older servers omit this setting and return at most 40 local tracks.
      options(serverQuery || showUploader === undefined ? [] : items, !!showUploader);
    }
    const key = JSON.stringify([query, filter, today]);
    if (updated || previousFilter !== key) {
      if (previousFilter !== key) page = 0;
      previousFilter = key;
      matches = selected() || local && query ? filterTracks(items, query, filter, today) : items;
    }
    const total = matches.length;
    const label = local ? musicText("searchLibrary") : t("music.search");
    if (search.placeholder !== label) {
      search.placeholder = label;
      search.setAttribute("aria-label", label);
    }
    open.toggleAttribute("data-active", local);
    order.toggleAttribute("data-active", !!filter.order);
    status.hidden = !local || !panel.hidden;
    if (!status.hidden) {
      const text = musicText("library") + " · " + total;
      if (status.firstElementChild!.textContent !== text) status.firstElementChild!.textContent = text;
    }
    if (!panel.hidden) el("[data-filter-show]").textContent = musicText("show") + " · " + total;
    const count = Math.ceil(total / pageSize);
    page = Math.max(0, Math.min(page, count - 1));
    pages.parentElement!.hidden = count <= 1 || !panel.hidden;
    const pageKey = getLocale() + ":" + total;
    if (count > 1 && pageKey !== previousPages) {
      previousPages = pageKey;
      pages.replaceChildren(...Array.from({ length: count }, (_, n) =>
        new Option(`${n * pageSize + 1}–${Math.min(total, (n + 1) * pageSize)} ${musicText("of")} ${total}`, String(n))));
    }
    if (count > 1) {
      pages.selectedIndex = page;
      previous.disabled = page === 0;
      next.disabled = page === count - 1;
    }
    return {
      key: key + "/" + page,
      results: count > 1 ? matches.slice(page * pageSize, (page + 1) * pageSize) : matches,
    };
  }
  return { close, render, get local() { return local; } };
}
