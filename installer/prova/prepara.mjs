/**
 * Prepara due installer finti della regia (0.1.1 e 0.1.2) con le stesse impostazioni di quello vero, ma con dentro
 * un programmino al posto della regia: servono a provare l'aggiornamento senza compilare tutto (vedi prova.ps1).
 * Uso: node installer/prova/prepara.mjs <cartella>
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const radice = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(import.meta.url)
const cartella = resolve(process.argv[2] ?? 'prova-installer')
const vero = JSON.parse(readFileSync(join(radice, 'package.json'), 'utf8'))

mkdirSync(join(cartella, 'peso'), { recursive: true })
cpSync(join(radice, 'installer'), join(cartella, 'installer'), { recursive: true })
// dati a caso (non si comprimono): peso simile a quello della regia, così la barra dura abbastanza da vederla
for (let i = 0; i < 150; i++) writeFileSync(join(cartella, 'peso', `${i}.bin`), randomBytes(1_000_000))
writeFileSync(
  join(cartella, 'main.js'),
  `const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => {
  const w = new BrowserWindow({ title: 'Radio Regia' })
  w.loadURL('data:text/html,<title>Radio Regia</title><h1>Regia finta ' + app.getVersion() + '</h1>')
})`
)
const build = {
  ...vero.build,
  files: ['main.js'],
  asarUnpack: undefined,
  extraResources: [{ from: 'peso', to: 'peso' }],
  electronVersion: require(join(radice, 'node_modules/electron/package.json')).version
}
for (const version of ['0.1.1', '0.1.2']) {
  writeFileSync(
    join(cartella, 'package.json'),
    JSON.stringify({ name: vero.name, productName: vero.productName, version, description: 'prova', author: vero.author, main: 'main.js', build }, null, 2)
  )
  execFileSync(process.execPath, [join(radice, 'node_modules/electron-builder/cli.js'), '--win', '--x64', '--publish', 'never', '--projectDir', cartella], { stdio: 'inherit' })
}
