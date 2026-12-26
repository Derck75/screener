/* Change du screener : BCE d'abord, Yahoo pour le reste, repli en dernier ; hyperinflation laissee vide. */
for (const c of ["CF_ACCOUNT", "CF_DB", "CF_TOKEN"]) process.env[c] ||= "x";
const V = await import("../src/incr7_valorisation.mjs");
let ko = 0;
const verifier = (c, t) => { console.log(`${c ? "ok" : "KO"} ${t}`); if (!c) ko++; };
const devises = { USD: 1.1, GBP: 0.86, CHF: 0.93, SEK: 11, NOK: 11.7, DKK: 7.46, JPY: 172, PLN: 4.25, CZK: 25, HUF: 385, ISK: 147, KRW: 1580, CAD: 1.58, AUD: 1.66, HKD: 8.5, ZAR: 19.6 };
const xml = `<Cube time='2026-12-24'>${Object.entries(devises).map(([d, v]) => `<Cube currency='${d}' rate='${v}'/>`).join("")}</Cube>`;
const now = Date.now() / 1000;
const monde = (yahoo, bce = true, api = null) => async u => {
  if (V.API_CHANGE.includes(u)) return { ok: !!api, json: async () => api };
  if (u.includes("ecb.europa.eu")) return { ok: bce, text: async () => xml };
  const m = yahoo[/EUR([A-Z]{3})=X/.exec(u)[1]];
  return m ? { ok: true, json: async () => ({ chart: { result: [{ meta: m }] } }) } : { ok: false };
};
const q = (currency, v, t = now) => ({ currency, regularMarketPrice: v, regularMarketTime: t });

let r = await V.tauxChange(["TWD", "CLP", "USD"], monde({ TWD: q("TWD", 35.33), CLP: q("CLP", 1084.6), USD: q("USD", 9) }));
verifier(Math.abs(r.eur.TWD - 1 / 35.33) < 1e-9 && Math.abs(r.eur.CLP - 1 / 1084.6) < 1e-9, "TWD et CLP pris chez Yahoo");
verifier(Math.abs(r.eur.USD - 1 / 1.1) < 1e-9 && !r.parYahoo.includes("USD"), "la BCE prime sur Yahoo");
r = await V.tauxChange(["CLP", "GEL"], monde({ TWD: q("TWD", 3.5), CLP: q("USD", 1084), GEL: q("GEL", 2.77, now - 30 * 86400) }));
verifier(r.eur.TWD === V.EUR_PAR_UNITE_REPLI.TWD, "TWD aberrant refuse : repli garde");
verifier(r.eur.CLP === undefined && r.eur.GEL === undefined && r.muettes.includes("GEL"), "mauvaise devise ou taux perime : rien d'invente");
r = await V.tauxChange([], monde({ USD: q("USD", 1.07) }, false));
verifier(Math.abs(r.eur.USD - 1 / 1.07) < 1e-9 && /repli/.test(r.source), "BCE muette : Yahoo prend le relais");
const jour = new Date().toISOString().slice(0, 10), eurApi = { usd: 1.101, gbp: 0.86, jpy: 172, chf: 0.93, twd: 35.34, cop: 3644 };
r = await V.tauxChange(["TWD", "COP", "USD"], monde({}, true, { date: jour, eur: eurApi }));
verifier(Math.abs(r.eur.TWD - 1 / 35.34) < 1e-9 && r.parApi.includes("COP") && r.eur.USD === 1 / 1.1, "Yahoo muet : currency-api sert TWD et COP, la BCE garde le dollar");
r = await V.tauxChange(["COP"], monde({}, true, { date: jour, eur: { ...eurApi, usd: 1.3 } }));
verifier(r.muettes.includes("COP") && !r.parApi.length, "currency-api dementi par la BCE : refuse en bloc");
r = await V.tauxChange(["COP"], monde({}, true, { date: "2026-01-01", eur: eurApi }));
verifier(r.muettes.includes("COP"), "currency-api perime : refuse");
const ligne = { ticker: "ZZZ", capitalisation: 1e10, fcf_depart: 5e8, dette_nette: 0 };
verifier(/hyperinflation/.test(V.valoriser({ ...ligne, devise_comptes: "ARS" }, { USD: 0.9, ARS: 0.0006 }).n_note), "comptes en ARS : aucun ratio");
process.exit(ko ? 1 : 0);
