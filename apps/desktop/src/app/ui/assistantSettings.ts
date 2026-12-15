import { t } from "../i18n";
import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { polishListboxes } from "../listbox";
import { uiContext } from "../state";
import type { AdminBotDraft, AssistantModel } from "../types";
import { icon } from "../icons";
import { escapeHtml } from "../util/html";
import { refreshAssistant, updateModelButtons, type AssistantStatus } from "./assistantProfile";

function options(items: AssistantModel[], selected: string): string {
  const values = items.map(item => `<option value="${escapeHtml(item.id)}"${item.id === selected ? " selected" : ""}>${escapeHtml(item.label || item.id)}</option>`);
  if (!values.length) return `<option value="">${t("admin.models.noModelsAvailable")}</option>`;
  if (!items.some(item => item.id === selected)) values.unshift(`<option value="" selected>${t("admin.models.selectAModel")}</option>`);
  return values.join("");
}

export function renderModelControls(bots: AdminBotDraft, models: AssistantModel[]): string {
  const managed = bots.assistantProvider === "ollama";
  return `<div id="assistant-model-controls" class="assistant-controls admin-bot-fields">
    <label class="admin-field"><span class="admin-field-label">${t("admin.models.modelSource")}</span>
      <select name="assistantProvider" aria-label="${t("admin.models.modelSource")}">
        <option value="ollama"${managed ? " selected" : ""}>${t("admin.models.serverModelsOllama")}</option>
        <option value="chat_completions"${managed ? "" : " selected"}>${t("admin.models.compatibleApi")}</option>
      </select>
    </label>
    <label class="admin-field" data-managed-fields ${managed ? "" : "hidden"}>
      <span class="admin-field-label">${t("admin.models.ollamaModel")}</span>
      <select name="managedModel" aria-label="${t("admin.models.ollamaModel")}" aria-describedby="admin-catalog-status">${options(models, bots.managedModel)}</select>
    </label>
    <div data-generic-fields ${managed ? "hidden" : ""}>
      <label class="admin-field"><span class="admin-field-label">${t("admin.models.chatApiUrl")}</span>
        <input type="url" name="assistantEndpoint" maxlength="1024" placeholder="https://llm.example.com/v1/chat/completions" value="${escapeHtml(bots.assistantEndpoint)}" /></label>
      <label class="admin-field"><span class="admin-field-label">${t("admin.models.modelId")}</span>
        <input name="assistantModel" maxlength="160" value="${escapeHtml(bots.assistantModel)}" /></label>
    </div>
    <div class="admin-field admin-model-status">
      <span class="admin-field-label" id="admin-status-label">${t("admin.status")}</span>
      <div class="assistant-runtime" role="status" aria-labelledby="admin-status-label">
        <i data-assistant-indicator aria-hidden="true"></i><strong data-assistant-state></strong>
        <span data-assistant-model-label></span>
        <progress data-assistant-progress aria-label="${t("admin.models.modelOperation")}" hidden></progress>
      </div>
    </div>
    <div data-managed-fields class="admin-bot-options" ${managed ? "" : "hidden"}>
      <p class="admin-field-hint" id="admin-catalog-status" data-model-catalog-status role="status" hidden></p>
      <button type="button" class="ghost" data-model-catalog-retry hidden>${icon("retry",{size:15})}${t("admin.models.reloadModelList")}</button>
      <small data-model-choice role="status">${t("admin.models.loadModelHint")}</small>
      <div class="assistant-model-actions">
        <button type="button" class="ghost" data-model-action="load">${icon("download",{size:15})}${t("admin.models.loadSelectedModel")}</button>
        <button type="button" class="ghost" data-model-action="unload">${t("admin.models.unload")}</button>
      </div>
      <p class="admin-error" data-model-error role="alert" hidden></p>
    </div>
  </div>`;
}

export function attachModelControls(form: HTMLFormElement): void {
  const controls = form.querySelector<HTMLElement>("#assistant-model-controls");
  if (!controls || controls.dataset.attached === "true") return;
  controls.dataset.attached = "true";
  const provider = form.elements.namedItem("assistantProvider") as HTMLSelectElement;
  const admin = uiContext.state.admin;
  const server = uiContext.httpClient.baseUrl;
  const account = uiContext.state.me?.id;
  const model = form.elements.namedItem("managedModel") as HTMLSelectElement;
  const enabled = form.elements.namedItem("assistantEnabled") as HTMLInputElement;
  const genericFields = controls.querySelector<HTMLElement>("[data-generic-fields]")!;
  const catalogStatus = controls.querySelector<HTMLElement>("[data-model-catalog-status]")!;
  const retry = controls.querySelector<HTMLButtonElement>("[data-model-catalog-retry]")!;
  const choice = controls.querySelector<HTMLElement>("[data-model-choice]")!;
  const error = controls.querySelector<HTMLElement>("[data-model-error]")!;
  let catalogRequest = 0;
  let catalogPending = false;
  function showError(text: string): void { error.textContent = text; error.hidden = !text; }
  function showCatalogStatus(text: string): void { catalogStatus.textContent = text; catalogStatus.hidden = !text; }
  const update = (): void => {
    const managed = provider.value === "ollama";
    controls.querySelectorAll<HTMLElement>("[data-managed-fields]").forEach(el => { el.hidden = !managed; });
    genericFields.hidden = managed;
    genericFields.querySelectorAll<HTMLInputElement>("input").forEach(el => { el.disabled = managed; });
    model.disabled = !managed || catalogPending;
    const saved = uiContext.state.admin.bots;
    // Saving chooses the model for future replies. A legacy load request
    // also persists its argument, so it may only name the saved selection.
    const changed = saved?.assistantProvider !== "ollama" || saved.assistantModel !== model.value;
    choice.hidden = model.disabled || !model.value || !enabled.checked;
    choice.textContent = t(changed ? "admin.models.modelDraft" : "admin.models.loadModelHint");
    controls.dataset.ready = String(!!(managed && enabled.checked && saved?.assistantEnabled &&
      saved.assistantProvider === "ollama" && !admin.settingsSaving));
    controls.dataset.selected = String(!model.disabled && !!model.value && !changed);
    updateModelButtons(controls);
  };
  bindEvent(enabled, "change", update, "assistant-toggle-model");
  bindEvent(model, "change", update, "assistant-change-model");
  async function loadCatalog(): Promise<void> {
    const request = ++catalogRequest;
    catalogPending = true;
    retry.hidden = true;
    showCatalogStatus(t("admin.models.loadingModels"));
    update();
    const isCurrent = () => form.isConnected && provider.isConnected && provider.value === "ollama" && catalogRequest === request &&
      admin === uiContext.state.admin && server === uiContext.httpClient.baseUrl && account === uiContext.state.me?.id;
    try {
      const result = await uiContext.httpClient.get<{items: AssistantModel[]}>("/api/v1/server/assistant/models?provider=ollama");
      if (!isCurrent()) return;
      const saved = uiContext.state.admin.bots;
      const selected = model.value || admin.botsDraft?.managedModel || (saved?.assistantProvider === "ollama" ? saved.assistantModel : "");
      uiContext.state.admin.botModelCatalog = result.items;
      model.innerHTML = options(result.items, selected);
      showCatalogStatus(selected && !model.value ? t("admin.models.selectedModelUnavailable") : "");
    } catch {
      if (!isCurrent()) return;
      model.innerHTML = `<option value="">${t("admin.models.modelListUnavailable")}</option>`;
      showCatalogStatus(t("admin.models.catalogLoadFailed"));
      retry.hidden = false;
    } finally {
      if (isCurrent()) {
        catalogPending = false;
        update();
        polishListboxes(form);
      }
    }
  }
  bindEvent(retry, "click", loadCatalog, "assistant-retry-catalog");
  bindEvent(provider, "change", () => {
    showError("");
    if (provider.value === "ollama") {
      void loadCatalog();
    } else {
      ++catalogRequest;
      catalogPending = false;
      update();
    }
  }, "assistant-change-provider");
  bindEvent(controls, "click", async event => {
    const action = (event.target as Element).closest<HTMLButtonElement>("[data-model-action]")?.dataset.modelAction;
    if ((action !== "load" && action !== "unload") || controls.dataset.ready !== "true" || controls.dataset.sending === "true") return;
    const selected = model.value;
    if (action === "load" && (model.disabled || !selected || selected !== admin.bots?.assistantModel)) return;
    controls.dataset.sending = "true";
    update();
    showError("");
    try {
      await uiContext.httpClient.post<AssistantStatus>("/api/v1/server/assistant/" + action, action === "load" ? {model: selected} : {});
      if (!form.isConnected) return;
      await refreshAssistant();
    } catch (err) { if (form.isConnected) showError(describeError(err)); }
    finally { delete controls.dataset.sending; update(); }
  }, "assistant-model-action");
  if (provider.value === "ollama" && !admin.settingsSaving) void loadCatalog();
  else update();
}
