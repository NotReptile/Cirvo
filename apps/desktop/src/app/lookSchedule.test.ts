import { afterEach, describe, expect, it, vi } from "vitest";
import { lookWindow, readSchedule, refreshSchedule, saveSchedule } from "./lookSchedule";
import { getAppearance, selectServerLook, setServerLook, updateAppearance } from "./appearance";
import { readStyle, savedLooks, saveLooks, serverLookKey } from "./styleOptions";

const schedule = { enabled:true, day:"Bloom", night:"Space", dayTime:"08:00", nightTime:"20:00" };
const at = (hours: number, minutes = 0) => new Date(2026, 11, 14, hours, minutes);

function localStore() {
  const values = new Map<string,string>();
  vi.stubGlobal("localStorage", {
    getItem:(k:string)=>values.get(k) ?? null,
    setItem:(k:string,v:string)=>values.set(k,v),
    removeItem:(k:string)=>values.delete(k),
  });
  return values;
}

afterEach(() => {
  selectServerLook("");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("local looks", () => {
  it("handles midnight, swapped start times and exact minute boundaries", () => {
    expect(lookWindow(schedule, at(7,59))).toMatchObject({current:{name:"Space"},delay:60000});
    expect(lookWindow(schedule, at(8)).current.name).toBe("Bloom");
    expect(lookWindow(schedule, at(20)).current.name).toBe("Space");
    expect(lookWindow({...schedule,dayTime:"23:00"}, at(0)).current.name).toBe("Bloom");
  });

  it("does not export or persist query strings, userinfo, or fragments as server selectors", () => {
    expect(serverLookKey("https://name@Example.com:8443/chat?query#here")).toBe("cirvo:server-look:v1:https://example.com:8443");
    expect(serverLookKey("bad")).toBeUndefined();
  });

  it("keeps local edits through focus, switches only at a boundary, and respects a server override", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(19,59));
    const store = localStore();
    selectServerLook("https://a.example.com");
    saveLooks([
      {name:"Bloom",style:readStyle({theme:"sakura"}),useThemeWallpaper:false},
      {name:"Space",style:readStyle({theme:"singularity"}),useThemeWallpaper:true},
    ]);
    for (const invalid of [{dayTime:"47:00"}, {nightTime:"08:00"}, {night:"Bloom"}, {night:"missing"}]) {
      expect(saveSchedule({...schedule,...invalid})).toBe(false);
    }
    expect(saveSchedule(schedule)).toBe(true);
    expect(getAppearance()).toMatchObject({theme:"sakura",useThemeWallpaper:false});
    updateAppearance({messageGap:16});
    expect(refreshSchedule()).toBe(false);
    expect(getAppearance().messageGap).toBe(16);
    vi.advanceTimersByTime(60000);
    expect(getAppearance()).toMatchObject({theme:"singularity",useThemeWallpaper:true});
    expect(setServerLook(true)).toBe(true);
    updateAppearance({theme:"storm",reduceMotion:true});
    expect(JSON.parse(store.get("cirvo:appearance")!)).toMatchObject({theme:"singularity",reduceMotion:true});
    vi.advanceTimersByTime(12*3600*1000);
    expect(getAppearance().theme).toBe("storm");
    selectServerLook("https://b.example.com");
    refreshSchedule();
    expect(getAppearance().theme).toBe("sakura");
    selectServerLook("https://a.example.com");
    expect(getAppearance().theme).toBe("storm");
    expect(setServerLook(false)).toBe(true);
    expect(getAppearance().theme).toBe("sakura");
    saveLooks([]);
    expect(readSchedule(savedLooks()).enabled).toBe(false);
    expect(refreshSchedule()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
