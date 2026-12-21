import { useState, type FormEvent } from 'react'
import { History } from 'lucide-react'
import { dailyPointApi, type DailyCaller } from './dailyPointApi'
import './DailyCallers.css'

type Props = {
  day: string
  callers: DailyCaller[]
  canWrite: boolean
  save: (write: () => Promise<void>, message: string) => Promise<boolean>
}

const currency = new Intl.NumberFormat('fr-FR')
const money = (amount: number) => currency.format(amount) + ' F'
const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeZone: 'Africa/Abidjan' })
const timestamp = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Abidjan' })

function parseAmount(value: string) {
  const digits = value.replace(/[ \u00a0\u202f]/g, '')
  if (!digits) return null
  return /^\d+$/.test(digits) && Number(digits) <= 999999999 ? Number(digits) : NaN
}

function CallerForm({ day, caller, save, close }: Pick<Props, 'day' | 'save'> & { caller: DailyCaller; close: () => void }) {
  const previousId = caller.history[0]?.id ?? null
  const replacing = previousId !== null
  const [input, setInput] = useState(replacing ? String(caller.amount) : '')
  const amount = parseAmount(input)
  const invalid = Number.isNaN(amount)
  const dayLabel = date.format(new Date(day))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (amount === null || invalid) return
    const message = `${caller.name} · Total du ${dayLabel} ${replacing ? 'remplacé' : 'enregistré'} · ${money(amount)}`
    const saved = await save(() => dailyPointApi.setCaller({ day, callerId: caller.id, previousId, amount }), message)
    if (saved) close()
  }

  return <form onSubmit={submit} aria-label={`Encaissements de ${caller.name} du ${dayLabel}`}>
    <h3>{caller.name} · {dayLabel}</h3>
    <div className="af-form af-caller-save">
      <label>{replacing ? 'Nouveau total' : 'Total encaissé'} (FCFA)
        <input inputMode="numeric" autoComplete="off" placeholder="0" value={input} required
          aria-invalid={invalid} onChange={e => setInput(e.target.value)} />
      </label>
      <output aria-live="polite">
        {invalid ? <span className="af-error">Saisissez un nombre entier de 0 à 999 999 999 FCFA.</span>
          : amount === null ? 'Indiquez 0 si rien n’a été encaissé.'
          : replacing ? <>Le total du {dayLabel} passera de {money(caller.amount)} à <strong>{money(amount)}</strong>.</>
          : <>Total du {dayLabel} · <strong>{money(amount)}</strong></>}
      </output>
      <div className="af-actions">
        <button type="button" onClick={close}>Annuler</button>
        <button type="submit" className="af-primary" disabled={amount === null || invalid}>
          {replacing ? 'Remplacer le total' : 'Enregistrer'}
        </button>
      </div>
    </div>
  </form>
}

function CallerHistory({ caller }: { caller: DailyCaller }) {
  return <section className="af-caller-history">
    <h3><History size={16} aria-hidden="true" /> Historique des saisies ({caller.history.length})</h3>
    <ol>
      {caller.history.map((entry, index) => <li className="af-item" key={entry.id}>
        <span>
          <strong>{entry.actor}</strong> · <time dateTime={entry.createdAt}>{timestamp.format(new Date(entry.createdAt))}</time>
        </span>
        <b>
          {index === 0 && <span className="af-pill af-done">Total actuel</span>}
          {index === 1 && <span className="af-pill af-blue">Total précédent</span>}
          {money(entry.amount)}
        </b>
      </li>)}
    </ol>
  </section>
}

export default function DailyCallers({ day, callers, canWrite, save }: Props) {
  const [expanded, setExpanded] = useState<number | null>(null)
  if (!callers.length) return <div className="af-empty">Aucun appelant pour le {date.format(new Date(day))}.</div>
  return <>
    <p className="af-caller-help">Un seul total par appelant regroupe les paiements intégraux (100 %) et les acomptes Express (10 %) reçus ce jour-là. Le solde à payer au retrait est exclu.</p>
    <table className="af-table af-callers" aria-label="Encaissements par appelant en FCFA">
      <thead><tr>
        <th scope="col">Appelant</th>
        <th scope="col">Dernière saisie</th>
        <th scope="col">Total encaissé (FCFA)</th>
        <th scope="col"><span className="sr-only">Actions</span></th>
      </tr></thead>
      {callers.map(caller => {
        const latest = caller.history[0]
        const editable = canWrite && caller.active
        const open = expanded === caller.id && Boolean(editable || latest)
        const action = open ? 'Fermer' : !editable ? 'Historique' : latest ? 'Modifier' : 'Saisir'
        const initials = caller.name.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase()

        return <tbody key={caller.id}>
          <tr className={'af-record' + (open ? ' af-active' : '')}>
            <td>
              <div className="af-identity">
                <span className="af-avatar" aria-hidden="true">{initials}</span>
                <div className="af-name">{caller.name}
                  {!caller.active && <small>Compte inactif</small>}
                </div>
              </div>
            </td>
            <td data-col="Dernière saisie">{latest ? <>
              {latest.actor}
              <small className="block"><time dateTime={latest.createdAt}>{timestamp.format(new Date(latest.createdAt))}</time></small>
            </> : <span className="af-muted">Non saisi</span>}</td>
            <td data-col="Total encaissé"><b className={latest ? 'af-green' : undefined}>{latest ? money(caller.amount) : '—'}</b></td>
            <td>{(editable || latest) && <button type="button" className="af-action"
              aria-label={`${action} · ${caller.name}`} aria-expanded={open}
              onClick={() => setExpanded(open ? null : caller.id)}>{action}</button>}</td>
          </tr>
          {open && <tr className="af-expand">
            <td colSpan={4} className="af-detail">
              <div className="af-drawer">
                {editable && <CallerForm key={day + '-' + (latest?.id ?? 'new')} day={day} caller={caller}
                  save={save} close={() => setExpanded(null)} />}
                {latest && <CallerHistory caller={caller} />}
              </div>
            </td>
          </tr>}
        </tbody>
      })}
    </table>
  </>
}
