#!/usr/bin/env python3
"""
INCREMENT 16 — PHOTO MENSUELLE DU SCREENER -> table `photo_mois`.

POURQUOI. Aucune source gratuite ne garde les societes DISPARUES ni ce qu'on
savait d'elles a une date donnee : le screener ecrase ses lignes chaque jour,
et une etude du passe ne voit alors que les survivantes, avec des comptes
retraites depuis. On ne peut pas racheter le passe ; on peut cesser de le
perdre. A partir de decembre 2026, une photo par mois fige pour chaque societe
le cours, la capitalisation, la qualite et la valorisation calcules CE JOUR.

Une societe radiee reste dans les photos ou elle figurait : son dernier mois
present est la date de sa disparition.

COUT. Une seule instruction SQL dans la base (aucun transfert), une fois par
mois, dans la chaine quotidienne apres la valorisation. Environ 8 000 lignes de
80 octets, soit moins de 1 Mo par mois sur les 500 Mo gratuits, et 8 000
ecritures sur 100 000 ce jour-la.

Donnees de cours et de comptes sous licence de leurs sources : la photo reste
dans la base privee, jamais dans ce depot public.
"""

import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from commun import d1, journal, sonde, budget  # noqa: E402

COLS = ["cours", "capi_eur", "roic_median", "score_moat", "n_ex_total", "ca_cagr",
        "croissance_demontree", "croissance_implicite", "n_ratio", "bande_n",
        "per_courant", "fcf_yield", "fv_sur_cours", "fv_fiabilite", "exclusion"]
TEXTE = {"bande_n", "fv_fiabilite", "exclusion"}


def photographier(mois, requete=d1):
    """Rend le nombre de lignes ecrites, 0 si le mois est deja photographie."""
    requete("CREATE TABLE IF NOT EXISTS photo_mois (mois TEXT, ticker TEXT, "
            + ", ".join(f"{c} {'TEXT' if c in TEXTE else 'REAL'}" for c in COLS)
            + ", PRIMARY KEY (mois, ticker)) WITHOUT ROWID")
    if requete("SELECT 1 AS x FROM photo_mois WHERE mois = ? LIMIT 1", [mois])[0]["results"]:
        return 0
    n = requete("SELECT COUNT(*) AS n FROM metriques WHERE cours IS NOT NULL "
                "AND maj_cours >= date('now', '-10 days')")[0]["results"][0]["n"]
    if n < 3000:      # base a moitie remplie : on attend un jour sain du meme mois
        print(f"  {n} cours recents seulement : photo remise au prochain passage")
        return 0
    if requete is d1:
        budget(n, "photo_mois")
    # Une seule instruction : elle passe entiere ou pas du tout.
    requete(f"INSERT INTO photo_mois (mois, ticker, {', '.join(COLS)}) "
            f"SELECT ?, ticker, {', '.join(COLS)} FROM metriques WHERE cours IS NOT NULL "
            "AND maj_cours >= date('now', '-10 days')", [mois])
    return n


def main():
    s = sonde("incr16_photo")
    s.phase("photo")
    mois = time.strftime("%Y-%m", time.gmtime())
    n = photographier(mois)
    if not n:
        print(f"photo {mois} : rien a faire")
        return
    s.ecrites = n
    s.compte("societes", n)
    print(f"photo {mois} : {n} societes")
    journal("OK", "incr16_photo", n, "VERT", f"photo {mois} : {n} societes", s.afficher())


if __name__ == "__main__":
    main()
