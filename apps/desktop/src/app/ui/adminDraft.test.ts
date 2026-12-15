import { describe, expect, it } from "vitest";
import { botFields, limitChanges, limitFields, newAdminState, pendingAdminChanges } from "./adminDraft";

const limits = {
  maxUsers: 50, maxWorkspaces: 1, maxChannelsPerWorkspace: 30, maxMessageBytes: 12000,
  maxAttachmentBytes: 1_000_000, storageQuotaBytes: 1024, messageRetentionDays: 0,
  registrationOpen: true, updatedAt: "",
};

describe("admin settings draft", () => {
  it("keeps precise byte counts and distinguishes small quotas from unlimited", () => {
    const fields = limitFields(limits);
    expect(Number(fields.storageQuotaMb)).toBeGreaterThan(0);
    expect(fields.maxAttachmentMb).toBe("0.95");
    expect(limitChanges(limits, fields)).toEqual({ patch: {}, invalid: [] });
    expect(limitChanges(limits, { ...fields, storageQuotaMb: "0" }).patch).toEqual({ storageQuotaBytes: 0 });
    expect(limitChanges(limits, { ...fields, maxAttachmentMb: "1,5" }).patch).toEqual({ maxAttachmentBytes: 1572864 });
    expect(limitChanges(limits, { ...fields, maxUsers: "", storageQuotaMb: "1e-10" }).invalid)
      .toEqual(["maxUsers", "storageQuotaMb"]);
  });

  it("does not inject new music preferences into a legacy server request", () => {
    const a = newAdminState();
    a.bots = { assistantEnabled: false, assistantEndpoint: "", assistantModel: "", musicEnabled: true,
      musicCatalogUrl: "", musicLibraryFolder: "Audio" };
    a.botsDraft = botFields(a.bots, "");
    expect(pendingAdminChanges(a).dirty).toBe(false);
    a.botsDraft.musicEnabled = false;
    const { bots } = pendingAdminChanges(a);
    expect(bots?.musicEnabled).toBe(false);
    expect(bots).not.toHaveProperty("musicBotName");
    expect(bots).not.toHaveProperty("musicBotBanner");
    expect(bots).not.toHaveProperty("musicShowUploader");
    expect(bots).not.toHaveProperty("musicAutoSave");
  });

  it("only sends the edited artwork on an instance supporting music banners", () => {
    const a = newAdminState();
    a.bots = { assistantEnabled: false, assistantEndpoint: "", assistantModel: "", musicEnabled: true,
      musicCatalogUrl: "", musicLibraryFolder: "Audio", musicBotBanner: "orbit" };
    a.botsDraft = botFields(a.bots, "");
    expect(a.botsDraft.musicBotBanner).toBe("orbit");
    expect(pendingAdminChanges(a).dirty).toBe(false);
    a.botsDraft.musicBotBanner = "spectrum";
    expect(pendingAdminChanges(a).bots?.musicBotBanner).toBe("spectrum");
    expect(a.bots.musicBotBanner).toBe("orbit");
  });
});
