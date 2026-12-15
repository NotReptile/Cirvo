import { afterEach, describe, expect, it, vi } from "vitest";
import { chatSizes, exportStyle, importStyle, maxLooks, onAccent, readStyle, savedLooks, saveLooks, scenes, themes } from "./styleOptions";

afterEach(() => vi.unstubAllGlobals());

describe("portable appearance styles", () => {
  it("keeps all built-in choices distinct and fills older compact settings without overriding explicit sizes", () => {
    expect(scenes.length).toBeGreaterThanOrEqual(10);
    expect(new Set(themes).size).toBe(themes.length);
    expect(readStyle().theme).toBe("horizon");
    for (const theme of themes) expect(readStyle({theme}).theme).toBe(theme);
    expect(readStyle({density:"compact",theme:"prism"})).toMatchObject({...chatSizes.compact,theme:"prism"});
    expect(readStyle({density:"compact",messageSize:14,avatarSize:40})).toMatchObject({messageSize:14,avatarSize:40});
  });

  it("never exports user media, animation or connection preferences", () => {
    const source = { ...readStyle(), theme:"moonlight" as const, panelOpacity:32, accent:"#e56699",
      voiceTile:"banner" as const, wallpaper:"personal_file", server:"personal_url", gifAvatars:"always", reduceMotion:false };
    const text = exportStyle(source);
    expect(text).not.toMatch(/personal|gifAvatars|reduceMotion|useThemeWallpaper|voiceTile/);
    expect(importStyle(JSON.stringify({version:1, style:{...readStyle(source), voiceTile:"banner"}}))).toEqual(readStyle(source));
    expect(importStyle(text)).toEqual(readStyle(source));
  });

  it("rejects malformed, oversize or injected input before applying any values", () => {
    for (const bad of [null, {}, "bad", {density:"never"}, {theme:"unknown"}, {accent:"#abc"},
      {stroke:"url(https://example.com/image)"}, {glassBlur:33}, {wallpaperX:.25}, {reduceMotion:true},
      {voiceTile:"custom"}, {toString:"x"}, JSON.parse('{"__proto__":{"accent":"x"}}')]) {
      const style = bad && typeof bad === "object" && Object.keys(bad).length ? {...readStyle(),...bad} : bad;
      expect(importStyle(JSON.stringify({version:1,style}))).toBeUndefined();
    }
    expect(importStyle("malformed")).toBeUndefined();
    expect(importStyle(" ".repeat(10001)+exportStyle(readStyle()))).toBeUndefined();
    expect(importStyle(JSON.stringify({version:9,style:readStyle()}))).toBeUndefined();
  });

  it("only keeps valid local looks, honours the limit and tolerates unavailable storage", () => {
    const saved = new Map<string,string>();
    vi.stubGlobal("localStorage", {getItem:(k:string)=>saved.get(k),setItem:(k:string,v:string)=>saved.set(k,v)});
    const look = {name:"Dusk",style:readStyle({theme:"eclipse"})};
    expect(saveLooks([look])).toBe(true);
    expect(savedLooks()).toEqual([look]);
    expect(saveLooks(Array.from({length:maxLooks+1},()=>look))).toBe(false);
    expect(savedLooks()).toEqual([look]);
    saved.set("cirvo:looks:v1",JSON.stringify([{},null,look,{...look,name:"   "}]));
    expect(savedLooks()).toEqual([look]);
    vi.stubGlobal("localStorage",undefined);
    expect(savedLooks()).toEqual([]);
    expect(saveLooks([look])).toBe(false);
  });

  it("uses the saved panel opacity for each area until changed", () => {
    expect(readStyle({panelOpacity:38})).toMatchObject({navOpacity:38,chatOpacity:38,borderWidth:1});
    expect(readStyle({panelOpacity:38,navOpacity:56,chatOpacity:81})).toMatchObject({navOpacity:56,chatOpacity:81});
    expect(readStyle({panelOpacity:5,chatOpacity:500,navOpacity:null})).toMatchObject({navOpacity:25,chatOpacity:100});
  });

  it("uses contrasting action text for very bright and dark accents", () => {
    expect(onAccent("#ffffbb")).toBe("#0a0c11");
    expect(onAccent("#001122")).toBe("#fff");
  });
});
