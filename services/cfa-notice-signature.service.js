import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';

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

export async function signCfaNotice(db, purchase, now = new Date()) {
  const { uid, ref, pixelId, eligible, eventName, eventId, eventTime, value, currency } = purchase ?? {};
  const timestamp = now instanceof Date ? Math.floor(now.getTime() / 1000) : NaN;
  if (eligible !== true ||
      typeof uid !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(uid) ||
      typeof ref !== 'string' || !/^CF-\d{8}-\d{6}-[A-Z0-9]{4}$/.test(ref) ||
      typeof pixelId !== 'string' || !/^[1-9]\d{4,24}$/.test(pixelId) ||
      eventName !== 'Purchase' || eventId !== 'cfa-livree-' + uid ||
      !Number.isSafeInteger(timestamp) || !Number.isSafeInteger(eventTime) ||
      eventTime <= 0 || eventTime > timestamp || timestamp - eventTime >= 7 * 86400 ||
      !Number.isSafeInteger(value) || value <= 0 || currency !== 'XOF') {
    throw new Error('Achat non admissible à la signature.');
  }

  // Liste exhaustive des champs du contrat WordPress. Ne jamais sérialiser la commande entière.
  const payload = Buffer.from(JSON.stringify({
    uid, ref, pixelId, eventName, eventId, eventTime, value, currency, timestamp
  }), 'utf8').toString('base64url');
  const { privateKey } = await noticeKey(db);
  const signature = sign(null, Buffer.from(domain + '\n' + payload, 'utf8'), privateKey);
  return { payload, signature: signature.toString('base64url') };
}
