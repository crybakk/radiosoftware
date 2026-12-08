"""Parti comuni: lettura dei file audio e spettrogramma uguale a quello della regia (src/core/beatThis.ts)."""
import subprocess

import numpy as np
import torch
import torchaudio


def percorso_fma(radice: str, tid: int) -> str:
    s = f"{tid:06d}"
    return f"{radice}/{s[:3]}/{s}.mp3"


def leggi(percorso: str, sr: int = 44100, canali: int = 2) -> np.ndarray:
    """Audio come float32 [canali, campioni] (ffmpeg)."""
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin", "-i", percorso, "-ac", str(canali), "-ar", str(sr), "-f", "f32le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    x = np.frombuffer(out, dtype=np.float32)
    return x.reshape(-1, canali).T.copy()


class LogMel(torch.nn.Module):
    """Come LogMelSpect di Beat This: 22.050 Hz, finestra 1024, passo 441 (50 al secondo), 128 mel, log(1+1000x)."""

    def __init__(self):
        super().__init__()
        self.m = torchaudio.transforms.MelSpectrogram(
            sample_rate=22050, n_fft=1024, hop_length=441, f_min=30, f_max=11000, n_mels=128,
            mel_scale="slaney", normalized="frame_length", power=1,
        )

    def forward(self, x):
        return torch.log1p(1000 * self.m(x).T)


def mel_da_44k(mono44: np.ndarray) -> np.ndarray:
    x = torch.from_numpy(mono44)
    x22 = torchaudio.functional.resample(x, 44100, 22050)
    return LogMel()(x22).numpy().astype(np.float32)


FPS = 50
PASSO_USCITA = 5  # una risposta ogni 5 fotogrammi = 10 al secondo
FINESTRA = 1500  # 30 secondi


def etichette_da_voce(voce: np.ndarray, mix: np.ndarray, sr: int = 44100) -> np.ndarray:
    """
    Voce presente (1) o no (0) a 50 fotogrammi al secondo, dalla voce separata e dal brano intero (mono).
    Voce = abbastanza forte in assoluto e non troppo sotto il resto del brano.
    """
    hop = sr // FPS
    n = len(mix) // hop + 1
    win = 2048

    def db(x):
        pad = np.pad(x, (win // 2, win // 2))
        e = np.array([np.sqrt(np.mean(pad[i * hop : i * hop + win] ** 2) + 1e-12) for i in range(n)])
        return 20 * np.log10(e + 1e-9)

    v = db(voce)
    m = db(mix)
    lab = ((v > -42) & (v - m > -14)).astype(np.float32)
    # niente "buchi" o "lampi" più corti di 0,3 s
    k = 15
    sm = np.convolve(lab, np.ones(k) / k, mode="same")
    return (sm > 0.5).astype(np.uint8)
