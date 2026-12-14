/// <reference path="../pb_data/types.d.ts" />

/**
 * Model Context Protocol (MCP) Server for PocketBase
 * Based on pbjsmcp (https://github.com/benallfree/pbjsmcp, discussion https://ganigeorgiev.com/pocketbase/discussions/8365)
 *
 * Implements MCP Streamable HTTP transport (stateless JSON-RPC 2.0).
 * Requires superuser authentication via Bearer token ($apis.requireSuperuserAuth()).
 */

const handleMcpPost = (e) => {
    const { createMcpServer, pocketbaseTools } = require(`${__hooks}/pbjsmcp/index.js`);
    const { updateClimbsFromOpenBeta, createSyncLogRecord } = require(`${__hooks}/pages/utils/pocket.js`);

    const climbTools = [
        {
            name: "update_climbs_from_openbeta",
            description: "Synchronize/update climbs from OpenBeta (https://api.openbeta.io/) with the fewest HTTP requests possible (via GraphQL area batching).",
            inputSchema: {
                type: "object",
                properties: {
                    mode: {
                        type: "string",
                        enum: ["areas", "catalog"],
                        description: "Sync mode: 'areas' (default, updates local crags in database) or 'catalog' (paginates global OpenBeta leaf areas)",
                    },
                    batchSize: {
                        type: "number",
                        description: "Number of areas per GraphQL request (default: 50 for areas, 100 for catalog)",
                    },
                    limit: {
                        type: "number",
                        description: "Max number of areas to process (defaults to batchSize unless all is true)",
                    },
                    offset: {
                        type: "number",
                        description: "Starting offset for batching",
                    },
                    all: {
                        type: "boolean",
                        description: "If true, processes all areas instead of a single partial batch (default: false)",
                    },
                    onlyChanged: {
                        type: "boolean",
                        description: "If true (default), skips climbs whose remote updatedAt is not newer than local",
                    },
                    force: {
                        type: "boolean",
                        description: "If true, forces re-upserting all climbs even if unchanged",
                    },
                    dryRun: {
                        type: "boolean",
                        description: "If true, simulates without writing to the database",
                    },
                    areaUuid: {
                        type: "string",
                        description: "Optional specific area UUID to update",
                    },
                },
            },
            handler: ({ args }) => {
                const startedAt = new Date().toISOString();
                const startTime = Date.now();
                const mode = args?.mode === "catalog" ? "catalog" : "areas";
                try {
                    const stats = updateClimbsFromOpenBeta(args || {});
                    const completedAt = new Date().toISOString();
                    const durationSeconds = typeof stats?.durationSeconds === "number"
                        ? stats.durationSeconds
                        : Math.round((Date.now() - startTime) / 10) / 100;
                    const errorMessage = stats?.status === "error"
                        ? (stats?.message || "Climbs update failed")
                        : (stats?.failedBatches?.length > 0 ? `Failed batches: ${stats.failedBatches.length}` : "");
                    createSyncLogRecord({
                        status: stats?.status || "success",
                        syncType: "climbs",
                        mode,
                        durationSeconds,
                        startedAt,
                        completedAt,
                        areasProcessed: stats?.areasProcessed || 0,
                        climbsUpdated: stats?.climbsUpdated || 0,
                        pitchesUpdated: stats?.pitchesUpdated || 0,
                        requestsMade: stats?.requestsMade || 0,
                        errorMessage,
                        details: stats,
                        triggeredBy: "mcp",
                    });
                    return stats;
                } catch (err) {
                    const completedAt = new Date().toISOString();
                    const durationSeconds = Math.round((Date.now() - startTime) / 10) / 100;
                    createSyncLogRecord({
                        status: "error",
                        syncType: "climbs",
                        mode,
                        durationSeconds,
                        startedAt,
                        completedAt,
                        errorMessage: err?.message || String(err),
                        details: { error: err?.message || String(err) },
                        triggeredBy: "mcp",
                    });
                    throw err;
                }
            },
        },
    ];

    return createMcpServer({
        name: "pocket-climb",
        version: "1.0.0",
        instructions: "MCP server for PocketBase managing pocket-climb (PocketPages + PocketBase). Use pb_* tools for database operations and update_climbs_from_openbeta for climbing route synchronization.",
        tools: [
            ...pocketbaseTools(),
            ...climbTools,
        ],
    }).handle(e);
};

const handleMcpGet = (e) => e.json(405, { message: "Method Not Allowed. Use POST for MCP JSON-RPC 2.0 requests." });

routerAdd("POST", "/mcp", handleMcpPost, $apis.requireSuperuserAuth());
routerAdd("GET", "/mcp", handleMcpGet);
routerAdd("POST", "/api/mcp", handleMcpPost, $apis.requireSuperuserAuth());
routerAdd("GET", "/api/mcp", handleMcpGet);

