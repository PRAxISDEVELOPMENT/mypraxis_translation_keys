const keyUrl = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const decoder = new TextDecoder();
const encoder = new TextEncoder();
let cachedKeys;

function decodeBase64Url(value) {
  if (!/^[\w-]+$/.test(value)) throw new Error('Invalid JWT encoding');

  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (byte) =>
    byte.charCodeAt(0)
  );
}

function readJwtPart(value) {
  return JSON.parse(decoder.decode(decodeBase64Url(value)));
}

async function getPublicKey(keyId, now) {
  if (!cachedKeys || cachedKeys.expires <= now) {
    const response = await fetch(keyUrl, { redirect: 'manual' });
    if (!response.ok) throw new Error('Firebase public keys unavailable');

    const { keys } = await response.json();
    const maxAge = Number(response.headers.get('Cache-Control')?.match(/\bmax-age=(\d+)/)?.[1] || 0);

    cachedKeys = { keys, expires: now + maxAge };
  }

  return cachedKeys.keys.find((key) => key.kid === keyId && key.kty === 'RSA');
}

export async function verifyFirebaseUser(authorization, projectId) {
  if (!authorization?.startsWith('Bearer ') || !projectId) return null;

  const token = authorization.slice(7);
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 8192) return null;

  try {
    const [headerPart, claimsPart, signature] = parts;
    const header = readJwtPart(headerPart);
    const claims = readJwtPart(claimsPart);
    const now = Math.floor(Date.now() / 1000);

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' ||
        claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}` ||
        typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128 ||
        !Number.isInteger(claims.exp) || claims.exp <= now ||
        !Number.isInteger(claims.iat) || claims.iat > now ||
        !Number.isInteger(claims.auth_time) || claims.auth_time > now) {
      return null;
    }

    const publicKey = await getPublicKey(header.kid, now);
    if (!publicKey) return null;

    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', publicKey, algorithm, false, ['verify']);
    const valid = await crypto.subtle.verify(
      algorithm,
      key,
      decodeBase64Url(signature),
      encoder.encode(`${headerPart}.${claimsPart}`)
    );

    return valid ? claims.sub : null;
  } catch {
    return null;
  }
}
