# Performance Optimizations & Project Improvements

A prioritized list of simple performance optimizations, bug fixes, and nice-to-have improvements identified across `pocket-climb`.

---

## 1. High-Impact Performance Optimizations

### Backend Database & Query Optimizations

- **Batch ancestor lookups in `getAreasMapByUuids`** (`pb_hooks/pages/utils/pocket.js`)
  - **Current**: `buildAreaBreadcrumbs` calls `getAreasMapByUuids(ancestors)`, which loops over `uuids` and issues an individual `getAreaByUuid(u)` (`$app.findFirstRecordByFilter`) query for each ancestor. An area or climb with 5–7 ancestors runs 5–7 separate SQLite queries on every uncached render.
  - **Fix**: Query all `ancestors` in a single `$app.findRecordsByFilter` call using `(openbetaUuid = {:u0} || openbetaUuid = {:u1} ...) && isDeleted = false` (matching the batching pattern already used in `getClimbMediaByClimbIds`).

- **Skip unused `COUNT(*)` queries during search and RSS** (`pb_hooks/pages/utils/pocket.js`, `pb_hooks/pages/utils/common.js`, `pb_hooks/pages/rss.xml/index.ejs`)
  - **Current**: `getAreas` and `getClimbs` always execute a second `COUNT(*)` query with `LIKE '%...%'` filters. However, `searchDirectoryItems` (hit on every `/api/search` keystroke) and `rss.xml` only read `.items` and ignore `totalItems`/`totalPages`.
  - **Fix**: Add an optional `{ skipCount: true }` parameter to `getAreas` and `getClimbs` and pass it from `searchDirectoryItems` and `rss.xml` to avoid two extra full-table `LIKE` scans per search.

- **Avoid loading all directory area records inside `searchDirectoryItems`** (`pb_hooks/pages/utils/common.js`)
  - **Current**: `searchDirectoryItems` calls `getHomepageDirectoryAreas()` on every search request just to build a `Set` of root/state `openbetaUuid`s (`shownUuids`) to exclude from crag results. When called from `prepareHomepageDirectoryViewData`, `getHomepageDirectoryAreas()` was already executed earlier in the same function.
  - **Fix**: Pass `shownUuids` (or `directoryRecords`) into `searchDirectoryItems` from `prepareHomepageDirectoryViewData`, and for `/api/search`, cache `shownUuids` or query only the `openbetaUuid` column via `$app.db().select("openbetaUuid")`.

- **Combine `areas` `COUNT(*)` queries in `getDatabaseCatalogStats`** (`pb_hooks/pages/utils/pocket.js`)
  - **Current**: 4 of the 7 `COUNT(*)` queries scan `areas` separately (`totalCountries`, `totalStates`, `totalAreas`, `totalDestinations`).
  - **Fix**: Combine them into a single SQLite query using `SUM(CASE WHEN ... THEN 1 ELSE 0 END)`.

- **Select only `id, name, updated` for sitemaps** (`pb_hooks/pages/utils/pocket.js`, `pb_hooks/pages/_private/sitemap-content.ejs`)
  - **Current**: `getAllActiveAreas()` loads every active `areas` record with all columns (including large `description`, `content`, `metadata`, and `polygon` JSON fields) into memory, even though `sitemap-content.ejs` only reads `id`, `name`, and `updated`.
  - **Fix**: Add a lightweight query (e.g. `getSitemapAreas()`) using `$app.db().select("id", "name", "updated").from("areas").where($dbx.exp("isDeleted = 0"))`, and optionally cache the rendered XML string for a few minutes.

### Backend In-Memory Caching

- **Cache `getHomepageSettingsMap()`** (`pb_hooks/pages/utils/pocket.js`, `pb_hooks/pages/+middleware.js`)
  - **Current**: `+middleware.js` calls `prepareSiteAndHeroViewData()` → `getHomepageSettingsMap()` on **every** HTTP request. Unlike `_areaDetailViewCache` and `_climbDetailViewCache`, `getHomepageSettingsMap()` has no TTL cache and queries `admin_settings` on every request.
  - **Fix**: Add a 60–120s in-memory TTL cache to `getHomepageSettingsMap()` (and optionally `getAdminSetting()`).

- **Cache unfiltered homepage directory data** (`pb_hooks/pages/utils/common.js`)
  - **Current**: On `/` without a search query, `prepareHomepageDirectoryViewData` runs ~12 DB queries (`getHomepageDirectoryAreas`, 7 `COUNT(*)` queries in `getDatabaseCatalogStats`, and 3 queries in `getLatestSyncedMedia`) and rebuilds the country/state tree on every visit.
  - **Fix**: Cache the unfiltered base directory payload (`allInternationalCountries`, `allUsa`, `stats`, `latestPhotos`, `quickNavLinks`) for 60–120s.

### Frontend & Asset Delivery

- **Defer Vue, Vue Router, and island scripts** (`pb_hooks/pages/(navbarLayout)/+layout.ejs`, `pb_hooks/pages/_private/*.ejs`)
  - **Current**: `vue.global.prod.js`, `vue-router.global.prod.js`, and `app-router.js` are loaded as synchronous, render-blocking `<script>` tags in `<head>` on every page (including static pages like `/faq`, `/privacy`, and `/terms`).
  - **Fix**: Add `defer` to these `<script>` tags and to the island `<script>` tags in the body so execution order is preserved without blocking HTML parsing or First Contentful Paint. Keep `/js/site-init.js` synchronous in `<head>` so theme restoration continues to prevent FOUC.

- **Remove `/og-image.png` from Service Worker precache** (`pb_public/sw.js`)
  - **Current**: `PRECACHE_ASSETS` downloads `/og-image.png` during Service Worker installation, even though it is only used for social/OpenGraph previews and never rendered in the app UI.
  - **Fix**: Remove `/og-image.png` from `PRECACHE_ASSETS`.

- **Deduplicate embedded climb JSON on Area pages** (`pb_hooks/pages/_private/area-climbs-island.ejs`, `pb_hooks/pages/_private/climb-media-modals.ejs`)
  - **Current**: Area pages serialize climb names and media arrays twice—once in `#area-climbs-island-data` (`minimalClimbs`) and immediately again in `#climb-media-state` (`serializedClimbMediaMap`).
  - **Fix**: Share a single JSON payload or omit redundant fields from `#climb-media-state`.

---

## 2. Obvious Fixes & Correctness Improvements

- **User-specific fields leaked in `_areaDetailViewCache` and `_climbDetailViewCache`** (`pb_hooks/pages/utils/common.js`)
  - **Current**: `prepareAreaDetailViewData` and `prepareClimbDetailViewData` cache `isAuthenticated`, `imgurClientId`, and `media` (which includes per-user `canDelete`) keyed only by `lookupKey` / `id`. If an authenticated user warms the cache, an anonymous visitor within the 120s TTL receives `isAuthenticated: true` and the authenticated user's `canDelete` flags (and vice versa).
  - **Fix**: Cache only the user-agnostic area/climb data, and compute `isAuthenticated`, `imgurClientId`, and `canDelete` per request outside the cache.

- **Clear client-side `app-router.js` `pageCache` on auth state changes** (`pb_public/js/app-router.js`)
  - **Current**: `pageCache` caches fetched HTML for 3 minutes (`PAGE_CACHE_TTL_MS`). Logging in or logging out can serve stale pre-auth or post-auth HTML when navigating back to previously visited pages.
  - **Fix**: Clear `pageCache` on `/login` and `/logout` navigations or expose a `window.appRouterClearCache()` helper called after auth state changes.

- **Remove `route`-level duplicate error/sitemap files if unused** (`pb_hooks/pages/`)
  - **Current**: Both `sitemap-index.xml/index.ejs` and `sitemap_index.xml/index.ejs` exist, as well as multiple 404 templates (`pagenotfound.ejs`, `(navbarLayout)/pagenotfound.ejs`, `notfound/index.ejs`, `_private/pagenotfound.ejs`).
  - **Fix**: Audit and consolidate any redundant templates/routes or replace duplicates with shared includes/redirects.

---

## 3. Nice-to-Haves & Developer Experience

- **Tighten Content Security Policy (CSP)** (`pb_hooks/pages/(navbarLayout)/+layout.ejs`)
  - `https://cdnjs.cloudflare.com` is whitelisted in `script-src`, `style-src`, and `font-src`, but no `cdnjs` assets appear to be loaded in the project. Removing unused origins keeps the CSP minimal.

- **Clean up unused static media in `pb_public/`** (`pb_public/`)
  - `background.jpg` and `background.webp` are present in `pb_public/` without any references in `pb_hooks/` or `pb_public/`. `og-image.webp` also exists alongside `og-image.png` (which is used for OG tags). Removing unused assets reduces repository and deployment size.

- **Split large utility modules** (`pb_hooks/pages/utils/common.js`, `pb_hooks/pages/utils/pocket.js`)
  - `common.js` (~1,900 lines) and `pocket.js` (~2,040 lines) bundle view-model builders, caching, OpenBeta GraphQL sync, Imgur sync, and DB queries in two large files. Extracting domain-focused modules (e.g., `openbeta-sync.js`, `directory-view.js`, `detail-view.js`)—similar to how `auth-queries.js`, `analytics.js`, `markdown.js`, `media.js`, and `sync-logs.js` were already extracted—would make maintenance and unit testing easier.

- **Invalidate caches automatically after sync** (`pb_hooks/main.pb.js`, `pb_hooks/pages/utils/common.js`)
  - When `/api/sync`, `/api/cron/sync`, or `/api/openbeta/update-climbs` finishes updating records, clearing `_areaDetailViewCache`, `_climbDetailViewCache`, and any new homepage/settings caches ensures fresh data is served immediately without waiting for TTL expiry.
