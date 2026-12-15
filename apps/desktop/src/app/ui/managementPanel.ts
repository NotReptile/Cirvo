import { bindEvent } from "../dom";
import { t } from "../i18n";
import { icon, type IconName } from "../icons";
import { formatDate } from "../util/dateFormat";
import { escapeHtml } from "../util/html";

type PanelOptions<T extends string> = {
  kind: "workspace" | "channel";
  createdAt: string;
  name: string;
  glyph: string;
  current: T;
  tabs: { id: T; labelKey: string }[];
  icons: Record<T, IconName>;
  busy: boolean;
  body: string;
  error?: string | null;
  footer: string;
};

type HeaderOptions = {
  titleId: string;
  glyph: string;
  name: string;
  caption?: string;
  navigation: string;
  busy: boolean;
};

export function managementHeader({ titleId, glyph, name, caption, navigation, busy }: HeaderOptions): string {
  return `<header class="management-header">
    <div class="management-identity" id="${titleId}">
      <span class="management-glyph" aria-hidden="true">${glyph}</span>
      <div>
        <bdi class="community-title-name" data-tooltip="${escapeHtml(name)}">${escapeHtml(name)}</bdi>
        ${caption ? `<span>${escapeHtml(caption)}</span>` : ""}
      </div>
    </div>
    ${navigation}
    <button type="button" class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}"${busy ? " disabled" : ""}>${icon("x", {size: 18})}</button>
  </header>`;
}

// Deleting a channel or server is a deliberate action on Overview, never
// a destination reached by cycling through the regular pages.
export function managementPanel<T extends string>(options: PanelOptions<T>): string {
  const { kind, current, tabs, busy, name } = options;
  const workspace = kind === "workspace";
  const key = workspace ? "ws" : "cs";
  const classes = workspace ? "ws-settings-modal" : "modal-wide channel-settings-modal ws-settings";
  const label = t(workspace ? "chat.ui.serverSettings" : "channel.channelSettings");
  const title = (tab: typeof tabs[number]) =>
    t(workspace && tab.id === "delete" ? "workspace.deleteWorkspace" : tab.labelKey);
  const pages = tabs.filter(tab => tab.id !== "delete");
  const active = tabs.find(tab => tab.id === current)!;
  const remove = tabs.find(tab => tab.id === "delete");
  const created = new Date(options.createdAt);
  const showActions = current === pages[0]?.id;
  const nav = pages.map(tab => `
    <button type="button" class="ws-settings-tab${tab.id === current ? " active" : ""}"
      data-${key}-tab="${tab.id}" aria-label="${escapeHtml(title(tab))}"
      ${tab.id === current ? 'aria-current="page"' : ""} ${busy ? "disabled" : ""}>
      ${icon(options.icons[tab.id], { size: 16 })}<span>${escapeHtml(title(tab))}</span>
    </button>`).join("");
  const heading = managementHeader({
    titleId: `${key}-title`, glyph: options.glyph, name, caption: label, busy,
    navigation: `<nav class="ws-settings-tabs management-tabs" aria-label="${label}">${nav}</nav>`,
  });
  const actions = showActions ? `<div class="management-overview-footer">
    ${Number.isFinite(created.getTime()) ? `<time class="management-date" datetime="${created.toISOString()}">
      ${icon("clock", {size: 14})}${t("management.created", {date: formatDate(created, {day: "numeric", month: "long", year: "numeric"})})}
    </time>` : ""}
    ${remove ? `<button type="button" data-${key}-tab="delete" class="management-remove" ${busy ? "disabled" : ""}>
      ${icon("trash", {size: 16})}${escapeHtml(title(remove))}
    </button>` : ""}
  </div>` : "";
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal ${classes} community-settings management-dialog" role="dialog" aria-modal="true"
           aria-label="${escapeHtml(`${label} · ${name} · ${title(active)}`)}">
        <canvas class="management-wallpaper" aria-hidden="true" hidden></canvas>
        <div class="ws-settings-shell">
          ${heading}
          <div class="community-content">
            <div class="ws-settings-body" data-${kind}-page="${current}">${options.body}${actions}</div>
            ${options.error ? `<div class="modal-error" role="alert">${escapeHtml(options.error)}</div>` : ""}
            ${options.footer}
          </div>
        </div>
      </div>
    </div>`;
}

export function deletionPanel(kind: PanelOptions<string>["kind"], name: string, value: string, busy: boolean): string {
  const workspace = kind === "workspace";
  const id = workspace ? "ws-settings-delete" : "cs-delete";
  return `<section class="management-confirm">
    <span class="management-confirm-symbol">${icon("trash", {size: 23})}</span>
    <h3>${t(workspace ? "workspace.deleteWorkspace" : "menu.delete_channel")}</h3>
    <p id="${id}-details">${escapeHtml(t(workspace ? "management.deleteServerHint" : "management.deleteChannelHint"))}</p>
    <label class="cc-field">
      <span class="cc-field-label">${t("workspace.enterToConfirm", {name: escapeHtml(name)})}</span>
      <input id="${id}-input" type="text" autocomplete="off" spellcheck="false" aria-describedby="${id}-details"
        value="${escapeHtml(value)}" placeholder="${escapeHtml(name)}" ${busy ? "disabled" : ""}>
    </label>
    <div class="management-confirm-actions">
      <button type="button" class="ghost" data-cancel-removal ${busy ? "disabled" : ""}>${t("common.cancel")}</button>
      <button type="button" id="${id}-btn" class="danger" ${busy || value.trim() !== name ? "disabled" : ""}>
        ${busy ? t("workspace.deleting") : t(workspace ? "workspace.permanentlyDeleteWorkspace" : "management.deleteChannelNow")}
      </button>
    </div>
  </section>`;
}

// Use the original buttons so the usual permissions and draft guards also
// run when switching between pages with a keyboard.
export function bindManagementNavigation(root: ParentNode): void {
  const nav = root.querySelector(".management-dialog .ws-settings-tabs");
  if (!nav) return;
  bindEvent(nav, "keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>(".ws-settings-tab:enabled"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 :
      event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      (index + step + buttons.length) % buttons.length;
    event.preventDefault();
    buttons[next].focus();
    buttons[next].click();
  }, "management-navigation");
}
