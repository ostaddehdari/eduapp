import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createTenantTransactions } from '../../../packages/data/src/tenant-transactions.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const maxBytes = 10 * 1024 * 1024;
const fail = code => { throw new Error(code); };
function sniff(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buffer.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}

export function createAssetService({ pool, storage, scan, authorize, quotaBytes, tokenSecret,
  now = () => new Date() }) {
  if (typeof pool?.connect !== 'function' || !storage || !['s3','local'].includes(storage.name) ||
    typeof scan !== 'function' || typeof authorize !== 'function' || typeof quotaBytes !== 'function' ||
    !Buffer.isBuffer(tokenSecret) || tokenSecret.length < 32) throw new Error('INVALID_ASSET_CONFIGURATION');
  const transactions = createTenantTransactions(pool);
  const permitted = async (identity, tenantId, action) => {
    if (!uuid(tenantId) || !uuid(identity?.actorId) ||
      await authorize({ identity, tenantId, action }) !== true) fail('FORBIDDEN');
  };
  const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

  async function createSession({ identity, tenantId, sizeBytes, mimeType, sha256 }) {
    await permitted(identity, tenantId, 'assets.upload');
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > maxBytes || !sha(sha256) ||
      !['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(mimeType)) fail('INVALID_UPLOAD');
    const limit = await quotaBytes({ identity, tenantId });
    if (!Number.isSafeInteger(limit) || limit < 0) fail('QUOTA_UNAVAILABLE');
    const id = randomUUID(), key = `tenants/${tenantId}/${randomBytes(24).toString('hex')}`;
    const expires = new Date(now().getTime() + 15 * 60_000);
    return transactions.run(tenantId, async db => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 60101))', [tenantId]);
      const { rows: [used] } = await db.query(`SELECT
        (SELECT COALESCE(sum(size_bytes),0)::text FROM assets.media_assets WHERE tenant_id=$1) AS stored,
        (SELECT COALESCE(sum(size_bytes),0)::text FROM assets.upload_sessions
          WHERE tenant_id=$1 AND status='pending' AND expires_at > $2) AS reserved`, [tenantId, now()]);
      if (BigInt(used.stored) + BigInt(used.reserved) + BigInt(sizeBytes) > BigInt(limit)) fail('QUOTA_EXCEEDED');
      await db.query(`INSERT INTO assets.upload_sessions
        (tenant_id,id,expires_at,status,object_key,sha256,mime_type,size_bytes,created_by)
        VALUES ($1,$2,$3,'pending',$4,$5,$6,$7,$8)`,
      [tenantId,id,expires,key,sha256,mimeType,sizeBytes,identity.actorId]);
      return { id, expiresAt: expires.toISOString(), maxBytes: sizeBytes };
    });
  }

  async function complete({ identity, tenantId, sessionId, bytes }) {
    await permitted(identity, tenantId, 'assets.upload');
    if (!uuid(sessionId) || !Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxBytes) fail('INVALID_UPLOAD');
    const session = await transactions.run(tenantId, async db => {
      const { rows: [row] } = await db.query('SELECT * FROM assets.upload_sessions WHERE tenant_id=$1 AND id=$2', [tenantId,sessionId]);
      return row;
    });
    if (!session) fail('NOT_FOUND');
    if (session.created_by !== identity.actorId) fail('FORBIDDEN');
    if (session.status === 'complete') return { assetId: session.asset_id, replayed: true };
    if (new Date(session.expires_at) <= now()) fail('EXPIRED');
    if (bytes.length !== Number(session.size_bytes) || checksum(bytes) !== session.sha256 || sniff(bytes) !== session.mime_type) fail('CONTENT_MISMATCH');
    if (await scan({ bytes, mimeType: session.mime_type, sha256: session.sha256 }) !== 'clean') fail('SCAN_REJECTED');
    await storage.put(session.object_key, bytes);
    return transactions.run(tenantId, async db => {
        const { rows: [locked] } = await db.query(`SELECT * FROM assets.upload_sessions WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId,sessionId]);
        if (locked.status === 'complete') return { assetId: locked.asset_id, replayed: true };
        if (new Date(locked.expires_at) <= now()) fail('EXPIRED');
        const { rows: [asset] } = await db.query(`INSERT INTO assets.media_assets
          (tenant_id,object_key,sha256,privacy,scan_status,size_bytes,mime_type,storage_provider)
          VALUES ($1,$2,$3,'private','clean',$4,$5,$6) RETURNING id`,
        [tenantId,locked.object_key,locked.sha256,locked.size_bytes,locked.mime_type,storage.name]);
        await db.query(`UPDATE assets.upload_sessions SET status='complete',asset_id=$3 WHERE tenant_id=$1 AND id=$2`,
          [tenantId,sessionId,asset.id]);
        return { assetId: asset.id, replayed: false };
    });
  }

  async function issueRead({ identity, tenantId, assetId }) {
    await permitted(identity, tenantId, 'assets.read');
    if (!uuid(assetId)) fail('INVALID_ASSET');
    const row = await transactions.run(tenantId, async db => (await db.query(`SELECT id FROM assets.media_assets
      WHERE tenant_id=$1 AND id=$2 AND privacy='private' AND scan_status='clean' AND storage_provider=$3`,
    [tenantId,assetId,storage.name])).rows[0]);
    if (!row) fail('NOT_FOUND');
    const payload = Buffer.from(JSON.stringify({ tenantId, assetId, exp: now().getTime() + 60_000 })).toString('base64url');
    const mac = createHmac('sha256',tokenSecret).update(payload).digest('base64url');
    return { token: `${payload}.${mac}`, expiresInSeconds: 60 };
  }

  async function read({ identity, tenantId, token }) {
    await permitted(identity, tenantId, 'assets.read');
    if (typeof token !== 'string' || token.length > 500 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) fail('INVALID_TOKEN');
    const [payload, mac] = token.split('.');
    const expected = createHmac('sha256',tokenSecret).update(payload).digest();
    const actual = Buffer.from(mac,'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) fail('INVALID_TOKEN');
    let claim;
    try { claim = JSON.parse(Buffer.from(payload,'base64url').toString('utf8')); } catch { fail('INVALID_TOKEN'); }
    if (claim.tenantId !== tenantId || !uuid(claim.assetId) ||
      !Number.isSafeInteger(claim.exp) || now().getTime() >= claim.exp) fail('INVALID_TOKEN');
    const row = await transactions.run(tenantId, async db => (await db.query(`SELECT object_key,sha256,mime_type
      FROM assets.media_assets WHERE tenant_id=$1 AND id=$2 AND scan_status='clean' AND privacy='private'
      AND storage_provider=$3`, [tenantId,claim.assetId,storage.name])).rows[0]);
    if (!row) fail('NOT_FOUND');
    const bytes = await storage.get(row.object_key);
    if (checksum(bytes) !== row.sha256) fail('STORAGE_INTEGRITY_FAILED');
    return { bytes, mimeType: row.mime_type };
  }
  return Object.freeze({ createSession, complete, issueRead, read });
}
