/* INCREMENT 7 — Valorisation : ratios de prix calcules par le NOYAU du worker.
 *
 * POURQUOI UN ETAGE A PART (audit C2, M1). La « croissance exigee par le
 * prix » etait un Gordon perpetuel resolu en Python : g = (r - y) / (1 + y).
 * Microsoft y exigeait 9,5 %/an quand `dcf(MSFT, taux:11.5)` donne N = 25,3 %
 * sur dix ans puis 2,5 % — et la bande verte « prix <= 80 % du realise »
 * passait la ou le cadre colore rouge. L'ecart grandit avec le multiple, donc
 * precisement sur les compounders.
 * Ici, N est calcule par le MEME moteur que `dcf` : `croissanceImplicite`,
 * au taux-obstacle de l'enveloppe — 10 % PEA, 11,5 % CTO —, sur la valeur
 * d'entreprise (capitalisation + dette nette).
 * 08/12/2026 — MOTEUR DU SERVEUR w319 (noyau regenere ; il datait de w178) :
 * trois etages comme `dcf` depuis w307 — cinq ans a la croissance, fondu de
 * cinq ans vers 2,5 %, puis valeur terminale a RONIC = WACC sur le NOPAT du
 * dernier exercice, le flux restant le plancher (w308, w318). L'ancien moteur
 * (dix ans puis Gordon a 2,5 %) exigeait pour le meme prix une croissance
 * plus basse : la bande verte retenait environ un quart de societes que
 * l'analyse aurait colorees autrement.
 *
 * CE QUI N'EST PAS LE SERVEUR, ET SE DIT : le FCF de depart est le plus bas du
 * dernier exercice et de la mediane des trois derniers (pas de TTM ici), et la
 * dette nette est celle du dernier exercice clos. Les chiffres restent donc
 * voisins de `dcf`, pas identiques ; seule l'analyse fait autorite.
 *
 * DEVISES : un flux se rapporte a une capitalisation DANS SA DEVISE. Equinor
 * publie en dollars et cote en couronnes : la capitalisation est convertie au
 * cours de reference BCE du jour avant tout ratio.
 */
import { croissanceImplicite, valeurDCF, cheminCroissance, TERMINAL_G, NOYAU_SOURCE } from './noyau.js';

const { CF_ACCOUNT, CF_DB, CF_TOKEN } = process.env;
const URL_D1 = `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/d1/database/${CF_DB}/query`;
const RUN_TS = new Date().toISOString().slice(0, 19) + "Z";
/* Années à la croissance avant le fondu : la valeur par défaut de `dcf` (w307). Le fondu (FV_FONDU, 5 ans) est
   celui du noyau ; il ne se règle pas ici. */
const ANNEES = 5;
const OBSTACLE = { pea: 0.10, cto: 0.115 };
const EPV_INVRAISEMBLABLE = 5;
/* JUSTE VALEUR RAPIDE (22/11/2026). Le screener ne donnait aucune fair value :
   des ratios (N, EPV/cours) qui « veulent tout et rien dire » pour décider
   d'ouvrir un dossier. Ici, une seule valeur, simple et explicable, par le
   MÊME moteur DCF que le serveur : le FCF de départ croît à 80 % de la
   croissance démontrée (plafonnée à 15 %/an) pendant cinq ans, puis ralentit
   en cinq ans vers 2,5 %, et la valeur terminale est prise à RONIC = WACC
   (NOPAT du dernier exercice, le flux en plancher) — actualisé au taux-obstacle
   de l'enveloppe (10 % PEA, 11,5 % CTO), moins la dette nette. 80 % : c'est la frontière de la bande verte du cadre (N ≤ 80 %
   du réalisé) — une décote positive dit donc « le prix exige moins que 80 % de
   ce que la société a déjà fait ». Elle trie et alerte ; l'analyse (dossier,
   moat, fv blended) reste seule à décider. « partielle » quand une prémisse
   manque (croissance non démontrée, base contestable, historique court,
   devise supposée, croissance plafonnée) : affichée en orange, jamais en vert. */
export const FV_PART = 0.8, FV_G_MAX = 15;
/* VOIE CROISSANCE (22/11/2026). Le DCF sur le FCF regarde en arrière et ne
   voit pas une société dont le FCF est encore faible ou négatif parce qu'elle
   investit pour croître. Pour les sociétés en FORTE CROISSANCE (CA +12 %/an ou
   plus, sur 5 ans), une seconde valeur part du CHIFFRE D'AFFAIRES : il croît à
   80 % de son rythme démontré (plafond 30 %) cinq ans, puis ralentit en cinq
   ans vers 2,5 % — le chemin de `dcf` ; la marge de FCF passe de l'actuelle
   à la MEILLEURE marge déjà réalisée sur six exercices (bornée 5-30 %) ; même
   actualisation, même dette nette. Ce n'est pas une prévision d'analystes :
   c'est la trajectoire que la société a déjà montrée, prolongée en ralentissant.
   VALEUR RETENUE : forte croissance → moyenne des deux voies (ou la voie
   croissance seule si le FCF est négatif, alors « partielle ») ; sinon le DCF.
   L'EPV (sans croissance) reste un plancher affiché à part, jamais moyenné.
   BANQUES ET ASSUREURS : exclus en amont (profils « financier » et « float ») —
   le FCF n'y a pas de sens ; ici une garde de plus, sans valeur inventée. */
export const FORTE_CROISSANCE = 12, CA_G_MAX = 30, MARGE_MIN = 5, MARGE_MAX = 30;
/* BASE NORMALISÉE (23/11/2026). Le FCF d'une seule année se fait piéger par
   le cycle (pic de marge, creux d'investissement). La juste valeur part donc
   de la marge de FCF MÉDIANE des cinq derniers exercices — ou de ceux qui
   existent, sans bloquer — appliquée au dernier CA, nette de la rémunération
   en actions quand elle est publiée (un coût réel payé en dilution). N et la
   bande restent sur la base alignée sur le serveur.
   VOIE CROISSANCE CONDITIONNÉE À LA RENTABILITÉ : une croissance qui rapporte
   moins que le taux exigé détruit de la valeur ; elle n'est prolongée que si
   le ROIC médian (organique chez un acquéreur, le goodwill pénalisant sinon à
   tort) atteint le taux-obstacle. */
export const MARGE_ANS = 5;
function mediane(liste) { const b = [...liste].sort((x, y) => x - y), n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : null; }
/* 08/12/2026 — même chemin que `dcf` (cinq ans à g0, fondu de cinq ans) et même terminal : à RONIC = WACC la
   croissance au-delà de l'horizon ne crée plus de valeur, donc FCF(T+1) ÷ r et non plus un Gordon à 2,5 %. */
export function valeurCroissance(ca0, marge0, margeCible, g0, r, gt = TERMINAL_G, n = ANNEES) {
  if (!(ca0 > 0) || !(r > gt)) return null;
  const ch = cheminCroissance(g0, gt, n), T = ch.length;
  let ca = ca0, vp = 0, fcf = 0;
  for (let t = 1; t <= T; t++) {
    ca *= 1 + ch[t - 1];
    const m = marge0 + (margeCible - marge0) * t / T;
    fcf = ca * m;
    vp += fcf / Math.pow(1 + r, t);
  }
  return vp + fcf * (1 + gt) / r / Math.pow(1 + r, T);
}
// Ecart, en points de croissance annuelle, au-dela duquel un FCF « croit
// nettement plus vite » que le CA et l EBIT (§11 du cadre).
export const ECART_FCF = 10;
const UA_YAHOO = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
/* Comptes en monnaie hyperinflationniste (IAS 29) : la hausse du chiffre d'affaires y est surtout celle
   des prix. Un taux du jour convertirait le niveau, pas la croissance : laisse vide plutot que faux. */
export const HYPERINFLATION = new Set(["ARS", "TRY"]);
export const BCE = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

// Euros par unite — REPLI seulement, quand la BCE ne cote pas la devise
// (TWD) et que Yahoo se tait aussi. Ordre de grandeur : il classe et convertit a
// quelques pour cent pres, jamais il ne valorise au centime.
export const EUR_PAR_UNITE_REPLI = { EUR: 1, USD: 0.92, GBP: 1.17, CHF: 1.07, SEK: 0.090,
  NOK: 0.085, DKK: 0.134, JPY: 0.0058, PLN: 0.235, CZK: 0.040, HUF: 0.0026, ISK: 0.0068,
  KRW: 0.00063, TWD: 0.027, CAD: 0.63, AUD: 0.60, HKD: 0.118, ZAR: 0.051 };

// Devise de COTATION par place (suffixe Yahoo).
export const DEVISE_PLACE = { "": "USD", ".L": "GBP", ".SW": "CHF", ".ST": "SEK", ".CO": "DKK",
  ".OL": "NOK", ".IC": "ISK", ".WA": "PLN", ".PR": "CZK", ".BD": "HUF", ".T": "JPY",
  ".KS": "KRW", ".TW": "TWD", ".TO": "CAD", ".AX": "AUD", ".HK": "HKD", ".JO": "ZAR" };
export const devisePlace = t => DEVISE_PLACE[t.includes(".") ? "." + t.split(".").pop() : ""] || "EUR";

const S = { compteurs: {}, erreurs: {} };
const compte = (k, n = 1) => { S.compteurs[k] = (S.compteurs[k] || 0) + n; };
const erreur = (c, ex) => { const e = S.erreurs[c] ||= { n: 0, exemple: null };
  e.n++; if (!e.exemple && ex) e.exemple = String(ex).slice(0, 120); };

async function d1(sql, params = []) {
  const r = await fetch(URL_D1, { method: "POST",
    headers: { Authorization: `Bearer ${CF_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql, params }) });
  const j = await r.json().catch(() => null);
  if (!j?.success) {
    const err = JSON.stringify(j?.errors || r.status).slice(0, 300);
    console.log("ECHEC D1 : " + err);
    await journal("PANNE", 0, "ROUGE", "erreur D1 : " + err);
    process.exit(1);
  }
  return j.result;
}

async function journal(statut, lignes, canari, message) {
  await fetch(URL_D1, { method: "POST",
    headers: { Authorization: `Bearer ${CF_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql: "INSERT INTO runs (debut, fin, etape, statut, lignes_ecrites, canari, message, detail)"
      + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      params: [RUN_TS, new Date().toISOString().slice(0, 19) + "Z", "incr7_valorisation", statut, lignes,
        canari, String(message).slice(0, 400), JSON.stringify(S)] }) }).catch(() => {});
}

async function migrer(table, colonnes) {
  const presentes = new Set((await d1(`PRAGMA table_info(${table})`))[0].results.map(l => l.name));
  for (const [nom, typ] of Object.entries(colonnes))
    if (!presentes.has(nom)) { await d1(`ALTER TABLE ${table} ADD COLUMN ${nom} ${typ}`); console.log(`  migration ${table} : ${nom}`); }
}

/* Euros par unite de devise. La BCE d'abord, puis currency-api et Yahoo pour les devises qu'elle ne cote pas
   (TWD : 496 societes au 25/12/2026, restees sur un taux ecrit a la main ; CLP, COP, PEN, KZT, GEL...).
   26/12/2026 — Yahoo refuse les machines de GitHub : 11 devises sans taux au premier passage. currency-api
   (fichier quotidien, gratuit, sans cle) passe donc avant lui, controle sur les devises que la BCE cote aussi.
   Le repli interne ne sert plus que si les trois se taisent. `demandees` : devises presentes en base. */
export async function tauxChange(demandees = [], lire = fetch) {
  const eur = { ...EUR_PAR_UNITE_REPLI }, lues = new Set(["EUR"]);
  let source = "repli interne (BCE injoignable)";
  try {
    const r = await lire(BCE);
    if (r.ok) {
      const x = await r.text();
      let n = 0;
      for (const m of x.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
        const v = Number(m[2]);
        if (v > 0) { eur[m[1]] = 1 / v; lues.add(m[1]); n++; }
      }
      const date = (/time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(x) || [])[1];
      if (n >= 10) source = `BCE du ${date || "?"} (${n} devises)`;
    }
  } catch { /* repli */ }
  const parYahoo = [], parApi = [], muettes = [];
  const api = await tauxApi(lues.size > 1 ? eur : null, lire);
  for (const d of new Set([...Object.keys(EUR_PAR_UNITE_REPLI), ...demandees])) {
    if (lues.has(d) || !/^[A-Z]{3}$/.test(d)) continue;
    // Un taux a plus de 35 % du repli est une erreur de cotation, pas un mouvement de change.
    const plausible = v => v > 0 && (!EUR_PAR_UNITE_REPLI[d] || Math.abs(v / EUR_PAR_UNITE_REPLI[d] - 1) <= 0.35);
    if (plausible(api[d])) { eur[d] = api[d]; parApi.push(d); continue; }
    const v = await tauxYahoo(d, lire);
    if (plausible(v)) { eur[d] = v; parYahoo.push(d); }
    else muettes.push(d);
  }
  return { eur, source, parApi, parYahoo, muettes };
}

/* currency-api, un seul fichier pour toutes les devises. Refuse en bloc s'il a plus de sept jours, ou s'il
   s'ecarte de plus de 2 % de la BCE sur l'une des quatre grandes devises. BCE muette : juge au seul repli. */
export const API_CHANGE = ["https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.json",
  "https://latest.currency-api.pages.dev/v1/currencies/eur.json"];
async function tauxApi(bce, lire) {
  for (const url of API_CHANGE) {
    try {
      const r = await lire(url, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const j = await r.json();
      if (!(Date.now() - Date.parse(j?.date) < 7 * 86400e3)) continue;
      const taux = {};
      for (const [d, v] of Object.entries(j.eur || {})) if (Number(v) > 0) taux[d.toUpperCase()] = 1 / Number(v);
      const temoins = ["USD", "GBP", "JPY", "CHF"];
      if (temoins.some(d => !taux[d] || (bce && Math.abs(taux[d] / bce[d] - 1) > 0.02))) continue;
      return taux;
    } catch { /* adresse suivante */ }
  }
  return {};
}

/* Un taux de moins de sept jours, dans la devise demandee, ou rien. */
async function tauxYahoo(d, lire) {
  for (const hote of ["query1", "query2"]) {
    try {
      const r = await lire(`https://${hote}.finance.yahoo.com/v8/finance/chart/EUR${d}=X?range=5d&interval=1d`,
        { headers: { "User-Agent": UA_YAHOO, Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) continue;
      const m = (await r.json())?.chart?.result?.[0]?.meta;
      const v = Number(m?.regularMarketPrice), age = Date.now() / 1000 - Number(m?.regularMarketTime);
      if (v > 0 && m.currency === d && age < 7 * 86400) return 1 / v;
    } catch { /* hote suivant */ }
  }
  return null;
}

const nb = v => (v === null || v === undefined || !Number.isFinite(Number(v))) ? "NULL" : String(Math.round(Number(v) * 1e6) / 1e6);
const tx = v => (v === null || v === undefined) ? "NULL" : "'" + String(v).slice(0, 120).replaceAll("'", "''") + "'";

/* Le calcul pur, testable sans base. `l` porte les colonnes lues. */
export function valoriser(l, eur, cpt) {
  const o = { croissance_implicite: null, taux_obstacle: null, n_ratio: null, bande_n: null, n_note: null,
    epv_sur_cours: null, eva_sur_cours: null, concordance: null, part_tresorerie: null,
    fcf_yield: null, per_courant: null, capi_eur: null, devise_ecart: null,
    fv_sur_cours: null, fv_g: null, fv_fiabilite: null, fv_note: null,
    fv_dcf_sur_cours: null, fv_croissance_sur_cours: null, fv_methode: null, forte_croissance: null, fv_base: null };
  if (["financier", "float"].includes(String(l.profil_type || ""))) { o.n_note = "banque ou assureur : FCF sans objet, aucune juste valeur"; return o; }
  const devC = devisePlace(l.ticker);
  const devF = l.devise_comptes || (l.ticker.includes(".") ? null : "USD");
  const capiC = Number(l.capitalisation);
  if (!(capiC > 0)) { o.n_note = "capitalisation indisponible"; return o; }
  const eC = eur[devC], eF = devF ? eur[devF] : eC;
  if (!(eC > 0) || !(eF > 0)) { o.n_note = `devise sans taux (${devC}/${devF})`; return o; }
  o.capi_eur = capiC * eC;
  if (Number(l.dette_douteuse) === 1) { o.n_note = "dette incomplète au dépôt SEC : les intérêts payés la démentent, aucun ratio"; return o; }
  if (HYPERINFLATION.has(devF)) { o.n_note = `comptes en ${devF}, hyperinflation : croissance non mesurable`; return o; }
  // Capitalisation exprimee dans la devise des COMPTES.
  const capi = devF && devF !== devC ? capiC * eC / eF : capiC;
  o.devise_ecart = !devF ? "devise des comptes supposée égale à la cotation" : (devF !== devC ? `${devF}/${devC}` : null);

  const pea = Number(l.eligible_pea) === 1;
  const r = pea ? OBSTACLE.pea : OBSTACLE.cto;
  o.taux_obstacle = r * 100;
  const dn = Number.isFinite(Number(l.dette_nette)) && l.dette_nette !== null ? Number(l.dette_nette) : 0;
  const fcf0 = Number(l.fcf_depart);
  const nopat0 = Number(l.nopat_dernier) > 0 ? Number(l.nopat_dernier) : null;   // terminal à RONIC = WACC (w308)
  const ve = capi + dn;
  if (!(fcf0 > 0)) o.n_note = "FCF de départ négatif ou absent — N non calculable (le serveur basculerait en BPA)";
  else if (!(ve > 0)) o.n_note = "trésorerie nette supérieure à la capitalisation — N non calculable";
  else {
    const g = croissanceImplicite(ve, fcf0, r, TERMINAL_G, ANNEES, nopat0);
    if (g && Number.isFinite(g.g)) {
      o.croissance_implicite = g.g * 100;
      if (g.horsBornes) o.n_note = `N ${g.horsBornes} — valeur plafonnée`;
    }
  }
  const gd = Number(l.croissance_demontree);
  if (o.croissance_implicite !== null && l.croissance_demontree !== null && gd > 0) {
    o.n_ratio = o.croissance_implicite / gd;
    // Bandes du cadre (§11-d), par PLAUSIBILITE : N rapporte a la croissance
    // demontree, le plus bas des fenetres.
    o.bande_n = o.n_ratio <= 0.80 ? "vert" : o.n_ratio <= 1.00 ? "orange" : o.n_ratio <= 1.20 ? "jaune" : "rouge";
  } else if (o.croissance_implicite !== null && l.croissance_demontree !== null) {
    o.bande_n = o.croissance_implicite <= gd ? "vert" : "rouge";   // croissance demontree nulle ou negative
  }

  // RESERVE (§11) : une croissance demontree portee par un FCF qui diverge du
  // CA et de l'EBIT, ou partie d'une annee en creux, ne peut pas fonder une
  // bande favorable. Le rouge reste rouge — un denominateur flatteur qui
  // donne encore rouge est un rouge solide ; les autres bandes passent en
  // « reserve », la bande qu'elles auraient eue restant ecrite dans la note.
  // Le chiffre n'est jamais corrige : le cadre refuse un niveau, il n'en
  // fabrique pas un autre.
  if (o.bande_n && o.bande_n !== "rouge") {
    const div = Number(l.fcf_divergence);
    const motifs = [];
    if (l.fcf_divergence !== null && l.fcf_divergence !== undefined && div > ECART_FCF)
      motifs.push(`FCF +${div.toFixed(0)} pts au-dessus du CA et de l'EBIT (BFR ou capex)`);
    if (Number(l.base_creux) === 1) motifs.push("année de départ en creux");
    if (motifs.length) {
      o.n_note = (o.n_note ? o.n_note + " · " : "") + `base contestable : ${motifs.join(", ")} — bande ${o.bande_n} non retenue`;
      o.bande_n = "reserve";
    }
  }

  if (Number.isFinite(Number(l.epv_capitaux)) && l.epv_capitaux !== null) {
    const e = Number(l.epv_capitaux) / capi;
    if (e > EPV_INVRAISEMBLABLE) o.n_note = (o.n_note ? o.n_note + " · " : "") + `EPV/cours ${e.toFixed(1)} invraisemblable, écartée`;
    else o.epv_sur_cours = e;
  }
  if (Number.isFinite(Number(l.eva_capitaux)) && l.eva_capitaux !== null) o.eva_sur_cours = Number(l.eva_capitaux) / capi;
  if (o.epv_sur_cours !== null && o.eva_sur_cours !== null) o.concordance = Math.min(o.epv_sur_cours, o.eva_sur_cours);
  // ---- juste valeur rapide ----
  const base = [];
  let fcfB = fcf0;
  const marges = cpt && Array.isArray(cpt.marges) ? cpt.marges.slice(-MARGE_ANS) : [];
  if (marges.length && cpt.ca > 0) {
    const fN = mediane(marges) * cpt.ca;
    if (Number.isFinite(fN)) { fcfB = fN; base.push(`marge FCF médiane ${marges.length} ex.`); if (cpt.sbcN > 0) base.push("SBC déduite"); }
  }
  if (fcfB > 0) {
    const motifs = [];
    if (marges.length && marges.length < 3) motifs.push(`marge sur ${marges.length} exercice${marges.length > 1 ? "s" : ""}`);
    let g = 0;
    if (l.croissance_demontree === null || l.croissance_demontree === undefined || !Number.isFinite(gd)) motifs.push("croissance non démontrée");
    else if (gd <= 0) motifs.push("croissance démontrée nulle ou négative");
    else { g = Math.min(gd * FV_PART, FV_G_MAX); if (gd * FV_PART > FV_G_MAX) motifs.push(`croissance plafonnée à ${FV_G_MAX} %`); }
    if (o.bande_n === "reserve") motifs.push("base contestable");
    if (Number.isFinite(Number(l.n_ex_total)) && Number(l.n_ex_total) < 8) motifs.push("historique court");
    if (o.devise_ecart && !o.devise_ecart.includes("/")) motifs.push("devise supposée");
    const ve = valeurDCF(fcfB, g / 100, r, TERMINAL_G, ANNEES, nopat0);
    if (Number.isFinite(ve) && ve - dn > 0) {
      o.fv_sur_cours = (ve - dn) / capi;
      o.fv_g = g;
      o.fv_fiabilite = motifs.length ? "partielle" : "complete";
      o.fv_note = motifs.length ? motifs.join(", ") : null;
    }
  }
  // ---- voie croissance et valeur retenue ----
  o.fv_dcf_sur_cours = o.fv_sur_cours;
  const gca = Number.isFinite(Number(l.ca_cagr5)) && l.ca_cagr5 !== null ? Number(l.ca_cagr5) : Number(l.ca_cagr);
  o.forte_croissance = Number.isFinite(gca) && gca >= FORTE_CROISSANCE ? 1 : 0;
  const roicM = Number.isFinite(Number(l.roic_median)) && l.roic_median !== null ? Number(l.roic_median) : null;
  const roicO = Number(l.biais_acquereur) === 1 && Number.isFinite(Number(l.roic_organique)) && l.roic_organique !== null ? Number(l.roic_organique) : null;
  const roic = roicO !== null && (roicM === null || roicO > roicM) ? roicO : roicM;
  const rentable = roic !== null && roic >= r * 100;
  if (o.forte_croissance && cpt && cpt.ca > 0 && !rentable)
    base.push(roic === null ? "voie croissance écartée : ROIC inconnu" : `voie croissance écartée : ROIC ${Math.round(roic)} % < ${(r * 100).toLocaleString("fr-FR")} %`);
  if (o.forte_croissance && cpt && cpt.ca > 0 && rentable) {
    const ca0 = cpt.ca, marge0 = (marges.length ? marges[marges.length - 1] * ca0 : fcf0) / ca0;
    const best = Number.isFinite(cpt.margeMax) ? cpt.margeMax : marge0;
    const cible = Math.max(Math.min(Math.max(best, MARGE_MIN / 100), MARGE_MAX / 100), Number.isFinite(marge0) ? Math.min(marge0, MARGE_MAX / 100) : 0);
    const g0 = Math.min(gca * FV_PART, CA_G_MAX) / 100;
    const ve = valeurCroissance(ca0, Number.isFinite(marge0) ? marge0 : 0, cible, g0, r);
    if (Number.isFinite(ve) && ve - dn > 0) o.fv_croissance_sur_cours = (ve - dn) / capi;
  }
  if (o.fv_croissance_sur_cours !== null && o.fv_dcf_sur_cours !== null) {
    o.fv_sur_cours = (o.fv_croissance_sur_cours + o.fv_dcf_sur_cours) / 2;
    o.fv_methode = "dcf+croissance";
  } else if (o.fv_croissance_sur_cours !== null) {
    o.fv_sur_cours = o.fv_croissance_sur_cours;
    o.fv_methode = "croissance";
    o.fv_fiabilite = "partielle";
    o.fv_note = "FCF négatif : valeur sur la trajectoire du CA seule";
  } else if (o.fv_sur_cours !== null) o.fv_methode = "dcf";
  o.fv_base = base.length ? base.join(" · ") : null;
  o.part_tresorerie = dn < 0 ? -dn / capi : 0;
  if (fcf0 > 0) o.fcf_yield = fcf0 / capi;
  const rn = Number(l.rn_dernier);
  if (rn > 0) o.per_courant = capi / rn;
  return o;
}

const COLS = ["croissance_implicite", "taux_obstacle", "n_ratio", "bande_n", "n_note", "epv_sur_cours",
  "eva_sur_cours", "concordance", "part_tresorerie", "fcf_yield", "per_courant", "capi_eur", "devise_ecart",
  "fv_sur_cours", "fv_g", "fv_fiabilite", "fv_note", "fv_dcf_sur_cours", "fv_croissance_sur_cours", "fv_methode", "forte_croissance", "fv_base"];
const TEXTE = new Set(["bande_n", "n_note", "devise_ecart", "fv_fiabilite", "fv_note", "fv_methode", "fv_base"]);

export async function main() {
  console.log(`incr7_valorisation v2 (moteur trois étages) — Run ${RUN_TS} — noyau ${NOYAU_SOURCE.worker} (${NOYAU_SOURCE.empreinte})`);
  await migrer("metriques", { croissance_implicite: "REAL", taux_obstacle: "REAL", n_ratio: "REAL",
    bande_n: "TEXT", n_note: "TEXT", epv_sur_cours: "REAL", eva_sur_cours: "REAL", concordance: "REAL",
    part_tresorerie: "REAL", fcf_yield: "REAL", per_courant: "REAL", capi_eur: "REAL",
    devise_ecart: "TEXT", maj_valorisation: "TEXT", nopat_dernier: "REAL", fv_sur_cours: "REAL", fv_g: "REAL", fv_fiabilite: "TEXT", fv_note: "TEXT",
    fv_dcf_sur_cours: "REAL", fv_croissance_sur_cours: "REAL", fv_methode: "TEXT", forte_croissance: "INTEGER", fv_base: "TEXT" });
  await migrer("societe", { devise_comptes: "TEXT", dette_douteuse: "INTEGER" });
  await migrer("metriques", { maj_cours: "TEXT" });

  // Une societe sans cours (radiee, liste muette) ou desormais exclue ne doit
  // pas garder une bande verte d'un autre jour : ses ratios sont effaces.
  await d1(`UPDATE metriques SET ${COLS.map(c => `${c} = NULL`).join(", ")}, maj_valorisation = ? `
    + "WHERE (cours IS NULL OR exclusion IS NOT NULL) AND (bande_n IS NOT NULL OR n_ratio IS NOT NULL "
    + "OR capi_eur IS NOT NULL OR croissance_implicite IS NOT NULL)", [RUN_TS]);

  /* COURS FIGE (26/12/2026). La purge d'incr6 ne voit que les societes de sa liste : une societe rachetee ou
     radiee gardait son dernier cours, et un rang, pendant des mois (Kenvue, cours du 02/11). Plus de dix jours
     derriere le cours le plus recent de la base : les ratios sont effaces. Relatif, donc sans effet si tout s'arrete. */
  const FIGE = "maj_cours < (SELECT strftime('%Y-%m-%dT%H:%M:%SZ', MAX(maj_cours), '-10 days') FROM metriques)";
  const figes = (await d1(`UPDATE metriques SET ${COLS.map(c => `${c} = NULL`).join(", ")}, maj_valorisation = ? `
    + `WHERE ${FIGE} AND (bande_n IS NOT NULL OR n_ratio IS NOT NULL OR capi_eur IS NOT NULL OR fv_sur_cours IS NOT NULL)`, [RUN_TS]))[0].meta?.changes || 0;
  if (figes) compte("cours_figes_ecartes", figes);

  /* COMPTES PERIMES (26/12/2026). Fresenius Medical Care (ligne SEC) etait valorisee au cours du jour sur son
     benefice de 2016 : la societe n'y depose plus de comptes lisibles. Dernier exercice clos depuis plus de
     trente mois environ : aucun ratio de prix, comme pour un cours fige. */
  const PERIMES = t => `COALESCE((SELECT MAX(c.exercice) FROM comptes2 c WHERE c.ticker = ${t}.ticker), 9999) < CAST(strftime('%Y', 'now', '-30 months') AS INTEGER)`;
  const perimes = (await d1(`UPDATE metriques SET ${COLS.map(c => `${c} = NULL`).join(", ")}, maj_valorisation = ? `
    + `WHERE (bande_n IS NOT NULL OR n_ratio IS NOT NULL OR capi_eur IS NOT NULL OR fv_sur_cours IS NOT NULL) AND ${PERIMES("metriques")}`, [RUN_TS]))[0].meta?.changes || 0;
  if (perimes) compte("comptes_perimes_ecartes", perimes);

  const enBase = (await d1("SELECT DISTINCT devise_comptes d FROM societe WHERE devise_comptes IS NOT NULL"))[0].results.map(x => x.d);
  const { eur, source, parApi, parYahoo, muettes } = await tauxChange(enBase);
  console.log(`change : ${source} ; currency-api : ${parApi.join(" ") || "aucune"} ; Yahoo : ${parYahoo.join(" ") || "aucune"} ; sans taux du jour : ${muettes.join(" ") || "aucune"}`);
  if (muettes.length) compte("change_sans_taux_du_jour", muettes.length);
  if (/repli/.test(source)) compte("change_repli");

  const lignes = [];
  for (let p = 0; ; p++) {
    const r = (await d1("SELECT m.ticker, m.cours, m.fcf_depart, m.dette_nette, m.epv_capitaux, m.eva_capitaux, "
      + "m.croissance_demontree, m.fcf_divergence, m.base_creux, m.rn_dernier, m.nopat_dernier, m.n_ex_total, m.ca_cagr, m.ca_cagr5, m.profil_type, m.roic_median, m.roic_organique, m.biais_acquereur, s.capitalisation, s.eligible_pea, s.devise_comptes, s.dette_douteuse "
      + "FROM metriques m JOIN societe s ON s.ticker = m.ticker "
      + `WHERE m.exclusion IS NULL AND m.cours IS NOT NULL AND NOT COALESCE(m.${FIGE}, 0) AND NOT (${PERIMES("m")}) ORDER BY m.ticker LIMIT 5000 OFFSET ?`, [p * 5000]))[0].results;
    if (!r.length) break;
    lignes.push(...r);
  }
  console.log(`  ${lignes.length} societes cotees et non exclues`);

  // CA du dernier exercice et meilleure marge de FCF sur six exercices (voie croissance)
  const an0 = new Date().getUTCFullYear() - 7, cpts = {};
  for (let p = 0; ; p++) {
    const r = (await d1("SELECT ticker, exercice, revenue, cfo, capex, sbc FROM comptes2 WHERE exercice >= ? AND revenue > 0 ORDER BY ticker, exercice LIMIT 20000 OFFSET ?", [an0, p * 20000]))[0].results;
    if (!r.length) break;
    for (const x of r) {
      const c = cpts[x.ticker] ||= { ex: -1, ca: null, margeMax: null, marges: [], sbcN: 0 };
      if (x.exercice > c.ex) { c.ex = x.exercice; c.ca = Number(x.revenue); }
      if (Number.isFinite(Number(x.cfo)) && x.cfo !== null) {
        const sbc = x.sbc !== null && Number.isFinite(Number(x.sbc)) ? Math.abs(Number(x.sbc)) : null;
        const m = (Number(x.cfo) - Math.abs(Number(x.capex) || 0) - (sbc || 0)) / Number(x.revenue);
        if (Number.isFinite(m)) { c.marges.push(m); if (sbc) c.sbcN++; if (c.margeMax === null || m > c.margeMax) c.margeMax = m; }
      }
    }
    if (r.length < 20000) break;
  }
  const sortie = [];
  for (const l of lignes) {
    try {
      const o = valoriser(l, eur, cpts[l.ticker]);
      sortie.push([l.ticker, o]);
      if (o.croissance_implicite !== null) compte("n_calcule");
      if (o.bande_n) compte("bande_" + o.bande_n);
      if (o.fv_fiabilite) compte("fv_" + o.fv_fiabilite);
      if (o.fv_methode) compte("fv_" + o.fv_methode);
      if (o.devise_ecart && o.devise_ecart.includes("/")) compte("devise_convertie");
      if (o.devise_ecart && !o.devise_ecart.includes("/")) compte("devise_supposee");
    } catch (e) { erreur("valorisation", `${l.ticker} ${e.message}`); }
  }

  // Canari : Microsoft doit exiger nettement plus qu'un Gordon perpetuel.
  const msft = sortie.find(([t]) => t === "MSFT");
  const nMsft = msft && msft[1].croissance_implicite;
  console.log(`  canari MSFT : N = ${Number.isFinite(nMsft) ? nMsft.toFixed(1) + " %/an" : "n.c."}`);
  if (lignes.length > 500 && !(nMsft > 10)) {
    console.log("PANNE : canari MSFT hors plage (N attendu nettement au-dessus de 10 %)");
    await journal("PANNE", 0, "ROUGE", `canari MSFT : N = ${nMsft}`);
    process.exit(1);
  }

  for (let i = 0; i < sortie.length; i += 50) {
    const lot = sortie.slice(i, i + 50);
    await d1(`INSERT INTO metriques (ticker, ${COLS.join(", ")}, maj_valorisation) VALUES `
      + lot.map(([t, o]) => "(" + [tx(t), ...COLS.map(c => TEXTE.has(c) ? tx(o[c]) : nb(o[c])), tx(RUN_TS)].join(", ") + ")").join(", ")
      + ` ON CONFLICT(ticker) DO UPDATE SET ${COLS.map(c => `${c} = excluded.${c}`).join(", ")}, maj_valorisation = excluded.maj_valorisation`);
  }
  console.log(`  ${sortie.length} lignes valorisees`);
  console.log("  " + Object.entries(S.compteurs).map(([k, v]) => `${k}=${v}`).join(", "));
  for (const [c, e] of Object.entries(S.erreurs)) console.log(`  ERREUR ${c} x${e.n} — ${e.exemple || ""}`);
  await journal("OK", sortie.length, "VERT", `${sortie.length} valorisees, N sur ${S.compteurs.n_calcule || 0}`);
  console.log("OK");
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(async e => {
  console.log("ECHEC : " + (e.stack || e.message).slice(0, 300));
  await journal("PANNE", 0, "ROUGE", String(e.message).slice(0, 200));
  process.exit(1);
});
