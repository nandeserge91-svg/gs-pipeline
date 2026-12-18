import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { isStoreRef, isStoreTunnel } from './cfa-signature.service.js';

const keySelect = { publicKey: true, privateKey: true };
const domain = 'afgestion:comble-fente-auto:purchase:v1';

function rawPublicKey(key) {
  return Buffer.from(key.export({ format: 'jwk' }).x, 'base64url').toString('base64');
}

function encodedPrivateKey(key) {
  return key.export({ type: 'pkcs8', format: 'der' }).toString('base64');
}

function findKey(db) {
  return db.cfaNoticeKey.findUnique({ where: { id: 1 }, select: keySelect });
}

async function initializeKey(tx) {
  // Verrou PostgreSQL du premier démarrage, commun à toutes les instances.
  // Relire après le verrou avant de générer la paire. La clé publiée reste stable.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(4408897, 1)`;
  const existing = await findKey(tx);
  if (existing !== null) return existing;

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return tx.cfaNoticeKey.create({
    data: { id: 1, privateKey: encodedPrivateKey(privateKey), publicKey: rawPublicKey(publicKey) },
    select: keySelect
  });
}

async function noticeKey(db) {
  try {
    let row = await findKey(db);
    if (row === null) {
      // Prisma retire $transaction du client fourni à une transaction en cours.
      row = typeof db.$transaction === 'function'
        ? await db.$transaction(initializeKey, { isolationLevel: 'ReadCommitted' })
        : await initializeKey(db);
    }
    const privateKey = createPrivateKey({
      key: Buffer.from(row.privateKey, 'base64'), type: 'pkcs8', format: 'der'
    });
    if (privateKey.asymmetricKeyType !== 'ed25519' || encodedPrivateKey(privateKey) !== row.privateKey ||
        rawPublicKey(createPublicKey(privateKey)) !== row.publicKey) {
      throw new Error('Paire de clés incohérente.');
    }
    return { privateKey, publicKey: row.publicKey };
  } catch {
    // Ne jamais propager les arguments de la requête Prisma ou les détails de la clé.
    throw new Error('Clé de signature indisponible.');
  }
}

export async function getCfaNoticePublicKey(db) {
  const { publicKey } = await noticeKey(db);
  return publicKey;
}

async function signEnvelope(db, data, purpose) {
  const payload = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const { privateKey } = await noticeKey(db);
  const signature = sign(null, Buffer.from(purpose + '\n' + payload, 'utf8'), privateKey);
  return { payload, signature: signature.toString('base64url') };
}

// Les commandes d'administration ne peuvent pas tenir lieu de justificatif d'achat.
export function signTunnelSetting(db, { url, pixelId, productCode, action, revision }) {
  if (!isStoreTunnel(url) || !['inspect', 'pause', 'activate'].includes(action) ||
      typeof pixelId !== 'string' || !/^[1-9]\d{4,24}$/.test(pixelId) ||
      (action === 'inspect' ? revision !== null || productCode !== null :
        !Number.isSafeInteger(revision) || revision < 0 ||
        typeof productCode !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,79}$/.test(productCode))) {
    throw new Error('Commande de configuration invalide.');
  }
  return signEnvelope(db, { url, pixelId, productCode, action, revision, timestamp: Math.floor(Date.now() / 1000) },
    'afgestion:tunnel:settings:v2');
}

export async function signCfaNotice(db, purchase, now = new Date()) {
  const { uid, ref, pixelId, eligible, eventName, eventId, eventTime, value, currency } = purchase ?? {};
  const store = purchase?.tunnelUrl !== undefined;
  const timestamp = now instanceof Date ? Math.floor(now.getTime() / 1000) : NaN;
  if (eligible !== true ||
      typeof uid !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(uid) ||
      typeof ref !== 'string' || (store ? !isStoreRef(ref) || !isStoreTunnel(purchase.tunnelUrl) :
        !/^CF-\d{8}-\d{6}-[A-Z0-9]{4}$/.test(ref)) ||
      typeof pixelId !== 'string' || !/^[1-9]\d{4,24}$/.test(pixelId) ||
      eventName !== 'Purchase' || eventId !== (store ? 'afg-livree-' : 'cfa-livree-') + uid ||
      !Number.isSafeInteger(timestamp) || !Number.isSafeInteger(eventTime) ||
      eventTime <= 0 || eventTime > timestamp || timestamp - eventTime >= 7 * 86400 ||
      !Number.isSafeInteger(value) || value <= 0 || currency !== 'XOF') {
    throw new Error('Achat non admissible à la signature.');
  }

  // Liste exhaustive des champs du contrat WordPress. Ne jamais sérialiser la commande entière.
  return signEnvelope(db, {
    uid, ref, pixelId, eventName, eventId, eventTime, value, currency, timestamp,
    ...(store && { tunnelUrl: purchase.tunnelUrl })
  }, store ? 'afgestion:tunnel:purchase:v2' : domain);
}
