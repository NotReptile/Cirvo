import { bindEvent, delegate } from "../dom";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { guardSettingsExit } from "./settingsExit";
import { dismissAssistantProfile, openUserProfile } from "./profile";
import { assistantId } from "./assistantProfile";

export function attachProfileRegion(): void {
  delegate<HTMLElement, "click">(uiContext.rootEl, "[data-profile-user]", "click", (_event, el) => {
    if (el.dataset.profileUser) openUserProfile(el.dataset.profileUser, el);
  }, "open-inline-profile");
  delegate<HTMLElement, "click">(uiContext.rootEl, "[data-assistant-profile]", "click", (_event, el) => {
    const anchor = el.closest(".channel-menu")
      ? uiContext.rootEl.querySelector<HTMLElement>(`.member-sidebar [data-member-user="${assistantId}"]`) ?? el
      : el;
    openUserProfile(assistantId, anchor);
  }, "open-assistant-profile");
  const self = uiContext.rootEl.querySelector<HTMLButtonElement>("#open-self-profile");
  if (self) bindEvent(self, "click", () => {
    if (uiContext.state.me) openUserProfile(uiContext.state.me.id, self);
  }, "open-self-profile");
  delegate<HTMLElement, "click">(uiContext.rootEl, "[data-self-profile-edit]", "click", () => {
    uiContext.state.modal = "settings";
    uiContext.state.settings.tab = "profile";
    uiContext.state.profileEdit.field = null;
    uiContext.state.profileEdit.error = null;
    uiContext.state.profileEdit.okMessage = null;
    render();
  }, "edit-self-profile");
  delegate<HTMLElement, "click">(
    uiContext.rootEl,
    "[data-modal-close]",
    "click",
    (e, el) => {
      if (e.target !== el && !el.matches("button, [role=button]")) return;
      if (el.closest("[data-nonmodal-profile]")) {
        dismissAssistantProfile(true);
        return;
      }
      const close = () => {
        uiContext.state.modal = null;
        render();
      };
      guardSettingsExit(close);
    },
    "delegate-439736",
  );
}
