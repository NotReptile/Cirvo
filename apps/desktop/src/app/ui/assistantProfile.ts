import { delegate } from "../dom";
import { icon } from "../icons";
import { t } from "../i18n";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { resetAssistantActivity } from "./assistantActivity";
import { loadMembers } from "./loadMembers";

export interface AssistantStatus {
  enabled: boolean;
  state: "online" | "ready" | "idle" | "loading" | "unloading" | "unavailable" | "available";
  activeModel?: string;
}

export const assistantName = "Ассистент Cirvo";
export const assistantId = "assistant";
const states = {
  online: "chat.assistant.online", ready: "chat.assistant.ready", idle: "chat.assistant.ready",
  loading: "chat.assistant.loading_model", unloading: "chat.assistant.unloading_model",
  unavailable: "chat.assistant.unavailable", available: "chat.assistant.available",
} as const satisfies Record<AssistantStatus["state"], string>;
const disabled: AssistantStatus = { enabled: false, state: "idle" };
let current = disabled;
let identity = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;

export function assistantProfileOpen(): boolean {
  return uiContext.state.modal === "userProfile" && uiContext.state.userProfileTarget === assistantId;
}

function scope(): string {
  const account = uiContext.state.me?.id;
  return account && uiContext.httpClient.getTokens() ? JSON.stringify([uiContext.httpClient.baseUrl, account]) : "";
}

export function assistantEnabled(): boolean {
  return current.enabled && !!identity && identity === scope();
}

export function assistantOnline(): boolean {
  return assistantEnabled() && current.state !== "unavailable";
}

function paint(): void {
  const enabled = assistantEnabled();
  const status = enabled ? current.state === "idle" ? "ready" : current.state : "offline";
  document.querySelectorAll<HTMLElement>("[data-assistant-visible]").forEach(el => { el.hidden = !enabled; });
  document.querySelectorAll<HTMLElement>("[data-assistant-state]").forEach(el => {
    const key = !enabled ? "chat.assistant.disabled"
      : status === "ready" && el.closest(".assistant-profile") ? "chat.assistant.ready_profile"
      : states[current.state];
    el.textContent = t(key);
  });
  document.querySelectorAll<HTMLElement>("[data-assistant-indicator]").forEach(el => { el.dataset.state = status; });
  document.querySelectorAll<HTMLElement>("[data-assistant-model-label]").forEach(el => {
    el.textContent = enabled ? current.activeModel || "" : "";
    el.hidden = !el.textContent;
  });
  document.querySelectorAll<HTMLElement>("[data-assistant-progress]").forEach(el => {
    el.hidden = !enabled || (status !== "unloading" && status !== "loading");
  });
  const controls = uiContext.rootEl.querySelector<HTMLElement>("#assistant-model-controls");
  if (controls) updateModelButtons(controls);
}

export function updateModelButtons(controls: HTMLElement): void {
  const busy = controls.dataset.sending === "true" || current.state === "loading" || current.state === "unloading";
  controls.querySelectorAll<HTMLButtonElement>("[data-model-action]").forEach(button => {
    button.disabled = controls.dataset.ready !== "true" || busy ||
      (button.dataset.modelAction === "load" ? controls.dataset.selected !== "true" : current.state === "idle" || current.state === "ready");
  });
}

export async function refreshAssistant(): Promise<void> {
  const account = identity;
  if (!account || account !== scope()) return;
  const request = ++sequence;
  clearTimeout(timer);
  const previous = current;
  const unavailable = (): AssistantStatus => previous.enabled || uiContext.state.members.some(member => member.bot === "assistant")
    ? { enabled: true, state: "unavailable" } : disabled;
  try {
    const value = await uiContext.httpClient.get<AssistantStatus>("/api/v1/server/assistant/status");
    if (request !== sequence || scope() !== account) return;
    if (value?.enabled === true) {
      current = Object.hasOwn(states, value.state) ? value : { enabled: true, state: "unavailable" };
    } else {
      current = value?.enabled === false ? disabled : unavailable();
    }
  } catch {
    if (request !== sequence || scope() !== account) return;
    current = unavailable();
  }
  if (previous.enabled && !current.enabled) {
    uiContext.state.members = uiContext.state.members.filter(member => !member.bot);
    resetAssistantActivity();
  }
  if (previous.enabled !== current.enabled || previous.state !== current.state) queueRender("members");
  if (current.enabled && !uiContext.state.membersLoading &&
      !uiContext.state.members.some(member => member.bot === "assistant") &&
      uiContext.state.wsRoles.some(role => role.bot === "assistant")) {
    void loadMembers();
  }
  paint();
  const watching = assistantProfileOpen() || !!uiContext.rootEl.querySelector("#assistant-model-controls");
  const busy = current.state === "loading" || current.state === "unloading";
  timer = setTimeout(() => {
    if (!document.hidden) void refreshAssistant();
  }, busy ? 1000 : watching ? 3500 : 15000);
}

function onVisibilityChange(): void {
  if (!document.hidden) void refreshAssistant();
}

function ask(): void {
  if (!assistantEnabled() || !uiContext.rootEl.querySelector("#composer-assistant")) return;
  const input = uiContext.rootEl.querySelector<HTMLTextAreaElement>("#send-form textarea[name=body]");
  if (!input || input.disabled) return;
  const text = input.value.trimStart();
  input.value = "@assistant: " + text.replace(/^@assistant(?:[:,]?\s+|[:,]?$)/, "");
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function renderAssistantProfile(): string {
  const role = uiContext.state.wsRoles.find(item => item.bot === "assistant");
  const roleColor = role?.color && /^#[\da-f]{6}$/i.test(role.color) ? ` style="--role-color:${role.color}"` : "";
  return `<header class="assistant-profile-header">
      <span class="assistant-avatar assistant-profile-avatar">${icon("assistant", { size: 30 })}<i data-assistant-indicator></i></span>
      <div class="assistant-profile-identity"><h3>${escapeHtml(assistantName)}</h3><span class="assistant-handle">@assistant</span></div>
      <button class="ghost" type="button" data-modal-close aria-label="${t("common.close")}">${icon("x")}</button>
    </header>
    <div class="assistant-profile-details">
      <div class="assistant-profile-status"><i data-assistant-indicator aria-hidden="true"></i><span data-assistant-state role="status"></span></div>
      <progress data-assistant-progress aria-label="Операция с моделью" hidden></progress>
      <p class="assistant-profile-model" data-assistant-model-label hidden></p>
      ${role ? `<div class="assistant-profile-roles"><span class="assistant-role" aria-label="Роль"${roleColor}>${escapeHtml(role.name)}</span></div>` : ""}
    </div>`;
}

export function syncAssistant(): void {
  const account = scope();
  if (account !== identity) {
    ++sequence;
    clearTimeout(timer);
    if (assistantProfileOpen()) {
      uiContext.state.modal = null;
      uiContext.state.userProfileTarget = null;
      queueRender("modal");
    }
    identity = account;
    current = disabled;
    resetAssistantActivity();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (account) document.addEventListener("visibilitychange", onVisibilityChange);
    if (account) void refreshAssistant();
  }
  if (!account) return;
  delegate(uiContext.rootEl, "#composer-assistant", "click", ask, "assistant-ask");
  paint();
}
