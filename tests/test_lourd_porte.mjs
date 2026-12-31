/* Accès des travaux lourds par la porte : identité GitHub, données de sociétés seulement, repli sur l'ancien chemin. Aucun réseau. */
process.env.CF_ACCOUNT_ID = 'c'; process.env.CF_API_TOKEN = 'j'; process.env.CF_D1_SCREENER_ID = 'd1';
process.env.ACTIONS_ID_TOKEN_REQUEST_URL = 'https://gh.test/oidc?v=1'; process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 't';
const L = await import('../src/lourd/lourd.mjs');
let n = 0, ko = 0; const ok = (c, m) => { n++; if (!c) { ko++; console.log('❌ ' + m); } };
const base = 'https://donnees-portefeuille.compte.workers.dev', K = new Map([['coeur:code', 'async function appeler(nom) {}'], ['univers', '[1]']]), vu = []; let d1 = base, etat = 200, jetons = 0, perime = false;
globalThis.fetch = async (u, o = {}) => { u = String(u); vu.push([o.method || 'GET', u]);
  if (u.startsWith('https://gh.test')) { jetons++; if (!/audience=donnees-portefeuille/.test(u)) throw new Error('public'); return Response.json({ value: 'a.' + Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 300 })).toString('base64url') + '.s' + jetons }); }
  if (u.includes('/d1/')) return d1 ? Response.json({ result: [{ results: [{ v: d1 }] }] }) : new Response('{}', { status: 400 });
  if (!u.startsWith(base)) throw new Error('hors porte : ' + u);
  if (!/^Bearer a\./.test(o.headers.Authorization)) return new Response('', { status: 401 });
  if (perime) { perime = false; return new Response('', { status: 401 }); }
  if (u.endsWith('/lourd/etat')) return etat === 200 ? Response.json({ lourd: true }) : new Response('', { status: etat });
  const k = new URL(u).searchParams.get('k'); if (k === 'pos') return new Response('', { status: 403 });
  if (o.method === 'PUT') { K.set(k, o.body); return new Response(null, { status: 204 }); }
  return K.has(k) ? new Response(K.get(k)) : new Response(null, { status: 404 }); };
const P = await L.ouvrirPorte();
ok(P && P.delegation === true && /appeler/.test(P.source), 'porte ouverte : code et délégation lus');
ok((await P.kv.get('univers', 'json'))[0] === 1 && await P.kv.get('absente') === null, 'lecture');
await P.kv.put('sa:A', '{}', { expirationTtl: 5 }); ok(K.get('sa:A') === '{}' && /ttl=60/.test(vu.at(-1)[1]), 'écriture, durée de 60 s au moins');
ok(await P.kv.get('pos') === null && P.kv.refusees === 1, 'clé privée : absente, et comptée');
let e = null; try { await P.kv.put('pos', 'x'); } catch (x) { e = x; } ok(e && P.kv.refusees === 2, 'écriture refusée : erreur, jamais un silence');
ok(jetons === 1, 'une identité pour tout le passage'); perime = true; ok((await P.kv.get('univers')) === '[1]' && jetons === 2, 'identité expirée : redemandée une fois');
ok(!vu.some(x => /storage\/kv|workers\/scripts/.test(x[1])), 'ni l\'espace KV ni le code du serveur par l\'API Cloudflare');
etat = 401; ok(await L.ouvrirPorte() === null, 'porte fermée : ancien chemin'); etat = 200;
d1 = 'https://pirate.compte.workers.dev'; ok(await L.ouvrirPorte() === null, 'adresse inattendue : refusée'); d1 = null; ok(await L.ouvrirPorte() === null, 'table absente : ancien chemin');
delete process.env.ACTIONS_ID_TOKEN_REQUEST_URL; ok(await L.ouvrirPorte() === null, 'sans identité GitHub : ancien chemin');
console.log(`${n - ko} réussis, ${ko} échoués`); process.exit(ko ? 1 : 0);
