"""
Sceglie i brani per addestrare l'AI della voce: dall'archivio Free Music Archive (fma_small, clip da 30 s)
solo quelli con licenza che permette anche l'uso commerciale e le opere derivate (CC BY, CC BY-SA, CC0, pubblico
dominio), lo stesso numero per ogni genere.

Uso:  python scegli_brani.py <tracks.csv di fma_metadata> <per_genere> <lista.csv>
"""
import csv
import random
import sys

import pandas as pd


def licenza_ok(lic: str) -> bool:
    l = (lic or "").lower()
    if "noncommercial" in l or "non-commercial" in l or "noderiv" in l or "no deriv" in l:
        return False
    return "attribution" in l or "cc0" in l or "public domain" in l or "zero" in l


def main() -> None:
    tracks_csv, per_genere, uscita = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    t = pd.read_csv(tracks_csv, index_col=0, header=[0, 1])
    sub = t[t[("set", "subset")] == "small"]
    righe = []
    for tid, r in sub.iterrows():
        lic = str(r[("track", "license")])
        if not licenza_ok(lic):
            continue
        righe.append(
            {
                "id": int(tid),
                "genere": str(r[("track", "genre_top")]),
                "artista": str(r[("artist", "name")]),
                "titolo": str(r[("track", "title")]),
                "licenza": lic,
            }
        )
    random.seed(7)
    random.shuffle(righe)
    scelti, conta = [], {}
    for r in righe:
        if conta.get(r["genere"], 0) >= per_genere:
            continue
        conta[r["genere"]] = conta.get(r["genere"], 0) + 1
        scelti.append(r)
    scelti.sort(key=lambda r: r["id"])
    with open(uscita, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["id", "genere", "artista", "titolo", "licenza"])
        w.writeheader()
        w.writerows(scelti)
    print("brani con licenza adatta:", len(righe), "scelti:", len(scelti), conta)


if __name__ == "__main__":
    main()
