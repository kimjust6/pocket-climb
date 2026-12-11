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
    const syncPaths = ['/api/openbeta/update-climbs', '/api/climbs/update', '/api/sync', '/api/cron/sync'];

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
    const { isAuthorizedSyncRequest } = loadMainHooks('top-secret-123');

    assert.equal(
        isAuthorizedSyncRequest(makeEvent({ headers: { Authorization: 'Bearer top-secret-123' } }), () => undefined),
        true
    );
    assert.equal(
        isAuthorizedSyncRequest(makeEvent(), (k) => (k === 'token' ? 'top-secret-123' : undefined)),
        true
    );
    assert.equal(
        isAuthorizedSyncRequest(makeEvent({ auth: { isSuperuser: () => true } }), () => undefined),
        true
    );
    assert.equal(
        isAuthorizedSyncRequest(makeEvent({ headers: { Authorization: 'Bearer wrong' } }), () => undefined),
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

