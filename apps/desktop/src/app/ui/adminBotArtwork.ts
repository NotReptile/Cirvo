import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { icon } from "../icons";
import { t } from "../i18n";
import { chooseAvatarCrop, chooseImageFile } from "../imageCrop";
import { uiContext } from "../state";
import type { AdminBotDraft, AdminBotsSettings, AdminState, BotImageKey } from "../types";
import { escapeHtml } from "../util/html";
import { botFields } from "./adminDraft";
import { ASSISTANT_BANNERS, mediaAttribute, renderAssistantBanner } from "./botArtwork";
import { DEFAULT_MUSIC_BANNER, MUSIC_BANNERS } from "./musicBanner";
import { renderMusicBanner } from "./musicIdentity";
import { profileCopy } from "./profileSettingsCopy";
import { StagedImage } from "./stagedImage";

const slots = {
  assistant: { avatar: "assistantAvatarMediaId", banner: "assistantBannerMediaId", preset: "assistantBanner" },
  music: { avatar: "musicBotAvatarMediaId", banner: "musicBotBannerMediaId", preset: "musicBotBanner" },
} as const;
type Bot = keyof typeof slots;

function artButton(key: BotImageKey, kind: "avatar" | "banner", reset = false): string {
  const name = t(reset ? (kind === "avatar" ? "admin.art.defaultAvatar" : "admin.art.defaultBanner") : "admin.art." + kind);
  return `<button type="button" id="bot-${key}-${reset ? "reset" : "upload"}" class="ghost bot-art-action" data-art-${reset ? "reset" : "upload"}="${key}"
    aria-label="${name}" data-tooltip="${name}">${icon(reset ? "rewind" : kind === "avatar" ? "pencil" : "image", {size: 15})}</button>`;
}

function bannerGallery(bot: Bot, draft: AdminBotDraft, editable: boolean): string {
  const { preset, banner } = slots[bot];
  const options = bot === "assistant" ? ASSISTANT_BANNERS : MUSIC_BANNERS;
  const custom = !!(draft[banner] || draft.images?.[banner]);
  const selected = custom ? "" : draft[preset];
  return `<fieldset class="admin-banner-options" aria-label="${t("admin.botBanner")}">
    <div class="bot-art-tools">
      <span>${t("admin.botBanner")} <b>·</b> <strong>${custom ? t("admin.art.custom") : t("admin.banner." + selected)}</strong></span>
      ${editable && selected !== options[0] ? artButton(banner, "banner", true) : ""}
      ${editable ? artButton(banner, "banner") : ""}
    </div>
    <div class="bot-art-choices">${options.map(value => {
      const live = value === "wave" || value === "spectrum";
      const label = t("admin.banner." + value);
      const hint = live ? label + " · " + t("admin.banner.dynamic") : label;
      const art = value === "valley" || value === "aurora"
        ? renderAssistantBanner({ assistantBanner: value }) : renderMusicBanner(value);
      return `<label data-tooltip="${escapeHtml(hint)}">
        <input type="radio" name="${preset}" value="${value}" ${value === selected ? "checked" : ""}
          aria-label="${label}" ${live ? `aria-description="${t("admin.banner.dynamic")}"` : ""}>
        <span class="admin-banner-tile">${art}${live ? `<i>${icon("music", {size: 12})}</i>` : ""}
          <i class="art-check">${icon("check", {size: 12})}</i>
        </span>
      </label>`;
    }).join("")}</div>
  </fieldset>`;
}

export function botHeading(bot: Bot, fields: AdminBotDraft, saved: AdminBotsSettings): string {
  const assistant = bot === "assistant";
  const { avatar, banner } = slots[bot];
  const id = assistant ? "admin-assistant" : "admin-library";
  const enabled = assistant ? fields.assistantEnabled : fields.musicEnabled;
  const editable = saved.assistantBanner !== undefined;
  const cover = fields.images?.[banner] ? '<span class="bot-local-cover"></span>' :
    assistant ? renderAssistantBanner(fields) : renderMusicBanner(fields.musicBotBanner, undefined, fields[banner]);
  return `<header class="admin-card-title admin-bot-heading">
    <span data-banner-preview="${banner}">${cover}</span>
    <span class="bot-art-avatar">
      <span class="avatar-pic ${bot}-avatar" data-art-preview="${avatar}" aria-hidden="true"${mediaAttribute(fields[avatar])}></span>
      ${editable ? artButton(avatar, "avatar") : ""}
      ${editable && (fields[avatar] || fields.images?.[avatar]) ? artButton(avatar, "avatar", true) : ""}
    </span>
    <div class="bot-art-title">
      <h4 id="${id}-title"><label for="${id}-enabled">${t(assistant ? "admin.chatAssistant" : "admin.musicBot")}</label></h4>
      <label id="${id}-scope" class="admin-field-hint" for="${id}-enabled">${t(assistant ? "admin.bots.chatScope" : "admin.bots.voiceScope")}</label>
    </div>
    <div class="admin-switch settings-check">
      <input type="checkbox" name="${bot}Enabled" id="${id}-enabled"${enabled ? " checked" : ""}
        aria-labelledby="${id}-title" aria-describedby="${id}-scope"
        data-tooltip="${escapeHtml(t(assistant ? "admin.replyToAssistantInTextChannels" : "admin.enableInVoiceChannels"))}">
    </div>
    ${editable || (!assistant && saved.musicBotBanner !== undefined) ? bannerGallery(bot, fields, editable) : ""}
  </header>`;
}

function replaceImage(draft: AdminBotDraft, key: BotImageKey, next?: StagedImage): void {
  draft[key] = "";
  draft.images?.[key]?.dispose();
  if (next) (draft.images ??= {})[key] = next;
  else if (draft.images) delete draft.images[key];
}

export function chooseBotPreset(draft: AdminBotDraft, name: string): void {
  if (name === "musicBotBanner") replaceImage(draft, slots.music.banner);
  if (name === "assistantBanner") replaceImage(draft, slots.assistant.banner);
}

export function discardBotImages(draft: AdminBotDraft | null): void {
  for (const image of Object.values(draft?.images ?? {})) image.dispose();
}

export async function uploadBotImages(draft: AdminBotDraft | null, payload: AdminBotsSettings, active: () => boolean): Promise<boolean> {
  const images = draft?.images;
  if (!images) return true;
  for (const key of Object.keys(images) as BotImageKey[]) {
    const id = await images[key]?.upload(uiContext.httpClient, active);
    if (!active() || !id) return false;
    payload[key] = id;
  }
  return true;
}

export function attachBotArtwork(form: HTMLFormElement, state: AdminState, active: () => boolean, render: () => void): void {
  if (!state.bots?.assistantBanner) return;
  const draft = () => state.botsDraft ??= botFields(state.bots!, state.onlineCatalogUrl);
  const current = () => active() && !state.settingsSaving && state.tab === "bots" && !!state.bots;
  for (const {avatar, banner} of Object.values(slots)) {
    for (const key of [avatar, banner]) {
      const preview = form.querySelector<HTMLElement>(`[data-art-preview="${key}"], [data-banner-preview="${key}"] > .bot-local-cover`);
      if (preview) state.botsDraft?.images?.[key]?.attach(preview);
      bindEvent(form.querySelector(`[data-art-reset="${key}"]`), "click", () => {
        if (!current()) return;
        replaceImage(draft(), key);
        if (key === slots.assistant.banner) draft().assistantBanner = ASSISTANT_BANNERS[0];
        if (key === slots.music.banner) draft().musicBotBanner = DEFAULT_MUSIC_BANNER;
        state.settingsError = null;
        render();
        form.querySelector<HTMLButtonElement>(`[data-art-upload="${key}"]`)?.focus({ preventScroll: true });
      }, "bot-art-action");
      bindEvent(form.querySelector(`[data-art-upload="${key}"]`), "click", async () => {
        if (!current()) return;
        try {
          const chosen = await chooseImageFile();
          if (!chosen || !current()) return;
          if (!/^image\/(?:png|jpe?g|gif|webp|avif)$/i.test(chosen.type)) throw new Error(profileCopy().invalidImage);
          const file = key === avatar ? await chooseAvatarCrop(chosen) : chosen;
          if (!file || !current()) return;
          const image = await StagedImage.prepare(file, key === avatar ? "avatar" : "banner");
          if (!current()) { image.dispose(); return; }
          replaceImage(draft(), key, image);
          state.settingsError = null;
        } catch (error) {
          if (!current()) return;
          state.settingsError = describeError(error) || profileCopy().invalidImage;
        }
        render();
      }, "bot-art-action");
    }
  }
}
