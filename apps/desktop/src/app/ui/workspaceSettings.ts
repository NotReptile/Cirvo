import {chooseImageFile} from "../imageCrop";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { sessionMediaCache } from "../mediaCache";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type {
  Me,
  PendingUpload,
  Workspace,
  WorkspaceRole,
  WorkspaceSettingsTab,
} from "../types";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { updateSettingsProfilePreview } from "./profileSettings";
import { selectWorkspace } from "./session";
import { renderAvatar } from "./shell";
import { isAssistantWorkspaceRole, openWorkspaceRolesModal, renderWorkspaceRolesModal } from "./workspaceRoles";
import { canWorkspace, unavailablePermissionsModal } from "./capabilities";

export function renderWorkspaceSettingsModal(): string {
  const wsSet = uiContext.state.workspaceSettings;
  const ws = uiContext.state.workspaces.find((w) => w.id === wsSet.workspaceId);
  if (!ws) return "";
  if (!canWorkspace("workspace.update", ws.id)) return unavailablePermissionsModal();
  const isOwner = canWorkspace("workspace.delete", ws.id);
  const tabs = uiContext.WS_TABS.filter((tab) =>
    (tab.id !== "delete" || isOwner) && (tab.id !== "roles" || canWorkspace("role.manage", ws.id)));
  const tabBar = tabs
    .map((tab) => {
      const active = tab.id === wsSet.tab ? " active" : "";
      const danger = tab.id === "delete" ? " danger" : "";
      return `<button class="ws-settings-tab${active}${danger}" data-ws-tab="${tab.id}">${escapeHtml(t(tab.labelKey))}</button>`;
    })
    .join("");
  let body = "";
  if (!tabs.some((tab) => tab.id === wsSet.tab) || wsSet.tab === "overview") body = renderWSOverviewTab(ws);
  else if (wsSet.tab === "roles") body = renderWorkspaceRolesModal(true);
  else if (wsSet.tab === "delete") body = renderWSDeleteTab(ws);
  const errBlock = wsSet.error
    ? `<div class="modal-error">${escapeHtml(wsSet.error)}</div>`
    : "";
  return `
    <input id="ws-settings-avatar-input" type="file" accept="image/*" hidden />
    <div class="modal-backdrop" data-modal-close>
      <div class="modal ws-settings-modal" role="dialog">
        <div class="modal-header">
          <h3>${t("modal.wssettings")} · ${escapeHtml(ws.name)}</h3>
          <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">✕</button>
        </div>
        <div class="ws-settings-shell">
          <nav class="ws-settings-tabs">${tabBar}</nav>
          <div class="ws-settings-body">
            ${body}
            ${errBlock}
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderWSOverviewTab(ws: Workspace): string {
  const wsSet = uiContext.state.workspaceSettings;
  const avatarBlock = `
    <div class="ws-settings-avatar-block">
      ${renderAvatar({
        avatarMediaId: ws.avatarMediaId,
        fallbackText: ws.name,
        sizePx: 96,
        className: "ws-settings-avatar",
      })}
      <div class="ws-settings-avatar-actions">
        <button id="ws-settings-avatar-upload" class="ghost">${ws.avatarMediaId ? t("menu.icon.change") : t("menu.icon.upload")}</button>
        ${ws.avatarMediaId ? `<button id="ws-settings-avatar-remove" class="ghost danger">${t("common.delete")}</button>` : ""}
        <div class="cc-field-hint">${t("workspace.iconUploadHint")}</div>
      </div>
    </div>
  `;
  return `
    <section class="ws-overview-section">
    <h4>${t("workspace.general")}</h4>
    ${avatarBlock}
    <label class="cc-field">
      <span class="cc-field-label">${t("workspace.name")}</span>
      <input id="ws-settings-name" type="text" maxlength="64" value="${escapeHtml(wsSet.draftName)}" />
    </label>
    <label class="cc-field">
      <span class="cc-field-label">${t("workspace.workspaceAddress")}</span>
      <input type="text" value="${escapeHtml(ws.slug)}" disabled />
    </label>
    </section>
    <section class="ws-overview-section">
      <h4>${t("workspace.welcome")}</h4>
      ${renderWelcomeChannelSetting(ws)}
    </section>
    <div class="modal-footer">
      <button id="ws-settings-save" class="primary" ${wsSet.saving || !wsSet.draftName.trim() || (wsSet.draftName.trim() === ws.name && wsSet.draftWelcome === (ws.welcomeChannelId ?? "")) ? "disabled" : ""}>
        ${wsSet.saving ? t("workspace.savingChanges") : t("common.save")}
      </button>
    </div>
  `;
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
    <label class="cc-field">
      <span class="cc-field-label">${t("workspace.welcomeChannel")}</span>
      <select id="ws-settings-welcome" class="cc-field-select" ${uiContext.state.workspaceSettings.saving ? "disabled" : ""}>${options}</select>
      ${uiContext.state.workspaceSettings.saving ? `<span class="cc-field-hint">${t("workspace.savingChanges")}</span>` : ""}
      <span class="cc-field-hint">${t("workspace.welcomeChannelHint")}</span>
    </label>
  `;
}

export function renderWSDeleteTab(ws: Workspace): string {
  const wsSet = uiContext.state.workspaceSettings;
  const matches = wsSet.deleteTyped.trim() === ws.name;
  return `
    <div class="ws-settings-danger">
      <h4>${t("workspace.deleteWorkspace")}</h4>
      <p class="modal-hint">${t("workspace.thisActionIs")} <strong>${t("workspace.irreversible")}</strong>${t("workspace.deleteConsequences")}</p>
      <label class="cc-field">
        <span class="cc-field-label">${t("workspace.enterToConfirm", { name: escapeHtml(ws.name) })}</span>
        <input id="ws-settings-delete-input" type="text" autocomplete="off" placeholder="${escapeHtml(ws.name)}" value="${escapeHtml(wsSet.deleteTyped)}" />
      </label>
      <div class="modal-footer">
        <button id="ws-settings-delete-btn" class="danger" ${matches && !wsSet.saving ? "" : "disabled"}>
          ${wsSet.saving ? t("workspace.deleting") : t("workspace.permanentlyDeleteWorkspace")}
        </button>
      </div>
    </div>
  `;
}

export function attachWorkspaceSettingsHandlers(): void {
  if (uiContext.state.modal !== "workspaceSettings") return;
  const wsSet = uiContext.state.workspaceSettings;
  const ws = uiContext.state.workspaces.find((w) => w.id === wsSet.workspaceId);
  if (!ws) return;

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-ws-tab]",
    "click",
    (_event, btn) => {
      const tab = btn.dataset.wsTab as WorkspaceSettingsTab;
      uiContext.state.workspaceSettings.tab = tab;
      uiContext.state.workspaceSettings.error = null;
      if (tab === "roles") {
        void openWorkspaceRolesModal(ws.id, true);
        return;
      }
      render();
    },
    "delegate-270011",
  );

  // --- Обзор ---
  const nameInput =
    uiContext.rootEl.querySelector<HTMLInputElement>("#ws-settings-name");
  nameInput
    ? bindEvent(
        nameInput,
        "input",
        () => {
          uiContext.state.workspaceSettings.draftName = nameInput.value;
          // обновим только Save-кнопку (без render() чтобы фокус не слетел)
          const btn =
            uiContext.rootEl.querySelector<HTMLButtonElement>(
              "#ws-settings-save",
            );
          if (btn)
            btn.disabled =
              uiContext.state.workspaceSettings.saving ||
              (nameInput.value.trim() === ws.name && wsSet.draftWelcome === (ws.welcomeChannelId ?? "")) ||
              !nameInput.value.trim();
        },
        "bind-270393",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#ws-settings-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#ws-settings-save"),
        "click",
        () => {
          void saveWorkspaceName();
        },
        "bind-270777",
      )
    : undefined;

  // Avatar upload — переиспользуем поток workspaceMenu (POST /uploads
  // → PUT /workspaces/{id}/avatar). Кнопка триггерит hidden input.
  uiContext.rootEl.querySelector<HTMLButtonElement>(
    "#ws-settings-avatar-upload",
  )
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#ws-settings-avatar-upload",
        ),
        "click",
        () => {
          uiContext.rootEl
            .querySelector<HTMLInputElement>("#ws-settings-avatar-input")
            ?.click();
        },
        "bind-271051",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLInputElement>("#ws-settings-avatar-input")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>(
          "#ws-settings-avatar-input",
        ),
        "change",
        async (e) => {
          const input = e.currentTarget as HTMLInputElement;
          const file = input.files?.[0];
          if (!file) return;
          if (!file.type.startsWith("image/")) {
            uiContext.state.workspaceSettings.error =
              t("workspace.iconFileRequired");
            render();
            return;
          }
          try {
            uiContext.state.status = t("workspace.uploadingIcon");
            render();
            const uploaded =
              await uiContext.httpClient.uploadFile<PendingUpload>(
                "/api/v1/uploads",
                file,
              );
            const updated = await uiContext.httpClient.put<Workspace>(
              `/api/v1/workspaces/${ws.id}/avatar`,
              { mediaId: uploaded.id },
            );
            uiContext.state.workspaces = uiContext.state.workspaces.map((w) =>
              w.id === ws.id
                ? { ...w, avatarMediaId: updated.avatarMediaId }
                : w,
            );
            uiContext.state.status = t("workspace.iconUpdated");
            render();
          } catch (err) {
            uiContext.state.workspaceSettings.error = describeError(err);
            uiContext.state.status = "";
            render();
          } finally {
            input.value = "";
          }
        },
        "bind-271246",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>(
    "#ws-settings-avatar-remove",
  )
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#ws-settings-avatar-remove",
        ),
        "click",
        async () => {
          try {
            const updated = await uiContext.httpClient.del<Workspace>(
              `/api/v1/workspaces/${ws.id}/avatar`,
            );
            uiContext.state.workspaces = uiContext.state.workspaces.map((w) =>
              w.id === ws.id
                ? { ...w, avatarMediaId: updated.avatarMediaId }
                : w,
            );
            uiContext.state.status = t("workspace.iconRemoved");
            render();
          } catch (err) {
            uiContext.state.workspaceSettings.error = describeError(err);
            render();
          }
        },
        "bind-272241",
      )
    : undefined;

  // --- Welcome ---
  const welcomeSelect = uiContext.rootEl.querySelector<HTMLSelectElement>(
    "#ws-settings-welcome",
  );
  welcomeSelect
    ? bindEvent(
        welcomeSelect,
        "change",
        () => {
          wsSet.draftWelcome = welcomeSelect.value;
          render();
        },
        "bind-272843",
      )
    : undefined;

  // --- Удалить ---
  const delInput = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#ws-settings-delete-input",
  );
  delInput
    ? bindEvent(
        delInput,
        "input",
        () => {
          uiContext.state.workspaceSettings.deleteTyped = delInput.value;
          // обновим только кнопку — render() сбросил бы каретку
          const btn = uiContext.rootEl.querySelector<HTMLButtonElement>(
            "#ws-settings-delete-btn",
          );
          if (btn)
            btn.disabled =
              uiContext.state.workspaceSettings.saving ||
              delInput.value.trim() !== ws.name;
        },
        "bind-273922",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#ws-settings-delete-btn")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#ws-settings-delete-btn",
        ),
        "click",
        () => {
          void deleteWorkspace();
        },
        "bind-274272",
      )
    : undefined;
}

export async function saveWorkspaceName(): Promise<void> {
  const wsSet = uiContext.state.workspaceSettings;
  const ws = uiContext.state.workspaces.find((w) => w.id === wsSet.workspaceId);
  if (!ws) return;
  const name = wsSet.draftName.trim();
  if (!name || wsSet.saving) return;
  const welcome = wsSet.draftWelcome;
  wsSet.saving = true;
  wsSet.error = null;
  render();
  try {
    if (name !== ws.name) {
      const updated = await uiContext.httpClient.patch<Workspace>(`/api/v1/workspaces/${ws.id}`, {name});
      uiContext.state.workspaces = uiContext.state.workspaces.map(w => w.id === ws.id ? {...w, name: updated.name} : w);
    }
    if (welcome !== (ws.welcomeChannelId ?? "")) {
      const updated = await uiContext.httpClient.put<Workspace>(`/api/v1/workspaces/${ws.id}/welcome-channel`, {channelId: welcome || null});
      uiContext.state.workspaces = uiContext.state.workspaces.map(w => w.id === ws.id ? {...w, welcomeChannelId: updated.welcomeChannelId} : w);
    }
    setTransientStatus(t("workspace.serverSettingsSaved"));
  } catch (err) {
    wsSet.error = describeError(err);
  } finally {
    wsSet.saving = false;
    render();
  }
}

export async function deleteWorkspace(): Promise<void> {
  const wsSet = uiContext.state.workspaceSettings;
  const ws = uiContext.state.workspaces.find((w) => w.id === wsSet.workspaceId);
  if (!ws) return;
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
    uiContext.state.status = t("workspace.workspaceDeleted", { name: ws.name });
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

// G.10: enter/leave inline-edit mode для поля профиля. Сбрасываем draft'ы
// и error при каждом переходе — чтобы открытие «Изменить пароль» не показало
// ошибку от прошлой попытки.
export function startProfileEdit(
  field: "displayName" | "password" | "bio" | "bannerColor",
): void {
  uiContext.state.profileEdit = {
    field,
    draftDisplayName: uiContext.state.me?.displayName ?? "",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
    draftBio: uiContext.state.me?.bio ?? "",
    draftBannerColor: uiContext.state.me?.bannerColor ?? "",
    saving: false,
    error: null,
    okMessage: null,
  };
  render();
  // фокус на первое поле редактора
  requestAnimationFrame(() => {
    const sel =
      field === "displayName"
        ? "#profile-display-input"
        : field === "password"
          ? "#profile-pw-current"
          : field === "bio"
            ? "#profile-bio-input"
            : field === "bannerColor"
              ? "#profile-banner-color-input"
              : "";
    if (sel)
      uiContext.rootEl
        .querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)
        ?.focus();
  });
}

export function cancelProfileEdit(): void {
  uiContext.state.profileEdit.field = null;
  uiContext.state.profileEdit.error = null;
  uiContext.state.profileEdit.okMessage = null;
  render();
}

export function attachProfileEditHandlers(): void {
  if (
    uiContext.state.modal !== "settings" ||
    uiContext.state.settings.tab !== "profile"
  )
    return;

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-profile-edit]",
    "click",
    (_event, btn) => {
      const f = btn.dataset.profileEdit as
        "displayName" | "password" | "bio" | "bannerColor" | undefined;
      if (f) startProfileEdit(f);
    },
    "delegate-277571",
  );
  uiContext.rootEl
    .querySelectorAll<HTMLButtonElement>("[data-profile-cancel]")
    .forEach((btn) => {
      bindEvent(btn, "click", () => cancelProfileEdit(), "bind-277920");
    });

  // --- displayName edit ---
  const dnInput = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#profile-display-input",
  );
  dnInput
    ? bindEvent(
        dnInput,
        "input",
        () => {
          uiContext.state.profileEdit.draftDisplayName = dnInput.value;
          updateSettingsProfilePreview();
        },
        "bind-278101",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-display-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-display-save",
        ),
        "click",
        () => {
          void saveDisplayName();
        },
        "bind-278521",
      )
    : undefined;

  // --- password edit (live state без render()) ---
  const pwCur = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#profile-pw-current",
  );
  pwCur
    ? bindEvent(
        pwCur,
        "input",
        () => {
          uiContext.state.profileEdit.currentPassword = pwCur.value;
        },
        "bind-278790",
      )
    : undefined;
  const pwNew =
    uiContext.rootEl.querySelector<HTMLInputElement>("#profile-pw-new");
  pwNew
    ? bindEvent(
        pwNew,
        "input",
        () => {
          uiContext.state.profileEdit.newPassword = pwNew.value;
        },
        "bind-278961",
      )
    : undefined;
  const pwConfirm = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#profile-pw-confirm",
  );
  pwConfirm
    ? bindEvent(
        pwConfirm,
        "input",
        () => {
          uiContext.state.profileEdit.confirmPassword = pwConfirm.value;
        },
        "bind-279136",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-pw-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-pw-save"),
        "click",
        () => {
          void savePassword();
        },
        "bind-279240",
      )
    : undefined;

  // I.6: bio / bannerColor edits.
  const bioInput =
    uiContext.rootEl.querySelector<HTMLTextAreaElement>("#profile-bio-input");
  bioInput
    ? bindEvent(
        bioInput,
        "input",
        () => {
          uiContext.state.profileEdit.draftBio = bioInput.value;
          // Обновляем счётчик символов без render() (текстарея сохраняет фокус).
          const hint = bioInput.parentElement?.querySelector<HTMLElement>(
            ".profile-field-hint",
          );
          if (hint)
            hint.textContent = t("pf.bio.chars", {
              n: 600 - bioInput.value.length,
            });
          updateSettingsProfilePreview();
        },
        "bind-279488",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-bio-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-bio-save"),
        "click",
        () => {
          void saveProfileExtra("bio");
        },
        "bind-280076",
      )
    : undefined;

  const bcInput = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#profile-banner-color-input",
  );
  bcInput
    ? bindEvent(
        bcInput,
        "input",
        () => {
          uiContext.state.profileEdit.draftBannerColor = bcInput.value;
          const label = uiContext.rootEl.querySelector<HTMLSpanElement>(
            "#profile-banner-color-val",
          );
          if (label) label.textContent = "";
          updateSettingsProfilePreview();
        },
        "bind-280304",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>(
    "#profile-banner-color-clear",
  )
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-banner-color-clear",
        ),
        "click",
        () => {
          uiContext.state.profileEdit.draftBannerColor = "";
          render();
        },
        "bind-280897",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>(
    "#profile-banner-color-save",
  )
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-banner-color-save",
        ),
        "click",
        () => {
          void saveProfileExtra("bannerColor");
        },
        "bind-281070",
      )
    : undefined;

  // I.6: загрузка/удаление баннер-картинки (двухступенчатый flow как для аватара).
  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-banner-upload")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-banner-upload",
        ),
        "click",
        async () => {
          const clientAtOpen = uiContext.httpClient;
          const sessionAtOpen = clientAtOpen.getTokens()?.sessionId;
          const editState = uiContext.state.profileEdit;
          try {
            const file = await chooseImageFile();
            if (!file || clientAtOpen !== uiContext.httpClient || clientAtOpen.getTokens()?.sessionId !== sessionAtOpen) return;
            editState.mediaStatus = undefined;
            editState.mediaStatus = { key: "workspace.uploadingBanner" };
            render();
            const client = uiContext.httpClient;
            const sessionId = client.getTokens()?.sessionId;
            const uploaded =
              await client.uploadFile<PendingUpload>(
                "/api/v1/uploads",
                file,
              );
            if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId) return;
            const updated = await client.put<
              Me & { updatedAt: string }
            >("/api/v1/users/me/banner", { mediaId: uploaded.id });
            if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId) return;
            if (uiContext.state.me) {
              if (updated.bannerMediaId === uploaded.id) {
                const images = sessionMediaCache(client);
                await images.load(`/api/v1/media/${uploaded.id}`, "banner", file).catch(() => undefined);
                if (!images.isActive || uiContext.httpClient !== client || !uiContext.state.me) return;
              }
              uiContext.state.me = {
                ...uiContext.state.me,
                bannerMediaId: updated.bannerMediaId,
              };
            }
            editState.mediaStatus = { key: "workspace.bannerUpdated" };
            render();
          } catch (err) {
            editState.mediaStatus = { error: describeError(err) };
            render();

          }
        },
        "bind-281497",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-banner-remove")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-banner-remove",
        ),
        "click",
        async () => {
          try {
            const updated = await uiContext.httpClient.del<
              Me & { updatedAt: string }
            >("/api/v1/users/me/banner");
            if (uiContext.state.me) {
              uiContext.state.me = {
                ...uiContext.state.me,
                bannerMediaId: undefined,
                bannerColor:
                  updated.bannerColor ?? uiContext.state.me.bannerColor,
              };
            }
            uiContext.state.status = t("workspace.bannerRemoved");
            render();
          } catch (err) {
            uiContext.state.status = describeError(err);
            render();
          }
        },
        "bind-282438",
      )
    : undefined;
}

// I.6: общий save для bio/bannerColor — все через PUT /users/me
// с pointer-полем. Сервер возвращает обновлённый meView, обновляем state.me.
export async function saveProfileExtra(
  field: "bio" | "bannerColor",
): Promise<void> {
  const pe = uiContext.state.profileEdit;
  pe.saving = true;
  pe.error = null;
  render();
  const body: Record<string, string> = {};
  if (field === "bio") body.bio = pe.draftBio.trim();
  if (field === "bannerColor") body.bannerColor = pe.draftBannerColor.trim();
  try {
    const updated = await uiContext.httpClient.put<Me & { updatedAt: string }>(
      "/api/v1/users/me",
      body,
    );
    uiContext.state.me = {
      ...(uiContext.state.me as Me),
      bio: updated.bio,
      bannerColor: updated.bannerColor,
      displayName: updated.displayName ?? uiContext.state.me?.displayName,
      avatarMediaId: updated.avatarMediaId ?? uiContext.state.me?.avatarMediaId,
      bannerMediaId: updated.bannerMediaId ?? uiContext.state.me?.bannerMediaId,
    };
    uiContext.state.profileEdit.field = null;
    uiContext.state.profileEdit.saving = false;
    uiContext.state.status =
      field === "bio" ? t("workspace.bioUpdated") : t("workspace.bannerColorUpdated");
    render();
  } catch (err) {
    pe.saving = false;
    pe.error = describeError(err);
    render();
  }
}

export async function saveDisplayName(): Promise<void> {
  const pe = uiContext.state.profileEdit;
  const trimmed = pe.draftDisplayName.trim();
  pe.saving = true;
  pe.error = null;
  render();
  try {
    const updated = await uiContext.httpClient.put<Me & { updatedAt: string }>(
      "/api/v1/users/me",
      {
        displayName: trimmed,
      },
    );
    if (uiContext.state.me)
      uiContext.state.me = {
        ...uiContext.state.me,
        displayName: updated.displayName,
      };
    uiContext.state.profileEdit.field = null;
    uiContext.state.profileEdit.saving = false;
    uiContext.state.status = t("workspace.nameUpdated");
    render();
  } catch (err) {
    pe.saving = false;
    pe.error = describeError(err);
    render();
  }
}

export async function savePassword(): Promise<void> {
  const pe = uiContext.state.profileEdit;
  if (pe.currentPassword === "") {
    pe.error = t("workspace.enterYourCurrentPassword");
    render();
    return;
  }
  if (pe.newPassword.length < 8) {
    pe.error = t("workspace.passwordMinLength");
    render();
    return;
  }
  if (pe.newPassword !== pe.confirmPassword) {
    pe.error = t("workspace.passwordMismatch");
    render();
    return;
  }
  pe.saving = true;
  pe.error = null;
  pe.okMessage = null;
  render();
  try {
    await uiContext.httpClient.post("/api/v1/users/me/password", {
      currentPassword: pe.currentPassword,
      newPassword: pe.newPassword,
    });
    uiContext.state.profileEdit.field = null;
    uiContext.state.profileEdit.saving = false;
    uiContext.state.profileEdit.currentPassword = "";
    uiContext.state.profileEdit.newPassword = "";
    uiContext.state.profileEdit.confirmPassword = "";
    uiContext.state.status = t("workspace.passwordUpdated");
    render();
  } catch (err) {
    pe.saving = false;
    pe.error = describeError(err);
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
  try {
    const data = await uiContext.httpClient.get<{ items: WorkspaceRole[] }>(
      `/api/v1/workspaces/${workspaceId}/roles`,
    );
    if (uiContext.state.createChannel.workspaceId !== workspaceId) return; // race-guard
    uiContext.state.createChannel.roles = (data.items ?? [])
      .filter((role) => !isAssistantWorkspaceRole(role))
      .sort((a, b) => b.position - a.position);
    uiContext.state.createChannel.rolesLoading = false;
    render();
  } catch (err) {
    if (uiContext.state.createChannel.workspaceId !== workspaceId) return;
    uiContext.state.createChannel.rolesLoading = false;
    uiContext.state.createChannel.error = describeError(err);
    render();
  }
}
