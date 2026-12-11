import { confirmDialog, promptDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { roleDisplayName } from "../roleName";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { WorkspaceRole, WorkspaceRoleDraft } from "../types";
import { escapeHtml } from "../util/html";
import { loadMembers, slugify } from "./loaders";
import { selectWorkspace } from "./session";
import { canWorkspace, unavailablePermissionsModal } from "./capabilities";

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
  const level = roleRank(actor, rs.roles, ws.role);
  const mayEdit = (role: WorkspaceRole) =>
    isOwner || role.code !== "owner" && level !== undefined && role.position < level;
  const draft = rs.draft;

  const list = `
    <div class="roles-list">
      <div class="roles-list-header">
        <span>${t("modal.roles")}</span>
        <button id="role-create" class="ghost">${t("roles.createRole")}</button>
      </div>
      <ul>
        ${rs.roles
          .map(
            (r) => `
          <li class="roles-list-item ${r.id === rs.selectedRoleId ? "active" : ""}" data-select-role="${r.id}" draggable="${isOwner && r.code !== "owner"}">
            <span class="role-color-dot" style="background:${r.color ?? "var(--text-mute)"};"></span>
            <span class="role-name">${escapeHtml(roleDisplayName(r))}</span>
            ${isAssistantWorkspaceRole(r) ? `<span class="role-badge">${t("roles.bot")}</span>` : r.system ? `<span class="role-badge" data-tooltip="${t("roles.builtInRole")}">${t("roles.system")}</span>` : ""}
            <span class="role-count" data-tooltip="${t("roles.membersWithThisRole")}">${roleMemberCount(r)}</span>
          </li>
        `,
          )
          .join("")}
      </ul>
    </div>
  `;

  const detail = (() => {
    if (!selected || !draft)
      return `<div class="roles-empty">${t("roles.chooseARoleOrCreateOne")}</div>`;
    const dirty = workspaceRoleDraftIsDirty(selected, draft);
    const isAssistant = isAssistantWorkspaceRole(selected);
    const editable = mayEdit(selected);
    const ownRole = selected.memberUserIds.includes(actor) || selected.code === ws.role;
    const roleGroups = [
      [t("roles.management"), /^(workspace|role|member|audit|invite)\./],
      [t("hk.cat.channels"), /^channel\./],
      [t("hk.cat.messages"), /^message\./],
      [t("volume.voice"), /^voice\./],
    ] as const;
    return `
      <div class="roles-detail">
        <div class="roles-detail-header">
          <input id="role-name" class="role-name-input" aria-label="${t("roles.roleName")}" value="${escapeHtml(draft.name === selected.name ? roleDisplayName(selected) : draft.name)}" maxlength="64" ${!editable || selected.code === "owner" ? "disabled" : ""} />
          ${!editable ? `<span class="settings-hint">${t("roles.hierarchyLimit")}</span>` : ""}
        </div>
        <fieldset class="roles-fieldset" ${editable ? "" : "disabled"}>
        <div class="roles-detail-row">
          <label class="role-field">
            <span>${t("ap.accent.label")}</span>
            <input id="role-color" type="color" value="${escapeHtml(draft.color || "#888888")}" />
            ${draft.color ? `<button id="role-color-clear" class="ghost" data-tooltip="${t("roles.noColor")}">✕</button>` : ""}
          </label>
          <label class="role-field">
            <span>${t("roles.rolePriority")}</span>
            <input id="role-position" type="number" min="0" step="1" aria-describedby="role-position-hint" value="${draft.position}" />
          </label>
          <label class="role-field role-field-check">
            <input id="role-hoisted" type="checkbox" ${draft.hoisted ? "checked" : ""} />
            <span>${t("roles.separateGroupInTheMemberList")}</span>
          </label>
        </div>
        <p id="role-position-hint" class="settings-hint">${t("roles.priorityHint")}</p>
        <div class="roles-detail-section">
          <div class="roles-section-title">${t("roles.permissions")}</div>
          ${isAssistant ? `<div class="settings-hint">${t("roles.assistantPermissionsHint")}</div>` : roleGroups.map(([label, group]) => `<div class="role-permission-group">
            <h5>${label}</h5><div class="roles-actions-grid">
            ${uiContext.ALL_PERMISSION_ACTIONS.filter((action) => group.test(action)).map(
              (a) => `
              <label class="role-action-check">
                <input type="checkbox" data-role-action="${a}" ${draft.baseActionMask.includes(a) ? "checked" : ""}
                  ${ownRole && a === "role.manage" || !draft.baseActionMask.includes(a) && !canWorkspace(a, ws.id) ? "disabled" : ""} />
                <span>${escapeHtml(uiContext.actionLabel(a))}</span>
              </label>
            `,
            ).join("")}
          </div></div>`).join("")}
        </div>
        </fieldset>
        <div class="roles-detail-section">
          <div class="roles-section-title">${t("roles.members", { count: roleMemberCount(selected) })}</div>
          <div class="roles-members-grid">
            ${renderRoleMembersAssignment(selected)}
          </div>
        </div>
        <div class="roles-detail-actions">
          <button id="role-save" class="primary" ${editable && dirty && !rs.saving ? "" : "disabled"}>${rs.saving ? t("roles.saving") : t("common.save")}</button>
          ${editable && !selected.system && !(ownRole && selected.baseActionMask.includes("role.manage")) ? `<button id="role-delete" class="danger">${t("roles.deleteRole")}</button>` : ""}
          ${rs.error ? `<span class="roles-error">${escapeHtml(rs.error)}</span>` : ""}
        </div>
      </div>
    `;
  })();

  const editor = `<div class="modal-body roles-modal-body">${list}${detail}</div>`;
  if (embedded) return editor;
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide roles-modal" role="dialog">
        <div class="modal-header">
          <h3>${t("modal.roles")} · ${escapeHtml(ws.name)}</h3>
          <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">✕</button>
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

export function attachWorkspaceRolesHandlers(): void {
  if (uiContext.state.modal !== "workspaceRoles" &&
      !(uiContext.state.modal === "workspaceSettings" && uiContext.state.workspaceSettings.tab === "roles")) return;
  const rs = uiContext.state.workspaceRoles;
  const updateSaveButton = () => {
    const button = uiContext.rootEl.querySelector<HTMLButtonElement>("#role-save");
    const selected = rs.roles.find((role) => role.id === rs.selectedRoleId);
    if (button)
      button.disabled = rs.saving || !selected || !rs.draft ||
        !workspaceRoleDraftIsDirty(selected, rs.draft);
  };

  uiContext.rootEl
    .querySelectorAll<HTMLElement>("[data-select-role]")
    .forEach((el) => {
      bindEvent(
        el,
        "click",
        () => {
          const id = el.dataset.selectRole;
          if (!id || rs.selectedRoleId === id) return;
          rs.selectedRoleId = id;
          rs.error = null;
          syncWorkspaceRoleDraft();
          render();
        },
        "bind-310209",
      );
      // Wave 5: drag-reorder позиций (H.5(1)) — вместо ручного числа в input.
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
          const rect = el.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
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
          const rect = el.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          el.classList.remove("drop-before", "drop-after");
          if (targetId && targetId !== uiContext._roleDragId) {
            void reorderRole(uiContext._roleDragId, targetId, after);
          }
        },
        "bind-311633",
      );
    });

  uiContext.rootEl.querySelector<HTMLButtonElement>("#role-create")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#role-create"),
        "click",
        async () => {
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
        },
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
            draft.name = (ev.target as HTMLInputElement).value;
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
        if (!action || !role || isAssistantWorkspaceRole(role)) return;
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

  uiContext.rootEl.querySelector<HTMLButtonElement>("#role-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#role-save"),
        "click",
        async () => {
          const wsId = rs.workspaceId;
          const sel = rs.roles.find((r) => r.id === rs.selectedRoleId);
          if (!wsId || !sel || !rs.draft || rs.saving) return;
          rs.saving = true;
          rs.error = null;
          render();
          try {
            const body: Record<string, unknown> = {
              name: rs.draft.name.trim(),
              position: rs.draft.position,
              hoisted: rs.draft.hoisted,
              ...(!isAssistantWorkspaceRole(sel) && { baseActionMask: rs.draft.baseActionMask }),
            };
            // null цвета = «без цвета», иначе шлём hex.
            body.color = rs.draft.color ? rs.draft.color : null;
            const updated = await uiContext.httpClient.patch<WorkspaceRole>(
              `/api/v1/workspaces/${wsId}/roles/${sel.id}`,
              body,
            );
            const applyUpdatedRole = (roles: WorkspaceRole[]) => roles
              .map((role) => role.id === updated.id ? updated : role)
              .sort((a, b) => b.position - a.position);
            rs.roles = applyUpdatedRole(rs.roles);
            if (uiContext.state.workspaceRoles === rs && rs.selectedRoleId === sel.id)
              syncWorkspaceRoleDraft();
            // H.7/Wave 5: цвет/позиция роли могли поменяться — обновить wsRoles
            // для member-sidebar и .author в сообщениях.
            if (uiContext.state.selectedWorkspaceId === wsId) {
              uiContext.state.wsRoles = applyUpdatedRole(uiContext.state.wsRoles);
              uiContext.userColorCache = null;
            }
          } catch (err) {
            rs.error = describeError(err);
          } finally {
            rs.saving = false;
            if (uiContext.state.workspaceRoles === rs) render();
          }
        },
        "bind-314594",
      )
    : undefined;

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
      const previousChecked = !cb.checked;
      try {
        if (cb.checked) {
          await uiContext.httpClient.post(
            `/api/v1/workspaces/${wsId}/roles/${sel.id}/members/${userId}`,
          );
          sel.memberUserIds = [...sel.memberUserIds, userId];
        } else {
          await uiContext.httpClient.del(
            `/api/v1/workspaces/${wsId}/roles/${sel.id}/members/${userId}`,
          );
          sel.memberUserIds = sel.memberUserIds.filter((x) => x !== userId);
        }
        // Wave 5: членство влияет на union-цвет и hoisted-секции сайдбара.
        if (uiContext.state.selectedWorkspaceId === wsId) {
          uiContext.state.wsRoles = uiContext.state.wsRoles.map((r) =>
            r.id === sel.id ? { ...r, memberUserIds: sel.memberUserIds } : r,
          );
          uiContext.userColorCache = null;
        }
      } catch (err) {
        cb.checked = previousChecked;
        rs.error = describeError(err);
        render();
      }
    },
    "delegate-316644",
  );
}

export function renderRoleMembersAssignment(role: WorkspaceRole): string {
  if (isAssistantWorkspaceRole(role)) {
    const member = assistantRoleMember(role);
    return member ? `
      <label class="role-member-row locked">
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
      <label class="role-member-row${assignable ? "" : " locked"}">
        <input type="checkbox" data-role-member="${escapeHtml(m.userId)}" ${has ? "checked" : ""} ${assignable ? "" : "disabled"} />
        <span>${escapeHtml(m.displayName || m.username)}</span>
        <span class="role-member-sub">@${escapeHtml(m.username)}</span>
      </label>
    `;
    })
    .join("");
}
