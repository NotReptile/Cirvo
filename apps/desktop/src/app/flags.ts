import type { Locale } from "./i18n";

// Only rectangular flags are used. Keep their images out of the startup CSS.
const assets = import.meta.glob<string>("@cirvo-flags/[a-z][a-z].svg", {
  eager: true, import: "default", query: "?no-inline",
});
const flags = new Map(Object.entries(assets).flatMap(([path,url]) => {
  const region = /\/([a-z]{2})\.svg$/.exec(path)?.[1];
  return region ? [[region,url] as const] : [];
}));

export function countryFlags(locale: Locale): [string, string][] {
  const names = new Intl.DisplayNames([locale], {type: "region"});
  return Array.from(flags.keys())
    .filter(code => code !== "xx")
    .map((region): [string, string] => {
      const code = region.toUpperCase();
      const flag = String.fromCodePoint(...Array.from(code, c => 0x1f1e6 + c.charCodeAt(0) - 65));
      return [flag, `${names.of(code) || code} · ${code}`];
    })
    .sort((a, b) => a[1].localeCompare(b[1], locale));
}

export function flagMarkup(flag: string): string {
  if (!/^\p{Regional_Indicator}{2}$/u.test(flag)) return flag;
  const code = Array.from(flag, c => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 97)).join("");
  const url = flags.get(code);
  return url ? `<span class="fi fi-${code}" style="background-image:url('${url}')" role="img" aria-label="${flag}"></span>` : flag;
}
