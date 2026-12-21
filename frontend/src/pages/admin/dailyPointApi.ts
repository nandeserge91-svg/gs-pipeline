import { api } from '@/lib/api'

export const entryLabels = {
  RECEIPT: 'Versement livreur',
  DIRECT: 'Paiement direct du client',
  DEDUCTION: 'Déduction validée',
  SHIPPING: 'Frais d’expédition',
  NANDE: 'Remise à M. Nandé',
  EXPENSE: 'Autre sortie',
  UTB: 'Encaissement UTB',
  INCOME: 'Autre entrée',
}
export type EntryKind = keyof typeof entryLabels
export const paymentModes = ['Espèces', 'Wave', 'Orange Money', 'Mobile Money', 'Dépôt bancaire', 'Autre']
export interface DailyEntry {
  id: number
  kind: EntryKind
  isDeliveryFee?: boolean
  day: string
  booked: string
  driverId: number | null
  driverName: string
  value: number
  receiver: string
  mode: string
  note: string
  actor: string
  createdAt: string
}
interface PaymentCount {
  count: number
  amount: number
}
export interface CallerPayments {
  expedition: PaymentCount
  express: PaymentCount & { unitAmount?: number }
  total: number
  items: { ref: string; type: 'EXPEDITION' | 'EXPRESS'; amount: number; at: string }[]
}
export interface DailyCaller {
  id: number
  name: string
  active: boolean
  amount: number
  payments?: CallerPayments
  carryIn?: number
  carryDays?: {day: string; amount: number}[]
  due?: number
  remaining?: number
  history: {id: number; amount: number; actor: string; createdAt: string}[]
}

// Les anciennes clôtures ne précisent aucun forfait. Leurs montants restent figés.
export function expressUnitAmount(callers: DailyCaller[]) {
  const unit = callers[0]?.payments?.express.unitAmount
  return unit && callers.every(c => c.payments?.express.unitAmount === unit) ? unit : undefined
}

export interface DailyDriver {
  id: number
  name: string
  given: number
  tour?: {given: number; delivered: number; remaining: number}
  returned: number
  open: number
  deliveries: {id: number; ref: string; product: string; amount: number; prepaid: number; deliveryDay?: string | null; tourDay?: string | null}[]
  warnings: string[]
  gross: number
  prepaid: number
  direct: number
  deduction: number
  due: number
  paid: number
  left: number
  entries: DailyEntry[]
}
export interface Debt {
  day: string
  driverId: number
  driverName: string
  initial: number
  supplement: number
  lateDeliveries: DailyDriver['deliveries']
  left: number
  age: number
  businessAge?: number
  entries: DailyEntry[]
  revision: string
}
export interface OverdueDriver {
  day: string
  driverId: number
  driverName: string
  due: number
  paid: number
  left: number
  age: number
}
export interface DailyPoint {
  day: string
  today: string
  trackingFrom: string
  revision: string
  drivers: DailyDriver[]
  callers: DailyCaller[]
  callerTotal: number
  due: number
  paid: number
  left: number
  excess: number
  cash: DailyEntry[]
  totalIn: number
  totalOut: number
  net: number
  closure: {actor: string; createdAt: string; note: string; verified: number} | null
  archives: {day: string; net: number}[]
  debts: Debt[]
  overdueDrivers?: OverdueDriver[]
  warnings: string[]
}
export interface NewEntry {
  kind: EntryKind
  day: string
  booked: string
  driverId?: number
  value: number
  deliveryFee?: number
  receiver?: string
  mode?: string
  note?: string
  revision: string
}
const path = '/accounting/daily-point'
export const dailyPointApi = {
  async get(day: string): Promise<DailyPoint> {
    const {data} = await api.get<DailyPoint>(path, {params: {day}})
    return {...data, callers: data.callers ?? [], callerTotal: data.callerTotal ?? 0}
  },
  async setCaller(entry: {
    day: string; callerId: number; previousId: number | null; amount: number
    expectedCarryIn?: number; expectedDue?: number
  }): Promise<void> {
    await api.post(path + '/callers', {...entry, requestId: crypto.randomUUID()})
  },
  async add(entry: NewEntry): Promise<void> {
    await api.post(path + '/entries', {...entry, requestId: crypto.randomUUID()})
  },
  async close(day: string, verified: number, note: string, revision: string): Promise<void> {
    await api.post(path + '/close', {day, verified, note, revision})
  },
}
