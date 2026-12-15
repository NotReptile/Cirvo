import { confirmDialog } from "../dialogs";
import { describeError } from "../errors";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Channel, ChannelAudience, ChannelSettingsState } from "../types";
import { canWorkspace } from "./capabilities";
import { announceAction } from "./helpers";
import { changesCopy, confirmChanges, failedChanges } from "./settingsChanges";

// Keep a snapshot from opening, not the live channel object. Realtime updates
// to untouched fields must never become part of this client's PATCH request.
const originals = new WeakMap<ChannelSettingsState, Channel>();

export function overview(channel: Channel): ChannelSettingsState["overviewDraft"] {
  return {
    name: channel.name, topic: channel.topic ?? "", slowMode: channel.slowModeSeconds ?? 0,
    isNsfw: !!channel.isNsfw, categoryId: channel.categoryId ?? "", nameColor: channel.nameColor ?? "",
    ...(channel.kind === "voice" && {
      voiceJoinSound: channel.voiceJoinSound ?? "rise", voiceLeaveSound: channel.voiceLeaveSound ?? "fall",
    }),
  };
}

function overviewPatch(cs: ChannelSettingsState, channel: Channel): Record<string, unknown> {
  if (!originals.has(cs)) originals.set(cs, { ...channel });
  const base = overview(originals.get(cs)!);
  const draft = cs.overviewDraft;
  const changes: Record<string, unknown> = {};
  if (draft.name.trim() !== base.name) changes.name = draft.name.trim();
  if (draft.topic !== base.topic) changes.topic = draft.topic;
  if (draft.slowMode !== base.slowMode) changes.slowModeSeconds = draft.slowMode;
  if (draft.isNsfw !== base.isNsfw) changes.isNsfw = draft.isNsfw;
  if (draft.categoryId !== base.categoryId) changes.categoryId = draft.categoryId;
  if (draft.nameColor !== base.nameColor) changes.nameColor = draft.nameColor;
  if (channel.kind === "voice") {
    if (draft.voiceJoinSound && draft.voiceJoinSound !== base.voiceJoinSound) changes.voiceJoinSound = draft.voiceJoinSound;
    if (draft.voiceLeaveSound && draft.voiceLeaveSound !== base.voiceLeaveSound) changes.voiceLeaveSound = draft.voiceLeaveSound;
  }
  return changes;
}

function membership(audience: ChannelAudience) {
  return {
    restricted: audience.restricted,
    roles: audience.restricted ? [...audience.roles].sort() : [],
    members: audience.restricted ? [...audience.members].sort() : [],
  };
}

function accessDirty(cs: ChannelSettingsState): boolean {
  return !!cs.audience && !!cs.audienceDraft &&
    JSON.stringify(membership(cs.audience)) !== JSON.stringify(membership(cs.audienceDraft));
}

export function channelDirty(): boolean {
  const cs = uiContext.state.channelSettings;
  const channel = uiContext.state.channels.find(ch => ch.id === cs.channelId);
  return !!channel && (!!Object.keys(overviewPatch(cs, channel)).length || accessDirty(cs));
}

export function resetChannelDraft(): void {
  const cs = uiContext.state.channelSettings;
  const channel = uiContext.state.channels.find(ch => ch.id === cs.channelId);
  if (!channel || cs.saving) return;
  originals.set(cs, { ...channel });
  cs.overviewDraft = overview(channel);
  cs.audienceDraft = structuredClone(cs.audience);
  cs.error = null;
}

function activeChannel(cs: ChannelSettingsState): boolean {
  return uiContext.state.modal === "channelSettings" && uiContext.state.channelSettings === cs;
}

export function guardChannelExit(next: () => void): void {
  const cs = uiContext.state.channelSettings;
  if (cs.saving) return;
  if (!channelDirty()) { next(); return; }
  confirmChanges({
    current: () => activeChannel(cs),
    save: () => saveChannelChanges(),
    discard: resetChannelDraft,
    next,
  });
}

export async function saveChannelChanges(convertLegacy = false): Promise<boolean> {
  const cs = uiContext.state.channelSettings;
  const channel = uiContext.state.channels.find(ch => ch.id === cs.channelId);
  if (!channel || !activeChannel(cs) || cs.saving) return false;
  const client = uiContext.httpClient;
  const session = client.getTokens()?.sessionId;
  const current = () => activeChannel(cs) && client === uiContext.httpClient && client.getTokens()?.sessionId === session;
  const changes = overviewPatch(cs, channel);
  const details = !!Object.keys(changes).length;
  const draft = cs.audienceDraft;
  const access = draft && (accessDirty(cs) || convertLegacy && draft.legacy);
  if (!details && !access) return true;
  if (!canWorkspace("channel.update", channel.workspaceId) || access && !canWorkspace("channel.manage_members", channel.workspaceId)) return false;
  if (details && !cs.overviewDraft.name.trim()) {
    cs.tab = "overview";
    cs.error = t("channel.channelNameCannotBeEmpty");
    render();
    uiContext.rootEl.querySelector<HTMLInputElement>("#cs-name")?.focus();
    return false;
  }
  if (access && draft.legacy && !await confirmDialog({
    title: t("channel.changeChannelVisibility"),
    body: t("channel.replaceVisibilityHint"),
    confirmLabel: t("common.save"),
  })) return false;
  if (!current()) return false;
  cs.saving = true;
  cs.error = null;
  render();
  const copy = changesCopy();
  const steps = [...(details ? [copy.overview] : []), ...(access ? [copy.visibility] : [])];
  const done: string[] = [];
  try {
    if (details) {
      const updated = await client.patch<Channel>(`/api/v1/channels/${channel.id}`, changes);
      if (!current()) return false;
      uiContext.state.channels = uiContext.state.channels.map(ch => ch.id === updated.id ? updated : ch);
      originals.set(cs, { ...updated });
      cs.overviewDraft = overview(updated);
      done.push(copy.overview);
    }
    if (access && draft) {
      const body = membership(draft);
      await client.put(`/api/v1/channels/${channel.id}/audience`, body);
      if (!current()) return false;
      // This endpoint returns 204. A failed subsequent read must not resubmit
      // an already applied change or silently restore the old access policy.
      cs.audience = { ...draft, ...body, legacy: false };
      cs.audienceDraft = structuredClone(cs.audience);
      uiContext.state.channels = uiContext.state.channels.map(ch => ch.id === channel.id ? { ...ch, isPrivate: body.restricted } : ch);
    }
    announceAction(t("common.saved"));
    return true;
  } catch (error) {
    if (current()) cs.error = failedChanges(done, steps.slice(done.length), describeError(error));
    return false;
  } finally {
    cs.saving = false;
    if (current()) render();
  }
}
