import { getLocale, t } from "../i18n";
import { escapeHtml } from "../util/html";

const labels = {
  ru: {
    unsaved: "Есть несохранённые изменения",
    stay: "Остаться",
    discard: "Не сохранять",
    reset: "Отменить",
    confirm: "Сохранить изменения?",
    savedParts: "Уже сохранено",
    failed: "Не удалось сохранить",
    retry: "Проверьте соединение и повторите попытку.",
    createChannel: "Создать этот канал?",
    overview: "Основное",
    style: "Оформление",
    title: "Название",
    visibility: "Доступ",
    search: "Найти участника",
    immediate: "Назначение роли применяется сразу",
    revoke: "Отозвать приглашение?",
    revokeBody: "По этому коду больше нельзя будет войти на сервер.",
    validity: "Срок действия",
    uses: "Число использований",
    unlimited: "Без ограничений",
    empty: "Никого не нашли",
    automatic: "Авто",
    selectedRole: "Роль",
  },
  en: {
    unsaved: "You have unsaved changes",
    stay: "Stay",
    discard: "Discard",
    reset: "Reset",
    confirm: "Save changes?",
    savedParts: "Saved",
    failed: "Could not save",
    retry: "Check your connection and try again.",
    createChannel: "Create this channel?",
    overview: "General",
    style: "Appearance",
    title: "Name",
    visibility: "Access",
    search: "Find a member",
    immediate: "Role assignments take effect immediately",
    revoke: "Revoke invite?",
    revokeBody: "This code will no longer let anyone join the server.",
    validity: "Expires",
    uses: "Number of uses",
    unlimited: "Unlimited",
    empty: "No matches",
    automatic: "Auto",
    selectedRole: "Role",
  },
} as const;

export const changesCopy = () => labels[getLocale()];

// Morphdom preserves a user's live input when attributes are identical.
// On an explicit reset drop these local edits before rendering the new draft.
export function resetEditedControls(scope: Element | null): void {
  if (!scope) return;
  for (const input of scope.querySelectorAll("input")) {
    if (input.type === "checkbox" || input.type === "radio") input.checked = input.defaultChecked;
    else if (input.type !== "file" && input.type !== "search") input.value = input.defaultValue;
  }
  for (const area of scope.querySelectorAll("textarea")) area.value = area.defaultValue;
  for (const select of scope.querySelectorAll("select")) {
    const index = Array.from(select.options).findIndex(o => o.defaultSelected);
    select.selectedIndex = Math.max(index, 0);
  }
}

type Decision = {
  title?: string;
  submitLabel?: string;
  current: () => boolean;
  save: () => Promise<boolean>;
  discard: () => void;
  next: () => void;
};

export function confirmChanges(decision: Decision): HTMLDialogElement {
  const copy = changesCopy();
  const dialog = document.createElement("dialog");
  dialog.className = "settings-exit-dialog";
  dialog.setAttribute("aria-labelledby", "settings-exit-heading");
  dialog.innerHTML = `<form method="dialog">
    <h3 id="settings-exit-heading">${escapeHtml(decision.title ?? copy.confirm)}</h3>
    <div>
      <button value="stay" class="ghost" autofocus>${copy.stay}</button>
      <button value="discard" class="ghost">${copy.discard}</button>
      <button value="save" class="primary">${escapeHtml(decision.submitLabel ?? t("common.save"))}</button>
    </div>
  </form>`;
  document.body.append(dialog);
  dialog.addEventListener("keydown", event => event.stopPropagation());
  dialog.addEventListener("close", async () => {
    dialog.remove();
    if (!decision.current()) return;
    if (dialog.returnValue === "discard") {
      decision.discard();
      decision.next();
    } else if (dialog.returnValue === "save" && await decision.save() && decision.current()) decision.next();
  }, { once: true });
  dialog.showModal();
  return dialog;
}

export function changeBar(id: string, dirty: boolean, busy: boolean, submit = false): string {
  const copy = changesCopy();
  return `<div class="settings-change-bar" data-change-bar="${id}" ${dirty ? "" : "hidden"}>
    <span role="status">${busy ? t("common.saving") : copy.unsaved}</span>
    <div>
      <button type="button" class="ghost" data-reset-changes="${id}" ${busy ? "disabled" : ""}>${copy.reset}</button>
      <button type="${submit ? "submit" : "button"}" class="primary" id="${id}" ${busy || !dirty ? "disabled" : ""}>${busy ? t("common.saving") : t("common.save")}</button>
    </div>
  </div>`;
}

export function updateChangeBar(id: string, dirty: boolean, busy: boolean): void {
  const button = document.getElementById(id) as HTMLButtonElement | null;
  const bar = button?.closest<HTMLElement>("[data-change-bar]");
  if (!button || !bar) return;
  bar.hidden = !dirty;
  button.disabled = !dirty || busy;
}

export function failedChanges(completed: string[], pending: string[], message: string): string {
  const copy = changesCopy();
  const saved = completed.length ? `${copy.savedParts} — ${completed.join(", ")}. ` : "";
  return `${saved}${copy.failed} — ${pending.join(", ")}. ${message || copy.retry}`;
}
