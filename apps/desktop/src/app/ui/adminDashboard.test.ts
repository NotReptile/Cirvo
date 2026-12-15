import { afterEach, describe, expect, it } from "vitest";
import { getLocale, setLocale } from "../i18n";
import type { ServerMetrics } from "../types";
import { formatBytesLarge, renderServerMetrics } from "./adminDashboard";

const initial = getLocale();
afterEach(() => setLocale(initial));

const sample: ServerMetrics = {
  userCount: 6, bannedUserCount: 0, workspaceCount: 1, channelCount: 8, messageCount: 347,
  activeSessions24h: 2, mediaObjectCount: 2, storageBytes: 0, databaseSizeBytes: 4096,
  storageQuotaBytes: 10000,
};

describe("server dashboard", () => {
  it("uses localized units and distinguishes missing measurements from zero", () => {
    setLocale("ru");
    expect(formatBytesLarge(1536)).toBe("1,5\u00a0КБ");
    expect(formatBytesLarge(0)).toBe("0\u00a0Б");
    expect(formatBytesLarge(undefined)).toBe("—");
    expect(renderServerMetrics(sample)).toContain("Нет данных");
    setLocale("en");
    expect(formatBytesLarge(1536)).toBe("1.5\u00a0KB");
    expect(renderServerMetrics({...sample, musicLibraryBytes: 0})).not.toContain("No data");
  });

  it("does not display a meter for unlimited or non-numeric quotas", () => {
    for (const storageQuotaBytes of [0, -1, NaN, Infinity]) {
      const result = renderServerMetrics({...sample, storageBytes: 123, storageQuotaBytes});
      expect(result).not.toContain('role="meter"');
      expect(result).not.toMatch(/NaN|Infinity|undefined/);
    }
  });

  it.each([
    [0, "normal", "0%"],
    [1, "normal", "&lt; 0.1%"],
    [7990, "normal", "79.9%"],
    [8000, "high", "80%"],
    [9999, "high", "&gt; 99.9%"],
    [10000, "full", "100%"],
    [10001, "full", "&gt; 100%"],
    [12500, "full", "125%"],
  ] as const)("represents %s bytes without masking boundary cases", (storageBytes, state, percentage) => {
    setLocale("en");
    const result = renderServerMetrics({...sample, storageBytes});
    expect(result).toContain(`data-quota="${state}"`);
    expect(result).toContain(`<b>${percentage}</b>`);
  });
});
