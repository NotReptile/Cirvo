import { channelSoundOptions, type ChannelSound } from "../../call/voiceChannelSounds";
import { playVoiceSound } from "../notificationSettings";
import { roleDisplayName } from "../roleName";
import { t } from "../i18n";
import { icon, type IconName } from "../icons";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { CategoryPermsState, Channel, ChannelAudience, ChannelSettingsTab, PermDraft } from "../types";
import { escapeHtml } from "../util/html";
import { describePeer } from "./callView";
import { channelPrefix, renderInvitePanel } from "./channelView";
import { compareCategories } from "./channelCollection";
import { loadInvites } from "./loaders";
import { canWorkspace, unavailablePermissionsModal } from "./capabilities";
import { channelDirty, guardChannelExit, overview, resetChannelDraft, saveChannelChanges } from "./channelSettingsDraft";
import { changeBar, changesCopy, resetEditedControls, updateChangeBar } from "./settingsChanges";
import { bindMemberSearch, memberSearch, noMembers } from "./communityMemberSearch";
import { bindManagementNavigation, deletionPanel, managementPanel } from "./managementPanel";
import { getRoleColor, renderAvatar } from "./shell";

export function openChannelSettings(channel: Channel, tab: "overview" | "invites" | "delete" = "overview"): void {
  uiContext.state.modal = "channelSettings";
  uiContext.state.channelSettings = {
    channelId: channel.id, tab, loading: false, saving: false, error: null,
    audience: null, audienceDraft: null, overviewDraft: overview(channel), deleteFromMenu: tab === "delete",
  };
  render();
  if (tab === "invites" && canWorkspace("invite.manage", channel.workspaceId)) void loadInvites();
}

function allowed(tab: ChannelSettingsTab, ws: string): boolean {
  if (tab === "delete") return canWorkspace("channel.delete", ws);
  if (tab === "invites") return canWorkspace("invite.manage", ws);
  return canWorkspace("channel.update", ws) && (tab !== "permissions" || canWorkspace("channel.manage_members", ws));
}

const tabIcons: Record<ChannelSettingsTab, IconName> = {
  overview: "sliders", permissions: "lock", invites: "user-plus", delete: "trash",
};

export function renderChannelSettingsModal(): string {
  const cs = uiContext.state.channelSettings;
  const channel = uiContext.state.channels.find(c => c.id === cs.channelId);
  if (!channel) return unavailablePermissionsModal();
  const tabs = uiContext.CHANNEL_SETTINGS_TABS.filter(tab => allowed(tab.id, channel.workspaceId));
  if (!tabs.length) return unavailablePermissionsModal();
  if (!tabs.some(tab => tab.id === cs.tab)) cs.tab = tabs[0].id;
  let body: string;
  if (cs.tab === "overview") body = renderChannelSettingsOverview();
  else if (cs.tab === "permissions")
    body = cs.loading
      ? `<div class="search-empty" role="status">${t("music.loading")}</div>`
      : cs.audienceDraft
        ? renderChannelPermissionsTable()
        : `<button type="button" class="ghost" id="cs-access-retry">${t("common.retry")}</button>`;
  else if (cs.tab === "invites") body = renderChannelSettingsInvites();
  else body = renderChannelSettingsDelete();
  const dirty = channelDirty();
  const save = cs.tab === "permissions" ? "channel-perm-save" : "cs-overview-save";
  return managementPanel({
    kind: "channel", name: channel.name, createdAt: channel.createdAt, glyph: channelPrefix(channel),
    current: cs.tab, tabs, icons: tabIcons, busy: cs.saving, error: cs.error,
    body: `<fieldset class="community-fields" ${cs.saving ? "disabled" : ""}>${body}</fieldset>`,
    footer: cs.tab === "delete" ? "" : changeBar(save, dirty, cs.saving),
  });
}

function voiceSoundSelect(field: "voiceJoinSound" | "voiceLeaveSound", selected: ChannelSound): string {
  const options = channelSoundOptions.map(sound =>
    `<option value="${sound}"${sound === selected ? " selected" : ""}>${t("channel.sound." + sound)}</option>`
  ).join("");
  return `<label class="cc-field"><span class="cc-field-label">${icon("headphones", {size: 15})}${t("channel." + field)}</span>
    <select class="settings-select" data-channel-sound="${field}" aria-label="${t("channel." + field)}">${options}</select></label>`;
}

const channelSwatches = ["#a6adff", "#ffba80", "#74cafa", "#80d4bc", "#dc9fe2", "#f38b98"];

export function renderChannelSettingsOverview(): string {
  const cs = uiContext.state.channelSettings;
  const draft = cs.overviewDraft;
  const channel = uiContext.state.channels.find(c => c.id === cs.channelId);
  if (!channel) return "";
  const slowOpts = uiContext.SLOW_MODE_OPTIONS.map(o =>
    `<option value="${o.value}" ${draft.slowMode === o.value ? "selected" : ""}>${escapeHtml(t(o.labelKey))}</option>`
  ).join("");
  const categories = [...uiContext.state.categories]
    .sort(compareCategories)
    .map(c => `<option value="${escapeHtml(c.id)}" ${draft.categoryId === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`)
    .join("");
  const copy = changesCopy();
  const kind = channel.kind === "voice" ? t("management.voiceChannel") :
    channel.kind === "text" ? t("management.textChannel") : channel.kind === "forum" ? t("chat.ui.forum") : "";
  return `
    <section class="management-overview">
      <h3 class="management-context">${channelPrefix(channel)}${kind || copy.overview}
        ${channel.isPrivate ? `<span aria-label="${t("chat.ui.privateChannel")}" data-tooltip="${t("chat.ui.privateChannel")}" role="img">${icon("lock", {size: 14})}</span>` : ""}
      </h3>
      <div class="community-columns">
        <div class="cc-field">
          <label for="cs-name" class="cc-field-label">${t("channel.name")}
            <small class="cs-count"><span id="cs-name-counter">${draft.name.length}</span>/64</small>
          </label>
          <input id="cs-name" type="text" maxlength="64" autocomplete="off" value="${escapeHtml(draft.name)}" placeholder="${t("channel.channelName")}" />
        </div>
        <div class="cc-field">
          <label for="cs-category" class="cc-field-label">${t("channel.category")}</label>
          <select id="cs-category" class="settings-select">
            <option value="" ${!draft.categoryId ? "selected" : ""}>${t("channel.uncategorized")}</option>${categories}
          </select>
        </div>
      </div>
      <div class="cc-field">
        <label for="cs-topic" class="cc-field-label">${t("channel.channelTopic")}
          <small class="cs-count"><span id="cs-topic-counter">${draft.topic.length}</span>/256</small>
        </label>
        <textarea id="cs-topic" maxlength="256" rows="2" placeholder="${t("channel.whatIsThisChannelAbout")}">${escapeHtml(draft.topic)}</textarea>
      </div>
    </section>
    <section class="management-name-style">
      <h3>${icon("palette", {size: 17})}${copy.style}</h3>
      <div class="cs-color-row">
        <div class="channel-palette" role="group" aria-label="${t("channel.channelNameColor")}">
          ${channelSwatches.map(color => `<button type="button" class="channel-swatch" data-channel-color="${color}"
            style="--swatch:${color}" aria-label="${color.toUpperCase()}" data-tooltip="${color.toUpperCase()}"
            aria-pressed="${color === draft.nameColor.toLowerCase()}">${icon("check", {size: 15})}</button>`).join("")}
        </div>
        <input id="cs-color" type="color" aria-label="${t("channel.channelNameColor")}" value="${escapeHtml(draft.nameColor || "#8e9297")}" />
        <button type="button" id="cs-color-reset" class="ghost" ${draft.nameColor ? "" : "disabled"}
          aria-label="${t("audit.reset")}" data-tooltip="${t("audit.reset")}">${icon("retry", {size: 16})}</button>
        <div class="cs-name-preview">${channelPrefix(channel)}<span id="cs-name-preview" data-tooltip="${escapeHtml(draft.name)}" style="color:${escapeHtml(draft.nameColor || "inherit")}">${escapeHtml(draft.name)}</span></div>
      </div>
    </section>
    <section class="management-limits">
      ${channel.kind === "voice" ? `<div class="community-columns management-sounds" role="group" aria-label="${t("channel.voiceSounds")}">
        ${voiceSoundSelect("voiceJoinSound", draft.voiceJoinSound ?? "rise")}
        ${voiceSoundSelect("voiceLeaveSound", draft.voiceLeaveSound ?? "fall")}
      </div>` : ""}
      <div class="community-columns">
        <div class="cc-field">
          <label for="cs-slowmode" class="cc-field-label" data-tooltip="${t("channel.slowModeHint")}">${t("channel.slowMode")}</label>
          <select id="cs-slowmode" class="settings-select">${slowOpts}</select>
        </div>
        <label class="settings-check cs-age-limit">
          <span><span id="cs-age-title">${t("channel.ageRestrictedChannel")}</span>
            <small id="cs-age-hint">${t("channel.ageWarningHint")}</small>
          </span>
          <input type="checkbox" id="cs-nsfw" aria-labelledby="cs-age-title" aria-describedby="cs-age-hint" ${draft.isNsfw ? "checked" : ""} />
        </label>
      </div>
    </section>`;
}

export function renderChannelSettingsInvites(): string {
  const id = uiContext.state.channelSettings.channelId;
  if (!id) return "";
  return `<section class="settings-section management-invites">
    ${uiContext.state.channels.find(c => c.id === id)?.isPrivate ? `<p class="settings-hint">${icon("lock", {size: 15})}${t("channel.inviteAccessHint")}</p>` : ""}
    ${renderInvitePanel(id)}
  </section>`;
}

export function renderChannelSettingsDelete(): string {
  const cs = uiContext.state.channelSettings;
  const ch = uiContext.state.channels.find(c => c.id === cs.channelId);
  return ch ? deletionPanel("channel", ch.name, cs.deleteTyped ?? "", cs.saving)
    : `<div class="search-empty">${t("channel.channelNotFound")}</div>`;
}

// Лейбл роли: системные — из словаря, кастомные — имя из wsRoles.
export function roleLabel(code: string): string {
  const role = uiContext.state.wsRoles.find((r) => r.code === code);
  return role ? roleDisplayName(role) : ["admin", "moderator", "member"].includes(code) ? t("profile.role." + code) : code;
}


export const selectedPolicyRole = new WeakMap<CategoryPermsState, string>();

export function renderPermGrid(
  actions: string[], columns: Array<{ key: string; label: string }>, draft: PermDraft, selClass: string,
): string {
  const cp = uiContext.state.categoryPerms;
  const active = columns.find(c => c.key === selectedPolicyRole.get(cp)) ?? columns[0];
  if (!active) return `<p class="settings-hint">${t("channel.noData")}</p>`;
  const options = columns.map(c =>
    `<option value="${escapeHtml(c.key)}" ${active === c ? "selected" : ""}>${escapeHtml(c.label)}</option>`
  ).join("");
  const states = [["deny", "channel.deny"], ["inherit", "channel.inherit"], ["grant", "channel.allow"]] as const;
  return `<fieldset class="community-fields" ${cp.saving ? "disabled" : ""}>
    <label class="cc-field"><span class="cc-field-label">${changesCopy().selectedRole}</span>
      <select id="category-policy-role" aria-label="${changesCopy().selectedRole}">${options}</select>
    </label>
    <div class="category-policy">
      ${actions.map((action, index) => {
        const value = draft[active.key]?.[action] ?? "inherit";
        const title = `category-action-${index}`;
        return `<div class="policy-row">
          <span id="${title}">${escapeHtml(uiContext.actionLabel(action))}</span>
          <div class="policy-controls" role="radiogroup" aria-labelledby="${title}">
            ${states.map(([key, label]) => `<label class="policy-option">
              <input type="radio" class="${selClass}" name="${title}" value="${key}" ${value === key ? "checked" : ""}
                data-key="${escapeHtml(active.key)}" data-action="${escapeHtml(action)}" />
              <span>${t(label)}</span>
            </label>`).join("")}
          </div>
        </div>`;
      }).join("")}
    </div>
  </fieldset>`;
}


function renderChannelPermissionsTable(): string {
  const cs = uiContext.state.channelSettings;
  const draft = cs.audienceDraft!;
  const channel = uiContext.state.channels.find(c => c.id === cs.channelId);
  const members = new Map(uiContext.state.members.map(m => [m.userId, m]));
  // Keep the search results in place as checkboxes change. Keep people
  // missing from the current roster at the end so access can be revoked.
  const people = new Set([...members.keys(), ...draft.members]);
  const selected = new Set(draft.members);
  const peopleHTML = () => [...people].filter(id => !members.get(id)?.bot).map(id => {
    const member = members.get(id);
    const plainName = member?.displayName || member?.username || describePeer(id);
    const name = escapeHtml(plainName);
    const handle = member?.username ? `@${escapeHtml(member.username)}` : "";
    return `<label class="settings-check audience-choice">
      <span aria-hidden="true">${renderAvatar({sizePx: 32, fallbackText: plainName, avatarMediaId: member?.avatarMediaId})}</span>
      <span class="audience-person" data-tooltip="${name} ${handle}">
        <bdi>${name}</bdi>${handle ? `<small>${handle}</small>` : ""}
      </span>
      <input type="checkbox" data-audience-member="${escapeHtml(id)}" aria-label="${name} ${handle}" ${selected.has(id) ? "checked" : ""}>
    </label>`;
  }).join("");
  const rolesHTML = () => draft.availableRoles.filter(r => r !== "bot.assistant").map(code => {
    const raw = getRoleColor(code);
    const tint = raw && /^#[\da-f]{6}$/i.test(raw) ? raw : "var(--text-mute)";
    const label = escapeHtml(roleLabel(code));
    return `<label class="settings-check audience-choice">
      <input type="checkbox" data-audience-role="${escapeHtml(code)}" ${draft.roles.includes(code) ? "checked" : ""}>
      <i aria-hidden="true" style="background:${tint}"></i>
      <span data-tooltip="${label}">${label}</span>
    </label>`;
  }).join("");
  return `<section class="channel-visibility">
      <div>
        <h3 id="cs-audience-mode">${icon("lock", {size: 17})}${t("channel.whoCanSeeThisChannel")}</h3>
        <small id="cs-mode-note" class="settings-hint">${t(draft.restricted ? "channel.chosenAccessHint" : "channel.serverAccessHint")}</small>
      </div>
      <fieldset class="audience-options" aria-labelledby="cs-audience-mode" aria-describedby="cs-mode-note">
        <label class="settings-check">${icon("users", {size: 17})}<span>${t("channel.standardServerAccess")}</span><input type="radio" name="audience-mode" value="server" ${draft.restricted ? "" : "checked"}></label>
        <label class="settings-check">${icon("lock", {size: 17})}<span>${t("channel.selectedRolesAndPeople")}</span><input type="radio" name="audience-mode" value="restricted" ${draft.restricted ? "checked" : ""} ${channel?.kind === "forum" ? "disabled" : ""}></label>
      </fieldset>
    </section>
    ${draft.legacy ? `<small class="settings-hint">${t("channel.legacyVisibilityHint")}</small>` : ""}
    ${draft.restricted ? `<section class="channel-roles">
        <h3 id="cs-audience-roles">${icon("shield",{size: 17})}${t("modal.roles")}</h3>
        <fieldset class="audience-options" aria-labelledby="cs-audience-roles">${rolesHTML()}</fieldset>
      </section>
      <section class="channel-members">
        <div class="management-member-tools">
          <h3 id="cs-audience-members">${icon("users",{size: 17})}${t("modal.members")}</h3>
          ${memberSearch()}
        </div>
        <fieldset class="audience-options" aria-labelledby="cs-audience-members">${peopleHTML()}</fieldset>
        ${noMembers()}
        <small class="settings-hint">${t("channel.ownerAccessHint")}</small>
      </section>` : ""}
    ${draft.legacy ? `<button class="ghost" id="channel-convert-legacy">${t("channel.changeChannelVisibility")}</button>` : ""}`;
}

export async function loadChannelPermissions(): Promise<void> {
  const cs = uiContext.state.channelSettings;
  if (!cs.channelId) return;
  cs.loading = true;
  try {
    const data = await uiContext.httpClient.get<ChannelAudience>(`/api/v1/channels/${cs.channelId}/audience`);
    if (uiContext.state.channelSettings !== cs) return;
    cs.audience = data;
    cs.audienceDraft = structuredClone(data);
    cs.error = null;
  } catch (error) {
    cs.error = describeError(error);
  } finally {
    cs.loading = false;
    if (uiContext.state.channelSettings === cs) render();
  }
}


export function attachChannelSettingsHandlers(): void {
  const { state, rootEl: root } = uiContext;
  if (state.modal !== "channelSettings") return;
  const cs = state.channelSettings;
  const channel = state.channels.find(ch => ch.id === cs.channelId);
  if (!channel) return;
  const draft = cs.overviewDraft;
  bindManagementNavigation(root);
  bindMemberSearch(root.querySelector(".channel-members"), ".audience-choice");
  const showTab = (tab: ChannelSettingsTab) => {
    if (cs.saving || !allowed(tab, channel.workspaceId)) return;
    cs.tab = tab;
    cs.deleteTyped = "";
    cs.deleteFromMenu = false;
    cs.error = null;
    root.querySelector(".channel-settings-modal .ws-settings-body")?.scrollTo({ top: 0 });
    if (tab === "permissions" && !cs.audience && !cs.loading) void loadChannelPermissions();
    if (tab === "invites" && !state.invites.length && !state.invitesLoading) void loadInvites();
    render();
  };
  delegate(root, "[data-cs-tab]", "click", (_, button) => {
    const tab = button.dataset.csTab as ChannelSettingsTab;
    if (tab === cs.tab) return;
    if (tab === "delete") guardChannelExit(() => showTab(tab));
    else showTab(tab);
  }, "channel-settings-tab");
  bindEvent(root.querySelector("#cs-access-retry"), "click", () => showTab("permissions"), "channel-access-retry");
  const saveId = cs.tab === "permissions" ? "channel-perm-save" : "cs-overview-save";
  const changed = () => updateChangeBar(saveId, channelDirty(), cs.saving);
  bindEvent(root.querySelector(`#${saveId}`), "click", () => void saveChannelChanges(), "channel-save");
  bindEvent(root.querySelector(`[data-reset-changes="${saveId}"]`), "click", () => {
    if (cs.tab !== "invites") resetEditedControls(root.querySelector(".channel-settings-modal .community-fields"));
    resetChannelDraft();
    render();
  }, "channel-reset");
  bindEvent(root.querySelector("#channel-convert-legacy"), "click", () => void saveChannelChanges(true), "channel-convert");

  delegate<HTMLInputElement, "change">(root, ".audience-options input", "change", (_, input) => {
    const access = cs.audienceDraft;
    if (!access || cs.saving) return;
    if (input.name === "audience-mode") {
      access.restricted = input.value === "restricted";
      render();
      return;
    }
    const field = input.dataset.audienceRole ? "roles" : "members";
    const id = input.dataset.audienceRole ?? input.dataset.audienceMember;
    if (!id) return;
    access[field] = input.checked ? [...new Set([...access[field], id])].sort() : access[field].filter(v => v !== id);
    changed();
  }, "channel-audience");

  for (const select of root.querySelectorAll<HTMLSelectElement>("[data-channel-sound]")) {
    bindEvent(select, "change", () => {
      const field = select.dataset.channelSound;
      const sound = channelSoundOptions.find(option => option === select.value);
      if (sound && (field === "voiceJoinSound" || field === "voiceLeaveSound")) {
        draft[field] = sound;
        changed();
        playVoiceSound(sound, true);
      }
    }, "channel-sound-change");
  }
  const namePreview = root.querySelector<HTMLElement>("#cs-name-preview");
  for (const field of ["name", "topic"] as const) {
    const control = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#cs-${field}`);
    if (!control) continue;
    if (document.activeElement !== control && control.value !== draft[field]) control.value = draft[field];
    bindEvent(control, "input", () => {
      draft[field] = control.value;
      const count = root.querySelector(`#cs-${field}-counter`);
      if (count) count.textContent = String(control.value.length);
      if (namePreview && field === "name") {
        namePreview.textContent = control.value;
        namePreview.dataset.tooltip = control.value;
      }
      changed();
    }, `channel-${field}`);
  }
  const color = root.querySelector<HTMLInputElement>("#cs-color");
  const reset = root.querySelector<HTMLButtonElement>("#cs-color-reset");
  const swatches = root.querySelectorAll<HTMLButtonElement>("[data-channel-color]");
  for (const swatch of swatches) {
    bindEvent(swatch, "click", () => {
      if (!color || !swatch.dataset.channelColor) return;
      color.value = swatch.dataset.channelColor;
      color.dispatchEvent(new Event("input", {bubbles: true}));
      color.dispatchEvent(new Event("change", {bubbles: true}));
    }, "channel-swatch");
  }
  if (color) bindEvent(color, "input", () => {
    draft.nameColor = color.value;
    for (const swatch of swatches) swatch.setAttribute("aria-pressed", String(swatch.dataset.channelColor === color.value));
    if (namePreview) namePreview.style.color = color.value;
    if (reset) reset.disabled = false;
    changed();
  }, "channel-color");
  bindEvent(reset, "click", () => { draft.nameColor = ""; render(); }, "channel-color-reset");
  const slow = root.querySelector<HTMLSelectElement>("#cs-slowmode");
  if (slow) bindEvent(slow, "change", () => { draft.slowMode = Number(slow.value); changed(); }, "channel-slow");
  const category = root.querySelector<HTMLSelectElement>("#cs-category");
  if (category) bindEvent(category, "change", () => { draft.categoryId = category.value; changed(); }, "channel-category");
  const age = root.querySelector<HTMLInputElement>("#cs-nsfw");
  if (age) bindEvent(age, "change", () => { draft.isNsfw = age.checked; changed(); }, "channel-age");

  const confirmation = root.querySelector<HTMLInputElement>("#cs-delete-input");
  const remove = root.querySelector<HTMLButtonElement>("#cs-delete-btn");
  if (!confirmation || !remove) return;
  bindEvent(root.querySelector("[data-cancel-removal]"), "click", () => {
    if (!cs.deleteFromMenu && allowed("overview", channel.workspaceId)) showTab("overview");
    else root.querySelector<HTMLButtonElement>(".channel-settings-modal .modal-close-btn")?.click();
  }, "channel-delete-cancel");
  bindEvent(confirmation, "input", () => {
    cs.deleteTyped = confirmation.value;
    remove.disabled = cs.saving || confirmation.value.trim() !== channel.name;
  }, "channel-confirm");
  bindEvent(remove, "click", async () => {
    const ch = state.channels.find(c => c.id === cs.channelId);
    if (!ch || cs.saving || cs.tab !== "delete" || state.channelSettings !== cs ||
        !allowed("delete", ch.workspaceId) || cs.deleteTyped?.trim() !== ch.name) return;
    cs.saving = true;
    cs.error = null;
    render();
    try {
      await uiContext.httpClient.del(`/api/v1/channels/${ch.id}`);
      if (state.channelSettings !== cs) return;
      state.channels = state.channels.filter(c => c.id !== ch.id);
      if (state.selectedChannelId === ch.id) {
        state.selectedChannelId = null;
        state.messages = [];
      }
      if (state.modal === "channelSettings") state.modal = null;
    } catch (err) {
      cs.error = describeError(err);
    } finally {
      cs.saving = false;
      if (state.channelSettings === cs) render();
    }
  }, "channel-delete");
}
