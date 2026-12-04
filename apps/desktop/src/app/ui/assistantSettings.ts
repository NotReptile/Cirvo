import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { polishListboxes } from "../listbox";
import { uiContext } from "../state";
import type { AdminBotsSettings, AssistantModel } from "../types";
import { escapeHtml } from "../util/html";
import { refreshAssistant, updateModelButtons, type AssistantStatus } from "./assistantProfile";

function options(items: AssistantModel[], selected: string): string {
  const values = items.map(item => `<option value="${escapeHtml(item.id)}"${item.id === selected ? " selected" : ""}>${escapeHtml(item.label || item.id)}</option>`);
  if (!values.length) return '<option value="">Нет доступных моделей</option>';
  if (!items.some(item => item.id === selected)) values.unshift('<option value="" selected>Выберите модель</option>');
  return values.join("");
}

export function renderModelControls(bots: AdminBotsSettings, models: AssistantModel[]): string {
  const managed = bots.assistantProvider === "ollama";
  return `<div id="assistant-model-controls" class="assistant-controls">
    <label class="admin-field"><span class="admin-field-label">Источник модели</span>
      <select name="assistantProvider" aria-label="Источник модели">
        <option value="ollama"${managed ? " selected" : ""}>Модели сервера (Ollama)</option>
        <option value="chat_completions"${managed ? "" : " selected"}>Совместимый API</option>
      </select>
    </label>
    <div class="assistant-runtime"><i data-assistant-indicator></i><strong data-assistant-state role="status"></strong>
      <span data-assistant-model-label></span><progress data-assistant-progress aria-label="Операция с моделью" hidden></progress></div>
    <div data-managed-fields ${managed ? "" : "hidden"}>
      <label class="admin-field"><span class="admin-field-label">Модель Ollama</span>
      <select name="managedModel" aria-label="Модель Ollama">${options(models, managed ? bots.assistantModel : "")}</select></label>
      <p class="admin-field-hint" data-model-catalog-status role="status" hidden></p>
      <button type="button" class="ghost" data-model-catalog-retry hidden>Повторить загрузку списка</button>
      <div class="assistant-model-actions">
        <button type="button" class="primary" data-model-action="load">Загрузить выбранную</button>
        <button type="button" class="ghost" data-model-action="unload">Выгрузить</button>
      </div>
      <small>После сохранения Ollama загрузит выбранную модель при первом вопросе. Чтобы загрузить её сразу, используйте кнопку выше. После 20 минут простоя модель выгружается.</small>
    </div>
    <div data-generic-fields ${managed ? "hidden" : ""}>
      <label class="admin-field"><span class="admin-field-label">Адрес API чата</span>
        <input type="url" name="assistantEndpoint" maxlength="1024" placeholder="https://llm.example.com/v1/chat/completions" value="${escapeHtml(bots.assistantEndpoint)}" /></label>
      <label class="admin-field"><span class="admin-field-label">Идентификатор модели</span>
        <input name="assistantModel" maxlength="160" value="${escapeHtml(managed ? "" : bots.assistantModel)}" />
        <span class="admin-field-hint">Укажите идентификатор, который принимает ваш Chat Completions API.</span></label>
    </div>
    <p class="admin-error" data-model-error role="alert" hidden></p>
  </div>`;
}

export function attachModelControls(form: HTMLFormElement): void {
  const controls = form.querySelector<HTMLElement>("#assistant-model-controls");
  if (!controls || controls.dataset.attached === "true") return;
  controls.dataset.attached = "true";
  const provider = form.elements.namedItem("assistantProvider") as HTMLSelectElement;
  const model = form.elements.namedItem("managedModel") as HTMLSelectElement;
  const enabled = form.elements.namedItem("assistantEnabled") as HTMLInputElement;
  const genericFields = controls.querySelector<HTMLElement>("[data-generic-fields]")!;
  const catalogStatus = controls.querySelector<HTMLElement>("[data-model-catalog-status]")!;
  const retry = controls.querySelector<HTMLButtonElement>("[data-model-catalog-retry]")!;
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
    controls.dataset.ready = String(!!(managed && enabled.checked && saved?.assistantEnabled && saved.assistantProvider === "ollama"));
    controls.dataset.selected = String(!model.disabled && !!model.value);
    updateModelButtons(controls);
  };
  bindEvent(enabled, "change", update, "assistant-toggle-model");
  bindEvent(model, "change", update, "assistant-change-model");
  async function loadCatalog(): Promise<void> {
    const request = ++catalogRequest;
    catalogPending = true;
    retry.hidden = true;
    showCatalogStatus("Загрузка списка моделей…");
    update();
    const isCurrent = () => form.isConnected && provider.value === "ollama" && catalogRequest === request;
    try {
      const result = await uiContext.httpClient.get<{items: AssistantModel[]}>("/api/v1/server/assistant/models?provider=ollama");
      if (!isCurrent()) return;
      const saved = uiContext.state.admin.bots;
      const selected = model.value || (saved?.assistantProvider === "ollama" ? saved.assistantModel : "");
      uiContext.state.admin.botModelCatalog = result.items;
      model.innerHTML = options(result.items, selected);
      showCatalogStatus(selected && !model.value ? "Выбранная ранее модель недоступна на сервере." : "");
    } catch {
      if (!isCurrent()) return;
      model.innerHTML = '<option value="">Список недоступен</option>';
      showCatalogStatus("Не удалось получить список моделей Ollama.");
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
    if (action === "load" && (model.disabled || !selected)) return;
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
  if (provider.value === "ollama") void loadCatalog();
  else update();
}
