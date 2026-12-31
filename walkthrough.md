# Security Summary

Comprehensive security audit, Google Maps & "Mekân Ekleme" (Place Addition) root-cause repair, and production readiness review for **GurmeLog** (`https://www.gurmelog.com`).

## 1. Audited Findings & Remediation

### [CRITICAL] Unauthenticated/Non-Admin Privilege Escalation on `POST /api/migrate`
- **Risk**: Previously checked only `requireVerifiedActor(req)` without `actor.isAdmin`, unlike `GET /api/migrate`, potentially allowing non-admin authenticated users to trigger server-side legacy migration routines.
- **Fix**: Enforced `if (!actor.isAdmin) throw new HttpError(403, ...)` on `POST /api/migrate` in `server/apiHandlers.ts`, matching `GET /api/migrate`. Also gated legacy migration triggers/UI behind `actor?.isAdmin` in `src/App.tsx`.

### [HIGH] Non-Admin Mass Catalog Overwrite & Upload Quota Bypass on `POST /api/backup`
- **Risk**: `POST /api/backup` lacked an `actor.isAdmin` check and array size bounds, enabling any verified user to overwrite/import arbitrary place & review records (`id` spoofing, bulk DB spam, and bypassing daily `/api/upload` quotas).
- **Fix**: Enforced `if (!actor.isAdmin)` (`403 Forbidden`) on `POST /api/backup` in `server/apiHandlers.ts`, bounded `importBackupData` in `server/placesRepo.ts` to max `250` places and `1000` reviews per call for defense-in-depth, and hid backup/import controls from non-admin users in `src/App.tsx`.

### [HIGH] Unauthenticated Access to Paid Google Places / Gemini Search Endpoints
- **Risk**: `/api/resolve?fn=autofill`, `/api/resolve?fn=nearby`, `/api/resolve?fn=places-guard`, and Google Places enrichment inside `/api/resolve?fn=maps` could be invoked anonymously without Firebase ID tokens, allowing external callers to exhaust paid Google Places / Gemini quotas or trigger cooldowns.
- **Fix**:
  - Enforced `requireVerifiedActor(req)` (`401 Unauthorized` when missing/unverified) on `fn=autofill`, `fn=nearby`, and `fn=places-guard` in `server/externalResolvers.ts`.
  - Gated paid `searchPlacesWithGooglePlacesApi` enrichment inside `fn=maps` behind `optionalVerifiedActor(req)` (anonymous callers still receive free redirect/HTML/OSM parsing without consuming paid Google Places quota).
  - Updated `src/lib/placeAutoFill.ts`, `src/lib/googleMapsGuard.ts`, and `src/lib/mapsLink.ts` to send `Authorization: Bearer <idToken>` from `auth.currentUser`.

### [MEDIUM] Rate-Limit IP Spoofing & Implicit Redirect Following on Photo Fetches
- **Risk**:
  1. `extractCallerKey` in `server/apiGuard.ts` trusted client-spoofable `x-forwarded-for` first, allowing rate-limit/burst-guard bypass.
  2. `fetchAndEncodeGooglePhotoUrl` in `server/externalResolvers.ts` used `redirect: 'follow'` implicitly, risking redirect-based SSRF onto non-whitelisted hosts or SVG payloads.
- **Fix**:
  1. Updated `extractCallerKey` to prioritize `actorUid` -> trusted edge headers (`x-vercel-forwarded-for`, `cf-connecting-ip`, `x-real-ip`) -> `req.socket?.remoteAddress` -> right-most `x-forwarded-for` edge entry.
  2. Replaced `redirect: 'follow'` with an explicit `redirect: 'manual'` loop (max 3 hops) validating `https:`, `isAllowedGooglePhotoHost(...)`, and non-SVG MIME content on every hop.

### [LOW / Dependency Hygiene] `npm audit --omit=dev` Classification
- `package.json` lists build-time packages (`vite`, `vite-plugin-pwa`, `eslint`, `@tailwindcss/vite`, `@vitejs/plugin-react`, `@firebase/eslint-plugin-security-rules`) inside `"dependencies"` rather than `"devDependencies"` so Vercel/CI builds succeed consistently.
- Consequently, `npm audit --omit=dev` flags build-only advisories; pure runtime production dependencies have minimal exposure (`ws` subpath under `@libsql/hrana-client` / `@google/genai`, and unused `@grpc/grpc-js` subpath under `firebase` client SDK). Build dependencies were intentionally left intact to preserve Vercel production build stability.

---

## 2. Google Maps API & "Mekân Ekleme" Root-Cause Fixes

1. **Short Google Maps URLs (`maps.app.goo.gl`, `share.google`) in Smart Lookup**:
   - `handleAutofillPlace` in `server/externalResolvers.ts` now unwraps short Maps links server-side via `unwrapGoogleMapsUrlQuick` (`redirect: 'manual'`, SSRF-safe host checks) before querying Google Places or OpenStreetMap Nominatim, extracting `textQuery`, `effectiveLocationHint`, and pin coordinates as `locationBias`.
2. **Invalid Gemini Fallback Model & Referrer-Restricted Key Cooldown Poisoning**:
   - Replaced invalid `'gemini-3.1-flash-lite'` with `'gemini-3.5-flash-lite'` in `server/externalResolvers.ts`.
   - Stopped fallback to HTTP-referrer-restricted `VITE_GOOGLE_MAPS_API_KEY` from poisoning server-wide `googlePlacesCooldownUntil` or returning false `502` errors when `GOOGLE_MAPS_API_KEY` is missing or quota-limited.
3. **Manual Search Aborted by Background Maps-Link Effect**:
   - Added `activeManualLookupRef` in `src/components/AddPlaceModal.tsx` so background `useEffect([mapsInput])` resolution never aborts user-initiated `manual: true` lookups.
4. **Map Picker Timeout, Missing Phone Field, Quick Wishlist Errors & Preview Photo Fallback**:
   - Extended `MapLocationPicker.tsx` slow-network fallback timeout from `4.5s` to `10s`, requested `nationalPhoneNumber` in `PLACE_SEARCH_FIELDS`, preserved `phone`/`rating`/`userRatingCount` in `stripPreviewOnlyFields`, and added the missing `normalizePhoneDisplay` import.
   - Surfaced duplicate/error notices cleanly inside `map_picker` mode in `AddPlaceModal.tsx` instead of failing silently.
   - Guarded `autoFilledPhotoRef.current` uploads in `handleSubmit` so unconfigured storage (`503`) drops only the preview photo instead of blocking `createPlace` (while user-uploaded photos remain strict).

---

## PoC Verification

All verification checks were executed after the final code changes with `.gmp_cache/` removed:

1. **TypeScript & Production Bundle Verification**:
   - `compile_applet` (`vite build && esbuild server/*.ts --outdir=server --format=esm --platform=node`): **Passed** (0 errors; client bundle and compiled `server/*.js` artifacts synchronized).
   - `lint_applet` (`tsc --noEmit`): **Passed** (0 errors).

2. **Automated Security & RBAC PoC Script (`npx tsx -e ...`)**:
   - Confirmed `.gmp_cache` directory does not exist (`existsSync('.gmp_cache') === false`).
   - Verified `extractCallerKey` ignores spoofed `x-forwarded-for` headers when `actorUid` or `x-vercel-forwarded-for` is present (`uid:user-123`, `ip:203.0.113.10`), and uses the right-most edge entry (`ip:198.51.100.77`) otherwise.
   - Verified unauthenticated `POST /api/migrate` and `POST /api/backup` calls fail immediately with `401`.
   - Verified unauthenticated calls to `POST /api/resolve?fn=autofill`, `GET /api/resolve?fn=nearby`, and `POST /api/resolve?fn=places-guard` fail immediately with `401` before reaching paid APIs.
   - Script output: `POC_VERIFICATION_OK`.
