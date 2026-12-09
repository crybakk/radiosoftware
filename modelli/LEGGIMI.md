# Modelli delle piccole AI della regia

## beat-this-small.onnx

Battiti e "uno" della battuta per il Mix DJ. È il modello `small0` di **Beat This!**
(F. Foscarin, J. Schlüter, G. Widmer, "Beat This! Accurate Beat Tracking Without DBN Postprocessing", ISMIR 2024,
https://github.com/CPJKU/beat_this), convertito in ONNX senza cambiare i pesi dal workflow
`.github/workflows/modello-beat-this.yml` (script in `tools/beat-this/`).

Codice e pesi originali hanno licenza MIT:

> Copyright (c) 2024 Institute of Computational Perception, JKU Linz, Austria
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation
> the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
> permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of
> the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Pesi originali (`small0.ckpt`) SHA-256 6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b.

## voce.onnx

Dove si canta, 10 volte al secondo, per il Mix DJ (niente due voci sovrapposte, loop senza cantato). Modellino nostro
(circa 65.000 pesi, 260 KB), addestrato dal workflow `.github/workflows/modello-voce.yml` (script in `tools/voce/`), con le
misure di prova in `voce-metriche.json`.

- **Musica usata**: solo brani del Free Music Archive (dataset FMA, M. Defferrard et al., "FMA: A Dataset for Music
  Analysis", ISMIR 2017) con licenza che permette uso commerciale e opere derivate: CC BY, CC BY-SA, CC0 o pubblico
  dominio. Autori, titoli e licenza di ogni brano sono in `voce-crediti.csv`. I brani non sono inclusi nella regia:
  il modello ne ha imparato solo dove c'è la voce.
- **Risposte giuste**: la voce separata da ogni brano con **Demucs** (htdemucs, Meta, licenza MIT,
  https://github.com/facebookresearch/demucs), usato solo durante l'addestramento.

## demucs-voce.json (Demucs, scaricato a parte)

Per l'**affinamento notturno** dell'AI della voce sulla libreria della radio la regia scarica una volta sola
**htdemucs** (Demucs v4, Meta, licenza MIT, https://github.com/facebookresearch/demucs), convertito in ONNX solo
per la voce dal workflow `.github/workflows/modello-demucs.yml` (script in `tools/demucs/`). Il file (174 MB) sta
nella release v0.1.1 del repository; `demucs-voce.json` ne dice indirizzo, dimensione e impronta SHA-256, che la
regia controlla dopo averlo scaricato.

> Copyright (c) Meta Platforms, Inc. and affiliates. Licensed under the MIT License.
