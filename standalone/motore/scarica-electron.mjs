// Scarica Electron per Linux nella versione di package.json e controlla l'impronta (checksums.json del pacchetto npm,
// a sua volta controllato da package-lock.json). Il programma d'installazione di Electron metterebbe i file in
// node_modules: qui servono a parte, per copiarli nell'immagine finale.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8'))
const impronte = JSON.parse(readFileSync('node_modules/electron/checksums.json', 'utf8'))
const file = `electron-v${version}-linux-${process.arch}.zip`
if (!impronte[file]) throw new Error(`manca l'impronta di ${file}`)
const url = `https://github.com/electron/electron/releases/download/v${version}/${file}`
for (let prova = 1; ; prova++) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) })
    if (!r.ok) throw new Error(`GitHub ha risposto ${r.status}`)
    const dati = Buffer.from(await r.arrayBuffer())
    if (createHash('sha256').update(dati).digest('hex') !== impronte[file]) throw new Error('impronta diversa')
    writeFileSync(process.argv[2], dati)
    console.log(`${file} scaricato e controllato`)
    break
  } catch (e) {
    if (prova >= 3) throw e
    console.error(`riprovo (${e instanceof Error ? e.message : e})`)
    await new Promise((ok) => setTimeout(ok, 5000))
  }
}
