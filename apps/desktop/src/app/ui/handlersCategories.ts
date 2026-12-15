import { t } from "../i18n";
import { confirmDialog, promptDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { announceAction } from "./helpers";
import type { ChannelCategory } from "../types";
import { categoryDirty, openCategoryPermissions, resetCategoryDraft, saveCategoryPermissions } from "./modals";
import { selectedPolicyRole } from "./channelSettings";
import { resetEditedControls, updateChangeBar } from "./settingsChanges";

function showCategoryMenu(categoryId: string, anchorX: number, anchorY: number): void {
  const x = Math.max(0, Math.min(anchorX, window.innerWidth - 220));
  const y = Math.max(0, Math.min(anchorY, window.innerHeight - 180));
  uiContext.state.categoryMenu = { categoryId, x, y };
  render();
}

async function renameCategory(category: ChannelCategory): Promise<void> {
  const raw = await promptDialog({
    title: t("chat.ui.renameCategory"),
    label: t("pw.name.ph"),
    initial: category.name,
  });
  const name = raw?.trim();
  if (!name || name === category.name) return;
  const updated = await uiContext.httpClient.patch<ChannelCategory>(
    `/api/v1/categories/${category.id}`,
    { name },
  );
  uiContext.state.categories = uiContext.state.categories.map((c) =>
    c.id === updated.id ? updated : c,
  );
}

async function deleteCategory(category: ChannelCategory): Promise<void> {
  const confirmed = await confirmDialog({
    title: t("menu.delete_category"),
    body: t("chat.ui.deleteCategoryBody", { name: category.name }),
    confirmText: category.name,
    confirmLabel: t("common.delete"),
    danger: true,
  });
  if (!confirmed) return;
  await uiContext.httpClient.del(`/api/v1/categories/${category.id}`);
  uiContext.state.categories = uiContext.state.categories.filter(
    (c) => c.id !== category.id,
  );
  uiContext.state.channels = uiContext.state.channels.map((channel) =>
    channel.categoryId === category.id ? { ...channel, categoryId: null } : channel,
  );
}

export function attachCategoriesRegion(): void {
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".ch-category-settings",
    "click",
    (_event, button) => {
      const id = button.dataset.categoryId;
      if (!id) return;
      const anchor = button.getBoundingClientRect();
      showCategoryMenu(id, anchor.left, anchor.bottom);
    },
    "delegate-479519",
  );
  // Wave 5 (J.5b): ПКМ по заголовку категории.
  delegate<HTMLElement, "contextmenu">(
    uiContext.rootEl,
    "[data-cat-drag]",
    "contextmenu",
    (ev, header) => {
      ev.preventDefault();
      const id = header.dataset.catDrag;
      if (!id) return;
      showCategoryMenu(id, ev.clientX, ev.clientY);
    },
    "delegate-445023",
  );
  uiContext.rootEl.querySelector<HTMLElement>("[data-category-menu-close]")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLElement>(
          "[data-category-menu-close]",
        ),
        "click",
        () => {
          uiContext.state.categoryMenu = null;
          render();
        },
        "bind-444884",
      )
    : undefined;
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-category-action]",
    "click",
    async (_event, btn) => {
      const action = btn.dataset.categoryAction;
      const id = btn.dataset.id;
      if (!action || !id) return;
      uiContext.state.categoryMenu = null;
      if (action === "permissions") {
        void openCategoryPermissions(id);
        return;
      }
      if (action === "rename" || action === "delete") {
        const category = uiContext.state.categories.find((c) => c.id === id);
        render();
        if (!category) return;
        try {
          if (action === "rename") await renameCategory(category);
          else await deleteCategory(category);
        } catch (err) {
          uiContext.state.status = describeError(err);
        }
        render();
        return;
      }
      if (action === "copy-id") {
        try {
          await navigator.clipboard.writeText(id);
          announceAction(t("chat.ui.categoryIdCopied"));
        } catch {
          uiContext.state.status = t("chat.ui.copyFailed");
        }
        render();
        return;
      }
    },
    "delegate-445609",
  );
  const cp = uiContext.state.categoryPerms;
  const select = uiContext.rootEl.querySelector<HTMLSelectElement>("#category-policy-role");
  if (select) bindEvent(select, "change", () => {
    selectedPolicyRole.set(cp, select.value);
    render();
  }, "category-role");
  bindEvent(uiContext.rootEl.querySelector('[data-reset-changes="cat-perm-save"]'), "click", () => {
    resetEditedControls(uiContext.rootEl.querySelector(".category-policy"));
    resetCategoryDraft();
    render();
  }, "category-reset");
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    ".cat-perm-select",
    "change",
    (_event, sel) => {
      const key = sel.dataset.key;
      const action = sel.dataset.action;
      if (!key || !action || !cp.draft[key] || cp.saving || !sel.checked) return;
      cp.draft[key][action] = sel.value as
        "inherit" | "grant" | "deny";
      updateChangeBar("cat-perm-save", categoryDirty(cp), cp.saving);
    },
    "delegate-446333",
  );
  uiContext.rootEl.querySelector<HTMLButtonElement>("#cat-perm-save")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#cat-perm-save"),
        "click",
        () => {
          void saveCategoryPermissions();
        },
        "bind-446147",
      )
    : undefined;
}
