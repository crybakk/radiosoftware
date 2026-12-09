"""
Addestra l'AI della voce: un modellino che, dallo stesso spettrogramma usato per i battiti (Beat This),
dice 10 volte al secondo se in quel momento si canta. Le risposte giuste vengono da etichette.py (Demucs).

Uso:  python addestra.py <lista.csv> <cartella audio> <cartella etichette .npz> <cartella uscita>
Scrive: voce.onnx, voce-metriche.json, voce-crediti.csv
"""
import csv
import glob
import hashlib
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from comune import FINESTRA, PASSO_USCITA, leggi, percorso_fma

SEME = 7
EPOCHE = int(os.environ.get("VOCE_EPOCHE", "40"))


class Voce(nn.Module):
    """Ingresso: spettrogramma log-mel [lotto, fotogrammi, 128]. Uscita: [lotto, fotogrammi/5] (logit, >0 = voce)."""

    def __init__(self, c: int = 48):
        super().__init__()

        def blocco(i, o, pool):
            return nn.Sequential(nn.Conv2d(i, o, 3, padding=1), nn.BatchNorm2d(o), nn.ReLU(), nn.MaxPool2d((1, pool)))

        self.freq = nn.Sequential(blocco(1, 16, 4), blocco(16, 32, 4), blocco(32, c, 8))  # 128 -> 1
        self.tempo = nn.ModuleList(
            [nn.Sequential(nn.Conv1d(c, c, 5, padding=2 * d, dilation=d), nn.BatchNorm1d(c), nn.ReLU()) for d in (1, 2, 4, 8)]
        )
        self.fuori = nn.Conv1d(c, 1, 1)

    def forward(self, spect):
        x = self.freq(spect[:, None])  # [B, c, T, 1]
        x = x[..., 0]
        for t in self.tempo:
            x = x + t(x)
        x = F.avg_pool1d(x, PASSO_USCITA)
        return self.fuori(x)[:, 0]


def mel_lineare(mono44: np.ndarray) -> np.ndarray:
    """Spettrogramma mel PRIMA del logaritmo (per poter cambiare il volume durante l'addestramento)."""
    import torchaudio

    from comune import LogMel

    x22 = torchaudio.functional.resample(torch.from_numpy(mono44), 44100, 22050)
    return LogMel().m(x22).T.numpy().astype(np.float16)


def adatta(a: np.ndarray, n: int) -> np.ndarray:
    if len(a) >= n:
        return a[:n]
    pad = [(0, n - len(a))] + [(0, 0)] * (a.ndim - 1)
    return np.pad(a, pad)


def in_validazione(artista: str) -> bool:
    """Un artista sta tutto da una parte sola, così la prova è su voci mai sentite."""
    return int(hashlib.md5(artista.encode()).hexdigest(), 16) % 100 < 15


def carica(lista, radice, cartella_etichette):
    etichette = {}
    for f in sorted(glob.glob(os.path.join(cartella_etichette, "*.npz"))):
        with np.load(f) as z:
            for k in z.files:
                etichette[int(k)] = z[k]
    dati = []
    for r in csv.DictReader(open(lista)):
        tid = int(r["id"])
        if tid not in etichette:
            continue
        try:
            x = leggi(percorso_fma(radice, tid)).mean(0)
        except Exception as e:
            print("salto", tid, e)
            continue
        mel = adatta(mel_lineare(x), FINESTRA)
        lab = adatta(etichette[tid].astype(np.float32), FINESTRA)
        # una risposta ogni 5 fotogrammi: voce se c'è voce in almeno metà dei 5
        lab = (lab.reshape(-1, PASSO_USCITA).mean(1) >= 0.5).astype(np.float32)
        dati.append((r, mel, lab))
    return dati


def lotto(dati, idx, rng, aumenta: bool):
    mels, labs = [], []
    for i in idx:
        _, mel, lab = dati[i]
        mel = mel.astype(np.float32)
        if aumenta:
            mel = mel * (10 ** (rng.uniform(-12, 6) / 20))  # più piano o più forte
            if rng.random() < 0.3:  # due brani sovrapposti, come durante un mix
                _, mel2, lab2 = dati[rng.integers(len(dati))]
                g = 10 ** (rng.uniform(-12, 0) / 20)
                mel = mel + g * mel2.astype(np.float32)
                lab = np.maximum(lab, lab2 * (g > 0.5))
            if rng.random() < 0.5:  # una fascia di frequenze nascosta
                f0 = rng.integers(0, 112)
                mel[:, f0 : f0 + rng.integers(4, 16)] = 0
        mels.append(np.log1p(1000 * mel))
        labs.append(lab)
    return torch.from_numpy(np.stack(mels)), torch.from_numpy(np.stack(labs))


def misura(model, dati, idx):
    model.eval()
    tp = fp = fn = tn = 0
    per_genere = {}
    with torch.no_grad():
        for k in range(0, len(idx), 32):
            parte = idx[k : k + 32]
            x, y = lotto(dati, parte, None, False)
            p = (model(x) > 0).float()
            for j, i in enumerate(parte):
                g = dati[i][0]["genere"]
                ok = (p[j] == y[j]).float().mean().item()
                per_genere.setdefault(g, []).append(ok)
            tp += ((p == 1) & (y == 1)).sum().item()
            fp += ((p == 1) & (y == 0)).sum().item()
            fn += ((p == 0) & (y == 1)).sum().item()
            tn += ((p == 0) & (y == 0)).sum().item()
    tot = tp + fp + fn + tn
    prec = tp / max(1, tp + fp)
    rich = tp / max(1, tp + fn)
    return {
        "precisione_complessiva": round((tp + tn) / max(1, tot), 4),
        "voce_trovata": round(rich, 4),
        "voce_giusta": round(prec, 4),
        "f1": round(2 * prec * rich / max(1e-9, prec + rich), 4),
        "per_genere": {g: round(float(np.mean(v)), 4) for g, v in sorted(per_genere.items())},
    }


def esporta(model, percorso):
    model.eval()
    x = torch.randn(1, FINESTRA, 128).abs()
    torch.onnx.export(
        model, (x,), percorso, input_names=["spect"], output_names=["voice"], opset_version=17,
        dynamic_axes={"spect": {0: "lotto", 1: "fotogrammi"}, "voice": {0: "lotto", 1: "uscite"}}, dynamo=False,
    )
    import onnxruntime as ort

    from aggiungi_caratteristiche import aggiungi

    aggiungi(percorso)  # seconda uscita per l'affinamento in regia
    s = ort.InferenceSession(percorso, providers=["CPUExecutionProvider"])
    for n in (FINESTRA, 500):
        x = torch.rand(1, n, 128) * 5
        with torch.no_grad():
            atteso = model(x).numpy()
        avuto = s.run(None, {"spect": x.numpy()})[0]
        diff = float(np.abs(atteso - avuto).max())
        print("ONNX contro PyTorch, fotogrammi", n, "differenza massima", diff)
        assert avuto.shape == atteso.shape and diff < 1e-3


def main() -> None:
    lista, radice, cartella_etichette, uscita = sys.argv[1:5]
    os.makedirs(uscita, exist_ok=True)
    torch.manual_seed(SEME)
    rng = np.random.default_rng(SEME)
    t0 = time.time()
    dati = carica(lista, radice, cartella_etichette)
    print("brani pronti:", len(dati), "in", round(time.time() - t0), "s")
    val = [i for i, d in enumerate(dati) if in_validazione(d[0]["artista"])]
    tr = [i for i, d in enumerate(dati) if not in_validazione(d[0]["artista"])]
    quota_voce = float(np.mean([d[2].mean() for d in dati]))
    print("addestramento", len(tr), "prova", len(val), f"voce nel {quota_voce:.0%} del tempo")

    model = Voce()
    print("pesi:", sum(p.numel() for p in model.parameters()))
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-3)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=3e-3, total_steps=EPOCHE * ((len(tr) + 15) // 16))
    migliore, stato = -1.0, None
    for ep in range(EPOCHE):
        model.train()
        ordine = rng.permutation(tr)
        perdita = 0.0
        for k in range(0, len(ordine), 16):
            x, y = lotto(dati, ordine[k : k + 16], rng, True)
            loss = F.binary_cross_entropy_with_logits(model(x), y)
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            perdita += loss.item()
        m = misura(model, dati, val)
        print(f"epoca {ep + 1}/{EPOCHE} perdita {perdita / max(1, len(ordine) / 16):.3f} prova {m['precisione_complessiva']:.3f} f1 {m['f1']:.3f} ({time.time() - t0:.0f} s)")
        if m["f1"] > migliore:
            migliore, stato = m["f1"], {k: v.clone() for k, v in model.state_dict().items()}
    model.load_state_dict(stato)
    finale = misura(model, dati, val)
    finale.update({"brani_addestramento": len(tr), "brani_prova": len(val), "voce_nel_tempo": round(quota_voce, 4), "epoche": EPOCHE})
    print(json.dumps(finale, indent=1, ensure_ascii=False))
    esporta(model, os.path.join(uscita, "voce.onnx"))
    with open(os.path.join(uscita, "voce-metriche.json"), "w") as f:
        json.dump(finale, f, indent=1, ensure_ascii=False)
        f.write("\n")
    with open(os.path.join(uscita, "voce-crediti.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["fma_id", "artista", "titolo", "licenza"])
        for r, _, _ in sorted(dati, key=lambda d: int(d[0]["id"])):
            w.writerow([r["id"], r["artista"], r["titolo"], r["licenza"]])


if __name__ == "__main__":
    main()
