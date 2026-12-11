import { t } from "../i18n";
import {gifStaticCache, mediaBlobCache} from "../mediaCache";
import {extractFirstFrame} from "./session";
import {chooseImageFile, chooseAvatarCrop} from "../imageCrop";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Me, PendingUpload } from "../types";
import { attachProfileEditHandlers } from "./workspaceSettings";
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
      uiContext.state.modal = null;
      render();
    },
    "delegate-439736",
  );

  attachProfileEditHandlers();

  // G.10: кнопка «карандаш» поверх аватара триггерит hidden file-input.
  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-avatar-upload")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-avatar-upload",
        ),
        "click",
        async () => {
          const clientAtOpen = uiContext.httpClient;
          const sessionAtOpen = clientAtOpen.getTokens()?.sessionId;
          const editState = uiContext.state.profileEdit;
          try {
            const file = await chooseImageFile();
            if (!file || clientAtOpen !== uiContext.httpClient || clientAtOpen.getTokens()?.sessionId !== sessionAtOpen) return;
            editState.mediaStatus = undefined;
            const client = uiContext.httpClient;
            const session = client.getTokens()?.sessionId;
            const currentSession = () => client === uiContext.httpClient && client.getTokens()?.sessionId === session;
            const cropped = await chooseAvatarCrop(file);
            if (!cropped || !currentSession()) return;
            editState.mediaStatus = { key: "profile.avatarUploading" };
            render();
            const uploaded =
              await client.uploadFile<PendingUpload>(
                "/api/v1/uploads",
                cropped,
              );
            if (!currentSession()) return;
            const updated = await client.put<
              Me & { updatedAt: string }
            >("/api/v1/users/me/avatar", { mediaId: uploaded.id });
            if (!currentSession()) return;
            const avatarURL = `/api/v1/media/${uploaded.id}`;
            const src = URL.createObjectURL(cropped);
            const still = await extractFirstFrame(cropped,src);
            if (!currentSession()) {URL.revokeObjectURL(src); if (still) URL.revokeObjectURL(still); return;}
            mediaBlobCache.set(avatarURL,src);
            if (still) gifStaticCache.set(avatarURL,still);
            if (uiContext.state.me) {
              uiContext.state.me = {
                ...uiContext.state.me,
                avatarMediaId: updated.avatarMediaId,
                displayName:
                  updated.displayName ?? uiContext.state.me.displayName,
              };
            }
            editState.mediaStatus = { key: "profile.avatarUpdated" };
            render();
          } catch (err) {
            editState.mediaStatus = { error: describeError(err) };
            render();

          }
        },
        "bind-440169",
      )
    : undefined;

  uiContext.rootEl.querySelector<HTMLButtonElement>("#profile-avatar-remove")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#profile-avatar-remove",
        ),
        "click",
        async (e) => {
          e.preventDefault();
          try {
            const updated = await uiContext.httpClient.del<
              Me & { updatedAt: string }
            >("/api/v1/users/me/avatar");
            if (uiContext.state.me) {
              uiContext.state.me = {
                ...uiContext.state.me,
                avatarMediaId: undefined,
                displayName:
                  updated.displayName ?? uiContext.state.me.displayName,
              };
            }
            uiContext.state.status = t("profile.avatarDeleted");
            render();
          } catch (err) {
            uiContext.state.status = describeError(err);
            render();
          }
        },
        "bind-441207",
      )
    : undefined;
}
