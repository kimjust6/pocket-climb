const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('pb_hooks/pages/+config.js has no inline functions and resolves status-responder by path', () => {
    const configPath = path.resolve(__dirname, '../pb_hooks/pages/+config.js');
    const configFactory = require(configPath);
    assert.equal(typeof configFactory, 'function');

    const config = configFactory({});
    assert.ok(Array.isArray(config.plugins), 'Expected config.plugins to be an array');

    for (const plugin of config.plugins) {
        assert.notEqual(typeof plugin, 'function', 'Plugins must not be inline functions (PocketOne $app.store strips functions)');
        if (plugin && typeof plugin === 'object') {
            assert.equal('fn' in plugin, false, 'Plugin objects must not define inline fn (PocketOne $app.store strips functions)');
        }
    }

    const roundTripped = JSON.parse(JSON.stringify(config));
    assert.deepEqual(roundTripped, config, 'Config must survive JSON serialization cleanly');

    const statusResponderPath = config.plugins.find(
        (p) => typeof p === 'string' && p.endsWith(path.join('utils', 'status-responder.js'))
    );
    assert.ok(statusResponderPath, 'Expected status-responder plugin path in config.plugins');

    const statusResponderFactory = require(statusResponderPath);
    assert.equal(typeof statusResponderFactory, 'function');

    const pluginInstance = statusResponderFactory();
    assert.equal(pluginInstance.name, 'status-responder');
    assert.equal(typeof pluginInstance.onResponse, 'function');
});
