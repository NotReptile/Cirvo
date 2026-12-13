// Настройки демонстрации экрана во вкладке «Голос и видео»: приоритет
// «плавность / чёткость», кодек, способ захвата и живая диагностика
// (FPS, битрейт, потери, RTT, буфер джиттера, причина ограничения качества).
import {
  getVoiceSettings,
  updateVoiceSettings,
} from "../../call/voiceSettings";
import type {
  ScreenCaptureMethod,
  ScreenShareCodec,
  ScreenShareMode,
} from "../../call/screenShareTuning";
import {
  diagnose,
  formatInbound,
  formatOutbound,
} from "../../call/videoStats";
import { delegate } from "../dom";
import { t } from "../i18n";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { applyScreenQuality } from "./screenQuality";

function radioGroup<T extends string>(
  name: string,
  current: T,
  items: Array<[T, string]>,
): string {
  return `<div class="settings-radio-group">${items
    .map(
      ([v, label]) => `
        <label class="settings-radio">
          <input type="radio" name="${name}" value="${v}" ${current === v ? "checked" : ""} />
          <span>${label}</span>
        </label>`,
    )
    .join("")}</div>`;
}

export function renderScreenShareSettingsBlock(): string {
  const s = getVoiceSettings();
  return `
    <div class="settings-section">
      <h3>${t("vs.ss.title")}</h3>
      <div class="settings-row">
        <label>${t("vs.ss.mode")}</label>
        ${radioGroup<ScreenShareMode>("vs-ss-mode", s.screenShareMode, [
          ["auto", t("vs.ss.mode.auto")],
          ["smooth", t("vs.ss.mode.smooth")],
          ["sharp", t("vs.ss.mode.sharp")],
        ])}
        <small class="settings-hint">${t("vs.ss.mode.hint")}</small>
      </div>
      <div class="settings-row">
        <label>${t("vs.ss.codec")}</label>
        ${radioGroup<ScreenShareCodec>("vs-ss-codec", s.screenShareCodec, [
          ["auto", t("vs.ss.codec.auto")],
          ["h264", "H.264"],
          ["vp9", "VP9"],
          ["vp8", "VP8"],
        ])}
        <small class="settings-hint">${t("vs.ss.codec.hint")}</small>
      </div>
      <div class="settings-row">
        <label>${t("vs.ss.capture")}</label>
        ${radioGroup<ScreenCaptureMethod>("vs-ss-capture", s.screenCaptureMethod, [
          ["auto", t("vs.ss.capture.auto")],
          ["native", t("vs.ss.capture.native")],
        ])}
        <small class="settings-hint">${t("vs.ss.capture.hint")}</small>
      </div>
      <div class="settings-row">
        <label>${t("vs.ss.stats")}</label>
        <div id="vs-ss-stats" class="settings-hint" aria-live="off">${t("vs.ss.stats.idle")}</div>
        <details id="vs-ss-details" hidden><summary>${t("vs.ss.details")}</summary><div class="settings-hint"></div></details>
      </div>
    </div>
  `;
}

let statsTimer: ReturnType<typeof setInterval> | null = null;
let statsBusy = false;

function stopStats(): void {
  if (statsTimer !== null) clearInterval(statsTimer);
  statsTimer = null;
}

async function refreshStats(): Promise<void> {
  const el = uiContext.rootEl.querySelector<HTMLElement>("#vs-ss-stats");
  // Вкладку закрыли или перерисовали без блока — опрос больше не нужен.
  if (!el) {
    stopStats();
    return;
  }
  if (statsBusy) return;
  statsBusy = true;
  try {
    const manager = uiContext.callMgr.isActive() ? uiContext.callMgr : uiContext.voiceMgr;
    const snap = await manager.collectVideoStats();
    if (!el.isConnected) return;
    const details = uiContext.rootEl.querySelector<HTMLDetailsElement>("#vs-ss-details")!;
    details.hidden = !snap.out && !snap.inbound.length;
    if (details.hidden) {
      el.textContent = t("vs.ss.stats.idle");
      return;
    }
    const preset =
      uiContext.SCREEN_SHARE_PRESETS[uiContext.state.screenShareQuality];
    const hints = diagnose(snap, preset.frameRate, preset.maxBitrate / 1000);
    const lines: string[] = [];
    if (snap.out) lines.push(`${t("vs.ss.stats.out")}: ${formatOutbound(snap.out)}`);
    for (const i of snap.inbound)
      lines.push(`${t("vs.ss.stats.in")}: ${formatInbound(i)}`);
    if (snap.rttMs !== null) lines.push(`RTT: ${snap.rttMs} ${t("vs.ss.stats.ms")}`);
    details.querySelector("div")!.textContent = lines.join(" · ");
    const overview = [snap.out, ...snap.inbound].filter(stream => stream !== null).map(stream => {
      const label = t(stream === snap.out ? "vs.ss.stats.out" : "vs.ss.stats.in");
      const size = stream.width && stream.height ? `${stream.width}×${stream.height}` : "—";
      return `<div>${escapeHtml(label)}: ${size} · ${stream.fps ?? "—"} FPS</div>`;
    });
    if (snap.out?.sourceFps != null) {
      overview.unshift(`<div>${escapeHtml(t("vs.ss.stats.source"))}: ${snap.out.sourceFps} FPS</div>`);
    }
    if (snap.out && snap.recent && snap.recent.length >= 3) {
      const rows = snap.recent;
      const summary = (field: "sourceFps" | "fps", label: string) => {
        const values = rows.map(r => r[field]).filter((n): n is number => n != null);
        if (values.length < 3) return "";
        const average = Math.round(values.reduce((sum, n) => sum + n, 0) / values.length);
        return `${label} ${Math.min(...values)} / ${average}`;
      };
      const parts = [summary("sourceFps", t("vs.ss.stats.source")), summary("fps", t("vs.ss.stats.out"))].filter(Boolean);
      if (parts.length) overview.push(`<div>${escapeHtml(t("vs.ss.stats.recent"))} · ${escapeHtml(parts.join(" · "))}</div>`);
    }
    el.innerHTML = overview.join("") +
      hints.map((h) => `<div><b>${escapeHtml(h)}</b></div>`).join("");
  } catch {
    el.textContent = t("vs.ss.stats.idle");
  } finally {
    statsBusy = false;
  }
}

// Обновляет только текст блока диагностики: перерисовывать вкладку раз в
// секунду нельзя, это сбрасывало бы фокус и выбранные элементы.
export function attachScreenShareSettingsHandlers(): void {
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="vs-ss-mode"]',
    "change",
    (_e, r) => {
      if (r.checked) {
        updateVoiceSettings({ screenShareMode: r.value as ScreenShareMode });
        // Идёт демонстрация — применяем сразу, без переподключения.
        applyScreenQuality();
      }
    },
    "vs-ss-mode",
  );
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="vs-ss-codec"]',
    "change",
    (_e, r) => {
      if (r.checked)
        updateVoiceSettings({ screenShareCodec: r.value as ScreenShareCodec });
    },
    "vs-ss-codec",
  );
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="vs-ss-capture"]',
    "change",
    (_e, r) => {
      if (r.checked)
        updateVoiceSettings({
          screenCaptureMethod: r.value as ScreenCaptureMethod,
        });
    },
    "vs-ss-capture",
  );
  if (statsTimer === null) {
    statsTimer = setInterval(() => void refreshStats(), 1000);
  }
  void refreshStats();
}
