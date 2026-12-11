#!/usr/bin/env node
/**
 * Sync Prod Climb Media Images to Imgur
 *
 * Fetches pending `climb_media` records from a remote PocketBase instance
 * (default: https://wiki-bloc.jkim.win), uploads them to Imgur from the local
 * machine using IMGUR_CLIENT_ID, and updates the remote record's `mediaUrl`
 * (Imgur link) while preserving `originalUrl` (OpenBeta link).
 *
 * Usage:
 *   node scripts/sync-prod-media-to-imgur.mjs [--status] [--limit N] [--delay SECONDS] [--url URL] [--dry-run]
 */

import 'dotenv/config'
import PocketBase from 'pocketbase'

const DEFAULT_PROD_URL = 'https://wiki-bloc.jkim.win'
const IMGUR_UPLOAD_ENDPOINT = 'https://api.imgur.com/3/image'

function parseArgs(argv) {
    const args = {
        status: false,
        limit: 0,
        delay: 1.5,
        url: process.env.PB_TARGET_URL || DEFAULT_PROD_URL,
        dryRun: false,
    }

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--status') {
            args.status = true
        } else if (arg === '--dry-run') {
            args.dryRun = true
        } else if (arg === '--limit' && i + 1 < argv.length) {
            args.limit = Math.max(0, parseInt(argv[++i], 10) || 0)
        } else if (arg.startsWith('--limit=')) {
            args.limit = Math.max(0, parseInt(arg.slice(8), 10) || 0)
        } else if (arg === '--delay' && i + 1 < argv.length) {
            args.delay = Math.max(0, parseFloat(argv[++i]) || 0)
        } else if (arg.startsWith('--delay=')) {
            args.delay = Math.max(0, parseFloat(arg.slice(8)) || 0)
        } else if (arg === '--url' && i + 1 < argv.length) {
            args.url = argv[++i]
        } else if (arg.startsWith('--url=')) {
            args.url = arg.slice(6)
        }
    }

    return args
}

function normalizeImgurUrl(rawUrl) {
    return String(rawUrl || '').trim().replace(/^http:\/\/i\.imgur\.com\//i, 'https://i.imgur.com/')
}

function resolveSourceUrl(record) {
    const raw = String(record.originalUrl || record.mediaUrl || '').trim()
    if (!raw) return ''
    if (/^https?:\/\//i.test(raw)) return raw
    return `https://media.openbeta.io${raw.startsWith('/') ? '' : '/'}${raw}`
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseRateLimitHeaders(headers) {
    const postLimit = headers.get('x-post-rate-limit-limit')
    const postRemaining = headers.get('x-post-rate-limit-remaining')
    const postResetSec = parseInt(headers.get('x-post-rate-limit-reset') || '', 10)
    const userRemaining = headers.get('x-ratelimit-userremaining')
    const userResetSec = parseInt(headers.get('x-ratelimit-userreset') || '', 10)

    const remaining = postRemaining !== null ? postRemaining : userRemaining
    const limit = postLimit !== null ? postLimit : headers.get('x-ratelimit-userlimit')
    const resetSec = Number.isFinite(postResetSec) ? postResetSec : (Number.isFinite(userResetSec) ? userResetSec : null)

    if (remaining === null && resetSec === null) return null
    return { limit, remaining, resetSec }
}

function formatRateLimit(rateLimit) {
    if (!rateLimit) return ''
    const parts = []
    if (rateLimit.remaining !== null) {
        parts.push(rateLimit.limit ? `quota: ${rateLimit.remaining}/${rateLimit.limit}` : `quota remaining: ${rateLimit.remaining}`)
    }
    if (rateLimit.resetSec !== null) {
        const mins = Math.ceil(rateLimit.resetSec / 60)
        const resetAt = new Date(Date.now() + rateLimit.resetSec * 1000).toLocaleTimeString()
        parts.push(`resets in ${mins}m (${resetAt})`)
    }
    return parts.join(', ')
}

async function uploadToImgur(payload, clientId) {
    const body = new URLSearchParams(payload)
    const res = await fetch(IMGUR_UPLOAD_ENDPOINT, {
        method: 'POST',
        headers: {
            Authorization: `Client-ID ${clientId}`,
            'User-Agent': 'WikiBloc/1.0',
        },
        body,
    })

    const rateLimit = parseRateLimitHeaders(res.headers)
    const json = await res.json().catch(() => null)
    const link = normalizeImgurUrl(json?.data?.link || '')
    if (res.ok && link) {
        return { ok: true, link, rateLimit }
    }

    const errMsg = json?.data?.error?.message || json?.data?.error || `HTTP ${res.status}`
    return { ok: false, status: res.status, error: String(errMsg), rateLimit }
}

async function uploadImageUrlToImgur(imageUrl, clientId) {
    // Download image data locally first, then upload base64 to Imgur
    try {
        const imgRes = await fetch(imageUrl, { headers: { 'User-Agent': 'WikiBloc/1.0' } })
        if (imgRes.ok) {
            const buf = Buffer.from(await imgRes.arrayBuffer())
            if (buf.length > 0) {
                const b64Res = await uploadToImgur({ image: buf.toString('base64'), type: 'base64' }, clientId)
                if (b64Res.ok || b64Res.status === 429) {
                    return b64Res
                }
            }
        }
    } catch (_) {
        // Fall through to URL upload fallback
    }

    return await uploadToImgur({ image: imageUrl, type: 'url' }, clientId)
}

async function main() {
    const args = parseArgs(process.argv.slice(2))
    const username = (process.env.PB_TYPEGEN_USERNAME || process.env.PB_TYPEGEN_EMAIL || '').trim()
    const password = (process.env.PB_TYPEGEN_PASSWORD || '').trim()
    const clientId = (process.env.IMGUR_CLIENT_ID || '').trim()

    if (!username || !password) {
        console.error('Error: PB_TYPEGEN_USERNAME (or PB_TYPEGEN_EMAIL) and PB_TYPEGEN_PASSWORD must be set in .env')
        process.exit(1)
    }

    const pb = new PocketBase(args.url)
    pb.autoCancellation(false)
    await pb.collection('_superusers').authWithPassword(username, password)

    const [totalRes, imgurRes] = await Promise.all([
        pb.collection('climb_media').getList(1, 1, { filter: 'isDeleted = false' }),
        pb.collection('climb_media').getList(1, 1, { filter: "isDeleted = false && mediaUrl ~ 'i.imgur.com/'" }),
    ])

    const total = totalRes.totalItems
    const onImgur = imgurRes.totalItems
    const pending = Math.max(0, total - onImgur)
    const pct = total ? ((onImgur / total) * 100).toFixed(1) : '0.0'

    console.log(`=== Prod Climb Media Imgur Status (${args.url}) ===`)
    console.log(`Total photos:     ${total}`)
    console.log(`On Imgur:         ${onImgur} (${pct}%)`)
    console.log(`Pending/OpenBeta: ${pending}`)

    if (args.status || pending === 0) {
        if (pending === 0) console.log('\nAll prod climb photos are already synced to Imgur!')
        return
    }

    if (!clientId) {
        console.error('\nError: IMGUR_CLIENT_ID is not configured in .env or environment.')
        process.exit(1)
    }

    const batchSize = args.limit > 0 ? Math.min(args.limit, 200) : 200
    const records = []
    let page = 1
    while (true) {
        const res = await pb.collection('climb_media').getList(page, batchSize, {
            filter: "isDeleted = false && mediaUrl !~ 'i.imgur.com/'",
            sort: 'updated,created',
        })
        records.push(...res.items)
        if (args.limit > 0 && records.length >= args.limit) {
            records.length = args.limit
            break
        }
        if (page >= res.totalPages || res.items.length === 0) break
        page++
    }

    console.log(`\nStarting prod sync for ${records.length} images (delay=${args.delay}s${args.dryRun ? ', dry-run' : ''})...`)

    let uploaded = 0
    let failed = 0
    const startedAt = Date.now()

    for (let i = 0; i < records.length; i++) {
        const rec = records[i]
        const sourceUrl = resolveSourceUrl(rec)
        if (!sourceUrl) {
            failed++
            continue
        }

        const stepPct = (((i + 1) / records.length) * 100).toFixed(1)
        if (args.dryRun) {
            console.log(`[${i + 1}/${records.length}] (${stepPct}%) ${rec.id} DRY-RUN (${sourceUrl})`)
            continue
        }

        const res = await uploadImageUrlToImgur(sourceUrl, clientId)
        const rlText = formatRateLimit(res.rateLimit)
        if (res.ok) {
            try {
                await pb.collection('climb_media').update(rec.id, {
                    mediaUrl: res.link,
                    originalUrl: rec.originalUrl || sourceUrl,
                })
                uploaded++
                console.log(`[${i + 1}/${records.length}] (${stepPct}%) ${rec.id} -> ${res.link}${rlText ? ` (${rlText})` : ''}`)
            } catch (updateErr) {
                failed++
                const details = updateErr?.response ? JSON.stringify(updateErr.response) : (updateErr?.message || String(updateErr))
                console.log(`[${i + 1}/${records.length}] (${stepPct}%) ${rec.id} uploaded to ${res.link} BUT prod update failed: ${details}`)
            }
        } else {
            failed++
            console.log(`[${i + 1}/${records.length}] (${stepPct}%) ${rec.id} FAILED (${res.error})${rlText ? ` (${rlText})` : ''}`)
            if (res.status === 429 || /rate limit|over capacity/i.test(res.error)) {
                console.log(`\n[Imgur Rate Limit] Imgur API quota/capacity reached. Pausing sync.${rlText ? ` (${rlText})` : ''}`)
                break
            }
        }

        if ((i + 1) % 10 === 0 || i === records.length - 1) {
            const elapsedSec = Math.round((Date.now() - startedAt) / 1000)
            const totalOnImgur = onImgur + uploaded
            const totalPct = total ? ((totalOnImgur / total) * 100).toFixed(1) : '0.0'
            console.log(`  Progress: ${i + 1}/${records.length} | Uploaded: ${uploaded} | Failed: ${failed} | Prod on Imgur: ${totalOnImgur}/${total} (${totalPct}%) | Elapsed: ${elapsedSec}s`)
        }

        if (i < records.length - 1 && args.delay > 0) {
            await sleep(args.delay * 1000)
        }
    }

    console.log(`\nFinished: ${uploaded} uploaded to Imgur, ${failed} failed/stopped.`)
}

main().catch((err) => {
    console.error('Fatal error:', err?.message || err)
    if (err?.status) console.error('Status:', err.status)
    if (err?.url) console.error('URL:', err.url)
    if (err?.response && Object.keys(err.response).length > 0) {
        console.error('Response:', JSON.stringify(err.response))
    }
    process.exit(1)
})
