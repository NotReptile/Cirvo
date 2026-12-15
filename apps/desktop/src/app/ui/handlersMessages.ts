import { confirmDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { channelEmojiLibrary } from "./channelEmojis";
import { openEmojiPicker } from "../emojiPicker";
import { describeError } from "../errors";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { toggleReaction } from "./events";
import { announceAction, setTransientStatus } from "./helpers";
import { removeHistoryMessage } from "./history";
import { attachDropZoneHandlers, uploadFiles } from "./voiceView";

export function attachMessagesRegion(): void {
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".md-code-action[data-code-action]",
    "click",
    async (event, button) => {
      event.stopPropagation();
      const encoded = button.closest<HTMLElement>(".md-code-panel")?.dataset.codeSource;
      if (encoded === undefined) return;
      const source = JSON.parse(encoded) as string;
      if (button.dataset.codeAction === "copy") {
        try {
          await navigator.clipboard.writeText(source);
          announceAction(t("msg.code.copied"));
        } catch {
          setTransientStatus(t("msg.code.copy_failed"));
        }
      } else if (button.dataset.codeAction === "download") {
        const url = URL.createObjectURL(new Blob([source], { type: "text/plain;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "code.txt";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    },
    "message-code-action",
  );

  delegate<HTMLTextAreaElement, "keydown">(
    uiContext.rootEl,
    '.edit-form textarea[name="body"]',
    "keydown",
    (event, textarea) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      textarea.form?.requestSubmit();
    },
    "message-edit-enter",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".action-edit",
    "click",
    (_event, btn) => {
      uiContext.state.editingMessageId = btn.dataset.id ?? null;
      render();
    },
    "delegate-484353",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".action-delete",
    "click",
    async (_event, btn) => {
      const id = btn.dataset.id;
      if (!id) return;
      const ok = await confirmDialog({
        title: t("chat.ui.deleteMessage"),
        body: t("chat.ui.deleteMessageBody"),
        confirmLabel: t("common.delete"),
        danger: true,
      });
      if (!ok) return;
      const channel = uiContext.state.selectedChannelId;
      try {
        await uiContext.httpClient.del(`/api/v1/messages/${id}`);
        if (channel === uiContext.state.selectedChannelId) {
          const wasReplying = uiContext.state.replyingTo?.messageId === id;
          removeHistoryMessage(id);
          render(wasReplying ? undefined : new Set(["messages"]));
        }
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-484600",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".action-react",
    "click",
    (_event, btn) => {
      const messageId = btn.dataset.id;
      if (!messageId) return;
      // Один смайлик → полный пикер эмодзи (с полем «своя реакция»).
      openEmojiPicker({
        anchor: btn,
        allowCustom: true,
        library: channelEmojiLibrary(),
        onPick: (emoji) => {
          void toggleReaction(messageId, emoji);
        },
      });
    },
    "delegate-485193",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".action-pin",
    "click",
    async (_event, btn) => {
      const id = btn.dataset.id;
      if (!id) return;
      const wasPinned = btn.dataset.pinned === "1";
      try {
        if (wasPinned) {
          await uiContext.httpClient.del(`/api/v1/messages/${id}/pin`);
          announceAction(t("chat.ui.unpinned"));
        } else {
          await uiContext.httpClient.put(`/api/v1/messages/${id}/pin`);
          announceAction(t("chat.ui.pinned"));
        }
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-485466",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-react-toggle]",
    "click",
    (_event, btn) => {
      const messageId = btn.dataset.reactToggle;
      const emoji = btn.dataset.emoji;
      if (!messageId || !emoji) return;
      void toggleReaction(messageId, emoji);
    },
    "delegate-486083",
  );

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".cancel-edit",
    "click",
    (_event, btn) => {
      uiContext.state.editingMessageId = null;
      render();
    },
    "delegate-486904",
  );

  delegate<HTMLFormElement, "submit">(
    uiContext.rootEl,
    ".edit-form",
    "submit",
    async (e, form) => {
      e.preventDefault();
      const id = form.dataset.editId;
      if (!id) return;
      const input = form.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
      const body = input?.value.trim() ?? "";
      if (!body) return;
      try {
        await uiContext.httpClient.patch(`/api/v1/messages/${id}`, { body });
        uiContext.state.editingMessageId = null;
        render();
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-487094",
  );

  uiContext.rootEl.querySelector<HTMLInputElement>("#attach-input")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLInputElement>("#attach-input"),
        "change",
        async (e) => {
          const target = e.currentTarget as HTMLInputElement;
          const files = target.files ? Array.from(target.files) : [];
          target.value = "";
          if (files.length === 0) return;
          await uploadFiles(files);
        },
        "bind-486425",
      )
    : undefined;

  attachDropZoneHandlers();

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".pending-remove",
    "click",
    (_event, btn) => {
      const channelId = uiContext.state.selectedChannelId;
      const id = btn.dataset.id;
      const draft = channelId && uiContext.state.attachmentDrafts.get(channelId);
      if (!draft) return;
      draft.uploads = draft.uploads.filter((p) => p.id !== id);
      render();
    },
    "delegate-488049",
  );

  delegate<HTMLAnchorElement, "click">(
    uiContext.rootEl,
    ".attach-file",
    "click",
    async (e, link) => {
      e.preventDefault();
      const url = link.dataset.mediaUrl;
      const filename = link.dataset.filename || "file";
      if (!url) return;
      try {
        const blob = await uiContext.httpClient.getBlob(url);
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-488316",
  );
}
