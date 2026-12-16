import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { chooseWorkspaceIconCrop } from "../imageCrop";
import { resolveUserPresence } from "../presence";
import { icon, type IconName } from "../icons";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Workspace, WorkspaceRole, WorkspaceSettingsState, WorkspaceSettingsTab } from "../types";
import { escapeHtml } from "../util/html";
import { announceAction } from "./helpers";
import { selectWorkspace } from "./session";
import { renderAvatar } from "./shell";
import { guardRoleExit, isAssistantWorkspaceRole, openWorkspaceRolesModal, renderWorkspaceRolesModal } from "./workspaceRoles";
import { canWorkspace, unavailablePermissionsModal, workspaceCapabilities } from "./capabilities";
import { bindMemberSearch, memberSearch, noMembers } from "./communityMemberSearch";
import { changeBar, changesCopy, confirmChanges, failedChanges, resetEditedControls, updateChangeBar } from "./settingsChanges";
import { memberCountLabel, memberRoleLabel, renderMemberRow } from "./members";
import { loadInvites, loadMembers } from "./loaders";
import { renderInvitePanel } from "./channelView";
import { StagedImage } from "./stagedImage";
import { profileCopy } from "./profileSettingsCopy";
import { bindManagementNavigation, deletionPanel, managementPanel } from "./managementPanel";

type WorkspaceDraft = {
  state: WorkspaceSettingsState;
  name: string;
  welcome: string;
  avatar?: StagedImage | null;
  memberRole?: string;
  pending?: boolean;
};

let draft: WorkspaceDraft | undefined;

function releaseDraft(): void {
  draft?.avatar?.dispose();
  draft = undefined;
}

function workspaceDraft(ws: Workspace): WorkspaceDraft {
  const state = uiContext.state.workspaceSettings;
  if (draft?.state !== state) {
    releaseDraft();
    draft = { state, name: ws.name, welcome: ws.welcomeChannelId ?? "" };
  }
  return draft;
}

function current(model: WorkspaceDraft): boolean {
  return uiContext.state.modal === "workspaceSettings" && uiContext.state.workspaceSettings === model.state && draft === model;
}

function isDirty(model: WorkspaceDraft): boolean {
  return model.state.draftName.trim() !== model.name || model.state.draftWelcome !== model.welcome || model.avatar !== undefined;
}

function resetWorkspace(model: WorkspaceDraft): void {
  model.state.draftName = model.name;
  model.state.draftWelcome = model.welcome;
  model.state.error = null;
  model.avatar?.dispose();
  delete model.avatar;
}

export function guardWorkspaceExit(next: () => void): void {
  const model = draft;
  if (!model || !current(model)) { next(); return; }
  if (model.state.saving || model.pending) return;
  if (model.state.tab === "roles") { guardRoleExit(next); return; }
  if (!isDirty(model)) { next(); return; }
  confirmChanges({
    current: () => current(model),
    discard: () => resetWorkspace(model),
    save: () => saveWorkspace(model),
    next,
  });
}

function available(tab: WorkspaceSettingsTab, ws: Workspace): boolean {
  if (tab === "delete") return canWorkspace("workspace.delete", ws.id);
  if (tab === "roles") return canWorkspace("role.manage", ws.id);
  if (tab === "invites") return ws.id === uiContext.state.selectedWorkspaceId && canWorkspace("invite.manage", ws.id);
  if (tab === "members") return ws.id === uiContext.state.selectedWorkspaceId;
  return true;
}

const tabIcons: Record<WorkspaceSettingsTab, IconName> = {
  overview: "sliders", roles: "shield", members: "users", invites: "user-plus", delete: "trash",
};

export function renderWorkspaceSettingsModal(): string {
  const state = uiContext.state.workspaceSettings;
  const ws = uiContext.state.workspaces.find(w => w.id === state.workspaceId);
  if (!ws || !canWorkspace("workspace.update", ws.id)) return unavailablePermissionsModal();
  const model = workspaceDraft(ws);
  const tabs = uiContext.WS_TABS.filter(tab => available(tab.id, ws));
  if (!tabs.some(tab => tab.id === state.tab)) state.tab = "overview";
  const content = () => {
    switch (state.tab) {
      case "overview": return renderWSOverviewTab(ws);
      case "roles": return renderWorkspaceRolesModal(true);
      case "members": return workspacePeople(ws);
      case "invites": return `<section class="settings-section management-invites">
          ${renderInvitePanel()}
        </section>`;
      case "delete": return renderWSDeleteTab(ws);
    }
  };
  const busy = state.saving || !!model.pending;
  return managementPanel({
    kind: "workspace", name: ws.name, createdAt: ws.createdAt, glyph: icon("server", {size: 20}),
    current: state.tab, tabs, icons: tabIcons, busy, body: content(), error: state.error,
    footer: state.tab === "overview" ? changeBar("ws-settings-save", isDirty(model), busy) : "",
  });
}

function workspacePeople(ws: Workspace): string {
  const { members, membersLoading, wsRoles } = uiContext.state;
  if (membersLoading) return `<span role="status">${t("common.loading")}</span>`;
  const canManage = canWorkspace("member.manage_role", ws.id);
  const canKick = canWorkspace("member.kick", ws.id);
  const filter = workspaceDraft(ws).memberRole;
  const roles = new Set([...wsRoles.map(role => role.code), ...members.map(member => member.role)]);
  return `<section class="community-members ws-members">
    <div class="ws-member-tools">
      <h3>${t("modal.members")}
        <output class="management-count" aria-label="${t("modal.members")}">${members.length}</output>
      </h3>
      ${memberSearch()}
      <select id="ws-role-filter" aria-label="${t("workspace.roleFilter")}">
        <option value="">${t("workspace.allRoles")}</option>
        ${Array.from(roles, code => `<option value="${escapeHtml(code)}" ${code === filter ? "selected" : ""}>
          ${escapeHtml(memberRoleLabel(code))}
        </option>`).join("")}
      </select>
    </div>
    <table class="members-table">
      <thead><tr><th>${t("members.table.user")}</th><th>${t("members.table.role")}
        ${canManage ? `<span class="ws-member-hint" data-tooltip="${changesCopy().immediate}" tabindex="0"
          aria-label="${changesCopy().immediate}">${icon("clock", {size: 13})}</span>` : ""}
      </th><th></th></tr></thead>
      <tbody>${members.map(m => renderMemberRow(m, ws.ownerId, canManage, canKick, renderAvatar({
        avatarMediaId: m.avatarMediaId, fallbackText: m.displayName || m.username, sizePx: 34,
        online: resolveUserPresence(m.userId, m).online,
      }))).join("")}</tbody>
    </table>${noMembers()}
  </section>`;
}

function overviewLinks(ws: Workspace): string {
  const { members, membersLoading, wsRoles, selectedWorkspaceId, invites, invitesLoading } = uiContext.state;
  const selected = ws.id === selectedWorkspaceId;
  const knownInvites = invites.filter(i => i.workspaceId === ws.id && !i.revokedAt);
  const links = [
    ["members", "users", "modal.members", !membersLoading && selected ? members.length : 0],
    ["roles", "shield", "modal.roles", selected ? wsRoles.length : 0],
    ["invites", "mail", "modal.invites", !invitesLoading ? knownInvites.length : 0],
  ] as const;
  const shortcuts = links.filter(([id]) => available(id, ws)).map(([id, glyph, key, count]) =>
    `<button type="button" class="ghost" data-workspace-jump="${id}">
      ${icon(glyph, {size: 19})}<span>${t(key)}</span>${count ? `<b>${count}</b>` : ""}${icon("chevron-down", {size: 15})}
    </button>`).join("");
  return shortcuts ? `<div class="ws-shortcuts">${shortcuts}</div>` : "";
}

export function renderWSOverviewTab(ws: Workspace): string {
  const model = workspaceDraft(ws);
  const state = model.state;
  const changed = model.avatar !== undefined;
  const remove = changed ? profileCopy().revert : t("common.delete");
  const { me, members, membersLoading, selectedWorkspaceId } = uiContext.state;
  const owner = me?.id === ws.ownerId ? me :
    selectedWorkspaceId === ws.id ? members.find(m => m.userId === ws.ownerId) : undefined;
  const ownerName = owner?.displayName || owner?.username;
  const roster = selectedWorkspaceId === ws.id && !membersLoading ? members : [];
  const online = roster.filter(m => resolveUserPresence(m.userId, m).online).length;
  const title = state.draftName.trim() || ws.name;
  const upload = t((changed ? model.avatar : ws.avatarMediaId) ? "menu.icon.change" : "menu.icon.upload");
  return `<fieldset class="community-fields management-overview ws-summary" ${state.saving || model.pending ? "disabled" : ""}>
    <input id="ws-settings-avatar-input" type="file" accept="image/*" hidden />
    <div class="ws-cover">
      <button type="button" id="ws-settings-avatar-upload" aria-label="${upload}" data-tooltip="${upload}">
        ${renderAvatar({
          avatarMediaId: changed ? undefined : ws.avatarMediaId,
          fallbackText: title, sizePx: 62, className: "ws-settings-avatar",
        })}
        <span class="ws-avatar-edit" aria-hidden="true">${icon("pencil", {size: 14})}</span>
      </button>
      <div class="ws-cover-copy">
        <h3 class="ws-server-name" data-tooltip="${escapeHtml(title)}" dir="auto">${escapeHtml(title)}</h3>
        <div class="ws-cover-meta">
          ${roster.length ? `<span>${memberCountLabel(roster.length)} · ${t("workspace.onlineCount", {count: online})}</span>` : ""}
          ${ownerName ? `<span class="management-context">${icon("shield", {size: 14})}
            ${t("members.owner")} <bdi data-tooltip="${escapeHtml(ownerName)}">${escapeHtml(ownerName)}</bdi>
          </span>` : ""}
        </div>
      </div>
      <div class="ws-photo-actions">
        ${changed || ws.avatarMediaId ? `<button type="button" id="ws-settings-avatar-remove" class="ghost" aria-label="${remove}"
          data-tooltip="${remove}">${icon(changed ? "rewind" : "trash", {size: 16})}</button>` : ""}
      </div>
    </div>
    <section class="ws-overview-row">
      <div>
        <h3>${icon("sliders", {size:17})}${t("workspace.general")}</h3>
        <p>${t("workspace.identity")}</p>
      </div>
      <div class="ws-overview-pair">
        <label class="cc-field"><span class="cc-field-label">${t("workspace.serverName")}</span>
          <input id="ws-settings-name" type="text" maxlength="64" autocomplete="off" value="${escapeHtml(state.draftName)}" />
        </label>
        <label class="cc-field"><span class="cc-field-label">${t("chat.ui.serverSlug")}</span>
          <span class="management-locked-field">
            <input type="text" value="${escapeHtml(ws.slug)}" readonly />
            ${icon("lock", {size: 15})}
          </span>
        </label>
      </div>
    </section>
    ${renderWelcomeChannelSetting(ws)}
    ${overviewLinks(ws)}
  </fieldset>`;
}

function renderWelcomeChannelSetting(ws: Workspace): string {
  const textChannels = uiContext.state.channels.filter(
    (c) => c.workspaceId === ws.id && c.kind === "text",
  );
  const current = uiContext.state.workspaceSettings.draftWelcome;
  const options = [
    `<option value="">${t("workspace.doNotSendWelcomeMessages")}</option>`,
    ...(current && !textChannels.some((channel) => channel.id === current)
      ? [`<option value="${escapeHtml(current)}" selected>${t("workspace.currentChannelUnavailable")}</option>`] : []),
    ...textChannels.map(
      (c) =>
        `<option value="${c.id}"${c.id === current ? " selected" : ""}>#${escapeHtml(c.name)}</option>`,
    ),
  ].join("");
  return `
    <section class="ws-overview-row">
      <div>
        <h3>${icon("user-plus", {size:17})}${t("workspace.welcome")}</h3>
        <p>${t("workspace.welcomeChannelHint")}</p>
      </div>
      <label class="cc-field" for="ws-settings-welcome">
        <span class="cc-field-label">${t("workspace.welcomeChannel")}</span>
        <select id="ws-settings-welcome" class="cc-field-select" ${uiContext.state.workspaceSettings.saving ? "disabled" : ""}>${options}</select>
      </label>
    </section>
  `;
}

export function renderWSDeleteTab(ws: Workspace): string {
  const panel = uiContext.state.workspaceSettings;
  return deletionPanel("workspace", ws.name, panel.deleteTyped, panel.saving);
}

export function attachWorkspaceSettingsHandlers(): void {
  const { state, rootEl: root } = uiContext;
  const panel = state.workspaceSettings;
  const ws = state.workspaces.find(w => w.id === panel.workspaceId);
  // During a permissions refresh the editor is hidden until access is known.
  // Keep the staged photo and the original baseline for this exact editor.
  const caps = ws && workspaceCapabilities.get(ws.id);
  if (state.modal === "workspaceSettings" && draft?.state === panel &&
      (caps?.mode === "pending" || caps?.mode === "error" && !caps.inaccessible)) return;
  if (state.modal !== "workspaceSettings" || !ws || !canWorkspace("workspace.update", ws.id)) {
    releaseDraft();
    return;
  }
  const model = workspaceDraft(ws);
  bindManagementNavigation(root);
  bindEvent(root.querySelector("[data-cancel-removal]"), "click", () => {
    root.querySelector<HTMLButtonElement>('[data-ws-tab="overview"]')?.click();
  }, "workspace-delete-cancel");
  const memberPanel = root.querySelector(".community-members");
  const roleFilter = memberPanel?.querySelector<HTMLSelectElement>("#ws-role-filter");
  if (roleFilter) bindMemberSearch(memberPanel, "tbody tr", {
    role: roleFilter,
    select: code => { model.memberRole = code; },
    assigned: code => state.wsRoles.find(role => role.code === code)?.memberUserIds,
  });
  const photo = root.querySelector<HTMLElement>(".ws-settings-avatar");
  if (photo) model.avatar?.attach(photo);
  for (const jump of root.querySelectorAll<HTMLButtonElement>("[data-workspace-jump]")) {
    bindEvent(jump, "click", () => {
      const tab = root.querySelector<HTMLButtonElement>(`.ws-settings-tab[data-ws-tab="${jump.dataset.workspaceJump}"]`);
      tab?.focus({ preventScroll: true });
      tab?.click();
    }, "workspace-jump");
  }
  delegate<HTMLButtonElement, "click">(root, "[data-ws-tab]", "click", (_, button) => {
    const tab = button.dataset.wsTab as WorkspaceSettingsTab;
    if (tab === panel.tab || !available(tab, ws)) return;
    guardWorkspaceExit(() => {
      panel.tab = tab;
      panel.error = null;
      panel.deleteTyped = "";
      root.querySelector(".ws-settings-modal .ws-settings-body")?.scrollTo({ top: 0 });
      if (tab === "roles") {
        void openWorkspaceRolesModal(ws.id, true);
        return;
      }
      if (tab === "members" && !state.membersLoading && !state.members.length) void loadMembers();
      if (tab === "invites" && !state.invitesLoading) void loadInvites();
      render();
    });
  }, "workspace-tab");

  const changed = () => updateChangeBar("ws-settings-save", isDirty(model), panel.saving || !!model.pending);
  const name = root.querySelector<HTMLInputElement>("#ws-settings-name");
  if (name) bindEvent(name, "input", () => {
    panel.draftName = name.value;
    const preview = root.querySelector<HTMLElement>(".ws-server-name");
    if (preview) {
      preview.textContent = name.value.trim() || ws.name;
      preview.dataset.tooltip = preview.textContent;
    }
    const letter = photo?.querySelector(".avatar-letter");
    if (letter) letter.textContent = Array.from(name.value.trim() || ws.name)[0]?.toUpperCase() ?? "";
    changed();
  }, "workspace-name");
  const welcome = root.querySelector<HTMLSelectElement>("#ws-settings-welcome");
  if (welcome) bindEvent(welcome, "change", () => {
    panel.draftWelcome = welcome.value;
    changed();
  }, "workspace-welcome");
  bindEvent(root.querySelector("#ws-settings-save"), "click", () => void saveWorkspace(model), "workspace-save");
  bindEvent(root.querySelector('[data-reset-changes="ws-settings-save"]'), "click", () => {
    resetEditedControls(root.querySelector(".ws-settings-modal .community-fields"));
    resetWorkspace(model);
    render();
  }, "workspace-reset");
  const picker = root.querySelector<HTMLInputElement>("#ws-settings-avatar-input");
  bindEvent(root.querySelector("#ws-settings-avatar-upload"), "click", () => picker?.click(), "workspace-upload");
  if (picker) bindEvent(picker, "change", async () => {
    const file = picker.files?.[0];
    if (!file || model.pending || panel.saving) return;
    picker.value = "";
    model.pending = true;
    panel.error = null;
    render();
    try {
      const cropped = await chooseWorkspaceIconCrop(file, "apply");
      if (!cropped || !current(model)) return;
      const image = await StagedImage.prepare(cropped, "avatar");
      if (!current(model)) { image.dispose(); return; }
      model.avatar?.dispose();
      model.avatar = image;
    } catch (error) {
      panel.error = describeError(error);
    } finally {
      model.pending = false;
      if (current(model)) {
        render();
        root.querySelector<HTMLButtonElement>("#ws-settings-avatar-upload")?.focus({ preventScroll: true });
      }
    }
  }, "workspace-image");
  bindEvent(root.querySelector("#ws-settings-avatar-remove"), "click", () => {
    if (model.avatar !== undefined) {
      model.avatar?.dispose();
      delete model.avatar;
    } else model.avatar = null;
    panel.error = null;
    render();
  }, "workspace-remove-avatar");

  const input = root.querySelector<HTMLInputElement>("#ws-settings-delete-input");
  const remove = root.querySelector<HTMLButtonElement>("#ws-settings-delete-btn");
  if (input && remove) {
    bindEvent(input, "input", () => {
      panel.deleteTyped = input.value;
      remove.disabled = panel.saving || input.value.trim() !== ws.name;
    }, "workspace-confirm");
    bindEvent(remove, "click", () => void deleteWorkspace(), "workspace-delete");
  }
}

async function saveWorkspace(model: WorkspaceDraft): Promise<boolean> {
  const panel = model.state;
  const wsId = panel.workspaceId;
  if (!wsId || !current(model) || panel.saving || model.pending || !canWorkspace("workspace.update", wsId)) return false;
  const name = panel.draftName.trim();
  if (!name) {
    panel.error = t("chat.ui.enterName");
    render();
    uiContext.rootEl.querySelector<HTMLInputElement>("#ws-settings-name")?.focus();
    return false;
  }
  const client = uiContext.httpClient;
  const session = client.getTokens()?.sessionId;
  const active = () => current(model) && client === uiContext.httpClient && session === client.getTokens()?.sessionId;
  const path = `/api/v1/workspaces/${wsId}`;
  const update = (patch: Partial<Workspace>) => {
    uiContext.state.workspaces = uiContext.state.workspaces.map(w => w.id === wsId ? { ...w, ...patch } : w);
  };
  const jobs: [string, () => Promise<void>][] = [];
  if (name !== model.name) jobs.push([changesCopy().title, async () => {
    const saved = await client.patch<Workspace>(path, { name });
    if (!active()) return;
    model.name = panel.draftName = saved.name;
    update({ name: saved.name });
  }]);
  if (panel.draftWelcome !== model.welcome) jobs.push([t("workspace.welcome"), async () => {
    const saved = await client.put<Workspace>(`${path}/welcome-channel`, { channelId: panel.draftWelcome || null });
    if (!active()) return;
    model.welcome = panel.draftWelcome = saved.welcomeChannelId ?? "";
    update({ welcomeChannelId: saved.welcomeChannelId });
  }]);
  if (model.avatar !== undefined) jobs.push([t("workspace.icon.title"), async () => {
    const saved = model.avatar
      ? await model.avatar.publish<Workspace>(client, `${path}/avatar`, active)
      : await client.del<Workspace>(`${path}/avatar`);
    if (!active() || !saved) return;
    update({ avatarMediaId: saved.avatarMediaId });
    model.avatar?.dispose();
    delete model.avatar;
  }]);
  panel.saving = true;
  panel.error = null;
  render();
  const completed: string[] = [];
  try {
    for (const [label, job] of jobs) {
      await job();
      if (!active()) return false;
      completed.push(label);
    }
    announceAction(t("workspace.serverSettingsSaved"));
    return true;
  } catch (error) {
    panel.error = failedChanges(completed, jobs.slice(completed.length).map(([label]) => label), describeError(error));
    return false;
  } finally {
    panel.saving = false;
    if (active()) render();
  }
}

export async function deleteWorkspace(): Promise<void> {
  const wsSet = uiContext.state.workspaceSettings;
  const ws = uiContext.state.workspaces.find((w) => w.id === wsSet.workspaceId);
  if (!ws || wsSet.saving || !canWorkspace("workspace.delete", ws.id)) return;
  if (wsSet.deleteTyped.trim() !== ws.name) return;
  wsSet.saving = true;
  wsSet.error = null;
  render();
  try {
    await uiContext.httpClient.del(`/api/v1/workspaces/${ws.id}`);
    // Локальная очистка: убираем ws и его каналы, переключаемся на первый
    // оставшийся (или ни на что, если воркспейсов больше нет).
    uiContext.state.workspaces = uiContext.state.workspaces.filter(
      (w) => w.id !== ws.id,
    );
    uiContext.state.channels = uiContext.state.channels.filter(
      (c) => c.workspaceId !== ws.id,
    );
    if (uiContext.state.selectedWorkspaceId === ws.id) {
      uiContext.state.selectedWorkspaceId = null;
      uiContext.state.selectedChannelId = null;
      uiContext.state.messages = [];
    }
    uiContext.state.modal = null;
    announceAction(t("workspace.workspaceDeleted", { name: ws.name }));
    if (uiContext.state.workspaces.length > 0) {
      await selectWorkspace(uiContext.state.workspaces[0].id);
    } else {
      render();
    }
  } catch (err) {
    wsSet.error = describeError(err);
    wsSet.saving = false;
    render();
  }
}


// H.6: открыть модалку. Параллельно (не блокируя render) тянем список
// ролей воркспейса — нужны для секции «Доступ» при isPrivate=true.
export function openCreateChannelModal(
  workspaceId: string,
  kind: "text" | "voice",
  categoryId: string | null = null,
): void {
  uiContext.state.createChannel = {
    workspaceId,
    kind,
    name: "",
    isPrivate: false,
    selectedRoles: new Set(),
    roles:
      uiContext.state.createChannel.workspaceId === workspaceId
        ? uiContext.state.createChannel.roles.filter((role) => !isAssistantWorkspaceRole(role))
        : [],
    rolesLoading: true,
    saving: false,
    error: null,
    categoryId,
  };
  uiContext.state.modal = "createChannel";
  render();
  void loadRolesForCreateChannel(workspaceId);
  // фокус на input имени
  requestAnimationFrame(() => {
    uiContext.rootEl
      .querySelector<HTMLInputElement>("#create-channel-name")
      ?.focus();
  });
}

export async function loadRolesForCreateChannel(
  workspaceId: string,
): Promise<void> {
  const panel = uiContext.state.createChannel;
  const current = () => panel === uiContext.state.createChannel && panel.workspaceId === workspaceId;
  try {
    const data = await uiContext.httpClient.get<{ items: WorkspaceRole[] }>(
      `/api/v1/workspaces/${workspaceId}/roles`,
    );
    if (!current()) return;
    panel.roles = (data.items ?? [])
      .filter((role) => !isAssistantWorkspaceRole(role))
      .sort((a, b) => b.position - a.position);
    panel.rolesLoading = false;
    render();
  } catch (err) {
    if (!current()) return;
    panel.rolesLoading = false;
    panel.error = describeError(err);
    render();
  }
}
