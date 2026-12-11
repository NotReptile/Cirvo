import countries from "flag-icons/country.json";
import "flag-icons/css/flag-icons.min.css";

import type { Locale } from "./i18n";
const countryCodes = new Set(countries.map(country => country.code));

export function countryFlags(locale: Locale): [string, string][] {
  const names = new Intl.DisplayNames([locale], {type: "region"});
  return countries
    .filter(country => /^[a-z]{2}$/.test(country.code) && country.code !== "xx")
    .map((country): [string, string] => {
      const code = country.code.toUpperCase();
      const flag = String.fromCodePoint(...Array.from(code, c => 0x1f1e6 + c.charCodeAt(0) - 65));
      return [flag, `${names.of(code) || country.name} · ${code}`];
    })
    .sort((a, b) => a[1].localeCompare(b[1], locale));
}

export function flagMarkup(flag: string): string {
  const code = Array.from(flag, c => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 97)).join("");
  return countryCodes.has(code) ? `<span class="fi fi-${code}" role="img" aria-label="${flag}"></span>` : flag;
}
