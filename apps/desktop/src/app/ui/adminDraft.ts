import type { AdminBotDraft, AdminBotsSettings, AdminCreateState, AdminLimits, AdminState, ServerSettings } from "../types";
import { bytesToMb, mbToBytes } from "../units";
import { DEFAULT_MUSIC_BANNER } from "./musicBanner";

export function newAdminCreate(
  patch: Partial<AdminCreateState> = {},
): AdminCreateState {
  return {
    open: false,
    busy: false,
    error: null,
    result: null,
    draft: {
      email: "",
      username: "",
      displayName: "",
      password: "",
      workspace: null,
      mustChange: true,
    },
    ...patch,
  };
}

export function newAdminState(): AdminState {
  return {
    tab: "settings", settings: null, settingsDraft: null, settingsSaving: false, settingsError: null,
    bots: null, botsDraft: null, botFolders: [], onlineCatalogUrl: "", botModelCatalog: [],
    botsBusy: false, botsError: null, users: [], usersQuery: "", usersLoading: false, usersTotal: 0,
    metrics: null, metricsLoading: false, error: null, retentionRunning: false, retentionLast: null,
    iceCheckRunning: false, iceCheckResult: null,
  };
}

const integers = ["maxUsers", "maxWorkspaces", "maxChannelsPerWorkspace", "maxMessageBytes", "messageRetentionDays"] as const;
const megabytes = [["maxAttachmentMb", "maxAttachmentBytes"], ["storageQuotaMb", "storageQuotaBytes"]] as const;

// Zero means unlimited. Do not display a small positive limit as zero.
function quotaInput(bytes: number): string {
  const rounded = bytesToMb(bytes);
  return rounded === "0" && bytes > 0 && Number.isFinite(bytes) ? String(bytes / (1024 * 1024)) : rounded;
}

// Keep raw input across rerenders (including an empty number and fractional MB).
export function limitFields(settings: ServerSettings): AdminLimits {
  return {
    maxUsers: String(settings.maxUsers ?? 0),
    maxWorkspaces: String(settings.maxWorkspaces ?? 0),
    maxChannelsPerWorkspace: String(settings.maxChannelsPerWorkspace ?? 0),
    maxMessageBytes: String(settings.maxMessageBytes ?? 0),
    messageRetentionDays: String(settings.messageRetentionDays ?? 0),
    maxAttachmentMb: quotaInput(settings.maxAttachmentBytes),
    storageQuotaMb: quotaInput(settings.storageQuotaBytes),
    registrationOpen: !!settings.registrationOpen,
  };
}

export function readLimits(form: HTMLFormElement): AdminLimits {
  const data = Object.fromEntries(new FormData(form));
  return {
    ...Object.fromEntries([...integers, "maxAttachmentMb", "storageQuotaMb"].map(key => [key, String(data[key] ?? "")])),
    registrationOpen: data.registrationOpen === "on",
  } as AdminLimits;
}

export function limitChanges(original: ServerSettings, draft: AdminLimits) {
  const patch: Partial<ServerSettings> = {};
  const invalid: (keyof AdminLimits)[] = [];
  for (const key of integers) {
    const raw = draft[key].trim();
    const value = Number(raw);
    if (!raw || !Number.isSafeInteger(value) || value < 0) invalid.push(key);
    else if (value !== (original[key] ?? 0)) patch[key] = value;
  }
  for (const [field, key] of megabytes) {
    const raw = draft[field].trim().replace(",", ".");
    // Displaying an existing byte count rounded to 2 decimals and resaving an
    // unrelated setting must never silently lower a quota or make it unlimited.
    if (raw && Number(raw) === Number(quotaInput(original[key]))) continue;
    const bytes = mbToBytes(raw);
    if (bytes == null || !Number.isSafeInteger(bytes) || (bytes === 0 && Number(raw) !== 0)) invalid.push(field);
    else if (bytes !== (original[key] ?? 0)) patch[key] = bytes;
  }
  if (draft.registrationOpen !== !!original.registrationOpen) patch.registrationOpen = draft.registrationOpen;
  return {patch, invalid};
}

export function botFields(bots: AdminBotsSettings, online: string): AdminBotDraft {
  const managed = bots.assistantProvider === "ollama";
  const musicSource = !bots.musicCatalogUrl ? "library" : bots.musicCatalogUrl === online ? "commons" : "custom";
  return {
    assistantEnabled: !!bots.assistantEnabled,
    assistantProvider: managed ? "ollama" : "chat_completions",
    assistantEndpoint: bots.assistantEndpoint || "",
    assistantModel: managed ? "" : bots.assistantModel || "",
    managedModel: managed ? bots.assistantModel || "" : "",
    musicEnabled: !!bots.musicEnabled,
    musicBotName: bots.musicBotName ?? "",
    musicBotBanner: bots.musicBotBanner ?? DEFAULT_MUSIC_BANNER,
    assistantBanner: bots.assistantBanner,
    assistantAvatarMediaId: bots.assistantAvatarMediaId ?? "",
    assistantBannerMediaId: bots.assistantBannerMediaId ?? "",
    musicBotAvatarMediaId: bots.musicBotAvatarMediaId ?? "",
    musicBotBannerMediaId: bots.musicBotBannerMediaId ?? "",
    musicAutoSave: !!bots.musicAutoSave,
    musicShowUploader: !!bots.musicShowUploader,
    musicLibraryFolder: bots.musicLibraryFolder || "",
    musicSource,
    musicCatalogUrl: musicSource === "custom" ? bots.musicCatalogUrl : "",
  };
}

export function readBots(form: HTMLFormElement, previous: AdminBotDraft): AdminBotDraft {
  const field = (name: keyof AdminBotDraft) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
  const value = (name: keyof AdminBotDraft) => field(name)?.value ?? "";
  const checked = (name: keyof AdminBotDraft) => (field(name) as HTMLInputElement | null)?.checked ?? false;
  const source = value("musicSource");
  return {
    ...previous,
    assistantBanner: value("assistantBanner") || previous.assistantBanner,
    assistantEnabled: checked("assistantEnabled"),
    assistantProvider: value("assistantProvider") === "ollama" ? "ollama" : "chat_completions",
    assistantEndpoint: value("assistantEndpoint"),
    assistantModel: value("assistantModel"),
    // During a failed refresh the select has only an empty placeholder.
    managedModel: value("managedModel") || previous.managedModel,
    musicEnabled: checked("musicEnabled"),
    musicBotName: value("musicBotName"),
    musicBotBanner: value("musicBotBanner") || previous.musicBotBanner,
    musicAutoSave: checked("musicAutoSave"),
    musicShowUploader: checked("musicShowUploader"),
    musicLibraryFolder: value("musicLibraryFolder"),
    musicSource: source === "commons" || source === "custom" ? source : "library",
    musicCatalogUrl: value("musicCatalogUrl"),
  };
}

export function botPayload(saved: AdminBotsSettings, draft: AdminBotDraft, online: string): AdminBotsSettings {
  const managed = draft.assistantProvider === "ollama";
  return {
    assistantEnabled: draft.assistantEnabled,
    assistantProvider: draft.assistantProvider,
    assistantModels: saved.assistantModels ?? [],
    assistantEndpoint: ((managed ? saved.assistantEndpoint : draft.assistantEndpoint) || "").trim(),
    assistantModel: (managed ? draft.managedModel : draft.assistantModel).trim(),
    musicEnabled: draft.musicEnabled,
    ...(saved.musicBotName === undefined ? {} : {musicBotName: draft.musicBotName.trim()}),
    ...(saved.musicBotBanner === undefined ? {} : {musicBotBanner: draft.musicBotBanner}),
    ...(saved.assistantBanner === undefined ? {} : {
      assistantBanner: draft.assistantBanner,
      assistantAvatarMediaId: draft.assistantAvatarMediaId,
      assistantBannerMediaId: draft.assistantBannerMediaId,
      musicBotAvatarMediaId: draft.musicBotAvatarMediaId,
      musicBotBannerMediaId: draft.musicBotBannerMediaId,
    }),
    ...(saved.musicAutoSave === undefined ? {} : {musicAutoSave: draft.musicAutoSave}),
    ...(saved.musicShowUploader === undefined ? {} : {musicShowUploader: draft.musicShowUploader}),
    musicCatalogUrl: draft.musicSource === "commons" ? online : draft.musicSource === "custom" ? draft.musicCatalogUrl.trim() : "",
    musicLibraryFolder: draft.musicLibraryFolder,
  };
}

export function pendingAdminChanges(a: AdminState) {
  const limits = a.settings && a.settingsDraft ? limitChanges(a.settings, a.settingsDraft) : null;
  const settings = limits && (limits.invalid.length || Object.keys(limits.patch).length) ? limits : null;
  let bots: AdminBotsSettings | null = null;
  if (a.bots && a.botsDraft) {
    const previous = botPayload(a.bots, botFields(a.bots, a.onlineCatalogUrl), a.onlineCatalogUrl);
    const next = botPayload(a.bots, a.botsDraft, a.onlineCatalogUrl);
    // Both payloads use the same read-only server model catalogue.
    const changed = (Object.keys(next) as (keyof AdminBotsSettings)[])
      .some(key => key !== "assistantModels" && next[key] !== previous[key]);
    const hasUploads = Object.values(a.botsDraft.images ?? {}).some(Boolean);
    if (changed || hasUploads || (a.botsDraft.musicSource === "custom" && !next.musicCatalogUrl)) bots = next;
  }
  return {settings, bots, dirty: !!settings || !!bots};
}
