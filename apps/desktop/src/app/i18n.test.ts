import { expect, test } from "vitest";
import { messages, t } from "./i18n";

test("both interface languages provide the same labels and interpolation fields", () => {
  expect(Object.keys(messages.en).sort()).toEqual(Object.keys(messages.ru).sort());
  const fields = (text: string) => text.match(/\{\w+\}/g)?.sort() ?? [];
  for (const [key, russian] of Object.entries(messages.ru)) {
    const english = messages.en[key]!;
    expect(english.trim(), key).not.toBe("");
    expect(fields(english), key).toEqual(fields(russian));
  }
});

test("interpolation preserves braces in user-provided text", () => {
  expect(t("chat.typing.one", { a: "{username}", username: "Alex" })).toContain("{username}");
});
