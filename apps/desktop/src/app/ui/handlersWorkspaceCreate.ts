import { bindEvent, delegate } from "../dom";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { loadAdminTab } from "./admin";
import { newAdminCreate, newAdminState } from "./adminDraft";
import { attachCreateChannelHandlers } from "./channelCreate";
import { createCategoryFlow, isArchiveCollapsed } from "./channelView";
import { loadInvites } from "./loaders";
import { openWorkspaceSettings } from "./profile";
import { saveCollapsedCategories } from "./session";
import { openWorkspaceEntry } from "./workspaceEntry";
import {
  attachWorkspaceSettingsHandlers,
  openCreateChannelModal,
} from "./workspaceSettings";

export function attachWorkspaceCreateRegion(): void {
  bindEvent(uiContext.rootEl.querySelector("#ws-rail-create"), "click", () => openWorkspaceEntry("create"), "ws-create");
  bindEvent(uiContext.rootEl.querySelector("#ws-rail-invite"), "click", () => openWorkspaceEntry("join"), "ws-join");

  // J.5: «+ канал» внутри категории / orphan-блока. Открывает createChannel-
  // модалку с предзаполненным categoryId — пользователь сам выбирает kind
  // через radio в модалке (раньше kind определялся фиксированной hardcode-
  // секцией text/voice, теперь категории могут содержать оба типа).
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".ch-category-add[data-create-in-category]",
    "click",
    (e, btn) => {
      e.preventDefault();
      if (!uiContext.state.selectedWorkspaceId) return;
      const catId = btn.dataset.createInCategory ?? null;
      openCreateChannelModal(
        uiContext.state.selectedWorkspaceId,
        "text",
        catId,
      );
    },
    "delegate-477047",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".ch-category-add[data-create-orphan]",
    "click",
    (e, btn) => {
      e.preventDefault();
      if (!uiContext.state.selectedWorkspaceId) return;
      openCreateChannelModal(uiContext.state.selectedWorkspaceId, "text", null);
    },
    "delegate-477415",
  );

  // J.5: workspace-dropdown — toggle на заголовок.
  uiContext.rootEl.querySelector<HTMLButtonElement>("#open-ws-menu")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#open-ws-menu"),
        "click",
        (e) => {
          e.stopPropagation();
          uiContext.state.workspaceMenuOpen =
            !uiContext.state.workspaceMenuOpen;
          if (
            uiContext.state.workspaceMenuOpen &&
            document.activeElement instanceof HTMLElement
          ) {
            document.activeElement.blur();
          }
          render();
        },
        "bind-476752",
      )
    : undefined;
  // Клик по любому пункту меню — закрываем и выполняем действие.
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-ws-menu]",
    "click",
    async (e, btn) => {
      e.stopPropagation();
      const action = btn.dataset.wsMenu;
      const wsId = uiContext.state.selectedWorkspaceId;
      if (!wsId) return;
      uiContext.state.workspaceMenuOpen = false;
      if (action === "admin" && uiContext.state.me?.isRoot) {
        uiContext.state.modal = "admin";
        uiContext.state.admin = newAdminState();
        uiContext._adminCreate = newAdminCreate();
        render();
        await loadAdminTab("settings");
        return;
      }
      if (action === "invite") {
        uiContext.state.modal = "invites";
        render();
        await loadInvites();
        return;
      }
      if (action === "settings") {
        openWorkspaceSettings(wsId);
        return;
      }
      if (action === "create-channel") {
        openCreateChannelModal(wsId, "text", null);
        return;
      }
      if (action === "create-category") {
        render();
        await createCategoryFlow(wsId);
        return;
      }
      render();
    },
    "delegate-478161",
  );
  bindEvent(
    document,
    "click",
    (ev) => {
      if (!uiContext.state.workspaceMenuOpen) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".ws-menu") || target?.closest("#open-ws-menu"))
        return;
      uiContext.state.workspaceMenuOpen = false;
      render();
    },
    "bind-478332",
    true,
  );

  // J.6: toggle свёрнутости категории.
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-category-collapse]",
    "click",
    (e, btn) => {
      e.stopPropagation();
      const catId = btn.dataset.categoryCollapse;
      if (!catId) return;
      if (uiContext.state.collapsedCategories.has(catId))
        uiContext.state.collapsedCategories.delete(catId);
      else uiContext.state.collapsedCategories.add(catId);
      saveCollapsedCategories();
      render();
    },
    "delegate-481501",
  );
  // Wave 8: collapse-toggle блока «Архив».
  uiContext.rootEl.querySelector<HTMLButtonElement>("[data-archive-collapse]")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "[data-archive-collapse]",
        ),
        "click",
        (e) => {
          e.stopPropagation();
          try {
            localStorage.setItem(
              uiContext.ARCHIVE_COLLAPSED_KEY,
              isArchiveCollapsed() ? "0" : "1",
            );
          } catch {
            /* quota / disabled */
          }
          render();
        },
        "bind-480892",
      )
    : undefined;
  attachCreateChannelHandlers();
  attachWorkspaceSettingsHandlers();

  uiContext.rootEl.querySelector<HTMLButtonElement>("#open-ws-settings")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#open-ws-settings"),
        "click",
        () => {
          if (uiContext.state.selectedWorkspaceId)
            openWorkspaceSettings(uiContext.state.selectedWorkspaceId);
        },
        "bind-481257",
      )
    : undefined;
}
