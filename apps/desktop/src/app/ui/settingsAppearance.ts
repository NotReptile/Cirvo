import type { Density, GifAvatarsMode, ThemeMode } from "../appearance";

import { getAppearance, updateAppearance } from "../appearance";

import { chatSizes, scenes } from "../styleOptions";
import { applyLook, attachStyleControls, lookButtons, styleColors, styleSliders, undoButton } from "./styleControls";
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

function toggleThemeCatalog(): void {
  if (!showAllThemes) themeScroll = catalogScroll(uiContext.rootEl);
  showAllThemes = !showAllThemes;
  render();
  uiContext.rootEl.querySelector<HTMLButtonElement>("#ap-theme-catalog")?.focus({ preventScroll: true });
  restoreCatalogScroll(uiContext.rootEl, showAllThemes ? 0 : themeScroll);
}

export function leaveThemeCatalog(): boolean {
  if (!showAllThemes || uiContext.state.settings.tab !== "appearance") return false;
  toggleThemeCatalog();
  return true;
}

// I.5: тема, accent, density, группировка, цвета ролей. Все изменения —
// сразу пишутся через updateAppearance() (которое триггерит applyAppearance()
// → outline на <html>). Затем render() — чтобы UI таба и весь chat-list
// обновились с новым `grouped`/`roleColors` режимом.
export function renderSettingsAppearanceTab(): string {
  const s = getAppearance();
  // Wave 6: map-параметр нарочно не `t` — не шейдить функцию перевода.
  const themeOpts: { id: ThemeMode; label: string; sub: string }[] = [
    ...scenes.map(id => ({ id, label:t("ap.scene." + id), sub:"" })),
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
  const cards = (options: typeof themeOpts) => options
    .map(
      (opt) => `
      <label id="ap-theme-${opt.id}" class="theme-tile theme-${opt.id} ${scenes.some(id => id === opt.id) ? "scene-tile" : ""} vs-denoiser-option ${s.theme === opt.id ? "active" : ""}">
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

  const themeCards = cards(quickThemes.map(id => themeOpts.find(opt => opt.id === id)!));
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

  if (showAllThemes) return `<section class="settings-section appearance-catalog">
    ${catalogBack(t("settings.tab.appearance"), 'id="ap-theme-catalog" aria-expanded="true"')}
    <h3>${t("ap.collection")}</h3>
    <div class="theme-grid scene-grid">${cards(themeOpts.slice(0,scenes.length))}</div>
    <h3>${t("ap.abstract")}</h3>
    <div class="theme-grid">${cards(themeOpts.slice(scenes.length, scenes.length + 6))}</div>
    <h3>${t("ap.minimal")}</h3>
    <div class="theme-grid">${cards(themeOpts.slice(scenes.length + 6))}</div>
  </section>`;
  return `
    <div class="settings-section">
      <div class="settings-section-heading"><h3>${t("ap.theme.title")}</h3>${undoButton()}</div>
      <div class="theme-grid">${themeCards}
        ${catalogTile(t("ap.theme.all"), themeOpts.length, 'id="ap-theme-catalog" aria-expanded="false"')}
      </div>
      <div class="glass-options">
        <div class="wallpaper-preview">
          <div class="wallpaper-backdrop" aria-hidden="true"><canvas id="wallpaper-preview-frame" hidden></canvas></div>
          <div class="wallpaper-preview-pane">
            <strong>${t("ap.wallpaper.preview")}</strong>
            <span aria-hidden="true"><i></i><b></b><b></b></span>
          </div>
        </div>
        <div class="wallpaper-controls">
          <div class="wallpaper-info">
            <span class="wallpaper-source">${t("ap.wallpaper")}</span>
            <small id="wallpaper-status" role="status">${escapeHtml(wallpaperName())}</small>
          </div>
          <label class="wallpaper-pick">${icon("plus", {size:15})}${t("ap.ownPhoto")}<input id="ap-wallpaper" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,video/mp4,video/webm"></label>
          <button type="button" class="ghost" id="ap-switch-wallpaper">${icon("image",{size:15})}${t(s.useThemeWallpaper ? "ap.useCustom" : "ap.sceneMode")}</button>
          <button type="button" class="ghost" id="ap-remove-wallpaper" data-tooltip="${t("ap.wallpaper.reset")}">${icon("trash",{size:15})}<span>${t("common.delete")}</span></button>
        </div>
        <details class="style-position"><summary>${t("ap.imageOptions")}</summary>
          ${styleSliders(["wallpaperStrength","wallpaperSaturation","wallpaperZoom","wallpaperBlur","wallpaperX","wallpaperY"])}
        </details>
      </div>
      ${lookButtons()}
    </div>
    <section class="settings-section">
      <h3>${t("ap.appearanceLayout")}</h3>
      ${styleSliders(["panelOpacity","glassBlur","cornerRadius","borderWidth"])}
      <details class="style-position style-layers"><summary>${t("ap.layerOptions")}</summary>
        ${styleSliders(["navOpacity","chatOpacity","menuOpacity"])}
      </details>
    </section>
    <section class="settings-section">
      <h3>${t("ap.accent.title")}</h3>
      ${styleColors(s)}
    </section>
    <div class="settings-section">
      <h3>${t("ap.density.title")}</h3>
      <div class="density-grid">${densityCards}</div>
      ${styleSliders(["messageSize","avatarSize","messageGap"])}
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
  attachStyleControls();
  delegate(uiContext.rootEl, "#ap-switch-wallpaper", "click", () => {
    applyLook({useThemeWallpaper:!getAppearance().useThemeWallpaper});
  }, "switch-wallpaper");
  delegate(uiContext.rootEl, "#ap-theme-catalog", "click", toggleThemeCatalog, "theme-catalog");
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="ap-theme"]',
    "change",
    (_event, r) => {
      if (r.checked) {
        applyLook({ theme: r.value as ThemeMode, useThemeWallpaper: scenes.some(id=>id===r.value) });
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
        const density = r.value as Density;
        applyLook({ density, ...chatSizes[density] });
      }
    },
    "delegate-355990",
  );
  delegate<HTMLInputElement, "change">(uiContext.rootEl, "#ap-motion", "change", (_, el) => updateAppearance({ reduceMotion: el.checked }), "ap-motion");
  async function changeBackground(file: File | null) {
    const feedback = uiContext.rootEl.querySelector<HTMLElement>("#wallpaper-status");
    try {
      await setWallpaper(file);
      if (getAppearance().useThemeWallpaper) updateAppearance({ useThemeWallpaper:false });
      render();
    }
    catch (err) { if (feedback) feedback.textContent = err instanceof Error ? err.message : String(err); }
  }
  delegate<HTMLInputElement, "change">(uiContext.rootEl, "#ap-wallpaper", "change", (_, el) => {
    const file = el.files?.[0]; if (file) void changeBackground(file);
    el.value = "";
  }, "choose-wallpaper");
  delegate(uiContext.rootEl, "#ap-remove-wallpaper", "click", () => { void changeBackground(null); }, "remove-wallpaper");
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
