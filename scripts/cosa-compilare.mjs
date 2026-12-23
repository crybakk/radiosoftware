// Dice quali programmi vanno compilati, così GitHub non rifà anche quelli che non cambiano.
// Scrive "regia=si|no" ed "esterna=si|no" (formato di $GITHUB_OUTPUT); il perché va su stderr.
//
//   node scripts/cosa-compilare.mjs ramo origin/main
//     prove di un ramo: conta tutto ciò che il ramo cambia rispetto a main (non solo l'ultimo push).
//   node scripts/cosa-compilare.mjs release <versione> <note.md> <file-release-precedente.txt>
//     release: conta ciò che cambia dalla release precedente e le note appena scritte da note-release.mjs.
//     I programmi non compilati si riportano dalla release precedente (scripts/riporta-installer.sh): se là manca
//     qualche file (es. l'app per Mac, quando GitHub non aveva Mac liberi) il programma si compila lo stesso.
//
// Nel dubbio si compila.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fileUsatiDallEsterna, fileUsatiDallaRegia, programmiCambiati, tagPrecedente } from './note-release.mjs'

/** File che cambiano il modo di compilare: si rifà tutto. */
const COMPILAZIONE = new Set(['.github/workflows/build.yml', '.github/workflows/mac.yml', 'scripts/cosa-compilare.mjs'])

/**
 * File di cui si sa a chi servono (programmiCambiati) o che non finiscono in nessuna app. Una cartella o un file nuovo,
 * non elencato qui, fa compilare tutto finché qualcuno non lo aggiunge: meglio una compilazione in più che
 * un'app rimasta indietro.
 */
const CONOSCIUTI =
  /^(src|ponte|standalone|esterna|modelli|build-resources|installer|docs|novita|tests|tools|scripts|\.github)\/|^[^/]+\.md$|^(LICENSE|\.gitignore|vitest\.config\.ts|package\.json|package-lock\.json|electron\.vite\.config\.ts|tsconfig\.json)$/

/** Programmi da compilare per i file cambiati. */
export function daiFile(file, usatiDallaRegia, usatiDallEsterna) {
  const tutto = file.some((f) => COMPILAZIONE.has(f) || !CONOSCIUTI.test(f))
  const c = programmiCambiati(file, usatiDallaRegia, usatiDallEsterna)
  return { regia: tutto || c.regia || file.includes('tsconfig.json'), esterna: tutto || c.esterna }
}

/** Nella release ci sono tutti i file del programma, da poter riportare in quella nuova? */
export function completi(assets) {
  const c = (re) => assets.some((a) => re.test(a))
  return {
    regia: c(/^latest\.yml$/) && c(/^RadioRegia-Setup-.+\.exe$/) && c(/^RadioRegia-Setup-.+\.exe\.blockmap$/),
    esterna:
      c(/^esterna\.yml$/) &&
      c(/^RadioEsterna-Setup-.+\.exe$/) &&
      c(/^RadioEsterna-Setup-.+\.exe\.blockmap$/) &&
      c(/^RadioEsterna-.+-mac-arm64\.dmg$/) &&
      c(/^RadioEsterna-.+-mac-x64\.dmg$/)
  }
}

/** Release: programmi cambiati nei file o segnati nelle note, più quelli che la release precedente non ha per intero. */
export function perRelease(cambiati, note, assetsPrecedenti) {
  const m = /<!--\s*componenti:\s*(\{[^}]*\})\s*-->/.exec(note)
  if (!m) return { regia: true, esterna: true }
  const segnati = JSON.parse(m[1])
  const ci = completi(assetsPrecedenti)
  return {
    regia: cambiati.regia || segnati.regia !== false || !ci.regia,
    esterna: cambiati.esterna || segnati.esterna !== false || !ci.esterna
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [modo, a, note, assets] = process.argv.slice(2)
  const git = (...x) => execFileSync('git', x, { encoding: 'utf8' }).split('\n').filter(Boolean)
  const diDiff = (...rif) => daiFile(git('diff', '--name-only', '--no-renames', ...rif), fileUsatiDallaRegia('.'), fileUsatiDallEsterna('.'))
  let r
  if (modo === 'ramo' && a) r = diDiff(`${a}...HEAD`)
  else if (modo === 'release' && a && note && assets) {
    const prec = tagPrecedente(a, git('tag', '-l', 'v*'))
    r = prec
      ? perRelease(diDiff(prec, 'HEAD'), readFileSync(note, 'utf8'), readFileSync(assets, 'utf8').split('\n').filter(Boolean))
      : { regia: true, esterna: true }
  } else throw new Error('Uso: cosa-compilare.mjs ramo <base> | release <versione> <note.md> <file-precedenti.txt>')
  const dice = (x) => (x ? 'si' : 'no')
  process.stderr.write(`Da compilare: regia ${dice(r.regia)}, Radio Esterna ${dice(r.esterna)}\n`)
  process.stdout.write(`regia=${dice(r.regia)}\nesterna=${dice(r.esterna)}\n`)
}
