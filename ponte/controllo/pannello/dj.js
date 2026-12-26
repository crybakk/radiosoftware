// Pannello remoto: utenti DJ delle dirette esterne (BUTT, Larix, Luci Live…), solo amministratori.
'use strict'

let djInfo = null

function djDati(nome, password) {
  return [
    `Dati per la diretta esterna (app Icecast: BUTT, Larix, Luci Live…)`,
    `Server: ${djInfo.server}`,
    `Porta: ${djInfo.porta}`,
    `Mount: ${djInfo.mount}`,
    `Utente: ${nome}`,
    `Password: ${password}`,
    `Se l'app non ha il campo "utente", nel campo password scrivi: ${nome}:${password}`
  ].join('\n')
}

function drawDj(r) {
  djInfo = r
  const ul = $('dj-list')
  ul.replaceChildren(
    ...(r.djs.length
      ? r.djs.map((d) => {
          const li = el('li', 'row')
          const quando = d.lastSeen ? `ultima diretta ${new Date(d.lastSeen).toLocaleDateString('it-IT')}` : 'mai collegato'
          li.append(el('span', 't-main', d.name), el('span', 'hint', quando))
          li.append(
            button('Nuova password', 'La vecchia password smette di funzionare', () => confirm(`Dare una password nuova a ${d.name}? Quella di adesso smette subito di funzionare.`) && djAzione('password', d.name), 'small'),
            button('Elimina', 'Il DJ non potrà più collegarsi', () => confirm(`Eliminare il DJ ${d.name}?`) && djAzione('elimina', d.name), 'small danger')
          )
          return li
        })
      : [el('li', 'hint', 'Nessun DJ. Creane uno qui sotto.')])
  )
  if (r.nuovo) {
    $('dj-text').value = djDati(r.nuovo.nome, r.nuovo.password)
    $('dj-out').hidden = false
    $('dj-share').hidden = !navigator.share
  }
}

async function djAzione(azione, nome) {
  $('dj-msg').textContent = ''
  try {
    drawDj(await api('/api/dj', { method: 'POST', body: JSON.stringify({ azione, nome }) }))
  } catch (e) {
    $('dj-msg').textContent = e.message
  }
}

async function loadDj() {
  try {
    $('dj-out').hidden = true
    drawDj(await api('/api/dj'))
  } catch (e) {
    $('dj-msg').textContent = e.message
  }
}

$('users-btn').addEventListener('click', () => loadDj())
$('dj-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  await djAzione('nuovo', $('dj-name').value.trim())
  if (!$('dj-msg').textContent) $('dj-name').value = ''
})
$('dj-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('dj-text').value)
    notice('Dati copiati')
  } catch {
    $('dj-text').select()
  }
})
$('dj-share').addEventListener('click', () => {
  navigator.share({ title: 'Diretta esterna', text: $('dj-text').value }).catch(() => {})
})
