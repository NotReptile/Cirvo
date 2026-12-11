import { afterEach, expect, it } from "vitest";
import { getLocale, setLocale } from "./i18n";
import { systemMessageText } from "./systemMessage";

const originalLocale = getLocale();
afterEach(() => setLocale(originalLocale));

it("localizes historical system notices while preserving names, quotations and user messages", () => {
  setLocale("en");
  expect(systemMessageText({ kind: "system_join", body: "Иван присоединился к серверу" })).toBe("Иван joined the server");
  expect(systemMessageText({ kind: "system_call", body: "📞 Звонок · 01:23:45" })).toBe("📞 Call · 01:23:45");
  expect(systemMessageText({ kind: "system_channel_event", body: "Канал переименован: #Новости → #Анонсы" })).toBe("Channel renamed: #Новости → #Анонсы");
  expect(systemMessageText({ kind: "system_channel_event", body: "Тред начат из сообщения: «Привет»" })).toBe("Thread started from “Привет”");
  expect(systemMessageText({ kind: "user", body: "Канал создан" })).toBe("Канал создан");
  expect(systemMessageText({ kind: "system_channel_event", body: "Новое событие" })).toBe("Новое событие");
  setLocale("ru");
  expect(systemMessageText({ kind: "system_join", body: "Иван присоединился к серверу" })).toBe("Иван присоединился к серверу");
});
