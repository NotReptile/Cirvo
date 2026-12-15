import { icon, type IconName } from "../icons";
import { getLocale, intlLocale, t } from "../i18n";
import type { ServerMetrics } from "../types";
import { escapeHtml } from "../util/html";

export function formatBytesLarge(bytes: number | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  const units = getLocale() === "ru" ? ["Б", "КБ", "МБ", "ГБ", "ТБ", "ПБ"] : ["B", "KB", "MB", "GB", "TB", "PB"];
  let unit = 0;
  let amount = bytes;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return `${amount.toLocaleString(intlLocale(), {maximumFractionDigits: 1})}\u00a0${units[unit]}`;
}

function count(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  // Let very long totals wrap between thousands, never through a digit group.
  return value.toLocaleString(intlLocale()).replaceAll("\u00a0", " ").replaceAll(",", ",<wbr>");
}

function metric(glyph: IconName, label: string, value: number, tone: string): string {
  return `<div class="admin-metric-card" data-tone="${tone}">
    <dt class="admin-metric-label"><span class="admin-glyph" aria-hidden="true">${icon(glyph, {size: 19})}</span>${label}</dt>
    <dd class="admin-metric-value"${value >= 100_000_000 ? " data-long" : ""}>${count(value)}</dd>
  </div>`;
}

function storageUsage(m: ServerMetrics): string {
  const size = formatBytesLarge(m.storageBytes);
  const heading = `<h4 id="admin-storage-title">${t("admin.fileStorage")}</h4>
    <div class="admin-storage-count">${t("admin.files")} <bdi>${count(m.mediaObjectCount)}</bdi></div>`;
  if (!Number.isFinite(m.storageQuotaBytes) || m.storageQuotaBytes <= 0 || size === "—") {
    return `<div class="admin-usage">
      <span class="admin-file-emblem" aria-hidden="true">${icon("paperclip",{size: 25})}</span>
      <div class="admin-file-heading">${heading}
        <div><strong>${size}</strong>${m.storageQuotaBytes === 0 ? `<span>${t("admin.noQuota")}</span>` : ""}</div>
      </div>
    </div>`;
  }

  // The quota counts media objects only. Neither the database nor music is included.
  const ratio = m.storageBytes / m.storageQuotaBytes;
  const format = new Intl.NumberFormat(intlLocale(), {style: "percent", maximumFractionDigits: 1});
  // Avoid reporting exactly 0% or 100% just because a boundary value was rounded.
  const percent = ratio > 0 && ratio < .001 ? `< ${format.format(.001)}`
    : ratio > .999 && ratio < 1 ? `> ${format.format(.999)}`
    : ratio > 1 && ratio < 1.001 ? `> ${format.format(1)}`
    : format.format(ratio);
  const level = Math.min(100, ratio * 100);
  const state = ratio >= 1 ? "full" : ratio >= 0.8 ? "high" : "normal";
  const quota = t("admin.quota", {limit: formatBytesLarge(m.storageQuotaBytes)});
  return `<div class="admin-usage" data-quota="${state}" style="--quota-level:${level}%">
    <span class="admin-file-meter" role="meter" aria-label="${t("admin.fileQuota")}"
      aria-valuemin="0" aria-valuemax="100" aria-valuenow="${level}"
      aria-valuetext="${escapeHtml(`${size} ${quota} · ${percent}`)}">
      <b>${escapeHtml(percent)}</b>
    </span>
    <div class="admin-file-heading">${heading}
      <div><strong>${size}</strong><span>${quota}</span></div>
      <span class="admin-usage-track" aria-hidden="true"></span>
    </div>
  </div>`;
}

export function renderServerMetrics(m: ServerMetrics): string {
  // activeSessions24h is a count of DISTINCT users, not devices or total sessions.
  return `<dl class="admin-metric-grid" aria-label="${t("admin.users")}">
      ${metric("users", t("admin.users"), m.userCount, "blue")}
      ${metric("clock", t("admin.activeSessions24h"), m.activeSessions24h, "mint")}
      ${metric("ban", t("admin.bannedCount"), m.bannedUserCount, "amber")}
    </dl>
    <div class="admin-metric-pair">
      <section class="admin-card admin-storage" aria-labelledby="admin-storage-title">
        ${storageUsage(m)}
        <dl class="admin-storage-other">
          <div data-tone="blue">
            <dt>${icon("server", {size:17})}${t("admin.databaseSize")}</dt>
            <dd>${formatBytesLarge(m.databaseSizeBytes)}</dd>
          </div>
          <div data-tone="violet">
            <dt>${icon("music", {size:17})}${t("admin.musicLibrary")}</dt>
            <dd>${m.musicLibraryBytes == null ? `<span>${t("admin.noData")}</span>` : formatBytesLarge(m.musicLibraryBytes)}</dd>
          </div>
        </dl>
        <p class="admin-field-hint">${t("admin.quotaScope")}</p>
      </section>
      <section class="admin-card admin-metric-content" aria-labelledby="admin-stats-title">
        <div class="admin-card-title">${icon("panel", {size:18})}<h4 id="admin-stats-title">${t("admin.serverContent")}</h4></div>
        <dl class="admin-content-stats">
          ${metric("server", t("admin.servers"), m.workspaceCount, "violet")}
          ${metric("channel-text", t("hk.cat.channels"), m.channelCount, "blue")}
          ${metric("channel-forum", t("hk.cat.messages"), m.messageCount, "mint")}
        </dl>
      </section>
    </div>`;
}
