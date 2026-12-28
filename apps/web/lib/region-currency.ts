const CURRENCY_BY_COUNTRY: Record<string, string> = {
  IN: "INR",
  US: "USD",
  GB: "GBP",
  CA: "CAD",
  AU: "AUD",
  NZ: "NZD",
  SG: "SGD",
  AE: "AED",
  SA: "SAR",
  JP: "JPY",
  KE: "KES",
  BR: "BRL",
  MX: "MXN",
  CH: "CHF",
  SE: "SEK",
  NO: "NOK",
  DK: "DKK",
  PL: "PLN",
};

const EURO_COUNTRIES = new Set(
  "AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK".split(" "),
);

export function suggestRegion(languages?: readonly string[]): string {
  const list = languages ?? [];
  for (const lang of list) {
    const parts = lang.replace("_", "-").split("-");
    const region = parts.find((p) => p.length === 2 && p === p.toUpperCase());
    if (region) return region;
  }
  return "IN";
}

export function suggestCurrency(country: string): string {
  const code = country.toUpperCase();
  if (CURRENCY_BY_COUNTRY[code]) return CURRENCY_BY_COUNTRY[code];
  if (EURO_COUNTRIES.has(code)) return "EUR";
  return "USD";
}
