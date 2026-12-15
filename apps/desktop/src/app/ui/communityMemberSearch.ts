import { bindEvent } from "../dom";
import { icon } from "../icons";
import { changesCopy } from "./settingsChanges";

export function memberSearch(): string {
  const label = changesCopy().search;
  return `<label class="community-search">${icon("search", { size: 15 })}
    <input type="search" aria-label="${label}" placeholder="${label}" autocomplete="off" />
  </label>`;
}

export function bindMemberSearch(panel: Element | null, selector: string, filter?: {
  role: HTMLSelectElement;
  select: (code: string) => void;
  assigned: (code: string) => string[] | undefined;
}): void {
  const input = panel?.querySelector<HTMLInputElement>(".community-search input");
  if (!input || !panel) return;
  const apply = () => {
    const query = input.value.toLocaleLowerCase().trim();
    const role = filter?.role.value;
    const assigned = role && new Set(filter?.assigned(role));
    const rows = panel.querySelectorAll<HTMLElement>(selector);
    let matches = 0;
    for (const row of rows) {
      // The other cells contain every role option, even unassigned roles.
      const identity = row instanceof HTMLTableRowElement ? row.cells[0] : row;
      row.hidden = (!!query && !identity.textContent?.toLocaleLowerCase().includes(query)) ||
        (!!assigned && row.dataset.memberRole !== role && !assigned.has(row.dataset.member ?? ""));
      if (!row.hidden) matches++;
    }
    const count = panel.querySelector<HTMLOutputElement>(".management-count");
    if (count && count.value !== String(matches)) count.value = String(matches);
    const empty = panel.querySelector<HTMLElement>(".community-empty");
    if (empty) empty.hidden = (!query && !role) || matches > 0;
  };
  bindEvent(input, "input", apply, "community-filter");
  if (filter) bindEvent(filter.role, "change", () => {
    filter.select(filter.role.value);
    apply();
  }, "community-role-filter");
  apply();
}

export const noMembers = () => `<p class="settings-hint community-empty" role="status" hidden>${changesCopy().empty}</p>`;
