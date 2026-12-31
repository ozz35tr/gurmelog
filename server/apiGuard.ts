import { getBearerToken, type UnifiedRequest } from './httpUtils.js';

export const TEMPORARY_ACCESS_ISSUE_MESSAGE =
  'Şu an erişim sorunu var, lütfen biraz sonra tekrar deneyin.';

export function isZeroGoogleMode(): boolean {
  const raw = (process.env.ZERO_GOOGLE_MODE || '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

export type BurstScope = 'paid_api' | 'paid_api_admin' | 'public_resolve';

interface SlidingBucket {
  timestamps: number[];
  cooldownUntil: number;
}

interface BurstConfig {
  shortWindowMs: number;
  shortMax: number;
  longWindowMs: number;
  longMax: number;
  cooldownMs: number;
}

const BURST_CONFIGS: Record<BurstScope, BurstConfig> = {
  // Flexible limits: normal browsing/searching never triggers this; only rapid bursts do.
  paid_api: {
    shortWindowMs: 15_000,
    shortMax: 10,
    longWindowMs: 60_000,
    longMax: 30,
    cooldownMs: 45_000,
  },
  // Generous limits for verified admin operations (e.g. Missing Phones batch scan of 3).
  paid_api_admin: {
    shortWindowMs: 15_000,
    shortMax: 25,
    longWindowMs: 60_000,
    longMax: 90,
    cooldownMs: 30_000,
  },
  // Gentle guard on /api/resolve so free sources (OSM Nominatim/Overpass) aren't flooded.
  public_resolve: {
    shortWindowMs: 15_000,
    shortMax: 25,
    longWindowMs: 60_000,
    longMax: 80,
    cooldownMs: 30_000,
  },
};

// Global per-instance spike fuse for paid Google/Gemini calls (catches distributed loops).
const GLOBAL_PAID_WINDOW_MS = 60_000;
const GLOBAL_PAID_MAX = 60;
const GLOBAL_PAID_COOLDOWN_MS = 60_000;

const MAX_TRACKED_KEYS = 2000;
const buckets = new Map<string, SlidingBucket>();
const globalPaidBucket: SlidingBucket = { timestamps: [], cooldownUntil: 0 };

function pruneBuckets(nowMs: number): void {
  if (buckets.size <= MAX_TRACKED_KEYS) return;
  for (const [key, bucket] of buckets) {
    const latest = bucket.timestamps[bucket.timestamps.length - 1] ?? 0;
    if (bucket.cooldownUntil <= nowMs && nowMs - latest > 120_000) {
      buckets.delete(key);
    }
    if (buckets.size <= Math.floor(MAX_TRACKED_KEYS * 0.75)) {
      break;
    }
  }
}

export function extractCallerKey(req?: UnifiedRequest | null, actorUid?: string | null): string {
  if (actorUid && actorUid.trim().length > 0) {
    return `uid:${actorUid.trim()}`;
  }
  if (!req) return 'anon:internal';

  // Prefer platform-set edge IP headers that clients cannot spoof directly.
  const vercelFwd = req.headers?.['x-vercel-forwarded-for'];
  const vercelFwdStr = Array.isArray(vercelFwd) ? vercelFwd[0] : vercelFwd;
  if (typeof vercelFwdStr === 'string' && vercelFwdStr.trim().length > 0) {
    const firstIp = vercelFwdStr.split(',')[0].trim();
    if (firstIp) return `ip:${firstIp.slice(0, 64)}`;
  }

  const cfIp = req.headers?.['cf-connecting-ip'];
  const cfIpStr = Array.isArray(cfIp) ? cfIp[0] : cfIp;
  if (typeof cfIpStr === 'string' && cfIpStr.trim().length > 0) {
    return `ip:${cfIpStr.trim().slice(0, 64)}`;
  }

  const realIp = req.headers?.['x-real-ip'];
  const realIpStr = Array.isArray(realIp) ? realIp[0] : realIp;
  if (typeof realIpStr === 'string' && realIpStr.trim().length > 0) {
    return `ip:${realIpStr.trim().slice(0, 64)}`;
  }

  const remoteAddr = req.socket?.remoteAddress;
  if (typeof remoteAddr === 'string' && remoteAddr.trim().length > 0) {
    return `ip:${remoteAddr.trim().slice(0, 64)}`;
  }

  const fwd = req.headers?.['x-forwarded-for'];
  const fwdStr = Array.isArray(fwd) ? fwd[0] : fwd;
  if (typeof fwdStr === 'string' && fwdStr.trim().length > 0) {
    const parts = fwdStr
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const edgeIp = parts[parts.length - 1];
    if (edgeIp) return `ip:${edgeIp.slice(0, 64)}`;
  }

  const bearer = getBearerToken(req);
  if (bearer) {
    return `tok:${bearer.slice(-16)}`;
  }

  return 'ip:unknown';
}

export interface BurstCheckResult {
  allowed: boolean;
  reason?: 'burst_caller' | 'burst_global';
  retryAfterSeconds?: number;
  message?: string;
}

function evaluateBucket(
  bucket: SlidingBucket,
  nowMs: number,
  config: {
    shortWindowMs: number;
    shortMax: number;
    longWindowMs: number;
    longMax: number;
    cooldownMs: number;
  }
): { allowed: boolean; retryAfterSeconds?: number } {
  if (bucket.cooldownUntil > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.cooldownUntil - nowMs) / 1000)),
    };
  }

  const longCutoff = nowMs - config.longWindowMs;
  const shortCutoff = nowMs - config.shortWindowMs;
  bucket.timestamps = bucket.timestamps.filter((ts) => ts > longCutoff);

  const shortCount = bucket.timestamps.filter((ts) => ts > shortCutoff).length;
  const longCount = bucket.timestamps.length;

  if (shortCount >= config.shortMax || longCount >= config.longMax) {
    bucket.cooldownUntil = nowMs + config.cooldownMs;
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(config.cooldownMs / 1000),
    };
  }

  bucket.timestamps.push(nowMs);
  return { allowed: true };
}

export function checkBurstGuard(
  scope: BurstScope,
  callerKey: string,
  nowMs = Date.now()
): BurstCheckResult {
  const isPaid = scope === 'paid_api' || scope === 'paid_api_admin';

  // Global fuse protects against distributed loops without restricting normal users.
  if (isPaid && scope !== 'paid_api_admin') {
    const globalCheck = evaluateBucket(globalPaidBucket, nowMs, {
      shortWindowMs: GLOBAL_PAID_WINDOW_MS,
      shortMax: GLOBAL_PAID_MAX,
      longWindowMs: GLOBAL_PAID_WINDOW_MS,
      longMax: GLOBAL_PAID_MAX,
      cooldownMs: GLOBAL_PAID_COOLDOWN_MS,
    });
    if (!globalCheck.allowed) {
      return {
        allowed: false,
        reason: 'burst_global',
        retryAfterSeconds: globalCheck.retryAfterSeconds,
        message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
      };
    }
  }

  pruneBuckets(nowMs);
  const fullKey = `${scope}:${callerKey}`;
  let bucket = buckets.get(fullKey);
  if (!bucket) {
    bucket = { timestamps: [], cooldownUntil: 0 };
    buckets.set(fullKey, bucket);
  }

  const callerCheck = evaluateBucket(bucket, nowMs, BURST_CONFIGS[scope]);
  if (!callerCheck.allowed) {
    return {
      allowed: false,
      reason: 'burst_caller',
      retryAfterSeconds: callerCheck.retryAfterSeconds,
      message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    };
  }

  return { allowed: true };
}

export function isSoftRateLimitCooldownActive(scope: 'paid_api' | 'paid_api_admin', callerKey: string, nowMs = Date.now()): boolean {
  if (scope !== 'paid_api_admin' && globalPaidBucket.cooldownUntil > nowMs) {
    return true;
  }
  const bucket = buckets.get(`${scope}:${callerKey}`);
  return Boolean(bucket && bucket.cooldownUntil > nowMs);
}
