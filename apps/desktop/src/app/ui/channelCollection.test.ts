import { describe, expect, it } from "vitest";
import type { AppState, Channel, ChannelCategory } from "../types";
import { compareCategories, insertCreatedCategory, insertCreatedChannel } from "./channelCollection";

const category: ChannelCategory = {
  id: "c", workspaceId: "ws", name: "Игры", position: 2, createdAt: "2026-10-01T10:00:00Z",
};
const channel: Channel = { ...category, id: "v", categoryId: "c", kind: "voice", isPrivate: false };

function collection(): Pick<AppState, "channels" | "categories" | "selectedWorkspaceId"> {
  return { selectedWorkspaceId: "ws", categories: [], channels: [] };
}

describe("workspace channel collection", () => {
  it("keeps local edits, per-user permissions and references on late create responses", () => {
    const state = collection();
    expect(insertCreatedCategory(state, category)).toBe(true);
    expect(insertCreatedChannel(state, channel)).toBe(true);
    state.categories = [{ ...category, name: "Стримы", position: 5 }];
    state.channels = [{ ...channel, categoryId: null, actions: ["channel.view"] }];
    const { categories, channels } = state;
    expect(insertCreatedCategory(state, category)).toBe(false);
    expect(insertCreatedChannel(state, channel)).toBe(false);
    expect(state.categories).toBe(categories);
    expect(state.channels).toBe(channels);
    expect(state.categories[0].name).toBe("Стримы");
    expect(state.channels[0].actions).toEqual(["channel.view"]);
    expect(state.channels[0].categoryId).toBeNull();
  });

  it("ignores another workspace and entries without ids", () => {
    const state = collection();
    for (const invalid of [{ workspaceId: "other" }, { id: "" }]) {
      expect(insertCreatedCategory(state, { ...category, ...invalid })).toBe(false);
      expect(insertCreatedChannel(state, { ...channel, ...invalid })).toBe(false);
    }
    expect(state.categories).toHaveLength(0);
    expect(state.channels).toHaveLength(0);
  });

  it("orders same-name categories by position and then creation time, independent of delivery order", () => {
    const state = collection();
    insertCreatedCategory(state, { ...category, id: "later", createdAt: "2026-10-01T10:00:00.8Z" });
    insertCreatedCategory(state, category);
    insertCreatedCategory(state, { ...category, id: "top", position: 1, createdAt: "2026-10-02T10:00:00Z" });
    expect(state.categories.sort(compareCategories).map(c => c.id)).toEqual(["top", "c", "later"]);
  });
});
