import type { Density, GifAvatarsMode, ThemeMode } from "../appearance";

import { getAppearance, hasThemeBackdrop, updateAppearance } from "../appearance";

import { bindEvent, delegate } from "../dom";

import { t } from "../i18n";

import { setWallpaper, syncWallpaperPreview, wallpaperName } from "../wallpaper";
import { icon } from "../icons";

import { requestRender as render } from "../runtime";

import { uiContext } from "../state";

import { escapeHtml } from "../util/html";
import { catalogBack, catalogScroll, catalogTile, restoreCatalogScroll } from "./appearanceCatalog";

let showAllThemes = false;
let themeScroll = 0;

// I.5: тема, accent, density, группировка, цвета ролей. Все изменения —
// сразу пишутся через updateAppearance() (которое триггерит applyAppearance()
// → outline на <html>). Затем render() — чтобы UI таба и весь chat-list
// обновились с новым `grouped`/`roleColors` режимом.
export function renderSettingsAppearanceTab(): string {
  const s = getAppearance();
  // Wave 6: map-параметр нарочно не `t` — не шейдить функцию перевода.
  const themeOpts: { id: ThemeMode; label: string; sub: string }[] = [
    { id: "prism", label: t("ap.prism"), sub: "" },
    { id: "aurora", label: t("ap.aurora"), sub: "" },
    { id: "blueprint", label: t("ap.blueprint"), sub: "" },
    { id: "contour", label: t("ap.contour"), sub: "" },
    { id: "eclipse", label: t("ap.eclipse"), sub: "" },
    { id: "nightfall", label: t("ap.nightfall"), sub: "" },
    { id: "dark", label: t("ap.theme.dark"), sub: t("ap.theme.dark.sub") },
    { id: "light", label: t("ap.theme.light"), sub: t("ap.theme.light.sub") },
    { id: "ocean", label: t("ap.ocean"), sub: "" },
    { id: "forest", label: t("ap.forest"), sub: "" },
    { id: "plum", label: t("ap.plum"), sub: "" },
    { id: "auto", label: t("ap.theme.auto"), sub: t("ap.theme.auto.sub") },
  ];
  const quickThemes: ThemeMode[] = ["dark", "light", s.theme === "dark" || s.theme === "light" ? "auto" : s.theme];
  const themeCards = themeOpts
    .filter((opt) => showAllThemes || quickThemes.includes(opt.id))
    .map(
      (opt) => `
      <label class="theme-tile theme-${opt.id} vs-denoiser-option ${s.theme === opt.id ? "active" : ""}">
        <input type="radio" name="ap-theme" value="${opt.id}" ${s.theme === opt.id ? "checked" : ""} />
        <div class="vs-denoiser-option-body">
          <div class="vs-denoiser-option-head">
            <span class="vs-denoiser-option-label">${escapeHtml(opt.label)}</span>
          </div>
        </div><span class="theme-sample" aria-hidden="true"><i></i><b></b><b></b></span>
      </label>
    `,
    )
    .join("");

  const densityOpts: { id: Density; label: string; sub: string }[] = [
    { id: "cozy", label: t("ap.density.cozy"), sub: t("ap.density.cozy.sub") },
    {
      id: "compact",
      label: t("ap.density.compact"),
      sub: t("ap.density.compact.sub"),
    },
  ];
  const densityCards = densityOpts
    .map(
      (opt) => `
      <label class="vs-denoiser-option density-option density-${opt.id} ${s.density === opt.id ? "active" : ""}">
        <input type="radio" name="ap-density" value="${opt.id}" ${s.density === opt.id ? "checked" : ""} />
        <div class="vs-denoiser-option-body">
          <div class="vs-denoiser-option-head">
            <span class="vs-denoiser-option-label">${escapeHtml(opt.label)}</span>
          </div>
          <div class="density-sample" aria-hidden="true"><i></i><b></b><span></span><i></i><b></b><span></span></div>
        </div>
      </label>
    `,
    )
    .join("");

  const accentValue = s.accent || "#5865f2";
  const accentDisplay = s.accent || t("ap.accent.default");

  if (showAllThemes) return `<section class="settings-section appearance-catalog">
    ${catalogBack(t("ap.theme.all"), 'id="ap-theme-catalog" aria-expanded="true"')}
    <div class="theme-grid">${themeCards}</div></section>`;
  return `
    <div class="settings-section">
      <h3>${t("ap.theme.title")}</h3>
      <div class="theme-grid">${themeCards}
        ${catalogTile(t("ap.theme.all"), themeOpts.length, 'id="ap-theme-catalog" aria-expanded="false"')}
      </div>
      ${hasThemeBackdrop(s.theme) ? `<div class="glass-options">
        <div class="wallpaper-preview">
          <div class="wallpaper-backdrop" aria-hidden="true"><canvas id="wallpaper-preview-frame" hidden></canvas></div>
          <div class="wallpaper-preview-pane">
            <strong>${t("ap.wallpaper.preview")}</strong>
            <span aria-hidden="true"><i></i><b></b><b></b></span>
          </div>
        </div>
        <label>${t("ap.opacity")} <input id="ap-opacity" type="range" min="25" max="100" value="${s.panelOpacity}"><output>${s.panelOpacity}%</output></label>
        <label>${t("ap.blur")} <input id="ap-blur" type="range" min="0" max="24" value="${s.glassBlur}"><output>${s.glassBlur} px</output></label>
        <div class="wallpaper-controls"><span class="wallpaper-source">${t("ap.wallpaper")}</span>
          <label class="wallpaper-pick">${icon("plus", {size:15})}${t("ap.wallpaper.choose")}<input id="ap-wallpaper" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,video/mp4,video/webm"></label>
          <button type="button" class="ghost" id="ap-remove-wallpaper">${t("ap.wallpaper.reset")}</button>
          <small id="wallpaper-status" role="status">${escapeHtml(wallpaperName())}</small>
        </div>
      </div>` : ""}
    </div>

    <div class="settings-section">
      <h3>${t("ap.accent.title")}</h3>
      <div class="settings-row">
        <label for="ap-accent">${t("ap.accent.label")}</label>
        <div class="settings-slider-wrap" style="gap: 12px;">
          <input id="ap-accent" type="color" value="${escapeHtml(accentValue)}" />
          <span id="ap-accent-val" class="settings-slider-val" style="min-width: 120px;">${escapeHtml(accentDisplay)}</span>
          <button id="ap-accent-reset" class="ghost" data-tooltip="${t("ap.accent.reset")}">${icon("x", { size: 14 })}</button>
        </div>
        <small class="settings-hint">${t("ap.accent.hint")}</small>
      </div>
    </div>

    <div class="settings-section">
      <h3>${t("ap.density.title")}</h3>
      <div class="density-grid">${densityCards}</div>
    </div>

    <div class="settings-section">
      <h3>${t("ap.messages.title")}</h3>
      <label class="settings-check">
        <input type="checkbox" id="ap-group" ${s.groupMessages ? "checked" : ""} />
        <span>${t("ap.messages.group")}</span>
      </label>
      <label class="settings-check">
        <input type="checkbox" id="ap-role-colors" ${s.roleColors ? "checked" : ""} />
        <span>${t("ap.messages.rolecolors")}</span>
      </label>
    </div>

    <div class="settings-section">
      <h3>${t("ap.gif.title")}</h3>
      <label class="settings-check"><input id="ap-motion" type="checkbox" ${s.reduceMotion ? "checked" : ""} /><span>${t("ap.motion")}</span></label>
      <div class="settings-row" style="display:flex; gap:8px; align-items:center;">
        <select id="ap-gif-avatars" class="settings-select">
          <option value="smart" ${s.gifAvatars === "smart" ? "selected" : ""}>${t("ap.gif.smart")}</option>
          <option value="always" ${s.gifAvatars === "always" ? "selected" : ""}>${t("ap.gif.always")}</option>
          <option value="hover" ${s.gifAvatars === "hover" ? "selected" : ""}>${t("ap.gif.hover")}</option>
          <option value="never" ${s.gifAvatars === "never" ? "selected" : ""}>${t("ap.gif.never")}</option>
        </select>
      </div>
      <small class="settings-hint">
        ${t("ap.gif.hint")}
      </small>
    </div>
  `;
}

export function attachSettingsAppearanceHandlers(): void {
  if (
    uiContext.state.modal !== "settings" ||
    uiContext.state.settings.tab !== "appearance"
  )
    { showAllThemes = false; return; }
  syncWallpaperPreview();
  delegate(uiContext.rootEl, "#ap-theme-catalog", "click", () => {
    if (!showAllThemes) themeScroll = catalogScroll(uiContext.rootEl);
    showAllThemes = !showAllThemes;
    render();
    uiContext.rootEl.querySelector<HTMLButtonElement>("#ap-theme-catalog")?.focus({ preventScroll: true });
    restoreCatalogScroll(uiContext.rootEl, showAllThemes ? 0 : themeScroll);
  }, "theme-catalog");
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="ap-theme"]',
    "change",
    (_event, r) => {
      if (r.checked) {
        updateAppearance({ theme: r.value as ThemeMode });
        render();
      }
    },
    "delegate-355740",
  );
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="ap-density"]',
    "change",
    (_event, r) => {
      if (r.checked) {
        updateAppearance({ density: r.value as Density });
        render();
      }
    },
    "delegate-355990",
  );
  delegate<HTMLInputElement, "change">(uiContext.rootEl, "#ap-motion", "change", (_, el) => updateAppearance({ reduceMotion: el.checked }), "ap-motion");
  delegate<HTMLInputElement, "input">(uiContext.rootEl, ".glass-options input[type=range]", "input", (_, el) => {
    const value = Number(el.value), opacity = el.id === "ap-opacity";
    updateAppearance(opacity ? {panelOpacity: value} : {glassBlur: value});
    const output = el.parentElement?.querySelector("output");
    if (output) output.value = String(value) + (opacity ? "%" : " px");
  }, "glass-sliders");
  async function changeBackground(file: File | null) {
    const feedback = uiContext.rootEl.querySelector<HTMLElement>("#wallpaper-status");
    try { await setWallpaper(file); if (feedback) feedback.textContent = file?.name || ""; }
    catch (err) { if (feedback) feedback.textContent = err instanceof Error ? err.message : String(err); }
  }
  delegate<HTMLInputElement, "change">(uiContext.rootEl, "#ap-wallpaper", "change", (_, el) => {
    const file = el.files?.[0]; if (file) void changeBackground(file);
    el.value = "";
  }, "choose-wallpaper");
  delegate(uiContext.rootEl, "#ap-remove-wallpaper", "click", () => { void changeBackground(null); }, "remove-wallpaper");
  const accent = uiContext.rootEl.querySelector<HTMLInputElement>("#ap-accent");
  accent
    ? bindEvent(
        accent,
        "input",
        () => {
          updateAppearance({ accent: accent.value });
          const label =
            uiContext.rootEl.querySelector<HTMLSpanElement>("#ap-accent-val");
          if (label) label.textContent = accent.value;
        },
        "bind-356110",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#ap-accent-reset")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#ap-accent-reset"),
        "click",
        () => {
          updateAppearance({ accent: "" });
          render();
        },
        "bind-356332",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLInputElement>("#ap-group")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#ap-group"),
        "change",
        (e) => {
          updateAppearance({
            groupMessages: (e.currentTarget as HTMLInputElement).checked,
          });
          render();
        },
        "bind-356487",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLInputElement>("#ap-role-colors")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#ap-role-colors"),
        "change",
        (e) => {
          updateAppearance({
            roleColors: (e.currentTarget as HTMLInputElement).checked,
          });
          render();
        },
        "bind-356686",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLSelectElement>("#ap-gif-avatars")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#ap-gif-avatars"),
        "change",
        (e) => {
          updateAppearance({
            gifAvatars: (e.currentTarget as HTMLSelectElement)
              .value as GifAvatarsMode,
          });
        },
        "bind-357019",
      )
    : undefined;
}
