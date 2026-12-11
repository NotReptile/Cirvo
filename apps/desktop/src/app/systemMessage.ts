import { t } from "./i18n";
import type { Message } from "./types";

// Existing servers store formatted system notices. Match only known formats for their kind
// and keep names and quotations as they appeared when the event occurred.
export function systemMessageText({ kind, body }: Pick<Message, "kind" | "body">): string {
  if (kind === "system_join") {
    const join = /^([\s\S]+) присоединился к серверу$/.exec(body);
    if (join) return t("chat.system.joined", { name: join[1] });
  }
  if (kind === "system_call") {
    if (body === "📞 Пропущенный звонок") return t("chat.system.missed");
    const call = /^📞 Звонок · (\d+:\d{2}(?::\d{2})?)$/.exec(body);
    if (call) return t("chat.system.call", { duration: call[1] });
  }
  if (kind === "system_channel_event") {
    switch (body) {
      case "Канал создан": return t("chat.system.created");
      case "Канал перемещён в архив": return t("chat.system.archived");
      case "Канал возвращён из архива": return t("chat.system.unarchived");
    }
    const rename = /^Канал переименован: (#[\s\S]+ → #[\s\S]+)$/.exec(body);
    if (rename) return t("chat.system.renamed", { channels: rename[1] });
    const thread = /^Тред начат из сообщения: «([\s\S]*)»$/.exec(body);
    if (thread) return t("chat.system.thread", { message: thread[1] });
  }
  return body;
}
