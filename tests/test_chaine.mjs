/* Chaine metriques -> valorisation sur une base D1 emulee (node:sqlite).
   Aucun reseau : la BCE est bouchonnee. Verifie les verdicts de l'audit :
   SPAC hors perimetre, « incomplet » distinct de « float », cyclique par
   chutes d'EBIT, moat propre du noyau, croissance demontree du cadre, seuil N
   au moteur du serveur (trois etages), taux-obstacle par enveloppe, conversion de devise. */
import { creerBase, installer } from './faux_d1.mjs';

process.env.CF_ACCOUNT = 'a'; process.env.CF_DB = 'b'; process.env.CF_TOKEN = 'c';
const db = creerBase();
const ANS = Array.from({ length: 12 }, (_, i) => 2014 + i);
let ok = 0, ko = 0;
const verifier = (c, m) => { if (c) { ok++; console.log('  ✅ ' + m); } else { ko++; console.log('  ❌ ' + m); } };

function societe(t, o = {}) {
  db.prepare("INSERT INTO societe (ticker, cik, nom, secteur, sic, eligible_pea, capitalisation, devise_comptes, vaneck, origine) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(t, o.cik ?? (t.includes('.') ? null : '1'), o.nom || t, o.secteur || null, o.sic || null, o.pea ?? 0, o.capi ?? null, o.devC || null, o.vaneck || null, o.origine || (t.includes('.') ? 'intl' : 'sec'));
}
function comptes(t, f, src = 'frames') {
  for (let i = 0; i < ANS.length; i++) {
    const r = f(i);
    if (!r) continue;
    const cols = Object.keys(r);
    db.prepare(`INSERT INTO comptes2 (ticker, exercice, ${cols.join(', ')}, source) VALUES (?, ?, ${cols.map(() => '?').join(', ')}, ?)`)
      .run(t, ANS[i], ...cols.map(c => r[c]), src);
  }
}
// Societe saine : croissance g, marge m, echelle k
const saine = (k, g, m = 0.3) => i => {
  const ca = k * Math.pow(1 + g, i), ebit = ca * m;
  return { revenue: ca, ebit, netIncome: ebit * 0.78, grossProfit: ca * 0.65, cfo: ebit * 0.95, capex: ca * 0.05,
    tax: ebit * 0.2, pretax: ebit * 0.98, assets: ca * 1.4, ppe: ca * 0.3, goodwill: ca * 0.1, receivables: ca * 0.15,
    inventory: ca * 0.05, payables: ca * 0.08, currentLiab: ca * 0.35, debt: ca * 0.2, cash: ca * 0.15,
    equity: ca * 0.6, shares: 1e9, intangExGW: ca * 0.02 };
};
for (const t of ['AAPL', 'V', 'MA', 'NVDA']) { societe(t, { capi: 1e12 }); comptes(t, saine(50e9, 0.10)); }
societe('MSFT', { capi: 3.5e12, secteur: 'Services-Prepackaged Software', vaneck: 'MOAT' });
comptes('MSFT', saine(90e9, 0.13, 0.42));   // FCF ~ 0.95*0.42*CA - 0.05*CA ; fin ~ 280 Md CA
// Cyclique : deux chutes d'EBIT > 25 %
societe('CYCL', { capi: 5e9 });
comptes('CYCL', i => { const s = saine(5e9, 0.03)(i); const f = [1, 1.1, 0.6, 0.7, 1, 1.2, 0.8, 0.55, 1, 1.1, 1.2, 1.25][i]; s.ebit *= f; s.pretax *= f; return s; });
// Croissance forte reguliere : ne doit PAS etre cyclique (ancienne regle le marquait)
societe('CROI', { capi: 60e9 });
comptes('CROI', saine(2e9, 0.18, 0.25));
// SPAC
societe('SPAC', { sic: '6770', secteur: 'Blank Checks', capi: 3e8 });
comptes('SPAC', saine(1e7, 0.0, 0.1));
// Incomplet : ni dette, ni passif courant, ni BFR
societe('INCO', { capi: 2e10 });
comptes('INCO', i => { const s = saine(3e9, 0.05)(i); for (const k of ['debt', 'currentLiab', 'receivables', 'inventory', 'payables', 'ppe']) delete s[k]; return s; });
// Equinor : comptes en USD, cotation en NOK
societe('EQNR.OL', { pea: 1, capi: 800e9, devC: 'USD' });   // 800 Md NOK ~ 72 Md USD
comptes('EQNR.OL', saine(100e9, 0.02, 0.2), 'stockanalysis');

const F = installer(db, { 'ecb.europa.eu': { body: "<Cube time='2026-09-30'>" + [['USD', '1.08'], ['JPY', '160'], ['GBP', '0.85'], ['CHF', '0.94'], ['SEK', '11.2'], ['NOK', '11.7'], ['DKK', '7.46'], ['PLN', '4.3'], ['CZK', '25'], ['HUF', '390'], ['ISK', '148'], ['KRW', '1500'], ['CAD', '1.5']].map(([c, r]) => `<Cube currency='${c}' rate='${r}'/>`).join('') + "</Cube>" } });

console.log('— incr5 —');
await import(new URL('../src/incr5_metriques.mjs', import.meta.url).href);
await new Promise(r => setTimeout(r, 300));
const M = t => db.prepare('SELECT * FROM metriques WHERE ticker = ?').get(t);
verifier(M('SPAC')?.exclusion?.startsWith('hors_perimetre — SPAC'), `SPAC hors périmètre (${M('SPAC')?.exclusion})`);
verifier(M('INCO')?.exclusion?.startsWith('incomplet'), `lacunaire → incomplet (${String(M('INCO')?.exclusion).slice(0, 60)})`);
verifier(String(M('CYCL')?.drapeaux || '').includes('cyclique') && M('CYCL').ebit_chutes >= 2, `deux chutes d'EBIT → cyclique (${M('CYCL')?.ebit_chutes})`);
verifier(!String(M('CROI')?.drapeaux || '').includes('cyclique'), `croissance de 18 %/an non cyclique (dispersion ${M('CROI')?.ebit_dispersion?.toFixed(2)})`);
verifier(M('MSFT')?.moat_propre && M('MSFT').score_moat_max >= 3, `moat propre du noyau (${M('MSFT')?.moat_propre} ${M('MSFT')?.score_moat}/${M('MSFT')?.score_moat_max})`);
verifier(M('MSFT')?.croissance_source === 'fcf' && M('MSFT').croissance_demontree > 10, `croissance démontrée FCF (${M('MSFT')?.croissance_demontree?.toFixed(1)} %)`);
verifier(M('MSFT')?.epv_capitaux > 0 && M('MSFT')?.plancher_epv > 0, 'EPV du noyau stockée');
verifier(Number.isFinite(M('MSFT')?.fcf_divergence) && Math.abs(M('MSFT').fcf_divergence) < 3 && M('MSFT').base_creux === 0, `FCF aligné sur CA et EBIT : aucune divergence (${M('MSFT')?.fcf_divergence?.toFixed(1)} pts), base saine`);
const { NOYAU_SOURCE: NS } = await import(new URL('../src/noyau.js', import.meta.url).href);
verifier(M('MSFT')?.fcf_depart > 0 && M('MSFT')?.noyau === NS.worker, `FCF de départ et version du noyau (${M('MSFT')?.noyau})`);
verifier(M('MSFT')?.nopat_dernier > 0, `NOPAT du dernier exercice stocké pour le terminal (${M('MSFT')?.nopat_dernier})`);

// Etage prix simule
for (const [t, c] of [['MSFT', 470], ['AAPL', 230], ['V', 330], ['MA', 560], ['NVDA', 180], ['CROI', 90], ['CYCL', 40], ['EQNR.OL', 280]])
  db.prepare('UPDATE metriques SET cours = ? WHERE ticker = ?').run(c, t);

console.log('\n— incr7 —');
const V = await import(new URL('../src/incr7_valorisation.mjs', import.meta.url).href);
// Cours fige : un rang ancien doit etre efface, les autres cours restent.
for (const c of ['maj_cours TEXT', 'bande_n TEXT']) try { db.exec('ALTER TABLE metriques ADD COLUMN ' + c); } catch { /* deja la */ }
db.prepare("UPDATE metriques SET maj_cours = CASE WHEN ticker = 'CYCL' THEN '2026-09-01T00:00:00Z' ELSE '2026-09-30T16:00:00Z' END, bande_n = CASE WHEN ticker = 'CYCL' THEN 'vert' END").run();
// Comptes perimes : dernier exercice trop ancien, aucun ratio au cours du jour (Fresenius Medical Care, 2016).
db.exec("INSERT INTO comptes2 (ticker, exercice, revenue) VALUES ('VIEUX', 2016, 1e9)");
db.exec("INSERT INTO societe (ticker, nom, capitalisation) VALUES ('VIEUX', 'Vieux comptes', 1e10)");
db.exec("INSERT INTO metriques (ticker, cours, maj_cours, fcf_depart, rn_dernier, bande_n) VALUES ('VIEUX', 10, '2026-09-30T16:00:00Z', 5e8, 6e8, 'vert')");
await V.main();
verifier(M('VIEUX').bande_n === null && M('VIEUX').capi_eur === null && M('VIEUX').per_courant === null, 'comptes de 2016 : aucun ratio de prix');
verifier(M('CYCL').bande_n === null && M('CYCL').capi_eur === null && M('MSFT').capi_eur > 0, 'cours figé depuis plus de dix jours : ratios effacés, les autres gardés');
verifier(/intérêts/.test(V.valoriser({ ticker: 'ZZZ', capitalisation: 1e10, fcf_depart: 5e8, dette_douteuse: 1 }, { USD: 0.9 }).n_note), 'dette démentie par les intérêts : aucun ratio');
const msft = M('MSFT');
const y = msft.fcf_yield, gordon = 100 * (0.115 - y) / (1 + y);
verifier(msft.croissance_implicite > gordon + 3, `MSFT : N trois étages ${msft.croissance_implicite.toFixed(1)} % > Gordon ${gordon.toFixed(1)} %`);
verifier(msft.taux_obstacle === 11.5 && M('EQNR.OL').taux_obstacle === 10, 'taux-obstacle par enveloppe (CTO 11,5 · PEA 10)');
verifier(['vert', 'orange', 'jaune', 'rouge'].includes(msft.bande_n) && Math.abs(msft.n_ratio - msft.croissance_implicite / msft.croissance_demontree) < 1e-6, `bande du cadre (${msft.bande_n}, ratio ${msft.n_ratio.toFixed(2)})`);
const eq = M('EQNR.OL');
verifier(eq.devise_ecart === 'USD/NOK', `Equinor : capitalisation convertie en USD (${eq.devise_ecart})`);
const capiUSD = 800e9 * (1 / 11.7) / (1 / 1.08);
verifier(Math.abs(eq.fcf_yield / (M("EQNR.OL").fcf_depart / capiUSD) - 1) < 1e-4, `rendement FCF sur la capitalisation en USD (${(eq.fcf_yield * 100).toFixed(1)} %)`);
verifier(Math.abs(eq.capi_eur - 800e9 / 11.7) < 1, 'capitalisation en euros pour le plancher');
verifier(M('SPAC').croissance_implicite === null, 'exclue : pas valorisée');
// Reserve du cadre (§11) : calcul pur
{
  const base = { ticker: 'XX', capitalisation: 1e10, fcf_depart: 1e9, dette_nette: 0, eligible_pea: 0,
    croissance_demontree: 30, fcf_divergence: 2, base_creux: 0 };
  const sain = V.valoriser(base, { USD: 1, EUR: 1 });
  verifier(sain.bande_n === 'vert', `FCF aligné : bande conservée (${sain.bande_n})`);
  const div = V.valoriser({ ...base, fcf_divergence: 15 }, { USD: 1, EUR: 1 });
  verifier(div.bande_n === 'reserve' && /bande vert non retenue/.test(div.n_note) && div.n_ratio === sain.n_ratio, `FCF +15 pts : réserve, ratio inchangé (${div.n_note})`);
  const creux = V.valoriser({ ...base, base_creux: 1 }, { USD: 1, EUR: 1 });
  verifier(creux.bande_n === 'reserve' && /creux/.test(creux.n_note), 'départ en creux : réserve');
  const rouge = V.valoriser({ ...base, capitalisation: 5e10, croissance_demontree: 2, fcf_divergence: 15 }, { USD: 1, EUR: 1 });
  verifier(rouge.bande_n === 'rouge', 'un rouge reste rouge malgré la divergence');
  // juste valeur rapide : même moteur DCF, 80 % de la croissance démontrée
  const fv = V.valoriser({ ...base, croissance_demontree: 10, n_ex_total: 10 }, { USD: 1, EUR: 1 });
  /* moteur du serveur (w307-w318) : cinq ans à g, fondu de cinq ans vers 2,5 %, terminal à RONIC = WACC sur le flux
     (la base de test n'a pas de NOPAT) */
  const chemin = g => [g, g, g, g, g, ...[1, 2, 3, 4, 5].map(j => g + (0.025 - g) * j / 5)];
  let vp = 0, f = 1e9; chemin(0.08).forEach((g, i) => { f *= 1 + g; vp += f / Math.pow(1.115, i + 1); });
  const attendu = (vp + f * 1.025 / 0.115 / Math.pow(1.115, 10)) / 1e10;
  verifier(Math.abs(fv.fv_sur_cours - attendu) < 1e-9 && fv.fv_g === 8 && fv.fv_fiabilite === 'complete', `FV rapide : DCF à 8 %/an (80 % de 10 %), ${fv.fv_sur_cours.toFixed(2)} × le cours, complète`);
  verifier(div.fv_fiabilite === 'partielle' && /base contestable/.test(div.fv_note) && div.fv_g === 15, 'base contestable : partielle, croissance plafonnée à 15 %');
  const sansG = V.valoriser({ ...base, croissance_demontree: null, n_ex_total: 5 }, { USD: 1, EUR: 1 });
  verifier(sansG.fv_g === 0 && sansG.fv_fiabilite === 'partielle' && /non démontrée/.test(sansG.fv_note) && /historique court/.test(sansG.fv_note), 'sans croissance démontrée : FV sans croissance, partielle');
  verifier(V.valoriser({ ...base, fcf_depart: -1 }, { USD: 1, EUR: 1 }).fv_sur_cours === null, 'FCF négatif : aucune FV inventée');
  // voie croissance : forte croissance du CA, valeur retenue = moyenne des deux voies
  const cpt = { ca: 5e9, margeMax: 0.25 };
  const fc = V.valoriser({ ...base, croissance_demontree: 10, n_ex_total: 10, ca_cagr5: 25, roic_median: 20 }, { USD: 1, EUR: 1 }, cpt);
  const vc = V.valeurCroissance(5e9, 0.2, 0.25, 0.20, 0.115) / 1e10;
  verifier(fc.forte_croissance === 1 && Math.abs(fc.fv_croissance_sur_cours - vc) < 1e-9 && fc.fv_methode === 'dcf+croissance'
    && Math.abs(fc.fv_sur_cours - (fc.fv_dcf_sur_cours + vc) / 2) < 1e-9, `forte croissance : moyenne DCF (${fc.fv_dcf_sur_cours.toFixed(2)}) et croissance (${vc.toFixed(2)})`);
  const neg = V.valoriser({ ...base, fcf_depart: -2e8, croissance_demontree: null, ca_cagr5: 40, roic_median: 14 }, { USD: 1, EUR: 1 }, { ca: 3e9, margeMax: 0.12 });
  verifier(neg.fv_methode === 'croissance' && neg.fv_fiabilite === 'partielle' && neg.fv_sur_cours > 0, 'FCF négatif mais CA +40 %/an : valeur sur la trajectoire du CA, partielle');
  verifier(V.valoriser({ ...base, ca_cagr5: 5 }, { USD: 1, EUR: 1 }, cpt).fv_methode === 'dcf', 'croissance modérée : DCF seul');
  // 23/11/2026 — garde de rentabilité, base normalisée, SBC
  const pauvre = V.valoriser({ ...base, croissance_demontree: 10, n_ex_total: 10, ca_cagr5: 25, roic_median: 7 }, { USD: 1, EUR: 1 }, cpt);
  verifier(pauvre.fv_methode === 'dcf' && pauvre.fv_croissance_sur_cours === null && /écartée : ROIC 7 % < 11,5 %/.test(pauvre.fv_base), 'croissance sous le taux exigé : voie croissance écartée, dite');
  const acq = V.valoriser({ ...base, croissance_demontree: 10, n_ex_total: 10, ca_cagr5: 25, roic_median: 8, roic_organique: 18, biais_acquereur: 1 }, { USD: 1, EUR: 1 }, cpt);
  verifier(acq.fv_methode === 'dcf+croissance', 'acquéreur : ROIC organique retenu, le goodwill ne bloque pas à tort');
  const med = V.valoriser({ ...base, croissance_demontree: 10, n_ex_total: 10 }, { USD: 1, EUR: 1 }, { ca: 4e9, marges: [0.1, 0.4, 0.3, 0.2, 0.15, 0.25], margeMax: 0.4, sbcN: 3 });
  let vp2 = 0, f2 = 0.25 * 4e9; chemin(0.08).forEach((g, i) => { f2 *= 1 + g; vp2 += f2 / Math.pow(1.115, i + 1); });
  const att2 = (vp2 + f2 * 1.025 / 0.115 / Math.pow(1.115, 10)) / 1e10;
  verifier(Math.abs(med.fv_sur_cours - att2) < 1e-9 && med.fv_base === 'marge FCF médiane 5 ex. · SBC déduite' && med.fv_fiabilite === 'complete', 'base : marge médiane des 5 derniers exercices × dernier CA, SBC déduite');
  const court = V.valoriser({ ...base, croissance_demontree: 10, n_ex_total: 10 }, { USD: 1, EUR: 1 }, { ca: 4e9, marges: [0.2, 0.22], margeMax: 0.22, sbcN: 0 });
  verifier(court.fv_sur_cours > 0 && court.fv_fiabilite === 'partielle' && /marge sur 2 exercices/.test(court.fv_note), 'deux exercices seulement : calculé quand même, partielle');
  verifier(V.valoriser({ ...base, profil_type: 'financier' }, { USD: 1, EUR: 1 }).fv_sur_cours === null && V.valoriser({ ...base, profil_type: 'float' }, { USD: 1, EUR: 1 }).fv_sur_cours === null, 'banques et assureurs : aucune juste valeur');
}
// Radiation : le cours disparait, la bande ne doit pas survivre
db.prepare("UPDATE metriques SET cours = NULL WHERE ticker = 'CROI'").run();
await V.main();
verifier(M('CROI').bande_n === null && M('CROI').croissance_implicite === null, 'sans cours : ratios effacés');
// 27/10/2026 — l'étage métriques réécrit une ligne : son cours et sa
// valorisation ne doivent PAS repartir à NULL (INSERT OR REPLACE le faisait).
db.prepare("UPDATE comptes2 SET revenue = revenue * 1.02, ebit = ebit * 1.02, netIncome = netIncome * 1.02 WHERE ticker = 'MSFT'").run();
// Témoin de réécriture : le résultat net du dernier exercice (`maj` est à la
// seconde et peut ne pas bouger si les deux passages tombent dans la même).
const avantCours = M('MSFT').cours, avantBande = M('MSFT').bande_n, avantRN = M('MSFT').rn_dernier;
await import(new URL('../src/incr5_metriques.mjs?relance', import.meta.url).href);
// Le module s'exécute à l'import, sans promesse exposée : attente active de la
// réécriture (jusqu'à 10 s), jamais un délai fixe — un exécuteur lent l'a fait échouer.
for (let i = 0; i < 100 && M('MSFT').rn_dernier === avantRN; i++) await new Promise(r => setTimeout(r, 100));
await new Promise(r => setTimeout(r, 300));
verifier(Number.isFinite(avantRN) && M('MSFT').rn_dernier !== avantRN, 'relance des métriques : la ligne MSFT a bien été réécrite');
verifier(avantCours === 470 && M('MSFT').cours === 470 && M('MSFT').bande_n === avantBande, 'ligne réécrite : cours et bande conservés (upsert, plus de REPLACE)');
console.log(`\n${ok} réussis, ${ko} échoués`);
F.restaurer();
if (ko) process.exitCode = 1;
