import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { ProfileFieldOpts } from "../types";
import { escapeHtml } from "../util/html";

export function renderSettingsAccountTab(): string {
  const me = uiContext.state.me;
  if (!me) return "";
  return `
    <section class="settings-section account-identity">
      <h3>${t("pf.section.account")}</h3>
      <div class="account-fields">
      ${renderProfileField({
        label: t("pf.username"),
        value: "@" + me.username,
        field: "username",
        editing: false,
        disabled: true,
        disabledHint: t("pf.username.hint"),
        body: "",
      })}
      ${renderProfileField({
        label: t("pf.email"),
        value: me.email,
        field: "email",
        editing: false,
        disabled: true,
        disabledHint: t("pf.email.hint"),
        body: "",
      })}
      ${renderProfileField({
        label: t("pf.password"),
        value: "••••••••",
        field: "password",
        editing: uiContext.state.profileEdit.field === "password",
        body: renderProfileEditPassword(),
      })}
      </div>
    </section>
  `;
}

export function resetPasswordEditor(): void {
  uiContext.state.profileEdit = {
    field: null, currentPassword: "", newPassword: "", confirmPassword: "",
    saving: false, error: null, okMessage: null,
  };
}

export function attachSettingsAccountHandlers(): void {
  const root = uiContext.rootEl;
  bindEvent(root.querySelector("[data-profile-edit=password]"), "click", () => {
    resetPasswordEditor();
    uiContext.state.profileEdit.field = "password";
    render();
    root.querySelector<HTMLInputElement>("#profile-pw-current")?.focus();
  }, "password-edit");
  bindEvent(root.querySelector("[data-password-cancel]"), "click", () => {
    resetPasswordEditor();
    render();
    root.querySelector<HTMLButtonElement>("[data-profile-edit=password]")?.focus();
  }, "password-cancel");
  const fields = {
    "#profile-pw-current": "currentPassword",
    "#profile-pw-new": "newPassword",
    "#profile-pw-confirm": "confirmPassword",
  } as const;
  for (const [selector, field] of Object.entries(fields)) {
    const input = root.querySelector<HTMLInputElement>(selector);
    if (!input) continue;
    bindEvent(input, "input", () => { uiContext.state.profileEdit[field] = input.value; }, selector);
  }
  bindEvent(root.querySelector("#profile-pw-save"), "click", savePassword, "password-save");
}

function renderProfileField(opts: ProfileFieldOpts): string {
  if (opts.editing) {
    return `
      <div class="profile-field profile-field-editing" data-profile-field="${opts.field}">
        <div class="profile-field-label">${escapeHtml(opts.label)}</div>
        ${opts.body}
      </div>
    `;
  }
  const action = opts.disabled
    ? ""
    : `<button class="ghost profile-field-edit" data-profile-edit="${opts.field}">${t("pf.edit")}</button>`;
  return `
    <div class="profile-field" data-profile-field="${opts.field}">
      <span class="account-symbol">${icon(opts.field === "username" ? "person" : opts.field === "email" ? "mail" : "lock", {size:19})}</span>
      <div class="profile-field-info">
        <div class="profile-field-label">${escapeHtml(opts.label)}</div>
        <div class="profile-field-value" dir="auto">${escapeHtml(opts.value)}</div>
        ${opts.disabled && opts.disabledHint ? `<div class="profile-field-hint">${escapeHtml(opts.disabledHint)}</div>` : ""}
      </div>
      ${action}
    </div>
  `;
}

function renderProfileEditPassword(): string {
  const pe = uiContext.state.profileEdit;
  const errBlock = pe.error
    ? `<div class="modal-error">${escapeHtml(pe.error)}</div>`
    : "";
  const okBlock = pe.okMessage
    ? `<div class="profile-field-ok">${escapeHtml(pe.okMessage)}</div>`
    : "";
  return `
    <div class="profile-pw-grid">
      <label>
        <span class="profile-pw-label">${t("pf.pw.current")}</span>
        <input id="profile-pw-current" type="password" autocomplete="current-password" value="${escapeHtml(pe.currentPassword)}" />
      </label>
      <label>
        <span class="profile-pw-label">${t("pf.pw.new")}</span>
        <input id="profile-pw-new" type="password" autocomplete="new-password" minlength="8" value="${escapeHtml(pe.newPassword)}" />
      </label>
      <label>
        <span class="profile-pw-label">${t("pf.pw.confirm")}</span>
        <input id="profile-pw-confirm" type="password" autocomplete="new-password" minlength="8" value="${escapeHtml(pe.confirmPassword)}" />
      </label>
    </div>
    ${errBlock}
    ${okBlock}
    <div class="profile-field-actions">
      <button class="ghost" data-password-cancel>${t("common.cancel")}</button>
      <button id="profile-pw-save" class="primary" ${pe.saving ? "disabled" : ""}>
        ${pe.saving ? t("common.saving") : t("pf.pw.save")}
      </button>
    </div>
  `;
}

async function savePassword(): Promise<void> {
  const pe = uiContext.state.profileEdit;
  if (pe.saving) return;
  if (pe.currentPassword === "") {
    pe.error = t("workspace.enterYourCurrentPassword");
    render();
    return;
  }
  if (pe.newPassword.length < 8) {
    pe.error = t("workspace.passwordMinLength");
    render();
    return;
  }
  if (pe.newPassword !== pe.confirmPassword) {
    pe.error = t("workspace.passwordMismatch");
    render();
    return;
  }
  pe.saving = true;
  pe.error = null;
  pe.okMessage = null;
  render();
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const current = () => uiContext.httpClient === client && client.getTokens()?.sessionId === sessionId && uiContext.state.profileEdit === pe;
  try {
    await client.post("/api/v1/users/me/password", {
      currentPassword: pe.currentPassword,
      newPassword: pe.newPassword,
    });
    if (!current()) return;
    pe.field = null;
    pe.saving = false;
    pe.currentPassword = "";
    pe.newPassword = "";
    pe.confirmPassword = "";
    uiContext.state.status = t("workspace.passwordUpdated");
    render();
  } catch (err) {
    if (!current()) return;
    pe.saving = false;
    pe.error = describeError(err);
    render();
  }
}
