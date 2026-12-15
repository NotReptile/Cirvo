import { roleDisplayName } from "../roleName";
import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { intlLocale, t } from "../i18n";
import { icon } from "../icons";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import type { Channel, ChannelCategory, Member } from "../types";
import { escapeHtml } from "../util/html";
import { canWorkspace } from "./capabilities";
import { compareCategories } from "./channelCollection";

export function memberCountLabel(count: number): string {
  const form = new Intl.PluralRules(intlLocale()).select(count);
  return t("workspace.people." + form, { count });
}

const roleOptions = ["admin", "moderator", "member"];

export function memberRoleLabel(code: string): string {
  const role = uiContext.state.wsRoles.find(item => item.code === code);
  if (role) return roleDisplayName(role);
  if (roleOptions.includes(code) || code === "owner") return t("profile.role." + code);
  return code === "bot.assistant" ? t("profile.role.assistant") : code;
}

export function renderMembersModal(): string {
  const ws = uiContext.state.workspaces.find(
    (w) => w.id === uiContext.state.selectedWorkspaceId,
  );
  if (!ws) return "";
  const canManageRole = canWorkspace("member.manage_role", ws.id);
  const canKick = canWorkspace("member.kick", ws.id);
  return `
    <div class="modal-backdrop" data-modal-close>
      <div class="modal modal-wide" role="dialog">
        <div class="modal-header">
          <h3>${t("modal.members")} · ${escapeHtml(ws.name)}</h3>
          <button class="ghost modal-close-btn" data-modal-close>✕</button>
        </div>
        <div class="modal-body">
          ${
            uiContext.state.membersLoading
              ? `<div class="invites-empty">${t("common.loading")}</div>`
              : `<table class="members-table">
                  <thead><tr><th>${t("members.table.user")}</th><th>${t("members.table.role")}</th><th></th></tr></thead>
                  <tbody>
                    ${uiContext.state.members
                      .map((m) =>
                        renderMemberRow(m, ws.ownerId, canManageRole, canKick),
                      )
                      .join("")}
                  </tbody>
                </table>`
          }
        </div>
      </div>
    </div>
  `;
}

export function renderMemberRow(
  m: Member,
  ownerId: string,
  canManageRole: boolean,
  canKick: boolean,
  avatar = "",
): string {
  const isOwner = m.userId === ownerId;
  const isSelf = m.userId === uiContext.state.me?.id;
  const isBot = Boolean(m.bot);
  const tint = uiContext.state.wsRoles.find(item => item.code === m.role)?.color;
  const color = tint && /^#[\da-f]{6}$/i.test(tint) ? tint : "var(--text-mute)";
  const showRoleSelect = canManageRole && !isOwner && !isSelf && !isBot;
  const showKick = canKick && !isOwner && !isSelf && !isBot;
  const showCall = !isSelf && !isBot && uiContext.state.callSnapshot === null;
  const name = escapeHtml(m.displayName || m.username);
  const handle = "@" + escapeHtml(m.username);
  return `
    <tr data-member="${escapeHtml(m.userId)}" data-member-role="${escapeHtml(m.role)}">
      <td>
        ${avatar ? `<span class="management-member-avatar" aria-hidden="true">${avatar}</span>` : ""}
        <div class="member-name" ${avatar ? `data-tooltip="${name}"` : ""}>${name}</div>
        <div class="member-sub" ${avatar ? `data-tooltip="${handle}"` : ""}>${handle}</div>
      </td>
      <td>
        ${avatar ? `<span class="ws-member-dot" style="--role-tint:${color}" aria-hidden="true"></span>` : ""}
        ${
          showRoleSelect
            ? `<select class="member-role" data-user-id="${m.userId}" aria-label="${t("members.table.role")} · ${name}">
                ${roleOptions
                  .map(
                    (r) =>
                      `<option value="${r}"${r === m.role ? " selected" : ""}>${escapeHtml(memberRoleLabel(r))}</option>`,
                  )
                  .join("")}
              </select>`
            : `<span class="role-badge role-${escapeHtml(m.role)}">${escapeHtml(memberRoleLabel(m.role))}${avatar && isOwner ? icon("lock", {size: 13}) : ""}</span>`
        }
      </td>
      <td>
        ${!isSelf && !isBot ? `<button class="ghost member-dm" data-user-id="${m.userId}" aria-label="${t("chat.ui.directMessage")}" data-tooltip="${t("chat.ui.directMessage")}">${icon("reply")}</button>` : ""}
        ${showCall ? `<button class="ghost member-call" data-user-id="${m.userId}" aria-label="${t("menu.call")}" data-tooltip="${t("menu.call")}">${icon("phone")}</button>` : ""}
        ${showKick ? `<button class="ghost member-kick" data-user-id="${m.userId}" aria-label="${t("chat.ui.removeMember")}" data-tooltip="${t("chat.ui.removeMember")}">${icon("trash")}</button>` : ""}
      </td>
    </tr>
  `;
}

export function attachDragReorderHandlers(): void {
  // --- Channel drag ---
  uiContext.rootEl
    .querySelectorAll<HTMLLIElement>('[data-ch][draggable="true"]')
    .forEach((li) => {
      bindEvent(
        li,
        "dragstart",
        (e) => {
          const id = li.dataset.ch;
          if (!id) return;
          uiContext._dragKind = "channel";
          uiContext._dragId = id;
          e.dataTransfer?.setData("text/plain", id);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
          li.classList.add("drag-source");
        },
        "bind-421883",
      );
      bindEvent(
        li,
        "dragend",
        () => {
          uiContext._dragKind = null;
          uiContext._dragId = null;
          li.classList.remove("drag-source");
          uiContext.rootEl
            .querySelectorAll(".drop-before, .drop-after")
            .forEach((el) => el.classList.remove("drop-before", "drop-after"));
        },
        "bind-422194",
      );
      bindEvent(
        li,
        "dragover",
        (e) => {
          if (uiContext._dragKind !== "channel") return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          const rect = li.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          li.classList.toggle("drop-after", after);
          li.classList.toggle("drop-before", !after);
        },
        "bind-422459",
      );
      bindEvent(
        li,
        "dragleave",
        (e) => {
          if (e.relatedTarget instanceof Node && li.contains(e.relatedTarget)) return;
          li.classList.remove("drop-before", "drop-after");
        },
        "bind-422848",
      );
      bindEvent(
        li,
        "drop",
        (e) => {
          if (uiContext._dragKind !== "channel" || !uiContext._dragId) return;
          e.preventDefault();
          const targetId = li.dataset.ch;
          const targetCatId = li.dataset.catId || null;
          const rect = li.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          li.classList.remove("drop-before", "drop-after");
          if (targetId && targetId !== uiContext._dragId) {
            void moveChannelTo(uiContext._dragId, targetCatId, targetId, after);
          }
        },
        "bind-422957",
      );
    });

  // --- Drop канала на заголовок категории = переместить канал в начало
  //     этой категории. ---
  uiContext.rootEl
    .querySelectorAll<HTMLDivElement>("[data-cat-drag]")
    .forEach((header) => {
      bindEvent(
        header,
        "dragstart",
        (e) => {
          const id = header.dataset.catDrag;
          if (!id) return;
          uiContext._dragKind = "category";
          uiContext._dragId = id;
          e.dataTransfer?.setData("text/plain", id);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
          header.classList.add("drag-source");
        },
        "bind-423653",
      );
      bindEvent(
        header,
        "dragend",
        () => {
          uiContext._dragKind = null;
          uiContext._dragId = null;
          header.classList.remove("drag-source");
          uiContext.rootEl
            .querySelectorAll(".drop-before, .drop-after")
            .forEach((el) => el.classList.remove("drop-before", "drop-after"));
        },
        "bind-423982",
      );
      bindEvent(
        header,
        "dragover",
        (e) => {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          if (uiContext._dragKind === "channel") {
            // Канал на категорию — подсветим целиком.
            header.classList.add("drop-after");
          } else if (uiContext._dragKind === "category") {
            const rect = header.getBoundingClientRect();
            const after = e.clientY > rect.top + rect.height / 2;
            header.classList.toggle("drop-after", after);
            header.classList.toggle("drop-before", !after);
          }
        },
        "bind-424255",
      );
      bindEvent(
        header,
        "dragleave",
        (e) => {
          if (e.relatedTarget instanceof Node && header.contains(e.relatedTarget)) return;
          header.classList.remove("drop-before", "drop-after");
        },
        "bind-424810",
      );
      bindEvent(
        header,
        "drop",
        (e) => {
          e.preventDefault();
          const targetCatId = header.dataset.catDrag;
          header.classList.remove("drop-before", "drop-after");
          if (!targetCatId || !uiContext._dragId) return;
          if (uiContext._dragKind === "channel") {
            void moveChannelTo(uiContext._dragId, targetCatId, null, false);
          } else if (
            uiContext._dragKind === "category" &&
            uiContext._dragId !== targetCatId
          ) {
            const rect = header.getBoundingClientRect();
            const after = e.clientY > rect.top + rect.height / 2;
            void moveCategoryTo(uiContext._dragId, targetCatId, after);
          }
        },
        "bind-424927",
      );
    });
}

// Input order matches the sidebar. Use the gap between neighbours and only
// renumber the visible group when adjacent integer positions leave no room.
function reorder<T extends { id: string; position: number }>(
  items: T[], moved: T, targetId: string | null, after: boolean,
): Map<string, number> {
  const changes = new Map<string, number>();
  const rest = items.filter(item => item.id !== moved.id);
  const target = targetId === null ? 0 : rest.findIndex(item => item.id === targetId);
  if (target < 0) return changes;
  const index = target + (after ? 1 : 0);
  if (items.indexOf(moved) === index) return changes;
  const left = rest[index - 1]?.position, right = rest[index]?.position;
  const position = left == null ? (right ?? 200) - 100
    : right == null ? left + 100 : Math.floor((left + right) / 2);
  if (position >= -2147483648 && position <= 2147483647 &&
      (left == null || position > left) && (right == null || position < right)) {
    changes.set(moved.id, position);
    return changes;
  }
  rest.splice(index, 0, moved);
  rest.forEach((item, i) => {
    const next = (i + 1) * 100;
    if (item === moved || item.position !== next) changes.set(item.id, next);
  });
  return changes;
}

export async function moveChannelTo(
  channelId: string,
  newCategoryId: string | null,
  beforeChannelId: string | null,
  insertAfter: boolean,
): Promise<void> {
  const { channels } = uiContext.state;
  const ch = channels.find(c => c.id === channelId);
  if (!ch || ch.archivedAt || ch.kind === "thread") return;
  const siblings = channels
    .filter(c => !c.archivedAt && c.kind !== "thread" && (c.categoryId ?? null) === newCategoryId)
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const changes = reorder(siblings, ch, beforeChannelId, insertAfter);
  if (!changes.size) return;
  const crossCategory = (ch.categoryId ?? null) !== newCategoryId;
  uiContext.state.channels = channels.map(c => {
    const position = changes.get(c.id);
    if (position === undefined) return c;
    return c === ch && crossCategory ? { ...c, position, categoryId: newCategoryId } : { ...c, position };
  });
  queueRender("channels");
  for (const [id, position] of changes) {
    // categoryId can change inherited permissions. Omit it for a pure reorder.
    const body = id === channelId && crossCategory
      ? { position, categoryId: newCategoryId ?? "" } : { position };
    try {
      await uiContext.httpClient.patch<Channel>(`/api/v1/channels/${id}`, body);
      changes.delete(id);
    } catch (err) {
      if (uiContext.state.selectedWorkspaceId !== ch.workspaceId) return;
      uiContext.state.channels = uiContext.state.channels.map(current => {
        if (changes.get(current.id) !== current.position) return current;
        const old = channels.find(c => c.id === current.id);
        return old ? { ...current, position: old.position, categoryId: old.categoryId } : current;
      });
      uiContext.state.status = describeError(err);
      queueRender("channels", "status");
      return;
    }
  }
}

export async function moveCategoryTo(
  categoryId: string,
  targetCategoryId: string,
  insertAfter: boolean,
): Promise<void> {
  const cats = [...uiContext.state.categories].sort(compareCategories);
  const moved = cats.find(c => c.id === categoryId);
  if (!moved) return;
  const changes = reorder(cats, moved, targetCategoryId, insertAfter);
  if (!changes.size) return;
  uiContext.state.categories = cats.map(c =>
    changes.has(c.id) ? { ...c, position: changes.get(c.id)! } : c);
  queueRender("channels");
  for (const [id, position] of changes) {
    try {
      await uiContext.httpClient.patch<ChannelCategory>(`/api/v1/categories/${id}`, { position });
      changes.delete(id);
    } catch (err) {
      if (uiContext.state.selectedWorkspaceId !== moved.workspaceId) return;
      uiContext.state.categories = uiContext.state.categories.map(current => {
        if (changes.get(current.id) !== current.position) return current;
        const old = cats.find(c => c.id === current.id);
        return old ? { ...current, position: old.position } : current;
      });
      uiContext.state.status = describeError(err);
      queueRender("channels", "status");
      return;
    }
  }
}
