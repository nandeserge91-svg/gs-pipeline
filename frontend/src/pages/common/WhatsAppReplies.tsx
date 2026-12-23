import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { ArrowLeft, Pencil, Plus, Search, Trash2, X, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import './WhatsAppReplies.css';

type Template = { id: number, title: string, text: string, version: number };
const endpoint = '/whatsapp/web/templates';
const key = ['wa-templates'];
const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function TemplateList({ onSelect, editing = false }: { onSelect: (item: Template) => void, editing?: boolean }) {
  const [search, setSearch] = useState('');
  const query = useQuery({
    queryKey: key, staleTime: 0, retry: false,
    queryFn: async ({ signal }) => (await api.get<{templates: Template[]}>(endpoint, { signal, timeout: 10000 })).data.templates
  });
  const items = query.data?.filter(t => normalize(t.title + ' ' + t.text).includes(normalize(search.trim()))) || [];
  return <>
    <label className="wa-quick-search"><Search size={16}/>
      <input type="search" aria-label="Rechercher une réponse" placeholder="Rechercher une réponse…" value={search}
        onChange={e => setSearch(e.target.value)}/>
    </label>
    <div className="wa-quick-items">
      {query.isLoading ? <p>Chargement…</p> : query.isError ?
        <p role="alert">Réponses indisponibles. <button type="button" className="underline" onClick={() => query.refetch()}>Réessayer</button></p>
        : !items.length ? <p>{search ? 'Aucune réponse trouvée.' : 'Aucune réponse enregistrée.'}</p>
        : items.map(item => <button type="button" className="wa-quick-row" key={item.id}
            onClick={() => onSelect(item)} title={item.text}>
            <span><strong>{item.title}</strong><small>{item.text}</small></span>
            {editing ? <Pencil size={16}/> : <Plus size={18}/>}
          </button>)}
    </div>
  </>;
}

export function QuickPicker({ onInsert, close }: { onInsert: (text: string) => boolean, close: () => void }) {
  const [error, setError] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && !panel.current?.contains(e.target) && !e.target.closest('.wa-quick-trigger')) close();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [close]);
  return <section className="wa-quick-panel" ref={panel} aria-label="Choisir une réponse rapide">
    <div className="wa-quick-head"><strong>Réponses rapides</strong>
      <button type="button" aria-label="Fermer les réponses" onClick={close}><X size={18}/></button></div>
    {error && <p className="wa-error">Le total dépasserait 4 000 caractères. Raccourcissez le brouillon.</p>}
    <TemplateList onSelect={item => { if (!onInsert(item.text)) setError(true); }}/>
  </section>;
}

const blank: Template = { id: 0, version: 0, title: '', text: '' };

export function TemplateManager() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState<Template>();
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: async ({ entry, remove }: {entry: Template, remove?: boolean}) => {
      if (remove) return api.delete(endpoint + '/' + entry.id, { data: { version: entry.version } });
      return entry.id ? api.put(endpoint + '/' + entry.id, entry) : api.post(endpoint, entry);
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: key });
      setItem(undefined);
    },
    onError: () => { void cache.invalidateQueries({ queryKey: key }); }
  });
  const edit = (next?: Template) => { save.reset(); setItem(next); };
  const error = isAxiosError(save.error) && save.error.response?.data?.error;
  return <>
    <button type="button" className="wa-manage-trigger" aria-label="Gérer les réponses rapides" title="Gérer les réponses rapides"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}><Zap size={17}/> <b>Réponses rapides</b></button>
    <dialog ref={dialog} className="wa-manage" aria-label="Gérer les réponses rapides"
      onCancel={e => { if (save.isPending) e.preventDefault(); }} onClose={() => { setOpen(false); edit(); }}>
      {open && <div className="wa-manage-body">
        <div className="wa-quick-head">
          {item && <button aria-label="Retour à la liste" disabled={save.isPending} type="button" onClick={() => edit()}><ArrowLeft size={19}/></button>}
          <h2>{item ? item.id ? 'Modifier une réponse' : 'Nouvelle réponse' : 'Réponses rapides'}</h2>
          <button type="button" aria-label="Fermer" disabled={save.isPending} onClick={() => dialog.current?.close()}><X size={20}/></button>
        </div>
        {item ? <form onSubmit={e => { e.preventDefault(); if (!save.isPending) save.mutate({entry:item}); }}>
          <label>Titre<input required className="input" maxLength={80} placeholder="Ex. Livraison" value={item.title}
            onChange={e => setItem({...item, title:e.target.value})}/></label>
          <label>Message<textarea required className="input" rows={5} maxLength={4000} value={item.text}
            onChange={e => setItem({...item, text:e.target.value})}/></label>
          <p>Pour laisser un champ à compléter, écrivez par exemple <code>{'{{prix}}'}</code>. L’appelant le remplacera avant l’envoi.</p>
          {save.isError && <p role="alert" className="wa-error">{error || 'Enregistrement impossible. Réessayez.'}</p>}
          <footer>
            {!!item.id && <button type="button" className="wa-remove" disabled={save.isPending}
              onClick={() => { if (window.confirm('Supprimer « ' + item.title + ' » pour toute l’équipe ?')) save.mutate({entry:item, remove:true}); }}>
              <Trash2 size={16}/> Supprimer</button>}
            <button className="btn btn-primary" disabled={save.isPending || !item.title.trim() || !item.text.trim()}>
              {save.isPending ? 'Enregistrement…' : 'Enregistrer'}</button>
          </footer>
        </form> : <>
          <p>Les réponses sont partagées avec tous les appelants. Chacun peut adapter son brouillon avant l’envoi.</p>
          <button className="btn btn-primary" type="button" onClick={() => edit(blank)}><Plus size={17}/> Nouvelle réponse</button>
          <TemplateList editing onSelect={edit}/>
        </>}
      </div>}
    </dialog>
  </>;
}
