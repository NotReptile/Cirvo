import type { IceCheckResult } from "../../call/iceCheck";
import { runIceCheck } from "../../call/iceCheck";
import { musicAvatar, DEFAULT_MUSIC_NAME, renderMusicBanner } from "./musicIdentity";
import { MUSIC_BANNERS, isReactiveMusicBanner } from "./musicBanner";
import { managementHeader } from "./managementPanel";
import type { ApiError } from "../../network/httpClient";
import { confirmDialog, promptDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { icon, type IconName } from "../icons";
import { intlLocale, t } from "../i18n";
import { resolveUserPresence } from "../presence";
import { requestRender } from "../runtime";
import { uiContext } from "../state";
import type {
  AdminBotsSettings,
  AdminLimits,
  AdminTab,
  AdminUser,
  RetentionStats,
  ServerMetrics,
  ServerSettings,
} from "../types";
import { formatTime } from "../util/format";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { renderModelControls } from "./assistantSettings";
import { formatBytesLarge, renderServerMetrics } from "./adminDashboard";
import { botFields, limitFields, newAdminCreate, pendingAdminChanges } from "./adminDraft";
import { attachAdminEditor, currentAdmin, resetAdminDraft, saveAdminChanges } from "./adminEditor";
import { changeBar, confirmChanges } from "./settingsChanges";

const render = () => requestRender(new Set(["modal"]));

export function guardAdminExit(next: () => void): void {
  const a = uiContext.state.admin;
  if (a.settingsSaving || uiContext._adminCreate.busy) return;
  const finish = () => {
    uiContext._adminCreate = newAdminCreate();
    resetAdminDraft();
    next();
  };
  leaveAdminCreate(() => {
    if (!pendingAdminChanges(a).dirty) { finish(); return; }
    if (!document.querySelector(".settings-exit-dialog[open]")) {
      confirmChanges({current: currentAdmin(a), discard: resetAdminDraft, save: saveAdminChanges, next: finish});
    }
  });
}

function leaveAdminCreate(next: () => void): void {
  const create = uiContext._adminCreate;
  const d = create.draft;
  const entered = create.open && !!(d.email || d.username || d.password || d.displayName || d.workspace !== null || !d.mustChange);
  if (!create.result?.temporaryPassword && !entered) { next(); return; }
  const current = currentAdmin(uiContext.state.admin);
  void confirmDialog({
    title: t(create.result ? "admin.hidePassword" : "admin.discardUser"),
    body: create.result ? t("admin.hidePasswordHint") : undefined,
    confirmLabel: t(create.result ? "common.close" : "admin.discardAction"),
    focusCancel: true,
    danger: true,
  }).then(ok => { if (ok && current() && create === uiContext._adminCreate) next(); });
}

export function renderAdminModal(): string {
  const a = uiContext.state.admin;
  const tabs: { key: AdminTab; label: string; glyph: IconName }[] = [
    { key: "settings", label: t("modal.wssettings"), glyph: "sliders" },
    { key: "users", label: t("admin.users"), glyph: "users" },
    { key: "metrics", label: t("admin.metrics"), glyph: "metrics" },
  ];
  if (a.settings?.canManageBots) tabs.push({ key: "bots", label: t("admin.bots"), glyph: "assistant" });
  const selected = tabs.find(tab => tab.key === a.tab) ?? tabs[0]!;
  const dirty = pendingAdminChanges(a);
  const tabsHtml = tabs.map(tab => {
    const active = selected === tab;
    const pending = tab.key === "settings" ? dirty.settings : tab.key === "bots" && dirty.bots;
    return `<button type="button" class="admin-tab${active ? " active" : ""}" id="admin-tab-${tab.key}"
      role="tab" aria-label="${escapeHtml(tab.label)}" aria-selected="${active}" aria-controls="admin-panel" tabindex="${active ? 0 : -1}"
      data-admin-tab="${tab.key}"${pending ? " data-pending" : ""}${a.settingsSaving ? " disabled" : ""}>
      ${icon(tab.glyph, {size: 17})}<span>${tab.label}</span></button>`;
  }).join("");
  const form = selected.key === "settings" || selected.key === "bots";
  const tag = form ? "form" : "section";
  const body = selected.key === "settings" ? renderAdminSettings()
    : selected.key === "bots" ? renderAdminBots()
    : selected.key === "users" ? renderAdminUsers() : renderAdminMetrics();
  const heading = managementHeader({
    titleId: "admin-title", glyph: icon("shield", {size: 21}), name: t("modal.admin"), busy: a.settingsSaving,
    navigation: `<div class="admin-tabs management-tabs" role="tablist" aria-orientation="horizontal"
      aria-label="${t("modal.admin")}">${tabsHtml}</div>`,
  });
  const failure = a.error || (selected.key === "bots" && !a.bots ? a.botsError : "");
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide admin-modal" role="dialog" aria-modal="true" aria-labelledby="admin-title">
        <canvas class="management-wallpaper" aria-hidden="true" hidden></canvas>
        ${heading}
        <section class="admin-content" id="admin-panel" role="tabpanel" aria-labelledby="admin-tab-${selected.key}">
          <${tag} class="admin-pane admin-form" id="admin-${selected.key}-form" aria-busy="${a.settingsSaving}"${form ? ' autocomplete="off"' : ""}>
            <div class="modal-body admin-body" id="admin-${selected.key}-body"${a.settingsSaving ? " inert" : ""}>
              ${failure ? `<div class="admin-error admin-retry" role="alert">
                <span>${escapeHtml(failure)}</span><button type="button" class="ghost" data-admin-retry>${icon("retry", {size: 15})}${t("admin.refresh")}</button></div>` : ""}
              ${body}
            </div>
            <div class="admin-error" data-admin-save-error role="alert"${a.settingsError ? "" : " hidden"}>${escapeHtml(a.settingsError || "")}</div>
            ${changeBar("admin-save", dirty.dirty, a.settingsSaving, form)}
          </${tag}>
        </section>
      </div>
    </div>`;
}

function adminSwitch(key: string, label: string, checked: boolean, disabled = false): string {
  return `<label class="admin-field admin-field-bool admin-switch settings-check">
    <span>${escapeHtml(label)}</span>
    <input type="checkbox" name="${key}"${checked ? " checked" : ""}${disabled ? " disabled" : ""}>
  </label>`;
}

const loading = () => `<div class="search-empty" role="status">${t("music.loading")}</div>`;

function botHeading(kind: "assistant" | "music", enabled: boolean, banner?: string): string {
  const assistant = kind === "assistant";
  const id = assistant ? "admin-assistant" : "admin-library";
  const avatar = assistant ? '<span class="assistant-avatar" aria-hidden="true"></span>' : musicAvatar(42);
  return `<header class="admin-card-title admin-bot-heading">
    ${assistant ? "" : `<span data-banner-preview>${renderMusicBanner(banner)}</span>`}
    ${avatar}
    <div>
      <h4 id="${id}-title"><label for="${id}-enabled">${t(assistant ? "admin.chatAssistant" : "admin.musicBot")}</label></h4>
      <label id="${id}-scope" class="admin-field-hint" for="${id}-enabled">${t(assistant ? "admin.bots.chatScope" : "admin.bots.voiceScope")}</label>
    </div>
    <div class="admin-switch settings-check">
      <input type="checkbox" name="${kind}Enabled" id="${id}-enabled"${enabled ? " checked" : ""}
        aria-labelledby="${id}-title" aria-describedby="${id}-scope"
        data-tooltip="${escapeHtml(t(assistant ? "admin.replyToAssistantInTextChannels" : "admin.enableInVoiceChannels"))}">
    </div>
  </header>`;
}

function musicBannerOptions(selected: string): string {
  return `<fieldset class="admin-banner-options">
    <legend class="admin-field-label">${t("admin.botBanner")}</legend>
    <div>${MUSIC_BANNERS.map(value => {
      const live = isReactiveMusicBanner(value);
      const label = t("admin.banner." + value);
      return `<label${live ? ` data-tooltip="${t("admin.banner.dynamic")}"` : ""}>
        <input type="radio" name="musicBotBanner" value="${value}" ${value === selected ? "checked" : ""}
          aria-label="${label}" ${live ? `aria-description="${t("admin.banner.dynamic")}"` : ""}>
        <span class="admin-banner-tile">${renderMusicBanner(value)}</span>
        <span>${live ? icon("music", {size: 12}) : ""}${label}</span>
      </label>`;
    }).join("")}</div>
  </fieldset>`;
}

function renderAdminBots(): string {
  const a = uiContext.state.admin;
  const {bots, botFolders, onlineCatalogUrl} = a;
  if (!bots) return a.botsError ? "" : loading();
  const fields = a.botsDraft ?? botFields(bots, onlineCatalogUrl);
  const folders = botFolders.includes(fields.musicLibraryFolder)
    ? botFolders : [fields.musicLibraryFolder, ...botFolders];
  const custom = fields.musicSource === "custom";
  return `
    <section class="admin-card admin-bot admin-assistant" aria-labelledby="admin-assistant-title">
      ${botHeading("assistant", fields.assistantEnabled)}
      ${renderModelControls(fields, a.botModelCatalog)}
    </section>
    <section class="admin-card admin-bot admin-library" aria-labelledby="admin-library-title">
      ${botHeading("music", fields.musicEnabled, fields.musicBotBanner)}
      <div class="admin-bot-fields">
        ${bots.musicBotName === undefined ? "" : `<label class="admin-field">
          <span class="admin-field-label">${t("music.botName")}</span>
          <input name="musicBotName" maxlength="32" autocomplete="off" placeholder="${DEFAULT_MUSIC_NAME}" value="${escapeHtml(fields.musicBotName)}">
        </label>`}
        <label class="admin-field">
          <span class="admin-field-label">${t("admin.musicLibraryFolder")}</span>
          <select name="musicLibraryFolder" aria-label="${t("admin.musicLibraryFolder")}"${botFolders.length ? "" : " disabled"}>
            ${folders.map(folder => `<option value="${escapeHtml(folder)}"${folder === fields.musicLibraryFolder ? " selected" : ""}>${escapeHtml(folder || (botFolders.length ? t("admin.libraryRoot") : t("admin.libraryNotConnected")))}</option>`).join("")}
          </select>
        </label>
        <div class="admin-catalog">
          <label class="admin-field">
            <span class="admin-field-label">${t("admin.searchSources")}</span>
            <select name="musicSource" aria-label="${t("admin.searchSources")}">
              <option value="library"${fields.musicSource === "library" ? " selected" : ""}>${t("admin.libraryOnly")}</option>
              ${onlineCatalogUrl ? `<option value="commons"${fields.musicSource === "commons" ? " selected" : ""}>${t("admin.libraryAndWikimediaCommons")}</option>` : ""}
              <option value="custom"${custom ? " selected" : ""}>${t("admin.libraryAndCustomCatalog")}</option>
            </select>
          </label>
          <label class="admin-field" data-custom-catalog${custom ? "" : " hidden"}>
            <span class="admin-field-label">${t("admin.oggOpusCatalogUrl")}</span>
            <input name="musicCatalogUrl" type="url" required maxlength="1024" placeholder="https://music.example.com/catalog.json"
              value="${escapeHtml(fields.musicCatalogUrl)}"${custom ? "" : " disabled"}>
          </label>
        </div>
        ${bots.musicAutoSave === undefined && bots.musicShowUploader === undefined && bots.musicCacheAvailable !== false && bots.musicBotBanner === undefined ? "" : `
        <div class="admin-bot-options">
          ${bots.musicAutoSave === undefined ? "" : adminSwitch("musicAutoSave", t("music.autoSave"), fields.musicAutoSave, bots.musicCacheAvailable === false)}
          ${bots.musicCacheAvailable === false ? `<small class="admin-field-hint">${t("music.noCache")}</small>` : ""}
          ${bots.musicShowUploader === undefined ? "" : adminSwitch("musicShowUploader", t("music.showUploader"), fields.musicShowUploader)}
          ${bots.musicBotBanner === undefined ? "" : musicBannerOptions(fields.musicBotBanner)}
        </div>`}
      </div>
    </section>`;
}

async function loadAdminBots(): Promise<void> {
  const a = uiContext.state.admin;
  const current = currentAdmin(a);
  a.botsError = null;
  try {
    const [bots, folders] = await Promise.all([
      uiContext.httpClient.get<AdminBotsSettings>("/api/v1/server/bots"),
      uiContext.httpClient.get<{ items: string[]; onlineCatalogUrl?: string }>("/api/v1/server/bots/library-folders"),
    ]);
    if (!current() || a.botsDraft) return;
    a.bots = bots;
    a.botFolders = folders.items ?? [];
    a.onlineCatalogUrl = folders.onlineCatalogUrl || "";
  } catch (err) {
    if (!current()) return;
    a.botsError = describeError(err);
  }
  if (a.tab === "bots") render();
}

export function renderAdminSettings(): string {
  const a = uiContext.state.admin;
  if (!a.settings) return a.error ? "" : loading();
  const values = a.settingsDraft ?? limitFields(a.settings);
  const number = (name: Exclude<keyof AdminLimits,"registrationOpen">, key: string, decimal = false) => `
    <label class="admin-field">
      <span class="admin-field-label">${t("admin." + key)}</span>
      <input type="number" min="0" required step="${decimal ? "any" : "1"}" name="${name}" value="${escapeHtml(values[name])}">
    </label>`;
  return `
    <div class="admin-limit-layout">
      <div class="admin-limit-access">
        ${icon("user-plus", {size: 18})}
        ${adminSwitch("registrationOpen", t("admin.openRegistration"), values.registrationOpen)}
      </div>
      <section class="admin-limit-group" aria-labelledby="admin-access-title">
        <div class="admin-page-title">
          <h3 id="admin-access-title">${icon("sliders", {size: 18})}${t("admin.serverLimits")}</h3>
          <span id="admin-access-note" class="admin-meta">${t("admin.unlimitedHint")}</span>
        </div>
        <div class="admin-grid admin-three" role="group" aria-labelledby="admin-access-title" aria-describedby="admin-access-note">
          ${number("maxUsers", "userLimit")}
          ${number("maxWorkspaces", "workspaceLimit")}
          ${number("maxChannelsPerWorkspace","channelsPerWorkspace")}
        </div>
        <div class="admin-grid" role="group" aria-label="${t("admin.fileLimits")}" aria-describedby="admin-access-note">
          ${number("maxMessageBytes", "messageSizeBytes")}
          ${number("maxAttachmentMb", "attachmentSizeMb", true)}
        </div>
      </section>
      <section class="admin-limit-group" aria-labelledby="admin-storage-policy">
        <h3 id="admin-storage-policy">${icon("server", {size: 18})}${t("admin.storagePolicy")}</h3>
        <div class="admin-grid">
          <label class="admin-field">
            <span class="admin-field-label" id="admin-storage-label">${t("admin.storageQuotaMb")}</span>
            <input type="number" min="0" required step="any" name="storageQuotaMb" aria-labelledby="admin-storage-label"
              aria-describedby="admin-storage-note" value="${escapeHtml(values.storageQuotaMb)}">
            <span class="admin-field-hint" id="admin-storage-note">${t("admin.unlimitedHint")}. ${t("admin.quotaHint")}</span>
          </label>
          <label class="admin-field">
            <span class="admin-field-label" id="admin-retention-label">${t("admin.messageRetentionDays")}</span>
            <input type="number" min="0" required step="1" name="messageRetentionDays" aria-labelledby="admin-retention-label"
              aria-describedby="admin-retention-note" value="${escapeHtml(values.messageRetentionDays)}">
            <span class="admin-field-hint" id="admin-retention-note">${t("admin.keepForeverHint")}</span>
          </label>
        </div>
      </section>
      ${a.settings.updatedAt ? `<div class="admin-meta admin-settings-stamp">${icon("clock",{size: 14})}${t("admin.updated", {date: escapeHtml(formatTime(a.settings.updatedAt))})}</div>` : ""}
    </div>`;
}

export function renderAdminCreateUser(): string {
  const c = uiContext._adminCreate;
  if (c.result) {
    const r = c.result;
    return `
      <div class="admin-create-result admin-card" data-tone="mint">
        <div class="admin-card-title" role="status"><span class="admin-glyph" aria-hidden="true">${icon("check")}</span>
          <h4>${t("admin.createdUser", { username: escapeHtml(r.username) })}</h4></div>
        ${r.temporaryPassword
            ? `
          <div class="admin-field-hint">${t("admin.temporaryPasswordNotice")}</div>
          <div class="admin-temp-password">
            <code id="admin-temp-password">${escapeHtml(r.temporaryPassword)}</code>
            <button type="button" class="ghost" id="admin-temp-password-copy">${icon("copy", {size: 15})}${t("admin.copy")}</button>
          </div>
        `
            : `
          <div class="admin-field-hint">${r.mustChangePassword ? t("admin.mustChangePassword") : t("admin.permanentPassword")}</div>
        `}
        <div class="admin-actions">
          <button type="button" class="primary" id="admin-create-done">${t("admin.done")}</button>
        </div>
      </div>
    `;
  }
  if (!c.open) return "";
  const d = c.draft;
  const chosenWorkspace =
    d.workspace ?? uiContext.state.selectedWorkspaceId ?? "";
  const workspaceOptions = uiContext.state.workspaces
    .map(
      (w) =>
        `<option value="${escapeHtml(w.id)}"${w.id === chosenWorkspace ? " selected" : ""}>${escapeHtml(w.name)}</option>`,
    )
    .join("");
  return `
    <form id="admin-create-user-form" class="admin-form admin-card admin-create-user" data-tone="blue" aria-labelledby="admin-create-title" autocomplete="off"${c.busy ? " inert" : ""}>
      <div class="admin-card-title"><span class="admin-glyph" aria-hidden="true">${icon("user-plus")}</span><h4 id="admin-create-title">${t("admin.createUser")}</h4></div>
      <div class="admin-grid">
        <label class="admin-field">
          <span class="admin-field-label">${t("pf.email")}</span>
          <input name="email" type="email" required value="${escapeHtml(d.email)}" />
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("pf.username")}</span>
          <input name="username" required minlength="3" maxlength="32" pattern="[a-z0-9_]{3,32}" value="${escapeHtml(d.username)}" />
          <span class="admin-field-hint">${t("admin.usernameHint")}</span>
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("pf.displayname")}</span>
          <input name="displayName" maxlength="64" value="${escapeHtml(d.displayName)}" />
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("pf.password")}</span>
          <input name="password" type="password" autocomplete="new-password" value="${escapeHtml(d.password)}" />
          <span class="admin-field-hint">${t("admin.generatePasswordHint")}</span>
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("admin.workspace")}</span>
          <select name="workspace">
            <option value="">${t("admin.noWorkspace")}</option>
            ${workspaceOptions}
          </select>
        </label>
        ${adminSwitch("mustChange", t("admin.requirePasswordChange"), !d.password || d.mustChange, !d.password)}
      </div>
      ${c.error ? `<div class="admin-error" role="alert">${escapeHtml(c.error)}</div>` : ""}
      <div class="admin-actions">
        <button type="button" class="ghost" id="admin-create-cancel">${t("common.cancel")}</button>
        <button type="submit" class="primary"${c.busy ? " disabled" : ""}>${c.busy ? t("admin.creating") : t("admin.create")}</button>
      </div>
    </form>
  `;
}

export function attachAdminCreateUserHandlers(): void {
  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-create-toggle")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#admin-create-toggle",
        ),
        "click",
        () => {
          uiContext._adminCreate = newAdminCreate({ open: true });
          render();
          uiContext.rootEl.querySelector<HTMLInputElement>("#admin-create-user-form input[name=email]")?.focus();
        },
        "bind-532966",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-create-cancel")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#admin-create-cancel",
        ),
        "click",
        () => {
          if (uiContext._adminCreate.busy) return;
          leaveAdminCreate(() => {
            uiContext._adminCreate = newAdminCreate();
            render();
            uiContext.rootEl.querySelector<HTMLElement>("#admin-create-toggle")?.focus();
          });
        },
        "bind-533138",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-create-done")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-create-done"),
        "click",
        () => {
          uiContext._adminCreate = newAdminCreate();
          render();
          uiContext.rootEl.querySelector<HTMLElement>("#admin-create-toggle")?.focus();
        },
        "bind-533296",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-temp-password-copy")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#admin-temp-password-copy",
        ),
        "click",
        async () => {
          const value =
            uiContext.rootEl.querySelector<HTMLElement>("#admin-temp-password")
              ?.textContent ?? "";
          try {
            await navigator.clipboard.writeText(value);
            setTransientStatus(t("admin.temporaryPasswordCopied"));
          } catch {
            setTransientStatus(
              t("admin.copyPasswordFailed"),
            );
          }
        },
        "bind-533452",
      )
    : undefined;

  const form = uiContext.rootEl.querySelector<HTMLFormElement>(
    "#admin-create-user-form",
  );
  const syncDraft = (): void => {
    if (!form) return;
    const data = new FormData(form);
    const password = String(data.get("password") ?? "");
    // The server always issues temporary passwords when the field is empty.
    const mustChange = form.querySelector<HTMLInputElement>("[name=mustChange]")!;
    mustChange.disabled = !password;
    if (!password) mustChange.checked = true;
    uiContext._adminCreate.draft = {
      email: String(data.get("email") ?? ""),
      username: String(data.get("username") ?? ""),
      displayName: String(data.get("displayName") ?? ""),
      password,
      workspace: String(data.get("workspace") ?? ""),
      mustChange: mustChange.checked,
    };
  };
  form ? bindEvent(form, "input", syncDraft, "bind-534416") : undefined;
  form ? bindEvent(form, "change", syncDraft, "bind-534462") : undefined;
  form
    ? bindEvent(
        form,
        "submit",
        async (event) => {
          event.preventDefault();
          if (uiContext._adminCreate.busy) return;
          syncDraft();
          const data = new FormData(form);
          const password = String(data.get("password") ?? "");
          const workspace = String(data.get("workspace") ?? "");
          const body: Record<string, unknown> = {
            email: String(data.get("email") ?? "").trim(),
            username: String(data.get("username") ?? "")
              .trim()
              .toLowerCase(),
            displayName:
              String(data.get("displayName") ?? "").trim() || undefined,
          };
          if (workspace) body.joinWorkspaceId = workspace;
          // Флаг имеет смысл только с явным паролем: сгенерированный всегда временный.
          if (password) {
            body.password = password;
            body.mustChangePassword = data.get("mustChange") === "on";
          }
          uiContext._adminCreate.busy = true;
          uiContext._adminCreate.error = null;
          const current = currentAdmin(uiContext.state.admin);
          const create = uiContext._adminCreate;
          render();
          try {
            const created = await uiContext.httpClient.post<{
              username: string;
              mustChangePassword: boolean;
              temporaryPassword?: string;
            }>("/api/v1/server/users", body);
            if (!current() || uiContext._adminCreate !== create) return;
            uiContext._adminCreate = newAdminCreate({
              result: {
                username: created.username,
                mustChangePassword: created.mustChangePassword,
                temporaryPassword: created.temporaryPassword,
              },
            });
            render();
            uiContext.rootEl.querySelector<HTMLElement>("#admin-temp-password-copy, #admin-create-done")?.focus();
            void loadAdminUsers();
          } catch (err) {
            if (!current() || uiContext._adminCreate !== create) return;
            uiContext._adminCreate.busy = false;
            if ((err as ApiError | null)?.status === 0) {
              // Ответ не дошёл, но сервер мог создать пользователя (и его временный
              // пароль уже потерян): повторное «Создать» даст конфликт.
              uiContext._adminCreate.error = t("admin.createUserResponseLost", { error: describeError(err) });
              void loadAdminUsers();
            } else {
              uiContext._adminCreate.error = describeError(err);
            }
            render();
          }
        },
        "bind-534509",
      )
    : undefined;
}

export function renderAdminUsers(): string {
  const a = uiContext.state.admin;
  const meId = uiContext.state.me?.id;
  const rows = a.users
    .map((u) => {
      const isMe = u.id === meId;
      const presence = resolveUserPresence(u.id, u.presenceMode ? u : uiContext.state.members.find(m => m.userId === u.id));
      const status = u.bannedAt
        ? `<span class="badge banned">${t("admin.banned")}</span>`
        : `<span class="badge${presence.online ? " active" : ""}" data-admin-presence="${escapeHtml(u.id)}">${t("presence.mode." + presence.mode)}</span>`;
      const role = u.isRoot ? `<span class="badge root">${icon("shield", {size: 13})}${t("admin.instanceAdmin")}</span>` : "";
      const actionLabel = t(u.bannedAt ? "admin.unban" : "admin.ban");
      const handle = `@${escapeHtml(u.username)}`;
      const actions = u.isRoot || isMe ? "" : `<div class="admin-user-actions">
          <button type="button" class="ghost admin-user-action" data-action="${u.bannedAt ? "unban" : "ban"}"
            data-user="${escapeHtml(u.id)}" aria-label="${actionLabel} ${handle}">
            ${icon(u.bannedAt ? "check" : "ban", {size: 15})}${actionLabel}
          </button>
          <button type="button" class="ghost danger admin-user-action" data-action="delete" data-user="${escapeHtml(u.id)}"
            aria-label="${t("common.delete")} ${handle}" data-tooltip="${t("common.delete")}">${icon("trash", {size: 16})}</button>
        </div>`;
      const display = u.displayName
        ? `<strong>${escapeHtml(u.displayName)}</strong> <span>${handle}</span>` : `<strong>${handle}</strong>`;
      return `
      <tr>
        <td><div class="admin-user-cell">
          <div class="admin-user-avatar" aria-hidden="true">${escapeHtml(Array.from(u.displayName || u.username)[0]?.toLocaleUpperCase(intlLocale()) || "")}</div>
          <div><div class="admin-user-name">${display}</div><div class="admin-user-email">${escapeHtml(u.email).replace(/[@._+-]/g, "<wbr>$&")}</div></div>
        </div></td>
        <td><div class="admin-user-state">${role} ${status}</div></td>
        <td class="admin-user-meta">
          <div>${t("admin.created", { date: escapeHtml(formatDate(u.createdAt)) })}</div>
          ${u.lastSeenAt ? `<div>${t("admin.lastSeen", { date: escapeHtml(formatTime(u.lastSeenAt)) })}</div>` : ""}
          ${u.bannedReason ? `<div class="admin-ban-reason">«${escapeHtml(u.bannedReason)}»</div>` : ""}
        </td>
        <td>${actions}</td>
      </tr>
    `;
    })
    .join("");
  return `
    <div class="admin-users-toolbar">
      <div class="admin-page-title">
        <h3>${t("admin.users")}</h3>
        <span class="admin-user-total" role="status" aria-busy="${a.usersLoading}" aria-label="${t("admin.total", {count: a.usersTotal})}">${a.usersTotal}</span>
      </div>
      <label class="admin-search">${icon("search", {size: 16})}<input id="admin-users-search" type="search" aria-label="${t("admin.searchByEmailOrUsername")}" placeholder="${t("admin.searchByEmailOrUsername")}" value="${escapeHtml(a.usersQuery)}" /></label>
      ${!uiContext._adminCreate.open && !uiContext._adminCreate.result ? `<button type="button" class="primary" id="admin-create-toggle">${icon("user-plus", {size: 16})}${t("admin.createUser")}</button>` : ""}
    </div>
    ${renderAdminCreateUser()}
    ${a.error ? "" : a.usersLoading && !a.users.length
        ? `<div class="search-empty">${t("music.loading")}</div>`
        : a.users.length === 0
          ? `<div class="search-empty">${t("admin.noUsersFound")}</div>`
          : `<table class="admin-users-table" aria-label="${t("admin.users")}" aria-busy="${a.usersLoading}">
          <thead><tr><th scope="col">${t("members.table.user")}</th><th scope="col">${t("admin.status")}</th><th scope="col">${t("admin.details")}</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`}
  `;
}

export function renderAdminMetrics(): string {
  const a = uiContext.state.admin;
  if (!a.metrics) return a.error ? "" : loading();
  return `
    <div class="admin-page-title">
      <h3>${t("admin.metrics")}</h3>
      ${a.metricsFetchedAt ? `<time class="admin-meta" datetime="${a.metricsFetchedAt}">${t("admin.updated", {date: escapeHtml(formatTime(a.metricsFetchedAt))})}</time>` : ""}
      ${a.error ? "" : `<button type="button" id="admin-metrics-refresh" class="ghost"
        aria-disabled="${a.metricsLoading}" aria-busy="${a.metricsLoading}">
        ${icon("retry", {size: 16})}${a.metricsLoading ? t("music.loading") : t("admin.refresh")}</button>`}
    </div>
    ${renderServerMetrics(a.metrics)}
    <section class="admin-card admin-tools" aria-labelledby="admin-tools-title">
      <div class="admin-tools-main">
        <div class="admin-card-title">
          <span class="admin-glyph" aria-hidden="true">${icon("sliders")}</span>
          <h4 id="admin-tools-title">${t("admin.maintenance")}</h4>
        </div>
        <div class="admin-actions">
          <button type="button" id="admin-ice-check" class="ghost"${a.iceCheckRunning ? " disabled" : ""}>
            ${icon("globe", {size: 16})}${a.iceCheckRunning ? t("admin.checking") : t("admin.checkStunTurn")}
          </button>
          <button type="button" id="admin-retention-run" class="ghost danger"${a.retentionRunning ? " disabled" : ""}>
            ${icon("trash", {size: 16})}${a.retentionRunning ? t("admin.cleaningUp") : t("admin.runCleanup")}
          </button>
        </div>
      </div>
      ${a.retentionLast && !a.retentionRunning ? `<div class="admin-meta admin-retention-result" role="status">
        ${icon("check", {size: 16})}
        ${t("admin.deletedMessagesAndFiles", { messages: a.retentionLast.messagesDeleted, files: a.retentionLast.mediaDeleted, size: formatBytesLarge(a.retentionLast.bytesFreed) })}
      </div>` : ""}
      ${renderIceCheckResult(a.iceCheckResult)}
    </section>
  `;
}

export function renderIceCheckResult(r: IceCheckResult | null): string {
  if (!r) return "";
  const row = (ok: boolean, label: string, detail?: string) => `
    <div class="ice-check-row ${ok ? "ok" : "fail"}">
      ${icon(ok ? "check" : "x", {size: 16})}
      <span>${escapeHtml(label)}</span>
      ${detail ? `<span class="ice-check-detail">${escapeHtml(detail)}</span>` : ""}
    </div>
  `;
  if (r.error && r.serverUrls.length === 0) {
    return `<div class="ice-check-panel" role="status">${row(false, r.error)}</div>`;
  }
  const turnRow = !r.turnConfigured
    ? row(
        false,
        t("admin.turnIsNotConfigured"),
        t("admin.missingTurnUrlHint"),
      )
    : r.relayOk
      ? row(
          true,
          t("admin.turnRelayIsWorking"),
          r.relayAddress ? `relay ${r.relayAddress}` : undefined,
        )
      : row(
          false,
          t("admin.turnIsNotResponding"),
          t("admin.relayFailureHint"),
        );
  return `
    <div class="ice-check-panel" role="status">
      ${row(r.stunOk, r.stunOk ? t("admin.stunIsWorkingExternalAddressReceived") : t("admin.stunIsNotResponding"))}
      ${turnRow}
      ${r.error ? row(false, r.error) : ""}
      <div class="ice-check-meta">
        ${t("admin.iceServersResult", { urls: escapeHtml(r.serverUrls.join(", ") || "—"), seconds: (r.elapsedMs / 1000).toFixed(1) })}
      </div>
    </div>
  `;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(intlLocale());
}


export async function loadAdminTab(tab: AdminTab): Promise<void> {
  const a = uiContext.state.admin;
  a.error = null;
  if (tab === "settings" && !a.settings) await loadAdminSettings();
  else if (tab === "users") await loadAdminUsers();
  else if (tab === "metrics") await loadAdminMetrics();
  else if (tab === "bots" && !a.bots && a.settings?.canManageBots) await loadAdminBots();
}

export async function loadAdminSettings(): Promise<void> {
  const a = uiContext.state.admin;
  const current = currentAdmin(a);
  try {
    const settings = await uiContext.httpClient.get<ServerSettings>("/api/v1/server/settings");
    if (!current() || a.settingsDraft) return;
    a.settings = settings;
  } catch (err) {
    if (!current() || a.tab !== "settings") return;
    a.error = describeError(err);
  }
  render();
}

let usersRequest = 0;
export async function loadAdminUsers(): Promise<void> {
  const a = uiContext.state.admin;
  const current = currentAdmin(a);
  const request = ++usersRequest;
  const q = a.usersQuery.trim();
  a.usersLoading = true;
  a.error = null;
  render();
  try {
    const url = q ? `/api/v1/server/users?q=${encodeURIComponent(q)}&limit=100` : "/api/v1/server/users?limit=100";
    const resp = await uiContext.httpClient.get<{items: AdminUser[]; total: number}>(url);
    if (!current() || usersRequest !== request || a.usersQuery.trim() !== q) return;
    a.users = resp.items ?? [];
    a.usersTotal = resp.total ?? a.users.length;
  } catch (err) {
    if (current() && usersRequest === request && a.tab === "users" && a.usersQuery.trim() === q) a.error = describeError(err);
  } finally {
    if (current() && usersRequest === request) {
      a.usersLoading = false;
      if (a.tab === "users") render();
    }
  }
}

export async function loadAdminMetrics(): Promise<void> {
  const a = uiContext.state.admin;
  if (a.metricsLoading) return;
  const current = currentAdmin(a);
  a.metricsLoading = true;
  a.error = null;
  render();
  try {
    const result = await uiContext.httpClient.get<ServerMetrics>("/api/v1/server/metrics");
    if (current()) {
      a.metrics = result;
      a.metricsFetchedAt = new Date().toISOString();
    }
  } catch (err) {
    if (current() && a.tab === "metrics") a.error = describeError(err);
  } finally {
    if (current()) {
      a.metricsLoading = false;
      if (a.tab === "metrics") render();
    }
  }
}

function showAdminTab(next: AdminTab): void {
  const a = uiContext.state.admin;
  if (a.settingsSaving || uiContext._adminCreate.busy || a.tab === next) return;
  if (next === "bots" && !a.settings?.canManageBots) return;
  leaveAdminCreate(() => {
    a.tab = next;
    a.error = null;
    render();
    uiContext.rootEl.querySelector<HTMLElement>(".admin-tab.active")?.focus({preventScroll:true});
    void loadAdminTab(next);
  });
}

function polishAdminNavigation(): void {
  if (uiContext.state.modal !== "admin") return;
  const tabs = uiContext.rootEl.querySelector<HTMLElement>(".admin-tabs");
  if (!tabs) return;
  const compact = window.matchMedia("(max-width: 490px)").matches;
  for (const tab of tabs.querySelectorAll<HTMLButtonElement>(".admin-tab")) {
    if (compact) tab.dataset.tooltip = tab.getAttribute("aria-label") ?? "";
    else delete tab.dataset.tooltip;
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
export function attachAdminHandlers(): void {
  if (uiContext.state.modal !== "admin") return;
  const a = uiContext.state.admin;
  const current = currentAdmin(a);
  const dialog = uiContext.rootEl.querySelector<HTMLElement>(".admin-modal");
  if (!dialog) return;
  attachAdminEditor();
  delegate<HTMLButtonElement, "click">(dialog, ".admin-tab", "click", (_, btn) => {
    const next = btn.dataset.adminTab as AdminTab;
    if (next) showAdminTab(next);
  }, "admin-tabs");
  const tablist = dialog.querySelector<HTMLElement>(".admin-tabs");
  polishAdminNavigation();
  bindEvent(window, "resize", polishAdminNavigation, "admin-nav-resize");
  bindEvent(tablist, "keydown", event => {
    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>(".admin-tab"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    let next = index;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      case "ArrowUp": case "ArrowLeft": next = (index + buttons.length - 1) % buttons.length; break;
      case "ArrowDown": case "ArrowRight": next = (index + 1) % buttons.length; break;
      default: return;
    }
    event.preventDefault();
    buttons[next]?.click();
  }, "admin-tabs-keys");
  bindEvent(dialog.querySelector("[data-admin-retry]"), "click", () => void loadAdminTab(a.tab), "admin-retry");
  attachAdminCreateUserHandlers();

  const searchInput = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#admin-users-search",
  );
  if (searchInput) {
    bindEvent(
      searchInput,
      "input",
      () => {
        clearTimeout(searchTimer);
        a.usersQuery = searchInput.value;
        searchTimer = setTimeout(() => {
          if (current() && a.tab === "users") void loadAdminUsers();
        }, 250);
      },
      "bind-546608",
    );
  }

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".admin-user-action",
    "click",
    (_event, btn) => {
      const userId = btn.dataset.user;
      const action = btn.dataset.action;
      if (!userId || !action) return;
      void runAdminUserAction(userId, action);
    },
    "delegate-548257",
  );

  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-metrics-refresh")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#admin-metrics-refresh",
        ),
        "click",
        () => {
          void loadAdminMetrics();
        },
        "bind-547155",
      )
    : undefined;

  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-retention-run")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#admin-retention-run",
        ),
        "click",
        async () => {
          const ok = await confirmDialog({
            title: t("admin.retentionCleanup"),
            body: t("admin.cleanupConfirm"),
            confirmLabel: t("admin.run"),
            danger: true,
          });
          if (!ok || !current() || a.tab !== "metrics") return;
          void runRetentionSweep();
        },
        "bind-547294",
      )
    : undefined;

  uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-ice-check")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#admin-ice-check"),
        "click",
        () => {
          void runAdminIceCheck();
        },
        "bind-547686",
      )
    : undefined;
}

export async function runAdminIceCheck(): Promise<void> {
  const a = uiContext.state.admin;
  if (a.iceCheckRunning) return;
  const current = currentAdmin(a);
  a.iceCheckRunning = true;
  a.iceCheckResult = null;
  render();
  try {
    a.iceCheckResult = await runIceCheck(uiContext.httpClient);
  } catch (error) {
    if (current() && a.tab === "metrics") a.error = describeError(error);
  } finally {
    a.iceCheckRunning = false;
    if (current() && a.tab === "metrics") render();
  }
}

export async function runRetentionSweep(): Promise<void> {
  const a = uiContext.state.admin;
  if (a.retentionRunning) return;
  const current = currentAdmin(a);
  a.retentionRunning = true;
  a.error = null;
  render();
  try {
    a.retentionLast =
      await uiContext.httpClient.post<RetentionStats>(
        "/api/v1/server/retention/run",
        {},
      );
    if (current() && a.tab === "metrics") await loadAdminMetrics();
  } catch (err) {
    if (current() && a.tab === "metrics") a.error = describeError(err);
  } finally {
    a.retentionRunning = false;
    if (current() && a.tab === "metrics") render();
  }
}

export async function runAdminUserAction(
  userId: string,
  action: string,
): Promise<void> {
  const a = uiContext.state.admin;
  const current = currentAdmin(a);
  const user = a.users.find(entry => entry.id === userId);
  if (!user || user.isRoot || user.id === uiContext.state.me?.id || a.tab !== "users") return;
  const handle = "@" + user.username;
  const target = "/api/v1/server/users/" + encodeURIComponent(userId);
  try {
    if (action === "ban") {
      const reasonRaw = await promptDialog({
        title: t("admin.banUser") + " · " + handle,
        confirmLabel: t("admin.ban"),
        label: t("admin.reasonOptional"),
        placeholder: t("admin.shownInTheAuditLog"),
        multiline: true,
      });
      if (reasonRaw === null || !current() || a.tab !== "users") return;
      const reason = reasonRaw.trim();
      await uiContext.httpClient.post(
        target + "/ban",
        reason ? { reason } : {},
      );
    } else if (action === "unban") {
      await uiContext.httpClient.post(
        target + "/unban",
        {},
      );
    } else if (action === "delete") {
      const ok = await confirmDialog({
        title: t("admin.deleteUser") + " · " + handle,
        body: t("admin.deleteUserConfirm"),
        confirmText: user.username,
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (!ok || !current() || a.tab !== "users") return;
      await uiContext.httpClient.del(target);
    } else {
      return;
    }
    if (current() && a.tab === "users") await loadAdminUsers();
  } catch (err) {
    if (!current() || a.tab !== "users") return;
    a.error = describeError(err);
    render();
  }
}
