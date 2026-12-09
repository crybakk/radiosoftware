"""
Converte htdemucs (Demucs v4, Meta, licenza MIT) in ONNX per la regia, SOLO per la voce.

Le trasformate (STFT e inversa) restano fuori dal modello e le fa la regia (src/core/demucs.ts): in ONNX non si
esportano bene. Il modello riceve un pezzo di 7,8 s (343.980 campioni stereo a 44,1 kHz) e il suo spettrogramma
(parte reale e immaginaria come canali) e restituisce lo spettrogramma della voce e la voce "nel tempo": la voce
separata è la loro somma, dopo la trasformata inversa.

Uso:  python esporta_onnx.py <uscita.onnx> [casuale]
"""
import math
import sys

import numpy as np
import torch

from demucs.htdemucs import HTDemucs

LUNGHEZZA = 343980  # 7,8 s a 44,1 kHz (segmento di addestramento di htdemucs)


def carica(casuale: bool) -> HTDemucs:
    if casuale:
        m = HTDemucs(sources=["drums", "bass", "other", "vocals"], segment=7.8)
    else:
        from demucs.pretrained import get_model

        m = get_model("htdemucs").models[0]
    m.eval()
    return m


class SoloVoce(torch.nn.Module):
    def __init__(self, m: HTDemucs):
        super().__init__()
        self.m = m
        self.v = m.sources.index("vocals")

    def forward(self, mix, mag):
        m = self.m
        x = mag
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = x.std(dim=(1, 2, 3), keepdim=True)
        x = (x - mean) / (1e-5 + std)
        xt = mix
        meant = xt.mean(dim=(1, 2), keepdim=True)
        stdt = xt.std(dim=(1, 2), keepdim=True)
        xt = (xt - meant) / (1e-5 + stdt)
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(m.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)
        if m.crosstransformer:
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = x.reshape(b, c, f * t)
                x = m.channel_upsampler(x)
                x = x.reshape(b, -1, f, t)
                xt = m.channel_upsampler_t(xt)
            x, xt = m.crosstransformer(x, xt)
            if m.bottom_channels:
                x = x.reshape(b, -1, f * t)
                x = m.channel_downsampler(x)
                x = x.reshape(b, -1, f, t)
                xt = m.channel_downsampler_t(xt)
        for idx, decode in enumerate(m.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.tdecoder)
            if idx >= offset:
                tdec = m.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip, length_t)
        S = len(m.sources)
        x = x.view(B, S, -1, Fq, T)
        x = x * std[:, None] + mean[:, None]
        xt = xt.view(B, S, -1, LUNGHEZZA)
        xt = xt * stdt[:, None] + meant[:, None]
        return x[:, self.v], xt[:, self.v]


def segnale_prova(t: np.ndarray) -> np.ndarray:
    """Segnale noto, uguale a quello della prova della regia (tests/demucs.test.ts)."""
    l = 0.3 * np.sin(2 * np.pi * 220 * t) + 0.1 * np.sin(2 * np.pi * 1234 * t)
    r = 0.3 * np.sin(2 * np.pi * 330 * t) + 0.1 * np.sin(2 * np.pi * 2345 * t * (1 + t / 10))
    return np.stack([l, r]).astype(np.float32)


def spettro(m: HTDemucs, mix):
    z = m._spec(mix)
    return m._magnitude(z)


def voce_da_uscite(m: HTDemucs, spec, wave):
    B, C2, Fr, T = spec.shape
    out = spec.view(B, 1, -1, 2, Fr, T).permute(0, 1, 2, 4, 5, 3)
    z = torch.view_as_complex(out.contiguous())
    return (m._ispec(z, LUNGHEZZA)[:, 0] + wave)


def main() -> None:
    uscita = sys.argv[1]
    casuale = len(sys.argv) > 2
    torch.manual_seed(0)
    m = carica(casuale)
    assert m.samplerate == 44100 and m.cac and m.use_train_segment and int(m.segment * m.samplerate) == LUNGHEZZA
    w = SoloVoce(m)
    t = np.arange(LUNGHEZZA) / 44100
    mix = torch.from_numpy(segnale_prova(t))[None]
    with torch.no_grad():
        mag = spettro(m, mix)
        atteso = m(mix)[0, w.v]
        spec, wave = w(mix, mag)
        mio = voce_da_uscite(m, spec, wave)[0]
    print("ingresso spettro", tuple(mag.shape), "differenza col modello intero", float((mio - atteso).abs().max()))
    assert float((mio - atteso).abs().max()) < 1e-4
    torch.onnx.export(w, (mix, mag), uscita, input_names=["mix", "mag"], output_names=["spec", "wave"], opset_version=17, dynamo=False)
    import onnxruntime as ort

    s = ort.InferenceSession(uscita, providers=["CPUExecutionProvider"])
    o_spec, o_wave = s.run(None, {"mix": mix.numpy(), "mag": mag.numpy()})
    d1 = float(np.abs(o_spec - spec.numpy()).max())
    d2 = float(np.abs(o_wave - wave.numpy()).max())
    print("ONNX contro PyTorch: spettro", d1, "tempo", d2)
    assert d1 < 1e-2 and d2 < 1e-3
    # riferimento per la prova della regia: STFT d'ingresso e voce finale su un segnale noto
    if not casuale:
        np.savez_compressed(uscita + ".prova.npz", mix=mix.numpy()[0], mag=mag.numpy()[0, :, :64, :], voce=mio.numpy())


if __name__ == "__main__":
    main()
