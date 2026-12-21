import { useId, useState, type FormEvent } from 'react'
import { ChevronDown, History } from 'lucide-react'
import { dailyPointApi, expressUnitAmount, type DailyCaller } from './dailyPointApi'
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
const hour = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'short', timeZone: 'Africa/Abidjan' })
const expedition = 'Expédition 100 %'
const express = 'Express 10 %'
type Payments = NonNullable<DailyCaller['payments']>

function PaymentCount({ label, payment }: { label: string; payment?: Payments['express'] }) {
  return <td data-col={label} className="af-caller-count">
    {payment ? <>{money(payment.amount)}<small>{payment.count} colis</small></> : '—'}
  </td>
}

function Difference({ value }: { value: number }) {
  const tone = value === 0 ? 'af-done' : value > 0 ? 'af-blue' : ''
  return <span className={`af-pill ${tone}`}>
    {value === 0 ? 'Conforme' : (value > 0 ? '+' : '−') + money(Math.abs(value))}
  </span>
}

function CarryDetails({ caller }: { caller: DailyCaller }) {
  return <section className="af-caller-carry">
    <h3>Report de {caller.name} · {caller.carryDays?.length} jour{caller.carryDays?.length !== 1 && 's'}</h3>
    <ol>
      {caller.carryDays?.map(item => <li key={item.day}>
        <time dateTime={item.day}>{date.format(new Date(item.day))}</time>
        <strong>{money(item.amount)}</strong>
      </li>)}
    </ol>
  </section>
}

function Balance({ caller }: { caller: DailyCaller }) {
  const { due, remaining, payments, history, amount } = caller
  const recorded = history.length > 0
  // Les anciennes clôtures ne permettent de comparer que les montants du jour.
  if (due == null) return payments && recorded ? <Difference value={amount - payments.total} /> : <>—</>
  const received = recorded ? amount : 0
  const left = remaining ?? Math.max(0, due - received)
  return <>
    <b className={left > 0 ? 'af-amber' : recorded ? 'af-green' : 'af-muted'}>{money(left)}</b>
    {received > due && <small className="af-caller-surplus">Surplus +{money(received - due)}</small>}
  </>
}

function PaymentDetails({ payments, readOnly }: { payments: Payments; readOnly: boolean }) {
  return <details className="af-caller-items" open={readOnly}>
    <summary>Détail du dû par colis ({payments.items.length})</summary>
    <ol>
      {payments.items.map((item, index) => <li key={item.ref + '-' + index}>
        <time dateTime={item.at} title={timestamp.format(new Date(item.at))}>{hour.format(new Date(item.at))}</time>
        <span>{item.type === 'EXPEDITION' ? 'Expédition' : express}</span>
        <strong>{item.ref}</strong>
        <b>{item.type === 'EXPRESS' && payments.express.unitAmount != null && 'Forfait '}{money(item.amount)}</b>
      </li>)}
    </ol>
  </details>
}

function parseAmount(value: string) {
  const digits = value.replace(/[ \u00a0\u202f]/g, '')
  if (!digits) return null
  return /^\d+$/.test(digits) && Number(digits) <= 999999999 ? Number(digits) : NaN
}

function CallerForm({ day, caller, save, close }: Pick<Props, 'day' | 'save'> & { caller: DailyCaller; close: () => void }) {
  const previousId = caller.history[0]?.id ?? null
  const replacing = previousId !== null
  const hintId = useId()
  const [input, setInput] = useState('')
  const amount = parseAmount(input)
  const minimum = caller.due ?? caller.payments?.total ?? 0
  const invalid = Number.isNaN(amount) || (amount !== null && amount < minimum)
  const dayLabel = date.format(new Date(day))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (amount === null || invalid) return
    const message = `${caller.name} · Versement du ${dayLabel} ${replacing ? 'remplacé' : 'enregistré'} · ${money(amount)}`
    const saved = await save(() => dailyPointApi.setCaller({
      day, callerId: caller.id, previousId, amount, expectedCarryIn: caller.carryIn, expectedDue: minimum,
    }), message)
    if (saved) close()
  }

  return <form onSubmit={submit} aria-label={`Encaissements de ${caller.name} du ${dayLabel}`}>
    <h3>{caller.name} · {dayLabel}</h3>
    <div className="af-form af-caller-save">
      <label>Reçu en caisse (FCFA)
        <input inputMode="numeric" autoComplete="off" placeholder="Saisir le montant" value={input} required
          aria-invalid={invalid} aria-describedby={hintId} onChange={e => setInput(e.target.value)} />
      </label>
      <output id={hintId} aria-live="polite">
        {Number.isNaN(amount) ? <span className="af-error">Saisissez un montant entier jusqu’à 999 999 999 FCFA.</span>
          : amount === null ? (replacing ? `Montant à remplacer · ${money(caller.amount)}` : 'Saisissez le montant reçu, égal ou supérieur au dû.')
          : amount < minimum ? <span className="af-error">Montant insuffisant. Il manque {money(minimum - amount)}.</span>
          : replacing ? <>Le reçu du {dayLabel} passera de {money(caller.amount)} à <strong>{money(amount)}</strong>.</>
          : <>Versement du {dayLabel} · <strong>{money(amount)}</strong></>}
        <span className="af-caller-preview">
          <span>Minimum à saisir <strong>{money(minimum)}</strong></span>
          {amount !== null && !invalid && (amount > minimum
            ? <span className="af-pill af-blue">Surplus +{money(amount - minimum)}</span>
            : <span className="af-pill af-done">Montant exact</span>)}
        </span>
      </output>
      <div className="af-actions">
        <button type="button" onClick={close}>Annuler</button>
        <button type="submit" className="af-primary" disabled={amount === null || invalid}>
          {replacing ? 'Remplacer le montant' : 'Enregistrer'}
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
  const [reportFor, setReportFor] = useState<number | null>(null)
  if (!callers.length) return <div className="af-empty">Aucun appelant pour le {date.format(new Date(day))}.</div>
  const cumulative = callers.some(caller => caller.due != null)
  const unit = expressUnitAmount(callers)
  const balanceLabel = cumulative ? 'Reste à remettre' : 'Écart'
  return <>
    <p className="af-caller-help">
      <span>Un colis par commande.{unit != null && <> Le dû inclut un forfait de <strong>{money(unit)} par colis Express</strong>. L’acompte client reste inchangé.</>}</span>
      <span>{cumulative ? 'Le versement doit couvrir le dû cumulé, report inclus.' : 'Écart = reçu en caisse − dû du jour'}</span>
    </p>
    <table className={`af-table af-callers${cumulative ? ' af-cumulative' : ''}`} aria-label="Montants dus et reçus par appelant en FCFA">
      <thead><tr>
        <th scope="col">Appelant</th>
        <th scope="col">{expedition}</th>
        <th scope="col">{express}</th>
        <th scope="col">Dû du jour</th>
        {cumulative && <th scope="col">Dû cumulé</th>}
        <th scope="col">Reçu en caisse</th>
        <th scope="col">{balanceLabel}</th>
        <th scope="col"><span className="sr-only">Actions</span></th>
      </tr></thead>
      {callers.map(caller => {
        const latest = caller.history[0]
        const { payments, carryIn, carryDays, due } = caller
        const reportOpen = reportFor === caller.id && Boolean(carryDays?.length)
        const editable = canWrite && caller.active
        const hasItems = Boolean(payments?.items.length)
        const canOpen = editable || Boolean(latest) || hasItems
        const open = expanded === caller.id && canOpen
        const action = open ? 'Fermer' : !editable ? 'Détail' : latest ? 'Modifier' : 'Saisir'
        const initials = caller.name.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase()

        return <tbody key={caller.id}>
          <tr className={'af-record' + (open ? ' af-active' : '')}>
            <td>
              <div className="af-identity">
                <span className="af-avatar" aria-hidden="true">{initials}</span>
                <div className="af-name">{caller.name}
                  {!caller.active && <small>Compte inactif</small>}
                  {latest && <small>Par {latest.actor} · <time dateTime={latest.createdAt}
                    title={timestamp.format(new Date(latest.createdAt))}>{hour.format(new Date(latest.createdAt))}</time></small>}
                </div>
              </div>
            </td>
            <PaymentCount label={expedition} payment={payments?.expedition} />
            <PaymentCount label={express} payment={payments?.express} />
            <td data-col="Dû du jour"><b>{payments ? money(payments.total) : '—'}</b></td>
            {cumulative && <td data-col="Dû cumulé" className="af-caller-due">
              <b>{due != null ? money(due) : '—'}</b>
              {carryIn != null && (carryDays?.length
                ? <button type="button" aria-expanded={reportOpen} className="af-caller-toggle"
                    aria-label={`Report de ${caller.name} · ${money(carryIn)}`}
                    onClick={() => setReportFor(reportOpen ? null : caller.id)}>
                    Report {money(carryIn)} <ChevronDown size={13} aria-hidden="true" />
                  </button>
                : <small className="block">Report {money(carryIn)}</small>)}
            </td>}
            <td data-col="Reçu en caisse">{latest ? <b className="af-green">{money(caller.amount)}</b>
              : <span className="af-muted" aria-label="Non saisi">—</span>}</td>
            <td data-col={balanceLabel} className="af-caller-difference">
              <Balance caller={caller} />
            </td>
            <td>{canOpen && <button type="button" className="af-action"
              aria-label={`${action} · ${caller.name}`} aria-expanded={open}
              onClick={() => setExpanded(open ? null : caller.id)}>{action}</button>}</td>
          </tr>
          {reportOpen && <tr className="af-expand">
            <td colSpan={8} className="af-detail"><CarryDetails caller={caller} /></td>
          </tr>}
          {open && <tr className="af-expand">
            <td colSpan={cumulative ? 8 : 7} className="af-detail">
              <div className="af-drawer">
                {editable && <CallerForm key={`${day}-${latest?.id ?? 'new'}-${carryIn}`} day={day} caller={caller}
                  save={save} close={() => setExpanded(null)} />}
                {payments && hasItems && <PaymentDetails payments={payments} readOnly={!editable} />}
                {latest && <CallerHistory caller={caller} />}
              </div>
            </td>
          </tr>}
        </tbody>
      })}
    </table>
  </>
}
