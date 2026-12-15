import { describeError } from "../errors";
import { patchChildren } from "../dom";
import { t } from "../i18n";
import { icon, type IconName } from "../icons";
import { uiContext } from "../state";
import { systemMessageText } from "../systemMessage";
import type {
  AuditEntry,
  SearchHit,
  SettingsSearchEntry,
  SettingsTab,
  SettingsTabDef,
  SettingsTabGroup,
} from "../types";
import { formatDate } from "../util/dateFormat";
import { formatTime, formatTimeSmart, formatTimeSmartShort } from "../util/format";
import { escapeHtml } from "../util/html";
import { authorColorStyle, describeAuditEntry, describePeer } from "./callView";
import { setTransientStatus } from "./helpers";
import { hydrateMedia } from "./media";
import { renderBody } from "./messageView";
import { resolveAuthorAppearance } from "./profileAppearance";
import { renderAvatar } from "./shell";
import "./activityPanels.css";

function panelHeading(panel: "search" | "audit", workspace: string): string {
  return `<header class="activity-heading">
    <h3 id="${panel}-title">${t(panel === "search" ? "modal.search" : "modal.audit")}</h3>
    <span class="activity-workspace">${escapeHtml(workspace)}</span>
    <button type="button" class="ghost activity-close" data-modal-close aria-label="${t("common.close")}">${icon("x", { size: 17 })}</button>
  </header>`;
}

function panelState(glyph: IconName, message: string, retry?: "pins" | "search" | "audit"): string {
  return `<div class="activity-state" role="${retry ? "alert" : "status"}">
    ${icon(glyph, { size: 23 })}
    <span>${escapeHtml(message)}</span>
    ${retry ? `<button type="button" class="ghost" id="${retry}-retry">${icon("retry", { size: 14 })}${t("common.retry")}</button>` : ""}
  </div>`;
}

function previewAvatar(authorId: string, name: string): string {
  return renderAvatar({
    avatarMediaId: resolveAuthorAppearance(authorId).avatarMediaId,
    fallbackText: name,
    sizePx: 30,
  });
}

function activityTime(date: string, short = false): string {
  const relative = short ? formatTimeSmartShort(date) : formatTimeSmart(date);
  return `<time datetime="${escapeHtml(date)}" data-tooltip="${escapeHtml(formatTime(date))}">${escapeHtml(relative)}</time>`;
}

export function renderPinsPopup(): string {
  const { channelPins: pins, channelPinsLoading, channelPinsError } = uiContext.state;
  const content = () => {
    if (channelPinsLoading) return panelState("clock", t("common.loading"));
    if (channelPinsError) return panelState("pin", channelPinsError, "pins");
    if (!pins.length) return panelState("pin", t("pins.empty"));
    return pins.map(m => {
      const author = describePeer(m.authorId);
      const body = systemMessageText(m);
      const preview = body
        ? renderBody(body.length > 180 ? body.slice(0, 180) + "…" : body, m.mentionEveryone)
        : m.attachments?.length
          ? `<em>${t("chat.ui.filesCount", { count: m.attachments.length })}</em>`
          : `<em>${t("chat.ui.empty")}</em>`;
      return `<div class="pin-row activity-row" data-pin-jump="${escapeHtml(m.id)}" data-row-id="pin-${escapeHtml(m.id)}" tabindex="0" role="button">
        ${previewAvatar(m.authorId, author)}
        <div class="activity-preview">
          <div class="activity-byline">
            <strong class="pin-row-author"${authorColorStyle(m.authorId)}>${escapeHtml(author)}</strong>
            ${activityTime(m.pinnedAt ?? m.createdAt)}
          </div>
          <div class="pin-row-body activity-text">${preview}</div>
        </div>
      </div>`;
    }).join("");
  };
  return `<div class="pins-popup activity-pins" id="channel-pins" role="dialog" aria-labelledby="pins-title">
    <header class="activity-heading">
      <h3 id="pins-title">${t("header.pins")}</h3>
      <span class="activity-count"${pins.length ? "" : " hidden"}>${pins.length}</span>
      <button type="button" id="pins-close" class="ghost activity-close" aria-label="${t("common.close")}">${icon("x", { size: 16 })}</button>
    </header>
    <div class="pins-popup-list">${content()}</div>
  </div>`;
}

export function renderSearchModal(): string {
  const ws = uiContext.state.workspaces.find(w => w.id === uiContext.state.selectedWorkspaceId);
  if (!ws) return "";
  const { query } = uiContext.state.search;
  return `<div class="modal-backdrop" data-modal-close>
    <div class="modal activity-modal search-modal" role="dialog" aria-modal="true" aria-labelledby="search-title">
      ${panelHeading("search", ws.name)}
      <div class="activity-field activity-search-box">
        ${icon("search", { size: 17 })}
        <input id="search-input" type="text" autocomplete="off" aria-label="${t("search.placeholder")}"
          placeholder="${t("search.placeholder")}" value="${escapeHtml(query)}" aria-controls="search-content" />
        <button type="button" id="search-clear" class="ghost activity-close" aria-label="${t("activity.clearSearch")}"${query ? "" : " hidden"}>${icon("x", { size: 15 })}</button>
      </div>
      <div id="search-content">${renderSearchResults()}</div>
    </div>
  </div>`;
}

function renderSearchResults(): string {
  const { query, loading, hits, error } = uiContext.state.search;
  if (error) return panelState("search", error, "search");
  if (loading) return panelState("clock", t("search.searching"));
  if ([...query.trim()].length < 2) return panelState("search", t("search.minchars"));
  if (!hits.length) return panelState("search", t("search.none"));
  return `<div class="activity-caption" role="status">${t("activity.results", { count: hits.length })}</div>
    <ul class="search-results">${hits.map(renderSearchHit).join("")}</ul>`;
}

export function refreshSearchResults(): void {
  const content = uiContext.rootEl.querySelector<HTMLElement>("#search-content");
  if (!content) return;
  const clear = uiContext.rootEl.querySelector<HTMLButtonElement>("#search-clear");
  if (clear) clear.hidden = !uiContext.state.search.query;
  patchChildren(content, renderSearchResults());
  if (uiContext.state.search.hits.length) hydrateMedia(content);
}

export function renderSearchHit(hit: SearchHit): string {
  const author = describePeer(hit.authorId);
  // Only restore ts_headline markers after escaping the entire message.
  const highlighted = escapeHtml(hit.highlight || hit.body)
    .replace(/⟨MARK⟩/g, '<mark class="search-mark">')
    .replace(/⟨\/MARK⟩/g, "</mark>");
  return `<li data-row-id="search-${escapeHtml(hit.id)}">
    <button type="button" class="search-hit activity-row" data-hit-id="${escapeHtml(hit.id)}" data-hit-channel="${escapeHtml(hit.channelId)}">
      ${previewAvatar(hit.authorId, author)}
      <span class="activity-preview">
        <span class="activity-byline">
          <strong class="search-hit-author"${authorColorStyle(hit.authorId)}>${escapeHtml(author)}</strong>
          <span class="search-hit-channel">#${escapeHtml(hit.channelName)}</span>
          ${activityTime(hit.createdAt)}
        </span>
        <span class="search-hit-body activity-text">${highlighted}</span>
      </span>
    </button>
  </li>`;
}

export function renderAuditModal(): string {
  const ws = uiContext.state.workspaces.find(w => w.id === uiContext.state.selectedWorkspaceId);
  if (!ws) return "";
  return `<div class="modal-backdrop" data-modal-close>
    <div class="modal activity-modal audit-modal" role="dialog" aria-modal="true" aria-labelledby="audit-title">
      ${panelHeading("audit", ws.name)}
      ${renderAuditFilter()}
      <div id="audit-content">${renderAuditResults()}</div>
    </div>
  </div>`;
}

function eventIcon(action: string): IconName {
  if (action.endsWith(".deleted")) return "trash";
  if (action.endsWith(".pinned")) return "pin";
  if (action.endsWith(".unpinned")) return "pin-off";
  if (action.startsWith("voice.")) return "mic";
  if (action.startsWith("role.")) return "shield";
  if (action === "user.created") return "user-plus";
  if (action.startsWith("user.")) return "person";
  if (action.startsWith("invite.")) return "mail";
  if (action.endsWith(".created")) return "plus";
  if (action.endsWith(".updated")) return "pencil";
  return "scroll";
}

function renderAuditEntries(entries: AuditEntry[]): string {
  let day = "";
  return `<ul class="audit-list">${entries.map(entry => {
    const d = describeAuditEntry(entry);
    const date = new Date(entry.createdAt);
    const label = Number.isFinite(date.getTime()) ? formatDate(date, { day: "numeric", month: "long", year: "numeric" }) : "";
    const divider = label !== day ? `<li class="activity-caption">${escapeHtml(label)}</li>` : "";
    day = label;
    const verb = d.raw
      ? `<span data-tooltip="${escapeHtml(d.verb)}">${t("audit.performedAnAction")}</span>`
      : escapeHtml(d.verb);
    return `${divider}<li class="activity-event" data-row-id="audit-${escapeHtml(entry.id)}">
      <span class="activity-event-icon">${icon(eventIcon(entry.action), { size: 15 })}</span>
      <div class="activity-event-body">
        <strong class="audit-actor">${escapeHtml(d.actor)}</strong>
        <span class="audit-verb">${verb}</span>
        ${d.target ? `<span class="audit-target">${escapeHtml(d.target)}</span>` : ""}
      </div>
      ${activityTime(entry.createdAt, true)}
    </li>`;
  }).join("")}</ul>`;
}

function renderAuditResults(): string {
  const { auditEntries, auditError, auditFilter: f, auditLoading, auditExport } = uiContext.state;
  if (auditLoading) return panelState("clock", t("common.loading"));
  if (auditError) return panelState("scroll", auditError, "audit");
  const invalid = f.from && f.to && f.from > f.to;
  const filtered = invalid ? [] : applyAuditFilter(auditEntries);
  const empty = invalid ? t("audit.invalidDates")
    : t(auditEntries.length ? "audit.noEventsMatchTheseFilters" : "audit.noEventsYet");
  const count = hasAuditFilter()
    ? t("audit.count", { count: filtered.length, total: auditEntries.length })
    : t("audit.recentCount", { count: filtered.length });
  const status = auditExport?.pending ? t("audit.requestingFullExport") : auditExport?.error || count;
  return `${filtered.length ? renderAuditEntries(filtered) : panelState("scroll", empty)}
    <footer class="activity-footer">
      <span role="${auditExport?.error ? "alert" : "status"}">${escapeHtml(status)}</span>
      <button id="audit-export-full" type="button" class="ghost" data-tooltip="${t("audit.fullExportHint")}" aria-description="${t("audit.fullExportHint")}"${invalid || auditExport?.pending ? " disabled" : ""}>${t("audit.fullExport")}</button>
      <button id="audit-export-csv" type="button" class="primary" data-tooltip="${t("audit.exportVisibleHint")}"${filtered.length ? "" : " disabled"}>${icon("download", { size: 15 })}${t("audit.exportCsv")}</button>
    </footer>`;
}

export function refreshAuditResults(resetScroll = true): void {
  const content = uiContext.rootEl.querySelector<HTMLElement>("#audit-content");
  if (!content) return;
  const reset = uiContext.rootEl.querySelector<HTMLButtonElement>("#audit-filter-clear");
  if (reset) reset.disabled = !hasAuditFilter();
  patchChildren(content, renderAuditResults());
  const list = content.querySelector(".audit-list");
  if (resetScroll && list) list.scrollTop = 0;
}

function hasAuditFilter(): boolean {
  const f = uiContext.state.auditFilter;
  return !!(f.action || f.targetType || f.actor || f.from || f.to);
}

const auditTargetTypes: Record<string, string> = {
  user: "modal.members", workspace: "admin.workspaces", server: "setup.server",
  channel: "hk.cat.channels", channel_member: "audit.channelMembers", message: "hk.cat.messages",
  role: "modal.roles", category: "audit.categories", invite: "modal.invites", server_settings: "audit.serverSettings",
};

function auditTargetTypeLabel(type: string): string {
  return t(auditTargetTypes[type] ?? "audit.otherObjects");
}

export function renderAuditFilter(): string {
  const f = uiContext.state.auditFilter;
  const opts = Object.entries(uiContext.AUDIT_ACTION_INFO)
    .map(
      ([code, info]) =>
        `<option value="${escapeHtml(code)}"${f.action === code ? " selected" : ""}>${escapeHtml(t(info.labelKey))}</option>`,
    )
    .join("");
  // I.12(b): targetType-фильтр. Собираем уникальные значения из текущих
  // entries (а не из захардкоженного списка) — список actions со временем
  // меняется, не хочется забыть обновить.
  const targetTypes = Array.from(
    new Set(
      uiContext.state.auditEntries.map((e) => e.targetType).filter(Boolean),
    ),
  ).sort();
  const targetOpts = targetTypes
    .map(
      (type) =>
        `<option value="${escapeHtml(type)}"${f.targetType === type ? " selected" : ""}>${escapeHtml(auditTargetTypeLabel(type))}</option>`,
    )
    .join("");
  return `<div class="activity-filters">
    <div class="activity-field">
      ${icon("person", { size: 15 })}
      <input id="audit-filter-actor" type="text" autocomplete="off" placeholder="${t("audit.author")}" aria-label="${t("audit.author")}" value="${escapeHtml(f.actor)}" />
    </div>
    <select id="audit-filter-action" class="listbox" aria-label="${t("audit.action")}">
      <option value=""${!f.action ? " selected" : ""}>${t("audit.allEvents")}</option>
      ${opts}
    </select>
    <select id="audit-filter-target" class="listbox" aria-label="${t("audit.objectType")}">
      <option value=""${!f.targetType ? " selected" : ""}>${t("audit.allObjectTypes")}</option>
      ${targetOpts}
    </select>
    <div class="activity-period" role="group" aria-label="${t("audit.period")}">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7.5 3v4M16.5 3v4M3 10h18"/>
      </svg>
      <input id="audit-filter-from" type="date" aria-label="${t("audit.date.from")}" data-empty-label="${t("audit.start")}" value="${escapeHtml(f.from)}" />
      <span aria-hidden="true">→</span>
      <input id="audit-filter-to" type="date" aria-label="${t("audit.date.to")}" data-empty-label="${t("audit.end")}" value="${escapeHtml(f.to)}" />
    </div>
    <button id="audit-filter-clear" type="button" class="ghost" aria-label="${t("audit.reset")}" data-tooltip="${t("audit.reset")}"${hasAuditFilter() ? "" : " disabled"}>${icon("retry", { size: 16 })}</button>
  </div>`;
}

export function applyAuditFilter(entries: AuditEntry[]): AuditEntry[] {
  const f = uiContext.state.auditFilter;
  const actorQ = f.actor.trim().toLowerCase();
  // I.12: from = начало дня в локальной TZ; to = конец дня (включительно).
  // Сравниваем createdAt как `new Date(...)`-таймстампы.
  const fromTs = f.from ? new Date(`${f.from}T00:00:00`).getTime() : null;
  const toTs = f.to ? new Date(`${f.to}T23:59:59.999`).getTime() : null;
  if (!f.action && !f.targetType && !actorQ && fromTs === null && toTs === null)
    return entries;
  return entries.filter((e) => {
    if (f.action && e.action !== f.action) return false;
    if (f.targetType && e.targetType !== f.targetType) return false;
    if (actorQ) {
      const actorName = e.actorId
        ? describePeer(e.actorId).toLowerCase()
        : t("audit.system").toLowerCase();
      if (!actorName.includes(actorQ)) return false;
    }
    if (fromTs !== null || toTs !== null) {
      const ts = new Date(e.createdAt).getTime();
      if (fromTs !== null && ts < fromTs) return false;
      if (toTs !== null && ts > toTs) return false;
    }
    return true;
  });
}

// I.12: CSV-экспорт отфильтрованных записей. RFC 4180-совместимый escape —
// каждое поле в кавычках, внутренние `"` дублируются. Excel понимает
// UTF-8 BOM для русских заголовков. Filename — `audit-<slug>-<YYYY-MM-DD>.csv`.
export function exportAuditCsv(): void {
  const ws = uiContext.state.workspaces.find(
    (w) => w.id === uiContext.state.selectedWorkspaceId,
  );
  if (!ws) return;
  const rows = applyAuditFilter(uiContext.state.auditEntries);
  if (rows.length === 0) {
    setTransientStatus(t("audit.noMatchingEntriesToExport"));
    return;
  }
  const header = [
    t("audit.dateIso"),
    t("audit.author"),
    t("audit.action"),
    t("audit.objectType"),
    t("audit.objectId"),
  ];
  const escape = (v: string): string => `"${v.replace(/"/g, '""')}"`;
  const lines = [header.map(escape).join(",")];
  for (const e of rows) {
    const actor = e.actorId ? describePeer(e.actorId) : t("audit.system");
    const info =
      uiContext.AUDIT_ACTION_INFO[
        e.action as keyof typeof uiContext.AUDIT_ACTION_INFO
      ];
    const action = info ? t(info.labelKey) : e.action;
    lines.push(
      [e.createdAt, actor, action, auditTargetTypeLabel(e.targetType), e.targetId]
        .map(escape)
        .join(","),
    );
  }
  const csv = "﻿" + lines.join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const today = new Date().toISOString().slice(0, 10);
  const slug = (ws.slug || ws.name || "workspace").replace(
    /[^a-z0-9_-]+/gi,
    "-",
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `audit-${slug}-${today}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  setTransientStatus(t("audit.eventsDownloaded", { count: rows.length }));
}

// I.12(a): полный экспорт через server-side endpoint. В отличие от
// exportAuditCsv (рендерит то что лежит в state.auditEntries, ≤200 записей,
// с ru-labels), это идёт за всеми записями под фильтр (период/код/тип) —
// сервер стримит CSV напрямую с UTF-8 BOM. На выходе action-коды без
// перевода — стабильный формат для архива/импорта в BI.
export async function exportAuditCsvFromServer(): Promise<void> {
  const ws = uiContext.state.workspaces.find(
    (w) => w.id === uiContext.state.selectedWorkspaceId,
  );
  const { state } = uiContext;
  if (!ws || state.auditExport?.pending) return;
  const f = state.auditFilter;
  const params = new URLSearchParams();
  if (f.from) params.set("from", f.from);
  if (f.to) params.set("to", f.to);
  if (f.action) params.set("action", f.action);
  if (f.targetType) params.set("targetType", f.targetType);
  const qs = params.toString();
  const path = `/api/v1/workspaces/${ws.id}/audit/export${qs ? `?${qs}` : ""}`;
  const request: NonNullable<typeof state.auditExport> = { pending: true };
  state.auditExport = request;
  refreshAuditResults(false);
  try {
    const blob = await uiContext.httpClient.getBlob(path);
    if (uiContext.state !== state || state.selectedWorkspaceId !== ws.id) return;
    const url = URL.createObjectURL(blob);
    const today = new Date().toISOString().slice(0, 10);
    const slug = (ws.slug || ws.name || "workspace").replace(
      /[^a-z0-9_-]+/gi,
      "-",
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-${slug}-${today}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setTransientStatus(t("audit.fullExportDownloaded"));
  } catch (err) {
    request.error = describeError(err);
  } finally {
    request.pending = false;
    if (state.auditExport === request && uiContext.state === state && state.modal === "audit") {
      refreshAuditResults(false);
    }
  }
}

// I.7: списки локализуются через t() — пересоздаём при каждом рендере,
// чтобы смена locale в settings.language применялась мгновенно.
export function settingsTabGroups(): SettingsTabGroup[] {
  return [
    {
      title: t("settings.group.account"),
      tabs: [
        { id: "profile", label: t("settings.tab.profile") },
        { id: "account", label: t("settings.tab.account") },
      ],
    },
    {
      title: t("settings.group.interact"),
      tabs: [
        { id: "voice", label: t("settings.tab.voice") },
        { id: "notifications", label: t("settings.tab.notifications") },
        { id: "hotkeys", label: t("settings.tab.hotkeys") },
        { id: "language", label: t("settings.tab.language") },
      ],
    },
    {
      title: t("settings.group.app"),
      tabs: [
        { id: "appearance", label: t("settings.tab.appearance") },
        { id: "server", label: t("settings.tab.server") },
      ],
    },
  ];
}

// Wave 6: функция, а не const — label'ы должны совпадать с переведёнными
// h3-заголовками секций (по ним работает scrollIntoView после перехода).
export function settingsSearchIndex(): SettingsSearchEntry[] {
  return [
    {
      tab: "profile",
      label: t("settings.tab.profile"),
      keywords: [
        "аватар",
        "имя",
        "никнейм",
        "биография",
        "баннер",
        "avatar",
        "bio",
        "banner",
      ],
    },
    {
      tab: "profile",
      label: t("ps.title"),
      keywords: ["карточка", "стиль", "рамка", "эффекты", "бейдж", "style", "frame", "card", "badge", "effect"],
    },
    {
      tab: "profile",
      label: t("pw.title"),
      keywords: ["виджет", "ссылки", "widgets", "links"],
    },
    {
      tab: "account",
      label: t("settings.tab.account"),
      keywords: ["почта", "пароль", "конфиденциальность", "password", "email", "privacy"],
    },
    {
      tab: "voice",
      label: t("vs.voice.title"),
      keywords: [
        "микрофон",
        "громкость",
        "вход",
        "audio",
        "input",
        "microphone",
      ],
    },
    {
      tab: "voice",
      label: t("vs.cam.title"),
      keywords: ["видео", "разрешение", "720p", "1080p", "webcam", "video"],
    },
    {
      tab: "voice",
      label: t("vs.ss.title"),
      keywords: ["демонстрация", "показ экрана", "захват", "кодек", "качество", "автопросмотр", "screen", "stream", "codec", "quality", "vp9", "h264", "vp8", "1440p", "4k"],
    },
    {
      tab: "voice",
      label: t("vs.ss.stats"),
      keywords: ["статистика", "потери", "задержка", "stats", "diagnostics", "битрейт", "fps"],
    },
    {
      tab: "voice",
      label: t("vs.ptt.title"),
      keywords: ["ptt", "рация", "зажать", "talkie", "push"],
    },
    {
      tab: "voice",
      label: t("vs.denoise.title"),
      keywords: ["denoiser", "cirvo", "ns", "noise", "шум"],
    },
    {
      tab: "voice",
      label: t("vs.advanced.title"),
      keywords: ["ec", "agc", "эхо", "autogain", "усиление", "echo"],
    },
    {
      tab: "hotkeys",
      label: t("hk.cat.voice"),
      keywords: ["mute", "deafen", "горячие клавиши", "хоткей", "shortcut"],
    },
    {
      tab: "hotkeys",
      label: t("hk.cat.channels"),
      keywords: ["unread", "переход", "пометить прочитанным", "alt"],
    },
    {
      tab: "hotkeys",
      label: t("hk.cat.messages"),
      keywords: ["редактировать", "edit"],
    },
    {
      tab: "hotkeys",
      label: t("hk.cat.general"),
      keywords: ["quick switcher", "поиск", "ctrl k", "ctrl f"],
    },
    {
      tab: "account",
      label: t("pv.sessions.title"),
      keywords: ["сессии", "sessions", "устройства", "devices", "logout"],
    },
    {
      tab: "account",
      label: t("pv.logoutall.title"),
      keywords: ["logout", "logout-all", "revoke"],
    },
    {
      tab: "notifications",
      label: t("nt.desktop.title"),
      keywords: ["desktop", "popup", "разрешение", "permission"],
    },
    {
      tab: "notifications",
      label: t("nt.sound.title"),
      keywords: ["sound", "beep", "звук", "тишина"],
    },
    {
      tab: "notifications",
      label: t("nt.suppress.title"),
      keywords: ["everyone", "here", "mute", "глушить"],
    },
    {
      tab: "appearance",
      label: t("ap.theme.title"),
      keywords: ["dark", "light", "тёмная", "светлая", "auto", "стиль", "обои", "фон", "wallpaper", "background", "theme", "style", "набор"],
    },
    {
      tab: "appearance",
      label: t("ap.appearanceLayout"),
      keywords: ["размытие", "стекло", "плотность", "скругление", "прозрачность", "панели", "glass", "radius", "blur", "opacity"],
    },
    {
      tab: "appearance",
      label: t("ap.accent.title"),
      keywords: ["accent", "color", "цвет"],
    },
    {
      tab: "appearance",
      label: t("ap.density.title"),
      keywords: ["density", "cozy", "compact", "уютная", "компактная"],
    },
    {
      tab: "profile",
      label: t("ap.voiceTiles"),
      keywords: ["голос", "звонок", "карточка", "баннер", "voice", "call", "tiles", "banner"],
    },
    {
      tab: "appearance",
      label: t("ap.messages.title"),
      keywords: ["группировка", "role", "цвет ролей", "group"],
    },
    {
      tab: "appearance",
      label: t("ap.gif.title"),
      keywords: ["gif", "apng", "анимация", "hover", "наведение"],
    },
    {
      tab: "language",
      label: t("settings.language.title"),
      keywords: [
        "locale",
        "language",
        "russian",
        "english",
        "ru",
        "en",
        "перевод",
      ],
    },
    {
      tab: "language",
      label: t("settings.timeformat.title"),
      keywords: ["12-часовой", "24-часовой", "am", "pm", "часы", "time format"],
    },
    {
      tab: "server",
      label: t("sv.title"),
      keywords: [
        "адрес",
        "подключение",
        "https",
        "сертификат",
        "address",
        "connection",
        "url",
        "tls",
      ],
    },
  ];
}

export function findSettingsTab(id: SettingsTab): SettingsTabDef {
  for (const group of settingsTabGroups()) {
    const tab = group.tabs.find((t) => t.id === id);
    if (tab) return tab;
  }
  // Не должно случиться — fallback на profile.
  return settingsTabGroups()[0].tabs[0];
}
