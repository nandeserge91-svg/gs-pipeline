import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { AlertCircle, Check, ChevronRight, Eye, Lock, Plus, Radio, RefreshCw, Search, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { api } from '../../lib/api';

type Product = { id: number; code: string; nom: string; actif: boolean };
type Pixel = { id: number; name: string; pixelId: string; tunnelUrls: string[]; productIds: number[]; observe: boolean };
type TunnelState = {
  url: string; productCode: string; pixelId: string; mode: 'legacy' | 'direct' | 'paused';
  ready: boolean; reason: string | null; revision: number;
};
type TunnelAction = { action: 'inspect' } | { action: 'activate' | 'pause'; revision: number };
type Totals = { total: number; delivered: number; cancelled: number; ongoing: number };
type Origin = {
  order: { id: number; status: string };
  ref: string; source: string | null; medium: string | null; metaClick: boolean;
  campaignId: string | null; adsetId: string | null; adId: string | null;
};
type PaidDeliveries = {
  total: number; withAd: number; withClick: number; undated: number;
  recent: { orderId: number; ref: string; deliveredAt: string; adId: string | null; noticeStatus?: string }[];
};
type Origins = { linked: number; clicks: number; withAd: number; unknown: number; recent: Origin[]; paid?: PaidDeliveries };
type Settings = {
  pixels: Pixel[];
  products: Product[];
  eventName: string;
  transmission: false;
  includeValue: boolean;
  observation: { counts: Record<number, Totals>; origins?: Record<number, Origins>; since: string; until: string };
};

const sources: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', audience_network: 'Audience Network', messenger: 'Messenger',
  meta: 'Meta', google: 'Google', tiktok: 'TikTok', whatsapp: 'WhatsApp',
};
const statuses: Record<string, string> = {
  NOUVELLE: 'Nouvelle', A_APPELER: 'À appeler', VALIDEE: 'Validée', ANNULEE: 'Annulée',
  INJOIGNABLE: 'Injoignable', ASSIGNEE: 'Assignée', LIVREE: 'Livrée', REFUSEE: 'Refusée',
  ANNULEE_LIVRAISON: 'Annulée en livraison', RETOURNE: 'Retournée',
};

const deliveryDate = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Abidjan', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
});

const noticeLabels: Record<string, string> = {
  pending: 'En attente d’envoi au site',
  sending: 'Envoi au site en cours',
  retry: 'Nouvelle tentative d’envoi prévue',
  sent: 'Reçu par Meta · Attribution à une publicité non garantie',
  ignored: 'Envoi ignoré par le site',
  rejected: 'Envoi refusé par le site',
  uncertain: 'Réception par Meta incertaine · À vérifier',
  ineligible: 'Vente non éligible à l’envoi',
  failed: 'Échec de l’envoi · À vérifier',
};

function NoticeStatus({ status }: { status: string }) {
  const color = status === 'sent' ? 'font-semibold text-emerald-800' :
    ['rejected', 'uncertain', 'failed'].includes(status) ? 'font-semibold text-amber-900' : 'text-slate-700';
  const label = noticeLabels[status];
  return <p className={'mt-0.5 ' + color}>{typeof label === 'string' ? label : 'État de l’envoi à vérifier'}</p>;
}

function PaidDeliverySummary({ paid }: { paid: PaidDeliveries }) {
  return <section className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
    <h4 className="flex flex-wrap items-center gap-x-2 font-semibold">
      <span className="text-xl tabular-nums">{paid.total}</span>
      {paid.total === 1 ? 'vente encaissée' : 'ventes encaissées'} sur les 7 derniers jours
    </h4>
    <p className="mt-1 leading-5">Le statut « Livrée » confirme le paiement du client. La date de livraison fait foi, même si la commande est plus ancienne. Une correction du statut met le total à jour.</p>
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
      <span><b>{paid.withClick}</b> avec un identifiant de clic Meta</span>
      <span><b>{paid.withAd}</b> avec un identifiant d’annonce</span>
    </div>
    {paid.undated > 0 && <p className="mt-2 rounded-lg bg-amber-50 p-2 leading-5 text-amber-900">
      {paid.undated === 1 ? '1 vente encaissée sans date de livraison est exclue' :
        paid.undated + ' ventes encaissées sans date de livraison sont exclues'} du total de la semaine.
    </p>}
    {paid.recent.length > 0 && <details className="mt-2">
      <summary className="cursor-pointer py-1 font-semibold">Dernières ventes encaissées ({paid.recent.length})</summary>
      <ul className="divide-y divide-emerald-200">
        {paid.recent.map(r => <li key={r.orderId} className="grid gap-x-2 py-2 leading-5 sm:grid-cols-2">
          <div className="break-words">
            <b>N° {r.orderId}</b> · <time dateTime={r.deliveredAt}>{deliveryDate.format(new Date(r.deliveredAt))}</time>
            <span className="block break-all">{r.ref}</span>
          </div>
          <div>
            <span className="break-all">{r.adId ? 'Annonce ' + r.adId : 'Annonce non identifiée'}</span>
            {r.noticeStatus && <NoticeStatus status={r.noticeStatus} />}
          </div>
        </li>)}
      </ul>
    </details>}
  </section>;
}

function TunnelOrigins({ data, cfaOnly }: { data: Origins; cfaOnly: boolean }) {
  return <section className="mx-4 mb-4 rounded-xl border border-blue-100 bg-blue-50/40 px-3 py-3 text-xs text-slate-700 sm:mx-5">
    <h3 className="mb-2 text-sm font-semibold text-slate-900">{cfaOnly ? 'Comble-Fente Auto · Livraisons locales du tunnel' : 'Livraisons locales des tunnels associés à ce pixel'}</h3>
    {data.paid && <PaidDeliverySummary paid={data.paid} />}
    <h4 className="font-semibold text-slate-900">Origine des commandes créées sur les 7 derniers jours</h4>
    {data.linked === 0 ? <p className="mt-2">Aucune commande reliée sur cette période.</p> : <>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
        <span><b>{data.linked}</b> {data.linked === 1 ? 'commande reliée' : 'commandes reliées'}</span>
        <span><b>{data.clicks}</b> avec un identifiant de clic Meta</span>
        <span><b>{data.withAd}</b> avec un identifiant d’annonce</span>
        <span><b>{data.unknown}</b> d’origine inconnue</span>
      </div>
      <p className="mt-2 leading-5 text-slate-600">Les indications viennent du lien ouvert par le client. Une même commande peut avoir un clic et une annonce. Meta n’a pas confirmé l’attribution.</p>
      <details className="mt-2">
        <summary className="cursor-pointer py-1 font-semibold text-blue-800">Dernières commandes reliées ({data.recent.length})</summary>
        <ul className="mt-1 divide-y divide-blue-100">
          {data.recent.map(r => <li key={r.order.id} className="grid gap-1 py-2 leading-5 sm:grid-cols-2">
            <div>
              <div className="font-medium text-slate-900">N° {r.order.id} · {data.paid && r.order.status === 'LIVREE'
                ? 'Livrée et encaissée' : statuses[r.order.status] ?? r.order.status}</div>
              <div className="break-all text-slate-500">{r.ref}</div>
              <div>{r.source ? sources[r.source] ?? r.source : r.metaClick ? 'Meta' : 'Source inconnue'}
                {r.medium && ' · ' + r.medium}{r.metaClick && ' · Clic Meta détecté'}</div>
            </div>
            <div className="min-w-0 break-words tabular-nums">
              <div>Campagne <span className="break-all">{r.campaignId ?? '—'}</span></div>
              <div>Ensemble <span className="break-all">{r.adsetId ?? '—'}</span></div>
              <div>Annonce <span className="break-all">{r.adId ?? '—'}</span></div>
            </div>
          </li>)}
        </ul>
      </details>
    </>}
  </section>;
}

const key = ['meta-settings'];
const cfaUrl = 'https://africastoresh.site/comble-fente-auto/';
const empty: Pixel = { id: 0, name: '', pixelId: '', tunnelUrls: [''], productIds: [], observe: false };
const primary = 'inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const input = 'w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
const normalize = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const searchProduct = (p: Product) => p.code + ' ' + p.nom;
const errorText = (e: unknown) => isAxiosError(e) && typeof e.response?.data?.error === 'string'
  ? e.response.data.error : 'Impossible de joindre AFGestion. Réessaie dans un instant.';

function TunnelDelivery({ pixel, url }: { pixel: Pixel; url: string }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const control = useMutation({
    mutationFn: async (request: TunnelAction) => {
      const { data } = await api.post<TunnelState>('/meta-settings/pixels/' + pixel.id + '/delivery', { url, ...request });
      if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') throw new Error(data.error);
      if (data?.url !== url || !['legacy', 'direct', 'paused'].includes(data.mode) ||
        !Number.isSafeInteger(data.revision) || data.revision < 0 || typeof data.ready !== 'boolean' ||
        typeof data.productCode !== 'string' || typeof data.pixelId !== 'string' ||
        (data.reason !== null && typeof data.reason !== 'string') || (data.ready && data.pixelId !== pixel.pixelId)) {
        throw new Error('Réponse du tunnel invalide. Vérifie à nouveau ce tunnel.');
      }
      return data;
    },
    retry: false,
  });
  const state = control.data;
  const pause = state?.mode === 'direct';
  const button = pause ? 'Mettre en pause' : state?.mode === 'paused' ? 'Réactiver à la livraison' : 'Activer à la livraison';
  const pauseText = 'Le site envoie seulement Lead pour les nouvelles commandes. Les commandes déjà enregistrées en mode direct restent suivies à la livraison.';
  const directText = 'Le site envoie Lead sans montant à la commande, puis Purchase avec le montant en FCFA quand la commande locale passe à « Livrée ».';
  return <section aria-labelledby={id} aria-busy={control.isPending}
    className="mx-4 mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm sm:mx-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-48">
        <h3 className="font-semibold">Envoi à Meta via le site</h3>
        <p id={id} className="mt-1 break-all text-xs text-slate-600">{url}</p>
      </div>
      <button type="button" data-check-tunnel aria-describedby={id} className={secondary + ' !text-blue-700'}
        disabled={control.isPending} onClick={() => control.mutate({ action: 'inspect' })}>
        {control.isPending ? (control.variables.action === 'inspect' ? 'Vérification…' : 'Mise à jour…') : 'Vérifier le tunnel'}
      </button>
    </div>
    {control.isError && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-rose-800">
      {isAxiosError(control.error) ? errorText(control.error) : control.error.message}
    </p>}
    <div aria-live="polite">
      {state && <div className="mt-3 space-y-1 border-t pt-3 text-slate-700">
        <p className="break-all text-xs">{state.productCode} · Pixel {state.pixelId}</p>
        {pause ? state.ready ? <><p className="font-semibold text-emerald-800">Achat à la livraison activé</p><p>{directText}</p></>
          : <p className="font-semibold text-amber-900">Mode livraison activé sur le site · Configuration à vérifier</p>
          : state.mode === 'paused' ? <><p className="font-semibold text-amber-900">Achat à la livraison en pause</p><p>{pauseText}</p></>
          : <p className="font-semibold">Suivi d’origine inchangé{state.productCode.toUpperCase() === 'SERUM-OR' && ' · Purchase envoyé dès la commande'}</p>}
        {(!state.ready || state.reason) && <p className="rounded-lg bg-amber-50 p-2 text-amber-900">
          {state.reason || 'Ce tunnel ne peut pas encore être activé. Vérifie le connecteur et les associations du pixel.'}
        </p>}
      </div>}
    </div>
    {state && state.pixelId === pixel.pixelId && (pause || state.ready) && <>
      <button type="button" className={'mt-3 ' + (pause ? secondary : primary)} aria-describedby={id}
        aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>{button}</button>
      <dialog ref={dialog} aria-labelledby={id + '-title'}
        className="m-auto max-h-[92dvh] w-[94vw] max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-950/50">
        <h3 id={id + '-title'} className="text-lg font-bold">{pause ? 'Mettre les achats à la livraison en pause ?' : 'Activer les achats à la livraison ?'}</h3>
        <div className="break-all rounded-lg bg-slate-50 p-3"><strong>{state.productCode}</strong> · Pixel {state.pixelId}<p>{url}</p></div>
        <p>{pause ? pauseText : directText}</p>
        {state.mode === 'legacy' && <p className="font-medium text-amber-900">Seules les nouvelles commandes sont concernées. Une pause suspend les achats des nouvelles commandes sans rétablir le suivi d’origine.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={secondary} onClick={() => dialog.current?.close()}>Annuler</button>
          <button type="button" className={primary} onClick={() => {
            dialog.current?.close();
            control.mutate({ action: pause ? 'pause' : 'activate', revision: state.revision });
          }}>{pause ? 'Confirmer la pause' : 'Confirmer l’activation'}</button>
        </div>
      </dialog>
    </>}
  </section>;
}

function PixelDialog({ initial, settings, close }: { initial: Pixel; settings: Settings; close: (savedId?: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(initial.tunnelUrls.length ? initial : { ...initial, tunnelUrls: [''] });
  const [search, setSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const disconnect = initial.observe && (confirmDelete || !draft.observe || initial.pixelId !== draft.pixelId.trim() ||
    initial.productIds.some(id => !draft.productIds.includes(id)) ||
    initial.tunnelUrls.some(url => !draft.tunnelUrls.some(next => next.trim().replace(/\/+$/, '') + '/' === url)));
  const client = useQueryClient();
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const change = useMutation({
    mutationFn: async (remove: boolean) => {
      const path = '/meta-settings/pixels';
      const { id, name, pixelId, tunnelUrls, productIds, observe } = draft;
      const payload = { name: name.trim(), pixelId: pixelId.trim(), tunnelUrls: tunnelUrls.map(url => url.trim()), productIds, observe };
      if (remove) return api.delete(path + '/' + id);
      if (id) return api.put(path + '/' + id, payload);
      return api.post(path, payload);
    },
    onSuccess: async (response, remove) => {
      await client.invalidateQueries({ queryKey: key });
      toast.success(remove ? 'Configuration supprimée dans AFGestion.' : 'Configuration enregistrée dans AFGestion.');
      close(remove ? undefined : response.data.id);
    },
  });
  const assigned = new Map<number, string>();
  for (const p of settings.pixels) {
    if (p.id !== draft.id) for (const id of p.productIds) assigned.set(id, p.name);
  }
  const list = settings.products.filter(p => normalize(searchProduct(p)).includes(normalize(search)));
  const toggle = (id: number, selected: boolean) => {
    const productIds = selected ? [...draft.productIds, id] : draft.productIds.filter(item => item !== id);
    setDraft({ ...draft, productIds, observe: draft.observe && productIds.length > 0 });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!change.isPending && !confirmDelete) change.mutate(false);
  };
  return (
    <dialog ref={dialog} aria-labelledby="meta-title" onCancel={e => {e.preventDefault(); if (!change.isPending) close();}}
      className="m-auto max-h-[92dvh] w-[94vw] max-w-xl overflow-y-auto rounded-2xl bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
        <h2 id="meta-title" className="text-lg font-bold">{confirmDelete ? 'Retirer ce pixel d’AFGestion ?' : draft.id ? 'Configurer le pixel' : 'Ajouter un pixel'}</h2>
        <button type="button" disabled={change.isPending} onClick={() => close()} aria-label="Fermer" className="rounded-lg p-2 hover:bg-slate-100"><X size={19} /></button>
      </div>
      {change.isError && <p role="alert" className="sticky top-0 z-10 mx-5 mt-4 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{errorText(change.error)}</p>}
      {disconnect && <p role="alert" className="mx-5 mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        Retirer une association ou désactiver l’observation interrompt l’envoi des achats concernés, y compris pour les livraisons en attente. Pour suspendre uniquement les nouvelles commandes d’un tunnel compatible, utilise « Mettre en pause ».
      </p>}
      {confirmDelete ? (
        <div className="space-y-5 p-5 text-sm">
          <p>Les associations de <strong>{initial.name}</strong> seront retirées. Le pixel sur Meta, les produits et les commandes resteront intacts.</p>
          <div className="flex justify-end gap-2">
            <button type="button" disabled={change.isPending} className={secondary} onClick={() => {change.reset(); setConfirmDelete(false);}}>Annuler</button>
            <button type="button" disabled={change.isPending} className={primary + ' !bg-rose-700'} onClick={() => change.mutate(true)}>Retirer</button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit}>
          <fieldset disabled={change.isPending} className="min-w-0 space-y-4 p-5 text-sm">
            <label className="block font-semibold">Nom du pixel
              <input required maxLength={100} className={input + ' mt-1.5 font-normal'} value={draft.name} placeholder="Ex. PhotoGray"
                onChange={e => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="block font-semibold">Identifiant du pixel Meta
              <input required type="text" inputMode="numeric" pattern="[1-9][0-9]{4,24}" maxLength={25} title="5 à 25 chiffres, sans zéro au début"
                className={input + ' mt-1.5 font-mono font-normal'} value={draft.pixelId} autoComplete="off"
                onChange={e => setDraft({ ...draft, pixelId: e.target.value.trim() })} />
              <span className="mt-1 block text-xs font-normal text-slate-500">Utilise l’identifiant numérique public. Ne colle aucun jeton d’accès ici.</span>
            </label>
            <fieldset className="min-w-0">
              <legend className="font-semibold">Pages de vente</legend>
              {draft.tunnelUrls.map((url, index) => <div key={index} className="mt-1.5 flex gap-2">
                <input type="url" aria-label={'Adresse du tunnel ' + (index + 1)} className={input} value={url}
                  placeholder="https://africastoresh.site/mon-produit/" required maxLength={500}
                  onChange={e => setDraft({ ...draft, tunnelUrls: draft.tunnelUrls.map((item, i) => index === i ? e.target.value : item) })} />
                {draft.tunnelUrls.length > 1 && <button type="button" className={secondary} aria-label={'Retirer le tunnel ' + (index + 1)}
                  onClick={() => setDraft({ ...draft, tunnelUrls: draft.tunnelUrls.filter((_, i) => i !== index) })}><X size={14} /></button>}
              </div>)}
              <p className="mt-1 text-xs text-slate-500">Adresse HTTPS sans paramètres publicitaires. L’ajout ici ne modifie pas la boutique.</p>
              <button type="button" className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-blue-700"
                onClick={() => setDraft({ ...draft, tunnelUrls: [...draft.tunnelUrls, ''] })}><Plus size={15} />Ajouter un tunnel à ce pixel</button>
            </fieldset>
            <div>
              <label className="block font-semibold" htmlFor="meta-product-filter">Produits associés ({draft.productIds.length})</label>
              <input id="meta-product-filter" type="search" className={input + ' my-2'} placeholder="Rechercher un produit ou un code"
                value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
              <div className="max-h-44 divide-y overflow-y-auto rounded-xl border">
                {list.length === 0 && <p className="p-3 text-slate-500">Aucun produit trouvé.</p>}
                {list.map(p => {
                  const checked = draft.productIds.includes(p.id);
                  const blocked = assigned.has(p.id) || (!p.actif && !checked);
                  return <label key={p.id} className={'flex items-center gap-3 px-3 py-2 ' + (blocked ? 'text-slate-500' : 'cursor-pointer hover:bg-blue-50')}>
                    <input type="checkbox" className="h-4 w-4 shrink-0 accent-blue-700" disabled={blocked} checked={checked}
                      onChange={e => toggle(p.id, e.target.checked)} />
                    <span className="min-w-0 break-words">{p.nom}
                      <small className="block break-all text-slate-500">{p.code}{!p.actif && ' · Inactif'}{assigned.has(p.id) && ' · Déjà associé à ' + assigned.get(p.id)}</small>
                    </span>
                  </label>;
                })}
              </div>
            </div>
            <label className="flex items-start gap-3 rounded-xl bg-sky-50 p-3">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-blue-700" disabled={!draft.productIds.length}
                checked={draft.observe} onChange={e => setDraft({ ...draft, observe: e.target.checked })} />
              <span><strong>Observer les livraisons dans AFGestion</strong>
                <span className="mt-1 block text-xs leading-5 text-slate-600">{draft.productIds.length ? 'Affiche les statuts sur 7 jours et active automatiquement l’envoi pour Comble-Fente Auto. Pour les autres tunnels compatibles, enregistre puis clique sur « Vérifier le tunnel » pour choisir le mode d’envoi.' : 'Associe au moins un produit pour activer le suivi local.'}</span>
              </span>
            </label>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
              {!!draft.id && <button type="button" className="mr-auto rounded-lg p-2 text-rose-700 hover:bg-rose-50" title="Retirer le pixel" aria-label="Retirer le pixel"
                onClick={() => {change.reset(); setConfirmDelete(true);}}><Trash2 size={18} /></button>}
              <button type="button" className={secondary} onClick={() => close()}>Annuler</button>
              <button type="submit" className={primary} disabled={!draft.name.trim()}><Check size={16} />{change.isPending ? 'Enregistrement…' : 'Enregistrer'}</button>
            </div>
          </fieldset>
        </form>
      )}
    </dialog>
  );
}

export default function MetaSettings() {
  const [editing, setEditing] = useState<Pixel | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await api.get<Settings>('/meta-settings')).data,
    gcTime: 0,
    retry: false,
  });
  const data = query.data;
  if (query.isError) return <div role="alert" className="space-y-4 rounded-2xl bg-white p-6">
    <h1 className="text-xl font-bold">Suivi Meta indisponible</h1><p>{errorText(query.error)}</p>
    <button className={secondary} onClick={() => query.refetch()}>Réessayer</button>
  </div>;
  if (!data) return <p role="status" className="p-6 text-slate-600">Chargement des pixels…</p>;
  const products = new Map(data.products.map(p => [p.id, p]));
  const linked = (p: Pixel) => p.productIds.map(id => products.get(id)).filter((x): x is Product => !!x);
  const visible = data.pixels.filter(p =>
    (filter === 'all' || (filter === 'observe' ? p.observe : filter === 'missing' ? !p.productIds.length : !p.observe))
    && normalize([p.name, p.pixelId, ...p.tunnelUrls, ...linked(p).map(searchProduct)].join(' ')).includes(normalize(search))
  );
  const observed = data.pixels.filter(p => p.observe).length;
  const count = data.pixels.length;
  const closeEditor = (savedId?: number) => {
    setEditing(null);
    if (!savedId) return;
    if (!visible.some(p => p.id === savedId)) {
      setSearch('');
      setFilter('all');
    }
    requestAnimationFrame(() => {
      const check = document.querySelector<HTMLButtonElement>('#meta-pixel-' + savedId + ' [data-check-tunnel]');
      check?.focus({ preventScroll: true });
      check?.scrollIntoView({ block: 'nearest' });
    });
  };
  return (
    <div className="mx-auto max-w-6xl space-y-5 text-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold tracking-tight sm:text-3xl"><Radio className="text-blue-700" size={28} /> Suivi Meta</h1>
          <p className="mt-1.5 text-sm text-slate-600">Associe tes tunnels de vente, tes pixels et tes produits.</p>
        </div>
        <button onClick={() => setEditing(empty)} className={primary}><Plus size={18} />Ajouter un pixel</button>
      </header>
      <section className="flex items-start gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
        <Lock size={18} className="mt-0.5 shrink-0 text-blue-700" />
        <div className="min-w-0"><h2 className="font-semibold">Paiement à la livraison</h2>
          {data.includeValue && data.eventName === 'Purchase' ? <>
            <p className="mt-1 leading-5">Sur un tunnel actif, le site envoie <strong>Lead sans montant</strong> à la commande. Dès la validation « Livrée » d’une commande locale reliée, AFGestion prévient le site qui envoie à Meta <strong>Purchase avec le montant de la commande en FCFA</strong> (XOF).</p>
            <p className="mt-1 leading-5">Comble-Fente Auto fonctionne automatiquement en observation. Pour les autres tunnels, le site doit intégrer le connecteur. Après enregistrement, vérifie puis active chaque tunnel compatible séparément.</p>
          </> : <p className="mt-1 leading-5">Le suivi des livraisons reste local. AFGestion n’envoie aucun événement directement à Meta.</p>}
        </div>
      </section>
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div>
            <h2 className="font-bold">Pixels enregistrés ({count})</h2>
            <p className="mt-1 text-xs text-slate-500">{observed} en observation · {count - observed} en brouillon</p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <label className="relative min-w-0 flex-1">
              <Search size={16} className="absolute left-3 top-3 text-slate-500" />
              <input type="search" aria-label="Rechercher un pixel ou un produit" value={search} placeholder="Pixel ou produit" className={input + ' pl-9 sm:w-48'} onChange={e => setSearch(e.target.value)} />
            </label>
            <select aria-label="Filtrer les pixels" value={filter} onChange={e => setFilter(e.target.value)} className={input + ' !w-auto !px-2'}>
              <option value="all">Tous</option><option value="observe">En observation</option><option value="draft">Brouillons</option><option value="missing">Sans produit</option>
            </select>
            <button type="button" className={secondary} onClick={() => query.refetch()} aria-label="Actualiser" disabled={query.isFetching}><RefreshCw size={16} className={query.isFetching ? 'animate-spin' : ''} /></button>
          </div>
        </div>
        {observed > 0 && <p className="mx-4 mb-4 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />Les totaux par produit regroupent les commandes locales créées sur les 7 derniers jours, toutes sources confondues. Le détail par pixel concerne uniquement les commandes reliées à ses tunnels.
        </p>}
        <div className="divide-y border-t">
          {visible.map(p => {
            const totals = data.observation.counts[p.id];
            const attached = linked(p);
            const origins = data.observation.origins?.[p.id];
            return <div key={p.id} id={'meta-pixel-' + p.id}>
              <button onClick={() => setEditing(p)} type="button" aria-label={'Configurer ' + p.name}
              className="grid w-full grid-cols-[1fr_auto] items-center gap-2 px-4 py-4 text-left text-sm hover:bg-slate-50 sm:px-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] md:gap-x-5">
              <span className="min-w-0">
                <strong className="block break-words">{p.name}</strong>
                <span className="mt-0.5 block break-all text-xs tabular-nums text-slate-500">Pixel {p.pixelId}</span>
                {p.tunnelUrls.map(url => <span key={url} className="mt-1 block break-all text-xs text-blue-700">{url.replace(/^https:\/\//, '')}</span>)}
              </span>
              <span className="col-start-1 row-start-2 min-w-0 break-words text-xs text-slate-600 md:col-auto md:row-auto md:text-sm">
                {attached.length ? attached.map(a => <span key={a.id} className="block">{a.nom}{!a.actif && ' (inactif)'}<small className="block break-all text-slate-500">{a.code}</small></span>) : <span className="text-amber-800">Produit à associer</span>}
              </span>
              <span className={'inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ' + (p.observe ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-600')}>
                {p.observe && <Eye size={14} />}{p.observe ? 'Observation' : 'Brouillon'}
              </span>
              <ChevronRight size={17} className="hidden text-slate-400 md:block" />
              {totals && <span className="col-span-full flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <span><b>{totals.total}</b> commandes</span><span><b>{totals.delivered}</b> livrées</span>
                <span><b>{totals.cancelled}</b> annulées, refusées ou retournées</span><span><b>{totals.ongoing}</b> en cours</span>
              </span>}
              </button>
              {p.tunnelUrls.filter(url => url !== cfaUrl).map(url =>
                <TunnelDelivery key={[url, p.pixelId, p.observe, ...p.productIds].join('|')} url={url} pixel={p} />
              )}
              {origins && <TunnelOrigins data={origins} cfaOnly={p.tunnelUrls.length === 1 && p.tunnelUrls[0] === cfaUrl} />}
            </div>;
          })}
          {!visible.length && <p className="p-8 text-center text-sm text-slate-600">{!count ? 'Ajoute ton premier pixel pour associer tes produits.' : 'Aucun pixel ne correspond à la recherche.'}</p>}
        </div>
      </section>
      {editing && <PixelDialog initial={editing} settings={data} close={closeEditor} />}
    </div>
  );
}
