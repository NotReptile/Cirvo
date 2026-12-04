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
      <div class="settings-radio-group" role="radiogroup" aria-labelledby="clock-format">
        <label class="settings-radio">
          <input type="radio" name="settings-time-format" value="auto" ${fmt === "auto" ? "checked" : ""} />
          <span>${escapeHtml(t("settings.timeformat.option.auto"))}</span>
        </label>
        <label class="settings-radio">
          <input type="radio" name="settings-time-format" value="h24" ${fmt === "h24" ? "checked" : ""} />
          <span>${escapeHtml(t("settings.timeformat.option.h24"))}</span>
        </label>
        <label class="settings-radio">
          <input type="radio" name="settings-time-format" value="h12" ${fmt === "h12" ? "checked" : ""} />
          <span>${escapeHtml(t("settings.timeformat.option.h12"))}</span>
        </label>
      </div>
    </section></div>
  `;
}
