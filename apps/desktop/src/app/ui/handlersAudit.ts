import { bindEvent } from "../dom";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { exportAuditCsv, exportAuditCsvFromServer, refreshAuditResults } from "./activity";
import { loadAudit, loadMembers } from "./loaders";

export function attachAuditRegion(): void {
  uiContext.rootEl.querySelector<HTMLButtonElement>("#open-members")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#open-members"),
        "click",
        async () => {
          uiContext.state.modal = "members";
          render();
          await loadMembers();
        },
        "bind-431914",
      )
    : undefined;

  const root = uiContext.rootEl;
  const reset = () => {
    uiContext.state.auditFilter = { action: "", actor: "", from: "", to: "", targetType: "" };
    if (uiContext.state.auditExport?.error) uiContext.state.auditExport = undefined;
  };
  const focusAuthor = () => root.querySelector<HTMLInputElement>("#audit-filter-actor")?.focus();
  bindEvent(root.querySelector(".activity-period"), "click", event => {
    if ((event.target as Element).closest(".cirvo-input-control")) return;
    root.querySelector<HTMLButtonElement>(".activity-period .cirvo-input-trigger")?.click();
  }, "audit-period-open");
  for (const field of ["action", "target", "actor", "from", "to"] as const) {
    const input = root.querySelector<HTMLSelectElement | HTMLInputElement>(`#audit-filter-${field}`);
    if (!input) continue;
    bindEvent(input, field === "actor" ? "input" : "change", () => {
      uiContext.state.auditFilter[field === "target" ? "targetType" : field] = input.value;
      if (uiContext.state.auditExport?.error) uiContext.state.auditExport = undefined;
      refreshAuditResults();
    }, "audit-filter");
  }
  bindEvent(root.querySelector("#audit-filter-clear"), "click", () => {
    reset();
    // The DOM reconciler preserves edits even when an input loses focus.
    for (const input of root.querySelectorAll<HTMLInputElement>(".activity-filters input")) input.value = "";
    render(new Set(["modal"]));
    focusAuthor();
  }, "audit-reset");
  bindEvent(root.querySelector("#audit-retry"), "click", () => {
    void loadAudit();
    focusAuthor();
  }, "audit-retry");
  bindEvent(root.querySelector("#audit-export-csv"), "click", exportAuditCsv, "audit-export-csv");
  bindEvent(root.querySelector("#audit-export-full"), "click", exportAuditCsvFromServer, "audit-export-full");
  bindEvent(root.querySelector("#open-audit"), "click", () => {
    uiContext.state.pinsPopupOpen = false;
    uiContext.state.modal = "audit";
    reset();
    void loadAudit();
    focusAuthor();
    // Load names in parallel when the member list hasn't been opened yet.
    if (!uiContext.state.members.length && !uiContext.state.membersLoading) void loadMembers();
  }, "audit-open");
}
