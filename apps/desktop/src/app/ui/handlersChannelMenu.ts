import { t } from "../i18n";
import { promptDialog } from "../dialogs";
import { bindEvent, delegate, positionSubmenu } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { announceAction } from "./helpers";
import type { Channel, NotifLevel } from "../types";
import { openChannelSettings } from "./channelSettings";
import { insertCreatedChannel } from "./channelCollection";
import { acknowledgeRead, readRevision } from "./conversationRead";
import { muteChannel, setChannelNotifLevel, startUpdateInstall } from "./loaders";

let pendingMuteClose: number | undefined;

function positionMutePicker(): void {
  const { rootEl, state } = uiContext;
  if (!state.channelMenu?.mutePicker) return;
  const parent = rootEl.querySelector<HTMLElement>(".channel-notif-menu");
  const trigger = parent?.querySelector<HTMLElement>("#channel-mute-picker");
  const flyout = rootEl.querySelector<HTMLElement>("#channel-mute-durations");
  if (parent && trigger && flyout) positionSubmenu(parent, flyout, trigger);
}

function attachMutePicker(): void {
  const { rootEl, state } = uiContext;
  const menu = state.channelMenu;
  const parent = rootEl.querySelector<HTMLElement>(".channel-notif-menu");
  const trigger = parent?.querySelector<HTMLButtonElement>("#channel-mute-picker");
  const flyout = rootEl.querySelector<HTMLElement>("#channel-mute-durations");
  if (!menu || !parent || !trigger || !flyout) return;

  // Only change the two menu elements on hover. The flag keeps the flyout
  // open if a realtime update repaints the rest of the application.
  const toggle = (open: boolean, keyboard = false) => {
    if (state.channelMenu !== menu) return;
    clearTimeout(pendingMuteClose);
    menu.mutePicker = open;
    trigger.setAttribute("aria-expanded", String(open));
    flyout.hidden = !open;
    if (open) {
      positionMutePicker();
      if (keyboard) flyout.querySelector("button")?.focus({preventScroll:true});
    } else {
      parent.style.removeProperty("--cascade-offset");
      if (keyboard || flyout.contains(document.activeElement)) trigger.focus({preventScroll:true});
    }
  };
  positionMutePicker();
  bindEvent(window, "resize", positionMutePicker, "channel-mute-resize");
  bindEvent(parent, "scroll", () => { if (menu.mutePicker) toggle(false); }, "channel-mute-scroll");
  for (const element of [trigger, flyout]) {
    bindEvent(element, "pointerenter", event => {
      if (event.pointerType === "touch") return;
      clearTimeout(pendingMuteClose);
      if (element === trigger && !menu.mutePicker) toggle(true);
    }, "channel-mute-enter");
    bindEvent(element, "pointerleave", event => {
      if (!menu.mutePicker || event.pointerType === "touch") return;
      clearTimeout(pendingMuteClose);
      pendingMuteClose = window.setTimeout(() => toggle(false), 260);
    }, "channel-mute-leave");
    bindEvent(element, "keydown", event => {
      if (event.key === "ArrowRight" && element === trigger) toggle(true, true);
      else if (menu.mutePicker && (event.key === "Escape" || event.key === "ArrowLeft")) toggle(false, true);
      else if (element === flyout && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
        const items = [...flyout.querySelectorAll("button")];
        const current = items.findIndex(item => item === document.activeElement);
        const delta = event.key === "ArrowUp" ? -1 : 1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
          (current + delta + items.length) % items.length;
        items[next]?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }, "channel-mute-navigation");
  }
  bindEvent(trigger, "click", event => toggle(true, event.detail === 0), "channel-mute-click");
}

export function attachChannelMenuRegion(): void {
  attachMutePicker();
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-channel-action]",
    "click",
    async (_event, btn) => {
      const action = btn.dataset.channelAction;
      const id = btn.dataset.id;
      if (!id || !action) return;
      if (action === "mute-picker") return;
      uiContext.state.channelMenu = null;
      const ch = uiContext.state.channels.find((c) => c.id === id);
      if (!ch) {
        render();
        return;
      }
      if (action === "copy-id") {
        try {
          await navigator.clipboard.writeText(id);
          announceAction(t("chat.ui.channelIdCopied", { name: ch.name }));
        } catch {
          uiContext.state.status = t("chat.ui.copyFailed");
        }
        render();
        return;
      }
      if (action === "mark-read") {
        const started = readRevision(id);
        // Берём последнее сообщение канала, если оно загружено — иначе
        // просто шлём read без курсора (бэк интерпретирует как «текущий момент»
        // — см. message-module/handleRead). Безопасно: повторный POST идемпотентен.
        const last =
          uiContext.state.selectedChannelId === id &&
          uiContext.state.messages.length > 0
            ? uiContext.state.messages[uiContext.state.messages.length - 1].id
            : "";
        try {
          await uiContext.httpClient.post(
            `/api/v1/channels/${id}/read`,
            last ? { messageId: last } : {},
          );
          if (started === readRevision(id)) acknowledgeRead(id);
        } catch (err) {
          uiContext.state.status = describeError(err);
        }
        render();
        return;
      }
      if (action === "invite") {
        openChannelSettings(ch, "invites");
        return;
      }
      if (action === "mute") {
        render();
        await muteChannel(id, Number(btn.dataset.minutes));
        return;
      }
      if (action === "notif") {
        const level = (btn.dataset.level ?? "") as NotifLevel | "";
        render();
        void setChannelNotifLevel(id, level);
        return;
      }
      if (action === "clone") {
        // Backend ещё не имеет /clone — постим обычный create с такими же
        // полями. kind клонируется, имя — "<имя>-копия" (если уже есть, бэк
        // вернёт 409 — мы покажем ошибку, юзер переименует).
        const baseName = ch.name.length > 56 ? ch.name.slice(0, 56) : ch.name;
        try {
          const created = await uiContext.httpClient.post<Channel>(
            `/api/v1/workspaces/${ch.workspaceId}/channels`,
            {
              kind: ch.kind,
              name: t("chat.ui.channelCopy", { name: baseName }),
              topic: ch.topic ?? "",
              isPrivate: ch.isPrivate,
            },
          );
          insertCreatedChannel(uiContext.state, created);
        } catch (err) {
          uiContext.state.status = describeError(err);
        }
        render();
        return;
      }
      if (action === "archive" || action === "unarchive") {
        // Wave 8: soft-archive через PATCH. realtime channel.updated догонит
        // остальных клиентов; локально апдейтим ответом сразу.
        try {
          const updated = await uiContext.httpClient.patch<Channel>(
            `/api/v1/channels/${id}`,
            {
              archived: action === "archive",
            },
          );
          uiContext.state.channels = uiContext.state.channels.map((c) =>
            c.id === id ? updated : c,
          );
        } catch (err) {
          uiContext.state.status = describeError(err);
        }
        render();
        return;
      }
      if (action === "rename") {
        const nextRaw = await promptDialog({
          title: t("chat.ui.renameChannel"),
          label: t("chat.ui.newName"),
          initial: ch.name,
          placeholder: t("chat.ui.channelExample"),
        });
        const next = nextRaw?.trim();
        if (!next || next === ch.name) {
          render();
          return;
        }
        try {
          await uiContext.httpClient.patch<Channel>(`/api/v1/channels/${id}`, {
            name: next,
          });
          // realtime channel.updated догонит локальный state, но если
          // публикация не сработает (нет realtimebus в этой инстанции) —
          // апдейтим оптимистично.
          uiContext.state.channels = uiContext.state.channels.map((c) =>
            c.id === id ? { ...c, name: next } : c,
          );
        } catch (err) {
          uiContext.state.status = describeError(err);
        }
        render();
        return;
      }
      if (action === "delete") openChannelSettings(ch, "delete");
    },
    "delegate-469863",
  );

  uiContext.rootEl.querySelector<HTMLButtonElement>("#update-install")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#update-install"),
        "click",
        () => {
          void startUpdateInstall();
        },
        "bind-473948",
      )
    : undefined;
}
