"""
Prova il modello ONNX con il codice originale di Beat This (pezzi da 30 s + post-elaborazione minima)
sul segnale di prova, controlla che trovi 120 BPM e gli "uno" giusti, e salva i risultati che
tests/beatThis.test.ts confronta con la versione TypeScript.

Uso:  python prova_modello.py <modello.onnx> <riferimento.json>
"""
import json
import sys

import numpy as np
import onnxruntime as ort
import torch

from beat_this.inference import split_predict_aggregate
from beat_this.model.postprocessor import Postprocessor
from beat_this.preprocessing import LogMelSpect
from segnale_prova import BPM, INIZIO, segnale


def main() -> None:
    modello, uscita = sys.argv[1], sys.argv[2]
    x = segnale()
    spect = LogMelSpect()(torch.from_numpy(x))
    s = ort.InferenceSession(modello, providers=["CPUExecutionProvider"])

    def rete(chunk):
        b, d = s.run(None, {"spect": chunk.numpy().astype(np.float32)})
        return {"beat": torch.from_numpy(b), "downbeat": torch.from_numpy(d)}

    p = split_predict_aggregate(spect, 1500, 6, "keep_first", rete)
    beats, downbeats = Postprocessor("minimal")(p["beat"], p["downbeat"])
    beats = [round(float(t), 3) for t in beats]
    downbeats = [round(float(t), 3) for t in downbeats]
    ibi = float(np.median(np.diff(beats)))
    print("battiti:", len(beats), "uno:", len(downbeats), "BPM:", round(60 / ibi, 2))
    print("primi battiti:", beats[:8])
    print("primi uno:", downbeats[:4])
    if abs(60 / ibi - BPM) > 1:
        raise SystemExit("il modello non trova i 120 BPM del segnale di prova")
    attesi = INIZIO + np.arange(0, 80) * (4 * 60 / BPM)
    giusti = sum(1 for d in downbeats if np.min(np.abs(attesi - d)) < 0.05)
    print("uno al posto giusto:", giusti, "su", len(downbeats))
    if giusti < 0.8 * len(downbeats):
        raise SystemExit("il modello non trova gli 'uno' del segnale di prova")
    with open(uscita, "w") as f:
        json.dump({"beats": beats, "downbeats": downbeats}, f)


if __name__ == "__main__":
    main()
