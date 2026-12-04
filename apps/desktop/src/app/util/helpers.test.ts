import { describe, expect, it } from "vitest";
import { renderAssistantBody, renderBody } from "../messageBody";
import { transformSlashCommand } from "./commands";
import { dayKeyOf } from "./dates";
import { escapeHtml } from "./html";
import { permDraftToList } from "./permissions";
import { formatTime, formatTimeSmart, formatTimeSmartShort } from "./format";

describe("extracted rendering helpers", () => {
  it("escapes all HTML delimiters and handles empty values", () => {
    expect(escapeHtml('<a x="&\'">')).toBe(
      "&lt;a x=&quot;&amp;&#39;&quot;&gt;",
    );
    expect(escapeHtml(null)).toBe("");
  });
  it("keeps ordinary text and interprets supported slash commands", () => {
    expect(transformSlashCommand("/nick Новое имя")).toEqual({
      kind: "nick",
      name: "Новое имя",
    });
    expect(transformSlashCommand("text")).toEqual({
      kind: "send",
      body: "text",
    });
  });
  it("rejects invalid dates and groups permission changes by subject", () => {
    expect(formatTime("bad")).toBe("bad");
    expect(formatTimeSmart("bad")).toBe("bad");
    expect(formatTimeSmartShort("bad")).toBe("bad");
    expect(dayKeyOf("bad")).toBeNull();
    expect(
      permDraftToList({
        user: {
          "message.write": "grant",
          "message.react": "deny",
          "channel.view": "inherit",
        },
      } as any),
    ).toEqual([
      { key: "user", granted: ["message.write"], denied: ["message.react"] },
    ]);
  });
  it("renders escaped markdown, only known mentions and safe links", () => {
    const context = {
      meUsername: "alice",
      membersByUsername: new Map([["alice", {}]]),
      channelsByName: new Map([["general", { id: "channel-id" }]]),
    };
    expect(
      renderBody(
        "**Hello** @alice #general <script> `x<y`",
        undefined,
        context,
      ),
    ).toBe(
      '<strong>Hello</strong> <span class="mention mention-self">@alice</span> <span class="channel-link" data-channel-link="channel-id">#general</span> &lt;script&gt; <code class="md-code">x&lt;y</code>',
    );
    expect(
      renderBody("javascript:alert(1) @unknown", undefined, context),
    ).not.toContain("<a");
  });
  it("formats model replies without activating HTML, links or mentions", () => {
    const body = renderAssistantBody("**Ответ** `2 < 3` <button> @everyone https://example.com");
    expect(body).toBe('<p><strong>Ответ</strong> <code class="md-code">2 &lt; 3</code> &lt;button&gt; @everyone https://example.com</p>');
  });
  it("renders standalone thematic breaks between assistant Markdown blocks", () => {
    const body = renderAssistantBody([
      "До", "---", "- первый", "- - -", "- второй", "***", "___", "дефис --- в тексте и `---` в коде",
    ].join("\r\n"));
    expect(body).toBe(
      '<p>До</p><hr><ul><li>первый</li></ul><hr><ul><li>второй</li></ul><hr><hr>' +
      '<p>дефис --- в тексте и <code class="md-code">---</code> в коде</p>',
    );
  });
  it("keeps thematic markers literal next to inline fences and inside fenced code", () => {
    const body = renderAssistantBody("---```example```---\n\n```text\n---\n```\n--\n-*-\n\\---");
    expect(body).not.toContain("<hr>");
    expect(body).toContain('<code class="hljs">---</code>');
    expect(body).toContain("<p>--<br>-*-<br>\\---</p>");
  });
  it("keeps the explicit bot command distinct from a later human mention", () => {
    const context = { assistantCommands: true, meUsername: "assistant", membersByUsername: new Map([["assistant", {}]]), channelsByName: new Map() };
    const body = renderBody("@assistant: скажи @assistant", undefined, context);
    expect(body).toBe('<span class="mention">@assistant</span>: скажи <span class="mention mention-self">@assistant</span>');
  });
});
