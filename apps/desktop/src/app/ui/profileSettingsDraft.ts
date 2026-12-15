import { describeError } from "../errors";
import { t } from "../i18n";
import { chooseAvatarCrop, chooseImageFile } from "../imageCrop";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Me, ProfileStyleDraft, ProfileWidget } from "../types";
import { callCardMode, parseGradient } from "./callView";
import { StagedImage } from "./stagedImage";
import { applyUserAppearanceUpdate, normalizeMessageCard } from "./profileAppearance";
import { profileCopy } from "./profileSettingsCopy";
import { failedChanges } from "./settingsChanges";

export type ProfileMedia = "avatar" | "banner" | "callCard";
export type StyleCatalog = "effect" | "decoration" | "message-card" | "styles";
type DraftError = { message: string; selector?: string };

// API field limits are in UTF-8 bytes. HTML maxlength counts UTF-16 code units.
const encoder = new TextEncoder();
export const fieldLength = (value: string): number => encoder.encode(value.trim()).length;

function editableFields(me: Me) {
  const theme = parseGradient(me.profileTheme);
  const grad = parseGradient(me.nameGradient);
  const card = parseGradient(me.callCard);
  const style: ProfileStyleDraft = {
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
  return {
    displayName: me.displayName ?? "",
    bio: me.bio ?? "",
    bannerColor: me.bannerColor ?? "",
    callCard: callCardMode(me),
    callA: card?.[0] ?? "#26355b",
    callB: card?.[1] ?? "#97578b",
    ...style,
  };
}

function normalized(values: ReturnType<typeof editableFields>) {
  return {
    displayName: values.displayName.trim(),
    bio: values.bio.trim(),
    bannerColor: values.bannerColor,
    profileTheme: values.themeOn ? `${values.themeA},${values.themeB}` : "",
    nameGradient: values.gradOn ? `${values.gradA},${values.gradB}` : "",
    badgeEmoji: values.badgeEmoji.trim(),
    badgeLabel: values.badgeLabel.trim(),
    avatarDecoration: values.decoration,
    profileEffect: values.effect,
    messageCard: values.messageCard,
    callCard: values.callCard === "colors" ? `${values.callA},${values.callB}` : values.callCard,
  };
}

function cleanLinks(items: ProfileWidget[]): ProfileWidget[] {
  return items.map(({ kind, label, url }) => ({ kind, label: label.trim(), url: url.trim() }))
    .filter(({ label, url }) => label || url);
}

function validURL(url: string): boolean {
  try {
    return /^https?:\/\//i.test(url) && !!new URL(url).hostname;
  } catch {
    return false;
  }
}

// Guard all async continuations against closing settings, a new account and a
// new login to the same account. Only acknowledged parts advance the baseline.
export class ProfileDraft {
  private readonly client = uiContext.httpClient;
  private readonly session = this.client.getTokens()?.sessionId;
  private readonly owner: string;
  private disposed = false;
  private original;
  private originalLinks: ProfileWidget[] = [];
  private loading = false;
  private choosing = false;
  private modeBeforeUpload = "glass";

  readonly fields;
  readonly images: Partial<Record<ProfileMedia, StagedImage | null>> = {};
  links: ProfileWidget[] | null = null;
  linksFailed = false;
  catalog: StyleCatalog | null = null;
  catalogScroll = 0;
  saving = false;
  saved = false;
  error: DraftError | null = null;
  confirm: HTMLDialogElement | null = null;

  constructor(me: Me) {
    this.owner = me.id;
    this.fields = editableFields(me);
    this.original = normalized(this.fields);
  }

  get active(): boolean {
    const { state, httpClient } = uiContext;
    return !this.disposed && state.modal === "settings" && state.settings.tab === "profile" &&
      state.me?.id === this.owner && httpClient === this.client && this.client.getTokens()?.sessionId === this.session;
  }

  dispose(): void {
    this.disposed = true;
    this.confirm?.close();
    this.images.avatar?.dispose();
    this.images.banner?.dispose();
    this.images.callCard?.dispose();
  }

  preview(me: Me): Me {
    return {
      ...me, ...normalized(this.fields),
      avatarMediaId: "avatar" in this.images ? undefined : me.avatarMediaId,
      bannerMediaId: "banner" in this.images ? undefined : me.bannerMediaId,
      callCardMediaId: this.fields.callCard === "custom" && !this.images.callCard ? me.callCardMediaId : undefined,
    };
  }

  private changes(): Record<string, string> {
    const current = normalized(this.fields);
    const changed: Record<string, string> = {};
    for (const key of Object.keys(current) as (keyof typeof current)[]) {
      if (current[key] !== this.original[key]) changed[key] = current[key];
    }
    if (current.callCard === "custom" && this.images.callCard) changed.callCard = "custom";
    return changed;
  }

  private get linksDirty(): boolean {
    return this.links !== null && JSON.stringify(cleanLinks(this.links)) !== JSON.stringify(this.originalLinks);
  }

  get dirty(): boolean {
    return "avatar" in this.images || "banner" in this.images || !!Object.keys(this.changes()).length || this.linksDirty;
  }

  edited(): void {
    this.error = null;
    this.saved = false;
  }

  async loadLinks(): Promise<void> {
    if (!this.active || this.loading || this.links) return;
    this.loading = true;
    this.linksFailed = false;
    try {
      const data = await this.client.get<{ items: ProfileWidget[] }>(`/api/v1/users/${this.owner}/widgets`);
      if (!this.active) return;
      this.links = data.items ?? [];
      this.originalLinks = cleanLinks(this.links);
    } catch {
      // A failed read must never become an empty replacement on save.
      this.linksFailed = true;
    } finally {
      this.loading = false;
      if (this.active) render(new Set(["modal"]));
    }
  }

  async selectImage(kind: ProfileMedia): Promise<void> {
    if (this.saving || this.choosing || !this.active) return;
    this.choosing = true;
    try {
      const chosen = await chooseImageFile();
      if (!chosen || !this.active) return;
      const file = kind === "avatar" ? await chooseAvatarCrop(chosen) : chosen;
      if (!file || !this.active || this.saving) return;
      const pending = await StagedImage.prepare(file, kind === "callCard" ? "voiceCard" : kind);
      if (!this.active || this.saving) { pending.dispose(); return; }
      if (kind === "callCard") {
        if (!this.images.callCard) this.modeBeforeUpload = this.fields.callCard;
        this.fields.callCard = "custom";
      }
      this.images[kind]?.dispose();
      this.images[kind] = pending;
      this.edited();
    } catch (error) {
      this.error = { message: describeError(error) || profileCopy().invalidImage, selector: `#profile-${kind}-upload` };
    } finally {
      this.choosing = false;
      if (this.active) render(new Set(["modal"]));
    }
  }

  toggleRemove(kind: ProfileMedia): void {
    if (this.saving) return;
    if (kind === "callCard") this.fields.callCard = this.images.callCard ? this.modeBeforeUpload : "glass";
    if (kind in this.images) {
      this.images[kind]?.dispose();
      delete this.images[kind];
    } else if (kind !== "callCard") this.images[kind] = null;
    this.edited();
    render(new Set(["modal"]));
  }

  bindPreviews(root: HTMLElement): void {
    for (const kind of ["avatar", "banner"] as const) {
      const pending = this.images[kind];
      if (!pending) continue;
      const selector = kind === "avatar"
        ? ".user-profile-avatar, .profile-message-card-preview > .avatar-pic, .profile-member-preview > .avatar-pic, .profile-call-preview > .avatar-pic"
        : ".user-profile-banner";
      root.querySelectorAll<HTMLElement>(selector).forEach(slot => pending.attach(slot));
    }
    const bg = this.fields.callCard === "custom" ? this.images.callCard :
      this.fields.callCard === "banner" ? this.images.banner : null;
    const slot = root.querySelector<HTMLElement>(".profile-call-preview .voice-card-banner");
    if (bg && slot) bg.attach(slot);
  }

  private invalidField(): DraftError | null {
    const copy = profileCopy();
    const checks: [string, string, number][] = [
      ["#profile-display-input", this.fields.displayName, 64],
      ["#profile-bio-input", this.fields.bio, 600],
      ["#ps-badge-emoji", this.fields.badgeEmoji, 32],
      ["#ps-badge-label", this.fields.badgeLabel, 48],
    ];
    for (const [selector, value, max] of checks) {
      if (fieldLength(value) > max) return { selector, message: copy.shorten };
    }
    for (const [i, link] of (this.links ?? []).entries()) {
      if (!link.label.trim() && !link.url.trim()) continue;
      if (!link.label.trim() || fieldLength(link.label) > 48)
        return { selector: `[data-widget-label="${i}"]`, message: link.label.trim() ? copy.shorten : copy.widgetName };
      if (!validURL(link.url.trim()) || fieldLength(link.url) > 300)
        return { selector: `[data-widget-url="${i}"]`, message: fieldLength(link.url) > 300 ? copy.shorten : copy.widgetUrl };
    }
    return null;
  }

  private async saveFields(changes: Record<string, string>): Promise<void> {
    const path = "/api/v1/users/me";
    const photo = changes.callCard === "custom" && this.images.callCard;
    const updated = photo
      ? await photo.publish<Me>(this.client, path, () => this.active, callCardMediaId => ({ ...changes, callCardMediaId }))
      : await this.client.put<Me>(path, changes);
    if (!this.active || !updated) return;
    if (changes.callCard && (updated.callCard !== changes.callCard || (changes.callCard === "custom" && !updated.callCardMediaId))) {
      throw new Error(profileCopy().callUnsupported);
    }
    // Do not overwrite independent changes from another device.
    const patch = Object.fromEntries(Object.keys(changes).map(key => [key, updated[key as keyof Me] ?? changes[key]]));
    if (changes.callCard) patch.callCardMediaId = updated.callCardMediaId ?? "";
    applyUserAppearanceUpdate(this.owner, { ...patch, updatedAt: updated.updatedAt });
    const me = uiContext.state.me!;
    if ("bio" in patch) me.bio = String(patch.bio);
    if ("bannerColor" in patch) me.bannerColor = String(patch.bannerColor);
    this.original = normalized(this.fields);
    this.images.callCard?.dispose();
    delete this.images.callCard;
  }

  private async saveImage(kind: "avatar" | "banner"): Promise<void> {
    const change = this.images[kind];
    const path = `/api/v1/users/me/${kind}`;
    const updated = change
      ? await change.publish<Me>(this.client, path, () => this.active)
      : await this.client.del<Me>(path);
    if (!this.active || !updated) return;
    if (kind === "avatar") {
      applyUserAppearanceUpdate(this.owner, { avatarMediaId: updated.avatarMediaId ?? "", updatedAt: updated.updatedAt });
    } else applyUserAppearanceUpdate(this.owner, { bannerMediaId: updated.bannerMediaId ?? "", updatedAt: updated.updatedAt });
    change?.dispose();
    delete this.images[kind];
  }

  private async saveLinks(): Promise<void> {
    const widgets = cleanLinks(this.links!);
    const saved = await this.client.put<{ items: ProfileWidget[] }>("/api/v1/users/me/widgets", { widgets });
    if (!this.active) return;
    this.links = saved.items ?? widgets;
    this.originalLinks = cleanLinks(this.links);
    if (uiContext.state.userProfileTarget === this.owner) uiContext.state.userProfileWidgets = this.links;
  }

  async save(): Promise<boolean> {
    if (!this.active || this.saving) return false;
    this.error = this.invalidField();
    if (this.error) {
      this.catalog = null;
      render(new Set(["modal"]));
      const field = uiContext.rootEl.querySelector<HTMLElement>(this.error.selector!);
      field?.focus();
      field?.scrollIntoView({ block: "center" });
      return false;
    }
    const changes = this.changes();
    const pending: [string, () => Promise<void>][] = [];
    if (Object.keys(changes).length) {
      const label = Object.keys(changes).length === 1 && changes.callCard ? t("ap.voiceTiles") : t("pf.section.public");
      pending.push([label, () => this.saveFields(changes)]);
    }
    for (const kind of ["avatar", "banner"] as const) {
      if (kind in this.images) pending.push([t(`pf.media.${kind}`), () => this.saveImage(kind)]);
    }
    if (this.linksDirty) pending.push([t("pw.title"), () => this.saveLinks()]);
    this.saving = true;
    render(new Set(["modal"]));
    const completed: string[] = [];
    try {
      for (const [label, send] of pending) {
        await send();
        if (!this.active) return false;
        completed.push(label);
      }
      this.saved = true;
      return true;
    } catch (err) {
      const remaining = pending.slice(completed.length).map(([label]) => label);
      this.error = { message: failedChanges(completed, remaining, describeError(err)) };
      return false;
    } finally {
      this.saving = false;
      if (this.active) render();
    }
  }
}
