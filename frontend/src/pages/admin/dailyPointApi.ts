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
export interface DailyDriver {
  id: number
  name: string
  given: number
  tour?: {given: number; delivered: number; remaining: number}
  unmatched?: number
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
  entries: DailyEntry[]
  revision: string
}
export interface DailyPoint {
  day: string
  today: string
  trackingFrom: string
  revision: string
  drivers: DailyDriver[]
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
  warnings: string[]
}
export interface NewEntry {
  kind: EntryKind
  day: string
  booked: string
  driverId?: number
  value: number
  receiver?: string
  mode?: string
  note?: string
  revision: string
}
const path = '/accounting/daily-point'
export const dailyPointApi = {
  async get(day: string): Promise<DailyPoint> {
    return (await api.get(path, {params: {day}})).data
  },
  async add(entry: NewEntry): Promise<void> {
    await api.post(path + '/entries', {...entry, requestId: crypto.randomUUID()})
  },
  async close(day: string, verified: number, note: string, revision: string): Promise<void> {
    await api.post(path + '/close', {day, verified, note, revision})
  },
}
