import { describe, expect, it } from "vitest";
import { getLocale, setLocale } from "./i18n";
import { describeError } from "./errors";

describe("describeError", () => {
  it("объясняет недоступное и ненастроенное хранилище файлов", () => {
    expect(describeError({ status: 503, code: "service_unavailable", message: "хранилище файлов временно недоступно, повтори позже" })).toBe(
      "Хранилище файлов временно недоступно. Повтори через минуту.",
    );
    expect(describeError({ status: 503, code: "internal_error", message: "object storage is not configured" })).toBe(
      "Загрузка файлов не настроена на сервере. Сообщи администратору.",
    );
  });

  it("объясняет конфликт при регистрации", () => {
    expect(describeError({ status: 409, code: "conflict", message: "email or username already taken" })).toBe(
      "Этот адрес электронной почты или имя пользователя уже заняты."
    );
  });

  it("переводит ошибки входа, прав, валидации, отсутствующего сообщения и ограничения частоты", () => {
    const original = getLocale();
    try {
      setLocale("en");
      expect(describeError({ status: 401, code: "authentication_failed", message: "invalid credentials" })).toBe("Incorrect login or password.");
      expect(describeError({ status: 404, code: "resource_not_found_or_not_visible", message: "message not found" })).toBe("The message was deleted or is unavailable.");
      setLocale("ru");
      expect(describeError({ status: 403, code: "authorization_denied", message: "insufficient role" })).toContain("нет прав");
      expect(describeError({ status: 400, code: "validation_failed", message: "invalid email" })).toContain("почты");
      expect(describeError({ status: 429, code: "rate_limited", message: "rate limit exceeded", retryAfter: 6 })).toContain("6 с");
      expect(describeError({ status: 503, code: "http_error", message: "Service Unavailable" })).toBe("Сервис временно недоступен. Попробуй позже. Ошибка HTTP 503.");
      const unfamiliar = describeError({ status: 409, code: "upstream_conflict", message: "The active import owns this item" });
      expect(unfamiliar).toContain("конфликт");
      expect(unfamiliar).toContain("The active import owns this item (upstream_conflict)");
    } finally { setLocale(original); }
  });

  it("нет ответа (status 0): без кода", () => {
    expect(describeError({ status: 0, code: "network", message: "Нет связи с сервером" })).toBe("Нет связи с сервером");
  });

  it("запрет микрофона не превращается в «Permission denied (0)»", () => {
    const text = describeError(new DOMException("Permission denied", "NotAllowedError"));
    expect(text).toContain("Нет доступа к микрофону");
    expect(text).not.toContain("(0)");
    expect(text).not.toContain("Permission denied");
  });

  it("устройство не найдено", () => {
    expect(describeError(new DOMException("Requested device not found", "NotFoundError"))).toContain("Устройство не найдено");
  });

  it("устройство занято", () => {
    expect(describeError(new DOMException("Could not start audio source", "NotReadableError"))).toContain("занято");
  });

  it("сохранённое устройство или режим недоступны", () => {
    expect(describeError(new DOMException("", "OverconstrainedError")))
      .toContain("Выбранное устройство или режим недоступны");
  });

  it("прочие DOMException: их сообщение", () => {
    expect(describeError(new DOMException("Something odd", "AbortError"))).toBe("Something odd");
  });

  it("обычная ошибка и неизвестное значение", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError(null)).toBe("Неизвестная ошибка");
  });
});
