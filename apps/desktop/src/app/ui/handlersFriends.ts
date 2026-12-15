import { t } from "../i18n";
import { confirmDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { hideTooltip } from "../tooltips";
import type { FriendsTab } from "../types";
import { describePeer } from "./callView";
import { announceAction } from "./helpers";
import {
  friendAction,
  loadFriends,
  openDMWith,
  openNotification,
  selectChannel,
  sendFriendRequest,
} from "./loaders";
import { openUserProfile } from "./profile";

const pendingNotes = new Set<string>();

// Both endpoints expect an exact login. The leading @ is optional in the UI.
function loginFrom(input: HTMLInputElement): string {
  return input.value.trim().replace(/^@/, "").trim().toLowerCase();
}

export function attachFriendsRegion(): void {
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "[data-personal-event]", "click", (_event, button) => {
    const item = uiContext.state.notifications.find(n => n.id === button.dataset.personalEvent);
    if (item) void openNotification(item);
  }, "open-personal-event");
  // G.8: клик на DM-айтем в sidebar или home-карточку
  delegate<HTMLElement, "click">(
    uiContext.rootEl,
    "[data-dm]",
    "click",
    (ev, el) => {
      // Игнорим клик на кнопке закрытия — обрабатывается отдельным listener'ом.
      if ((ev.target as HTMLElement).closest("[data-dm-close]")) return;
      const id = el.dataset.dm;
      if (id && id !== uiContext.state.selectedChannelId)
        void selectChannel(id);
    },
    "delegate-457223",
  );

  // Скрытие DM из списка (клиентский UX-фильтр; backend всё ещё хранит канал,
  // в любой момент можно открыть заново через find). Не путать с «удалить
  // DM навсегда» — этого нет ни на бэке, ни в Discord-like UX.
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-dm-close]",
    "click",
    (ev, btn) => {
      ev.stopPropagation();
      const id = btn.dataset.dmClose;
      if (!id) return;
      uiContext.state.dms = uiContext.state.dms.filter(
        (d) => d.channelId !== id,
      );
      if (uiContext.state.selectedChannelId === id) {
        uiContext.state.selectedChannelId = null;
        uiContext.state.messages = [];
      }
      // Не пересчитываем dmUnreadTotal — скрытый DM продолжит приходить
      // через realtime и заново появится при openDMWith или dm.opened.
      render();
    },
    "delegate-457827",
  );

  // Кнопка «+» в DM-sidebar — сбросить выбор и показать home (фокус инпута).
  uiContext.rootEl.querySelector<HTMLButtonElement>("#dm-find-btn")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#dm-find-btn"),
        "click",
        () => {
          uiContext.state.selectedChannelId = null;
          uiContext.state.messages = [];
          uiContext.state.dmFindError = null;
          render();
          uiContext.rootEl
            .querySelector<HTMLInputElement>("#dm-find-input")
            ?.focus();
        },
        "bind-457766",
      )
    : undefined;

  // Форма «Найти или начать беседу» на home-экране DM.
  const dmFindForm =
    uiContext.rootEl.querySelector<HTMLFormElement>("#dm-find-form");
  const dmFindInput =
    uiContext.rootEl.querySelector<HTMLInputElement>("#dm-find-input");
  if (dmFindForm && dmFindInput) {
    bindEvent(
      dmFindInput,
      "input",
      () => {
        uiContext.state.dmFindQuery = dmFindInput.value;
        // не вызываем render(), чтобы не сбросить каретку — query фиксируется при submit
      },
      "bind-458292",
    );
    bindEvent(
      dmFindForm,
      "submit",
      (ev) => {
        ev.preventDefault();
        const raw = loginFrom(dmFindInput);
        if (!raw) {
          uiContext.state.dmFindError = t("chat.ui.enterUsername");
          render();
          return;
        }
        void openDMWith({ username: raw });
      },
      "bind-458483",
    );
  }

  const toggle = uiContext.rootEl.querySelector<HTMLButtonElement>("#friend-add-toggle");
  const addForm = uiContext.rootEl.querySelector<HTMLFormElement>("#friend-add-form");
  const input = uiContext.rootEl.querySelector<HTMLInputElement>("#friend-add-input");
  if (toggle && addForm && input) {
    const state = uiContext.state;
    const setOpen = (open: boolean) => {
      state.friendAddOpen = open;
      state.friendAddError = state.friendAddOk = null;
      render();
      (open ? input : toggle).focus({preventScroll: true});
    };
    bindEvent(toggle, "click", () => setOpen(!state.friendAddOpen), "friend-add-toggle");
    bindEvent(addForm, "keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }, "friend-add-close");
    bindEvent(input, "input", () => {
      if (!state.friendAddError && !state.friendAddOk) return;
      state.friendAddError = state.friendAddOk = null;
      render();
    }, "friend-add-edit");
    bindEvent(addForm, "submit", async (event) => {
      event.preventDefault();
      if (!state.friendAddOpen || state.friendAddPending) return;
      const username = loginFrom(input);
      if (!username) {
        state.friendAddError = t("chat.ui.enterUsername");
        state.friendAddOk = null;
        render();
        input.focus();
        return;
      }
      if (await sendFriendRequest(username)) input.value = "";
    }, "friend-add-send");
  }
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friends-tab]",
    "click",
    (_event, btn) => {
      uiContext.state.friendsTab = btn.dataset.friendsTab as FriendsTab;
      uiContext.state.friendAddError = null;
      uiContext.state.friendAddOk = null;
      render();
    },
    "delegate-459962",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-accept]",
    "click",
    (ev, btn) => {
      ev.stopPropagation();
      void friendAction(btn.dataset.friendAccept!, "accept");
    },
    "delegate-460250",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-remove]",
    "click",
    (ev, btn) => {
      ev.stopPropagation();
      void friendAction(btn.dataset.friendRemove!, "remove");
    },
    "delegate-460486",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-remove-confirm]",
    "click",
    async (ev, btn) => {
      ev.stopPropagation();
      const userId = btn.dataset.friendRemoveConfirm!;
      const ok = await confirmDialog({
        title: t("friends.remove"),
        body: t("chat.ui.removeFriendBody", { name: describePeer(userId) }),
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (ok) void friendAction(userId, "remove");
    },
    "delegate-460722",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-unblock]",
    "click",
    (ev, btn) => {
      ev.stopPropagation();
      void friendAction(btn.dataset.friendUnblock!, "unblock");
    },
    "delegate-461214",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-msg]",
    "click",
    (ev, btn) => {
      ev.stopPropagation();
      void openDMWith({ userId: btn.dataset.friendMsg! });
    },
    "delegate-461453",
  );
  delegate<HTMLElement, "click">(
    uiContext.rootEl,
    "[data-friend-profile]",
    "click",
    (event, row) => {
      // Delegated root listeners share the same target; stopPropagation on an
      // action button does not prevent this row listener from running.
      if ((event.target as Element | null)?.closest("button, a, input, select, textarea")) return;
      openUserProfile(row.dataset.friendProfile!, row);
    },
    "delegate-461683",
  );
  // Collapse-плашка сообщения заблокированного — клик раскрывает.
  delegate<HTMLElement, "click">(
    uiContext.rootEl,
    "[data-reveal-blocked]",
    "click",
    (_event, el) => {
      uiContext.state.revealedBlocked.add(el.dataset.revealBlocked!);
      render();
    },
    "delegate-461940",
  );
  // Profile-popup: добавить в друзья / заблокировать.
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-add]",
    "click",
    (ev, btn) => {
      ev.stopPropagation();
      void (async () => {
        try {
          await uiContext.httpClient.post("/api/v1/friends/requests", {
            userId: btn.dataset.friendAdd,
          });
          announceAction(t("chat.ui.requestSent"));
          await loadFriends();
        } catch (err) {
          uiContext.state.status = describeError(err);
          render();
        }
      })();
    },
    "delegate-462208",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-friend-block]",
    "click",
    async (ev, btn) => {
      ev.stopPropagation();
      const userId = btn.dataset.friendBlock!;
      const ok = await confirmDialog({
        title: t("chat.ui.blockUser"),
        body: t("chat.ui.blockUserBody", { name: describePeer(userId) }),
        confirmLabel: t("chat.ui.block"),
        danger: true,
      });
      if (ok) void friendAction(userId, "block");
    },
    "delegate-462717",
  );
  const editor = uiContext.rootEl.querySelector<HTMLElement>(".user-profile-note-editor");
  if (!editor?.dataset.noteUser) return;
  const noteUserId = editor.dataset.noteUser;
  const path = `/api/v1/users/${encodeURIComponent(noteUserId)}/note`;
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const matchingEditor = () => uiContext.httpClient === client && client.getTokens()?.sessionId === sessionId
    ? uiContext.rootEl.querySelector<HTMLElement>(`[data-note-user="${CSS.escape(noteUserId)}"]`) : null;
  const updateNote = (note: string, close = false) => {
    const fresh = matchingEditor();
    if (!fresh) return;
    const field = fresh.querySelector<HTMLTextAreaElement>("textarea");
    const trigger = fresh.querySelector<HTMLButtonElement>("[data-profile-note-toggle]");
    const remove = fresh.querySelector<HTMLButtonElement>("[data-profile-note-clear]");
    if (field && (close || field.value === field.defaultValue)) {
      field.defaultValue = note;
      field.value = note;
    }
    const hint = note || t("chat.ui.noteHint");
    trigger?.setAttribute("data-tooltip", hint);
    trigger?.setAttribute("aria-description", hint);
    if (remove) remove.hidden = !note;
    const panel = fresh.querySelector("form");
    if (close && panel?.matches(":popover-open")) {
      panel.hidePopover();
      trigger?.focus({preventScroll: true});
    }
  };
  const pendingKey = `${sessionId}:${noteUserId}`;
  if (!uiContext.userNoteCache.has(noteUserId) && !pendingNotes.has(pendingKey)) {
    pendingNotes.add(pendingKey);
    void client.get<{ note: string }>(path).then(({note}) => {
      if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId || uiContext.userNoteCache.has(noteUserId)) return;
      uiContext.userNoteCache.set(noteUserId, note ?? "");
      updateNote(note ?? "");
    }).catch(() => {
      const currentStatus = matchingEditor()?.querySelector<HTMLElement>("[role=status]");
      if (currentStatus) currentStatus.textContent = t("chat.ui.noteFailed");
    }).finally(() => pendingNotes.delete(pendingKey));
  }
  const form = editor.querySelector("form")!;
  bindEvent(form, "beforetoggle", (event) => {
    if ((event as ToggleEvent).newState !== "open") return;
    hideTooltip();
    const field = form.querySelector("textarea")!;
    field.value = field.defaultValue;
  }, "profile-note-open");
  bindEvent(form, "keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    form.hidePopover();
    editor.querySelector<HTMLButtonElement>("[data-profile-note-toggle]")?.focus({preventScroll: true});
  }, "profile-note-escape");
  const save = async (note: string) => {
    if (form.dataset.saving) return;
    const status = form.querySelector<HTMLElement>("[role=status]")!;
    const buttons = Array.from(form.querySelectorAll("button"));
    form.dataset.saving = "true";
    buttons.forEach((button) => { button.disabled = true; });
    status.textContent = "";
    try {
      await client.put(path, {note});
      if (client.getTokens()?.sessionId !== sessionId || uiContext.httpClient !== client) return;
      uiContext.userNoteCache.set(noteUserId, note);
      updateNote(note, true);
    } catch (error) {
      const currentStatus = matchingEditor()?.querySelector<HTMLElement>("[role=status]");
      if (currentStatus) currentStatus.textContent = describeError(error);
    } finally {
      delete form.dataset.saving;
      buttons.forEach((button) => { button.disabled = false; });
    }
  };
  bindEvent(form, "submit", (event) => {
    event.preventDefault();
    void save(form.querySelector("textarea")!.value.trim());
  }, "profile-note-save");
  const remove = form.querySelector<HTMLButtonElement>("[data-profile-note-clear]");
  if (remove) bindEvent(remove, "click", () => { void save(""); }, "profile-note-clear");
}
