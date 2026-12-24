// Pannello remoto: impostazioni del server (il file .env), solo per gli amministratori.
'use strict'

let imp = null
let impPoll = null

$('imp-btn').addEventListener('click', () => {
  $('menu').hidden = true
  for (const id of ['main', 'users', 'progs', 'stats', 'ann', 'eventi']) $(id).hidden = true
  $('imp').hidden = false
  loadImp()
})
$('imp-close').addEventListener('click', () => {
  $('imp').hidden = true
  $('main').hidden = false
})

async function loadImp() {
  $('imp-msg').textContent = ''
  loadAgg()
  loadDati()
  loadModalita()
  try {
    drawImp(await api('/api/impostazioni'))
  } catch (e) {
    $('imp-groups').replaceChildren()
    $('imp-adv-fields').replaceChildren()
    showImpStatus(e.message, 'error')
  }
}

function impField(v) {
  const lab = el('label', v.tipo === 'sino' ? 'check' : null)
  let input
  if (v.tipo === 'sino') {
    input = el('input')
    input.type = 'checkbox'
    input.checked = v.valore === 'si'
    lab.append(input, ` ${v.etichetta}`)
  } else {
    lab.append(v.etichetta)
    if (v.tipo === 'scelta') {
      input = el('select')
      for (const o of v.opzioni) {
        const opt = el('option', null, o)
        opt.value = o
        input.append(opt)
      }
      // un valore scritto a mano nel file che non è tra le scelte: si mostra com'è, altrimenti salvando
      // qualsiasi altra cosa partirebbe un valore vuoto (e il salvataggio verrebbe rifiutato)
      if (!v.opzioni.includes(v.valore)) {
        const opt = el('option', null, v.valore)
        opt.value = v.valore
        input.append(opt)
      }
      input.value = v.valore
    } else {
      input = el('input')
      input.type = v.tipo === 'password' ? 'password' : v.tipo === 'numero' ? 'number' : 'text'
      if (v.tipo === 'numero') {
        input.step = 'any'
        if (v.min != null) input.min = v.min
        if (v.max != null) input.max = v.max
      }
      input.value = v.valore
      if (!v.vuoto && v.tipo !== 'password') input.required = true
      input.autocomplete = 'off'
      if (v.tipo === 'password') {
        input.autocomplete = 'new-password'
        input.placeholder = v.impostato ? 'impostata: lascia vuoto per non cambiarla' : 'non impostata'
      }
    }
    if (v.tipo === 'password') {
      const row = el('div', 'row imp-pass')
      const eye = button('👁', 'Mostra o nascondi quello che scrivi', () => {
        input.type = input.type === 'password' ? 'text' : 'password'
      }, 'small ghost')
      eye.type = 'button'
      row.append(input, eye)
      if (v.vuoto && v.impostato) {
        const clr = el('label', 'check')
        const cb = el('input')
        cb.type = 'checkbox'
        cb.dataset.svuota = v.chiave
        clr.append(cb, ' Cancella')
        row.append(clr)
      }
      lab.append(row)
    } else {
      lab.append(input)
    }
  }
  input.dataset.chiave = v.chiave
  if (!v.aiuto) return lab
  // il suggerimento sotto il campo (accanto a una casella si leggerebbe male)
  const box = el('div', 'imp-field')
  box.append(lab, el('span', 'hint', v.aiuto))
  return box
}

function drawImp(r) {
  imp = r
  const groups = new Map()
  for (const v of r.voci) {
    if (v.avanzato) continue
    if (!groups.has(v.gruppo)) groups.set(v.gruppo, [])
    groups.get(v.gruppo).push(v)
  }
  $('imp-groups').replaceChildren(
    ...[...groups].map(([name, voci]) => {
      const card = el('div', 'card prog-form')
      card.append(el('div', 'section-title', name))
      // Stereo Tool: stato, libreria e preset nello stesso riquadro della chiave di licenza
      if (name === 'Stereo Tool') {
        const st = el('div')
        st.id = 'imp-st'
        card.append(st)
      }
      card.append(...voci.map(impField))
      return card
    })
  )
  loadStereoTool()
  $('imp-adv').checked = false
  $('imp-adv-fields').replaceChildren(...r.voci.filter((v) => v.avanzato).map(impField))
  setAdvanced(false)
  drawImpState(r.stato)
}

function setAdvanced(on) {
  for (const i of $('imp-adv-fields').querySelectorAll('input, select, button')) i.disabled = !on
}

$('imp-adv').addEventListener('change', () => {
  if ($('imp-adv').checked && !confirm('Questi valori, se sbagliati, staccano la regia o il pannello. Vuoi davvero modificarli?')) {
    $('imp-adv').checked = false
  }
  setAdvanced($('imp-adv').checked)
})

/** Valori cambiati rispetto a quelli caricati (le password solo se scritte). */
function impChanges() {
  const valori = {}
  for (const input of $('imp-form').querySelectorAll('[data-chiave]')) {
    const v = imp.voci.find((x) => x.chiave === input.dataset.chiave)
    if (v.avanzato && !$('imp-adv').checked) continue
    const val = v.tipo === 'sino' ? (input.checked ? 'si' : 'no') : input.value.trim()
    if (v.tipo === 'password' ? val !== '' : val !== v.valore) valori[v.chiave] = val
  }
  const svuota = [...$('imp-form').querySelectorAll('[data-svuota]')].filter((c) => c.checked && !c.disabled).map((c) => c.dataset.svuota)
  for (const k of svuota) delete valori[k]
  return { valori, svuota }
}

$('imp-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const { valori, svuota } = impChanges()
  const keys = [...Object.keys(valori), ...svuota]
  if (!keys.length) {
    $('imp-msg').textContent = 'Non hai cambiato niente'
    return
  }
  const voci = keys.map((k) => imp.voci.find((x) => x.chiave === k))
  const parti = [...new Set(voci.flatMap((v) => v.parti))]
  let testo = `Cambi: ${voci.map((v) => `${v.gruppo}: ${v.etichetta}`).join(', ')}.\n\nRipartirà: ${parti.map((p) => imp.parti[p]).join(', ')}.`
  if (parti.includes('audio') || parti.includes('icecast')) testo += '\nLa radio resterà muta per qualche secondo.'
  if (parti.includes('pannello')) testo += '\nIl pannello si ricollegherà da solo.'
  if (!confirm(`${testo}\n\nSalvare e applicare adesso?`)) return
  const avanzate = voci.some((v) => v.avanzato)
  if (avanzate && !confirm('Hai cambiato valori avanzati: ricordati di cambiarli anche nella regia, sul router o nelle app delle esterne. Confermi?')) return
  $('imp-save').disabled = true
  try {
    const r = await api('/api/impostazioni', { method: 'POST', body: JSON.stringify({ valori, svuota, avanzate }) })
    drawImp(r)
    $('imp-msg').textContent = 'Salvato'
  } catch (err) {
    $('imp-msg').textContent = err.message
  } finally {
    $('imp-save').disabled = false
  }
})

function showImpStatus(text, kind = 'info') {
  const s = $('imp-status')
  s.textContent = text
  s.className = `banner ${kind}`
  s.hidden = !text
}

function impTime(iso) {
  return new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function drawImpState(st) {
  clearTimeout(impPoll)
  if (!st) return showImpStatus('')
  // "inCorso" manca solo con un servizio di controllo vecchio (prima dell'aggiornamento)
  const waiting = st.inCorso ?? (st.richiesta && (!st.esito || Date.parse(st.esito.quando) < Date.parse(st.richiesta)))
  if ((waiting && st.servizioAssente) || st.senzaRisposta) {
    showImpStatus(
      st.senzaRisposta
        ? 'Le impostazioni sono salvate ma il server non ha detto se le ha applicate: il riavvio si è bloccato o è finito con un errore. Controlla sul server con "journalctl -u radio-ponte-impostazioni".'
        : 'Le impostazioni sono salvate ma il server non le ha ancora applicate: il servizio di riavvio non risponde. Rilancia una volta installa-server.sh sul server.',
      'error'
    )
    const again = button('Riprova', '', async () => {
      try {
        drawImpState((await api('/api/impostazioni/applica', { method: 'POST' })).stato)
      } catch (e) {
        $('imp-msg').textContent = e.message
      }
    }, 'small')
    $('imp-status').append(' ', again)
  } else if (waiting) {
    showImpStatus('Applico le impostazioni: il server sta ripartendo nelle parti che servono…')
  } else if (st.esito) {
    showImpStatus(`${st.esito.ok ? '✓' : '✗'} ${st.esito.messaggio} (${impTime(st.esito.quando)})`, st.esito.ok ? 'info' : 'error')
  } else {
    showImpStatus('')
  }
  // mentre il server riparte il pannello può non rispondere per qualche secondo: si riprova
  if (waiting && !st.senzaRisposta && !$('imp').hidden) {
    impPoll = setTimeout(async () => {
      try {
        drawImpState((await api('/api/impostazioni')).stato)
      } catch {
        drawImpState(st)
      }
    }, 3000)
  }
}

// ---- Stereo Tool: preset caricato dal pannello ----

async function loadStereoTool() {
  const box = $('imp-st')
  if (!box) return
  try {
    drawStereoTool(await api('/api/impostazioni/stereotool'))
  } catch (e) {
    box.replaceChildren(el('p', 'hint', e.message))
  }
}

function drawStereoTool(r) {
  const box = $('imp-st')
  if (!box) return
  box.replaceChildren()
  const riga = (t, cls = 'hint') => box.append(el('p', cls, t))
  if (!r.disponibile) return riga('Per usare Stereo Tool aggiorna il server (la cartella di Stereo Tool non è ancora collegata).')
  riga(r.libreria ? 'Libreria di Stereo Tool per Linux: presente sul server.' : 'Libreria di Stereo Tool per Linux: non ancora scaricata (il server la scarica da solo al prossimo aggiornamento).', r.libreria ? 'hint' : 'banner error')
  riga(r.preset ? `Preset: ${r.preset.nome}, caricato il ${impTime(r.preset.quando)}.` : 'Preset: nessuno. Regolalo sul PC con Stereo Tool, salvalo come file .sts e caricalo qui.')
  if (r.inUso === 'attivo') {
    riga('✓ In onda adesso con Stereo Tool.', 'banner info')
    // pagina di Stereo Tool (la stessa del programma sul PC) per regolare l'audio in diretta
    const apri = el('a', 'btn-link', '🎛 Apri Stereo Tool')
    apri.href = '/stereotool/'
    apri.target = '_blank'
    apri.rel = 'noopener'
    apri.title = 'Apre Stereo Tool in un\'altra scheda: quello che cambi si sente subito in onda'
    box.append(apri)
    riga('Quello che cambi in Stereo Tool si sente subito in onda. Per tenerlo anche dopo un riavvio, in Stereo Tool premi "Select preset" → "Save current settings as preset...", scrivi un nome e premi "Save as new preset": entro pochi secondi lo trovi qui tra i preset, già in uso.')
  }
  else if (r.inUso && r.inUso !== 'spento') riga(`✗ Stereo Tool non è partito (${r.inUso}): in onda c'è il processore "medio".`, 'banner error')
  const file = el('input')
  file.type = 'file'
  file.accept = '.sts'
  file.hidden = true
  file.addEventListener('change', async () => {
    const f = file.files[0]
    file.value = ''
    if (!f) return
    try {
      const res = await fetch(`/api/impostazioni/stereotool?nome=${encodeURIComponent(f.name)}`, { method: 'PUT', credentials: 'same-origin', body: f })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `errore ${res.status}`)
      drawStereoTool(body)
      $('imp-msg').textContent = body.riavvio ? 'Preset caricato: l\'audio riparte per qualche secondo con il preset nuovo.' : 'Preset caricato: si userà quando scegli "stereotool" come processore audio.'
      if (body.stato) drawImpState(body.stato)
    } catch (e) {
      $('imp-msg').textContent = e.message
    }
  })
  // preset già caricati: si sceglie quale usare senza ricaricarlo dal PC
  if ((r.salvati || []).length > 1) {
    box.append(el('p', 'hint', 'Preset caricati sul server (scegli quale mandare in onda):'))
    const lista = el('div', 'st-preset')
    for (const p of r.salvati) {
      const riga = el('div', 'row')
      riga.append(el('span', p.attivo ? 'pill ok' : '', p.attivo ? `✓ ${p.nome.replace(/\.sts$/i, '')} (in uso)` : p.nome.replace(/\.sts$/i, '')))
      if (!p.attivo) {
        const usa = button('Usa questo', 'Manda in onda questo preset', () => presetAzione('usa', p.nome), 'small')
        const togli = button('Togli', 'Lo toglie dall\'elenco dei preset sul server', () => confirm(`Togliere il preset "${p.nome}" dal server?`) && presetAzione('togli', p.nome), 'small danger')
        usa.type = togli.type = 'button'
        riga.append(usa, togli)
      }
      lista.append(riga)
    }
    box.append(lista)
  }
  const carica = button(r.preset ? 'Carica un altro preset (.sts)' : 'Carica il preset (.sts)', '', () => file.click(), 'small')
  carica.type = 'button'
  box.append(file, carica)
}

async function presetAzione(azione, nome) {
  const q = `nome=${encodeURIComponent(nome)}`
  try {
    if (azione === 'usa') {
      const body = await api(`/api/impostazioni/stereotool/usa?${q}`, { method: 'POST' })
      drawStereoTool(body)
      $('imp-msg').textContent = body.riavvio ? `Preset "${nome}" scelto: l'audio riparte per qualche secondo con questo preset.` : `Preset "${nome}" scelto: si userà quando scegli "stereotool" come processore audio.`
      if (body.stato) drawImpState(body.stato)
    } else {
      drawStereoTool(await api(`/api/impostazioni/stereotool?${q}`, { method: 'DELETE' }))
      $('imp-msg').textContent = `Preset "${nome}" tolto dal server.`
    }
  } catch (e) {
    $('imp-msg').textContent = e.message
  }
}

// ---- aggiornamento del server (si installa solo premendo il pulsante) ----
let aggPoll = null

async function loadAgg() {
  try {
    drawAgg(await api('/api/impostazioni/aggiornamento'))
  } catch {
    $('imp-agg').hidden = true
  }
}

/** Elenco delle novità per versione (dalla più recente); con più versioni le più vecchie restano chiuse. */
function elencoNovita(novita, apri) {
  const box = el('div', 'novita')
  ;(novita ?? []).forEach((v, i) => {
    const d = el('details')
    d.open = apri || i === 0
    d.append(el('summary', '', `Versione ${v.versione}`))
    const ul = el('ul')
    for (const n of v.novita) ul.append(el('li', '', n))
    d.append(ul)
    box.append(d)
  })
  return box
}

function drawAgg(st) {
  clearTimeout(aggPoll)
  const box = $('imp-agg')
  box.hidden = false
  box.replaceChildren(el('div', 'section-title', 'Versione del server'))
  const riga = (t, cls) => box.append(el('p', cls, t))
  riga(st.attuale ? `Installata: ${st.attuale}` : 'Versione installata sconosciuta (server installato prima degli aggiornamenti dal pannello).', 'hint')
  // dopo un aggiornamento: cosa è stato fatto, finché non si preme "Ho letto"
  if (st.novitaInstallate && !st.inCorso) {
    const fatto = el('div', 'banner info')
    fatto.append(el('b', '', `Server aggiornato alla versione ${st.novitaInstallate.a}. Ecco cosa è cambiato:`))
    fatto.append(elencoNovita(st.novitaInstallate.novita, true))
    fatto.append(button('Ho letto', '', async () => drawAgg(await api('/api/impostazioni/aggiornamento', { method: 'POST', body: JSON.stringify({ letto: true }) })), 'small'))
    box.append(fatto)
  }
  if (st.inCorso) {
    riga(
      st.servizioAssente
        ? 'Aggiornamento chiesto, ma il servizio di aggiornamento sul server non risponde: rilancia una volta installa-server.sh.'
        : 'Aggiornamento in corso: il server scarica la versione nuova e riparte (qualche minuto). Il pannello può non rispondere per un po\'.',
      `banner ${st.servizioAssente ? 'error' : 'info'}`
    )
    if (st.servizioAssente) {
      box.append(button('Annulla la richiesta', '', async () => drawAgg(await api('/api/impostazioni/aggiornamento', { method: 'POST', body: JSON.stringify({ annulla: true }) })), 'small'))
    }
  } else if (st.disponibile) {
    riga(`È disponibile la versione ${st.ultima}.`, 'banner info')
    if (st.novita?.length) {
      box.append(el('p', '', 'Cosa cambia nel server:'), elencoNovita(st.novita, false))
    }
    const conferma = el('span')
    box.append(
      button('Aggiorna server', '', () => {
        conferma.replaceChildren(
          ' Il server si ferma per qualche minuto: ascoltatori, regia e dirette si staccano e poi si ricollegano da soli. ',
          button('Aggiorna adesso', '', async () => {
            try {
              drawAgg(await api('/api/impostazioni/aggiornamento', { method: 'POST', body: JSON.stringify({ versione: st.ultima }) }))
            } catch (e) {
              conferma.replaceChildren(` ${e.message}`)
            }
          }, 'small primary')
        )
      }, 'small primary'),
      conferma
    )
  } else if (st.soloRegia) {
    riga(`La versione ${st.ultima} cambia solo la regia: il server non ha bisogno di aggiornarsi.`, 'hint')
  } else if (st.ultima) {
    riga('È l\'ultima versione.', 'hint')
  }
  if (st.erroreControllo) riga(`Controllo con GitHub non riuscito: ${st.erroreControllo}`, 'banner error')
  if (!st.inCorso) {
    const quando = st.controllato ? ` (ultimo controllo: ${impTime(st.controllato)})` : ''
    const btn = button('Controlla aggiornamenti', '', async () => {
      btn.disabled = true
      btn.textContent = 'Controllo…'
      try {
        drawAgg(await api('/api/impostazioni/aggiornamento', { method: 'POST', body: JSON.stringify({ controlla: true }) }))
      } catch (e) {
        btn.disabled = false
        btn.textContent = 'Controlla aggiornamenti'
        $('imp-msg').textContent = e.message
      }
    }, 'small')
    const p = el('p', 'hint')
    p.append(btn, quando)
    box.append(p)
  }
  if (st.esito && !st.inCorso) riga(`${st.esito.ok ? '✓' : '✗'} ${st.esito.messaggio} (${impTime(st.esito.quando)})`, `banner ${st.esito.ok ? 'info' : 'error'}`)
  if (st.inCorso && !$('imp').hidden) {
    aggPoll = setTimeout(async () => {
      try {
        drawAgg(await api('/api/impostazioni/aggiornamento'))
      } catch {
        drawAgg(st)
      }
    }, 5000)
  }
}

// Codice di collegamento per la regia: indirizzo e porta sono quelli con cui si è aperto il pannello.
$('imp-regia-mostra').addEventListener('click', async () => {
  $('imp-regia-msg').textContent = ''
  try {
    const q = new URLSearchParams({ host: location.hostname, porta: location.port || (location.protocol === 'https:' ? '443' : '80'), https: location.protocol === 'https:' ? '1' : '0' })
    const r = await api(`/api/impostazioni/collegamento-regia?${q}`)
    $('imp-regia-codice').value = r.codice
    const avviso = r.locale
      ? `Hai aperto il pannello con un indirizzo di casa (${r.host}): dallo studio non funzionerebbe. Apri il pannello dal suo indirizzo internet${r.dominio ? ` (es. https://${r.dominio})` : ''} e premi di nuovo "Mostra il codice".`
      : location.protocol !== 'https:'
        ? 'Il pannello è aperto senza https: il codice funziona, ma è meglio aprirlo con https://.'
        : ''
    $('imp-regia-avviso').textContent = avviso
    $('imp-regia-avviso').hidden = !avviso
    $('imp-regia-box').hidden = false
  } catch (e) {
    $('imp-regia-msg').textContent = e.message
  }
})
$('imp-regia-copia').addEventListener('click', async () => {
  const t = $('imp-regia-codice')
  try {
    await navigator.clipboard.writeText(t.value)
  } catch {
    t.select()
    document.execCommand('copy')
  }
  $('imp-regia-msg').textContent = 'Copiato. Ora incollalo nella regia.'
})

// Collegamento con Claude (solo letture): indirizzo da incollare tra i connettori di Claude.
function drawClaude(r) {
  const base = r.dominio ? `https://${r.dominio}` : location.origin
  $('imp-claude-indirizzo').value = `${base}${r.percorso}`
  $('imp-claude-box').hidden = false
}
$('imp-claude-mostra').addEventListener('click', async () => {
  $('imp-claude-msg').textContent = ''
  try {
    drawClaude(await api('/api/impostazioni/claude'))
  } catch (e) {
    $('imp-claude-msg').textContent = e.message
  }
})
$('imp-claude-copia').addEventListener('click', async () => {
  const t = $('imp-claude-indirizzo')
  try {
    await navigator.clipboard.writeText(t.value)
  } catch {
    t.select()
    document.execCommand('copy')
  }
  $('imp-claude-msg').textContent = 'Copiato. Ora incollalo in Claude.'
})
const claudeCambia = $('imp-claude-cambia')
claudeCambia.addEventListener('click', () => {
  const box = $('imp-claude-cambia-box')
  box.replaceChildren(
    ' L\'indirizzo di adesso smette subito di funzionare e in Claude andrà incollato quello nuovo. ',
    button('Cambia adesso', '', async () => {
      try {
        drawClaude(await api('/api/impostazioni/claude', { method: 'POST', body: JSON.stringify({ cambia: true }) }))
        $('imp-claude-msg').textContent = 'Indirizzo cambiato: copia quello nuovo in Claude.'
      } catch (e) {
        $('imp-claude-msg').textContent = e.message
      }
      box.replaceChildren(claudeCambia)
    }, 'small primary')
  )
})

// Dati della regia di oggi da portare nel server standalone: qui si scaricano, là si caricano.
let datiPoll = null

async function loadDati() {
  clearTimeout(datiPoll)
  $('imp-dati-msg').textContent = ''
  try {
    drawDati(await api('/api/impostazioni/dati-regia'))
  } catch {
    $('imp-dati').hidden = true
  }
}

function drawDati(r) {
  $('imp-dati').hidden = false
  $('imp-dati-titolo').textContent = r.standalone ? 'Hai già una Radio Regia? Porta qui i suoi dati (facoltativo)' : 'Dati della regia per il server standalone'
  if (r.standalone) drawDatiArrivo(r)
  else drawDatiScarica(r)
}

function drawDatiScarica(r) {
  const box = $('imp-dati-box')
  box.replaceChildren(
    el('p', 'hint', 'Serve solo se installi il server standalone: scarica un file con gli eventi, le playlist, le categorie e le correzioni dei brani. Qui non cambia niente. La musica non è nel file: va copiata a parte.')
  )
  if (!r.backup) {
    box.append(el('p', null, 'Non c\'è ancora nessun backup della regia. Nella regia apri Collegamento, fai il backup e poi torna qui.'))
    return
  }
  box.append(el('p', null, `I dati sono quelli dell'ultimo backup della regia: ${new Date(r.backup).toLocaleString('it-IT', { dateStyle: 'long', timeStyle: 'short' })}.`))
  box.append(el('p', 'hint', 'Non dare il file ad altri: dentro ci sono anche le chiavi dei tuoi servizi, come quella della voce Google.'))
  const scarica = button('Scarica i dati della regia', '', async () => {
    scarica.disabled = true
    $('imp-dati-msg').textContent = 'Preparo il file, ci vuole qualche secondo…'
    try {
      await api('/api/impostazioni/dati-regia', { method: 'POST' })
      const a = el('a')
      a.href = '/api/impostazioni/dati-regia/file'
      a.download = ''
      a.click()
      $('imp-dati-msg').textContent = 'File scaricato. Ora apri il pannello del server standalone, vai in Impostazioni server e caricalo lì.'
    } catch (e) {
      $('imp-dati-msg').textContent = e.message
    }
    scarica.disabled = false
  }, 'primary')
  scarica.type = 'button'
  box.append(scarica)
}

function drawDatiArrivo(r) {
  const box = $('imp-dati-box')
  box.replaceChildren()
  const m = r.motore
  if (m?.errore) box.append(el('p', 'banner error', m.errore))
  if (m?.stato) {
    const s = m.stato
    box.append(el('p', 'pill ok', `✓ Dati portati qui il ${new Date(s.quando).toLocaleString('it-IT', { dateStyle: 'long', timeStyle: 'short' })}`))
    box.append(el('p', null, `Eventi: ${s.eventi}. Playlist: ${s.playlist}. Brani riconosciuti su questo server: ${s.trovati} di ${s.brani}.`))
    if (s.trovati < s.brani) {
      box.append(el('p', 'hint', 'Per gli altri manca ancora il file: copia la musica nella cartella "musica" del server. Vengono riconosciuti da soli in qualche minuto, non serve rifare niente.'))
    }
    if (s.mancantiUsatiTotale) {
      const d = el('details')
      d.append(el('summary', null, `Brani usati da eventi o playlist che mancano ancora: ${s.mancantiUsatiTotale}`))
      const ul = el('ul')
      for (const n of s.mancantiUsati) ul.append(el('li', null, n))
      if (s.mancantiUsatiTotale > s.mancantiUsati.length) ul.append(el('li', null, `e altri ${s.mancantiUsatiTotale - s.mancantiUsati.length}`))
      d.append(ul)
      box.append(d)
    }
    for (const a of s.avvisi) box.append(el('p', 'hint', `⚠ ${a}`))
  }
  if (r.motoreErrore) box.append(el('p', null, r.motoreErrore))
  box.append(
    el('p', 'hint', `Non è necessario: qui si può fare tutto da zero, dal menu Musica e da Eventi e rotazioni. Se però usavi già Radio Regia e vuoi ritrovare quello che avevi preparato, apri il pannello del server di oggi, vai in Impostazioni server e premi "Scarica i dati della regia". Poi carica qui quel file: arrivano eventi, playlist, categorie e correzioni dei brani.`)
  )
  const file = el('input')
  file.type = 'file'
  file.accept = '.db'
  file.hidden = true
  const zona = el('div', 'row')
  const scegli = button(m?.stato ? 'Carica un altro file' : 'Carica il file della regia', '', () => file.click(), m?.stato ? 'small' : 'primary')
  scegli.type = 'button'
  scegli.disabled = !!r.motoreErrore
  file.addEventListener('change', () => {
    const f = file.files[0]
    file.value = ''
    if (!f) return
    $('imp-dati-msg').textContent = ''
    // sostituisce tutto: si conferma prima
    const si = button('Sì, usa questi dati', '', () => caricaDati(f, zona, m?.stato?.quando), 'primary')
    const no = button('Annulla', '', loadDati)
    si.type = no.type = 'button'
    zona.replaceChildren(
      el('p', null, 'Gli eventi, le playlist e le impostazioni della musica fatti su questo server vengono sostituiti da quelli della regia. La musica si ferma per meno di un minuto e intanto suona la riserva. Continuo?'),
      si,
      no
    )
  })
  zona.append(scegli)
  box.append(file, zona)
}

async function caricaDati(f, zona, precedente) {
  const msg = $('imp-dati-msg')
  zona.replaceChildren()
  msg.textContent = 'Carico il file: non chiudere questa pagina…'
  try {
    const res = await fetch('/api/impostazioni/dati-regia', { method: 'PUT', credentials: 'same-origin', body: f })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `errore ${res.status}`)
  } catch (e) {
    await loadDati()
    msg.textContent = e.message
    return
  }
  msg.textContent = 'File caricato. Il motore della musica riparte con i dati nuovi: qui sotto un minuto trovi com\'è andata.'
  const prima = Date.now()
  const guarda = async () => {
    const r = await api('/api/impostazioni/dati-regia').catch(() => null)
    const pronto = r?.motore && (r.motore.errore || (r.motore.stato && r.motore.stato.quando !== precedente))
    if (pronto) {
      msg.textContent = ''
      drawDati(r)
    } else if (Date.now() - prima < 5 * 60_000) datiPoll = setTimeout(guarda, 4000)
    else msg.textContent = 'Il motore non è ancora ripartito: riapri questa pagina tra qualche minuto.'
  }
  datiPoll = setTimeout(guarda, 8000)
}

// Server standalone: aggiungere una regia su PC in un secondo momento, o tornare alla musica fatta dal server.
async function loadModalita() {
  $('imp-modalita-msg').textContent = ''
  let r = { modalita: null }
  try {
    r = await api('/api/impostazioni/modalita')
  } catch {
    // server che riparte: la scheda resta nascosta
  }
  // con la musica fatta dal server il codice della regia non serve: collegarne una adesso farebbe litigare le due
  $('imp-regia').hidden = r.modalita === 'standalone'
  $('imp-modalita').hidden = !r.modalita
  if (r.modalita) drawModalita(r)
}

function drawModalita(r) {
  const box = $('imp-modalita-box')
  const cambia = (a, domanda, si) => {
    const chiedi = button(a === 'regia' ? 'Aggiungi una regia' : 'Torna alla musica dal server', '', () => {
      const ok = button(si, '', () => passaModalita(a, box), 'primary')
      const no = button('No, lascia stare', '', loadModalita)
      ok.type = no.type = 'button'
      box.replaceChildren(el('p', null, domanda), ok, no)
    })
    chiedi.type = 'button'
    return chiedi
  }
  if (r.modalita === 'standalone') {
    $('imp-modalita-titolo').textContent = 'Aggiungi una regia su PC'
    box.replaceChildren(
      el('p', 'hint', 'Adesso la musica la fa questo server da solo. Se un giorno vuoi un PC con Radio Regia (per esempio in uno studio), passi da qui: eventi, rotazioni, playlist, categorie, registro SIAE e musica passano alla regia. Si può sempre tornare indietro.'),
      el('p', 'hint', 'Prima installa Radio Regia sul PC, così la musica di riserva suona solo per poco.'),
      cambia('regia', 'Da adesso la musica la farà la regia sul PC. Finché non la colleghi, e ogni volta che il PC è spento, il server manda la musica di riserva: canzoni a caso, senza eventi né annunci. Vado avanti?', 'Sì, aggiungi la regia')
    )
    return
  }
  $('imp-modalita-titolo').textContent = 'La musica la fa la regia sul PC'
  const passi = el('ol')
  for (const t of [
    'Sul router apri anche la porta UDP 9000 verso questo server.',
    'Qui sotto premi "Mostra il codice per la regia", copialo e incollalo in Radio Regia sul PC.',
    'La regia ti propone di prendere i dati di questo server: premi "Porta tutto qui".',
    'Quando è arrivata un po\' di musica premi "Passa ad AUTOMATICO" nella regia: da lì la musica in onda è la sua.'
  ]) passi.append(el('li', null, t))
  box.replaceChildren(
    ...(r.daPrendere ? [passi] : [el('p', 'pill ok', '✓ La regia ha preso i dati di questo server')]),
    el('p', 'hint', 'Se la regia non ti serve più, il server può tornare a fare la musica da solo. Riparte dai dati che aveva prima. Se vuoi portargli quelli nuovi della regia, prima di tornare premi "Scarica i dati della regia" qui sotto e tieni il file: poi lo carichi nella stessa pagina.'),
    cambia('standalone', 'Prima chiudi Radio Regia sul PC. La musica torna a farla questo server da solo, con gli eventi e le playlist che aveva prima di aggiungere la regia. Vado avanti?', 'Sì, torna alla musica dal server')
  )
}

async function passaModalita(a, box) {
  box.replaceChildren(el('p', null, a === 'regia' ? 'Metto al sicuro i dati e spengo la musica del server…' : 'Riaccendo la musica del server…'))
  try {
    await api('/api/impostazioni/modalita', { method: 'POST', body: JSON.stringify({ modalita: a }) })
  } catch (e) {
    await loadModalita()
    $('imp-modalita-msg').textContent = e.message
    return
  }
  // il server riparte: si aspetta che risponda nella modalità nuova
  // (per riaccendere il motore può volerci qualche minuto: si rifà con la versione di adesso)
  for (let i = 0; i < 200; i++) {
    await new Promise((ok) => setTimeout(ok, 3000))
    try {
      if ((await api('/api/impostazioni/modalita')).modalita === a) return location.reload()
    } catch {
      // sta ripartendo
    }
  }
  box.replaceChildren(el('p', 'banner error', 'Il server non ha ancora finito. Ricarica la pagina tra qualche minuto; se non cambia niente rilancia installa-server.sh sul server.'))
}
