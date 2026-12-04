import { getLocale } from "./i18n";

// Keep the form inputs and their existing change handlers; render Cirvo controls
// in the top layer so scrollable settings cannot clip the picker.
let activePicker: HTMLDivElement | null = null;
let activeTrigger: HTMLButtonElement | null = null;

function closePicker(): void {
  activePicker?.remove();
  activePicker = null;
  activeTrigger = null;
}

function labelFor(input: HTMLInputElement): string {
  return input.getAttribute("aria-label") || input.labels?.[0]?.textContent?.trim() ||
    input.dataset.tooltip || input.name || input.id;
}

function pickerFor(trigger: HTMLButtonElement): HTMLDivElement {
  closePicker();
  const picker = document.createElement("div");
  picker.className = "cirvo-input-picker";
  picker.setAttribute("popover", "auto");
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", trigger.getAttribute("aria-label") || "");
  document.body.appendChild(picker);
  activePicker = picker;
  activeTrigger = trigger;
  picker.showPopover();
  picker.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); closePicker(); trigger.focus();
    }
  });
  picker.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState === "closed" && activePicker === picker && picker.isConnected) closePicker();
  });
  return picker;
}

function positionPicker(picker: HTMLElement, trigger: HTMLElement): void {
  const anchor = trigger.getBoundingClientRect();
  const { width, height } = picker.getBoundingClientRect();
  const below = anchor.bottom + 6;
  const above = anchor.top - height - 6;
  const top = below + height > innerHeight - 8 && above >= 8 ? above : below;
  picker.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`;
  picker.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
}

function setValue(input: HTMLInputElement, value: string, trigger: HTMLButtonElement): void {
  input.value = value;
  syncTrigger(input, trigger);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function syncTrigger(input: HTMLInputElement, trigger: HTMLButtonElement): void {
  trigger.disabled = input.disabled;
  trigger.setAttribute("aria-label", labelFor(input));
  if (input.type === "color") {
    trigger.textContent = input.value.toUpperCase();
    trigger.style.setProperty("--control-color", input.value);
  } else {
    trigger.textContent = input.value || input.dataset.emptyLabel || (getLocale() === "ru" ? "Выбрать дату" : "Choose date");
  }
}

interface HsvColor {
  hue: number;
  saturation: number;
  value: number;
}

function hexToHsv(hex: string): HsvColor {
  const [red, green, blue] = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const max = Math.max(red, green, blue);
  const delta = max - Math.min(red, green, blue);
  let hue = 0;
  if (delta > 0) {
    if (max === red) hue = (green - blue) / delta;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
  }
  return { hue: (hue * 60 + 360) % 360, saturation: max ? delta / max : 0, value: max };
}

function hsvToHex({ hue, saturation, value }: HsvColor): string {
  const channel = (offset: number) => {
    const position = (offset + hue / 60) % 6;
    const factor = Math.max(0, Math.min(position, 4 - position, 1));
    return Math.round(255 * value * (1 - saturation * factor)).toString(16).padStart(2, "0");
  };
  return "#" + [5, 3, 1].map(channel).join("");
}

const clampUnit = (value: number): number => Math.min(1, Math.max(0, value));

function openColor(input: HTMLInputElement, trigger: HTMLButtonElement): void {
  const picker = pickerFor(trigger);
  picker.classList.add("cirvo-color-picker");
  const ru = getLocale() === "ru";
  let color = hexToHsv(input.value);

  const plane = document.createElement("button");
  plane.type = "button";
  plane.className = "cirvo-color-plane";
  plane.setAttribute("aria-label", ru
    ? "Насыщенность и яркость. Для выбора используйте стрелки"
    : "Saturation and brightness. Use the arrow keys to select");
  const point = document.createElement("span");
  point.setAttribute("aria-hidden", "true");
  plane.appendChild(point);

  const hueLabel = document.createElement("label");
  hueLabel.className = "cirvo-color-hue";
  hueLabel.textContent = ru ? "Оттенок" : "Hue";
  const hue = document.createElement("input");
  hue.type = "range";
  hue.min = "0";
  hue.max = "359";
  hueLabel.appendChild(hue);

  const palette = document.createElement("div");
  palette.className = "cirvo-color-palette";
  for (const color of ["#5865f2", "#3ba55c", "#faa61a", "#ed4245", "#eb459e", "#9b59b6", "#1abc9c", "#ffffff", "#80848e", "#111214"]) {
    const button = document.createElement("button");
    button.type = "button";
    button.style.backgroundColor = color;
    button.setAttribute("aria-label", color);
    button.addEventListener("click", () => { setValue(input, color, trigger); closePicker(); trigger.focus(); });
    palette.appendChild(button);
  }
  const label = document.createElement("label");
  label.className = "cirvo-color-hex";
  const hexLabel = document.createElement("span");
  hexLabel.textContent = "HEX";
  label.appendChild(hexLabel);
  const hex = document.createElement("input");
  hex.type = "text";
  hex.value = input.value;
  hex.maxLength = 7;
  hex.pattern = "#[0-9a-fA-F]{6}";
  hex.required = true;
  hex.spellcheck = false;
  label.appendChild(hex);
  const swatch = document.createElement("span");
  swatch.className = "cirvo-color-swatch";
  swatch.setAttribute("aria-hidden", "true");
  label.appendChild(swatch);
  const apply = document.createElement("button");
  apply.type = "button";
  apply.className = "cirvo-color-apply";
  apply.textContent = ru ? "Применить" : "Apply";

  const paint = (value: string): void => {
    plane.style.setProperty("--plane-hue", `hsl(${color.hue}, 100%, 50%)`);
    point.style.left = `${color.saturation * 100}%`;
    point.style.top = `${(1 - color.value) * 100}%`;
    hue.value = String(Math.min(359, Math.round(color.hue)));
    swatch.style.backgroundColor = value;
  };
  const updateFromPlane = (event: PointerEvent): void => {
    const rect = plane.getBoundingClientRect();
    color.saturation = clampUnit((event.clientX - rect.left) / rect.width);
    color.value = clampUnit(1 - (event.clientY - rect.top) / rect.height);
    hex.value = hsvToHex(color);
    paint(hex.value);
  };
  plane.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    plane.setPointerCapture(event.pointerId);
    updateFromPlane(event);
  });
  plane.addEventListener("pointermove", (event) => {
    if (plane.hasPointerCapture(event.pointerId)) updateFromPlane(event);
  });
  plane.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    switch (event.key) {
      case "ArrowLeft": color.saturation = clampUnit(color.saturation - step); break;
      case "ArrowRight": color.saturation = clampUnit(color.saturation + step); break;
      case "ArrowDown": color.value = clampUnit(color.value - step); break;
      case "ArrowUp": color.value = clampUnit(color.value + step); break;
      default: return;
    }
    event.preventDefault();
    hex.value = hsvToHex(color);
    paint(hex.value);
  });
  hue.addEventListener("input", () => {
    color.hue = Number(hue.value);
    hex.value = hsvToHex(color);
    paint(hex.value);
  });
  hex.addEventListener("input", () => {
    if (!hex.validity.valid) return;
    color = hexToHsv(hex.value);
    paint(hex.value);
  });
  const submit = () => {
    if (!hex.reportValidity()) return;
    setValue(input, hex.value, trigger); closePicker(); trigger.focus();
  };
  const fields = document.createElement("form");
  fields.className = "cirvo-color-fields";
  apply.type = "submit";
  fields.addEventListener("submit", (event) => { event.preventDefault(); submit(); });
  fields.append(label, apply);
  picker.append(plane, hueLabel, palette, fields);
  paint(input.value);
  positionPicker(picker, trigger);
  hex.focus({ preventScroll: true });
}

function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function openDate(input: HTMLInputElement, trigger: HTMLButtonElement): void {
  const picker = pickerFor(trigger);
  const today = new Date();
  const chosen = input.value ? new Date(`${input.value}T12:00:00`) : today;
  let year = chosen.getFullYear(), month = chosen.getMonth();
  const draw = () => {
    picker.replaceChildren();
    const header = document.createElement("div");
    header.className = "cirvo-calendar-header";
    const title = document.createElement("strong");
    title.textContent = new Intl.DateTimeFormat(getLocale(), { month: "long", year: "numeric" }).format(new Date(year, month, 1));
    for (const direction of [-1, 1]) {
      const nav = document.createElement("button"); nav.type = "button";
      nav.textContent = direction < 0 ? "‹" : "›";
      nav.setAttribute("aria-label", getLocale() === "ru" ? (direction < 0 ? "Предыдущий месяц" : "Следующий месяц") : (direction < 0 ? "Previous month" : "Next month"));
      nav.addEventListener("click", () => {
        const next = new Date(year, month + direction, 1);
        year = next.getFullYear(); month = next.getMonth(); draw();
        picker.querySelector<HTMLButtonElement>("button")?.focus();
      });
      header.appendChild(nav);
      if (direction < 0) header.appendChild(title);
    }
    const grid = document.createElement("div"); grid.className = "cirvo-calendar-grid";
    for (let i = 0; i < 7; i++) {
      const weekday = document.createElement("span");
      weekday.textContent = new Intl.DateTimeFormat(getLocale(), { weekday: "short" }).format(new Date(2024, 0, 1 + i));
      grid.appendChild(weekday);
    }
    const offset = (new Date(year, month, 1).getDay() + 6) % 7;
    for (let i = 0; i < offset; i++) grid.appendChild(document.createElement("span"));
    const days = new Date(year, month + 1, 0).getDate();
    for (let day = 1; day <= days; day++) {
      const value = dateKey(year, month, day);
      const button = document.createElement("button"); button.type = "button";
      button.textContent = String(day);
      button.setAttribute("aria-label", value);
      button.setAttribute("aria-pressed", String(value === input.value));
      button.disabled = Boolean((input.min && value < input.min) || (input.max && value > input.max));
      button.addEventListener("click", () => { setValue(input, value, trigger); closePicker(); trigger.focus(); });
      grid.appendChild(button);
    }
    const clear = document.createElement("button"); clear.type = "button";
    clear.textContent = getLocale() === "ru" ? "Очистить" : "Clear";
    clear.disabled = input.required;
    clear.addEventListener("click", () => { setValue(input, "", trigger); closePicker(); trigger.focus(); });
    picker.append(header, grid, clear);
  };
  draw();
  positionPicker(picker, trigger);
  picker.querySelector<HTMLButtonElement>(`[aria-label="${input.value}"]`)?.focus();
  if (!picker.contains(document.activeElement)) picker.querySelector<HTMLButtonElement>("button")?.focus();
}

export function polishInputControls(root: ParentNode): void {
  if (activePicker && !activePicker.contains(document.activeElement) &&
      !document.querySelector(".cirvo-input-control:focus-within")) closePicker();
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="color"], input[type="date"]')) {
    if (input.parentElement?.classList.contains("cirvo-input-control")) {
      syncTrigger(input, input.parentElement.querySelector("button")!);
      continue;
    }
    const wrapper = document.createElement("span");
    wrapper.className = `cirvo-input-control cirvo-${input.type}-control`;
    input.before(wrapper); wrapper.appendChild(input);
    input.tabIndex = -1;
    const trigger = document.createElement("button"); trigger.type = "button";
    trigger.className = "cirvo-input-trigger";
    syncTrigger(input, trigger);
    trigger.addEventListener("click", () => input.type === "color" ? openColor(input, trigger) : openDate(input, trigger));
    input.addEventListener("change", () => syncTrigger(input, trigger));
    wrapper.appendChild(trigger);
  }
}

window.addEventListener("resize", closePicker);
document.addEventListener("scroll", event => {
  const picker = activePicker;
  const trigger = activeTrigger;
  const target = event.target;
  if (!picker || !trigger || !(target instanceof Node) ||
      picker.contains(target) || !target.contains(trigger)) return;
  const anchor = trigger.getBoundingClientRect();
  const clip = target instanceof HTMLElement ? target.getBoundingClientRect() : null;
  if (anchor.bottom < Math.max(0, clip?.top ?? 0) ||
      anchor.top > Math.min(innerHeight, clip?.bottom ?? innerHeight)) {
    closePicker();
    return;
  }
  positionPicker(picker, trigger);
}, true);
