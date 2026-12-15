import { confirmDialog, promptDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { roleDisplayName } from "../roleName";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { WorkspaceRole, WorkspaceRoleDraft, WorkspaceRolesState } from "../types";
import { icon } from "../icons";
import { bindMemberSearch, memberSearch, noMembers } from "./communityMemberSearch";
import { changeBar, changesCopy, confirmChanges, resetEditedControls, updateChangeBar } from "./settingsChanges";
import { escapeHtml } from "../util/html";
import { loadMembers, slugify } from "./loaders";
import { selectWorkspace } from "./session";
import { canWorkspace, unavailablePermissionsModal } from "./capabilities";
import {
  bindRoleView, draftTitle, roleAppearance, roleHeader, rolePermissions, roleTint, roleView, updateRolePreview,
} from "./workspaceRoleEditor";

export function isAssistantWorkspaceRole(role: WorkspaceRole): boolean {
  return role.bot === "assistant" || role.code === "bot.assistant";
}

export function canAssignWorkspaceRole(role: WorkspaceRole): boolean {
  return role.assignable !== false && role.code !== "owner" && !isAssistantWorkspaceRole(role);
}

export function roleRank(userId: string, roles: WorkspaceRole[], primary?: string): number | undefined {
  const assigned = roles.filter((role) => role.memberUserIds.includes(userId) || role.system && role.code === primary);
  return assigned.length ? Math.max(...assigned.map((role) => role.position)) : undefined;
}

export function assignableRolesFor(userId: string, workspaceId: string, roles = uiContext.state.wsRoles): WorkspaceRole[] {
  const { state } = uiContext;
  const actor = state.me?.id;
  const workspace = state.workspaces.find((item) => item.id === workspaceId);
  const target = state.members.find((item) => item.userId === userId);
  if (!actor || !workspace || !target || target.bot || !canWorkspace("member.manage_role", workspaceId)) return [];
  const owner = workspace.ownerId === actor || workspace.role === "owner";
  if ((target.role === "owner" || workspace.ownerId === userId) && actor !== userId) return [];
  const editorRank = roleRank(actor, roles, workspace.role);
  const targetRank = roleRank(userId, roles, target.role);
  if (!owner && (editorRank === undefined || actor !== userId && (targetRank === undefined || targetRank >= editorRank))) return [];
  return roles.filter((role) => canAssignWorkspaceRole(role) && role.code !== target.role &&
    !(actor === userId && role.memberUserIds.includes(actor) && role.baseActionMask.includes("role.manage")) &&
    (owner || role.position < editorRank! && role.baseActionMask.every((action) => canWorkspace(action, workspaceId))));
}

function assistantRoleMember(role: WorkspaceRole) {
  return uiContext.state.members.find((member) => member.bot === "assistant" && member.role === role.code);
}

function roleMemberCount(role: WorkspaceRole): number {
  return isAssistantWorkspaceRole(role) ? Number(!!assistantRoleMember(role)) : role.memberUserIds.length;
}

export function workspaceRoleDraftIsDirty(
  selected: WorkspaceRole,
  draft: WorkspaceRoleDraft,
): boolean {
  return (
    draft.name !== selected.name ||
    draft.color !== (selected.color ?? "") ||
    draft.position !== selected.position ||
    draft.hoisted !== selected.hoisted ||
    (!isAssistantWorkspaceRole(selected) &&
      JSON.stringify([...draft.baseActionMask].sort()) !==
        JSON.stringify([...selected.baseActionMask].sort()))
  );
}


export function renderWorkspaceRolesModal(embedded = false): string {
  const rs = uiContext.state.workspaceRoles;
  const ws = uiContext.state.workspaces.find((w) => w.id === rs.workspaceId);
  if (!ws) return "";
  const selected = rs.roles.find((r) => r.id === rs.selectedRoleId);
  if (!canWorkspace("role.manage", ws.id)) return unavailablePermissionsModal();
  const actor = uiContext.state.me?.id ?? "";
  const isOwner = ws.role === "owner" || ws.ownerId === actor;
  const draft = rs.draft;

  const view = roleView(rs);
  const list = `<div class="roles-list">
    <div class="roles-list-header">
      <span>${t("modal.roles")}</span>
      <button id="role-create" class="ghost" type="button" aria-label="${t("roles.createRole")}" data-tooltip="${t("roles.createRole")}"
        ${rs.saving || rs.loading ? "disabled" : ""}>${icon("plus", { size: 16 })}</button>
    </div>
    <ul>${rs.roles.map(role => {
      const active = role.id === rs.selectedRoleId;
      const title = active && draft ? draftTitle(role, draft).trim() || roleDisplayName(role) : roleDisplayName(role);
      return `<li class="roles-list-item${active ? " active" : ""}" data-select-role="${escapeHtml(role.id)}"
          tabindex="0" role="button" aria-pressed="${active}" draggable="${isOwner && role.code !== "owner" && !rs.saving}"
          style="--role-tint:${roleTint(active && draft ? draft.color : role.color)}">
        <span class="role-color-dot"></span>
        <span class="role-name" data-tooltip="${escapeHtml(title)}" dir="auto">${escapeHtml(title)}</span>
        ${isAssistantWorkspaceRole(role) ? `<span class="role-badge">${t("roles.bot")}</span>` : ""}
        <span class="role-count" data-tooltip="${t("roles.membersWithThisRole")}">${roleMemberCount(role)}</span>
      </li>`;
    }).join("")}</ul>
  </div>`;

  const detail = (() => {
    if (rs.loading) return `<div class="roles-empty" role="status">${t("common.loading")}</div>`;
    if (!selected || !draft)
      return `<div class="roles-empty">${rs.error ? escapeHtml(rs.error) : t("roles.chooseARoleOrCreateOne")}</div>`;
    const dirty = workspaceRoleDraftIsDirty(selected, draft);
    const isAssistant = isAssistantWorkspaceRole(selected);
    const editable = canEditRole(selected);
    const pending = savingRole.get(rs) === selected.id;
    const ownRole = selected.memberUserIds.includes(actor) || selected.code === ws.role;
    const count = roleMemberCount(selected);
    return `
      <div class="roles-detail">
        ${roleHeader(selected, draft, view, count)}
        ${roleAppearance(selected, draft, view, !editable || pending)}
        ${!editable ? `<span class="settings-hint">${t("roles.hierarchyLimit")}</span>` : ""}
        ${isAssistant
          ? `<div class="settings-hint">${t("roles.assistantPermissionsHint")}</div>`
          : rolePermissions(draft, view, {
            workspaceId: ws.id, disabled: !editable || pending, protectManagement: ownRole || selected.code === "owner",
          })}
        <section class="role-members-panel">
          <button type="button" id="role-members" aria-controls="role-members-fields" aria-expanded="${view.members}">
            ${icon("users", {size: 16})}${t("roles.members", {count})}${icon("chevron-down", {size: 15})}
          </button>
          <div id="role-members-fields" ${view.members ? "" : "hidden"}>
            ${isAssistant ? "" : `<div class="ws-role-member-search">${memberSearch()}
              <span class="settings-hint">${changesCopy().immediate}</span></div>`}
            <div class="roles-members-grid">${view.members ? renderRoleMembersAssignment(selected) : ""}</div>
            ${noMembers()}
          </div>
        </section>
        ${editable && !selected.system && !(ownRole && selected.baseActionMask.includes("role.manage")) ? `<button id="role-delete" class="ghost" ${rs.saving ? "disabled" : ""}>${icon("trash", {size:15})} ${t("roles.deleteRole")}</button>` : ""}
        ${rs.error ? `<div class="roles-error" role="alert">${escapeHtml(rs.error)}</div>` : ""}
        ${changeBar("role-save", editable && dirty, rs.saving)}
      </div>
    `;
  })();

  const editor = `<div class="modal-body roles-modal-body workspace-roles">${list}${detail}</div>`;
  if (embedded) return editor;
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide roles-modal" role="dialog" aria-labelledby="roles-heading">
        <div class="modal-header">
          <h3 id="roles-heading">${t("modal.roles")} · ${escapeHtml(ws.name)}</h3>
          <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">${icon("x", {size: 18})}</button>
        </div>
        ${editor}
      </div>
    </div>
  `;
}

export async function openWorkspaceRolesModal(
  workspaceId: string,
  embedded = false,
): Promise<void> {
  if (!embedded) uiContext.state.modal = "workspaceRoles";
  uiContext.state.workspaceRoles = {
    workspaceId,
    loading: true,
    saving: false,
    error: null,
    roles: [],
    selectedRoleId: null,
    draft: null,
  };
  render();
  // Гарантируем что текущий ws соответствует — иначе renderRoleMembersAssignment
  // покажет state.members не от того воркспейса.
  if (uiContext.state.selectedWorkspaceId !== workspaceId) {
    await selectWorkspace(workspaceId);
  } else if (uiContext.state.members.length === 0) {
    await loadMembers();
  }
  await reloadWorkspaceRoles();
}

export async function reloadWorkspaceRoles(): Promise<void> {
  const rs = uiContext.state.workspaceRoles;
  const wsId = rs.workspaceId;
  if (!wsId) return;
  uiContext.state.workspaceRoles.loading = true;
  render();
  try {
    const data = await uiContext.httpClient.get<{ items: WorkspaceRole[] }>(
      `/api/v1/workspaces/${wsId}/roles`,
    );
    if (uiContext.state.workspaceRoles !== rs) return;
    uiContext.state.workspaceRoles.roles = data.items ?? [];
    // Wave 5: модалка и сайдбар смотрят на один и тот же набор ролей.
    if (uiContext.state.selectedWorkspaceId === wsId) {
      uiContext.state.wsRoles = uiContext.state.workspaceRoles.roles;
      uiContext.userColorCache = null;
    }
    if (
      !uiContext.state.workspaceRoles.selectedRoleId &&
      uiContext.state.workspaceRoles.roles.length > 0
    ) {
      uiContext.state.workspaceRoles.selectedRoleId =
        uiContext.state.workspaceRoles.roles[0].id;
    }
    syncWorkspaceRoleDraft();
    uiContext.state.workspaceRoles.error = null;
  } catch (err) {
    rs.error = describeError(err);
  } finally {
    rs.loading = false;
    if (uiContext.state.workspaceRoles === rs) render();
  }
}

export function syncWorkspaceRoleDraft(): void {
  const rs = uiContext.state.workspaceRoles;
  const sel = rs.roles.find((r) => r.id === rs.selectedRoleId);
  if (!sel) {
    rs.draft = null;
    return;
  }
  rs.draft = {
    name: sel.name,
    color: sel.color ?? "",
    position: sel.position,
    hoisted: sel.hoisted,
    baseActionMask: [...sel.baseActionMask],
  };
}

export async function reorderRole(
  dragId: string,
  targetId: string,
  after: boolean,
): Promise<void> {
  const rs = uiContext.state.workspaceRoles;
  const wsId = rs.workspaceId;
  if (!wsId) return;
  const workspace = uiContext.state.workspaces.find((item) => item.id === wsId);
  if (!workspace || workspace.role !== "owner" && workspace.ownerId !== uiContext.state.me?.id) return;
  const ordered = [...rs.roles];
  const fromIdx = ordered.findIndex((r) => r.id === dragId);
  if (fromIdx === -1) return;
  const [moved] = ordered.splice(fromIdx, 1);
  let toIdx = ordered.findIndex((r) => r.id === targetId);
  if (toIdx === -1) return;
  if (after) toIdx += 1;
  ordered.splice(toIdx, 0, moved);

  const updates: Array<{ id: string; position: number }> = [];
  ordered.forEach((r, i) => {
    const pos = (ordered.length - i) * 10;
    if (r.position !== pos) {
      r.position = pos;
      updates.push({ id: r.id, position: pos });
    }
  });
  // Оптимистично применяем порядок; при ошибке перезагрузим с сервера.
  rs.roles = ordered;
  if (uiContext.state.selectedWorkspaceId === wsId) {
    uiContext.state.wsRoles = uiContext.state.wsRoles
      .map((r) => {
        const upd = ordered.find((x) => x.id === r.id);
        return upd ? { ...r, position: upd.position } : r;
      })
      .sort((a, b) => b.position - a.position);
    uiContext.userColorCache = null;
  }
  syncWorkspaceRoleDraft();
  render();
  try {
    for (const u of updates) {
      await uiContext.httpClient.patch(
        `/api/v1/workspaces/${wsId}/roles/${u.id}`,
        { position: u.position },
      );
    }
  } catch (err) {
    rs.error = describeError(err);
    await reloadWorkspaceRoles();
  }
}

const savingRole = new WeakMap<WorkspaceRolesState, string>();
// The user can edit another role while a previously submitted request is in
// flight. A failed background save must not overwrite or lose either draft.
const failedRoleDrafts = new WeakMap<WorkspaceRolesState, Map<string, { draft: WorkspaceRoleDraft; error: string }>>();

function selectRole(rs: WorkspaceRolesState, id: string): void {
  const detail = uiContext.rootEl.querySelector(".roles-detail");
  // Closing a native confirmation restores focus to the previous input.
  // End that edit before reusing the form for another role.
  if (document.activeElement instanceof HTMLElement && detail?.contains(document.activeElement))
    document.activeElement.blur();
  resetEditedControls(detail);
  rs.selectedRoleId = id;
  const failed = failedRoleDrafts.get(rs)?.get(id);
  rs.error = failed?.error ?? null;
  if (failed) {
    rs.draft = failed.draft;
    failedRoleDrafts.get(rs)?.delete(id);
  } else syncWorkspaceRoleDraft();
  render();
  if (failed) uiContext.rootEl.querySelector<HTMLElement>(".roles-error")?.scrollIntoView({ block: "center" });
  else uiContext.rootEl.querySelector(".roles-detail")?.scrollTo({ top: 0 });
}

function canEditRole(role: WorkspaceRole): boolean {
  const rs = uiContext.state.workspaceRoles;
  const ws = uiContext.state.workspaces.find(w => w.id === rs.workspaceId);
  if (!ws || !canWorkspace("role.manage", ws.id)) return false;
  const actor = uiContext.state.me?.id ?? "";
  const level = roleRank(actor, rs.roles, ws.role);
  return ws.role === "owner" || ws.ownerId === actor ||
    role.code !== "owner" && level !== undefined && role.position < level;
}

function rolePanelActive(rs: WorkspaceRolesState): boolean {
  const { state } = uiContext;
  return state.workspaceRoles === rs && (state.modal === "workspaceRoles" ||
    state.modal === "workspaceSettings" && state.workspaceSettings.tab === "roles" &&
    state.workspaceSettings.workspaceId === rs.workspaceId);
}

export function guardRoleExit(next: () => void, switchRole = false): void {
  const rs = uiContext.state.workspaceRoles;
  if (rs.saving) {
    // A submitted role can finish in the background while editing the next one.
    if (switchRole && savingRole.get(rs) === rs.selectedRoleId) next();
    return;
  }
  const proceed = () => {
    const failed = !switchRole && rs.roles.find(role => failedRoleDrafts.get(rs)?.has(role.id));
    if (failed) {
      selectRole(rs, failed.id);
      uiContext.rootEl.querySelector<HTMLButtonElement>("#role-save")?.focus({ preventScroll: true });
    } else next();
  };
  const selected = rs.roles.find(r => r.id === rs.selectedRoleId);
  if (!selected || !rs.draft || !workspaceRoleDraftIsDirty(selected, rs.draft)) { proceed(); return; }
  confirmChanges({
    current: () => rolePanelActive(rs) && selected.id === rs.selectedRoleId,
    save: saveRole, discard: syncWorkspaceRoleDraft, next: proceed,
  });
}

async function saveRole(): Promise<boolean> {
  const rs = uiContext.state.workspaceRoles;
  const wsId = rs.workspaceId;
  const selected = rs.roles.find(r => r.id === rs.selectedRoleId);
  if (!wsId || !selected || !rs.draft || rs.saving || !rolePanelActive(rs) || !canEditRole(selected)) return false;
  if (!rs.draft.name.trim()) {
    rs.error = t("chat.ui.enterName");
    roleView(rs).appearance = true;
    render();
    uiContext.rootEl.querySelector<HTMLInputElement>("#role-name")?.focus();
    return false;
  }
  const body = {
    name: rs.draft.name.trim(), position: rs.draft.position, hoisted: rs.draft.hoisted,
    color: rs.draft.color || null,
    ...(!isAssistantWorkspaceRole(selected) && { baseActionMask: rs.draft.baseActionMask }),
  };
  const client = uiContext.httpClient;
  const session = client.getTokens()?.sessionId;
  const submitted = rs.draft;
  rs.saving = true;
  savingRole.set(rs, selected.id);
  rs.error = null;
  render();
  try {
    const updated = await client.patch<WorkspaceRole>(`/api/v1/workspaces/${wsId}/roles/${selected.id}`, body);
    if (client !== uiContext.httpClient || session !== client.getTokens()?.sessionId) return false;
    const apply = (roles: WorkspaceRole[]) => roles.map(role => role.id === updated.id ? updated : role)
      .sort((a, b) => b.position - a.position);
    rs.roles = apply(rs.roles);
    if (rolePanelActive(rs) && rs.selectedRoleId === selected.id) syncWorkspaceRoleDraft();
    if (uiContext.state.selectedWorkspaceId === wsId) {
      uiContext.state.wsRoles = apply(uiContext.state.wsRoles);
      uiContext.userColorCache = null;
    }
    return true;
  } catch (error) {
    rs.error = `${roleDisplayName(selected)} — ${describeError(error)}`;
    if (rs.selectedRoleId !== selected.id && rolePanelActive(rs)) {
      const failed = failedRoleDrafts.get(rs) ?? new Map();
      failed.set(selected.id, { draft: submitted, error: rs.error });
      failedRoleDrafts.set(rs, failed);
    }
    return false;
  } finally {
    rs.saving = false;
    savingRole.delete(rs);
    if (rolePanelActive(rs)) render();
  }
}

export function attachWorkspaceRolesHandlers(): void {
  const rs = uiContext.state.workspaceRoles;
  if (!rolePanelActive(rs)) return;
  bindRoleView(rs);
  const updateSaveButton = () => {
    const role = rs.roles.find(r => r.id === rs.selectedRoleId);
    if (role && rs.draft) updateRolePreview(role, rs.draft);
    updateChangeBar("role-save", !!role && !!rs.draft && workspaceRoleDraftIsDirty(role, rs.draft), rs.saving);
  };
  bindMemberSearch(uiContext.rootEl.querySelector(".role-members-panel"), ".role-member-row");
  bindEvent(uiContext.rootEl.querySelector('[data-reset-changes="role-save"]'), "click", () => {
    rs.error = null;
    resetEditedControls(uiContext.rootEl.querySelector(".roles-detail"));
    syncWorkspaceRoleDraft();
    render();
  }, "role-reset");

  const choices = uiContext.rootEl.querySelectorAll<HTMLElement>("[data-select-role]");
  choices.forEach((el, index) => {
    bindEvent(
      el,
      "click",
      () => {
        const id = el.dataset.selectRole;
        if (!id || rs.selectedRoleId === id) return;
        guardRoleExit(() => selectRole(rs, id), true);
      },
      "bind-310209",
    );
    bindEvent(el, "keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        el.click();
        return;
      }
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 :
        event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
      if (!step && event.key !== "Home" && event.key !== "End") return;
      const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 :
        (index + step + choices.length) % choices.length;
      event.preventDefault();
      choices[next].focus();
    }, "role-select-key");
    // On compact screens the same list runs left to right.
    const dropAfter = (e: DragEvent) => {
      const rect = el.getBoundingClientRect();
      return getComputedStyle(el.parentElement!).flexDirection === "row"
        ? e.clientX > rect.left + rect.width / 2
        : e.clientY > rect.top + rect.height / 2;
    };
    bindEvent(
      el,
      "dragstart",
      (e) => {
        const id = el.dataset.selectRole;
        if (!id) return;
        uiContext._roleDragId = id;
        e.dataTransfer?.setData("text/plain", id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        el.classList.add("drag-source");
      },
      "bind-310527",
    );
    bindEvent(
      el,
      "dragend",
      () => {
        uiContext._roleDragId = null;
        el.classList.remove("drag-source");
        uiContext.rootEl
          .querySelectorAll(
            ".roles-list-item.drop-before, .roles-list-item.drop-after",
          )
          .forEach((x) => x.classList.remove("drop-before", "drop-after"));
      },
      "bind-310821",
    );
    bindEvent(
      el,
      "dragover",
      (e) => {
        if (
          !uiContext._roleDragId ||
          uiContext._roleDragId === el.dataset.selectRole
        )
          return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const after = dropAfter(e);
        el.classList.toggle("drop-after", after);
        el.classList.toggle("drop-before", !after);
      },
      "bind-311105",
    );
    bindEvent(
      el,
      "dragleave",
      () => {
        el.classList.remove("drop-before", "drop-after");
      },
      "bind-311524",
    );
    bindEvent(
      el,
      "drop",
      (e) => {
        if (!uiContext._roleDragId) return;
        e.preventDefault();
        const targetId = el.dataset.selectRole;
        const after = dropAfter(e);
        el.classList.remove("drop-before", "drop-after");
        if (targetId && targetId !== uiContext._roleDragId) {
          const dragged = uiContext._roleDragId;
          guardRoleExit(() => void reorderRole(dragged, targetId, after));
        }
      },
      "bind-311633",
    );
  });

  uiContext.rootEl.querySelector<HTMLButtonElement>("#role-create")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#role-create"),
        "click",
        () => guardRoleExit(async () => {
          const wsId = rs.workspaceId;
          if (!wsId) return;
          const nameRaw = await promptDialog({
            title: t("roles.newRole"),
            label: t("workspace.name"),
            placeholder: t("roles.roleNamePlaceholder"),
          });
          const name = nameRaw?.trim();
          if (!name) return;
          const codeRaw = await promptDialog({
            title: t("roles.roleCode"),
            body: t("roles.roleCodeHint"),
            label: t("msg.code.plain"),
            initial: slugify(name),
          });
          const code = codeRaw?.trim();
          if (!code) return;
          try {
            const created = await uiContext.httpClient.post<WorkspaceRole>(
              `/api/v1/workspaces/${wsId}/roles`,
              {
                code,
                name,
                baseActionMask: [
                  "channel.view",
                  "message.write",
                  "message.react",
                  "message.attach",
                  "message.mention",
                ].filter((action) => canWorkspace(action, wsId)),
              },
            );
            rs.selectedRoleId = created.id;
            await reloadWorkspaceRoles();
          } catch (err) {
            rs.error = describeError(err);
            render();
          }
        }),
        "bind-312068",
      )
    : undefined;

  // Все правки draft'а — напрямую в state без render(), чтобы не дёргать
  // фокус. render() зовём только перед сохранением и после ответа сервера.
  const draft = rs.draft;
  if (draft) {
    uiContext.rootEl.querySelector<HTMLInputElement>("#role-name")
      ? bindEvent(
          uiContext.rootEl.querySelector<HTMLInputElement>("#role-name"),
          "input",
          (ev) => {
            const value = (ev.target as HTMLInputElement).value;
            const role = rs.roles.find(r => r.id === rs.selectedRoleId);
            draft.name = role && value === roleDisplayName(role) ? role.name : value;
            updateSaveButton();
          },
          "bind-313283",
        )
      : undefined;
    uiContext.rootEl.querySelector<HTMLInputElement>("#role-color")
      ? bindEvent(
          uiContext.rootEl.querySelector<HTMLInputElement>("#role-color"),
          "input",
          (ev) => {
            draft.color = (ev.target as HTMLInputElement).value;
            uiContext.rootEl.querySelector("#role-color-clear")?.removeAttribute("disabled");
            updateSaveButton();
          },
          "bind-313443",
        )
      : undefined;
    uiContext.rootEl.querySelector<HTMLButtonElement>("#role-color-clear")
      ? bindEvent(
          uiContext.rootEl.querySelector<HTMLButtonElement>(
            "#role-color-clear",
          ),
          "click",
          () => {
            draft.color = "";
            render();
          },
          "bind-313605",
        )
      : undefined;
    uiContext.rootEl.querySelector<HTMLInputElement>("#role-position")
      ? bindEvent(
          uiContext.rootEl.querySelector<HTMLInputElement>("#role-position"),
          "input",
          (ev) => {
            const n = parseInt((ev.target as HTMLInputElement).value, 10);
            draft.position = Number.isFinite(n) ? n : 0;
            updateSaveButton();
          },
          "bind-313753",
        )
      : undefined;
    uiContext.rootEl.querySelector<HTMLInputElement>("#role-hoisted")
      ? bindEvent(
          uiContext.rootEl.querySelector<HTMLInputElement>("#role-hoisted"),
          "change",
          (ev) => {
            draft.hoisted = (ev.target as HTMLInputElement).checked;
            updateSaveButton();
          },
          "bind-313979",
        )
      : undefined;
    delegate<HTMLInputElement, "change">(
      uiContext.rootEl,
      "[data-role-action]",
      "change",
      (_event, cb) => {
        const action = cb.dataset.roleAction;
        const role = rs.roles.find((r) => r.id === rs.selectedRoleId);
        if (!action || !role || cb.matches(":disabled") || isAssistantWorkspaceRole(role)) return;
        if (cb.checked && !draft.baseActionMask.includes(action)) {
          draft.baseActionMask.push(action);
        } else if (!cb.checked) {
          draft.baseActionMask = draft.baseActionMask.filter(
            (a) => a !== action,
          );
        }
        updateSaveButton();
      },
      "delegate-314215",
    );
  }

  bindEvent(uiContext.rootEl.querySelector("#role-save"), "click", () => void saveRole(), "role-save");

  uiContext.rootEl.querySelector<HTMLButtonElement>("#role-delete")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#role-delete"),
        "click",
        async () => {
          const wsId = rs.workspaceId;
          const sel = rs.roles.find((r) => r.id === rs.selectedRoleId);
          if (!wsId || !sel) return;
          const ok = await confirmDialog({
            title: t("roles.deleteRole"),
            body: t("roles.deleteConfirm", { name: roleDisplayName(sel) }),
            confirmLabel: t("common.delete"),
            danger: true,
          });
          if (!ok) return;
          try {
            await uiContext.httpClient.del(
              `/api/v1/workspaces/${wsId}/roles/${sel.id}`,
            );
            rs.selectedRoleId = null;
            await reloadWorkspaceRoles();
          } catch (err) {
            rs.error = describeError(err);
            render();
          }
        },
        "bind-315870",
      )
    : undefined;

  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    "[data-role-member]",
    "change",
    async (_event, cb) => {
      const wsId = rs.workspaceId;
      const sel = rs.roles.find((r) => r.id === rs.selectedRoleId);
      const userId = cb.dataset.roleMember;
      const member = uiContext.state.members.find((m) => m.userId === userId);
      if (!wsId || !sel || !userId || !member || !assignableRolesFor(userId, wsId, rs.roles).some((item) => item.id === sel.id)) {
        cb.checked = !cb.checked;
        return;
      }
      const client = uiContext.httpClient;
      const checked = cb.checked;
      cb.disabled = true;
      try {
        const path = `/api/v1/workspaces/${wsId}/roles/${sel.id}/members/${userId}`;
        if (checked) await client.post(path);
        else await client.del(path);
        if (client !== uiContext.httpClient) return;
        const apply = (roles: WorkspaceRole[]) => roles.map(role => {
          if (role.id !== sel.id) return role;
          const ids = new Set(role.memberUserIds);
          if (checked) ids.add(userId);
          else ids.delete(userId);
          return { ...role, memberUserIds: [...ids] };
        });
        rs.roles = apply(rs.roles);
        if (uiContext.state.selectedWorkspaceId === wsId) {
          uiContext.state.wsRoles = apply(uiContext.state.wsRoles);
          uiContext.userColorCache = null;
        }
      } catch (err) {
        rs.error = describeError(err);
      } finally {
        if (rolePanelActive(rs)) render();
      }
    },
    "delegate-316644",
  );
}

export function renderRoleMembersAssignment(role: WorkspaceRole): string {
  if (isAssistantWorkspaceRole(role)) {
    const member = assistantRoleMember(role);
    return member ? `
      <label class="role-member-row locked" data-tooltip="${escapeHtml(member.displayName || member.username)} · @${escapeHtml(member.username)}">
        <input type="checkbox" checked disabled />
        <span>${escapeHtml(member.displayName || member.username)}</span>
        <span class="role-member-sub">@${escapeHtml(member.username)}</span>
      </label>
    ` : `<div class="settings-hint">${t("roles.assistantNotInWorkspace")}</div>`;
  }
  // state.members — участники текущего канала. Для назначения нужны все
  // участники воркспейса; на данный момент в state.members лежат участники
  // ws (member-sidebar). Если пусто — лениво подсказываем загрузить.
  if (uiContext.state.members.length === 0) {
    return `<div class="roles-empty">${t("roles.memberListHint")}</div>`;
  }
  const sorted = uiContext.state.members.filter((member) => !member.bot).sort((a, b) =>
    (a.displayName || a.username).localeCompare(
      b.displayName || b.username,
      "ru",
    ),
  );
  return sorted
    .map((m) => {
      const has = role.memberUserIds.includes(m.userId);
      const assignable = assignableRolesFor(m.userId, role.workspaceId, uiContext.state.workspaceRoles.roles).some((item) => item.id === role.id);
      return `
      <label class="role-member-row${assignable ? "" : " locked"}" data-tooltip="${escapeHtml(m.displayName || m.username)} · @${escapeHtml(m.username)}">
        <input type="checkbox" data-role-member="${escapeHtml(m.userId)}" ${has ? "checked" : ""} ${assignable ? "" : "disabled"} />
        <span>${escapeHtml(m.displayName || m.username)}</span>
        <span class="role-member-sub">@${escapeHtml(m.username)}</span>
      </label>
    `;
    })
    .join("");
}
