import { bindEvent, delegate, patchChildren } from "../dom";
import { openEmojiPicker } from "../emojiPicker";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { catalogScroll, restoreCatalogScroll } from "./appearanceCatalog";
import { hydrateMedia } from "./media";
import { widgetIcon } from "./profile";
import { normalizeMessageCard } from "./profileAppearance";
import { profileCopy } from "./profileSettingsCopy";
import { confirmChanges, resetEditedControls } from "./settingsChanges";
import { ProfileDraft, type ProfileMedia, type StyleCatalog } from "./profileSettingsDraft";
import {
  bioCounter, callPreview, draftStatus, editorMarkup, memberPreview, messagePreview, presetSelected, profilePreview, stylePresets,
} from "./profileSettingsView";

let draft: ProfileDraft | undefined;

function releaseDraft(): void {
  draft?.dispose();
  draft = undefined;
}

export function renderSettingsProfileTab(): string {
  const me = uiContext.state.me;
  if (!me) return "";
  if (!draft?.active) {
    releaseDraft();
    draft = new ProfileDraft(me);
  }
  return editorMarkup(draft, me);
}

// Use one decision for closing, switching tabs, searching and signing out.
// Saving may span several API operations. Navigation waits for every confirmation.
export function guardProfileExit(next: () => void): void {
  const model = draft;
  if (!model?.active) { next(); return; }
  if (model.confirm || model.saving) return;
  if (!model.dirty) { next(); return; }
  const dialog = confirmChanges({
    title: profileCopy().confirm,
    current: () => model.active,
    save: () => model.save(),
    discard: releaseDraft,
    next,
  });
  model.confirm = dialog;
  dialog.addEventListener("close", () => { model.confirm = null; }, { once: true });
}

function back(model: ProfileDraft): void {
  if (!model.catalog) return;
  const previous = model.catalog;
  model.catalog = null;
  render(new Set(["modal"]));
  uiContext.rootEl.querySelector<HTMLButtonElement>(`[data-open-catalog="${previous}"]`)?.focus({ preventScroll: true });
  restoreCatalogScroll(uiContext.rootEl, model.catalogScroll);
}

export function leaveProfileCatalog(): boolean {
  if (!draft?.active || !draft.catalog || draft.confirm || draft.saving) return false;
  back(draft);
  return true;
}

function refreshStatus(root: HTMLElement, model: ProfileDraft): void {
  const bar = root.querySelector<HTMLElement>(".profile-edit-bar");
  if (!bar) return;
  const wasHidden = bar.hidden;
  bar.hidden = !model.dirty && !model.error;
  if (!bar.hidden) patchChildren(bar, draftStatus(model));
  if (wasHidden && !bar.hidden) {
    // At a short window height the first edit can bring the sticky bar over
    // the field being edited, especially with a long profile preview.
    const active = document.activeElement;
    if (active instanceof HTMLElement && root.contains(active) &&
        active.getBoundingClientRect().bottom > bar.getBoundingClientRect().top - 8) {
      active.scrollIntoView({ block: "nearest" });
    }
  }
  const saved = root.querySelector<HTMLElement>(".profile-save-feedback");
  if (saved && !model.saved) saved.textContent = "";
  root.querySelectorAll('[aria-describedby="profile-edit-status"]').forEach(el => {
    el.removeAttribute("aria-invalid");
    if (el.id === "profile-bio-input") el.setAttribute("aria-describedby", "profile-bio-remaining");
    else el.removeAttribute("aria-describedby");
  });
  const invalid = model.error?.selector ? root.querySelector(model.error.selector) : null;
  if (invalid) {
    invalid.setAttribute("aria-invalid", "true");
    invalid.setAttribute("aria-describedby", "profile-edit-status");
  }
}

function updatePreviews(root: HTMLElement, model: ProfileDraft): void {
  const me = model.preview(uiContext.state.me!);
  const preview = root.querySelector<HTMLElement>("#profile-editor-preview");
  const member = root.querySelector<HTMLElement>(".profile-member-preview");
  const message = root.querySelector<HTMLElement>(".profile-message-card-preview");
  const call = root.querySelector<HTMLElement>(".profile-call-preview");
  if (preview) patchChildren(preview, profilePreview(me, !!model.catalog));
  if (member) patchChildren(member, memberPreview(me));
  if (message) patchChildren(message, messagePreview(me));
  if (call) patchChildren(call, callPreview(model, me));
  model.bindPreviews(root);
  for (const slot of [preview, member, message, call]) if (slot) hydrateMedia(slot);
}

function bindFields(root: HTMLElement, model: ProfileDraft): void {
  const { fields } = model;
  const inputs = {
    "profile-display-input": "displayName",
    "profile-bio-input": "bio",
    "profile-banner-color-input": "bannerColor",
    "ps-theme-a": "themeA", "ps-theme-b": "themeB",
    "ps-grad-a": "gradA", "ps-grad-b": "gradB",
    "ps-call-a": "callA", "ps-call-b": "callB",
    "ps-badge-emoji": "badgeEmoji", "ps-badge-label": "badgeLabel",
  } as const;
  for (const [id, key] of Object.entries(inputs)) {
    const input = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
    if (!input) continue;
    // The global renderer preserves edited DOM fields. Reconcile reset values
    // without replacing focused controls or disturbing an ongoing IME input.
    if (input !== document.activeElement && key !== "bannerColor" && input.value !== fields[key]) input.value = fields[key];
    bindEvent(input, "input", () => {
      if (!model.active || model.saving) return;
      fields[key] = input.value;
      model.edited();
      if (key === "bio") {
        const count = root.querySelector("#profile-bio-remaining");
        if (count) count.textContent = bioCounter(input.value);
      }
      if (key === "bannerColor") root.querySelector("#profile-banner-color-clear")?.removeAttribute("disabled");
      if (input.type === "color") {
        for (const preset of stylePresets) {
          root.querySelector(`[data-style-preset="${preset.id}"]`)?.setAttribute("aria-pressed", String(presetSelected(fields, preset)));
        }
      }
      updatePreviews(root, model);
      refreshStatus(root, model);
    }, id);
  }
  const redraw = () => { model.edited(); render(new Set(["modal"])); };
  bindEvent(root.querySelector("#profile-banner-color-clear"), "click", () => {
    fields.bannerColor = "";
    redraw();
  }, "profile-color-reset");
  for (const kind of ["avatar", "banner", "callCard"] as ProfileMedia[]) {
    delegate(root, `[data-profile-upload="${kind}"]`, "click", () => void model.selectImage(kind), `profile-upload-${kind}`);
    bindEvent(root.querySelector(`[data-profile-remove="${kind}"]`), "click", () => model.toggleRemove(kind), `profile-remove-${kind}`);
  }
  delegate(root, "[data-call-card-select]", "click", (_, el) => {
    if (!model.active || model.saving || !el.dataset.callCardSelect) return;
    fields.callCard = el.dataset.callCardSelect;
    redraw();
  }, "profile-call-mode");
  for (const [id, field] of [["ps-theme-on", "themeOn"], ["ps-grad-on", "gradOn"]] as const) {
    const input = root.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) continue;
    bindEvent(input, "change", () => { fields[field] = input.checked; redraw(); }, id);
  }
  const picker = root.querySelector<HTMLButtonElement>("#ps-badge-picker");
  bindEvent(picker, "click", () => {
    const emoji = root.querySelector<HTMLInputElement>("#ps-badge-emoji");
    if (!picker || !emoji) return;
    openEmojiPicker({
      anchor: picker, returnFocusOnEscape: true,
      onPick(value) {
        if (!model.active || model.saving || !emoji.isConnected) return;
        emoji.value = value;
        emoji.dispatchEvent(new Event("input", { bubbles: true }));
        picker.focus();
      },
    });
  }, "profile-badge-picker");
  bindEvent(root.querySelector("[data-clear-style]"), "click", () => {
    Object.assign(fields, { themeOn: false, gradOn: false, decoration: "", effect: "", messageCard: "" });
    redraw();
  }, "profile-clear-style");
  delegate(root, "[data-style-preset]", "click", (_, el) => {
    const preset = stylePresets.find(p => p.id === el.dataset.stylePreset);
    if (!preset) return;
    const { themeA, themeB, gradA, gradB, decoration, effect } = preset;
    Object.assign(fields, { themeA, themeB, gradA, gradB, decoration, effect, themeOn: true, gradOn: true });
    if ("messageCard" in preset) fields.messageCard = preset.messageCard;
    redraw();
  }, "profile-style-preset");
  delegate(root, "[data-open-catalog]", "click", (_, el) => {
    model.catalogScroll = catalogScroll(uiContext.rootEl);
    model.catalog = el.dataset.openCatalog as StyleCatalog;
    render(new Set(["modal"]));
    uiContext.rootEl.querySelector<HTMLButtonElement>("[data-catalog-back]")?.focus({ preventScroll: true });
    restoreCatalogScroll(uiContext.rootEl, 0);
  }, "profile-catalog-open");
  bindEvent(root.querySelector("[data-catalog-back]"), "click", () => back(model), "profile-catalog-back");
  const choose = (input: HTMLInputElement) => {
    if (input.name === "ps-decoration") fields.decoration = input.value;
    else if (input.name === "ps-effect") fields.effect = input.value;
    else if (input.name === "ps-message-card") fields.messageCard = normalizeMessageCard(input.value);
    else return;
    model.edited();
  };
  delegate<HTMLInputElement, "keydown">(root, ".profile-catalog .style-choice input", "keydown", (event, input) => {
    if (!model.catalog || model.saving || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      input.checked = true;
      choose(input);
      updatePreviews(root, model);
      refreshStatus(root, model);
      return;
    }
    // Native radio arrows also dispatch change. Keep the catalog open so
    // keyboard users can explore more than one choice before returning.
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 :
      event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    const options = Array.from(root.querySelectorAll<HTMLInputElement>(".profile-catalog .style-choice input"));
    const index = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 :
      (options.indexOf(input) + step + options.length) % options.length;
    const next = options[index];
    if (!next) return;
    event.preventDefault();
    next.checked = true;
    next.focus({ preventScroll: true });
    choose(next);
    updatePreviews(root, model);
    refreshStatus(root, model);
    next.closest("label")?.scrollIntoView({ block: "nearest" });
  }, "profile-choice-navigation");
  delegate<HTMLInputElement, "change">(root, ".style-choice input", "change", (_, input) => {
    choose(input);
    if (model.catalog) {
      updatePreviews(root, model);
      refreshStatus(root, model);
    } else render(new Set(["modal"]));
  }, "profile-style-choice");
}

function bindLinks(root: HTMLElement, model: ProfileDraft): void {
  const links = model.links;
  if (!links) {
    if (!model.linksFailed) void model.loadLinks();
    else bindEvent(root.querySelector("#pw-retry"), "click", () => {
      void model.loadLinks();
      render(new Set(["modal"]));
    }, "profile-links-retry");
    return;
  }
  const changed = (focus: number) => {
    model.edited();
    render(new Set(["modal"]));
    const input = root.querySelector<HTMLInputElement>(`[data-widget-label="${focus}"]`);
    (input ?? root.querySelector<HTMLButtonElement>("#pw-add"))?.focus();
  };
  bindEvent(root.querySelector("#pw-add"), "click", () => {
    if (links.length >= 8) return;
    links.push({ kind: "link", label: "", url: "" });
    changed(links.length - 1);
  }, "profile-link-add");
  for (const [i, link] of links.entries()) {
    for (const field of ["label", "url"] as const) {
      const input = root.querySelector<HTMLInputElement>(`[data-widget-${field}="${i}"]`);
      if (!input) continue;
      if (input !== document.activeElement && input.value !== link[field]) input.value = link[field];
      bindEvent(input, "input", () => {
        link[field] = input.value;
        model.edited();
        if (field === "url") {
          const image = input.closest(".widget-edit-row")?.querySelector(".profile-widget-icon");
          if (image) image.textContent = widgetIcon(link.url);
        }
        refreshStatus(root, model);
      }, `profile-link-${field}`);
    }
    for (const [action, to] of [["up", i - 1], ["down", i + 1], ["remove", i]] as const) {
      bindEvent(root.querySelector(`[data-widget-${action}="${i}"]`), "click", () => {
        if (action === "remove") links.splice(i, 1);
        else if (links[to]) [links[i], links[to]] = [links[to], links[i]];
        changed(Math.min(to, links.length - 1));
      }, `profile-link-${action}`);
    }
  }
}

export function attachProfileEditor(): void {
  const model = draft;
  if (!model?.active) { releaseDraft(); return; }
  const root = uiContext.rootEl.querySelector<HTMLElement>(".profile-editor");
  if (!root) return;
  model.bindPreviews(root);
  refreshStatus(root, model);
  bindFields(root, model);
  bindLinks(root, model);
  delegate(root, "#profile-save", "click", () => void model.save(), "profile-save");
  delegate(root, "#profile-reset", "click", () => {
    if (model.saving) return;
    resetEditedControls(root);
    releaseDraft();
    if (model.catalog && uiContext.state.me) {
      draft = new ProfileDraft(uiContext.state.me);
      draft.catalog = model.catalog;
      draft.catalogScroll = model.catalogScroll;
    }
    render(new Set(["modal"]));
  }, "profile-reset");
}
