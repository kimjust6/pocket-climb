const {
    POCKET_AREAS,
    POCKET_CLIMBS,
    POCKET_PITCHES,
    POCKET_TICKS,
    POCKET_ORGANIZATIONS,
    POCKET_CLIMB_MEDIA,
    POCKET_SYNC_LOGS,
    POCKET_USERS,
    POCKET_COLLECTION_ADMIN_SETTINGS,
    OPENBETA_API_ENDPOINT,
} = require('./constants')
const {
    findUserByIdentity,
    authenticateUserWithPassword,
    getAuthRecordFromToken,
    getOAuthProviders,
    requestPasswordResetByEmail,
    registerNewUser,
} = require('./auth-queries');
const {
    createSyncLogRecord,
    getRecentSyncLogs,
    getLatestSyncLog,
} = require('./sync-logs');

module.exports = {
    POCKET_AREAS,
    POCKET_CLIMBS,
    POCKET_PITCHES,
    POCKET_TICKS,
    POCKET_ORGANIZATIONS,
    POCKET_CLIMB_MEDIA,
    POCKET_SYNC_LOGS,
    POCKET_USERS,
    findUserByIdentity,
    authenticateUserWithPassword,
    getAuthRecordFromToken,
    getOAuthProviders,
    requestPasswordResetByEmail,
    registerNewUser,
    getAreaByUuid,
    getAreasByNamePrefix,
    getAreasMapByUuids,
    getAreas,
    getAllActiveAreas,
    getHomepageDirectoryAreas,
    getDatabaseCatalogStats,
    getHomepageSettingsMap,
    getClimbByUuid,
    getClimbsByNamePrefix,
    getClimbs,
    getPitchesByClimbId,
    getTicksByClimbId,
    getClimbMediaByClimbIds,
    getClimbMediaById,
    getLatestSyncedMedia,
    createClimbMediaRecord,
    softDeleteClimbMediaRecord,
    getOrSyncAreaDetail,
    getOrSyncClimbDetail,
    upsertOpenBetaAreaRecord,
    upsertOpenBetaClimbRecord,
    hasRemoteClimbChanged,
    upsertOpenBetaPitchRecord,
    upsertOpenBetaMediaRecord,
    updateClimbsFromOpenBeta,
    sortLeafAreasForSync,
    getLastClimbsSyncStats,
    syncPendingMediaToImgur,
    createSyncLogRecord,
    getRecentSyncLogs,
    getLatestSyncLog,
}

function getAreaByUuid(uuidOrId) {
    if (!uuidOrId) return null;
    try {
        return $app.findFirstRecordByFilter(
            POCKET_AREAS,
            "(openbetaUuid = {:uuidOrId} || id = {:uuidOrId}) && isDeleted = false",
            { uuidOrId }
        );
    } catch (_) {
        return null;
    }
}

/**
 * Get areas by name prefix (used for slug fallback lookup)
 * @param {string} namePrefix
 * @returns {Array<Record>}
 */
function getAreasByNamePrefix(namePrefix) {
    if (!namePrefix) return [];
    try {
        return $app.findRecordsByFilter(
            POCKET_AREAS,
            "name ~ {:namePrefix} && isDeleted = false",
            "-totalClimbs,name",
            0,
            0,
            { namePrefix }
        ) || [];
    } catch (_) {
        return [];
    }
}

/**
 * Look up a map of OpenBeta UUID -> Area Record for a list of UUIDs
 * @param {Array<string>} uuids
 * @returns {Object<string, Record>}
 */
function getAreasMapByUuids(uuids = []) {
    const map = {};
    if (!Array.isArray(uuids) || uuids.length === 0) return map;
    for (let i = 0; i < uuids.length; i++) {
        const u = uuids[i];
        if (!u || map[u]) continue;
        const rec = getAreaByUuid(u);
        if (rec) {
            map[u] = rec;
        }
    }
    return map;
}

/**
 * Get a paginated list of areas
 * @param {number} page
 * @param {number} perPage
 * @param {string} query
 * @param {string} parentId
 * @returns {object}
 */
function getAreas(page = 1, perPage = 20, query = "", parentId = "") {
    const offset = (page - 1) * perPage;
    let filter = "isDeleted = false";
    const filterParams = {};

    if (query) {
        filter += " && (name ~ {:query} || description ~ {:query} || areaLocation ~ {:query} || shortCode ~ {:query})";
        filterParams.query = query;
    }
    if (parentId) {
        filter += " && (parent = {:parentId} || parentUuid = {:parentId})";
        filterParams.parentId = parentId;
    }

    const records = $app.findRecordsByFilter(
        POCKET_AREAS,
        filter,
        "leftRightIndex,name",
        perPage,
        offset,
        filterParams
    );

    const countResult = arrayOf(new DynamicModel({ total: 0 }));
    let queryBuilder = $app.db()
        .select("COUNT(*) as total")
        .from(POCKET_AREAS)
        .where($dbx.exp("isDeleted = 0"));

    if (query) {
        queryBuilder.andWhere(
            $dbx.exp(
                "(name LIKE {:query} OR description LIKE {:query} OR areaLocation LIKE {:query} OR shortCode LIKE {:query})",
                { query: `%${query}%` }
            )
        );
    }
    if (parentId) {
        queryBuilder.andWhere(
            $dbx.exp("(parent = {:parentId} OR parentUuid = {:parentId})", { parentId })
        );
    }

    queryBuilder.all(countResult);
    const totalItems = countResult[0]?.total || 0;
    const totalPages = Math.ceil(totalItems / perPage);

    return {
        items: records || [],
        totalItems,
        totalPages,
        page
    };
}

/**
 * Get a single climb record by OpenBeta UUID or PocketBase ID
 * @param {string} uuidOrId
 * @returns {Record|null}
 */
function getClimbByUuid(uuidOrId) {
    if (!uuidOrId) return null;
    try {
        return $app.findFirstRecordByFilter(
            POCKET_CLIMBS,
            "(openbetaUuid = {:uuidOrId} || id = {:uuidOrId}) && isDeleted = false",
            { uuidOrId }
        );
    } catch (_) {
        return null;
    }
}

/**
 * Get climbs by name prefix (used for slug fallback lookup)
 * @param {string} namePrefix
 * @returns {Array<Record>}
 */
function getClimbsByNamePrefix(namePrefix) {
    if (!namePrefix) return [];
    try {
        return $app.findRecordsByFilter(
            POCKET_CLIMBS,
            "name ~ {:namePrefix} && isDeleted = false",
            "name",
            50,
            0,
            { namePrefix }
        ) || [];
    } catch (_) {
        return [];
    }
}

/**
 * Get a paginated list of climbs
 * @param {number} page
 * @param {number} perPage
 * @param {string} query
 * @param {object} options - Optional { areaId, discipline, grade }
 * @returns {object}
 */
function getClimbs(page = 1, perPage = 20, query = "", options = {}) {
    const offset = (page - 1) * perPage;
    let filter = "isDeleted = false";
    const filterParams = {};
    const { areaId, discipline, grade } = options || {};

    if (query) {
        filter += " && (name ~ {:query} || description ~ {:query} || location ~ {:query} || fa ~ {:query} || gradeYds ~ {:query} || gradeVscale ~ {:query})";
        filterParams.query = query;
    }
    if (areaId) {
        filter += " && (area = {:areaId} || areaUuid = {:areaId})";
        filterParams.areaId = areaId;
    }
    if (discipline) {
        filter += " && disciplines ~ {:discipline}";
        filterParams.discipline = discipline;
    }
    if (grade) {
        filter += " && (gradeYds = {:grade} || gradeVscale = {:grade} || gradeFont = {:grade} || gradeFrench = {:grade})";
        filterParams.grade = grade;
    }

    const records = $app.findRecordsByFilter(
        POCKET_CLIMBS,
        filter,
        "leftRightIndex,name",
        perPage,
        offset,
        filterParams
    );

    const countResult = arrayOf(new DynamicModel({ total: 0 }));
    let queryBuilder = $app.db()
        .select("COUNT(*) as total")
        .from(POCKET_CLIMBS)
        .where($dbx.exp("isDeleted = 0"));

    if (query) {
        queryBuilder.andWhere(
            $dbx.exp(
                "(name LIKE {:query} OR description LIKE {:query} OR location LIKE {:query} OR fa LIKE {:query} OR gradeYds LIKE {:query} OR gradeVscale LIKE {:query})",
                { query: `%${query}%` }
            )
        );
    }
    if (areaId) {
        queryBuilder.andWhere(
            $dbx.exp("(area = {:areaId} OR areaUuid = {:areaId})", { areaId })
        );
    }
    if (discipline) {
        queryBuilder.andWhere(
            $dbx.exp("disciplines LIKE {:discipline}", { discipline: `%${discipline}%` })
        );
    }
    if (grade) {
        queryBuilder.andWhere(
            $dbx.exp("(gradeYds = {:grade} OR gradeVscale = {:grade} OR gradeFont = {:grade} OR gradeFrench = {:grade})", { grade })
        );
    }

    queryBuilder.all(countResult);
    const totalItems = countResult[0]?.total || 0;
    const totalPages = Math.ceil(totalItems / perPage);

    return {
        items: records || [],
        totalItems,
        totalPages,
        page
    };
}

/**
 * Get pitches for a climb ordered by pitchNumber
 * @param {string} climbIdOrUuid
 * @returns {Array<Record>}
 */
function getPitchesByClimbId(climbIdOrUuid) {
    if (!climbIdOrUuid) return [];
    return $app.findRecordsByFilter(
        POCKET_PITCHES,
        "(climb = {:climbIdOrUuid} || parentUuid = {:climbIdOrUuid}) && isDeleted = false",
        "pitchNumber",
        0,
        0,
        { climbIdOrUuid }
    ) || [];
}

/**
 * Get ticks for a climb ordered by dateClimbed descending
 * @param {string} climbIdOrUuid
 * @returns {Array<Record>}
 */
function getTicksByClimbId(climbIdOrUuid) {
    if (!climbIdOrUuid) return [];
    return $app.findRecordsByFilter(
        POCKET_TICKS,
        "(climb = {:climbIdOrUuid} || climbUuid = {:climbIdOrUuid}) && isDeleted = false",
        "-dateClimbed,-created",
        0,
        0,
        { climbIdOrUuid }
    ) || [];
}

/**
 * Get non-deleted media records for a list of climb IDs
 * @param {Array<string>} climbIds
 * @returns {Array<Record>}
 */
function getClimbMediaByClimbIds(climbIds = []) {
    if (!Array.isArray(climbIds) || climbIds.length === 0) return [];
    const uniqueIds = Array.from(new Set(climbIds.map((id) => String(id || "").trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const results = [];
    const chunkSize = 40;
    for (let start = 0; start < uniqueIds.length; start += chunkSize) {
        const chunk = uniqueIds.slice(start, start + chunkSize);
        const filterParams = {};
        const clauses = chunk.map((id, i) => {
            filterParams[`cid${i}`] = id;
            return `climb = {:cid${i}}`;
        }).join(" || ");

        try {
            const batch = $app.findRecordsByFilter(
                POCKET_CLIMB_MEDIA,
                `isDeleted = false && (${clauses})`,
                "-created",
                0,
                0,
                filterParams
            ) || [];
            results.push(...batch);
        } catch (err) {
            $app.logger().error("Failed to query climb media batch", "error", err);
        }
    }
    return results;
}

/**
 * Fetch the latest synced non-deleted climb_media records with their associated climb & area records
 * @param {number} [limit=12]
 * @returns {{ mediaRecords: Array<Record>, climbsById: object, areasById: object }}
 */
function getLatestSyncedMedia(limit = 12) {
    const maxLimit = Math.min(Math.max(parseInt(limit, 10) || 12, 1), 24);
    let mediaRecords = [];
    try {
        const imgurRecords = $app.findRecordsByFilter(
            POCKET_CLIMB_MEDIA,
            "isDeleted = false && mediaUrl ~ 'i.imgur.com/'",
            "-updated,-created,-uploadTime",
            maxLimit,
            0
        ) || [];
        mediaRecords = imgurRecords.slice();

        if (mediaRecords.length < maxLimit) {
            const remaining = maxLimit - mediaRecords.length;
            const fallbackRecords = $app.findRecordsByFilter(
                POCKET_CLIMB_MEDIA,
                "isDeleted = false && mediaUrl != '' && mediaUrl !~ 'i.imgur.com/'",
                "-created,-uploadTime",
                remaining,
                0
            ) || [];
            mediaRecords = mediaRecords.concat(fallbackRecords);
        }
    } catch (err) {
        $app.logger().error("Failed to query latest synced media", "error", err);
        mediaRecords = [];
    }

    const fetchByIds = (collectionName, ids) => {
        const map = {};
        const uniqueIds = Array.from(new Set((ids || []).map((id) => String(id || "").trim()).filter(Boolean)));
        if (uniqueIds.length === 0) return map;

        const chunkSize = 40;
        for (let start = 0; start < uniqueIds.length; start += chunkSize) {
            const chunk = uniqueIds.slice(start, start + chunkSize);
            const filterParams = {};
            const clauses = chunk.map((id, i) => {
                filterParams[`id${i}`] = id;
                return `id = {:id${i}}`;
            }).join(" || ");

            try {
                const batch = $app.findRecordsByFilter(
                    collectionName,
                    `isDeleted = false && (${clauses})`,
                    "",
                    0,
                    0,
                    filterParams
                ) || [];
                for (let i = 0; i < batch.length; i++) {
                    map[batch[i].id] = batch[i];
                }
            } catch (err) {
                $app.logger().error(`Failed to batch query ${collectionName}`, "error", err);
            }
        }
        return map;
    };

    const climbIds = mediaRecords.map((m) => m.getString("climb"));
    const climbsById = fetchByIds(POCKET_CLIMBS, climbIds);

    const areaIds = [];
    for (let i = 0; i < mediaRecords.length; i++) {
        const areaId = mediaRecords[i].getString("area");
        if (areaId) areaIds.push(areaId);
        const climbId = mediaRecords[i].getString("climb");
        const climbRec = climbId ? climbsById[climbId] : null;
        if (climbRec) {
            const climbAreaId = climbRec.getString("area");
            if (climbAreaId) areaIds.push(climbAreaId);
        }
    }
    const areasById = fetchByIds(POCKET_AREAS, areaIds);

    return {
        mediaRecords,
        climbsById,
        areasById,
    };
}

/**
 * Find a single non-deleted climb_media record by ID
 * @param {string} mediaId
 * @returns {Record|null}
 */
function getClimbMediaById(mediaId) {
    if (!mediaId || typeof mediaId !== "string") return null;
    try {
        return $app.findFirstRecordByFilter(
            POCKET_CLIMB_MEDIA,
            "id = {:mediaId} && isDeleted = false",
            { mediaId: mediaId.trim() }
        );
    } catch (_) {
        return null;
    }
}

/**
 * Create a new climb_media record for an uploaded image URL (e.g., Imgur)
 * @param {object} params
 * @returns {Record|null}
 */
function createClimbMediaRecord({
    climbRecord,
    user = null,
    mediaUrl = "",
    width = 0,
    height = 0,
    format = "",
    size = 0,
    imgurId = ""
} = {}) {
    if (!climbRecord || !climbRecord.id || !mediaUrl) return null;

    const collection = $app.findCollectionByNameOrId(POCKET_CLIMB_MEDIA);
    if (!collection) return null;

    const record = new Record(collection);
    record.set("mediaUrl", String(mediaUrl).trim());
    record.set("climb", climbRecord.id);

    const areaId = typeof climbRecord.getString === "function" ? climbRecord.getString("area") : "";
    if (areaId) {
        record.set("area", areaId);
    }

    if (user && user.id) {
        record.set("user", user.id);
        const displayUsername = String(
            user.displayName || user.name || user.username || (user.email ? user.email.split("@")[0] : "")
        ).trim();
        if (displayUsername) {
            record.set("username", displayUsername);
        }
    }

    const intWidth = parseInt(width, 10);
    const intHeight = parseInt(height, 10);
    const intSize = parseInt(size, 10);
    if (Number.isFinite(intWidth) && intWidth > 0) record.set("width", intWidth);
    if (Number.isFinite(intHeight) && intHeight > 0) record.set("height", intHeight);
    if (Number.isFinite(intSize) && intSize > 0) record.set("size", intSize);

    const cleanFormat = String(format || "").trim().toLowerCase().replace(/^image\//, "");
    if (cleanFormat) {
        record.set("format", cleanFormat.slice(0, 16));
    }

    record.set("uploadTime", new Date().toISOString());
    record.set("entityTags", imgurId ? { source: "imgur", imgurId: String(imgurId) } : { source: "imgur" });
    record.set("isDeleted", false);

    $app.save(record);
    return record;
}

/**
 * Soft-delete a climb_media record after verifying ownership
 * @param {string} mediaId
 * @param {string} userId
 * @returns {{ ok: boolean, status: number, error?: string }}
 */
function softDeleteClimbMediaRecord(mediaId, userId) {
    const record = getClimbMediaById(mediaId);
    if (!record) {
        return { ok: false, status: 404, error: "Photo not found." };
    }
    const ownerId = record.getString("user");
    if (!userId || !ownerId || ownerId !== userId) {
        return { ok: false, status: 403, error: "You can only delete photos you uploaded." };
    }
    record.set("isDeleted", true);
    $app.save(record);
    return { ok: true, status: 200 };
}

/**
 * Get homepage/site configuration records from `admin_settings` collection in PocketBase
 * @returns {Object<string, string>}
 */
function getHomepageSettingsMap() {
    const map = {};
    try {
        const records = $app.findRecordsByFilter(
            POCKET_COLLECTION_ADMIN_SETTINGS,
            "category = 'HOMEPAGE'",
            "key",
            0,
            0
        ) || [];
        for (let i = 0; i < records.length; i++) {
            const r = records[i];
            const k = r.getString("key");
            if (k) {
                map[k] = r.getString("value");
            }
        }
    } catch (_) { }
    return map;
}

/**
 * Get all non-deleted areas sorted by leftRightIndex and name
 * @returns {Array<Record>}
 */
function getAllActiveAreas() {
    try {
        return $app.findRecordsByFilter(
            POCKET_AREAS,
            "isDeleted = false",
            "leftRightIndex,name",
            0,
            0
        ) || [];
    } catch (_) {
        return [];
    }
}

/**
 * Get homepage directory areas (root countries, direct children of countries/US states, and destination areas) from PocketBase
 * @returns {Array<Record>}
 */
function getHomepageDirectoryAreas() {
    try {
        const roots = $app.findRecordsByFilter(
            POCKET_AREAS,
            "isDeleted = false && parentUuid = ''",
            "leftRightIndex,name",
            0,
            0
        ) || [];

        const rootUuids = roots
            .map((r) => r.getString("openbetaUuid"))
            .filter(Boolean);

        let filter = "isDeleted = false && (parentUuid = '' || isDestination = true";
        const filterParams = {};
        for (let i = 0; i < rootUuids.length; i++) {
            const paramKey = `rootUuid${i}`;
            filter += ` || parentUuid = {:${paramKey}}`;
            filterParams[paramKey] = rootUuids[i];
        }
        filter += ")";

        return $app.findRecordsByFilter(
            POCKET_AREAS,
            filter,
            "leftRightIndex,name",
            0,
            0,
            filterParams
        ) || [];
    } catch (_) {
        return [];
    }
}

/**
 * Query aggregate catalog counts directly from PocketBase SQLite tables (`isDeleted = 0`)
 * @param {string} [usaUuid]
 * @returns {{ totalCountries: number, totalStates: number, totalAreas: number, totalDestinations: number, totalClimbs: number, totalTicks: number, totalOrganizations: number }}
 */
function getDatabaseCatalogStats(usaUuid = "") {
    const queryCount = (table, whereClause = "isDeleted = 0", params = {}) => {
        try {
            const res = arrayOf(new DynamicModel({ total: 0 }));
            $app.db()
                .select("COUNT(*) as total")
                .from(table)
                .where($dbx.exp(whereClause, params))
                .all(res);
            return res[0]?.total || 0;
        } catch (_) {
            return 0;
        }
    };

    const totalCountries = queryCount(POCKET_AREAS, "isDeleted = 0 AND parentUuid = ''");
    const totalStates = usaUuid
        ? queryCount(POCKET_AREAS, "isDeleted = 0 AND parentUuid = {:usaUuid}", { usaUuid })
        : 0;
    const totalAreas = queryCount(POCKET_AREAS, "isDeleted = 0");
    const totalDestinations = queryCount(POCKET_AREAS, "isDeleted = 0 AND isDestination = 1");
    const totalClimbs = queryCount(POCKET_CLIMBS, "isDeleted = 0");
    const totalTicks = queryCount(POCKET_TICKS, "isDeleted = 0");
    const totalOrganizations = queryCount(POCKET_ORGANIZATIONS, "isDeleted = 0");

    return {
        totalCountries,
        totalStates,
        totalAreas,
        totalDestinations,
        totalClimbs,
        totalTicks,
        totalOrganizations
    };
}

/**
 * Upsert an OpenBeta Area object into the `areas` collection
 * @param {object} areaObj
 * @param {string} [overrideParentUuid]
 * @param {string} [parentRecordId]
 * @returns {Record|null}
 */
function upsertOpenBetaAreaRecord(areaObj, overrideParentUuid, parentRecordId, customApp = null) {
    if (!areaObj || !areaObj.uuid) return null;
    const app = customApp || $app;
    try {
        const collection = app.findCollectionByNameOrId(POCKET_AREAS);
        if (!collection) return null;

        let record = null;
        try {
            record = app.findFirstRecordByFilter(
                POCKET_AREAS,
                "openbetaUuid = {:uuid}",
                { uuid: areaObj.uuid }
            );
        } catch (_) {
            record = null;
        }

        const isNew = !record;
        if (isNew) {
            record = new Record(collection);
        }

        const ancestors = Array.isArray(areaObj.ancestors) ? areaObj.ancestors : [];
        const selfIdx = ancestors.indexOf(areaObj.uuid);
        const derivedParentUuid = selfIdx > 0
            ? ancestors[selfIdx - 1]
            : (ancestors.length >= 2 ? ancestors[ancestors.length - 2] : "");
        const finalParentUuid = derivedParentUuid
            || (typeof overrideParentUuid === "string" ? overrideParentUuid : "")
            || (isNew ? "" : record.getString("parentUuid"));

        let resolvedParentId = parentRecordId || "";
        if (finalParentUuid && (!resolvedParentId || (overrideParentUuid && finalParentUuid !== overrideParentUuid))) {
            try {
                const parentRec = app.findFirstRecordByFilter(
                    POCKET_AREAS,
                    "openbetaUuid = {:pUuid}",
                    { pUuid: finalParentUuid }
                );
                if (parentRec) {
                    resolvedParentId = parentRec.id;
                }
            } catch (_) { }
        }

        record.set("openbetaUuid", areaObj.uuid);
        record.set("openbetaId", String(areaObj.id || areaObj.metadata?.area_id || ""));
        record.set("mpId", String(areaObj.metadata?.mp_id || ""));
        record.set("name", String(areaObj.area_name || areaObj.areaName || "Unknown Area"));
        record.set("shortCode", String(areaObj.shortCode || record.getString("shortCode") || ""));
        if (finalParentUuid) {
            record.set("parentUuid", finalParentUuid);
        }
        if (resolvedParentId) {
            record.set("parent", resolvedParentId);
        }
        if (Array.isArray(areaObj.pathTokens)) {
            record.set("pathTokens", areaObj.pathTokens);
        }
        if (ancestors.length > 0) {
            record.set("ancestors", ancestors);
        }
        record.set("gradeContext", String(areaObj.gradeContext || "US"));
        if (typeof areaObj.metadata?.lat === "number" && typeof areaObj.metadata?.lng === "number") {
            record.set("coordinates", {
                lon: areaObj.metadata.lng,
                lat: areaObj.metadata.lat
            });
        }
        if (areaObj.metadata?.bbox) {
            record.set("bbox", areaObj.metadata.bbox);
        }
        if (typeof areaObj.metadata?.leftRightIndex === "number") {
            record.set("leftRightIndex", areaObj.metadata.leftRightIndex);
        }
        if (isNew) {
            record.set("isDestination", Boolean(areaObj.metadata?.isDestination));
        }
        record.set("isLeaf", Boolean(areaObj.metadata?.leaf));
        record.set("isBoulder", Boolean(areaObj.metadata?.isBoulder));
        if (typeof areaObj.totalClimbs === "number") {
            record.set("totalClimbs", areaObj.totalClimbs);
        }
        if (typeof areaObj.density === "number") {
            record.set("density", areaObj.density);
        }
        if (areaObj.content?.description) {
            record.set("description", String(areaObj.content.description));
        }
        if (areaObj.content?.areaLocation) {
            record.set("areaLocation", String(areaObj.content.areaLocation));
        }
        if (areaObj.content) {
            record.set("content", areaObj.content);
        }
        if (areaObj.metadata) {
            record.set("metadata", areaObj.metadata);
        }
        if (areaObj.aggregate) {
            record.set("aggregate", areaObj.aggregate);
        }
        if (areaObj.pathHash) {
            record.set("pathHash", String(areaObj.pathHash));
        }
        if (areaObj.polygon) {
            record.set("polygon", areaObj.polygon);
        }
        if (areaObj.authorMetadata) {
            record.set("authorMetadata", areaObj.authorMetadata);
            const createdBy = areaObj.authorMetadata.createdByUser?.displayName || areaObj.authorMetadata.createdByUser;
            const updatedBy = areaObj.authorMetadata.updatedByUser?.displayName || areaObj.authorMetadata.updatedByUser;
            if (createdBy) {
                record.set("createdByUser", String(createdBy));
            }
            if (updatedBy) {
                record.set("updatedByUser", String(updatedBy));
            }
        }
        record.set("isDeleted", false);

        app.save(record);

        if (options && typeof options === "object") {
            options.lastAction = isNewRecord ? "created" : "updated";
        }
        return record;
    } catch (err) {
        $app.logger().error("Failed to upsert OpenBeta area record", "uuid", areaObj?.uuid, "error", err);
        return null;
    }
}

/**
 * Upsert an OpenBeta Climb object into the `climbs` collection
 * @param {object} climbObj
 * @param {string} areaUuid
 * @param {string} areaRecordId
 * @returns {Record|null}
 */
function upsertOpenBetaClimbRecord(climbObj, areaUuid, areaRecordId, parentAreaObj = null, customApp = null, options = null) {
    if (!climbObj || !climbObj.uuid) return null;
    const app = customApp || $app;
    try {
        const collection = app.findCollectionByNameOrId(POCKET_CLIMBS);
        if (!collection) return null;

        let record = null;
        try {
            record = app.findFirstRecordByFilter(
                POCKET_CLIMBS,
                "openbetaUuid = {:uuid}",
                { uuid: climbObj.uuid }
            );
        } catch (_) {
            record = null;
        }

        const isNewRecord = !record;
        if (record && options?.onlyChanged && !hasRemoteClimbChanged(record, climbObj)) {
            if (typeof options === "object") {
                options.lastAction = "skipped";
            }
            return record;
        }

        if (!record) {
            record = new Record(collection);
        }

        const typeObj = climbObj.type || {};
        const disciplineKeys = [
            "trad",
            "sport",
            "bouldering",
            "deepwatersolo",
            "alpine",
            "snow",
            "ice",
            "mixed",
            "aid",
            "tr"
        ];
        const activeDisciplines = disciplineKeys.filter((k) => Boolean(typeObj[k]));
        const pitchesArr = Array.isArray(climbObj.pitches) ? climbObj.pitches : [];

        record.set("openbetaUuid", climbObj.uuid);
        record.set("openbetaId", String(climbObj.id || climbObj.metadata?.climb_id || ""));
        record.set("mpId", String(climbObj.metadata?.mp_id || ""));
        record.set("name", String(climbObj.name || "Unnamed Climb"));
        if (areaRecordId) {
            record.set("area", areaRecordId);
        }
        if (areaUuid) {
            record.set("areaUuid", areaUuid);
        }
        record.set("fa", String(climbObj.fa || ""));
        if (typeof climbObj.length === "number") {
            record.set("length", climbObj.length);
        }
        if (typeof climbObj.boltsCount === "number") {
            record.set("boltsCount", climbObj.boltsCount);
        }
        record.set("pitchesCount", pitchesArr.length > 0 ? pitchesArr.length : 1);
        if (climbObj.safety) {
            record.set("safety", String(climbObj.safety));
        }
        record.set("gradeContext", String(climbObj.gradeContext || "US"));
        record.set("gradeYds", String(climbObj.grades?.yds || ""));
        record.set("gradeVscale", String(climbObj.grades?.vscale || ""));
        record.set("gradeFont", String(climbObj.grades?.font || ""));
        record.set("gradeFrench", String(climbObj.grades?.french || ""));
        record.set("gradeEwbank", String(climbObj.grades?.ewbank || ""));
        record.set("gradeBrazilianCrux", String(climbObj.grades?.brazilianCrux || ""));
        record.set("gradeUiaa", String(climbObj.grades?.uiaa || ""));
        record.set("gradeWi", String(climbObj.grades?.wi || ""));
        record.set("disciplines", activeDisciplines);
        record.set("isTrad", Boolean(typeObj.trad));
        record.set("isSport", Boolean(typeObj.sport));
        record.set("isBouldering", Boolean(typeObj.bouldering));
        record.set("isTr", Boolean(typeObj.tr));
        record.set("isAlpine", Boolean(typeObj.alpine));
        record.set("isIce", Boolean(typeObj.ice));
        record.set("isMixed", Boolean(typeObj.mixed));
        record.set("isAid", Boolean(typeObj.aid));
        record.set("isDeepwatersolo", Boolean(typeObj.deepwatersolo));
        record.set("isSnow", Boolean(typeObj.snow));
        if (typeof climbObj.metadata?.lat === "number" && typeof climbObj.metadata?.lng === "number") {
            record.set("coordinates", {
                lon: climbObj.metadata.lng,
                lat: climbObj.metadata.lat
            });
        }
        if (typeof climbObj.metadata?.leftRightIndex === "number") {
            record.set("leftRightIndex", climbObj.metadata.leftRightIndex);
        }
        record.set("description", String(climbObj.content?.description || ""));
        record.set("location", String(climbObj.content?.location || ""));
        record.set("protection", String(climbObj.content?.protection || ""));
        const finalPathTokens = Array.isArray(climbObj.pathTokens) && climbObj.pathTokens.length > 0
            ? climbObj.pathTokens
            : (Array.isArray(parentAreaObj?.pathTokens) ? parentAreaObj.pathTokens : []);
        const finalAncestors = Array.isArray(climbObj.ancestors) && climbObj.ancestors.length > 0
            ? climbObj.ancestors
            : (Array.isArray(parentAreaObj?.ancestors) ? parentAreaObj.ancestors : []);
        if (finalPathTokens.length > 0) {
            record.set("pathTokens", finalPathTokens);
        }
        if (finalAncestors.length > 0) {
            record.set("ancestors", finalAncestors);
        }
        if (climbObj.grades) {
            record.set("grades", climbObj.grades);
        }
        if (climbObj.type) {
            record.set("type", climbObj.type);
        }
        if (climbObj.content) {
            record.set("content", climbObj.content);
        }
        if (climbObj.metadata) {
            record.set("metadata", climbObj.metadata);
        }
        if (climbObj.authorMetadata) {
            record.set("authorMetadata", climbObj.authorMetadata);
            const createdBy = climbObj.authorMetadata.createdByUser?.displayName || climbObj.authorMetadata.createdByUser;
            const updatedBy = climbObj.authorMetadata.updatedByUser?.displayName || climbObj.authorMetadata.updatedByUser;
            if (createdBy) {
                record.set("createdByUser", String(createdBy));
            }
            if (updatedBy) {
                record.set("updatedByUser", String(updatedBy));
            }
        }
        record.set("isDeleted", false);

        app.save(record);

        if (options && typeof options === "object") {
            options.lastAction = isNewRecord ? "created" : "updated";
        }

        // Upsert child pitches if provided
        if (pitchesArr.length > 0) {
            for (let pIdx = 0; pIdx < pitchesArr.length; pIdx++) {
                upsertOpenBetaPitchRecord(pitchesArr[pIdx], climbObj.uuid, record.id, pIdx + 1, app);
            }
        }

        // Upsert climb media if provided
        const mediaArr = Array.isArray(climbObj.media) ? climbObj.media : [];
        for (let mIdx = 0; mIdx < mediaArr.length; mIdx++) {
            upsertOpenBetaMediaRecord(mediaArr[mIdx], { areaId: areaRecordId, climbId: record.id }, app);
        }

        // Upsert climb ticks if provided
        const ticksArr = Array.isArray(climbObj.ticks) ? climbObj.ticks : [];
        for (let tIdx = 0; tIdx < ticksArr.length; tIdx++) {
            upsertOpenBetaTickRecord(ticksArr[tIdx], climbObj.uuid, record.id, climbObj.name, app);
        }

        return record;
    } catch (err) {
        $app.logger().error("Failed to upsert OpenBeta climb record", "uuid", climbObj?.uuid, "error", err);
        return null;
    }
}

/**
 * Upsert an OpenBeta Pitch object into the `pitches` collection
 */
function upsertOpenBetaPitchRecord(pitchObj, climbUuid, climbRecordId, defaultPitchNum = 1, customApp = null) {
    if (!pitchObj || !climbRecordId) return null;
    const app = customApp || $app;
    try {
        const collection = app.findCollectionByNameOrId(POCKET_PITCHES);
        if (!collection) return null;

        const pitchNum = typeof pitchObj.pitchNumber === "number" ? pitchObj.pitchNumber : defaultPitchNum;
        let record = null;
        try {
            record = app.findFirstRecordByFilter(
                POCKET_PITCHES,
                "climb = {:climbId} && pitchNumber = {:pitchNum}",
                { climbId: climbRecordId, pitchNum }
            );
        } catch (_) {
            record = null;
        }
        if (!record) {
            record = new Record(collection);
        }

        const pType = pitchObj.type || {};
        const disciplineKeys = ["trad", "sport", "bouldering", "deepwatersolo", "alpine", "snow", "ice", "mixed", "aid", "tr"];
        const pDiscs = disciplineKeys.filter((k) => Boolean(pType[k]));

        record.set("openbetaId", String(pitchObj.id || ""));
        record.set("climb", climbRecordId);
        record.set("parentUuid", String(pitchObj.parentId || climbUuid || ""));
        record.set("pitchNumber", pitchNum);
        if (typeof pitchObj.length === "number") {
            record.set("length", pitchObj.length);
        }
        if (typeof pitchObj.boltsCount === "number") {
            record.set("boltsCount", pitchObj.boltsCount);
        }
        record.set("description", String(pitchObj.description || ""));
        record.set("gradeYds", String(pitchObj.grades?.yds || ""));
        record.set("gradeVscale", String(pitchObj.grades?.vscale || ""));
        record.set("gradeFrench", String(pitchObj.grades?.french || ""));
        record.set("gradeFont", String(pitchObj.grades?.font || ""));
        record.set("gradeEwbank", String(pitchObj.grades?.ewbank || ""));
        record.set("gradeBrazilianCrux", String(pitchObj.grades?.brazilianCrux || ""));
        record.set("gradeUiaa", String(pitchObj.grades?.uiaa || ""));
        record.set("gradeWi", String(pitchObj.grades?.wi || ""));
        record.set("disciplines", pDiscs);
        if (pitchObj.grades) record.set("grades", pitchObj.grades);
        if (pitchObj.type) record.set("type", pitchObj.type);
        record.set("isDeleted", false);

        app.save(record);

        if (options && typeof options === "object") {
            options.lastAction = isNewRecord ? "created" : "updated";
        }
        return record;
    } catch (_) {
        return null;
    }
}

/**
 * Upsert an OpenBeta Media object into the `climb_media` collection
 */
function upsertOpenBetaMediaRecord(mediaObj, { areaId = "", climbId = "" } = {}, customApp = null) {
    if (!mediaObj || !mediaObj.mediaUrl) return null;
    const app = customApp || $app;
    try {
        const collection = app.findCollectionByNameOrId(POCKET_CLIMB_MEDIA);
        if (!collection) return null;

        const rawUrl = String(mediaObj.mediaUrl).trim();
        const fullUrl = rawUrl.startsWith("http")
            ? rawUrl
            : (rawUrl.startsWith("/") ? `https://media.openbeta.io${rawUrl}` : `https://media.openbeta.io/${rawUrl}`);

        let record = null;
        try {
            const filterParts = [
                "mediaUrl = {:rawUrl}",
                "originalUrl = {:rawUrl}",
                "originalUrl = {:fullUrl}",
            ];
            const filterParams = { rawUrl, fullUrl };
            if (mediaObj.id) {
                filterParts.unshift("openbetaId = {:obId}");
                filterParams.obId = String(mediaObj.id);
            }
            record = app.findFirstRecordByFilter(
                POCKET_CLIMB_MEDIA,
                filterParts.join(" || "),
                filterParams
            );
        } catch (_) {
            record = null;
        }
        if (!record) {
            record = new Record(collection);
        }

        const existingMediaUrl = record.getString("mediaUrl") || "";
        const hasImgurUrl = /i\.imgur\.com\//i.test(existingMediaUrl);

        record.set("openbetaId", String(mediaObj.id || ""));
        if (!hasImgurUrl) {
            record.set("mediaUrl", rawUrl);
        }
        if (mediaObj.originalUrl) {
            record.set("originalUrl", String(mediaObj.originalUrl));
        } else if (!record.getString("originalUrl") && rawUrl) {
            record.set("originalUrl", fullUrl);
        }
        if (areaId) record.set("area", areaId);
        if (climbId) record.set("climb", climbId);
        if (typeof mediaObj.width === "number") record.set("width", mediaObj.width);
        if (typeof mediaObj.height === "number") record.set("height", mediaObj.height);
        record.set("format", String(mediaObj.format || ""));
        if (typeof mediaObj.size === "number") record.set("size", mediaObj.size);
        const userObj = mediaObj.user || mediaObj.userProfile || {};
        record.set("username", String(mediaObj.username || userObj.username || userObj.displayName || ""));
        record.set("userUuid", String(mediaObj.userUuid || userObj.userUuid || ""));
        if (mediaObj.uploadTime) record.set("uploadTime", String(mediaObj.uploadTime));
        if (mediaObj.entityTags) record.set("entityTags", mediaObj.entityTags);
        if (mediaObj.userProfile || mediaObj.user) record.set("userProfile", mediaObj.userProfile || mediaObj.user);
        record.set("isDeleted", false);

        app.save(record);
        return record;
    } catch (_) {
        return null;
    }
}

/**
 * Upsert an OpenBeta Tick object into the `ticks` collection
 */
function upsertOpenBetaTickRecord(tickObj, climbUuid, climbRecordId, climbName = "", customApp = null) {
    if (!tickObj || !climbUuid) return null;
    const app = customApp || $app;
    try {
        const collection = app.findCollectionByNameOrId(POCKET_TICKS);
        if (!collection) return null;

        const openbetaId = String(tickObj._id || "");
        let record = null;
        if (openbetaId) {
            try {
                record = app.findFirstRecordByFilter(
                    POCKET_TICKS,
                    "openbetaId = {:obId}",
                    { obId: openbetaId }
                );
            } catch (_) {
                record = null;
            }
        }
        if (!record) {
            record = new Record(collection);
        }

        record.set("openbetaId", openbetaId);
        if (climbRecordId) record.set("climb", climbRecordId);
        record.set("climbUuid", climbUuid);
        record.set("name", String(tickObj.name || climbName || ""));
        record.set("openbetaUserId", String(tickObj.userId || ""));
        record.set("style", String(tickObj.style || ""));
        record.set("attemptType", String(tickObj.attemptType || ""));
        if (tickObj.dateClimbed) record.set("dateClimbed", String(tickObj.dateClimbed));
        record.set("grade", String(tickObj.grade || ""));
        record.set("notes", String(tickObj.notes || ""));
        record.set("source", String(tickObj.source || "OB"));
        if (tickObj.userProfile) record.set("userProfile", tickObj.userProfile);
        record.set("isDeleted", false);

        app.save(record);

        if (options && typeof options === "object") {
            options.lastAction = isNewRecord ? "created" : "updated";
        }
        return record;
    } catch (_) {
        return null;
    }
}

/**
 * Get an area and its immediate sub-areas and climbs from PocketBase,
 * syncing from OpenBeta GraphQL API on-demand if children/climbs are not yet cached locally.
 * @param {string} idOrUuid
 * @returns {{ areaRecord: Record|null, childAreas: Array<Record>, climbs: Array<Record>, isDescendantClimbs: boolean }}
 */
function getOrSyncAreaDetail(idOrUuid) {
    if (!idOrUuid || typeof idOrUuid !== "string") {
        return { areaRecord: null, childAreas: [], climbs: [], isDescendantClimbs: false };
    }

    let areaRecord = getAreaByUuid(idOrUuid);
    const uuid = areaRecord ? (areaRecord.getString("openbetaUuid") || idOrUuid) : idOrUuid;
    const recId = areaRecord?.id || idOrUuid;

    let childAreas = $app.findRecordsByFilter(
        POCKET_AREAS,
        "(parentUuid = {:uuid} || parent = {:id}) && isDeleted = false",
        "leftRightIndex,name",
        0,
        0,
        { uuid, id: recId }
    ) || [];

    let climbs = $app.findRecordsByFilter(
        POCKET_CLIMBS,
        "(areaUuid = {:uuid} || area = {:id}) && isDeleted = false",
        "leftRightIndex,name",
        0,
        0,
        { uuid, id: recId }
    ) || [];

    const isUuidFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid);
    const needsSync = isUuidFormat && (
        !areaRecord || (
            childAreas.length === 0 &&
            climbs.length === 0
        )
    );

    if (needsSync && typeof $http !== "undefined") {
        const startedAt = new Date().toISOString();
        const syncStartTime = Date.now();
        let syncStatus = "success";
        let areasSyncedCount = 0;
        let climbsSyncedCount = 0;
        let pitchesSyncedCount = 0;
        let syncError = "";
        try {
            const gqlQuery = `query GetArea($uuid: ID!) {
                area(uuid: $uuid) {
                    id
                    uuid
                    area_name
                    shortCode
                    totalClimbs
                    density
                    pathTokens
                    ancestors
                    gradeContext
                    content { description areaLocation }
                    metadata { isDestination leaf isBoulder lat lng bbox leftRightIndex mp_id area_id }
                    authorMetadata {
                        createdAt
                        createdBy
                        createdByUser
                        updatedAt
                        updatedBy
                        updatedByUser
                    }
                    children {
                        id
                        uuid
                        area_name
                        shortCode
                        totalClimbs
                        density
                        pathTokens
                        ancestors
                        gradeContext
                        content { description areaLocation }
                        metadata { isDestination leaf isBoulder lat lng bbox leftRightIndex mp_id area_id }
                    }
                    climbs {
                        id
                        uuid
                        name
                        fa
                        length
                        boltsCount
                        safety
                        gradeContext
                        grades { yds vscale font french ewbank brazilianCrux uiaa wi }
                        type { trad sport bouldering tr alpine ice mixed aid deepwatersolo snow }
                        metadata { lat lng leftRightIndex mp_id climb_id }
                        content { description location protection }
                        pathTokens
                        ancestors
                        authorMetadata {
                            createdAt
                            createdBy
                            createdByUser
                            updatedAt
                            updatedBy
                            updatedByUser
                        }
                        pitches {
                            id
                            parentId
                            pitchNumber
                            length
                            boltsCount
                            description
                            grades { yds vscale font french ewbank brazilianCrux uiaa wi }
                            type { trad sport bouldering tr alpine ice mixed aid deepwatersolo snow }
                        }
                        media {
                            id
                            mediaUrl
                            width
                            height
                            format
                            size
                            username
                            user { userUuid username displayName }
                            uploadTime
                        }
                        ticks {
                            _id
                            name
                            userId
                            style
                            attemptType
                            dateClimbed
                            grade
                            notes
                            source
                        }
                    }
                }
            }`;

            const res = $http.send({
                url: OPENBETA_API_ENDPOINT,
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    query: gqlQuery,
                    variables: { uuid }
                }),
                timeout: 15
            });

            if (res && res.statusCode >= 200 && res.statusCode < 300) {
                const payload = typeof res.json === "object" && res.json !== null
                    ? res.json
                    : JSON.parse(res.raw || "{}");
                const remoteArea = payload?.data?.area;
                if (remoteArea && remoteArea.uuid) {
                    areaRecord = upsertOpenBetaAreaRecord(remoteArea) || areaRecord;
                    const parentId = areaRecord?.id || "";

                    const remoteChildren = Array.isArray(remoteArea.children) ? remoteArea.children : [];
                    for (let i = 0; i < remoteChildren.length; i++) {
                        const ch = remoteChildren[i];
                        if (ch && ch.uuid && ch.area_name !== "Test Area 2014") {
                            upsertOpenBetaAreaRecord(ch, remoteArea.uuid, parentId);
                        }
                    }

                    const remoteClimbs = Array.isArray(remoteArea.climbs) ? remoteArea.climbs : [];
                    for (let i = 0; i < remoteClimbs.length; i++) {
                        const cl = remoteClimbs[i];
                        if (cl && cl.uuid) {
                            upsertOpenBetaClimbRecord(cl, remoteArea.uuid, parentId, remoteArea);
                            pitchesSyncedCount += Array.isArray(cl.pitches) ? cl.pitches.length : 0;
                        }
                    }

                    areasSyncedCount = 1 + remoteChildren.length;
                    climbsSyncedCount = remoteClimbs.length;

                    childAreas = $app.findRecordsByFilter(
                        POCKET_AREAS,
                        "(parentUuid = {:uuid} || parent = {:id}) && isDeleted = false",
                        "leftRightIndex,name",
                        0,
                        0,
                        { uuid, id: parentId }
                    ) || [];

                    climbs = $app.findRecordsByFilter(
                        POCKET_CLIMBS,
                        "(areaUuid = {:uuid} || area = {:id}) && isDeleted = false",
                        "leftRightIndex,name",
                        0,
                        0,
                        { uuid, id: parentId }
                    ) || [];
                }
            } else {
                syncStatus = "error";
                syncError = `OpenBeta area sync returned HTTP ${res?.statusCode || "unknown"}`;
            }
        } catch (err) {
            syncStatus = "error";
            syncError = err?.message || String(err);
            $app.logger().error("On-demand OpenBeta area sync failed", "uuid", uuid, "error", err);
        }

        createSyncLogRecord({
            status: syncStatus,
            syncType: "area_detail",
            mode: "on_demand",
            durationSeconds: Math.round((Date.now() - syncStartTime) / 10) / 100,
            startedAt,
            completedAt: new Date().toISOString(),
            areasProcessed: areasSyncedCount,
            climbsUpdated: climbsSyncedCount,
            pitchesUpdated: pitchesSyncedCount,
            requestsMade: 1,
            errorMessage: syncError,
            details: { uuid, areaName: areaRecord?.getString?.("name") || "" },
            triggeredBy: "on_demand",
        });
    }

    if (childAreas.length === 0 && isUuidFormat) {
        try {
            const descAreas = $app.findRecordsByFilter(
                POCKET_AREAS,
                "ancestors ~ {:uuid} && openbetaUuid != {:uuid} && isDeleted = false",
                "leftRightIndex,name",
                0,
                0,
                { uuid }
            ) || [];
            if (descAreas.length > 0) {
                const parseAncestors = (raw) => {
                    if (Array.isArray(raw)) return raw;
                    if (typeof raw === "string" && raw.startsWith("[")) {
                        try { return JSON.parse(raw); } catch (_) { }
                    }
                    return [];
                };

                const directDesc = descAreas.filter((da) => {
                    const anc = parseAncestors(da.getString("ancestors") || da.get("ancestors"));
                    const daUuid = da.getString("openbetaUuid");
                    const idx = anc.indexOf(daUuid);
                    return idx > 0 && anc[idx - 1] === uuid;
                });
                childAreas = directDesc.length > 0 ? directDesc : descAreas.slice(0, 24);
            }
        } catch (_) { }
    }

    let isDescendantClimbs = false;
    if (climbs.length === 0 && childAreas.length > 0) {
        try {
            const descClimbs = $app.findRecordsByFilter(
                POCKET_CLIMBS,
                "ancestors ~ {:uuid} && isDeleted = false",
                "leftRightIndex,name",
                60,
                0,
                { uuid }
            ) || [];
            if (descClimbs.length > 0) {
                climbs = descClimbs;
                isDescendantClimbs = true;
            }
        } catch (_) { }
    }

    return {
        areaRecord,
        childAreas,
        climbs,
        isDescendantClimbs
    };
}

/**
 * Get single climb detail (plus parent area, pitches, ticks, media, and sibling climbs),
 * syncing from OpenBeta on-demand if a UUID is requested and not yet in the local DB.
 * @param {string} idOrUuid
 * @returns {{ climbRecord: Record|null, areaRecord: Record|null, pitches: Array<Record>, ticks: Array<Record>, media: Array<Record>, siblingClimbs: Array<Record> }}
 */
function getOrSyncClimbDetail(idOrUuid) {
    const emptyResult = {
        climbRecord: null,
        areaRecord: null,
        pitches: [],
        ticks: [],
        media: [],
        siblingClimbs: []
    };
    if (!idOrUuid || typeof idOrUuid !== "string") {
        return emptyResult;
    }

    let climbRecord = getClimbByUuid(idOrUuid);
    const isUuidFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrUuid);

    if (!climbRecord && isUuidFormat && typeof $http !== "undefined") {
        const startedAt = new Date().toISOString();
        const syncStartTime = Date.now();
        let syncStatus = "success";
        let climbsSyncedCount = 0;
        let pitchesSyncedCount = 0;
        let syncError = "";
        try {
            const gqlQuery = `query GetClimb($uuid: ID!) {
                climb(uuid: $uuid) {
                    ${OPENBETA_CLIMB_FIELDS_FRAGMENT.replace(/fragment ClimbFields on Climb \{([\s\S]*)\}/, "$1")}
                    media {
                        id
                        mediaUrl
                        width
                        height
                        format
                        size
                        username
                        user { userUuid username displayName }
                        uploadTime
                    }
                    ticks {
                        _id
                        name
                        userId
                        style
                        attemptType
                        dateClimbed
                        grade
                        notes
                        source
                    }
                }
            }`;

            const res = $http.send({
                url: OPENBETA_API_ENDPOINT,
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    query: gqlQuery,
                    variables: { uuid: idOrUuid }
                }),
                timeout: 15
            });

            if (res && res.statusCode >= 200 && res.statusCode < 300) {
                const payload = typeof res.json === "object" && res.json !== null
                    ? res.json
                    : JSON.parse(res.raw || "{}");
                const remoteClimb = payload?.data?.climb;
                if (remoteClimb && remoteClimb.uuid) {
                    const anc = Array.isArray(remoteClimb.ancestors) ? remoteClimb.ancestors : [];
                    const parentAreaUuid = anc.length > 0 ? anc[anc.length - 1] : "";
                    const parentAreaRec = parentAreaUuid ? getAreaByUuid(parentAreaUuid) : null;
                    climbRecord = upsertOpenBetaClimbRecord(
                        remoteClimb,
                        parentAreaUuid,
                        parentAreaRec?.id || "",
                        null
                    );
                    if (climbRecord) {
                        climbsSyncedCount = 1;
                        pitchesSyncedCount = Array.isArray(remoteClimb.pitches) ? remoteClimb.pitches.length : 0;
                    }
                }
            } else {
                syncStatus = "error";
                syncError = `OpenBeta climb sync returned HTTP ${res?.statusCode || "unknown"}`;
            }
        } catch (err) {
            syncStatus = "error";
            syncError = err?.message || String(err);
            $app.logger().error("On-demand OpenBeta climb sync failed", "uuid", idOrUuid, "error", err);
        }

        createSyncLogRecord({
            status: syncStatus,
            syncType: "climb_detail",
            mode: "on_demand",
            durationSeconds: Math.round((Date.now() - syncStartTime) / 10) / 100,
            startedAt,
            completedAt: new Date().toISOString(),
            areasProcessed: 0,
            climbsUpdated: climbsSyncedCount,
            pitchesUpdated: pitchesSyncedCount,
            requestsMade: 1,
            errorMessage: syncError,
            details: { uuid: idOrUuid, climbName: climbRecord?.getString?.("name") || "" },
            triggeredBy: "on_demand",
        });
    }

    if (!climbRecord) {
        return emptyResult;
    }

    const areaKey = climbRecord.getString("area") || climbRecord.getString("areaUuid") || "";
    const areaRecord = areaKey ? getAreaByUuid(areaKey) : null;
    const pitches = getPitchesByClimbId(climbRecord.id);
    const ticks = getTicksByClimbId(climbRecord.id);
    const media = getClimbMediaByClimbIds([climbRecord.id]);

    let siblingClimbs = [];
    if (areaKey) {
        try {
            const sibResult = getClimbs(1, 13, "", { areaId: areaKey });
            siblingClimbs = (sibResult?.items || [])
                .filter((c) => c.id !== climbRecord.id)
                .slice(0, 12);
        } catch (_) { }
    }

    return {
        climbRecord,
        areaRecord,
        pitches,
        ticks,
        media,
        siblingClimbs
    };
}

let lastClimbsSyncStats = null;

function getLastClimbsSyncStats() {
    return lastClimbsSyncStats;
}

const OPENBETA_CLIMB_FIELDS_FRAGMENT = `
fragment ClimbFields on Climb {
    id
    uuid
    name
    fa
    length
    boltsCount
    safety
    gradeContext
    grades {
        yds
        vscale
        font
        french
        ewbank
        brazilianCrux
        uiaa
        wi
    }
    type {
        trad
        sport
        bouldering
        tr
        alpine
        ice
        mixed
        aid
        deepwatersolo
        snow
    }
    metadata {
        lat
        lng
        leftRightIndex
        mp_id
        climb_id
    }
    content {
        description
        location
        protection
    }
    pathTokens
    ancestors
    authorMetadata {
        createdAt
        createdBy
        createdByUser
        updatedAt
        updatedBy
        updatedByUser
    }
    pitches {
        id
        parentId
        pitchNumber
        length
        boltsCount
        description
        grades {
            yds
            vscale
            font
            french
            ewbank
            brazilianCrux
            uiaa
            wi
        }
        type {
            trad
            sport
            bouldering
            tr
            alpine
            ice
            mixed
            aid
            deepwatersolo
            snow
        }
    }
}
`;

function sendOpenBetaGraphQL(query, variables = {}, retries = 2) {
    let lastErr = null;
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
        try {
            const res = $http.send({
                url: OPENBETA_API_ENDPOINT,
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "User-Agent": "PocketClimb/1.0",
                },
                body: JSON.stringify({ query, variables }),
                timeout: 35,
            });

            if (res && res.statusCode >= 200 && res.statusCode < 300) {
                const payload = typeof res.json === "object" && res.json !== null
                    ? res.json
                    : JSON.parse(res.raw || "{}");
                if (payload.errors && !payload.data) {
                    throw new Error(payload.errors[0]?.message || "GraphQL error");
                }
                return payload.data;
            }
            throw new Error(`OpenBeta HTTP error ${res ? res.statusCode : "unknown"}`);
        } catch (err) {
            lastErr = err;
            if (attempt <= retries && typeof sleep === "function") {
                sleep(500 * attempt);
            }
        }
    }
    throw lastErr;
}

/**
 * Synchronize/update climbs from OpenBeta API (https://api.openbeta.io/)
 * with the fewest requests possible.
 *
 * Strategies:
 * 1. "areas" mode (default):
 *    Batches leaf area UUIDs present in our database into GraphQL aliased queries.
 *    By bundling 50-60 areas per single HTTP request, each request fetches ~500-1000 climbs,
 *    updating all 22,000+ climbs in only ~35-42 requests total!
 * 2. "catalog" mode:
 *    Paginates OpenBeta catalog using areas(filter: { leaf_status: { isLeaf: true } }, limit: $batchSize, offset: $offset).
 *    Fetches up to 100-200 leaf crags and ~1,000-1,600 climbs per request.
 * 3. Specific Area:
 *    If areaUuid is provided, fetches only that area and its climbs in 1 single request.
 *
 * @param {object} options
 * @param {string} [options.mode="areas"] - "areas" | "catalog"
 * @param {number} [options.batchSize=50] - Areas per GraphQL request
 * @param {number} [options.limit=0] - Max areas to process (0 = all)
 * @param {number} [options.offset=0] - Starting offset
 * @param {boolean} [options.all=false] - Whether to continue looping through all batches
 * @param {boolean} [options.dryRun=false] - Simulate without writing to DB
 * @param {string|string[]} [options.areaUuid] - Specific area UUID(s) to sync
 * @param {number} [options.timeoutSeconds=50] - Safety timeout in seconds (0 = disabled)
 * @returns {object} Sync result statistics
 */
/**
 * Read a field from either a PocketBase Record or a plain object.
 */
function readSyncRecordField(record, key, fallback = "") {
    if (!record) return fallback;
    if (typeof record.getString === "function" && typeof fallback === "string") {
        return record.getString(key) || fallback;
    }
    if (typeof record.get === "function") {
        const val = record.get(key);
        return val !== undefined && val !== null ? val : fallback;
    }
    const val = record[key];
    return val !== undefined && val !== null ? val : fallback;
}

/**
 * Parse PocketBase or ISO timestamp strings into epoch milliseconds.
 */
function parseSyncTimestampMs(value) {
    if (!value) return 0;
    const normalized = String(value).trim().replace(" ", "T");
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : 0;
}

/**
 * Parse a JSON field from either a PocketBase Record or a plain object.
 */
function parseSyncJsonField(record, key) {
    if (!record) return null;
    let raw = null;
    if (typeof record.getString === "function") {
        raw = record.getString(key);
    }
    if ((raw === null || raw === undefined || raw === "") && typeof record.get === "function") {
        raw = record.get(key);
    }
    if ((raw === null || raw === undefined || raw === "") && typeof record === "object") {
        raw = record[key];
    }
    if (!raw) return null;
    if (typeof raw === "string") {
        try {
            return JSON.parse(raw);
        } catch (_) {
            return null;
        }
    }
    return typeof raw === "object" ? raw : null;
}

/**
 * Determine whether an OpenBeta climb payload is newer than the existing local record.
 * Returns true if the record is missing, soft-deleted, lacks comparable timestamps,
 * or has a newer remote authorMetadata.updatedAt/createdAt timestamp.
 */
function hasRemoteClimbChanged(existingRecord, climbObj) {
    if (!existingRecord) return true;
    if (Boolean(readSyncRecordField(existingRecord, "isDeleted", false))) return true;

    const remoteUpdatedAt = climbObj?.authorMetadata?.updatedAt || climbObj?.authorMetadata?.createdAt || "";
    const localMeta = parseSyncJsonField(existingRecord, "authorMetadata");
    const localUpdatedAt = localMeta?.updatedAt || localMeta?.createdAt || "";

    if (!remoteUpdatedAt || !localUpdatedAt) {
        return true;
    }

    const remoteMs = parseSyncTimestampMs(remoteUpdatedAt);
    const localMs = parseSyncTimestampMs(localUpdatedAt);
    if (remoteMs > 0 && localMs > 0) {
        return remoteMs > localMs;
    }
    return String(remoteUpdatedAt).trim() !== String(localUpdatedAt).trim();
}

/**
 * Aggregate existing climb counts and latest update timestamps per areaUuid.
 * Used to prioritize oldest unsynced leaf areas before refreshing older synced ones.
 * @returns {Record<string, { count: number, lastUpdated: string }>}
 */
function getClimbSyncStatsByAreaUuid() {
    const stats = {};
    try {
        const rows = arrayOf(new DynamicModel({ areaUuid: "", climbCount: 0, lastUpdated: "" }));
        $app.db()
            .select("areaUuid, COUNT(*) as climbCount, MAX(updated) as lastUpdated")
            .from(POCKET_CLIMBS)
            .where($dbx.exp("isDeleted = 0 AND areaUuid != ''"))
            .groupBy("areaUuid")
            .all(rows);
        for (let i = 0; i < rows.length; i++) {
            const uuid = rows[i]?.areaUuid;
            if (uuid) {
                stats[uuid] = {
                    count: Number(rows[i].climbCount) || 0,
                    lastUpdated: String(rows[i].lastUpdated || ""),
                };
            }
        }
    } catch (err) {
        $app.logger().warn("[OpenBeta Climbs Sync] Failed to load climb sync stats; falling back to area timestamps", "error", err);
    }
    return stats;
}

/**
 * Order leaf areas so unsynced areas run first (oldest to newest),
 * followed by already-synced areas ordered from oldest-synced to newest-synced.
 * @param {Array} leafAreas
 * @param {Record<string, { count: number, lastUpdated: string }>} climbStatsByAreaUuid
 * @returns {Array}
 */
function sortLeafAreasForSync(leafAreas, climbStatsByAreaUuid = {}) {
    if (!Array.isArray(leafAreas) || leafAreas.length === 0) return [];

    const decorated = leafAreas.map((record, index) => {
        const uuid = String(readSyncRecordField(record, "openbetaUuid", "")).trim();
        const name = String(readSyncRecordField(record, "name", ""));
        const created = String(readSyncRecordField(record, "created", ""));
        const updated = String(readSyncRecordField(record, "updated", ""));
        const totalClimbs = Number(readSyncRecordField(record, "totalClimbs", 0)) || 0;

        const climbStats = (uuid && climbStatsByAreaUuid[uuid]) ? climbStatsByAreaUuid[uuid] : null;
        const syncedClimbCount = climbStats ? (Number(climbStats.count) || 0) : 0;

        const createdMs = parseSyncTimestampMs(created);
        const updatedMs = parseSyncTimestampMs(updated);
        const lastClimbUpdatedMs = parseSyncTimestampMs(climbStats?.lastUpdated);

        // An area is unsynced if it has no synced climbs yet and either expects climbs
        // or has never been updated since creation.
        const isUnsynced = syncedClimbCount === 0 && (
            totalClimbs > 0 || !updatedMs || updatedMs === createdMs
        );

        const sortTimeMs = isUnsynced
            ? (createdMs || updatedMs)
            : (Math.max(lastClimbUpdatedMs, updatedMs) || createdMs);

        return { record, index, isUnsynced, sortTimeMs, createdMs, name };
    });

    decorated.sort((a, b) => {
        if (a.isUnsynced !== b.isUnsynced) {
            return a.isUnsynced ? -1 : 1;
        }
        if (a.sortTimeMs !== b.sortTimeMs) {
            return a.sortTimeMs - b.sortTimeMs;
        }
        if (a.createdMs !== b.createdMs) {
            return a.createdMs - b.createdMs;
        }
        if (a.name !== b.name) {
            return a.name.localeCompare(b.name);
        }
        return a.index - b.index;
    });

    return decorated.map((item) => item.record);
}

function upsertClimbsForArea(areaObj, areaRecordId, txApp, onlyChanged) {
    let updated = 0;
    let skipped = 0;
    let pitches = 0;
    for (const climb of areaObj.climbs || []) {
        const upsertOpts = { onlyChanged };
        const saved = upsertOpenBetaClimbRecord(climb, areaObj.uuid, areaRecordId, areaObj, txApp, upsertOpts);
        if (upsertOpts.lastAction === "skipped") {
            skipped++;
        } else if (saved) {
            updated++;
            pitches += climb.pitches?.length || 0;
        }
    }
    return { updated, skipped, pitches };
}

function updateClimbsFromOpenBeta(options = {}) {
    const startTime = Date.now();
    const mode = (options.mode === "catalog") ? "catalog" : "areas";
    const dryRun = Boolean(options.dryRun);
    const onlyChanged = options.force
        ? false
        : (options.onlyChanged !== undefined ? Boolean(options.onlyChanged) : true);
    const timeoutSec = (typeof options.timeoutSeconds === "number") ? options.timeoutSeconds : 50;
    const maxDurationMs = timeoutSec > 0 ? timeoutSec * 1000 : 0;
    const runAll = Boolean(options.all);

    let totalTargetCount = 0;
    let areasProcessed = 0;
    let climbsUpdated = 0;
    let climbsSkipped = 0;
    let pitchesUpdated = 0;
    let requestsMade = 0;
    let failedBatches = [];
    let timedOut = false;

    if (mode === "areas") {
        let targetUuids = [];
        if (options.areaUuid) {
            targetUuids = Array.isArray(options.areaUuid)
                ? options.areaUuid
                : String(options.areaUuid).split(",").map((s) => s.trim()).filter(Boolean);
        } else {
            // Find all active leaf areas from PocketBase (enforcing isDeleted = false)
            // ordered from oldest unsynced to newest
            const leafAreas = $app.findRecordsByFilter(
                POCKET_AREAS,
                "isDeleted = false && isLeaf = true",
                "created",
                0,
                0
            ) || [];
            const climbStatsByAreaUuid = getClimbSyncStatsByAreaUuid();
            const sortedLeafAreas = sortLeafAreasForSync(leafAreas, climbStatsByAreaUuid);
            targetUuids = sortedLeafAreas.map((r) => r.getString("openbetaUuid")).filter(Boolean);
        }

        totalTargetCount = targetUuids.length;
        const batchSize = Math.min(Math.max(parseInt(options.batchSize, 10) || 50, 1), 100);
        let currentOffset = Math.max(parseInt(options.offset, 10) || 0, 0);
        const maxLimit = (parseInt(options.limit, 10) > 0)
            ? parseInt(options.limit, 10)
            : (runAll ? totalTargetCount : batchSize);
        const limitOffset = Math.min(currentOffset + maxLimit, totalTargetCount);

        // Preload area records map for fast resolution
        const areaIdMap = {};
        try {
            const allDbAreas = $app.findRecordsByFilter(
                POCKET_AREAS,
                "isDeleted = false",
                "",
                0,
                0
            ) || [];
            for (let i = 0; i < allDbAreas.length; i++) {
                const u = allDbAreas[i].getString("openbetaUuid");
                if (u) {
                    areaIdMap[u] = allDbAreas[i].id;
                }
            }
        } catch (_) { }

        while (currentOffset < limitOffset) {
            if (maxDurationMs > 0 && (Date.now() - startTime) >= maxDurationMs) {
                timedOut = true;
                break;
            }

            const chunkUuids = targetUuids.slice(currentOffset, Math.min(currentOffset + batchSize, limitOffset));
            if (chunkUuids.length === 0) break;

            const aliases = chunkUuids.map((u, i) =>
                `a${i}: area(uuid: "${u}") { uuid area_name shortCode totalClimbs climbs { ...ClimbFields } }`
            ).join("\n");

            const gqlQuery = `${OPENBETA_CLIMB_FIELDS_FRAGMENT}\nquery {\n${aliases}\n}`;

            try {
                requestsMade++;
                const payloadData = sendOpenBetaGraphQL(gqlQuery) || {};

                const batchAreas = [];
                for (let i = 0; i < chunkUuids.length; i++) {
                    const areaData = payloadData[`a${i}`];
                    if (areaData && areaData.uuid) {
                        batchAreas.push(areaData);
                    }
                }

                let batchClimbsUpdated = 0;
                let batchClimbsSkipped = 0;
                let batchPitchesCount = 0;

                if (!dryRun) {
                    $app.runInTransaction((txApp) => {
                        for (const areaData of batchAreas) {
                            const areaRecordId = areaIdMap[areaData.uuid] || "";
                            const counts = upsertClimbsForArea(areaData, areaRecordId, txApp, onlyChanged);
                            batchClimbsUpdated += counts.updated;
                            batchClimbsSkipped += counts.skipped;
                            batchPitchesCount += counts.pitches;
                            if (areaRecordId) {
                                try {
                                    const areaRec = txApp.findRecordById(POCKET_AREAS, areaRecordId);
                                    if (areaRec) {
                                        if (typeof areaData.totalClimbs === "number") {
                                            areaRec.set("totalClimbs", areaData.totalClimbs);
                                        }
                                        txApp.save(areaRec);
                                    }
                                } catch (_) { }
                            }
                        }
                    });
                } else {
                    batchClimbsUpdated = batchAreas.reduce((sum, a) => sum + (a.climbs?.length || 0), 0);
                    batchPitchesCount = batchAreas.reduce(
                        (sum, a) => sum + (a.climbs || []).reduce((pSum, c) => pSum + (c.pitches?.length || 0), 0),
                        0
                    );
                }

                areasProcessed += chunkUuids.length;
                climbsUpdated += batchClimbsUpdated;
                climbsSkipped += batchClimbsSkipped;
                pitchesUpdated += batchPitchesCount;
                currentOffset += chunkUuids.length;

                $app.logger().info(
                    `[OpenBeta Climbs Sync] Batch complete: offset ${currentOffset}/${totalTargetCount}, ${batchClimbsUpdated} climbs updated, ${batchClimbsSkipped} skipped (Requests: ${requestsMade})`
                );
            } catch (batchErr) {
                $app.logger().error("[OpenBeta Climbs Sync] Batch failed", "offset", currentOffset, "error", batchErr);
                failedBatches.push({ offset: currentOffset, count: chunkUuids.length, error: batchErr?.message || String(batchErr) });
                currentOffset += chunkUuids.length;
                areasProcessed += chunkUuids.length;
            }
        }

        const durationSeconds = Math.round((Date.now() - startTime) / 100) / 10;
        const hasMore = currentOffset < totalTargetCount;
        const failedAreasCount = failedBatches.reduce((sum, batch) => sum + (Number(batch?.count) || 0), 0);
        const allBatchesFailed = failedBatches.length > 0 && failedAreasCount >= areasProcessed && climbsUpdated === 0 && climbsSkipped === 0;
        const areasStatus = allBatchesFailed
            ? "error"
            : (timedOut || failedBatches.length > 0 ? "partial_success" : "success");
        const resultStats = {
            status: areasStatus,
            message: allBatchesFailed
                ? `Failed to update climbs from OpenBeta across ${failedBatches.length} batch(es).`
                : (timedOut
                    ? `Processed ${areasProcessed} areas (${climbsUpdated} climbs updated, ${climbsSkipped} unchanged skipped across ${requestsMade} requests) before safety timeout. Call again with offset=${currentOffset} to continue.`
                    : `Successfully updated climbs from OpenBeta with ${requestsMade} requests (${climbsUpdated} climbs updated, ${climbsSkipped} unchanged skipped across ${areasProcessed} areas).`),
            mode: "areas",
            dryRun,
            onlyChanged,
            totalAreas: totalTargetCount,
            areasProcessed,
            climbsUpdated,
            climbsSkipped,
            pitchesUpdated,
            requestsMade,
            offset: parseInt(options.offset, 10) || 0,
            nextOffset: hasMore ? currentOffset : null,
            hasMore,
            failedBatches,
            timedOut,
            durationSeconds,
            timestamp: new Date().toISOString(),
        };

        lastClimbsSyncStats = resultStats;
        return resultStats;
    } else {
        // "catalog" mode: paginate OpenBeta catalog
        const batchSize = Math.min(Math.max(parseInt(options.batchSize, 10) || 100, 1), 200);
        let currentOffset = Math.max(parseInt(options.offset, 10) || 0, 0);
        const maxLimit = parseInt(options.limit, 10) > 0 ? parseInt(options.limit, 10) : (runAll ? 100000 : batchSize);
        let remainingToProcess = maxLimit;

        const catalogQuery = `${OPENBETA_CLIMB_FIELDS_FRAGMENT}
query GetCatalogLeafAreas($limit: Int!, $offset: Int!) {
    areas(filter: { leaf_status: { isLeaf: true } }, limit: $limit, offset: $offset) {
        id
        uuid
        area_name
        shortCode
        totalClimbs
        density
        pathTokens
        ancestors
        pathHash
        gradeContext
        content { description areaLocation }
        metadata { isDestination leaf isBoulder lat lng bbox leftRightIndex mp_id area_id }
        authorMetadata { createdAt createdBy createdByUser updatedAt updatedBy updatedByUser }
        climbs {
            ...ClimbFields
        }
    }
}`;

        let hasMore = true;
        while (hasMore && remainingToProcess > 0) {
            if (maxDurationMs > 0 && (Date.now() - startTime) >= maxDurationMs) {
                timedOut = true;
                break;
            }

            const currentBatchLimit = Math.min(batchSize, remainingToProcess);
            try {
                requestsMade++;
                const payloadData = sendOpenBetaGraphQL(catalogQuery, {
                    limit: currentBatchLimit,
                    offset: currentOffset,
                });

                const returnedAreas = Array.isArray(payloadData?.areas) ? payloadData.areas : [];
                if (returnedAreas.length === 0) {
                    hasMore = false;
                    break;
                }

                let batchClimbsUpdated = 0;
                let batchClimbsSkipped = 0;
                let batchPitchesCount = 0;

                if (!dryRun) {
                    $app.runInTransaction((txApp) => {
                        for (const areaObj of returnedAreas) {
                            const areaRecord = upsertOpenBetaAreaRecord(areaObj, null, null, txApp);
                            const areaRecordId = areaRecord?.id || "";
                            const counts = upsertClimbsForArea(areaObj, areaRecordId, txApp, onlyChanged);
                            batchClimbsUpdated += counts.updated;
                            batchClimbsSkipped += counts.skipped;
                            batchPitchesCount += counts.pitches;
                        }
                    });
                } else {
                    batchClimbsUpdated = returnedAreas.reduce((sum, a) => sum + (a.climbs?.length || 0), 0);
                    batchPitchesCount = returnedAreas.reduce(
                        (sum, a) => sum + (a.climbs || []).reduce((pSum, c) => pSum + (c.pitches?.length || 0), 0),
                        0
                    );
                }

                areasProcessed += returnedAreas.length;
                climbsUpdated += batchClimbsUpdated;
                climbsSkipped += batchClimbsSkipped;
                pitchesUpdated += batchPitchesCount;
                currentOffset += returnedAreas.length;
                remainingToProcess -= returnedAreas.length;

                $app.logger().info(
                    `[OpenBeta Catalog Climbs Sync] Batch complete: offset ${currentOffset}, ${batchClimbsUpdated} climbs updated, ${batchClimbsSkipped} skipped (Requests: ${requestsMade})`
                );

                if (returnedAreas.length < currentBatchLimit) {
                    hasMore = false;
                }
            } catch (catErr) {
                $app.logger().error("[OpenBeta Catalog Climbs Sync] Batch failed", "offset", currentOffset, "error", catErr);
                failedBatches.push({ offset: currentOffset, error: catErr?.message || String(catErr) });
                hasMore = false;
            }
        }

        const durationSeconds = Math.round((Date.now() - startTime) / 100) / 10;
        const allBatchesFailed = failedBatches.length > 0 && areasProcessed === 0;
        const catalogStatus = allBatchesFailed
            ? "error"
            : (timedOut || failedBatches.length > 0 ? "partial_success" : "success");
        const resultStats = {
            status: catalogStatus,
            message: allBatchesFailed
                ? `Failed to update climbs from OpenBeta catalog across ${failedBatches.length} batch(es).`
                : (timedOut
                    ? `Processed ${areasProcessed} areas (${climbsUpdated} climbs updated, ${climbsSkipped} unchanged skipped across ${requestsMade} requests) before safety timeout. Call again with offset=${currentOffset} to continue.`
                    : `Successfully updated climbs from OpenBeta catalog with ${requestsMade} requests (${climbsUpdated} climbs updated, ${climbsSkipped} unchanged skipped across ${areasProcessed} areas).`),
            mode: "catalog",
            dryRun,
            onlyChanged,
            areasProcessed,
            climbsUpdated,
            climbsSkipped,
            pitchesUpdated,
            requestsMade,
            offset: parseInt(options.offset, 10) || 0,
            nextOffset: hasMore ? currentOffset : null,
            hasMore,
            failedBatches,
            timedOut,
            durationSeconds,
            timestamp: new Date().toISOString(),
        };

        lastClimbsSyncStats = resultStats;
        return resultStats;
    }
}

/**
 * Sync a batch of pending climb_media records to Imgur
 * @param {number} limit Max photos to upload in this run (default 10)
 * @returns {{ uploaded: number, remaining: number, errors: string[] }}
 */
function syncPendingMediaToImgur(limit = 10, options = {}) {
    const startTime = Date.now();
    const { getImgurClientId, uploadImageUrlToImgur } = require(`${__hooks}/pages/utils/common.js`);
    const clientId = getImgurClientId();
    if (!clientId) {
        return { uploaded: 0, remaining: 0, attempted: 0, timedOut: false, durationMs: 0, durationSeconds: 0, errors: [], error: "Imgur Client-ID not configured" };
    }

    const deadlineMs = typeof options?.deadlineMs === "number" && options.deadlineMs > 0 ? options.deadlineMs : 0;
    const maxLimit = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);
    // Sort by updated,created so failed records touched below move to the back of the queue
    // instead of blocking newer pending records at offset 0.
    const records = $app.findRecordsByFilter(
        POCKET_CLIMB_MEDIA,
        "isDeleted = false && mediaUrl !~ 'i.imgur.com/'",
        "updated,created",
        maxLimit,
        0
    ) || [];

    let uploaded = 0;
    let attempted = 0;
    let timedOut = false;
    let rateLimited = false;
    const errors = [];

    for (let i = 0; i < records.length; i++) {
        if (deadlineMs > 0 && Date.now() >= deadlineMs) {
            timedOut = true;
            break;
        }

        const rec = records[i];
        const origUrl = rec.getString("originalUrl") || rec.getString("mediaUrl");
        if (!origUrl) {
            try { $app.save(rec); } catch (_) { }
            continue;
        }
        attempted++;

        let fullUrl = origUrl;
        if (!fullUrl.startsWith("http")) {
            fullUrl = `https://media.openbeta.io${fullUrl.startsWith("/") ? "" : "/"}${fullUrl}`;
        }

        const res = uploadImageUrlToImgur(fullUrl, "", clientId);
        if (res.ok && res.link) {
            rec.set("mediaUrl", res.link);
            if (!rec.getString("originalUrl")) {
                rec.set("originalUrl", fullUrl);
            }
            $app.save(rec);
            uploaded++;
        } else {
            errors.push(`${rec.id}: ${res.error || "upload failed"}`);
            if (res.rateLimited || res.status === 429 || res.status === 503) {
                // Rate limited / over capacity: stop remaining in this batch without pushing record to back
                rateLimited = true;
                break;
            }
            // Touch updated timestamp so non-rate-limit failures move behind unattempted records
            try { $app.save(rec); } catch (_) { }
        }

        // Polite pause between requests to prevent burst rate limit
        if (i < records.length - 1) {
            if (deadlineMs > 0 && (Date.now() + 1500) >= deadlineMs) {
                timedOut = true;
                break;
            }
            try { sleep(1500); } catch (_) { }
        }
    }

    // Query remaining pending count
    let remaining = 0;
    try {
        const remainingCountModel = arrayOf(new DynamicModel({ total: 0 }));
        $app.db()
            .select("COUNT(*) as total")
            .from(POCKET_CLIMB_MEDIA)
            .where($dbx.exp("isDeleted = 0 AND mediaUrl NOT LIKE '%i.imgur.com/%'"))
            .all(remainingCountModel);
        remaining = remainingCountModel[0]?.total || 0;
    } catch (_) { }

    const durationMs = Date.now() - startTime;
    const durationSeconds = Math.round(durationMs / 10) / 100;

    return {
        uploaded,
        remaining,
        attempted,
        timedOut,
        rateLimited,
        durationMs,
        durationSeconds,
        errors,
    };
}
