import { useState } from 'react'
import type { PonteBackup } from '../../core/ponteClient'
import type { PonteStatus } from '../../main/ponte'
import { cleanError } from './errori'

const api = window.radio

function sizeMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Backup del database sul server: farne uno adesso, elenco e ripristino (regia e pagina Musica dello standalone). */
export function BackupSection({ st }: { st: PonteStatus | null }) {
  const web = !!api.web
  const [backups, setBackups] = useState<PonteBackup[] | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)

  const run = async (fn: () => Promise<string | void>): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      const text = await fn()
      if (text) setMsg({ kind: 'ok', text })
    } catch (e) {
      setMsg({ kind: 'error', text: cleanError(e) })
    } finally {
      setBusy(false)
    }
  }

  const ripristina = async (nome: string): Promise<string | void> => {
    await api.ponteRestore(nome)
    setConfirm(null)
    if (web) return 'Ripristino in corso: tra circa un minuto la musica riparte con i dati di quel giorno.'
  }

  return (
    <section className="panel" data-sezione="backup" data-titolo="Backup del database">
      <div className="section-title">Backup del database</div>
      <p className="hint">
        {web
          ? 'Ogni giorno il server salva una copia di libreria, eventi, registro e impostazioni (non dei file audio). Il ripristino ferma la musica per circa un minuto e conserva a parte i dati attuali.'
          : 'Ogni giorno la regia salva sul server una copia di libreria, eventi, registro e impostazioni. Il ripristino riavvia la regia (la messa in onda si ferma per qualche secondo) e conserva a parte il database attuale.'}
        {st?.lastBackup ? ` Ultimo backup: ${new Date(st.lastBackup).toLocaleString('it-IT')}.` : ' Nessun backup ancora.'}
      </p>
      {st?.backupError && <div className="banner error inline-banner">Ultimo backup non riuscito: {st.backupError}</div>}
      {msg && <div className={`banner ${msg.kind === 'ok' ? 'ok' : 'error'} inline-banner`}>{msg.text}</div>}
      <div className="row">
        <button className="small" disabled={busy || st?.backupRunning} onClick={() => void run(async () => `Backup salvato sul server: ${await api.ponteBackupNow()}`)}>
          {st?.backupRunning ? 'Backup in corso…' : 'Fai un backup adesso'}
        </button>
        <button className="small" disabled={busy} onClick={() => void run(async () => setBackups(await api.ponteListBackups()))}>
          Mostra i backup sul server
        </button>
      </div>
      {backups && (
        <table className="table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Dimensione</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {backups.length === 0 && (
              <tr>
                <td colSpan={3}>Nessun backup sul server.</td>
              </tr>
            )}
            {backups.map((b) => (
              <tr key={b.name}>
                <td>{new Date(b.date).toLocaleString('it-IT')}</td>
                <td>{sizeMb(b.size)}</td>
                <td>
                  {confirm === b.name ? (
                    <span className="row tight">
                      <span className="info-line">{web ? 'La musica si ferma per circa un minuto. Sicuro?' : 'La regia si riavvia. Sicuro?'}</span>
                      <button className="small danger" disabled={busy} onClick={() => void run(() => ripristina(b.name))}>
                        Sì, ripristina
                      </button>
                      <button className="small" onClick={() => setConfirm(null)}>
                        Annulla
                      </button>
                    </span>
                  ) : (
                    <button className="small danger" disabled={busy} onClick={() => setConfirm(b.name)}>
                      Ripristina
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
