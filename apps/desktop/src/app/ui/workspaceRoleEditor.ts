import { bindEvent } from "../dom";
import { t } from "../i18n";
import { icon } from "../icons";
import { roleDisplayName } from "../roleName";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { WorkspaceRole, WorkspaceRoleDraft, WorkspaceRolesState } from "../types";
import { escapeHtml } from "../util/html";
import { canWorkspace } from "./capabilities";
import { memberCountLabel } from "./members";
import { changesCopy } from "./settingsChanges";

const groups = [
  ["management", "roles.management", "sliders", /^(workspace|role|member|audit|invite)\./],
  ["channels", "hk.cat.channels", "channel-text", /^channel\./],
  ["messages", "hk.cat.messages", "mail", /^message\./],
  ["voice", "volume.voice", "channel-voice", /^voice\./],
] as const;

type RoleView = { appearance: boolean; members: boolean; group: string };

// The same choices survive a realtime repaint or a switch between roles, but
// never leak to a different editor. Only rs.draft contributes to the PATCH.
const views = new WeakMap<WorkspaceRolesState, RoleView>();
export function roleView(rs: WorkspaceRolesState): RoleView {
  let view = views.get(rs);
  if (!view) {
    view = { appearance: false, members: false, group: groups[0][0] };
    views.set(rs, view);
  }
  return view;
}

export function roleTint(color?: string | null): string {
  return color && /^#[\da-f]{6}$/i.test(color) ? color : "var(--text-mute)";
}

export function draftTitle(role: WorkspaceRole, draft: WorkspaceRoleDraft): string {
  return draft.name === role.name ? roleDisplayName(role) : draft.name;
}

export function roleHeader(role: WorkspaceRole, draft: WorkspaceRoleDraft, view: RoleView, count: number): string {
  const title = escapeHtml(draftTitle(role, draft).trim() || roleDisplayName(role));
  const style = changesCopy().style;
  return `<header class="ws-role-hero" style="--role-tint:${roleTint(draft.color)}">
    <span class="ws-role-icon">${icon(role.code === "owner" ? "shield" : "person", {size: 24})}</span>
    <div class="ws-role-heading">
      <h3 data-tooltip="${title}" dir="auto">${title}</h3>
      <span>${memberCountLabel(count)} · <span class="ws-role-rank">${t("roles.priority", {rank: draft.position})}</span></span>
    </div>
    <button id="role-appearance" class="ghost" type="button" aria-controls="role-appearance-fields"
        aria-label="${style}" aria-expanded="${view.appearance}">
      ${icon("palette", {size: 16})}<span>${style}</span>
    </button>
  </header>`;
}

export function roleAppearance(role: WorkspaceRole, draft: WorkspaceRoleDraft, view: RoleView, disabled: boolean): string {
  const locked = role.code === "owner";
  return `<fieldset id="role-appearance-fields" class="roles-fieldset role-editor-fields"
      aria-label="${changesCopy().style}" ${view.appearance ? "" : "hidden"} ${disabled ? "disabled" : ""}>
    <div class="roles-detail-header">
      <label for="role-name" class="cc-field-label">${t("roles.roleName")}
        ${locked || disabled ? `<span class="role-lock" data-tooltip="${t("management.readOnly")}">${icon("lock", {size: 13})}</span>` :
          role.system ? `<span class="role-lock" data-tooltip="${t("roles.builtInRole")}">${icon("shield", {size: 13})}</span>` : ""}
      </label>
      <input id="role-name" class="role-name-input" type="text" aria-label="${t("roles.roleName")}"
        value="${escapeHtml(draftTitle(role, draft))}" maxlength="64" ${locked ? "disabled" : ""} />
    </div>
    <div class="role-field role-color-field">
      <label for="role-color" class="cc-field-label">${t("ap.accent.label")}</label>
      <input id="role-color" type="color" value="${escapeHtml(draft.color || "#888888")}" />
      <button type="button" id="role-color-clear" class="ghost" aria-label="${t("roles.noColor")}"
        data-tooltip="${t("roles.noColor")}" ${draft.color ? "" : "disabled"}>${icon("rewind", {size:15})}</button>
    </div>
    <label class="role-field role-position-field" data-tooltip="${t("roles.priorityHint")}">
      <span class="cc-field-label">${t("roles.rolePriority")}</span>
      <input id="role-position" type="number" min="0" step="1" aria-describedby="role-position-hint" value="${draft.position}" />
    </label>
    <p id="role-position-hint" hidden>${t("roles.priorityHint")}</p>
    <label class="role-field role-field-check ws-role-switch">
      <span>${t("roles.separateGroupInTheMemberList")}</span>
      <input type="checkbox" role="switch" id="role-hoisted" ${draft.hoisted ? "checked" : ""} />
    </label>
  </fieldset>`;
}

export function rolePermissions(
  draft: WorkspaceRoleDraft, view: RoleView,
  { workspaceId, disabled, protectManagement }: { workspaceId: string; disabled: boolean; protectManagement: boolean },
): string {
  const row = (action: string) => {
    const checked = draft.baseActionMask.includes(action);
    const protectedRight = action === "role.manage" && protectManagement;
    const label = escapeHtml(uiContext.actionLabel(action));
    if (protectedRight && checked) return `<div class="ws-role-switch" data-role-locked="${action}">
      <span>${label}</span>
      <span class="ws-role-protected">${icon("lock", {size: 14})}${t("roles.alwaysOn")}</span>
    </div>`;
    const locked = protectedRight || !checked && !canWorkspace(action, workspaceId);
    return `<label class="ws-role-switch"><span>${label}</span>
      <input type="checkbox" role="switch" data-role-action="${action}" ${checked ? "checked" : ""} ${locked ? "disabled" : ""} />
    </label>`;
  };
  return `<section class="role-permission-fields">
    <div class="ws-role-groups">
      <h4 id="role-permissions-title">${t("roles.permissions")}</h4>
      <div role="tablist" aria-labelledby="role-permissions-title">
        ${groups.map(([id, label, glyph]) => `<button type="button" role="tab" data-role-group="${id}"
            id="role-tab-${id}" aria-selected="${id === view.group}" tabindex="${id === view.group ? 0 : -1}"
            aria-controls="role-rights-${id}">${icon(glyph, {size: 15})}${t(label)}</button>`).join("")}
      </div>
    </div>
    ${groups.map(([id, , , match]) => `<div role="tabpanel" aria-labelledby="role-tab-${id}" id="role-rights-${id}"
        ${id === view.group ? "" : "hidden"} ${disabled ? 'tabindex="0"' : ""}>
      <fieldset class="roles-fieldset ws-role-rights" ${disabled ? "disabled" : ""}>
        ${uiContext.ALL_PERMISSION_ACTIONS.filter(action => match.test(action)).map(row).join("")}
      </fieldset>
    </div>`).join("")}
  </section>`;
}

// Inputs update the header without remounting a focused color/number control.
export function updateRolePreview(role: WorkspaceRole, draft: WorkspaceRoleDraft): void {
  const root = uiContext.rootEl;
  const hero = root.querySelector<HTMLElement>(".ws-role-hero");
  const item = root.querySelector<HTMLElement>(".workspace-roles .roles-list-item.active");
  const title = draftTitle(role, draft).trim() || roleDisplayName(role);
  for (const node of [hero?.querySelector("h3"), item?.querySelector<HTMLElement>(".role-name")]) {
    if (!node) continue;
    node.textContent = title;
    node.dataset.tooltip = title;
  }
  const rank = hero?.querySelector(".ws-role-rank");
  if (rank) rank.textContent = t("roles.priority", { rank: draft.position });
  for (const element of [hero, item]) element?.style.setProperty("--role-tint", roleTint(draft.color));
}

export function bindRoleView(rs: WorkspaceRolesState): void {
  const view = roleView(rs);
  const scope = uiContext.rootEl.querySelector(".workspace-roles");
  if (!scope) return;
  for (const key of ["appearance", "members"] as const) {
    const button = scope.querySelector<HTMLButtonElement>(`#role-${key}`);
    const panel = scope.querySelector<HTMLElement>(`#role-${key}-fields`);
    if (!button || !panel) continue;
    bindEvent(button, "click", () => {
      view[key] = !view[key];
      // Membership checks and sorting are only needed while the roster is open.
      if (key === "members") { render(); return; }
      button.setAttribute("aria-expanded", String(view[key]));
      panel.hidden = !view[key];
    }, "role-disclosure");
  }
  const strip = scope.querySelector(".ws-role-groups [role=tablist]");
  const buttons = Array.from(scope.querySelectorAll<HTMLButtonElement>("[data-role-group]"));
  for (const button of buttons) {
    bindEvent(button, "click", () => {
      view.group = button.dataset.roleGroup!;
      for (const tab of buttons) {
        const active = tab === button;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        const panel = scope.querySelector<HTMLElement>(`#${tab.getAttribute("aria-controls")}`);
        if (panel) panel.hidden = !active;
      }
    }, "role-group");
  }
  bindEvent(strip, "keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      (index + step + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[next].focus();
    buttons[next].click();
  }, "role-groups-nav");
}
