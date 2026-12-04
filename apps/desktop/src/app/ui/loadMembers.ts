import { describeError } from "../errors";
import { applyPresenceSnapshot, presenceRevision } from "../presence";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import type { Member } from "../types";
import { applyAppearanceSnapshot, profileAppearanceRevision } from "./profileAppearance";

let lastRequest = 0;

export async function loadMembers(generation = uiContext.syncGeneration): Promise<void> {
  const workspaceId = uiContext.state.selectedWorkspaceId;
  if (!workspaceId) return;
  const request = ++lastRequest;
  const started = presenceRevision();
  const appearanceStarted = profileAppearanceRevision();
  const isCurrent = () => request === lastRequest && generation === uiContext.syncGeneration &&
    workspaceId === uiContext.state.selectedWorkspaceId;
  uiContext.state.membersLoading = true;
  uiContext.state.members = [];
  queueRender("all");
  try {
    const data = await uiContext.httpClient.get<{ items: Member[] }>(`/api/v1/workspaces/${workspaceId}/members`);
    if (isCurrent()) {
      uiContext.state.members = (data.items ?? []).map(member => member.bot
        ? member
        : applyAppearanceSnapshot(member.userId, applyPresenceSnapshot(member.userId, member, started), appearanceStarted));
    }
  } catch (err) {
    if (isCurrent()) uiContext.state.status = describeError(err);
  } finally {
    if (isCurrent()) {
      uiContext.state.membersLoading = false;
      queueRender("all");
    }
  }
}
