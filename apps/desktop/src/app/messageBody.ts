import {flagMarkup} from "./flags";
import { emojiImage, replaceEmojiTokens } from "./emojiToken";
import { t } from "./i18n";
import { icon } from "./icons";
import { escapeHtml } from "./util/html";
export interface BodyContext {
  meUsername?: string;
  assistantCommands?: boolean;
  membersByUsername: ReadonlyMap<string, unknown>;
  channelsByName: ReadonlyMap<string, { id: string }>;
}
const MENTION_RE_GLOBAL = /(^|[^A-Za-z0-9_])@([a-z0-9_]{3,32})/g;
const EVERYONE_RE_GLOBAL = /(^|[^A-Za-z0-9_])@(everyone|here)\b/g;
const CHANNEL_RE_GLOBAL = /(^|[^\p{L}\p{N}_#])#([\p{L}\p{N}_-]{1,64})/gu;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n|\n|\r|$)/gm;
const LEGACY_FENCE = /```(?:([\w+#.-]{1,32})\r?\n)?([\s\S]*?)```/g;
const THEMATIC_BREAK_LINE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const MD_ESCAPE_RE = /\\([\\*_~|`])/g;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const URL_RE = /\bhttps?:\/\/[^\s<>`]+/g;
const BOLD_RE = /\*\*([^*\n]+?)\*\*/g;
const ITALIC_RE = /(^|[^A-Za-z0-9_])_([^_\n]+?)_(?=[^A-Za-z0-9_]|$)/g;
const ITALIC_STAR_RE = /\*(?!\s)([^*\n]+?)(?<!\s)\*/g;
const STRIKE_RE = /~~([^~\n]+?)~~/g;
const SPOILER_RE = /\|\|([^|\n]+?)\|\|/g;
export function renderBody(
  body: string,
  mentionEveryone: string | undefined,
  context: BodyContext,
  codeActions = false,
): string {
  const command = context.assistantCommands ? body.match(/^(\s*)@assistant:/) : null;
  const prefix = command ? `${command[1]}<span class="mention">@assistant</span>:` : "";
  return prefix + renderFences(body.slice(command?.[0].length ?? 0), (text) => renderInlineBody(text, mentionEveryone, context), codeActions);
}

export function renderAssistantBody(body: string): string {
  return renderFences(body, renderAssistantText, true);
}

type TextBoundaries = { startsMidLine?: boolean; endsMidLine?: boolean };
type RenderText = (text: string, boundaries?: TextBoundaries) => string;

function renderAssistantText(text: string, boundaries?: TextBoundaries): string {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let list: "ul" | "ol" | undefined;
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push(`<p>${paragraph.join("<br>")}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (!list) return;
    blocks.push(`</${list}>`);
    list = undefined;
  };
  const lines = text.split(/\r\n|\n|\r/);
  for (const [index, line] of lines.entries()) {
    const partialLine = (index === 0 && boundaries?.startsMidLine)
      || (index === lines.length - 1 && boundaries?.endsMidLine);
    if (!partialLine && THEMATIC_BREAK_LINE.test(line)) {
      flushParagraph();
      closeList();
      blocks.push("<hr>");
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
    const item = /^ {0,3}(?:[-+*]|(\d{1,9})[.)])[ \t]+(.+)$/.exec(line);
    if (item) {
      flushParagraph();
      const type = item[1] === undefined ? "ul" : "ol";
      if (list !== type) {
        closeList();
        list = type;
        blocks.push(item[1] === undefined ? "<ul>" : `<ol start="${Number(item[1])}">`);
      }
      blocks.push(`<li>${renderInlineBody(item[2], undefined)}</li>`);
      continue;
    }
    closeList();
    if (heading) {
      flushParagraph();
      const level = heading[1].length;
      const title = heading[2].replace(/[ \t]+#+[ \t]*$/, "").trim();
      blocks.push(`<h${level}>${renderInlineBody(title, undefined)}</h${level}>`);
    } else if (line.trim()) {
      paragraph.push(renderInlineBody(line, undefined));
    } else {
      flushParagraph();
    }
  }
  closeList();
  flushParagraph();
  return blocks.join("");
}

function renderFences(body: string, renderText: RenderText, actions: boolean): string {
  let result = "";
  let offset = 0;
  let opener: RegExpMatchArray | undefined;
  for (const line of body.matchAll(FENCE_LINE)) {
    if (!opener) {
      if (line[1][0] === "`" && line[2].includes("`")) continue;
      opener = line;
      continue;
    }
    if (line[1][0] !== opener[1][0] || line[1].length < opener[1].length || line[2].trim()) continue;
    const start = opener.index!;
    const end = line.index!;
    const lang = opener[2].trim().split(/\s+/, 1)[0] || null;
    const source = body.slice(start + opener[0].length, end).replace(/(?:\r\n|\r|\n)$/, "");
    result += renderLegacyFences(body.slice(offset, start).replace(/(?:\r\n|\r|\n)$/, ""), renderText, actions);
    result += renderCodeBlock(source, lang, actions);
    offset = end + line[0].length;
    opener = undefined;
  }
  return result + renderLegacyFences(body.slice(offset), renderText, actions);
}

// Keep the older inline triple-backtick form for existing messages.
function renderLegacyFences(text: string, renderText: RenderText, actions: boolean): string {
  let result = "";
  let offset = 0;
  for (const match of text.matchAll(LEGACY_FENCE)) {
    const start = match.index!;
    result += renderText(text.slice(offset, start), { startsMidLine: offset > 0, endsMidLine: true });
    result += renderCodeBlock(match[2].replace(/^\r?\n|\r?\n$/g, ""), match[1] ?? null, actions);
    offset = start + match[0].length;
  }
  return result + renderText(text.slice(offset), { startsMidLine: offset > 0 });
}

let highlight: typeof import("./codeHighlight").highlightCode | undefined;
let loading = false;

export function syntaxReady(): boolean {
  return !!highlight;
}

// Keep the initial chat independent of the syntax grammars. While the module
// loads, the source is ordinary escaped text, including in collapsed panels.
function requestSyntax(): void {
  if (loading || highlight || typeof document === "undefined") return;
  loading = true;
  void import("./codeHighlight").then(({highlightCode}) => {
    highlight = highlightCode;
    for (const node of document.querySelectorAll<HTMLElement>("code.hljs[data-pending-language]")) {
      const {html, language} = highlightCode(node.textContent ?? "", node.dataset.pendingLanguage ?? null);
      if (language) node.innerHTML = html;
      delete node.dataset.pendingLanguage;
    }
  }).catch(() => {
    // Keep the readable code. A later message can retry a failed module load.
    loading = false;
  });
}

function renderCodeBlock(source: string, lang: string | null, actions: boolean): string {
  const declared = lang && /^[A-Za-z0-9_+#.-]{1,32}$/.test(lang) ? lang : null;
  const needsSyntax = declared && !/^(?:text|plain|plaintext|txt)$/i.test(declared);
  const pending = needsSyntax && !highlight ? ` data-pending-language="${declared}"` : "";
  if (pending) requestSyntax();
  const {html, language} = needsSyntax && highlight ? highlight(source, declared)
    : {html:escapeHtml(source), language:needsSyntax ? declared : null};
  const code = `<code class="hljs"${pending}>${html}</code>`;
  const label = declared ?? t("msg.code.plain");
  const badge = `<span class="md-code-lang">${escapeHtml(label)}</span>`;
  if (!actions) {
    return `<pre class="md-code-block">${language ? badge : ""}${code}</pre>`;
  }
  const copy = escapeHtml(t("msg.code.copy"));
  const download = escapeHtml(t("msg.code.download"));
  return `<div class="md-code-panel" data-code-source="${escapeHtml(JSON.stringify(source))}">
    <details class="md-code-fold" open>
      <summary class="md-code-head" aria-label="${escapeHtml(t("msg.code.fold", { language: label }))}">${badge}</summary>
      <pre class="md-code-block">${code}</pre>
    </details>
    <div class="md-code-actions">
      <button type="button" class="ghost md-code-action" data-code-action="copy" aria-label="${copy}" data-tooltip="${copy}">${icon("copy", { size: 15 })}</button>
      <button type="button" class="ghost md-code-action" data-code-action="download" aria-label="${download}" data-tooltip="${download}">${icon("download", { size: 15 })}</button>
    </div>
  </div>`;
}

function renderInlineBody(
  body: string,
  mentionEveryone: string | undefined,
  context?: BodyContext,
): string {
  const placeholders: string[] = [];
  const stash = (html: string): string => {
    const token = `${placeholders.length}`;
    placeholders.push(html);
    return token;
  };

  // 2) Inline code.
  let text = body.replace(INLINE_CODE_RE, (_, raw: string) =>
    stash(`<code class="md-code">${escapeHtml(raw)}</code>`),
  );

  // 2.5) Backslash-escape: `\*` и т.п. → литеральный символ, маркером
  //      не считается (стэшится до остальных markdown-проходов).
  text = text.replace(MD_ESCAPE_RE, (_, ch: string) => stash(escapeHtml(ch)));

  // 3) URL autolink. Хвостовые пунктуации (.,!?;:)) отрезаем, чтобы
  //    «загляни http://x.com.» не съело точку.
  text = text.replace(URL_RE, (url: string) => {
    if (!context) return url;
    let trimmed = url;
    let trail = "";
    while (
      trimmed.length > 0 &&
      /[.,!?;:)\]]/.test(trimmed[trimmed.length - 1])
    ) {
      trail = trimmed[trimmed.length - 1] + trail;
      trimmed = trimmed.slice(0, -1);
    }
    if (trimmed.length === 0) return url;
    const safe = escapeHtml(trimmed);
    return (
      stash(
        `<a href="${safe}" target="_blank" rel="noopener noreferrer nofollow">${safe}</a>`,
      ) + trail
    );
  });

  // 4) Mentions.
  const knownUsernames = context?.membersByUsername;
  const me = context?.meUsername;
  text = text.replace(
    MENTION_RE_GLOBAL,
    (full: string, prefix: string, slug: string) => {
      if (!knownUsernames?.has(slug)) return full;
      const isMe = me === slug;
      return (
        prefix +
        stash(
          `<span class="mention${isMe ? " mention-self" : ""}">@${escapeHtml(slug)}</span>`,
        )
      );
    },
  );

  // 4.5) @everyone/@here — только если сервер подтвердил пинг (право было).
  if (mentionEveryone) {
    text = text.replace(
      EVERYONE_RE_GLOBAL,
      (_full: string, prefix: string, token: string) =>
        prefix +
        stash(`<span class="mention mention-everyone">@${token}</span>`),
    );
  }

  // 4.7) #channel-ссылки (Wave 8). Клик обрабатывается делегатом на
  // message-list (data-channel-link → selectChannel). Архивные каналы
  // линкуются тоже — это и есть «доступен по прямой ссылке».
  const knownChannels = context?.channelsByName;
  text = text.replace(
    CHANNEL_RE_GLOBAL,
    (full: string, prefix: string, name: string) => {
      const ch = knownChannels?.get(name.toLowerCase());
      if (!ch) return full;
      return (
        prefix +
        stash(
          `<span class="channel-link" data-channel-link="${escapeHtml(ch.id)}">#${escapeHtml(name)}</span>`,
        )
      );
    },
  );

  text = text.replace(/\p{Regional_Indicator}{2}/gu, flag => stash(flagMarkup(flag)));
  text = replaceEmojiTokens(text, (mediaId) => stash(emojiImage(mediaId)));

  // 5) Эскейпим всё оставшееся. Плейсхолдеры (N) состоят
  //    только из управляющего символа и цифр — escapeHtml их не трогает.
  text = escapeHtml(text);

  // 6) Bold / italic поверх уже escape'нутого текста. `*` и `_` в
  //    escapeHtml не входят, поэтому регулярки видят их как есть.
  text = text.replace(BOLD_RE, "<strong>$1</strong>");
  text = text.replace(STRIKE_RE, "<del>$1</del>");
  text = text.replace(ITALIC_RE, "$1<em>$2</em>");
  // Asterisk-italic после bold (иначе `**x**` распался бы на `*` + `*x*`).
  text = text.replace(ITALIC_STAR_RE, "<em>$1</em>");
  text = text.replace(
    SPOILER_RE,
    '<span class="spoiler" data-spoiler>$1</span>',
  );

  // 7) Возврат плейсхолдеров.
  return text.replace(
    /(\d+)/g,
    (_, idx: string) => placeholders[Number(idx)] ?? "",
  );
}
