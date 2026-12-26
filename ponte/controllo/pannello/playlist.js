// Pannello remoto: le playlist tue della regia (richiesta del 06/12/2026).
// Si vedono tutte (anche in sola lettura); metterle in coda, aggiungere (★ nella ricerca) e togliere brani: chi comanda.
// Si creano, rinominano e cancellano dalla regia.
'use strict'

let plLists = []
let plScelta = Number(localStorage.getItem('pannello-playlist') || 0)

function plCorrente() {
  return plLists.find((p) => p.id === plScelta) || plLists[0] || null
}

async function plCarica() {
  if (!studio) return
  try {
    plLists = await send({ type: 'playlists' })
  } catch (e) {
    // regia vecchia: il comando non lo conosce
    $('pl-list').replaceChildren(el('li', 'hint', /sconosciuto/.test(e.message) ? 'Aggiorna la regia per vedere qui le playlist.' : e.message))
    return
  }
  const sel = $('pl-sel')
  sel.replaceChildren(...plLists.map((p) => Object.assign(el('option', null, `★ ${p.name} (${p.count})`), { value: String(p.id) })))
  const cur = plCorrente()
  if (cur) sel.value = String(cur.id)
  await plBrani()
}

async function plBrani() {
  const cur = plCorrente()
  const ul = $('pl-list')
  const ctl = canCommand()
  $('pl-next').disabled = $('pl-end').disabled = !ctl || !cur || !cur.count
  if (!cur) return ul.replaceChildren(el('li', 'hint', 'Nessuna playlist'))
  let tracks
  try {
    tracks = await send({ type: 'playlistTracks', id: cur.id })
  } catch (e) {
    return ul.replaceChildren(el('li', 'hint', e.message))
  }
  ul.replaceChildren()
  if (!tracks.length) ul.append(el('li', 'hint', 'Playlist vuota: cerca un brano qui sopra e premi ★ per metterlo qui.'))
  for (const t of tracks) {
    const li = trackRow(t)
    if (ctl) {
      const a = el('div', 't-actions')
      a.append(
        button('⤒', 'Metti come prossimo', clicSingolo(() => command({ type: 'enqueue', trackId: t.id, where: 'next' }, `"${t.title}" è il prossimo`)), 'small'),
        button('+', 'Aggiungi in fondo alla coda', clicSingolo(() => command({ type: 'enqueue', trackId: t.id, where: 'end' }, `"${t.title}" aggiunto in coda`)), 'small'),
        button('✕', 'Togli dalla playlist (il brano resta in libreria)', async () => {
          try {
            await send({ type: 'playlistRemove', itemId: t.itemId })
            await plCarica()
          } catch (e) {
            notice(e.message)
          }
        }, 'small ghost')
      )
      li.append(a)
    }
    ul.append(li)
  }
}

/** Pulsante ★ per i risultati della ricerca: mette il brano nella playlist scelta qui. */
function plStella(t) {
  if (!canCommand()) return null
  return button('★', 'Metti nella playlist scelta in «Le mie playlist»', async () => {
    try {
      if (!plLists.length) await plCarica()
      const cur = plCorrente()
      if (!cur) return notice('Nessuna playlist: creala dalla regia')
      const r = await send({ type: 'playlistAdd', id: cur.id, trackId: t.id })
      notice(r && r.added ? `"${t.title}" messo in «${cur.name}»` : `"${t.title}" c'era già in «${cur.name}»`)
      await plCarica()
    } catch (e) {
      notice(e.message)
    }
  }, 'small')
}

$('pl-sel').addEventListener('change', () => {
  plScelta = Number($('pl-sel').value)
  localStorage.setItem('pannello-playlist', String(plScelta))
  void plBrani()
})
$('pl-reload').addEventListener('click', () => void plCarica())
for (const [id, where] of [['pl-next', 'next'], ['pl-end', 'end']]) {
  $(id).addEventListener('click', clicSingolo(async () => {
    const cur = plCorrente()
    if (!cur) return
    try {
      const r = await send({ type: 'playlistEnqueue', id: cur.id, where })
      notice(`${r.count} brani di «${cur.name}» messi ${where === 'next' ? 'subito dopo il brano in onda' : 'in fondo alla coda'}`)
    } catch (e) {
      notice(e.message)
    }
  }))
}
// la regia potrebbe essere già collegata quando questo file viene caricato
void plCarica()
