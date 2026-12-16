import morphdom from "morphdom";

// Keys keep media elements and message rows alive across updates.
function nodeKey(node: Node): string | undefined {
  if (!(node instanceof HTMLElement)) return undefined;
  if (node.id) return node.id;
  if (node.dataset.rowId) return `row:${node.dataset.rowId}`;
  if (node.dataset.voiceInlineSession) return `voice:${node.dataset.voiceChannel}:${node.dataset.voiceInlineSession}`;
  if (node.classList.contains("message"))
    return `message:${node.dataset.id ?? node.dataset.revealBlocked}`;
  for (const key of [
    "voiceStageKey",
    "voiceScreenVideo",
    "voicePeer",
    "voiceSelf",
    "callSelf",
    "callRemote",
    "memberUser",
    "composerChannel",
    "ws",
    "ch",
  ]) {
    if (node.dataset[key] !== undefined)
      return `${node.tagName}:${key}:${node.dataset[key]}`;
  }
  return undefined;
}

export function patchChildren(element: HTMLElement, html: string): void {
  const target = element.cloneNode(false) as HTMLElement;
  target.innerHTML = html;
  morphdom(element, target, {
    childrenOnly: true,
    getNodeKey: nodeKey,
    onBeforeElUpdated(from, to) {
      // The message list owns its keyed rows. The shell only creates or removes
      // the container and reconciles the visible window after this pass.
      if (from.id === "message-list" && to.id === "message-list") return false;
      // Announcements must survive a realtime repaint in the same frame.
      if (from.id === "action-feedback" && to.id === "action-feedback") return false;
      if (from instanceof HTMLCanvasElement && (from.id === "wallpaper-preview-frame" ||
          (from.classList.contains("management-wallpaper") && to.classList.contains("management-wallpaper")))) return false;
      if (from.dataset.bannerLoaded && from.dataset.bannerLoaded === to.dataset.bannerMedia &&
          from.classList.contains("voice-card-banner") === to.classList.contains("voice-card-banner")) {
        // Keep the decoded banner while still morphing new effects, classes
        // and palette variables around it. The media cache owns the blob URL.
        to.style.backgroundImage = from.style.backgroundImage;
        to.dataset.bannerLoaded = from.dataset.bannerLoaded;
      }
      if (from instanceof HTMLDetailsElement && to instanceof HTMLDetailsElement &&
          from.classList.contains("md-code-fold") &&
          from.parentElement?.dataset.codeSource === to.parentElement?.dataset.codeSource) {
        to.open = from.open;
      }
      if (
        from.dataset.mediaUrl &&
        from.dataset.mediaUrl === to.dataset.mediaUrl &&
        from.querySelector("img")
      )
        return false;
      if (
        from.dataset.avatarMedia &&
        from.dataset.avatarMedia === to.dataset.avatarMedia &&
        from.querySelector("img")
      ) {
        // Keep the decoded image and its playback state when only a frame changed.
        if (from.classList.contains("avatar-pic") && from.className !== to.className)
          from.className = to.className;
        return false;
      }
      if (from.classList.contains("speaking") && from.matches(".call-video-tile, .call-bar-info"))
        to.classList.add("speaking");
      if (
        from.classList.contains("revealed") &&
        to.hasAttribute("data-spoiler")
      )
        to.classList.add("revealed");
      if (
        // Radio and checkbox values identify actions. A focused node can be
        // reused for a different choice when the list is reordered.
        ((from instanceof HTMLInputElement && !["file", "radio", "checkbox", "range", "color"].includes(from.type)) ||
          from instanceof HTMLTextAreaElement) &&
        (from === document.activeElement ||
          (from.value !== from.defaultValue &&
            from.getAttribute("value") === to.getAttribute("value")))
      ) {
        (to as HTMLInputElement).value = from.value;
      }
      return !from.isEqualNode(to);
    },
  });
}

export function patchElement(element: HTMLElement, html: string): void {
  const target = document.createElement("template");
  target.innerHTML = html.trim();
  const next = target.content.firstElementChild as HTMLElement | null;
  if (!next) {
    element.remove();
    return;
  }
  patchChildren(element, next.innerHTML);
  for (const attr of [...element.attributes])
    if (!next.hasAttribute(attr.name)) element.removeAttribute(attr.name);
  for (const attr of [...next.attributes])
    element.setAttribute(attr.name, attr.value);
}

// A flyout lives beside its scrollable parent to avoid clipping. If neither
// side fits, shift both menus by the smallest amount that keeps them together.
export function positionSubmenu(parent: HTMLElement, flyout: HTMLElement, trigger: HTMLElement): void {
  const margin = 8;
  const gap = 4;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight;
  parent.style.removeProperty("--cascade-offset");
  const panel = parent.getBoundingClientRect();
  const anchor = trigger.getBoundingClientRect();
  const child = flyout.getBoundingClientRect();
  const rightSpace = viewportWidth - margin - panel.right - gap;
  const leftSpace = panel.left - margin - gap;
  const opensRight = rightSpace >= child.width || (leftSpace < child.width && rightSpace >= leftSpace);
  const offset = opensRight ? Math.min(0, rightSpace - child.width) : Math.max(0, child.width - leftSpace);
  parent.style.setProperty("--cascade-offset", `${offset}px`);
  const x = opensRight ? panel.right + offset + gap : panel.left + offset - gap - child.width;
  const y = Math.max(margin, Math.min(anchor.top, viewportHeight - margin - child.height));
  flyout.style.left = `${x}px`;
  flyout.style.top = `${y}px`;
  flyout.dataset.side = opensRight ? "right" : "left";
  trigger.dataset.side = flyout.dataset.side;
}

type Binding = {
  listener: EventListener;
  options?: boolean | AddEventListenerOptions;
};
const bindings = new WeakMap<EventTarget, Map<string, Binding>>();
export function bindEvent<K extends keyof HTMLElementEventMap>(
  element: EventTarget | null | undefined,
  type: K,
  handler: (event: HTMLElementEventMap[K]) => unknown,
  key: string,
  options?: boolean | AddEventListenerOptions,
): void {
  if (!element) return;
  let map = bindings.get(element);
  if (!map) {
    map = new Map();
    bindings.set(element, map);
  }
  const old = map.get(key);
  if (old) element.removeEventListener(type, old.listener, old.options);
  const listener = handler as EventListener;
  element.addEventListener(type, listener, options);
  map.set(key, { listener, options });
}

export function delegate<
  T extends HTMLElement,
  K extends keyof HTMLElementEventMap,
>(
  root: HTMLElement,
  selector: string,
  type: K,
  handler: (event: HTMLElementEventMap[K], element: T) => unknown,
  key: string,
): void {
  bindEvent(
    root,
    type,
    (event) => {
      const element = (event.target as Element | null)?.closest<T>(selector);
      if (!element || !root.contains(element)) return;
      // Native Event getters/methods retain their receiver; currentTarget is the matched control.
      const proxy = new Proxy(event, {
        get(target, property) {
          if (property === "currentTarget") return element;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      void handler(proxy, element);
    },
    key,
  );
}
