import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { api } from '@/lib/api';

type Changes = { cursor: string; reset?: boolean; threads?: number[]; seen?: boolean };

// Une seule attente authentifiée pour le compteur, la liste et la conversation.
// Le serveur ne renvoie que les références qui ont changé depuis le dernier curseur.
export function useInboxChanges() {
  const cache = useQueryClient();
  useEffect(() => {
    let cursor: string | undefined;
    let pending: AbortController | undefined;
    let timer: number | undefined;
    let errors = 0;
    let closed = false;

    const refresh = (update: Partial<Changes>) => {
      const all = !!update.reset;
      const threads = update.threads || [];
      if (!all && !update.seen && !threads.length) return;
      void cache.invalidateQueries({
        predicate: ({ queryKey: [key, id] }) => {
          if (key === 'wa-unread') return true;
          if (key === 'wa-status') return all;
          if (key === 'wa-threads') return all || threads.length > 0;
          return key === 'wa-chat' && (all || threads.includes(Number(id)));
        }
      });
    };

    const watch = async () => {
      if (closed || document.hidden || !navigator.onLine || pending) return;
      const request = new AbortController();
      pending = request;
      let delay = 0;
      try {
        const { data } = await api.get<Changes>('/whatsapp/web/changes', {
          signal: request.signal, params: { since: cursor }, timeout: 32000
        });
        if (request.signal.aborted) return;
        if (!data?.cursor || typeof data.cursor !== 'string') throw new Error('Réponse indisponible');
        // Une reconnexion ou une mise en ligne peut changer la session du téléphone.
        if (errors) refresh({reset: true});
        else refresh(data);
        cursor = data.cursor;
        errors = 0;
        // Borner aussi la fréquence si une série de photos arrive.
        delay = data.reset || data.threads?.length || data.seen ? 500 : 100;
      } catch (error) {
        if (request.signal.aborted) return;
        if (isAxiosError(error) && [401, 403].includes(error.response?.status || 0)) return;
        errors++;
        // Mode de secours pour les réseaux qui coupent les requêtes longues.
        refresh({reset: true});
        delay = Math.min(errors * 5000, 15000);
      } finally {
        if (pending === request) pending = undefined;
      }
      if (!closed && !request.signal.aborted) timer = window.setTimeout(watch, delay);
    };

    const stop = () => {
      window.clearTimeout(timer);
      pending?.abort();
      pending = undefined;
    };
    const resume = () => {
      stop();
      void watch();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', stop);
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', resume);
    void watch();
    return () => {
      closed = true;
      stop();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', stop);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', resume);
    };
  }, [cache]);
}
