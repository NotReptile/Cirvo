import type { ConnectionStats } from "../../call/connectionStats";
import { bindEvent } from "../dom";
import { getLocale, t } from "../i18n";
import { icon } from "../icons";
import { watchForeground } from "../motion";
import { uiContext } from "../state";

const horizon = 30_000;
type Point = ConnectionStats & { at: number };
let points: Point[] = [];
let watching: { panel: HTMLElement; session?: string; stop: () => void } | undefined;

function plot(): string {
  const last = points.at(-1);
  const recent = points.flatMap(point => point.rttMs === null ? [] : [point.rttMs]);
  const average = recent.length ? Math.round(recent.reduce((a, b) => a + b) / recent.length) : null;
  const scale = Math.max(50, Math.ceil(Math.max(0, ...recent) / 25) * 25);
  const ms = (n: number | null | undefined) => n == null ? "—" : `${n} ${t("vs.ss.stats.ms")}`;
  const loss = last?.outboundLoss;
  let previous = -Infinity;
  let path = "";
  let dots = "";
  for (const point of points) {
    if (point.rttMs === null) { previous = -Infinity; continue; }
    const x = (180 - (last!.at - point.at) * 176 / horizon).toFixed(1);
    const y = (64 - point.rttMs / scale * 56).toFixed(1);
    path += `${point.at - previous < 2200 ? "L" : "M"}${x},${y} `;
    dots += `<circle cx="${x}" cy="${y}" r="${point === last ? 3 : 1.35}"/>`;
    previous = point.at;
  }
  return `
    <span class="voice-link-route">${t(last ? "voice.link." + last.route : "voice.link.wait")}</span>
    <div class="voice-link-values">
      <span>${t("voice.link.now")} <b>${ms(last?.rttMs)}</b></span>
      <span>${t("voice.link.mean")} <b>${ms(average)}</b></span>
    </div>
    <div class="voice-link-graph">
      <svg viewBox="0 0 184 72" aria-hidden="true">
        <path d="M4 8H180 M4 36H180 M4 64H180 M48 8V64 M92 8V64 M136 8V64" stroke="var(--ui-outline)" stroke-dasharray="2 4"/>
        <path d="${path}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        <g fill="currentColor">${dots}</g>
      </svg>
      <div><span>${ms(scale)}</span><span>0</span></div>
    </div>
    <div class="voice-link-caption"><span>${t("voice.link.window")}</span><span>${t("voice.link.live")}</span></div>
    <div class="voice-link-loss">${t("voice.link.loss")} <b>${loss == null ? "—" :
      loss.toLocaleString(getLocale(), {minimumFractionDigits: 1, maximumFractionDigits: 1}) + "%"}</b></div>`;
}

export function renderVoiceLink(): string {
  const label = t("voice.link.title");
  const connected = t("voice.link.connected");
  return `
    <button type="button" id="voice-link-toggle" class="voice-link-button ghost" popovertarget="voice-link" aria-label="${connected} · ${label}" data-tooltip="${connected}">
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
        <path d="M4 16v-2 M8 16v-5 M12 16V8 M16 16V4"/>
      </svg>
    </button>
    <section popover="auto" id="voice-link" aria-label="${label}">
      <header><strong>${label}</strong>
        <button type="button" class="ghost" popovertarget="voice-link" popovertargetaction="hide" aria-label="${t("common.close")}">${icon("x", {size:15})}</button>
      </header>
      <div data-link-data>${watching ? plot() : ""}</div>
    </section>`;
}

function stopWatching(): void {
  watching?.stop();
  watching = undefined;
  points = [];
}

export function attachVoiceLink(root: HTMLElement): void {
  const panel = root.querySelector<HTMLElement>("#voice-link");
  const session = uiContext.state.voiceSnapshot?.selfSessionId ?? undefined;
  if (watching && (panel !== watching.panel || session !== watching.session)) {
    if (watching.panel.matches(":popover-open")) watching.panel.hidePopover();
    stopWatching();
  }
  if (!panel) return;
  bindEvent(panel, "toggle", () => {
    stopWatching();
    if (!panel.matches(":popover-open")) return;
    let timer: number | undefined;
    let revision = 0;
    const paint = () => {
      const content = panel.querySelector<HTMLElement>("[data-link-data]");
      if (content) content.innerHTML = plot();
    };
    const update = async (version: number) => {
      const sample = await uiContext.voiceMgr.collectConnectionStats();
      if (version !== revision || !panel.matches(":popover-open")) return;
      const at = performance.now();
      points = points.filter(p => p.route === sample.route && at - p.at <= horizon);
      points.push({ ...sample, at });
      paint();
      timer = window.setTimeout(() => void update(version), 1000);
    };
    paint();
    const unsubscribe = watchForeground(active => {
      clearTimeout(timer);
      revision++;
      if (active) void update(revision);
    });
    watching = { panel, session, stop() {
      revision++;
      clearTimeout(timer);
      unsubscribe();
    } };
  }, "voice-link");
}
