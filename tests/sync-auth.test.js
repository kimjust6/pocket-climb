const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadMainHooks(cronSecret = '', pocketMocks = {}) {
    const hooksDir = path.resolve(__dirname, '../pb_hooks');
    const source = fs.readFileSync(path.join(hooksDir, 'main.pb.js'), 'utf8');

    const routes = [];
    const customRequire = (id) => {
        if (id.endsWith('/pages/utils/common.js')) {
            return {
                getAdminSetting: () => cronSecret,
                getImgurClientId: () => '',
            };
        }
        if (id.endsWith('/pages/utils/pocket.js')) {
            return {
                updateClimbsFromOpenBeta: () => ({ status: 'success', areasProcessed: 0, climbsUpdated: 0, pitchesUpdated: 0, requestsMade: 0 }),
                getLastClimbsSyncStats: () => null,
                syncPendingMediaToImgur: () => ({ uploaded: 0, remaining: 0 }),
                createSyncLogRecord: () => ({ id: 'log-1' }),
                getRecentSyncLogs: () => [],
                getLatestSyncLog: () => null,
                ...pocketMocks,
            };
        }
        return require(id);
    };

    const sandbox = {
        __hooks: hooksDir,
        require: customRequire,
        process: { env: cronSecret ? { CRON_SECRET: cronSecret } : {} },
        routerUse: () => {},
        routerAdd: (method, routePath, handler) => {
            routes.push({ method, routePath, handler });
        },
        onRecordAfterCreateSuccess: () => {},
        $app: {
            logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
        },
        URLSearchParams,
    };

    vm.runInNewContext(source, sandbox, { filename: 'main.pb.js' });
    return { routes, isAuthorizedSyncRequest: sandbox.isAuthorizedSyncRequest };
}

function makeEvent({ auth = null, headers = {}, query = {}, body = {} } = {}) {
    let statusCode = null;
    let jsonPayload = null;
    return {
        auth,
        request: {
            headers: {
                get: (name) => headers[name] || headers[name.toLowerCase()] || '',
            },
        },
        requestInfo: () => ({ query, body }),
        json: (code, payload) => {
            statusCode = code;
            jsonPayload = payload;
            return { statusCode, jsonPayload };
        },
        getResponse: () => ({ statusCode, jsonPayload }),
    };
}

test('sync endpoints reject unauthenticated requests even when CRON_SECRET is unset', () => {
    const { routes } = loadMainHooks('');
    const syncPaths = ['/api/openbeta/update-climbs', '/api/climbs/update', '/api/sync', '/api/sync/climbs', '/api/sync/media', '/api/cron/sync'];

    for (const p of syncPaths) {
        const route = routes.find((r) => r.method === 'POST' && r.routePath === p);
        assert.ok(route, `Expected POST ${p} route to be registered`);

        const event = makeEvent();
        const res = route.handler(event);
        assert.equal(res.statusCode, 401);
        assert.equal(res.jsonPayload.status, 'unauthorized');
    }
});

test('isAuthorizedSyncRequest accepts valid CRON_SECRET or superuser auth and rejects invalid tokens', () => {
    const { isAuthorizedSyncRequest } = require('../pb_hooks/pages/utils/sync-auth.js');

    assert.equal(
        isAuthorizedSyncRequest(makeEvent({ headers: { Authorization: 'Bearer top-secret-123' } }), () => undefined, () => 'top-secret-123'),
        true
    );
    assert.equal(
        isAuthorizedSyncRequest(makeEvent(), (k) => (k === 'token' ? 'top-secret-123' : undefined), () => 'top-secret-123'),
        true
    );
    assert.equal(
        isAuthorizedSyncRequest(makeEvent({ auth: { isSuperuser: () => true } }), () => undefined, () => 'top-secret-123'),
        true
    );
    assert.equal(
        isAuthorizedSyncRequest(makeEvent({ headers: { Authorization: 'Bearer wrong' } }), () => undefined, () => 'top-secret-123'),
        false
    );
});

test('/api/sync response includes itemsSynced and summary metadata', () => {
    const { routes } = loadMainHooks('top-secret-123', {
        updateClimbsFromOpenBeta: () => ({
            status: 'success',
            message: 'Synced',
            mode: 'areas',
            dryRun: false,
            totalAreas: 10,
            areasProcessed: 4,
            climbsUpdated: 12,
            pitchesUpdated: 15,
            requestsMade: 2,
            hasMore: true,
            nextOffset: 4,
            timedOut: false,
            durationSeconds: 1.5,
            failedBatches: [{ offset: 2, count: 2, error: 'timeout' }],
        }),
        syncPendingMediaToImgur: () => ({
            uploaded: 3,
            remaining: 7,
            attempted: 4,
            timedOut: false,
            durationMs: 250,
            durationSeconds: 0.25,
            errors: ['media_1: 429 rate limited'],
        }),
        createSyncLogRecord: () => ({ id: 'sync_123' }),
    });

    const route = routes.find((r) => r.method === 'POST' && r.routePath === '/api/sync');
    assert.ok(route);

    const res = route.handler(
        makeEvent({
            headers: { Authorization: 'Bearer top-secret-123', 'User-Agent': 'cron-runner/1.0' },
            query: { syncMedia: 'true' },
        })
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.jsonPayload.ok, true);
    assert.equal(res.jsonPayload.itemsSynced, 34);
    assert.equal(res.jsonPayload.itemsNotSynced, 13);
    assert.equal(res.jsonPayload.itemsFailed, 3);
    assert.equal(res.jsonPayload.imagesSynced, 3);
    assert.equal(res.jsonPayload.imagesRemaining, 7);
    assert.equal(res.jsonPayload.imagesFailed, 1);
    assert.equal(typeof res.jsonPayload.durationSeconds, 'number');
    assert.equal(typeof res.jsonPayload.durationMs, 'number');
    assert.equal(res.jsonPayload.triggeredBy, 'cron');
    assert.equal(res.jsonPayload.syncLogId, 'sync_123');
    assert.deepEqual(JSON.parse(JSON.stringify(res.jsonPayload.metrics)), {
        durationSeconds: res.jsonPayload.durationSeconds,
        durationMs: res.jsonPayload.durationMs,
        climbsDurationSeconds: 1.5,
        mediaDurationSeconds: 0.25,
        timeoutSeconds: 55,
        timedOut: false,
        areasProcessed: 4,
        totalAreas: 10,
        areasRemaining: 6,
        climbsUpdated: 12,
        climbsSkipped: 0,
        pitchesUpdated: 15,
        requestsMade: 2,
        failedBatchesCount: 1,
        imagesSynced: 3,
        imagesRemaining: 7,
        imagesFailed: 1,
        mediaSyncEnabled: true,
        mediaLimit: 10,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(res.jsonPayload.summary)), {
        itemsSynced: 34,
        itemsNotSynced: 13,
        itemsFailed: 3,
        areasProcessed: 4,
        totalAreas: 10,
        areasRemaining: 6,
        climbsUpdated: 12,
        climbsSkipped: 0,
        pitchesUpdated: 15,
        mediaUploaded: 3,
        mediaRemaining: 7,
        imagesSynced: 3,
        imagesRemaining: 7,
        imagesFailed: 1,
        requestsMade: 2,
        failedBatchesCount: 1,
        durationSeconds: res.jsonPayload.durationSeconds,
        durationMs: res.jsonPayload.durationMs,
        climbsDurationSeconds: 1.5,
        mediaDurationSeconds: 0.25,
        timedOut: false,
        hasMore: true,
        nextOffset: 4,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(res.jsonPayload.notSynced)), {
        count: 13,
        areasRemaining: 6,
        mediaRemaining: 7,
        hasMore: true,
        nextOffset: 4,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(res.jsonPayload.failed)), {
        count: 3,
        areasCount: 2,
        batchesCount: 1,
        batches: [{ offset: 2, count: 2, error: 'timeout' }],
        mediaCount: 1,
        mediaErrors: ['media_1: 429 rate limited'],
        mediaError: null,
    });
});

test('sortLeafAreasForSync orders oldest unsynced areas first, then oldest-synced to newest-synced', () => {
    globalThis.__hooks = path.resolve(__dirname, '../pb_hooks');
    const { sortLeafAreasForSync } = require('../pb_hooks/pages/utils/pocket.js');

    const makeRec = (data) => ({
        getString: (k) => (data[k] === undefined || data[k] === null ? '' : String(data[k])),
        get: (k) => data[k],
    });

    const areas = [
        makeRec({
            openbetaUuid: 'synced-new',
            name: 'Alpha Synced New',
            created: '2025-01-01 00:00:00.000Z',
            updated: '2026-12-10 00:00:00.000Z',
            totalClimbs: 5,
        }),
        makeRec({
            openbetaUuid: 'unsynced-newer',
            name: 'Beta Unsynced Newer',
            created: '2025-03-01 00:00:00.000Z',
            updated: '2025-03-01 00:00:00.000Z',
            totalClimbs: 3,
        }),
        makeRec({
            openbetaUuid: 'synced-old',
            name: 'Gamma Synced Old',
            created: '2025-01-02 00:00:00.000Z',
            updated: '2026-01-01 00:00:00.000Z',
            totalClimbs: 4,
        }),
        makeRec({
            openbetaUuid: 'unsynced-oldest',
            name: 'Delta Unsynced Oldest',
            created: '2025-01-05 00:00:00.000Z',
            updated: '2025-01-05 00:00:00.000Z',
            totalClimbs: 2,
        }),
        makeRec({
            openbetaUuid: 'unsynced-updated-meta',
            name: 'Epsilon Unsynced Updated Meta',
            created: '2025-02-01 00:00:00.000Z',
            updated: '2026-12-09 00:00:00.000Z',
            totalClimbs: 8,
        }),
        makeRec({
            openbetaUuid: 'synced-empty',
            name: 'Zeta Synced Empty',
            created: '2025-01-03 00:00:00.000Z',
            updated: '2026-06-01 00:00:00.000Z',
            totalClimbs: 0,
        }),
    ];

    const climbStats = {
        'synced-new': { count: 5, lastUpdated: '2026-12-10 00:00:00.000Z' },
        'synced-old': { count: 4, lastUpdated: '2026-01-01 00:00:00.000Z' },
    };

    const sortedUuids = sortLeafAreasForSync(areas, climbStats).map((r) => r.getString('openbetaUuid'));
    assert.deepEqual(sortedUuids, [
        'unsynced-oldest',
        'unsynced-updated-meta',
        'unsynced-newer',
        'synced-old',
        'synced-empty',
        'synced-new',
    ]);
});

test('upsertOpenBetaMediaRecord matches existing Imgur record by originalUrl and preserves Imgur URL', () => {
    globalThis.__hooks = path.resolve(__dirname, '../pb_hooks');
    const { upsertOpenBetaMediaRecord } = require('../pb_hooks/pages/utils/pocket.js');

    const fields = {
        openbetaId: 'ob-med-1',
        mediaUrl: 'https://i.imgur.com/already1.jpg',
        originalUrl: 'https://media.openbeta.io/u/abc/photo.jpg',
    };
    const existingRecord = {
        getString: (k) => (fields[k] === undefined ? '' : String(fields[k])),
        set: (k, v) => { fields[k] = v; },
    };
    let saved = false;
    let capturedFilter = '';

    const mockApp = {
        findCollectionByNameOrId: () => ({ name: 'climb_media' }),
        findFirstRecordByFilter: (_col, filter) => {
            capturedFilter = filter;
            return existingRecord;
        },
        save: () => { saved = true; },
    };

    const res = upsertOpenBetaMediaRecord(
        { id: 'ob-med-1', mediaUrl: '/u/abc/photo.jpg' },
        { areaId: 'are1', climbId: 'clm1' },
        mockApp
    );

    assert.ok(res);
    assert.equal(saved, true);
    assert.ok(capturedFilter.includes('originalUrl = {:fullUrl}'));
    assert.equal(fields.mediaUrl, 'https://i.imgur.com/already1.jpg');
});

test('syncPendingMediaToImgur touches non-429 failures to avoid head-of-line blocking and respects deadlineMs', () => {
    globalThis.__hooks = path.resolve(__dirname, '../pb_hooks');
    const { syncPendingMediaToImgur } = require('../pb_hooks/pages/utils/pocket.js');

    const prevApp = globalThis.$app;
    const prevHttp = globalThis.$http;
    const prevDbx = globalThis.$dbx;
    const prevArrayOf = globalThis.arrayOf;
    const prevDynamicModel = globalThis.DynamicModel;
    const prevEnv = process.env.IMGUR_CLIENT_ID;

    process.env.IMGUR_CLIENT_ID = 'test-client-id';

    const savedIds = [];
    let capturedSort = '';
    const makeMediaRec = (id, mediaUrl) => ({
        id,
        getString: (k) => (k === 'mediaUrl' ? mediaUrl : ''),
        set: () => {},
    });

    globalThis.$app = {
        logger: () => ({ warn: () => {}, error: () => {} }),
        findRecordsByFilter: (_col, _filter, sort) => {
            capturedSort = sort;
            return [
                makeMediaRec('bad-1', '/u/missing.jpg'),
                makeMediaRec('good-2', '/u/good.jpg'),
                makeMediaRec('skipped-3', '/u/later.jpg'),
            ];
        },
        save: (rec) => { savedIds.push(rec.id); },
        db: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => {} }) }) }) }),
    };
    globalThis.$dbx = { exp: (s) => s };
    globalThis.arrayOf = (m) => [m];
    globalThis.DynamicModel = function (obj) { return obj; };
    globalThis.$http = {
        send: (opts) => {
            if (opts.method === 'POST' && String(opts.body).includes('missing.jpg')) {
                return { statusCode: 400, json: { success: false, data: { error: 'Not found' } } };
            }
            if (opts.method === 'GET' && opts.url.includes('missing.jpg')) {
                return { statusCode: 404, body: null };
            }
            if (opts.method === 'POST' && String(opts.body).includes('good.jpg')) {
                return { statusCode: 200, json: { success: true, data: { link: 'https://i.imgur.com/good2.jpg' } } };
            }
            return { statusCode: 500, json: {} };
        },
    };

    try {
        const res = syncPendingMediaToImgur(10);
        assert.equal(capturedSort, 'updated,created');
        assert.equal(res.uploaded, 1);
        assert.equal(res.timedOut, false);
        assert.deepEqual(savedIds, ['bad-1', 'good-2', 'skipped-3']);
        assert.equal(res.errors.length, 2);

        // Also verify deadlineMs stops before sleeping past deadline
        savedIds.length = 0;
        const timedRes = syncPendingMediaToImgur(10, { deadlineMs: Date.now() + 500 });
        assert.equal(timedRes.timedOut, true);
        assert.deepEqual(savedIds, ['bad-1']);
    } finally {
        globalThis.$app = prevApp;
        globalThis.$http = prevHttp;
        globalThis.$dbx = prevDbx;
        globalThis.arrayOf = prevArrayOf;
        globalThis.DynamicModel = prevDynamicModel;
        if (prevEnv === undefined) delete process.env.IMGUR_CLIENT_ID;
        else process.env.IMGUR_CLIENT_ID = prevEnv;
    }
});

test('/api/sync skips media sync by default and /api/sync/media runs media-only sync', () => {
    let mediaSyncCalls = 0;
    let climbSyncCalls = 0;
    const { routes } = loadMainHooks('top-secret-123', {
        updateClimbsFromOpenBeta: () => {
            climbSyncCalls++;
            return { status: 'success', areasProcessed: 2, climbsUpdated: 5, pitchesUpdated: 0, requestsMade: 1 };
        },
        syncPendingMediaToImgur: (limit) => {
            mediaSyncCalls++;
            return { uploaded: limit, remaining: 4, attempted: limit, timedOut: false, durationMs: 120, durationSeconds: 0.12, errors: [] };
        },
        createSyncLogRecord: () => ({ id: 'sync_media_1' }),
    });

    const climbsRoute = routes.find((r) => r.method === 'POST' && r.routePath === '/api/sync');
    assert.ok(climbsRoute);
    const climbsRes = climbsRoute.handler(
        makeEvent({ headers: { Authorization: 'Bearer top-secret-123' } })
    );
    assert.equal(climbsRes.statusCode, 200);
    assert.equal(climbSyncCalls, 1);
    assert.equal(mediaSyncCalls, 0);

    const mediaRoute = routes.find((r) => r.method === 'POST' && r.routePath === '/api/sync/media');
    assert.ok(mediaRoute);
    const mediaRes = mediaRoute.handler(
        makeEvent({
            headers: { Authorization: 'Bearer top-secret-123', 'User-Agent': 'cron-runner/1.0' },
            query: { limit: '12' },
        })
    );
    assert.equal(mediaRes.statusCode, 200);
    assert.equal(mediaSyncCalls, 1);
    assert.equal(mediaRes.jsonPayload.itemsSynced, 12);
    assert.equal(mediaRes.jsonPayload.itemsNotSynced, 4);
    assert.equal(mediaRes.jsonPayload.itemsFailed, 0);
    assert.equal(mediaRes.jsonPayload.imagesSynced, 12);
    assert.equal(mediaRes.jsonPayload.imagesRemaining, 4);
    assert.equal(mediaRes.jsonPayload.imagesFailed, 0);
    assert.equal(typeof mediaRes.jsonPayload.durationSeconds, 'number');
    assert.equal(typeof mediaRes.jsonPayload.durationMs, 'number');
    assert.ok(String(mediaRes.jsonPayload.message).includes('Synced 12 images to Imgur'));
    assert.deepEqual(JSON.parse(JSON.stringify(mediaRes.jsonPayload.metrics)), {
        durationSeconds: mediaRes.jsonPayload.durationSeconds,
        durationMs: mediaRes.jsonPayload.durationMs,
        timeoutSeconds: 55,
        timedOut: false,
        rateLimited: false,
        mediaLimit: 12,
        imagesAttempted: 12,
        imagesSynced: 12,
        imagesRemaining: 4,
        imagesFailed: 0,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(mediaRes.jsonPayload.summary)), {
        itemsSynced: 12,
        itemsNotSynced: 4,
        itemsFailed: 0,
        mediaUploaded: 12,
        mediaRemaining: 4,
        imagesAttempted: 12,
        imagesSynced: 12,
        imagesRemaining: 4,
        imagesFailed: 0,
        durationSeconds: mediaRes.jsonPayload.durationSeconds,
        durationMs: mediaRes.jsonPayload.durationMs,
        timedOut: false,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(mediaRes.jsonPayload.notSynced)), {
        count: 4,
        mediaRemaining: 4,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(mediaRes.jsonPayload.failed)), {
        count: 0,
        mediaCount: 0,
        mediaErrors: [],
        mediaError: null,
    });
    assert.equal(mediaRes.jsonPayload.triggeredBy, 'cron');
    assert.equal(mediaRes.jsonPayload.syncLogId, 'sync_media_1');
});

test('hasRemoteClimbChanged and upsertOpenBetaClimbRecord skip unchanged climbs when onlyChanged is true', () => {
    const { hasRemoteClimbChanged, upsertOpenBetaClimbRecord } = require('../pb_hooks/pages/utils/pocket.js');

    assert.equal(hasRemoteClimbChanged(null, { uuid: 'c1' }), true);
    assert.equal(
        hasRemoteClimbChanged(
            { isDeleted: true, authorMetadata: { updatedAt: '2026-01-02T00:00:00.000Z' } },
            { uuid: 'c1', authorMetadata: { updatedAt: '2026-01-01T00:00:00.000Z' } }
        ),
        true
    );
    assert.equal(
        hasRemoteClimbChanged(
            { isDeleted: false, authorMetadata: JSON.stringify({ updatedAt: '2026-01-02T00:00:00.000Z' }) },
            { uuid: 'c1', authorMetadata: { updatedAt: '2026-01-02T00:00:00.000Z' } }
        ),
        false
    );
    assert.equal(
        hasRemoteClimbChanged(
            { isDeleted: false, authorMetadata: { updatedAt: '2026-01-02T00:00:00.000Z' } },
            { uuid: 'c1', authorMetadata: { updatedAt: '2026-01-03T00:00:00.000Z' } }
        ),
        true
    );
    assert.equal(
        hasRemoteClimbChanged(
            { isDeleted: false, authorMetadata: null },
            { uuid: 'c1', authorMetadata: { updatedAt: '2026-01-03T00:00:00.000Z' } }
        ),
        true
    );

    const existingRecord = {
        id: 'rec_1',
        data: {
            isDeleted: false,
            authorMetadata: JSON.stringify({ updatedAt: '2026-01-02T00:00:00.000Z' }),
        },
        getString(key) {
            return typeof this.data[key] === 'string' ? this.data[key] : '';
        },
        get(key) {
            return this.data[key];
        },
        set(key, val) {
            this.data[key] = val;
        },
    };

    let saveCalls = 0;
    const mockApp = {
        findCollectionByNameOrId: () => ({ id: 'climbs_col' }),
        findFirstRecordByFilter: () => existingRecord,
        save: () => { saveCalls++; },
    };

    const unchangedOpts = { onlyChanged: true };
    const skippedRes = upsertOpenBetaClimbRecord(
        { uuid: 'c1', name: 'Test Climb', authorMetadata: { updatedAt: '2026-01-02T00:00:00.000Z' } },
        'area_1',
        'area_rec_1',
        null,
        mockApp,
        unchangedOpts
    );
    assert.equal(skippedRes, existingRecord);
    assert.equal(unchangedOpts.lastAction, 'skipped');
    assert.equal(saveCalls, 0);

    const changedOpts = { onlyChanged: true };
    upsertOpenBetaClimbRecord(
        { uuid: 'c1', name: 'Test Climb', authorMetadata: { updatedAt: '2026-01-05T00:00:00.000Z' } },
        'area_1',
        'area_rec_1',
        null,
        mockApp,
        changedOpts
    );
    assert.equal(changedOpts.lastAction, 'updated');
    assert.equal(saveCalls, 1);
});

test('/api/sync/climbs defaults onlyChanged to true, supports force=true, and reports climbsSkipped', () => {
    const capturedCalls = [];
    const { routes } = loadMainHooks('top-secret-123', {
        updateClimbsFromOpenBeta: (opts) => {
            capturedCalls.push(opts);
            return {
                status: 'success',
                areasProcessed: 1,
                climbsUpdated: 2,
                climbsSkipped: 8,
                pitchesUpdated: 3,
                requestsMade: 1,
                onlyChanged: opts.onlyChanged,
            };
        },
        createSyncLogRecord: () => ({ id: 'sync_climbs_1' }),
    });

    const route = routes.find((r) => r.method === 'POST' && r.routePath === '/api/sync/climbs');
    assert.ok(route);

    const defaultRes = route.handler(
        makeEvent({ headers: { Authorization: 'Bearer top-secret-123' } })
    );
    assert.equal(defaultRes.statusCode, 200);
    assert.equal(capturedCalls[0].all, false);
    assert.equal(capturedCalls[0].onlyChanged, true);
    assert.equal(capturedCalls[0].force, false);
    assert.equal(defaultRes.jsonPayload.onlyChanged, true);
    assert.equal(defaultRes.jsonPayload.metrics.climbsSkipped, 8);
    assert.equal(defaultRes.jsonPayload.summary.climbsSkipped, 8);

    const forceRes = route.handler(
        makeEvent({
            headers: { Authorization: 'Bearer top-secret-123' },
            query: { force: 'true', all: 'true' },
        })
    );
    assert.equal(forceRes.statusCode, 200);
    assert.equal(capturedCalls[1].all, true);
    assert.equal(capturedCalls[1].onlyChanged, false);
    assert.equal(capturedCalls[1].force, true);
});

test('failed syncs log into sync_logs and createSyncLogRecord handles non-serializable details', () => {
    const loggedRecords = [];
    const { routes } = loadMainHooks('top-secret-123', {
        updateClimbsFromOpenBeta: () => {
            throw new Error('OpenBeta upstream timeout');
        },
        createSyncLogRecord: (entry) => {
            loggedRecords.push(entry);
            return { id: 'sync_err_1' };
        },
    });

    const route = routes.find((r) => r.method === 'POST' && r.routePath === '/api/sync/climbs');
    const res = route.handler(
        makeEvent({ headers: { Authorization: 'Bearer top-secret-123', 'User-Agent': 'cron-runner/1.0' } })
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.jsonPayload.syncLogId, 'sync_err_1');
    assert.equal(loggedRecords.length, 1);
    assert.equal(loggedRecords[0].status, 'error');
    assert.equal(loggedRecords[0].errorMessage, 'OpenBeta upstream timeout');
    assert.equal(loggedRecords[0].triggeredBy, 'cron');

    const { createSyncLogRecord } = require('../pb_hooks/pages/utils/sync-logs.js');
    const prevApp = globalThis.$app;
    const prevRecord = globalThis.Record;
    let savedRecord = null;

    globalThis.Record = function MockRecord() {
        this.id = 'log_err_1';
        this.fields = {};
        this.set = (k, v) => { this.fields[k] = v; };
        this.getString = (k) => (this.fields[k] === undefined ? '' : String(this.fields[k]));
        this.getFloat = (k) => Number(this.fields[k] || 0);
        this.getInt = (k) => parseInt(this.fields[k] || 0, 10);
        this.get = (k) => this.fields[k];
    };
    globalThis.$app = {
        findCollectionByNameOrId: () => ({ id: 'sync_logs_col' }),
        save: (rec) => { savedRecord = rec; },
        logger: () => ({ error: () => {}, warn: () => {} }),
    };

    try {
        const circular = { err: new Error('boom') };
        circular.self = circular;
        const created = createSyncLogRecord({
            status: 'error',
            syncType: 'unified',
            details: circular,
        });
        assert.ok(created);
        assert.equal(created.status, 'error');
        assert.equal(created.errorMessage, 'Sync failed');
        assert.ok(savedRecord.fields.details.serializationError);
    } finally {
        globalThis.$app = prevApp;
        globalThis.Record = prevRecord;
    }
});

test('/api/sync/media returns 200 rate_limited instead of 500 when Imgur is over capacity', () => {
    const logged = [];
    const { routes } = loadMainHooks('top-secret-123', {
        syncPendingMediaToImgur: () => ({
            uploaded: 0,
            remaining: 1689,
            attempted: 1,
            timedOut: false,
            rateLimited: true,
            durationMs: 21,
            durationSeconds: 0.02,
            errors: ['rad6c48d2db42ab: Imgur is temporarily over capacity. Please try again later.'],
        }),
        createSyncLogRecord: (entry) => {
            logged.push(entry);
            return { id: 'sync_rate_1' };
        },
    });

    const mediaRoute = routes.find((r) => r.method === 'GET' && r.routePath === '/api/sync/media');
    assert.ok(mediaRoute);
    const res = mediaRoute.handler(
        makeEvent({
            query: { token: 'top-secret-123', mediaLimit: '50' },
        })
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.jsonPayload.ok, true);
    assert.equal(res.jsonPayload.status, 'rate_limited');
    assert.equal(res.jsonPayload.rateLimited, true);
    assert.equal(res.jsonPayload.imagesSynced, 0);
    assert.equal(res.jsonPayload.imagesRemaining, 1689);
    assert.equal(res.jsonPayload.imagesFailed, 1);
    assert.equal(res.jsonPayload.metrics.rateLimited, true);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].status, 'rate_limited');
});

test('uploadImageUrlToImgur and syncPendingMediaToImgur flag over-capacity errors as rateLimited without fallback or touching records', () => {
    const { uploadImageUrlToImgur } = require('../pb_hooks/pages/utils/media.js');
    const { syncPendingMediaToImgur } = require('../pb_hooks/pages/utils/pocket.js');

    const prevApp = globalThis.$app;
    const prevHttp = globalThis.$http;
    const prevDbx = globalThis.$dbx;
    const prevArrayOf = globalThis.arrayOf;
    const prevDynamicModel = globalThis.DynamicModel;
    const prevEnv = process.env.IMGUR_CLIENT_ID;

    process.env.IMGUR_CLIENT_ID = 'test_client_id';
    const httpCalls = [];
    const savedIds = [];

    globalThis.$http = {
        send: (opts) => {
            httpCalls.push({ method: opts.method, url: opts.url });
            return {
                statusCode: 503,
                json: {
                    success: false,
                    data: { error: 'Imgur is temporarily over capacity. Please try again later.' },
                },
            };
        },
    };
    globalThis.DynamicModel = function DynamicModel(shape) { return Object.assign({}, shape); };
    globalThis.arrayOf = (model) => [model];
    globalThis.$dbx = { exp: (expr) => expr };
    globalThis.$app = {
        findRecordsByFilter: () => [
            { id: 'rec_1', getString: (f) => (f === 'originalUrl' ? 'https://media.openbeta.io/1.jpg' : ''), set: () => {} },
            { id: 'rec_2', getString: (f) => (f === 'originalUrl' ? 'https://media.openbeta.io/2.jpg' : ''), set: () => {} },
        ],
        save: (rec) => { savedIds.push(rec.id); },
        db: () => ({
            select: () => ({
                from: () => ({
                    where: () => ({
                        all: (arr) => { arr[0].total = 2; },
                    }),
                }),
            }),
        }),
    };

    try {
        const directRes = uploadImageUrlToImgur('https://media.openbeta.io/1.jpg', '', 'test_client_id');
        assert.equal(directRes.ok, false);
        assert.equal(directRes.rateLimited, true);
        assert.equal(httpCalls.length, 1);

        httpCalls.length = 0;
        const batchRes = syncPendingMediaToImgur(50);
        assert.equal(batchRes.rateLimited, true);
        assert.equal(batchRes.attempted, 1);
        assert.equal(batchRes.uploaded, 0);
        assert.equal(batchRes.errors.length, 1);
        assert.deepEqual(savedIds, []);
        assert.equal(httpCalls.length, 1);
    } finally {
        globalThis.$app = prevApp;
        globalThis.$http = prevHttp;
        globalThis.$dbx = prevDbx;
        globalThis.arrayOf = prevArrayOf;
        globalThis.DynamicModel = prevDynamicModel;
        if (prevEnv === undefined) delete process.env.IMGUR_CLIENT_ID;
        else process.env.IMGUR_CLIENT_ID = prevEnv;
    }
});





