import {
  getLocale,
  getTimeFormat,
  hour12Setting,
  intlLocale,
  t,
} from "../i18n";

import { escapeHtml } from "../util/html";

// I.7: «Язык и время». RU/EN селект + radio time-format (auto/12/24).
// Изменения применяются мгновенно: setLocale/setTimeFormat пишут в
// localStorage и дёргают listeners → render() обновляет UI без перезагрузки.
export function renderSettingsLanguageTab(): string {
  const locale = getLocale();
  const fmt = getTimeFormat();
  const sample = new Date();
  // Превью: формат времени с текущей настройкой, чтобы юзер видел эффект.
  const samplePreview = sample.toLocaleTimeString(intlLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: hour12Setting(),
  });
  return `
    <div class="locale-settings"><section class="locale-card">
      <h3><label for="settings-locale">${escapeHtml(t("settings.language.title"))}</label></h3>
      <select id="settings-locale" class="settings-select">
        <option value="ru"${locale === "ru" ? " selected" : ""}>${escapeHtml(t("settings.language.option.ru"))}</option>
        <option value="en"${locale === "en" ? " selected" : ""}>${escapeHtml(t("settings.language.option.en"))}</option>
      </select>
    </section>
    <section class="locale-card">
      <div class="locale-clock"><h3 id="clock-format">${escapeHtml(t("settings.timeformat.title"))}</h3><output>${escapeHtml(samplePreview)}</output></div>
      <select class="settings-select" name="settings-time-format" aria-labelledby="clock-format">
        ${(["auto", "h24", "h12"] as const).map(v => `<option value="${v}" ${fmt === v ? "selected" : ""}>${escapeHtml(t(`settings.timeformat.option.${v}`))}</option>`).join("")}
      </select>
    </section></div>
  `;
}
