import { t } from "../i18n";
import { icon, type IconName } from "../icons";
import { uiContext } from "../state";
import type { SettingsTab, SettingsTabDef, SettingsTabGroup } from "../types";
import { escapeHtml } from "../util/html";
import { findSettingsTab, settingsTabGroups } from "./activity";
import { renderSettingsAccountTab, renderSettingsProfileTab } from "./profileSettings";
import { renderSettingsAppearanceTab } from "./settingsAppearance";
import { renderSettingsHotkeysTab } from "./settingsHotkeys";
import { renderSettingsLanguageTab } from "./settingsLanguage";
import { renderSettingsNotificationsTab } from "./settingsNotifications";
import { renderSettingsPrivacyTab } from "./settingsPrivacy";
import { renderSettingsServerTab } from "./settingsServer";
import { renderAccountIdentity } from "./shell";
import { renderSettingsVoiceTab } from "./voiceSettings";

const tabIcons: Record<SettingsTab, IconName> = {
  profile: "person", account: "shield", voice: "mic", notifications: "bell",
  hotkeys: "keyboard", language: "globe", appearance: "palette", server: "server",
};

export function renderSettingsModal(): string {
  const me = uiContext.state.me;
  if (!me) return "";
  const activeTab = uiContext.state.settings.tab;
  const activeDef = findSettingsTab(activeTab);

  const sidebar = `
    <aside class="settings-sidebar">
      <button class="settings-user" data-settings-tab="profile" data-tooltip="${t("profile.openTooltip")}">
        ${renderAccountIdentity(me.id, "settings")}
      </button>
      <div class="settings-search-wrap">
        ${icon("search", { size: 15 })}
        <input id="settings-search" class="settings-search" type="text"
               aria-label="${escapeHtml(t("settings.search"))}"
               placeholder="${escapeHtml(t("settings.search"))}"
               value="${escapeHtml(uiContext.state.settings.search)}"
               autocomplete="off" spellcheck="false" />
        <div id="settings-search-results" class="settings-search-results" hidden></div>
      </div>
      <nav class="settings-nav" aria-label="${t("settings.a11y")}">
        ${settingsTabGroups().map(renderSettingsGroup).join("")}
      </nav>
      <button type="button" id="settings-logout-btn" class="settings-logout">
        ${icon("log-out", { size: 16 })} <span>${escapeHtml(t("settings.logout"))}</span>
      </button>
    </aside>
  `;

  const content = `
    <section class="settings-content">
      <header class="settings-content-header">
        <h2 id="settings-heading">${escapeHtml(activeDef.label)}</h2>
        <button class="ghost settings-close" data-modal-close aria-label="${t("common.close")}">${icon("x", { size: 20 })}</button>
      </header>
      <div class="settings-content-body">
        <div class="settings-content-inner" id="settings-pane-${activeTab}" data-settings-page="${activeTab}">
          ${renderSettingsTabContent(activeTab)}
        </div>
      </div>
    </section>
  `;

  return `
    <div class="settings-modal" data-modal-close role="dialog" aria-labelledby="settings-heading">
      ${sidebar}
      ${content}
    </div>
  `;
}

export function renderSettingsGroup(group: SettingsTabGroup): string {
  return `
    <div class="settings-group">
      <div class="settings-group-title">${escapeHtml(group.title)}</div>
      ${group.tabs.map(renderSettingsTabButton).join("")}
    </div>
  `;
}

export function renderSettingsTabButton(tab: SettingsTabDef): string {
  const active = uiContext.state.settings.tab === tab.id ? " active" : "";
  return `
    <button class="settings-tab${active}" data-settings-tab="${tab.id}" aria-label="${escapeHtml(tab.label)}"${active ? ' aria-current="page"' : ""}>
      ${icon(tabIcons[tab.id], {size: 17})}<span>${escapeHtml(tab.label)}</span>
    </button>
  `;
}

export function renderSettingsTabContent(tab: SettingsTab): string {
  if (tab === "profile") return renderSettingsProfileTab();
  if (tab === "voice") return renderSettingsVoiceTab();
  if (tab === "hotkeys") return renderSettingsHotkeysTab();
  if (tab === "appearance") return renderSettingsAppearanceTab();
  if (tab === "notifications") return renderSettingsNotificationsTab();
  if (tab === "account") return renderSettingsAccountTab() + renderSettingsPrivacyTab();
  if (tab === "language") return renderSettingsLanguageTab();
  return renderSettingsServerTab();
}
