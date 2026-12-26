# Gurmelog (MekanNotu) — PROJECT_CONTEXT.md

> Kalıcı proje hafızası. Yeni sohbetlerde mimariyi, kararları ve mevcut durumu hızlıca yüklemek için oluşturulmuştur.  
> **Son güncelleme:** 2026-12-26 · **Canlı alan adı:** `https://www.gurmelog.com` (`https://gurmelog.com`) · **Medya alan adı:** `https://media.gurmelog.com`

> **Güvenlik Notu:** Bu dosyada API anahtarı, token veya şifre bulunmaz. Ortam değişkenleri yalnızca isim olarak listelenmiştir.

---

## 1. Projenin Amacı ve Temel Özellikler

**Gurmelog** (şema/metadata adı `MekanNotu`), gidilen ve gidilecek restoran, esnaf lokantası ve kafeleri konumlarıyla kaydedip puanlayabileceğiniz, fotoğraf/adisyon ve sosyal medya bağlantıları paylaşabileceğiniz mobil öncelikli bir **PWA lezzet rehberi**.

- Mekân ekleme, düzenleme, silme, birleştirme (admin), kapak fotoğrafı yönetimi.
- Ziyaret durumları: Gittim (`visited`), Gidilecek (`wishlist`), Keşfet (`explore`).
- Değerlendirme/yorumlar: 1–5 puan, fiyat puanı, çoklu fotoğraf, adisyon (fiş) fotoğrafı/notu, sosyal medya bağlantıları, yorum beğenisi.
- Favoriler, kişisel istek listesi (`user_wishlist`), düzenleme önerileri (`place_edit_suggestions`).
- Harita görünümü, konum seçici, Google Maps / sosyal medya link çözümleme ve otomatik mekân doldurma (`/api/autofill-place`, Gemini destekli).
- Çevrimdışı / misafir yerel modu (`src/lib/localDb.ts`), PWA kurulumu ve `share_target` desteği.
- Admin yedekleme (`/api/backup`), Firestore → Turso aktarım aracı (`/api/migrate`), **eksik telefon tarama/tamamlama paneli** (`/api/admin?fn=phones`) ve admin denetim kayıtları (`admin_audit_logs`).

---

## 2. Kullanılan Teknolojiler ve Framework'ler

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS 4 (`@tailwindcss/vite`), `lucide-react`, `motion`.
- **Harita:** `@vis.gl/react-google-maps`, `leaflet`, `maplibre-gl`, `@maplibre/maplibre-gl-leaflet`.
- **PWA:** `vite-plugin-pwa` (autoUpdate, `sw.js`, `manifest.webmanifest`, offline fallback).
- **Backend / API:**
  - Production: Vercel Serverless Functions (`api/*.ts` → `server/*.js`, `esbuild` ile derlenir).
  - Geliştirme: `server.ts` (Express + Vite middleware, port `3000`).
- **Veritabanı:** Turso (libSQL SQLite), `@libsql/client/http` (saf HTTP istemci).
- **Kimlik Doğrulama:** Firebase Auth (`firebase` istemci, `jose` RS256 JWT doğrulama sunucu tarafı). Firestore istemcisi eski/migrasyon desteği için `src/lib/firebase.ts` içinde tanımlıdır.
- **Medya Depolama:** Cloudflare R2 (AWS SigV4 ile saf `fetch`), `@vercel/blob` yalnızca eski/fallback için kodda mevcuttur.
- **AI (Sunucu):** `@google/genai` (otomatik mekân bilgisi doldurma için; `GEMINI_API_KEY` varsa).

---

## 3. Veritabanı Yapısı (Turso SQLite)

Şema sürümü: `2026-12-24-v7` (`server/turso.ts`, `ensureTursoSchema()`). Soğuk başlatmada önce `schema_meta` üzerinden tek PK sorgusu yapılır.

| Tablo | Birincil Anahtar | İlişkiler ve Rolü |
| :--- | :--- | :--- |
| `schema_meta` | `key` | Şema sürümü ve tek seferlik migrasyon bayrakları. |
| `places` | `id` | Ana mekân kayıtları; alan bazlı `*_owner_id`, özet metrikler (`avg_rating`, `avg_price_rating`, `review_count`, `visitor_count`, `favorite_count`, `like_count`, `has_receipt`, `has_instagram`), `cover_image` / `cover_image_hash`. |
| `reviews` | `id` | `place_id → places(id) ON DELETE CASCADE`. Puan, fiyat puanı, yorum, `photos_json`, `photos_hashes_json`, `receipt_image`, `social_urls_json`. |
| `place_favorites` | `(place_id, user_id)` | `place_id → places(id) ON DELETE CASCADE`. Kullanıcı favorileri. |
| `review_likes` | `(review_id, user_id)` | `review_id → reviews(id) ON DELETE CASCADE`. Yorum beğenileri. |
| `user_wishlist` | `(user_id, place_id)` | Kullanıcıya özel gidilecekler listesi ve kişisel kapak/not bilgileri. |
| `place_edit_suggestions` | `id` | `place_id → places(id) ON DELETE CASCADE`. Kilitli mekân türü/ürün çeşidi için değişiklik talepleri (`pending` / `approved` / `rejected`). |
| `admin_audit_logs` | `id` | Yönetici müdahale kayıtları (`admin_uid`, `action`, `target_type`, `target_id`, `details_json`). |
| `user_daily_uploads` | `(user_id, day_key)` | Günlük fotoğraf yükleme kotası takibi (varsayılan `20`/gün). |
| `api_monthly_usage` | `(service_key, month_key)` | Google Places aylık ücretsiz kota sayacı (`google_places_text`, `google_places_nearby`; `America/Los_Angeles` ayı, varsayılan güvenli limit `950`/ay). Tembel oluşturulur (`ensureMonthlyUsageTable`). |

---

## 4. Authentication Sistemi ve Giriş Yöntemleri

- **Sağlayıcı:** Firebase Authentication (`src/lib/firebase.ts`, `src/App.tsx`).
- **Desteklenen yöntemler:**
  - Google ile giriş:
    - Google Identity Services (`src/lib/googleIdentity.ts`, `signInWithCredential` — `VITE_ENABLE_GIS=true` ise).
    - `signInWithPopup` ve fallback `signInWithRedirect`.
  - E-posta / Şifre: `signInWithEmailAndPassword`, `createUserWithEmailAndPassword`, `sendEmailVerification`, `sendPasswordResetEmail`.
- **Same-Origin Auth Proxy:** `VITE_SAME_ORIGIN_AUTH=true` olduğunda `authDomain` olarak `window.location.host` kullanılır; `vercel.json` içindeki `/__/auth/*` rewrite kuralı istekleri `https://my-project-1520322965491.firebaseapp.com/__/auth/$1` adresine iletir.
- **Sunucu Doğrulaması (`server/firebaseAuth.ts`):**
  - `Authorization: Bearer <ID_TOKEN>` → `jose` ile Google JWKS üzerinden RS256 doğrulama.
  - E-posta doğrulaması (`email_verified === true`) zorunludur.
  - Admin yetkisi `ADMIN_UIDS` / `ADMIN_EMAILS` env değişkenlerinden çözülür.
- **Oturum kalıcılığı:** `indexedDBLocalPersistence` → `browserLocalPersistence` → `browserSessionPersistence` → `inMemoryPersistence`.

---

## 5. API Yapısı ve Önemli Dosyalar

### Vercel Serverless Functions (`api/*.ts` → `server/*.ts`)
| Endpoint / Dosya | Handler | Rewrite / Alt İşlevler |
| :--- | :--- | :--- |
| `api/places.ts` | `handlePlacesDispatch` | `/api/places` (CRUD + `suggestions=1`), `/api/bootstrap` (`fn=bootstrap`, `scope=user` destekli) |
| `api/reviews.ts` | `handleReviewsDispatch` | `/api/reviews`, `/api/favorites`, `/api/review-likes`, `/api/wishlist` |
| `api/admin.ts` | `handleAdminDispatch` | `/api/backup`, `/api/migrate`, `/api/admin?fn=phones` (tüm işlemler yalnızca admin) |
| `api/image.ts` | `handleImage` | `GET`/`HEAD` · `r2=` için `https://media.gurmelog.com/...` adresine `301` redirect; `kind=place\|review\|receipt` için eski Turso base64 görsel sunumu |
| `api/upload.ts` | `handleUpload` | `POST` · doğrulamalı fotoğraf yükleme (max 4 MB, magic-byte kontrolü, SVG reddedilir, günlük kota) |
| `api/resolve.ts` | `handleResolveDispatch` | `fn=maps\|social\|geocode\|nearby\|autofill` + `/api/resolve-maps-link`, `/api/resolve-social-link`, `/api/reverse-geocode`, `/api/autofill-place` |

### Önemli Dosyalar
- **Server:**
  - `server/blobStorage.ts`: R2 SigV4 yükleme/silme/okuma, `buildPublicR2MediaUrl()`, `getCustomMediaBaseUrl()`, `extractR2ObjectKey()`, `canonicalizePublicR2Url()`, `isSameStoredImageUrl()`.
  - `server/placesRepo.ts`: Tüm Turso CRUD, agregasyon, yedekleme/aktarım, `externalizeFromImageMeta()`, `cleanupUnreferencedBlobs()`.
  - `server/turso.ts`: `@libsql/client/http` istemcisi, retry wrapper, şema yönetimi, günlük yükleme kotası, aylık Google Places kota koruması (`reserveGooglePlacesQuota`, `releaseGooglePlacesQuota`, `getGooglePlacesMonthlyQuotaStatus`).
  - `server/firebaseAuth.ts`: JWT doğrulama ve admin çözümleme.
  - `server/httpUtils.ts`: Node `IncomingMessage`/`ServerResponse` yardımcıları, ETag/gzip, JSON/multipart body okuyucu.
  - `server/validators.ts`: Girdi doğrulama, URL/fotoğraf normalizasyonu, hash yardımcıları.
  - `server/externalResolvers.ts`: Harita/sosyal medya/geocode/nearby/autofill çözümleyicileri, `lookupPhoneForPlaceRecord` ve `lookupPhoneWithOverpass` (kota korumalı).
- **Client (`src/`):**
  - `src/App.tsx`: Ana uygulama kabuğu, arama/filtre/görünüm yönetimi, auth handler'ları.
  - `src/lib/imageUtils.ts`: İstemci sıkıştırma (WebP/JPEG, max `1080px` / `~240 KB`), `uploadImageBlobToServer()`, `MEDIA_BASE_URL`, `resolveDisplayImageUrl()`, `buildDirectMediaUrl()`, `extractPublicR2Key()`, `getCanonicalImageDedupeKey()`.
  - `src/lib/placeRepository.ts`, `src/lib/tursoService.ts`, `src/lib/localDb.ts`, `src/lib/firestoreMigration.ts`.
  - `src/components/ResilientImage.tsx`, `PhotoUploader.tsx`, `ReceiptUploader.tsx`, `PlaceCard.tsx`, `PlaceDetailSheet.tsx`, `PlaceMapView.tsx`, `AddPlaceModal.tsx`, `MapLocationPicker.tsx`, `AuthModal.tsx`, `EditSuggestionsModal.tsx`, `MissingPhonesPanel.tsx`, `MigrationModal.tsx` (aktif değil).
- **Konfigürasyon:** `vercel.json`, `vite.config.ts`, `index.html`, `package.json`, `public/robots.txt`, `public/sitemap.xml`, `.env.example`.

---

## 6. Kritik Entegrasyonların Mevcut Durumu

| Entegrasyon | Durum | Notlar |
| :--- | :--- | :--- |
| **Cloudflare R2** | Kod hazır; kullanıcı özel domain (`media.gurmelog.com`) ve Cache Rule kurulumunu tamamladığını bildirdi | Görseller doğrudan `https://media.gurmelog.com/places/...` üzerinden sunuluyor. Env: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_BASE_URL`, `VITE_MEDIA_BASE_URL`. |
| **Turso SQLite** | Aktif (`@libsql/client/http`) | Şema `2026-12-24-v7`. Mevcut kayıtlar korunuyor. Env: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`. |
| **Google Maps / Places API (New)** | Etkin; `My Project`'e Cloud Billing bağlandı | `Places API (New)` aktif (`GurmeLog Server Maps Key`). `nationalPhoneNumber` Enterprise SKU sayılır (1.000/ay ücretsiz). Turso aylık güvenlik limiti (`950`/ay) eklendi. Günlük Cloud Quota ayarı devam ediyor (`SearchText`: 150 → tarama sonrası 30; `SearchNearby`: 950 → 30'a indirilecek). Env: `VITE_GOOGLE_MAPS_API_KEY`, `GOOGLE_MAPS_API_KEY`, opsiyonel `GOOGLE_PLACES_MONTHLY_LIMIT`, `VITE_GOOGLE_MAPS_MAP_ID`. |
| **Firebase (Blaze)** | Aktif (yalnızca Auth) | Cloud Billing bağlandığı için otomatik Blaze planına geçti. Canlı uygulama Firestore kullanmıyor (0 okuma/yazma; `MigrationModal` aktif değil). Auth (Google + E-posta/Şifre, SMS yok) 50.000 MAU/ay ücretsiz; sunucu JWT doğrulaması yerel JWK ile ücretsiz. |
| **Vercel** | Aktif production hosting (`www.gurmelog.com`) | Hobby plan limiti: 10 GB/ay Fast Origin Transfer (daha önce **9.22 GB / 10 GB** görülmüştü; R2 doğrudan sunuma geçişle baskının düşmesi beklenir). |
| **Gemini API** | Opsiyonel / sunucu tarafı | `/api/autofill-place` için `GEMINI_API_KEY`. |
| **Cloudflare DNS** | Aktif | DNS Cloudflare'de yönetiliyor; `media.gurmelog.com` R2 Custom Domain olarak bağlı. |
| **Vercel Blob** | Yalnızca legacy fallback | Kodda `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` desteği duruyor. |

### Ortam Değişkeni İsimleri (Değerler Hariç)
- **Gizli (Server):** `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `GOOGLE_MAPS_API_KEY`, `GEMINI_API_KEY`.
- **Ayar (Server):** `R2_BUCKET_NAME`, `R2_PUBLIC_BASE_URL`, `MEDIA_BASE_URL`, `FIREBASE_PROJECT_ID`, `ADMIN_UIDS`, `ADMIN_EMAILS`, `DAILY_UPLOAD_LIMIT`, `GOOGLE_PLACES_MONTHLY_LIMIT` (opsiyonel, varsayılan `950`).
- **Build-Time (Client):** `VITE_MEDIA_BASE_URL`, `VITE_GOOGLE_MAPS_API_KEY`, `VITE_GOOGLE_MAPS_MAP_ID`, `VITE_FIREBASE_PROJECT_ID`, `VITE_ENABLE_GIS`, `VITE_SAME_ORIGIN_AUTH`, `VITE_BASE_PATH`.
- **Legacy / Lokal:** `BLOB_READ_WRITE_TOKEN`, `BLOB_STORE_ID`, `APP_URL`, `PORT`, `NODE_ENV`, `DISABLE_HMR`.

---

## 7. Tamamlanan Geliştirmeler

- Özel alan adı uyarlaması (`https://www.gurmelog.com` / `https://gurmelog.com`): `index.html` canonical/OG/Twitter/JSON-LD, `public/robots.txt`, `public/sitemap.xml`, `vercel.json` ve `vite.config.ts` denylist.
- Arama çubuğu fosfor yeşil (`#39ff14`) tasarımı ve mobil placeholder kesilme düzeltmesi (`src/App.tsx`).
- `PlaceCard.tsx` 3 sütunlu `xl`/`2xl` grid'de "Puanla" butonları hizalama düzeltmesi.
- Güvenlik sertleştirmesi: `GET /api/backup` ve `GET /api/migrate` yalnızca doğrulanmış adminlere kapatıldı; `placeRepository.ts` / `App.tsx` yedek akışı güncellendi.
- `ResilientImage.tsx` retry parametresi düzeltmesi ve `ReceiptUploader.tsx` ile `PhotoUploader.tsx` bileşenlerinin `<ResilientImage>` kullanacak şekilde birleştirilmesi.
- Statik görsel önbellekleme başlıklarının (`og-image.png`, `pin-taste-*.png`) `vercel.json`'a eklenmesi.
- **Cloudflare R2 özel medya domain (`media.gurmelog.com`) optimizasyonu:**
  - `index.html`'e `dns-prefetch` / `preconnect`.
  - Merkezi `buildPublicR2MediaUrl()` / `canonicalizePublicR2Url()` (sunucu) ve `MEDIA_BASE_URL` / `resolveDisplayImageUrl()` / `buildDirectMediaUrl()` (istemci).
  - `/api/image?r2=...` istekleri `301` + `immutable` cache başlıklarıyla `media.gurmelog.com`'a yönlendirildi; `?kind=` korundu.
  - `cleanupUnreferencedBlobs` ve review/kapak URL eşitlik kontrolleri R2 nesne anahtarı bazlı (`isSameStoredImageUrl` + ham/encoded `INSTR`) yapıldı.
  - `PlaceDetailSheet` galeri tekilleştirmesi `getCanonicalImageDedupeKey` ile birleştirildi; `PlaceMapView` lazy/async decoding eklendi.
- **Masaüstü Google Giriş (GIS) butonu kesilme/taşma düzeltmesi:** Kişiselleştirilmiş Türkçe Google butonunun (`Ozan olarak oturum açın`) sağ kenarının ve `G` simgesinin kesilmesi ile üst çubuktaki öğelere sıkışması giderildi.
- **Yönetim Paneli — Eksik Telefonlar aracı ve ücretsiz tarama desteği:**
  - `EditSuggestionsModal.tsx` iki sekmeli **Yönetim Paneli**'ne (`Öneriler` | `Eksik Telefonlar`) dönüştürüldü; yeni `MissingPhonesPanel.tsx` eklendi (canlıda **144** toplam / **121** eksik kayıt doğrulandı).
  - `/api/admin?fn=phones` (GET liste + kota durumu, POST `lookup` ve `apply`): mevcut dolu telefonlar ezilmeden (`TRIM(COALESCE(phone, '')) = ''`) `places` ve `user_wishlist` güncellenir; `admin_audit_logs` kaydı yazılır.
  - Koordinatlı kayıtlarda **450 m** yakınlık eşleştirmesi, hata görünürlüğü, 3'erli paket tarama, tekli **Bul**, Google'da **Ara** bağlantısı ve elle düzenleme eklendi.
  - Billing olmadan da çalışabilmesi için **220 m** koordinat bazlı **OpenStreetMap Overpass API** (`lookupPhoneWithOverpass`) ve `Google Places API'yi atla` seçeneği eklendi; `403`/kota hatasında otomatik ücretsiz moda geçer.
- **Google Places API (New) aylık ücretsiz kota koruması:**
  - Turso `api_monthly_usage` tablosu ve atomik `reserveGooglePlacesQuota` / `releaseGooglePlacesQuota` mekanizması eklendi (`google_places_text` ve `google_places_nearby` ayrı sayılır, varsayılan **`950`/ay**, `GOOGLE_PLACES_MONTHLY_LIMIT` ile özelleştirilebilir).
  - `searchPlacesWithGooglePlacesApi` ve `searchNearbyWithGooglePlacesApi` koruma altına alındı; sınır aşımında veya sayaç hatasında ücret oluşmaması için çağrı durdurulup nazik Türkçe mesajla ücretsiz kaynaklara geçilir.
  - `MissingPhonesPanel` üzerinde canlı `Aylık Kota: X / 950` göstergesi eklendi.
- **Firebase Blaze maliyet kontrolü:** Canlı kod tabanında Firestore ve Storage/Functions kullanımı olmadığı, Auth'un 50.000 MAU/ay ücretsiz sınırda (SMS yok) çalıştığı doğrulandı.

---

## 8. Bilinen Hatalar, Riskler ve Doğrulanamayan Noktalar

- **Canlı Vercel sürümü (doğrulanamadı):** Kullanıcı optimizasyon sonrası canlıda yeni yüklenen bir fotoğrafta `https://www.gurmelog.com/api/image?r2=places%2F...webp` gördüğünü bildirdi. Mevcut kod tabanında `/api/image?r2=...` üreten hiçbir fonksiyon yoktur; bu nedenle canlı Vercel'in eski bir commit/deploy çalıştırıyor olması muhtemeldir. Güncel kodun push/deploy sonrası canlıda test edilmesi gerekir.
- **Canlı env değerleri (doğrulanamadı):** Vercel panelindeki güncel `R2_PUBLIC_BASE_URL` ve `VITE_MEDIA_BASE_URL` değerleri bu ortamdan okunamaz (`https://media.gurmelog.com` olmalıdır).
- **Fast Origin Transfer ölçümü (doğrulanamadı):** Daha önceki `9.22 GB / 10 GB` değerinin güncel deployment sonrası ne kadar düştüğü canlı Vercel Analytics'ten kontrol edilmelidir.
- **Olası Workers geçiş riskleri:** Cloudflare Workers Free planın **10 ms CPU** limiti, `server/externalResolvers.ts` içindeki büyük HTML regex ayrıştırmaları veya `zlib.gzipSync` için dar gelebilir; geçiş yapılırsa Paid ($5/ay) önerilir. Ayrıca `/__/auth/*` proxy Worker'a taşınmazsa same-origin Google OAuth bozulur.
- **Eski Vercel Blob kayıtları:** Turso'da hâlâ `*.vercel-storage.com` URL'si varsa public HTTPS ile açılır ancak token olmadan silinemez.
- **Masaüstü GIS butonu canlı görsel kontrolü (doğrulanamadı):** Düzeltme derleme ve tip kontrolünden geçti; Google oturumu açık masaüstü tarayıcıda canlı ekran kontrolü deploy sonrası yapılmalıdır.
- **Google Cloud günlük kota senkronizasyonu (kullanıcıda bekliyor):** Son paylaşılan durumda `SearchNearbyRequest per day` hâlâ **`950`** idi (günlük olduğu için **`30`**'a indirilmeli); `SearchTextRequest per day` bugünlük **`150`**, 121 kaydın taraması bitince **`30`** yapılmalı. `Billing → Budgets & alerts` altında `$1`–`$5` bütçe uyarısı önerildi.
- **Canlı eksik telefon taraması (doğrulanamadı):** Bu ortamda canlı Turso/Google Places anahtarları olmadığı için Billing sonrası gerçek tarama ve aylık kota sayacının çalışması Vercel deploy sonrası doğrulanmalıdır.
- **Çözülen sorun:** `Google Places API erişim hatası: Permission denied on the service.` hatasının nedeninin `My Project` projesinde Cloud Billing bağlı olmaması olduğu doğrulandı; kullanıcı faturalandırmayı bağladı.

---

## 9. Önemli Teknik Kararlar

- **Veritabanı URL'lerini toplu güncellememek:** Turso verileri ve şeması korunur; eski `*.r2.dev` ve `/api/image?r2=...` linkleri uygulama/API katmanında (`externalizeFromImageMeta` + `resolveDisplayImageUrl`) `https://media.gurmelog.com/places/...` biçimine dönüştürülür.
- **Silme/güncelleme güvenliği:** URL karşılaştırmaları tam string eşitliği yerine R2 nesne anahtarı üzerinden (`isSameStoredImageUrl`) yapılır; karışık domain formatlarında yanlışlıkla R2 dosyası silinmesi engellenir.
- **`/api/image` endpoint'ini silmemek:** Eski linkler (`301` redirect) ve eski Turso base64 görselleri (`?kind=place|review|receipt`) için korunur.
- **R2 ortam değişkeni güvenliği:** `getCustomMediaBaseUrl()` ve `normalizeMediaBaseUrl()` fonksiyonları `*.r2.dev`, `www.gurmelog.com`, `gurmelog.com` ve `/api/image` yollarını reddederek trafiğin yanlışlıkla Vercel API'ye dönmesini engeller.
- **Harici domain kapsamı:** `extractR2ObjectKey` / `extractPublicR2Key`, eski `/api/image?r2=places%2F...` URL'lerini yalnızca `gurmelog.com`, `www.gurmelog.com`, `*.vercel.app`, `*.run.app` (ve istemcide `window.location.origin`) üzerinden ve yalnızca `places/...` anahtarları için dönüştürür.
- **Cloudflare Workers analizi:** Mevcut uygulama kodu Vercel'den Cloudflare Workers'a taşınabilir durumda (tam analiz yapıldı, henüz hiçbir Workers dosyası eklenmedi). `server.ts` yalnızca yerel/dev ortamı içindir.
- **GIS iframe boyutlandırma kararı:** Google Identity Services `iframe`'ine `overflow-hidden` veya `max-width: 100% !important` uygulanmaz; `overflow: visible` + `max-width: none !important` korunur ve `compact` buton genişliği dar fallback buton kapsayıcısından değil `window.innerWidth`'ten (`220px–280px`) hesaplanır.
- **Yeni Vercel endpoint açmamak:** Eksik telefon işlemleri Hobby plan fonksiyon limitini korumak için mevcut `/api/admin` altına `?fn=phones` olarak eklendi.
- **Google Places maliyet koruması (fail-closed):** Enterprise SKU'lar için 1.000/ay ücretsiz sınırın altında **950/ay** güvenli limit seçildi; `api_monthly_usage` tablosu `schema_version` yükseltmeden tembel oluşturulur. Sayaç erişilemezse veya limit dolarsa ücret riskine karşı çağrı kesilir ve ücretsiz kaynaklara düşülür. `403`/`429`/5xx/ağ hatalarında rezerve kota iade edilir.
- **Telefon eşleştirme güvenliği:** Koordinatlı kayıtlarda mahalle adı Google adresinde eksik olsa bile **450 m** yakınlıktaki isim eşleşmesi kabul edilir; kayıt sırasında SQL `WHERE TRIM(COALESCE(phone, '')) = ''` ile mevcut dolu telefonlar korunur.
- **Ücretsiz fallback önceliği:** Google Places kapalı/Billing yok/kota dolu olduğunda tarama durdurulmaz; Google Maps HTML + OpenStreetMap Overpass (`220 m`) + Nominatim denenir.

---

## 10. Son Yapılan Değişiklikler

**Son tamamlanan işlem (Eksik Telefonlar paneli + aylık Google Places kota koruması):**
- **Yeni:** `src/components/MissingPhonesPanel.tsx` (tarama, tekli **Bul**, ücretsiz mod, canlı `Aylık Kota` göstergesi, **Ara** linki, toplu kayıt).
- **Değiştirilen:**
  - `server/turso.ts` (`api_monthly_usage` tablosu, `reserveGooglePlacesQuota`, `releaseGooglePlacesQuota`, `getGooglePlacesMonthlyQuotaStatus`).
  - `server/externalResolvers.ts` (`lookupPhoneForPlaceRecord`, `lookupPhoneWithOverpass`, `isPhoneLookupCandidateMatch`, tüm Google Places çağrılarında kota kontrolü).
  - `server/apiHandlers.ts` (`handleAdminPhones`, `skipGooglePlaces` ve `googlePlacesQuota` dönüşü).
  - `server/placesRepo.ts` (`MissingPhonePlaceDto`, `listPlacesMissingPhone`, `applyMissingPhonesBatch`).
  - `src/lib/tursoService.ts` (eksik telefon tipleri ve `fetchMissingPhonePlaces`, `lookupMissingPhonesBatch`, `applyMissingPhones`).
  - `src/components/EditSuggestionsModal.tsx` (`Öneriler` | `Eksik Telefonlar` sekme yapısı).
  - `src/App.tsx` (`onPhonesUpdated` ile `allPlaces` ve `detailPlace` anlık güncellemesi).
  - `.env.example` (`GOOGLE_PLACES_MONTHLY_LIMIT="950"` dokümantasyonu).
- **Salt okunur kontrol:** Firebase Blaze bildirimi incelendi; canlıda Firestore/Storage/Functions kullanılmadığı doğrulandı.

**Önceki oturum değişiklikleri:**
- Masaüstü GIS butonu düzeltmesi: `src/components/GoogleSignInButton.tsx`, `src/index.css`, `src/App.tsx`.
- R2 optimizasyonu: `server/blobStorage.ts`, `server/apiHandlers.ts`, `server/placesRepo.ts`, `src/lib/imageUtils.ts`.

**Doğrulama:** Son kod değişiklikleri sonrası `compile_applet` (`vite build` + `esbuild`) ve `lint_applet` (`tsc --noEmit`) hatasız geçti.

---

## 11. Devam Eden Geliştirmeler ve Sonraki Adımlar

**Bir sonraki oturumda yapılacak ilk iş:**
- Google Cloud Console'da `SearchNearbyRequest per day` limitini `950` → **`30`**'a indirip `$1`–`$5` bütçe uyarısı ekledikten sonra güncel kodu Vercel'e deploy etmek; **Admin → Eksik Telefonlar** sekmesinde tek satır **Bul** testi yapıp **121 eksik kaydın** tarama ve kaydını tamamlamak, ardından `SearchTextRequest per day` limitini `150` → **`30`**'a çekmek.

**Diğer bekleyen işler:**
1. Canlı doğrulama: `Aylık Kota: X / 950` sayacının arttığını, `media.gurmelog.com` görsel URL'lerinin `200` döndüğünü (eski `/api/image?r2=...` `301`), masaüstü GIS butonunun kesilmediğini ve Vercel Fast Origin Transfer düşüşünü kontrol etmek.
2. Opsiyonel Cloudflare Workers geçişi: Kullanıcı isterse ayrı bir branch veya AI Studio Remix kopyası üzerinde (`wrangler.jsonc`, `worker/index.ts`, `public/_headers`, `server/firebaseAuth.ts` `fs` temizliği, `server/blobStorage.ts` `@vercel/blob` ayrımı, `server/httpUtils.ts` Web `Request`/`Response` uyumu) paralel test ortamı kurulabilir.
