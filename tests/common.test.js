const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

globalThis.__hooks = path.resolve(__dirname, '../pb_hooks');

const {
    sanitizeSearchTerm,
    normalizeImgurUrl,
    isValidImgurDirectUrl,
    slugifyTitle,
    buildAreaUrl,
    buildClimbUrl,
    escapeHtml,
    resolveMarkdownHref,
    sanitizeRedirectPath,
    formatNumberWithCommas,
    computeClimbGradeMetrics,
    applyPageMetadata,
    formatLatestPhotoItem,
} = require('../pb_hooks/pages/utils/common.js');

test('sanitizeSearchTerm strips HTML, rejects sensitive patterns, and caps length', () => {
    assert.equal(sanitizeSearchTerm('  <b>Squamish</b>  '), 'Squamish');
    assert.equal(sanitizeSearchTerm('user@example.com'), '');
    assert.equal(sanitizeSearchTerm('https://evil.example/test'), '');
    assert.equal(sanitizeSearchTerm('my secret token'), '');
    assert.equal(sanitizeSearchTerm(null), '');
    assert.equal(sanitizeSearchTerm('a'.repeat(150)).length, 100);
});

test('normalizeImgurUrl and isValidImgurDirectUrl validate direct i.imgur.com URLs', () => {
    assert.equal(normalizeImgurUrl('http://i.imgur.com/abc1234.jpg'), 'https://i.imgur.com/abc1234.jpg');
    assert.equal(isValidImgurDirectUrl('http://i.imgur.com/abc1234.png?foo=1'), true);
    assert.equal(isValidImgurDirectUrl('https://i.imgur.com/abc1234.webp'), true);
    assert.equal(isValidImgurDirectUrl('https://imgur.com/abc1234'), false);
    assert.equal(isValidImgurDirectUrl('https://example.com/abc1234.jpg'), false);
    assert.equal(isValidImgurDirectUrl(''), false);
});

test('slugifyTitle, buildAreaUrl, and buildClimbUrl build canonical paths', () => {
    assert.equal(slugifyTitle('The Grand Wall!'), 'the-grand-wall');
    assert.equal(buildAreaUrl('area-123', 'Squamish Chief'), '/area/squamish-chief/area-123');
    assert.equal(buildClimbUrl('climb-456', 'Midnight Lightning'), '/climb/midnight-lightning/climb-456');
});

test('escapeHtml escapes special HTML characters', () => {
    assert.equal(
        escapeHtml('<script>alert("xss" & \'test\')</script>'),
        '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;test&#39;)&lt;/script&gt;'
    );
    assert.equal(escapeHtml(null), '');
});

test('resolveMarkdownHref blocks dangerous schemes and preserves safe external URLs', () => {
    assert.deepEqual(resolveMarkdownHref('javascript:alert(1)'), { href: '#', isExternal: false });
    assert.deepEqual(resolveMarkdownHref('data:text/html,hi'), { href: '#', isExternal: false });
    assert.deepEqual(resolveMarkdownHref(''), { href: '#', isExternal: false });

    const ext = resolveMarkdownHref('https://example.com/guide');
    assert.equal(ext.href, 'https://example.com/guide');
    assert.equal(ext.isExternal, true);
});

test('sanitizeRedirectPath prevents open redirects and auth loops', () => {
    assert.equal(sanitizeRedirectPath('/area/squamish/123'), '/area/squamish/123');
    assert.equal(sanitizeRedirectPath('//evil.com'), '/');
    assert.equal(sanitizeRedirectPath('https://evil.com'), '/');
    assert.equal(sanitizeRedirectPath('/\\evil.com'), '/');
    assert.equal(sanitizeRedirectPath('/login?next=/'), '/');
    assert.equal(sanitizeRedirectPath('/logout'), '/');
    assert.equal(sanitizeRedirectPath(''), '/');
});

test('formatNumberWithCommas formats integers cleanly', () => {
    assert.equal(formatNumberWithCommas(206261), '206,261');
    assert.equal(formatNumberWithCommas(0), '0');
    assert.equal(formatNumberWithCommas(42), '42');
});

test('computeClimbGradeMetrics ranks unrated, V-scale, and YDS grades', () => {
    const unrated = computeClimbGradeMetrics({});
    assert.equal(unrated.difficultyRank, 0);
    assert.equal(unrated.difficultyTier, 'Unrated');

    const v0 = computeClimbGradeMetrics({ primaryGrade: 'V0' });
    const v8 = computeClimbGradeMetrics({ primaryGrade: 'V8' });
    assert.ok(v8.difficultyRank > v0.difficultyRank);

    const yds59 = computeClimbGradeMetrics({ primaryGrade: '5.9' });
    const yds512a = computeClimbGradeMetrics({ primaryGrade: '5.12a' });
    assert.ok(yds512a.difficultyRank > yds59.difficultyRank);
});

test('applyPageMetadata updates title, description, url, type, image, and clears stale image dimensions', () => {
    const metadata = [
        { name: 'title', content: 'Old' },
        { name: 'og:type', content: 'website' },
        { name: 'og:image:width', content: '1200' },
        { name: 'og:image:height', content: '630' },
        { name: 'og:image:type', content: 'image/png' },
        { name: 'robots', content: 'index, follow' },
    ];
    applyPageMetadata(metadata, {
        title: 'Midnight Lightning (V8) | Wiki Bloc',
        description: 'Classic boulder problem',
        url: 'https://wiki-bloc.jkim.win/climb/abc/midnight-lightning',
        type: 'article',
        image: 'https://i.imgur.com/example.jpg',
        imageAlt: 'Midnight Lightning climbing route photo',
        robots: 'noindex, nofollow',
    });

    const get = (k) => metadata.find((m) => m.name === k)?.content;
    assert.equal(get('title'), 'Midnight Lightning (V8) | Wiki Bloc');
    assert.equal(get('og:title'), 'Midnight Lightning (V8) | Wiki Bloc');
    assert.equal(get('twitter:title'), 'Midnight Lightning (V8) | Wiki Bloc');
    assert.equal(get('description'), 'Classic boulder problem');
    assert.equal(get('og:type'), 'article');
    assert.equal(get('og:url'), 'https://wiki-bloc.jkim.win/climb/abc/midnight-lightning');
    assert.equal(get('twitter:url'), undefined);
    assert.equal(get('og:image'), 'https://i.imgur.com/example.jpg');
    assert.equal(get('og:image:secure_url'), 'https://i.imgur.com/example.jpg');
    assert.equal(get('twitter:image'), 'https://i.imgur.com/example.jpg');
    assert.equal(get('og:image:alt'), 'Midnight Lightning climbing route photo');
    assert.equal(get('twitter:image:alt'), 'Midnight Lightning climbing route photo');
    assert.equal(get('og:image:width'), undefined);
    assert.equal(get('og:image:height'), undefined);
    assert.equal(get('og:image:type'), undefined);
    assert.equal(get('robots'), 'noindex, nofollow');
});

test('formatLatestPhotoItem resolves media URLs, climb/area links, grades, and location summaries', () => {
    const makeRecord = (id, fields) => ({
        id,
        getString: (k) => {
            const val = fields[k];
            if (val === undefined || val === null) return '';
            return typeof val === 'string' ? val : JSON.stringify(val);
        },
        getInt: (k) => parseInt(fields[k], 10) || 0,
        get: (k) => fields[k],
    });

    const mediaRec = makeRecord('med1', {
        mediaUrl: '/u/abc/photo.png',
        username: 'climber1',
        uploadTime: '1745591273779',
        created: '2026-11-02 05:56:37.000Z',
        width: 800,
        height: 600,
    });
    const climbRec = makeRecord('clm1', {
        name: 'The Bear',
        gradeYds: '5.12d',
        pathTokens: ['Canada', 'Ontario', 'Main Wall'],
    });
    const areaRec = makeRecord('are1', {
        name: 'Main Wall',
        pathTokens: ['Canada', 'Ontario', 'Main Wall'],
    });

    const climbPhoto = formatLatestPhotoItem(mediaRec, climbRec, areaRec);
    assert.equal(climbPhoto.id, 'med1');
    assert.equal(climbPhoto.url, 'https://media.openbeta.io/u/abc/photo.png');
    assert.equal(climbPhoto.imgurUrl, '');
    assert.equal(climbPhoto.originalUrl, 'https://media.openbeta.io/u/abc/photo.png');
    assert.equal(climbPhoto.title, 'The Bear');
    assert.equal(climbPhoto.grade, '5.12d');
    assert.equal(climbPhoto.targetUrl, '/climb/the-bear/clm1');
    assert.equal(climbPhoto.locationSummary, 'Ontario › Main Wall');
    assert.equal(climbPhoto.username, 'climber1');

    const areaOnlyRec = makeRecord('med2', {
        mediaUrl: 'https://i.imgur.com/abc1234.jpg',
        created: '2026-11-03 10:00:00.000Z',
    });
    const areaOnlyPhoto = formatLatestPhotoItem(areaOnlyRec, null, areaRec);
    assert.equal(areaOnlyPhoto.url, 'https://i.imgur.com/abc1234.jpg');
    assert.equal(areaOnlyPhoto.imgurUrl, 'https://i.imgur.com/abc1234.jpg');
    assert.equal(areaOnlyPhoto.title, 'Main Wall');
    assert.equal(areaOnlyPhoto.grade, '');
    assert.equal(areaOnlyPhoto.targetUrl, '/area/main-wall/are1');

    const swappedRec = makeRecord('med3', {
        mediaUrl: '/u/abc/openbeta.png',
        originalUrl: 'http://i.imgur.com/xyz9876.jpg',
        created: '2026-11-04 10:00:00.000Z',
    });
    const swappedPhoto = formatLatestPhotoItem(swappedRec, climbRec, areaRec);
    assert.equal(swappedPhoto.url, 'https://i.imgur.com/xyz9876.jpg');
    assert.equal(swappedPhoto.imgurUrl, 'https://i.imgur.com/xyz9876.jpg');
    assert.equal(swappedPhoto.fallbackUrl, 'https://media.openbeta.io/u/abc/openbeta.png');
    assert.equal(swappedPhoto.originalUrl, 'https://media.openbeta.io/u/abc/openbeta.png');
});

test('getLatestSyncedMedia prioritizes Imgur records and falls back to OpenBeta records', () => {
    const { getLatestSyncedMedia } = require('../pb_hooks/pages/utils/pocket.js');
    const calls = [];
    const prevApp = globalThis.$app;

    globalThis.$app = {
        logger: () => ({ error: () => {} }),
        findRecordsByFilter: (collection, filter, sort, limit) => {
            calls.push({ collection, filter, sort, limit });
            if (filter.includes("mediaUrl ~ 'i.imgur.com/'")) {
                return [
                    {
                        id: 'm1',
                        getString: (k) => ({ mediaUrl: 'https://i.imgur.com/first11.jpg', climb: '', area: '' }[k] || ''),
                    },
                ];
            }
            if (filter.includes("mediaUrl !~ 'i.imgur.com/'")) {
                return [
                    {
                        id: 'm2',
                        getString: (k) => ({ mediaUrl: '/u/fallback.jpg', climb: '', area: '' }[k] || ''),
                    },
                ];
            }
            return [];
        },
    };

    try {
        const res = getLatestSyncedMedia(3);
        assert.equal(res.mediaRecords.length, 2);
        assert.equal(res.mediaRecords[0].id, 'm1');
        assert.equal(res.mediaRecords[1].id, 'm2');
        assert.equal(calls[0].sort, '-updated,-created,-uploadTime');
        assert.equal(calls[0].limit, 3);
        assert.equal(calls[1].limit, 2);
    } finally {
        globalThis.$app = prevApp;
    }
});

test('uploadImageUrlToImgur falls back to downloading and base64-uploading when URL upload fails', () => {
    const { uploadImageUrlToImgur } = require('../pb_hooks/pages/utils/media.js');
    const prevHttp = globalThis.$http;
    const sent = [];

    globalThis.$http = {
        send: (opts) => {
            sent.push({ url: opts.url, method: opts.method, body: opts.body });
            if (opts.method === 'POST' && String(opts.body).includes('type=url')) {
                return { statusCode: 400, json: { success: false, data: { error: 'URL fetch failed' } } };
            }
            if (opts.method === 'GET' && opts.url === 'https://media.openbeta.io/u/test.jpg') {
                return { statusCode: 200, body: Uint8Array.from([1, 2, 3, 4]) };
            }
            if (opts.method === 'POST' && String(opts.body).includes('"type":"base64"')) {
                return {
                    statusCode: 200,
                    json: {
                        success: true,
                        data: { link: 'http://i.imgur.com/fallback1.jpg', id: 'fallback1', width: 10, height: 10, size: 4 },
                    },
                };
            }
            return { statusCode: 500, json: {} };
        },
    };

    try {
        const res = uploadImageUrlToImgur('https://media.openbeta.io/u/test.jpg', 'Test', 'client-123');
        assert.equal(res.ok, true);
        assert.equal(res.link, 'https://i.imgur.com/fallback1.jpg');
        assert.equal(sent.length, 3);
        assert.equal(sent[1].method, 'GET');
        assert.ok(String(sent[2].body).includes('"type":"base64"'));
    } finally {
        globalThis.$http = prevHttp;
    }
});




