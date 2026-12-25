/* incr15 — étrangères déposant à la SEC : reliées par les comptes, jamais par le nom ; rien de remplacé. */
import { DatabaseSync } from 'node:sqlite';
import { main, memesComptes, actionsSures, cleNom } from '../src/incr15_sec_etrangers.mjs';
let echecs = 0; const ok = (c, m) => { console.log((c ? '✅ ' : '❌ ') + m); if (!c) echecs++; };
const S = (d, k = 1) => Object.fromEntries(Object.entries(d).map(([a, v]) => [a, v * k]));
const ac = { 2020: 201, 2021: 215, 2022: 230, 2023: 244 }, ca = { 2020: 100, 2021: 110, 2022: 120, 2023: 130 };
ok(memesComptes({ assets: ac, revenue: ca }, { assets: ac, revenue: ca }), 'mêmes comptes reconnus');
ok(!memesComptes({ assets: ac, revenue: ca }, { assets: S(ac, 1.01), revenue: ca }), 'actif à 1 % : autre société');
ok(!memesComptes({ assets: ac, revenue: ca }, { assets: ac, revenue: S(ca, 1.2) }), 'actif seul : pas une preuve');
ok(Object.keys(actionsSures({ 2021: 10, 2022: 10, 2023: 41, 2024: 40 })).join() === '2023,2024', 'division du nominal : actions antérieures retirées');
ok(cleNom('SAP SE') === cleNom('Sap AG') && cleNom('Nestlé S.A.') === 'nestle' && cleNom('DEUTSCHE BANK AKTIENGESELLSCHAFT') === cleNom('Deutsche Bank AG'), 'noms comparés sans forme juridique');

const db = new DatabaseSync(':memory:');
const C = ['revenue', 'netIncome', 'ebit', 'grossProfit', 'cfo', 'capex', 'da', 'ebitda', 'sbc', 'tax', 'pretax', 'amortAcq', 'assets', 'ppe', 'intangTot', 'intangExGW', 'goodwill', 'receivables', 'inventory', 'payables', 'currentLiab', 'debt', 'cash', 'equity', 'shares'];
db.exec(`CREATE TABLE runs (debut TEXT, fin TEXT, etape TEXT, statut TEXT, lignes_ecrites INTEGER, canari TEXT, message TEXT, detail TEXT);
CREATE TABLE societe (ticker TEXT PRIMARY KEY, cik TEXT, nom TEXT, sic TEXT, origine TEXT, devise_comptes TEXT);
CREATE TABLE comptes2 (ticker TEXT, exercice INTEGER, ${C.map(c => c + ' REAL').join(', ')}, source TEXT, clot TEXT, PRIMARY KEY (ticker, exercice));
INSERT INTO societe VALUES ('LOC', '1', 'Locale NV', '7372', 'sec', NULL), ('SEULE', '2', 'Seule Corp', '7372', 'sec', NULL), ('DOUTE', '3', 'Douteuse SA', '7372', 'sec', NULL), ('US', '4', 'Coquille Inc', '7372', 'sec', NULL), ('FONDS', '5', 'Fonds', '6221', 'sec', NULL),
 ('LOC.AS', NULL, 'Locale', NULL, 'intl', 'EUR'), ('DOU.PA', NULL, 'Douteuse', NULL, 'intl', 'EUR');`);
for (const a of [2021, 2022, 2023]) db.prepare("INSERT INTO comptes2 (ticker, exercice, revenue, assets, equity, source) VALUES ('LOC.AS', ?, ?, ?, ?, 'stockanalysis')").run(a, ca[a], ac[a], 77);
const q = async (sql, p = []) => { const st = db.prepare(sql); return /^\s*(SELECT|PRAGMA)/i.test(sql) ? st.all(...p).map(o => ({ ...o })) : (st.run(...p), []); };
const an = new Date().getUTCFullYear() - 1, lus = [];
const lireSEC = async (W, cik, t) => { lus.push(t); return {
  LOC: { etranger: true, devise: 'EUR', series: { revenue: { 2015: 50, 2020: 100, ...ca }, assets: { 2020: 201, ...ac }, equity: { 2020: 60, 2021: 99, 2022: 99, 2023: 99 } } },
  SEULE: { etranger: true, devise: 'EUR', series: { revenue: { [an - 1]: 9, [an]: 10 }, ebit: { [an]: 2 }, da: { [an]: 1 }, capex: { [an]: -3 } } },
  DOUTE: { etranger: true, devise: 'EUR', series: { revenue: { [an]: 5 } } }, US: { etranger: false, series: {} } }[t]; };
ok((await main({ d1: q, W: { WORKER_VERSION: 'w401' }, lireSEC })).lues === 0, 'serveur antérieur à w402 : rien lu');
const B = await main({ d1: q, W: { WORKER_VERSION: 'w402' }, lireSEC });
const L = t => db.prepare('SELECT * FROM comptes2 WHERE ticker = ? ORDER BY exercice').all(t);
ok(B.reliees === 1 && B.seules === 1 && B.doutes === 1 && B.domestiques === 1 && !lus.includes('FONDS'), 'chaque déposant classé, fonds ignorés');
const l = L('LOC.AS');
ok(l.map(x => x.exercice).join() === '2015,2020,2021,2022,2023' && l[1].source === 'sec' && l[1].equity === null && l[2].source === 'stockanalysis' && l[2].equity === 77, 'exercices antérieurs ajoutés, poste divergent laissé vide, rien remplacé');
ok(!L('LOC').length && !L('DOUTE').length, 'jamais deux fois la même société');
const s = L('SEULE').at(-1); ok(s.capex === 3 && s.ebitda === 3 && s.source === 'sec', 'sans cotation locale : comptes sous le ticker américain');
const so = t => db.prepare('SELECT * FROM societe WHERE ticker = ?').get(t);
ok(so('LOC.AS').sec_lie === 'LOC' && so('SEULE').devise_comptes === 'EUR' && !so('DOU.PA').sec_lie, 'lien SEC et devise des comptes écrits');
db.exec("CREATE TABLE metriques (ticker TEXT PRIMARY KEY); INSERT INTO metriques VALUES ('SEULE'); INSERT INTO societe (ticker, cik, nom, sic) VALUES ('SEULE-A', '2', 'Seule Corp', '7372'); INSERT INTO societe (ticker, nom, devise_comptes) VALUES ('SEU.PA', 'Seule', 'EUR')");
await main({ d1: q, W: { WORKER_VERSION: 'w402' }, lireSEC }); ok(!L('SEULE-A').length && L('SEULE').length === 2, 'second ticker du même déposant : aucun doublon, même lu un autre jour');
db.exec("UPDATE societe SET sec_lu_le = '2020-01-01' WHERE ticker = 'SEULE'"); await main({ d1: q, W: { WORKER_VERSION: 'w402' }, lireSEC });
ok(!L('SEULE').length && !db.prepare('SELECT 1 FROM metriques').get(), 'cotation locale apparue après coup : comptes américains retirés');
db.exec("UPDATE societe SET sec_lu_le = date('now')"); lus.length = 0; await main({ d1: q, W: { WORKER_VERSION: 'w402' }, lireSEC }); ok(!lus.length, 'relu tous les 30 jours seulement');
process.exit(echecs ? 1 : 0);
