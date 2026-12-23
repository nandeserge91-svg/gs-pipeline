import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronDown, AlertCircle, Loader2, MessageCircle, MessagesSquare,
  MonitorSmartphone, Power, QrCode, Search, Send, ShieldCheck, Smartphone } from 'lucide-react';
import { isAxiosError } from 'axios';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import './WhatsAppInbox.css';

type Status = { state: 'offline'|'starting'|'qr'|'syncing'|'ready'|'closing'|'error',
  qr?: string, number?: string, warning?: boolean, backupError?: boolean };
type Message = { id: number, text: string, outgoing: boolean, agentName: string | null, sentAt: string };
type Thread = { id: number, name: string | null, phone: string | null, waiting: boolean, last: Message };
const path = '/whatsapp/web';
const states = {
  offline: 'Déconnecté', starting: 'Connexion…', qr: 'QR code prêt', syncing: 'Synchronisation…',
  ready: 'Connecté', closing: 'Déconnexion…', error: 'Connexion interrompue'
};
const label = (t: Thread) => t.name || t.phone || 'Client ' + t.id;
const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fresh = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: true };
function failure(error: unknown) {
  return isAxiosError(error) && error.response?.data?.error || 'Connexion au serveur interrompue. Vérifiez le dernier échange avant de réessayer.';
}

export default function WhatsAppInbox() {
  const admin = useAuthStore(s => s.user?.role === 'ADMIN');
  const cache = useQueryClient();
  const status = useQuery({
    queryKey: ['wa-status', admin], ...fresh, refetchInterval: 3000,
    queryFn: async ({ signal }) => (await api.get<Status>(path + '/status', { signal, timeout: 6000 })).data
  });
  const action = useMutation({
    mutationFn: async (cmd: 'connect'|'disconnect') => {
      await cache.cancelQueries({ queryKey: ['wa-status'] });
      await api.post(path + '/' + cmd);
    },
    onSettled: () => status.refetch().then(() => undefined)
  });
  const data = status.data;
  const ready = data?.state === 'ready' && !status.isError;
  const busy = action.isPending || data?.state === 'closing';
  const reset = () => action.mutate('disconnect');
  return <div className="wa">
    <header className="wa-top">
      <div><h1>WhatsApp</h1><p>Messagerie partagée {data?.number && ' · ' + data.number}</p></div>
      <div className="wa-status">
        <span className={ready ? 'online' : ''}>{status.isError ? 'Hors ligne' : data ? states[data.state] : 'Vérification…'}</span>
        {ready && admin && <button className="wa-icon" title="Dissocier le téléphone" aria-label="Dissocier le téléphone"
          disabled={busy} onClick={() => window.confirm('Dissocier ce téléphone pour toute l’équipe ? L’historique local sera conservé.') && reset()}><Power size={18}/></button>}
      </div>
    </header>
    {(action.isError || data?.warning) && <p role="alert" className="wa-error">{action.isError ? failure(action.error) : 'Un message n’a pas pu être enregistré. Vérifiez les échanges sur le téléphone.'}</p>}
    {data?.backupError && <p role="alert" className="wa-error">Sauvegarde de la connexion interrompue. Un nouveau scan pourra être nécessaire au prochain démarrage.</p>}
    {status.isError ? <div className="wa-center"><AlertCircle/>Serveur inaccessible<button className="btn btn-secondary" onClick={() => status.refetch()}>Réessayer</button></div>
      : !data ? <div className="wa-center"><Loader2 className="animate-spin"/>Chargement…</div>
      : ready ? <Mailbox key={data.number} />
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
          <div className="wa-note"><ShieldCheck size={20}/><p>Les administrateurs et les appelants verront les nouveaux messages privés du numéro, y compris ceux reçus hors Facebook. Utilisez un numéro dédié aux clients.</p></div>
        </div>
        <div className="wa-scan">
          {data.state === 'qr' && data.qr ?
            <><img width="280" height="280" src={data.qr} alt="QR code WhatsApp à scanner uniquement avec votre téléphone professionnel"/>
              <strong>Scannez ce code sans le partager</strong><p>Il se renouvelle automatiquement.</p></>
            : data.state === 'offline' || data.state === 'error' ?
            <><div className="wa-art"><QrCode size={78} strokeWidth={1.55} aria-hidden="true"/></div>
              {data.state === 'error' && <p role="alert">Connexion interrompue. Vérifiez les appareils connectés du téléphone puis réessayez.</p>}
              <button className="btn btn-primary" disabled={busy} onClick={() => action.mutate('connect')}>
                {busy ? 'Démarrage…' : 'Connecter WhatsApp'}</button>
              <p>Affiche un QR code ou reprend la connexion de l’équipe.</p>
              <p>Cette connexion non officielle peut entraîner la suspension du numéro par WhatsApp.</p></>
            : <><Loader2 size={40} className="animate-spin"/><strong>{states[data.state]}</strong></>}
          {['starting', 'qr'].includes(data.state) && <button className="btn btn-secondary" disabled={busy} onClick={reset}>Annuler</button>}
        </div>
      </section>}
  </div>;
}

function Mailbox() {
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
    queryKey: ['wa-threads', q, filter, limit], ...fresh, refetchInterval: 4500,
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
          <span><strong dir="auto">{label(t)}</strong><small>{t.last.outgoing && (t.last.agentName || 'Téléphone') + ' · '}{t.last.text}</small></span>
          <span><time>{date(t.last.sentAt) === date(new Date().toISOString()) ? time(t.last.sentAt) : date(t.last.sentAt).slice(0,-5)}</time>
            {t.waiting && <i aria-label="À répondre" title="À répondre"/>}</span>
        </button>)}
        {list.data?.more && (limit < 500 ? <button className="btn" onClick={() => setLimit(limit + 50)}>Afficher plus</button> : <p>Précisez la recherche.</p>)}
      </div>
    </aside>
    {selected ? <Chat key={selected.id} thread={threads.find(t => t.id === selected.id) || selected} back={() => select(undefined)}/>
      : <div className="wa-center"><MessagesSquare size={48}/><h2>Conversations clients</h2>
        <p>{threads.length ? 'Sélectionnez une conversation pour répondre.' : 'Les nouveaux messages privés s’afficheront ici.'}</p></div>}
  </section>;
}

function Avatar({thread}: {thread: Thread}) {
  return <span className={'wa-avatar tone-' + thread.id % 3}>{thread.name ? thread.name[0].toUpperCase() : <MessageCircle size={20}/>}</span>;
}

function Chat({thread, back}: {thread: Thread, back: () => void}) {
  const [draft, setDraft] = useState('');
  const [basedOn, setBasedOn] = useState<number>();
  const [limit, setLimit] = useState(60);
  const cache = useQueryClient();
  const panel = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const url = path + '/threads/' + thread.id;
  const history = useQuery({
    queryKey: ['wa-chat', thread.id, limit], ...fresh, refetchInterval: 3000,
    queryFn: async ({ signal }) => (await api.get<{messages: Message[], more: boolean}>(url,
      { signal, params: { limit }, timeout: 10000 })).data
  });
  const messages = history.data?.messages || [];
  const last = messages[messages.length - 1]?.id;
  const bottom = () => { if (panel.current) panel.current.scrollTop = panel.current.scrollHeight; };
  useEffect(() => { if (nearEnd.current) bottom(); }, [last]);
  const send = useMutation({
    mutationFn: () => api.post(url + '/reply', { text: draft, lastId: basedOn }, { timeout: 30000 }),
    onSuccess: () => { setDraft(''); setBasedOn(undefined); nearEnd.current = true; },
    onSettled: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey: ['wa-threads'] }), cache.invalidateQueries({ queryKey: ['wa-chat', thread.id] })]);
    }
  });
  const changed = basedOn && last && basedOn !== last;
  const disabled = !last || history.isError || send.isPending || !draft.trim() || !!changed;
  return <div className="wa-chat">
    <header><button className="wa-icon wa-back" onClick={back} aria-label="Retour aux conversations"><ArrowLeft size={20}/></button>
      <Avatar thread={thread}/><div><strong dir="auto">{label(thread)}</strong>
        {thread.name && thread.phone && <small>{thread.phone}</small>}</div>
    </header>
    <div className="wa-log" ref={panel} role="log" onScroll={e => {
      const el = e.currentTarget;
      nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    }}>
      {history.isLoading && <p>Chargement…</p>}
      {history.data?.more && limit < 500 && <button className="btn btn-secondary" onClick={() => { nearEnd.current = false; setLimit(limit + 60); }}>Messages précédents</button>}
      {messages.map((m, i) => <div key={m.id}>
        {(!i || date(m.sentAt) !== date(messages[i-1].sentAt)) && <div className="wa-date">{date(m.sentAt)}</div>}
        <article className={m.outgoing ? 'sent' : ''}>
          {m.outgoing && <b>{m.agentName || 'Téléphone'}</b>}
          <p dir="auto">{m.text}</p><time>{time(m.sentAt)}{m.outgoing && <Check size={14}/>}</time>
        </article>
      </div>)}
    </div>
    {history.isError && <p className="wa-error">Actualisation interrompue. Envoi suspendu.</p>}
    {send.isError && !changed && <p role="alert" className="wa-error">{failure(send.error)}</p>}
    {changed && !send.isPending && <div role="alert" className="wa-error">Nouveau message. Relisez l’échange avant d’envoyer.
      <button onClick={() => { bottom(); setBasedOn(last); send.reset(); }}><ChevronDown size={16}/> J’ai vérifié</button></div>}
    <form onSubmit={e => { e.preventDefault(); if (!disabled) send.mutate(); }}>
      <textarea rows={2} maxLength={4000} disabled={!last || send.isPending} aria-label="Votre réponse" placeholder="Écrire une réponse…"
        value={draft} onChange={e => { if (!draft || !e.target.value) setBasedOn(e.target.value ? last : undefined); setDraft(e.target.value); }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault(); e.currentTarget.form?.requestSubmit();
        } }}/>
      <button type="submit" className="btn btn-primary" disabled={disabled} aria-label="Envoyer">{send.isPending ? <Loader2 className="animate-spin"/> : <Send size={20}/>}</button>
    </form>
  </div>;
}
