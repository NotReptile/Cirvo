import { getLocale, setLocale, t } from "./i18n";

export function setupLanguagePicker(): string {
  return `<div class="setup-language" role="group" aria-label="Язык / Language">
    ${(["ru", "en"] as const).map(locale => `<button type="button" lang="${locale}" data-setup-lang="${locale}" aria-pressed="${getLocale() === locale}">${locale === "ru" ? "Русский" : "English"}</button>`).join("")}
  </div>`;
}

// Keep the form and its input values in place when switching languages.
export function setupText(key: string): string {
  return `<span data-setup-text="${key}">${t("setup." + key)}</span>`;
}

export function bindSetupLanguage(root: HTMLElement, onChange: () => void): void {
  const buttons = root.querySelectorAll<HTMLButtonElement>("[data-setup-lang]");
  for (const button of buttons) {
    button.onclick = () => {
      setLocale(button.dataset.setupLang === "en" ? "en" : "ru");
      for (const item of buttons) item.setAttribute("aria-pressed", String(item === button));
      for (const span of root.querySelectorAll<HTMLElement>("[data-setup-text]")) {
        span.textContent = t("setup." + span.dataset.setupText);
      }
      onChange();
    };
  }
}
