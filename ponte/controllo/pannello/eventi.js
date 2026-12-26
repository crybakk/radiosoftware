// Pannello remoto: eventi e rotazioni della regia (richiesta del 23/11/2026).
// Tutto passa dalla regia attraverso il ponte: se la regia è scollegata si vede l'ultimo elenco caricato.
// Elenco e prossimi: tutti; esegui ora e cambio rotazione: chi comanda; modifiche: amministratori.
// Gli eventi con un comando esterno si gestiscono solo dalla regia (🔒).
'use strict'

const EV_DAYS = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab']
const EV_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]
const EV_KIND = { '': 'Qualsiasi', music: 'Musica', jingle: 'Jingle', spot: 'Spot', news: 'Notiziario', program: 'Programma' }
const EV_ACTIONS = {
  play: 'Brano',
  random: 'Brano casuale',
  myPlaylist: '★ Playlist tua',
  playlist: 'Playlist da file',
  stream: 'Flusso esterno',
  mode: 'Automatico / manuale',
  clear: 'Svuota coda',
  stop: 'Ferma tutto',
  rotation: 'Regole di rotazione',
  replay: 'Replica di un programma',
  news: 'Notiziario',
  voice: 'Annuncio vocale',
  djMix: 'Mix DJ',
  command: 'Comando esterno'
}
/** Livelli del Mix DJ (come DJ_LEVELS della regia). */
const DJ_LIVELLI = [
  ['conservativo', 'Conservativo'],
  ['morbido', 'Morbido'],
  ['dj', 'DJ'],
  ['remix', 'Remix']
]
let evInfo = null
let evDraft = null
let evTracks = new Map()
let evPrograms = []
/** Puntate pubblicate dei programmi (per scegliere quale mandare in replica), dalla più recente. */
let evEpisodes = []

const evAdmin = () => has('eventi')

$('eventi-btn').addEventListener('click', () => {
  $('menu').hidden = true
  for (const id of ['main', 'users', 'progs', 'stats', 'ann', 'imp']) $(id).hidden = true
  $('eventi').hidden = false
  closeEvForm()
  loadEvents()
  $('ai-card').hidden = !evAdmin()
  loadAi()
})
$('eventi-close').addEventListener('click', () => {
  $('eventi').hidden = true
  $('main').hidden = false
})
// si aggiorna da solo, ma non mentre si modifica un evento
setInterval(() => !$('eventi').hidden && $('ev-form').hidden && loadEvents(true), 30_000)

function evStatus(text) {
  $('ev-status').textContent = text || ''
  $('ev-status').hidden = !text
}

/** Errore della regia più chiaro: una regia vecchia non conosce questi comandi. */
function evError(e) {
  return /comando sconosciuto/.test(e.message) ? 'Aggiorna la regia dello studio: questa versione non gestisce gli eventi da remoto.' : e.message
}

async function evSend(cmd) {
  const info = await send(cmd)
  drawEvents(info)
  return info
}

async function loadEvents(quiet) {
  if (!studio) {
    evStatus('Regia non collegata al ponte: eventi e rotazioni si comandano quando la regia è accesa e collegata.')
    if (!evInfo) drawEvents(null)
    return
  }
  try {
    await evSend({ type: 'events' })
    evStatus('')
  } catch (e) {
    if (!quiet) evStatus(evError(e))
  }
}

/** Evento "una volta sola": valido dal giorno X al giorno X, a un orario preciso. */
function evOneOff(e) {
  if (!e.validFrom || e.validFrom !== e.validTo || e.time.startsWith('*') || e.repeatMinutes > 0) return false
  return e.days.includes(new Date(`${e.validFrom}T12:00:00`).getDay())
}
function evPassed(e) {
  return evOneOff(e) && new Date(`${e.validFrom}T${e.time}:00`) <= new Date()
}
function evToday() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** Giorno di un prossimo evento: niente se è oggi, il giorno della settimana, o la data se è più lontano. */
function evNextDay(d) {
  if (d.toDateString() === new Date().toDateString()) return ''
  return d.getTime() - Date.now() < 6 * 86400000 ? `${EV_DAYS[d.getDay()]} ` : `${d.getDate()}/${d.getMonth() + 1} `
}
function evWhen(e) {
  if (e.time.startsWith('*')) return `ogni ora al minuto ${e.time.slice(2)}`
  if (e.repeatMinutes > 0) return `dalle ${e.time} ogni ${e.repeatMinutes} min${e.untilTime ? ` fino alle ${e.untilTime}` : ''}`
  return `alle ${e.time}`
}
function evDaysText(days) {
  if (days.length === 7) return 'tutti i giorni'
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return 'lun-ven'
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'weekend'
  return EV_DAY_ORDER.filter((d) => days.includes(d)).map((d) => EV_DAYS[d]).join(' ')
}
function evDate(iso) {
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}
function evProfileText(p) {
  const parts = [p.name || 'profilo senza nome']
  if (p.genres.length) parts.push(`generi: ${p.genres.join(', ')}`)
  if (p.yearFrom || p.yearTo) parts.push(`anni ${p.yearFrom ?? '…'}-${p.yearTo ?? '…'}`)
  if (p.energyMin != null || p.energyMax != null) parts.push(`energia ${p.energyMin ?? 1}-${p.energyMax ?? 10}`)
  return parts.join(' · ')
}
function evTrackText(id) {
  const t = evTracks.get(id)
  return t ? `${t.artist ? `${t.artist} – ` : ''}${t.title}` : id ? 'brano non trovato' : 'nessun brano scelto'
}

function evActionText(a) {
  switch (a.type) {
    case 'play':
      return evTrackText(a.trackId)
    case 'random':
      return [EV_KIND[a.kind] || 'qualsiasi', a.genre && `genere "${a.genre}"`, a.folder && `da ${a.folder}`].filter(Boolean).join(', ')
    case 'playlist':
      return `${a.path} (${a.placement === 'front' ? 'subito' : a.placement === 'append' ? 'in fondo alla coda' : 'sostituisce la coda'})`
    case 'myPlaylist':
      return `«${a.name || 'senza nome'}» (${a.placement === 'front' ? 'subito' : a.placement === 'append' ? 'in fondo alla coda' : 'sostituisce la coda'})`
    case 'stream':
      return `${a.title || a.url} per ${a.minutes} min`
    case 'mode':
      return a.mode === 'auto' ? 'passa in automatico' : 'passa in manuale'
    case 'clear':
      return 'svuota la coda'
    case 'stop':
      return 'ferma tutto'
    case 'rotation':
      return a.profile ? `profilo "${a.profile.name || 'senza nome'}"` : 'torna alla rotazione normale'
    case 'command':
      return 'si vede e si cambia solo in regia'
    case 'replay':
      return !a.programId
        ? 'nessun programma scelto'
        : a.episodeId
          ? `puntata "${a.episodeTitle || a.episodeId}" di "${a.title || a.programId}"`
          : `ultima puntata di "${a.title || a.programId}"`
    case 'news':
      return a.sourceId ? `ultima edizione di "${a.title || a.sourceId}"` : 'nessuna fonte scelta'
    case 'voice':
      return `"${a.text.length > 80 ? `${a.text.slice(0, 77)}…` : a.text}"`
    case 'djMix':
      return a.on ? `acceso${a.level ? ` (${DJ_LIVELLI.find(([id]) => id === a.level)?.[1] ?? a.level})` : ''}` : 'spento'
    default:
      return ''
  }
}

function drawEvents(info) {
  if (info) {
    evInfo = info
    for (const t of info.tracks) evTracks.set(t.id, t)
    $('ev-genres').replaceChildren(...info.genres.map((g) => Object.assign(el('option'), { value: g })))
  }
  const ctl = canCommand() && studio
  const admin = evAdmin() && studio
  $('ev-new').hidden = !evAdmin()
  $('ev-new').disabled = !admin
  // rotazione
  const i = evInfo
  $('ev-rot-now').replaceChildren()
  if (i) {
    $('ev-rot-now').append(el('b', null, 'Attiva: '), i.rotation ? evProfileText(i.rotation) : 'rotazione normale (tutta la musica)')
    $('ev-rot-now').append(el('div', 'hint', `Stesso artista non prima di ${i.rules.artistSeparationMinutes} min · stesso brano non prima di ${i.rules.titleSeparationMinutes} min · ${i.rules.jingleEvery > 0 ? `un jingle ogni ${i.rules.jingleEvery} brani` : 'niente jingle automatici'} · Mix DJ ${i.djMix ? 'acceso' : 'spento'}`))
  }
  const sel = $('ev-rot-select')
  // l'elenco si rilegge ogni 30 secondi: la rotazione appena scelta non deve tornare da sola alla prima
  const scelta = sel.selectedOptions[0]?.textContent
  const profili = (i?.profiles ?? []).map((p) => p.name || 'senza nome')
  seCambia('rotazioni', profili, () => {
    sel.replaceChildren(...profili.map((nome, n) => Object.assign(el('option', null, nome), { value: String(n) })))
    if (profili.includes(scelta)) sel.value = String(profili.indexOf(scelta))
  })
  $('ev-rot-pick').hidden = !canCommand()
  sel.disabled = $('ev-rot-apply').disabled = !ctl || !i?.profiles.length
  $('ev-rot-normal').disabled = !ctl || !i?.rotation
  $('ev-rules-box').hidden = !evAdmin()
  if (i && document.activeElement?.form !== $('ev-rules')) {
    for (const k of ['artistSeparationMinutes', 'titleSeparationMinutes', 'jingleEvery']) $('ev-rules')[k].value = i.rules[k]
  }
  // prossimi
  const byId = new Map((i?.events ?? []).map((e) => [e.id, e]))
  $('ev-next').replaceChildren(
    ...(i?.next.length
      ? i.next.map((n) => {
          const d = new Date(n.at)
          const li = el('li')
          li.append(el('span', 't-eta', `${evNextDay(d)}${hhmm(n.at)}`), el('span', 't-main', byId.get(n.id)?.label || ''))
          return li
        })
      : [el('li', 'hint', i ? 'Nessun evento in programma nei prossimi giorni.' : '')])
  )
  // elenco
  $('ev-list').replaceChildren(
    ...(i?.events.length ? i.events.map((e) => evRow(e, ctl, admin)) : [el('li', 'hint', i ? 'Nessun evento. Creane uno con "+ Nuovo evento" (amministratori).' : '')])
  )
}

function evRow(e, ctl, admin) {
  const li = el('li', `ev-item${e.enabled ? '' : ' off'}`)
  const head = el('div', 'ev-head')
  head.append(el('span', 'ev-when mono', evWhen(e)), el('b', 'ev-name', `${e.locked ? '🔒 ' : ''}${e.label || '(senza nome)'}`))
  const sub = []
  if (evOneOff(e)) {
    sub.push(`solo il ${evDate(e.validFrom)}`)
    if (evPassed(e)) sub.push('già passato')
  } else {
    sub.push(evDaysText(e.days))
    if (e.validFrom) sub.push(`dal ${evDate(e.validFrom)}`)
    if (e.validTo) sub.push(`al ${evDate(e.validTo)}`)
  }
  sub.push(e.mode === 'hard' ? 'parte subito' : e.toleranceSeconds > 0 ? `dopo il brano (max ${e.toleranceSeconds} s)` : 'dopo il brano')
  if (!e.enabled) sub.push('SPENTO')
  const ol = el('ol', 'action-summary')
  for (const a of e.actions) {
    const x = el('li')
    x.append(el('b', null, `${EV_ACTIONS[a.type] || a.type}: `), evActionText(a))
    ol.append(x)
  }
  li.append(head, el('div', 'hint', sub.join(' · ')), ol)
  if (e.locked) {
    li.append(el('div', 'hint', 'Lancia un comando sul PC di regia: per sicurezza si gestisce solo dalla regia.'))
    return li
  }
  const row = el('div', 'row')
  if (canCommand()) {
    const run = button('▶ Esegui ora', 'Esegue subito le azioni in regia', async () => {
      if (!confirm(`Eseguire subito l'evento "${e.label || evWhen(e)}"? Le azioni partono adesso in regia.`)) return
      try {
        await evSend({ type: 'eventRun', id: e.id })
        notice(`Eseguito: ${e.label || evWhen(e)}`)
      } catch (err) {
        notice(evError(err))
      }
    }, 'small')
    run.disabled = !ctl
    row.append(run)
  }
  if (evAdmin()) {
    const toggle = button(e.enabled ? '⏸ Spegni' : '✅ Accendi', null, () => evSend({ type: 'eventEnable', id: e.id, on: !e.enabled }).catch((err) => notice(evError(err))), 'small')
    const edit = button('Modifica', null, () => openEvForm(structuredClone(e)), 'small')
    const dup = button('Duplica', null, () => {
      const { id: _id, locked: _l, ...copy } = structuredClone(e)
      openEvForm({ ...copy, label: `${copy.label} (copia)` })
    }, 'small')
    const del = button('Elimina', null, async () => {
      if (!confirm(`Eliminare l'evento "${e.label || evWhen(e)}"?`)) return
      evSend({ type: 'eventDelete', id: e.id }).catch((err) => notice(evError(err)))
    }, 'small danger')
    for (const b of [toggle, edit, dup, del]) b.disabled = !admin
    row.append(toggle, edit, dup, del)
  }
  if (row.childElementCount) li.append(row)
  return li
}

// ---------- rotazione ----------

$('ev-rot-apply').addEventListener('click', async () => {
  const p = evInfo?.profiles[Number($('ev-rot-select').value)]
  if (!p) return
  try {
    await evSend({ type: 'rotationSet', profile: p })
    notice(`Rotazione: ${p.name || 'senza nome'}`)
  } catch (e) {
    notice(evError(e))
  }
})
$('ev-rot-normal').addEventListener('click', () => evSend({ type: 'rotationSet', profile: null }).catch((e) => notice(evError(e))))
$('ev-rules').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const f = ev.target
  try {
    await evSend({
      type: 'rotationRules',
      rules: { artistSeparationMinutes: Number(f.artistSeparationMinutes.value), titleSeparationMinutes: Number(f.titleSeparationMinutes.value), jingleEvery: Number(f.jingleEvery.value) }
    })
    notice('Regole salvate in regia')
  } catch (e) {
    notice(evError(e))
  }
})

// ---------- modifica di un evento ----------

function evNewAction(type) {
  switch (type) {
    case 'play':
      return { type, trackId: 0 }
    case 'random':
      return { type, kind: 'jingle', folder: '', genre: '' }
    case 'playlist':
      return { type, path: '', placement: 'front' }
    case 'myPlaylist': {
      // già scelta la prima playlist (di solito "Preferiti")
      const p = (evInfo?.playlists ?? [])[0]
      return { type, playlistId: p ? p.id : 0, name: p ? p.name : '', placement: 'front' }
    }
    case 'stream':
      return { type, url: '', minutes: 60, title: '' }
    case 'mode':
      return { type, mode: 'auto' }
    case 'rotation':
      return { type, profile: { name: '', genres: [], yearFrom: null, yearTo: null, artistSeparationMinutes: null, jingleEvery: null, energyMin: null, energyMax: null } }
    case 'replay':
      return { type, programId: '', title: '' }
    case 'news':
      return { type, sourceId: '', title: '' }
    case 'voice':
      return { type, text: 'Sono le {ora}. Avete ascoltato {brano} di {artista}.' }
    case 'djMix':
      return { type, on: true }
    default:
      return { type }
  }
}

$('ev-add-type').replaceChildren(
  ...Object.entries(EV_ACTIONS)
    .filter(([k]) => k !== 'command')
    .map(([k, v]) => Object.assign(el('option', null, v), { value: k }))
)
$('ev-add').addEventListener('click', () => {
  evDraft.actions.push(evNewAction($('ev-add-type').value))
  drawEvActions()
})
$('ev-new').addEventListener('click', () =>
  openEvForm({ label: '', time: '', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null, mode: 'soft', toleranceSeconds: 0, actions: [], enabled: true })
)
$('ev-cancel').addEventListener('click', closeEvForm)

function closeEvForm() {
  evDraft = null
  $('ev-form').hidden = true
}

async function openEvForm(d) {
  evDraft = d
  const f = $('ev-form')
  $('ev-form-title').textContent = d.id ? 'Modifica evento' : 'Nuovo evento'
  $('ev-form-error').hidden = true
  f.label.value = d.label
  const hourly = d.time.startsWith('*')
  f.repeat.value = hourly ? 'hourly' : d.repeatMinutes > 0 ? 'every' : evOneOff(d) ? 'single' : 'once'
  f.time.value = hourly ? '' : d.time
  f.minute.value = hourly ? Number(d.time.slice(2)) : 0
  f.repeatMinutes.value = d.repeatMinutes > 0 ? d.repeatMinutes : 30
  f.untilTime.value = d.untilTime || ''
  // la data unica sta nel suo campo: se si passa a un evento che si ripete non deve restare come limite
  const single = f.repeat.value === 'single'
  f.singleDate.value = single ? d.validFrom : evToday()
  f.validFrom.value = single ? '' : d.validFrom || ''
  f.validTo.value = single ? '' : d.validTo || ''
  f.mode.value = d.mode
  f.toleranceSeconds.value = d.toleranceSeconds
  f.enabled.checked = d.enabled
  $('ev-days').replaceChildren(
    ...EV_DAY_ORDER.map((n) => {
      const l = el('label', 'check')
      const c = Object.assign(el('input'), { type: 'checkbox', value: String(n), checked: d.days.includes(n) })
      l.append(c, EV_DAYS[n])
      return l
    })
  )
  evShowWhen()
  f.hidden = false
  drawEvActions()
  f.scrollIntoView({ behavior: 'smooth', block: 'start' })
  // programmi del server, per le repliche
  if (d.actions.some((a) => a.type === 'replay') || !evPrograms.length) {
    api('/api/programmi')
      .then((s) => {
        evPrograms = s.programs
        evEpisodes = (s.episodes || []).filter((e) => e.status === 'pubblicata').sort((x, y) => y.recordedFrom - x.recordedFrom)
        if (evDraft === d) drawEvActions()
      })
      .catch(() => {})
  }
}

function evShowWhen() {
  const f = $('ev-form')
  const r = f.repeat.value
  f.querySelector('.ev-time').hidden = r === 'hourly'
  f.querySelector('.ev-minute').hidden = r !== 'hourly'
  for (const x of f.querySelectorAll('.ev-every')) x.hidden = r !== 'every'
  for (const x of f.querySelectorAll('.ev-single')) x.hidden = r !== 'single'
  for (const x of f.querySelectorAll('.ev-giorni')) x.hidden = r === 'single'
  f.querySelector('.ev-tol').hidden = f.mode.value !== 'soft'
}
$('ev-form').repeat.addEventListener('change', evShowWhen)
$('ev-form').mode.addEventListener('change', evShowWhen)

/** Campo collegato a una proprietà dell'azione. */
function evField(label, input, set) {
  const l = el('label', null, label)
  input.addEventListener(input.tagName === 'SELECT' || input.type === 'checkbox' ? 'change' : 'input', () => set(input))
  l.append(input)
  return l
}
function evInput(value, attrs = {}) {
  // "list" (suggerimenti) si imposta solo come attributo
  const { list, ...rest } = attrs
  const i = Object.assign(el('input'), rest, { value: value ?? '' })
  if (list) i.setAttribute('list', list)
  return i
}
function evSelect(options, value) {
  const s = el('select')
  s.replaceChildren(...options.map(([v, t]) => Object.assign(el('option', null, t), { value: v })))
  s.value = value
  return s
}
const evDay = (ms) => new Date(ms).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const evNum = (v) => (v === '' || v == null ? null : Number(v))

function drawEvActions() {
  const list = $('ev-actions')
  list.replaceChildren(
    ...evDraft.actions.map((a, n) => {
      const li = el('li', 'ev-action')
      const head = el('div', 'row')
      head.append(el('b', null, EV_ACTIONS[a.type] || a.type), el('span', 'spacer'))
      const move = (delta) => {
        const to = n + delta
        if (to < 0 || to >= evDraft.actions.length) return
        ;[evDraft.actions[n], evDraft.actions[to]] = [evDraft.actions[to], evDraft.actions[n]]
        drawEvActions()
      }
      head.append(
        button('↑', 'Sposta su', () => move(-1), 'small ghost'),
        button('↓', 'Sposta giù', () => move(1), 'small ghost'),
        button('✕', 'Togli', () => {
          evDraft.actions.splice(n, 1)
          drawEvActions()
        }, 'small ghost')
      )
      li.append(head, ...evActionFields(a))
      return li
    })
  )
  if (!evDraft.actions.length) list.append(el('li', 'hint', 'Nessuna azione: aggiungine almeno una.'))
}

function evActionFields(a) {
  switch (a.type) {
    case 'play': {
      const chosen = el('div', 'hint', evTrackText(a.trackId))
      const q = evInput('', { placeholder: 'Cerca titolo o artista nella libreria della regia' })
      const results = el('ul', 'list')
      const go = button('Cerca', null, async () => {
        try {
          const found = await send({ type: 'search', q: q.value })
          results.replaceChildren(
            ...found.slice(0, 20).map((t) => {
              const li = el('li')
              li.append(el('span', 't-main', `${t.artist ? `${t.artist} – ` : ''}${t.title}`), button('Scegli', null, () => {
                evTracks.set(t.id, t)
                a.trackId = t.id
                chosen.textContent = evTrackText(t.id)
                results.replaceChildren()
              }, 'small'))
              return li
            })
          )
          if (!found.length) results.replaceChildren(el('li', 'hint', 'Nessun brano trovato'))
        } catch (e) {
          notice(evError(e))
        }
      }, 'small')
      q.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), go.click()))
      const row = el('div', 'row')
      row.append(q, go)
      return [chosen, row, results]
    }
    case 'random':
      return [
        evField('Tipo', evSelect(Object.entries(EV_KIND), a.kind), (i) => (a.kind = i.value)),
        evField('Genere o categoria (vuoto = qualsiasi)', evInput(a.genre, { list: 'ev-genres' }), (i) => (a.genre = i.value)),
        evField('Cartella sul PC di regia (vuoto = tutta la libreria)', evInput(a.folder), (i) => (a.folder = i.value))
      ]
    case 'myPlaylist': {
      const lists = evInfo?.playlists ?? []
      const opts = [['', lists.length ? '— scegli —' : 'nessuna playlist: aggiorna la regia'], ...lists.map((p) => [String(p.id), `★ ${p.name} (${p.count} brani)`])]
      if (a.playlistId && !lists.some((p) => p.id === a.playlistId)) opts.push([String(a.playlistId), `${a.name || 'playlist'} (cancellata)`])
      return [
        evField('Quale playlist (le tue playlist della regia)', evSelect(opts, a.playlistId ? String(a.playlistId) : ''), (i) => {
          a.playlistId = Number(i.value) || 0
          a.name = (lists.find((p) => p.id === a.playlistId) || {}).name || ''
        }),
        evField('Dove', evSelect([['front', 'Subito'], ['append', 'In fondo alla coda'], ['replace', 'Sostituisce la coda']], a.placement), (i) => (a.placement = i.value))
      ]
    }
    case 'playlist':
      return [
        evField('File della playlist o cartella sul PC di regia', evInput(a.path, { placeholder: 'C:\\Musica\\sigle.m3u' }), (i) => (a.path = i.value)),
        evField('Dove', evSelect([['front', 'Subito'], ['append', 'In fondo alla coda'], ['replace', 'Sostituisce la coda']], a.placement), (i) => (a.placement = i.value))
      ]
    case 'stream':
      return [
        evField('Indirizzo (http:// o https://)', evInput(a.url, { type: 'url' }), (i) => (a.url = i.value)),
        evField('Per quanti minuti', evInput(a.minutes, { type: 'number', min: 1, max: 1440 }), (i) => (a.minutes = Number(i.value))),
        evField('Titolo', evInput(a.title), (i) => (a.title = i.value))
      ]
    case 'mode':
      return [evField('Modalità', evSelect([['auto', 'Automatico'], ['manual', 'Manuale']], a.mode), (i) => (a.mode = i.value))]
    case 'djMix':
      return [
        evField('Mix DJ', evSelect([['1', 'Acceso'], ['0', 'Spento']], a.on ? '1' : '0'), (i) => {
          a.on = i.value === '1'
          if (!a.on) delete a.level
        }),
        evField('Livello (se acceso)', evSelect([['', 'Quello delle impostazioni della regia'], ...DJ_LIVELLI], a.level ?? ''), (i) => {
          if (i.value && a.on) a.level = i.value
          else delete a.level
        })
      ]
    case 'voice':
      return [evField('Testo ({ora}, {brano}, {artista}, {radio}…)', Object.assign(el('textarea'), { value: a.text, rows: 2, maxLength: 3000 }), (i) => (a.text = i.value))]
    case 'news': {
      const opts = [['', '— scegli —'], ...(evInfo?.news ?? []).map((n) => [n.id, n.name])]
      return [
        evField('Fonte (impostazioni della regia → Notiziari)', evSelect(opts, a.sourceId), (i) => {
          a.sourceId = i.value
          a.title = i.selectedOptions[0]?.textContent || ''
        })
      ]
    }
    case 'replay': {
      const opts = [['', '— scegli —'], ...evPrograms.map((p) => [p.id, p.title])]
      if (a.programId && !evPrograms.some((p) => p.id === a.programId)) opts.push([a.programId, a.title || a.programId])
      const fields = [
        evField('Programma', evSelect(opts, a.programId), (i) => {
          a.programId = i.value
          a.title = i.selectedOptions[0]?.textContent || ''
          // cambiando programma si torna all'ultima puntata
          delete a.episodeId
          delete a.episodeTitle
          drawEvActions()
        })
      ]
      if (a.programId) {
        const eps = evEpisodes.filter((e) => e.programId === a.programId)
        const epOpts = [['', "L'ultima pubblicata (consigliato)"], ...eps.map((e) => [e.id, `${e.title} · ${evDay(e.recordedFrom)}`])]
        if (a.episodeId && !eps.some((e) => e.id === a.episodeId)) epOpts.push([a.episodeId, `${a.episodeTitle || a.episodeId} (non più pubblicata)`])
        fields.push(
          evField('Puntata', evSelect(epOpts, a.episodeId || ''), (i) => {
            const e = eps.find((x) => x.id === i.value)
            if (e) Object.assign(a, { episodeId: e.id, episodeTitle: e.title })
            else {
              delete a.episodeId
              delete a.episodeTitle
            }
            drawEvActions()
          })
        )
        fields.push(
          el(
            'p',
            'hint',
            a.episodeId
              ? 'Va in onda sempre questa puntata. Se viene ritirata o eliminata, la replica non parte.'
              : eps.length
                ? `Adesso andrebbe in onda: ${eps[0].title}. Quando esce una puntata nuova va in onda quella.`
                : 'Questo programma non ha ancora puntate pubblicate.'
          )
        )
      }
      return fields
    }
    case 'rotation': {
      const box = el('div', 'ev-profile')
      const normal = Object.assign(el('input'), { type: 'checkbox', checked: !a.profile })
      const l = el('label', 'check')
      l.append(normal, 'Torna alla rotazione normale (tutta la musica)')
      const fields = el('div', 'ev-profile-fields')
      const drawProfile = () => {
        fields.hidden = !a.profile
        if (!a.profile) return fields.replaceChildren()
        const p = a.profile
        fields.replaceChildren(
          evField('Nome', evInput(p.name, { placeholder: 'Es. Musica tranquilla' }), (i) => (p.name = i.value)),
          evField('Generi o categorie (separati da virgola, vuoto = tutti)', evInput(p.genres.join(', '), { list: 'ev-genres' }), (i) => (p.genres = i.value.split(',').map((g) => g.trim()).filter(Boolean))),
          evField('Anni dal', evInput(p.yearFrom, { type: 'number', min: 1900, max: 2100 }), (i) => (p.yearFrom = evNum(i.value))),
          evField('Anni al', evInput(p.yearTo, { type: 'number', min: 1900, max: 2100 }), (i) => (p.yearTo = evNum(i.value))),
          evField('Energia da (1-10)', evInput(p.energyMin, { type: 'number', min: 1, max: 10 }), (i) => (p.energyMin = evNum(i.value))),
          evField('Energia a (1-10)', evInput(p.energyMax, { type: 'number', min: 1, max: 10 }), (i) => (p.energyMax = evNum(i.value))),
          evField('Stesso artista non prima di (minuti, vuoto = regola generale)', evInput(p.artistSeparationMinutes, { type: 'number', min: 0, max: 1440 }), (i) => (p.artistSeparationMinutes = evNum(i.value))),
          evField('Un jingle ogni quanti brani (vuoto = regola generale)', evInput(p.jingleEvery, { type: 'number', min: 0, max: 50 }), (i) => (p.jingleEvery = evNum(i.value)))
        )
      }
      normal.addEventListener('change', () => {
        a.profile = normal.checked ? null : evNewAction('rotation').profile
        drawProfile()
      })
      drawProfile()
      box.append(l, fields)
      return [box]
    }
    default:
      return []
  }
}

$('ev-form').addEventListener('submit', (ev) => {
  ev.preventDefault()
  void salvaEvento(ev.target)
})
const salvaEvento = unaAllaVolta(async (f) => {
  const r = f.repeat.value
  const d = evDraft
  if (!d) return
  d.label = f.label.value.trim()
  if (r === 'hourly') {
    d.time = `*:${String(Math.max(0, Math.min(59, Number(f.minute.value) || 0))).padStart(2, '0')}`
    d.repeatMinutes = 0
    d.untilTime = null
  } else {
    d.time = f.time.value
    d.repeatMinutes = r === 'every' ? Number(f.repeatMinutes.value) || 0 : 0
    d.untilTime = r === 'every' && f.untilTime.value ? f.untilTime.value : null
  }
  d.days = [...$('ev-days').querySelectorAll('input:checked')].map((c) => Number(c.value))
  d.validFrom = f.validFrom.value || null
  d.validTo = f.validTo.value || null
  if (r === 'single') {
    d.days = [0, 1, 2, 3, 4, 5, 6]
    d.validFrom = d.validTo = f.singleDate.value || null
  }
  d.mode = f.mode.value
  d.toleranceSeconds = Number(f.toleranceSeconds.value) || 0
  d.enabled = f.enabled.checked
  const err =
    r === 'single' && !d.validFrom
      ? 'Scegli il giorno in cui deve partire'
      : r === 'single' && d.enabled && d.time && evPassed(d)
        ? 'Questo giorno e orario sono già passati: scegline di nuovi'
        : ''
  if (err) {
    $('ev-form-error').textContent = err
    $('ev-form-error').hidden = false
    return
  }
  try {
    await evSend({ type: 'eventSave', event: d })
    closeEvForm()
    notice('Evento salvato in regia')
  } catch (e) {
    $('ev-form-error').textContent = evError(e)
    $('ev-form-error').hidden = false
  }
})

// ---------- rotazioni con l'AI della regia ----------

let aiInfo = null
let aiPlan = null
let aiTimer = null

async function loadAi(quiet) {
  if (!evAdmin() || !studio) return
  try {
    drawAi(await send({ type: 'aiStatus' }))
  } catch (e) {
    if (!quiet) $('ai-status').textContent = evError(e)
    // mentre l'AI lavora, un errore passeggero non deve fermare il controllo (lo stato restava "in corso")
    else if (aiInfo?.job?.state === 'in_corso') {
      clearTimeout(aiTimer)
      aiTimer = setTimeout(() => !$('eventi').hidden && loadAi(true), 3000)
    }
  }
}

function drawAi(info) {
  aiInfo = info
  const j = info.job
  if (document.activeElement !== $('ai-text') && !$('ai-text').value) $('ai-text').value = info.description || ''
  const running = j.state === 'in_corso'
  $('ai-go').disabled = running || !info.installed || !studio
  $('ai-export').disabled = running || !studio
  $('ai-import').disabled = running || !studio
  $('ai-cancel').hidden = !(running || j.state === 'pronto' || j.state === 'errore')
  $('ai-badge').textContent = info.installed ? info.modelName : ''
  let st = ''
  // server standalone: niente AI locale, solo il file per Claude
  $('ai-go').hidden = !info.modelName
  $('ai-claude').textContent = info.modelName ? 'Oppure fallo preparare a Claude in chat:' : 'Fallo preparare a Claude in chat:'
  if (!info.modelName && j.state !== 'pronto' && j.state !== 'errore') st = 'Premi "Esporta per Claude", dai il file a Claude in chat e poi carica qui la sua risposta con "Importa piano".'
  else if (info.modelName && !info.installed) st = "Il modello dell'AI non è ancora nella regia: scaricalo dalla regia (Eventi → Rotazioni con l'AI, circa 2,5 GB). Dopo si usa anche da qui."
  else if (running) st = `⏳ L'AI della regia sta preparando le fasce (chiesto da ${j.by || '?'} alle ${hhmm(j.startedAt)}). Su un PC lento può volerci qualche minuto: puoi chiudere la pagina, il risultato resta qui.`
  else if (j.state === 'errore') st = `Non riuscito: ${j.error}`
  else if (j.state === 'pronto') st = `Pronto${j.result.seconds ? ` in ${j.result.seconds} s` : ''}: controlla le fasce e crea gli eventi.`
  $('ai-status').textContent = st
  clearTimeout(aiTimer)
  if (running) aiTimer = setTimeout(() => !$('eventi').hidden && loadAi(true), 3000)
  // non si ridisegna mentre si sta correggendo una fascia
  const editing = $('ai-slots').contains(document.activeElement)
  if (j.state === 'pronto' && j.result && !editing) {
    aiPlan = structuredClone(j.result.plan)
    drawAiResult(j.result)
  }
  $('ai-result').hidden = j.state !== 'pronto'
}

function drawAiResult(r) {
  $('ai-warn').replaceChildren(...r.warnings.map((w) => el('li', 'hint', `⚠ ${w}`)))
  $('ai-slots').replaceChildren(
    ...aiPlan.slots.map((s, n) => {
      const li = el('li', 'ev-action')
      const head = el('div', 'row')
      const count = r.counts[n]
      head.append(el('b', null, s.name), el('span', 'spacer'), el('span', count < 30 ? 'error' : 'hint', `${count ?? '?'} brani su ${r.music}`))
      head.append(button('✕', 'Togli la fascia', () => {
        aiPlan.slots.splice(n, 1)
        drawAiResult({ ...r, counts: r.counts.filter((_, i) => i !== n) })
      }, 'small ghost'))
      const days = el('div', 'ev-days')
      for (const d of EV_DAY_ORDER) {
        const l = el('label', 'check')
        const c = Object.assign(el('input'), { type: 'checkbox', checked: s.days.includes(d) })
        c.addEventListener('change', () => (s.days = EV_DAY_ORDER.filter((x) => (x === d ? c.checked : s.days.includes(x)))))
        l.append(c, EV_DAYS[d])
        days.append(l)
      }
      const fields = el('div', 'ev-profile-fields')
      fields.append(
        evField('Nome', evInput(s.name, { maxLength: 40 }), (i) => (s.name = i.value)),
        evField('Dalle', evInput(s.start, { type: 'time' }), (i) => (s.start = i.value)),
        evField('Alle (prima dell\'inizio = passa la mezzanotte)', evInput(s.end, { type: 'time' }), (i) => (s.end = i.value)),
        evField('Generi (separati da virgola)', evInput(s.genres.join(', '), { list: 'ev-genres' }), (i) => (s.genres = i.value.split(',').map((g) => g.trim()).filter(Boolean))),
        evField('Anni dal', evInput(s.yearFrom, { type: 'number', min: 1900, max: 2100 }), (i) => (s.yearFrom = evNum(i.value))),
        evField('Anni al', evInput(s.yearTo, { type: 'number', min: 1900, max: 2100 }), (i) => (s.yearTo = evNum(i.value))),
        evField('Energia da (1-10)', evInput(s.energyMin, { type: 'number', min: 1, max: 10 }), (i) => (s.energyMin = evNum(i.value))),
        evField('Energia a (1-10)', evInput(s.energyMax, { type: 'number', min: 1, max: 10 }), (i) => (s.energyMax = evNum(i.value))),
        evField('Un jingle ogni quanti brani (vuoto = regola generale)', evInput(s.jingleEvery, { type: 'number', min: 0, max: 50 }), (i) => (s.jingleEvery = evNum(i.value))),
        evField('Mix DJ nella fascia', evSelect([['', 'Come adesso'], ...DJ_LIVELLI], s.mixLevel ?? ''), (i) => (s.mixLevel = i.value || null))
      )
      li.append(head, days, fields)
      return li
    })
  )
  if (!aiPlan.slots.length) $('ai-slots').append(el('li', 'hint', 'Nessuna fascia.'))
  // annunci con la voce (solo dai piani di Claude): elenco con ✕ per toglierli
  const ann = aiPlan.announcements ?? []
  $('ai-annunci').replaceChildren(
    ...(ann.length ? [el('li', 'hint', 'Annunci con la voce:')] : []),
    ...ann.map((a, n) => {
      const li = el('li', 'row')
      const quando = a.everyMinutes > 0 ? `dalle ${a.start} alle ${a.end}, ogni ${a.everyMinutes} minuti` : `alle ${a.start}`
      const giorni = a.days.length === 7 ? 'tutti i giorni' : EV_DAY_ORDER.filter((d) => a.days.includes(d)).map((d) => EV_DAYS[d]).join(', ')
      li.append(el('span', null, `🔊 ${a.name} · ${giorni} · ${quando} · «${a.text}»`), el('span', 'spacer'))
      li.append(button('✕', "Togli l'annuncio", () => {
        aiPlan.announcements.splice(n, 1)
        drawAiResult(r)
      }, 'small ghost'))
      return li
    })
  )
}

$('ai-go').addEventListener('click', async () => {
  try {
    drawAi(await send({ type: 'aiGenerate', description: $('ai-text').value }))
  } catch (e) {
    $('ai-status').textContent = evError(e)
  }
})
$('ai-cancel').addEventListener('click', () => send({ type: 'aiCancel' }).then(drawAi, (e) => notice(evError(e))))
$('ai-recalc').addEventListener('click', async () => {
  try {
    document.activeElement?.blur()
    drawAi(await send({ type: 'aiPreview', plan: aiPlan }))
  } catch (e) {
    notice(evError(e))
  }
})
$('ai-apply').addEventListener('click', async () => {
  const nAnn = aiPlan?.announcements?.length ?? 0
  if (!aiPlan?.slots.length && !nAnn) return
  const cosa = [aiPlan.slots.length ? `${aiPlan.slots.length} ${aiPlan.slots.length === 1 ? 'fascia' : 'fasce'}` : '', nAnn ? `${nAnn} ${nAnn === 1 ? 'annuncio' : 'annunci'}` : ''].filter(Boolean).join(' e ')
  if (!confirm(`Creare gli eventi per ${cosa}?`)) return
  try {
    await evSend({ type: 'aiApply', plan: aiPlan, replace: $('ai-replace').checked })
    notice('Eventi creati in regia')
    loadAi(true)
  } catch (e) {
    notice(evError(e))
  }
})

// ---------- piano preparato da Claude in chat (file .md), come in regia ----------

/** Il piano dalla risposta di Claude: JSON puro, oppure un testo con dentro un blocco ```json o un oggetto {…}. */
function aiParsePlan(text) {
  const tries = [text.trim()]
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) tries.push(m[1].trim())
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1))
  for (const t of tries) {
    try {
      const v = JSON.parse(t)
      if (v && typeof v === 'object' && Array.isArray(v.slots)) {
        // solo i campi delle fasce (la regia ricontrolla comunque tutto)
        const keys = ['name', 'days', 'start', 'end', 'genres', 'yearFrom', 'yearTo', 'artistSeparationMinutes', 'jingleEvery', 'energyMin', 'energyMax', 'mixLevel']
        const pick = (o, ks) => Object.fromEntries(ks.filter((k) => o && k in o).map((k) => [k, o[k]]))
        const plan = { slots: v.slots.slice(0, 30).map((s) => pick(s, keys)) }
        // annunci con la voce (facoltativi): li ricontrolla la regia
        if (Array.isArray(v.announcements)) plan.announcements = v.announcements.slice(0, 20).map((x) => pick(x, ['name', 'days', 'start', 'end', 'everyMinutes', 'text']))
        return plan
      }
    } catch {
      // prova il prossimo
    }
  }
  throw new Error('Nel file non c\'è un piano valido: serve la risposta di Claude con il blocco JSON con "slots".')
}

$('ai-export').addEventListener('click', async () => {
  try {
    const r = await send({ type: 'aiExport', description: $('ai-text').value })
    const url = URL.createObjectURL(new Blob([r.text], { type: 'text/markdown;charset=utf-8' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: r.name })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    $('ai-status').textContent = `File scaricato: ${r.name}. Mandalo a Claude in chat; poi salva la sua risposta in un file e premi "Importa piano".`
  } catch (e) {
    $('ai-status').textContent = /comando sconosciuto/.test(e.message) ? 'Aggiorna la regia dello studio per esportare il file per Claude.' : evError(e)
  }
})
$('ai-import').addEventListener('click', () => {
  $('ai-import-file').value = ''
  $('ai-import-file').click()
})
$('ai-import-file').addEventListener('change', async () => {
  const f = $('ai-import-file').files[0]
  if (!f) return
  try {
    if (f.size > 2_000_000) throw new Error('File troppo grande: serve solo la risposta di Claude.')
    const plan = aiParsePlan(await f.text())
    // un piano nuovo: si toglie quello di prima, così non resta il tempo della generazione
    if (aiInfo && (aiInfo.job.state === 'pronto' || aiInfo.job.state === 'errore')) await send({ type: 'aiCancel' })
    drawAi(await send({ type: 'aiPreview', plan }))
    notice('Piano importato: controlla le fasce e crea gli eventi')
  } catch (e) {
    $('ai-status').textContent = evError(e)
  }
})
