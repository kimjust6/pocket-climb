module.exports = function (api) {
    return {
        plugins: [
            {
                name: 'pocketpages-plugin-js-sdk',
                options: {
                    // Use the regular SDK instead of JSVM
                    sdk: 'pocketbase',
                },
            },
            'pocketpages-plugin-ejs',
            typeof __hooks !== 'undefined'
                ? $filepath.join(__hooks, 'pages/utils/status-responder.js')
                : require('path').join(__dirname, 'utils/status-responder.js'),
        ],
        debug: typeof process !== 'undefined' && process.env?.POCKETPAGES_DEBUG === 'true',
    }
}
