const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('createProductionBundle packages pb_* (excluding pb_data) and production-only node_modules', async () => {
    const { createProductionBundle } = await import('../scripts/push.mjs');
    const projectRoot = path.resolve(__dirname, '..');
    const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-climb-bundle-test-'));

    try {
        const { totalStats, nodeModulesStats, minifiedFiles } = createProductionBundle(projectRoot, stagingDir);

        assert.ok(totalStats.files > 0, 'Expected staged files');
        assert.ok(nodeModulesStats.files > 0, 'Expected production node_modules files');
        assert.ok(minifiedFiles > 0, 'Expected staged JS/CSS files to be minified');

        const srcSize = fs.statSync(path.join(projectRoot, 'pb_public', 'js', 'site-init.js')).size;
        const stagedSize = fs.statSync(path.join(stagingDir, 'pb_public', 'js', 'site-init.js')).size;
        assert.ok(stagedSize < srcSize, 'Expected staged JS file to be minified');

        // App directories should be included, pb_data and dev-only files must be excluded
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_hooks', 'main.pb.js')), true);
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_hooks', 'pages', 'app.css')), true);
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_public', 'sw.js')), true);
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_data')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_hooks', 'lib', 'pocketbase-types.ts')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_hooks', 'lib')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'pb_hooks', 'pages', 'app.tailwind.css')), false);

        // Production dependencies must be installed without dev/test/type/map artifacts
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketpages', 'dist', 'index.js')), true);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketpages', 'dist', 'index.d.ts')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketbase', 'dist', 'pocketbase.cjs.js')), true);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketbase', 'dist', 'pocketbase.cjs.js.map')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketpages-plugin-js-sdk', 'dist', 'index.js')), true);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketbase-js-sdk-jsvm', 'pbtest')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'pocketbase-node', 'src')), false);

        // DevDependencies must NOT be installed
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'tailwindcss')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'esbuild')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', 'phio')), false);

        // Manifest/lockfiles and .bin symlinks must be removed
        assert.equal(fs.existsSync(path.join(stagingDir, 'package.json')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'package-lock.json')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', '.bin')), false);
        assert.equal(fs.existsSync(path.join(stagingDir, 'node_modules', '.package-lock.json')), false);
    } finally {
        fs.rmSync(stagingDir, { recursive: true, force: true });
    }
});
