import fs from 'node:fs';
import path from 'node:path';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getBearerToken, HttpError, type UnifiedRequest } from './httpUtils.js';

const FIREBASE_JWKS_URL = new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
);
const FIREBASE_JWKS = createRemoteJWKSet(FIREBASE_JWKS_URL);

const VALID_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const DEFAULT_FIREBASE_PROJECT_ID = 'my-project-1520322965491';

let cachedProjectId: string | null = null;

function resolveFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;

  const envProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    '';
  if (envProjectId) {
    cachedProjectId = envProjectId;
    return cachedProjectId;
  }

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    if (parsed.projectId && typeof parsed.projectId === 'string') {
      cachedProjectId = parsed.projectId.trim();
      return cachedProjectId;
    }
  } catch {
    // Fall through to public projectId fallback
  }

  cachedProjectId = DEFAULT_FIREBASE_PROJECT_ID;
  return cachedProjectId;
}

const DEFAULT_INITIAL_ADMIN_EMAILS = ['ozantaysi@gmail.com'];

function parseCsvEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function resolveIsAdminActor(uid: string, email: string, emailVerified: boolean): boolean {
  const configuredUids = parseCsvEnv(process.env.ADMIN_UIDS);
  const configuredEmails = parseCsvEnv(process.env.ADMIN_EMAILS).map((e) => e.toLowerCase());

  if (configuredUids.includes(uid)) {
    return true;
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!emailVerified || !normalizedEmail) {
    return false;
  }

  if (configuredEmails.length > 0) {
    return configuredEmails.includes(normalizedEmail);
  }

  if (configuredUids.length === 0) {
    return DEFAULT_INITIAL_ADMIN_EMAILS.includes(normalizedEmail);
  }

  return false;
}

export interface VerifiedActor {
  uid: string;
  authorName: string;
  email: string;
  isAdmin: boolean;
}

export function resolveSafeAuthorName(displayName?: string | null, email?: string | null): string {
  const candidate =
    displayName?.trim() ||
    (email ? email.split('@')[0]?.trim() : '') ||
    'Kullanıcı';
  const clean = candidate.slice(0, 60).trim();
  return clean.length >= 1 ? clean : 'Kullanıcı';
}

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedActor> {
  const projectId = resolveFirebaseProjectId();
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ['RS256'],
      clockTolerance: 30,
    });

    const uid = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!uid || !VALID_UID_REGEX.test(uid)) {
      throw new HttpError(401, 'Geçersiz kullanıcı kimliği.');
    }

    const emailVerified = payload.email_verified === true;
    if (!emailVerified) {
      throw new HttpError(
        403,
        'Hesabınızın e-posta doğrulaması tamamlanmamış. Lütfen e-postanızı doğrulayın.'
      );
    }

    const email = typeof payload.email === 'string' ? payload.email.trim() : '';
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const isAdmin = resolveIsAdminActor(uid, email, emailVerified);

    return {
      uid,
      authorName: resolveSafeAuthorName(name, email),
      email,
      isAdmin,
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(401, 'Oturum doğrulanamadı. Lütfen çıkış yapıp tekrar giriş yapın.');
  }
}

export async function requireVerifiedActor(req: UnifiedRequest): Promise<VerifiedActor> {
  const token = getBearerToken(req);
  if (!token) {
    throw new HttpError(401, 'Bu işlem için giriş yapmanız gerekiyor.');
  }
  return verifyFirebaseIdToken(token);
}

export async function optionalVerifiedActor(req: UnifiedRequest): Promise<VerifiedActor | null> {
  const token = getBearerToken(req);
  if (!token) return null;
  try {
    return await verifyFirebaseIdToken(token);
  } catch {
    return null;
  }
}
