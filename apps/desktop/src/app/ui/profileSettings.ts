import { confirmDialog } from "../dialogs";
import { bindEvent, delegate, patchChildren } from "../dom";
import { openEmojiPicker } from "../emojiPicker";
import { describeError } from "../errors";
import type { Locale, TimeFormat } from "../i18n";
import { setLocale, setTimeFormat, t } from "../i18n";
import { icon } from "../icons";
import { resolveUserPresence } from "../presence";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type {
  Me,
  MessageCardPreset,
  ProfileFieldOpts,
  ProfileStyleDraft,
  ProfileWidget,
  SettingsTab,
} from "../types";
import { escapeHtml } from "../util/html";
import { findSettingsTab, settingsSearchIndex } from "./activity";
import { badgeHtml, nameGradientStyle, parseGradient } from "./callView";
import { hydrateMedia } from "./media";
import { renderProfileCardVisuals, widgetIcon } from "./profile";
import { applyUserAppearanceUpdate, messageCardClass, normalizeMessageCard } from "./profileAppearance";
import { attachSettingsAppearanceHandlers } from "./settingsAppearance";
import { catalogBack, catalogScroll, catalogTile, restoreCatalogScroll } from "./appearanceCatalog";
import { attachSettingsHotkeysHandlers } from "./settingsHotkeys";
import { attachSettingsNotificationsHandlers } from "./settingsNotifications";
import { attachSettingsPrivacyHandlers } from "./settingsPrivacy";
import { attachSettingsServerHandlers } from "./settingsServer";
import {
  attachSettingsVoiceHandlers,
  stopVoiceTestsIfNotActive,
} from "./voiceSettings";

type SaveFeedback = { message: string; error?: boolean } | null;
let widgetsFeedback: SaveFeedback = null;
let styleFeedback: SaveFeedback = null;

function renderSaveFeedback(feedback: SaveFeedback): string {
  return `<span class="profile-save-feedback${feedback?.error ? " error" : ""}" role="status">${escapeHtml(feedback?.message ?? "")}</span>`;
}

function clearSaveFeedback(section: string): void {
  const feedback = uiContext.rootEl.querySelector(`${section} .profile-save-feedback`);
  feedback?.classList.remove("error");
  feedback?.replaceChildren();
}

function renderSettingsProfilePreview(me: Me): string {
  const edit = uiContext.state.profileEdit;
  const draft = uiContext.profileStyleDraft ?? styleDraftFromMe(me);
  return renderProfileCardVisuals({
    ...me,
    displayName: edit.field === "displayName" ? edit.draftDisplayName.trim() : me.displayName,
    bio: edit.field === "bio" ? edit.draftBio : me.bio,
    bannerColor: edit.field === "bannerColor" ? edit.draftBannerColor : me.bannerColor,
    profileTheme: draft.themeOn ? `${draft.themeA},${draft.themeB}` : "",
    nameGradient: draft.gradOn ? `${draft.gradA},${draft.gradB}` : "",
    badgeEmoji: draft.badgeEmoji.trim(),
    badgeLabel: draft.badgeLabel.trim(),
    avatarDecoration: draft.decoration,
    profileEffect: draft.effect,
    presenceMode: resolveUserPresence(me.id, me).mode,
  });
}

export function updateSettingsProfilePreview(): void {
  const me = uiContext.state.me;
  const preview = uiContext.rootEl.querySelector<HTMLElement>("#profile-editor-preview");
  if (!me || !preview) return;
  patchChildren(preview, renderSettingsProfilePreview(me));
  hydrateMedia(preview);
  const messagePreview = uiContext.rootEl.querySelector<HTMLElement>(".profile-message-card-preview");
  if (messagePreview) patchChildren(messagePreview, renderMessageCardExample(me, uiContext.profileStyleDraft ?? styleDraftFromMe(me)));
}

function renderProfileMediaActions(me: Me): string {
  const media = [
    { kind: "avatar", label: t("pf.media.avatar"), update: t("pf.avatar.change"), remove: t("pf.avatar.remove"), uploaded: me.avatarMediaId },
    { kind: "banner", label: t("pf.media.banner"), update: t("pf.banner.upload"), remove: t("pf.banner.remove"), uploaded: me.bannerMediaId },
  ];
  return `
    <div class="profile-media-actions">
      ${media.map(({ kind, label, update, remove, uploaded }) => `
        <div class="profile-media-row">
          <span>${escapeHtml(label)}</span>
          <div class="profile-media-buttons">
            <button type="button" id="profile-${kind}-upload" class="ghost">${escapeHtml(update)}</button>
            ${uploaded ? `<button type="button" id="profile-${kind}-remove" class="ghost danger" aria-label="${escapeHtml(remove)}" data-tooltip="${escapeHtml(remove)}">${icon("trash", { size: 15 })}</button>` : ""}
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

type StyleCatalog = "effect" | "decoration" | "message-card";
let activeCatalog: StyleCatalog | null = null;
let profileCatalogScroll = 0;
const catalogKeys = { effect: "ps.all.effects", decoration: "ps.all.frames", "message-card": "ps.all.cards" } as const;

function catalogButton(kind: StyleCatalog, count: number): string {
  return catalogTile(t(catalogKeys[kind]), count, `data-open-catalog="${kind}" aria-expanded="false"`);
}

export function renderSettingsProfileTab(): string {
  const me = uiContext.state.me;
  if (!me) return "";
  const editing = uiContext.state.profileEdit.field;
  if (activeCatalog) {
    const draft = ensureStyleDraft();
    return `<section class="appearance-catalog">${catalogBack(t(catalogKeys[activeCatalog]), "data-catalog-back", "profile")}
      ${activeCatalog === "message-card" ? renderMessageCardSettings(me, draft) : profileChoices(activeCatalog, draft)}</section>`;
  }
  const mediaStatus = uiContext.state.profileEdit.mediaStatus;
  const mediaMessage = mediaStatus && ("key" in mediaStatus ? t(mediaStatus.key) : mediaStatus.error);
  return `
    <div class="profile-editor">
      <aside class="profile-editor-preview" aria-labelledby="profile-preview-title">
        <h3 id="profile-preview-title">${t("pf.preview")}</h3>
        <div id="profile-editor-preview" class="settings-profile-head">
          ${renderSettingsProfilePreview(me)}
        </div>
      </aside>
      <div class="profile-editor-main">
        <section class="profile-editor-section">
          <h3>${t("pf.section.public")}</h3>
          ${renderProfileMediaActions(me)}
          <div class="settings-hint" role="status">${escapeHtml(mediaMessage ?? "")}</div>
          <div class="profile-card-fields">
      ${renderProfileField({
        label: t("pf.displayname"),
        value: me.displayName || "—",
        field: "displayName",
        editing: editing === "displayName",
        body: renderProfileEditDisplayName(me.displayName ?? ""),
      })}
      ${renderProfileField({
        label: t("pf.bio"),
        value: me.bio || "—",
        field: "bio",
        editing: editing === "bio",
        body: renderProfileEditBio(),
      })}
      ${renderProfileField({
        label: t("pf.bannercolor"),
        value: me.bannerColor || t("ap.accent.default"),
        field: "bannerColor",
        editing: editing === "bannerColor",
        body: renderProfileEditBannerColor(),
      })}
          </div>
        </section>
        ${renderProfileStyleSection(me)}
        ${renderProfileWidgetsSection()}
        <section class="profile-editor-section">
          <h3>${t("pf.section.account")}</h3>
          <div class="profile-card-fields">
      ${renderProfileField({
        label: t("pf.username"),
        value: "@" + me.username,
        field: "username",
        editing: false,
        disabled: true,
        disabledHint: t("pf.username.hint"),
        body: "",
      })}
      ${renderProfileField({
        label: t("pf.email"),
        value: me.email,
        field: "email",
        editing: false,
        disabled: true,
        disabledHint: t("pf.email.hint"),
        body: "",
      })}
      ${renderProfileField({
        label: t("pf.password"),
        value: "••••••••",
        field: "password",
        editing: editing === "password",
        body: renderProfileEditPassword(),
      })}
          </div>
        </section>
      </div>
    </div>
  `;
}

export function renderProfileWidgetsSection(): string {
  const rows =
    uiContext.widgetsDraft === null
      ? `<div class="settings-hint">${t("common.loading")}</div>`
      : uiContext.widgetsDraft.length === 0
        ? `<div class="settings-hint" style="margin:8px 0">${t("pw.empty")}</div>`
        : uiContext.widgetsDraft
            .map(
              (w, i) => `
          <div class="widget-edit-row">
            <span class="profile-widget-icon">${widgetIcon(w.url)}</span>
            <input type="text" maxlength="48" aria-label="${t("pw.name.ph")}" placeholder="${t("pw.name.ph")}" value="${escapeHtml(w.label)}" data-widget-label="${i}" class="widget-edit-label" />
            <input type="text" maxlength="300" aria-label="${t("pw.url")}" placeholder="https://…" value="${escapeHtml(w.url)}" data-widget-url="${i}" class="widget-edit-url" />
            <div class="profile-widget-actions">
              <button type="button" class="ghost" data-widget-up="${i}" aria-label="${t("pw.up")}" data-tooltip="${t("pw.up")}" ${i === 0 ? "disabled" : ""}>↑</button>
              <button type="button" class="ghost" data-widget-down="${i}" aria-label="${t("pw.down")}" data-tooltip="${t("pw.down")}" ${i === (uiContext.widgetsDraft?.length ?? 0) - 1 ? "disabled" : ""}>↓</button>
              <button type="button" class="ghost danger" data-widget-remove="${i}" aria-label="${t("common.delete")}" data-tooltip="${t("common.delete")}">✕</button>
            </div>
          </div>
        `,
            )
            .join("");
  const canAdd = (uiContext.widgetsDraft?.length ?? 0) < 8;
  return `
    <section class="profile-editor-section profile-widgets-section">
      <h3>${t("pw.title")}</h3>
      <small class="settings-hint">
        ${t("pw.hint")}
      </small>
      <fieldset class="profile-editor-controls" ${uiContext.widgetsSaving ? "disabled" : ""}>
        ${rows}
        ${canAdd && uiContext.widgetsDraft !== null ? `<button type="button" id="pw-add" class="ghost">${t("pw.add")}</button>` : ""}
      </fieldset>
      <div class="profile-section-footer">
        ${renderSaveFeedback(widgetsFeedback)}
        ${uiContext.widgetsDraft !== null ? `<button type="button" id="pw-save" class="profile-widgets-save" ${uiContext.widgetsSaving ? "disabled" : ""}>${uiContext.widgetsSaving ? t("common.saving") : t("pw.save")}</button>` : ""}
      </div>
    </section>
  `;
}

export async function loadMyWidgets(): Promise<void> {
  if (uiContext.widgetsLoading || !uiContext.state.me) return;
  uiContext.widgetsLoading = true;
  try {
    const data = await uiContext.httpClient.get<{ items: ProfileWidget[] }>(
      `/api/v1/users/${uiContext.state.me.id}/widgets`,
    );
    uiContext.widgetsDraft = data.items ?? [];
  } catch {
    uiContext.widgetsDraft = [];
  } finally {
    uiContext.widgetsLoading = false;
    render();
  }
}

export async function saveMyWidgets(): Promise<void> {
  if (!uiContext.widgetsDraft || uiContext.widgetsSaving) return;
  // Пустые строки молча выкидываем — юзер добавил ряд и передумал.
  const cleaned = uiContext.widgetsDraft.filter(
    (w) => w.label.trim() !== "" || w.url.trim() !== "",
  );
  uiContext.widgetsSaving = true;
  widgetsFeedback = null;
  render();
  try {
    const data = await uiContext.httpClient.put<{ items: ProfileWidget[] }>(
      "/api/v1/users/me/widgets",
      {
        widgets: cleaned.map((w) => ({
          kind: w.kind,
          label: w.label.trim(),
          url: w.url.trim(),
        })),
      },
    );
    uiContext.widgetsDraft = data.items ?? [];
    widgetsFeedback = { message: t("pw.saved") };
  } catch (err) {
    widgetsFeedback = { message: describeError(err), error: true };
  } finally {
    uiContext.widgetsSaving = false;
    render();
  }
}

export function styleDraftFromMe(me: Me): ProfileStyleDraft {
  const theme = parseGradient(me.profileTheme);
  const grad = parseGradient(me.nameGradient);
  return {
    themeOn: !!theme,
    themeA: theme?.[0] ?? "#1e1f22",
    themeB: theme?.[1] ?? "#5865f2",
    gradOn: !!grad,
    gradA: grad?.[0] ?? "#5865f2",
    gradB: grad?.[1] ?? "#eb459e",
    badgeEmoji: me.badgeEmoji ?? "",
    badgeLabel: me.badgeLabel ?? "",
    decoration: me.avatarDecoration ?? "",
    effect: me.profileEffect ?? "",
    messageCard: normalizeMessageCard(me.messageCard),
  };
}

export function ensureStyleDraft(): ProfileStyleDraft {
  if (!uiContext.profileStyleDraft && uiContext.state.me)
    uiContext.profileStyleDraft = styleDraftFromMe(uiContext.state.me);
  return (
    uiContext.profileStyleDraft ??
    styleDraftFromMe({ badgeEmoji: "", badgeLabel: "" } as Me)
  );
}

const stylePresets = [
  { id: "north", themeA: "#182b46", themeB: "#397d94", gradA: "#78d8ef", gradB: "#bac5ff", decoration: "frost", effect: "aurora" },
  { id: "sunset", themeA: "#602d53", themeB: "#aa633e", gradA: "#ffbe83", gradB: "#fa87be", decoration: "ember", effect: "sparkles" },
  { id: "garden", themeA: "#193e39", themeB: "#527458", gradA: "#80ddbf", gradB: "#e1dd92", decoration: "gold", effect: "rain" },
] as const;

function renderStyleChoices(kind: "effect" | "decoration", label: string, value: string, options: { id: string; name: string }[]): string {
  return `<fieldset class="style-choices"><legend>${label}</legend><div class="style-options">${options.filter((o,i) => activeCatalog === kind || i < 2 || o.id === value).map(o => {
    const sample = kind === "effect"
      ? `<span aria-hidden="true" class="effect-sample"><i class="profile-effect profile-effect-${o.id}"></i></span>`
      : `<span aria-hidden="true" class="avatar-pic deco-sample ${o.id ? "avatar-deco-" + o.id : ""}">A</span>`;
    return `<label class="style-choice"><input type="radio" name="ps-${kind}" value="${o.id}" ${o.id === value ? "checked" : ""} />${sample}<span>${escapeHtml(o.name)}</span></label>`;
  }).join("")}${activeCatalog ? "" : catalogButton(kind, options.length)}</div></fieldset>`;
}

function profileChoices(kind: "effect" | "decoration", draft: ProfileStyleDraft): string {
  const effects = kind === "effect";
  const prefix = effects ? "fx" : "deco";
  const items = effects ? uiContext.PROFILE_EFFECTS : uiContext.AVATAR_DECORATIONS;
  return renderStyleChoices(kind, t(`ps.${prefix}`), draft[kind], [
    {id: "", name:t(`ps.${prefix}.none`)}, ...items.map(item => ({id:item.id, name:t(`${prefix}.${item.id}`)}))
  ]);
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

export function renderProfileStyleSection(me: Me): string {
  const sd = uiContext.profileStyleDraft ?? styleDraftFromMe(me);
  return `
    <section class="profile-editor-section profile-style-section">
      <h3>${t("ps.title")}</h3>
      <fieldset class="profile-editor-controls" ${uiContext.profileStyleSaving ? "disabled" : ""}>
      <div class="style-preset-row" role="group" aria-label="${t("ps.presets")}">
        ${stylePresets.map(p => `<button type="button" class="style-preset" data-style-preset="${p.id}" style="--preset-a:${p.themeA};--preset-b:${p.themeB}"><i></i>${escapeHtml(t(`ps.${p.id}`))}</button>`).join("")}
      </div>
      ${renderProfileGradient("theme", sd.themeOn, [sd.themeA, sd.themeB])}
      ${renderProfileGradient("grad", sd.gradOn, [sd.gradA, sd.gradB])}
      <fieldset class="profile-badge-editor">
        <legend>${t("ps.badge")}</legend>
        <div class="profile-badge-fields">
          <div class="profile-badge-emoji">
            <input type="text" id="ps-badge-emoji" maxlength="8" spellcheck="false" aria-label="${t("ps.badge.emoji")}" placeholder="✨" value="${escapeHtml(sd.badgeEmoji)}" />
            <button type="button" id="ps-badge-picker" class="ghost" aria-haspopup="dialog" aria-label="${t("ps.badge.pick")}" data-tooltip="${t("ps.badge.pick")}">${icon("smile", { size: 18 })}</button>
          </div>
          <input type="text" id="ps-badge-label" maxlength="48" aria-label="${t("ps.badge.label.ph")}" placeholder="${t("ps.badge.label.ph")}" value="${escapeHtml(sd.badgeLabel)}" />
        </div>
      </fieldset>
      ${profileChoices("decoration", sd)}
      ${profileChoices("effect", sd)}
      ${renderMessageCardSettings(me, sd)}
      </fieldset>
      <div class="profile-section-footer">
        ${renderSaveFeedback(styleFeedback)}
        <button type="button" id="ps-style-save" class="primary" ${uiContext.profileStyleSaving ? "disabled" : ""}>
          ${uiContext.profileStyleSaving ? t("common.saving") : t("ps.save")}
        </button>
      </div>
    </section>
  `;
}

function renderMessageCardSettings(me: Me, draft: ProfileStyleDraft): string {
  const options: { id: MessageCardPreset; label: string }[] = [
    { id: "", label: t("ps.message_card.none") },
    { id: "outline", label: t("ps.message_card.outline") },
    { id: "glass", label: t("ps.message_card.glass") },
    { id: "ribbon", label: t("ps.message_card.ribbon") },
    { id: "paper", label: t("ps.message_card.paper") },
  ];
  return `
    <fieldset class="style-choices profile-message-card-settings">
      <legend>${t("ps.message_card")}</legend>
      <div class="style-options">
        ${options.filter((o,i) => activeCatalog === "message-card" || i < 2 || o.id === draft.messageCard).map(({ id, label }) => `
          <label class="style-choice">
            <input type="radio" name="ps-message-card" value="${id}" ${draft.messageCard === id ? "checked" : ""} />
            <span class="profile-message-card-swatch${messageCardClass(id)}" aria-hidden="true"></span>
            <span>${escapeHtml(label)}</span>
          </label>
        `).join("")}
        ${activeCatalog ? "" : catalogButton("message-card", options.length)}
      </div>
      <div class="profile-message-card-preview">
        ${renderMessageCardExample(me, draft)}
      </div>
    </fieldset>
  `;
}

function renderMessageCardExample(me: Me, draft: ProfileStyleDraft): string {
  const edit = uiContext.state.profileEdit;
  const displayName = edit.field === "displayName" ? edit.draftDisplayName.trim() : me.displayName;
  const gradient = draft.gradOn ? `${draft.gradA},${draft.gradB}` : "";
  return `
    <div class="message-content${messageCardClass(draft.messageCard)}">
      <div class="message-meta">
        <span${nameGradientStyle(gradient)}>${escapeHtml(displayName || me.username)}</span>
        ${badgeHtml(draft.badgeEmoji.trim(), draft.badgeLabel.trim())}
      </div>
      <div class="message-body">${t("ps.message_card.preview")}</div>
    </div>`;
}

export async function saveProfileStyle(): Promise<void> {
  if (uiContext.profileStyleSaving) return;
  const sd =
    uiContext.profileStyleDraft ??
    (uiContext.state.me ? styleDraftFromMe(uiContext.state.me) : null);
  const userId = uiContext.state.me?.id;
  if (!sd || !userId) return;
  uiContext.profileStyleSaving = true;
  styleFeedback = null;
  render();
  try {
    const updated = await uiContext.httpClient.put<Me>("/api/v1/users/me", {
      profileTheme: sd.themeOn ? `${sd.themeA},${sd.themeB}` : "",
      nameGradient: sd.gradOn ? `${sd.gradA},${sd.gradB}` : "",
      badgeEmoji: sd.badgeEmoji.trim(),
      badgeLabel: sd.badgeLabel.trim(),
      avatarDecoration: sd.decoration,
      profileEffect: sd.effect,
      messageCard: sd.messageCard,
    });
    if (uiContext.state.me?.id !== userId) return;
    applyUserAppearanceUpdate(userId, {
      profileTheme: updated.profileTheme ?? "",
      nameGradient: updated.nameGradient ?? "",
      badgeEmoji: updated.badgeEmoji ?? "",
      badgeLabel: updated.badgeLabel ?? "",
      avatarDecoration: updated.avatarDecoration ?? "",
      profileEffect: updated.profileEffect ?? "",
      messageCard: updated.messageCard ?? "",
      updatedAt: updated.updatedAt,
    });
    uiContext.profileStyleDraft = null;
    styleFeedback = { message: t("ps.saved") };
  } catch (err) {
    styleFeedback = { message: describeError(err), error: true };
  } finally {
    uiContext.profileStyleSaving = false;
    render();
  }
}

export function renderProfileEditBio(): string {
  const pe = uiContext.state.profileEdit;
  const errBlock = pe.error
    ? `<div class="modal-error">${escapeHtml(pe.error)}</div>`
    : "";
  const remaining = 600 - pe.draftBio.length;
  return `
    <textarea id="profile-bio-input" maxlength="600" rows="4"
              placeholder="${t("pf.bio.ph")}">${escapeHtml(pe.draftBio)}</textarea>
    <div class="profile-field-hint" style="text-align:right;">${t("pf.bio.chars", { n: remaining })}</div>
    ${errBlock}
    <div class="profile-field-actions">
      <button class="ghost" data-profile-cancel>${t("common.cancel")}</button>
      <button id="profile-bio-save" class="primary" ${pe.saving ? "disabled" : ""}>
        ${pe.saving ? t("common.saving") : t("common.save")}
      </button>
    </div>
  `;
}

export function renderProfileEditBannerColor(): string {
  const pe = uiContext.state.profileEdit;
  const errBlock = pe.error
    ? `<div class="modal-error">${escapeHtml(pe.error)}</div>`
    : "";
  const colorValue = pe.draftBannerColor || "#5865f2";
  return `
    <div class="settings-slider-wrap" style="gap:12px; align-items:center;">
      <input id="profile-banner-color-input" type="color" aria-label="${t("pf.bannercolor")}" value="${escapeHtml(colorValue)}" />
      <span id="profile-banner-color-val" class="settings-hint">${pe.draftBannerColor ? "" : t("ap.accent.default")}</span>
      <button id="profile-banner-color-clear" class="ghost" aria-label="${t("pf.clear")}" data-tooltip="${t("pf.clear")}">${icon("x", { size: 14 })}</button>
    </div>
    <small class="profile-field-hint">${t("pf.bannercolor.hint")}</small>
    ${errBlock}
    <div class="profile-field-actions">
      <button class="ghost" data-profile-cancel>${t("common.cancel")}</button>
      <button id="profile-banner-color-save" class="primary" ${pe.saving ? "disabled" : ""}>
        ${pe.saving ? t("common.saving") : t("common.save")}
      </button>
    </div>
  `;
}

export function attachSettingsHandlers(): void {
  // I.2: тушим mic/cam тесты как только модалка закрылась или таб сменился —
  // вызываем безусловно (не только когда modal=settings), чтобы при закрытии
  // модалки стримы освобождались.
  stopVoiceTestsIfNotActive();
  // I.10: при закрытии модалки сбрасываем sessions-кеш, чтобы следующее
  // открытие privacy-таба перетянуло актуальный список.
  if (uiContext.state.modal !== "settings") {
    activeCatalog = null;
    uiContext._sessions = null;
    uiContext._sessionsError = null;
    uiContext.profileStyleDraft = null;
    uiContext.widgetsDraft = null;
    widgetsFeedback = null;
    styleFeedback = null;
    return;
  }
  // Wave 7 (I.13): редактор виджетов. Ленивая загрузка своих виджетов при
  // первом рендере профиль-таба.
  if (
    uiContext.state.settings.tab === "profile" &&
    uiContext.widgetsDraft === null &&
    !uiContext.widgetsLoading
  ) {
    void loadMyWidgets();
  }
  delegate<HTMLInputElement, "input">(
    uiContext.rootEl,
    "[data-widget-label]",
    "input",
    (_event, inp) => {
      const i = Number(inp.dataset.widgetLabel);
      if (uiContext.widgetsDraft?.[i]) {
        uiContext.widgetsDraft[i].label = inp.value;
        widgetsFeedback = null;
        clearSaveFeedback(".profile-widgets-section");
      }
    },
    "delegate-403966",
  );
  delegate<HTMLInputElement, "input">(
    uiContext.rootEl,
    "[data-widget-url]",
    "input",
    (_event, inp) => {
      const i = Number(inp.dataset.widgetUrl);
      if (uiContext.widgetsDraft?.[i]) {
        uiContext.widgetsDraft[i].url = inp.value;
        widgetsFeedback = null;
        clearSaveFeedback(".profile-widgets-section");
      }
    },
    "delegate-404221",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-widget-up]",
    "click",
    (_event, btn) => {
      const i = Number(btn.dataset.widgetUp);
      if (!uiContext.widgetsDraft || i <= 0) return;
      [uiContext.widgetsDraft[i - 1], uiContext.widgetsDraft[i]] = [
        uiContext.widgetsDraft[i],
        uiContext.widgetsDraft[i - 1],
      ];
      widgetsFeedback = null;
      render();
    },
    "delegate-404470",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-widget-down]",
    "click",
    (_event, btn) => {
      const i = Number(btn.dataset.widgetDown);
      if (!uiContext.widgetsDraft || i >= uiContext.widgetsDraft.length - 1)
        return;
      [uiContext.widgetsDraft[i], uiContext.widgetsDraft[i + 1]] = [
        uiContext.widgetsDraft[i + 1],
        uiContext.widgetsDraft[i],
      ];
      widgetsFeedback = null;
      render();
    },
    "delegate-404802",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-widget-remove]",
    "click",
    (_event, btn) => {
      const i = Number(btn.dataset.widgetRemove);
      if (!uiContext.widgetsDraft) return;
      uiContext.widgetsDraft.splice(i, 1);
      widgetsFeedback = null;
      render();
    },
    "delegate-405160",
  );
  uiContext.rootEl.querySelector<HTMLButtonElement>("#pw-add")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#pw-add"),
        "click",
        () => {
          if (!uiContext.widgetsDraft || uiContext.widgetsDraft.length >= 8)
            return;
          uiContext.widgetsDraft.push({ kind: "link", label: "", url: "" });
          widgetsFeedback = null;
          render();
        },
        "bind-405080",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#pw-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#pw-save"),
        "click",
        () => {
          void saveMyWidgets();
        },
        "bind-405308",
      )
    : undefined;
  const styleChecks = {
    "ps-theme-on": "themeOn",
    "ps-grad-on": "gradOn",
  } as const;
  for (const [id, field] of Object.entries(styleChecks)) {
    const input = uiContext.rootEl.querySelector<HTMLInputElement>(`#${id}`);
    bindEvent(input, "change", () => {
      if (!input) return;
      ensureStyleDraft()[field] = input.checked;
      styleFeedback = null;
      render();
    }, id);
  }

  const styleFields = {
    "ps-theme-a": "themeA",
    "ps-theme-b": "themeB",
    "ps-grad-a": "gradA",
    "ps-grad-b": "gradB",
    "ps-badge-emoji": "badgeEmoji",
    "ps-badge-label": "badgeLabel",
  } as const;
  for (const [id, field] of Object.entries(styleFields)) {
    const input = uiContext.rootEl.querySelector<HTMLInputElement>(`#${id}`);
    bindEvent(input, "input", () => {
      if (!input) return;
      ensureStyleDraft()[field] = input.value;
      styleFeedback = null;
      clearSaveFeedback(".profile-style-section");
      updateSettingsProfilePreview();
    }, id);
  }
  const badgePicker = uiContext.rootEl.querySelector<HTMLButtonElement>("#ps-badge-picker");
  bindEvent(badgePicker, "click", () => {
    const emoji = uiContext.rootEl.querySelector<HTMLInputElement>("#ps-badge-emoji");
    if (!badgePicker || !emoji) return;
    openEmojiPicker({
      anchor: badgePicker,
      returnFocusOnEscape: true,
      onPick(value) {
        emoji.value = value;
        emoji.dispatchEvent(new Event("input", { bubbles: true }));
        badgePicker.focus();
      },
    });
  }, "profile-badge-picker");
  delegate<HTMLElement, "click">(uiContext.rootEl, "[data-open-catalog]", "click", (_, el) => {
    profileCatalogScroll = catalogScroll(uiContext.rootEl);
    activeCatalog = el.dataset.openCatalog as StyleCatalog;
    render();
    uiContext.rootEl.querySelector<HTMLButtonElement>("[data-catalog-back]")?.focus({ preventScroll: true });
    restoreCatalogScroll(uiContext.rootEl, 0);
  }, "profile-catalog-open");
  delegate(uiContext.rootEl, "[data-catalog-back]", "click", () => {
    const previous = activeCatalog;
    activeCatalog = null;
    render();
    uiContext.rootEl.querySelector<HTMLButtonElement>(`[data-open-catalog="${previous}"]`)?.focus({ preventScroll: true });
    restoreCatalogScroll(uiContext.rootEl, profileCatalogScroll);
  }, "profile-catalog-back");
  delegate<HTMLElement, "click">(uiContext.rootEl, "[data-style-preset]", "click", (_, el) => {
    const preset = stylePresets.find(p => p.id === el.dataset.stylePreset);
    if (!preset) return;
    const { themeA, themeB, gradA, gradB, decoration, effect } = preset;
    Object.assign(ensureStyleDraft(), { themeA, themeB, gradA, gradB, decoration, effect, themeOn: true, gradOn: true });
    styleFeedback = null;
    render();
  }, "profile-style-preset");
  delegate<HTMLInputElement, "change">(uiContext.rootEl, '.style-choice input', "change", (_, input) => {
    const draft = ensureStyleDraft();
    if (input.name === "ps-decoration") draft.decoration = input.value;
    else if (input.name === "ps-effect") draft.effect = input.value;
    else if (input.name === "ps-message-card") draft.messageCard = normalizeMessageCard(input.value);
    activeCatalog = null;
    styleFeedback = null;
    render();
  }, "profile-style-choice");
  uiContext.rootEl.querySelector<HTMLButtonElement>("#ps-style-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#ps-style-save"),
        "click",
        () => {
          void saveProfileStyle();
        },
        "bind-408048",
      )
    : undefined;
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-settings-tab]",
    "click",
    (_event, btn) => {
      const tab = btn.dataset.settingsTab as SettingsTab | undefined;
      if (!tab) return;
      uiContext.state.settings.tab = tab;
      uiContext.state.profileEdit.field = null;
      uiContext.state.profileEdit.error = null;
      uiContext.state.profileEdit.okMessage = null;
      render();
    },
    "delegate-408534",
  );
  uiContext.rootEl.querySelector<HTMLButtonElement>("#settings-logout-btn")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#settings-logout-btn",
        ),
        "click",
        async () => {
          const ok = await confirmDialog({
            title: t("privacy.logOutConfirm"),
            confirmLabel: t("privacy.logOut"),
            danger: true,
          });
          if (!ok) return;
          void uiContext.httpClient.logout();
        },
        "bind-408563",
      )
    : undefined;
  attachSettingsVoiceHandlers();
  attachSettingsHotkeysHandlers();
  attachSettingsAppearanceHandlers();
  attachSettingsNotificationsHandlers();
  attachSettingsPrivacyHandlers();
  attachSettingsServerHandlers();
  attachSettingsLanguageHandlers();
  attachSettingsSearchHandler();
}

export function attachSettingsLanguageHandlers(): void {
  uiContext.rootEl.querySelector<HTMLSelectElement>("#settings-locale")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#settings-locale"),
        "change",
        (e) => {
          const v = (e.currentTarget as HTMLSelectElement).value as Locale;
          setLocale(v);
          render();
        },
        "bind-409193",
      )
    : undefined;
  delegate<HTMLSelectElement, "change">(
    uiContext.rootEl,
    'select[name="settings-time-format"]',
    "change",
    (_event, r) => {
      setTimeFormat(r.value as TimeFormat);
      render();
    },
    "delegate-409774",
  );
}

export function attachSettingsSearchHandler(): void {
  const input =
    uiContext.rootEl.querySelector<HTMLInputElement>("#settings-search");
  const results = uiContext.rootEl.querySelector<HTMLDivElement>(
    "#settings-search-results",
  );
  if (!input || !results) return;

  // I.11(a): подсвечивает первое вхождение query в label через <mark>.
  // Регистрация query одинаковая для матчинга и highlight — обе lowercased,
  // но индекс восстанавливаем по оригинальному label, чтобы не порушить cyrillic.
  const highlightLabel = (label: string, q: string): string => {
    const idx = label.toLowerCase().indexOf(q);
    if (idx < 0) return escapeHtml(label);
    return (
      escapeHtml(label.slice(0, idx)) +
      `<mark>${escapeHtml(label.slice(idx, idx + q.length))}</mark>` +
      escapeHtml(label.slice(idx + q.length))
    );
  };

  // I.11(b): индекс выделенной строки в dropdown'е. -1 = ничего не выделено.
  let activeIdx = -1;

  const updateActive = (): void => {
    const items = results.querySelectorAll<HTMLButtonElement>(
      ".settings-search-item",
    );
    items.forEach((el, i) => el.classList.toggle("active", i === activeIdx));
    if (activeIdx >= 0 && items[activeIdx]) {
      items[activeIdx].scrollIntoView({ block: "nearest" });
    }
  };

  const renderResults = (): void => {
    const q = input.value.trim().toLowerCase();
    uiContext.state.settings.search = input.value;
    activeIdx = -1;
    if (q.length < 2) {
      results.hidden = true;
      results.innerHTML = "";
      return;
    }
    const matches = settingsSearchIndex().filter((e) => {
      const hay = (e.label + " " + (e.keywords ?? []).join(" ")).toLowerCase();
      return hay.includes(q);
    });
    if (matches.length === 0) {
      results.hidden = false;
      results.innerHTML = `<div class="settings-search-empty">${t("search.none")}</div>`;
      return;
    }
    results.hidden = false;
    results.innerHTML = matches
      .map((m) => {
        const tabLabel = findSettingsTab(m.tab).label;
        return `
          <button class="settings-search-item"
                  data-search-tab="${m.tab}"
                  data-search-anchor="${escapeHtml(m.label)}">
            <span class="settings-search-item-label">${highlightLabel(m.label, q)}</span>
            <span class="settings-search-item-tab">${escapeHtml(tabLabel)}</span>
          </button>
        `;
      })
      .join("");
    // Первая строка выделена по умолчанию — Enter сразу её выберет.
    activeIdx = 0;
    updateActive();
  };

  const selectActive = (): void => {
    const items = results.querySelectorAll<HTMLButtonElement>(
      ".settings-search-item",
    );
    const btn = activeIdx >= 0 ? items[activeIdx] : items[0];
    btn?.click();
  };

  bindEvent(input, "input", renderResults, "bind-412574");
  bindEvent(input, "focus", renderResults, "bind-412624");
  // setTimeout — даём click по результату сработать до того как dropdown скроется.
  bindEvent(
    input,
    "blur",
    () => {
      setTimeout(() => {
        results.hidden = true;
      }, 150);
    },
    "bind-412758",
  );
  bindEvent(
    input,
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        input.value = "";
        uiContext.state.settings.search = "";
        results.hidden = true;
        results.innerHTML = "";
        input.blur();
        return;
      }
      const items = results.querySelectorAll<HTMLButtonElement>(
        ".settings-search-item",
      );
      if (items.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % items.length;
        updateActive();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIdx = (activeIdx - 1 + items.length) % items.length;
        updateActive();
      } else if (e.key === "Enter") {
        e.preventDefault();
        selectActive();
      }
    },
    "bind-412870",
  );

  bindEvent(
    results,
    "click",
    (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "[data-search-tab]",
      );
      if (!btn) return;
      const tab = btn.dataset.searchTab as SettingsTab | undefined;
      const anchor = btn.dataset.searchAnchor ?? "";
      if (!tab) return;
      uiContext.state.settings.tab = tab;
      uiContext.state.settings.search = "";
      uiContext._pendingSearchScroll = anchor;
      uiContext.state.profileEdit.field = null;
      uiContext.state.profileEdit.error = null;
      uiContext.state.profileEdit.okMessage = null;
      render();
    },
    "bind-413605",
  );

  if (uiContext._pendingSearchScroll) {
    const anchor = uiContext._pendingSearchScroll;
    uiContext._pendingSearchScroll = null;
    requestAnimationFrame(() => {
      const body = uiContext.rootEl.querySelector<HTMLDivElement>(
        ".settings-content-body",
      );
      if (!body) return;
      const target = Array.from(body.querySelectorAll("h3")).find(
        (h) => h.textContent?.trim() === anchor,
      );
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      target.classList.add("settings-anchor-flash");
      setTimeout(() => target.classList.remove("settings-anchor-flash"), 1500);
    });
  }
}

export function renderProfileField(opts: ProfileFieldOpts): string {
  if (opts.editing) {
    return `
      <div class="profile-field profile-field-editing" data-profile-field="${opts.field}">
        <div class="profile-field-label">${escapeHtml(opts.label)}</div>
        ${opts.body}
      </div>
    `;
  }
  const action = opts.disabled
    ? `<span class="profile-field-disabled" data-tooltip="${escapeHtml(opts.disabledHint ?? "")}">${t("pf.na")}</span>`
    : `<button class="ghost profile-field-edit" data-profile-edit="${opts.field}">${t("pf.edit")}</button>`;
  return `
    <div class="profile-field" data-profile-field="${opts.field}">
      <div class="profile-field-info">
        <div class="profile-field-label">${escapeHtml(opts.label)}</div>
        <div class="profile-field-value${opts.disabled ? " is-disabled" : ""}">${escapeHtml(opts.value)}</div>
        ${opts.disabled && opts.disabledHint ? `<div class="profile-field-hint">${escapeHtml(opts.disabledHint)}</div>` : ""}
      </div>
      ${action}
    </div>
  `;
}

export function renderProfileEditDisplayName(currentValue: string): string {
  const pe = uiContext.state.profileEdit;
  const errBlock = pe.error
    ? `<div class="modal-error">${escapeHtml(pe.error)}</div>`
    : "";
  return `
    <input id="profile-display-input" type="text" maxlength="64"
           placeholder="${escapeHtml(currentValue || t("pf.displayname.ph"))}"
           value="${escapeHtml(pe.draftDisplayName)}" />
    ${errBlock}
    <div class="profile-field-actions">
      <button class="ghost" data-profile-cancel>${t("common.cancel")}</button>
      <button id="profile-display-save" class="primary" ${pe.saving ? "disabled" : ""}>
        ${pe.saving ? t("common.saving") : t("common.save")}
      </button>
    </div>
  `;
}

export function renderProfileEditPassword(): string {
  const pe = uiContext.state.profileEdit;
  const errBlock = pe.error
    ? `<div class="modal-error">${escapeHtml(pe.error)}</div>`
    : "";
  const okBlock = pe.okMessage
    ? `<div class="profile-field-ok">${escapeHtml(pe.okMessage)}</div>`
    : "";
  return `
    <div class="profile-pw-grid">
      <label>
        <span class="profile-pw-label">${t("pf.pw.current")}</span>
        <input id="profile-pw-current" type="password" autocomplete="current-password" value="${escapeHtml(pe.currentPassword)}" />
      </label>
      <label>
        <span class="profile-pw-label">${t("pf.pw.new")}</span>
        <input id="profile-pw-new" type="password" autocomplete="new-password" minlength="8" value="${escapeHtml(pe.newPassword)}" />
      </label>
      <label>
        <span class="profile-pw-label">${t("pf.pw.confirm")}</span>
        <input id="profile-pw-confirm" type="password" autocomplete="new-password" minlength="8" value="${escapeHtml(pe.confirmPassword)}" />
      </label>
    </div>
    ${errBlock}
    ${okBlock}
    <div class="profile-field-actions">
      <button class="ghost" data-profile-cancel>${t("common.cancel")}</button>
      <button id="profile-pw-save" class="primary" ${pe.saving ? "disabled" : ""}>
        ${pe.saving ? t("common.saving") : t("pf.pw.save")}
      </button>
    </div>
  `;
}
