import { t } from "../i18n";
import { icon } from "../icons";
import { resolveUserPresence } from "../presence";
import { collectionById, profileCollections, profileOptions } from "../profileCollections";
import { uiContext } from "../state";
import type { Me, MessageCardPreset } from "../types";
import { escapeHtml } from "../util/html";
import { catalogBack, catalogTile } from "./appearanceCatalog";
import { badgeHtml, callCardBackground, nameGradientStyle } from "./callView";
import { renderProfileCardVisuals, widgetIcon } from "./profile";
import { messageCardClass } from "./profileAppearance";
import { profileCopy } from "./profileSettingsCopy";
import { changesCopy } from "./settingsChanges";
import { fieldLength, type ProfileDraft, type ProfileMedia, type StyleCatalog } from "./profileSettingsDraft";
import { renderAvatar } from "./shell";

const basePresets = [
  { id: "north", themeA: "#182b46", themeB: "#397d94", gradA: "#78d8ef", gradB: "#bac5ff", decoration: "frost", effect: "aurora" },
  { id: "sunset", themeA: "#602d53", themeB: "#aa633e", gradA: "#ffbe83", gradB: "#fa87be", decoration: "ember", effect: "sparkles" },
  { id: "garden", themeA: "#193e39", themeB: "#527458", gradA: "#80ddbf", gradB: "#e1dd92", decoration: "gold", effect: "rain" },
  { id: "dusk", themeA: "#2b2258", themeB: "#8457b9", gradA: "#d4b8ff", gradB: "#fdaed9", decoration: "rainbow", effect: "sparkles" },
  { id: "reef", themeA: "#0f4247", themeB: "#28609b", gradA: "#61e1d8", gradB: "#93cff9", decoration: "neon", effect: "pulse" },
  { id: "honey", themeA: "#582e23", themeB: "#a67224", gradA: "#ffcb74", gradB: "#ffe5b4", decoration: "gold", effect: "aurora" },
] as const;

const collections = profileCollections.map(({ id, palette: [themeA, themeB, gradA, gradB] }) => ({
  id, themeA, themeB, gradA, gradB, decoration: id, effect: id, messageCard: id,
}));
export const stylePresets = [...basePresets, ...collections];
type Preset = typeof stylePresets[number];
type ComponentKind = Exclude<StyleCatalog, "styles">;

const catalogKeys = { effect: "ps.all.effects", decoration: "ps.all.frames", "message-card": "ps.all.cards" } as const;

export function bioCounter(value: string): string {
  const used = fieldLength(value);
  return used < 450 ? "" : `${used} / 600 ${profileCopy().bytes}`;
}

export function presetSelected(sd: ProfileDraft["fields"], p: Preset): boolean {
  return sd.themeOn && sd.gradOn && sd.themeA === p.themeA && sd.themeB === p.themeB &&
    sd.gradA === p.gradA && sd.gradB === p.gradB && sd.effect === p.effect && sd.decoration === p.decoration &&
    (!("messageCard" in p) || sd.messageCard === p.messageCard);
}

export function profilePreview(me: Me, compact: boolean): string {
  const avatar = renderAvatar({
    avatarMediaId: me.avatarMediaId, fallbackText: me.displayName || me.username,
    sizePx: 76, className: "user-profile-avatar", decoration: me.avatarDecoration,
  });
  const mediaButton = (kind: ProfileMedia, content: string) => {
    const label = t(kind === "avatar" ? "pf.avatar.change" : "pf.banner.upload");
    return `<button type="button" class="profile-edit-${kind}" data-profile-upload="${kind}"
       aria-label="${label}" data-tooltip="${label}">${content}<span>${icon("pencil", { size: 15 })}</span></button>`;
  };
  return renderProfileCardVisuals({
    ...me, presenceMode: resolveUserPresence(me.id, me).mode,
  }, compact ? {} : { close: mediaButton("banner", ""), avatar: mediaButton("avatar", avatar) });
}

function previewName(me: Me): string {
  return `<span${nameGradientStyle(me.nameGradient ?? "")}>${escapeHtml(me.displayName || me.username)}</span>
    ${badgeHtml(me.badgeEmoji ?? "", me.badgeLabel ?? "")}`;
}

function smallAvatar(me: Me): string {
  return renderAvatar({
    avatarMediaId: me.avatarMediaId, fallbackText: me.displayName || me.username,
    sizePx: 30, decoration: me.avatarDecoration,
  });
}

export function memberPreview(me: Me): string {
  return `${smallAvatar(me)}<div class="profile-sample-name">${previewName(me)}</div>`;
}

export function messagePreview(me: Me): string {
  return `${smallAvatar(me)}
    <div class="message-content${messageCardClass(me.messageCard ?? "")}">
      <div class="message-meta">${previewName(me)}</div>
      <div class="message-body">${t("ps.message_card.preview")}</div>
    </div>`;
}

function previewColumn(me: Me, compact: boolean): string {
  return `<aside class="profile-editor-preview" aria-label="${t("pf.preview")}">
    <div id="profile-editor-preview" class="settings-profile-head">
      ${profilePreview(me, compact)}
    </div>
    <div class="profile-message-card-preview" role="group" aria-label="${profileCopy().inChat}">
      ${messagePreview(me)}
    </div>
  </aside>`;
}

function mediaAction(kind: "avatar" | "banner", model: ProfileDraft, me: Me): string {
  const changed = kind in model.images;
  const hasImage = kind === "avatar" ? me.avatarMediaId : me.bannerMediaId;
  const undo = changed ? profileCopy().revert : t(`pf.${kind}.remove`);
  return `<div class="profile-media-buttons">
    <button type="button" id="profile-${kind}-upload" class="ghost" data-profile-upload="${kind}">
      ${icon(kind === "avatar" ? "person" : "image", { size: 16 })}
      ${t(kind === "avatar" ? "pf.avatar.change" : "pf.banner.upload")}
    </button>
    ${changed || hasImage ? `<button type="button" id="profile-${kind}-remove"
      data-profile-remove="${kind}" class="ghost profile-icon-button${changed ? "" : " profile-delete"}"
      aria-label="${undo}" data-tooltip="${undo}">${icon(changed ? "rewind" : "trash", { size: 15 })}</button>` : ""}
  </div>`;
}

function identity(model: ProfileDraft, me: Me): string {
  const fields = model.fields;
  return `<section class="profile-editor-section profile-public-fields" aria-labelledby="profile-public-title">
    <header>
      <h3 id="profile-public-title">${t("pf.section.public")}</h3>
      <span class="profile-save-feedback" role="status">${model.saved ? profileCopy().saved : ""}</span>
    </header>
    <label for="profile-display-input">${t("pf.displayname")}</label>
    <input id="profile-display-input" type="text" maxlength="64" autocomplete="off"
           placeholder="${escapeHtml(me.username)}" value="${escapeHtml(fields.displayName)}"/>
    <div class="profile-bio-label">
      <label for="profile-bio-input">${t("pf.bio")}</label>
      <span id="profile-bio-remaining">${bioCounter(fields.bio)}</span>
    </div>
    <textarea id="profile-bio-input" maxlength="600" rows="3" aria-describedby="profile-bio-remaining"
       placeholder="${t("pf.bio.ph")}">${escapeHtml(fields.bio)}</textarea>
    <div class="profile-banner-tone">
      <label for="profile-banner-color-input" data-tooltip="${t("pf.bannercolor.hint")}">${t("pf.bannercolor")}</label>
      <input id="profile-banner-color-input" type="color" aria-label="${t("pf.bannercolor")}"
        value="${escapeHtml(fields.bannerColor || "#5865f2")}" />
      <button type="button" id="profile-banner-color-clear" class="ghost profile-icon-button"
        aria-label="${t("pf.clear")}" data-tooltip="${t("pf.clear")}" ${fields.bannerColor ? "" : "disabled"}>
        ${icon("rewind", { size: 15 })}
      </button>
    </div>
    <div class="profile-media-actions">${mediaAction("avatar", model, me)}${mediaAction("banner", model, me)}</div>
  </section>`;
}

function renderProfileGradient(
  kind: "theme" | "grad",
  enabled: boolean,
  colors: [string, string],
): string {
  const label = t(`ps.${kind}`);
  return `
    <div class="profile-gradient-control">
      <label class="settings-check">
        <input type="checkbox" id="ps-${kind}-on" ${enabled ? "checked" : ""} />
        <span>${label}</span>
      </label>
      <div class="profile-gradient-stops">
        ${colors.map((color, i) => `<input type="color" id="ps-${kind}-${i === 0 ? "a" : "b"}" aria-label="${escapeHtml(label)} — ${t(i === 0 ? "ps.color.first" : "ps.color.second")}" value="${escapeHtml(color)}" ${enabled ? "" : "disabled"} />`).join("")}
      </div>
    </div>
  `;
}

function sample(kind: ComponentKind, id: string, initial: string): string {
  if (kind === "effect") {
    const palette = collectionById(id)?.palette;
    const bg = palette ? ` style="background:linear-gradient(130deg, ${palette[0]}, ${palette[1]})"` : "";
    return `<span aria-hidden="true" class="effect-sample"${bg}>${id ? `<i class="profile-effect profile-effect-${id}"></i>` : ""}</span>`;
  }
  if (kind === "decoration")
    return `<span aria-hidden="true" class="avatar-pic deco-sample ${id ? "avatar-deco-" + id : ""}"><span class="avatar-letter">${escapeHtml(initial)}</span></span>`;
  return `<span class="profile-message-card-swatch${messageCardClass(id as MessageCardPreset)}" aria-hidden="true"><i></i><i></i></span>`;
}

function choices(kind: ComponentKind, model: ProfileDraft, me: Me): string {
  const prefix = kind === "decoration" ? "deco" : kind === "effect" ? "fx" : "message_card";
  const value = kind === "message-card" ? model.fields.messageCard : model.fields[kind];
  const options = [
    { id: "", label: t(`ps.${prefix}.none`) },
    ...(kind === "decoration" ? uiContext.AVATAR_DECORATIONS : kind === "effect" ? uiContext.PROFILE_EFFECTS
      : profileOptions("card")),
  ];
  // Keep the summary at three same-size tiles even when the selection is deep in the catalog.
  const selected = options.find(o => o.id === value && o.id !== "") ?? options[1];
  const visible = model.catalog ? options : [options[0], selected];
  const initial = Array.from(me.displayName || me.username)[0]?.toUpperCase() ?? "A";
  return `<fieldset class="style-choices" data-choices="${kind}">
    <legend>${t(`ps.${prefix}`)}</legend>
    <div class="style-options">
      ${visible.map(o => {
        const collection = model.catalog && collectionById(o.id);
        return `<label class="style-choice">
          <input type="radio" name="ps-${kind}" value="${o.id}" ${o.id === value ? "checked" : ""} />
          ${sample(kind, o.id, initial)}<span>${escapeHtml(o.label)}${collection
            ? `<small aria-hidden="true">${escapeHtml(t(`ap.scene.${collection.id}`))}</small>` : ""}</span>
        </label>`;
      }).join("")}
      ${model.catalog ? "" : catalogTile(t(catalogKeys[kind]), options.length, `data-open-catalog="${kind}"`)}
    </div>
  </fieldset>`;
}

function styleLabel(p: Preset): string {
  if ("messageCard" in p) return t(`ap.scene.${p.id}`);
  return p.id === "dusk" || p.id === "reef" || p.id === "honey" ? profileCopy()[p.id] : t(`ps.${p.id}`);
}

function presetTile(p: Preset, fields: ProfileDraft["fields"], preview = ""): string {
  const title = escapeHtml(styleLabel(p));
  const banner = preview ? `<span class="collection-banner" aria-hidden="true">
      <span class="profile-effect profile-effect-${p.effect}"></span>
      ${sample("decoration", p.decoration, preview)}
    </span>` : `<i aria-hidden="true"></i>`;
  return `<button type="button" class="${preview ? "collection-tile style-choice" : "style-preset"}"
        data-style-preset="${p.id}" aria-label="${title}" aria-pressed="${presetSelected(fields, p)}"
        style="--preset-a:${p.themeA};--preset-b:${p.themeB};--preset-highlight:${p.gradA}">
      ${banner}${title}
      <span class="profile-style-picked">${icon("check", { size: 16 })}</span>
    </button>`;
}

function styleCatalog(model: ProfileDraft, me: Me): string {
  const initial = Array.from(me.displayName || me.username)[0]?.toUpperCase() ?? "A";
  const group = (title: string, presets: readonly Preset[]) => `<section>
      <h3>${escapeHtml(title)}</h3>
      <div class="collection-grid">${presets.map(p => presetTile(p, model.fields, initial)).join("")}</div>
    </section>`;
  return `<div class="profile-collection-groups">
    ${group(t("ap.collection"), collections)}
    ${group(profileCopy().classic, basePresets)}
  </div>`;
}

function resetStyleButton(model: ProfileDraft): string {
  const f = model.fields;
  const clear = !f.themeOn && !f.gradOn && !f.decoration && !f.effect && !f.messageCard;
  return `<button type="button" class="ghost profile-clear-style" data-clear-style aria-pressed="${clear}">
    ${icon(clear ? "check" : "rewind", { size: 15 })}${profileCopy().noStyle}
  </button>`;
}

function styleSection(model: ProfileDraft, me: Me): string {
  const sd = model.fields;
  const collection = collections.find(p => presetSelected(sd, p));
  const quick = collection ? [collection, ...basePresets.slice(0, 5)] : basePresets;
  return `<section class="profile-editor-section profile-style-section" aria-labelledby="profile-style-title">
    <header>
      <h3 id="profile-style-title">${t("ps.title")}</h3>
      <div class="profile-style-actions">
        ${resetStyleButton(model)}
        ${catalogTile(profileCopy().allStyles, stylePresets.length, 'data-open-catalog="styles"')}
      </div>
    </header>
    <div class="style-preset-row" role="group" aria-label="${t("ps.presets")}">
      ${quick.map(p => presetTile(p, sd)).join("")}
    </div>
    <div class="profile-style-adjust">
      <div class="profile-style-colors">
        ${renderProfileGradient("theme", sd.themeOn, [sd.themeA, sd.themeB])}
        ${renderProfileGradient("grad", sd.gradOn, [sd.gradA, sd.gradB])}
      </div>
      <fieldset class="profile-badge-editor">
        <legend>${t("ps.badge")}</legend>
        <div class="profile-badge-fields">
          <div class="profile-badge-emoji">
            <input type="text" id="ps-badge-emoji" maxlength="16" spellcheck="false" aria-label="${t("ps.badge.emoji")}" placeholder="✨" value="${escapeHtml(sd.badgeEmoji)}" />
            <button type="button" id="ps-badge-picker" class="ghost" aria-haspopup="dialog" aria-label="${t("ps.badge.pick")}" data-tooltip="${t("ps.badge.pick")}">${icon("smile", { size: 18 })}</button>
          </div>
          <input type="text" id="ps-badge-label" maxlength="48" aria-label="${t("ps.badge.label.ph")}" placeholder="${t("ps.badge.label.ph")}" value="${escapeHtml(sd.badgeLabel)}" />
        </div>
        <div class="profile-member-preview" role="group" aria-label="${profileCopy().inList}">${memberPreview(me)}</div>
      </fieldset>
    </div>
    <div class="profile-style-collections">
      ${choices("decoration", model, me)}
      ${choices("effect", model, me)}
      ${choices("message-card", model, me)}
    </div>
  </section>`;
}

export function callPreview(model: ProfileDraft, me: Me): string {
  const local = me.callCard === "custom" ? !!model.images.callCard : me.callCard === "banner" && !!model.images.banner;
  return `${callCardBackground(me, true, local)}
    ${renderAvatar({
      avatarMediaId: me.avatarMediaId, fallbackText: me.displayName || me.username,
      sizePx: 68, decoration: me.avatarDecoration,
    })}
    <span class="profile-call-caption">${previewName(me)}</span>`;
}

function callCardSection(model: ProfileDraft, me: Me): string {
  const copy = profileCopy();
  const f = model.fields;
  const hasPhoto = !!(model.images.callCard || uiContext.state.me?.callCardMediaId);
  const mode = (id: string, label: string) => `<button type="button" class="profile-call-mode"
    data-call-card-select="${id}" aria-pressed="${f.callCard === id}">${escapeHtml(label)}</button>`;
  const canRemove = !!model.images.callCard || f.callCard === "custom";
  const removeLabel = model.images.callCard ? copy.revert : copy.callClear;
  return `<section class="profile-editor-section profile-call-section" aria-labelledby="profile-call-title">
    <header>
      <h3 id="profile-call-title">${t("ap.voiceTiles")}</h3>
      <span class="settings-hint">${copy.callPreview}</span>
    </header>
    <div class="profile-call-editor">
      <div class="profile-call-preview" role="group" aria-label="${copy.callPreview}">
        ${callPreview(model, me)}
      </div>
      <div class="profile-call-controls">
        <div class="profile-call-modes" role="group" aria-labelledby="profile-call-title">
          ${mode("glass", t("ap.tile.glass"))}
          ${mode("profile", t("ap.tile.profile"))}
          ${mode("banner", t("ap.tile.banner"))}
          ${mode("colors", copy.callColors)}
        </div>
        ${f.callCard === "colors" ? `<div class="profile-gradient-stops">
          ${[f.callA, f.callB].map((value, i) => `<input type="color" id="ps-call-${i === 0 ? "a" : "b"}"
            aria-label="${copy.callColors} — ${t(i === 0 ? "ps.color.first" : "ps.color.second")}" value="${escapeHtml(value)}"/>`).join("")}
        </div>` : ""}
        <div class="profile-call-palette" role="group" aria-label="${t("ap.collection")}">
          ${collections.map(({ id }) => `<button type="button" data-call-card-select="${id}"
            aria-pressed="${f.callCard === id}" aria-label="${t(`ap.scene.${id}`)}" data-tooltip="${t(`ap.scene.${id}`)}">
            ${callCardBackground({ callCard: id })}${icon("check", { size: 16 })}
          </button>`).join("")}
        </div>
        <div class="profile-media-buttons">
          ${hasPhoto ? mode("custom", copy.callPhoto) : ""}
          <button type="button" class="ghost" id="profile-callCard-upload" data-profile-upload="callCard">
            ${icon("image", { size: 16 })}${hasPhoto ? copy.callChange : copy.callUpload}
          </button>
          ${canRemove ? `<button type="button" class="ghost profile-icon-button${model.images.callCard ? "" : " profile-delete"}"
            id="profile-callCard-remove" data-profile-remove="callCard" aria-label="${removeLabel}" data-tooltip="${removeLabel}">
            ${icon(model.images.callCard ? "rewind" : "trash", { size: 15 })}
          </button>` : ""}
        </div>
      </div>
    </div>
  </section>`;
}

function widgetSection(model: ProfileDraft): string {
  const links = model.links;
  const content = model.linksFailed
    ? `<div class="profile-widget-error" role="alert">${profileCopy().loadingFailed}
        <button type="button" class="ghost" id="pw-retry">${t("common.retry")}</button></div>`
    : !links ? `<span class="settings-hint">${t("common.loading")}</span>`
    : links.map((link, i) => `
      <div class="widget-edit-row">
        <span class="profile-widget-icon" aria-hidden="true">${widgetIcon(link.url)}</span>
        <input type="text" maxlength="48" aria-label="${t("pw.name.ph")}" placeholder="${t("pw.name.ph")}"
          value="${escapeHtml(link.label)}" data-widget-label="${i}" class="widget-edit-label"/>
        <input type="url" maxlength="300" aria-label="${t("pw.url")}" placeholder="https://…"
          value="${escapeHtml(link.url)}" data-widget-url="${i}" class="widget-edit-url"/>
        <div class="profile-widget-actions">
          <button type="button" class="ghost profile-icon-button" data-widget-up="${i}" aria-label="${t("pw.up")}" data-tooltip="${t("pw.up")}"
            ${i === 0 ? "disabled" : ""}>${icon("chevron-down", { size: 17 })}</button>
          <button type="button" class="ghost profile-icon-button" data-widget-down="${i}" aria-label="${t("pw.down")}" data-tooltip="${t("pw.down")}"
            ${i === links.length - 1 ? "disabled" : ""}>${icon("chevron-down", { size: 17 })}</button>
          <button type="button" class="ghost profile-icon-button profile-delete" data-widget-remove="${i}" aria-label="${t("common.delete")}" data-tooltip="${t("common.delete")}">
            ${icon("trash", { size: 15 })}</button>
        </div>
      </div>`).join("");
  return `<section class="profile-editor-section profile-widgets-section" aria-labelledby="pw-title">
    <header>
      <div><h3 id="pw-title">${t("pw.title")}</h3><span class="settings-hint">${profileCopy().links}</span></div>
      <div class="profile-widget-tools">
        ${links ? `<small>${links.length} / 8</small>` : ""}
        ${links && links.length < 8 ? `<button type="button" id="pw-add" class="ghost">${t("pw.add")}</button>` : ""}
      </div>
    </header>
    ${content}
  </section>`;
}

export function draftStatus(model: ProfileDraft): string {
  const copy = changesCopy();
  const dirty = model.dirty;
  return `<div class="profile-edit-status" id="profile-edit-status" ${model.error ? 'role="alert"' : 'role="status"'}>
    ${escapeHtml(model.error?.message ?? (model.saving ? t("common.saving") : copy.unsaved))}
    </div>
    <div class="profile-edit-actions">
      <button type="button" class="ghost" id="profile-reset" ${model.saving ? "disabled" : ""}>${dirty ? copy.reset : t("common.close")}</button>
      ${dirty ? `<button type="button" class="primary" id="profile-save" ${model.saving ? "disabled" : ""}>
        ${model.saving ? t("common.saving") : t("common.save")}
      </button>` : ""}
    </div>`;
}

export function editorMarkup(model: ProfileDraft, current: Me): string {
  const me = model.preview(current);
  const catalog = model.catalog;
  const layout = catalog ? `<section class="appearance-catalog profile-catalog">
    <header class="profile-catalog-header">
      ${catalogBack(catalog === "styles" ? profileCopy().allStyles : t(catalogKeys[catalog]), "data-catalog-back", "profile")}
      <span class="profile-save-feedback" role="status">${model.saved ? profileCopy().saved : ""}</span>
      ${catalog === "styles" ? resetStyleButton(model) : ""}
    </header>
    <div class="profile-catalog-body">
      ${previewColumn(me, true)}
      ${catalog === "styles" ? styleCatalog(model, me) : choices(catalog, model, me)}
    </div>
  </section>` : `<div class="profile-editor-identity">
    ${previewColumn(me, false)}
    ${identity(model, current)}
  </div>
  ${styleSection(model, me)}
  ${callCardSection(model, me)}
  ${widgetSection(model)}`;
  return `<div class="profile-editor">
    <fieldset class="profile-editor-controls" ${model.saving ? "disabled" : ""}>
      ${layout}
    </fieldset>
    <div class="profile-edit-bar" ${model.dirty || model.error ? "" : "hidden"}>${draftStatus(model)}</div>
  </div>`;
}
