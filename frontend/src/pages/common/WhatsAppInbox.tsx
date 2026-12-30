import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronDown, AlertCircle, ImagePlus, Loader2, MessageCircle, MessagesSquare,
  MonitorSmartphone, Plus, Power, QrCode, RefreshCw, Search, Send, ShieldCheck, ShoppingBag, Smartphone, X, Zap } from 'lucide-react';
import { QuickPicker, TemplateManager } from './WhatsAppReplies';
import { CatalogManager, CommerceDialog, useCustomer, type ShopView } from './WhatsAppCommerce';
import { WhatsAppVoice } from './WhatsAppVoice';
import { WhatsAppPhoto } from './WhatsAppPhoto';
import { useInboxChanges } from './useInboxChanges';
import { prepareWhatsAppPhoto } from '@/utils/whatsAppPhoto';
import { isAxiosError } from 'axios';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import './WhatsAppInbox.css';

const connectionReasons = {
  conflict: 'WhatsApp signale un conflit de session. Vérifiez les appareils connectés au téléphone avant de réessayer.',
  expired: 'Le QR code a expiré. Relancez la connexion pour en obtenir un nouveau.',
  timeout: 'Le délai de connexion est dépassé. Vérifiez la connexion du téléphone puis réessayez.',
  auth: 'WhatsApp n’a pas validé la connexion. Vérifiez les appareils connectés au téléphone.',
  browser: 'Le navigateur du serveur n’a pas pu ouvrir WhatsApp Web. Réessayez dans un instant.',
  version: 'La version de WhatsApp Web est incompatible avec le connecteur. Une mise à jour est nécessaire.',
  backup: 'La session sauvegardée n’a pas pu être restaurée. Relancez la connexion.',
  disconnected: 'La session WhatsApp a été interrompue. Relancez la connexion.'
};
type HistorySync = { state: 'running'|'done'|'error', threads: number, messages: number, failed: number };
type Status = { state: 'offline'|'starting'|'qr'|'syncing'|'ready'|'closing'|'error',
  qr?: string, number?: string, warning?: boolean, backupError?: boolean,
  reason?: keyof typeof connectionReasons, history?: HistorySync };
type Message = { id: number, text: string, photo?: boolean, voice?: boolean, outgoing: boolean, agentName: string | null, sentAt: string };
type Thread = { id: number, name: string | null, phone: string | null, waiting: boolean, last: Message };
const path = '/whatsapp/web';
const maxPhotos = 5;
type Attachment = { file: File; src: string; ready: boolean };
const photoFormats = ['image/jpeg', 'image/png', 'image/webp'];
const templateField = /\{\{[^{}\n]*\}\}|\{\{|\}\}/;
const states = {
  offline: 'Déconnecté', starting: 'Connexion…', qr: 'QR code prêt', syncing: 'Synchronisation…',
  ready: 'Connecté', closing: 'Déconnexion…', error: 'Connexion interrompue'
};
const pairing = (state?: Status['state']) => state === 'starting' || state === 'qr' || state === 'syncing';
function syncSummary(history?: HistorySync) {
  if (!history) return 'Récupérer les conversations récentes du téléphone';
  const {state, threads, messages, failed} = history;
  const title = state === 'running' ? 'En cours' : state === 'error' ? 'Synchronisation interrompue' :
    failed ? 'Synchronisation partielle' : 'Terminée';
  if (state === 'error') return title + '. Réessayez dans quelques instants.';
  return [title, threads + (threads === 1 ? ' conversation' : ' conversations'),
    messages + (messages === 1 ? ' message ajouté' : ' messages ajoutés'),
    failed ? failed + (failed === 1 ? ' conversation à vérifier' : ' conversations à vérifier') : ''].filter(Boolean).join(' · ');
}
const label = (t: Thread) => t.name || t.phone || 'Client ' + t.id;
const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fresh = {
  // La reprise de /changes récupère les nouveautés, y compris après un changement d'onglet.
  gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  refetchInterval: ({ state }: { state: { status: string } }): number | false =>
    state.status === 'error' ? 15000 : false,
};
type Unread = { total: number, byThread: Record<number, number> };
function useUnread(enabled: boolean) {
  const userId = useAuthStore(s => s.user?.id);
  return useQuery({
    queryKey: ['wa-unread', userId], ...fresh, enabled,
    queryFn: async ({ signal }) => (await api.get<Unread>(path + '/unread', { signal, timeout: 6000 })).data
  }).data;
}

function unreadLabel(count: number) {
  return count === 1 ? '1 message non lu en attente de réponse' : count + ' messages non lus en attente de réponse';
}
function failure(error: unknown) {
  return isAxiosError(error) && error.response?.data?.error || 'Connexion au serveur interrompue. Vérifiez le dernier échange avant de réessayer.';
}

export function WhatsAppShortcut() {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const total = useUnread(true)?.total ?? 0;
  const title = open ? 'Réduire WhatsApp' : 'Ouvrir les conversations WhatsApp';
  const description = total > 0 ? title + ' · ' + unreadLabel(total) : title;
  const dismiss = () => {
    setOpen(false);
    launcher.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      const focus = document.activeElement;
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog:modal')) return;
      if (focus === document.body || focus === launcher.current || dialog.current?.contains(focus)) dismiss();
    };
    // Attendre le clic complet. Un glissement commencé dans le fil, le bouton
    // flottant ou une fenêtre de commande ne doit jamais réduire la bulle.
    const inside = (e: Event) => e.target instanceof Element &&
      (dialog.current?.contains(e.target) || launcher.current?.contains(e.target) || e.target.closest('dialog,[aria-modal="true"]'));
    let beganInside = false;
    const start = (e: PointerEvent) => { beganInside = !!inside(e); };
    const outside = (e: MouseEvent) => {
      if (e.button !== 0 || inside(e) || (e.detail && beganInside) || document.querySelector('dialog:modal')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', start, true);
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', start, true);
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const panel = dialog.current;
    panel?.focus({ preventScroll: true });
    const viewport = window.visualViewport;
    if (!panel || !viewport) return;
    // Le clavier virtuel réduit la zone visible sans toujours modifier 100dvh.
    const resize = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      panel.style.setProperty('--wa-visible', viewport.height + 'px');
      panel.style.setProperty('--wa-keyboard', covered > 100 ? covered + 8 + 'px' : '');
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, [open]);
  return <>
    <button ref={launcher} type="button" className="wa-launch" aria-label={description}
      title={description} aria-haspopup="dialog" aria-controls="wa-popup" aria-expanded={open}
      onClick={() => open ? dismiss() : setOpen(true)}>
      {open ? <ChevronDown size={30} aria-hidden="true"/> : <svg width="34" height="34" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M5 22.6A13 13 0 1 1 9.7 27.2L3 29l2-6.4Z" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round"/>
        <path fill="currentColor" d="M11.7 8.8c.6 0 .9.2 1.1.8l1.4 3.2c.2.5.1.8-.2 1.2l-1.2 1.4c1.1 2.2 2.7 3.6 5.1 4.6l1.5-1.9c.3-.3.6-.4 1.1-.2l3.2 1.5c.4.2.5.5.5 1 0 2.1-2.1 3.6-4.2 3.5-4.4-.4-11.3-5.9-11.7-11.1-.1-1.8 1.3-4 2.7-4Z"/>
      </svg>}
      {total > 0 && <span className="wa-count" aria-hidden="true">{total}</span>}
    </button>
    <span className="sr-only" role="status">{total > 0 ? unreadLabel(total) : ''}</span>
    <dialog ref={dialog} open={open} id="wa-popup" aria-label="Messagerie WhatsApp">
      <WhatsAppInbox active={open} dismiss={dismiss} />
    </dialog>
  </>;
}

export default function WhatsAppInbox({ active = true, dismiss }: { active?: boolean, dismiss?: () => void }) {
  useInboxChanges();
  const admin = useAuthStore(s => s.user?.role === 'ADMIN');
  const unread = useUnread(!dismiss);
  const cache = useQueryClient();
  const manager = active && admin && !dismiss;
  const retryUntil = useRef(0);
  const status = useQuery<Status>({
    queryKey: ['wa-status', admin], ...fresh, enabled: active,
    // Le flux /changes reste prioritaire. Secours limité à l'association
    // et au suivi d’une synchronisation sur la page de l’administrateur.
    refetchInterval: ({state}) => {
      const retrying = manager && Date.now() < retryUntil.current;
      if (state.status === 'error') return retrying ? 3000 : 15000;
      if (!manager) return false;
      const current = state.data;
      if (pairing(current?.state) || current?.state === 'closing' || (current?.state === 'error' && retrying)) return 3000;
      return current?.state === 'ready' && current.history?.state === 'running' ? 5000 : false;
    },
    queryFn: async ({ signal }) => (await api.get<Status>(path + '/status', { signal, timeout: 6000 })).data
  });
  const action = useMutation({
    mutationFn: async (cmd: 'connect'|'disconnect'|'cancel'|'sync') => {
      retryUntil.current = Date.now() + 30000;
      await cache.cancelQueries({ queryKey: ['wa-status'] });
      await api.post(path + '/' + cmd);
    },
    onSettled: () => status.refetch().then(() => undefined)
  });
  const data = status.data;
  const ready = data?.state === 'ready' && !status.isError;
  const busy = action.isPending || data?.state === 'closing';
  const syncing = data?.history?.state === 'running' || (action.isPending && action.variables === 'sync');
  const reason = data?.reason && connectionReasons[data.reason];
  return <div className="wa">
    <header className="wa-top">
      <div><h1>WhatsApp</h1><p>Messagerie partagée {data?.number && ' · ' + data.number}</p></div>
      <div className="wa-status">
        {!dismiss && admin && <><CatalogManager/><TemplateManager/></>}
        <span className={ready ? 'online' : ''}>{status.isError ? 'Hors ligne' : data ? states[data.state] : 'Vérification…'}</span>
        {dismiss && <button type="button" className="wa-icon" onClick={dismiss} aria-label="Réduire WhatsApp" title="Réduire"><X size={20}/></button>}
        {!dismiss && ready && admin && <button className="wa-icon" title="Dissocier le téléphone" aria-label="Dissocier le téléphone"
          disabled={busy} onClick={() => window.confirm('Dissocier ce téléphone pour toute l’équipe ? L’historique sera conservé.') && action.mutate('disconnect')}><Power size={18}/></button>}
      </div>
    </header>
    {manager && ready && <div className="wa-history">
      <button className="btn btn-secondary" disabled={busy || syncing} onClick={() => action.mutate('sync')}>
        <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} aria-hidden="true"/>Synchroniser 7 jours
      </button>
      <p role="status" className={data.history?.state === 'error' || data.history?.failed ? 'partial' : ''}>
        {action.isPending && action.variables === 'sync' ? 'Démarrage…' : syncSummary(data.history)}
      </p>
    </div>}
    {(action.isError || data?.warning) && <p role="alert" className="wa-error">{action.isError ? failure(action.error) : 'Un message n’a pas pu être enregistré. Vérifiez les échanges sur le téléphone.'}</p>}
    {data?.backupError && <p role="alert" className="wa-error">Sauvegarde de la connexion interrompue. Un nouveau scan pourra être nécessaire au prochain démarrage.</p>}
    {status.isError ? <div className="wa-center"><AlertCircle/>Serveur inaccessible<button className="btn btn-secondary" onClick={() => status.refetch()}>Réessayer</button></div>
      : !data ? <div className="wa-center"><Loader2 className="animate-spin"/>Chargement…</div>
      : ready ? <Mailbox key={data.number} active={active} unread={unread?.byThread} />
      : dismiss && admin ? <div className="wa-center"><MonitorSmartphone size={42}/><h2>WhatsApp en attente</h2>
        <p>Connectez le téléphone professionnel pour recevoir les messages de vos clients.</p>
        <Link className="btn btn-primary" to="/whatsapp">Ouvrir la page de connexion</Link></div>
      : !admin ? <div className="wa-center"><MonitorSmartphone size={42}/><h2>WhatsApp en attente</h2>
        <p>Un administrateur doit connecter le téléphone professionnel.<br/>Les conversations apparaîtront ici automatiquement.</p></div>
      : <section className="wa-pair">
        <div className="wa-guide">
          <span className="wa-tag"><Smartphone size={15}/> WHATSAPP BUSINESS</span>
          <h2>Connecter le téléphone de l’équipe</h2>
          <ol>
            <li>Utilisez le numéro professionnel associé au bouton WhatsApp de votre page Facebook.</li>
            <li>Sur le téléphone, ouvrez WhatsApp Business puis <strong>Appareils connectés</strong> dans le menu ou les réglages.</li>
            <li>Choisissez <strong>Connecter un appareil</strong> et scannez le code affiché ici.</li>
          </ol>
          <div className="wa-note"><ShieldCheck size={20}/><p>Les administrateurs et les appelants verront les échanges privés des 7 derniers jours et les nouveaux messages, y compris les réponses du téléphone et les échanges hors Facebook. Utilisez un numéro dédié aux clients.</p></div>
        </div>
        <div className="wa-scan">
          {data.state === 'qr' && data.qr ?
            <><img width="280" height="280" src={data.qr} alt="QR code WhatsApp à scanner uniquement avec votre téléphone professionnel"/>
              <strong>Scannez ce code sans le partager</strong><p>Il se renouvelle automatiquement.</p>
              {data.reason === 'backup' && <p role="alert">La session sauvegardée est illisible. Scannez le code pour rétablir la connexion.</p>}</>
            : data.state === 'offline' || data.state === 'error' ?
            <><div className="wa-art"><QrCode size={78} strokeWidth={1.55} aria-hidden="true"/></div>
              {(reason || data.state === 'error') && <p role="alert">{reason || connectionReasons.disconnected}</p>}
              <button className="btn btn-primary" disabled={busy} onClick={() => action.mutate('connect')}>
                {busy ? 'Démarrage…' : 'Connecter WhatsApp'}</button>
              <p>Affiche un QR code ou reprend la connexion de l’équipe.</p>
              <p>Cette connexion non officielle peut entraîner la suspension du numéro par WhatsApp.</p></>
            : <><Loader2 size={40} className="animate-spin"/><strong role="status">{states[data.state]}</strong>
              {data.state === 'starting' && <p>Le QR code peut mettre quelques instants à apparaître.</p>}</>}
          {pairing(data.state) && <button className="btn btn-secondary" disabled={busy} onClick={() => action.mutate('cancel')}>Annuler</button>}
        </div>
      </section>}
  </div>;
}

function Mailbox({active, unread = {}}: {active: boolean, unread?: Unread['byThread']}) {
  const [selected, select] = useState<Thread>();
  const [filter, setFilter] = useState(false);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(50);
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => { setQ(search.trim()); setLimit(50); }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const list = useQuery({
    queryKey: ['wa-threads', q, filter, limit], ...fresh, enabled: active,
    queryFn: async ({ signal }) => (await api.get<{threads: Thread[], more: boolean}>(path + '/threads',
      { signal, params: { q, waiting: filter, limit }, timeout: 10000 })).data
  });
  const threads = list.data?.threads || [];
  return <section className={'wa-box' + (selected ? ' viewing' : '')}>
    <aside className="wa-list">
      <div className="wa-tools">
        <label><Search size={17}/><input type="search" aria-label="Rechercher une conversation" value={search}
          placeholder="Nom ou numéro" onChange={e => setSearch(e.target.value)}/></label>
        <div>{['Toutes', 'À répondre'].map((title, i) => <button key={title} aria-pressed={filter === !!i}
          onClick={() => { setFilter(!!i); setLimit(50); }}>{title}</button>)}</div>
      </div>
      <div className="wa-items">
        {list.isError && <p role="alert" className="wa-error">Liste indisponible. Nouvelle tentative en cours.</p>}
        {list.isLoading ? <p>Chargement…</p> : !list.isError && !threads.length && <p>{q ? 'Aucun résultat' : filter ? 'Tout est à jour' : 'Aucune conversation pour le moment'}</p>}
        {threads.map(t => <button key={t.id} className="wa-row" aria-current={selected?.id === t.id} onClick={() => select(t)}>
          <Avatar thread={t}/>
          <span><strong dir="auto">{label(t)}</strong><small>{t.last.outgoing && (t.last.agentName || 'Téléphone') + ' · '}
            {t.last.voice && '🎙️ Note vocale '}{t.last.photo && (t.last.text ? '📷 Photo · ' : '📷 Photo')}{t.last.text}</small></span>
          <span><time>{date(t.last.sentAt) === date(new Date().toISOString()) ? time(t.last.sentAt) : date(t.last.sentAt).slice(0,-5)}</time>
            {unread[t.id] > 0
              ? <span className="wa-count" title={unreadLabel(unread[t.id])} aria-label={unreadLabel(unread[t.id])}>{unread[t.id]}</span>
              : t.waiting && <i aria-label="À répondre" title="Vu, en attente de réponse"/>}</span>
        </button>)}
        {list.data?.more && (limit < 500 ? <button className="btn" onClick={() => setLimit(limit + 50)}>Afficher plus</button> : <p>Précisez la recherche.</p>)}
      </div>
    </aside>
    {selected ? <Chat key={selected.id} active={active} unread={unread[selected.id] || 0} thread={threads.find(t => t.id === selected.id) || selected} back={() => select(undefined)}/>
      : <div className="wa-center"><MessagesSquare size={48}/><h2>Conversations clients</h2>
        <p>{threads.length ? 'Sélectionnez une conversation pour répondre.' : 'Les nouveaux messages privés s’afficheront ici.'}</p></div>}
  </section>;
}

function Avatar({thread}: {thread: Thread}) {
  return <span className={'wa-avatar tone-' + thread.id % 3}>{thread.name ? thread.name[0].toUpperCase() : <MessageCircle size={20}/>}</span>;
}

function Chat({thread, back, active, unread}: {thread: Thread, back: () => void, active: boolean, unread: number}) {
  const [draft, setDraft] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<Attachment[]>([]);
  const [photoError, setPhotoError] = useState('');
  const [progress, setProgress] = useState('');
  const [confirmed, setConfirmed] = useState(0);
  const previews = useRef(new Set<string>());
  const attached = photos.length > 0;
  useEffect(() => {
    for (const src of previews.current) {
      if (photos.some(photo => photo.src === src)) continue;
      URL.revokeObjectURL(src);
      previews.current.delete(src);
    }
  }, [photos]);
  useEffect(() => {
    const urls = previews.current;
    return () => { urls.forEach(src => URL.revokeObjectURL(src)); urls.clear(); };
  }, []);
  const [picker, setPicker] = useState<number>();
  const [shop, setShop] = useState<ShopView>();
  const customer = useCustomer(thread.id, active);
  const contact = customer.data?.phone || thread.phone;
  const [enlarged, setEnlarged] = useState<number>();
  const [basedOn, setBasedOn] = useState<number>();
  const [limit, setLimit] = useState(60);
  const cache = useQueryClient();
  const panel = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const url = path + '/threads/' + thread.id;
  const history = useQuery({
    queryKey: ['wa-chat', thread.id, limit], ...fresh, enabled: active,
    queryFn: async ({ signal }) => (await api.get<{messages: Message[], more: boolean}>(url,
      { signal, params: { limit }, timeout: 10000 })).data
  });
  const messages = history.data?.messages || [];
  const last = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (enlarged && !messages.some(m => m.id === enlarged)) setEnlarged(undefined);
  }, [enlarged, messages]);
  const bottom = () => { if (panel.current) panel.current.scrollTop = panel.current.scrollHeight; };
  useEffect(() => { if (active && !enlarged && nearEnd.current) bottom(); }, [last, active, enlarged, photos.length]);
  const reported = useRef(new Set<number>());
  useEffect(() => {
    const log = panel.current;
    if (!active || picker || enlarged || shop || !log || !unread || !last) return;
    const visible = new Set<HTMLElement>();
    let timer: number | undefined;
    let disposed = false;
    const report = async () => {
      if (disposed || document.hidden || !document.hasFocus() || document.querySelector('dialog:modal')) return;
      const ids = [...visible].filter(el => !el.querySelector('.wa-photo:not(.loaded), .wa-voice:not(.listened)'))
        .map(el => Number(el.dataset.incoming)).filter(id => !reported.current.has(id));
      if (!ids.length) return;
      ids.forEach(id => reported.current.add(id));
      try {
        await api.post(url + '/seen', { ids }, { timeout: 6000 });
        await cache.invalidateQueries({ queryKey: ['wa-unread'] });
      } catch {
        ids.forEach(id => reported.current.delete(id));
        if (!disposed) timer = window.setTimeout(report, 5000);
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(report, 350);
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (entry.isIntersecting && entry.intersectionRect.height > 5) visible.add(target);
        else visible.delete(target);
      }
      schedule();
    });
    for (const el of log.querySelectorAll<HTMLElement>('[data-incoming]')) observer.observe(el);
    log.addEventListener('load', schedule, true);
    log.addEventListener('playing', schedule, true);
    document.addEventListener('close', schedule, true);
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('focus', schedule);
    return () => {
      disposed = true;
      observer.disconnect();
      log.removeEventListener('load', schedule, true);
      log.removeEventListener('playing', schedule, true);
      document.removeEventListener('close', schedule, true);
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('focus', schedule);
    };
  }, [active, picker, enlarged, shop, unread, last, url, cache, messages.length]);
  const send = useMutation({
    retry: false, gcTime: 0,
    mutationFn: async () => {
      if (!attached) {
        await api.post(url + '/reply', { text: draft, lastId: basedOn }, { timeout: 30000 });
        return;
      }
      // Un fichier par requête. Chaque confirmation sert de référence au suivant.
      // Une réponse concurrente interrompt la série sans renvoi automatique.
      let previous = basedOn;
      setConfirmed(0);
      for (const [i, photo] of photos.entries()) {
        setProgress('Envoi · ' + (i + 1) + '/' + photos.length);
        const data = new FormData();
        data.append('lastId', String(previous));
        data.append('text', i === 0 ? draft : '');
        data.append('photo', await prepareWhatsAppPhoto(photo.file), 'photo');
        const response = await api.postForm<{entryId: number}>(url + '/reply/photo', data, { timeout: 60000 });
        setConfirmed(i + 1);
        setPhotos(current => current.filter(item => item.src !== photo.src));
        setDraft('');
        previous = response.data.entryId;
        if (!previous && i + 1 < photos.length) throw new Error('Confirmation manquante');
        setBasedOn(previous);
      }
    },
    onSuccess: () => {
      setDraft(''); setBasedOn(undefined); setPhotos([]);
      setPhotoError(''); nearEnd.current = true;
    },
    onSettled: async () => {
      setProgress('');
      await Promise.all([cache.invalidateQueries({ queryKey: ['wa-threads'] }), cache.invalidateQueries({ queryKey: ['wa-chat', thread.id] }),
        cache.invalidateQueries({ queryKey: ['wa-unread'] })]);
    }
  });
  const changed = basedOn && last && basedOn !== last;
  const field = templateField.exec(draft);
  const disabled = !last || !basedOn || history.isError || send.isPending || !!changed || !!field || !!picker
    || (attached ? photos.some(photo => !photo.ready) : !draft.trim()) || !!photoError;
  const removePhoto = (src: string, error = '') => {
    setPhotos(current => current.filter(item => item.src !== src));
    setPhotoError(error);
    if (!draft && photos.length === 1) setBasedOn(undefined);
  };
  const attach = (files: File[]) => {
    if (!last || send.isPending || picker || !files.length) return;
    send.reset();
    if (photos.length + files.length > maxPhotos) return setPhotoError('5 photos maximum. Réduisez votre sélection.');
    if (files.some(file => !photoFormats.includes(file.type) || !file.size)) return setPhotoError('Choisissez des images JPEG, PNG ou WebP.');
    if (files.some(file => file.size > 8 * 1024 * 1024)) return setPhotoError('Chaque photo doit faire 8 Mo maximum.');
    const added = files.map(file => {
      const src = URL.createObjectURL(file);
      previews.current.add(src);
      return {file, src, ready: false};
    });
    setPhotoError('');
    setBasedOn(previous => previous ?? last);
    setPhotos(prev => [...prev, ...added]);
  };
  const focusDraft = (text: string) => {
    const slot = templateField.exec(text);
    input.current?.focus({preventScroll:true});
    input.current?.setSelectionRange(slot?.index ?? text.length, slot ? slot.index + slot[0].length : text.length);
  };
  const insert = (text: string) => {
    const next = draft.trim() ? draft.trimEnd() + '\n' + text : text;
    if (next.length > 4000) return false;
    if (!draft.trim() && !attached) setBasedOn(picker);
    setDraft(next);
    setPicker(undefined);
    send.reset();
    requestAnimationFrame(() => focusDraft(next));
    return true;
  };
  return <div className="wa-chat" onKeyDown={e => {
    if (picker && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPicker(undefined); input.current?.focus(); }
  }}>
    <header><button className="wa-icon wa-back" onClick={back} aria-label="Retour aux conversations"><ArrowLeft size={20}/></button>
      <Avatar thread={thread}/><div className="wc-contact"><strong dir="auto">{thread.name || contact || label(thread)}</strong>
        {thread.name && contact && <small>{contact}</small>}</div>
      <button type="button" className="wc-new" disabled={send.isPending || (!thread.phone && customer.isLoading)}
        onClick={() => setShop('create')}><Plus size={16}/>Commande</button>
    </header>
    {!!customer.data?.orders.length && <button className="wc-related" onClick={() => setShop('orders')}>
      <ShoppingBag size={14}/>{customer.data.orders.length}{customer.data.more ? '+' : ''} {customer.data.orders.length > 1 ? 'commandes liées' : 'commande liée'}
    </button>}
    {customer.isError && <button className="wc-related" onClick={() => customer.refetch()}>Historique des commandes indisponible · Réessayer</button>}
    {shop && <CommerceDialog view={shop} thread={thread} customer={customer.data} last={history.isError ? undefined : last}
      close={() => setShop(undefined)}/>}
    <div className="wa-log" ref={panel} role="log" onScroll={e => {
      const el = e.currentTarget;
      nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    }}>
      {history.isLoading && <p>Chargement…</p>}
      {history.data?.more && limit < 500 && <button className="btn btn-secondary" onClick={() => { nearEnd.current = false; setLimit(limit + 60); }}>Messages précédents</button>}
      {messages.map((m, i) => <div key={m.id}>
        {(!i || date(m.sentAt) !== date(messages[i-1].sentAt)) && <div className="wa-date">{date(m.sentAt)}</div>}
        <article className={m.outgoing ? 'sent' : ''} data-incoming={m.outgoing ? undefined : m.id}>
          {m.outgoing && <b>{m.agentName || 'Téléphone'}</b>}
          {m.voice && <WhatsAppVoice url={url + '/messages/' + m.id + '/voice'} active={active && !shop}/>}
          {m.photo && <WhatsAppPhoto url={url + '/messages/' + m.id + '/photo'} active={active}
            caption={m.text} enlarged={enlarged === m.id} expand={open => setEnlarged(open ? m.id : undefined)}/>}
          {m.text && <p dir="auto">{m.text}</p>}<time>{time(m.sentAt)}{m.outgoing && <Check size={14}/>}</time>
        </article>
      </div>)}
    </div>
    {history.isError && <p className="wa-error">Actualisation interrompue. Envoi suspendu.</p>}
    {send.isError && !changed && <p role="alert" className="wa-error">
      {attached && confirmed > 0 && <strong>{confirmed === 1 ? '1 photo envoyée. ' : confirmed + ' photos envoyées. '}</strong>}
      {failure(send.error)}
    </p>}
    {changed && !send.isPending && <div role="alert" className="wa-error">Nouveau message. Relisez l’échange avant d’envoyer.
      <button onClick={() => { bottom(); setBasedOn(last); send.reset(); }}><ChevronDown size={16}/> J’ai vérifié</button></div>}
    {picker && <QuickPicker close={() => setPicker(undefined)} onInsert={insert}/>}
    {photoError && <div className="wa-error wa-photo-error" role="alert">{photoError}
      <button type="button" aria-label="Fermer l’erreur" onClick={() => setPhotoError('')}><X size={18}/></button>
    </div>}
    {attached && <div className="wa-attachment">
      <div className="wa-previews">
        {photos.map((photo, index) => <div className="wa-preview" key={photo.src}>
          <img src={photo.src} alt={'Aperçu de la photo ' + (index + 1)} title={photo.file.name}
            onLoad={() => setPhotos(items => items.map(item => item.src === photo.src ? {...item, ready:true} : item))}
            onError={() => removePhoto(photo.src, 'Image illisible. Choisissez une autre photo.')}/>
          <button type="button" disabled={send.isPending} aria-label={photos.length > 1 ? 'Retirer la photo ' + (index + 1) : 'Retirer la photo'}
            title="Retirer la photo" onClick={() => removePhoto(photo.src)}><X size={14}/></button>
        </div>)}
      </div>
      <small role="status">{progress || (photos.some(item => !item.ready) ? 'Vérification…' :
        photos.length + '/5 · ' + (photos.length === 1 ? photos[0].file.name : 'Légende sur la première photo'))}</small>
    </div>}
    <div className="wa-quick-bar">
      <input hidden ref={fileInput} type="file" multiple accept={photoFormats.join(',')} onChange={e => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        attach(files);
      }}/>
      <button type="button" className="wc-launch" disabled={!last || send.isPending || history.isError}
        onClick={() => { setPicker(undefined); setShop('catalog'); }}><ShoppingBag size={15}/>Catalogue</button>
      <button className="wa-attach" type="button" disabled={!last || send.isPending || !!picker || photos.length >= maxPhotos}
        title="Jusqu’à 5 photos JPEG, PNG ou WebP · 8 Mo chacune · Compression automatique" aria-label="Joindre des photos"
        onClick={() => fileInput.current?.click()}><ImagePlus size={16}/>{attached ? photos.length + '/5' : 'Photos'}</button>
      <button type="button" className="wa-quick-trigger" aria-expanded={!!picker} disabled={!last || send.isPending}
        onClick={() => setPicker(picker ? undefined : last)}><Zap size={15}/> Réponses rapides</button>
      {field && <button type="button" className="wa-fill" onClick={() => focusDraft(draft)}>Compléter {field[0]}</button>}
    </div>
    <form onSubmit={e => { e.preventDefault(); if (!disabled) send.mutate(); }}>
      <textarea ref={input} rows={2} maxLength={4000} disabled={!last || send.isPending}
        aria-label={attached ? 'Légende facultative' : 'Votre réponse'} placeholder={attached ? 'Légende facultative…' : 'Écrire une réponse…'}
        onPaste={e => {
          const files = e.clipboardData.files;
          if (!files.length) return;
          e.preventDefault();
          attach(Array.from(files));
        }}
        value={draft} onChange={e => {
          if (!attached && (!draft || !e.target.value)) setBasedOn(e.target.value ? last : undefined);
          setDraft(e.target.value);
        }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault(); e.currentTarget.form?.requestSubmit();
        } }}/>
      <button type="submit" className="btn btn-primary" disabled={disabled} aria-label={photos.length > 1 ? 'Envoyer les ' + photos.length + ' photos' : attached ? 'Envoyer la photo' : 'Envoyer'}>{send.isPending ? <Loader2 className="animate-spin"/> : <Send size={20}/>}</button>
    </form>
  </div>;
}
