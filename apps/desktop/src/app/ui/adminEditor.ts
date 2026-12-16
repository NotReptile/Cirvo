import { confirmDialog } from "../dialogs";
import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { requestRender } from "../runtime";
import { uiContext } from "../state";
import type { AdminBotsSettings, AdminState, ServerSettings } from "../types";
import { botFields, pendingAdminChanges, readBots, readLimits } from "./adminDraft";
import { refreshAssistant } from "./assistantProfile";
import { attachModelControls } from "./assistantSettings";
import { attachBotArtwork, chooseBotPreset, discardBotImages, uploadBotImages } from "./adminBotArtwork";
import { setBotArtwork } from "./botArtwork";
import { updateMusicIdentity } from "./musicPlayer";
import { formatBytesLarge } from "./adminDashboard";
import { failedChanges, updateChangeBar } from "./settingsChanges";

const render = () => requestRender(new Set(["modal"]));

export function currentAdmin(a: AdminState): () => boolean {
  const account = uiContext.state.me?.id;
  const server = uiContext.httpClient.baseUrl;
  return () => uiContext.state.modal === "admin" && uiContext.state.admin === a &&
    uiContext.httpClient.baseUrl === server && uiContext.state.me?.id === account;
}

export function resetAdminDraft(): void {
  const a = uiContext.state.admin;
  discardBotImages(a.botsDraft);
  a.botsDraft = a.settingsDraft = a.settingsError = null;
}

function updateBar(a: AdminState): void {
  const {dirty, settings, bots} = pendingAdminChanges(a);
  updateChangeBar("admin-save", dirty, a.settingsSaving);
  const modal = uiContext.rootEl.querySelector(".admin-modal");
  modal?.querySelector("[data-admin-tab=settings]")?.toggleAttribute("data-pending", !!settings);
  modal?.querySelector("[data-admin-tab=bots]")?.toggleAttribute("data-pending", !!bots);
  if (a.settingsError) {
    a.settingsError = null;
    modal?.querySelector("[data-admin-save-error]")?.setAttribute("hidden", "");
  }
}

export function attachAdminEditor(): void {
  const a = uiContext.state.admin;
  const shell = uiContext.rootEl.querySelector<HTMLElement>(".admin-pane");
  if (!shell) return;
  const save = shell.querySelector<HTMLButtonElement>("#admin-save");
  bindEvent(shell.querySelector("[data-reset-changes]"), "click", () => {
    if (a.settingsSaving) return;
    resetAdminDraft();
    // morphdom deliberately keeps live text edits. Reset the old form first
    // so the replacement also receives the original input values.
    if (shell instanceof HTMLFormElement) shell.reset();
    render();
    uiContext.rootEl.querySelector<HTMLElement>(".admin-tab.active")?.focus({preventScroll: true});
  }, "admin-reset");
  if (!(shell instanceof HTMLFormElement)) {
    bindEvent(shell, "click", event => {
      if (event.target instanceof Node && save?.contains(event.target)) void saveAdminChanges();
    }, "admin-save-other-tab");
    return;
  }
  const sync = (event?: Event) => {
    if (a.settingsSaving) return;
    if (a.tab === "settings" && a.settings) a.settingsDraft = readLimits(shell);
    if (a.tab === "bots" && a.bots) {
      a.botsDraft = readBots(shell, a.botsDraft ?? botFields(a.bots, a.onlineCatalogUrl));
      if (event?.target instanceof HTMLInputElement && event.target.type === "radio" && event.target.checked &&
          event.type === "change") {
        chooseBotPreset(a.botsDraft, event.target.name);
        render();
      }
      const custom = shell.querySelector<HTMLElement>("[data-custom-catalog]");
      if (custom) {
        custom.hidden = a.botsDraft.musicSource !== "custom";
        const input = custom.querySelector("input");
        if (input) input.disabled = custom.hidden;
      }
    }
    updateBar(a);
  };
  if (a.tab === "bots" && a.bots) {
    attachModelControls(shell);
    attachBotArtwork(shell, a, currentAdmin(a), render);
  }
  bindEvent(shell, "input", sync, "admin-fields-input");
  bindEvent(shell, "change", sync, "admin-fields-change");
  bindEvent(shell, "submit", event => {
    event.preventDefault();
    sync();
    void saveAdminChanges();
  }, "admin-save");
  bindEvent(shell, "keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!a.settingsSaving && !save?.disabled) shell.requestSubmit();
    }
  }, "admin-save-keys");
}

function preserveAccountForm(a: AdminState): boolean {
  const { open, result } = uiContext._adminCreate;
  return a.tab === "users" && (open || !!result);
}

function showInvalid(a: AdminState, tab: "settings" | "bots", field: string, key: string): false {
  if (!preserveAccountForm(a)) a.tab = tab;
  a.error = null;
  const label = t(tab === "settings" ? "modal.wssettings" : "admin.bots");
  a.settingsError = a.tab === tab ? t(key) : `${label} · ${t(key)}`;
  render();
  const control = uiContext.rootEl.querySelector<HTMLElement>(`.admin-pane [name="${field}"]`);
  const target = control?.closest(".listbox-wrapper")?.querySelector<HTMLElement>(".listbox-trigger") ?? control;
  target?.focus();
  return false;
}

function checkURL(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.search && !url.hash && !url.username && !url.password;
  } catch {
    return false;
  }
}

function validateBots(a: AdminState, bots: AdminBotsSettings): boolean {
  const managed = bots.assistantProvider === "ollama";
  if (bots.assistantEnabled && !bots.assistantModel) {
    return showInvalid(a, "bots", managed ? "managedModel" : "assistantModel", "admin.models.selectAModel");
  }
  if (!managed && (bots.assistantEnabled || bots.assistantEndpoint)) {
    // Local Chat Completions installations also allow an HTTP endpoint.
    if (!checkURL(bots.assistantEndpoint.replace(/^http:/i, "https:")) ||
        !bots.assistantEndpoint.replace(/\/$/, "").endsWith("/chat/completions")) {
      return showInvalid(a, "bots", "assistantEndpoint", "admin.invalidAssistantURL");
    }
  }
  if (a.botsDraft?.musicSource === "custom" && !checkURL(bots.musicCatalogUrl)) {
    return showInvalid(a, "bots", "musicCatalogUrl", "admin.invalidMusicURL");
  }
  return true;
}

// Each endpoint acknowledges its own section. If a later request fails, a
// retry submits only what is still unsaved, including edits made on other tabs.
export async function saveAdminChanges(): Promise<boolean> {
  const a = uiContext.state.admin;
  const current = currentAdmin(a);
  if (a.settingsSaving || uiContext._adminCreate.busy || !current()) return false;
  const {settings, bots, dirty} = pendingAdminChanges(a);
  if (!dirty) return true;
  if (settings?.invalid.length) return showInvalid(a, "settings", settings.invalid[0]!, "admin.invalidLimit");
  if (bots && !validateBots(a, bots)) return false;
  const days = settings?.patch.messageRetentionDays;
  const oldDays = a.settings?.messageRetentionDays ?? 0;
  const warnings: string[] = [];
  if (days && (!oldDays || days < oldDays)) warnings.push(t("admin.shortRetention", {days}));
  const quota = settings?.patch.storageQuotaBytes;
  const oldQuota = a.settings?.storageQuotaBytes ?? 0;
  if (quota && (!oldQuota || quota < oldQuota)) warnings.push(t("admin.lowerQuota", {size: formatBytesLarge(quota)}));
  if (bots && a.bots?.musicEnabled && (!bots.musicEnabled ||
      bots.musicCatalogUrl !== a.bots.musicCatalogUrl || bots.musicLibraryFolder !== a.bots.musicLibraryFolder)) {
    warnings.push(t("admin.queueWillClose"));
  }
  const completed: string[] = [];
  const pending: string[] = [];
  if (settings) pending.push(t("modal.wssettings"));
  if (bots) pending.push(t("admin.bots"));
  a.settingsSaving = true;
  a.settingsError = null;
  try {
    if (warnings.length) {
      const accepted = await confirmDialog({
        title: t("admin.applySettings"), body: warnings.join(" "), danger: true, confirmLabel: t("common.save"),
      });
      if (!accepted || !current()) return false;
    }
    render();
    if (settings) {
      const value = await uiContext.httpClient.put<ServerSettings>("/api/v1/server/settings", settings.patch);
      if (!current()) return false;
      a.settings = value;
      a.settingsDraft = null;
      completed.push(pending.shift()!);
    }
    if (bots) {
      if (!a.settings?.canManageBots) {
        a.settingsError = t("access.actionUnavailable");
        return false;
      }
      if (!await uploadBotImages(a.botsDraft, bots, current) || !current()) return false;
      const value = await uiContext.httpClient.put<AdminBotsSettings>("/api/v1/server/bots", bots);
      if (!current()) return false;
      a.bots = value;
      discardBotImages(a.botsDraft);
      a.botsDraft = null;
      setBotArtwork("assistant", value.assistantAvatarMediaId, value.assistantBannerMediaId, value.assistantBanner);
      updateMusicIdentity(value);
      void refreshAssistant();
    }
    return true;
  } catch (error) {
    if (current()) {
      a.settingsError = failedChanges(completed, pending, describeError(error));
      if (!preserveAccountForm(a)) a.tab = a.settingsDraft && !completed.length && settings ? "settings" : "bots";
      a.error = null;
    }
    return false;
  } finally {
    a.settingsSaving = false;
    if (current()) render();
  }
}
