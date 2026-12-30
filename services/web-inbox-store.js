import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import unzipper from 'unzipper';
import { join } from 'node:path';
import web from 'whatsapp-web.js';

// Railway remplace le système de fichiers à chaque mise en production.
// Seule la sauvegarde du connecteur RemoteAuth de cette instance est conservée.
const id = 'afgestion-inbox';
export class InboxStore {
  constructor(db, directory, secret) {
    if (!secret) throw new Error('Clé de sauvegarde non configurée');
    this.table = db.webInboxSession;
    this.directory = directory;
    this.key = hkdfSync('sha256', secret, 'afgestion', 'whatsapp-inbox-backup-v1', 32);
  }

  async sessionExists() {
    return !!(await this.table.findUnique({ where: { id }, select: { id: true } }));
  }

  async save({session}) {
    const data = await readFile(join(this.directory, session + '.zip'));
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    await this.table.upsert({ where: { id }, create: { id, encrypted }, update: { encrypted } });
  }

  async extract({path}) {
    const {encrypted} = await this.table.findUniqueOrThrow({ where: { id } });
    const decipher = createDecipheriv('aes-256-gcm', this.key, encrypted.subarray(0, 12));
    decipher.setAuthTag(encrypted.subarray(-16));
    const data = Buffer.concat([decipher.update(encrypted.subarray(12, -16)), decipher.final()]);
    await writeFile(path, data, { mode: 0o600 });
  }

  async delete() {
    await this.table.deleteMany({where: {id}});
  }
}

// Ne pas laisser un échec de sauvegarde asynchrone arrêter le serveur de commandes.
// Attendre la fin d'une écriture en cours avant la dissociation.
export class InboxAuth extends web.RemoteAuth {
  async extractRemoteSession() {
    try {
      await super.extractRemoteSession();
    } catch {
      // Archive illisible : repartir avec un profil de conteneur vide pour
      // présenter le QR. Conserver la sauvegarde distante jusqu'au nouvel appairage.
      this.client.emit('inbox_restore_error');
      const previous = this.store;
      this.store = { sessionExists: async () => false };
      try { await super.extractRemoteSession(); }
      finally { this.store = previous; }
    }
  }

  async unCompressSession(path) {
    // Attendre l'écriture des fichiers, pas seulement la fin du flux d'entrée.
    try {
      const archive = await unzipper.Open.file(path);
      await archive.extract({ path: this.userDataDir, concurrency: 4 });
    } finally {
      await unlink(path);
    }
  }

  async afterAuthReady() {
    if (this.closed || this.timer) return;
    const backup = async () => {
      if (this.closed) return;
      this.pending = this.storeRemoteSession().catch(() => {
        this.client.emit('inbox_backup_error');
      });
      await this.pending;
      if (!this.closed) this.timer = setTimeout(backup, this.backupSyncIntervalMs);
    };
    this.timer = setTimeout(backup, 60000);
  }

  async destroy() {
    this.closed = true;
    clearTimeout(this.timer);
    await this.pending;
    await super.destroy();
  }

  // Le connecteur appelle disconnect() aussi sur un conflit de navigateur,
  // avant même de transmettre le motif au gestionnaire de session.
  async disconnect() {
    await this.destroy();
  }

  async logout() {
    await this.destroy();
    try {
      await super.disconnect();
    } catch {
      this.client.emit('inbox_backup_error');
    }
  }
}
