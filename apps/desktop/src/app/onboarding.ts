import {
  ServerCheckError,
  checkServerReachable,
  isInsecureServerUrl,
  normalizeServerUrl,
  setStoredServerUrl
} from "./serverConfig";
import { CIRVO_MARK, CIRVO_TAGLINE } from "./brand";
import { bindSetupLanguage, setupLanguagePicker, setupText } from "./setupLanguage";
import { t } from "./i18n";

export function renderOnboarding(container: HTMLElement, onDone: (url: string) => void): void {
  container.innerHTML = `
    <div class="onboarding-screen">
      <div class="onboarding-card">
        ${setupLanguagePicker()}
        <div class="brand-lockup">
          ${CIRVO_MARK}
          <div class="brand-text">
            <div class="brand-name">Cirvo</div>
            <div class="brand-tagline">${CIRVO_TAGLINE}</div>
          </div>
        </div>
        <h1>${setupText("title")}</h1>
        <p class="onboarding-hint">
          ${setupText("hint")}
        </p>
        <form id="onboarding-form" class="onboarding-form" autocomplete="off">
          <label for="onboarding-url">${setupText("address")}</label>
          <input id="onboarding-url" name="url" placeholder="chat.example.com" spellcheck="false" required />
          <div class="onboarding-warning" id="onboarding-warning" role="status" hidden></div>
          <div class="onboarding-error" id="onboarding-error" role="alert" aria-live="polite" hidden></div>
          <button type="submit" class="primary" id="onboarding-submit">${t("setup.connect")}</button>
        </form>
        <div class="onboarding-footer">
          ${setupText("footer")}
        </div>
      </div>
    </div>
  `;

  const form = container.querySelector<HTMLFormElement>("#onboarding-form")!;
  const input = container.querySelector<HTMLInputElement>("#onboarding-url")!;
  const errorEl = container.querySelector<HTMLDivElement>("#onboarding-error")!;
  const warningEl = container.querySelector<HTMLDivElement>("#onboarding-warning")!;
  const submit = container.querySelector<HTMLButtonElement>("#onboarding-submit")!;

  input.focus();

  // Предупреждение о http показывается сразу, пока адрес набирается.
  const updateWarning = () => {
    const raw = input.value.trim();
    const insecure = raw !== "" && isInsecureServerUrl(raw);
    warningEl.textContent = insecure ? t("setup.insecure") : "";
    warningEl.hidden = !insecure;
  };
  input.addEventListener("input", updateWarning);
  bindSetupLanguage(container, () => {
    updateWarning();
    errorEl.hidden = true;
    submit.textContent = t(submit.disabled ? "setup.checking" : "setup.connect");
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const raw = input.value.trim();
    if (!raw) return;
    const url = normalizeServerUrl(raw);
    errorEl.hidden = true;
    submit.disabled = true;
    submit.textContent = t("setup.checking");
    try {
      await checkServerReachable(url);
      setStoredServerUrl(url);
      onDone(url);
    } catch (err) {
      errorEl.textContent = err instanceof ServerCheckError
        ? err.message
        : t("setup.error");
      errorEl.hidden = false;
      submit.disabled = false;
      submit.textContent = t("setup.connect");
    }
  });
}
