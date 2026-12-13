import { t } from "../i18n";
import { escapeHtml } from "../util/html";

const grid = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
const arrow = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5"/></svg>';

export function catalogTile(label: string, count: number, attributes: string): string {
  return `<button type="button" class="catalog-tile" ${attributes}><span class="catalog-tile-icon">${grid}</span><span class="catalog-tile-copy"><strong>${escapeHtml(label)}</strong><small>${count}</small></span><span class="catalog-tile-arrow">${arrow}</span></button>`;
}

export function catalogBack(label: string, attributes: string, destination: "profile" | "appearance" = "appearance"): string {
  const back = t(destination === "profile" ? "ap.catalog.profileBack" : "ap.catalog.back");
  return `<button type="button" class="catalog-back" aria-label="${escapeHtml(back)}" ${attributes}><span class="catalog-back-arrow">${arrow}</span><span>${escapeHtml(label)}</span></button>`;
}

export function catalogScroll(root: HTMLElement): number {
  return root.querySelector<HTMLElement>(".settings-content-body")?.scrollTop ?? 0;
}

export function restoreCatalogScroll(root: HTMLElement, top: number): void {
  const body = root.querySelector<HTMLElement>(".settings-content-body");
  if (body) body.scrollTop = top;
}
