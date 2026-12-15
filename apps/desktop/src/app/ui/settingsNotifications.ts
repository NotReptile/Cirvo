import { bindEvent } from "../dom";
import { t } from "../i18n";
import { icon, type IconName } from "../icons";
import { escapeHtml } from "../util/html";
import { groupNames, soundGroups, soundSets, soundStyles, type AlertEvent, type SoundGroup } from "../alertSounds";
import {
  applySoundSet, getNotificationSettings, importAlert, previewAlert, soundKinds, stopAlertPreview, updateNotificationSettings,
  type NotificationSettings, type NotificationSoundKind, type Ringtone,
} from "../notificationSettings";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { requestBrowserNotificationPermission } from "./loaders";
import {
  checkNotificationPermission, getCachedNotificationPermission, usesNativeNotifications,
} from "../tauriNotifications";

let permissionLoaded = false;
let permissionPending = false;

function loadPermission(): void {
  if (permissionLoaded || permissionPending) return;
  permissionPending = true;
  void checkNotificationPermission().finally(() => {
    permissionLoaded = true;
    permissionPending = false;
    if (uiContext.state.modal === "settings" && uiContext.state.settings.tab === "notifications") render();
  });
}

function renderPermission(): string {
  loadPermission();
  const permission = getCachedNotificationPermission();
  const message = (key: string) => `<span class="settings-hint">${t("nt.perm." + key)}</span>`;
  if (permissionPending) return message("loading");
  if (permission === "granted") return message("granted");
  if (permission === "denied") return message(usesNativeNotifications() ? "denied.native" : "denied");
  if (permission === "unsupported") return message("unsupported");
  return (permission === "error" ? message("error") : "") +
    `<button type="button" class="ghost" id="notif-request-permission">${t("nt.perm.request")}</button>`;
}

const groupIcons: Record<SoundGroup, IconName> = {
  messages: "note", mentions: "bell", calls: "phone", controls: "headphones",
  participants: "users", sharing: "screen", network: "metrics",
};
const waves = {
  original: [3,5,8,13,6,9,15,11,5,8,12,7,4,8,5,3],
  soft: [2,3,5,7,10,12,13,12,10,8,6,5,6,7,5,3],
  wooden: [4,15,10,7,5,3,12,9,6,4,3,15,9,6,4,3],
  digital: [4,4,10,10,6,6,14,14,4,4,9,9,13,13,4,4],
};

function renderStyles(s: NotificationSettings) {
  return soundStyles.map(style => `
    <label class="nt-style" data-style="${style}">
      <input type="radio" name="notif-style" value="${style}" ${style === s.style ? "checked" : ""}>
      <svg viewBox="0 0 96 34" aria-hidden="true">${waves[style].map((height, i) =>
        `<path d="M${3 + 6*i} ${17-height}v${height*2}"/>`).join("")}</svg>
      <span>${t("nt.style."+style)}</span>${icon("check", {size: 14})}
    </label>`).join("");
}

function slider(s: NotificationSettings, group?: SoundGroup) {
  const volume = Math.round((group ? s.groupVolumes?.[group] ?? 1 : s.volume ?? .8) * 100);
  const id = group ? "notif-" + group + "-volume" : "notif-volume";
  const label = t(group ? "nt.group." + group : "nt.volume");
  return `<div class="nt-slider">
    <input id="${id}" type="range" min="0" max="100" step="1" value="${volume}" aria-label="${label}"
      aria-valuetext="${volume}%" ${group ? `data-group-volume="${group}"` : ""}>
    <span id="${id}-val">${volume}%</span>
  </div>`;
}

function preview(event: AlertEvent, id?: string) {
  const name = t("nt.event." + event);
  return `<button type="button" class="nt-preview" ${id ? `id="${id}"` : ""} data-preview="${event}"
    aria-label="${t("nt.sound.test")} · ${name}" title="${t("nt.sound.test")}">${icon("play", {size: 15})}</button>`;
}

function renderClip(s: NotificationSettings, slot: "notification" | "ring") {
  const ring = slot === "ring";
  const kinds = ring ? ["double", "soft", "orbit", "rise", "custom"] : soundKinds;
  const name = ring ? s.customRingName : s.customSoundName;
  const value = ring ? s.ringtone : s.sound;
  const id = ring ? "notif-ring" : "notif-sound";
  const label = t(ring ? "nt.ring.title" : "nt.sound.title");
  return `<div class="nt-clip" data-clip="${ring ? "ringtone" : "sound"}">
    <div class="nt-line">
      <div class="nt-clip-heading">
        ${ring ? `<label class="settings-check"><input type="checkbox" id="notif-ring" ${s.ringtoneEnabled ? "checked" : ""}><span>${t("nt.event.ring")}</span></label>`
          : `<label for="${id}-kind">${label}</label>`}
        <small data-sound-set></small>
        <button type="button" class="nt-reset" hidden>${icon("retry",{size:13})}<span></span></button>
      </div>
      ${ring ? slider(s, "calls") : ""}
    </div>
    <div class="nt-file-row">
      <select id="${id}-kind" class="settings-select" aria-label="${label}">
        ${kinds.filter(k => k !== "custom" || name || value === k).map(k =>
          `<option value="${k}"${k === value ? " selected" : ""}>${k === "custom" ? escapeHtml(name || t("nt.file.custom")) : t((ring ? "nt.ring." : "sound.") + k)}</option>`
        ).join("")}
      </select>
      ${preview(ring ? "ring" : "message", id + "-test")}
      <label class="alert-file">${icon("paperclip", {size: 15})}${t("nt.file")}<input type="file" accept="audio/*" aria-label="${t("nt.file")} · ${label}" data-audio-file="${slot}"></label>
    </div>
    <small role="status" data-audio-error="${slot}"></small>
  </div>`;
}

function renderGroup(s: NotificationSettings, group: SoundGroup) {
  const opened = !!uiContext.rootEl.querySelector(`[data-sound-group="${group}"][aria-expanded=true]`);
  const events = soundGroups[group];
  const count = events.filter(event => !s.disabledEvents?.includes(event)).length;
  return `<div class="nt-group">
    <div class="nt-line">
      <button type="button" data-sound-group="${group}" aria-expanded="${opened}" aria-controls="nt-${group}">
        ${icon(groupIcons[group], {size: 17})}<span>${t("nt.group." + group)}</span>
        <small><span data-enabled-count>${count}</span> / ${events.length}</small>${icon("chevron-down", {size: 15})}
      </button>
      ${slider(s, group)}
    </div>
    <div id="nt-${group}" class="nt-events" ${opened ? "" : "hidden"}>
      ${events.map(event => `<div class="nt-event">
        <label class="settings-check"><input type="checkbox" data-alert-event="${event}" ${s.disabledEvents?.includes(event) ? "" : "checked"}><span>${t("nt.event." + event)}</span></label>
        ${preview(event)}
      </div>`).join("")}
    </div>
  </div>`;
}

function renderQuietChannels(s: NotificationSettings) {
  const channels = (uiContext.state.channels ?? []).map(c =>
    ({id: c.id, label: (c.kind === "voice" ? "♪ " : "# ") + c.name}));
  for (const dm of uiContext.state.dms ?? []) channels.push({ id: dm.channelId, label: "@ " + (dm.peer.displayName || dm.peer.username) });
  if (!channels.length) return "";
  const quiet = new Set(s.quietChannels);
  return `<div class="nt-local">
    <label for="notif-quiet">${t("nt.quiet")}</label>
    <select class="settings-select" id="notif-quiet" aria-label="${t("nt.quiet.add")}">
      <option value="">${t("nt.quiet.add")}</option>
      ${channels.filter(c => !quiet.has(c.id)).map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join("")}
    </select>
    <div class="nt-quiet-items">${channels.filter(c => quiet.has(c.id)).map(c =>
      `<button type="button" data-enable-channel="${escapeHtml(c.id)}" aria-label="${t("nt.quiet.remove")} · ${escapeHtml(c.label)}">
        <span>${escapeHtml(c.label)}</span>${icon("x", {size:14})}
      </button>`).join("")}</div>
  </div>`;
}

export function renderSettingsNotificationsTab(): string {
  const s = getNotificationSettings();
  if (!uiContext.rootEl.querySelector("#notif-desktop")) permissionLoaded = false;
  return `
    <section class="settings-section nt-preferences">
      <div class="nt-line nt-heading">
        <h3>${t("nt.style.title")}</h3>
        <label class="settings-check"><input type="checkbox" id="notif-sound" ${s.soundEnabled ? "checked" : ""}><span>${t("nt.sound.toggle")}</span></label>
      </div>
      <div class="nt-styles" role="radiogroup" aria-label="${t("nt.style.title")}">${renderStyles(s)}</div>
      <div class="nt-line nt-master"><label for="notif-volume">${t("nt.volume")}</label>${slider(s)}</div>
      ${renderClip(s,"notification")}${renderClip(s,"ring")}
    </section>
    <section class="settings-section nt-preferences">
      <h3 class="nt-clip-heading">${t("nt.events")}<small data-sound-set></small></h3>
      ${groupNames.filter(group => group !== "calls").map(group => renderGroup(s, group)).join("")}
      ${renderQuietChannels(s)}
    </section>
    <section class="settings-section nt-preferences nt-desktop">
      <h3>${t("nt.desktop.title")}</h3>
      <label class="settings-check">
        <input type="checkbox" id="notif-desktop" ${s.desktopEnabled ? "checked" : ""}>
        <span>${t("nt.desktop.toggle")}</span>
      </label>
      ${s.desktopEnabled ? `<div class="nt-permission">${renderPermission()}</div>` : ""}
      <label class="settings-check">
        <input type="checkbox" id="notif-mute-everyone" ${s.muteEveryone ? "checked" : ""}>
        <span>${t("nt.suppress.everyone")}</span>
      </label>
    </section>`;
}

function sample(button: HTMLButtonElement) {
  const playing = button.hasAttribute("data-playing");
  stopAlertPreview();
  if (playing) return;
  const event = button.dataset.preview as AlertEvent;
  function paint(active: boolean) {
    button.toggleAttribute("data-playing", active);
    button.innerHTML = icon(active ? "pause" : "play", { size: 15 });
    button.title = t(active ? "nt.sound.stop" : "nt.sound.test");
    button.setAttribute("aria-label", button.title + " · " + t("nt.event." + event));
  }
  paint(true);
  const observer = new MutationObserver(() => { if (!button.isConnected) stopAlertPreview(); });
  observer.observe(uiContext.rootEl, { childList: true, subtree: true });
  previewAlert(event, () => { observer.disconnect(); paint(false); });
}

function showSoundSet(s: NotificationSettings) {
  const root = uiContext.rootEl;
  const name = t("nt.style.link", {name:t("nt.style." + s.style)});
  for (const badge of root.querySelectorAll<HTMLElement>("[data-sound-set]")) {
    if (badge.textContent !== name) badge.textContent = name;
  }
  for (const clip of root.querySelectorAll<HTMLElement>(".nt-clip")) {
    const key = clip.dataset.clip as "sound" | "ringtone";
    const kind = soundSets[s.style][key];
    const reset = clip.querySelector<HTMLButtonElement>(".nt-reset")!;
    const source = clip.querySelector<HTMLElement>("[data-sound-set]")!;
    source.hidden = s[key] !== kind;
    reset.hidden = !source.hidden;
    const text = reset.querySelector("span")!;
    const label = t("nt.style.restore", {name:t((key === "sound" ? "sound." : "nt.ring.") + kind)});
    if (text.textContent !== label) text.textContent = label;
    const select = clip.querySelector("select")!;
    if (select.value !== s[key]) {
      select.value = s[key];
      // Sync the visible listbox too. The setting is already committed, so
      // neither an extra save nor a second preview is dispatched below.
      select.dispatchEvent(new Event("change"));
    }
  }
}

function updateVolume(input: HTMLInputElement) {
  const group = input.dataset.groupVolume as SoundGroup | undefined;
  const volume = Number(input.value) / 100;
  if (group) updateNotificationSettings({ groupVolumes: { ...getNotificationSettings().groupVolumes, [group]: volume } });
  else updateNotificationSettings({ volume });
  input.setAttribute("aria-valuetext", input.value + "%");
  const value = uiContext.rootEl.querySelector("#" + input.id + "-val");
  if (value) value.textContent = input.value + "%";
}

function quietChannel(id: string, muted: boolean) {
  if (!id) return;
  const quiet = new Set(getNotificationSettings().quietChannels);
  if (muted) quiet.add(id); else quiet.delete(id);
  updateNotificationSettings({ quietChannels: [...quiet] });
  render();
}

async function askPermission() {
  if (permissionPending) return;
  permissionPending = true;
  render();
  try { await requestBrowserNotificationPermission(); }
  finally { permissionPending = false; permissionLoaded = true; render(); }
}

export function attachSettingsNotificationsHandlers(): void {
  if (uiContext.state.modal !== "settings" || uiContext.state.settings.tab !== "notifications") return;
  const root = uiContext.rootEl;
  showSoundSet(getNotificationSettings());
  for (const input of root.querySelectorAll<HTMLInputElement>("#notif-volume,[data-group-volume]")) {
    bindEvent(input, "input", () => updateVolume(input), "notif-volume");
  }
  for (const input of root.querySelectorAll<HTMLInputElement>('[name="notif-style"]')) {
    bindEvent(input, "change", () => {
      const style = soundStyles.find(k => k === input.value);
      if (!style || !input.checked) return;
      showSoundSet(applySoundSet(style));
      sample(root.querySelector<HTMLButtonElement>("#notif-sound-test")!);
    }, "notif-style");
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-sound-group]")) {
    bindEvent(button, "click", () => {
      const expanded = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(expanded));
      root.querySelector<HTMLElement>("#" + button.getAttribute("aria-controls"))!.hidden = !expanded;
    }, "notif-group");
  }
  for (const input of root.querySelectorAll<HTMLInputElement>("[data-alert-event]")) {
    bindEvent(input, "change", () => {
      const event = input.dataset.alertEvent as AlertEvent;
      const disabled = new Set(getNotificationSettings().disabledEvents);
      if (input.checked) disabled.delete(event); else disabled.add(event);
      updateNotificationSettings({ disabledEvents: [...disabled] });
      const group = input.closest(".nt-group")!;
      const count = group.querySelectorAll("[data-alert-event]:checked").length;
      group.querySelector("[data-enabled-count]")!.textContent = String(count);
    }, "notif-event");
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>(".nt-preview")) {
    bindEvent(button, "click", () => sample(button), "notif-preview");
  }
  for (const input of root.querySelectorAll<HTMLInputElement>("[data-audio-file]")) {
    const slot = input.dataset.audioFile === "ring" ? "ring" : "notification";
    bindEvent(input, "change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      input.disabled = true;
      stopAlertPreview();
      try { await importAlert(slot, file); render(); }
      catch {
        const error = root.querySelector(`[data-audio-error="${slot}"]`);
        if (error) error.textContent = t("nt.file.error");
      } finally { input.disabled = false; input.value = ""; }
    }, "alert-file-" + slot);
  }
  for (const input of root.querySelectorAll<HTMLSelectElement>("#notif-sound-kind,#notif-ring-kind")) {
    const key = input.id === "notif-ring-kind" ? "ringtone" : "sound";
    const clip = input.closest(".nt-clip")!;
    bindEvent(clip.querySelector(".nt-reset"), "click", () => {
      input.value = soundSets[getNotificationSettings().style][key];
      input.dispatchEvent(new Event("change"));
      (clip.querySelector<HTMLElement>(".listbox-trigger") ?? input).focus({preventScroll:true});
    }, "notif-restore");
    bindEvent(input, "change", () => {
      if (input.value === getNotificationSettings()[key]) return;
      if (key === "ringtone") updateNotificationSettings({ringtone: input.value as Ringtone});
      else updateNotificationSettings({sound: input.value as NotificationSoundKind});
      showSoundSet(getNotificationSettings());
      stopAlertPreview();
      sample(clip.querySelector<HTMLButtonElement>(".nt-preview")!);
    }, "notif-clip");
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-enable-channel]")) {
    bindEvent(button, "click", () => quietChannel(button.dataset.enableChannel!, false), "notif-unmute-channel");
  }
  bindEvent(root.querySelector("#notif-quiet"), "change", e => {
    quietChannel((e.currentTarget as HTMLSelectElement).value, true);
  }, "notif-mute-channel");
  bindEvent(root.querySelector("#notif-ring"), "change", e => {
    updateNotificationSettings({ringtoneEnabled:(e.currentTarget as HTMLInputElement).checked});
  }, "notif-ring");
  bindEvent(root.querySelector("#notif-sound"), "change", e => {
    updateNotificationSettings({soundEnabled:(e.currentTarget as HTMLInputElement).checked});
  }, "notif-sound");
  bindEvent(root.querySelector("#notif-mute-everyone"), "change", e => {
    updateNotificationSettings({muteEveryone:(e.currentTarget as HTMLInputElement).checked});
  }, "notif-mute-everyone");
  bindEvent(root.querySelector("#notif-desktop"), "change", async e => {
    const enabled = (e.currentTarget as HTMLInputElement).checked;
    updateNotificationSettings({desktopEnabled: enabled});
    if (enabled) await askPermission();
    else render();
  }, "notif-desktop");
  bindEvent(root.querySelector("#notif-request-permission"), "click", askPermission, "notif-permission");
}
