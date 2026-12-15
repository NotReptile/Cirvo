import { roleDisplayName } from "../roleName";
import { bindEvent, delegate } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { icon } from "../icons";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { Channel } from "../types";
import { escapeHtml } from "../util/html";
import { selectChannel } from "./loaders";
import { compareCategories, insertCreatedChannel } from "./channelCollection";
import { changesCopy, confirmChanges } from "./settingsChanges";

export function guardCreateChannelExit(next: () => void): void {
  const cc = uiContext.state.createChannel;
  if (cc.saving) return;
  if (!cc.name.trim()) { next(); return; }
  confirmChanges({
    title: changesCopy().createChannel,
    submitLabel: t("chat.ui.create"),
    current: () => uiContext.state.modal === "createChannel" && uiContext.state.createChannel === cc,
    save: async () => {
      await submitCreateChannel();
      return false; // Creation navigates to the new channel on success.
    },
    discard: () => { cc.name = ""; },
    next,
  });
}

export function renderCreateChannelModal(): string {
  const cc = uiContext.state.createChannel;
  const ws = uiContext.state.workspaces.find((w) => w.id === cc.workspaceId);
  if (!ws) return "";
  const rolesBlock = !cc.isPrivate
    ? ``
    : cc.rolesLoading
      ? `<div class="modal-hint">${t("chat.ui.rolesLoading")}</div>`
      : cc.roles.length === 0
        ? `<div class="modal-hint">${t("chat.ui.noRoles")}</div>`
        : `
          <div class="cc-roles-label">${t("chat.ui.chooseRoles")}</div>
          <ul class="cc-roles-list">
            ${cc.roles
              .map((r) => {
                // owner-роль всегда видит — checkbox disabled+checked
                const isOwner = r.code === "owner";
                const checked = isOwner || cc.selectedRoles.has(r.id);
                const colorDot = r.color
                  ? `<span class="cc-role-dot" style="background:${escapeHtml(r.color)}"></span>`
                  : `<span class="cc-role-dot cc-role-dot-empty"></span>`;
                return `
                <li class="cc-role-row">
                  <label>
                    <input type="checkbox" data-cc-role="${escapeHtml(r.id)}"
                           ${checked ? "checked" : ""} ${isOwner ? "disabled" : ""} />
                    ${colorDot}
                    <span class="cc-role-name">${escapeHtml(roleDisplayName(r))}</span>
                    ${isOwner ? `<span class="cc-role-pill">${t("chat.ui.always")}</span>` : ""}
                  </label>
                </li>
              `;
              })
              .join("")}
          </ul>
        `;
  const errBlock = cc.error
    ? `<div class="modal-error">${escapeHtml(cc.error)}</div>`
    : "";
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal cc-modal" role="dialog" aria-labelledby="create-channel-title">
        <div class="modal-header">
          <h3 id="create-channel-title">${t("chat.ui.createChannel")}<small class="cc-workspace">${escapeHtml(ws.name)}</small></h3>
          <button class="ghost modal-close-btn" aria-label="${t("common.close")}" data-modal-close>${icon("x", { size: 18 })}</button>
        </div>
        <div class="modal-body">
          <fieldset class="community-fields" ${cc.saving ? "disabled" : ""}>
          <div class="cc-field">
            <span class="cc-field-label" id="cc-kind-label">${t("chat.ui.channelType")}</span>
            <div class="settings-radio-group cc-kind-grid" role="radiogroup" aria-labelledby="cc-kind-label">
              <label class="settings-radio">
                <input type="radio" name="cc-kind" value="text" ${cc.kind === "text" ? "checked" : ""} />
                <span>${icon("channel-text", { size: 14 })} ${t("chat.ui.text")}</span>
              </label>
              <label class="settings-radio">
                <input type="radio" name="cc-kind" value="voice" ${cc.kind === "voice" ? "checked" : ""} />
                <span>${icon("channel-voice", { size: 14 })} ${t("chat.ui.voice")}</span>
              </label>
              <label class="settings-radio">
                <input type="radio" name="cc-kind" value="forum" ${cc.kind === "forum" ? "checked" : ""} />
                <span>${icon("channel-forum", { size: 14 })} ${t("chat.ui.forum")}</span>
              </label>
            </div>
          </div>
          <label class="cc-field">
            <span class="cc-field-label">${t("pw.name.ph")}</span>
            <input id="create-channel-name" type="text" autocomplete="off"
                   maxlength="64" placeholder="${t("chat.ui.channelPlaceholder")}" value="${escapeHtml(cc.name)}" />
          </label>
          ${uiContext.state.categories.length ? `<div class="cc-field">
            <label class="cc-field-label" for="create-channel-category">${t("channel.category")}</label>
            <select id="create-channel-category" class="settings-select">
              <option value="">${t("channel.uncategorized")}</option>
              ${[...uiContext.state.categories].sort(compareCategories).map(category =>
                `<option value="${escapeHtml(category.id)}" ${cc.categoryId === category.id ? "selected" : ""}>
                  ${escapeHtml(category.name)}
                </option>`).join("")}
            </select>
          </div>` : ""}
          ${
            cc.kind === "forum"
              ? `<div class="modal-hint">${t("chat.ui.forumHelp")}</div>`
              : `<label class="cc-field cc-field-toggle">
            <input id="create-channel-private" type="checkbox" ${cc.isPrivate ? "checked" : ""} />
            <span class="cc-field-toggle-body">
              <span class="cc-field-label">${t("chat.ui.privateChannel")}</span>
              <span class="cc-field-hint">${t("chat.ui.privateHint")}</span>
            </span>
          </label>
          <div class="cc-roles">${rolesBlock}</div>`
          }
          ${errBlock}
          </fieldset>
        </div>
        <div class="modal-footer">
          <button class="ghost" data-modal-close>${t("common.cancel")}</button>
          <button id="create-channel-submit" class="primary" ${cc.saving ? "disabled" : ""}>
            ${cc.saving ? t("forum.post.saving") : t("chat.ui.create")}
          </button>
        </div>
      </div>
    </div>
  `;
}

export function attachCreateChannelHandlers(): void {
  if (uiContext.state.modal !== "createChannel") return;
  const category = uiContext.rootEl.querySelector<HTMLSelectElement>("#create-channel-category");
  if (category) bindEvent(category, "change", () => {
    uiContext.state.createChannel.categoryId = category.value || null;
  }, "create-channel-category");
  const nameInput = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#create-channel-name",
  );
  nameInput
    ? bindEvent(
        nameInput,
        "input",
        () => {
          uiContext.state.createChannel.name = nameInput.value;
          // не зовём render() — иначе фокус слетит. error чистим при наборе.
          if (uiContext.state.createChannel.error) {
            uiContext.state.createChannel.error = null;
            // лёгкий update DOM-узла без render'а
            const err =
              uiContext.rootEl.querySelector<HTMLElement>(".modal-error");
            if (err) err.remove();
          }
        },
        "bind-291897",
      )
    : undefined;

  nameInput
    ? bindEvent(
        nameInput,
        "keydown",
        (e) => {
          if (
            e.key !== "Enter" ||
            e.isComposing ||
            uiContext.state.createChannel.saving
          )
            return;
          e.preventDefault();
          void submitCreateChannel();
        },
        "bind-292297",
      )
    : undefined;

  const privateToggle = uiContext.rootEl.querySelector<HTMLInputElement>(
    "#create-channel-private",
  );
  privateToggle
    ? bindEvent(
        privateToggle,
        "change",
        () => {
          uiContext.state.createChannel.isPrivate = privateToggle.checked;
          render();
        },
        "bind-292583",
      )
    : undefined;

  // J.5: переключатель типа канала. Перерисовка нужна всегда: от типа зависит
  // заголовок окна («Создать голосовой канал»), а для forum ещё и блок
  // приватности (Wave 9: приватные форумы не поддерживаются).
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    'input[name="cc-kind"]',
    "change",
    (_event, r) => {
      if (!r.checked) return;
      const prev = uiContext.state.createChannel.kind;
      uiContext.state.createChannel.kind = r.value as
        "text" | "voice" | "forum";
      if (r.value === "forum") {
        uiContext.state.createChannel.isPrivate = false;
        uiContext.state.createChannel.selectedRoles = new Set();
      }
      if (prev !== uiContext.state.createChannel.kind) render();
    },
    "delegate-292965",
  );

  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    "[data-cc-role]",
    "change",
    (_event, cb) => {
      const id = cb.dataset.ccRole;
      if (!id) return;
      const next = new Set(uiContext.state.createChannel.selectedRoles);
      if (cb.checked) next.add(id);
      else next.delete(id);
      uiContext.state.createChannel.selectedRoles = next;
    },
    "delegate-293452",
  );

  uiContext.rootEl.querySelector<HTMLButtonElement>("#create-channel-submit")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(
          "#create-channel-submit",
        ),
        "click",
        () => {
          void submitCreateChannel();
        },
        "bind-293756",
      )
    : undefined;
}

export async function submitCreateChannel(): Promise<void> {
  const cc = uiContext.state.createChannel;
  if (!cc.workspaceId || cc.saving) return;
  const client = uiContext.httpClient;
  const session = client.getTokens()?.sessionId;
  const active = () => cc === uiContext.state.createChannel && cc.workspaceId === uiContext.state.selectedWorkspaceId &&
    client === uiContext.httpClient && session === client.getTokens()?.sessionId;
  const name = cc.name.trim();
  if (!name) {
    cc.error = t("chat.ui.enterName");
    render();
    return;
  }
  cc.saving = true;
  cc.error = null;
  render();
  try {
    const ch = await client.post<Channel>(
      `/api/v1/workspaces/${cc.workspaceId}/channels`,
      {
        kind: cc.kind,
        name,
        isPrivate: cc.isPrivate,
        categoryId: cc.categoryId ?? undefined,
      },
    );
    if (!active()) return;
    // Для приватного канала с выбранными ролями — выдаём channel.view
    // overrides отдельным запросом. owner всегда видит (короткое замыкание
    // в backend permission-резолвере), поэтому его не включаем.
    if (cc.isPrivate && cc.selectedRoles.size > 0) {
      const overrides = cc.roles
        .filter((r) => cc.selectedRoles.has(r.id) && r.code !== "owner")
        .map((r) => ({
          roleCode: r.code,
          granted: ["channel.view"],
          denied: [],
        }));
      if (overrides.length > 0) {
        try {
          await client.put(
            `/api/v1/channels/${ch.id}/permissions`,
            { overrides },
          );
        } catch (err) {
          if (!active()) return;
          // Канал уже создан — не валим целиком, просто сообщим в status.
          uiContext.state.status = t("chat.ui.partialChannel", { error: describeError(err) });
        }
      }
    }
    if (!active()) return;
    insertCreatedChannel(uiContext.state, ch);
    uiContext.state.modal = null;
    cc.saving = false;
    await selectChannel(ch.id);
  } catch (err) {
    if (!active()) return;
    cc.saving = false;
    cc.error = describeError(err);
    render();
  }
}

// Wave 9: модалка «Новый пост» форума. Двухшаговый submit: POST
// /forum/posts {title} создаёт тред-канал, затем первое сообщение идёт
// обычным POST /channels/{threadId}/messages (переиспользует mentions/
// notifications/realtime). Если второй шаг упал — пост уже существует,
// открываем его: юзер допишет руками, ничего не теряется.
export function renderCreateForumPostModal(): string {
  const fp = uiContext.state.createForumPost;
  const ch = uiContext.state.channels.find((c) => c.id === fp.channelId);
  if (!ch) return "";
  const errBlock = fp.error
    ? `<div class="modal-error">${escapeHtml(fp.error)}</div>`
    : "";
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal cc-modal forum-post-modal" role="dialog">
        <div class="modal-header">
          <h3>${t("forum.newPost")} · ${escapeHtml(ch.name)}</h3>
          <button class="ghost modal-close-btn" aria-label="${t("common.close")}" data-modal-close>${icon("x", { size: 18 })}</button>
        </div>
        <div class="modal-body">
          <label class="cc-field">
            <span class="cc-field-label">${t("forum.post.title")}</span>
            <input id="forum-post-title" type="text" autocomplete="off"
                   maxlength="96" placeholder="${t("forum.post.title.ph")}" value="${escapeHtml(fp.title)}" />
          </label>
          <label class="cc-field">
            <span class="cc-field-label">${t("forum.post.body")}</span>
            <textarea id="forum-post-body" rows="5" maxlength="4000"
                      placeholder="${t("forum.post.body.ph")}">${escapeHtml(fp.body)}</textarea>
          </label>
          ${errBlock}
        </div>
        <div class="modal-footer">
          <button class="ghost" data-modal-close>${t("common.cancel")}</button>
          <button id="forum-post-submit" class="primary" ${fp.saving ? "disabled" : ""}>
            ${fp.saving ? t("forum.post.saving") : t("forum.post.submit")}
          </button>
        </div>
      </div>
    </div>
  `;
}

export function attachCreateForumPostHandlers(): void {
  if (uiContext.state.modal !== "createForumPost") return;
  const titleInput =
    uiContext.rootEl.querySelector<HTMLInputElement>("#forum-post-title");
  titleInput
    ? bindEvent(
        titleInput,
        "input",
        () => {
          uiContext.state.createForumPost.title = titleInput.value;
        },
        "bind-297761",
      )
    : undefined;
  const bodyInput =
    uiContext.rootEl.querySelector<HTMLTextAreaElement>("#forum-post-body");
  bodyInput
    ? bindEvent(
        bodyInput,
        "input",
        () => {
          uiContext.state.createForumPost.body = bodyInput.value;
        },
        "bind-297950",
      )
    : undefined;
  uiContext.rootEl.querySelector<HTMLButtonElement>("#forum-post-submit")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>("#forum-post-submit"),
        "click",
        () => {
          void submitCreateForumPost();
        },
        "bind-298053",
      )
    : undefined;
}

export async function submitCreateForumPost(): Promise<void> {
  const fp = uiContext.state.createForumPost;
  if (!fp.channelId || fp.saving) return;
  const title = fp.title.trim();
  const body = fp.body.trim();
  if (!title) {
    fp.error = t("forum.post.err.title");
    render();
    return;
  }
  if (!body) {
    fp.error = t("forum.post.err.body");
    render();
    return;
  }
  fp.saving = true;
  fp.error = null;
  render();
  try {
    const thread = await uiContext.httpClient.post<Channel>(
      `/api/v1/channels/${fp.channelId}/forum/posts`,
      { title },
    );
    if (!uiContext.state.channels.some((c) => c.id === thread.id)) {
      uiContext.state.channels = [...uiContext.state.channels, thread];
    }
    try {
      await uiContext.httpClient.post(
        `/api/v1/channels/${thread.id}/messages`,
        { body },
      );
    } catch (err) {
      uiContext.state.status = describeError(err);
    }
    uiContext.state.modal = null;
    fp.saving = false;
    await selectChannel(thread.id);
  } catch (err) {
    fp.saving = false;
    fp.error = describeError(err);
    render();
  }
}
