"""
Converte un checkpoint di Beat This! (CPJKU, licenza MIT) nel modello ONNX usato dalla regia.

Uso:  python esporta_onnx.py <checkpoint.ckpt | "casuale"> <uscita.onnx>
"casuale" crea un modello piccolo con pesi a caso: serve solo a provare l'esportazione.

Il modello ONNX prende `spect` [1, 1500, 128] (spettrogramma log-mel, 50 fotogrammi al secondo)
e restituisce `beat` e `downbeat` [1, 1500] (logit: > 0 = battito).
"""
import inspect
import sys

import torch

from beat_this.model.beat_tracker import BeatThis
from beat_this.utils import replace_state_dict_key

CHUNK = 1500


def carica(percorso: str) -> BeatThis:
    if percorso == "casuale":
        torch.manual_seed(0)
        return BeatThis(transformer_dim=128, n_layers=6, stem_dim=32).eval()
    ck = torch.load(percorso, map_location="cpu", weights_only=False)
    hp = {k: v for k, v in ck["hyper_parameters"].items() if k in set(inspect.signature(BeatThis).parameters)}
    print("iperparametri:", hp)
    m = BeatThis(**hp)
    m.load_state_dict(replace_state_dict_key(ck["state_dict"], "model.", ""))
    return m.eval()


class Uscite(torch.nn.Module):
    def __init__(self, m: BeatThis):
        super().__init__()
        self.m = m

    def forward(self, spect):
        y = self.m(spect)
        return y["beat"], y["downbeat"]


def main() -> None:
    sorgente, uscita = sys.argv[1], sys.argv[2]
    m = Uscite(carica(sorgente))
    x = torch.randn(1, CHUNK, 128)
    # i numeri di riferimento si calcolano PRIMA: l'esportazione lascia sporca la cache delle rotary embedding
    with torch.no_grad():
        tb, td = m(x)
    torch.onnx.export(
        m, (x,), uscita, input_names=["spect"], output_names=["beat", "downbeat"], opset_version=17, dynamo=False
    )
    # controllo: ONNX e PyTorch danno gli stessi numeri
    import numpy as np
    import onnxruntime as ort

    s = ort.InferenceSession(uscita, providers=["CPUExecutionProvider"])
    b, d = s.run(None, {"spect": x.numpy()})
    err = max(float(np.abs(b - tb.numpy()).max()), float(np.abs(d - td.numpy()).max()))
    print("differenza massima ONNX/PyTorch:", err)
    if err > 1e-3:
        raise SystemExit("esportazione non fedele")


if __name__ == "__main__":
    main()
