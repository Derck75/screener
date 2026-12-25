/* ════════════════════════════════════════════════════════════════════════
   NOYAU — fonctions de calcul PURES, extraites du worker sans modification.

   NE PAS EDITER A LA MAIN. Genere par outils/generer_noyau.mjs : toute
   correction se fait dans le worker, puis on regenere. C'est ce qui garantit
   qu'il n'existe QU'UNE definition du ROIC, du capital investi, de la dette,
   de l'EPV, du profil de societe et du moteur DCF (trois etages depuis w307).

   Aucune de ces fonctions n'appelle fetch, KV, env ni await (verifie a la
   generation).

   Source : worker.js — worker w402 — empreinte 6bd7b71210ca
   29 declarations, dont 21 exportees.
   ════════════════════════════════════════════════════════════════════════ */

export const NOYAU_SOURCE = {"worker":"w402","empreinte":"6bd7b71210ca"};

const TERMINAL_G = 0.025;

function mediane(arr) {
  const v = arr.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function cagr(d, f, n) {
  if (!Number.isFinite(d) || !Number.isFinite(f) || d <= 0 || f <= 0 || n <= 0) return null;
  return Math.pow(f / d, 1 / n) - 1;
}

const pct = x => (!Number.isFinite(x)) ? "n.c." : (x * 100).toFixed(1).replace(".", ",") + " %";

const num = (x, d = 0) => (!Number.isFinite(x)) ? "n.c." : x.toLocaleString("fr-FR", { maximumFractionDigits: d });

function millions(x) {
  if (!Number.isFinite(x)) return "n.c.";
  const v = x / 1e6;
  return Math.abs(v) >= 1000 ? (v / 1000).toFixed(2).replace(".", ",") + " Md" : v.toFixed(0) + " M";
}

const CLE_BASE = c => (typeof c === "string" ? c.replace(/Ret$/, "") : c);

function roicRetenu(der) {
  const dern = der.annees[der.annees.length - 1];
  const l = dern ? der.lignes[dern] : null;
  if (!l) return { cle: null, CI0: null, mediane: null, serie: [], base: "aucun dénominateur exploitable" };

  const caDernRef = Number.isFinite(l.ca) && l.ca > 0 ? l.ca : null;

  /* ══ AIGUILLAGE DU NUMÉRATEUR — retraité ou publié, jamais les deux ══
     Le dénominateur ne change pas d'un iota : ce sont les mêmes quatre bases
     qu'avant. Seul le numérateur bascule sur le NOPAT hors amortissement des
     incorporels d'acquisition quand `derives` a jugé le retraitement légitime.
     POURQUOI ICI ET PAS AILLEURS : le cadre impose que le verdict de moat et
     le calcul de valeur retiennent LE MÊME ROIC. Un retraitement appliqué à
     la valeur mais pas au moat rejouerait exactement le défaut que ce
     dénominateur unique avait été écrit pour supprimer — juger 6 % d'un côté
     et en capitaliser 23 % de l'autre. La bascule se fait donc à la source
     commune, ou elle ne se fait pas. */
  const RT = !!(der.retraitement && der.retraitement.actif);
  const kROIC = RT ? "roicRet" : "roic";
  const kFIN  = RT ? "roicFinRet" : "roicFin";
  const kEXP  = RT ? "roicExpRet" : "roicExp";
  const medROIC = RT ? der.roicRetMedian : der.roicMedian;
  const medFIN  = RT ? der.roicFinRetMedian : der.roicFinMedian;
  const medEXP  = RT ? der.roicExpRetMedian : der.roicExpMedian;
  const npAn = a => {
    const x = der.lignes[a];
    if (!x) return null;
    if (RT && Number.isFinite(x.nopatRet)) return x.nopatRet;
    return Number.isFinite(x.nopat) ? x.nopat : null;
  };
  const sufRT = RT
    ? ` · NUMÉRATEUR RETRAITÉ de l'amortissement des incorporels d'acquisition (${der.retraitement.motif})`
    : "";

  /* ---- CONSTRUCTION DES QUATRE CANDIDATS ---------------------------------
     Un dénominateur POSITIF n'est pas pour autant EXPLOITABLE. Chez EVD le
     côté actif reste positif sur quatre exercices, mais à 2 % du chiffre
     d'affaires : le ROIC médian sort à 470 %, ce qui ne mesure plus une
     rentabilité mais la finesse du dénominateur. Le seuil de 10 % du CA
     disqualifie le candidat, il ne le pénalise pas.
     Le capital d'exploitation n'y est PAS soumis : il ne peut pas être
     écrasé par le flottant, puisqu'il ne retranche rien. Une intensité
     capitalistique faible y est une information sur la société, pas un
     artefact de définition. */
  const serie = cle => der.annees.map(a => der.lignes[a][cle]).filter(Number.isFinite);

  /* La médiane NON retraitée reste attachée au résultat : quand le
     retraitement est actif, les deux chiffres se publient côte à côte, jamais
     l'un à la place de l'autre. C'est la même doctrine que le ROIC organique. */
  const comptableEquiv = cle => {
    if (!RT) return null;
    if (cle === "roicExpRet") return der.roicExpMedian;
    if (cle === "roicFinRet") return der.roicFinMedian;
    if (cle === "roicRet") return der.roicMedian;
    return null;
  };

  const usuels = [];
  for (const c of [
    { cle: kFIN, ciCle: "ciFin", med: medFIN, base: "côté financement (dette + capitaux propres − trésorerie)", rang: 0 },
    { cle: kROIC, ciCle: "ci", med: medROIC, base: "côté actif (actif − passif courant − trésorerie)", rang: 1 }
  ]) {
    const s = serie(c.cle), ciD = l[c.ciCle];
    const tropFin = caDernRef && Number.isFinite(ciD) && ciD / caDernRef < 0.10;
    if (Number.isFinite(ciD) && ciD > 0 && !tropFin && Number.isFinite(c.med) && s.length >= 3) {
      usuels.push({ ...c, serie: s, CI0: ciD, couverture: s.length });
    }
  }

  const serieExp = serie(kEXP);
  const expOK = Number.isFinite(l.ciExp) && l.ciExp > 0 && serieExp.length >= 3 && Number.isFinite(medEXP);
  const EXP = expOK ? {
    cle: kEXP, ciCle: "ciExp", CI0: l.ciExp, mediane: medEXP, med: medEXP,
    serie: serieExp, couverture: serieExp.length, exploitation: true,
    /* Série COMPLÈTE, non retraitée, sur le même dénominateur : elle sert au
       test de PERSISTANCE, qui n'a pas besoin du retraitement — un ROIC
       comptable sous le WACC l'est a fortiori avant réintégration. */
    serieComplete: der.annees.map(a => der.lignes[a].roicExp).filter(Number.isFinite),
    sansStocks: !!l.ciExpSansStocks, flottant: Number.isFinite(l.flottant) ? l.flottant : null,
    base: "capital d'exploitation (immobilisations nettes + incorporels + BFR d'exploitation, hors trésorerie et hors flottant client)"
  } : null;

  const capBrut = a => {
    const x = der.lignes[a];
    return (x && Number.isFinite(x.dette) && Number.isFinite(x.equity)) ? x.dette + x.equity : null;
  };
  const serieB = [], ciB = {};
  for (const a of der.annees) {
    const ce = capBrut(a), np = npAn(a);
    ciB[a] = ce;
    if (Number.isFinite(ce) && ce > 0 && Number.isFinite(np)) serieB.push(np / ce);
  }
  const brutOK = serieB.length >= 3 && Number.isFinite(ciB[dern]) && ciB[dern] > 0;
  const BRUT = brutOK ? {
    cle: "roicBrut", CI0: ciB[dern], mediane: mediane(serieB), med: mediane(serieB),
    serie: serieB, couverture: serieB.length, brut: true, serieParAn: ciB,
    base: "capital employé brut (dette + capitaux propres, trésorerie NON déduite)"
  } : null;

  /* ---- CONTRE-PREUVE : ce qui ne décide pas se publie quand même ---------
     Quelle que soit la base retenue, l'écart avec le capital d'exploitation
     est attaché au résultat. C'est la seule façon honnête de traiter le cas
     où le meilleur dénominateur est aussi le plus court : il ne décide pas,
     mais il contredit — et une contradiction non publiée est une décision
     prise en silence. */
  const attacher = (choix) => {
    if (!choix) return choix;
    if (EXP && choix.cle !== kEXP && Number.isFinite(EXP.mediane) && Number.isFinite(choix.mediane) && choix.mediane !== 0) {
      const ec = Math.abs(EXP.mediane / choix.mediane - 1);
      choix.contreExp = {
        mediane: EXP.mediane, couverture: EXP.couverture, ecart: ec,
        materiel: ec > 0.30, sansStocks: EXP.sansStocks
      };
    }
    if (EXP && choix.cle === kEXP) {
      const alt = usuels.length ? usuels.slice().sort((a, b) => b.couverture - a.couverture)[0] : BRUT;
      if (alt && Number.isFinite(alt.med) && Number.isFinite(choix.mediane) && choix.mediane !== 0) {
        choix.contreAutre = { nom: alt.base, mediane: alt.med, couverture: alt.couverture, ecart: Math.abs(alt.med / choix.mediane - 1) };
      }
    }
    if (Number.isFinite(l.flottant)) { choix.flottant = l.flottant; choix.flottantSource = l.flottantSource || null; }
    return choix;
  };

  /* ---- P18/1 — LA PROFONDEUR DE SÉRIE N'EST PAS NÉGOCIABLE ---------------
     Défaut introduit à la version précédente et constaté immédiatement : le
     capital d'exploitation, plus juste, était retenu sur QUATRE exercices
     chez CTS Eventim pendant que le capital employé brut en couvrait ONZE.
     Le prix payé était invisible et lourd — le verdict de trajectoire
     s'inversait (ROIC « en renforcement » sur onze ans, « en repli sur trois
     exercices consécutifs » sur quatre), l'exercice de stress 2020 sortait
     de la fenêtre du ROIC au moment même où le serveur venait d'apprendre à
     le reconnaître, et la fenêtre retombait dans la bande courte du filtre.
     Un dénominateur plus juste sur une fenêtre trop courte n'est pas un
     progrès : c'est la même erreur qu'on venait de corriger, déplacée du
     numérateur vers la longueur de la série.
     RÈGLE : la couverture arbitre. Le capital d'exploitation ne l'emporte
     que lorsqu'il est à la fois PLUS JUSTE et SUFFISAMMENT PROFOND —
     au moins 60 % de la couverture du meilleur candidat usuel. En dessous,
     il ne décide pas, mais il est publié comme contre-preuve et réclame un
     `seed` des postes de bilan si l'écart est matériel.
     PENSÉE INVERSE, la question qui décide : cette règle rend-elle le
     nouveau dénominateur inerte ? Non — il garde la main sur exactement les
     trois cas pour lesquels il a été écrit : le flottant mesuré, la
     pathologie de division par presque rien, et l'absence de tout candidat
     usuel à couverture comparable. Elle lui retire seulement le droit de
     raccourcir une série de onze ans à quatre pour gagner en finesse. */
  const COUV_MIN = 0.60;

  if (!usuels.length) {
    /* Aucun dénominateur par soustraction n'est exploitable : le choix se
       fait entre exploitation et capital employé brut, par la couverture,
       l'exploitation l'emportant à égalité (elle ne retranche rien). */
    const cands2 = [EXP, BRUT].filter(Boolean);
    if (!cands2.length) return { cle: null, CI0: null, mediane: null, serie: [], base: "aucun dénominateur exploitable" };
    cands2.sort((a, b) => (b.couverture - a.couverture) || (a.cle === kEXP ? -1 : 1));
    const w = cands2[0];
    w.base += w.cle === kEXP
      ? " — retenu : aucun dénominateur par soustraction n'est exploitable, et il couvre " + w.couverture + " exercice(s)"
      : " — retenu : les deux dénominateurs par soustraction sont écrasés par un financement client ou par une trésorerie supérieure aux fonds propres, et il couvre " + w.couverture + " exercice(s) contre "
        + (EXP ? EXP.couverture : 0) + " au capital d'exploitation. La trésorerie n'étant pas déduite, le ROIC obtenu est volontairement MINORÉ plutôt qu'inexploitable";
    if (w.sansStocks) w.base += " ⚠️ stocks non servis, traités comme nuls : capital minoré, donc ROIC majoré";
    w.base += sufRT; w.retraite = RT; w.medianeComptable = comptableEquiv(w.cle);
    return attacher(w);
  }

  const meilleurUsuel = usuels.slice().sort((a, b) => (b.couverture - a.couverture) || (a.rang - b.rang))[0];
  const profondeurOK = EXP && EXP.couverture >= COUV_MIN * meilleurUsuel.couverture;

  const flottantMord = EXP && Number.isFinite(l.flottant) && l.flottant / EXP.CI0 >= 0.25;
  const dv = (Number.isFinite(der.roicMedian) && Number.isFinite(der.roicFinMedian) && der.roicMedian !== 0)
    ? Math.abs(der.roicFinMedian / der.roicMedian - 1) : null;
  const divergence = Number.isFinite(dv) && dv > 0.30;
  const pathologie = usuels.some(u => Math.abs(u.med) > 1.0);

  if (EXP && profondeurOK && (flottantMord || divergence || pathologie)) {
    const motif = flottantMord
      ? `flottant client de ${millions(l.flottant)}, soit ${pct(l.flottant / EXP.CI0)} du capital d'exploitation`
      : (pathologie
        ? "au moins un dénominateur par soustraction produit un ROIC supérieur à 100 %, c'est-à-dire une division par presque rien"
        : `les deux dénominateurs par soustraction divergent de ${pct(dv)} — au moins l'un des deux est faussé, et lui seul n'est pas obtenu par soustraction`);
    EXP.base += " — retenu parce que " + motif + `, sur ${EXP.couverture} exercice(s) contre ${meilleurUsuel.couverture} au meilleur candidat usuel`
      + (EXP.sansStocks ? " ⚠️ stocks non servis, traités comme nuls : capital minoré, donc ROIC majoré" : "") + sufRT;
    EXP.retraite = RT; EXP.medianeComptable = comptableEquiv(EXP.cle);
    return attacher(EXP);
  }

  /* ---- P18/2 — LA DIVERGENCE NE COURONNE PLUS LE CÔTÉ FINANCEMENT --------
     L'ancienne règle donnait la main au côté financement dès 30 % d'écart,
     au motif qu'il serait « insensible au flottant client ». L'algèbre du
     bilan dit le contraire : ci − ciFin = passifs non courants hors dette
     moins dette courante — le flottant client courant DISPARAÎT de cette
     différence, puisqu'il écrase les deux dénominateurs à la fois par la
     trésorerie qu'il apporte. La règle reposait donc sur une cause fausse,
     et sur Siemens Healthineers elle couronnait 11,2 % là où les deux
     autres bases convergent vers 5,7-6,0 %.
     REMPLACEMENT : à divergence forte, sans capital d'exploitation assez
     profond pour trancher, on retient LE PLUS BAS des deux et on le nomme.
     Même doctrine que « le CAGR le plus bas des deux fenêtres » : quand deux
     mesures d'une même chose se contredisent, la prudence n'est pas de
     choisir la plus flatteuse au nom d'une théorie. */
  if (divergence && usuels.length === 2) {
    const bas = usuels.slice().sort((a, b) => a.med - b.med)[0];
    return attacher({
      cle: bas.cle, CI0: bas.CI0, mediane: bas.med, serie: bas.serie, couverture: bas.couverture,
      retraite: RT, medianeComptable: comptableEquiv(bas.cle), sufRT,
      base: bas.base + ` — retenu comme LE PLUS BAS des deux : ils divergent de ${pct(dv)}, ce qui prouve qu'au moins l'un est faussé sans dire lequel`
        + (EXP ? `. Le capital d'exploitation trancherait (${pct(EXP.mediane)}) mais ne couvre que ${EXP.couverture} exercice(s) contre ${meilleurUsuel.couverture} : trop court pour décider, il est publié en contre-preuve` : "") + sufRT
    });
  }

  const w = usuels.slice().sort((a, b) => (b.couverture - a.couverture) || (a.rang - b.rang))[0];
  return attacher({ cle: w.cle, CI0: w.CI0, mediane: w.med, serie: w.serie, base: w.base + sufRT, couverture: w.couverture,
                    retraite: RT, medianeComptable: comptableEquiv(w.cle) });
}

function trajectoireROIC(der, R) {
  const serie = (R && R.serie) ? R.serie : [];
  const o = { serie, statut: "indeterminee", baisses: 0, recent: null, ancien: null, delta: null, mention: "", note: null };
  if (serie.length < 3) return o;

  let b = 0;
  for (let i = serie.length - 1; i > 0; i--) { if (serie[i] < serie[i - 1]) b++; else break; }
  o.baisses = b;

  if (serie.length >= 5) {
    const rec = serie.slice(-2), anc = serie.slice(0, -2);
    o.recent = rec.reduce((a, c) => a + c, 0) / rec.length;
    o.ancien = anc.reduce((a, c) => a + c, 0) / anc.length;
    o.delta = o.recent - o.ancien;
  }

  /* DEUX SIGNAUX, UN SEUL STATUT. Les baisses consécutives captent un déclin
     récent et net ; l'écart de moyennes capte une érosion lente qu'une série
     en dents de scie masquerait. On retient le plus sévère des deux. */
  const deltaBaisse = Number.isFinite(o.delta) && o.delta < -0.03;
  const deltaHausse = Number.isFinite(o.delta) && o.delta > 0.03;
  if (b >= 3 || (deltaBaisse && b >= 2)) o.statut = "repli";
  else if (b >= 2 || deltaBaisse) o.statut = "flechissement";
  else if (deltaHausse) o.statut = "renforcement";
  else o.statut = "stable";

  o.recule = o.statut === "repli" || o.statut === "flechissement";
  o.fadeLineaire = o.statut === "repli";
  o.mention = o.statut === "repli" ? " (en repli)" : (o.statut === "flechissement" ? " (en fléchissement)" : (o.statut === "renforcement" ? " (en renforcement)" : ""));

  if (o.recule) {
    o.note = `⚠️ ROIC en ${o.statut === "repli" ? "repli" : "fléchissement"}` +
      (b >= 2 ? ` — ${b} exercices consécutifs de baisse (${pct(serie[serie.length - 1 - b])} → ${pct(serie[serie.length - 1])})` : "") +
      (Number.isFinite(o.delta) ? ` · moyenne des 2 derniers exercices ${pct(o.recent)} contre ${pct(o.ancien)} sur les précédents` : "") +
      `. Le score de moat porte sur la persistance PASSÉE et n'intègre pas cette trajectoire : un avantage qui se referme met deux à trois ans à s'y voir dans les chiffres.`;
  } else if (o.statut === "renforcement") {
    o.note = `✅ ROIC en renforcement — moyenne des 2 derniers exercices ${pct(o.recent)} contre ${pct(o.ancien)} sur les précédents.`;
  }
  return o;
}

function moatPropre(der, wacc, vanEck) {
  const o = { points: 0, max: 0, detail: [], verdict: null, nonEvalues: [] };
  // MÊME dénominateur que la brique EVA : sans ça, le verdict qui fixe la
  // durée du fade et la valeur qui en découle ne parlent pas de la même
  // rentabilité. La base retenue est publiée.
  const R = roicRetenu(der);
  const roics = R.serie;
  const rMed = Number.isFinite(R.mediane) ? R.mediane : null;
  o.base = R.base;

  /* 1. Spread ROIC médian − WACC (2 points possibles)
     DEUX LECTURES, ON RETIENT LA MEILLEURE. L'écart absolu seul déclasse les
     moats d'infrastructure : Air Liquide gagne 9,5 % contre un WACC de 6,5 %,
     soit 3 points d'écart et 0/2, alors que le RATIO de 1,46 tenu 12
     exercices sur 12 est une preuve solide de rendement excédentaire.
     CONTRE-THÈSE, retenue dans la calibration : un ratio élevé peut venir
     d'un WACC bas (bêta faible) plutôt que d'un moat — une utility régulée à
     4 % de WACC et 6 % de ROIC afficherait 1,5 sans avantage concurrentiel.
     D'où l'asymétrie : le ratio ne donne JAMAIS 2/2. Seul un écart absolu
     large y mène. Le ratio ouvre le premier point, la durée (test 2) et les
     autres preuves font le reste. */
  if (rMed !== null && Number.isFinite(wacc)) {
    o.max += 2;
    const sp = rMed - wacc;
    const rt = wacc > 0 ? rMed / wacc : null;
    o.spread = sp; o.ratioSpread = rt;
    if (sp > 0.10) { o.points += 2; o.detail.push(`✅ Spread ROIC−WACC ${pct(sp)} (>10 pts) — 2/2`); }
    else if (sp >= 0.05) { o.points += 1; o.detail.push(`🟠 Spread ROIC−WACC ${pct(sp)} (5-10 pts) — 1/2`); }
    else if (Number.isFinite(rt) && rt >= 1.30) { o.points += 1; o.detail.push(`Écart absolu ${pct(sp)} faible, mais ROIC ${num(rt, 2)}× le WACC (≥1,30) — 1/2 par le ratio`); }
    else o.detail.push(`❌ Spread ROIC−WACC ${pct(sp)}${Number.isFinite(rt) ? ` et ratio ${num(rt, 2)}×` : ""} — 0/2`);
  } else o.nonEvalues.push("spread ROIC−WACC");

  /* 2. Aucune année sous le WACC
     🔴 DEUX QUESTIONS DIFFÉRENTES, DEUX FENÊTRES DIFFÉRENTES (w156).
     « Quel est le NIVEAU de rentabilité » et « y a-t-il eu DÉCROCHAGE » ne se
     mesurent pas sur le même échantillon. Le niveau a besoin du numérateur
     retraité, donc de la fenêtre où l'amortissement d'acquisition est servi.
     La PERSISTANCE, elle, a besoin de TOUTE l'histoire disponible — et elle
     n'a aucun besoin du retraitement, puisqu'un ROIC comptable sous le WACC
     l'est a fortiori avant réintégration.

     Le défaut observé : chez Broadcom, la médiane retraitée a restreint la
     série à 4 exercices sur 10, et le test de décrochage a été jugé sur ces
     4 seuls — verdict Narrow 3/6 là où 10 exercices étaient disponibles. Un
     moat jugé sur quatre exercices n'est pas un moat jugé. Et la fenêtre
     n'avait pas été CHOISIE : elle était le sous-produit de la couverture
     d'un poste comptable, c'est-à-dire du hasard de la publication.

     UNIVERSEL : la série longue est utilisée dès qu'elle est plus fournie,
     quelle que soit la société. Quand les deux coïncident — le cas de
     l'immense majorité du parc, sans retraitement — le comportement est
     rigoureusement inchangé, et aucun score ne bouge. */
  const serieLongue = (R.serieComplete && R.serieComplete.length > roics.length) ? R.serieComplete : roics;
  if (serieLongue.length >= 3 && Number.isFinite(wacc)) {
    o.max += 1;
    const sous = serieLongue.filter(r => r < wacc).length;
    /* 🔴 SÉPARATEUR ` · ` ET NON ` — `. Le rendu en table découpe la ligne sur
       le PREMIER ` — ` : label à gauche, score à droite. Une mention qui
       contient ce séparateur en amont du score fait passer la mention POUR le
       score, et la colonne « Résultat » perdait le 0/1. Le défaut était
       invisible au banc — il ne se voit qu'au rendu.
       RÈGLE : ` — ` est réservé au séparateur label/score dans `o.detail`.
       Toute mention interne s'insère avec ` · `. */
    const mention = serieLongue !== roics ? ` · série COMPLÈTE, non restreinte par le retraitement` : "";
    if (!sous) { o.points += 1; o.detail.push(`✅ Aucun exercice sous le WACC sur ${serieLongue.length}${mention} — 1/1`); }
    else o.detail.push(`❌ ${sous} exercice(s) sur ${serieLongue.length} sous le WACC${mention} — 0/1`);
  } else o.nonEvalues.push("régularité du spread");

  /* 3. Stabilité de la marge brute — RÉSIDUS AUTOUR DE LA TENDANCE
     L'écart-type brut compte une amélioration continue comme de
     l'instabilité : ASML était pénalisée pour être passée de 28,7 % à 52,8 %
     sous l'effet du mix EUV. Une progression régulière n'est pas de la
     volatilité — c'est même le contraire, c'est la signature d'un pricing
     power qui se renforce.
     CONTRE-THÈSE, et c'est elle qui dicte la méthode : une « tendance » peut
     être l'artefact d'un changement de périmètre — céder la division à
     faible marge fait monter la marge du groupe sans rien améliorer. Une
     cession produit une MARCHE D'ESCALIER, pas une pente : elle laisse un
     gros résidu autour de la droite et échoue donc au test, là où une
     progression organique année après année le passe. Mesurer les résidus
     plutôt que la dispersion brute distingue exactement ces deux cas. */
  const mb = der.annees.map(a => der.lignes[a].margeBrute).filter(Number.isFinite);
  if (mb.length >= 3) {
    o.max += 1;
    const n = mb.length;
    const mx = (n - 1) / 2;
    const my = mb.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) { sxy += (i - mx) * (mb[i] - my); sxx += (i - mx) * (i - mx); }
    const pente = sxx > 0 ? sxy / sxx : 0;
    let sr = 0;
    for (let i = 0; i < n; i++) { const e = mb[i] - (my + pente * (i - mx)); sr += e * e; }
    const res = Math.sqrt(sr / n);
    const sd = Math.sqrt(mb.reduce((s, x) => s + (x - my) * (x - my), 0) / n);
    o.margePente = pente;
    /* Résidus et effectif EXPOSÉS, et non plus seulement consommés sur place :
       ils portent la seule contre-preuve de pouvoir de fixation des prix
       constructible à partir des comptes seuls (cf. `qualifierPricing`). */
    o.margeResidus = res; o.margeN = n; o.margeSD = sd;
    if (res < 0.02) {
      o.points += 1;
      const sens = Math.abs(pente) < 0.005 ? "stable" : (pente > 0 ? `en amélioration régulière (+${pct(pente)}/an)` : `en érosion régulière (${pct(pente)}/an)`);
      o.detail.push(`✅ Marge brute ${sens}, résidus ${pct(res)} autour de la tendance (<2 pts) — 1/1`);
    } else o.detail.push(`❌ Marge brute irrégulière, résidus ${pct(res)} autour de la tendance (≥2 pts, dispersion brute ${pct(sd)}) — 0/1`);
  } else o.nonEvalues.push("stabilité de la marge brute");

  /* 4. Présence dans un indice moat VanEck — CONFIRMATION, JAMAIS PÉNALITÉ.
     L'outil énonçait lui-même que l'absence n'est pas un verdict, puis la
     comptait 0/1 : une contradiction qui retirait un point à tout Wide
     authentique hors des ≤300 lignes couvertes par les trois ETF.
     Le test devient donc ASYMÉTRIQUE. Présent : +1 au numérateur ET au
     dénominateur — un tiers a jugé la valeur digne d'un indice moat, c'est
     une information. Absent : hors dénominateur, exactement comme une donnée
     manquante, parce que ce n'en est pas une.
     CONTRE-THÈSE : un test qui ne peut que rapporter gonfle mécaniquement
     les scores. Elle ne tient pas ici — le dénominateur s'ajuste avec le
     numérateur, donc le RATIO reste comparable d'une société à l'autre. Ce
     qui change, c'est qu'une absence de couverture cesse d'être lue comme
     une preuve à charge. */
  if (vanEck && vanEck.statut === "OK" && vanEck.present) {
    o.max += 1; o.points += 1;
    o.detail.push(`✅ Présent dans ${vanEck.ou} — 1/1 (confirmation par un tiers)`);
  } else if (vanEck && vanEck.statut === "OK") {
    o.nonEvalues.push("présence VanEck (absent — couverture partielle, hors dénominateur)");
  } else o.nonEvalues.push("présence VanEck");

  // 5. Régularité de la croissance du CA
  if (der.regularite && der.regularite.caN >= 3) {
    o.max += 1;
    const r = der.regularite.caH / der.regularite.caN;
    if (r >= 0.80) { o.points += 1; o.detail.push(`✅ CA en hausse ${der.regularite.caH}/${der.regularite.caN} (≥80 %) — 1/1`); }
    else o.detail.push(`❌ CA en hausse ${der.regularite.caH}/${der.regularite.caN} (<80 %) — 0/1`);
  } else o.nonEvalues.push("régularité du CA");

  /* AVANT la sortie anticipée : la qualification du pricing ne dépend que de
     la marge brute, jamais du nombre de briques de moat évaluables. La placer
     après aurait reproduit le défaut du §63 — une garde posée à un étage qui
     n'est pas celui qui décide. */
  o.pricing = qualifierPricing(o, der.rupture);
  if (o.max < 3) { o.verdict = null; o.motif = "moins de 3 points évaluables — aucun verdict propre publiable"; return o; }
  const ratio = o.points / o.max;
  o.ratio = ratio;
  o.verdict = ratio >= 0.80 ? "Wide" : (ratio >= 0.50 ? "Narrow" : "None");
  o.traj = trajectoireROIC(der, R);
  o.verdictAffiche = o.verdict + o.traj.mention;
  o.tendanceNote = o.traj.note;
  return o;
}

const PRICING_N_MIN = 6;

function qualifierPricing(o, rupture) {
  const res = o.margeResidus, n = o.margeN, pente = o.margePente;
  /* 🔴 SÉRIE NON HOMOGÈNE ⇒ INDÉCIDABLE, JAMAIS `false` (w159).
     DIVERGENCE INTERNE CONSTATÉE SUR ADYEN : `moat` refusait le point sur des
     résidus de 17,6 %, pendant que le panneau moat de `fv` qualifiait ce MÊME
     échec d'artefact d'un changement de définition du chiffre d'affaires. Les
     deux ne peuvent pas être vrais, et le serveur ne peut pas publier deux
     lectures contradictoires du même nombre.
     Le test des résidus mesure l'écart à une tendance. Si la série change de
     définition en cours de route, l'écart mesure le CHANGEMENT DE PÉRIMÈTRE et
     rien d'économique : il n'est ni une preuve ni une contre-preuve. Conclure
     `false` fabriquerait un plafond sur un artefact comptable — le faux
     positif exact que le principe 1 interdit, sur toute société ayant cédé une
     activité, changé de norme ou reclassé son chiffre d'affaires.
     Le détecteur existe déjà et distingue le saut DURABLE du creux avec
     retour au niveau antérieur : on le réutilise au lieu d'en écrire un
     second. Le point sort du dénominateur, aucun plafond ne recule, et le
     remède est nommé — `seed` des exercices manquants pour homogénéiser. */
  if (rupture) {
    return {
      etat: "absent", libelle: "➖ INDÉCIDABLE — série non homogène",
      saisie: "omettre le champ `pricing`",
      motif: `le test des résidus tourne sur une série de marge brute dont le serveur a détecté une rupture de définition — ${String(rupture).slice(0, 220)}. Un écart à la tendance mesuré sur une série non homogène chiffre le changement de périmètre, pas le pouvoir de fixation des prix : il n'est ni preuve ni contre-preuve. Le point est INDÉCIDABLE, sort du dénominateur, et aucun plafond ne recule. Remède : \`seed\` des exercices manquants pour rendre la série comparable à elle-même.`
    };
  }
  if (!Number.isFinite(res) || !Number.isFinite(n) || n < PRICING_N_MIN) {
    return {
      etat: "absent", libelle: "➖ NON ÉVALUABLE — fenêtre trop courte",
      saisie: "omettre le champ `pricing`",
      motif: `${Number.isFinite(n) ? n : 0} exercice(s) de marge brute exploitable(s), il en faut ${PRICING_N_MIN}. Une tendance ajustée sur moins de six points laisse des résidus mécaniquement faibles : le test conclurait à la régularité sans l'avoir mesurée, et surtout une érosion réelle ne pourrait pas y ressortir. C'est une limite de SOURCE — \`grossProfit\` manque chez beaucoup de déposants IFRS, et Yahoo plafonne à 4 exercices hors EDGAR — jamais un jugement sur la société. Aucun plafond ne recule.`
    };
  }
  const sens = Math.abs(pente) < 0.005 ? "stable" : (pente > 0 ? `en amélioration régulière (+${pct(pente)}/an)` : `en érosion régulière (${pct(pente)}/an)`);
  if (res >= 0.02) {
    return {
      etat: "false", libelle: "❌ CONTRE-PREUVE — irrégularité", res, n, pente,
      saisie: "`pricing: false`",
      motif: `marge brute irrégulière — résidus de ${pct(res)} autour de sa tendance sur ${n} exercices, au-delà du seuil de 2 points. Une société qui fixe ses prix ne subit pas des écarts de cette ampleur autour de sa propre trajectoire : le point est refusé et le plafond de 3/4 est ici FONDÉ, pas subi.`
    };
  }
  /* 🔴 SECONDE CONTRE-PREUVE, ATTRAPÉE AU BANC D'ESSAI. Les résidus mesurent
     le BRUIT autour de la tendance, jamais la tendance elle-même : une marge
     qui s'érode de 1 point par an, régulièrement, passait le test des résidus
     avec 1,2 % et ressortait « compatible ». Or une érosion régulière est la
     signature exacte de l'INVERSE de ce qu'on cherche — une société qui ne
     répercute pas ses coûts, année après année, sans même le bruit d'une
     négociation. Le seuil est celui de la bande « stable » déjà employée par
     la brique 3 : aucune constante nouvelle. */
  if (pente <= -0.005) {
    return {
      etat: "false", libelle: "❌ CONTRE-PREUVE — érosion", res, n, pente,
      saisie: "`pricing: false`",
      motif: `marge brute en érosion régulière de ${pct(pente)} par an sur ${n} exercices, résidus de ${pct(res)}. La régularité de la baisse aggrave le constat au lieu de l'atténuer : les coûts ne sont pas répercutés, et ils ne le sont pas par exception mais par tendance. RÉSERVE — un glissement de mix (ajout d'une activité structurellement moins margée) produit la même pente sans rien dire du pouvoir de fixation des prix. C'est le seul cas où un split prix/volume publié doit primer sur ce verdict.`
    };
  }
  return {
    etat: "absent", libelle: "➖ COMPATIBLE, NON PROUVÉ", res, n, pente, stable: true,
    saisie: "omettre le champ `pricing` — sauf split prix/volume publié, auquel cas `pricing: true`",
    motif: `marge brute ${sens}, résidus de ${pct(res)} sur ${n} exercices (<2 points), aucune érosion tendancielle. C'est une condition NÉCESSAIRE du pouvoir de fixation des prix, et elle est remplie — mais elle ne suffit pas : une marge tenue dans un marché sans tension sur les coûts ne démontre rien. Le point n'est donc ni acquis ni refusé, il est NON ÉVALUABLE, sort du dénominateur, et ne fait reculer aucun plafond.`
  };
}

function profilSociete(der, opt) {
  const dern = der.annees[der.annees.length - 1];
  const l = dern ? der.lignes[dern] : null;
  const o = { type: "industriel", evaOK: true, notes: [], ko: null };
  if (!l) { o.type = "industriel"; o.evaOK = false; o.ko = "aucun exercice exploitable"; return o; }

  const ca = Number.isFinite(l.ca) && l.ca > 0 ? l.ca : null;
  const R = roicRetenu(der);
  const CI = R.CI0;

  // 1. SÉRIE NON HOMOGÈNE — priorité absolue : aucun modèle ne tourne sur une
  //    série qui mélange deux définitions.
  if (der.rupture) {
    o.type = "incoherent"; o.evaOK = false;
    o.ko = `série comptable non homogène — ${der.rupture}. Aucun modèle de valeur ne tourne sur une série qui change de définition en cours de route : reprendre les comptes par \`seed\` depuis le rapport annuel`;
    return o;
  }

  // 2. BILAN FINANCIER OU FONCIER — capital investi sans définition industrielle.
  const detteBrute = Number.isFinite(l.dette) ? l.dette : null;
  const cp = Number.isFinite(l.equity) ? l.equity : null;
  if (Number.isFinite(detteBrute) && ca) {
    const detteSurCA = detteBrute / ca, levier = (cp && cp > 0) ? detteBrute / cp : null;
    /* 🔴 LE LEVIER SEUL NE CLASSE PLUS — IL MESURE AUSSI LES RACHATS.
       Verisk sortait en « profil financier ou foncier » avec une dette de
       1,2 fois son chiffre d'affaires, c'est-à-dire un bilan parfaitement
       industriel. La cause n'était pas au numérateur mais au DÉNOMINATEUR :
       des rachats d'actions massifs et continus compriment les capitaux
       propres jusqu'à les rendre résiduels, et le rapport dette/fonds propres
       explose sans qu'un seul euro de dette ait été ajouté.
       Un levier élevé mesure alors une POLITIQUE D'ALLOCATION, pas une nature
       de bilan — et le confondre avec un profil bancaire coupe l'EVA, le
       ROIC et le filtre dur sur exactement le genre de société que ce cadre
       cherche à identifier : celle qui rend son capital.
       La dette rapportée au CA, elle, ne se laisse pas déformer par les
       rachats. Elle devient donc obligatoire : une banque ou une foncière la
       porte à 5 ou 10 fois, un compounder qui se rachète reste sous 2. */
    /* 🔴 ET LE LEVIER NE CLASSE TOUJOURS PAS QUAND SA BASE A DISPARU.
       Rendre `detteSurCA` obligatoire n'a pas suffi : la branche du levier
       reste franchissable dès que les capitaux propres sont résiduels, et
       c'est précisément ce que produit une politique de rachats soutenue.
       Il manquait le test de NATURE, et il existe — il est même d'une netteté
       rare. Les capitaux propres rapportés au chiffre d'affaires SÉPARENT les
       deux populations sans recouvrement :
         · banque, assurance, foncière — le bilan EST le métier, les fonds
           propres valent PLUSIEURS FOIS le produit net : rapport de 5 à 10 ;
         · industriel qui rend son capital — les fonds propres sont un solde
           comptable comprimé par les rachats : rapport très inférieur à 1.
       Un rapport faible ne dit donc pas « bilan fragile », il dit « ces
       capitaux propres ne sont pas une base de mesure ». Exiger `cp/ca ≥ 1`
       ferme la branche du levier à tous les serial acquirers et à tous les
       racheteurs, sans jamais fermer la porte à une vraie financière — le
       seuil est posé loin sous leur plancher observé.
       PENSÉE INVERSE — une financière à fonds propres anormalement bas
       échapperait-elle au classement ? Elle reste attrapée par
       `detteSurCA > 2.5`, qui ne dépend pas des capitaux propres. Les deux
       branches se couvrent l'une l'autre. */
    const cpSurCA = (cp && cp > 0) ? cp / ca : null;
    if (detteSurCA > 2.5 || (Number.isFinite(levier) && levier > 4 && detteSurCA > 1.5 && Number.isFinite(cpSurCA) && cpSurCA >= 1)) {
      o.type = "financier"; o.evaOK = false;
      o.roeMedian = der.roeMedian;
      o.notes.push(`Dette ${detteSurCA.toFixed(1)}× le chiffre d'affaires${Number.isFinite(levier) ? `, levier ${levier.toFixed(1)}×` : ""} — les deux conditions sont réunies, le bilan n'est pas industriel.`);
      /* LE ROIC N'A PAS DE SUBSTITUT SUR UN BILAN BANCAIRE — LE ROE EN EST UN.
         Distinction qui n'était pas faite : chez CTS Eventim le ROIC est
         MESURABLE mais mal mesuré, et un meilleur dénominateur le répare.
         Chez une banque il n'est pas mal mesuré, il n'existe pas : la dette
         y est la matière première et non un mode de financement, il n'y a
         donc rien à mettre au dénominateur d'un rendement du capital investi.
         Aucun dénominateur alternatif ne réglera cela, jamais.
         Ce qui existe en revanche, c'est le ROE face au COÛT DES CAPITAUX
         PROPRES — pas face au WACC, qui n'a pas davantage de sens ici. Le
         serveur sert déjà les deux : le ROE par exercice ci-dessus, le Ke par
         `dcf()` (Rf + β × prime). Le filtre dur du cadre devient donc
         testable sur ces bilans, à condition de le lire dans sa version
         financière — ROE > Ke, durablement — et non dans sa version
         industrielle. C'est une décision de méthode, pas de serveur : le
         serveur fournit les deux nombres et le dit. */
      o.ko = `profil de bilan financier ou foncier (dette ${num(detteSurCA, 1)}× le chiffre d'affaires${Number.isFinite(levier) ? `, levier ${num(levier, 1)}× les capitaux propres` : ""}). Le capital investi et le ROIC n'ont pas de définition industrielle sur ces bilans — et contrairement au cas du flottant client, aucun dénominateur alternatif ne les répare : sur une banque la dette EST la matière première, il n'y a rien à mettre au dénominateur. La brique EVA ne s'applique donc pas et n'est pas approximée. SUBSTITUT TESTABLE : ROE médian ${pct(der.roeMedian)} sur ${der.annees.length} exercice(s), à confronter au COÛT DES CAPITAUX PROPRES (Ke = Rf + β × prime, publié par \`dcf\`) et non au WACC. Au-delà, banque ou assurance ⇒ dividendes actualisés ou résultat résiduel, P/B croisé au ROE ; foncière ⇒ FFO et actif net réévalué. Ces trois méthodes sortent du périmètre du serveur — la brique multiple prend le relais`;
      return o;
    }
  }

  // 3. FINANCÉE PAR SON CYCLE D'EXPLOITATION — le cas CTS Eventim.
  //    La billetterie encaisse les clients des mois avant l'événement : ce
  //    float est un financement gratuit qui écrase le capital investi des DEUX
  //    côtés. Côté actif il gonfle le passif courant, côté financement il
  //    gonfle la trésorerie. Le dénominateur tend vers zéro, le ROIC vers
  //    l'infini — 118 % à 557 % sur quatre exercices chez EVD — et la brique
  //    EVA capitaliserait vingt ans une rentabilité qui n'est qu'une division
  //    par presque rien.
  //    Isoler le float supposerait une ligne « produits constatés d'avance »
  //    que ni Yahoo ni la taxonomie servie ne fournissent. Sans elle, tout
  //    capital opérationnel reconstitué serait une supposition. On refuse.
  const ratioDen = (Number.isFinite(der.roicMedian) && Number.isFinite(der.roicFinMedian) && der.roicMedian !== 0)
    ? der.roicFinMedian / der.roicMedian : null;
  const intensite = (Number.isFinite(CI) && ca) ? CI / ca : null;
  if (R.brut) o.notes.push("Capital employé BRUT retenu (trésorerie non déduite) : les deux dénominateurs usuels étaient écrasés par un financement client ou par une trésorerie supérieure aux fonds propres. Le ROIC obtenu est volontairement minoré plutôt qu'inexploitable.");
  /* w178 — « FLOAT » ET « DONNÉES ABSENTES » NE SONT PLUS CONFONDUS (audit C4).
     `CI` vaut null dans deux situations opposées : les dénominateurs existent
     et sont nuls, négatifs ou minces — la vraie société financée par son
     cycle — ou ils n'existent pas, faute d'un poste de bilan ou d'un résultat
     d'exploitation servi par la source. Le second cas recevait le diagnostic
     du premier : 1 289 sociétés du screener « financées par leur cycle
     d'exploitation », dont Deere, PACCAR, D.R. Horton et Lennar, toutes à
     série de ROIC VIDE. Un faux diagnostic envoie chercher un modèle
     économique là où il manque une ligne. Le type `incomplet` nomme le poste
     manquant et renvoie vers `seed`. */
  if (!Number.isFinite(CI) || CI <= 0) {
    const brutD = (Number.isFinite(l.dette) && Number.isFinite(l.equity)) ? l.dette + l.equity : null;
    const connus = [l.ci, l.ciFin, l.ciExp, brutD].filter(Number.isFinite);
    const negatifsOuMinces = connus.length > 0 && connus.every(x => x <= 0 || (ca && x / ca < 0.10));
    if (Number.isFinite(CI) || negatifsOuMinces) {
      o.type = "float"; o.evaOK = false;
      o.ko = "capital investi nul ou négatif sur les deux dénominateurs — société financée par son cycle d'exploitation (encaissements clients d'avance) ou par sa trésorerie. Le rendement du capital n'y a pas de sens : la brique EVA ne s'applique pas, la brique multiple prend l'ancrage";
      return o;
    }
    const manque = [];
    if (!Number.isFinite(l.dette)) manque.push("dette");
    if (!Number.isFinite(l.equity)) manque.push("capitaux propres");
    if (!Number.isFinite(l.ci)) manque.push("actif, passif courant ou trésorerie");
    if (!Number.isFinite(l.nopat)) manque.push("résultat d'exploitation ou impôt");
    if (!manque.length && der.annees.length < 4) {
      o.type = "fenetre_courte"; o.evaOK = false;
      o.ko = `${der.annees.length} exercice(s) seulement dans la série. La brique EVA extrapole vingt ans : sous quatre exercices le rapport entre ce qu'on observe et ce qu'on affirme dépasse 1 pour 7, et la médiane de ROIC n'a pas de sens. Chercher un \`seed\` du rapport annuel avant tout ancrage intrinsèque`;
      return o;
    }
    o.type = "incomplet"; o.evaOK = false;
    o.ko = `données insuffisantes pour mesurer le capital investi — ${manque.length ? manque.join(", ") + " absent(s) au dernier exercice" : "série de ROIC trop courte (moins de 3 exercices calculables)"}. Ce n'est pas un diagnostic de modèle économique mais un poste que la source ne sert pas : \`seed\` depuis le rapport annuel, ou une source plus profonde, avant tout ancrage intrinsèque`;
    return o;
  }

  /* FENÊTRE INSUFFISANTE. La brique extrapole H années depuis les exercices
     observés. Sous quatre exercices, elle affirme vingt ans à partir de trois
     points : ce n'est plus un modèle, c'est une opinion habillée en calcul. */
  if (der.annees.length < 4) {
    o.type = "fenetre_courte"; o.evaOK = false;
    o.ko = `${der.annees.length} exercice(s) seulement dans la série. La brique EVA extrapole vingt ans : sous quatre exercices le rapport entre ce qu'on observe et ce qu'on affirme dépasse 1 pour 7, et la médiane de ROIC n'a pas de sens. Chercher un \`seed\` du rapport annuel avant tout ancrage intrinsèque`;
    return o;
  }
  if (Number.isFinite(intensite) && intensite < 0.10 && !R.brut) {
    o.type = "float"; o.evaOK = false;
    o.ko = `capital investi à ${pct(intensite)} du chiffre d'affaires seulement. En dessous de 10 %, le ROIC ne mesure plus une rentabilité mais la finesse de son dénominateur — capital amorti, immatériel passé en charges, ou exploitation financée par les clients. Capitaliser vingt ans un taux obtenu par division par presque rien produit un nombre sans rapport avec l'entreprise : la brique EVA est refusée, la brique multiple prend l'ancrage`;
    return o;
  }
  if (Number.isFinite(ratioDen) && (ratioDen > 3 || ratioDen < 0.33) && !R.brut) {
    o.notes.push(`Les deux dénominateurs divergent d'un facteur ${num(Math.max(ratioDen, 1 / ratioDen), 1)} (ROIC côté actif ${pct(der.roicMedian)} contre côté financement ${pct(der.roicFinMedian)}). C'est la signature d'un financement par le cycle d'exploitation : le ${CLE_BASE(R.cle) === "roicFin" ? "côté financement" : "côté actif"} est retenu, mais l'écart se lit comme une information sur le modèle économique, pas comme une erreur.`);
  }

  // 4. TRÉSORERIE NETTE DOMINANTE — n'interdit rien, change la lecture.
  if (Number.isFinite(l.dn) && Number.isFinite(CI) && l.dn < 0 && Math.abs(l.dn) > CI * 0.5) {
    o.tresorerieDominante = true;
    /* CETTE NOTE AFFIRMAIT UNE CHOSE QUI N'EST PLUS VRAIE PARTOUT.
       « Elle est ajoutée telle quelle à la valeur » : exact tant que le
       capital investi déduit la trésorerie, faux sur la base brute où elle y
       figure déjà, et faux dès qu'une partie de cette trésorerie appartient
       aux clients. La note dit désormais ce que le modèle fait vraiment, et
       pose la seule question qui compte devant un tas de liquidités : à qui
       est-il ? */
    const fl = Number.isFinite(l.flottant) ? l.flottant : null;
    const tr = Number.isFinite(l.dette) ? l.dette - l.dn : null;
    o.notes.push(`Trésorerie nette de ${millions(-l.dn)}, soit ${pct(Math.abs(l.dn) / CI)} du capital investi.`
      + (fl !== null && Number.isFinite(tr)
        ? ` Flottant client saisi : ${millions(fl)} sur ${millions(tr)} de trésorerie — ${fl >= tr ? "la totalité de cette trésorerie est de l'argent de tiers, RIEN n'est ajoutable à la valeur des actionnaires" : "seul l'excédent de " + millions(tr - fl) + " appartient aux actionnaires et entre dans la valeur"}.`
        : ` ⚠️ FLOTTANT CLIENT NON SAISI : avant de lire cette trésorerie comme une réserve d'actionnaires, vérifier qu'elle n'est pas de l'argent encaissé d'avance pour le compte de clients ou de mandants — c'est le cas des modèles qui encaissent avant de livrer (billetterie, voyage, assurance, paiement) ; ailleurs, la question se tranche en une ligne du rapport annuel.`)
      + ` La part réellement ajoutée à la valeur dépend de la base de capital investi retenue, et elle est publiée avec la brique EVA.`);
  }

  // 5. INTENSITÉ CAPITALISTIQUE — diagnostic, jamais amputation.
  if (Number.isFinite(intensite)) {
    o.intensite = intensite;
    if (intensite < 0.25) {
      o.type = "asset_light";
      o.notes.push(`Capital investi à ${pct(intensite)} du chiffre d'affaires : société asset-light. La brique EVA s'y lit davantage comme une capitalisation du résultat opérationnel que comme un modèle de rentabilité du capital — le contrôle de sortie en multiple de NOPAT est ici la lecture qui compte.`);
    } else if (intensite > 1.5) {
      o.type = "capitalistique";
      o.notes.push(`Capital investi à ${pct(intensite)} du chiffre d'affaires : société très capitalistique. Le socle comptable pèse lourd dans la valeur et le sur-rendement peu — vérifier que les acquisitions passées ne gonflent pas artificiellement le capital investi.`);
    }
  }
  return o;
}

function ancrageEVA(der, wacc, H, actions, opt) {
  const o = { ko: null, notes: [] };
  if (!Number.isFinite(wacc) || wacc <= 0) return { ko: "WACC non dérivable" };
  if (!Number.isFinite(actions) || actions <= 0) return { ko: "nombre d'actions indisponible" };
  const dern = der.annees[der.annees.length - 1];
  if (!dern) return { ko: "aucun exercice exploitable" };

  /* ══ AIGUILLAGE UNIQUE ══
     Un seul juge décide si cette brique s'applique : `profilSociete`. Les
     garde-fous qui vivaient ici — capital investi négatif, bilan bancaire,
     intensité capitalistique — y ont été absorbés.
     POURQUOI CE DÉDOUBLONNAGE ÉTAIT URGENT : tant que les deux couches
     coexistaient, l'ancienne s'exécutait la première et masquait la nouvelle.
     Adyen sortait sur « capital investi négatif » sans que le diagnostic de
     série non homogène ne soit jamais consulté — le bon refus pour la
     mauvaise raison, et un message qui n'orientait vers aucune action. */
  const prof = (opt && opt.profil) ? opt.profil : profilSociete(der, opt);
  o.profil = prof;
  if (!prof.evaOK) return { ko: prof.ko, profilNonIndustriel: true, profil: prof };
  for (const n of prof.notes) o.notes.push(n);

  const R = roicRetenu(der);
  let CI0 = R.CI0, roic0 = R.mediane;
  const base = R.base;
  if (!Number.isFinite(roic0)) return { ko: "ROIC médian non calculable", profil: prof };
  const l = der.lignes[dern];

  /* NOPAT DE RÉFÉRENCE DE LA BRIQUE — le même que celui qui a produit le ROIC
     retenu. Trois usages en dépendent : le taux de rétention qui fait croître
     le capital, le ROIC du dernier exercice, et le contrôle de plausibilité en
     sortie. Les faire diverger reviendrait à comparer une valeur bâtie sur un
     numérateur à un résultat mesuré sur un autre. */
  const RTeff = !!(R.retraite && Number.isFinite(l.nopatRet));
  const nopatRef = RTeff ? l.nopatRet : (Number.isFinite(l.nopat) ? l.nopat : null);
  o.retraite = RTeff;
  if (R.retraite && !RTeff) o.notes.push("Retraitement du numérateur actif sur la série mais NON servi sur le dernier exercice : la brique repart du NOPAT publié pour ne pas mélanger deux définitions sur la même valeur.");
  if (RTeff && Number.isFinite(R.medianeComptable)) {
    o.notes.push(`ROIC retenu ${pct(roic0)} après retraitement de l'amortissement des incorporels d'acquisition, contre ${pct(R.medianeComptable)} sur le résultat d'exploitation publié. Le goodwill et les incorporels acquis restent AU DÉNOMINATEUR : le prix payé n'est pas effacé, seule la charge qui le facturait une seconde fois l'est.`);
  }

  const roicDern = R.brut
    ? ((Number.isFinite(nopatRef) && Number.isFinite(R.CI0) && R.CI0 > 0) ? nopatRef / R.CI0 : null)
    : l[R.cle];
  /* ══ LA FORME DU FADE SE DÉDUIT DE LA TRAJECTOIRE, ELLE N'EST PLUS FIXE ══
     Le modèle appliquait « plateau » à toutes les sociétés : ROIC maintenu à
     son niveau de départ pendant la moitié de l'horizon, puis extinction. Ce
     plateau encode une affirmation — l'avantage tient AUJOURD'HUI — et il ne
     doit donc pas s'appliquer à une société dont les chiffres disent le
     contraire.
     Novo Nordisk l'a révélé : ROIC de 83,1 % à 72,3 % puis 55,8 % sur trois
     exercices, FCF de 83,1 à 59,0 Md DKK depuis 2023, capex multiplié par
     cinq — et le serveur maintenait 55,8 % dix ans en palier avant de
     commencer à l'éteindre. L'ancrage sortait 64,5 % AU-DESSUS de Morningstar,
     seul cas du portefeuille dans ce sens, et ce n'est pas un hasard : c'est
     la seule ligne en déclin de rentabilité franc et continu.
     RÈGLE : trois exercices consécutifs de baisse du ROIC ⇒ fade LINÉAIRE, qui
     décroît dès la première année au lieu d'attendre la mi-horizon. Le seuil
     de trois est celui que le cadre utilise déjà pour la décélération
     organique — on ne crée pas un critère de plus, on réutilise le sien.
     PENSÉE INVERSE : une société cyclique en creux verrait son ROIC monter,
     donc garderait le plateau ; et un accident isolé suivi d'un plateau ne
     déclenche pas, puisqu'il faut trois baisses D'AFFILÉE. Le risque restant
     est de pénaliser une phase d'investissement lourde qui paiera plus tard —
     mais dans ce cas le modèle doit se tromper du côté prudent, et c'est
     précisément ce qu'il fait ici. */
  const traj = trajectoireROIC(der, R);
  o.traj = traj;
  o.baissesConsecutives = traj.baisses;
  let forme = "plateau", formeNote = null;
  if (traj.fadeLineaire) {
    forme = "lineaire";
    formeNote = `ROIC en repli sur ${traj.baisses} exercices consécutifs (${pct(traj.serie[traj.serie.length - 1 - traj.baisses])} → ${pct(traj.serie[traj.serie.length - 1])}). Le fade démarre dès la première année au lieu d'attendre la mi-horizon : maintenir en palier une rentabilité qui recule depuis trois ans reviendrait à parier contre les chiffres publiés.`;
  }

  if (Number.isFinite(roicDern) && roicDern < roic0 * 0.80) {
    o.notes.push(`ROIC du dernier exercice ${pct(roicDern)} contre une médiane de ${pct(roic0)} : dégradation de ${pct(1 - roicDern / roic0)}. Le plus bas est retenu — capitaliser vingt ans une rentabilité déjà perdue serait la première façon de se tromper sur un compounder. Vérifier si le décrochage est un accident nommé ou une tendance.`);
    roic0 = roicDern;
    o.degradation = true;
  }

  /* INTENSITÉ CAPITALISTIQUE — remplace un ancien plafond de ROIC à 50 %.
     CE PLAFOND ÉTAIT UNE ERREUR, et une erreur biaisée dans le mauvais sens.
     L'excédent vaut (ROIC − WACC) × CI, c'est-à-dire NOPAT − WACC × CI : quand
     le capital investi tend vers zéro, l'excédent tend vers le NOPAT et non
     vers l'infini. Le modèle est auto-borné par construction. Plafonner le
     ROIC cassait cette identité en amputant le NOPAT lui-même — sur un cas
     testé à 4 286 % de ROIC, le plafond ramenait la valeur à 1 % de sa valeur
     correcte. Il frappait donc exactement les sociétés asset-light à marque
     forte, celles qu'on cherche.
     CE QUI REMPLACE : un DIAGNOSTIC publié, jamais une amputation. Sous 15 %
     de capital investi rapporté au chiffre d'affaires, le ROIC cesse d'être
     lisible comme un taux de rentabilité — la brique se lit alors comme une
     capitalisation du NOPAT sur H années, ce qui reste sain mais se dit. */
  const intensite = prof.intensite !== undefined ? prof.intensite : null;
  o.intensite = intensite;
  o.denominateurFragile = prof.type === "asset_light";
  if (roic0 <= wacc) o.notes.push(`ROIC médian ${pct(roic0)} sous le WACC ${pct(wacc)} : aucun sur-rendement à actualiser, la valeur se réduit au capital investi`);

  /* CROISSANCE DU CAPITAL INVESTI. Théorique = taux de rétention × ROIC, mais
     PLAFONNÉE au CAGR du CA démontré : une société ne fait pas croître son
     capital productif plus vite que son activité sur 20 ans sans que le ROIC
     s'effondre, ce que le fade modélise déjà. Bornes dures 0-12 %. */
  let g = null, gNote = null;
  const nopat = nopatRef;
  const rendu = (Number.isFinite(l.dividendes) ? Math.abs(l.dividendes) : 0) + (Number.isFinite(l.buybacks) ? Math.abs(l.buybacks) : 0);
  if (nopat && nopat > 0) {
    const b = Math.min(1, Math.max(0, 1 - rendu / nopat));
    g = b * roic0;
    gNote = `rétention ${pct(b)} × ROIC ${pct(roic0)}`;
  }
  const gCA = Number.isFinite(der.cagr.ca.retenu) ? der.cagr.ca.retenu : null;
  if (g === null && gCA !== null) { g = gCA; gNote = "CAGR du CA retenu (rétention non calculable)"; }
  if (g !== null && gCA !== null && g > gCA) { g = gCA; gNote += `, plafonnée au CAGR du CA ${pct(gCA)}`; }
  if (g === null) { g = 0; gNote = der.rupture ? "CAGR non exploitable (série non homogène) et rétention non calculable — capital investi figé" : "ni rétention ni CAGR exploitables — capital investi figé, hypothèse volontairement conservatrice"; }
  if (g < 0) { g = 0; gNote += ", bornée à 0 %"; }

  /* P4 — LE CAPITAL NE PEUT PAS COMPOSER PLUS VITE QUE LE TAUX D'ACTUALISATION.
     C'est la faille qui a produit une fair value de 665 € sur un titre à 206 €.
     Chez GTT : capital investi 311 M, ROIC 144 %, WACC 5,1 %, croissance du
     capital plafonnée au « CAGR du CA » de 37,7 %. Le terme actualisé de
     l'année i vaut (r − w) × CI₀ × (1+g)ⁱ ÷ (1+w)ⁱ : quand g dépasse w, le
     ratio (1+g)/(1+w) = 1,31 et chaque terme est 31 % plus gros que le
     précédent. La somme ne converge pas, elle EXPLOSE. Mesuré : capital
     investi porté de 0,31 Md à 118,9 Md € en vingt ans, soit un multiple de
     383 sur un marché — les méthaniers GNL — qui n'a pas cette taille.
     Le commentaire qui affirmait le modèle « auto-borné par construction »
     n'était vrai que pour g ≤ 0. La borne « g ≤ ROIC de l'année » est une
     identité comptable exacte et parfaitement inopérante ici : à 144 % de
     ROIC elle ne mord jamais.

     DEUX CORRECTIFS, cumulatifs.
     (a) FADE DE g, même forme que le fade du ROIC : la piste de
         réinvestissement se referme en même temps que l'avantage, il n'y a
         aucune raison de faire converger le second en laissant le premier
         constant.
     (b) PLAFOND AU WACC. Justification, et ce n'est pas un calibrage : le
         modèle affirme déjà que le ROIC rejoint le WACC en H années. Si le
         capital compose simultanément au-dessus du taux d'actualisation, la
         valeur devient une course entre une base qui enfle et un spread qui
         s'amincit — un point de bascule que ce modèle n'a jamais été conçu
         pour arbitrer, et du mauvais côté duquel il diverge. Plafonner g au
         WACC rend le flux non explosif par construction et laisse la valeur
         portée par le SPREAD, ce à quoi la brique sert.

     MESURE. GTT : 2 379,21 € → 177,81 €, soit 14,6× le NOPAT — à l'intérieur
     de la plage 8-17× que le modèle publie lui-même comme normale, sans
     qu'aucun seuil n'ait été calibré pour y arriver. Le fade seul ne
     suffisait pas (1 870 €, capital final encore 39,6 Md) : c'est le plafond
     qui fait le travail. NON-RÉGRESSION sur les cas sains : UMG 11,24 →
     11,07 (−1,6 %), Siemens Healthineers 25,74 → 25,67 (−0,3 %). Un
     garde-fou invisible sur ce qui va bien et décisif sur ce qui casse.
     RIEN N'EST CACHÉ : quand le plafond mord, la valeur sans plafond est
     publiée en sensibilité et le coût de la contrainte est nommé. */
  o.gBrut = g;
  o.gPlafonneAuWACC = false;
  if (Number.isFinite(wacc) && g > wacc) {
    o.gPlafonneAuWACC = true;
    gNote += `, PLAFONNÉE au WACC ${pct(wacc)} (croissance brute ${pct(g)})`;
  }
  /* ══ DOMAINE DE VALIDITÉ — LA BRIQUE DEVIENT UN PLANCHER, ET LE DIT ══
     Le plafond P4 empêche la divergence, il ne rend pas le modèle pertinent
     pour autant. Quand la croissance brute du capital dépasse le WACC de
     moitié, la brique cesse de représenter la société et se met à représenter
     sa base installée : elle répond alors à « que vaut ce qui existe déjà ? »
     et non à « que vaut cette société ? ». Les deux questions sont
     légitimes, la seconde n'est simplement pas celle-là.
     Le dire change la lecture de la blended : une composante étiquetée
     PLANCHER ne se moyenne pas de la même façon qu'une estimation centrale,
     et c'est au lecteur de le savoir plutôt qu'au serveur d'en décider seul
     en modifiant une pondération que le cadre fixe par écrit. */
  if (Number.isFinite(wacc) && Number.isFinite(o.gBrut) && o.gBrut > 1.5 * wacc) {
    o.plancherCroissance = true;
    o.notes.push(`⚠️ **Lecture PLANCHER, pas estimation centrale.** La croissance du capital ressort à ${pct(o.gBrut)} avant plafonnement, soit plus d'une fois et demie le WACC de ${pct(wacc)} : le modèle ne sait pas représenter ce rythme de réinvestissement et le ramène au taux d'actualisation. Ce que cette brique chiffre est donc la valeur de la BASE INSTALLÉE à rentabilité gelée — un plancher, en dessous duquel la société ne devrait pas se payer, jamais une estimation de ce qu'elle vaut si sa trajectoire se poursuit.`);
  }
  gNote += `, puis éteinte vers ${pct(TERMINAL_G)} sur la seconde moitié de l'horizon`;

  const dn = Number.isFinite(l.dn) ? l.dn : 0;

  /* ══ P19/1 — LA TRÉSORERIE NE PEUT PAS ÊTRE COMPTÉE DEUX FOIS ══
     Le modèle faisait « capital investi + sur-rendements actualisés − DETTE
     NETTE ». Sur une base qui déduit la trésorerie du capital investi (côté
     actif, côté financement) c'est exact, et c'est la forme standard du
     résultat résiduel : la trésorerie sort du capital d'un côté et rentre
     dans la valeur de l'autre, une seule fois.
     Sur le capital employé BRUT, la trésorerie n'a JAMAIS été déduite du
     capital. Elle est déjà dedans. La retrancher une seconde fois sous forme
     de dette nette l'ajoute donc à la valeur alors qu'elle y figure déjà —
     un double compte pur, dont l'ampleur est la trésorerie elle-même.
     Vérification par l'identité : capital investi − dette nette doit valoir
     les capitaux propres comptables, rien d'autre.
       · côté financement : (dette + CP − trésorerie) − (dette − trésorerie)
         = CP ✅
       · employé brut     : (dette + CP) − (dette − trésorerie)
         = CP + trésorerie ❌ — la trésorerie en trop, une fois
     Sur CTS Eventim le poste vaut environ 1,2 Md pour 96 millions d'actions,
     soit une douzaine d'euros par action sur un ancrage de trente-sept : le
     tiers de la valeur intrinsèque était de l'argent compté deux fois. Et il
     s'agit précisément de la société dont la trésorerie appartient aux
     acheteurs de billets et aux organisateurs.
     CORRECTIF : sur la base brute on ne retranche que la DETTE BRUTE.
     PENSÉE INVERSE — le correctif peut-il casser une société ordinaire ?
     Non : la base brute n'est retenue que lorsque les deux dénominateurs par
     soustraction sont inexploitables. Partout ailleurs `dn` est inchangé, au
     signe et au centime près. Le risque symétrique — sous-évaluer une
     société réellement assise sur une trésorerie d'actionnaires — est traité
     par la ligne suivante : cette trésorerie est déjà DANS le capital investi
     et rapporte donc le ROIC dans le modèle, elle n'est pas perdue.
     ══ P19/2 — LA TRÉSORERIE AJOUTABLE EST NETTE DU FLOTTANT CLIENT ══
     Sur la base d'exploitation, la trésorerie est hors du capital investi :
     elle doit donc bien être ajoutée. Mais pas en totalité. L'argent des
     clients encaissé d'avance dort sur le même compte en banque que celui
     des actionnaires, et lui seul appartient aux actionnaires. Quand le
     flottant est saisi, on n'ajoute que l'excédent ; quand il ne l'est pas,
     les deux bornes sont publiées et aucune n'est choisie en silence. */
  const flott = Number.isFinite(l.flottant) ? l.flottant : null;
  const tresor = (Number.isFinite(l.dette) && Number.isFinite(l.dn)) ? l.dette - l.dn : null;
  let dnEffectif = dn, dnNote = null;

  if (R.brut) {
    dnEffectif = Number.isFinite(l.dette) ? l.dette : dn;
    if (Number.isFinite(tresor) && tresor > 0) {
      dnNote = `Base brute : la trésorerie de ${millions(tresor)} est DÉJÀ comprise dans le capital investi. Seule la dette brute (${millions(dnEffectif)}) est retranchée — la retrancher en dette nette l'ajouterait une seconde fois à la valeur.`;
    }
  } else if (CLE_BASE(R.cle) === "roicExp" && Number.isFinite(tresor)) {
    const ajoutable = flott !== null ? Math.max(0, tresor - flott) : tresor;
    dnEffectif = (Number.isFinite(l.dette) ? l.dette : 0) - ajoutable;
    dnNote = flott !== null
      ? `Base d'exploitation : trésorerie ${millions(tresor)}, flottant client saisi ${millions(flott)} — seul l'excédent de ${millions(ajoutable)} est ajouté à la valeur, le reste appartient aux clients.`
      : `Base d'exploitation : trésorerie ${millions(tresor)} ajoutée en totalité, FLOTTANT CLIENT NON SAISI. Si tout ou partie de cette trésorerie est de l'argent client, la valeur est surestimée d'autant — jusqu'à ${millions(tresor)} au total. Saisir le flottant par \`seed\` pour lever la borne.`;
  } else if (flott !== null && Number.isFinite(tresor) && flott > 0) {
    const ajoutable = Math.max(0, tresor - flott);
    dnEffectif = (Number.isFinite(l.dette) ? l.dette : 0) - ajoutable;
    dnNote = `Trésorerie ${millions(tresor)} dont ${millions(flott)} de flottant client : seul l'excédent de ${millions(ajoutable)} entre dans la valeur.`;
  }
  if (dnNote) o.notes.push(dnNote);
  o.dnEffectif = dnEffectif; o.dnBrut = dn; o.flottant = flott; o.tresorerie = tresor;

  /* FORME DU FADE — le paramètre le plus lourd du modèle, et il était faux.
     Un fade linéaire dès la première année contredit le verdict de moat
     lui-même : si l'avantage est intact aujourd'hui, l'érosion n'a pas
     commencé. Surtout, l'aire sous la courbe d'un fade linéaire sur H ans
     vaut la moitié de celle d'un maintien sur H ans — étiqueter « Wide Moat,
     20 ans » puis éroder dès t=1 n'accordait donc que DIX ans d'avantage
     effectif. Mesuré : facteur 1,58 entre les deux formes sur un profil de
     compounder, ce qui suffisait à faire diverger cette brique de la brique
     multiple sur les cinq profils testés.
     RETENU : plateau sur la première moitié de H, érosion linéaire vers le
     WACC sur la seconde. Fidèle à ce que le verdict affirme — l'avantage
     tient, puis se referme — et intermédiaire entre les deux extrêmes. Le
     choix ne se cache pas : les trois formes sont publiées en sensibilité. */
  const facteurFade = (i, h, forme) => {
    if (forme === "lineaire") return 1 - i / h;
    if (forme === "maintien") return 1;
    return i <= h / 2 ? 1 : 1 - (i - h / 2) / (h / 2);   // plateau puis fade
  };

  /* calc(w, h, forme, sansPlafond) — sansPlafond sert UNIQUEMENT à publier ce
     que la contrainte P4 coûte. Elle n'alimente aucune valeur retenue. */
  const calc = (w, h, forme, sansPlafond) => {
    let CI = CI0, pv = 0;
    for (let i = 1; i <= h; i++) {
      const f = facteurFade(i, h, forme || "plateau");
      const r = w + (roic0 - w) * f;
      pv += (r - w) * CI / Math.pow(1 + w, i);
      /* Croissance du capital de l'année i : elle s'éteint vers la croissance
         terminale sur la même forme que le ROIC, puis reste bornée par le
         taux d'actualisation (P4) et par le ROIC de l'année — cette dernière
         borne est une identité comptable : on ne réinvestit pas plus que ce
         que le capital rapporte. */
      let gi = TERMINAL_G + (g - TERMINAL_G) * f;
      if (!sansPlafond && Number.isFinite(w)) gi = Math.min(gi, w);
      CI = CI * (1 + Math.min(gi, Math.max(0, r)));
    }
    return { v: (CI0 + pv - dnEffectif) / actions, CIfin: CI };
  };

  if (formeNote) o.notes.push(formeNote);
  o.forme = forme;
  const R0 = calc(wacc, H, forme);
  const v = R0.v;
  o.CIfin = R0.CIfin;
  if (Number.isFinite(o.CIfin) && CI0 > 0) o.multipleCapital = o.CIfin / CI0;
  if (!Number.isFinite(v) || v <= 0) return { ko: "valeur par action non positive — capital investi inférieur à la dette nette, brique EVA non publiable" };

  /* CONTRÔLE DE PLAUSIBILITÉ EN SORTIE, jamais en entrée. Plutôt que de brider
     un input — ce que faisait l'ancien plafond de ROIC, à tort — on vérifie ce
     que la valeur produite représente en multiple du résultat opérationnel net
     d'impôt. C'est lisible, comparable d'une société à l'autre, et ça n'ampute
     rien : au-delà de 25× le NOPAT la valeur est SIGNALÉE, pas corrigée. Ordre
     de grandeur : le modèle rend ~7 à 10× le NOPAT sur des paramètres usuels,
     et ne dépasse 25× que si la croissance du capital approche le WACC sur un
     horizon long — hypothèse qui doit alors être défendue explicitement. */
  const nopatAction = (Number.isFinite(nopatRef) && nopatRef > 0) ? nopatRef / actions : null;
  if (nopatAction) {
    o.multipleNopat = v / nopatAction;
    /* P6 — UN GARDE-FOU QUI SIGNALE SANS EXCLURE N'EST PAS UN GARDE-FOU.
       Ce contrôle s'allumait déjà sur GTT — 197× le NOPAT — et la valeur
       partait quand même dans l'ancrage, puis dans la blended à 40 %, puis
       dans la décote qui conditionne le point PRIX. Un avertissement que
       personne ne peut actionner à l'intérieur d'un calcul automatique est un
       ornement.
       Deux paliers, parce que 25× n'est pas 60× :
       · 25-40× → la valeur reste dans l'ancrage, signalée. Zone où un
         compounder asset-light authentique peut légitimement se trouver.
       · >40× → brique EXCLUE de l'ancrage. La brique multiple prend 100 %,
         exactement comme sur un bilan bancaire. La valeur EVA reste publiée
         comme information, elle ne pondère plus rien.
       Pourquoi ne pas simplement écrêter à 25× ? Parce qu'écrêter produit un
       nombre faux d'apparence normale, qui traverse ensuite tout le système
       sans laisser de trace. Refuser laisse une trace. */
    if (o.multipleNopat > 40) {
      o.plausibiliteDouteuse = true;
      return {
        ko: `valeur de ${num(o.multipleNopat, 0)}× le NOPAT par action, au-delà du seuil de refus de 40×. Le modèle rend 8 à 17× sur des paramètres usuels : un tel niveau signale que les hypothèses de croissance portent le résultat, pas la rentabilité constatée. La brique EVA est écartée de l'ancrage — sa valeur indicative ${num(v, 2)} reste publiée mais ne pondère rien, la brique multiple prend l'ancrage`,
        valeurIndicative: v, multipleNopat: o.multipleNopat, profil: prof, notes: o.notes
      };
    }
    if (o.multipleNopat > 25) {
      o.notes.push(`Valeur de ${num(o.multipleNopat, 0)}× le NOPAT par action. Au-delà de 25×, la combinaison croissance du capital ${pct(g)} / WACC ${pct(wacc)} sur ${H} ans porte l'essentiel du résultat : la vérifier avant de s'en servir, plutôt que la retenir telle quelle. Au-delà de 40× la brique serait écartée.`);
      o.plausibiliteDouteuse = true;
    }
    /* ══ P20 — LE PLANCHER QUI MANQUAIT, SYMÉTRIQUE DU PLAFOND DE 40× ══
       Constaté sur Broadcom le 03/09/2026 : ancrage propre à 6,88 USD pour une
       société qui dégage 5,16 USD de NOPAT par action, soit 1,3× — publié,
       pondéré à 15 % de la blended, et faisant tomber la décote de 40,0 % à
       21,6 %. Le nombre a traversé tout le système sans qu'aucun contrôle ne
       le retienne, parce que TOUS les contrôles regardaient vers le haut.
       POURQUOI UN PLANCHER EST LÉGITIME ALORS QU'UN PLAFOND L'EST DÉJÀ :
       l'argument est arithmétique, pas prudentiel. À ROIC exactement égal au
       WACC, la brique rend le capital investi, soit 1/ROIC ≈ 9 à 11× le NOPAT.
       Le modèle publie lui-même 8 à 17× comme plage usuelle. Pour descendre
       sous 4×, il faut soit un sur-rendement profondément négatif capitalisé
       vingt ans, soit une dette nette qui dévore une base déjà décotée — dans
       les deux cas le résultat est porté par autre chose que la rentabilité
       mesurée, exactement le reproche fait aux valeurs au-dessus de 40×.
       CE QUE CE PLANCHER NE FAIT PAS : sauver un value trap. Le seuil est
       exprimé en multiple du NOPAT, donc il se contracte avec le résultat.
       Une société qui ne gagne presque rien a un NOPAT presque nul, un
       plancher presque nul, et garde son ancrage bas — c'est bien ce qu'on
       veut. Le plancher ne mord QUE sur une société qui gagne beaucoup et à
       laquelle le modèle attribue presque rien : la signature d'un numérateur
       et d'un dénominateur qui ne parlent pas de la même chose, jamais celle
       d'une destruction de valeur.
       PENSÉE INVERSE — une société en déclin réel dont le NOPAT reste élevé
       une dernière année passerait-elle au travers ? Oui, et c'est traité
       ailleurs : trois exercices de baisse du ROIC déclenchent le fade
       linéaire, et le ROIC du dernier exercice remplace la médiane dès qu'il
       est inférieur de 20 %. Le plancher ne désarme aucun de ces deux
       mécanismes, il refuse seulement de publier leur résultat quand celui-ci
       cesse d'avoir un sens économique. */
    if (o.multipleNopat < 4) {
      o.plausibiliteDouteuse = true;
      return {
        ko: `valeur de ${num(o.multipleNopat, 1)}× le NOPAT par action, sous le seuil de refus de 4×. Le modèle rend 8 à 17× sur des paramètres usuels, et 1/ROIC — soit environ ${Number.isFinite(roic0) && roic0 > 0 ? num(1 / roic0, 0) : "9 à 11"}× — au point où le ROIC égale le WACC. Descendre sous 4× exige soit un sur-rendement négatif capitalisé ${H} ans, soit une dette nette qui dévore une base déjà décotée : dans les deux cas la valeur décrit autre chose que la rentabilité mesurée. La brique EVA est écartée de l'ancrage — sa valeur indicative ${num(v, 2)} reste publiée mais ne pondère rien${RTeff ? "" : ", et le premier remède à tester est le retraitement du numérateur (`seed` de l'amortissement des incorporels d'acquisition) si le goodwill pèse au dénominateur"}. BASE DE CAPITAL INVESTI RETENUE PAR CETTE BRIQUE : ${Number.isFinite(R.CI0) ? num(R.CI0 / 1e9, 2) + " Md" : "non calculable"} (${R.base || "base non nommée"}). ⚠️ C'EST LE TEST QUI TRANCHE, et il départage deux causes aux remèdes OPPOSÉS : si cette base est IDENTIQUE à celle du ROIC publié par \`dossier\`, la brique a tout ce qu'il lui faut et son refus est un REFUS DE DOMAINE — le modèle « capital investi + sur-rendements » ne peut structurellement pas approcher le prix d'une société dont les profits croissent sans que le capital croisse (licences et données, plateforme, acquéreur en série). La valeur se lit alors comme un PLANCHER hors pondération, cause nommée, et il n'y a rien à corriger. Si les deux bases DIFFÈRENT, ce sont les postes de bilan qui manquent (\`intangTot\`, \`receivables\`, \`payables\` en 404) : la base est amputée, la dette nette la dévore, et le remède est un \`seed\`. Une implausibilité appelle une correction de code, un refus de domaine appelle une publication en plancher et l'arrêt des recherches`,
        valeurIndicative: v, multipleNopat: o.multipleNopat, plancher: true, profil: prof, notes: o.notes
      };
    }
    /* ══ P21 — LE REFUS DE DOMAINE, ET POURQUOI IL EXIGE DEUX CLÉS ══
       Le plancher de 4× a bien empêché Broadcom de publier 6,88 USD, mais le
       retraitement du numérateur l'a fait remonter à 27,58 — soit 4,07× le
       NOPAT, un centième au-dessus du refus. La valeur est passée, et elle
       reste absurde : 135 Md USD de valeur des capitaux propres pour une
       société qui dégage 39 Md USD de flux disponibles par an.
       DIAGNOSTIC, ET IL N'EST PAS UNE QUESTION DE CALIBRAGE. Ce modèle crée
       de la valeur d'UNE seule façon : un écart de rentabilité appliqué à une
       base de capital qui grossit. Il ne sait donc pas représenter une
       société dont les profits croissent SANS que son capital croisse —
       Broadcom passe de 26,9 à 39,4 Md USD de flux disponibles avec 1,0 Md de
       dépenses d'investissement sur neuf mois, soit 1,4 % de son chiffre
       d'affaires. Dans le monde du modèle, ce qui n'immobilise rien ne
       rapporte rien. Le biais est déjà écrit trois blocs plus bas ; ce qui
       manquait, c'est d'en TIRER LA CONSÉQUENCE au lieu de pondérer le
       résultat à 15 % après l'avoir signalé.
       DEUX CLÉS OBLIGATOIRES, et c'est tout le dispositif anti-régression :
       (1) la SORTIE doit déjà être hors de la plage que le modèle publie
           lui-même comme normale — moins de 6× le NOPAT contre 8 à 17× ;
       (2) une CAUSE d'entrée doit être nommée et mesurée.
       Une société ordinaire ne franchit jamais la première clé : sa brique
       atterrit dans la plage usuelle et rien ne se déclenche, quels que
       soient son goodwill ou sa croissance. C'est la garantie que ce refus
       ne touche que les cas où le modèle a DÉJÀ produit un résultat qu'il
       désavoue.
       PENSÉE INVERSE — retire-t-on la voix prudente au pire moment ? C'est
       l'objection sérieuse : sur un semi-conducteur en haut de cycle, le
       ROIC du dernier exercice dépasse mécaniquement sa médiane, et c'est
       exactement là qu'on veut un ancrage sobre. Réponse : la valeur n'est
       pas jetée, elle est RECLASSÉE EN PLANCHER et publiée comme telle. Ce
       qui cesse, c'est de moyenner un plancher avec trois estimations
       centrales comme s'ils étaient de même nature — une moyenne entre « ce
       que vaut la base installée » et « ce que vaut l'entreprise » ne
       répond à aucune des deux questions. */
    const partGWm = Number.isFinite(der.goodwillPartMedian) ? der.goodwillPartMedian : null;
    const causes = [];
    if (Number.isFinite(roicDern) && Number.isFinite(roic0) && roic0 > 0 && roicDern >= 1.5 * roic0) {
      causes.push(`ROIC du dernier exercice ${pct(roicDern)} contre une médiane de ${pct(roic0)}, soit ${num(roicDern / roic0, 2)}× — la série n'est pas stationnaire, la médiane décrit une société plus petite que celle d'aujourd'hui`);
    }
    if (o.plancherCroissance) {
      causes.push(`croissance brute du capital ${pct(o.gBrut)} contre un WACC de ${pct(wacc)} — le modèle ne sait pas représenter ce rythme de réinvestissement et le ramène au taux d'actualisation`);
    }
    if (Number.isFinite(partGWm) && partGWm >= 0.50) {
      causes.push(`goodwill à ${pct(partGWm)} du capital investi — le dénominateur est majoritairement un PRIX PAYÉ, pas un actif productif dont la croissance porterait les profits`);
    }
    if (o.multipleNopat < 6 && causes.length) {
      o.plausibiliteDouteuse = true;
      return {
        ko: `HORS DOMAINE — valeur de ${num(o.multipleNopat, 1)}× le NOPAT par action, sous la plage usuelle de 8 à 17× que ce modèle publie lui-même, ET cause d'entrée nommée : ${causes.join(" · ")}. Ce modèle ne crée de la valeur qu'en appliquant un écart de rentabilité à une base de capital qui grossit : il sous-estime structurellement, et toujours dans le même sens, une société dont les profits croissent sans que son capital croisse. La valeur de ${num(v, 2)} reste publiée comme PLANCHER de la base installée — ce en dessous de quoi la société ne devrait pas se payer — et ne pondère plus l'ancrage, parce qu'un plancher ne se moyenne pas avec des estimations centrales`,
        valeurIndicative: v, multipleNopat: o.multipleNopat, plancher: true, horsDomaine: true,
        causesPlancher: causes, profil: prof, notes: o.notes
      };
    }
    if (o.multipleNopat < 6) {
      o.notes.push(`Valeur de ${num(o.multipleNopat, 1)}× le NOPAT par action, sous la plage usuelle de 8 à 17× — mais AUCUNE cause d'entrée n'est nommable : la série est stationnaire, le capital ne croît pas au-delà du WACC et le goodwill ne domine pas le dénominateur. Le chiffre est donc tenu pour une mesure et non pour un artefact : soit le sur-rendement est négatif sur la fenêtre, soit la dette nette pèse lourd face au capital investi. Sous 4× la brique serait écartée.`);
      o.plausibiliteDouteuse = true;
    }
  }

  /* ══ BIAIS DIRECTIONNEL, NOMMÉ UNE FOIS ══
     Ce modèle gèle le ROIC à sa médiane et ne fait croître que la BASE de
     capital. Il ne sait donc pas représenter une société dont la rentabilité
     PAR UNITÉ de capital s'améliore — marges qui montent, mix qui bascule
     vers le récurrent. Sur ces cas il sous-estime, structurellement et
     toujours dans le même sens.
     C'est exactement le biais INVERSE de la brique multiple, qui suppose que
     le marché a eu raison de payer ce qu'il a payé. Deux biais connus et
     opposés, moyennés, valent mieux qu'un seul biais connu : c'est la seule
     raison pour laquelle cette brique reste dans le système.
     Rapport preuve / affirmation : il est publié tel quel, sans jugement —
     extrapoler vingt ans depuis quatre exercices est un rapport de 1 à 5, et
     c'est au lecteur de décider ce qu'il en fait. */
  o.nbExercices = der.annees.length;
  o.ratioExtrapolation = der.annees.length > 0 ? H / der.annees.length : null;
  o.valeur = v;
  o.CI0 = CI0; o.roic0 = roic0; o.g = g; o.gNote = gNote; o.H = H; o.wacc = wacc; o.dn = dnEffectif; o.actions = actions; o.base = base;
  o.sensH = [calc(wacc, Math.max(3, H - 5), forme).v, calc(wacc, H + 5, forme).v];
  o.sensW = [calc(wacc + 0.005, H, forme).v, calc(wacc - 0.005, H, forme).v];
  // Le choix de forme est publié comme une sensibilité, pas enfoui dans le code.
  o.sensForme = { lineaire: calc(wacc, H, "lineaire").v, plateau: calc(wacc, H, "plateau").v, maintien: calc(wacc, H, "maintien").v };
  if (o.gPlafonneAuWACC) {
    const sp = calc(wacc, H, forme, true);
    o.valeurSansPlafond = sp.v;
    o.notes.push(`Croissance du capital plafonnée au WACC : ${pct(o.gBrut)} brute ramenée à ${pct(wacc)}. Sans ce plafond la brique rendrait ${num(sp.v, 2)} par action et porterait le capital investi à ${millions(sp.CIfin)} en ${H} ans, contre ${millions(o.CIfin)} avec. Le chiffre sans plafond est publié pour que la contrainte se voie, il n'entre dans aucun ancrage.`);
  }
  if (opt && opt.exercice) o.exercice = opt.exercice;
  return o;
}

const EPV_TAUX_OBSTACLE = 0.10;

const EPV_MIN_EXERCICES = 5;

const EPV_FENETRE = 5;

const EPV_METHODE = "w326-marge5";

function ancrageEPV(der, px) {
  const o = { ko: null };
  const ans = (der && der.annees) || [];
  if (ans.length < EPV_MIN_EXERCICES) return { ko: `${ans.length} exercice(s) — un bénéfice NORMALISÉ n'a pas de sens sous ${EPV_MIN_EXERCICES}, la médiane ne neutraliserait aucun cycle` };
  const med = x => { const y = x.slice().sort((a, b) => a - b); const m = y.length >> 1; return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2; };
  const pts = [], taux = [];
  for (const a of ans) {
    const l = der.lignes[a] || {};
    if (Number.isFinite(l.ebit) && Number.isFinite(l.ca) && l.ca > 0) pts.push({ a, ebit: l.ebit, ca: l.ca });
    /* w324 — le taux se lit sur `tauxImpot`, calculé par `derives` : la ligne
       dérivée ne porte ni `tax` ni `pretax`, et l'ancienne lecture retombait
       donc TOUJOURS sur 25 %. */
    if (Number.isFinite(l.tauxImpot) && l.tauxImpot > 0.05 && l.tauxImpot < 0.50) taux.push({ a, t: l.tauxImpot });
  }
  if (pts.length < EPV_MIN_EXERCICES) return { ko: `chiffre d'affaires ou résultat opérationnel absent sur trop d'exercices (${pts.length}) — une marge normalisée n'a pas de sens sous ${EPV_MIN_EXERCICES}` };
  const fen = pts.slice(-EPV_FENETRE);
  const margeN = med(fen.map(p => p.ebit / p.ca));
  /* Un pouvoir bénéficiaire NÉGATIF n'est pas une valeur basse, c'est une
     absence de pouvoir bénéficiaire. La brique se tait plutôt que de publier
     un plancher négatif qui se lirait comme une valorisation. */
  if (!(margeN > 0)) return { ko: "marge d'exploitation médiane négative sur les cinq derniers exercices — aucun pouvoir bénéficiaire à capitaliser" };
  const dern = ans[ans.length - 1], l = der.lignes[dern] || {};
  if (!(Number.isFinite(l.ca) && l.ca > 0)) return { ko: `chiffre d'affaires de l'exercice ${dern} indisponible — le pouvoir bénéficiaire ACTUEL ne se mesure pas sans lui` };
  const e10 = ans.filter(a => a >= dern - 9).map(a => (der.lignes[a] || {}).ebit).filter(Number.isFinite);
  let chutes = 0;
  for (let i = 1; i < e10.length; i++) if (e10[i - 1] > 0 && e10[i] < 0.75 * e10[i - 1]) chutes++;
  const cyclique = chutes >= 2;
  const caRef = cyclique ? med(fen.map(p => p.ca)) : l.ca;
  const ebitN = margeN * caRef;
  const t5 = taux.slice(-EPV_FENETRE).map(x => x.t);
  const tImp = t5.length >= 3 ? med(t5) : taux.length >= 3 ? med(taux.map(x => x.t)) : 0.25;
  /* w325-w326 — BILAN DU DERNIER EXERCICE QUI EN PORTE UN. Un exercice tout
     juste ingéré peut arriver avec son compte de résultat avant son bilan, et
     certains déposants ne servent pas le nombre d'actions (Visa : aucune
     valeur sur ses deux derniers exercices). La brique se refusait, ou aurait
     compté une dette nette nulle sans le dire. Ordre : actions servies du
     dernier exercice, à défaut résultat net ÷ BPA du même exercice (identité
     comptable, pas une estimation), puis l'exercice précédent. La dette nette
     se lit sur l'exercice des actions, à défaut sur l'autre ; chaque repli est
     publié, une dette nette introuvable aussi. */
  const parBPA = x => Number.isFinite(x.rn) && Number.isFinite(x.eps) && x.eps > 0 && x.rn > 0 ? x.rn / x.eps : null;
  const deux = [dern, ans[ans.length - 2]].filter(a => a !== undefined);
  let lb = null;
  for (const a of deux) { const x = der.lignes[a] || {}, act = Number.isFinite(x.actions) && x.actions > 0 ? x.actions : parBPA(x); if (act) { lb = { a, x, actions: act, viaBPA: !(Number.isFinite(x.actions) && x.actions > 0) }; break; } }
  if (!lb) return { ko: "nombre d'actions indisponible sur les deux derniers exercices, ni servi ni reconstituable par le BPA" };
  const actions = lb.actions, lD = deux.map(a => ({ a, x: der.lignes[a] || {} })).sort((p1, p2) => (p1.a === lb.a ? -1 : 0) - (p2.a === lb.a ? -1 : 0)).find(o2 => Number.isFinite(o2.x.dn));
  const lB = lD ? lD.x : lb.x;
  let dn = Number.isFinite(lB.dn) ? lB.dn : 0, flottant = null;
  if (lB.flottantSource === "saisi" && Number.isFinite(lB.flottant) && lB.flottant > 0 && Number.isFinite(lB.dette) && Number.isFinite(lB.dn)) {
    const tresor = lB.dette - lB.dn;
    if (tresor > 0) { dn = lB.dette - Math.max(0, tresor - lB.flottant); flottant = lB.flottant; }
  }
  o.exerciceBilan = lb.a; o.actionsViaBPA = lb.viaBPA; o.exerciceDette = lD ? lD.a : null; o.detteNetteLue = !!lD;
  const vEnt = (ebitN * (1 - tImp)) / EPV_TAUX_OBSTACLE;
  const vAct = (vEnt - dn) / actions;
  if (!Number.isFinite(vAct) || vAct <= 0) return { ko: "dette nette supérieure au pouvoir bénéficiaire capitalisé — aucune valeur revenant aux actionnaires à croissance nulle" };
  o.valeur = vAct; o.ebitNormalise = ebitN; o.tauxImpot = tImp; o.detteNette = dn;
  o.tauxObstacle = EPV_TAUX_OBSTACLE; o.exercices = fen.length; o.methode = EPV_METHODE;
  o.margeNormalisee = margeN; o.caRetenu = caRef; o.cyclique = cyclique; o.chutesEbit = chutes; o.exerciceCA = dern;
  o.flottantDeduit = flottant;
  const cours = px && Number.isFinite(px.cours) ? px.cours : null;
  if (cours && cours > 0) {
    o.partCroissance = 1 - vAct / cours;
    o.lecture = o.partCroissance <= 0
      ? `Le cours est SOUS le pouvoir bénéficiaire à croissance nulle : le marché ne paie aucune croissance, et escompte même une érosion.`
      : `${(o.partCroissance * 100).toFixed(0)} % du cours repose sur une croissance NON ENCORE RÉALISÉE — le pouvoir bénéficiaire actuel, capitalisé à ${(EPV_TAUX_OBSTACLE * 100).toFixed(0)} %, en justifie ${(100 - o.partCroissance * 100).toFixed(0)} %.`;
  }
  return o;
}

const FV_FONDU = 5;

function cheminCroissance(g, gt, annees) {
  const a = []; for (let t = 1; t <= annees; t++) a.push(g);
  for (let j = 1; j <= FV_FONDU; j++) a.push(g + (gt - g) * j / FV_FONDU);
  return a;
}

function valeurBPA(eps0, g, ke, multiple, annees, gt) {
  // Les flux BPA sont des flux ACTIONNAIRES : ils s'actualisent au coût des
  // fonds propres, pas au WACC (les intérêts sont déjà déduits), et aucune
  // dette nette ne se soustrait ensuite. Le terminal se pose par le MULTIPLE
  // MÉDIAN DU TITRE, jamais par une croissance perpétuelle de Gordon.
  if (!(ke > 0) || !(multiple > 0)) return null;
  const ch = cheminCroissance(g, Number.isFinite(gt) ? gt : 0.025, annees);
  let vp = 0, e = eps0;
  for (let t = 1; t <= ch.length; t++) { e = e * (1 + ch[t - 1]); vp += e / Math.pow(1 + ke, t); }
  return vp + (e * multiple) / Math.pow(1 + ke, ch.length);
}

function croissanceImpliciteBPA(cible, eps0, ke, multiple, annees, gt) {
  if (!(eps0 > 0) || !(cible > 0)) return null;
  let bas = -0.30, haut = 0.60;
  const vBas = valeurBPA(eps0, bas, ke, multiple, annees, gt);
  const vHaut = valeurBPA(eps0, haut, ke, multiple, annees, gt);
  if (vBas === null || vHaut === null) return null;
  if (cible < vBas) return { g: bas, horsBornes: "sous -30%" };
  if (cible > vHaut) return { g: haut, horsBornes: "au-dessus de +60%" };
  for (let i = 0; i < 200; i++) {
    const m = (bas + haut) / 2;
    const v = valeurBPA(eps0, m, ke, multiple, annees, gt);
    if (v === null) return null;
    if (v < cible) bas = m; else haut = m;
  }
  return { g: (bas + haut) / 2, horsBornes: null };
}

function valeurDCF(fcf0, g, wacc, gt, annees, nopat0, prol) {
  // w307 — trois étages : `annees` à g, fondu de FV_FONDU ans vers gt, puis
  // valeur terminale à RONIC = WACC (la croissance ne crée plus de valeur).
  /* w308 — À RONIC = WACC, la valeur terminale est NOPAT(T+1) ÷ WACC, quel
     que soit le réinvestissement : il ne crée plus rien. w307 y mettait le
     FCF, inférieur au NOPAT chez qui investit encore — le terminal comptait
     alors le réinvestissement deux fois. Le NOPAT de départ suit le même
     chemin de croissance que le flux ; à défaut, le flux lui-même. */
  if (!(wacc > gt) || !(wacc > 0)) return null;
  const ch = cheminCroissance(g, gt, annees);
  let vp = 0, f = fcf0, n = (Number.isFinite(nopat0) && nopat0 > 0) ? nopat0 : null;
  for (let t = 1; t <= ch.length; t++) { f = f * (1 + ch[t - 1]); if (n !== null) n = n * (1 + ch[t - 1]); vp += f / Math.pow(1 + wacc, t); }
  /* w318 — jamais sous le flux lui-même : un NOPAT comptable inférieur au FCF
     (amortissement d'incorporels acquis, Broadcom ; base annuelle contre FCF
     glissant) abaissait le terminal sous celui de w307. Le flux reste le
     plancher, le NOPAT ne fait que le relever. */
  let N = n !== null ? Math.max(n, f) : f, T = ch.length;
  /* w358 — 4e étage du moat Wide (voir prolongementMoat). RONIC de l'année k :
     WACC + (ROIC − WACC) × (1 − (k − 1) ÷ n), jamais sous le WACC. */
  if (prol && prol.annees > 0 && Number.isFinite(prol.roic) && prol.roic > wacc) {
    for (let k = 1; k <= prol.annees; k++) {
      N = N * (1 + gt);
      const ronic = Math.max(wacc, wacc + (prol.roic - wacc) * (1 - (k - 1) / prol.annees));
      vp += N * (1 - gt / ronic) / Math.pow(1 + wacc, T + k);
    }
    T += prol.annees;
  }
  const vt = N * (1 + gt) / wacc;
  return vp + vt / Math.pow(1 + wacc, T);
}

function croissanceImplicite(cible, fcf0, wacc, gt, annees, nopat0, prol) {
  // Bissection : on cherche g tel que la valeur actualisée égale la cible.
  if (!(fcf0 > 0) || !(cible > 0)) return null;
  let bas = -0.30, haut = 0.60;
  const vBas = valeurDCF(fcf0, bas, wacc, gt, annees, nopat0, prol);
  const vHaut = valeurDCF(fcf0, haut, wacc, gt, annees, nopat0, prol);
  if (vBas === null || vHaut === null) return null;
  if (cible < vBas) return { g: bas, horsBornes: "sous -30%" };
  if (cible > vHaut) return { g: haut, horsBornes: "au-dessus de +60%" };
  for (let i = 0; i < 200; i++) {
    const m = (bas + haut) / 2;
    const v = valeurDCF(fcf0, m, wacc, gt, annees, nopat0, prol);
    if (v === null) return null;
    if (v < cible) bas = m; else haut = m;
  }
  return { g: (bas + haut) / 2, horsBornes: null };
}

function preuvesMoat(der) {
  const L = [];
  const n = der.annees.length;
  if (!n) return L;
  /* P10 — LE ROIC AFFICHÉ EST CELUI QUI CALCULE.
     Ce panneau publiait le ROIC côté ACTIF pendant que le score de moat et la
     brique EVA travaillaient sur le ROIC côté FINANCEMENT. Sur Siemens
     Healthineers, 6,0 % affiché contre 12,0 % utilisé — un facteur deux, et
     un spread publié que le chiffre juste au-dessus ne permettait pas de
     reconstituer. Les deux séries restent publiées, mais la RETENUE est
     nommée et vient en premier. */
  const R = roicRetenu(der);
  const roics = R.serie.length ? R.serie : der.annees.map(a => der.lignes[a].roic).filter(Number.isFinite);
  const mb = der.annees.map(a => der.lignes[a].margeBrute).filter(Number.isFinite);
  L.push(`ROIC médian retenu sur ${Number.isFinite(R.couverture) ? R.couverture : n} exercice(s)${Number.isFinite(R.couverture) && R.couverture < n ? ` (série de ${n})` : ""} : ${pct(R.mediane)} — base ${R.base}`);
  /* CONTRE-PREUVE PUBLIÉE — un dénominateur qui ne décide pas mais qui
     contredit doit être lu, sinon la contradiction est tranchée en silence. */
  if (R.contreExp && R.contreExp.materiel) {
    L.push(`🔴 CONTRE-PREUVE — le capital d'exploitation donne ${pct(R.contreExp.mediane)} sur ${R.contreExp.couverture} exercice(s), soit ${pct(R.contreExp.ecart)} d'écart avec la base retenue. Il est plus juste mais trop court pour décider. Écart matériel : un \`seed\` des postes de bilan (ppe, intangTot, receivables, inventory, payables) est nécessaire avant de fonder une décision sur ce ROIC.${R.contreExp.sansStocks ? " Stocks non servis dans ce calcul." : ""}`);
  } else if (R.contreExp) {
    L.push(`✅ Contre-preuve — le capital d'exploitation donne ${pct(R.contreExp.mediane)} sur ${R.contreExp.couverture} exercice(s), ${pct(R.contreExp.ecart)} d'écart : les deux bases se corroborent.`);
  }
  if (R.contreAutre) L.push(`Contre-preuve — ${R.contreAutre.nom} : ${pct(R.contreAutre.mediane)} sur ${R.contreAutre.couverture} exercice(s), ${pct(R.contreAutre.ecart)} d'écart.`);
  const autre = R.brut ? null : (CLE_BASE(R.cle) === "roicFin" ? der.roicMedian : der.roicFinMedian);
  const autreNom = CLE_BASE(R.cle) === "roicFin" ? "côté actif (actif − passif courant − trésorerie)" : "côté financement (dette + capitaux propres − trésorerie)";
  if (der.choc) L.push(`🟠 ${der.choc}`);
  if (R.exploitation) L.push(`🟢 Dénominateur d'exploitation retenu — il n'est pas obtenu en retranchant depuis le total du bilan, donc le flottant client ne l'atteint pas. C'est la base qui rend le filtre dur « ROIC > WACC sans décrochage » testable sur cette société.${R.sansStocks ? " ⚠️ Stocks non servis et traités comme nuls : le ROIC obtenu est majoré, à confirmer par un `seed`." : ""}`);
  if (R.brut) L.push("🟠 Les deux dénominateurs usuels sont inexploitables sur cette société — capital investi négatif ou écrasé par la trésorerie client. Le capital employé BRUT prend le relais : il ne déduit pas la trésorerie, donc il minore le ROIC plutôt que de le faire exploser. Score de moat et brique EVA travaillent sur ce même chiffre.");
  if (Number.isFinite(autre) && Number.isFinite(R.mediane)) {
    const rap = R.mediane !== 0 ? autre / R.mediane : null;
    L.push(`Autre dénominateur, ${autreNom} : ${pct(autre)}${Number.isFinite(rap) && (rap > 3 || rap < 0.33) ? " 🔴 écart supérieur à 3× — société financée par son cycle d'exploitation, voir le profil de bilan" : ""}`);
  }
  if (roics.length) {
    const mn = Math.min(...roics), mx = Math.max(...roics);
    L.push(`Fourchette ROIC (base retenue) : ${pct(mn)} — ${pct(mx)}`);
  }
  if (mb.length >= 2) {
    const mn = Math.min(...mb), mx = Math.max(...mb);
    L.push(`Marge brute : ${pct(mn)} — ${pct(mx)} (amplitude ${pct(mx - mn)}) — stabilité à travers le cycle`);
  }
  L.push(`Régularité : CA en hausse ${ratioReg(der.regularite.caH, der.regularite.caN)} · FCF positif ${ratioReg(der.regularite.fcfP, der.regularite.fcfN)}`);
  if (Number.isFinite(der.cagr.ca.retenu)) L.push(`CAGR CA retenu : ${pct(der.cagr.ca.retenu)}`);
  else if (der.rupture) L.push(`🔴 CAGR CA non publiable — ${der.rupture}. Reprendre la série par \`seed\` depuis le rapport annuel.`);
  if (der.cagr.ca.noteRegression) L.push(`⚠️ ${der.cagr.ca.noteRegression}`);
  if (der.cagr.ca.baseCreux) L.push(`⚠️ ${der.cagr.ca.baseCreux}`);
  return L;
}

function ratioReg(n, d) {
  if (!Number.isFinite(d) || d <= 0) return "non calculable (aucun exercice servi)";
  return `${n}/${d}`;
}

function derives(series, devise, src) {
  const S = c => series[c] || {};
  const ans = [...new Set(
    Object.keys(S("revenue")).concat(Object.keys(S("netIncome"))).concat(Object.keys(S("ebit")))
  )].map(Number).filter(Number.isFinite).sort();

  /* `src` (w185) : provenance par case « poste:exercice », reprise de
     `fusionner`. Elle ne sert qu'à vérifier qu'un BPA reconstitué divise un
     résultat net de la MÊME source que celui de sa base de référence. */
  const d = { annees: ans, lignes: {}, devise, src: src || null };
  if (!ans.length) return d;
  const v = (c, a) => { const x = S(c)[a]; return Number.isFinite(x) ? x : null; };

  for (const a of ans) {
    const ca = v("revenue", a), ebit = v("ebit", a), rn = v("netIncome", a), gp = v("grossProfit", a);
    const cfo = v("cfo", a), capex = v("capex", a), da = v("da", a), ebitdaY = v("ebitda", a);
    const tax = v("tax", a), pretaxSrv = v("pretax", a);
    /* SUBSTITUT PAR IDENTITÉ COMPTABLE — résultat avant impôt = résultat net
       + impôt. Exact hors intérêts minoritaires et activités abandonnées,
       tous deux négligeables ici. Ce repli est ce qui rend le taux d'impôt
       INDÉPENDANT du nom du tag : deviner des noms de tags est un jeu sans
       fin, une identité comptable ne se périme pas. Il est signalé, jamais
       silencieux, parce qu'il vaut approximation et non relevé. */
    let pretax = pretaxSrv, pretaxDerive = false;
    if ((pretax === null || pretax === 0) && rn !== null && tax !== null) {
      const x = rn + Math.abs(tax);
      if (x > 0) { pretax = x; pretaxDerive = true; }
    }
    const act = v("assets", a), pc = v("currentLiab", a), cash = v("cash", a), dette = v("debt", a);

    const fcf = (cfo !== null && capex !== null) ? cfo - Math.abs(capex) : null;
    const sbc = v("sbc", a);
    // SBC déjà additionné dans le CFO (poste non-cash) : le retirer du FCF
    // donne le "FCF réel" hors effet de la rémunération en actions — utile
    // car le SBC masque une dilution qui ne coûte rien en cash aujourd'hui
    // mais en coûtera aux actionnaires existants demain.
    const fcfAjSBC = (fcf !== null && Number.isFinite(sbc)) ? fcf - sbc : null;
    const ti = (tax !== null && pretax && pretax !== 0) ? Math.abs(tax / pretax) : null;
    const nopat = (ebit !== null && ti !== null) ? ebit * (1 - ti) : null;
    /* ══ NOPAT RETRAITÉ — LE NUMÉRATEUR REMIS EN FACE DE SON DÉNOMINATEUR ══
       Calculé pour TOUS les exercices, ACTIVÉ pour peu de sociétés : la
       décision d'usage se prend plus bas, une fois la couverture et le poids
       du goodwill mesurés sur la série entière (`d.retraitement`). Ici on ne
       fait que produire la grandeur, jamais l'imposer.
       BORNES DE SÉCURITÉ — TROIS INVARIANTS, ET SURTOUT PAS UN RAPPORT À
       L'EBIT. La première version bornait le poste à 60 % de l'EBIT publié.
       Elle était fausse, et fausse exactement là où le retraitement sert :
       l'année qui suit une acquisition majeure, l'amortissement des
       incorporels acquis DÉPASSE couramment l'EBIT qu'il vient d'écraser —
       c'est le fait à corriger, pas une anomalie de tag. Testé sur une série
       de type Broadcom, cette borne écartait 5 exercices sur 9 et le
       retraitement ne s'activait jamais : un correctif désarmé par son propre
       garde-fou.
       Les trois invariants retenus ne regardent donc pas le résultat, ils
       regardent la COHÉRENCE COMPTABLE du poste lui-même :
       (i) l'amortissement annuel des incorporels ne peut pas dépasser la
           moitié du stock d'incorporels au bilan — au-delà, la durée de vie
           implicite tomberait sous deux ans, ce qu'aucun actif d'acquisition
           ne connaît ;
       (ii) il est une COMPOSANTE des amortissements totaux : il ne peut pas
            leur être supérieur (tolérance 2 % pour les arrondis et les
            périmètres de dépôt légèrement différents) ;
       (iii) il ne peut pas dépasser la moitié du chiffre d'affaires.
       Un tag mal scopé — amortissement total, cumul depuis l'origine,
       dotations d'un segment — échoue à (i) ou à (ii). Un amortissement
       d'acquisition authentique les passe tous les trois, même quand il
       dépasse l'EBIT. */
    const amortAcq = v("amortAcq", a);
    const intangRef = (v("intangTot", a) !== null) ? v("intangTot", a)
                    : ((v("intangExGW", a) !== null && v("goodwill", a) !== null) ? v("intangExGW", a) + v("goodwill", a) : null);
    const amortOK = Number.isFinite(amortAcq) && amortAcq > 0
      && (intangRef === null || amortAcq <= 0.50 * intangRef)
      && (da === null || amortAcq <= 1.02 * Math.abs(da))
      && (ca === null || amortAcq <= 0.50 * ca);
    const amortAcqRetenu = amortOK ? amortAcq : null;
    /* NOPAT retraité publié même si l'EBIT publié est négatif : c'est
       précisément l'exercice post-acquisition, celui que le retraitement
       existe pour rendre lisible. Le résultat retraité doit en revanche être
       positif, faute de quoi on ne retraite rien — un ROIC négatif corrigé en
       ROIC négatif n'apprend rien et brouille la série. */
    const ebitRet = (ebit !== null && amortAcqRetenu !== null) ? ebit + amortAcqRetenu : null;
    const nopatRet = (ebitRet !== null && ebitRet > 0 && ti !== null) ? ebitRet * (1 - ti) : null;
    /* DEUX DÉNOMINATEURS, jamais un seul.
       A) CÔTÉ ACTIF — actif − passif courant − trésorerie. Défaut historique,
          mais il soustrait TOUT le passif courant : chez une société financée
          par son cycle d'exploitation (billetterie encaissée d'avance,
          abonnements payés d'avance), ce float écrase le dénominateur et
          produit un ROIC aberrant. CTS Eventim et Verisk l'ont révélé.
       B) CÔTÉ FINANCEMENT — dette + capitaux propres − trésorerie. Mesure
          l'argent réellement immobilisé par les apporteurs de fonds, donc
          INSENSIBLE au float, qui est un financement gratuit fourni par les
          clients et non par un investisseur.
       Un écart large entre A et B n'est pas un bug : c'est le signal que la
       société se finance sur son exploitation. Les deux sont publiés, l'écart
       est signalé, et aucun des deux n'est retenu en silence à la place de
       l'autre — la divergence est une information, pas une nuisance. */
    const equity = v("equity", a);
    const ci = (act !== null && pc !== null && cash !== null) ? act - pc - cash : null;
    const ciFin = (dette !== null && equity !== null && cash !== null) ? dette + equity - cash : null;

    /* C) CAPITAL D'EXPLOITATION — construit par le HAUT du bilan.
       immobilisations nettes + incorporels (goodwill inclus) + besoin en fonds
       de roulement d'exploitation (créances + stocks − fournisseurs).
       NI la trésorerie NI le flottant client n'y entrent : ils ne sont pas
       soustraits, ils sont ABSENTS du périmètre. C'est la différence de fond
       avec A et B, qui partent du total du bilan et retranchent — donc qui
       comptent le flottant deux fois chez une société qui encaisse d'avance
       (une fois en trésorerie à l'actif, une fois en produits constatés
       d'avance au passif courant).
       CE QUE CE DÉNOMINATEUR NE FAIT PAS : il n'ajoute aucun jugement. Chaque
       poste est un poste publié. Il ne s'applique donc qu'aux exercices où
       ces postes existent, et se tait ailleurs — jamais de reconstitution.
       STOCKS ABSENTS : traités comme nuls, ce qui MINORE le capital et donc
       MAJORE le ROIC. Le sens de l'erreur est le mauvais : le drapeau
       `ciExpSansStocks` est levé et publié partout où le dénominateur sert. */
    const ppe = v("ppe", a);
    const intangY = v("intangTot", a), intangEx = v("intangExGW", a), gw = v("goodwill", a);
    /* ---- INVARIANT : INCORPORELS Y COMPRIS GOODWILL ≥ GOODWILL --------------
       Le goodwill EST une composante des incorporels consolidés : le poste ne
       peut pas lui être inférieur. Quand il l'est, c'est que le déposant a
       utilisé le tag « including goodwill » pour une valeur qui l'exclut —
       cas constaté sur Amazon le 30/08/2026 : 4,95 Md déposés sous ce tag
       pour 23,27 Md de goodwill.
       Faire confiance au NOM du tag revenait à publier un dénominateur amputé
       du goodwill, donc un ROIC surestimé, avec l'étiquette rassurante
       « consolidé ». L'invariant tranche sur les CHIFFRES et non sur le nom :
       une contradiction arithmétique ne se discute pas.
       PENSÉE INVERSE — risque de recomposer à tort ? Il faudrait qu'une
       société publie des incorporels consolidés inférieurs à son propre
       goodwill, ce qui est comptablement impossible. Le seul cas limite, un
       goodwill mal daté d'un exercice, est couvert par la publication du mode
       retenu année par année. */
    let intang = null, intangMode = null;
    if (intangY !== null && gw !== null && intangY < gw) {
      intang = intangY + gw;
      intangMode = "étiquette démentie (poste < goodwill) — recomposé";
    } else if (intangY !== null) { intang = intangY; intangMode = "consolidé"; }
    else if (intangEx !== null && gw !== null) { intang = intangEx + gw; intangMode = "recomposé (hors goodwill + goodwill)"; }
    else if (intangEx !== null) { intang = intangEx; intangMode = "hors goodwill — MINORÉ"; }
    else if (gw !== null) { intang = gw; intangMode = "goodwill seul — MINORÉ"; }
    const rec = v("receivables", a), inv = v("inventory", a), pay = v("payables", a);
    let ciExp = null, ciExpSansStocks = false;
    if (ppe !== null && intang !== null && rec !== null && pay !== null) {
      if (inv === null) ciExpSansStocks = true;
      const bfr = rec + (inv === null ? 0 : inv) - pay;
      const x = ppe + intang + bfr;
      if (x > 0) ciExp = x;
    }
    /* FLOTTANT CLIENT — mesuré, jamais supposé. Produits constatés d'avance
       courants et non courants. Sert à NOMMER le poste dont le cadre exige
       qu'il soit nommé, et à mesurer sa taille face au capital d'exploitation.
       Il n'entre dans aucun calcul : un financement gratuit fourni par les
       clients n'est ni du capital investi, ni de la dette. */
    /* FLOTTANT CLIENT — SAISI EN PRIORITÉ, DÉDUIT À DÉFAUT.
       `flottant` est un champ de `seed` à part entière : sur une billetterie,
       l'argent des clients et des organisateurs ne se range PAS en produits
       constatés d'avance. Chez CTS Eventim, les acomptes reçus ne sont que la
       partie visible — l'essentiel figure en autres passifs financiers
       courants, poste qu'aucune taxonomie ne rattache au flottant. Un montant
       automatique faible ne prouve donc rien, et c'est pourquoi la saisie
       manuelle prime sans discussion.
       À défaut de saisie, on retombe sur les produits constatés d'avance
       servis par la source, en sachant qu'ils MINORENT le flottant réel. */
    const flottantSaisi = v("flottant", a);
    const dr = v("deferredRev", a), drNC = v("deferredRevNC", a);
    const flottantAuto = (dr === null && drNC === null) ? null : (dr || 0) + (drNC || 0);
    const flottant = flottantSaisi !== null ? flottantSaisi : flottantAuto;
    const flottantSource = flottantSaisi !== null ? "saisi" : (flottantAuto !== null ? "produits constatés d'avance servis" : null);
    const ebitda = Number.isFinite(ebitdaY) ? ebitdaY : ((ebit !== null && da !== null) ? ebit + da : null);
    const dn = (dette !== null && cash !== null) ? dette - cash : null;

    d.lignes[a] = {
      ca, ebit, rn, fcf, ebitda,
      roic: (nopat !== null && ci && ci > 0) ? nopat / ci : null,
      roicFin: (nopat !== null && ciFin && ciFin > 0) ? nopat / ciFin : null,
      roicExp: (nopat !== null && ciExp && ciExp > 0) ? nopat / ciExp : null,
      /* Trois ROIC retraités, un par dénominateur, strictement parallèles aux
         trois précédents. Ils ne remplacent rien tant que `d.retraitement`
         n'est pas actif — et quand il l'est, les DEUX séries restent publiées. */
      amortAcq: amortAcqRetenu, nopatRet,
      roicRet: (nopatRet !== null && ci && ci > 0) ? nopatRet / ci : null,
      roicFinRet: (nopatRet !== null && ciFin && ciFin > 0) ? nopatRet / ciFin : null,
      roicExpRet: (nopatRet !== null && ciExp && ciExp > 0) ? nopatRet / ciExp : null,
      /* ROIC ORGANIQUE — capital investi MOINS le goodwill acquis.
         Sur un serial acquirer, le goodwill peut représenter la majorité du
         dénominateur : Broadcom porte 97,8 Md USD de goodwill après Brocade,
         CA, Symantec et VMware, ce qui écrase son ROIC médian à 6,0 % quand
         le dernier exercice ressort à 18,4 %. Toute une classe de compounders
         paraît alors médiocre alors qu'elle ne l'est pas.
         🔴 IL NE REMPLACE JAMAIS LE ROIC COMPTABLE, et la raison est
         économique, pas prudentielle : l'argent des acquisitions a bien été
         dépensé. Un acquéreur qui surpaye détruit de la valeur, et c'est
         précisément le ROIC comptable qui le capte. Retirer le goodwill
         reviendrait à effacer le prix payé.
         LES DEUX SE LISENT ENSEMBLE, ET C'EST L'ÉCART QUI INFORME :
         · comptable = rendement du capital TOTAL engagé, prix des
           acquisitions compris → juge l'ALLOCATION DU CAPITAL ;
         · organique = rendement des seuls actifs d'exploitation → juge la
           QUALITÉ OPÉRATIONNELLE ;
         · l'écart entre les deux MESURE ce que les acquisitions ont coûté en
           rendement. Écart faible = croissance interne ou acquisitions bien
           payées. Écart large = un opérateur solide qui achète cher.
         Un écart large n'est donc jamais un downgrade de moat : c'est un
         point d'allocation, au sens de l'étape 4b de la grille. */
      roicOrg: (nopat !== null && ci && gw !== null && (ci - gw) > 0) ? nopat / (ci - gw) : null,
      goodwillPartCI: (ci && ci > 0 && gw !== null) ? gw / ci : null,
      /* ROE — le seul rendement du capital qui ait un sens sur un bilan
         financier, où le passif EST la matière première et où le capital
         investi n'a pas de définition industrielle. Calculé pour toutes les
         sociétés, publié pour toutes, mais c'est sur le profil financier
         qu'il devient la métrique de tête, face au coût des capitaux propres
         et non face au WACC. */
      roe: (rn !== null && equity && equity > 0) ? rn / equity : null,
      margeEbit: (ca && ebit !== null) ? ebit / ca : null,
      margeBrute: (ca && gp !== null) ? gp / ca : null,
      convFCF: (fcf !== null && rn && rn !== 0) ? fcf / rn : null,
      detteEbitda: (dn !== null && ebitda && ebitda > 0) ? dn / ebitda : null,
      tauxImpot: ti, pretaxDerive, intangMode,
      eps: v("eps", a), actions: v("shares", a),
      goodwill: v("goodwill", a), goodwillImp: v("goodwillImp", a),
      buybacks: v("buybacks", a), sharesRach: v("sharesRach", a), dividendes: v("dividendes", a),
      sbc, fcfAjSBC, sbcPctFCF: (Number.isFinite(sbc) && fcf && fcf > 0) ? sbc / fcf : null,
      /* EXPOSÉS POUR L'ANCRAGE PROPRE — ces trois postes étaient calculés puis
         jetés. La brique EVA a besoin du capital investi en niveau (pas
         seulement du ROIC qui en dérive), et la brique multiples de la dette
         nette par exercice pour reconstituer une valeur d'entreprise. */
      ci, ciFin, ciExp, ciExpSansStocks, flottant, flottantSource, dn, nopat, dette, equity
    };
  }

  const dern = ans[ans.length - 1];

  /* P8 — RUPTURE DE DÉFINITION D'UNE SÉRIE.
     Le cas Adyen : marge brute de 14,9 % à 89,3 % sur quatre exercices, CAGR
     du CA à −33 %. Aucune société ne fait ça ; c'est le mélange de deux
     définitions du chiffre d'affaires (revenu brut incluant les frais de
     règlement une année, revenu net l'autre). Une série ainsi mélangée n'est
     pas « bruitée », elle est INCOMPARABLE d'un exercice à l'autre : tout
     taux de croissance qu'on en tire est un artefact de taxonomie.
     On ne répare pas — savoir quelle définition est la bonne suppose le
     rapport annuel, donc un `seed`. On MARQUE, et tout ce qui consomme un
     CAGR en aval le sait. */
  d.rupture = null;
  {
    /* UNE RUPTURE EST UN SAUT, PAS UNE DÉRIVE.
       Le test portait sur l'AMPLITUDE de la marge brute sur toute la fenêtre.
       Faux positif immédiat sur Amazon : 22,3 % en 2007, 50,3 % en 2025, soit
       28 points d'amplitude — et rien d'anormal, c'est la bascule du commerce
       de détail vers AWS et la publicité sur dix-huit ans. Le serveur bloquait
       entièrement une ligne détenue pour cause de transformation réussie.
       Le vrai signal d'un changement de définition est un SAUT entre deux
       exercices CONSÉCUTIFS — Adyen passe de 14,9 % à 85 % en un an, ce
       qu'aucune entreprise ne fait. On teste donc l'écart d'une année sur
       l'autre, et uniquement entre exercices réellement adjacents : un trou
       dans la série ne doit pas se lire comme une marche. */
    /* UN SAUT NE SUFFIT PAS : IL DOIT PERSISTER.
       Le test ne regardait que l'écart entre deux exercices consécutifs. Faux
       positif immédiat sur CTS Eventim : marge brute de 27,8 % en 2019 à
       3,8 % en 2020, parce que les salles étaient fermées et les concerts
       annulés. Le serveur y lisait un changement de définition du chiffre
       d'affaires, bloquait la série entière, et refusait ensuite TOUTE brique
       de valorisation — sur une société dont les comptes sont parfaitement
       homogènes et dont l'exercice 2020 est au contraire l'observation la
       plus informative de la fenêtre.
       CE QUI DISTINGUE LES DEUX, et c'est vérifiable sans rapport annuel :
       · un changement de DÉFINITION ne revient jamais en arrière — le nouveau
         niveau de marge est le nouveau régime, définitivement
       · un CHOC D'EXPLOITATION revient — la marge retrouve son niveau
         antérieur dès que la cause disparaît
       On teste donc la RÉVERSION sur les deux exercices suivants. Marge
       revenue à moins de 5 points du niveau d'avant ⇒ ce n'était pas une
       rupture, c'est un exercice de stress, et il est NOMMÉ comme tel au lieu
       de bloquer la série. Le cadre réclame précisément un exercice de stress
       identifié pour juger la durabilité d'un moat : le serveur le fournit au
       lieu de le jeter.
       PENSÉE INVERSE : une société dont la marge s'effondre puis remonte
       grâce à un changement de périmètre passerait pour un choc. C'est
       pourquoi la réversion doit être VERS LE NIVEAU D'AVANT, pas simplement
       une remontée — un retour à 5 points près sur une chute de plus de
       20 points ne s'obtient pas par accident. */
    d.choc = null;
    for (let i = 1; i < ans.length; i++) {
      if (ans[i] - ans[i - 1] !== 1) continue;
      const m0 = d.lignes[ans[i - 1]].margeBrute, m1 = d.lignes[ans[i]].margeBrute;
      if (!(Number.isFinite(m0) && Number.isFinite(m1))) continue;
      if (Math.abs(m1 - m0) <= 0.20) continue;

      let revenu = null;
      for (let j = i + 1; j <= i + 2 && j < ans.length; j++) {
        const mj = d.lignes[ans[j]].margeBrute;
        if (Number.isFinite(mj) && Math.abs(mj - m0) <= 0.05) { revenu = ans[j]; break; }
      }
      if (revenu !== null) {
        const ca0 = d.lignes[ans[i - 1]].ca, ca1 = d.lignes[ans[i]].ca;
        const chute = (Number.isFinite(ca0) && ca0 > 0 && Number.isFinite(ca1)) ? ca1 / ca0 - 1 : null;
        if (!d.choc) {
          d.choc = `exercice de stress ${ans[i]} — marge brute ${pct(m0)} → ${pct(m1)}`
            + (Number.isFinite(chute) ? `, chiffre d'affaires ${chute < 0 ? "en repli de " + pct(-chute) : "en hausse de " + pct(chute)}` : "")
            + `, retour à ${pct(d.lignes[revenu].margeBrute)} dès ${revenu}. La série n'est PAS hétérogène : le niveau d'avant est retrouvé, ce qu'un changement de définition ne fait jamais. Exercice utilisable comme test de résistance du moat, et à exclure explicitement de toute année de départ de CAGR.`;
        }
        continue;
      }
      d.rupture = `marge brute de ${pct(m0)} à ${pct(m1)} entre ${ans[i - 1]} et ${ans[i]} — un saut de ${pct(Math.abs(m1 - m0))} en un exercice, sans retour au niveau antérieur sur les deux exercices suivants, ne décrit pas une entreprise : il décrit un changement de définition du chiffre d'affaires`;
      break;
    }
    if (!d.rupture) {
      for (let i = 1; i < ans.length; i++) {
        const v0 = d.lignes[ans[i - 1]].ca, v1 = d.lignes[ans[i]].ca;
        const e0 = d.lignes[ans[i - 1]].ebit, e1 = d.lignes[ans[i]].ebit;
        if (!(Number.isFinite(v0) && Number.isFinite(v1) && v0 > 0 && v1 > 0)) continue;
        const chuteCA = v1 / v0 - 1;
        if (chuteCA < -0.30 && Number.isFinite(e0) && Number.isFinite(e1) && e0 > 0 && e1 > e0 * 0.85) {
          d.rupture = `chiffre d'affaires ${ans[i - 1]}→${ans[i]} en repli de ${pct(-chuteCA)} alors que l'EBIT tient — changement de périmètre ou de définition du CA, pas une contraction d'activité`;
          break;
        }
      }
    }
  }

  /* w186 — BPA ET ACTIONS AU NOMINAL D'AUJOURD'HUI. Une division du nominal
     coupait la série du BPA en deux millésimes : le CAGR comparait un BPA
     d'avant la division à un BPA d'après (Broadcom : −5,5 % sur 5 ans), et la
     variation nette des actions était rejetée. Les facteurs sont ceux de
     `facteursDivision` ; sans division détectée, rien ne change — les
     séries brutes sont lues telles quelles. Un saut non entier (fusion payée
     en actions) reste tel quel : c'est une dilution réelle, que la variation
     nette des actions doit montrer. */
  {
    const fdD = facteursDivision(d, null);
    d.divisions = fdD.splits.length ? fdD : null;
    if (d.divisions) {
      const derniereDivision = Math.max(...fdD.splits.map(x => x.annee));
      for (const a of ans) {
        const l = d.lignes[a];
        const k = fdD.facteur[a];
        const kk = Number.isFinite(k) ? k : (a >= derniereDivision ? 1 : null);
        l.epsAj = (kk !== null && Number.isFinite(l.eps)) ? l.eps / kk : null;
        l.actionsAj = (kk !== null && Number.isFinite(l.actions)) ? l.actions * kk : null;
      }
    }
  }
  const V = (a, k) => {
    const l = d.lignes[a];
    if (!l) return undefined;
    return (k === "eps" && d.divisions) ? l.epsAj : l[k];
  };
  d.cagr = {};
  for (const k of ["ca", "ebit", "fcf", "eps"]) {
    const o = {};
    for (const n of [5, 10]) {
      const a0 = dern - n;
      o[n] = (d.lignes[a0] && d.lignes[dern]) ? cagr(V(a0, k), V(dern, k), n) : null;
    }
    /* w194 — FENÊTRE LONGUE = la plus longue série DOCUMENTÉE (cadre §7,
       §7.2), pas seulement dix ans : de 6 à 9 exercices (cas typique d'une
       série ESEF) aucune fenêtre longue n'était calculée, et au-delà de dix
       la série complète n'entrait pas dans le minimum. Elle part du premier
       exercice à valeur positive ; l'année de départ est publiée. */
    {
      let a0 = null;
      for (const a of ans) { const v0 = V(a, k); if (Number.isFinite(v0) && v0 > 0) { a0 = a; break; } }
      const nl = a0 !== null ? dern - a0 : 0;
      if (nl > 5 && nl !== 10) { const cl = cagr(V(a0, k), V(dern, k), nl); if (cl !== null) o.long = { n: nl, debut: a0, valeur: cl }; }
    }
    const cands = [[5, o[5]], [10, o[10]], ["long", o.long ? o.long.valeur : null]].filter(x => x[1] !== null && Number.isFinite(x[1]));
    const bas = cands.reduce((m, x) => (!m || x[1] < m[1]) ? x : m, null);
    o.retenu = bas ? bas[1] : null;
    o.depuis = bas ? (bas[0] === "long" ? o.long.debut : dern - bas[0]) : null;
    // FENÊTRE COURTE : ni 5 ni 10 ans disponibles (société jeune, scission
    // récente, ou série serveur tronquée). Plutôt que de renvoyer n.c. et de
    // bloquer toute l'analyse en aval — DCF propre compris — on calcule sur la
    // plus longue fenêtre réellement disponible POUR CET AGRÉGAT et on la
    // NOMME. Une fenêtre courte se lit sur son barème, elle ne bloque pas.
    // Plancher à 2 intervalles (3 exercices) : en dessous, un CAGR n'est
    // qu'une variation déguisée en taux.
    if (o.retenu === null) {
      let a0 = null;
      for (const a of ans) { const v0 = V(a, k); if (Number.isFinite(v0) && v0 > 0) { a0 = a; break; } }
      const nf = (a0 !== null) ? dern - a0 : 0;
      if (a0 !== null && nf >= 2) {
        const c0 = cagr(V(a0, k), V(dern, k), nf);
        if (c0 !== null) { o.court = { n: nf, debut: a0, fin: dern, valeur: c0 }; o.retenu = c0; o.depuis = a0; }

        /* P5 — SUR FENÊTRE COURTE, DEUX POINTS NE FONT PAS UNE TENDANCE.
           Un CAGR de bout en bout sur trois intervalles ne mesure que le
           rapport entre l'année de départ et l'année d'arrivée. Si le départ
           est un creux — GTT 2022, creux de commandes GNL — le taux obtenu
           décrit la sortie du creux et non le rythme de la société : 37,7 %
           par an chez GTT, chiffre qui a ensuite plafonné la croissance du
           capital dans la brique EVA et fait exploser la valeur.
           CORRECTIF : régression log-linéaire, qui utilise TOUS les points au
           lieu des deux extrêmes, et on retient LE PLUS BAS des deux — même
           doctrine que le « plus bas entre 5 et 10 ans » appliquée ailleurs.
           Les deux valeurs sont publiées, aucune n'est effacée. */
        const pts = ans.map(a => ({ x: a, y: V(a, k) })).filter(p => Number.isFinite(p.y) && p.y > 0);
        if (pts.length >= 3) {
          const n = pts.length;
          const mx = pts.reduce((s, p) => s + p.x, 0) / n;
          const my = pts.reduce((s, p) => s + Math.log(p.y), 0) / n;
          let num2 = 0, den = 0;
          for (const p of pts) { num2 += (p.x - mx) * (Math.log(p.y) - my); den += (p.x - mx) * (p.x - mx); }
          if (den > 0) {
            const cr = Math.exp(num2 / den) - 1;
            if (Number.isFinite(cr)) {
              o.regression = { valeur: cr, n };
              if (o.retenu === null || cr < o.retenu) {
                o.retenuAvantRegression = o.retenu;
                o.retenu = cr;
                o.noteRegression = `CAGR de bout en bout ${pct(o.court ? o.court.valeur : NaN)} (${a0}→${dern}) contre ${pct(cr)} par régression log-linéaire sur ${n} points. Le plus bas est retenu : sur une fenêtre courte, deux extrémités ne font pas une tendance.`;
              }
            }
          }
          // Année de base non représentative : le départ est le minimum de la
          // série ET nettement sous sa médiane. Le signaler, jamais corriger.
          const ys = pts.map(p => p.y), med = mediane(ys);
          if (Number.isFinite(med) && med > 0 && pts[0].y === Math.min(...ys) && pts[0].y < med * 0.80) {
            o.baseCreux = `année de base ${a0} : point le plus bas de la série et ${pct(1 - pts[0].y / med)} sous sa médiane. Tout taux calculé depuis ce départ décrit une sortie de creux.`;
          }
        }
      }
    }
    if (d.rupture) {
      o.nonFiable = d.rupture;
      o.retenuBrut = o.retenu;
      o.retenu = null;   // ne peut plafonner ni alimenter aucun modèle
    }
    d.cagr[k] = o;
  }

  /* 🔴 LA FENÊTRE NE DOIT PLUS TRONQUER CE QUE LA SOURCE SERT MAINTENANT.
     `slice(-10)` a été calibré à une époque où dix exercices étaient un
     plafond rarement atteint. La bascule `companyfacts` en sert dix-sept : le
     compteur en ignorait sept, et le dossier annonçait « 17 exercices
     exploitables » deux lignes au-dessus d'une régularité mesurée sur dix.
     Le biais grandit à mesure que la couverture s'améliore — c'est le pire
     genre de défaut, celui qui s'aggrave quand le système progresse. */
  const f = ans.slice();
  /* 🔴 DÉNOMINATEUR = CE QUI EST CALCULABLE, JAMAIS LA LARGEUR DE LA FENÊTRE.
     Les deux compteurs comptaient leur numérateur sur les exercices RENSEIGNÉS
     et leur dénominateur sur la fenêtre ENTIÈRE. Un poste manquant se lisait
     donc comme un échec : « CA en hausse 8/9 » là où le réel était 14/16, et
     « FCF positif 4/10 » sur quatre exercices servis, tous positifs.
     Le défaut est UNIVERSEL, pas propre à un déposant : il frappe toute
     société à couverture partielle — non-déposants SEC, ESEF incomplet,
     jeunes cotations — et toujours dans le même sens, celui qui pénalise. Une
     donnée absente devient une régularité absente.
     RÈGLE : un ratio de régularité ne mesure que les exercices où la question
     se pose. Les autres sortent du dénominateur, comme un point QUALITÉ non
     évaluable sort du sien. */
  const paires = f.map((a, i) => (i > 0 ? [d.lignes[f[i - 1]].ca, d.lignes[a].ca] : null))
    .filter(p => p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const fcfs = f.filter(a => Number.isFinite(d.lignes[a].fcf));
  d.regularite = {
    caH: paires.filter(p => p[1] > p[0]).length,
    caN: paires.length,
    fcfP: fcfs.filter(a => d.lignes[a].fcf > 0).length,
    fcfN: fcfs.length
  };
  d.roicMedian = mediane(ans.map(a => d.lignes[a].roic));
  d.roicFinMedian = mediane(ans.map(a => d.lignes[a].roicFin));
  d.roicExpMedian = mediane(ans.map(a => d.lignes[a].roicExp));
  d.roicOrgMedian = mediane(ans.map(a => d.lignes[a].roicOrg));
  d.goodwillPartMedian = mediane(ans.map(a => d.lignes[a].goodwillPartCI));
  d.roicRetMedian = mediane(ans.map(a => d.lignes[a].roicRet));
  d.roicFinRetMedian = mediane(ans.map(a => d.lignes[a].roicFinRet));
  d.roicExpRetMedian = mediane(ans.map(a => d.lignes[a].roicExpRet));

  /* ══ DÉCISION DE RETRAITEMENT — PRISE UNE FOIS, PUBLIÉE PARTOUT ══
     TROIS CONDITIONS CUMULATIVES, aucune n'est un réglage de confort.
     (1) POIDS. Goodwill ≥ 25 % du capital investi en médiane. En dessous, le
         double compte existe toujours mais ne déplace pas la lecture : on ne
         touche donc pas au ROIC de 90 % des sociétés suivies pour corriger
         un effet immatériel. C'est un choix de PÉRIMÈTRE, pas de principe —
         et il est écrit ici pour qu'il puisse être discuté.
     (2) COUVERTURE. Le poste doit être servi sur au moins 60 % des exercices
         de la série. Une correction intermittente fabriquerait exactement le
         défaut que le serveur combat ailleurs : une série qui change de
         définition en cours de route et ne se compare plus à elle-même.
     (3) SENS. Le retraitement doit RELEVER le ROIC. S'il l'abaisse, le tag
         capté n'est pas celui qu'on croit et on s'abstient.
     CE QUE LE RETRAITEMENT NE FAIT PAS : il n'efface pas le prix payé. Le
     goodwill et les incorporels acquis restent intégralement au dénominateur.
     Un acquéreur qui surpaye garde donc un ROIC bas, et le point ALLOCATION
     DU CAPITAL continue de le sanctionner. La seule chose retirée est la
     charge qui facturait une deuxième fois un actif déjà compté en entier. */
  const couvRet = ans.filter(a => Number.isFinite(d.lignes[a].amortAcq)).length;
  const couvRoic = ans.filter(a => Number.isFinite(d.lignes[a].roic) || Number.isFinite(d.lignes[a].roicExp)).length;
  const partGW = d.goodwillPartMedian;
  const rt = { actif: false, couverture: couvRet, couvertureRoic: couvRoic, partGW, motif: null };
  if (!Number.isFinite(partGW) || partGW < 0.25) {
    rt.motif = Number.isFinite(partGW)
      ? `goodwill à ${(partGW * 100).toFixed(1)} % du capital investi, sous le seuil de 25 % : le double compte existe mais ne déplace pas la lecture`
      : "part du goodwill dans le capital investi non mesurable";
  /* 🔴 SEUIL DE COUVERTURE RELATIF — DÉFAUT INDUIT, CORRIGÉ ICI (w155).
     La couverture d'`amortAcq` était rapportée à la LONGUEUR DE LA FENÊTRE
     ROIC. Ces deux grandeurs bougent indépendamment : la reconstitution des
     amortissements par les trimestres (§96) a allongé la fenêtre de 6 à 9
     exercices sans qu'`amortAcq` suive, le ratio est passé sous 60 %, le
     régime a basculé et le ROIC publié de Broadcom s'est effondré de 13,7 % à
     5,8 % alors que RIEN n'avait changé dans les comptes.

     C'est le motif du `slice(-10)` : un défaut qui s'aggrave à mesure que la
     COUVERTURE S'AMÉLIORE. Le pire profil, parce qu'il punit le progrès.

     🔴 ET LA CORRECTION NAÏVE EST PIRE. Restreindre la médiane aux seuls
     exercices retraitables produirait un BIAIS DE SÉLECTION : `amortAcq` est
     servi sur les exercices RÉCENTS, c'est-à-dire précisément après la
     digestion des acquisitions. On publierait 13,7 % en écartant les années de
     faible rendement — un faux positif fabriqué par la fenêtre, exactement ce
     que le principe 1 interdit.

     ARBITRAGE : on ne CHOISIT pas entre les deux séries, on publie LES DEUX
     avec leur fenêtre respective, et la divergence devient l'information.
     C'est le motif de la CONTRE-PREUVE déjà employé pour les dénominateurs de
     ROIC — une règle existante appliquée à un nouvel axe, jamais une règle
     nouvelle à défendre.

     Le seuil devient donc ABSOLU et non plus relatif : au moins 4 exercices
     retraitables, dont le PLUS RÉCENT — sans quoi le retraitement décrirait un
     passé révolu. Un seuil absolu ne peut pas être déplacé par un progrès de
     couverture ailleurs. */
  } else if (couvRet < 4) {
    rt.motif = `amortissement des incorporels d'acquisition servi sur ${couvRet} exercice(s) seulement, moins des 4 requis : trop peu pour une médiane retraitée. Remède : \`seed\` du poste depuis les comptes annuels`;
  } else if (ans.length && !Number.isFinite(d.lignes[ans[ans.length - 1]].amortAcq)) {
    rt.motif = `amortissement des incorporels d'acquisition absent du DERNIER exercice (${ans[ans.length - 1]}) : un retraitement qui s'arrête avant la fin décrirait un passé révolu, pas la rentabilité actuelle. Remède : \`seed\` du poste`;
  } else if (!Number.isFinite(d.roicExpRetMedian) && !Number.isFinite(d.roicRetMedian)) {
    rt.motif = "aucune médiane retraitée calculable";
  } else {
    const av = Number.isFinite(d.roicExpMedian) ? d.roicExpMedian : d.roicMedian;
    const ap = Number.isFinite(d.roicExpRetMedian) ? d.roicExpRetMedian : d.roicRetMedian;
    if (Number.isFinite(av) && Number.isFinite(ap) && ap <= av) {
      rt.motif = `le retraitement ABAISSE le ROIC médian (${(av * 100).toFixed(1)} % → ${(ap * 100).toFixed(1)} %) : le tag capté n'est pas l'amortissement d'acquisition, on s'abstient`;
    } else {
      rt.actif = true;
      rt.avant = av; rt.apres = ap;
      rt.motif = `goodwill à ${(partGW * 100).toFixed(1)} % du capital investi et amortissement d'acquisition servi sur ${couvRet}/${couvRoic} exercice(s)`;
    }
  }
  d.retraitement = rt;
  d.roeMedian = mediane(ans.map(a => d.lignes[a].roe));
  const a0 = f[0];
  const act = a => d.lignes[a] ? (d.divisions ? d.lignes[a].actionsAj : d.lignes[a].actions) : null;
  let va = (act(a0) && act(dern)) ? (act(dern) / act(a0) - 1) : null;
  // Garde-fou : un split d'actions non ajusté dans les faits XBRL produit un
  // écart de plusieurs centaines de % qui n'est PAS une dilution/rachat réel.
  // Au-delà de ±300%, c'est presque certainement un split, pas du capital
  // allocation — on le signale plutôt que d'afficher un chiffre faux.
  d.varActionsSuspecte = Number.isFinite(va) && Math.abs(va) > 3;
  d.varActions = d.varActionsSuspecte ? null : va;
  d.impairments = ans.filter(a => Number.isFinite(d.lignes[a].goodwillImp) && d.lignes[a].goodwillImp > 0);
  return d;
}

function facteursDivision(der, px) {
  const out = { facteur: {}, splits: [], coupe: null };
  const L = der && der.lignes ? der.lignes : {};
  const ans = (der && der.annees) || [];
  const base = {};
  for (const a of ans) {
    const l = L[a]; if (!l) continue;
    if (Number.isFinite(l.rn) && l.rn > 0 && Number.isFinite(l.eps) && l.eps > 0) base[a] = l.rn / l.eps;
    else if (Number.isFinite(l.actions) && l.actions > 0 && Number.isFinite(l.eps)) base[a] = l.actions;
  }
  const avecBase = ans.filter(a => Number.isFinite(base[a]));
  const evts = (px && Array.isArray(px.splits)) ? px.splits : [];
  let cumul = 1;
  for (let i = avecBase.length - 1; i >= 0; i--) {
    const a1 = avecBase[i];
    out.facteur[a1] = cumul;
    if (i === 0) break;
    const a0 = avecBase[i - 1];
    const r = base[a1] / base[a0];
    // Seuil 1,4 et non 1,5 : une division 3 pour 2 vaut exactement 1,5 et
    // l'arrondi flottant la ferait passer sous le seuil une fois sur deux.
    if (!(r >= 1.4 || r <= 0.714)) continue;
    const inv = r < 1;
    const k0 = Math.round(inv ? 1 / r : r);
    const k = inv ? 1 / k0 : k0;
    /* Confirmation par la source de cours : un événement daté dont le facteur
       vaut le saut observé — y compris une division 3 pour 2 (×1,5), qu'aucun
       arrondi à l'entier ne reconnaîtrait. */
    const ev = evts.find(e => e && e.date && e.date >= `${a0}-01-01` && e.date <= `${a1 + 1}-03-31` && Number.isFinite(e.facteur) && Math.abs(e.facteur / r - 1) <= 0.06);
    if (ev) { out.splits.push({ annee: a1, facteur: ev.facteur, confirme: true }); cumul *= ev.facteur; }
    else if (k0 >= 2 && Math.abs(r / k - 1) <= 0.06) { out.splits.push({ annee: a1, facteur: k, confirme: false }); cumul *= k; }
    else {
      /* Saut non entier sans événement de cours : opération sur titres
         (fusion payée en actions…) ou division non reconnue. Les exercices
         antérieurs gardent le facteur des divisions POSTÉRIEURES seulement,
         sans ajuster ce saut : c'est la série brute d'avant w186. Les
         médianes de PER, elles, coupent ici (`bpaEtendu`). */
      out.coupe = { annee: a1, facteur: r };
      for (let j = i - 1; j >= 0; j--) out.facteur[avecBase[j]] = cumul;
      break;
    }
  }
  return out;
}

export { derives, roicRetenu, profilSociete, moatPropre, preuvesMoat, ancrageEPV, ancrageEVA, trajectoireROIC, valeurDCF, croissanceImplicite, valeurBPA, croissanceImpliciteBPA, cheminCroissance, FV_FONDU, mediane, cagr, pct, num, millions, TERMINAL_G, EPV_TAUX_OBSTACLE };
