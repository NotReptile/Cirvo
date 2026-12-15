import { timestamp } from "./musicPlayerLibrary";
import { setSliderFill } from "./shell";

const seekKeys = new Set(["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

export function attachMusicTimeline(
  slider: HTMLInputElement,
  time: HTMLElement,
  read: () => { duration: number; position: number; showTime: boolean },
  seek: (position: number) => void,
) {
  let draft: { start: number; target: number } | undefined;
  let pointer: number | undefined;
  let key: string | undefined;
  let displayed = 0;

  function render() {
    const { duration, position, showTime } = read();
    slider.hidden = !duration;
    if (slider.max !== String(duration)) slider.max = String(duration);
    const ms = draft ? slider.valueAsNumber : duration ? Math.min(duration, position) : position;
    if (draft) draft.target = ms;
    else slider.value = String(duration ? Math.floor(ms / 1000) * 1000 : 0);
    displayed = slider.valueAsNumber;
    setSliderFill(slider);
    const label = draft || showTime ? timestamp(ms) + (duration ? " / " + timestamp(duration) : "") : "";
    if (time.textContent !== label) time.textContent = label;
    time.toggleAttribute("data-preview", !!draft);
    slider.setAttribute("aria-valuetext", label);
  }

  function cancel(): boolean {
    if (!draft) return false;
    draft = undefined;
    render();
    return true;
  }
  function begin() {
    draft = { start: displayed, target: displayed };
  }
  function finish() {
    const selection = draft;
    draft = undefined;
    if (selection && selection.start !== selection.target) seek(selection.target);
    render();
  }

  // Native range captures the pointer. A cancelled drag can still deliver
  // input events until release, even when the song has already changed.
  slider.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    key = undefined;
    pointer = event.pointerId;
    begin();
  };
  slider.onpointerup = event => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    finish();
  };
  slider.onpointercancel = slider.onlostpointercapture = event => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    cancel();
  };

  // Chromium fires change on every auto-repeated arrow keydown.
  slider.onkeydown = event => {
    if (!seekKeys.has(event.key)) return;
    if (pointer !== undefined || (event.repeat && !draft)) {
      event.preventDefault();
      return;
    }
    key = event.key;
    if (!draft) begin();
  };
  slider.onkeyup = event => {
    if (key !== event.key) return;
    key = undefined;
    finish();
  };
  slider.onblur = () => { key = undefined; cancel(); };
  slider.oninput = () => {
    // Assistive technology may send input/change without a pointer or key.
    if (!draft && pointer === undefined && !key) begin();
    render();
  };
  slider.onchange = () => {
    if (draft && pointer === undefined && !key) finish();
  };
  return { render, cancel };
}
