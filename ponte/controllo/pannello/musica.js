// Server standalone: la voce Musica del menu (libreria, playlist, jingle, SIAE, backup) e l'invito a caricare le canzoni
// quando la libreria è ancora vuota. Sul server normale queste cose si fanno nella regia e qui non compare niente.
'use strict'

let musicaTimer = null

async function mostraMusica() {
  clearTimeout(musicaTimer)
  const nascondi = () => {
    $('musica-link').hidden = true
    $('musica-vuota').hidden = true
  }
  if (!has('impostazioni')) return nascondi()
  try {
    if (!(await api('/api/io')).standalone) return nascondi()
    $('musica-link').hidden = false
    const { data } = await api('/api/motore/api/libraryStatus', { method: 'POST', body: '{"args":[]}' })
    $('musica-vuota').hidden = data.total > 0
    if (data.total > 0) return
  } catch {
    // motore in avvio o server che non risponde: si riprova sotto
  }
  if (!$('app').hidden) musicaTimer = setTimeout(mostraMusica, 20_000)
}
