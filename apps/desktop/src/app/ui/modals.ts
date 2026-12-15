import { t } from "../i18n";
import { icon } from "../icons";
import { changeBar, confirmChanges } from "./settingsChanges";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { CategoryPermsState, PermDraft } from "../types";
import { escapeHtml } from "../util/html";
import { permDraftToList } from "../util/permissions";
import {
  renderAuditModal,
  renderSearchModal,
} from "./activity";
import { renderAdminModal } from "./admin";
import {
  renderCreateChannelModal,
  renderCreateForumPostModal,
} from "./channelCreate";
import {
  renderChannelSettingsModal,
  renderPermGrid,
  roleLabel,
} from "./channelSettings";
import { renderInvitesModal } from "./channelView";
import { announceAction } from "./helpers";
import { renderMembersModal } from "./members";
import { renderUserProfilePopup } from "./profile";
import { renderSettingsModal } from "./settings";
import { renderWorkspaceRolesModal } from "./workspaceRoles";
import { renderWorkspaceSettingsModal } from "./workspaceSettings";
import { canWorkspace, unavailablePermissionsModal } from "./capabilities";

export function renderModal(): string {
  if (!uiContext.state.modal) return "";
  if (uiContext.state.modal === "settings") return renderSettingsModal();
  if (uiContext.state.modal === "members") return renderMembersModal();
  if (uiContext.state.modal === "audit") return renderAuditModal();
  if (uiContext.state.modal === "search") return renderSearchModal();
  if (uiContext.state.modal === "admin") return renderAdminModal();
  if (uiContext.state.modal === "channelSettings")
    return renderChannelSettingsModal();
  if (uiContext.state.modal === "workspaceRoles")
    return renderWorkspaceRolesModal();
  if (uiContext.state.modal === "createChannel")
    return renderCreateChannelModal();
  if (uiContext.state.modal === "createForumPost")
    return renderCreateForumPostModal();
  if (uiContext.state.modal === "workspaceSettings")
    return renderWorkspaceSettingsModal();
  if (uiContext.state.modal === "userProfile") return renderUserProfilePopup();
  if (uiContext.state.modal === "invites") return renderInvitesModal();
  if (uiContext.state.modal === "categoryPermissions")
    return renderCategoryPermissionsModal();
  return "";
}

// Wave 5 (J.5b): модалка прав категории. Role-overrides, наследуются всеми
// каналами категории; канальные overrides их перекрывают.
export function renderCategoryPermissionsModal(): string {
  if (!canWorkspace("channel.update")) return unavailablePermissionsModal();
  const cp = uiContext.state.categoryPerms;
  const cat = uiContext.state.categories.find((c) => c.id === cp.categoryId);
  if (!cat) return "";
  const body = (() => {
    if (cp.loading) return `<div class="search-empty">${t("common.loading")}</div>`;
    if (!cp.data)
      return `<div class="search-empty">${escapeHtml(cp.error ?? t("chat.ui.loadFailed"))}</div>`;
    return `
      <div class="perm-help">
        ${t("chat.ui.categoryPolicy")}
      </div>
      ${renderPermGrid(
        cp.data.actions,
        cp.data.roles.map((r) => ({ key: r, label: roleLabel(r) })),
        cp.draft,
        "cat-perm-select",
      )}
    `;
  })();
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide category-settings" role="dialog" aria-labelledby="category-title">
        <div class="modal-header">
          <h3 id="category-title">${t("chat.ui.categoryPermissions", { name: escapeHtml(cat.name) })}</h3>
          <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">${icon("x", {size: 18})}</button>
        </div>
        <div class="modal-body">${body}</div>
        ${cp.data && cp.error ? `<span class="modal-error" role="alert">${escapeHtml(cp.error)}</span>` : ""}
        ${changeBar("cat-perm-save", categoryDirty(cp), cp.saving)}
      </div>
    </div>
  `;
}

function categoryDraft(data: CategoryPermsState["data"]): PermDraft {
  const draft: PermDraft = Object.create(null);
  if (!data) return draft;
  for (const role of data.roles) {
    draft[role] = Object.create(null);
    for (const a of data.actions) draft[role][a] = "inherit";
  }
  for (const ov of data.overrides) {
    if (!draft[ov.roleCode]) continue;
    for (const a of ov.granted) draft[ov.roleCode][a] = "grant";
    for (const a of ov.denied) draft[ov.roleCode][a] = "deny";
  }
  return draft;
}

export function categoryDirty(cp: CategoryPermsState): boolean {
  return !!cp.data && JSON.stringify(categoryDraft(cp.data)) !== JSON.stringify(cp.draft);
}

export function resetCategoryDraft(): void {
  const cp = uiContext.state.categoryPerms;
  cp.draft = categoryDraft(cp.data);
  cp.error = null;
}

export function guardCategoryExit(next: () => void): void {
  const cp = uiContext.state.categoryPerms;
  if (cp.saving) return;
  if (!categoryDirty(cp)) { next(); return; }
  confirmChanges({
    current: () => uiContext.state.categoryPerms === cp && uiContext.state.modal === "categoryPermissions",
    discard: resetCategoryDraft, save: saveCategoryPermissions, next,
  });
}

export async function openCategoryPermissions(
  categoryId: string,
): Promise<void> {
  uiContext.state.modal = "categoryPermissions";
  uiContext.state.categoryPerms = {
    categoryId,
    loading: true,
    saving: false,
    error: null,
    data: null,
    draft: {},
  };
  const cp = uiContext.state.categoryPerms;
  render();
  try {
    const data = await uiContext.httpClient.get<CategoryPermsState["data"]>(
      `/api/v1/categories/${categoryId}/permissions`,
    );
    if (uiContext.state.categoryPerms !== cp) return;
    uiContext.state.categoryPerms.data = data;
    cp.draft = categoryDraft(data);
  } catch (err) {
    cp.error = describeError(err);
  } finally {
    cp.loading = false;
    if (uiContext.state.categoryPerms === cp) render();
  }
}

export async function saveCategoryPermissions(): Promise<boolean> {
  const cp = uiContext.state.categoryPerms;
  if (!cp.categoryId || cp.saving || !categoryDirty(cp) || !canWorkspace("channel.update")) return false;
  cp.saving = true;
  cp.error = null;
  render();
  try {
    const data = await uiContext.httpClient.put<CategoryPermsState["data"]>(
      `/api/v1/categories/${cp.categoryId}/permissions`,
      {
        overrides: permDraftToList(cp.draft).map(
          ({ key, granted, denied }) => ({ roleCode: key, granted, denied }),
        ),
      },
    );
    if (uiContext.state.categoryPerms !== cp) return false;
    cp.data = data;
    cp.draft = categoryDraft(data);
    announceAction(t("chat.ui.categorySaved"));
    return true;
  } catch (err) {
    cp.error = describeError(err);
    return false;
  } finally {
    cp.saving = false;
    if (uiContext.state.categoryPerms === cp) render();
  }
}
