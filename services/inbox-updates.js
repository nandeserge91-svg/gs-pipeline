import { randomUUID } from 'node:crypto';

// Une instance WhatsApp par serveur. Garder uniquement les identifiants récents,
// jamais le contenu des conversations. Après redémarrage, resynchroniser le client.
export class InboxUpdates {
  epoch = randomUUID();
  revision = 0;
  events = [];
  listeners = new Set();

  reset() {
    this.epoch = randomUUID();
    this.revision = 0;
    this.events = [];
    for (const listener of this.listeners) listener();
  }

  changed(event) {
    this.events.push({ ...event, revision: ++this.revision });
    if (this.events.length > 128) this.events.shift();
    for (const listener of this.listeners) listener(event.userId);
  }

  snapshot(since, userId) {
    const cursor = this.epoch + ':' + this.revision;
    const [epoch, position] = (since || '').split(':');
    const revision = Number(position);
    if (epoch !== this.epoch || !Number.isSafeInteger(revision) || revision > this.revision ||
        revision < this.revision - this.events.length) {
      return { cursor, reset: true };
    }
    const threads = new Set();
    let seen = false;
    for (const event of this.events) {
      if (event.revision <= revision) continue;
      if (event.threadId) threads.add(event.threadId);
      if (event.userId === userId) seen = true;
    }
    return { cursor, threads: [...threads], seen };
  }

  // Une attente par onglet visible. Aucune connexion à la base pendant l'attente.
  // Regrouper les rafales, sans retarder l'expiration ni le nettoyage à la fermeture.
  watch(res, since, userId) {
    const current = this.snapshot(since, userId);
    if (current.reset || current.seen || current.threads.length) return res.json(current);
    const cleanup = () => {
      clearTimeout(timeout);
      clearTimeout(batch);
      this.listeners.delete(signal);
      res.off('close', cleanup);
    };
    const finish = () => {
      cleanup();
      if (!res.destroyed) res.json(this.snapshot(since, userId));
    };
    const timeout = setTimeout(finish, 25000);
    let batch;
    const signal = reader => {
      if (reader && userId !== reader) return;
      if (!batch) batch = setTimeout(finish, 450);
    };
    this.listeners.add(signal);
    res.once('close', cleanup);
  }
}
