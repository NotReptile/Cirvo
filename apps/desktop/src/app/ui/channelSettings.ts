import { channelSoundOptions, type ChannelSound } from "../../call/voiceChannelSounds";
import { playVoiceSound } from "../notificationSettings";
import { roleDisplayName } from "../roleName";
import { t } from "../i18n";
import { confirmDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { inviteExpiresAt } from "../invites";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type {
  Channel,
  ChannelAudience,
  ChannelSettingsTab,
  Invite,
  PermDraft,
} from "../types";
import { escapeHtml } from "../util/html";
import { describePeer } from "./callView";
import {
  channelPrefix,
  renderInviteRow,
  renderInviteTtlSelect,
} from "./channelView";
import { setTransientStatus } from "./helpers";
import { loadInvites } from "./loaders";
import { canWorkspace, unavailablePermissionsModal } from "./capabilities";

export function openChannelSettings(
  channel: Channel,
  tab: "overview" | "invites" = "overview",
): void {
  uiContext.state.modal = "channelSettings";
  uiContext.state.channelSettings = {
    channelId: channel.id,
    tab,
    loading: false,
    saving: false,
    error: null,
    audience: null,
    audienceDraft: null,
    overviewDraft: {
      name: channel.name,
      topic: channel.topic ?? "",
      slowMode: channel.slowModeSeconds ?? 0,
      isNsfw: !!channel.isNsfw,
      categoryId: channel.categoryId ?? "",
      nameColor: channel.nameColor ?? "",
    },
  };
  render();
  if (tab === "invites") void loadInvites();

}

export function renderChannelSettingsModal(): string {
  const cs = uiContext.state.channelSettings;
  const channel = uiContext.state.channels.find((c) => c.id === cs.channelId);
  const title = channel
    ? t("channel.settings", { prefix: channelPrefix(channel), name: escapeHtml(channel.name) })
    : t("channel.channelSettings");
  const allowedTabs = uiContext.CHANNEL_SETTINGS_TABS.filter((tab) => !channel ||
    (tab.id !== "permissions" || canWorkspace("channel.manage_members",channel.workspaceId)) && canWorkspace(tab.id === "delete" ? "channel.delete" : tab.id === "invites" ? "invite.manage" : "channel.update", channel.workspaceId));
  if (allowedTabs.length === 0) return unavailablePermissionsModal();
  if (!allowedTabs.some((tab) => tab.id === cs.tab)) cs.tab = allowedTabs[0].id;
  const tabsHtml = allowedTabs.map(
    (tab) => `
    <button class="ws-settings-tab ${cs.tab === tab.id ? "active" : ""} ${tab.danger ? "danger" : ""}"
            data-cs-tab="${tab.id}">
      ${escapeHtml(t(tab.labelKey))}
    </button>
  `,
  ).join("");

  let body = "";
  if (cs.tab === "overview") body = renderChannelSettingsOverview();
  else if (cs.tab === "permissions")
    body = cs.loading
      ? `<div class="search-empty">${t("music.loading")}</div>`
      : cs.audienceDraft
        ? renderChannelPermissionsTable()
        : `<div class="search-empty">${t("channel.noData")}</div>`;
  else if (cs.tab === "invites") body = renderChannelSettingsInvites();
  else if (cs.tab === "delete") body = renderChannelSettingsDelete();

  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide channel-settings-modal ws-settings" role="dialog">
        <div class="modal-header">
          <h3>${title}</h3>
          <div class="modal-header-actions">
            <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">✕</button>
          </div>
        </div>
        ${cs.error ? `<div class="admin-error">${escapeHtml(cs.error)}</div>` : ""}
        <div class="ws-settings-shell">
          <aside class="ws-settings-tabs">${tabsHtml}</aside>
          <div class="ws-settings-body">${body}</div>
        </div>
      </div>
    </div>
  `;
}

function voiceSoundSelect(field: "voiceJoinSound" | "voiceLeaveSound", selected: ChannelSound): string {
  const options = channelSoundOptions.map(sound =>
    `<option value="${sound}"${sound === selected ? " selected" : ""}>${t("channel.sound." + sound)}</option>`
  ).join("");
  return `<label class="cc-field"><span class="cc-field-label">${t("channel." + field)}</span>
    <select class="settings-select" data-channel-sound="${field}" aria-label="${t("channel." + field)}">${options}</select></label>`;
}

export function renderChannelSettingsOverview(): string {
  const cs = uiContext.state.channelSettings;
  const draft = cs.overviewDraft;
  const channel = uiContext.state.channels.find((c) => c.id === cs.channelId);
  if (!channel) return `<div class="search-empty">${t("channel.channelNotFound")}</div>`;
  const slowOpts = uiContext.SLOW_MODE_OPTIONS.map(
    (o) =>
      `<option value="${o.value}" ${draft.slowMode === o.value ? "selected" : ""}>${escapeHtml(t(o.labelKey))}</option>`,
  ).join("");
  return `
    <div class="settings-section">
      <h3>${t("channel.name")}<small class="cs-count"><span id="cs-name-counter">${draft.name.length}</span>/64</small></h3>
      <input id="cs-name" type="text" maxlength="64" value="${escapeHtml(draft.name)}" placeholder="${t("channel.channelName")}" />
    </div>
    <div class="settings-section">
      <h3>${t("channel.channelTopic")}<small class="cs-count"><span id="cs-topic-counter">${draft.topic.length}</span>/256</small></h3>
      <textarea id="cs-topic" maxlength="256" rows="2" placeholder="${t("channel.whatIsThisChannelAbout")}">${escapeHtml(draft.topic)}</textarea>
    </div>
    <div class="settings-section">
      <h3>${t("channel.category")}</h3>
      <select id="cs-category" class="settings-select">
        <option value="" ${draft.categoryId === "" ? "selected" : ""}>${t("channel.uncategorized")}</option>
        ${[...uiContext.state.categories]
          .sort(
            (a, b) => a.position - b.position || a.name.localeCompare(b.name),
          )
          .map(
            (c) =>
              `<option value="${escapeHtml(c.id)}" ${draft.categoryId === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`,
          )
          .join("")}
      </select>
    </div>
    <div class="settings-section">
      <h3>${t("channel.channelNameColor")}</h3>
      <div class="cs-color-row">
        <input id="cs-color" type="color" value="${escapeHtml(draft.nameColor || "#8e9297")}" />
        <button id="cs-color-reset" class="ghost">${t("audit.reset")}</button>
      </div>
    </div>
    <div class="settings-section">
      <h3>${t("channel.slowMode")}</h3>
      <select id="cs-slowmode" class="settings-select">${slowOpts}</select>
      <small class="settings-hint">
        ${t("channel.slowModeHint")}
      </small>
    </div>
    <div class="settings-section">
      <h3>${t("channel.ageRestrictedChannel")}</h3>
      <label class="settings-check">
        <input type="checkbox" id="cs-nsfw" ${draft.isNsfw ? "checked" : ""} />
        <span>${t("channel.ageWarning")}</span>
      </label>
    </div>
    ${channel.kind === "voice" ? `<div class="settings-section">
      <h3>${t("channel.voiceSounds")}</h3>
      ${voiceSoundSelect("voiceJoinSound", draft.voiceJoinSound ?? channel.voiceJoinSound ?? "rise")}
      ${voiceSoundSelect("voiceLeaveSound", draft.voiceLeaveSound ?? channel.voiceLeaveSound ?? "fall")}
    </div>` : ""}
    <div class="admin-actions">
      <button id="cs-overview-save" class="primary" ${cs.saving ? "disabled" : ""}>
        ${cs.saving ? t("admin.saving") : t("common.save")}
      </button>
    </div>
  `;
}

// J.3(a): таб «Приглашения» в channel-settings — отдельные инвайты,
// привязанные именно к этому каналу. accept приватного канала добавит
// юзера в channel_members; для публичного просто откроет канал.
export function renderChannelSettingsInvites(): string {
  const cs = uiContext.state.channelSettings;
  if (!cs.channelId) return `<div class="search-empty">${t("channel.channelNotFound")}</div>`;
  const channelInvites = uiContext.state.invites.filter(
    (i) => i.channelId === cs.channelId && !i.revokedAt,
  );
  const list =
    channelInvites.length === 0
      ? `<div class="invites-empty">${t("channel.noInvites")}</div>`
      : `<ul class="invite-list">${channelInvites.map(renderInviteRow).join("")}</ul>`;
  return `
    <div class="settings-section">
      <h3>${t("channel.channelInvites")}</h3>
      <small class="settings-hint">
        ${t("channel.inviteAccessHint")}
      </small>
      <form id="cs-create-channel-invite" class="inline-form" style="margin-top:12px">
        <input name="maxUses" type="number" min="0" max="10000" placeholder="${t("channel.maxUses0Unlimited")}" />
        ${renderInviteTtlSelect()}
        <button type="submit" class="primary">${t("channel.createInvite")}</button>
      </form>
      <div style="margin-top:12px">${list}</div>
    </div>
  `;
}

export function renderChannelSettingsDelete(): string {
  const cs = uiContext.state.channelSettings;
  const ch = uiContext.state.channels.find((c) => c.id === cs.channelId);
  if (!ch) return `<div class="search-empty">${t("channel.channelNotFound")}</div>`;
  return `
    <div class="settings-section">
      <h3 style="color:#ed4245">${t("channel.dangerZone")}</h3>
      <p class="settings-hint">
        ${t("channel.messageHistoryAndAttachmentsInChannel")} <strong>#${escapeHtml(ch.name)}</strong>
        ${t("channel.willBePermanentlyDeleted")}
      </p>
      <div class="admin-actions">
        <button id="cs-delete-btn" class="danger">${t("menu.delete_channel")}</button>
      </div>
    </div>
  `;
}

// Лейбл роли: системные — из словаря, кастомные — имя из wsRoles.
export function roleLabel(code: string): string {
  const role = uiContext.state.wsRoles.find((r) => r.code === code);
  return role ? roleDisplayName(role) : ["admin", "moderator", "member"].includes(code) ? t("profile.role." + code) : code;
}

function isBotMember(userId: string): boolean {
  return uiContext.state.members.some((member) => member.userId === userId && member.bot);
}

// Универсальная таблица «действия × колонки» с inherit/grant/deny селектами.
// selClass различает таблицы (роли канала / юзеры канала / роли категории)
// в обработчиках; data-key — roleCode либо userId.
export function renderPermGrid(
  actions: string[],
  columns: Array<{ key: string; label: string }>,
  draft: PermDraft,
  selClass: string,
): string {
  const head = `<tr>
    <th class="perm-action-col">${t("audit.action")}</th>
    ${columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("")}
  </tr>`;
  const body = actions
    .map((a) => {
      const cells = columns
        .map((c) => {
          const value = draft[c.key]?.[a] ?? "inherit";
          return `
        <td data-permission-label="${escapeHtml(c.label)}">
          <select class="${selClass}" aria-label="${escapeHtml(uiContext.actionLabel(a))}: ${escapeHtml(c.label)}" data-key="${escapeHtml(c.key)}" data-action="${escapeHtml(a)}">
            <option value="inherit" ${value === "inherit" ? "selected" : ""}>${t("channel.inherit")}</option>
            <option value="grant" ${value === "grant" ? "selected" : ""}>${t("channel.allow")}</option>
            <option value="deny" ${value === "deny" ? "selected" : ""}>${t("channel.deny")}</option>
          </select>
        </td>
      `;
        })
        .join("");
      return `<tr><td class="perm-action-col">${escapeHtml(uiContext.actionLabel(a))}</td>${cells}</tr>`;
    })
    .join("");
  return `<div class="perm-grid-container"><table class="perm-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function renderChannelPermissionsTable(): string {
  const cs = uiContext.state.channelSettings;
  const draft = cs.audienceDraft!;
  const channel = uiContext.state.channels.find(c => c.id === cs.channelId);
  const checks = (ids: string[], selected: string[], attr: string, label: (id:string)=>string) =>
    ids.map(id => `<label class="settings-check"><input type="checkbox" ${attr}="${escapeHtml(id)}" ${selected.includes(id) ? "checked" : ""}>${escapeHtml(label(id))}</label>`).join("");
  const people = [...new Set([...draft.members, ...uiContext.state.members.filter(m => !m.bot).map(m => m.userId)])];
  const disabled = cs.saving ? "disabled" : "";
  return `<div class="settings-section">
      <h3 id="cs-audience-mode">${t("channel.whoCanSeeThisChannel")}</h3>
      <fieldset class="audience-options" aria-labelledby="cs-audience-mode" ${disabled}>
        <label class="settings-check"><input type="radio" name="audience-mode" value="server" ${draft.restricted ? "" : "checked"}><span>${t("channel.standardServerAccess")}</span></label>
        <label class="settings-check"><input type="radio" name="audience-mode" value="restricted" ${draft.restricted ? "checked" : ""} ${channel?.kind === "forum" ? "disabled" : ""}><span>${t("channel.selectedRolesAndPeople")}</span></label>
      </fieldset>
      ${draft.legacy ? `<small class="settings-hint">${t("channel.legacyVisibilityHint")}</small>` : ""}
    </div>
    ${draft.restricted ? `<div class="settings-section">
        <h3 id="cs-audience-roles">${t("modal.roles")}</h3>
        <fieldset class="audience-options" aria-labelledby="cs-audience-roles" ${disabled}>
          ${checks(draft.availableRoles.filter(r => r !== "bot.assistant"),draft.roles,"data-audience-role",roleLabel)}
        </fieldset>
      </div>
      <div class="settings-section">
        <h3 id="cs-audience-members">${t("modal.members")}</h3>
        <fieldset class="audience-options" aria-labelledby="cs-audience-members" ${disabled}>
          ${checks(people.filter(id => !isBotMember(id)),draft.members,"data-audience-member",describePeer)}
        </fieldset>
        <small class="settings-hint">${t("channel.ownerAccessHint")}</small>
      </div>` : ""}
    <div class="admin-actions"><button class="primary" id="channel-perm-save" ${cs.saving || (!draft.legacy && JSON.stringify(draft) === JSON.stringify(cs.audience)) ? "disabled" : ""}>${t("common.save")}</button></div>`;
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
  // J.3: переключение табов внутри модалки. Loading permissions — лениво,
  // при первом заходе на «Права доступа».
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-cs-tab]",
    "click",
    (_event, btn) => {
      const tab = btn.dataset.csTab as ChannelSettingsTab | undefined;
      if (!tab) return;
      uiContext.state.channelSettings.tab = tab;
      uiContext.state.channelSettings.error = null;
      if (
        tab === "permissions" &&
        !uiContext.state.channelSettings.audience &&
        !uiContext.state.channelSettings.loading
      ) {
        uiContext.state.channelSettings.loading = true;
        render();
        void loadChannelPermissions();
        return;
      }
      if (
        tab === "invites" &&
        uiContext.state.invites.length === 0 &&
        !uiContext.state.invitesLoading
      ) {
        // J.3(a): ленивая подгрузка ws-инвайтов чтобы отфильтровать
        // канал-скоупные. Дёргаем тот же loadInvites — он наполняет
        // state.invites; рендер отфильтрует.
        void loadInvites();
      }
      render();
    },
    "delegate-565256",
  );

  // J.3(a): per-channel invite create form.
  uiContext.rootEl.querySelector<HTMLFormElement>("#cs-create-channel-invite")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLFormElement>(
          "#cs-create-channel-invite",
        ),
        "submit",
        async (e) => {
          e.preventDefault();
          const wsId = uiContext.state.selectedWorkspaceId;
          const chId = uiContext.state.channelSettings.channelId;
          if (!wsId || !chId) return;
          const form = e.currentTarget as HTMLFormElement;
          const maxUsesRaw = (
            form.elements.namedItem("maxUses") as HTMLInputElement
          )?.value;
          const maxUses = Math.max(0, parseInt(maxUsesRaw ?? "0", 10) || 0);
          const expiresAt = inviteExpiresAt(
            (form.elements.namedItem("ttl") as HTMLSelectElement | null)?.value,
          );
          try {
            const created = await uiContext.httpClient.post<Invite>(
              `/api/v1/workspaces/${wsId}/invites`,
              { maxUses, channelId: chId, ...(expiresAt ? { expiresAt } : {}) },
            );
            uiContext.state.invites = [created, ...uiContext.state.invites];
            form.reset();
            render();
          } catch (err) {
            uiContext.state.channelSettings.error = describeError(err);
            render();
          }
        },
        "bind-564736",
      )
    : undefined;

  delegate<HTMLInputElement, "change">(uiContext.rootEl, ".audience-options input", "change", (_, input) => {
    const draft = uiContext.state.channelSettings.audienceDraft;
    if (!draft) return;
    if (input.name === "audience-mode") draft.restricted = input.value === "restricted";
    else {
      const field = input.dataset.audienceRole ? "roles" : "members";
      const id = input.dataset.audienceRole ?? input.dataset.audienceMember;
      if (!id) return;
      draft[field] = input.checked ? [...new Set([...draft[field],id])].sort() : draft[field].filter(v => v !== id);
    }
    render();
  }, "channel-audience");
  uiContext.rootEl.querySelector<HTMLButtonElement>("#channel-perm-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#channel-perm-save"),
        "click",
        () => {
          void saveChannelPermissions();
        },
        "bind-567402",
      )
    : undefined;

  // J.3: Overview tab handlers. Live-update draft без render() кроме save.
  const draft = uiContext.state.channelSettings.overviewDraft;
  for (const select of uiContext.rootEl.querySelectorAll<HTMLSelectElement>("[data-channel-sound]")) {
    bindEvent(select, "change", () => {
      const field = select.dataset.channelSound;
      const sound = channelSoundOptions.find(option => option === select.value);
      if (sound && (field === "voiceJoinSound" || field === "voiceLeaveSound")) {
        draft[field] = sound;
        playVoiceSound(sound, true);
      }
    }, "channel-sound-change");
  }
  uiContext.rootEl.querySelector<HTMLInputElement>("#cs-name")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#cs-name"),
        "input",
        (e) => {
          draft.name = (e.currentTarget as HTMLInputElement).value;
          const count = uiContext.rootEl.querySelector("#cs-name-counter");
          if (count) count.textContent = String(draft.name.length);
        },
        "bind-567672",
      )
    : undefined;
  const topicEl =
    uiContext.rootEl.querySelector<HTMLTextAreaElement>("#cs-topic");
  topicEl
    ? bindEvent(
        topicEl,
        "input",
        () => {
          draft.topic = topicEl.value;
          const counter =
            uiContext.rootEl.querySelector<HTMLSpanElement>(
              "#cs-topic-counter",
            );
          if (counter) counter.textContent = String(topicEl.value.length);
        },
        "bind-567903",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLSelectElement>("#cs-slowmode")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#cs-slowmode"),
        "change",
        (e) => {
          draft.slowMode = Number((e.currentTarget as HTMLSelectElement).value);
        },
        "bind-568136",
      )
    : undefined;
  // Wave 8: цвет имени. input — live в draft без render(); reset — draft=""
  // (DOM-mutate кнопки/пикера, чтобы не терять открытый picker).
  const colorEl = uiContext.rootEl.querySelector<HTMLInputElement>("#cs-color");
  const colorResetEl =
    uiContext.rootEl.querySelector<HTMLButtonElement>("#cs-color-reset");
  colorEl
    ? bindEvent(
        colorEl,
        "input",
        () => {
          draft.nameColor = colorEl.value;
          if (colorResetEl) colorResetEl.disabled = false;
        },
        "bind-568609",
      )
    : undefined;
  colorResetEl
    ? bindEvent(
        colorResetEl,
        "click",
        () => {
          draft.nameColor = "";
          if (colorEl) colorEl.value = "#8e9297";
          render();
        },
        "bind-568750",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLSelectElement>("#cs-category")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#cs-category"),
        "change",
        (e) => {
          draft.categoryId = (e.currentTarget as HTMLSelectElement).value;
        },
        "bind-568910",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLInputElement>("#cs-nsfw")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#cs-nsfw"),
        "change",
        (e) => {
          draft.isNsfw = (e.currentTarget as HTMLInputElement).checked;
        },
        "bind-569080",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#cs-overview-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#cs-overview-save"),
        "click",
        () => {
          void saveChannelOverview();
        },
        "bind-569242",
      )
    : undefined;

  // J.3: delete tab — typed-confirm через dialogs.ts.
  uiContext.rootEl.querySelector<HTMLButtonElement>("#cs-delete-btn")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#cs-delete-btn"),
        "click",
        async () => {
          const cs = uiContext.state.channelSettings;
          const ch = uiContext.state.channels.find(
            (c) => c.id === cs.channelId,
          );
          if (!ch) return;
          const ok = await confirmDialog({
            title: t("menu.delete_channel"),
            body: t("channel.deleteConfirm", { name: ch.name }),
            confirmText: ch.name,
            confirmLabel: t("common.delete"),
            danger: true,
          });
          if (!ok) return;
          try {
            await uiContext.httpClient.del(`/api/v1/channels/${ch.id}`);
            uiContext.state.channels = uiContext.state.channels.filter(
              (c) => c.id !== ch.id,
            );
            if (uiContext.state.selectedChannelId === ch.id) {
              uiContext.state.selectedChannelId = null;
              uiContext.state.messages = [];
            }
            uiContext.state.modal = null;
          } catch (err) {
            uiContext.state.channelSettings.error = describeError(err);
          }
          render();
        },
        "bind-569434",
      )
    : undefined;
}

export async function saveChannelOverview(): Promise<void> {
  const cs = uiContext.state.channelSettings;
  if (!cs.channelId) return;
  const channel = uiContext.state.channels.find((c) => c.id === cs.channelId);
  if (!channel) return;
  const draft = cs.overviewDraft;
  const trimName = draft.name.trim();
  if (!trimName) {
    uiContext.state.channelSettings.error = t("channel.channelNameCannotBeEmpty");
    render();
    return;
  }
  uiContext.state.channelSettings.saving = true;
  uiContext.state.channelSettings.error = null;
  render();
  // Patch только изменённые поля — иначе мы перетёрли бы concurrent-правки.
  const patch: Record<string, unknown> = {};
  if (trimName !== channel.name) patch.name = trimName;
  if ((draft.topic ?? "") !== (channel.topic ?? "")) patch.topic = draft.topic;
  if (draft.slowMode !== (channel.slowModeSeconds ?? 0))
    patch.slowModeSeconds = draft.slowMode;
  if (draft.isNsfw !== !!channel.isNsfw) patch.isNsfw = draft.isNsfw;
  // J.5: categoryId: "" = снять привязку (backend получит "" → NULL); UUID = переместить.
  if ((draft.categoryId || "") !== (channel.categoryId ?? ""))
    patch.categoryId = draft.categoryId;
  // Wave 8: nameColor: "" = сброс на цвет темы (backend получит "" → NULL).
  if ((draft.nameColor || "") !== (channel.nameColor ?? ""))
    patch.nameColor = draft.nameColor;
  if (channel.kind === "voice") {
    if (draft.voiceJoinSound && draft.voiceJoinSound !== (channel.voiceJoinSound ?? "rise")) patch.voiceJoinSound = draft.voiceJoinSound;
    if (draft.voiceLeaveSound && draft.voiceLeaveSound !== (channel.voiceLeaveSound ?? "fall")) patch.voiceLeaveSound = draft.voiceLeaveSound;
  }
  if (Object.keys(patch).length === 0) {
    uiContext.state.channelSettings.saving = false;
    setTransientStatus(t("channel.noChanges"));
    render();
    return;
  }
  try {
    const updated = await uiContext.httpClient.patch<Channel>(
      `/api/v1/channels/${cs.channelId}`,
      patch,
    );
    if (patch.voiceJoinSound === draft.voiceJoinSound) delete draft.voiceJoinSound;
    if (patch.voiceLeaveSound === draft.voiceLeaveSound) delete draft.voiceLeaveSound;
    uiContext.state.channels = uiContext.state.channels.map((c) =>
      c.id === updated.id ? updated : c,
    );
    uiContext.state.channelSettings.saving = false;
    setTransientStatus(t("presence.menu.saved"));
  } catch (err) {
    uiContext.state.channelSettings.saving = false;
    uiContext.state.channelSettings.error = describeError(err);
  }
  render();
}

export async function saveChannelPermissions(): Promise<void> {
  const cs = uiContext.state.channelSettings;
  const draft = cs.audienceDraft;
  if (!cs.channelId || !draft || cs.saving) return;
  if (draft.legacy && !await confirmDialog({title:t("channel.changeChannelVisibility"), body:t("channel.replaceVisibilityHint"), confirmLabel:t("common.save")})) return;
  if (uiContext.state.channelSettings !== cs) return;
  cs.saving = true;
  cs.error = null;
  render();
  try {
    await uiContext.httpClient.put(`/api/v1/channels/${cs.channelId}/audience`, {
      restricted:draft.restricted, roles:draft.restricted ? draft.roles : [], members:draft.restricted ? draft.members : [],
    });
    if (uiContext.state.channelSettings !== cs) return;
    const channel = uiContext.state.channels.find(ch => ch.id === cs.channelId);
    if (channel) channel.isPrivate = draft.restricted;
    await loadChannelPermissions();
    setTransientStatus(t("channel.accessSaved"));
  } catch (err) {
    cs.error = describeError(err);
  } finally {
    cs.saving = false;
    if (uiContext.state.channelSettings === cs) render();
  }
}
