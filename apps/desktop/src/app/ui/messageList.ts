import { getAppearance } from "../appearance";
import { patchElement } from "../dom";
import { describeError } from "../errors";
import { getLocale, getTimeFormat, t } from "../i18n";
import type { ApiError } from "../../network/httpClient";
import { layoutMessages } from "../layoutMessages";
import { syntaxReady } from "../messageBody";
import { uiContext } from "../state";
import type { Message } from "../types";
import { dayLabel } from "../util/dates";
import { escapeHtml } from "../util/html";
import { setTransientStatus } from "./helpers";
import { focusHistory, loadingHistory, markMissingOriginal, mergeHistory, visibleRange } from "./history";
import { loadingRows } from "./workspaceNavigation";
import { updateTypingLine } from "./loaders";
import { hydrateMedia } from "./media";
import { messageListState } from "./messageListState";
import { renderMessage } from "./messageView";
import { workspaceCapabilities, channelCapabilities } from "./capabilities";

export function messageRowHtml(
  message: Message,
  row: ReturnType<typeof layoutMessages>[number],
): string {
  const current = [
    uiContext.state.members,
    uiContext.state.dms,
    uiContext.state.wsRoles,
    uiContext.state.channels,
    uiContext.state.me,
    uiContext.state.workspaces,
    workspaceCapabilities.get(uiContext.state.selectedWorkspaceId ?? ""),
    channelCapabilities.get(uiContext.state.selectedChannelId ?? ""),
    getAppearance(),
    getLocale(),
    getTimeFormat(),
    syntaxReady(),
  ];
  if (
    current.some((value, i) => value !== messageListState.lastMessageContext[i])
  ) {
    messageListState.messageContextVersion++;
    messageListState.lastMessageContext = current;
  }
  const context = [
    messageListState.messageContextVersion,
    row.day,
    row.unread,
    row.grouped,
    uiContext.state.editingMessageId === message.id,
    uiContext.state.dmMode,
    uiContext.state.blockedIds.has(message.authorId),
    uiContext.state.revealedBlocked.has(message.id),
  ].join(":");
  const cached = messageListState.messageHtmlCache.get(message);
  if (cached?.context === context) return cached.html;
  const html =
    '<div class="message-row" data-row-id="' +
    escapeHtml(message.id) +
    '">' +
    (row.day
      ? '<div class="day-divider"><span>' +
        escapeHtml(dayLabel(message.createdAt)) +
        "</span></div>"
      : "") +
    (row.unread
      ? `<div class="new-messages-divider"><span>${t("chat.ui.newMessages")}</span></div>`
      : "") +
    renderMessage(message, row.grouped) +
    "</div>";
  messageListState.messageHtmlCache.set(message, { context, html });
  return html;
}

export function updateMessageList(): void {
  const list = uiContext.rootEl.querySelector<HTMLDivElement>("#message-list");
  if (!list) return;
  const anchor = uiContext.state.stickToBottom ? undefined : [...list.querySelectorAll<HTMLElement>(".message-row")].find(
    (row) => row.offsetTop >= list.scrollTop,
  );
  const anchorId = anchor?.dataset.rowId,
    offset = anchor ? anchor.offsetTop - list.scrollTop : 0;
  syncMessageRows(list, true);
  if (uiContext.state.stickToBottom) list.scrollTop = list.scrollHeight;
  else if (anchorId) {
    const kept = list.querySelector<HTMLElement>(
      '[data-row-id="' + CSS.escape(anchorId) + '"]',
    );
    if (kept) list.scrollTop = kept.offsetTop - offset;
  }
  updateTypingLine();
}

// A full render hydrates the whole shell once and restores scroll separately.
// Incremental updates only hydrate changed rows and keep the current anchor.
export function syncMessageRows(
  list = uiContext.rootEl.querySelector<HTMLElement>("#message-list"),
  hydrate = false,
): void {
  if (!list) return;
  if (!uiContext.state.messages.length && loadingHistory()) {
    if (!list.hasAttribute("aria-busy")) {
      list.setAttribute("aria-busy","true");
      list.innerHTML = loadingRows();
    }
    return;
  }
  if (list.hasAttribute("aria-busy")) {
    list.removeAttribute("aria-busy");
    list.replaceChildren();
  }
  const range = visibleRange();
  const rows = layoutMessages(uiContext.state.messages, {
    ...range,
    firstUnreadId: uiContext.state.firstUnreadId,
    editingId: uiContext.state.editingMessageId,
    groupMessages: getAppearance().groupMessages,
  });
  // Don't rebuild markup or touch media for unchanged rows. This also keeps
  // collapsed code, open spoilers and text selection intact when a menu opens.
  if (!list.childElementCount) {
    if (!rows.length) return;
    const markup = rows.map(row => messageRowHtml(uiContext.state.messages[row.index], row));
    list.innerHTML = markup.join("");
    Array.from(list.children).forEach((el, i) => messageListState.renderedRows.set(el as HTMLElement, markup[i]));
    if (hydrate) hydrateMedia(list);
    return;
  }
  const existing = new Map(
    [...list.children].map((el) => [
      (el as HTMLElement).dataset.rowId,
      el as HTMLElement,
    ]),
  );
  const wanted = new Set(rows.map((row) => row.id));
  for (const [id, el] of existing) if (!id || !wanted.has(id)) el.remove();
  let previous: HTMLElement | null = null;
  for (const row of rows) {
    const html = messageRowHtml(uiContext.state.messages[row.index], row);
    let element = existing.get(row.id);
    if (!element) {
      const template = document.createElement("template");
      template.innerHTML = html;
      element = template.content.firstElementChild as HTMLElement;
      list.insertBefore(
        element,
        previous ? previous.nextSibling : list.firstChild,
      );
      messageListState.renderedRows.set(element, html);
      if (hydrate) hydrateMedia(element);
    } else {
      if (messageListState.renderedRows.get(element) !== html) {
        patchElement(element, html);
        messageListState.renderedRows.set(element, html);
        if (hydrate) hydrateMedia(element);
      }
      const expected: ChildNode | null = previous
        ? previous.nextSibling
        : list.firstChild;
      if (expected !== element) list.insertBefore(element, expected);
    }
    previous = element;
  }
}

export async function jumpToMessage(id: string, fromReply = false): Promise<void> {
  const channelId = uiContext.state.selectedChannelId;
  if (!channelId) return;
  let index = uiContext.state.messages.findIndex(
    (message) => message.id === id,
  );
  if (index < 0) {
    try {
      const data = await uiContext.httpClient.get<{ items: Message[] }>(
        `/api/v1/channels/${channelId}/messages?limit=100&around=${encodeURIComponent(id)}`,
      );
      if (uiContext.state.selectedChannelId !== channelId) return;
      mergeHistory(data.items ?? []);
      const first = uiContext.state.messages[0];
      if (first) {
        uiContext.state.messagesCursor = `${first.createdAt}|${first.id}`;
        uiContext.state.messagesHasMore = true;
      }
      index = uiContext.state.messages.findIndex(
        (message) => message.id === id,
      );
      if (index < 0) {
        if (fromReply) { markMissingOriginal(id, "unavailable"); updateMessageList(); }
        else setTransientStatus(t("msg.unavailable"));
        return;
      }
    } catch (error) {
      if (uiContext.state.selectedChannelId !== channelId) return;
      if ((error as ApiError | null)?.status === 404) {
        if (fromReply) { markMissingOriginal(id, "unavailable"); updateMessageList(); }
        else setTransientStatus(t("msg.unavailable"));
      } else setTransientStatus(describeError(error));
      return;
    }
  }
  uiContext.state.stickToBottom = false;
  focusHistory(index);
  updateMessageList();
  const target = uiContext.rootEl.querySelector<HTMLElement>(
    '.message[data-id="' + CSS.escape(id) + '"]',
  );
  if (target) {
    target.scrollIntoView({ block: "center" });
    target.classList.add("highlight");
    setTimeout(() => target.classList.remove("highlight"), 1500);
  }
}
