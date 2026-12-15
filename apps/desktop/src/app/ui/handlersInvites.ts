import { t } from "../i18n";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { inviteExpiresAt } from "../invites";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Invite } from "../types";
import { confirmDialog } from "../dialogs";
import { canWorkspace } from "./capabilities";
import { changesCopy } from "./settingsChanges";
import { loadInvites } from "./loaders";

export function attachInvitesRegion(): void {
  uiContext.rootEl.querySelector<HTMLButtonElement>("#toggle-invites")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#toggle-invites"),
        "click",
        async (e) => {
          e.preventDefault();
          uiContext.state.invitesOpen = !uiContext.state.invitesOpen;
          if (uiContext.state.invitesOpen) {
            await loadInvites();
          } else {
            render();
          }
        },
        "bind-481447",
      )
    : undefined;

  const root = uiContext.rootEl;
  bindEvent(root.querySelector("#invite-retry"), "click", () => {
    const id = uiContext.state.selectedWorkspaceId;
    if (id && !uiContext.state.invitesLoading && canWorkspace("invite.manage", id)) void loadInvites();
  }, "invite-retry");
  const form = root.querySelector<HTMLFormElement>(".new-invite");
  const feedback = (message: string, error = false) => {
    const status = root.querySelector<HTMLElement>(".invite-feedback");
    if (!status) return;
    status.classList.toggle("error", error);
    status.textContent = message;
  };
  if (form) bindEvent(form, "submit", async event => {
    event.preventDefault();
    const wsId = uiContext.state.selectedWorkspaceId;
    const channelId = form.dataset.inviteChannel;
    const client = uiContext.httpClient;
    if (!wsId || uiContext.state.invitesLoading || !canWorkspace("invite.manage", wsId) || form.hasAttribute("aria-busy")) return;
    const data = new FormData(form);
    const maxUses = Number(data.get("maxUses") || 0);
    const expiresAt = inviteExpiresAt(data.get("ttl"));
    const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    form.setAttribute("aria-busy", "true");
    button.disabled = true;
    feedback("");
    try {
      const invite = await client.post<Invite>(`/api/v1/workspaces/${wsId}/invites`, {
        maxUses, ...(channelId ? {channelId} : {}), ...(expiresAt ? {expiresAt} : {}),
      });
      if (client !== uiContext.httpClient || wsId !== uiContext.state.selectedWorkspaceId) return;
      uiContext.state.invites = [invite, ...uiContext.state.invites.filter(i => i.id !== invite.id)];
      uiContext.state.invitesError = undefined;
      form.reset();
      render();
      if (form.isConnected) root.querySelector<HTMLButtonElement>(
        `.invite-list li[data-invite="${CSS.escape(invite.id)}"] .invite-copy`,
      )?.focus({ preventScroll: true });
    } catch (error) {
      if (form.isConnected) feedback(describeError(error), true);
    } finally {
      button.disabled = false;
      form.removeAttribute("aria-busy");
    }
  }, "invite-submit");

  delegate<HTMLButtonElement, "click">(root, ".invite-copy", "click", async (_, button) => {
    const code = button.dataset.code;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      if (button.isConnected) feedback(t("chat.ui.codeCopied"));
    } catch {
      const node = button.closest("li")?.querySelector("code");
      if (node) window.getSelection()?.selectAllChildren(node);
      feedback(t("chat.ui.copyInvite"));
    }
  }, "invite-copy");

  delegate<HTMLButtonElement, "click">(root, ".invite-revoke", "click", async (_, button) => {
    const id = button.dataset.invite;
    const client = uiContext.httpClient;
    const wsId = uiContext.state.selectedWorkspaceId;
    if (!id || !wsId || !canWorkspace("invite.manage", wsId)) return;
    const ok = await confirmDialog({
      title: changesCopy().revoke, body: changesCopy().revokeBody, confirmLabel: t("chat.ui.revoke"), danger: true,
    });
    if (!ok || !button.isConnected || client !== uiContext.httpClient || wsId !== uiContext.state.selectedWorkspaceId) return;
    button.disabled = true;
    try {
      await client.del(`/api/v1/invites/${id}`);
      if (client !== uiContext.httpClient || wsId !== uiContext.state.selectedWorkspaceId) return;
      uiContext.state.invites = uiContext.state.invites.filter(i => i.id !== id);
      render();
    } catch (error) {
      if (button.isConnected) feedback(describeError(error), true);
    } finally { button.disabled = false; }
  }, "invite-revoke");
}
