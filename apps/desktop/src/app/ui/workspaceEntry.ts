import { isApiError } from "../../network/httpClient";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { requestRender } from "../runtime";
import { uiContext } from "../state";
import type { Workspace } from "../types";
import { escapeHtml } from "../util/html";
import { announceAction } from "./helpers";
import { slugify } from "./loaders";
import { loadWorkspaces, selectWorkspace } from "./session";
import "./workspaceEntry.css";

type Entry = "create" | "join";
type Joined = { workspaceId: string; channelId?: string };
const addressPattern = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
// Current invitations contain 8 random bytes encoded as unpadded lowercase base32.
// Only preview complete codes. Keep accepting legacy codes through the normal POST.
const fullCode = /^[a-z2-7]{13}$/i;
const letters: Record<string, string> = {
  а:"a", б:"b", в:"v", г:"g", д:"d", е:"e", ё:"yo", ж:"zh", з:"z", и:"i", й:"y",
  к:"k", л:"l", м:"m", н:"n", о:"o", п:"p", р:"r", с:"s", т:"t", у:"u", ф:"f",
  х:"kh", ц:"ts", ч:"ch", ш:"sh", щ:"shch", ъ:"", ы:"y", ь:"", э:"e", ю:"yu", я:"ya",
  і:"i", ї:"yi", є:"ye", ґ:"g", ў:"u",
};

function addressFor(name: string): string {
  const latin = name.toLowerCase().replace(/[а-яёіїєґў]/g, char => letters[char]!);
  return slugify(latin).replace(/-+$/, "");
}

function content(kind: Entry, username: string): string {
  const create = kind === "create";
  return `<form novalidate autocomplete="off">
    <header>
      <span class="entry-symbol" aria-hidden="true">${icon(create ? "users" : "mail", {size:24})}</span>
      <div>
        <h2 id="entry-title">${t(create ? "chat.ui.newServer" : "rail.accept")}</h2>
        <div class="entry-account">@${escapeHtml(username)}</div>
      </div>
    </header>
    <div class="entry-fields">
      <label for="entry-main">${t(create ? "pw.name.ph" : "chat.ui.inviteCode")}</label>
      <input id="entry-main" type="text" name="${create ? "name" : "code"}" required autofocus
        spellcheck="false" autocapitalize="off" placeholder="${create ? t("chat.ui.communityExample") : "ab7qch5pnjm2r"}">
      ${create ? `<label for="entry-slug">${t("chat.ui.serverSlug")}</label>
        <div class="entry-address">
          <input id="entry-slug" name="slug" type="text" placeholder="my-community" spellcheck="false" autocapitalize="off" required>
          <button type="button" class="entry-generate" hidden aria-label="${t("chat.ui.slugFromName")}" title="${t("chat.ui.slugFromName")}">
            ${icon("retry",{size:16})}
          </button>
        </div>` : `<div class="entry-preview" role="status" hidden>${icon("users",{size:17})}<bdi></bdi></div>`}
      <p class="entry-error" id="entry-error" role="alert" hidden></p>
    </div>
    <footer>
      <button type="button" class="ghost dlg-cancel">${t("common.cancel")}</button>
      <button type="submit" class="primary dlg-confirm">
        ${icon(create ? "plus" : "join",{size:17})}<span>${t(create ? "chat.ui.create" : "chat.ui.joinServer")}</span>
      </button>
    </footer>
  </form>`;
}

export function openWorkspaceEntry(kind: Entry): void {
  const me = uiContext.state.me;
  if (!me || document.querySelector("dialog.workspace-entry[open]")) return;
  const client = uiContext.httpClient;
  const current = () => client === uiContext.httpClient && me.id === uiContext.state.me?.id;
  const dialog = document.createElement("dialog");
  dialog.className = "dlg-card dlg-card-in workspace-entry";
  dialog.setAttribute("aria-labelledby","entry-title");
  dialog.innerHTML = content(kind, me.username);
  const form = dialog.querySelector("form")!;
  const input = form.querySelector<HTMLInputElement>("#entry-main")!;
  const address = form.querySelector<HTMLInputElement>("#entry-slug");
  const generate = form.querySelector<HTMLButtonElement>(".entry-generate");
  const error = form.querySelector<HTMLElement>(".entry-error")!;
  const preview = form.querySelector<HTMLElement>(".entry-preview");
  const submitText = form.querySelector(".dlg-confirm span")!;
  const action = submitText.textContent;
  let timer: number | undefined;
  let previewRequest = 0;
  let busy = false;

  function report(message = "", field?: HTMLInputElement): void {
    form.querySelectorAll("input[aria-invalid]").forEach(el => {
      el.removeAttribute("aria-invalid");
      el.removeAttribute("aria-describedby");
    });
    error.hidden = !message;
    error.textContent = message;
    if (field) {
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", error.id);
      field.focus();
    }
  }

  function setBusy(value: boolean): void {
    busy = value;
    form.setAttribute("aria-busy", String(value));
    form.querySelectorAll<HTMLInputElement|HTMLButtonElement>("button,input").forEach(el => { el.disabled = value; });
    submitText.textContent = value ? t("common.loading") : action;
  }

  form.addEventListener("input", () => report());
  if (address && generate) {
    // Preserve a manually chosen address across edits to the display name.
    let manual = false;
    const sync = () => {
      const suggestion = addressFor(input.value);
      if (!manual) address.value = suggestion;
      generate.hidden = !manual || !suggestion || address.value === suggestion;
    };
    input.addEventListener("input", sync);
    address.addEventListener("input", () => { manual = true; sync(); });
    generate.addEventListener("click", () => { manual = false; sync(); report(); address.focus(); });
  } else if (preview) {
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const request = ++previewRequest;
      const code = input.value.trim().toLowerCase();
      preview.hidden = !fullCode.test(code);
      if (preview.hidden) return;
      // Reserve the preview row immediately so a late reply cannot move the action buttons.
      const title = preview.querySelector("bdi")!;
      title.textContent = t("common.loading");
      preview.setAttribute("aria-busy","true");
      timer = window.setTimeout(async () => {
        if (!dialog.open || !current() || busy) return;
        // A preview is optional. Only acceptance can verify expiry and remaining uses.
        const info = await client.get<{workspaceName:string}>(`/api/v1/invites/${code}`).catch(() => null);
        if (!dialog.open || !current() || request !== previewRequest) return;
        preview.hidden = !info?.workspaceName;
        title.textContent = info?.workspaceName ?? "";
        preview.removeAttribute("aria-busy");
      }, 300);
    });
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    if (!current()) { dialog.close(); return; }
    const value = input.value.trim();
    const slug = address?.value.trim().toLowerCase() ?? "";
    if (address) {
      if (!value) return report(t("chat.ui.nameRequired"), input);
      if (new TextEncoder().encode(value).length > 128) return report(t("chat.ui.nameTooLong"), input);
      if (!addressPattern.test(slug)) return report(t("chat.ui.slugHint"), address);
    } else if (!/^[a-z0-9_-]+$/i.test(value)) {
      return report(t("chat.ui.enterInviteCode"), input);
    }
    clearTimeout(timer);
    previewRequest++;
    if (preview?.hasAttribute("aria-busy")) preview.hidden = true;
    report();
    setBusy(true);
    let joined: Joined;
    try {
      if (address) {
        const ws = await client.post<Workspace>("/api/v1/workspaces", {name:value, slug});
        if (!current()) { dialog.close(); return; }
        uiContext.state.workspaces = [...uiContext.state.workspaces.filter(w => w.id !== ws.id), ws];
        joined = {workspaceId:ws.id};
      } else {
        const code = fullCode.test(value) ? value.toLowerCase() : value;
        joined = await client.post<Joined>(`/api/v1/invites/${encodeURIComponent(code)}/accept`);
      }
    } catch (err) {
      if (!current()) { dialog.close(); return; }
      setBusy(false);
      if (isApiError(err)) {
        if (address && err.status === 409) return report(t("chat.ui.slugTaken"), address);
        if (address && err.message === "workspace limit reached on this server") return report(t("chat.ui.serverLimit"));
        if (!address && (err.status === 404 || err.status === 410)) {
          return report(t(err.status === 404 ? "chat.ui.inviteMissing" : "chat.ui.inviteInactive"), input);
        }
      }
      return report(describeError(err));
    }

    // The change already succeeded. A later navigation failure must not invite a second POST.
    dialog.close();
    if (!current()) return;
    try {
      if (!address) await loadWorkspaces();
      if (!current()) return;
      uiContext.realtimeClient.refreshSubscriptions();
      await selectWorkspace(joined.workspaceId, false, joined.channelId);
      if (!address && current()) announceAction(t("chat.ui.joinedServer"));
    } catch (err) {
      if (current()) { uiContext.state.status = describeError(err); requestRender(); }
    }
  });

  dialog.addEventListener("keydown", event => event.stopPropagation());
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => { clearTimeout(timer); dialog.remove(); }, {once:true});
  form.querySelector(".dlg-cancel")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => { if (!busy && event.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}
