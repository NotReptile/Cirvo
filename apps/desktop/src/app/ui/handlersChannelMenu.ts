import { t } from "../i18n";
import { promptDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { announceAction } from "./helpers";
import type { Channel, NotifLevel } from "../types";
import { openChannelSettings } from "./channelSettings";
import { insertCreatedChannel } from "./channelCollection";
import { acknowledgeRead, readRevision } from "./conversationRead";
import { setChannelNotifLevel, startUpdateInstall } from "./loaders";

export function attachChannelMenuRegion(): void {
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-channel-action]",
    "click",
    async (_event, btn) => {
      const action = btn.dataset.channelAction;
      const id = btn.dataset.id;
      if (!id || !action) return;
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
      if (action === "notif") {
        const level = (btn.dataset.level ?? "") as NotifLevel | "";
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
