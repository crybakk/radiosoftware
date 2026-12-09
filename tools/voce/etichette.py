"""
Separa la voce con Demucs (htdemucs, licenza MIT) e scrive dove si canta, brano per brano.

Uso:  python etichette.py <lista.csv> <cartella fma_small> <parte> <parti> <uscita.npz>
"""
import csv
import sys
import time

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

from comune import etichette_da_voce, leggi, percorso_fma


def main() -> None:
    lista, radice, parte, parti, uscita = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
    torch.set_num_threads(4)
    righe = list(csv.DictReader(open(lista)))[parte::parti]
    model = get_model("htdemucs")
    model.eval()
    voci = model.sources.index("vocals")
    risultati = {}
    t0 = time.time()
    for k, r in enumerate(righe):
        tid = int(r["id"])
        try:
            x = leggi(percorso_fma(radice, tid))
        except Exception as e:  # file rovinati nell'archivio: si saltano
            print("salto", tid, e)
            continue
        if x.shape[1] < 44100 * 5:
            continue
        wav = torch.from_numpy(x)
        ref = wav.mean(0)
        wn = (wav - ref.mean()) / (ref.std() + 1e-8)
        with torch.no_grad():
            out = apply_model(model, wn[None], device="cpu", split=True, overlap=0.1, progress=False)[0]
        voce = (out[voci] * (ref.std() + 1e-8) + ref.mean()).mean(0).numpy()
        risultati[str(tid)] = etichette_da_voce(voce, x.mean(0))
        if k % 10 == 0:
            print(f"{k + 1}/{len(righe)} brano {tid}: voce nel {risultati[str(tid)].mean():.0%}, {time.time() - t0:.0f} s")
    np.savez_compressed(uscita, **risultati)
    print("fatti", len(risultati), "in", round(time.time() - t0), "s")


if __name__ == "__main__":
    main()
