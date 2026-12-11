import { t } from "./i18n";
import { VOICE_MESH_RESTRICTED } from "../call/voiceModeration";

// Текст ошибки для пользователя. Вынесено из ui.ts, чтобы покрыть тестами.

function describeDeviceError(err: DOMException): string {
  switch (err.name) {
    case "NotAllowedError":
      return t("device.denied");
    case "NotFoundError":
      return t("device.missing");
    case "OverconstrainedError":
      return t("device.modeUnavailable");
    case "NotReadableError":
      return t("device.busy");
    default:
      return err.message || err.name;
  }
}

const serverMessages = new Map<string, string>([
  ["malformed request body", "api.request"],
  ["missing bearer token", "api.signIn"],
  ["no session", "api.signIn"],
  ["no session in context", "api.signIn"],
  ["no refresh token", "api.signIn"],
  ["invalid token", "api.expired"],
  ["invalid refresh token", "api.expired"],
  ["refresh token expired", "api.expired"],
  ["session revoked", "api.expired"],
  ["insufficient role", "api.forbidden"],
  ["permission denied", "api.forbidden"],
  ["forbidden", "api.forbidden"],
  ["not found", "api.notFound"],
  ["rate limit exceeded", "api.limited"],
  ["database error", "api.internal"],
  ["row scan failed", "api.internal"],
  ["commit failed", "api.internal"],
  ["invalid credentials", "api.credentials"],
  ["login and password are required", "api.loginRequired"],
  ["email or username already taken", "api.taken"],
  ["account banned", "api.banned"],
  ["registration is closed on this server", "api.registration"],
  ["user limit reached on this server", "api.userLimit"],
  ["password change required", "api.changePassword"],
  ["invalid email", "api.invalidEmail"],
  ["username must be 3-32 chars of [a-z0-9_]", "api.invalidUsername"],
  ["password must be at least 8 characters", "api.shortPassword"],
  ["password must be at most 72 bytes", "api.longPassword"],
  ["message not found", "api.missingMessage"],
  ["channel not visible", "api.missingChannel"],
  ["channel not found", "api.missingChannel"],
  ["workspace not visible", "api.missingWorkspace"],
  ["workspace not found", "api.missingWorkspace"],
  ["user not found", "api.missingUser"],
  ["media not found", "api.missingMedia"],
  ["attachment not found", "api.missingMedia"],
  ["category not found", "api.missingCategory"],
  ["session not found", "api.missingSession"],
  ["direct messages are not available with this user", "api.privateDM"],
  ["channel is archived", "api.archived"],
  ["writing is disabled in this channel", "api.noWrite"],
  ["attachments are disabled in this channel", "api.noAttach"],
  ["reactions are disabled in this channel", "api.noReactions"],
  ["only author can edit", "api.editAuthor"],
  ["only author or moderator can delete", "api.deleteModerated"],
  ["only moderator can delete system messages", "api.deleteSystem"],
  ["cannot manage permissions", "api.noPerms"],
  ["insufficient role to pin", "api.noPin"],
  ["insufficient role to unpin", "api.noPin"],
  ["attachment does not belong to user", "api.ownAttachment"],
  ["media does not belong to you", "api.ownAttachment"],
  ["join voice channel first", "api.joinVoice"],
  ["slow mode is on; wait before sending the next message", "api.slow"],
  ["name must be 1-64 chars", "api.nameLength"],
  ["invalid channel id", "api.invalidId"],
  ["invalid workspace id", "api.invalidId"],
  ["invalid message id", "api.invalidId"],
  ["invalid user id", "api.invalidId"],
  ["invalid session id", "api.invalidId"],
  ["invalid category id", "api.invalidId"],
]);

const statusMessages: Record<number, string> = {
  400: "api.request", 401: "api.signIn", 403: "api.forbidden", 404: "api.notFound",
  409: "api.conflict", 422: "api.request", 429: "api.limited", 502: "api.service",
  503: "api.service", 504: "api.service",
};

const httpReasons = new Map<number, string>([
  [400, "Bad Request"], [401, "Unauthorized"], [403, "Forbidden"], [404, "Not Found"],
  [405, "Method Not Allowed"], [408, "Request Timeout"], [409, "Conflict"], [410, "Gone"],
  [413, "Payload Too Large"], [415, "Unsupported Media Type"], [422, "Unprocessable Entity"],
  [429, "Too Many Requests"], [500, "Internal Server Error"], [501, "Not Implemented"],
  [502, "Bad Gateway"], [503, "Service Unavailable"], [504, "Gateway Timeout"],
]);

function describeApiError(error: { status?: unknown; code: string; message: string; retryAfter?: unknown }): string {
  const { status, code, message } = error;
  if (code === "voice_mesh_restricted") return t(VOICE_MESH_RESTRICTED);
  if (message.startsWith("object storage is not configured") || message.startsWith("хранилище файлов не настроено")) {
    return t("storage.notConfigured");
  }
  if (message.startsWith("хранилище файлов временно недоступно")) return t("storage.unavailable");
  if (status === 0) return message;

  const httpStatusOnly = code === "http_error" && typeof status === "number" &&
    (!message || message === "HTTP " + status || message === httpReasons.get(status));
  const key = serverMessages.get(message);
  const retry = error.retryAfter;
  if (status === 429 && typeof retry === "number" && retry > 0) {
    if (key === "api.slow") return t("api.slowWait", { seconds: retry });
    if (key === "api.limited" || httpStatusOnly) return t("api.wait", { seconds: retry });
  }
  if (key) return t(key);
  if (code === "password_change_required") return t("api.changePassword");

  const fallback = typeof status === "number" ? statusMessages[status] ?? (status >= 500 ? "api.internal" : "api.failed") : "api.failed";
  const summary = t(fallback);
  // A non-JSON HTTP response only carries the HTTP reason phrase from the browser.
  if (httpStatusOnly) return summary + " " + t("api.http", { status });
  // Keep the original detail and code for extensions or a newer server.
  return [summary, message, "(" + code + ")"].filter(Boolean).join(" ");
}


export function describeError(err: unknown): string {
  // DOMException тоже имеет поля code и message, но code у него числовой
  // (NotAllowedError даёт 0), поэтому проверять его нужно раньше ответа сервера.
  if (typeof DOMException !== "undefined" && err instanceof DOMException) {
    return describeDeviceError(err);
  }
  if (typeof err === "object" && err !== null) {
    const e = err as { status?: unknown; code?: unknown; message?: unknown; retryAfter?: unknown };
    if (typeof e.code === "string" && typeof e.message === "string") {
      return describeApiError({ status: e.status, code: e.code, message: e.message, retryAfter: e.retryAfter });
    }
  }
  if (err instanceof Error) return err.message;
  return t("error.unknown");
}
