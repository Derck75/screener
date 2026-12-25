/* INCREMENT 15 — SOCIÉTÉS ÉTRANGÈRES DÉPOSANT À LA SEC (20-F, 40-F).

   POURQUOI. L'incrément 4 lit les frames us-gaap en dollars : les déposants
   étrangers en IFRS ou en monnaie locale (Spotify, Novartis, Canadian
   National, Nu, Equinor…) étaient dans l'univers SANS AUCUN COMPTE, environ
   800 sociétés. Beaucoup ont aussi une cotation locale dans la base, avec
   cinq exercices StockAnalysis seulement, alors que la SEC en porte dix.

   CE QU'IL FAIT, par société (`companyfacts`, un téléchargement) :
   · cotation locale reconnue par ÉGALITÉ DES COMPTES (`memesComptes`, même
     devise), jamais par le nom : la ligne locale reçoit les exercices ANTÉRIEURS
     à ceux de StockAnalysis, pour les seuls postes de même définition prouvée
     (`postesSurs`), et `sec_lie` si le chiffre d'affaires en fait partie (le
     serveur s'en sert pour ses titres suivis). Rien n'est remplacé ;
   · aucune cotation locale : les comptes s'écrivent sous le ticker américain
     (source « sec »), devise des comptes comprise ;
   · nom proche d'une ligne locale sans égalité des comptes : rien n'est écrit
     (doublon possible), la société est comptée comme « doute ».

   CE QU'IL RÉUTILISE. Le lecteur EDGAR du serveur DÉPLOYÉ (w402 ou plus :
   avant, la dette était partielle), comme les travaux lourds. Aucun calcul ici.

   JOURNAL PUBLIC : des comptes, jamais un ticker. */
import { telechargerWorker, chargerModule } from './lourd/lourd.mjs';
import { d1, KVMemoire, postesSurs } from './incr14_esef_intl.mjs';

const E = process.env;
const arg = (n, d) => (process.argv.find(a => a.startsWith(`--${n}=`)) || `--${n}=${d}`).split('=')[1];
const LOT = Number(arg('lot', 400)), ESSAI = process.argv.includes('--essai');
const PLAFOND = Number(E.PLAFOND_ECRITURES || 70000);
const RUN_TS = new Date().toISOString().slice(0, 19) + 'Z';
export const WORKER_MIN = 402;
const COLONNES = ['revenue', 'netIncome', 'ebit', 'grossProfit', 'cfo', 'capex', 'da', 'ebitda', 'sbc', 'tax', 'pretax', 'amortAcq', 'assets', 'ppe',
  'intangTot', 'intangExGW', 'goodwill', 'receivables', 'inventory', 'payables', 'currentLiab', 'debt', 'cash', 'equity', 'shares'];
const MAX_EXERCICES = 12;   // même fenêtre que l'incrément 4
const fini = Number.isFinite;

/* Égalité des comptes : l'actif total au millième sur au moins trois exercices,
   confirmé sur un autre poste. Le chiffre d'affaires seul ne suffit pas à
   exclure : BP y range d'autres produits, Diageo les droits d'accise, alors que
   l'actif tombe juste au million près. */
export function memesComptes(series, ref) {
  const accord = (c, tol) => {
    const ans = Object.keys(ref[c] || {}).filter(a => fini((series[c] || {})[a]) && fini(ref[c][a]) && ref[c][a] !== 0);
    const ok = ans.filter(a => Math.abs(series[c][a] - ref[c][a]) / Math.abs(ref[c][a]) <= tol);
    return ok.length >= 3 && ok.length >= ans.length * 0.75;
  };
  return accord('assets', 0.001) && ['revenue', 'equity', 'cash', 'cfo', 'netIncome'].some(c => accord(c, 0.005));
}

/* Nombre d'actions : une division non reprise dans les vieux dépôts fait un
   saut d'un exercice à l'autre. En deçà du saut, le poste est retiré. */
export function actionsSures(s) {
  const ans = Object.keys(s || {}).map(Number).sort((a, b) => b - a), out = {};
  for (let i = 0; i < ans.length; i++) {
    if (i && !(s[ans[i - 1]] / s[ans[i]] < 1.8 && s[ans[i - 1]] / s[ans[i]] > 0.55)) break;
    out[ans[i]] = s[ans[i]];
  }
  return out;
}

export function lignes(series, garder) {
  const ans = new Set(['revenue', 'ebit'].flatMap(c => Object.keys(series[c] || {}).map(Number)));
  return [...ans].filter(garder).sort((a, b) => a - b).map(a => {
    const l = Object.fromEntries(COLONNES.map(c => [c, series[c] && fini(series[c][a]) ? series[c][a] : null]));
    if (l.capex !== null) l.capex = Math.abs(l.capex);
    if (l.ebit !== null && l.da !== null) l.ebitda = l.ebit + l.da;
    return { exercice: a, l };
  });
}

const VIDE = /\b(the|aktiengesellschaft|aktiebolag|incorporated|anonyme|societe|inc|corp|corporation|co|company|ltd|limited|plc|sa|se|ag|nv|n v|s a|asa|ab|spa|s p a|group|holding|holdings|adr|ads|class|cl|a|b|ordinary|shares|american|depositary|new|de|cv|c v|sab)\b/g;
export const cleNom = n => String(n || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(VIDE, ' ').trim().split(/\s+/).slice(0, 2).join(' ');   // deux premiers mots : un doute de trop laisse un vide, un doute de moins fait un doublon

/* Lit les trois lots et rend { series, devise, etranger } ou null. */
export async function lireSEC(W, cik, ticker) {
  const kv = new KVMemoire({ ['cik:' + ticker.toUpperCase()]: String(cik).padStart(10, '0') });
  const series = {}; let devise = null;
  for (const [nom, lot] of [['fd1', W.LOT1], ['fd2', W.LOT2], ['fd3', W.LOT3]]) {
    const o = await W.construireEdgar(ticker, kv, lot, nom, { n: 0, max: 400 }, null);
    if (!o || !o.viaFacts) return { ko: (o && o.erreur) || 'index illisible' };   // jamais de repli au coup par coup : ~60 requêtes par société
    if (o.devise && devise && o.devise !== devise) return { ko: 'devises mêlées' };
    devise = devise || o.devise; Object.assign(series, o.series);
  }
  /* 20-F ou 40-F : lu sur l'index gardé en mémoire. Un déposant de 10-K relève de l'incrément 4. */
  const brut = [...kv.m].find(([k]) => k.startsWith('cf:'));
  const etranger = !!brut && /"form":"(20-F|40-F)/.test(brut[1]);
  if (series.shares) series.shares = actionsSures(series.shares);
  return { series, devise, etranger };
}

export async function main(dep = {}) {
  const q = dep.d1 || d1, B = { lues: 0, reliees: 0, seules: 0, doutes: 0, domestiques: 0, sans_comptes: 0, ko: 0, lignes: 0, ecritures: 0, motifs: {} };
  const W = dep.W || (await chargerModule(await telechargerWorker())).W;
  if (!(Number(String(W.WORKER_VERSION).replace(/\D/g, '')) >= WORKER_MIN)) { console.log(`Serveur ${W.WORKER_VERSION} : lecteur antérieur à w${WORKER_MIN}, rien n'est lu.`); return B; }
  const cols = new Set((await q('PRAGMA table_info(societe)')).map(c => c.name));
  for (const c of ['sec_lie', 'sec_lu_le', 'sec_lu']) if (!cols.has(c)) await q(`ALTER TABLE societe ADD COLUMN ${c} TEXT`);

  /* Budget commun du jour (même règle que commun.py) : la limite gratuite de D1 est de 100 000 écritures. */
  const deja = (await q("SELECT COALESCE(SUM(lignes_ecrites), 0) AS n FROM runs WHERE debut >= date('now') AND (statut = 'OK' OR (statut = 'EN COURS' AND debut >= datetime('now', '-2 hours')))"))[0].n;
  const reste = PLAFOND - deja;

  // Étrangers relus tous les 30 jours ; les autres (déposants américains sans comptes, coquilles) tous les 180.
  let cibles = await q(`SELECT ticker, cik, nom FROM societe s WHERE cik IS NOT NULL AND COALESCE(sic, '') NOT IN ('6770', '6221', '6726', '6722')
    AND (sec_lu_le IS NULL OR sec_lu_le < date('now', CASE WHEN sec_lu IN ('reliee', 'seule', 'doute') THEN '-30 days' WHEN sec_lu = 'ko' THEN '-7 days' ELSE '-180 days' END))
    ORDER BY sec_lu_le IS NOT NULL, sec_lu_le, length(ticker), ticker`);

  // Comptes locaux, indexés par devise : une lecture de table par passage.
  const loc = {}, noms = new Set(), porteurs = {};
  for (const s of await q("SELECT ticker, nom, devise_comptes FROM societe WHERE cik IS NULL AND devise_comptes IS NOT NULL AND instr(COALESCE(origine, ''), 'secondaire') = 0"))
    { loc[s.ticker] = { d: s.devise_comptes, s: {}, ans: new Set() }; const c = cleNom(s.nom); if (c.length > 2) noms.add(c); }
  for (let der = ['', 0]; ;) {
    const r = await q(`SELECT ticker, exercice, source, ${COLONNES.join(', ')} FROM comptes2 WHERE (ticker, exercice) > (?, ?) ORDER BY ticker, exercice LIMIT 5000`, der);
    if (!r.length) break;
    for (const l of r) { if (l.source === 'frames' || l.source === 'sec') porteurs[l.ticker] = l.source; const t = loc[l.ticker]; if (!t) continue; t.ans.add(l.exercice); if (l.source === 'sec') continue;
      for (const c of COLONNES) if (l[c] !== null) (t.s[c] ||= {})[l.exercice] = l[c]; }
    der = [r[r.length - 1].ticker, r[r.length - 1].exercice];
  }
  const parDevise = {}; for (const [t, x] of Object.entries(loc)) (parDevise[x.d] ||= []).push([t, x]);

  /* UN DÉPOSANT, UN SEUL TICKER AMÉRICAIN (Petrobras en a deux) : celui qui porte déjà ses comptes, quel que soit le lot où
     l'autre est lu. Les comptes `frames` de l'incrément 4 priment toujours. */
  const parCik = {};
  for (const s of await q('SELECT ticker, cik FROM societe WHERE cik IS NOT NULL')) if (porteurs[s.ticker]) (parCik[s.cik] ||= []).push(s.ticker);
  cibles = cibles.filter(c => !(parCik[c.cik] || []).some(t => porteurs[t] === 'frames' || t !== c.ticker)).slice(0, LOT);

  const vusCik = new Set();
  for (const c of cibles) {
    if (B.ecritures + 60 > reste) { console.log('Budget D1 du jour atteint : la suite au prochain passage.'); break; }
    B.lues++;
    let etat = 'ko';
    try {
      if (vusCik.has(c.cik)) etat = 'doute';   // seconde classe d'actions du même déposant : jamais comptée deux fois
      else {
        vusCik.add(c.cik);
        const x = await (dep.lireSEC || lireSEC)(W, c.cik, c.ticker);
        if (x.ko) {
          B.motifs[x.ko] = (B.motifs[x.ko] || 0) + 1;
          if (/aucune taxonomie/.test(x.ko)) etat = 'sans_comptes';   // réponse de la SEC (rien de structuré déposé), pas une panne : relue dans 180 jours
        }
        else if (!x.etranger) etat = 'domestique';
        else if (!Object.keys(x.series.revenue || {}).length) etat = 'sans_comptes';
        else {
          const freres = (parDevise[x.devise] || []).filter(([, l]) => memesComptes(x.series, l.s));
          const ecrire = async (ticker, ls) => {
            for (const n of ls) { if (!ESSAI) await q(`INSERT OR REPLACE INTO comptes2 (ticker, exercice, ${COLONNES.join(', ')}, source) VALUES (?, ?, ${COLONNES.map(() => '?').join(', ')}, 'sec')`, [ticker, n.exercice, ...COLONNES.map(k => n.l[k])]); B.lignes++; B.ecritures += 2; }
          };
          if (freres.length) {
            etat = 'reliee';
            for (const [t, l] of freres) {
              const sa = [...Object.keys(l.s.revenue || l.s.assets)].map(Number), min = Math.min(...sa), max = Math.max(...sa), surs = postesSurs(x.series, l.s);
              await ecrire(t, lignes(surs, a => a < min && a > max - MAX_EXERCICES && !l.ans.has(a)));
              if (!ESSAI && surs.revenue) { await q('UPDATE societe SET sec_lie = ? WHERE ticker = ? AND COALESCE(sec_lie, \'\') <> ?', [c.ticker, t, c.ticker]); B.ecritures += 1; }
            }
          } else if (noms.has(cleNom(c.nom))) etat = 'doute';
          else {
            const der = Math.max(...Object.keys(x.series.revenue).map(Number));
            if (der < new Date().getUTCFullYear() - 2) etat = 'sans_comptes';   // plus de dépôt récent
            else {
              etat = 'seule';
              const base = new Map((await q(`SELECT exercice, ${COLONNES.join(', ')} FROM comptes2 WHERE ticker = ?`, [c.ticker])).map(l => [l.exercice, l]));
              const neuf = n => { const b = base.get(n.exercice); return !b || COLONNES.some(k => (b[k] ?? null) !== n.l[k] && !(fini(b[k]) && fini(n.l[k]) && Math.abs(b[k] - n.l[k]) < 1e-6)); };
              await ecrire(c.ticker, lignes(x.series, a => a > der - MAX_EXERCICES).filter(neuf));
              if (!ESSAI) { await q('UPDATE societe SET devise_comptes = ? WHERE ticker = ? AND COALESCE(devise_comptes, \'\') <> ?', [x.devise, c.ticker, x.devise]); B.ecritures += 1; }
            }
          }
        }
      }
    } catch (err) { const m = String(err && err.message || err).slice(0, 60); B.motifs[m] = (B.motifs[m] || 0) + 1; }
    B[{ reliee: 'reliees', seule: 'seules', doute: 'doutes', domestique: 'domestiques', sans_comptes: 'sans_comptes', ko: 'ko' }[etat]]++;
    /* Reconnue après coup (la ligne locale n'avait pas encore ses comptes) : les comptes posés sous le ticker américain partent. */
    if (!ESSAI && porteurs[c.ticker] === 'sec' && (etat === 'reliee' || etat === 'doute')) {
      await q("DELETE FROM comptes2 WHERE ticker = ? AND source = 'sec'", [c.ticker]);
      await q('DELETE FROM metriques WHERE ticker = ?', [c.ticker]); B.ecritures += 27;
    }
    if (!ESSAI) { await q('UPDATE societe SET sec_lu_le = ?, sec_lu = ? WHERE ticker = ?', [RUN_TS, etat, c.ticker]); B.ecritures += 1; }
    if (!dep.W) await new Promise(z => setTimeout(z, 250));   // la SEC accepte dix requêtes par seconde
  }
  const msg = `${ESSAI ? 'ESSAI · ' : ''}${B.lues} déposants lus : ${B.reliees} reliés à leur cotation locale, ${B.seules} sans cotation locale, ${B.doutes} doutes, ${B.domestiques} américains, ${B.sans_comptes} sans comptes, ${B.ko} illisibles · ${B.lignes} exercices écrits`;
  console.log(msg); console.log('motifs : ' + JSON.stringify(B.motifs));
  const rouge = B.lues >= 20 && B.ko > B.lues * 0.5;
  if (!ESSAI) await q("INSERT INTO runs (debut, fin, etape, statut, lignes_ecrites, canari, message, detail) VALUES (?, ?, 'incr15_sec_etrangers', ?, ?, ?, ?, ?)",
    [RUN_TS, new Date().toISOString().slice(0, 19) + 'Z', rouge ? 'PANNE' : 'OK', B.ecritures, rouge ? 'ROUGE' : 'VERT', msg.slice(0, 400), JSON.stringify(B)]);
  if (rouge && !dep.W) process.exitCode = 1;
  return B;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) main().catch(e => { console.error(String(e && e.message || e)); process.exit(1); });
