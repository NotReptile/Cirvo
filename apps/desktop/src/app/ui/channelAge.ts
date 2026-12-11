import { t } from "../i18n";
import type { Channel } from "../types";

const confirmedChannels = new Set<string>();

function acknowledgementKey(id: string): string {
  return `cirvo:nsfw-ack:${id}`;
}

export function needsChannelAgeConfirmation(channel: Channel | undefined): boolean {
  if (!channel?.isNsfw || channel.kind === "dm" || confirmedChannels.has(channel.id)) return false;
  try {
    return localStorage.getItem(acknowledgementKey(channel.id)) !== "1";
  } catch {
    return true;
  }
}

export function confirmChannelAge(id: string): void {
  confirmedChannels.add(id);
  try {
    localStorage.setItem(acknowledgementKey(id), "1");
  } catch {
    // Keep the acknowledgement for the current client session.
  }
}

export function channelAgeBadge(channel: Channel): string {
  return channel.isNsfw ? `<span class="channel-age-badge" title="${t("chat.ui.ageRestricted")}">18+</span>` : "";
}
