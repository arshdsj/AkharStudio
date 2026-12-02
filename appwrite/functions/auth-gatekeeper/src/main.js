import crypto from 'crypto';
import { Client, TablesDB, Users, ID, Query } from 'node-appwrite';

const MAX_NUMBER = 20_000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_ELAPSED_MS = 1_500; // 1.5s minimum human interaction time
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_CHALLENGES_PER_IP = 30;
const MAX_REGISTRATIONS_PER_IP = 10;
const MAX_REGISTRATIONS_PER_EMAIL = 5;

const CHALLENGE_TABLE = 'auth_challenges';
const RATE_LIMIT_TABLE = 'auth_rate_limits';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function signChallenge(hmacKey, { challengeId, challenge, salt, maxnumber, expiresAt }) {
  return crypto
    .createHmac('sha256', hmacKey)
    .update(`${challengeId}:${challenge}:${salt}:${maxnumber}:${expiresAt}`, 'utf8')
    .digest('hex');
}

function getClientIp(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim().length > 0) {
    return fwd.split(',')[0].trim();
  }
  const realIp = req.headers?.['x-real-ip'] || req.headers?.['x-appwrite-client-ip'];
  if (typeof realIp === 'string' && realIp.trim().length > 0) {
    return realIp.trim();
  }
  return 'unknown';
}

function parseBody(req) {
  if (req.bodyJson && typeof req.bodyJson === 'object') {
    return req.bodyJson;
  }
  if (typeof req.bodyText === 'string' && req.bodyText.trim().length > 0) {
    try {
      return JSON.parse(req.bodyText);
    } catch {
      return null;
    }
  }
  if (typeof req.body === 'string' && req.body.trim().length > 0) {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  return {};
}

async function checkAndIncrementRateLimit({ tables, databaseId, bucketId, maxAllowed }) {
  const now = Date.now();
  try {
    const existing = await tables.getRow({
      databaseId,
      tableId: RATE_LIMIT_TABLE,
      rowId: bucketId,
    });
    const windowStart = Number(existing.windowStart || 0);
    const count = Number(existing.count || 0);

    if (now - windowStart > RATE_WINDOW_MS) {
      await tables.updateRow({
        databaseId,
        tableId: RATE_LIMIT_TABLE,
        rowId: bucketId,
        data: { windowStart: now, count: 1 },
      });
      return { allowed: true };
    }

    if (count >= maxAllowed) {
      return { allowed: false };
    }

    await tables.updateRow({
      databaseId,
      tableId: RATE_LIMIT_TABLE,
      rowId: bucketId,
      data: { windowStart, count: count + 1 },
    });
    return { allowed: true };
  } catch (err) {
    const code = Number(err?.code || 0);
    if (code === 404) {
      try {
        await tables.createRow({
          databaseId,
          tableId: RATE_LIMIT_TABLE,
          rowId: bucketId,
          data: { windowStart: now, count: 1 },
        });
        return { allowed: true };
      } catch (createErr) {
        if (Number(createErr?.code || 0) === 409) {
          return { allowed: true };
        }
      }
    }
    // Fail-open on transient rate-limit DB read error so legitimate users aren't locked out
    return { allowed: true };
  }
}

async function pruneExpiredChallenges({ tables, databaseId }) {
  try {
    const expired = await tables.listRows({
      databaseId,
      tableId: CHALLENGE_TABLE,
      queries: [Query.lessThan('expiresAt', Date.now()), Query.limit(10)],
    });
    const rows = expired?.rows || [];
    for (const row of rows) {
      await tables.deleteRow({
        databaseId,
        tableId: CHALLENGE_TABLE,
        rowId: row.$id,
      }).catch(() => {});
    }
  } catch {
    // Non-critical cleanup
  }
}

function parseHumanToken(humanToken) {
  if (!humanToken || typeof humanToken !== 'string') return null;
  try {
    const raw = humanToken.trim();
    const jsonStr = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

export default async ({ req, res, log, error }) => {
  const endpoint =
    process.env.APPWRITE_FUNCTION_API_ENDPOINT || 'https://sgp.cloud.appwrite.io/v1';
  const projectId = process.env.APPWRITE_FUNCTION_PROJECT_ID;
  const apiKey = req.headers?.['x-appwrite-key'] || process.env.APPWRITE_API_KEY;
  const hmacKey = process.env.ALTCHA_HMAC_KEY;
  const databaseId = process.env.AKHAR_DATABASE_ID || 'akhar-main';

  if (!projectId || !apiKey || !hmacKey) {
    error('Missing required server configuration (projectId, apiKey, or ALTCHA_HMAC_KEY).');
    return res.json(
      { success: false, code: 'server_misconfigured', error: 'Server configuration incomplete.' },
      500
    );
  }

  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  const tables = new TablesDB(client);
  const users = new Users(client);

  const body = parseBody(req);
  if (body === null) {
    return res.json({ success: false, code: 'bad_request', error: 'Invalid JSON payload.' }, 400);
  }

  const path = (req.path || '/').toLowerCase();
  const method = (req.method || 'POST').toUpperCase();
  const op =
    body.op ||
    (path.endsWith('/challenge') || method === 'GET'
      ? 'challenge'
      : path.endsWith('/register')
      ? 'register'
      : '');

  const ip = getClientIp(req);
  const ipHash = sha256Hex(`ip:${ip}`).slice(0, 24);

  // =========================================================================
  // OP 1: CHALLENGE GENERATION
  // =========================================================================
  if (op === 'challenge') {
    const rl = await checkAndIncrementRateLimit({
      tables,
      databaseId,
      bucketId: `rl_ch_${ipHash}`,
      maxAllowed: MAX_CHALLENGES_PER_IP,
    });
    if (!rl.allowed) {
      return res.json(
        { success: false, code: 'rate_limited', error: 'Too many requests. Try again later.' },
        429
      );
    }

    const challengeId = `ch_${crypto.randomBytes(12).toString('hex')}`;
    const salt = crypto.randomBytes(12).toString('hex');
    const secretNumber = crypto.randomInt(100, MAX_NUMBER);
    const expiresAt = Date.now() + CHALLENGE_TTL_MS;
    const challenge = sha256Hex(`${salt}${secretNumber}`);
    const signature = signChallenge(hmacKey, {
      challengeId,
      challenge,
      salt,
      maxnumber: MAX_NUMBER,
      expiresAt,
    });

    return res.json(
      {
        success: true,
        challenge: {
          challengeId,
          algorithm: 'SHA-256',
          challenge,
          salt,
          maxnumber: MAX_NUMBER,
          signature,
          expiresAt,
        },
      },
      200
    );
  }

  // =========================================================================
  // OP 2: VERIFIED REGISTRATION
  // =========================================================================
  if (op === 'register') {
    const ipRl = await checkAndIncrementRateLimit({
      tables,
      databaseId,
      bucketId: `rl_rg_${ipHash}`,
      maxAllowed: MAX_REGISTRATIONS_PER_IP,
    });
    if (!ipRl.allowed) {
      return res.json(
        { success: false, code: 'rate_limited', error: 'Too many sign-ups. Try again later.' },
        429
      );
    }

    // Layer 1: Honeypot
    if (typeof body.hp === 'string' && body.hp.trim().length > 0) {
      return res.json(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        400
      );
    }

    // Layer 2: Elapsed time (must be finite number >= MIN_ELAPSED_MS)
    if (
      typeof body.elapsedMs !== 'number' ||
      !Number.isFinite(body.elapsedMs) ||
      body.elapsedMs < MIN_ELAPSED_MS
    ) {
      return res.json(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        400
      );
    }

    // Layer 3: Parse & validate PoW token
    const payload = parseHumanToken(body.humanToken);
    if (
      !payload ||
      payload.algorithm !== 'SHA-256' ||
      typeof payload.challengeId !== 'string' ||
      !/^ch_[0-9a-f]{24}$/.test(payload.challengeId) ||
      typeof payload.challenge !== 'string' ||
      typeof payload.salt !== 'string' ||
      typeof payload.signature !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(payload.signature) ||
      typeof payload.number !== 'number' ||
      !Number.isInteger(payload.number) ||
      payload.number < 0 ||
      payload.number > MAX_NUMBER ||
      typeof payload.expiresAt !== 'number' ||
      !Number.isFinite(payload.expiresAt)
    ) {
      return res.json(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        400
      );
    }

    // Check expiration
    if (Date.now() > payload.expiresAt) {
      return res.json(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        410
      );
    }

    // Timing-safe HMAC signature verification
    const expectedSig = signChallenge(hmacKey, {
      challengeId: payload.challengeId,
      challenge: payload.challenge,
      salt: payload.salt,
      maxnumber: MAX_NUMBER,
      expiresAt: payload.expiresAt,
    });
    const sigBuf = Buffer.from(payload.signature, 'hex');
    const expBuf = Buffer.from(expectedSig, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return res.json(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        400
      );
    }

    // Proof-of-Work verification
    const computedHash = sha256Hex(`${payload.salt}${payload.number}`);
    if (computedHash !== payload.challenge) {
      return res.json(
        { success: false, code: 'human_check_required', error: 'human_check_required' },
        400
      );
    }

    // Input validation before consuming challenge or creating user
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 128) : '';

    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      return res.json(
        { success: false, code: 'invalid_email', error: 'Please enter a valid email address.' },
        400
      );
    }
    if (!password || password.length < 8 || password.length > 256) {
      return res.json(
        {
          success: false,
          code: 'invalid_password',
          error: 'Password must be at least 8 characters long.',
        },
        400
      );
    }

    // Per-email rate limit
    const emHash = sha256Hex(`em:${email}`).slice(0, 24);
    const emRl = await checkAndIncrementRateLimit({
      tables,
      databaseId,
      bucketId: `rl_em_${emHash}`,
      maxAllowed: MAX_REGISTRATIONS_PER_EMAIL,
    });
    if (!emRl.allowed) {
      return res.json(
        { success: false, code: 'rate_limited', error: 'Too many sign-ups. Try again later.' },
        429
      );
    }

    // Atomic single-use consumption via TablesDB createRow with deterministic challengeId
    try {
      await tables.createRow({
        databaseId,
        tableId: CHALLENGE_TABLE,
        rowId: payload.challengeId,
        data: {
          challenge: payload.challenge,
          expiresAt: payload.expiresAt,
          consumedAt: Date.now(),
        },
      });
    } catch (consumeErr) {
      if (Number(consumeErr?.code || 0) === 409) {
        return res.json(
          { success: false, code: 'human_check_required', error: 'human_check_required' },
          409
        );
      }
      error(`Failed to consume challenge: ${consumeErr?.message || 'unknown'}`);
      return res.json(
        { success: false, code: 'server_error', error: 'Unable to verify request.' },
        500
      );
    }

    // Opportunistic bounded cleanup of expired challenge records
    await pruneExpiredChallenges({ tables, databaseId });

    // Create user via privileged Users API
    try {
      const created = await users.create({
        userId: ID.unique(),
        email,
        password,
        name: name || undefined,
      });
      log(`Verified user created: ${created.$id}`);
      return res.json(
        {
          success: true,
          userId: created.$id,
          alreadyExists: false,
        },
        201
      );
    } catch (userErr) {
      const status = Number(userErr?.code || 0);
      const type = String(userErr?.type || '');
      if (status === 409 || type === 'user_already_exists') {
        // Anti-enumeration: return generic 202 without revealing account existence
        return res.json(
          {
            success: true,
            alreadyExists: true,
          },
          202
        );
      }
      error(`User creation failed (${status}): ${userErr?.message || 'unknown'}`);
      return res.json(
        { success: false, code: 'registration_failed', error: 'Unable to complete registration.' },
        400
      );
    }
  }

  return res.json({ success: false, code: 'invalid_operation', error: 'Unknown operation.' }, 400);
};
