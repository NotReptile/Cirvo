import { confirmDialog } from "../dialogs";
import { bindEvent, delegate } from "../dom";
import type { Locale, TimeFormat } from "../i18n";
import { setLocale, setTimeFormat, t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { SettingsTab } from "../types";
import { escapeHtml } from "../util/html";
import { findSettingsTab, settingsSearchIndex } from "./activity";
import { attachSettingsAccountHandlers, resetPasswordEditor } from "./profileSettingsAccount";
import { attachProfileEditor, guardProfileExit, leaveProfileCatalog } from "./profileSettingsEditor";
import { attachSettingsAppearanceHandlers } from "./settingsAppearance";
import { attachSettingsHotkeysHandlers } from "./settingsHotkeys";
import { syncLocaleClock } from "./settingsLanguage";
import { attachSettingsNotificationsHandlers } from "./settingsNotifications";
import { attachSettingsPrivacyHandlers } from "./settingsPrivacy";
import { attachSettingsServerHandlers } from "./settingsServer";
import { attachSettingsVoiceHandlers, stopVoiceTestsIfNotActive } from "./voiceSettings";

export { guardProfileExit, leaveProfileCatalog };
export { renderSettingsAccountTab } from "./profileSettingsAccount";
export { renderSettingsProfileTab } from "./profileSettingsEditor";

function selectTab(tab: SettingsTab, anchor?: string): void {
  const { state } = uiContext;
  const open = () => {
    if (state.profileEdit.field) resetPasswordEditor();
    state.settings.tab = tab;
    if (anchor !== undefined) {
      state.settings.search = "";
      uiContext._pendingSearchScroll = anchor;
    }
    uiContext.rootEl.querySelector(".settings-content-body")?.scrollTo({ top: 0, behavior: "instant" });
    render();
  };
  if (state.settings.tab === tab) {
    leaveProfileCatalog();
    open();
  } else guardProfileExit(open);
}

export function attachSettingsHandlers(): void {
  syncLocaleClock(uiContext.rootEl);
  stopVoiceTestsIfNotActive();
  attachProfileEditor();
  const { state, rootEl } = uiContext;
  if (state.profileEdit.field && (state.modal !== "settings" || state.settings.tab !== "account")) resetPasswordEditor();
  if (state.modal !== "settings") {
    uiContext._sessions = null;
    uiContext._sessionsError = null;
    return;
  }
  if (state.settings.tab === "account") attachSettingsAccountHandlers();
  delegate<HTMLButtonElement, "click">(rootEl, "[data-settings-tab]", "click", (_event, btn) => {
    const tab = btn.dataset.settingsTab as SettingsTab | undefined;
    if (tab) selectTab(tab);
  }, "delegate-408534");
  const logout = rootEl.querySelector<HTMLButtonElement>("#settings-logout-btn");
  bindEvent(logout, "click", async () => {
    const account = uiContext.state.me;
    const client = uiContext.httpClient;
    const ok = await confirmDialog({
      title: t("privacy.logOutConfirm"),
      body: account?.username ? `@${account.username}` : undefined,
      icon: "log-out",
      focusCancel: true,
      confirmLabel: t("privacy.logOut"),
      danger: true,
    });
    if (!ok) {
      logout?.focus({ preventScroll: true });
      return;
    }
    guardProfileExit(() => {
      if (uiContext.state.me?.id === account?.id && uiContext.httpClient === client) void client.logout();
    });
  }, "bind-408563");
  attachSettingsVoiceHandlers();
  attachSettingsHotkeysHandlers();
  attachSettingsAppearanceHandlers();
  attachSettingsNotificationsHandlers();
  attachSettingsPrivacyHandlers();
  attachSettingsServerHandlers();
  attachSettingsLanguageHandlers();
  attachSettingsSearchHandler();
}

export function attachSettingsLanguageHandlers(): void {
  uiContext.rootEl.querySelector<HTMLSelectElement>("#settings-locale")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLSelectElement>("#settings-locale"),
        "change",
        (e) => {
          const v = (e.currentTarget as HTMLSelectElement).value as Locale;
          setLocale(v);
          render();
        },
        "bind-409193",
      )
    : undefined;
  delegate<HTMLSelectElement, "change">(
    uiContext.rootEl,
    'select[name="settings-time-format"]',
    "change",
    (_event, r) => {
      setTimeFormat(r.value as TimeFormat);
      render();
    },
    "delegate-409774",
  );
}

export function attachSettingsSearchHandler(): void {
  const input =
    uiContext.rootEl.querySelector<HTMLInputElement>("#settings-search");
  const results = uiContext.rootEl.querySelector<HTMLDivElement>(
    "#settings-search-results",
  );
  if (!input || !results) return;

  // I.11(a): подсвечивает первое вхождение query в label через <mark>.
  // Регистрация query одинаковая для матчинга и highlight — обе lowercased,
  // но индекс восстанавливаем по оригинальному label, чтобы не порушить cyrillic.
  const highlightLabel = (label: string, q: string): string => {
    const idx = label.toLowerCase().indexOf(q);
    if (idx < 0) return escapeHtml(label);
    return (
      escapeHtml(label.slice(0, idx)) +
      `<mark>${escapeHtml(label.slice(idx, idx + q.length))}</mark>` +
      escapeHtml(label.slice(idx + q.length))
    );
  };

  // I.11(b): индекс выделенной строки в dropdown'е. -1 = ничего не выделено.
  let activeIdx = -1;

  const updateActive = (): void => {
    const items = results.querySelectorAll<HTMLButtonElement>(
      ".settings-search-item",
    );
    items.forEach((el, i) => el.classList.toggle("active", i === activeIdx));
    if (activeIdx >= 0 && items[activeIdx]) {
      items[activeIdx].scrollIntoView({ block: "nearest" });
    }
  };

  const renderResults = (): void => {
    const q = input.value.trim().toLowerCase();
    uiContext.state.settings.search = input.value;
    activeIdx = -1;
    if (q.length < 2) {
      results.hidden = true;
      results.innerHTML = "";
      return;
    }
    const matches = settingsSearchIndex().filter((e) => {
      const hay = (e.label + " " + (e.keywords ?? []).join(" ")).toLowerCase();
      return hay.includes(q);
    });
    if (matches.length === 0) {
      results.hidden = false;
      results.innerHTML = `<div class="settings-search-empty">${t("search.none")}</div>`;
      return;
    }
    results.hidden = false;
    results.innerHTML = matches
      .map((m) => {
        const tabLabel = findSettingsTab(m.tab).label;
        return `
          <button class="settings-search-item"
                  data-search-tab="${m.tab}"
                  data-search-anchor="${escapeHtml(m.label)}">
            <span class="settings-search-item-label">${highlightLabel(m.label, q)}</span>
            <span class="settings-search-item-tab">${escapeHtml(tabLabel)}</span>
          </button>
        `;
      })
      .join("");
    // Первая строка выделена по умолчанию — Enter сразу её выберет.
    activeIdx = 0;
    updateActive();
  };

  const selectActive = (): void => {
    const items = results.querySelectorAll<HTMLButtonElement>(
      ".settings-search-item",
    );
    const btn = activeIdx >= 0 ? items[activeIdx] : items[0];
    btn?.click();
  };

  bindEvent(input, "input", renderResults, "bind-412574");
  bindEvent(input, "focus", renderResults, "bind-412624");
  // setTimeout — даём click по результату сработать до того как dropdown скроется.
  bindEvent(
    input,
    "blur",
    () => {
      setTimeout(() => {
        results.hidden = true;
      }, 150);
    },
    "bind-412758",
  );
  bindEvent(
    input,
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        input.value = "";
        uiContext.state.settings.search = "";
        results.hidden = true;
        results.innerHTML = "";
        input.blur();
        return;
      }
      const items = results.querySelectorAll<HTMLButtonElement>(
        ".settings-search-item",
      );
      if (items.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % items.length;
        updateActive();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIdx = (activeIdx - 1 + items.length) % items.length;
        updateActive();
      } else if (e.key === "Enter") {
        e.preventDefault();
        selectActive();
      }
    },
    "bind-412870",
  );

  bindEvent(
    results,
    "click",
    (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "[data-search-tab]",
      );
      if (!btn) return;
      const tab = btn.dataset.searchTab as SettingsTab | undefined;
      const anchor = btn.dataset.searchAnchor ?? "";
      if (!tab) return;
      selectTab(tab, anchor);
    },
    "bind-413605",
  );

  if (uiContext._pendingSearchScroll) {
    const anchor = uiContext._pendingSearchScroll;
    uiContext._pendingSearchScroll = null;
    requestAnimationFrame(() => {
      const body = uiContext.rootEl.querySelector<HTMLDivElement>(
        ".settings-content-body",
      );
      if (!body) return;
      const target = Array.from(body.querySelectorAll("h3")).find(
        (h) => h.textContent?.trim() === anchor,
      );
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      target.classList.add("settings-anchor-flash");
      setTimeout(() => target.classList.remove("settings-anchor-flash"), 1500);
    });
  }
}
