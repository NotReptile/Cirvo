import {
  getLocale,
  getTimeFormat,
  hour12Setting,
  intlLocale,
  t,
} from "../i18n";

import { icon } from "../icons";
import { watchForeground } from "../motion";
import { escapeHtml } from "../util/html";

function clockFace(now: Date): string {
  const language = intlLocale();
  const time = now.toLocaleTimeString(language, {
    hour: "2-digit", minute: "2-digit", hour12: hour12Setting(),
  });
  const date = now.toLocaleDateString(language, {
    weekday:"long", day:"numeric", month:"long", year:"numeric",
  });
  const m = now.getMinutes(), h = now.getHours();
  return `<div class="locale-instant">
      <output aria-live="off">${escapeHtml(time)}</output>
      <time datetime="${now.toISOString()}">${escapeHtml(date)}</time>
    </div>
    <div class="locale-dial" aria-hidden="true" style="--short:${(h%12)*30+m/2}deg;--long:${m*6}deg">
      <i></i><b></b>
    </div>`;
}

let active: HTMLElement | null = null;
let dispose: (() => void) | undefined;

export function syncLocaleClock(root: HTMLElement): void {
  const el = root.querySelector<HTMLElement>(".locale-clock");
  if (active === el) return;
  dispose?.();
  active = el;
  if (!el) return;
  let timer: number | undefined;
  const tick = () => {
    if (!el.isConnected) return;
    el.innerHTML = clockFace(new Date());
    timer = window.setTimeout(tick, 60_020 - Date.now() % 60_000);
  };
  const unwatch = watchForeground(visible => {
    window.clearTimeout(timer);
    if (visible) tick();
  });
  dispose = () => { window.clearTimeout(timer); unwatch(); dispose = undefined; };
}

export function renderSettingsLanguageTab(): string {
  const locale = getLocale();
  const fmt = getTimeFormat();
  return `
    <div class="locale-settings">
      <div class="locale-clock">${clockFace(new Date())}</div>
      <section class="locale-card">
        <h3><label for="settings-locale">${icon("globe",{size:18})}${escapeHtml(t("settings.language.title"))}</label></h3>
        <select id="settings-locale" class="settings-select">
          <option value="ru"${locale === "ru" ? " selected" : ""}>${escapeHtml(t("settings.language.option.ru"))}</option>
          <option value="en"${locale === "en" ? " selected" : ""}>${escapeHtml(t("settings.language.option.en"))}</option>
        </select>
      </section>
      <section class="locale-card">
        <h3 id="clock-format">${icon("clock",{size:18})}${escapeHtml(t("settings.timeformat.title"))}</h3>
        <select class="settings-select" name="settings-time-format" aria-labelledby="clock-format">
          ${(["auto", "h24", "h12"] as const).map(v => `<option value="${v}" ${fmt === v ? "selected" : ""}>${escapeHtml(t(`settings.timeformat.option.${v}`))}</option>`).join("")}
        </select>
      </section>
    </div>
  `;
}
