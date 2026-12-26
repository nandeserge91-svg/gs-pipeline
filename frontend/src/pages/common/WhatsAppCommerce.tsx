import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { ArrowLeft, Check, ChevronRight, ImagePlus, Package, Pencil, Plus, RefreshCw, Search, Send, ShoppingBag, Star, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { formatCurrency, getStatusLabel } from '@/utils/statusHelpers';
import { productLabel } from '@/utils/productOptions';
import CreateOrderModal from '@/components/modals/CreateOrderModal';
import type { Order } from '@/types';
import './WhatsAppCommerce.css';

const base = '/whatsapp/web';
type Contact = { id: number; name: string | null; phone: string | null };
type Summary = Pick<Order, 'orderReference'|'clientNom'|'clientVille'|'produitNom'|'codeModele'|'couleur'|'taille'|
  'quantite'|'articles'|'montant'|'status'|'createdAt'>;
type Customer = { phone: string | null; orders: Summary[]; more: boolean };
type CardColor = {id: number; label: string};
type ColorDraft = {key: number; id?: number; label: string; photo?: Blob};
type ProductCard = { id: number; code: string; name: string; description: string; price: number;
  colors?: CardColor[]; productColors?: string[];
  version: number; message: string; hasPhoto: boolean; photoCount?: number };
const maxPhotos = 5;
const photoCount = (item: ProductCard) => item.photoCount ?? (item.hasPhoto ? 1 : 0);
const positions = (count: number) => Array.from({length: count}, (_, i) => i);
type Picture = number | Blob;
export type ShopView = 'catalog'|'orders'|'create';
const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const quiet = { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: 0 };
const productKey = (p: ProductCard) => JSON.stringify([p.id, p.version, p.name, p.price]);

export function useCustomer(threadId: number, active: boolean) {
  const userId = useAuthStore(s => s.user?.id);
  return useQuery({
    queryKey: ['wa-orders', threadId, userId], ...quiet, enabled: active, staleTime: 30000,
    queryFn: async ({signal}) => (await api.get<Customer>(base + '/threads/' + threadId + '/orders', {signal, timeout: 8000})).data
  });
}

function OrderList({customer}: {customer: Customer}) {
  return <div className="wc-orders">
    {customer.more && <small>Les 50 commandes les plus récentes</small>}
    {customer.orders.map(o => <details key={o.orderReference}>
      <summary><span><strong>{o.produitNom}</strong><small>{new Date(o.createdAt).toLocaleDateString('fr-FR')} · {getStatusLabel(o.status)}</small></span>
        <b>{formatCurrency(o.montant)}</b><ChevronRight size={16}/></summary>
      <div><b>{o.clientNom} · {o.clientVille}</b>
        {(o.articles?.length ? o.articles : [o]).map((line, i) =>
          <p key={i}>{line.quantite} × {productLabel(line)} · {formatCurrency(line.montant)}</p>)}
        <small>Réf. {o.orderReference}</small>
      </div>
    </details>)}
  </div>;
}

// Charger uniquement les photos visibles, avec la session du gestionnaire.
function CardPhoto({item, colorId, position = 0, ready}: {item: ProductCard; colorId?: number; position?: number; ready?: (ok: boolean) => void}) {
  const el = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState('');
  const [failed, fail] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if ((!item.hasPhoto && !colorId) || !el.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setVisible(true);
    });
    observer.observe(el.current);
    return () => observer.disconnect();
  }, [item.id, item.hasPhoto, item.version, colorId]);
  // La miniature et l’aperçu partagent un seul téléchargement privé.
  const picture = useQuery({
    queryKey: ['wa-card-photo', item.id, item.version, colorId, position], ...quiet, enabled: visible, staleTime: Infinity,
    queryFn: async ({signal}) => (await api.get<Blob>(base + '/catalog/' + item.id + '/photo',
      {params: {v: item.version, color: colorId, position: position || undefined}, signal, responseType: 'blob', timeout: 15000})).data
  });
  useEffect(() => {
    if (!picture.data) return;
    const url = URL.createObjectURL(picture.data);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [picture.data]);
  return <span ref={el} className="wc-photo">
    {failed || picture.isError ? <small>Indisponible</small> : src ?
      <img src={src} alt={ready ? item.name : ''} onLoad={() => ready?.(true)} onError={() => fail(true)}/> : <Package size={20}/>}
  </span>;
}

async function resize(file: File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024)
    throw Error('Choisissez une image JPEG, PNG ou WebP de 8 Mo maximum.');
  const image = await createImageBitmap(file).catch(() => { throw Error('Image illisible.'); });
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw Error('Préparation de la photo impossible.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.84));
    if (!jpeg || jpeg.size > 1024 * 1024) throw Error('Choisissez une photo plus petite.');
    return jpeg;
  } finally { image.close(); }
}

function LocalPhoto({file}: {file: Blob}) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt="Aperçu de la photo"/> : null;
}

function GalleryEditor({item, pictures, change, run, busy}: {
  item: ProductCard; pictures: Picture[]; change: (next: Picture[]) => void;
  run: (action: () => Promise<void>) => void; busy: boolean;
}) {
  const [progress, setProgress] = useState('');
  const add = (files: File[]) => run(async () => {
    if (pictures.length + files.length > maxPhotos) {
      throw Error('5 photos maximum. Vous pouvez encore ajouter ' + (maxPhotos - pictures.length) + ' photo(s).');
    }
    const additions: Blob[] = [];
    try {
      for (const file of files) {
        setProgress('Préparation · ' + (additions.length + 1) + '/' + files.length);
        additions.push(await resize(file));
      }
      change([...pictures, ...additions]);
    } finally { setProgress(''); }
  });
  return <fieldset className="wc-gallery-edit">
    <legend>Photos du produit · {pictures.length}/{maxPhotos}</legend>
    <small>{pictures.length > 1 ? 'La première photo est la couverture. Utilisez l’étoile pour la changer.' :
      'Jusqu’à 5 photos facultatives. Vous pouvez en sélectionner plusieurs à la fois.'}</small>
    {pictures.length > 0 && <div className="wc-media wc-thumbs">
      {pictures.map((picture, i) => <div key={typeof picture === 'number' ? 'saved-' + picture : 'new-' + i}>
        {typeof picture === 'number' ? <CardPhoto item={item} position={picture}/> : <LocalPhoto file={picture}/>}
        <button type="button" aria-label={'Retirer la photo ' + (i+1)} title="Retirer" disabled={busy}
          onClick={() => change(pictures.filter((_,j) => j !== i))}><X size={14}/></button>
        <button type="button" disabled={busy || !i} className="wc-cover" aria-pressed={!i}
          title={i ? 'Choisir comme couverture' : 'Couverture'}
          aria-label={i ? 'Choisir la photo ' + (i+1) + ' comme couverture' : 'Photo de couverture'}
          onClick={() => change([picture, ...pictures.filter((_,j) => j !== i)])}>
          <Star size={14} fill={i ? 'none' : 'currentColor'}/></button>
      </div>)}
    </div>}
    {pictures.length < maxPhotos && <label className="wc-button"><ImagePlus size={16}/>{progress || 'Ajouter des photos'}
      <input className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={busy}
        aria-label="Ajouter des photos au produit" onChange={e => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) void add(files);
        }}/>
    </label>}
  </fieldset>;
}

function ColorEditor({item, row, index, busy, change, remove, run}: {
  item: ProductCard; row: ColorDraft; index: number; busy: boolean;
  change: (fields: Partial<ColorDraft>) => void; remove: () => void; run: (action: () => Promise<void>) => void;
}) {
  const [preview, setPreview] = useState('');
  useEffect(() => {
    if (!row.photo) return;
    const url = URL.createObjectURL(row.photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [row.photo]);
  const control = {
    'aria-label': 'Couleur ' + (index + 1), required: true, disabled: busy, value: row.label,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => change({label: e.target.value})
  };
  return <div className="wc-color-edit">
    {preview ? <img src={preview} alt={row.label}/> : row.id ? <CardPhoto item={item} colorId={row.id}/> :
      <span className="wc-photo"><ImagePlus size={19}/></span>}
    <div>
      {item.productColors?.length ?
        <select {...control}><option value="">Choisir la couleur</option>
          {item.productColors.map(name => <option key={name}>{name}</option>)}
        </select> : <input {...control} placeholder="Nom de la couleur" maxLength={50}/>}
      <label className="wc-button"><ImagePlus size={14}/>{row.id || row.photo ? 'Changer la photo' : 'Ajouter la photo'}
        <input className="sr-only" type="file" aria-label={'Photo couleur ' + (index + 1)}
          accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) run(async () => change({photo: await resize(file)}));
          }}/>
      </label>
    </div>
    <button type="button" disabled={busy} aria-label={'Retirer la couleur ' + (index + 1)} onClick={remove}><X size={17}/></button>
  </div>;
}

function Editor({item, adding, busy, run, saved}: {
  item: ProductCard; adding: boolean; busy: boolean; run: (action: () => Promise<void>) => void; saved: () => Promise<void>
}) {
  const [pictures, setPictures] = useState<Picture[]>(() => positions(photoCount(item)));
  const [text, setText] = useState(item.description);
  const nextColor = useRef(0);
  const [colors, setColors] = useState<ColorDraft[]>(() => (item.colors || []).map(c => ({ ...c, key: c.id })));
  const addColor = () => {
    const key = --nextColor.current;
    setColors(prev => [...prev, {key, label: ''}]);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.wc-color-edit:last-of-type input:not([type=file]), .wc-color-edit:last-of-type select')?.focus());
  };
  return <form className="wc-editor" onSubmit={e => {
    e.preventDefault();
    run(async () => {
      const data = new FormData();
      data.append('description', text);
      data.append('version', String(item.version));
      if (pictures.length !== photoCount(item) || pictures.some((picture, i) => picture !== i)) {
        data.append('gallery', JSON.stringify(pictures.map(p => typeof p === 'number' ? p : null)));
        for (const picture of pictures) if (typeof picture !== 'number') data.append('galleryPhoto', picture, 'produit.jpg');
      }
      if (colors.length || item.colors?.length) {
        const labels = colors.map(c => c.label.trim().replace(/\s+/g,' ').normalize('NFC').toLocaleLowerCase('fr'));
        if (labels.includes('') || new Set(labels).size !== labels.length) throw Error('Indiquez un nom distinct pour chaque couleur.');
        if (colors.some(c => !c.id && !c.photo)) throw Error('Ajoutez une photo pour chaque couleur.');
        data.append('colors', JSON.stringify(colors.map(c => ({ id: c.id, label: c.label, upload: !!c.photo }))));
        for (const c of colors) if (c.photo) data.append('colorPhoto', c.photo, 'couleur.jpg');
      }
      const url = base + '/catalog/' + item.id;
      if (adding) await api.postForm(url, data, {timeout: 30000});
      else await api.putForm(url, data, {timeout: 30000});
      await saved();
    });
  }}>
    <strong>{item.name} · {formatCurrency(item.price)}</strong>
    <GalleryEditor item={item} pictures={pictures} change={setPictures} busy={busy} run={run}/>
    <fieldset className="wc-color-editor">
      <legend>Couleurs et photos</legend>
      <small>Une photo par couleur. Ces choix restent propres à WhatsApp.</small>
      {colors.map((row, index) => <ColorEditor key={row.key} {...{item, row, index, busy, run}}
        change={fields => setColors(prev => prev.map(c => c.key === row.key ? {...c, ...fields} : c))}
        remove={() => setColors(prev => prev.filter(c => c.key !== row.key))}/>)}
      <button type="button" className="wc-button" disabled={busy || colors.length >= 20} onClick={addColor}>
        <Plus size={16}/>Ajouter une couleur</button>
    </fieldset>
    <label>Texte envoyé au client
      <textarea className="input" rows={4} maxLength={800} value={text} onChange={e => setText(e.target.value)}
        placeholder="Décrivez le produit en quelques mots…"/>
    </label>
    <small>Le nom et le prix sont ajoutés automatiquement. Cette fiche est commune à toute l’équipe.</small>
    <button type="submit" className="btn btn-primary" disabled={busy}>{adding ? 'Ajouter au catalogue' : 'Enregistrer la fiche'}</button>
  </form>;
}

export function CommerceDialog({view, thread, customer, last, close}: {
  view: ShopView; thread?: Contact; customer?: Customer; last?: number; close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cache = useQueryClient();
  const admin = useAuthStore(s => s.user?.role === 'ADMIN');
  const [screen, show] = useState(view);
  const [query, search] = useState('');
  const [adding, add] = useState(false);
  const [notice, notify] = useState('');
  const [selected, select] = useState<ProductCard>();
  const [color, pick] = useState<CardColor>();
  const [chosen, setChosen] = useState<number[]>([]);
  const [preview, setPreview] = useState<number>();
  const [progress, setProgress] = useState('');
  const [editing, edit] = useState(false);
  const [busy, wait] = useState(false);
  const [error, report] = useState('');
  const [ready, setReady] = useState(false);
  const [sent, setSent] = useState(new Set<string>());
  const [reference, setReference] = useState(last);
  const [uncertain, setUncertain] = useState(false);
  const catalog = useQuery({
    queryKey: ['wa-catalog', adding], ...quiet, enabled: screen === 'catalog',
    queryFn: async ({signal}) => (await api.get<{products: ProductCard[]}>(base + '/catalog',
      {signal, params: adding ? {add: true} : undefined, timeout: 12000})).data.products
  });
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    wait(true); report('');
    try { await action(); }
    catch (err) {
      if (dialog.current) dialog.current.scrollTop = 0;
      report(isAxiosError(err) ? err.response?.data?.error || 'Action non confirmée. Vérifiez avant de réessayer.'
        : err instanceof Error ? err.message : 'Action impossible.');
    } finally { wait(false); }
  };
  const choose = (p?: ProductCard) => {
    select(p); pick(undefined); edit(!!p && adding); report(''); notify(''); setReady(false);
    setChosen(p?.hasPhoto && !p.colors?.length ? [0] : []);
    setPreview(undefined);
    if (dialog.current) dialog.current.scrollTop = 0;
  };
  const reload = async () => {
    const result = await catalog.refetch({throwOnError: true});
    return result.data || [];
  };
  const switchList = (candidates: boolean) => {
    choose(); add(candidates); search('');
  };
  const remove = (p: ProductCard) => {
    if (!window.confirm('Retirer « ' + p.name + ' » du catalogue WhatsApp ? Le produit restera dans AFGestion.')) return;
    void run(async () => {
      await api.delete(base + '/catalog/' + p.id, {data: {version: p.version}});
      switchList(false);
      notify('Produit retiré du catalogue.');
      await cache.invalidateQueries({queryKey: ['wa-catalog']});
    });
  };
  const order = (p: ProductCard) => run(async () => {
    const fresh = (await reload()).find(x => x.id === p.id);
    if (!fresh || productKey(p) !== productKey(fresh)) throw Error('Produit modifié. Revenez au catalogue et vérifiez la fiche.');
    if (color && !fresh.colors?.some(c => c.id === color.id && c.label === color.label)) throw Error('Cette couleur a changé. Rouvrez la fiche.');
    show('create');
  });
  const photoKey = (p: ProductCard, position?: number) => productKey(p) + '-' + (color?.id || 0) + '-' + (position ?? 'main');
  const batch: (number | undefined)[] = color || !selected?.hasPhoto ? [undefined, ...chosen] : chosen;
  const pending = selected ? batch.filter(i => !sent.has(photoKey(selected, i))) : [];
  const changeSelection = (next: number[], position?: number) => {
    if (preview !== position) setReady(false);
    setPreview(position);
    setChosen(next);
  };
  const send = (p: ProductCard) => run(async () => {
    if (!thread || !reference || uncertain || !pending.length || pending.length > maxPhotos) return;
    changeSelection(chosen, pending[0]);
    let previous = reference;
    let confirmed = 0;
    try {
      for (const position of pending) {
        if (pending.length > 1) setProgress('Envoi · ' + (confirmed + 1) + '/' + pending.length);
        const {data} = await api.post<{entryId: number}>(base + '/threads/' + thread.id + '/reply/product',
          {productId: p.id, price: p.price, version: p.version, name: p.name, colorId: color?.id,
            position, continuation: confirmed > 0, lastId: previous}, {timeout: 60000});
        if (!data.entryId) throw Error('Envoi non confirmé.');
        previous = data.entryId;
        setReference(previous);
        setSent(prev => new Set(prev).add(photoKey(p, position)));
        confirmed++;
      }
    } catch (err) {
      setUncertain(true);
      if (confirmed) throw Error('Envoi interrompu. Photos confirmées pour cet envoi · ' + confirmed + '/' + pending.length + '.');
      throw err;
    } finally {
      setProgress('');
      for (const key of [['wa-chat', thread.id], ['wa-threads'], ['wa-unread']]) {
        void cache.invalidateQueries({queryKey: key});
      }
    }
  });
  const needle = normalize(query.trim());
  const items = catalog.data?.filter(p => normalize(p.name + ' ' + p.code).includes(needle)) || [];
  const creating = screen === 'create' && thread;
  const done = !!batch.length && !pending.length;
  const needsColor = !!selected?.colors?.length && !color;
  const hasPhoto = selected?.hasPhoto || !!color;
  const total = selected ? photoCount(selected) : 0;
  const showGallery = total > 1 || (!!selected?.colors?.length && total > 0);
  const previewNumber = pending.indexOf(preview ?? (color ? undefined : 0)) + 1;
  const secondary = thread && !needsColor && !busy && previewNumber > 1;
  const changed = reference !== last;
  const title = creating ? 'Créer une commande' : screen === 'orders' ? 'Commandes du client' :
    adding ? 'Ajouter un produit' : editing ? 'Modifier la fiche' : selected ? 'Fiche produit' : 'Catalogue';
  return createPortal(<dialog ref={dialog} aria-label={title} className={creating ? 'wc-create' : 'wc-modal'}
    onCancel={e => {
      e.preventDefault();
      if (busy) return;
      if (creating) dialog.current?.querySelector<HTMLButtonElement>('button[aria-label="Fermer"]')?.click();
      else close();
    }} onClick={e => { if (e.target === dialog.current && !busy && !creating && !editing) close(); }}>
    {creating ? <CreateOrderModal onClose={close} conversation={{threadId: thread.id, name: thread.name,
      phone: customer?.phone || thread.phone, productId: selected?.id, couleur: color?.label}}/> :
    <div className="wc-body">
      <div className="wc-title">
        {(selected || adding) && <button disabled={busy} aria-label={adding && selected ? 'Retour aux produits' : editing ? 'Retour à la fiche' : 'Retour au catalogue'}
          onClick={() => selected ? choose(editing && !adding ? selected : undefined) : switchList(false)}><ArrowLeft size={20}/></button>}
        <h2>{title}</h2>
        {!selected && screen === 'catalog' && <button aria-label="Actualiser le catalogue" disabled={catalog.isFetching}
          onClick={() => run(async () => { await reload(); })}><RefreshCw size={17}/></button>}
        <button aria-label="Fermer" onClick={close} disabled={busy}><X size={20}/></button>
      </div>
      {thread && <div className="wc-target"><strong dir="auto">{thread.name || 'Client'}</strong>
        <span>{customer?.phone || thread.phone || 'Numéro non communiqué'}</span></div>}
      {error && <p className="wc-error" role="alert">{error}</p>}
      {notice && <p className="wc-success" role="status"><Check size={16}/>{notice}</p>}
      {screen === 'orders' ? (customer && <OrderList customer={customer}/>) :
      !selected ? <>
        {admin && !adding && <button className="wc-button" onClick={() => switchList(true)}><Plus size={16}/>Ajouter un produit</button>}
        {adding && <small>Choisissez un produit actif, puis confirmez son ajout au catalogue WhatsApp.</small>}
        <label className="wc-search"><Search size={17}/>
          <input type="search" placeholder="Nom ou référence" aria-label="Rechercher dans le catalogue"
            value={query} onChange={e => search(e.target.value)}/>
        </label>
        <div className="wc-items">
          {catalog.isError ? <p role="alert">Catalogue indisponible. <button onClick={() => catalog.refetch()}>Réessayer</button></p> :
            catalog.isLoading ? <p>Chargement du catalogue…</p> : !items.length ?
            <p>{query ? 'Aucun résultat pour cette recherche.' : adding ? 'Aucun autre produit actif à ajouter.' : 'Aucun produit dans le catalogue WhatsApp.'}</p> :
            items.map(p => <button key={productKey(p)} className="wc-row" onClick={() => choose(p)}>
              <CardPhoto item={p} colorId={p.hasPhoto ? undefined : p.colors?.[0]?.id}/>
              <span><strong>{p.name}</strong><small>{p.code}{photoCount(p) > 1 && ' · ' + photoCount(p) + ' photos'}{!!p.colors?.length && ' · ' + p.colors.map(c => c.label).join(', ')}</small></span>
              <b>{formatCurrency(p.price)}</b><ChevronRight size={16}/>
            </button>)}
        </div>
      </> : editing ? <Editor item={selected} adding={adding} busy={busy} run={run} saved={async () => {
        if (adding) {
          switchList(false);
          notify(selected.name + ' ajouté au catalogue.');
          await cache.invalidateQueries({queryKey: ['wa-catalog']});
          return;
        }
        const items = await reload();
        choose(items.find(p => p.id === selected.id));
        notify('Fiche enregistrée.');
      }}/> : <>
        {!!selected.colors?.length && <fieldset className="wc-colors">
          <legend>Choisir une couleur</legend>
          {selected.colors.map(c => <button type="button" key={c.id} aria-pressed={color?.id === c.id}
            disabled={busy} onClick={() => {
              if (color?.id !== c.id) { setReady(false); pick(c); changeSelection([]); }
              else changeSelection(chosen);
            }}>
            <CardPhoto item={selected} colorId={c.id}/><span>{c.label}</span>
            {color?.id === c.id && <Check size={14}/>}
          </button>)}
        </fieldset>}
        <div className="wc-preview"><div>
          {hasPhoto && <CardPhoto key={photoKey(selected, preview)} item={selected}
            colorId={preview === undefined ? color?.id : undefined} position={preview} ready={setReady}/>}
          {secondary ? <div className="wc-caption-note">
            <small>Photo {previewNumber}/{pending.length} · Sans légende</small>
            <button type="button" onClick={() => changeSelection(chosen, pending[0])}>Voir la première photo et son texte</button>
          </div> : <p dir="auto">{selected.message}{color && '\nCouleur — ' + color.label}</p>}
        </div></div>
        {showGallery && <fieldset className="wc-gallery">
          <legend>{thread && !needsColor ? 'Photos à envoyer · ' + pending.length + '/' + maxPhotos : 'Photos du produit'}</legend>
          {thread && !needsColor && <div className="wc-info">
            <small>{color ? (sent.has(photoKey(selected)) ? 'Photo de la couleur déjà envoyée.' :
              'Photo de la couleur incluse. Ajoutez des vues du produit.') : 'Cochez les photos à envoyer.'}</small>
            {!color && <button className="wc-button" disabled={busy} onClick={() =>
              chosen.length === total ? changeSelection([]) : changeSelection(positions(total), 0)}>
              {chosen.length === total ? 'Tout décocher' : 'Tout sélectionner'}</button>}
          </div>}
          <div className="wc-thumbs">
            {positions(total).map(i => {
              const sending = !!thread && !needsColor;
              const included = chosen.includes(i);
              const alreadySent = sending && sent.has(photoKey(selected, i));
              return <button type="button" key={i}
                aria-label={(sending ? 'Sélectionner' : 'Afficher') + ' la photo ' + (i+1) + (alreadySent ? ' (envoyée)' : '')}
                aria-pressed={sending ? included : (preview ?? (color ? undefined : 0)) === i}
                disabled={busy || alreadySent || (sending && !included && batch.length >= maxPhotos)}
                onClick={() => {
                  if (!sending) changeSelection(chosen, i);
                  else if (included) {
                    const next = chosen.filter(n => n !== i);
                    changeSelection(next, next[next.length - 1]);
                  } else changeSelection([...chosen, i], i);
                }}>
                <CardPhoto item={selected} position={i}/>
                {sending && <span>{alreadySent ? <Check size={14}/> : included ? pending.indexOf(i) + 1 : ''}</span>}
              </button>;
            })}
          </div>
          {thread && pending.length > 1 && <small>Le texte accompagne uniquement la première photo.</small>}
        </fieldset>}
        <div className="wc-info"><small>{needsColor ? 'Sélectionnez une couleur' : hasPhoto ? (showGallery ? 'Galerie' : 'Photo et message') : 'Message sans photo'} · Réf. interne {selected.code}</small>
          {admin && <button type="button" className="wc-button" disabled={busy} onClick={() => { edit(true); report(''); notify(''); }}>
            <Pencil size={15}/>Modifier</button>}</div>
        {admin && <button type="button" className="text-sm font-semibold text-rose-700" disabled={busy}
          onClick={() => remove(selected)}>Retirer du catalogue</button>}
        {done && <strong className="wc-success" role="status"><Check size={18}/>Fiche envoyée</strong>}
        {thread && <>
          {!busy && !done && (uncertain || changed) && <p className="wc-error" role="alert">Fermez le catalogue et vérifiez la conversation avant de continuer.</p>}
          <div className="wc-actions">
            {!done && <button className="btn btn-primary"
              disabled={busy || !pending.length || needsColor || !reference || changed || uncertain || selected.price <= 0 || (hasPhoto && !ready)}
              onClick={() => send(selected)}><Send size={16}/>{progress || (pending.length > 1 ? 'Envoyer les ' + pending.length + ' photos' : 'Envoyer la fiche')}</button>}
            <button className={done ? 'btn btn-primary' : 'btn btn-secondary'}
              disabled={busy || needsColor} onClick={() => order(selected)}><Plus size={16}/>Créer une commande</button>
          </div>
        </>}
      </>}
    </div>}
  </dialog>, document.body);
}

export function CatalogManager() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="wa-manage-trigger" title="Gérer le catalogue" aria-label="Gérer le catalogue"
      onClick={() => setOpen(true)}><ShoppingBag size={17}/><b>Catalogue</b></button>
    {open && <CommerceDialog view="catalog" close={() => setOpen(false)}/>}
  </>;
}
