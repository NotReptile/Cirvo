import { t } from "../i18n";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { attachCreateForumPostHandlers } from "./channelCreate";
import { setTransientStatus } from "./helpers";
import {
  applyPttModeToActiveSessions,
  closePinsPopup,
  jumpToSearchHit,
  loadChannelPins,
  openMessageSearch,
  runSearch,
  selectChannel,
  togglePinsPopup,
} from "./loaders";
import { jumpToMessage } from "./messageList";

export function attachNavigationRegion(): void {
  uiContext.rootEl.querySelector<HTMLButtonElement>("#open-pins")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#open-pins"),
        "click",
        () => {
          const ch = uiContext.state.selectedChannelId;
          if (!ch) return;
          togglePinsPopup(ch);
        },
        "bind-435469",
      )
    : undefined;

  // Wave 9: форум. Открытие поста/родителя (карточка, breadcrumb) + модалка
  // «Новый пост».
  delegate<HTMLElement, "click">(
    uiContext.rootEl,
    "[data-ch-open]",
    "click",
    (_event, el) => {
      const id = el.dataset.chOpen;
      if (id) void selectChannel(id);
    },
    "delegate-436173",
  );
  uiContext.rootEl.querySelector<HTMLButtonElement>("#forum-new-post")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#forum-new-post"),
        "click",
        () => {
          const ch = uiContext.state.selectedChannelId;
          if (!ch) return;
          uiContext.state.createForumPost = {
            channelId: ch,
            title: "",
            body: "",
            saving: false,
            error: null,
          };
          uiContext.state.modal = "createForumPost";
          render();
          requestAnimationFrame(() => {
            uiContext.rootEl
              .querySelector<HTMLInputElement>("#forum-post-title")
              ?.focus();
          });
        },
        "bind-435936",
      )
    : undefined;
  attachCreateForumPostHandlers();

  // #4a: кнопка звонка в DM-хедере. Тот же placeCall, что из профиля/member-list.
  uiContext.rootEl.querySelector<HTMLButtonElement>("#dm-call")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#dm-call"),
        "click",
        async (ev) => {
          const userId = (ev.currentTarget as HTMLButtonElement).dataset.userId;
          if (!userId) return;
          if (uiContext.callMgr.isActive() || uiContext.voiceMgr.isActive()) {
            setTransientStatus(t("chat.ui.inCall"));
            return;
          }
          try {
            await uiContext.callMgr.placeCall(userId);
            applyPttModeToActiveSessions();
          } catch (err) {
            uiContext.state.status = describeError(err);
            render();
          }
        },
        "bind-436483",
      )
    : undefined;

  delegate<HTMLDivElement, "keydown">(uiContext.rootEl, ".pin-row[data-pin-jump]", "keydown", (event, row) => {
    if (event.target === row && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      row.click();
    }
  }, "open-pin-keyboard");
  delegate<HTMLDivElement, "click">(
    uiContext.rootEl,
    ".pin-row[data-pin-jump]",
    "click",
    (_event, row) => {
      const id = row.dataset.pinJump;
      if (!id) return;
      closePinsPopup();
      void jumpToMessage(id);
    },
    "delegate-437413",
  );

  const root = uiContext.rootEl;
  delegate(root, "#pins-close", "click", () => closePinsPopup(), "pins-close");
  delegate(root, "#pins-retry", "click", () => {
    const channelId = uiContext.state.selectedChannelId;
    if (channelId) void loadChannelPins(channelId);
    root.querySelector<HTMLElement>("#pins-close")?.focus();
  }, "pins-retry");
  bindEvent(document, "pointerdown", event => {
    if (uiContext.state.pinsPopupOpen && event.target instanceof Element &&
        !event.target.closest("#channel-pins, #open-pins")) closePinsPopup(false);
  }, "pins-outside");
  bindEvent(root.querySelector("#open-search"), "click", openMessageSearch, "search-open");
  const search = root.querySelector<HTMLInputElement>("#search-input");
  if (search) {
    bindEvent(search, "input", () => void runSearch(search.value, true), "search-input");
    bindEvent(root.querySelector("#search-clear"), "click", () => {
      search.value = "";
      void runSearch("");
      search.focus();
    }, "search-clear");
    delegate(root.querySelector<HTMLElement>("#search-content")!, "#search-retry", "click", () => {
      void runSearch(search.value);
      search.focus();
    }, "search-retry");
  }
  delegate(root, "#search-input, .search-hit, #pins-close, .pin-row[data-pin-jump]", "keydown", (event, item) => {
    if (event.isComposing || event.target !== item || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (item.id === "search-input" && event.key === "Enter") {
      event.preventDefault();
      root.querySelector<HTMLButtonElement>(".search-hit")?.click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const selector = item.closest("#channel-pins")
      ? "#pins-close, .pin-row[data-pin-jump]" : "#search-input, .search-hit";
    const rows = Array.from(root.querySelectorAll<HTMLElement>(selector));
    const next = rows[rows.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }, "activity-arrow-keys");

  delegate<HTMLElement, "click">(
    uiContext.rootEl,
    ".search-hit",
    "click",
    (_event, el) => {
      const id = el.dataset.hitId;
      const ch = el.dataset.hitChannel;
      if (!id || !ch) return;
      const hit = uiContext.state.search.hits.find((h) => h.id === id);
      if (hit) void jumpToSearchHit(hit);
    },
    "delegate-439399",
  );
}
