import { t } from "./i18n";
import type { WorkspaceRole } from "./types";

const seededNames: Record<string, string> = {
  owner: "Владелец", admin: "Администратор", moderator: "Модератор",
  member: "Участник", "bot.assistant": "Ассистент",
};

export function roleDisplayName(role: Pick<WorkspaceRole, "code" | "name" | "system">): string {
  return role.system && role.name === seededNames[role.code]
    ? t(role.code === "bot.assistant" ? "profile.role.assistant" : "profile.role." + role.code)
    : role.name;
}
