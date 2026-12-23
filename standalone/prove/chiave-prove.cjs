// Solo per le prove: chiave di attivazione firmata al momento, come ponte/controllo/prove/chiave-prove.mjs
// (qui in CommonJS perché Electron carica prima del programma solo moduli con --require).
const { generateKeyPairSync, sign } = require('node:crypto')

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
globalThis.__radioChiavePubblicaProve = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const testa = `RADIO1.${Buffer.from(JSON.stringify({ radio: 'Radio di prova', creata: '2026-01-01' })).toString('base64url')}`
process.env.CHIAVE_ATTIVAZIONE = `${testa}.${sign(null, Buffer.from(testa), privateKey).toString('base64url')}`
