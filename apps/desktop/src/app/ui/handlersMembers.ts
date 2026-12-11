import { t } from "../i18n";
import { confirmDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { openDMWith } from "./loaders";
import { openUserProfile } from "./profile";

export function attachMembersRegion(): void {
  delegate<HTMLSelectElement, "change">(
    uiContext.rootEl,
    ".member-role",
    "change",
    async (_event, sel) => {
      if (!uiContext.state.selectedWorkspaceId) return;
      const userId = sel.dataset.userId;
      if (!userId || uiContext.state.members.some((m) => m.userId === userId && m.bot)) return;
      try {
        await uiContext.httpClient.patch(
          `/api/v1/workspaces/${uiContext.state.selectedWorkspaceId}/members/${userId}`,
          {
            role: sel.value,
          },
        );
        const idx = uiContext.state.members.findIndex(
          (m) => m.userId === userId,
        );
        if (idx >= 0)
          uiContext.state.members[idx] = {
            ...uiContext.state.members[idx],
            role: sel.value,
          };
        render();
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-442232",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".member-kick",
    "click",
    async (_event, btn) => {
      if (!uiContext.state.selectedWorkspaceId) return;
      const userId = btn.dataset.userId;
      if (!userId || uiContext.state.members.some((m) => m.userId === userId && m.bot)) return;
      const ok = await confirmDialog({
        title: t("chat.ui.removeMember"),
        body: t("chat.ui.removeMemberBody"),
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (!ok) return;
      try {
        await uiContext.httpClient.del(
          `/api/v1/workspaces/${uiContext.state.selectedWorkspaceId}/members/${userId}`,
        );
        uiContext.state.members = uiContext.state.members.filter(
          (m) => m.userId !== userId,
        );
        render();
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-442911",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".member-dm",
    "click",
    (_event, btn) => {
      const userId = btn.dataset.userId;
      if (!userId) return;
      uiContext.state.modal = null;
      void openDMWith({ userId });
    },
    "delegate-443705",
  );

  // Клик или Enter по участнику открывает компактный профиль, включая свой.
  uiContext.rootEl
    .querySelectorAll<HTMLElement>(".member-sidebar-item[data-member-user]")
    .forEach((el) => {
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      bindEvent(el, "keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          el.click();
        }
      }, "open-member-profile-keyboard");
      bindEvent(
        el,
        "click",
        () => {
          const userId = el.getAttribute("data-member-user");
          if (!userId || el.hasAttribute("data-assistant-profile")) return;
          openUserProfile(userId, el);
        },
        "bind-443651",
      );
    });

}
