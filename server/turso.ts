import { createClient, type Client } from '@libsql/client/http';
import { HttpError } from './httpUtils.js';

const globalForTurso = globalThis as unknown as {
  _tursoClient?: Client;
  _tursoClientUrl?: string;
  _tursoSchemaPromise?: Promise<void>;
};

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

  const client = createClient({
    url: normalizedUrl,
    authToken: authToken || undefined,
  });

  globalForTurso._tursoClient = client;
  globalForTurso._tursoClientUrl = normalizedUrl;
  return client;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS places (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    visit_status TEXT NOT NULL DEFAULT 'visited',
    cuisine_type TEXT NOT NULL DEFAULT '',
    cuisine_types_json TEXT NOT NULL DEFAULT '[]',
    location_area TEXT NOT NULL DEFAULT '',
    lat REAL,
    lng REAL,
    maps_url TEXT NOT NULL DEFAULT '',
    maps_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_url TEXT NOT NULL DEFAULT '',
    promo_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_links_json TEXT NOT NULL DEFAULT '[]',
    extra_info TEXT NOT NULL DEFAULT '',
    cover_image TEXT NOT NULL DEFAULT '',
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
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_places_updated_at ON places(updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_places_owner_id ON places(owner_id)`,
  `CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    rating INTEGER NOT NULL,
    price_rating INTEGER,
    comment TEXT NOT NULL,
    photos_json TEXT NOT NULL DEFAULT '[]',
    receipt_image TEXT NOT NULL DEFAULT '',
    receipt_note TEXT NOT NULL DEFAULT '',
    social_url TEXT NOT NULL DEFAULT '',
    social_urls_json TEXT NOT NULL DEFAULT '[]',
    like_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_place_created ON reviews(place_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_owner ON reviews(owner_id)`,
  `CREATE TABLE IF NOT EXISTS place_favorites (
    place_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (place_id, user_id),
    FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_place_favorites_user ON place_favorites(user_id)`,
  `CREATE TABLE IF NOT EXISTS review_likes (
    review_id TEXT NOT NULL,
    place_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (review_id, user_id),
    FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_review_likes_user ON review_likes(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_review_likes_place ON review_likes(place_id)`,
  `CREATE TABLE IF NOT EXISTS user_wishlist (
    user_id TEXT NOT NULL,
    place_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    cuisine_type TEXT NOT NULL DEFAULT '',
    cuisine_types_json TEXT NOT NULL DEFAULT '[]',
    location_area TEXT NOT NULL DEFAULT '',
    lat REAL,
    lng REAL,
    maps_url TEXT NOT NULL DEFAULT '',
    maps_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_url TEXT NOT NULL DEFAULT '',
    promo_url_owner_id TEXT NOT NULL DEFAULT '',
    promo_links_json TEXT NOT NULL DEFAULT '[]',
    extra_info TEXT NOT NULL DEFAULT '',
    cover_image TEXT NOT NULL DEFAULT '',
    cover_image_owner_id TEXT NOT NULL DEFAULT '',
    latest_comment TEXT NOT NULL DEFAULT '',
    has_instagram INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, place_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_wishlist_user_updated ON user_wishlist(user_id, updated_at DESC)`,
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
];

export async function ensureTursoSchema(): Promise<Client> {
  const client = getTursoClient();
  if (!globalForTurso._tursoSchemaPromise) {
    globalForTurso._tursoSchemaPromise = (async () => {
      try {
        await client.batch(
          SCHEMA_STATEMENTS.map((sql) => ({ sql, args: [] })),
          'write'
        );

        const [placesCols, wishlistCols, reviewsCols] = await Promise.all([
          client.execute({ sql: `PRAGMA table_info(places)`, args: [] }),
          client.execute({ sql: `PRAGMA table_info(user_wishlist)`, args: [] }),
          client.execute({ sql: `PRAGMA table_info(reviews)`, args: [] }),
        ]);

        const placesColNames = new Set(placesCols.rows.map((r) => String(r.name || '')));
        const wishlistColNames = new Set(wishlistCols.rows.map((r) => String(r.name || '')));
        const reviewsColNames = new Set(reviewsCols.rows.map((r) => String(r.name || '')));

        const alterStmts = [];
        for (const col of [
          'cover_image_owner_id',
          'maps_url_owner_id',
          'promo_url_owner_id',
          'promo_links_json',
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
        if (backfillStmts.length > 0) {
          await client.batch(backfillStmts, 'write');
        }
      } catch (err) {
        globalForTurso._tursoSchemaPromise = undefined;
        throw err;
      }
    })();
  }
  await globalForTurso._tursoSchemaPromise;
  return client;
}
