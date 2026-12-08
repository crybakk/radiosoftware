"""
Segnale di prova uguale a quello di tests/beatThis.test.ts: batteria sintetica a 120 BPM, 4/4, 40 secondi a 22.050 Hz.
Cassa su ogni battito (più forte sull'"uno"), rullante sul 2 e sul 4, charleston sugli ottavi, basso che cambia nota
a ogni battuta. Rumore da un generatore pseudo-casuale semplice (stesso risultato in Python e in TypeScript).
"""
import math

import numpy as np

SR = 22050
BPM = 120
SECONDI = 40
INIZIO = 0.37  # primo "uno"


def segnale() -> np.ndarray:
    n = SR * SECONDI
    x = np.zeros(n, dtype=np.float64)
    beat = 60 / BPM
    seme = 12345

    def rnd() -> float:
        nonlocal seme
        seme = (seme * 1103515245 + 12345) % 2147483648
        return seme / 2147483648 * 2 - 1

    rumore = np.array([rnd() for _ in range(int(0.12 * SR))])
    k = 0
    t = INIZIO
    while t < SECONDI - 1:
        i0 = int(round(t * SR))
        uno = k % 4 == 0
        # cassa
        m = int(0.25 * SR)
        tt = np.arange(m) / SR
        cassa = np.sin(2 * math.pi * (50 + 80 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 12) * (1.0 if uno else 0.6)
        x[i0 : i0 + m] += cassa[: max(0, min(m, n - i0))]
        # rullante sul 2 e sul 4
        if k % 4 in (1, 3):
            mm = len(rumore)
            x[i0 : i0 + mm] += 0.35 * rumore[: max(0, min(mm, n - i0))] * np.exp(-np.arange(mm) / SR * 25)
        # charleston sugli ottavi
        for o in (0, 0.5):
            j0 = int(round((t + o * beat) * SR))
            mm = int(0.03 * SR)
            x[j0 : j0 + mm] += 0.12 * rumore[:mm][: max(0, min(mm, n - j0))]
        # basso: una nota per battuta
        if uno:
            nota = [55, 65.41, 73.42, 49][(k // 4) % 4]
            m = int(4 * beat * SR)
            tt = np.arange(m) / SR
            basso = 0.25 * np.sin(2 * math.pi * nota * tt) * np.minimum(1, tt * 50)
            x[i0 : i0 + m] += basso[: max(0, min(m, n - i0))]
        k += 1
        t = INIZIO + k * beat
    return (x / max(1e-9, np.abs(x).max()) * 0.8).astype(np.float32)
