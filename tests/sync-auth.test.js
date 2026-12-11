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
            failedBatches: [{ offset: 2, count: 2, error: 'timeout' }],
        }),
        syncPendingMediaToImgur: () => ({
            uploaded: 3,
            remaining: 7,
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
    assert.equal(res.jsonPayload.triggeredBy, 'cron');
    assert.equal(res.jsonPayload.syncLogId, 'sync_123');
    assert.deepEqual(JSON.parse(JSON.stringify(res.jsonPayload.summary)), {
        itemsSynced: 34,
        itemsNotSynced: 13,
        itemsFailed: 3,
        areasProcessed: 4,
        totalAreas: 10,
        areasRemaining: 6,
        climbsUpdated: 12,
        pitchesUpdated: 15,
        mediaUploaded: 3,
        mediaRemaining: 7,
        requestsMade: 2,
        failedBatchesCount: 1,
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
            return { uploaded: limit, remaining: 4, errors: [] };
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
    assert.equal(mediaRes.jsonPayload.triggeredBy, 'cron');
    assert.equal(mediaRes.jsonPayload.syncLogId, 'sync_media_1');
});



