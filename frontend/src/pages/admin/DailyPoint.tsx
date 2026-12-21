import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { isAxiosError } from 'axios'
import { useAuthStore } from '@/store/authStore'
import { BellRing, Calendar, ChevronLeft, ChevronRight, Package, PackageCheck, RefreshCw, Truck, Zap, Wallet } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  dailyPointApi, entryLabels, expressUnitAmount, paymentModes,
  type DailyPoint as Point, type DailyDriver, type DailyEntry, type Debt, type EntryKind, type DailyCaller,
} from './dailyPointApi'
import './DailyPoint.css'
import DailyCallers from './DailyCallers'

const tabs = ['Livreurs', 'Appelants', 'Caisse', 'Dettes', 'Alertes', 'Clôture'] as const
type Tab = typeof tabs[number]
type Page = { day: string; tab: Tab; driver?: number; debt?: string; from?: Tab; returnDay?: string }
type Actions = {
  point: Point
  reminders: ReturnType<typeof driverReminders>
  page: Page
  go: (tab: Tab, options?: Partial<Page>) => void
  save: (write: () => Promise<void>, message: string) => Promise<boolean>
}

const numbers = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
const fmt = (n: number) => numbers.format(n).replace(/\u202f/g, '\u00a0')
const money = (n: number) => fmt(n) + ' F'
const localDate = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Abidjan', day: 'numeric', month: 'short', year: 'numeric' })
const fr = (day: string) => localDate.format(new Date(day))
const stamp = (date: string) => new Date(date).toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' })
const today = () => new Date().toISOString().slice(0, 10) // Abidjan est en UTC toute l’année.
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10)
const debtKey = (d: Debt) => d.day + '-' + d.driverId
const debtAmount = (d: Debt) => d.initial + (d.supplement ?? 0)
const delayLabel = (days: number) => days === 1 ? '1 jour de retard' : `${days} jours de retard`
const total = <T,>(items: T[], value: (item: T) => number) => items.reduce((sum, item) => sum + value(item), 0)
const cashKinds: EntryKind[] = ['SHIPPING', 'NANDE', 'EXPENSE', 'UTB', 'INCOME']
const outflow = (kind: EntryKind) => ['SHIPPING', 'NANDE', 'EXPENSE'].includes(kind)
const messageFor = (error: unknown, fallback: string) => {
  const detail = isAxiosError(error) ? error.response?.data?.error : null
  return typeof detail === 'string' ? detail : fallback
}

function Line({ label, children, tone = '' }: { label: ReactNode; children: ReactNode; tone?: string }) {
  return <div className="af-item"><span>{label}</span><b className={tone}>{children}</b></div>
}

function Avatar({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).filter(s => s !== '-').slice(0, 2).map(s => s[0]).join('').toUpperCase()
  return <span className="af-avatar" aria-hidden="true">{initials}</span>
}

function Box({ title, subtitle, name, children }: { title: ReactNode; subtitle: string; name?: string; children: ReactNode }) {
  return <div className="af-box">
    {name && <Avatar name={name} />}
    <div className="af-desc"><strong>{title}</strong><small>{subtitle}</small></div>
    <div className="af-side">{children}</div>
  </div>
}

function Metric({ label, value, tone, children }: { label: string; value: number; tone?: string; children: ReactNode }) {
  return <div className="af-stat">
    <span className="af-caption">{label}</span>
    <b className={tone}>{fmt(value)} <em>F CFA</em></b>
    <small>{children}</small>
  </div>
}

// Les instantanés antérieurs au suivi par tournée ne contiennent pas encore « tour ».
function tourCounts(d: DailyDriver) {
  return d.tour ?? { given: d.given, delivered: d.given ? d.deliveries.length : 0, remaining: d.open }
}

const hasTour = (d: DailyDriver) => !!d.tour || d.given > 0
const cashOnly = (d: DailyDriver) => !hasTour(d) && d.deliveries.length > 0

function DriverCount({ point: p }: { point: Point }) {
  const tours = p.drivers.filter(hasTour).length
  const extra = p.drivers.filter(cashOnly).length
  return <span>{tours} livreur{tours > 1 && 's'} en tournée
    {extra > 0 && ' · ' + extra + ' autre' + (extra > 1 ? 's' : '') + ' sans tournée associée'}
  </span>
}

function TourSummary({ point: p }: { point: Point }) {
  const tours = p.drivers.filter(hasTour).map(tourCounts)
  const given = total(tours, t => t.given)
  const delivered = total(tours, t => t.delivered)
  const remaining = total(tours, t => t.remaining)
  const percent = given ? delivered / given * 100 : 0
  const locals = total(p.drivers, d => d.deliveries.length)
  const legacy = !!p.closure && p.drivers.some(d => !d.tour && d.given > 0)
  return <>
    <section aria-label="Indicateurs des tournées">
      <h3 className="af-basis">Tournées du {fr(p.day)} <small>· {legacy ? 'Chiffres archivés à la clôture' : 'Tous types de livraison'}</small></h3>
      <div className="af-logistics">
        <div><span><Package size={17} />Colis remis</span><b>{fmt(given)}</b></div>
        <div><span><PackageCheck size={17} />Livrés</span><b>{fmt(delivered)}</b></div>
        <div><span><Truck size={17} />Restants</span><b>{fmt(remaining)}</b></div>
        <div className="af-rate"><span>Taux de livraison</span>
          <b>{percent.toFixed(1).replace('.', ',')} %</b>
          <svg aria-hidden="true" viewBox="0 0 56 56" fill="none" strokeWidth="6">
            <circle cx="28" cy="28" r="23" stroke="#ffffff38" />
            <circle cx="28" cy="28" r="23" stroke="var(--ag-lime)" pathLength="100"
              strokeDasharray={Math.min(100, percent) + ' 100'} strokeLinecap={percent ? 'round' : 'butt'}
              transform="rotate(-90 28 28)" />
          </svg>
        </div>
      </div>
    </section>
    <div className="af-finance-head">
      <h3 className="af-basis">Versements <small>· {locals} livraison{locals > 1 ? 's locales' : ' locale'}</small></h3>
      <small>{p.closure ? 'Bilan figé à la clôture' : 'Caisse du ' + fr(p.day)}</small>
    </div>
  </>
}

function DeliveryLines({ deliveries }: Pick<DailyDriver, 'deliveries'>) {
  return <>{deliveries.map(o => <Line key={o.id} label={<>
    {o.ref} · {o.product}{o.prepaid > 0 && ' · Prépayé ' + money(o.prepaid)}
    {(o.tourDay !== undefined || o.deliveryDay !== undefined) && <small className="block">
      {o.tourDay ? 'Tournée du ' + fr(o.tourDay) : 'Date de tournée inconnue'}
      {' · '}{o.deliveryDay ? 'Livré le ' + fr(o.deliveryDay) : 'Date de livraison inconnue'}
    </small>}
  </>}>{money(o.amount)}</Line>)}</>
}

function Supplement({ debt }: { debt: Debt }) {
  if (!debt.lateDeliveries?.length && !debt.supplement) return null
  return <div className="af-supplement">
    <div className="af-flex"><strong>Livraisons après clôture · tournée du {fr(debt.day)}</strong>
      <b>+ {money(debt.supplement)}</b></div>
    <DeliveryLines deliveries={debt.lateDeliveries ?? []} />
    <small>Le complément net s’ajoute au solde de la tournée. Le bilan clôturé reste inchangé.</small>
  </div>
}

function Metrics({ point: p, tab }: { point: Point; tab: Tab }) {
  if (tab === 'Appelants') return <CallerMetrics callers={p.callers} />
  if (tab === 'Caisse' || tab === 'Clôture') return <div className="af-panel">
    <Metric label="Entrées" value={p.totalIn} tone="af-green">Dont {money(p.callerTotal)} des appelants</Metric>
    <Metric label="Sorties" value={p.totalOut} tone="af-amber">Toutes les dépenses du jour</Metric>
    <Metric label="Net de caisse" value={p.net} tone={p.net < 0 ? 'af-red' : 'af-green'}>{p.closure ? 'Net vérifié' : 'Au ' + fr(p.day)}</Metric>
  </div>
  if (tab === 'Dettes') {
    const initial = total(p.debts, d => d.initial)
    const supplements = total(p.debts, d => d.supplement ?? 0)
    const pending = p.debts.filter(d => d.left > 0)
    const balance = total(pending, d => d.left)
    const people = new Set(pending.map(d => d.driverId)).size
    return <div className="af-panel">
      <Metric label="Dettes et compléments" value={initial + supplements}>{money(initial)} à la clôture + {money(supplements)} de compléments</Metric>
      <Metric label="Récupéré depuis" value={total(p.debts, d => total(d.entries, e => e.value))} tone="af-green">Règlements après clôture</Metric>
      <Metric label="Encore dû" value={balance} tone={balance ? 'af-amber' : 'af-green'}>{people} livreur{people > 1 && 's'}</Metric>
    </div>
  }
  if (!p.drivers.length) return null
  const count = p.drivers.filter(d => d.left > 0).length
  const rate = p.due > 0 ? Math.max(0, Math.round((p.paid - p.excess) / p.due * 100)) : 0
  return <>
    {tab === 'Livreurs' && <TourSummary point={p} />}
    <div className="af-panel">
      <Metric label="À remettre" value={p.due}>Tournées du {fr(p.day)}</Metric>
      <Metric label={p.closure ? 'Reçu à la clôture' : 'Versements reçus'} value={p.paid} tone="af-green">
        {rate} % récupérés<div className="af-line" aria-hidden="true"><div style={{ width: rate + '%' }} /></div>
      </Metric>
      <Metric label={p.closure ? 'Reporté en dette' : 'Reste à recevoir'} value={p.left} tone={p.left ? 'af-amber' : 'af-green'}>
        {count ? count + (p.closure ? ' soldes reportés' : ' à solder') : p.closure ? 'Aucun solde à la clôture' : 'Tout est réglé'}
        {p.excess > 0 && ' · Surplus ' + money(p.excess)}
      </Metric>
    </div>
  </>
}

function Records({ entries }: { entries: DailyEntry[] }) {
  return <>{entries.map(e => <Line key={e.id} label={<>
    {fr(e.booked)} · {entryLabels[e.kind]}{e.driverName && ' · ' + e.driverName}
    {e.receiver && ' · ' + e.receiver}{e.mode && ' · ' + e.mode}
    {e.day !== e.booked && ' · Tournée du ' + fr(e.day)}
    {e.isDeliveryFee ? <> · <strong>{e.note}</strong> · hors caisse</> : e.note && ' · ' + e.note}
    <small className="block">Saisie par {e.actor} le {stamp(e.createdAt)}</small>
  </>}>{money(e.value)}</Line>)}</>
}

type EntryProps = Pick<Actions, 'point' | 'save'> & { driver?: DailyDriver; debt?: Debt; done: () => void }

function EntryForm({ point: p, save, driver, debt, done }: EntryProps) {
  const day = debt?.day ?? p.day
  const left = debt?.left ?? driver?.left
  const [kind, setKind] = useState<EntryKind>(left === undefined ? 'SHIPPING' : 'RECEIPT')
  const [amount, setAmount] = useState('')
  const [feeInput, setFeeInput] = useState('')
  const [showNote, setShowNote] = useState(false)
  const [receivedOn, setReceivedOn] = useState(() => p.archives.some(a => a.day === p.today) ? '' : p.today)
  const [error, setError] = useState('')
  const value = Number(amount)
  const withReceiver = !!debt
  const booked = debt ? receivedOn : day
  const surplus = left !== undefined && value > left
  const quickReceipt = !!driver && !debt && !p.closure && kind === 'RECEIPT'
  const deliveryFee = quickReceipt ? Number(feeInput) : 0
  const validValue = Number.isSafeInteger(value) && value >= 0 && value <= 999999999
  const gap = driver && validValue ? Math.max(0, driver.left - value) : 0
  const maxFee = Math.min(gap, 999999999)
  const noteLimit = quickReceipt && value === 0 && deliveryFee > 0 ? 229 : 250
  const feeError = !quickReceipt || !feeInput ? ''
    : !/^\d+$/.test(feeInput) || !Number.isSafeInteger(deliveryFee) ? 'Les frais doivent être un nombre entier de francs, à partir de 0.'
    : deliveryFee > maxFee ? `Les frais de livraison ne peuvent pas dépasser ${money(maxFee)}.` : ''
  const receiptError = !quickReceipt ? ''
    : !validValue ? 'Saisissez un montant reçu entier de 0 à 999 999 999 F.'
    : feeError || (!amount && deliveryFee > 0 ? 'Saisissez 0 si vous n’avez rien reçu.'
      : amount && value === 0 && deliveryFee === 0 ? 'Indiquez un montant reçu ou des frais supérieurs à zéro.' : '')
  const needNote = surplus || ['DIRECT', 'DEDUCTION', 'EXPENSE', 'INCOME'].includes(kind)
  const buttonLabel = debt ? 'Enregistrer le règlement' : kind === 'RECEIPT' ? 'Enregistrer le versement'
    : kind === 'DIRECT' ? 'Enregistrer le paiement' : kind === 'DEDUCTION' ? 'Valider la déduction' : 'Enregistrer'
  const minDate = debt ? shift(day, 1) : day
  const openDates = useMemo(() => {
    const closed = new Set(p.archives.map(a => a.day))
    const dates: string[] = []
    if (withReceiver) {
      for (let current = p.today; current >= minDate; current = shift(current, -1)) {
        if (!closed.has(current)) dates.push(current)
      }
    }
    return dates
  }, [p.today, minDate, p.archives, withReceiver])
  if (debt && !openDates.length) return <div className="af-note af-watch">Aucune caisse ouverte depuis cette clôture. Le règlement pourra être saisi le jour de sa réception sur une caisse ouverte.</div>

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const fields = new FormData(event.currentTarget)
    const note = String(fields.get('note') || '').trim()
    const receiver = String(fields.get('receiver') || '').trim()
    const mode = String(fields.get('mode') || '')
    if (receiptError) return
    if (!amount || !validValue || (value === 0 && deliveryFee === 0)) return setError('Saisissez un montant entier en FCFA.')
    if (note.length > noteLimit) return setError(`Limitez la note à ${noteLimit} caractères.`)
    if (withReceiver && !receiver) return setError('Précisez qui a reçu le paiement.')
    if (needNote && !note) return setError('Précisez le motif de cette écriture.')
    if (surplus && (debt || kind !== 'RECEIPT')) return setError('Ce montant dépasse le reste dû.')
    if (withReceiver && !openDates.includes(booked)) return setError('Sélectionnez une date de réception dont la caisse est ouverte.')
    const ok = await save(() => dailyPointApi.add({
      day, booked, value, kind, note, driverId: debt?.driverId ?? driver?.id,
      ...(withReceiver ? { receiver, mode } : {}),
      ...(deliveryFee > 0 ? { deliveryFee } : {}),
      revision: debt?.revision ?? p.revision,
    }), entryLabels[kind] + ' · ' + money(value) + ' · ' + fr(booked)
      + (deliveryFee > 0 ? ' · Frais de livraison ' + money(deliveryFee) : ''))
    if (ok) done()
  }

  if (driver) {
    const receipt = kind === 'RECEIPT'
    const choose = (next: 'RECEIPT' | 'DIRECT' | 'DEDUCTION') => {
      setKind(next)
      setAmount('')
      setFeeInput('')
      setShowNote(false)
      setError('')
    }
    const remaining = driver.left - value - deliveryFee
    return <form className="af-pay af-quick" onSubmit={submit} key={kind}>
      {!receipt && <div className="af-flex">
        <strong>{entryLabels[kind]}</strong>
        <button type="button" className="af-link" onClick={() => choose('RECEIPT')}>Retour au versement</button>
      </div>}
      {kind === 'DIRECT' && <p className="af-reception">Ce paiement entre en caisse et réduit le dû. Vérifiez qu’il n’est pas déjà prépayé.</p>}
      {kind === 'DEDUCTION' && <p className="af-reception">Cette déduction réduit le dû sans mouvement de caisse.</p>}
      {quickReceipt ? <div className="af-driver-receipt">
        <div>
          <label>Montant reçu (FCFA)
            <input type="number" inputMode="numeric" min={0} max={999999999} step={1} required autoFocus
              placeholder="0" value={amount} aria-invalid={!validValue}
              onChange={e => { setAmount(e.target.value); setError('') }} />
          </label>
          <button type="button" className="af-link" onClick={() => {
            setAmount(String(driver.left)); setFeeInput(''); setError('')
          }}>Tout reçu · {money(driver.left)}</button>
        </div>
        <div>
          <label>Frais de livraison (FCFA)
            <input type="number" inputMode="numeric" min={0} max={maxFee} step={1}
              placeholder="Facultatif · 0" value={feeInput} aria-invalid={!!feeError}
              onChange={e => { setFeeInput(e.target.value); setError('') }} />
          </label>
          {amount && gap > 0 && gap === maxFee && deliveryFee !== gap
            ? <button type="button" className="af-link" onClick={() => {
                setFeeInput(String(gap)); setError('')
              }}>Tout l’écart en frais · {money(gap)}</button>
            : <small>Les frais réduisent la dette, hors caisse.</small>}
        </div>
        <div className="af-receipt-result">
          <output aria-live="polite">
            <small>Avant saisie · {money(driver.left)}</small>
            {receiptError ? <span className="af-error">{receiptError}</span>
              : surplus ? <strong className="af-amber">Surplus · {money(-remaining)}</strong>
              : remaining === 0 ? <strong className="af-green">Soldé · Reste 0 F</strong>
              : <strong className={amount ? 'af-amber' : ''}>Dette restante · {money(remaining)}</strong>}
          </output>
          <button type="submit" className="af-primary" disabled={!amount || !!receiptError}>
            {deliveryFee > 0 ? value === 0 ? 'Enregistrer les frais' : 'Enregistrer avec frais' : buttonLabel}
          </button>
        </div>
      </div> : <div className="af-flex af-foot">
        <label>{kind === 'DEDUCTION' ? 'Montant à déduire' : 'Montant reçu'} (FCFA)
          <input type="number" inputMode="numeric" min={1} max={driver.left}
            step={1} required autoFocus placeholder="0" value={amount} onChange={e => { setAmount(e.target.value); setError('') }} />
        </label>
        <strong aria-live="polite" className={surplus ? 'af-amber' : value === driver.left ? 'af-green' : ''}>
          {surplus ? 'Surplus ' + money(value - driver.left) : 'Reste ' + money(driver.left - value)}
        </strong>
        <button type="submit" className="af-primary" disabled={!amount}>{buttonLabel}</button>
      </div>}
      {(needNote || showNote) && <div className="af-flex af-foot">
        <label>{needNote ? 'Motif obligatoire' : 'Note ou référence'}
          <input name="note" maxLength={noteLimit} required={needNote} placeholder={needNote ? 'Précisez le motif' : 'Facultatif'} />
        </label>
      </div>}
      {error && <div role="alert" className="af-error">{error}</div>}
      <div className="af-quick-links">
        {kind !== 'DEDUCTION' && <span>Caisse du {fr(booked)}</span>}
        {receipt && <>
          {!needNote && !showNote && <button type="button" onClick={() => setShowNote(true)}>Ajouter une note</button>}
          <button type="button" onClick={() => choose('DIRECT')}>Paiement direct du client</button>
          <button type="button" onClick={() => choose('DEDUCTION')}>Déduction validée</button>
        </>}
      </div>
    </form>
  }

  return <form className="af-pay" onSubmit={submit}>
    {!debt && <div className="af-flex af-choose">
      <label>Nature de l’écriture
        <select value={kind} onChange={e => { setKind(e.target.value as EntryKind); setAmount(''); setError('') }}>
          {cashKinds.map(k => <option key={k} value={k}>{entryLabels[k]}</option>)}
        </select>
      </label>
      <span className="af-muted">{fr(day)} · Abidjan</span>
    </div>}
    <div className="af-form" key={kind}>
      <label>Montant{withReceiver ? ' reçu' : ''} (FCFA)
        <input type="number" inputMode="numeric" min={1} max={debt?.left ?? 999999999} step={1} required placeholder="0" value={amount} onChange={e => setAmount(e.target.value)} />
      </label>
      {withReceiver && <>
        <label>Reçu par<input name="receiver" maxLength={80} required placeholder="Nom ou dépôt direct" /></label>
        <label>Mode<select name="mode" required>{paymentModes.map(m => <option key={m}>{m}</option>)}</select></label>
      </>}
      {withReceiver && <label>Date de réception
        <select required value={booked} onChange={e => { setReceivedOn(e.target.value); setError('') }}>
          <option value="" disabled>Choisir une date</option>
          {openDates.map(date => <option value={date} key={date}>{fr(date)}{date === p.today && ' · Aujourd’hui'}</option>)}
        </select>
      </label>}
    </div>
    {withReceiver && <p className="af-reception" aria-live="polite">Tournée du {fr(day)} · {booked ? 'Encaissement le ' + fr(booked) : 'Choisissez une date de réception'}. Seules les caisses ouvertes sont proposées.</p>}
    <div className="af-flex af-foot">
      <label key={kind}>{needNote ? 'Motif obligatoire' : 'Note ou référence'}<input name="note" maxLength={250} required={needNote} placeholder={needNote ? 'Précisez le motif' : 'Facultatif'} /></label>
      <strong aria-live="polite">{left === undefined ? 'Nouveau net ' + money(p.net + (outflow(kind) ? -value : value))
        : surplus ? 'Surplus ' + money(value - left) : 'Reste ' + money(left - value)}</strong>
      <button type="submit" className="af-primary">{buttonLabel}</button>
    </div>
    {error && <div role="alert" className="af-error">{error}</div>}
  </form>
}

function DriverPane({ actions, driver: d }: { actions: Actions; driver: DailyDriver }) {
  const { point: p, page, go, save } = actions
  const tour = tourCounts(d)
  const deliveryFees = total(d.entries, entry => entry.isDeliveryFee ? entry.value : 0)
  const debt = p.debts.find(item => item.day === p.day && item.driverId === d.id)
  return <div className="af-drawer">
    <h2>{d.name}</h2>
    <div className="af-facts">
      <span>Livraisons locales ({d.deliveries.length}) <strong>{money(d.gross)}</strong></span>
      <span>Prépayé <strong>− {money(d.prepaid)}</strong></span>
      <span>Payé au bureau <strong>− {money(d.direct)}</strong></span>
      <span>Déductions validées <strong>− {money(d.deduction)}</strong>
        {deliveryFees > 0 && <> dont <strong>{money(deliveryFees)}</strong> de frais de livraison</>}
      </span>
      <span>À remettre <strong>{money(d.due)}</strong></span>
    </div>
    {d.prepaid > 0 && <div className="af-note af-watch">{money(d.prepaid)} déjà déduits sur les commandes, hors caisse du jour. Ne les saisissez pas à nouveau.</div>}
    {d.warnings.length > 0 && <details className="af-note af-watch" open={page.from === 'Alertes' && !page.returnDay}>
      <summary>{d.warnings.length} point{d.warnings.length > 1 && 's'} à vérifier</summary>
      {d.warnings.map((w, i) => <div key={i}>{w}</div>)}
    </details>}
    {!p.closure && d.left > 0 && <EntryForm key={d.left} point={p} save={save} driver={d}
      done={() => page.returnDay ? go('Alertes', {day: page.returnDay}) : go('Livreurs')} />}
    <details open={page.from === 'Alertes' && !page.returnDay}>
      <summary>Détail des livraisons et des retours</summary>
      {hasTour(d) && <>
        <Line label="Colis remis">{tour.given}</Line>
        <Line label="Colis livrés">{tour.delivered}</Line>
        <Line label="Colis restants">{tour.remaining}</Line>
      </>}
      <Line label="Retours physiques confirmés au stock">{d.returned}</Line>
      <h3 className="af-foot">Livraisons locales de la tournée du {fr(p.day)} ({d.deliveries.length})</h3>
      <DeliveryLines deliveries={d.deliveries} />
    </details>
    {d.entries.length > 0 && <details open><summary>Écritures de la tournée ({d.entries.length})</summary><Records entries={d.entries} /></details>}
    {debt && <>
      <Supplement debt={debt} />
      {debt.entries.length > 0 && <details open><summary>Règlements ultérieurs</summary><Records entries={debt.entries} /></details>}
      <div className="af-flex af-foot">{debt.left > 0 ? <>
        <span className="af-pill">Solde actuel {money(debt.left)}</span>
        <button className="af-link" onClick={() => go('Dettes', { debt: debtKey(debt) })}>Suivre la dette</button>
      </> : <span className="af-pill af-done">Dette soldée</span>}</div>
    </>}
    {page.from && <button className="af-foot" onClick={() => go(page.from!, {day: page.returnDay ?? p.day})}>Retour aux {page.from.toLowerCase()}</button>}
  </div>
}

function OverdueDot() {
  return <span className="af-overdue-dot" role="img" aria-label="Versement en retard" title="Versement en retard" />
}

function Drivers(actions: Actions) {
  const { point: p, page, go, reminders } = actions
  const overdueIds = new Set(reminders.map(d => d.driverId))
  const debts = p.closure ? p.debts.filter(d => d.day === p.day) : []
  const supplements = debts.filter(d => d.lateDeliveries?.length || d.supplement)
  const missing = supplements.filter(item => !p.drivers.some(d => d.id === item.driverId))
  if (!p.drivers.length && !supplements.length) return <div className="af-empty">Aucune tournée ni livraison locale pour le {fr(p.day)}.</div>
  return <>
    {p.closure && <div className="af-total af-flex">
      <div>Tableau figé à la clôture du {fr(p.day)}
        {supplements.length > 0 && <strong className="block af-amber">Compléments depuis la clôture + {money(total(supplements, d => d.supplement))}</strong>}
        {debts.length > 0 && <small className="block">Reste dû actuel pour ces tournées · {money(total(debts, d => d.left))}</small>}
      </div>
      <button className="af-link" onClick={() => go('Dettes')}>Voir les soldes actuels</button>
    </div>}
    {missing.map(d => <div key={d.driverId} className="af-drawer">
      <h3>{overdueIds.has(d.driverId) && <OverdueDot />}{d.driverName} · Hors bilan clôturé</h3>
      <Supplement debt={d} />
      <Records entries={d.entries} />
      {d.left > 0 && <button className="af-link" onClick={() => go('Dettes', { debt: debtKey(d) })}>Régler {money(d.left)}</button>}
    </div>)}
    {p.drivers.length > 0 && <table className="af-table" aria-label="Point des livreurs, montants en FCFA">
      <thead><tr>{['Livreur', 'Remis', 'Livrés', 'Restants', 'À remettre', 'Reçu', 'Reste dû', ''].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
      {p.drivers.map(d => {
        const tour = tourCounts(d)
        const supplement = supplements.find(item => item.driverId === d.id)
        const expanded = page.driver === d.id
        const action = expanded ? 'Fermer' : !p.closure && d.left > 0 ? 'Saisir' : 'Détail'
        return <tbody key={d.id}>
          <tr className={'af-record' + (expanded ? ' af-active' : '')}>
            <td><div className="af-identity"><Avatar name={d.name} /><div className="af-name">
              {overdueIds.has(d.id) && <OverdueDot />}{d.name}
              <small>{d.deliveries.length} livraison{d.deliveries.length > 1 ? 's locales' : ' locale'}</small>
              {supplement && <small className="af-amber">Après clôture + {money(supplement.supplement)}</small>}
            </div></div></td>
            <td data-col="Remis">{tour.given}</td>
            <td data-col="Livrés">{tour.delivered}</td>
            <td data-col="Restants">{tour.remaining}</td>
            <td data-col="À remettre"><b>{fmt(d.due)}</b></td>
            <td data-col="Reçu">{fmt(d.paid)}</td>
            <td data-col="Reste dû">{d.left > 0 ? <span className="af-pill">{money(d.left)}</span>
              : d.left < 0 ? <span className="af-pill af-blue">Surplus {money(-d.left)}</span>
              : <span className="af-pill af-done">{d.due ? 'Soldé' : 'Aucun dû'}</span>}</td>
            <td><button className="af-action" aria-expanded={expanded} aria-label={action + ' · ' + d.name}
              onClick={() => go('Livreurs', { driver: expanded ? undefined : d.id })}>{action}</button></td>
          </tr>
          {expanded && <tr className="af-expand"><td colSpan={8} className="af-detail"><DriverPane actions={actions} driver={d} /></td></tr>}
        </tbody>
      })}
    </table>}
    <div className="af-total af-flex">
      <span>{total(p.drivers, d => d.returned)} retours physiques confirmés au stock</span>
      <b>Net de caisse &nbsp; {money(p.net)}</b>
    </div>
  </>
}

function CallerBalances({ callers }: { callers: DailyCaller[] }) {
  // Les anciennes clôtures n'ont pas de soldes par appelant.
  if (!callers.length) return null
  let carry = 0, due = 0, left = 0, unpaid = 0, extra = 0
  for (const c of callers) {
    if (c.carryIn == null || c.due == null || c.remaining == null) return null
    carry += c.carryIn
    due += c.due
    left += c.remaining
    if (c.remaining > 0) unpaid++
    extra += Math.max(0, c.amount - c.due)
  }
  return <section className="af-panel af-caller-balances" aria-label="Soldes des appelants">
    <Metric label="Report antérieur" value={carry}>
      Depuis le 20 déc. 2026
    </Metric>
    <Metric label="Dû cumulé" value={due}>
      Report + dû du jour
    </Metric>
    <Metric label="Reste à recevoir" value={left} tone={unpaid ? 'af-amber' : 'af-green'}>
      {unpaid ? `${unpaid} appelant${unpaid > 1 ? 's' : ''}` : 'Tout est réglé'}
      {extra > 0 && ` · Surplus non déduit de ${money(extra)}`}
    </Metric>
  </section>
}

function CallerMetrics({ callers }: { callers: DailyCaller[] }) {
  const recorded = callers.filter(c => c.history.length).length
  const payments = callers.flatMap(c => c.payments ? [c.payments] : [])
  const known = payments.length === callers.length
  const shipments = total(payments, p => p.expedition.count)
  const express = total(payments, p => p.express.count)
  const unit = expressUnitAmount(callers)
  const parcels = (count: number) => known ? fmt(count) + ' colis' : 'Détail indisponible'
  return <><section className="af-logistics af-caller-metrics" aria-label="Montants dus et reçus des appelants">
    <div><span><Truck size={16} />Expédition 100 %</span>
      <b>{known ? money(total(payments, p => p.expedition.amount)) : '—'}</b><small>{parcels(shipments)}</small></div>
    <div><span><Zap size={16} />Express 10 %</span>
      <b>{known ? money(total(payments, p => p.express.amount)) : '—'}</b>
      <small>{parcels(express)}{unit != null && ` × ${money(unit)}`}</small></div>
    <div><span><PackageCheck size={16} />Dû du jour</span>
      <b>{known ? money(total(payments, p => p.total)) : '—'}</b><small>{parcels(shipments + express)}</small></div>
    <div className="af-rate"><span><Wallet size={16} />Reçu en caisse</span>
      <b>{money(total(callers, c => c.amount))}</b><small>{recorded} saisie{recorded > 1 && 's'} sur {callers.length}</small></div>
  </section>
  <CallerBalances callers={callers} /></>
}

function CallerBreakdown({ point: p }: { point: Point }) {
  const recorded = p.callers.filter(c => c.history.length)
  if (!recorded.length) return null
  return <details className="af-caller-breakdown">
    <summary>Appelants · {money(p.callerTotal)}</summary>
    {recorded.map(c => <Line key={c.id} label={c.name}>{money(c.amount)}</Line>)}
  </details>
}

function CallerPoint({ point: p, save }: Actions) {
  return <DailyCallers day={p.day} callers={p.callers} canWrite={!p.closure} save={save} />
}

function Cash({ point: p, save }: Actions) {
  const [open, setOpen] = useState(false)
  const incoming = p.cash.filter(e => !outflow(e.kind) && e.kind !== 'DEDUCTION')
  const outgoing = p.cash.filter(e => outflow(e.kind))
  const late = incoming.filter(e => e.booked !== e.day)
  const receivers = new Map<string, number>()
  for (const e of incoming) {
    const name = e.receiver || e.driverName || entryLabels[e.kind]
    receivers.set(name, (receivers.get(name) || 0) + e.value)
  }
  return <>
    <div className="af-total">Caisse du {fr(p.day)} · Les encaissements saisis dans « Appelants » sont déjà inclus dans les entrées.</div>
    <div className="af-grid">
      <section>
        <h3>Entrées du {fr(p.day)}</h3>
        {Array.from(receivers, ([name, value]) => <Line key={name} label={name}>{money(value)}</Line>)}
        <CallerBreakdown point={p} />
        <Line label="Entrées totales" tone="af-green">{money(p.totalIn)}</Line>
        {incoming.length > 0 && <details className="af-foot"><summary>Autres encaissements ({incoming.length})</summary><Records entries={incoming} /></details>}
        {late.length > 0 && <details className="af-foot"><summary>Dont tournées antérieures ({late.length})</summary><Records entries={late} /></details>}
      </section>
      <section>
        <h3>Sorties du jour</h3>
        <Records entries={outgoing} />
        <Line label="Sorties totales" tone="af-amber">− {money(p.totalOut)}</Line>
      </section>
    </div>
    <div className="af-total af-flex">
      <div><div className="af-caption">Net de la journée</div><strong className={p.net < 0 ? 'af-red' : 'af-green'}>{money(p.net)}</strong></div>
      {p.closure ? <span className="af-pill af-done">Caisse verrouillée</span>
        : <button onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Fermer' : '+ Mouvement de caisse'}</button>}
    </div>
    {open && !p.closure && <div className="af-drawer"><h3>Mouvement du {fr(p.day)}</h3><EntryForm point={p} save={save} done={() => setOpen(false)} /></div>}
  </>
}

function Debts({ point: p, page, save, go }: Actions) {
  const pending = p.debts.filter(d => d.left > 0)
  const settled = p.debts.filter(d => d.left <= 0)
  const groups = new Map<number, Debt[]>()
  for (const d of pending) {
    if (!groups.has(d.driverId)) groups.set(d.driverId, [])
    groups.get(d.driverId)!.push(d)
  }
  const viewDay = (d: Debt) => <button className="af-link" onClick={() => go('Livreurs', { day: d.day, driver: d.driverId, from: 'Dettes' })}>Voir le point</button>
  return <section className="af-summary">
    <div className="af-flex af-titleline">
      <div><h2>Suivi des dettes</h2><p>Soldes des tournées clôturées au {fr(p.today)}, compléments de livraison inclus.</p></div>
      {page.from === 'Alertes' && <button onClick={() => go('Alertes')}>Retour aux alertes</button>}
    </div>
    {!pending.length && <div className="af-note af-ok">Aucune dette en attente.</div>}
    {Array.from(groups, ([id, debts]) => <section key={id} className="af-end">
      <div className="af-flex af-end">
        <div className="af-identity"><Avatar name={debts[0].driverName} /><h3>{debts[0].driverName}</h3></div>
        <strong className="af-amber af-money">{money(total(debts, d => d.left))}</strong>
      </div>
      {debts.map(d => {
        const key = debtKey(d)
        const expanded = page.debt === key
        return <Fragment key={key}>
          <Box title={<>Tournée du {fr(d.day)} &nbsp; {d.businessAge
            ? <span className="af-pill">{delayLabel(d.businessAge)}</span>
            : <span className="af-pill af-blue">{d.age ? 'En attente' : 'Aujourd’hui'}</span>}</>}
            subtitle={'À la clôture ' + money(d.initial) + (d.supplement ? ' · Complément + ' + money(d.supplement) : '') + ' · Réglé depuis ' + money(debtAmount(d) - d.left)}>
            <b>{money(d.left)}</b>
            <button aria-expanded={expanded} aria-label={(expanded ? 'Fermer' : 'Régler') + ' · ' + d.driverName + ' · ' + fr(d.day)}
              className={expanded ? '' : 'af-primary'} onClick={() => go('Dettes', { debt: expanded ? undefined : key, from: page.from })}>
              {expanded ? 'Fermer' : 'Régler'}
            </button>
          </Box>
          {expanded && <div className="af-paybox">
            <div className="af-flex af-titleline"><div><h3>Règlement de {d.driverName}</h3><p>Tournée du {fr(d.day)}</p></div>{viewDay(d)}</div>
            <Supplement debt={d} />
            <Records entries={d.entries} />
            <EntryForm key={d.revision} point={p} save={save} debt={d} done={() => go(page.from === 'Alertes' ? 'Alertes' : 'Dettes')} />
          </div>}
        </Fragment>
      })}
    </section>)}
    {settled.length > 0 && <details className="af-archive">
      <summary>Dettes soldées ({settled.length})</summary>
      {settled.map(d => <Box title={d.driverName + ' · Tournée du ' + fr(d.day)} key={debtKey(d)}
        subtitle={(d.entries.length ? 'Réglée le ' + fr(d.entries[d.entries.length - 1].booked) : 'Réglée') + (d.supplement ? ' · Dont complément ' + money(d.supplement) : '')}>
        <span className="af-pill af-done">{money(debtAmount(d))} · soldé</span>{viewDay(d)}
      </Box>)}
    </details>}
  </section>
}

function driverReminders(p: Point) {
  const open = (p.overdueDrivers ?? []).map(d => ({
    ...d, debt: null, label: d.paid ? 'Versement partiel' : 'Aucun versement',
  }))
  const closed = p.debts.filter(d => d.left > 0 && d.businessAge).map(d => ({
    ...d, age: d.businessAge!, debt: debtKey(d),
    label: d.supplement ? 'Dette avec complément de livraison' : 'Dette après clôture',
  }))
  return [...open, ...closed].sort((a, b) => a.day.localeCompare(b.day) || a.driverName.localeCompare(b.driverName, 'fr'))
}

function ReminderBanner({ reminders, onClick, disabled }: {
  reminders: ReturnType<typeof driverReminders>; onClick: () => void; disabled: boolean
}) {
  const count = new Set(reminders.map(d => d.driverId)).size
  const oldest = reminders[0]
  if (!oldest) return null
  return <aside className="af-reminder" aria-label="Versements des livreurs en retard">
    <BellRing size={20} aria-hidden="true" />
    <div role="status">
      <strong>{count} livreur{count > 1 && 's'} à relancer · {money(total(reminders, d => d.left))}</strong>
      <span>{reminders.length === 1
        ? `${oldest.driverName} · Tournée du ${fr(oldest.day)}`
        : `Plus ancienne tournée du ${fr(oldest.day)}`} · Dimanche exclu</span>
    </div>
    <button disabled={disabled} onClick={onClick}>Voir les retards <ChevronRight size={15} aria-hidden="true" /></button>
  </aside>
}

function alertsFor(p: Point) {
  const alerts: { title: string; detail: string; driver?: DailyDriver; value?: number; button?: string }[] =
    p.warnings.map(detail => ({ title: 'Point à vérifier', detail }))
  for (const d of p.drivers) {
    if (d.left < 0) alerts.push({ driver: d, title: 'Surplus à vérifier', detail: 'Le surplus reste distinct des autres soldes.', value: -d.left })
    const remaining = tourCounts(d).remaining
    if (remaining > 0 || d.warnings.length) {
      const detail = d.warnings.length === 1 ? d.warnings[0] : d.warnings.length > 1
        ? d.warnings.length + ' points à vérifier'
        : 'Tournées du ' + fr(p.day) + (p.closure ? ' · À la clôture' : ' · Tous types de livraison')
      alerts.push({
        driver: d, detail, button: 'Voir les colis',
        title: remaining ? remaining + ' colis restant' + (remaining > 1 ? 's' : '') : 'Contrôle des tournées',
      })
    }
  }
  return alerts
}

function Alerts({ point: p, go, reminders }: Actions) {
  const alerts = alertsFor(p)
  return <section className="af-summary">
    {!alerts.length && !reminders.length && <div className="af-note af-ok">Aucune alerte à traiter.</div>}
    {reminders.length > 0 && <>
      <div className="af-flex af-titleline">
        <div><h2>Versements en retard</h2><p>Au {fr(p.today)} · Dès le lendemain de la tournée, dimanche exclu.</p></div>
        <strong className="af-late af-money">{money(total(reminders, d => d.left))}</strong>
      </div>
      {reminders.map(d => <Box key={d.day + '-' + d.driverId} name={d.driverName}
        title={<>{d.driverName} <span className="af-pill">{delayLabel(d.age)}</span></>}
        subtitle={`Tournée du ${fr(d.day)} · ${d.label}`}>
        <b className="af-late">{money(d.left)}</b>
        {d.debt
          ? <button className="af-link" aria-label={`Régler · ${d.driverName} · ${fr(d.day)}`}
              onClick={() => go('Dettes', { debt: d.debt, from: 'Alertes' })}>Régler</button>
          : <button className="af-link" aria-label={`Saisir · ${d.driverName} · ${fr(d.day)}`}
              onClick={() => go('Livreurs', { day: d.day, driver: d.driverId, from: 'Alertes', returnDay: p.day })}>Saisir</button>}
      </Box>)}
    </>}
    {alerts.length > 0 && <div className="af-archive">
      <div className="af-titleline"><h2>Point du {fr(p.day)}</h2><p>Versements et retours de colis</p></div>
      {alerts.map((a, i) => <Box key={i} name={a.driver?.name} title={(a.driver ? a.driver.name + ' · ' : '') + a.title} subtitle={a.detail}>
        {a.value !== undefined && <b className="af-amber">{money(a.value)}</b>}
        <button className="af-link" onClick={() => go('Livreurs', { driver: a.driver?.id, from: 'Alertes' })}>{a.button || 'Détail'}</button>
      </Box>)}
    </div>}
  </section>
}

function Closing({ point: p, go, save }: Actions) {
  const [verified, setVerified] = useState('')
  const [note, setNote] = useState('')
  const [confirming, setConfirming] = useState(false)
  const open = total(p.drivers, d => tourCounts(d).remaining)
  const warnings = [...p.warnings, ...p.drivers.flatMap(d => d.warnings.map(w => d.name + ' · ' + w))]
  const needNote = !!(p.left || p.excess || open || warnings.length)
  const equal = verified !== '' && Number(verified) === p.net
  const balances = p.drivers.filter(d => d.left > 0)
  const archives = p.archives.filter(a => a.day !== p.day)
  const inconsistent = p.drivers.some(d => d.due < 0)
  const valid = !inconsistent && equal && (!needNote || !!note.trim())
  const closed = p.closure
  return <section className="af-summary">
    <div className="af-flex af-titleline">
      <div><h2>{closed ? 'Journée clôturée' : 'Contrôle de fin de journée'}</h2><p>{fr(p.day)} · Abidjan</p></div>
      {closed ? <span className="af-pill af-done">Verrouillée</span> : <button onClick={() => go('Caisse')}>Vérifier la caisse</button>}
    </div>
    {closed && <div className="af-note af-ok">Clôturée par {closed.actor} · {stamp(closed.createdAt)}{closed.note && <><br />{closed.note}</>}</div>}
    <div className="af-grid">
      <section><h3>Versements des tournées du {fr(p.day)}</h3>
        <Line label="À remettre">{money(p.due)}</Line>
        <Line label="Reçu sur ces livraisons">{money(p.paid)}</Line>
        <Line label="Dettes à la clôture" tone="af-amber">{money(p.left)}</Line>
        {p.excess > 0 && <Line label="Surplus séparé">{money(p.excess)}</Line>}
        <Line label="Colis restants en tournée">{open}</Line>
      </section>
      <section><h3>Caisse du {fr(p.day)}</h3>
        <CallerBreakdown point={p} />
        <Line label="Entrées réelles">{money(p.totalIn)}</Line>
        <Line label="Sorties, dont M. Nandé">− {money(p.totalOut)}</Line>
        <Line label="Net du jour" tone={p.net < 0 ? 'af-red' : 'af-green'}>{money(p.net)}</Line>
        {closed && <Line label="Net vérifié">{money(closed.verified)}</Line>}
      </section>
    </div>
    {balances.length > 0 && <details open className="af-end">
      <summary>Soldes reportés à la clôture ({balances.length})</summary>
      {balances.map(d => <Line key={d.id} label={d.name}>{money(d.left)}</Line>)}
    </details>}
    {warnings.length > 0 && <details className="af-note af-watch">
      <summary>{warnings.length} point{warnings.length > 1 && 's'} à vérifier avant clôture</summary>
      {warnings.map((w, i) => <div key={i}>{w}</div>)}
    </details>}
    {inconsistent && <div className="af-error" role="alert">Corrigez les montants à remettre négatifs avant la clôture.</div>}
    {closed ? <div className="af-actions"><button className="af-link" onClick={() => go('Dettes')}>Voir les dettes actuelles</button></div>
      : confirming && valid ? <>
        <div className="af-note af-watch">
          <strong>Confirmer la clôture du {fr(p.day)} pour un net de {money(p.net)} ?</strong><br />
          La caisse sera verrouillée. Les livraisons effectuées après clôture s’ajouteront au suivi des dettes de cette tournée. Les règlements entreront en caisse le jour de leur réception.
          {p.day === p.today && <><br />Avant de confirmer, vérifiez que toutes les livraisons et les opérations d’aujourd’hui sont terminées.</>}
          {note && <><br />Note · {note}</>}
        </div>
        <div className="af-actions">
          <button onClick={() => setConfirming(false)}>Modifier</button>
          <button className="af-primary" onClick={() => save(() => dailyPointApi.close(p.day, Number(verified), note.trim(), p.revision), 'Journée clôturée · ' + fr(p.day))}>
            Confirmer la clôture
          </button>
        </div>
      </> : <form className="af-finalize" onSubmit={e => { e.preventDefault(); if (valid) setConfirming(true) }}>
        <div className="af-form">
          <label>Net vérifié, tous modes (FCFA)<input type="number" step={1} required placeholder="Saisir le net constaté" value={verified} onChange={e => setVerified(e.target.value)} /></label>
          <label>Note de clôture{needNote && ' · obligatoire'}<input required={needNote} maxLength={250} placeholder={needNote ? 'Suivi des écarts ou des colis en attente' : 'Facultatif'} value={note} onChange={e => setNote(e.target.value)} /></label>
        </div>
        <div className="af-flex">
          <strong aria-live="polite" className={equal ? 'af-green' : 'af-amber'}>{!verified ? 'Écart à vérifier' : equal ? 'Caisse équilibrée' : 'Écart de ' + money(Number(verified) - p.net) + ' · Vérifiez la caisse'}</strong>
          <button type="submit" className="af-primary" disabled={!valid}>Clôturer la journée</button>
        </div>
      </form>}
    {archives.length > 0 && <details className="af-archive">
      <summary>Autres journées clôturées ({archives.length})</summary>
      {archives.map(a => <div className="af-item" key={a.day}>
        <span>{fr(a.day)} · net {money(a.net)}</span><button onClick={() => go('Clôture', { day: a.day })}>Consulter</button>
      </div>)}
    </details>}
  </section>
}

const views = { Livreurs: Drivers, Appelants: CallerPoint, Caisse: Cash, Dettes: Debts, Alertes: Alerts, Clôture: Closing }

function History({ point: p, go }: Pick<Actions, 'point' | 'go'>) {
  return <section className="af-surface af-summary">
    <div className="af-flex af-titleline">
      <div>
        <h2>Historique des livraisons</h2>
        <p>Journée hors suivi. Ces livraisons ne génèrent ni dette, ni alerte, ni mouvement de caisse.</p>
      </div>
      <button className="af-link" onClick={() => go('Livreurs', { day: p.trackingFrom })}>Début du suivi · {fr(p.trackingFrom)}</button>
    </div>
    {!p.drivers.length && <div className="af-empty">Aucune tournée locale pour le {fr(p.day)}.</div>}
    {p.drivers.map(d => <details key={d.id}>
      <summary>{d.name} · {d.given} remis · {tourCounts(d).delivered} livrés · {d.open} restants</summary>
      <Line label="Retours physiques confirmés">{d.returned}</Line>
      <DeliveryLines deliveries={d.deliveries} />
      <Line label="Valeur des livraisons locales de la tournée">{money(d.gross)}</Line>
    </details>)}
  </section>
}

export default function DailyPoint() {
  const userId = useAuthStore(s => s.user?.id)
  const [params, setParams] = useSearchParams()
  const [page, setPage] = useState<Page>(() => {
    const date = params.get('date')
    const valid = date && /^\d{4}-\d\d-\d\d$/.test(date) && date >= '2000-01-01' && date <= today()
      && Number.isFinite(Date.parse(date)) && shift(date, 0) === date
    const view = params.get('tab')
    return { day: valid ? date : shift(today(), -1),
      tab: view === 'appelants' ? 'Appelants' : view === 'alertes' ? 'Alertes' : 'Livreurs' }
  })
  const { day, tab } = page
  const [saving, setSaving] = useState(false)
  const [writeError, setWriteError] = useState('')
  const locked = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const { data: point, error, isFetching, refetch } = useQuery({
    queryKey: ['daily-point', userId, day],
    queryFn: async () => {
      const data = await dailyPointApi.get(day)
      if (data?.day !== day || !Array.isArray(data.drivers) || !Array.isArray(data.debts)) {
        throw new Error('Réponse invalide du journal de caisse.')
      }
      return data
    },
    staleTime: 0,
    gcTime: 0,
    retry: 1,
    refetchInterval: !page.driver && !page.debt && ['Livreurs', 'Alertes', 'Dettes'].includes(tab) ? 120000 : false,
  })
  useEffect(() => {
    if (!point) return
    root.current?.querySelector('.af-active, .af-paybox')?.scrollIntoView({ block: 'nearest' })
  }, [page, point])

  function go(next: Tab, options?: Partial<Page>) {
    setWriteError('')
    const view = next === 'Appelants' || next === 'Alertes' ? next.toLowerCase() : null
    if ((options?.day && options.day !== day) || view !== params.get('tab')) {
      const updated = new URLSearchParams(params)
      updated.set('date', options?.day ?? day)
      if (view) updated.set('tab', view)
      else updated.delete('tab')
      setParams(updated, { replace: true })
    }
    setPage({ tab: next, day, ...options })
  }

  async function save(write: () => Promise<void>, message: string) {
    if (locked.current || isFetching) return false
    locked.current = true
    setSaving(true)
    setWriteError('')
    try {
      await write()
      toast.success(message)
      await refetch()
      return true
    } catch (err) {
      const detail = messageFor(err, 'Écriture non confirmée. Vérifiez le point avant de réessayer.')
      setWriteError(detail)
      toast.error(detail)
      if (!isAxiosError(err) || !err.response || err.response.status === 409 || err.response.status >= 500) {
        await refetch()
      }
      return false
    } finally {
      locked.current = false
      setSaving(false)
    }
  }

  const View = views[tab]
  const pending = point?.debts.filter(d => d.left > 0).length ?? 0
  const reminders = point ? driverReminders(point) : []
  const alerts = reminders.length + (point ? alertsFor(point).length : 0)
  const maxDate = point?.today || today()
  const minDate = '2000-01-01'
  const historical = !!point && day < point.trackingFrom
  const busy = saving || isFetching
  return <div id="af-point" lang="fr" ref={root} aria-busy={busy}>
    <div className="af-main">
      <header className="af-top">
        <div><h1>Point journalier</h1>
          <div className="af-muted" id="af-description">
            {point && !error && <>
              {historical ? 'Historique des livraisons' : tab === 'Appelants' ? 'Versements des appelants' : <DriverCount point={point} />}
              <span className={'af-pill ' + (point.closure ? 'af-done' : 'af-blue')}>{historical ? 'Lecture seule' : point.closure ? 'Clôturée' : 'Ouverte'}</span>
            </>}
          </div>
        </div>
        <div className="af-tools">
          <div className="af-date">
            <button aria-label="Jour précédent" disabled={saving || day <= minDate} onClick={() => go(tab, { day: shift(day, -1) })}><ChevronLeft size={17} /></button>
            <label><Calendar size={16} />{fr(day)}
              <input type="date" aria-label="Date du point" value={day} min={minDate} max={maxDate} disabled={saving}
                onChange={e => { if (e.target.value && e.target.validity.valid) go(tab, { day: e.target.value }) }} />
            </label>
            <button aria-label="Jour suivant" disabled={saving || day >= maxDate} onClick={() => go(tab, { day: shift(day, 1) })}><ChevronRight size={17} /></button>
          </div>
          <button className="af-refresh" aria-label="Actualiser" title="Actualiser" disabled={busy}
            onClick={() => { setWriteError(''); refetch() }}><RefreshCw size={17} className={isFetching ? 'animate-spin' : ''} /></button>
        </div>
      </header>
      {error ? <div className="af-empty" role="alert">
        {messageFor(error, 'Impossible de charger le point journalier.')}
        <button disabled={busy} onClick={() => refetch()}>Réessayer</button>
      </div> : !point ? <div className="af-empty" role="status">Chargement du point…</div>
        : historical ? <History key={day} point={point} go={go} /> : <>
        {tab !== 'Alertes' && <>
          <ReminderBanner reminders={reminders} disabled={busy} onClick={() => go('Alertes')} />
          <Metrics point={point} tab={tab} />
        </>}
        {writeError && <div className="af-note af-watch" role="alert">{writeError}</div>}
        <fieldset className="af-surface" disabled={busy}>
          <nav aria-label="Consultation du point">
            {tabs.map(item => <button key={item} aria-pressed={item === tab} onClick={() => go(item)}>
              {item}
              {item === 'Dettes' && pending > 0 && <span>{pending}</span>}
              {item === 'Alertes' && alerts > 0 && <span id="af-n-alert">{alerts}</span>}
            </button>)}
          </nav>
          <View key={day + '-' + point.revision} point={point} reminders={reminders} page={page} go={go} save={save} />
        </fieldset>
        <div id="af-info" role="status">{saving ? 'Enregistrement…' : tab === 'Caisse' ? 'Mouvements classés par date de caisse.'
          : tab === 'Alertes' ? 'Alertes internes uniquement · Aucun message envoyé.'
          : tab === 'Dettes' ? 'Solde actualisé après chaque règlement · FCFA'
          : tab === 'Livreurs' ? 'Montants dus par date de tournée · FCFA · Abidjan'
          : 'Montants en FCFA · Heure d’Abidjan'}
          {point.trackingFrom && !saving && tab !== 'Appelants' && <div>Suivi depuis le {fr(point.trackingFrom)} inclus.</div>}
        </div>
      </>}
    </div>
  </div>
}
