import { useEffect, useRef, useState } from 'react';
import { ImageOff, Loader2, Maximize2, X } from 'lucide-react';
import { api } from '@/lib/api';

type Props = {
  url: string;
  caption: string;
  active: boolean;
  enlarged: boolean;
  expand: (open: boolean) => void;
};

export function WhatsAppPhoto({ url, caption, active, enlarged, expand }: Props) {
  const frame = useRef<HTMLButtonElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const [near, setNear] = useState(false);
  const [src, setSrc] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const button = frame.current;
    if (!button || !active) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting),
      { root: button.closest('.wa-log'), rootMargin: '240px 0px' });
    observer.observe(button);
    return () => { observer.disconnect(); setNear(false); };
  }, [active]);

  // Le fichier est privé. Libérer l'URL locale en quittant la zone de lecture.
  const visible = active && (near || enlarged);
  useEffect(() => {
    if (!visible) return;
    const request = new AbortController();
    let local = '';
    api.get<Blob>(url, { signal: request.signal, responseType: 'blob', timeout: 30000 })
      .then(({ data }) => {
        if (request.signal.aborted) return;
        local = URL.createObjectURL(data);
        setSrc(local);
      }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => {
      request.abort();
      if (local) URL.revokeObjectURL(local);
      setSrc('');
      setLoaded(false);
      setFailed(false);
    };
  }, [visible, url, attempt]);

  const alt = caption || 'Photo WhatsApp';
  return <>
    <button type="button" ref={frame} className={'wa-photo' + (loaded ? ' loaded' : '')}
      aria-label={failed ? 'Réessayer de charger la photo' : loaded ? 'Agrandir la photo' : 'Chargement de la photo'}
      disabled={!loaded && !failed} onClick={() => {
        if (failed) { retry(n => n + 1); return; }
        viewer.current?.showModal();
        expand(true);
      }}>
      {failed ? <><ImageOff size={22}/>Photo indisponible<strong>Réessayer</strong></> : <>
        {!loaded && <Loader2 className="animate-spin" size={22}/>}
        {src && <img src={src} alt={alt} onLoad={() => setLoaded(true)} onError={() => setFailed(true)}/>}
        {loaded && <Maximize2 className="wa-zoom" size={16}/>}
      </>}
    </button>
    <dialog ref={viewer} className="wa-lightbox" aria-label="Photo agrandie" onClose={() => expand(false)}
      onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation(); }}
      onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
      <button type="button" aria-label="Fermer la photo" onClick={() => viewer.current?.close()}><X/></button>
      {enlarged && src && <img src={src} alt={alt}/>}
    </dialog>
  </>;
}
