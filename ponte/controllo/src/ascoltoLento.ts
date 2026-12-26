import type { ServerResponse } from 'node:http'

/**
 * Manda un pezzo di audio e, se chi ascolta è lento, aspetta che lo prenda. Se intanto il suo collegamento cade (4G)
 * non resta ad aspettare per sempre: ogni ascolto rimasto appeso occupava uno dei 10 posti fino al riavvio del server.
 */
export async function scriviPezzo(res: ServerResponse, pezzo: Uint8Array): Promise<void> {
  if (res.destroyed || res.write(pezzo)) return
  await new Promise<void>((ok) => {
    const fatto = (): void => {
      res.off('drain', fatto)
      res.off('close', fatto)
      ok()
    }
    res.once('drain', fatto)
    res.once('close', fatto)
  })
}
