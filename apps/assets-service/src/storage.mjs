import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const keyPattern = /^tenants\/[a-f0-9-]{36}\/[a-f0-9]{48}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const enc = value => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export function createLocalStorage({ root, environment }) {
  if (!['test', 'development'].includes(environment) || !root || !isAbsolute(root)) {
    throw new Error('LOCAL_STORAGE_DISABLED');
  }
  const base = resolve(root);
  const path = key => {
    if (!keyPattern.test(key)) throw new Error('INVALID_OBJECT_KEY');
    return join(base, ...key.split('/'));
  };
  return Object.freeze({ name: 'local', async put(key, bytes) {
    const file = path(key);
    await mkdir(resolve(file, '..'), { recursive: true, mode: 0o700 });
    let fd;
    try { fd = await open(file, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST' || digest(await readFile(file)) !== digest(bytes)) throw error;
      return;
    }
    try { await fd.writeFile(bytes); } finally { await fd.close(); }
  }, async get(key) { return readFile(path(key)); }, async remove(key) { await rm(path(key), { force: true }); } });
}

function signedRequest({ method, endpoint, bucket, key, body, accessKey, secretKey, region, now }) {
  if (!keyPattern.test(key) || !/^[a-z0-9][a-z0-9.-]{2,62}$/.test(bucket)) throw new Error('INVALID_STORAGE_CONFIG');
  const url = new URL(endpoint);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    !['http:', 'https:'].includes(url.protocol)) throw new Error('INVALID_STORAGE_ENDPOINT');
  url.pathname = '/' + bucket + '/' + key.split('/').map(enc).join('/');
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = date.slice(0, 8);
  const payloadHash = digest(body ?? Buffer.alloc(0));
  const scope = `${day}/${region}/s3/aws4_request`;
  const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${date}\n`;
  const headersList = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = `${method}\n${url.pathname}\n\n${canonicalHeaders}\n${headersList}\n${payloadHash}`;
  const stringToSign = `AWS4-HMAC-SHA256\n${date}\n${scope}\n${digest(canonical)}`;
  let signingKey = createHmac('sha256', 'AWS4' + secretKey).update(day).digest();
  for (const part of [region, 's3', 'aws4_request']) signingKey = createHmac('sha256', signingKey).update(part).digest();
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return { url, headers: {
    'x-amz-date': date, 'x-amz-content-sha256': payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${headersList}, Signature=${signature}`,
  } };
}

export function createS3Storage({ endpoint, bucket, region, accessKey, secretKey,
  environment, fetchImpl = fetch, now = () => new Date() }) {
  if (!endpoint || !bucket || !region || !accessKey || !secretKey ||
    (environment === 'production' && new URL(endpoint).protocol !== 'https:') ||
    !['production', 'staging', 'test', 'development'].includes(environment)) throw new Error('INVALID_STORAGE_CONFIG');
  let privacyVerifiedAt = 0;
  let probeRevision = 0;
  async function request(method, key, body) {
    const signed = signedRequest({ method, endpoint, bucket, key, body, accessKey, secretKey, region, now: now() });
    const response = await fetchImpl(signed.url, { method, headers: signed.headers, body, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error('STORAGE_ERROR_' + response.status);
    return response;
  }
  const requireVerified = () => {
    const age = now().getTime() - privacyVerifiedAt;
    if (environment === 'production' && (!privacyVerifiedAt || age < 0 || age >= 300_000))
      throw new Error('BUCKET_PRIVACY_UNVERIFIED');
  };
  return Object.freeze({ name: 's3',
    async verifyPrivateBucket() {
      const revision = ++probeRevision;
      privacyVerifiedAt = 0;
      const key = `tenants/${randomUUID()}/${randomBytes(24).toString('hex')}`;
      const bytes = randomBytes(32);
      await request('PUT', key, bytes);
      try {
        const restored = Buffer.from(await (await request('GET', key)).arrayBuffer());
        if (digest(restored) !== digest(bytes)) throw new Error('STORAGE_PROBE_MISMATCH');
        const { url } = signedRequest({ method: 'GET', endpoint, bucket, key,
          accessKey, secretKey, region, now: now() });
        const anonymous = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000) });
        if (![401, 403].includes(anonymous.status)) throw new Error('BUCKET_PUBLIC_OR_UNVERIFIED');
      } finally {
        try { await request('DELETE', key); } catch (error) {
          privacyVerifiedAt = 0;
          throw error;
        }
      }
      // Privacy can change outside the service; never keep a successful probe forever.
      if (revision !== probeRevision) throw new Error('BUCKET_PRIVACY_UNVERIFIED');
      privacyVerifiedAt = now().getTime();
      return true;
    },
    async put(key, bytes) { requireVerified(); await request('PUT', key, bytes); },
    async get(key) { requireVerified(); return Buffer.from(await (await request('GET', key)).arrayBuffer()); },
    async remove(key) { requireVerified(); await request('DELETE', key); },
  });
}
