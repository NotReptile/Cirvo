import { confirmDialog } from "../dialogs";
import { describeError } from "../errors";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Channel } from "../types";
import { canWorkspace, channelCapabilities } from "./capabilities";
import { saveDraft, setTransientStatus } from "./helpers";
import { selectChannel } from "./loaders";
import { clearThreadReferences, rememberThreadDeletion, wasThreadDeleted } from "./threadState";

type MessageThread = Channel & { parentChannelId: string };
const pending = new Set<string>();

export function canDeleteThread(channel?: Channel): channel is MessageThread {
  const { me, channels, selectedWorkspaceId } = uiContext.state;
  return !!me && !!channel?.parentChannelId && channel.kind === "thread" &&
    channel.workspaceId === selectedWorkspaceId &&
    channels.some(p => p.id === channel.parentChannelId && p.kind === "text" && p.workspaceId === channel.workspaceId) &&
    (me.id === channel.threadCreatorId || canWorkspace("message.moderate") || canWorkspace("channel.delete"));
}

export interface ThreadDeletion {
  channelId: string;
  workspaceId: string;
  parentChannelId: string;
}

// HTTP and realtime may arrive in either order. Never use the root message
// alone as the identity of the deleted thread: it may already have a new one.
export function applyThreadDeletion({ channelId: id, workspaceId, parentChannelId }: ThreadDeletion): void {
  const state = uiContext.state;
  if (!id || id === parentChannelId || wasThreadDeleted(id)) return;
  const channel = state.channels.find(c => c.id === id);
  if (channel && (channel.kind !== "thread" || channel.parentChannelId !== parentChannelId || channel.workspaceId !== workspaceId)) return;
  rememberThreadDeletion(id);
  channelCapabilities.delete(id);
  uiContext.typingByChannel.delete(id);
  saveDraft(id, "");
  clearThreadReferences(state, new Set([id]));
  if (state.selectedWorkspaceId === workspaceId) {
    state.channels = state.channels.filter(c => c.id !== id);
    if (state.selectedChannelId === id) {
      if (state.channels.some(c => c.id === parentChannelId && c.kind === "text")) {
        void selectChannel(parentChannelId).catch(error => {
          if (state.selectedChannelId === parentChannelId) setTransientStatus(describeError(error));
        });
        return;
      }
      state.selectedChannelId = null;
      state.messages = [];
      state.editingMessageId = null;
      state.replyingTo = null;
    }
  }
  render();
}

export async function confirmThreadDeletion(id: string): Promise<void> {
  const current = () => uiContext.state.channels.find(c => c.id === id);
  const thread = current();
  if (!canDeleteThread(thread) || pending.has(id)) return;
  const client = uiContext.httpClient;
  const me = uiContext.state.me?.id;
  const sameSession = () => client === uiContext.httpClient && me === uiContext.state.me?.id;
  pending.add(id);
  try {
    const confirmed = await confirmDialog({
      title: t("thread.deleteTitle", { name: thread.name }),
      body: t(thread.rootMessageId ? "thread.deleteBody" : "thread.deleteDetached"),
      confirmLabel: t("thread.delete"),
      danger: true,
      focusCancel: true,
    });
    if (!confirmed || !sameSession() || uiContext.state.selectedChannelId !== id || !canDeleteThread(current())) return;
    const { parentChannelId, workspaceId } = thread;
    await client.del(`/api/v1/channels/${encodeURIComponent(parentChannelId)}/threads/${encodeURIComponent(id)}`);
    if (sameSession()) applyThreadDeletion({ channelId: id, parentChannelId, workspaceId });
  } catch (error) {
    if (!sameSession() || wasThreadDeleted(id) || uiContext.state.selectedChannelId !== id) return;
    setTransientStatus(t((error as { status?: number })?.status === 403 ? "thread.deleteDenied" : "thread.deleteFailed"));
  } finally {
    pending.delete(id);
    if (sameSession() && uiContext.state.selectedChannelId === id) {
      uiContext.rootEl.querySelector<HTMLButtonElement>("[data-thread-delete]")?.focus({ preventScroll: true });
    }
  }
}
