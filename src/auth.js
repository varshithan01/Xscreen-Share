const crypto = require('node:crypto');

const TOKEN_VERSION = 'v1';
const DEFAULT_TTL_SECONDS = 60 * 60 * 24; // 24 hours

function sign(input, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(input)
    .digest('base64url');
}

function createSessionToken({ sid, code }, secret, ttlSeconds = DEFAULT_TTL_SECONDS) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('SESSION_SECRET is required to sign session tokens');
  }
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sid,
    code,
    iat: now,
    exp: now + ttlSeconds,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const body = `${TOKEN_VERSION}.${encodedPayload}`;
  const signature = sign(body, secret);
  return `${body}.${signature}`;
}

function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string' || !secret || typeof secret !== 'string') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) {
    return null;
  }
  const [, encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return null;
  }

  const body = `${TOKEN_VERSION}.${encodedPayload}`;
  const expectedSig = sign(body, secret);

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return null;
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (
    !payload ||
    typeof payload.sid !== 'string' ||
    !payload.sid ||
    typeof payload.code !== 'string' ||
    !payload.code ||
    typeof payload.exp !== 'number'
  ) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  if (now >= payload.exp) {
    return null;
  }

  return payload;
}

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') {
    return null;
  }
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token || null;
}

module.exports = {
  createSessionToken,
  verifySessionToken,
  extractBearerToken,
};
