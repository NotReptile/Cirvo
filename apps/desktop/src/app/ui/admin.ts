import type { IceCheckResult } from "../../call/iceCheck";
import { runIceCheck } from "../../call/iceCheck";
import type { ApiError } from "../../network/httpClient";
import { confirmDialog, promptDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { icon, type IconName } from "../icons";
import { intlLocale, t } from "../i18n";
import { resolveUserPresence } from "../presence";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type {
  AdminBotsSettings,
  AdminCreateState,
  AdminTab,
  AdminUser,
  RetentionStats,
  ServerMetrics,
  ServerSettings,
} from "../types";
import { bytesToMb, mbToBytes } from "../units";
import { formatTime } from "../util/format";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { refreshAssistant } from "./assistantProfile";
import { attachModelControls, renderModelControls } from "./assistantSettings";

// ============================================================
// D.2 — Admin panel
// ============================================================

export function renderAdminModal(): string {
  const a = uiContext.state.admin;
  const tabs: { key: AdminTab; label: string; glyph: IconName }[] = [
    { key: "settings", label: t("modal.wssettings"), glyph:"settings" },
    { key: "users", label: t("admin.users"), glyph:"users" },
    { key: "metrics", label: t("admin.metrics"), glyph:"metrics" },
  ];
  if (a.settings?.canManageBots) tabs.push({ key: "bots", label: t("admin.bots"), glyph:"assistant" });
  const tabsHtml = tabs
    .map(
      (t) =>
        `<button class="admin-tab ${a.tab === t.key ? "active" : ""}" aria-pressed="${a.tab === t.key}" data-admin-tab="${t.key}">${icon(t.glyph,{size:17})}${t.label}</button>`,
    )
    .join("");
  let body = "";
  if (a.tab === "settings") body = renderAdminSettings();
  else if (a.tab === "users") body = renderAdminUsers();
  else if (a.tab === "metrics") body = renderAdminMetrics();
  else if (a.tab === "bots") body = renderAdminBots();

  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide admin-modal" role="dialog" aria-labelledby="admin-title">
        <div class="modal-header">
          <h3 id="admin-title">${icon("shield")} ${t("modal.admin")}</h3>
          <div class="modal-header-actions">
            <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">${icon("x")}</button>
          </div>
        </div>
        <div class="admin-tabs">${tabsHtml}</div>
        ${a.error ? `<div class="admin-error">${escapeHtml(a.error)}</div>` : ""}
        <div class="modal-body admin-body">${body}</div>
      </div>
    </div>
  `;
}

function renderAdminBots(): string {
  const { bots, botFolders, botsBusy, botsError, onlineCatalogUrl } = uiContext.state.admin;
  if (!bots) {
    return botsError
      ? `<div class="admin-error">${escapeHtml(botsError)}</div>`
      : `<div class="search-empty">${t("music.loading")}</div>`;
  }
  const folders = botFolders.includes(bots.musicLibraryFolder)
    ? botFolders
    : [bots.musicLibraryFolder, ...botFolders];
  const musicSource = !bots.musicCatalogUrl ? "library" : bots.musicCatalogUrl === onlineCatalogUrl ? "commons" : "custom";
  return `
    <form id="admin-bots-form" class="admin-form">
      <fieldset class="admin-bot-section">
        <legend>${t("admin.chatAssistant")}</legend>
        <label class="admin-field admin-field-bool">
          <input type="checkbox" name="assistantEnabled"${bots.assistantEnabled ? " checked" : ""} />
          <span>${t("admin.replyToAssistantInTextChannels")}</span>
        </label>
        ${renderModelControls(bots, uiContext.state.admin.botModelCatalog)}
      </fieldset>
      <fieldset class="admin-bot-section">
        <legend>${t("admin.musicBot")}</legend>
        <label class="admin-field admin-field-bool">
          <input type="checkbox" name="musicEnabled"${bots.musicEnabled ? " checked" : ""} />
          <span>${t("admin.enableInVoiceChannels")}</span>
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("admin.musicLibraryFolder")}</span>
          <select name="musicLibraryFolder">
            ${folders.map((folder) => `<option value="${escapeHtml(folder)}"${folder === bots.musicLibraryFolder ? " selected" : ""}>${escapeHtml(folder || (botFolders.length ? t("admin.libraryRoot") : t("admin.libraryNotConnected")))}</option>`).join("")}
          </select>
          <span class="admin-field-hint">${t("admin.libraryFolderHint")}</span>
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("admin.searchSources")}</span>
          <select name="musicSource">
            <option value="library"${musicSource === "library" ? " selected" : ""}>${t("admin.libraryOnly")}</option>
            ${onlineCatalogUrl ? `<option value="commons"${musicSource === "commons" ? " selected" : ""}>${t("admin.libraryAndWikimediaCommons")}</option>` : ""}
            <option value="custom"${musicSource === "custom" ? " selected" : ""}>${t("admin.libraryAndCustomCatalog")}</option>
          </select>
        </label>
        <label class="admin-field" data-custom-catalog ${musicSource === "custom" ? "" : "hidden"}>
          <span class="admin-field-label">${t("admin.oggOpusCatalogUrl")}</span>
          <input name="musicCatalogUrl" type="url" maxlength="1024" placeholder="https://music.example.com/catalog.json" value="${musicSource === "custom" ? escapeHtml(bots.musicCatalogUrl) : ""}" />
        </label>
      </fieldset>
      <div class="admin-error" data-bots-error role="alert"${botsError ? "" : " hidden"}>${escapeHtml(botsError || "")}</div>
      <div class="admin-actions"><button type="submit" class="primary"${botsBusy ? " disabled" : ""}>${botsBusy ? t("admin.saving") : t("common.save")}</button></div>
    </form>
  `;
}

async function loadAdminBots(): Promise<void> {
  const state = uiContext.state.admin;
  const account = uiContext.state.me?.id;
  const server = uiContext.httpClient.baseUrl;
  state.bots = null;
  state.botModelCatalog = [];
  state.onlineCatalogUrl = "";
  state.botsError = null;
  try {
    const [bots, folders] = await Promise.all([
      uiContext.httpClient.get<AdminBotsSettings>("/api/v1/server/bots"),
      uiContext.httpClient.get<{ items: string[]; onlineCatalogUrl?: string }>("/api/v1/server/bots/library-folders"),
    ]);
    if (server !== uiContext.httpClient.baseUrl || account !== uiContext.state.me?.id) return;
    state.bots = bots;
    state.botFolders = folders.items;
    state.onlineCatalogUrl = folders.onlineCatalogUrl || "";
  } catch (err) {
    if (server !== uiContext.httpClient.baseUrl || account !== uiContext.state.me?.id) return;
    state.botsError = describeError(err);
  }
  render();
}

function attachAdminBotHandlers(): void {
  const form = uiContext.rootEl.querySelector<HTMLFormElement>("#admin-bots-form");
  if (!form) return;
  attachModelControls(form);
  const source = form.elements.namedItem("musicSource") as HTMLSelectElement;
  const custom = form.querySelector<HTMLElement>("[data-custom-catalog]");
  bindEvent(source, "change", () => { if (custom) custom.hidden = source.value !== "custom"; }, "music-source");
  bindEvent(form, "submit", async (event) => {
    event.preventDefault();
    const state = uiContext.state.admin;
    if (state.botsBusy) return;
    const data = new FormData(form);
    const managed = data.get("assistantProvider") === "ollama";
    const saved = state.bots;
    const settings: AdminBotsSettings = {
      assistantEnabled: data.get("assistantEnabled") === "on",
      assistantProvider: managed ? "ollama" : "chat_completions",
      assistantModels: saved?.assistantModels ?? [],
      assistantEndpoint: managed ? saved?.assistantEndpoint || "" : String(data.get("assistantEndpoint") ?? ""),
      assistantModel: managed
        ? String(data.get("managedModel") || (saved?.assistantProvider === "ollama" ? saved.assistantModel : ""))
        : String(data.get("assistantModel") || ""),
      musicEnabled: data.get("musicEnabled") === "on",
      musicCatalogUrl: source.value === "commons" ? state.onlineCatalogUrl : source.value === "custom" ? String(data.get("musicCatalogUrl") ?? "").trim() : "",
      musicLibraryFolder: String(data.get("musicLibraryFolder") ?? ""),
    };
    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const alert = form.querySelector<HTMLElement>("[data-bots-error]")!;
    const account = uiContext.state.me?.id;
    const server = uiContext.httpClient.baseUrl;
    const isCurrent = () => server === uiContext.httpClient.baseUrl && account === uiContext.state.me?.id;
    state.botsBusy = true;
    state.botsError = null;
    submit.disabled = true;
    submit.textContent = t("admin.saving");
    alert.hidden = true;
    let updated = false;
    try {
      const result = await uiContext.httpClient.put<AdminBotsSettings>("/api/v1/server/bots", settings);
      if (!isCurrent()) return;
      state.bots = result;
      updated = true;
    } catch (err) {
      if (!isCurrent()) return;
      state.botsError = describeError(err);
      alert.textContent = state.botsError;
      alert.hidden = false;
    } finally {
      if (isCurrent()) state.botsBusy = false;
      submit.disabled = false;
      submit.textContent = t("common.save");
    }
    if (updated) {
      void refreshAssistant();
      await loadAdminBots();
      if (isCurrent()) setTransientStatus(t("admin.botSettingsSaved"));
    }
  }, "admin-bots-submit");
}

export function renderAdminSettings(): string {
  const a = uiContext.state.admin;
  if (!a.settings) return `<div class="search-empty">${t("music.loading")}</div>`;
  const s = { ...a.settings, ...a.settingsDraft };
  const updatedAt = a.settings.updatedAt
    ? formatTime(a.settings.updatedAt)
    : "—";
  const numberField = (
    key: keyof ServerSettings,
    label: string,
    hint?: string,
  ) => `
    <label class="admin-field">
      <span class="admin-field-label">${escapeHtml(label)}</span>
      <input type="number" min="0" name="${String(key)}" value="${String(s[key] ?? 0)}" />
      ${hint ? `<span class="admin-field-hint">${escapeHtml(hint)}</span>` : ""}
    </label>
  `;
  // Размеры хранятся в байтах, а вводятся в мегабайтах (см. units.ts).
  const megabytesField = (
    key: "maxAttachmentBytes" | "storageQuotaBytes",
    name: string,
    label: string,
    hint: string,
  ) => `
    <label class="admin-field">
      <span class="admin-field-label">${escapeHtml(label)}</span>
      <input type="number" min="0" step="any" name="${name}" value="${bytesToMb(Number(s[key] ?? 0))}" />
      <span class="admin-field-hint">${escapeHtml(hint)}</span>
    </label>
  `;
  const saving = a.settingsSaving ? t("admin.saving") : t("common.save");
  return `
    <form id="admin-settings-form" class="admin-form">
      <div class="admin-grid">
        ${numberField("maxUsers", t("admin.userLimit"), t("admin.unlimitedHint"))}
        ${numberField("maxWorkspaces", t("admin.workspaceLimit"), t("admin.unlimitedHint"))}
        ${numberField("maxChannelsPerWorkspace", t("admin.channelsPerWorkspace"), t("admin.unlimitedHint"))}
        ${numberField("maxMessageBytes", t("admin.messageSizeBytes"), t("admin.unlimitedHint"))}
        ${megabytesField("maxAttachmentBytes", "maxAttachmentMb", t("admin.attachmentSizeMb"), t("admin.unlimitedHint"))}
        ${megabytesField("storageQuotaBytes", "storageQuotaMb", t("admin.storageQuotaMb"), t("admin.unlimitedHint"))}
        ${numberField("messageRetentionDays", t("admin.messageRetentionDays"), t("admin.keepForeverHint"))}
        <label class="admin-field admin-field-bool">
          <input type="checkbox" name="registrationOpen" ${s.registrationOpen ? "checked" : ""} />
          <span>${t("admin.openRegistration")}</span>
        </label>
      </div>
      <div class="admin-actions">
        <span class="admin-meta">${t("admin.updated", { date: escapeHtml(updatedAt) })}</span>
        <button type="submit" class="primary" ${a.settingsSaving ? "disabled" : ""}>${saving}</button>
      </div>
      ${a.settingsError ? `<div class="admin-error">${escapeHtml(a.settingsError)}</div>` : ""}
    </form>
  `;
}

export function newAdminCreate(
  patch: Partial<AdminCreateState> = {},
): AdminCreateState {
  return {
    open: false,
    busy: false,
    error: null,
    result: null,
    draft: {
      email: "",
      username: "",
      displayName: "",
      password: "",
      workspace: null,
      mustChange: true,
    },
    ...patch,
  };
}

export function renderAdminCreateUser(): string {
  const c = uiContext._adminCreate;
  if (c.result) {
    const r = c.result;
    return `
      <div class="admin-create-result">
        <div><strong>${t("admin.createdUser", { username: escapeHtml(r.username) })}</strong></div>
        ${r.temporaryPassword
            ? `
          <div class="admin-field-hint">${t("admin.temporaryPasswordNotice")}</div>
          <div class="admin-temp-password">
            <code id="admin-temp-password">${escapeHtml(r.temporaryPassword)}</code>
            <button type="button" class="ghost" id="admin-temp-password-copy">${t("admin.copy")}</button>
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
    <form id="admin-create-user-form" class="admin-form admin-create-user" autocomplete="off">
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
          <input name="password" type="text" autocomplete="off" value="${escapeHtml(d.password)}" />
          <span class="admin-field-hint">${t("admin.generatePasswordHint")}</span>
        </label>
        <label class="admin-field">
          <span class="admin-field-label">${t("admin.workspace")}</span>
          <select name="workspace">
            <option value="">${t("admin.noWorkspace")}</option>
            ${workspaceOptions}
          </select>
        </label>
        <label class="admin-field admin-field-bool">
          <input type="checkbox" name="mustChange"${d.mustChange ? " checked" : ""} />
          <span>${t("admin.requirePasswordChange")}</span>
        </label>
      </div>
      ${c.error ? `<div class="admin-error">${escapeHtml(c.error)}</div>` : ""}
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
          uiContext._adminCreate = newAdminCreate();
          render();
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
    uiContext._adminCreate.draft = {
      email: String(data.get("email") ?? ""),
      username: String(data.get("username") ?? ""),
      displayName: String(data.get("displayName") ?? ""),
      password: String(data.get("password") ?? ""),
      workspace: String(data.get("workspace") ?? ""),
      mustChange: data.get("mustChange") === "on",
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
          render();
          try {
            const created = await uiContext.httpClient.post<{
              username: string;
              mustChangePassword: boolean;
              temporaryPassword?: string;
            }>("/api/v1/server/users", body);
            uiContext._adminCreate = newAdminCreate({
              result: {
                username: created.username,
                mustChangePassword: created.mustChangePassword,
                temporaryPassword: created.temporaryPassword,
              },
            });
            render();
            void loadAdminUsers();
          } catch (err) {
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
      const role = u.isRoot ? `<span class="badge root">${t("admin.instanceAdmin")}</span>` : "";
      const banBtn =
        u.isRoot || isMe
          ? ""
          : u.bannedAt
            ? `<button class="ghost admin-user-action" data-action="unban" data-user="${u.id}">${t("admin.unban")}</button>`
            : `<button class="ghost admin-user-action" data-action="ban" data-user="${u.id}">${t("admin.ban")}</button>`;
      const delBtn =
        u.isRoot || isMe
          ? ""
          : `<button class="ghost danger admin-user-action" data-action="delete" data-user="${u.id}">${t("common.delete")}</button>`;
      const display = u.displayName
        ? `${escapeHtml(u.displayName)} (@${escapeHtml(u.username)})`
        : `@${escapeHtml(u.username)}`;
      return `
      <tr>
        <td><div class="admin-user-cell"><div>${display}</div><div class="admin-user-email">${escapeHtml(u.email)}</div></div></td>
        <td>${role} ${status}</td>
        <td class="admin-user-meta">
          <div>${t("admin.created", { date: escapeHtml(formatDate(u.createdAt)) })}</div>
          ${u.lastSeenAt ? `<div>${t("admin.lastSeen", { date: escapeHtml(formatTime(u.lastSeenAt)) })}</div>` : ""}
          ${u.bannedReason ? `<div class="admin-ban-reason">«${escapeHtml(u.bannedReason)}»</div>` : ""}
        </td>
        <td><div class="admin-user-actions">${banBtn}${delBtn}</div></td>
      </tr>
    `;
    })
    .join("");
  return `
    <div class="admin-users-toolbar">
      <input id="admin-users-search" type="search" placeholder="${t("admin.searchByEmailOrUsername")}" value="${escapeHtml(a.usersQuery)}" />
      <span class="admin-meta">${t("admin.total", { count: a.usersTotal })}</span>
      ${!uiContext._adminCreate.open && !uiContext._adminCreate.result ? `<button type="button" class="primary" id="admin-create-toggle">${t("admin.createUser")}</button>` : ""}
    </div>
    ${renderAdminCreateUser()}
    ${a.usersLoading
        ? `<div class="search-empty">${t("music.loading")}</div>`
        : a.users.length === 0
          ? `<div class="search-empty">${t("admin.noUsersFound")}</div>`
          : `<table class="admin-users-table">
          <thead><tr><th>${t("members.table.user")}</th><th>${t("admin.status")}</th><th>${t("admin.details")}</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`}
  `;
}

export function renderAdminMetrics(): string {
  const a = uiContext.state.admin;
  if (a.metricsLoading || !a.metrics)
    return `<div class="search-empty">${t("music.loading")}</div>`;
  const m = a.metrics;
  const card = (label: string, value: string, sub?: string) => `
    <div class="admin-metric-card">
      <div class="admin-metric-label">${escapeHtml(label)}</div>
      <div class="admin-metric-value">${escapeHtml(value)}</div>
      ${sub ? `<div class="admin-metric-sub">${escapeHtml(sub)}</div>` : ""}
    </div>
  `;
  const storageSub =
    m.storageQuotaBytes > 0
      ? t("admin.quota", { limit: formatBytesLarge(m.storageQuotaBytes), percent: Math.round((m.storageQuotaUsedRatio ?? 0) * 100) })
      : t("admin.noQuota");
  return `
    <div class="admin-metric-grid">
      ${card(t("admin.users"), String(m.userCount), t("admin.bannedCount", { count: m.bannedUserCount }))}
      ${card(t("admin.workspaces"), String(m.workspaceCount))}
      ${card(t("hk.cat.channels"), String(m.channelCount))}
      ${card(t("hk.cat.messages"), String(m.messageCount))}
      ${card(t("admin.activeSessions24h"), String(m.activeSessions24h))}
      ${card(t("admin.files"), String(m.mediaObjectCount), t("admin.size", { size: formatBytesLarge(m.storageBytes) }))}
      ${card(t("admin.storage"), formatBytesLarge(m.storageBytes), storageSub)}
      ${card(t("admin.databaseSize"), formatBytesLarge(m.databaseSizeBytes))}
      ${card(t("admin.musicLibrary"), m.musicLibraryBytes == null ? "—" : formatBytesLarge(m.musicLibraryBytes))}
    </div>
    <div class="admin-actions">
      <button id="admin-metrics-refresh" class="ghost">${t("admin.refresh")}</button>
      <button id="admin-retention-run" class="ghost" ${a.retentionRunning ? "disabled" : ""}>
        ${a.retentionRunning ? t("admin.cleaningUp") : t("admin.runCleanup")}
      </button>
      <button id="admin-ice-check" class="ghost" ${a.iceCheckRunning ? "disabled" : ""}>
        ${a.iceCheckRunning ? t("admin.checking") : t("admin.checkStunTurn")}
      </button>
    </div>
    ${a.retentionLast
        ? `
      <div class="admin-meta admin-retention-result">
        ${t("admin.deletedMessagesAndFiles", { messages: a.retentionLast.messagesDeleted, files: a.retentionLast.mediaDeleted, size: formatBytesLarge(a.retentionLast.bytesFreed) })}
      </div>
    `
        : ""}
    ${renderIceCheckResult(a.iceCheckResult)}
  `;
}

// Wave 0: панель результата ICE/TURN-диагностики под метриками.
export function renderIceCheckResult(r: IceCheckResult | null): string {
  if (!r) return "";
  const row = (ok: boolean, label: string, detail?: string) => `
    <div class="ice-check-row ${ok ? "ok" : "fail"}">
      <span class="ice-check-dot"></span>
      <span>${escapeHtml(label)}</span>
      ${detail ? `<span class="ice-check-detail">${escapeHtml(detail)}</span>` : ""}
    </div>
  `;
  if (r.error && r.serverUrls.length === 0) {
    return `<div class="ice-check-panel">${row(false, r.error)}</div>`;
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
    <div class="ice-check-panel">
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

export function formatBytesLarge(n: number): string {
  if (n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export async function loadAdminTab(tab: AdminTab): Promise<void> {
  uiContext.state.admin.error = null;
  if (tab === "settings") await loadAdminSettings();
  else if (tab === "users") await loadAdminUsers();
  else if (tab === "metrics") await loadAdminMetrics();
  else if (tab === "bots") await loadAdminBots();
}

export async function loadAdminSettings(): Promise<void> {
  try {
    const s = await uiContext.httpClient.get<ServerSettings>(
      "/api/v1/server/settings",
    );
    uiContext.state.admin.settings = s;
    uiContext.state.admin.settingsDraft = null;
    uiContext.state.admin.settingsError = null;
    render();
  } catch (err) {
    uiContext.state.admin.error = describeError(err);
    render();
  }
}

export async function loadAdminUsers(): Promise<void> {
  uiContext.state.admin.usersLoading = true;
  render();
  try {
    const q = uiContext.state.admin.usersQuery.trim();
    const url = q
      ? `/api/v1/server/users?q=${encodeURIComponent(q)}&limit=100`
      : `/api/v1/server/users?limit=100`;
    const resp = await uiContext.httpClient.get<{
      items: AdminUser[];
      total: number;
    }>(url);
    uiContext.state.admin.users = resp.items;
    uiContext.state.admin.usersTotal = resp.total;
  } catch (err) {
    uiContext.state.admin.error = describeError(err);
  } finally {
    uiContext.state.admin.usersLoading = false;
    render();
  }
}

export async function loadAdminMetrics(): Promise<void> {
  uiContext.state.admin.metricsLoading = true;
  render();
  try {
    uiContext.state.admin.metrics =
      await uiContext.httpClient.get<ServerMetrics>("/api/v1/server/metrics");
  } catch (err) {
    uiContext.state.admin.error = describeError(err);
  } finally {
    uiContext.state.admin.metricsLoading = false;
    render();
  }
}

export function attachAdminHandlers(): void {
  attachAdminBotHandlers();
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".admin-tab",
    "click",
    (_event, btn) => {
      const next = btn.dataset.adminTab as AdminTab;
      if (!next || uiContext.state.admin.tab === next) return;
      uiContext.state.admin.tab = next;
      uiContext.state.admin.error = null;
      render();
      void loadAdminTab(next);
    },
    "delegate-545533",
  );

  const settingsForm = uiContext.rootEl.querySelector<HTMLFormElement>(
    "#admin-settings-form",
  );
  if (settingsForm) {
    bindEvent(
      settingsForm,
      "submit",
      async (e) => {
        e.preventDefault();
        if (!uiContext.state.admin.settings) return;
        const data = new FormData(settingsForm);
        const numKeys: (keyof ServerSettings)[] = [
          "maxUsers",
          "maxWorkspaces",
          "maxChannelsPerWorkspace",
          "maxMessageBytes",
          "messageRetentionDays",
        ];
        const payload: Record<string, unknown> = {};
        for (const k of numKeys) {
          const raw = data.get(String(k));
          if (raw == null) continue;
          const v = Number(raw);
          if (Number.isFinite(v) && v >= 0) payload[k] = v;
        }
        // Размеры вводятся в МБ, на сервер уходят байты.
        for (const [field, key] of [
          ["maxAttachmentMb", "maxAttachmentBytes"],
          ["storageQuotaMb", "storageQuotaBytes"],
        ] as const) {
          const raw = String(data.get(field) ?? "");
          const bytes = mbToBytes(raw);
          // Поле показывает округлённое значение: нетронутое не отправляем, иначе
          // «Сохранить» молча меняло бы лимит (1 000 000 байт стали бы 996 147,
          // а значение меньше 5 КБ превратилось бы в 0, то есть в безлимит).
          const untouched =
            raw.trim().replace(",", ".") ===
            bytesToMb(Number(uiContext.state.admin.settings?.[key] ?? 0));
          if (bytes !== null && !untouched) payload[key] = bytes;
        }
        payload.registrationOpen = data.get("registrationOpen") === "on";
        uiContext.state.admin.settingsSaving = true;
        uiContext.state.admin.settingsError = null;
        render();
        try {
          uiContext.state.admin.settings =
            await uiContext.httpClient.put<ServerSettings>(
              "/api/v1/server/settings",
              payload,
            );
          uiContext.state.admin.settingsDraft = null;
        } catch (err) {
          uiContext.state.admin.settingsError = describeError(err);
        } finally {
          uiContext.state.admin.settingsSaving = false;
          render();
        }
      },
      "bind-544601",
    );
  }

  attachAdminCreateUserHandlers();

  const searchInput = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#admin-users-search",
  );
  if (searchInput) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    bindEvent(
      searchInput,
      "input",
      () => {
        if (timer) clearTimeout(timer);
        const value = searchInput.value;
        timer = setTimeout(() => {
          uiContext.state.admin.usersQuery = value;
          void loadAdminUsers();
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
          if (!ok) return;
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
  if (uiContext.state.admin.iceCheckRunning) return;
  uiContext.state.admin.iceCheckRunning = true;
  uiContext.state.admin.iceCheckResult = null;
  render();
  try {
    uiContext.state.admin.iceCheckResult = await runIceCheck(
      uiContext.httpClient,
    );
  } finally {
    uiContext.state.admin.iceCheckRunning = false;
    render();
  }
}

export async function runRetentionSweep(): Promise<void> {
  uiContext.state.admin.retentionRunning = true;
  uiContext.state.admin.error = null;
  render();
  try {
    uiContext.state.admin.retentionLast =
      await uiContext.httpClient.post<RetentionStats>(
        "/api/v1/server/retention/run",
        {},
      );
    await loadAdminMetrics();
  } catch (err) {
    uiContext.state.admin.error = describeError(err);
  } finally {
    uiContext.state.admin.retentionRunning = false;
    render();
  }
}

export async function runAdminUserAction(
  userId: string,
  action: string,
): Promise<void> {
  try {
    if (action === "ban") {
      const reasonRaw = await promptDialog({
        title: t("admin.banUser"),
        label: t("admin.reasonOptional"),
        placeholder: t("admin.shownInTheAuditLog"),
        multiline: true,
      });
      if (reasonRaw === null) return;
      const reason = reasonRaw.trim();
      await uiContext.httpClient.post(
        `/api/v1/server/users/${userId}/ban`,
        reason ? { reason } : {},
      );
    } else if (action === "unban") {
      await uiContext.httpClient.post(
        `/api/v1/server/users/${userId}/unban`,
        {},
      );
    } else if (action === "delete") {
      const ok = await confirmDialog({
        title: t("admin.deleteUser"),
        body: t("admin.deleteUserConfirm"),
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (!ok) return;
      await uiContext.httpClient.del(`/api/v1/server/users/${userId}`);
    } else {
      return;
    }
    await loadAdminUsers();
  } catch (err) {
    uiContext.state.admin.error = describeError(err);
    render();
  }
}
