# Gurme Log — Lezzet & Mekan Rehberim

Gidilen ve gidilecek restoran, esnaf lokantası, kafe ve işletmeleri konumları, ürün çeşitleri, fotoğrafları ve kullanıcı yorumlarıyla kaydedip puanlayabileceğiniz mobil öncelikli **Progressive Web App (PWA)** rehber uygulaması.

---

## Özellikler

- **Üçlü Görünüm Modu:**
  - **Kart Görünümü:** Fotoğraflı mekan kartları, durum damgaları (`GİTTİM`, `GİDİLECEK`, `KEŞFET`), puan, fiyat seviyesi ve hızlı aksiyonlar.
  - **Liste Görünümü:** Kompakt, yoğun bilgi sunan mobil ve masaüstü uyumlu liste satırları.
  - **Harita Görünümü:** Google Maps (ve yedek MapLibre / Leaflet) altyapısı ile durum bazlı renkli pinler (`Favori`, `Gidilecek`, `Gidildi`, `Keşfet`), kümeleme ve konuma göre yakınlık sıralaması.
- **Akıllı Mekan Ekleme & Bağlantı Çözümleme:**
  - Google Maps kısa/uzun linklerinden otomatik koordinat, adres ve mekan adı çıkarma.
  - Instagram ve sosyal medya bağlantılarından otomatik mekan bilgisi ve görsel yakalama.
  - Yapay zeka destekli otomatik mekan profili doldurma.
- **Kişisel ve Topluluk Deneyimi:**
  - Firebase Authentication (Google ile Giriş ve E-posta/Şifre).
  - Mekan değerlendirme (yıldız puanı, fiyat/performans seviyesi, yorum, adisyon/mekan fotoğrafı).
  - Çoklu kullanıcı yorumları, yorum beğenme, favori listesi ve *Gideceklerim* listesi.
- **PWA & Mobil Uyumluluk:**
  - Ana ekrana yüklenebilir yapı (`vite-plugin-pwa`), çevrimdışı varlık önbellekleme.
  - Web Share Target desteği ile harita/sosyal medya uygulamalarından doğrudan mekan paylaşımı.
  - Aydınlık ve karanlık tema desteği.

---

## Teknoloji Yığını

| Katman | Teknoloji |
| :--- | :--- |
| **Arayüz** | React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons, Motion |
| **Harita** | Google Maps (`@vis.gl/react-google-maps`), MapLibre GL, Leaflet |
| **Kimlik Doğrulama** | Firebase Authentication |
| **Veritabanı** | Turso (`@libsql/client` / SQLite Edge) |
| **Medya Depolama** | Vercel Blob (`@vercel/blob`) |
| **Sunucu & API** | Express.js + Vercel Serverless Functions (`/api/*`) |
| **PWA** | `vite-plugin-pwa` (Workbox) |

---

## Proje Yapısı

```text
├── api/                  # Vercel serverless endpoint giriş noktaları
├── public/               # Statik ikonlar, PWA görselleri ve manifest varlıkları
├── server/               # Backend iş mantığı, Turso repository, Blob & link çözümleyiciler
├── src/
│   ├── assets/           # Paketlenen uygulama içi görseller ve durum damgaları
│   ├── components/       # UI bileşenleri (PlaceCard, PlaceMapView, modallar vb.)
│   ├── lib/              # API istemcileri, harita/link yardımcıları ve depolama katmanı
│   └── types/            # Ortak TypeScript tipleri
├── server.ts             # Express + Vite geliştirme/sunucu giriş noktası
├── vercel.json           # Vercel başlık ve rewrite yapılandırması
└── vite.config.ts        # Vite ve PWA yapılandırması
```

---

## Kurulum

### Gereksinimler

- **Node.js** 20+
- **npm**
- Turso veritabanı, Vercel Blob store, Firebase projesi ve Google Maps API anahtarı

### 1. Depoyu Klonlayın ve Bağımlılıkları Yükleyin

```bash
git clone <repo-url>
cd <repo-klasoru>
npm install
```

### 2. Ortam Değişkenlerini Ayarlayın

`.env.example` dosyasını `.env` olarak kopyalayıp kendi anahtarlarınızı girin:

```bash
cp .env.example .env
```

| Değişken | Açıklama |
| :--- | :--- |
| `TURSO_DATABASE_URL` | Turso libSQL veritabanı bağlantı adresi |
| `TURSO_AUTH_TOKEN` | Turso erişim anahtarı |
| `BLOB_READ_WRITE_TOKEN` | Fotoğraf yüklemeleri için Vercel Blob token |
| `GOOGLE_MAPS_API_KEY` | Sunucu tarafı konum/adres çözümleme anahtarı |
| `VITE_GOOGLE_MAPS_API_KEY` | İstemci tarafı Google Maps harita anahtarı |
| `GEMINI_API_KEY` | Otomatik mekan bilgisi doldurma için Gemini API anahtarı |
| `ADMIN_UIDS` | Yönetici yetkisine sahip Firebase UID listesi (virgülle ayrılmış) |
| `ADMIN_EMAILS` | Yönetici yetkisine sahip e-posta adresleri (virgülle ayrılmış) |
| `APP_URL` | Uygulamanın yayınlandığı temel URL |

### 3. Geliştirme Sunucusunu Başlatın

```bash
npm run dev
```

Uygulama varsayılan olarak `http://localhost:3000` adresinde çalışır.

---

## Kullanılabilir Komutlar

| Komut | Açıklama |
| :--- | :--- |
| `npm run dev` | Express API ve Vite geliştirme sunucusunu başlatır |
| `npm run build` | Üretim için istemciyi (`dist/`) ve sunucu modüllerini derler |
| `npm run lint` | TypeScript tip denetimini (`tsc --noEmit`) çalıştırır |
| `npm start` | Derlenmiş uygulamayı Node.js ile başlatır |

---

## Vercel'e Yayınlama

1. Projeyi GitHub üzerinden Vercel'e bağlayın.
2. **Environment Variables** bölümüne `.env.example` içindeki tüm gerekli değişkenleri ekleyin.
3. Build komutu olarak `npm run build`, çıktı klasörü olarak `dist` kullanın (`vercel.json` içindeki API ve SPA yönlendirmeleri otomatik uygulanır).
