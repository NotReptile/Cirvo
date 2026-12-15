import { getLocale, t } from "../i18n";
import { icon } from "../icons";
import { escapeHtml } from "../util/html";
import { coverImage } from "./musicCovers";
import { musicText } from "./musicPlayerText";

export interface Track {
  id: string;
  title: string;
  artist?: string;
  addedBy?: { id: string; displayName: string };
  addedAt?: string;
  source: string;
  provider?: string;
  sourcePage?: string;
  license?: string;
  artwork?: string;
  durationMs?: number;
  entryId?: string;
  canDelete?: boolean;
}

export interface Download {
  id: string;
  title: string;
  status: "pending" | "error";
  durationMs?: number;
}

export function timestamp(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function recordingInfo(track: Track, view: CatalogView, date: Intl.DateTimeFormat): string {
  const rows: string[] = [];
  let note = "";
  function field(key: "uploader" | "artist" | "added" | "source", value: string) {
    rows.push(`<dt>${musicText(key)}</dt><dd dir="auto">${escapeHtml(value)}</dd>`);
  }
  if (track.artist) field("artist", track.artist);
  if (track.source === "local") {
    if (view.showUploader) field("uploader", track.addedBy?.displayName || musicText("unknown"));
    const time = Date.parse(track.addedAt || "");
    if (Number.isFinite(time)) field("added", date.format(time));
  } else if (view.autoSave) {
    note = `<small>${musicText("autoSave")}</small>`;
  }
  const credit = [track.provider, track.license].filter(Boolean).join(" · ");
  if (track.sourcePage && /^https:\/\/(?:commons\.wikimedia\.org\/wiki\/File:|archive\.org\/details\/|rutube\.ru\/video\/|www\.youtube\.com\/watch\?v=)/.test(track.sourcePage)) {
    note += `<a href="${escapeHtml(track.sourcePage)}" target="_blank" rel="noopener noreferrer">${escapeHtml(credit || musicText("source"))} ↗</a>`;
  } else if (credit) field("source", credit);
  return (rows.length ? `<dl>${rows.join("")}</dl>` : "") + note;
}

function resultRow(track: Track, view: CatalogView, date: Intl.DateTimeFormat, open: boolean): string {
  const title = escapeHtml(track.title);
  const id = escapeHtml(track.id);
  const local = track.source === "local";
  const remove = local && track.canDelete === true;
  const details = recordingInfo(track, view, date);
  const badge = `class="music-origin ${local ? "local" : "online"}"`;
  const label = t(local ? "music.local" : "music.online");
  return `<li data-track="${id}">
    ${coverImage(track.artwork, track.id)}
    <div class="music-result-copy">
      <button type="button" class="music-title-toggle" data-title-toggle="${id}" title="${title}" disabled>
        <span dir="auto">${title}</span>${icon("chevron-down", { size: 13 })}
      </button>
      <div class="music-result-meta">
        ${details ? `<button type="button" ${badge} data-track-info="${id}" title="${t("music.credit")}" aria-label="${t("music.credit")}: ${title}" aria-expanded="${open}">${label}${icon("chevron-down", { size: 12 })}</button>` : `<span ${badge}>${label}</span>`}
        ${track.durationMs ? `<span class="music-duration">${timestamp(track.durationMs)}</span>` : ""}
        ${remove ? `<button type="button" data-delete-track="${id}" aria-label="${musicText("delete")}: ${title}" title="${musicText("delete")}">${icon("trash", {size: 13})}</button>` : ""}
      </div>
    </div>
    <button type="button" data-add="${id}" aria-label="${t("music.add")}: ${title}"></button>
    ${details ? `<div class="music-record-info"${open ? "" : " hidden"}>${details}</div>` : ""}
  </li>`;
}

function downloadRow(track: Download): string {
  const pending = track.status === "pending";
  return `<li class="music-transfer" data-download-status="${pending ? "pending" : "error"}">
    <span class="music-cover">${pending ? '<i class="music-spinner"></i>' : icon("download", {size: 16})}</span>
    <div class="music-result-copy">
      <span class="music-transfer-title" dir="auto">${escapeHtml(track.title)}</span>
      <small role="status">${musicText(pending ? "downloading" : "downloadFailed")}</small>
    </div>
    ${track.durationMs ? `<span class="music-duration">${timestamp(track.durationMs)}</span>` : ""}
  </li>`;
}

interface CatalogView {
  results: Track[];
  downloads: Download[];
  empty: string;
  query: string;
  showUploader: boolean;
  autoSave: boolean;
  adding: ReadonlyMap<string, Track>;
  confirmed: ReadonlyMap<string, ReturnType<typeof setTimeout>>;
}

export function attachMusicCatalog(list: HTMLElement, signal: AbortSignal) {
  let signature = "";
  let lastQuery: string | undefined;
  const expanded = new Set<string>();
  const details = new Set<string>();

  function titleState(button: HTMLButtonElement, open: boolean) {
    button.setAttribute("aria-expanded", String(open));
    const label = musicText(open ? "collapse" : "reveal");
    button.setAttribute("aria-label", label + ": " + button.textContent!.trim());
  }

  // Read all line-clamp measurements before changing any layouts. A short
  // title remains ordinary text without an extra tab stop.
  function measure() {
    if (!list.clientWidth) return;
    const measured = Array.from(list.querySelectorAll<HTMLButtonElement>("[data-title-toggle]"), button => {
      const title = button.firstElementChild!;
      return { button, overflows: title.scrollHeight > title.clientHeight + 1 };
    });
    for (const { button, overflows } of measured) {
      const open = expanded.has(button.dataset.titleToggle!);
      button.disabled = !open && !overflows;
      if (button.disabled) {
        button.removeAttribute("aria-label");
        button.removeAttribute("aria-expanded");
      } else titleState(button, open);
    }
  }
  const observer = new ResizeObserver(measure);
  observer.observe(list);
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  list.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-title-toggle], [data-track-info]");
    if (!button || button.disabled) return;
    const row = button.closest("li")!;
    if (button.dataset.trackInfo) {
      const id = button.dataset.trackInfo;
      if (details.has(id)) details.delete(id); else details.add(id);
      button.setAttribute("aria-expanded", String(details.has(id)));
      row.querySelector<HTMLElement>(".music-record-info")!.hidden = !details.has(id);
    } else {
      const id = button.dataset.titleToggle!;
      if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
      titleState(button, expanded.has(id));
      if (!expanded.has(id)) measure();
    }
    // Keep the start of the chosen row visible when the title grows.
    if (row.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom) {
      row.scrollIntoView({ block: row.offsetHeight < list.clientHeight ? "nearest" : "start" });
    }
  }, { signal });

  return function render(view: CatalogView) {
    const { results, downloads, empty, query, adding, confirmed } = view;
    const next = JSON.stringify([getLocale(), query, results, downloads, empty, view.showUploader, view.autoSave]);
    const changed = signature !== next;
    if (changed) {
      signature = next;
      const previous = list.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
      const focused = previous?.closest("li")?.dataset.track;
      const action = ["[data-add]", "[data-title-toggle]", "[data-track-info]", "[data-delete-track]"]
        .find(selector => previous?.matches(selector));
      if (query !== lastQuery) {
        expanded.clear();
        details.clear();
        list.scrollTop = 0;
      }
      lastQuery = query;
      const date = new Intl.DateTimeFormat(getLocale(), {day: "numeric", month: "short", year: "numeric"});
      list.innerHTML = downloads.map(downloadRow).join("") + results.map(track => resultRow(track, view, date, details.has(track.id))).join("")
        || (empty ? `<li class="music-no-results">${escapeHtml(empty)}</li>` : "");
      if (focused && action) {
        const row = Array.from(list.children).find(row => row.getAttribute("data-track") === focused);
        row?.querySelector<HTMLButtonElement>(action)?.focus({ preventScroll: true });
      }
    }
    let badgesChanged = false;
    for (const button of list.querySelectorAll<HTMLButtonElement>("[data-add]")) {
      const id = button.dataset.add!;
      const state = confirmed.has(id) ? "added" : adding.has(id) ? "sending" : "ready";
      if (button.dataset.enqueueState === state) continue;
      badgesChanged = true;
      button.dataset.enqueueState = state;
      button.disabled = state === "sending";
      const label = t(state === "sending" ? "music.adding" : state === "added" ? "music.added" : "music.enqueue");
      const glyph = state === "sending" ? '<i class="music-spinner"></i>' : icon(state === "added" ? "check" : "queue-track", {size:15});
      button.innerHTML = glyph + `<span>${label}</span>`;
      button.title = label;
    }
    if (changed || badgesChanged) measure();
    return changed;
  };
}
