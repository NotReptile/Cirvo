import { escapeHtml } from "./util/html";

const customEmojiPattern = /~([A-Za-z0-9_-]{22})~/g;

export function emojiToken(mediaId: string): string {
  const hex = mediaId.replaceAll("-", "");
  const bytes = hex.match(/../g)?.map((pair) => String.fromCharCode(parseInt(pair, 16))).join("") ?? "";
  return `~${btoa(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}~`;
}

export function replaceEmojiTokens(text: string, render: (mediaId: string) => string): string {
  return text.replace(customEmojiPattern, (_token, encoded: string) => {
    const bytes = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
    const hex = Array.from(bytes, (byte) => byte.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    const parts = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)];
    return render(parts.join("-"));
  });
}

export function emojiImage(mediaId: string, label = "Пользовательский эмодзи"): string {
  return `<span class="channel-emoji-image" data-emoji-media="${escapeHtml(mediaId)}" role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">◇</span>`;
}

export function emojiLabel(value: string): string {
  return replaceEmojiTokens(value, () => "пользовательский эмодзи");
}
