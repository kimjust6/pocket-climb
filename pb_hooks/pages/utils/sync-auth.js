/**
 * Parse query/body parameters and request trigger context for sync endpoints.
 * Extracted into a module so PocketBase JSVM route handlers (which run in
 * isolated scopes without access to top-level functions in main.pb.js) can
 * safely require it.
 *
 * @param {object} e PocketBase request event
 * @returns {{ getParam: (key: string) => any, triggeredBy: string }}
 */
function parseSyncRequestContext(e) {
    let query = {};
    let body = {};
    try {
        const info = e.requestInfo();
        query = info?.query || {};
        body = info?.body || {};
    } catch (_) {}

    const getParam = (key) => (body && body[key] !== undefined ? body[key] : (query && query[key] !== undefined ? query[key] : undefined));
    const userAgent = String(e.request?.headers?.get("User-Agent") || "");
    const triggeredBy = userAgent.toLowerCase().includes("cron") ? "cron" : "api";
    return { getParam, triggeredBy };
}

/**
 * Verify that an incoming sync/cron request is authorized via either
 * PocketBase superuser auth or a configured CRON_SECRET token.
 *
 * @param {object} e PocketBase request event
 * @param {(key: string) => any} getParam Parameter lookup helper
 * @param {(key: string) => string} [getAdminSetting] Optional admin_settings lookup helper
 * @returns {boolean}
 */
function isAuthorizedSyncRequest(e, getParam, getAdminSetting) {
    if (e.auth && typeof e.auth.isSuperuser === "function" && e.auth.isSuperuser()) {
        return true;
    }

    let envSecret = "";
    try {
        if (typeof process !== "undefined" && process?.env?.CRON_SECRET) {
            envSecret = String(process.env.CRON_SECRET);
        } else if (typeof $os !== "undefined" && typeof $os.getenv === "function") {
            envSecret = String($os.getenv("CRON_SECRET") || "");
        }
    } catch (_) {}

    let dbSecret = "";
    try {
        if (typeof getAdminSetting === "function") {
            dbSecret = String(getAdminSetting("CRON_SECRET") || "");
        }
    } catch (_) {}

    const expectedSecret = (envSecret || dbSecret || "").trim();
    if (!expectedSecret) {
        return false;
    }

    const authHeader = String(e.request?.headers?.get("Authorization") || "");
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const queryToken = String(getParam("token") || getParam("secret") || "").trim();
    const providedToken = queryToken || bearerToken;

    return Boolean(providedToken && providedToken === expectedSecret);
}

module.exports = {
    parseSyncRequestContext,
    isAuthorizedSyncRequest,
};
