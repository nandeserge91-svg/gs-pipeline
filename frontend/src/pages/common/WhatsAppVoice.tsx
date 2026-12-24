import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Play, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';

export function WhatsAppVoice({ url, active }: { url: string; active: boolean }) {
  const player = useRef<HTMLAudioElement>(null);
  const [loading, setLoading] = useState(false);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [listened, setListened] = useState(false);
  const request = useRef<AbortController>();

  useEffect(() => {
    if (!active) {
      request.current?.abort();
      player.current?.pause();
      setLoading(false);
    }
    return () => { request.current?.abort(); };
  }, [active]);

  useEffect(() => {
    if (!src) return;
    const audio = player.current;
    // Le navigateur peut demander un second geste après le téléchargement.
    if (audio) void audio.play().catch(() => {});
    return () => {
      audio?.pause();
      URL.revokeObjectURL(src);
    };
  }, [src]);

  const listen = async () => {
    if (!active || loading) return;
    const controller = new AbortController();
    request.current = controller;
    setFailed(false);
    setLoading(true);
    try {
      const { data } = await api.get<Blob>(url, { signal: controller.signal, responseType: 'blob', timeout: 45000 });
      if (!controller.signal.aborted) setSrc(URL.createObjectURL(data));
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return <div className={'wa-voice' + (listened ? ' listened' : '')}>
    {src ? <audio ref={player} controls controlsList="nodownload" src={src} aria-label="Note vocale WhatsApp"
      onPlaying={e => {
        if (!active) { e.currentTarget.pause(); return; }
        for (const other of document.querySelectorAll<HTMLAudioElement>('.wa-voice audio')) {
          if (other !== e.currentTarget) other.pause();
        }
        setListened(true);
      }}
      onError={() => { setSrc(''); setFailed(true); }}/>
    : <button type="button" onClick={listen} disabled={!active || loading}>
        <span>{loading ? <Loader2 size={17} className="animate-spin"/> : failed ? <RefreshCw size={17}/> : <Play size={17} fill="currentColor"/>}</span>
        {loading ? 'Chargement…' : failed ? 'Réessayer' : 'Écouter la note vocale'}
        <Mic size={16} aria-hidden="true"/>
      </button>}
    {failed && <small role="alert">Note indisponible. Vérifiez sur le téléphone.</small>}
  </div>;
}
