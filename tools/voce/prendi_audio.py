"""
Scarica dall'archivio fma_small.zip (7 GB) solo i brani della lista, leggendo a pezzi il file zip in rete
(richieste "Range"), senza scaricarlo tutto.

Uso:  python prendi_audio.py <lista.csv> <parte> <parti> <cartella>
"""
import csv
import io
import os
import sys
import time
import urllib.request
import zipfile

URL = os.environ.get("FMA_SMALL_URL", "https://os.unil.cloud.switch.ch/fma/fma_small.zip")


class FileInRete(io.RawIOBase):
    """File di sola lettura sopra HTTP con richieste Range (quanto basta a zipfile)."""

    def __init__(self, url: str):
        self.url = url
        self.pos = 0
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=60) as r:
            self.size = int(r.headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def readinto(self, b):
        dati = self._leggi(len(b))
        b[: len(dati)] = dati
        return len(dati)

    def _leggi(self, n):
        if n == 0 or self.pos >= self.size:
            return b""
        fine = min(self.size, self.pos + n) - 1
        for tentativo in range(5):
            try:
                req = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{fine}"})
                with urllib.request.urlopen(req, timeout=120) as r:
                    if r.status != 206:
                        raise RuntimeError("il server non manda il file a pezzi")
                    dati = r.read()
                break
            except Exception:
                if tentativo == 4:
                    raise
                time.sleep(2 + 3 * tentativo)
        self.pos += len(dati)
        return dati


def main() -> None:
    lista, parte, parti, cartella = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
    righe = list(csv.DictReader(open(lista)))[parte::parti]
    z = zipfile.ZipFile(io.BufferedReader(FileInRete(URL), buffer_size=1 << 20))
    nomi = set(z.namelist())
    t0, presi = time.time(), 0
    for r in righe:
        s = f"{int(r['id']):06d}"
        nome = f"fma_small/{s[:3]}/{s}.mp3"
        if nome not in nomi:
            print("manca", nome)
            continue
        dest = os.path.join(cartella, s[:3], s + ".mp3")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "wb") as f:
            f.write(z.read(nome))
        presi += 1
    print("scaricati", presi, "di", len(righe), "in", round(time.time() - t0), "s")


if __name__ == "__main__":
    main()
