import {
  appearanceSaved, canUseServerLook, getAppearance, isServerLook, setServerLook,
  updateAppearance, type AppearanceSettings,
} from "../appearance";
import { forgetScheduledLook, readSchedule, refreshSchedule, saveSchedule } from "../lookSchedule";
import { confirmDialog, promptDialog } from "../dialogs";
import { delegate } from "../dom";
import { t } from "../i18n";
import { icon } from "../icons";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import {
  chatSizes, colorOptions, exportStyle, importStyle, isColor, maxLooks, rangeOptions,
  readStyle, savedLooks, saveLooks, type RangeKey, type SavedLook, type Style,
} from "../styleOptions";
import { escapeHtml } from "../util/html";

const inputs: Partial<Record<RangeKey, string>> = { panelOpacity:"ap-opacity", glassBlur:"ap-blur" };
const px = new Set<RangeKey>(["glassBlur","wallpaperBlur","cornerRadius","borderWidth","messageSize","avatarSize","messageGap"]);
const display = (key: RangeKey, n: number) => n + (px.has(key) ? " px" : "%");
let previous: (Style & { useThemeWallpaper: boolean }) | null = null;

export function styleSliders(keys: RangeKey[]): string {
  const values = getAppearance();
  return `<div class="style-sliders">${keys.map(key => {
    const [min, max, initial] = rangeOptions[key];
    const standard = key === "avatarSize" || key === "messageGap" || key === "messageSize"
      ? chatSizes[values.density][key] : initial;
    const position = (standard - min) / (max - min);
    const hint = t("ap.accent.default") + " · " + display(key, standard);
    return `<label style="--default-stop:calc(${100 * position}% + ${8 - 16 * position}px)" data-tooltip="${hint}"><span>${t("ap." + key)}</span><output>${display(key, values[key])}</output>
      <input id="${inputs[key] ?? "ap-" + key}" type="range" min="${min}" max="${max}" step="1"
        aria-label="${t("ap." + key)}" aria-description="${hint}" data-style-scale="${key}" data-standard="${standard}" value="${values[key]}">
    </label>`;
  }).join("")}</div>`;
}

const swatches = ["#7289da","#9b6bd3","#c55086","#cb6850","#e8a94b","#329475","#258ca5","#4679cf"];
export function styleColors(s: Style): string {
  const root = getComputedStyle(document.documentElement);
  const fromPalette = (name:string, fallback:string) => {
    const color = root.getPropertyValue(name).trim();
    return isColor(color) ? color : fallback;
  };
  const defaults = {
    accent:fromPalette("--accent","#5865f2"),
    secondary:fromPalette("--prism-accent","#beadff"),
    tint:fromPalette("--bg","#1c2337"),
    stroke:fromPalette("--border",fromPalette("--text-mute","#8391b3")),
  };
  return `<div class="style-colors">
    ${colorOptions.map(key => {
      const label = t(key === "accent" ? "ap.accent.label" : "ap." + key);
      const reset = t("ap.styleReset") + " · " + label;
      return `<div class="style-color">
        <label for="ap-${key}">${label}</label>
        <div><input id="ap-${key}" data-style-color="${key}" type="color" value="${s[key] || defaults[key]}">
        <span class="style-current" id="ap-${key}-val">${s[key] || t("ap.accent.default")}</span>
        <button type="button" class="ghost" aria-label="${reset}" data-tooltip="${reset}" id="ap-${key}-reset"
          data-color-reset="${key}" ${s[key] ? "" : "disabled"}>${icon("retry",{size:14})}</button></div>
      </div>`;
    }).join("")}
  </div>
  <div class="style-swatches">
    ${swatches.map(color=>`<button type="button" data-quick-accent="${color}" aria-label="${t("ap.accent.title")} ${color}"
      aria-pressed="${s.accent === color}" style="--swatch:${color}">${icon("check",{size:14})}</button>`).join("")}
    <button class="ghost" id="ap-from-image" type="button">${icon("palette",{size:16})}${t("ap.fromImage")}</button>
  </div>`;
}

function lookRules(items: SavedLook[]): string {
  const pinned = isServerLook();
  const schedule = readSchedule(items);
  const enabled = !pinned && schedule.enabled;
  const server = !canUseServerLook() ? "" : `<label class="settings-check">
    <input type="checkbox" id="ap-server-look" ${pinned ? "checked" : ""}>${t("ap.serverLook")}</label>`;
  const clock = pinned || items.length < 2 ? "" : `<label class="settings-check">
    <input type="checkbox" id="ap-clock" ${enabled ? "checked" : ""}>${t("ap.clock")}</label>`;
  const fields = !enabled ? "" : (["day","night"] as const).map(slot => {
    const time = slot === "day" ? "dayTime" : "nightTime";
    return `<div class="look-period">
      <label for="ap-${slot}">${t("ap." + slot)}</label>
      <input id="ap-${time}" type="time" aria-label="${t("ap."+time)}" value="${schedule[time]}" data-look-rule="${time}">
      <select class="settings-select" id="ap-${slot}" data-look-rule="${slot}">${items.map((item, index)=>
        `<option value="${index}" ${schedule[slot] === item.name ? "selected" : ""}>${escapeHtml(item.name)}</option>`
      ).join("")}</select></div>`;
  }).join("");
  return `<div class="look-scope">${server}${clock}</div>${fields ? `<div class="look-periods">${fields}</div>` : ""}`;
}

export function lookButtons(): string {
  const items = savedLooks();
  const ordered = items.map((item,i)=>({item,i})).sort((a,b)=>Number(!!b.item.favorite)-Number(!!a.item.favorite));
  return `<div class="look-actions">
    <button type="button" class="ghost" id="ap-save-look">${icon("plus",{size:16})}${t("ap.lookSave")}</button>
    <button type="button" class="ghost" id="ap-copy">${icon("copy",{size:15})}${t("ap.copy")}</button>
    <button type="button" class="ghost" id="ap-paste">${icon("note",{size:15})}${t("ap.paste")}</button>
    <button type="button" class="ghost" id="ap-reset-look">${icon("retry",{size:15})}${t("ap.styleReset")}</button>
  </div>
  <div class="look-library">${ordered.map(({item,i}) => {
    const name=escapeHtml(item.name);
    return `<span class="look-item theme-${item.style.theme}">
      <button type="button" data-load-look="${i}"><i style="--dot:${item.style.accent||"var(--swatch-accent)"}"></i>${name}</button>
      <button type="button" data-favorite-look="${i}" aria-pressed="${!!item.favorite}"
        aria-label="${t("ap.favorite",{name})}" data-tooltip="${t("ap.favorite",{name})}">${icon("heart",{size:14})}</button>
      <button type="button" data-delete-look="${i}" aria-label="${t("ap.styleRemove",{name})}">${icon("x",{size:14})}</button>
    </span>`;
  }).join("")}</div>
  ${lookRules(items)}
  <div role="status" id="ap-look-status">${appearanceSaved() ? "" : t("ap.storage")}</div>`;
}

export function undoButton(): string {
  return `<button type="button" id="ap-undo" class="ghost" aria-label="${t("ap.restore")}" data-tooltip="${t("ap.restore")}" ${previous ? "" : "hidden"}>${icon("retry",{size:16})}${t("ap.restore")}</button>`;
}

function remember(): void {
  const current = getAppearance();
  previous = { ...readStyle(current), useThemeWallpaper: current.useThemeWallpaper };
  const button = uiContext.rootEl.querySelector<HTMLButtonElement>("#ap-undo");
  if (button) button.hidden = false;
}

export function applyLook(patch: Partial<AppearanceSettings>): void {
  remember();
  updateAppearance(patch);
  render();
}

function feedback(message: string): void {
  const label = uiContext.rootEl.querySelector<HTMLElement>("#ap-look-status");
  if (label) label.textContent = message;
}

// Sample a tiny local copy on demand. No repeated decoding or image uploads.
function extractWallpaperPalette(): Partial<Style> | undefined {
  const frame = uiContext.rootEl.querySelector<HTMLCanvasElement>("#wallpaper-preview-frame:not([hidden])");
  if (!frame) return;
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 27;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(frame, 0, 0, 48, 27);
  const pixels = ctx.getImageData(0,0,48,27).data;
  const colors = new Map<number, {rgb:number[]; count:number; weight:number}>();
  for (let i=0; i<pixels.length; i+=4) {
    const [r,g,b,a] = pixels.subarray(i,i+4);
    if (a < 160) continue;
    const spread = Math.max(r,g,b) - Math.min(r,g,b);
    const code = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const entry = colors.get(code) ?? {rgb:[r,g,b], count:0, weight:0};
    entry.weight = (spread + 10) * Math.sqrt(++entry.count);
    colors.set(code, entry);
  }
  const list = [...colors.values()].sort((a,b) => b.weight - a.weight);
  if (!list.length) return;
  const main = list[0].rgb;
  const secondary = list.find(({rgb}) => Math.hypot(...rgb.map((v,i)=>v-main[i])) > 82);
  if (!secondary) return;
  const hex = (rgb: number[]) => "#" + rgb.map(c=>c.toString(16).padStart(2,"0")).join("");
  return { accent: hex(main), secondary: hex(secondary.rgb), tint: hex(list.sort((a,b)=>b.count-a.count)[0].rgb) };
}

async function createLook(): Promise<void> {
  const items = savedLooks();
  if (items.length >= maxLooks) return feedback(t("ap.full"));
  const name = await promptDialog({
    title:t("ap.lookSave"),label:t("ap.newLook"),
    validate: v => !v.trim() || v.trim().length > 32 ? t("ap.invalidName")
      : items.some(item => item.name.toLowerCase() === v.trim().toLowerCase()) ? t("ap.exists") : null,
  });
  if (!name?.trim()) return;
  const {useThemeWallpaper} = getAppearance();
  if (!saveLooks([...items, { name:name.trim(), style:readStyle(getAppearance()), useThemeWallpaper }])) return feedback(t("ap.storage"));
  render();
}

export function attachStyleControls(): void {
  const root = uiContext.rootEl;
  delegate<HTMLInputElement, "change">(root, "#ap-server-look", "change", (_,el) => {
    if (!setServerLook(el.checked)) {
      el.checked = isServerLook();
      return feedback(t("ap.storage"));
    }
    previous = null;
    refreshSchedule();
    render();
    root.querySelector<HTMLInputElement>("#ap-server-look")?.focus({preventScroll:true});
  }, "look-scope");
  delegate<HTMLInputElement | HTMLSelectElement, "change">(root, "#ap-clock,[data-look-rule]", "change", (_,el) => {
    const items = savedLooks();
    const rule = readSchedule(items);
    const key = el.dataset.lookRule;
    if (key === "day" || key === "night") {
      const name = items[Number(el.value)]?.name;
      if (!name) return;
      const other = key === "day" ? "night" : "day";
      if (rule[other] === name) rule[other] = rule[key];
      rule[key] = name;
    } else if (key === "dayTime" || key === "nightTime") {
      if (!el.value || el.value === rule[key === "dayTime" ? "nightTime" : "dayTime"]) {
        el.value = rule[key];
        return feedback(t("ap.clockOverlap"));
      }
      rule[key] = el.value;
    } else if (el.id === "ap-clock" && el instanceof HTMLInputElement) rule.enabled = el.checked;
    else return;
    const saved = saveSchedule(rule);
    previous = null;
    render();
    if (!saved) feedback(t("ap.storage"));
    root.querySelector<HTMLElement>("#"+el.id)?.focus({preventScroll:true});
  }, "look-schedule");
  delegate(root, "[data-favorite-look]", "click", (_,el) => {
    const items = savedLooks();
    const item = items[Number(el.dataset.favoriteLook)];
    if (!item) return;
    item.favorite = !item.favorite;
    if (!saveLooks(items)) return feedback(t("ap.storage"));
    render();
    root.querySelector<HTMLButtonElement>(`[data-favorite-look="${el.dataset.favoriteLook}"]`)?.focus({preventScroll:true});
  }, "look-pin");
  delegate<HTMLInputElement, "input">(root, "[data-style-scale]", "input", (_, el) => {
    const key = el.dataset.styleScale as RangeKey;
    if (!Object.hasOwn(rangeOptions, key)) return;
    if (el.dataset.editing !== "true") { remember(); el.dataset.editing = "true"; }
    updateAppearance({[key]:el.valueAsNumber});
    if (!appearanceSaved()) feedback(t("ap.storage"));
    if (key === "panelOpacity") {
      for (const selector of ["#ap-navOpacity", "#ap-chatOpacity"]) {
        const linked = root.querySelector<HTMLInputElement>(selector);
        if (!linked) continue;
        linked.value = el.value;
        const output = linked.closest("label")?.querySelector("output");
        if (output) output.value = display(key, el.valueAsNumber);
      }
    }
    const output = el.closest("label")?.querySelector("output");
    if (output) output.value = display(key, el.valueAsNumber);
  }, "style-slider");
  delegate(root,"[data-style-scale],[data-style-color]","change",(_,el)=>{ delete el.dataset.editing; },"style-release");
  delegate<HTMLInputElement, "input">(root, "[data-style-color]", "input", (_,el) => {
    const key = el.dataset.styleColor!;
    if (!isColor(el.value) || !colorOptions.some(k => k === key)) return;
    if (el.dataset.editing !== "true") { remember(); el.dataset.editing = "true"; }
    updateAppearance({[key]:el.value});
    if (!appearanceSaved()) feedback(t("ap.storage"));
    const label = root.querySelector("#ap-"+key+"-val");
    if (label) label.textContent = el.value;
    const reset = root.querySelector<HTMLButtonElement>("#ap-"+key+"-reset");
    if (reset) reset.disabled = false;
    if (key === "accent") root.querySelectorAll<HTMLElement>("[data-quick-accent]").forEach(b=>b.setAttribute("aria-pressed", String(b.dataset.quickAccent === el.value)));
  }, "style-color");
  delegate(root, "[data-color-reset]", "click", (_,el) => {
    const key = el.dataset.colorReset!;
    if (colorOptions.some(k => k === key)) applyLook({ [key]:"" });
  }, "style-color-reset");
  delegate(root, "[data-quick-accent]", "click", (_,el) => applyLook({accent:el.dataset.quickAccent}), "style-swatch");
  delegate(root, "#ap-from-image", "click", () => {
    const next = extractWallpaperPalette();
    if (next) applyLook(next);
    else feedback(t("ap.paletteEmpty"));
  }, "style-extract");
  delegate(root, "#ap-save-look", "click", () => void createLook(), "style-create");
  delegate(root, "#ap-reset-look", "click", () => applyLook({...readStyle(), useThemeWallpaper:true}), "style-reset");
  delegate(root, "#ap-undo", "click", () => {
    if (!previous) return;
    updateAppearance(previous);
    previous = null;
    render();
  }, "style-undo");
  delegate(root, "[data-load-look]", "click", (_,el) => {
    const look = savedLooks()[Number(el.dataset.loadLook)];
    if (look) applyLook({ ...look.style, useThemeWallpaper: look.useThemeWallpaper ?? getAppearance().useThemeWallpaper });
  }, "style-load");
  delegate(root, "[data-delete-look]", "click", async (_,el) => {
    const items = savedLooks();
    const item = items[Number(el.dataset.deleteLook)];
    if (!item || !(await confirmDialog({title:t("ap.styleRemove",{name:item.name}),danger:true}))) return;
    if (saveLooks(items.filter(v=>v!==item))) {
      forgetScheduledLook(item.name);
      render();
    }
    else feedback(t("ap.storage"));
  }, "style-delete");
  delegate(root, "#ap-copy", "click", async () => {
    const code = exportStyle(getAppearance());
    try { await navigator.clipboard.writeText(code); feedback(t("ap.copied")); }
    catch { await promptDialog({title:t("ap.copyFallback"), initial:code,multiline:true}); }
  }, "style-copy");
  delegate(root, "#ap-paste", "click", async () => {
    const raw = await promptDialog({
      title:t("ap.paste"), label:t("ap.stylePaste"), multiline:true,
      validate:code=>importStyle(code) ? null : t("ap.styleBad"),
    });
    const data = raw && importStyle(raw);
    if (data) applyLook(data);
  }, "style-paste");
}
