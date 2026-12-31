import { createClient, type Client } from '@libsql/client/http';
import { isZeroGoogleMode, TEMPORARY_ACCESS_ISSUE_MESSAGE } from './apiGuard.js';
import { HttpError } from './httpUtils.js';
import {
  computeStoredImageMeta,
  computeStoredPhotoListMeta,
  normalizePhotoList,
} from './validators.js';

const CURRENT_SCHEMA_VERSION = '2026-12-29-v8';
export const LEGACY_OZAN_UIDS_META_KEY = 'legacy_ozan_uids_consolidated_v1';

const MAX_READ_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 160;
const READ_SQL_PATTERN = /^\s*(?:SELECT|PRAGMA|WITH|EXPLAIN)\b/i;

const globalForTurso = globalThis as unknown as {
  _tursoClient?: Client;
  _tursoRawClient?: Client;
  _tursoClientUrl?: string;
  _tursoSchemaPromise?: Promise<void>;
  _monthlyUsageTablePromise?: Promise<void>;
  _dailyUsageTablePromise?: Promise<void>;
  _legacyOzanUidsMarkedDone?: boolean;
};

export function isTransientTursoError(err: unknown): boolean {
  if (!err) return false;
  const record = err as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
  const msg =
    err instanceof Error
      ? err.message
      : typeof record.message === 'string'
        ? record.message
        : String(err);
  const causeMsg =
    record.cause instanceof Error
      ? record.cause.message
      : typeof record.cause === 'string'
        ? record.cause
        : '';
  const combined = `${code} ${msg} ${causeMsg}`.toLowerCase();

  return (
    code === 'SERVER_ERROR' ||
    code === 'HRANA_PROTO_ERROR' ||
    combined.includes('status 502') ||
    combined.includes('status 503') ||
    combined.includes('status 504') ||
    combined.includes('status 429') ||
    combined.includes('bad gateway') ||
    combined.includes('service unavailable') ||
    combined.includes('gateway timeout') ||
    combined.includes('econnreset') ||
    combined.includes('etimedout') ||
    combined.includes('econnrefused') ||
    combined.includes('enotfound') ||
    combined.includes('und_err_socket') ||
    combined.includes('fetch failed') ||
    combined.includes('socket hang up') ||
    combined.includes('network error') ||
    combined.includes('aborted')
  );
}

function isMissingSchemaMetaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const lower = msg.toLowerCase();
  return lower.includes('no such table') && lower.includes('schema_meta');
}

function sleepWithJitter(attempt: number): Promise<void> {
  const exp = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 90);
  return new Promise((resolve) => setTimeout(resolve, exp + jitter));
}

function isReadOnlyStatement(stmt: unknown): boolean {
  const sql =
    typeof stmt === 'string'
      ? stmt
      : stmt && typeof stmt === 'object' && 'sql' in stmt && typeof (stmt as { sql: unknown }).sql === 'string'
        ? (stmt as { sql: string }).sql
        : '';
  return READ_SQL_PATTERN.test(sql);
}

async function runWithTursoRetry<T>(
  operation: () => Promise<T>,
  allowRetry: boolean,
  maxAttempts = MAX_READ_RETRIES
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastErr = err;
      const canRetry = allowRetry && attempt < maxAttempts - 1 && isTransientTursoError(err);
      if (!canRetry) {
        throw err;
      }
      await sleepWithJitter(attempt);
    }
  }
  throw lastErr;
}

function wrapTursoClientWithRetry(rawClient: Client): Client {
  return new Proxy(rawClient, {
    get(target, prop, receiver) {
      if (prop === 'execute') {
        return (...args: Parameters<Client['execute']>) =>
          runWithTursoRetry(() => target.execute(...args), isReadOnlyStatement(args[0]));
      }
      if (prop === 'batch') {
        return (...args: Parameters<Client['batch']>) => {
          const mode = args[1];
          const isReadBatch =
            mode === 'read' ||
            (Array.isArray(args[0]) && args[0].every((s) => isReadOnlyStatement(s)));
          return runWithTursoRetry(() => target.batch(...args), isReadBatch);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function isLegacyOzanUidsMarkedDone(): boolean {
  return Boolean(globalForTurso._legacyOzanUidsMarkedDone);
}

export async function markLegacyOzanUidsDone(client: Client): Promise<void> {
  globalForTurso._legacyOzanUidsMarkedDone = true;
  await client.execute({
    sql: `INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, '1')`,
    args: [LEGACY_OZAN_UIDS_META_KEY],
  });
}

export function normalizeTursoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('libsql://')) {
    return `https://${trimmed.slice('libsql://'.length)}`;
  }
  return trimmed;
}

export function isTursoConfigured(): boolean {
  const rawUrl = process.env.TURSO_DATABASE_URL?.trim() || '';
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || '';
  if (!rawUrl) return false;
  const normalized = normalizeTursoUrl(rawUrl);
  if (normalized.startsWith('https://') || normalized.startsWith('http://')) {
    return Boolean(authToken);
  }
  return false;
}

export function getTursoClient(): Client {
  const rawUrl = process.env.TURSO_DATABASE_URL?.trim() || '';
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || '';

  if (!rawUrl) {
    throw new HttpError(
      503,
      'Turso veritabanı henüz yapılandırılmamış. Sunucu ayarlarına TURSO_DATABASE_URL ve TURSO_AUTH_TOKEN ekleyin.'
    );
  }

  const normalizedUrl = normalizeTursoUrl(rawUrl);
  if ((normalizedUrl.startsWith('https://') || normalizedUrl.startsWith('http://')) && !authToken) {
    throw new HttpError(
      503,
      'Turso kimlik doğrulama anahtarı (TURSO_AUTH_TOKEN) sunucu ortam değişkenlerinde eksik.'
    );
  }

  if (globalForTurso._tursoClient && globalForTurso._tursoClientUrl === normalizedUrl) {
    return globalForTurso._tursoClient;
  }

  const rawClient = createClient({
    url: normalizedUrl,
    authToken: authToken || undefined,
  });
  const client = wrapTursoClientWithRetry(rawClient);

  globalForTurso._tursoRawClient = rawClient;
  globalForTurso._tursoClient = client;
  globalForTurso._tursoClientUrl = normalizedUrl;
  return client;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS places (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    category_owner_id TEXT NOT NULL DEFAULT '',
    visit_status TEXT NOT NULL DEFAULT 'visited',
    cuisine_type TEXT NOT NULL DEFAULT '',
    cuisine_types_json TEXT NOT NULL DEFAULT '[]',
    cuisine_owner_id TEXT NOT NULL DEFAULT '',
    location_area TEXT NOT NULL DEFAULT '',
    location_area_owner_id TEXT NOT NULL DEFAULT '',
    lat REAL,
    lng REAL,
    maps_url TEXT NOT NULL DEFAULT '',
    maps_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_url TEXT NOT NULL DEFAULT '',
    promo_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_links_json TEXT NOT NULL DEFAULT '[]',
    phone TEXT NOT NULL DEFAULT '',
    phone_owner_id TEXT NOT NULL DEFAULT '',
    extra_info TEXT NOT NULL DEFAULT '',
    cover_image TEXT NOT NULL DEFAULT '',
    cover_image_hash TEXT NOT NULL DEFAULT '',
    cover_image_owner_id TEXT NOT NULL DEFAULT '',
    latest_comment TEXT NOT NULL DEFAULT '',
    avg_rating REAL NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    rating_sum REAL NOT NULL DEFAULT 0,
    avg_price_rating REAL NOT NULL DEFAULT 0,
    price_rating_count INTEGER NOT NULL DEFAULT 0,
    price_rating_sum REAL NOT NULL DEFAULT 0,
    visitor_count INTEGER NOT NULL DEFAULT 0,
    has_receipt INTEGER NOT NULL DEFAULT 0,
    has_instagram INTEGER NOT NULL DEFAULT 0,
    like_count INTEGER NOT NULL DEFAULT 0,
    favorite_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_places_updated_at ON places(updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_places_created_updated ON places(created_at DESC, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_places_owner_id ON places(owner_id)`,
  `CREATE INDEX IF NOT EXISTS idx_places_status_review ON places(visit_status, review_count)`,
  `CREATE INDEX IF NOT EXISTS idx_places_category ON places(category)`,
  `CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    rating INTEGER NOT NULL,
    price_rating INTEGER,
    comment TEXT NOT NULL,
    photos_json TEXT NOT NULL DEFAULT '[]',
    photos_hashes_json TEXT NOT NULL DEFAULT '[]',
    receipt_image TEXT NOT NULL DEFAULT '',
    receipt_image_hash TEXT NOT NULL DEFAULT '',
    receipt_note TEXT NOT NULL DEFAULT '',
    social_url TEXT NOT NULL DEFAULT '',
    social_urls_json TEXT NOT NULL DEFAULT '[]',
    like_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_place_created ON reviews(place_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_owner_place ON reviews(owner_id, place_id)`,
  `DROP INDEX IF EXISTS idx_reviews_owner`,
  `CREATE TABLE IF NOT EXISTS place_favorites (
    place_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (place_id, user_id),
    FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_place_favorites_user_place ON place_favorites(user_id, place_id)`,
  `DROP INDEX IF EXISTS idx_place_favorites_user`,
  `CREATE TABLE IF NOT EXISTS place_visits (
    place_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    visit_count INTEGER NOT NULL DEFAULT 1,
    last_visited_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (place_id, user_id),
    FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_place_visits_user_place ON place_visits(user_id, place_id)`,
  `CREATE TABLE IF NOT EXISTS review_likes (
    review_id TEXT NOT NULL,
    place_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (review_id, user_id),
    FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_review_likes_user_place_review ON review_likes(user_id, place_id, review_id)`,
  `CREATE INDEX IF NOT EXISTS idx_review_likes_place ON review_likes(place_id)`,
  `DROP INDEX IF EXISTS idx_review_likes_user`,
  `CREATE TABLE IF NOT EXISTS user_wishlist (
    user_id TEXT NOT NULL,
    place_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    category_owner_id TEXT NOT NULL DEFAULT '',
    cuisine_type TEXT NOT NULL DEFAULT '',
    cuisine_types_json TEXT NOT NULL DEFAULT '[]',
    cuisine_owner_id TEXT NOT NULL DEFAULT '',
    location_area TEXT NOT NULL DEFAULT '',
    location_area_owner_id TEXT NOT NULL DEFAULT '',
    lat REAL,
    lng REAL,
    maps_url TEXT NOT NULL DEFAULT '',
    maps_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_url TEXT NOT NULL DEFAULT '',
    promo_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_links_json TEXT NOT NULL DEFAULT '[]',
    phone TEXT NOT NULL DEFAULT '',
    phone_owner_id TEXT NOT NULL DEFAULT '',
    extra_info TEXT NOT NULL DEFAULT '',
    cover_image TEXT NOT NULL DEFAULT '',
    cover_image_hash TEXT NOT NULL DEFAULT '',
    cover_image_owner_id TEXT NOT NULL DEFAULT '',
    latest_comment TEXT NOT NULL DEFAULT '',
    has_instagram INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, place_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_wishlist_user_updated ON user_wishlist(user_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_user_wishlist_user_created_updated ON user_wishlist(user_id, created_at DESC, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_user_wishlist_place ON user_wishlist(place_id)`,
  `CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id TEXT PRIMARY KEY,
    admin_uid TEXT NOT NULL,
    admin_name TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_audit_created_at ON admin_audit_logs(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_admin_audit_action ON admin_audit_logs(action)`,
  `CREATE TABLE IF NOT EXISTS place_edit_suggestions (
    id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    requester_uid TEXT NOT NULL,
    requester_name TEXT NOT NULL,
    suggested_category TEXT NOT NULL DEFAULT '',
    suggested_cuisine_types_json TEXT,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by_uid TEXT NOT NULL DEFAULT '',
    reviewed_by_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    reviewed_at INTEGER,
    FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_edit_suggestions_status_created ON place_edit_suggestions(status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_edit_suggestions_place_status ON place_edit_suggestions(place_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_edit_suggestions_requester_place ON place_edit_suggestions(requester_uid, place_id, status)`,
  `CREATE TABLE IF NOT EXISTS user_daily_uploads (
    user_id TEXT NOT NULL,
    day_key TEXT NOT NULL,
    upload_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, day_key)
  )`,
  `CREATE TABLE IF NOT EXISTS api_monthly_usage (
    service_key TEXT NOT NULL,
    month_key TEXT NOT NULL,
    request_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (service_key, month_key)
  )`,
];

export async function ensureTursoSchema(): Promise<Client> {
  const client = getTursoClient();
  if (!globalForTurso._tursoSchemaPromise) {
    globalForTurso._tursoSchemaPromise = (async () => {
      try {
        // Fast path for serverless cold starts: 1 PK lookup instead of running 25+ DDL/PRAGMA/scan statements
        try {
          const metaRes = await client.execute({
            sql: `SELECT key, value FROM schema_meta WHERE key IN ('schema_version', ?)`,
            args: [LEGACY_OZAN_UIDS_META_KEY],
          });
          let schemaVersion = '';
          for (const row of metaRes.rows) {
            const k = String(row.key || '');
            const v = String(row.value || '');
            if (k === 'schema_version') schemaVersion = v;
            if (k === LEGACY_OZAN_UIDS_META_KEY && v === '1') {
              globalForTurso._legacyOzanUidsMarkedDone = true;
            }
          }
          if (schemaVersion === CURRENT_SCHEMA_VERSION) {
            return;
          }
        } catch (metaErr) {
          // Only proceed with full DDL setup when schema_meta table itself does not exist yet;
          // rethrow transient 502/network/auth errors so we never hammer a failing DB with DDL writes.
          if (!isMissingSchemaMetaError(metaErr)) {
            throw metaErr;
          }
        }

        await client.batch(
          SCHEMA_STATEMENTS.map((sql) => ({ sql, args: [] })),
          'write'
        );

        const [placesColsRes, wishlistColsRes, reviewsColsRes] = await client.batch(
          [
            { sql: `PRAGMA table_info(places)`, args: [] },
            { sql: `PRAGMA table_info(user_wishlist)`, args: [] },
            { sql: `PRAGMA table_info(reviews)`, args: [] },
          ],
          'read'
        );

        const placesColNames = new Set(placesColsRes.rows.map((r) => String(r.name || '')));
        const wishlistColNames = new Set(wishlistColsRes.rows.map((r) => String(r.name || '')));
        const reviewsColNames = new Set(reviewsColsRes.rows.map((r) => String(r.name || '')));

        const alterStmts = [];
        for (const col of [
          'cover_image_owner_id',
          'cover_image_hash',
          'maps_url_owner_id',
          'promo_url_owner_id',
          'promo_links_json',
          'category_owner_id',
          'cuisine_owner_id',
          'location_area_owner_id',
          'phone',
          'phone_owner_id',
        ]) {
          if (!placesColNames.has(col)) {
            const defaultVal = col === 'promo_links_json' ? "'[]'" : "''";
            alterStmts.push({
              sql: `ALTER TABLE places ADD COLUMN ${col} TEXT NOT NULL DEFAULT ${defaultVal}`,
              args: [],
            });
          }
          if (!wishlistColNames.has(col)) {
            const defaultVal = col === 'promo_links_json' ? "'[]'" : "''";
            alterStmts.push({
              sql: `ALTER TABLE user_wishlist ADD COLUMN ${col} TEXT NOT NULL DEFAULT ${defaultVal}`,
              args: [],
            });
          }
        }
        const addedPlacesHasInstagram = !placesColNames.has('has_instagram');
        const addedWishlistHasInstagram = !wishlistColNames.has('has_instagram');
        if (addedPlacesHasInstagram) {
          alterStmts.push({
            sql: `ALTER TABLE places ADD COLUMN has_instagram INTEGER NOT NULL DEFAULT 0`,
            args: [],
          });
        }
        if (addedWishlistHasInstagram) {
          alterStmts.push({
            sql: `ALTER TABLE user_wishlist ADD COLUMN has_instagram INTEGER NOT NULL DEFAULT 0`,
            args: [],
          });
        }
        if (!placesColNames.has('favorite_count')) {
          alterStmts.push({
            sql: `ALTER TABLE places ADD COLUMN favorite_count INTEGER NOT NULL DEFAULT 0`,
            args: [],
          });
        }
        if (!reviewsColNames.has('social_url')) {
          alterStmts.push({
            sql: `ALTER TABLE reviews ADD COLUMN social_url TEXT NOT NULL DEFAULT ''`,
            args: [],
          });
        }
        if (!reviewsColNames.has('social_urls_json')) {
          alterStmts.push({
            sql: `ALTER TABLE reviews ADD COLUMN social_urls_json TEXT NOT NULL DEFAULT '[]'`,
            args: [],
          });
        }
        if (!reviewsColNames.has('photos_hashes_json')) {
          alterStmts.push({
            sql: `ALTER TABLE reviews ADD COLUMN photos_hashes_json TEXT NOT NULL DEFAULT ''`,
            args: [],
          });
        }
        if (!reviewsColNames.has('receipt_image_hash')) {
          alterStmts.push({
            sql: `ALTER TABLE reviews ADD COLUMN receipt_image_hash TEXT NOT NULL DEFAULT ''`,
            args: [],
          });
        }
        if (alterStmts.length > 0) {
          await client.batch(alterStmts, 'write');
        }

        const backfillStmts = [];
        if (addedPlacesHasInstagram) {
          backfillStmts.push({
            sql: `UPDATE places
                  SET has_instagram = 1
                  WHERE LOWER(promo_url) LIKE '%instagram.%'
                     OR LOWER(promo_url) LIKE '%instagr.am%'
                     OR LOWER(promo_links_json) LIKE '%instagram.%'
                     OR LOWER(promo_links_json) LIKE '%instagr.am%'
                     OR EXISTS (
                       SELECT 1 FROM reviews r
                       WHERE r.place_id = places.id
                         AND (
                           LOWER(r.social_url) LIKE '%instagram.%'
                           OR LOWER(r.social_url) LIKE '%instagr.am%'
                           OR LOWER(r.social_urls_json) LIKE '%instagram.%'
                           OR LOWER(r.social_urls_json) LIKE '%instagr.am%'
                           OR LOWER(r.comment) LIKE '%instagram.%'
                           OR LOWER(r.comment) LIKE '%instagr.am%'
                         )
                     )`,
            args: [],
          });
        }
        if (addedWishlistHasInstagram) {
          backfillStmts.push({
            sql: `UPDATE user_wishlist
                  SET has_instagram = 1
                  WHERE LOWER(promo_url) LIKE '%instagram.%'
                     OR LOWER(promo_url) LIKE '%instagr.am%'
                     OR LOWER(promo_links_json) LIKE '%instagram.%'
                     OR LOWER(promo_links_json) LIKE '%instagr.am%'`,
            args: [],
          });
        }
        backfillStmts.push(
          {
            sql: `UPDATE places
                  SET category_owner_id = owner_id
                  WHERE category_owner_id = '' AND TRIM(category) != ''`,
            args: [],
          },
          {
            sql: `UPDATE places
                  SET cuisine_owner_id = owner_id
                  WHERE cuisine_owner_id = ''
                    AND (TRIM(cuisine_type) != '' OR (cuisine_types_json != '' AND cuisine_types_json != '[]'))`,
            args: [],
          },
          {
            sql: `UPDATE places
                  SET location_area_owner_id = owner_id
                  WHERE location_area_owner_id = '' AND TRIM(location_area) != ''`,
            args: [],
          },
          {
            sql: `UPDATE user_wishlist
                  SET category_owner_id = owner_id
                  WHERE category_owner_id = '' AND TRIM(category) != ''`,
            args: [],
          },
          {
            sql: `UPDATE user_wishlist
                  SET cuisine_owner_id = owner_id
                  WHERE cuisine_owner_id = ''
                    AND (TRIM(cuisine_type) != '' OR (cuisine_types_json != '' AND cuisine_types_json != '[]'))`,
            args: [],
          },
          {
            sql: `UPDATE user_wishlist
                  SET location_area_owner_id = owner_id
                  WHERE location_area_owner_id = '' AND TRIM(location_area) != ''`,
            args: [],
          },
          {
            sql: `UPDATE places
                  SET phone_owner_id = owner_id
                  WHERE phone_owner_id = '' AND TRIM(phone) != ''`,
            args: [],
          },
          {
            sql: `UPDATE user_wishlist
                  SET phone_owner_id = owner_id
                  WHERE phone_owner_id = '' AND TRIM(phone) != ''`,
            args: [],
          }
        );
        if (backfillStmts.length > 0) {
          await client.batch(backfillStmts, 'write');
        }

        // Backfill compact image version hashes once per row so list/review queries skip base64 blobs
        for (let round = 0; round < 20; round += 1) {
          const unhashedPlaces = await client.execute({
            sql: `SELECT id, cover_image FROM places WHERE cover_image_hash = '' AND length(cover_image) > 0 LIMIT 50`,
            args: [],
          });
          if (unhashedPlaces.rows.length === 0) break;
          await client.batch(
            unhashedPlaces.rows.map((r) => ({
              sql: `UPDATE places SET cover_image_hash = ? WHERE id = ?`,
              args: [computeStoredImageMeta(String(r.cover_image || '')), String(r.id)],
            })),
            'write'
          );
        }

        for (let round = 0; round < 20; round += 1) {
          const unhashedWishlist = await client.execute({
            sql: `SELECT user_id, place_id, cover_image FROM user_wishlist WHERE cover_image_hash = '' AND length(cover_image) > 0 LIMIT 50`,
            args: [],
          });
          if (unhashedWishlist.rows.length === 0) break;
          await client.batch(
            unhashedWishlist.rows.map((r) => ({
              sql: `UPDATE user_wishlist SET cover_image_hash = ? WHERE user_id = ? AND place_id = ?`,
              args: [
                computeStoredImageMeta(String(r.cover_image || '')),
                String(r.user_id),
                String(r.place_id),
              ],
            })),
            'write'
          );
        }

        for (let round = 0; round < 20; round += 1) {
          const unhashedReviews = await client.execute({
            sql: `SELECT id, photos_json, receipt_image
                  FROM reviews
                  WHERE photos_hashes_json = ''
                     OR (receipt_image_hash = '' AND length(receipt_image) > 0)
                  LIMIT 50`,
            args: [],
          });
          if (unhashedReviews.rows.length === 0) break;
          await client.batch(
            unhashedReviews.rows.map((r) => {
              let parsedPhotos: unknown[] = [];
              try {
                const raw = JSON.parse(String(r.photos_json || '[]'));
                if (Array.isArray(raw)) parsedPhotos = raw;
              } catch {
                parsedPhotos = [];
              }
              const cleanPhotos = normalizePhotoList(parsedPhotos);
              return {
                sql: `UPDATE reviews SET photos_hashes_json = ?, receipt_image_hash = ? WHERE id = ?`,
                args: [
                  computeStoredPhotoListMeta(cleanPhotos),
                  computeStoredImageMeta(String(r.receipt_image || '')),
                  String(r.id),
                ],
              };
            }),
            'write'
          );
        }

        // Clean empty-uid favorites and synchronize denormalized places.favorite_count
        await client.batch(
          [
            {
              sql: `DELETE FROM place_favorites WHERE TRIM(user_id) = ''`,
              args: [],
            },
            {
              sql: `UPDATE places
                    SET favorite_count = (
                      SELECT COUNT(*) FROM place_favorites pf WHERE pf.place_id = places.id
                    )`,
              args: [],
            },
          ],
          'write'
        );

        // One-time sentinel-guarded cleanup for stray favorite(s) on "Nafi usta"
        const nafiSentinelRes = await client.execute({
          sql: `SELECT 1 AS ok FROM admin_audit_logs WHERE action = 'one_time_clear_nafi_usta_favorites' LIMIT 1`,
          args: [],
        });
        if (nafiSentinelRes.rows.length === 0) {
          const allPlaceNamesRes = await client.execute({
            sql: `SELECT id, name FROM places`,
            args: [],
          });
          const matchedPlaces = allPlaceNamesRes.rows.filter((r) =>
            String(r.name || '')
              .toLocaleLowerCase('tr')
              .replace(/\s+/g, ' ')
              .replace(/ı/g, 'i')
              .trim()
              .includes('nafi usta')
          );
          let clearedRows = 0;
          for (const p of matchedPlaces) {
            const pid = String(p.id || '');
            if (!pid) continue;
            const delRes = await client.execute({
              sql: `DELETE FROM place_favorites WHERE place_id = ?`,
              args: [pid],
            });
            clearedRows += Number(delRes.rowsAffected || 0);
            await client.execute({
              sql: `UPDATE places SET favorite_count = 0 WHERE id = ?`,
              args: [pid],
            });
          }
          await client.execute({
            sql: `INSERT INTO admin_audit_logs (
                    id, admin_uid, admin_name, action, target_type, target_id, details_json, created_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [
              `sys_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
              'system',
              'Sistem',
              'one_time_clear_nafi_usta_favorites',
              'place',
              String(matchedPlaces[0]?.id || 'nafi-usta'),
              JSON.stringify({
                matchedPlaceIds: matchedPlaces.map((p) => String(p.id || '')),
                clearedRows,
              }),
              Date.now(),
            ],
          });
        }

        try {
          await client.execute({ sql: `ANALYZE`, args: [] });
        } catch {
          // Ignore if database engine restricts ANALYZE
        }

        await client.execute({
          sql: `INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)`,
          args: [CURRENT_SCHEMA_VERSION],
        });
      } catch (err) {
        globalForTurso._tursoSchemaPromise = undefined;
        throw err;
      }
    })();
  }
  await globalForTurso._tursoSchemaPromise;
  return client;
}

const DEFAULT_DAILY_UPLOAD_LIMIT = 5;
const DEFAULT_ADMIN_DAILY_UPLOAD_LIMIT = 50;
const ISTANBUL_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Istanbul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getDailyUploadLimit(): number {
  const raw = process.env.DAILY_UPLOAD_LIMIT?.trim();
  if (!raw) return DEFAULT_DAILY_UPLOAD_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_DAILY_UPLOAD_LIMIT;
  return Math.min(parsed, 500);
}

function getIstanbulDayKey(nowMs = Date.now()): string {
  return ISTANBUL_DAY_FORMATTER.format(new Date(nowMs));
}

export async function reserveDailyUploadSlot(
  userId: string,
  options?: { isAdmin?: boolean }
): Promise<{ dayKey: string; reserved: boolean; limit: number }> {
  const baseLimit = getDailyUploadLimit();
  const limit = options?.isAdmin
    ? Math.max(baseLimit, DEFAULT_ADMIN_DAILY_UPLOAD_LIMIT)
    : baseLimit;
  if (!isTursoConfigured()) {
    return { dayKey: '', reserved: false, limit };
  }
  const client = await ensureTursoSchema();
  const nowMs = Date.now();
  const dayKey = getIstanbulDayKey(nowMs);

  const res = await client.execute({
    sql: `INSERT INTO user_daily_uploads (user_id, day_key, upload_count, updated_at)
          VALUES (?, ?, 1, ?)
          ON CONFLICT(user_id, day_key) DO UPDATE SET
            upload_count = upload_count + 1,
            updated_at = excluded.updated_at
          WHERE upload_count < ?`,
    args: [userId, dayKey, nowMs, limit],
  });

  if (Number(res.rowsAffected || 0) === 0) {
    throw new HttpError(
      429,
      `Bugünkü fotoğraf yükleme sınırına ulaştınız (${limit}/${limit}). Yarın tekrar fotoğraf yükleyebilirsiniz.`
    );
  }

  return { dayKey, reserved: true, limit };
}

export async function releaseDailyUploadSlot(userId: string, dayKey: string): Promise<void> {
  if (!dayKey || !isTursoConfigured()) return;
  try {
    const client = await ensureTursoSchema();
    await client.execute({
      sql: `UPDATE user_daily_uploads
            SET upload_count = MAX(0, upload_count - 1), updated_at = ?
            WHERE user_id = ? AND day_key = ?`,
      args: [Date.now(), userId, dayKey],
    });
  } catch (err) {
    console.warn('[Upload Limit Release Warning]', err instanceof Error ? err.message : err);
  }
}

export type GooglePlacesQuotaSku =
  | 'google_places_text'
  | 'google_places_nearby'
  | 'google_places_photo';

export type MeteredApiServiceKey = GooglePlacesQuotaSku | 'gemini_autofill';

export type QuotaDenyReason = 'zero_google' | 'daily_limit' | 'monthly_limit' | 'quota_unavailable';

export interface GooglePlacesQuotaStatus {
  monthKey: string;
  limit: number;
  textUsed: number;
  textRemaining: number;
  nearbyUsed: number;
  nearbyRemaining: number;
  photoUsed?: number;
  photoRemaining?: number;
  photoDailyLimit?: number;
  photoDailyUsed?: number;
  photoDailyRemaining?: number;
  geminiLimit?: number;
  geminiUsed?: number;
  geminiRemaining?: number;
  zeroGoogleMode?: boolean;
}

const DEFAULT_GOOGLE_PLACES_MONTHLY_LIMIT = 950; // Safe buffer under Google's 1,000 free/month Enterprise cap
const DEFAULT_GOOGLE_PLACES_PHOTO_MONTHLY_LIMIT = 950;
const DEFAULT_GOOGLE_PLACES_PHOTO_DAILY_LIMIT = 50; // 10 users x 5 photos/day global cap for GetPhotoMediaRequest
const DEFAULT_GEMINI_MONTHLY_LIMIT = 300;
const PACIFIC_MONTH_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
});
const PACIFIC_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function parsePositiveEnvInt(raw: string | undefined, fallback: number, max = 100000): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export function getGooglePlacesMonthlyLimit(): number {
  return parsePositiveEnvInt(process.env.GOOGLE_PLACES_MONTHLY_LIMIT, DEFAULT_GOOGLE_PLACES_MONTHLY_LIMIT);
}

export function getMeteredServiceMonthlyLimit(serviceKey: MeteredApiServiceKey): number {
  switch (serviceKey) {
    case 'google_places_photo':
      return parsePositiveEnvInt(
        process.env.GOOGLE_PLACES_PHOTO_MONTHLY_LIMIT,
        DEFAULT_GOOGLE_PLACES_PHOTO_MONTHLY_LIMIT
      );
    case 'gemini_autofill':
      return parsePositiveEnvInt(process.env.GEMINI_MONTHLY_LIMIT, DEFAULT_GEMINI_MONTHLY_LIMIT);
    case 'google_places_text':
    case 'google_places_nearby':
    default:
      return getGooglePlacesMonthlyLimit();
  }
}

export function getGooglePlacesPhotoDailyLimit(): number {
  return parsePositiveEnvInt(
    process.env.GOOGLE_PLACES_PHOTO_DAILY_LIMIT,
    DEFAULT_GOOGLE_PLACES_PHOTO_DAILY_LIMIT
  );
}

function getGoogleBillingMonthKey(nowMs = Date.now()): string {
  const parts = PACIFIC_MONTH_FORMATTER.formatToParts(new Date(nowMs));
  const year = parts.find((p) => p.type === 'year')?.value || String(new Date(nowMs).getUTCFullYear());
  const month = parts.find((p) => p.type === 'month')?.value || String(new Date(nowMs).getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function getGoogleQuotaDayKey(nowMs = Date.now()): string {
  const parts = PACIFIC_DAY_FORMATTER.formatToParts(new Date(nowMs));
  const year = parts.find((p) => p.type === 'year')?.value || String(new Date(nowMs).getUTCFullYear());
  const month = parts.find((p) => p.type === 'month')?.value || String(new Date(nowMs).getUTCMonth() + 1).padStart(2, '0');
  const day = parts.find((p) => p.type === 'day')?.value || String(new Date(nowMs).getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function ensureMonthlyUsageTable(client: Client): Promise<void> {
  if (!globalForTurso._monthlyUsageTablePromise) {
    globalForTurso._monthlyUsageTablePromise = (async () => {
      try {
        await client.execute({
          sql: `CREATE TABLE IF NOT EXISTS api_monthly_usage (
                  service_key TEXT NOT NULL,
                  month_key TEXT NOT NULL,
                  request_count INTEGER NOT NULL DEFAULT 0,
                  updated_at INTEGER NOT NULL,
                  PRIMARY KEY (service_key, month_key)
                )`,
          args: [],
        });
      } catch (err) {
        globalForTurso._monthlyUsageTablePromise = undefined;
        throw err;
      }
    })();
  }
  await globalForTurso._monthlyUsageTablePromise;
}

async function ensureDailyUsageTable(client: Client): Promise<void> {
  if (!globalForTurso._dailyUsageTablePromise) {
    globalForTurso._dailyUsageTablePromise = (async () => {
      try {
        await client.execute({
          sql: `CREATE TABLE IF NOT EXISTS api_daily_usage (
                  service_key TEXT NOT NULL,
                  day_key TEXT NOT NULL,
                  request_count INTEGER NOT NULL DEFAULT 0,
                  updated_at INTEGER NOT NULL,
                  PRIMARY KEY (service_key, day_key)
                )`,
          args: [],
        });
      } catch (err) {
        globalForTurso._dailyUsageTablePromise = undefined;
        throw err;
      }
    })();
  }
  await globalForTurso._dailyUsageTablePromise;
}

export function buildGooglePlacesQuotaMessage(
  sku: MeteredApiServiceKey,
  limit: number
): string {
  if (sku === 'google_places_nearby') {
    return `Bu ayki ücretsiz Google Places yakın arama kotasına (${limit}/${limit}) ulaşıldı. Ücret oluşmaması için Google Places yakın araması yeni ay başına kadar durduruldu; OpenStreetMap ile devam ediliyor.`;
  }
  if (sku === 'google_places_photo') {
    return `Bu ayki Google Places fotoğraf kotasına (${limit}/${limit}) ulaşıldı. Fotoğraf çekme yeni ay başına kadar durduruldu.`;
  }
  if (sku === 'gemini_autofill') {
    return `Bu ayki Gemini otomatik doldurma kotasına (${limit}/${limit}) ulaşıldı. Ücretsiz harita kaynakları çalışmaya devam ediyor.`;
  }
  return `Bu ayki ücretsiz Google Places kotasına (${limit}/${limit}) ulaşıldı. Ücret oluşmaması için Google Places araması yeni ay başına kadar durduruldu; ücretsiz harita kaynakları çalışmaya devam ediyor.`;
}

export async function reserveMeteredApiQuota(serviceKey: MeteredApiServiceKey): Promise<{
  allowed: boolean;
  monthKey: string;
  dayKey?: string;
  used: number;
  limit: number;
  remaining: number;
  dailyUsed?: number;
  dailyLimit?: number;
  dailyRemaining?: number;
  reason?: QuotaDenyReason;
  message?: string;
}> {
  const limit = getMeteredServiceMonthlyLimit(serviceKey);
  const dailyLimit =
    serviceKey === 'google_places_photo' ? getGooglePlacesPhotoDailyLimit() : undefined;
  const nowMs = Date.now();
  const monthKey = getGoogleBillingMonthKey(nowMs);
  const dayKey = dailyLimit !== undefined ? getGoogleQuotaDayKey(nowMs) : undefined;

  // Hard kill-switch: never hit Google/Gemini when ZERO_GOOGLE_MODE is enabled.
  if (isZeroGoogleMode()) {
    return {
      allowed: false,
      monthKey,
      ...(dayKey ? { dayKey, dailyUsed: 0, dailyLimit, dailyRemaining: 0 } : {}),
      used: 0,
      limit,
      remaining: 0,
      reason: 'zero_google',
      message: 'Google API servisleri kapalı (zero-google modu aktif); ücretsiz/yerel kaynaklar kullanılıyor.',
    };
  }

  // Fail closed if Turso is unavailable so an outage can never cause unexpected billing.
  if (!isTursoConfigured()) {
    return {
      allowed: false,
      monthKey,
      ...(dayKey ? { dayKey, dailyUsed: 0, dailyLimit, dailyRemaining: 0 } : {}),
      used: 0,
      limit,
      remaining: 0,
      reason: 'quota_unavailable',
      message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    };
  }

  let dailyReserved = false;
  try {
    const client = await ensureTursoSchema();
    await ensureMonthlyUsageTable(client);

    let dailyUsed: number | undefined;
    let dailyRemaining: number | undefined;
    if (dailyLimit !== undefined && dayKey) {
      await ensureDailyUsageTable(client);
      const dailyRes = await client.execute({
        sql: `INSERT INTO api_daily_usage (service_key, day_key, request_count, updated_at)
              VALUES (?, ?, 1, ?)
              ON CONFLICT(service_key, day_key) DO UPDATE SET
                request_count = request_count + 1,
                updated_at = excluded.updated_at
              WHERE request_count < ?`,
        args: [serviceKey, dayKey, nowMs, dailyLimit],
      });
      if (Number(dailyRes.rowsAffected || 0) === 0) {
        return {
          allowed: false,
          monthKey,
          dayKey,
          used: 0,
          limit,
          remaining: 0,
          dailyUsed: dailyLimit,
          dailyLimit,
          dailyRemaining: 0,
          reason: 'daily_limit',
          message: `Bugünkü Google Places fotoğraf kotasına (${dailyLimit}/${dailyLimit}) ulaşıldı. Fotoğraf çekme yeni gün (Pasifik saati 00:00) başlayana kadar durduruldu.`,
        };
      }
      dailyReserved = true;
      const dailyRowRes = await client.execute({
        sql: `SELECT request_count FROM api_daily_usage WHERE service_key = ? AND day_key = ?`,
        args: [serviceKey, dayKey],
      });
      dailyUsed = Math.min(dailyLimit, Math.max(0, Number(dailyRowRes.rows[0]?.request_count ?? 1)));
      dailyRemaining = Math.max(0, dailyLimit - dailyUsed);
    }

    const res = await client.execute({
      sql: `INSERT INTO api_monthly_usage (service_key, month_key, request_count, updated_at)
            VALUES (?, ?, 1, ?)
            ON CONFLICT(service_key, month_key) DO UPDATE SET
              request_count = request_count + 1,
              updated_at = excluded.updated_at
            WHERE request_count < ?`,
      args: [serviceKey, monthKey, nowMs, limit],
    });

    if (Number(res.rowsAffected || 0) === 0) {
      if (dailyReserved && dayKey) {
        await client
          .execute({
            sql: `UPDATE api_daily_usage
                  SET request_count = MAX(0, request_count - 1), updated_at = ?
                  WHERE service_key = ? AND day_key = ?`,
            args: [Date.now(), serviceKey, dayKey],
          })
          .catch(() => {});
      }
      return {
        allowed: false,
        monthKey,
        ...(dayKey
          ? {
              dayKey,
              dailyUsed: typeof dailyUsed === 'number' ? Math.max(0, dailyUsed - 1) : undefined,
              dailyLimit,
              dailyRemaining:
                typeof dailyRemaining === 'number' && dailyLimit !== undefined
                  ? Math.min(dailyLimit, dailyRemaining + 1)
                  : undefined,
            }
          : {}),
        used: limit,
        limit,
        remaining: 0,
        reason: 'monthly_limit',
        message: buildGooglePlacesQuotaMessage(serviceKey, limit),
      };
    }

    const rowRes = await client.execute({
      sql: `SELECT request_count FROM api_monthly_usage WHERE service_key = ? AND month_key = ?`,
      args: [serviceKey, monthKey],
    });
    const used = Math.min(limit, Math.max(0, Number(rowRes.rows[0]?.request_count ?? 1)));
    return {
      allowed: true,
      monthKey,
      ...(dayKey ? { dayKey, dailyUsed, dailyLimit, dailyRemaining } : {}),
      used,
      limit,
      remaining: Math.max(0, limit - used),
    };
  } catch (err) {
    if (dailyReserved && dayKey) {
      try {
        const client = await ensureTursoSchema();
        await client.execute({
          sql: `UPDATE api_daily_usage
                SET request_count = MAX(0, request_count - 1), updated_at = ?
                WHERE service_key = ? AND day_key = ?`,
          args: [Date.now(), serviceKey, dayKey],
        });
      } catch {
        // Best-effort refund
      }
    }
    console.warn('[API Quota Check Error]', serviceKey, err instanceof Error ? err.message : err);
    return {
      allowed: false,
      monthKey,
      ...(dayKey ? { dayKey, dailyUsed: 0, dailyLimit, dailyRemaining: 0 } : {}),
      used: 0,
      limit,
      remaining: 0,
      reason: 'quota_unavailable',
      message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    };
  }
}

export async function reserveGooglePlacesQuota(sku: GooglePlacesQuotaSku) {
  return reserveMeteredApiQuota(sku);
}

export async function releaseMeteredApiQuota(
  serviceKey: MeteredApiServiceKey,
  monthKey: string,
  dayKey?: string
): Promise<void> {
  if ((!monthKey && !dayKey) || !isTursoConfigured()) return;
  try {
    const client = await ensureTursoSchema();
    const nowMs = Date.now();
    if (monthKey) {
      await ensureMonthlyUsageTable(client);
      await client.execute({
        sql: `UPDATE api_monthly_usage
              SET request_count = MAX(0, request_count - 1), updated_at = ?
              WHERE service_key = ? AND month_key = ?`,
        args: [nowMs, serviceKey, monthKey],
      });
    }
    if (dayKey) {
      await ensureDailyUsageTable(client);
      await client.execute({
        sql: `UPDATE api_daily_usage
              SET request_count = MAX(0, request_count - 1), updated_at = ?
              WHERE service_key = ? AND day_key = ?`,
        args: [nowMs, serviceKey, dayKey],
      });
    }
  } catch (err) {
    console.warn('[API Quota Release Warning]', serviceKey, err instanceof Error ? err.message : err);
  }
}

export async function releaseGooglePlacesQuota(
  sku: GooglePlacesQuotaSku,
  monthKey: string
): Promise<void> {
  await releaseMeteredApiQuota(sku, monthKey);
}

export async function getGooglePlacesMonthlyQuotaStatus(): Promise<GooglePlacesQuotaStatus> {
  const limit = getGooglePlacesMonthlyLimit();
  const photoLimit = getMeteredServiceMonthlyLimit('google_places_photo');
  const photoDailyLimit = getGooglePlacesPhotoDailyLimit();
  const geminiLimit = getMeteredServiceMonthlyLimit('gemini_autofill');
  const monthKey = getGoogleBillingMonthKey();
  const dayKey = getGoogleQuotaDayKey();
  const zeroGoogleMode = isZeroGoogleMode();

  if (!isTursoConfigured()) {
    return {
      monthKey,
      limit,
      textUsed: 0,
      textRemaining: zeroGoogleMode ? 0 : limit,
      nearbyUsed: 0,
      nearbyRemaining: zeroGoogleMode ? 0 : limit,
      photoUsed: 0,
      photoRemaining: zeroGoogleMode ? 0 : photoLimit,
      photoDailyLimit,
      photoDailyUsed: 0,
      photoDailyRemaining: zeroGoogleMode ? 0 : photoDailyLimit,
      geminiLimit,
      geminiUsed: 0,
      geminiRemaining: zeroGoogleMode ? 0 : geminiLimit,
      zeroGoogleMode,
    };
  }
  try {
    const client = await ensureTursoSchema();
    await ensureMonthlyUsageTable(client);
    await ensureDailyUsageTable(client);
    const [res, dailyRes] = await Promise.all([
      client.execute({
        sql: `SELECT service_key, request_count
              FROM api_monthly_usage
              WHERE month_key = ?
                AND service_key IN ('google_places_text', 'google_places_nearby', 'google_places_photo', 'gemini_autofill')`,
        args: [monthKey],
      }),
      client.execute({
        sql: `SELECT request_count
              FROM api_daily_usage
              WHERE service_key = 'google_places_photo' AND day_key = ?`,
        args: [dayKey],
      }),
    ]);
    let textUsed = 0;
    let nearbyUsed = 0;
    let photoUsed = 0;
    let geminiUsed = 0;
    for (const row of res.rows) {
      const key = String(row.service_key || '');
      const count = Math.max(0, Number(row.request_count || 0));
      if (key === 'google_places_text') textUsed = count;
      if (key === 'google_places_nearby') nearbyUsed = count;
      if (key === 'google_places_photo') photoUsed = count;
      if (key === 'gemini_autofill') geminiUsed = count;
    }
    const photoDailyUsed = Math.max(0, Number(dailyRes.rows[0]?.request_count || 0));
    return {
      monthKey,
      limit,
      textUsed,
      textRemaining: zeroGoogleMode ? 0 : Math.max(0, limit - textUsed),
      nearbyUsed,
      nearbyRemaining: zeroGoogleMode ? 0 : Math.max(0, limit - nearbyUsed),
      photoUsed,
      photoRemaining: zeroGoogleMode ? 0 : Math.max(0, photoLimit - photoUsed),
      photoDailyLimit,
      photoDailyUsed,
      photoDailyRemaining: zeroGoogleMode ? 0 : Math.max(0, photoDailyLimit - photoDailyUsed),
      geminiLimit,
      geminiUsed,
      geminiRemaining: zeroGoogleMode ? 0 : Math.max(0, geminiLimit - geminiUsed),
      zeroGoogleMode,
    };
  } catch (err) {
    console.warn('[Google Places Quota Status Warning]', err instanceof Error ? err.message : err);
    return {
      monthKey,
      limit,
      textUsed: 0,
      textRemaining: 0,
      nearbyUsed: 0,
      nearbyRemaining: 0,
      photoUsed: 0,
      photoRemaining: 0,
      photoDailyLimit,
      photoDailyUsed: 0,
      photoDailyRemaining: 0,
      geminiLimit,
      geminiUsed: 0,
      geminiRemaining: 0,
      zeroGoogleMode,
    };
  }
}

