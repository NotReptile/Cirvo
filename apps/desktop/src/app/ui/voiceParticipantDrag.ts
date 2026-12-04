import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { VoiceRosterTarget } from "../types";
import { escapeHtml } from "../util/html";
import { findVoiceTarget, moveDestinations, moveVoiceTarget, voiceMoveKind } from "./voiceParticipantActions";

type VoiceDrag = VoiceRosterTarget & { userId: string; workspaceId: string };
const dragType = "application/x-rucord-voice-member";
const sourceSelector = "[data-voice-drag-kind][data-voice-drag-session]";
const destinationSelector = "[data-voice-drop][data-ch]";
let htmlDrag: VoiceDrag | null = null;
let pointerDrag: { source: VoiceDrag; element: HTMLElement; id: number; x: number; y: number; dragging: boolean } | null = null;
let suppressClick = false;

function usesPointerDrag(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window &&
    navigator.userAgent.includes("Windows");
}

export function voiceDragAttributes(
  participant: { userId: string; sessionId: string; membershipId?: string; bot?: string },
  channelId: string,
  self: boolean,
): string {
  const channel = ` data-voice-channel="${escapeHtml(channelId)}"`;
  const kind = voiceMoveKind(participant, self);
  if (!kind) return channel;
  return `${channel} draggable="${!usesPointerDrag()}" data-voice-drag-kind="${kind}" data-voice-drag-session="${escapeHtml(participant.sessionId)}"`;
}

function dragSource(element: HTMLElement): VoiceDrag | null {
  const { voiceDragSession: sessionId, voiceChannel: channelId, voiceUser: userId } = element.dataset;
  const workspaceId = uiContext.state.selectedWorkspaceId;
  if (!sessionId || !channelId || !workspaceId || !userId) return null;
  const target = findVoiceTarget(userId, { channelId, sessionId });
  if (!target || !voiceMoveKind(target.participant, uiContext.state.voiceSnapshot?.selfSessionId === sessionId)) return null;
  return { userId, sessionId, channelId, workspaceId, membershipId: target.participant.membershipId };
}

function destination(source: VoiceDrag, element: HTMLElement | null): string | null {
  const channelId = element?.dataset.ch;
  if (!channelId || source.workspaceId !== uiContext.state.selectedWorkspaceId) return null;
  const active = findVoiceTarget(source.userId, source);
  if (!active || !voiceMoveKind(active.participant, uiContext.state.voiceSnapshot?.selfSessionId === source.sessionId)) return null;
  return moveDestinations(active.channel).some(channel => channel.id === channelId) ? channelId : null;
}

function clearDragStyles(): void {
  uiContext.rootEl.querySelectorAll(".voice-drop-target, .voice-drag-source").forEach(element =>
    element.classList.remove("voice-drop-target", "voice-drag-source"));
}

function clearPointerDrag(): void {
  const drag = pointerDrag;
  pointerDrag = null;
  if (drag?.element.hasPointerCapture(drag.id)) drag.element.releasePointerCapture(drag.id);
  clearDragStyles();
}

function commit(source: VoiceDrag, channelId: string): void {
  void moveVoiceTarget(source.userId, source, channelId).catch(error => {
    if (uiContext.state.selectedWorkspaceId !== source.workspaceId) return;
    uiContext.state.status = describeError(error);
    render();
  });
}

function attachPointerDrag(root: HTMLElement): void {
  delegate(root, sourceSelector, "dragstart", event => event.preventDefault(), "voice-native-cancel-html");
  bindEvent(window, "pointerdown", () => { suppressClick = false; }, "voice-native-pointer-click-reset", true);
  bindEvent(window, "click", event => {
    if (!suppressClick || !event.detail) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, "voice-native-pointer-click-guard", true);
  delegate<HTMLElement, "pointerdown">(root, sourceSelector, "pointerdown", (event, element) => {
    if (!event.isPrimary || event.button !== 0 || event.pointerType !== "mouse") return;
    const source = dragSource(element);
    if (source) pointerDrag = { source, element, id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
  }, "voice-native-pointer-down");
  bindEvent(window, "pointermove", event => {
    const drag = pointerDrag;
    if (!drag || drag.id !== event.pointerId) return;
    if (!(event.buttons & 1) || !drag.element.isConnected) { clearPointerDrag(); return; }
    if (!drag.dragging) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.dragging = true;
      suppressClick = true;
      drag.element.setPointerCapture(drag.id);
      drag.element.classList.add("voice-drag-source");
    }
    event.preventDefault();
    const hovered = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(destinationSelector) ?? null;
    for (const element of root.querySelectorAll(".voice-drop-target"))
      if (element !== hovered) element.classList.remove("voice-drop-target");
    hovered?.classList.toggle("voice-drop-target", !!destination(drag.source, hovered));
  }, "voice-native-pointer-move");
  bindEvent(window, "pointerup", event => {
    const drag = pointerDrag;
    if (!drag || drag.id !== event.pointerId) return;
    const hovered = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(destinationSelector) ?? null;
    const channelId = drag.dragging ? destination(drag.source, hovered) : null;
    clearPointerDrag();
    if (channelId) commit(drag.source, channelId);
  }, "voice-native-pointer-up");
  bindEvent(window, "pointercancel", event => {
    if (event.pointerId === pointerDrag?.id) clearPointerDrag();
  }, "voice-native-pointer-cancel");
  bindEvent(window, "blur", clearPointerDrag, "voice-native-pointer-blur");
  bindEvent(window, "keydown", event => {
    if (event.key === "Escape" && pointerDrag) clearPointerDrag();
  }, "voice-native-pointer-escape");
}

export function attachVoiceDragHandlers(): void {
  const root = uiContext.rootEl;
  if (usesPointerDrag()) {
    attachPointerDrag(root);
    return;
  }
  const clear = () => { htmlDrag = null; clearDragStyles(); };
  delegate<HTMLElement, "dragstart">(root, sourceSelector, "dragstart", (event, element) => {
    const source = dragSource(element);
    if (!event.dataTransfer || !source) { event.preventDefault(); return; }
    clear();
    htmlDrag = source;
    event.dataTransfer.setData(dragType, source.sessionId);
    event.dataTransfer.effectAllowed = "move";
    element.classList.add("voice-drag-source");
  }, "voice-member-html-start");
  bindEvent(root, "dragend", clear, "voice-member-html-end");
  delegate<HTMLElement, "dragover">(root, destinationSelector, "dragover", (event, element) => {
    if (!htmlDrag || !event.dataTransfer?.types.includes(dragType) || !destination(htmlDrag, element)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    element.classList.add("voice-drop-target");
  }, "voice-member-html-over");
  delegate<HTMLElement, "dragleave">(root, destinationSelector, "dragleave", (event, element) => {
    if (!(event.relatedTarget instanceof Node) || !element.contains(event.relatedTarget))
      element.classList.remove("voice-drop-target");
  }, "voice-member-html-leave");
  delegate<HTMLElement, "drop">(root, destinationSelector, "drop", (event, element) => {
    const source = htmlDrag;
    if (!source || !event.dataTransfer?.types.includes(dragType)) return;
    const channelId = destination(source, element);
    if (!channelId) return;
    event.preventDefault();
    clear();
    commit(source, channelId);
  }, "voice-member-html-drop");
}
