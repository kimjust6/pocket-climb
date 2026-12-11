import 'dotenv/config'
import * as esbuild from 'esbuild'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { setupCollections } from './setup-openbeta-collections.mjs'

const args = process.argv.slice(2)
const skipMigrate = args.includes('--skip-migrate') || args.includes('--skip-db')
const dryRun = args.includes('--dry-run')
const verbose = args.includes('--verbose') || args.includes('-v')
const filteredArgs = args.filter((a) => !a.startsWith('-'))
const instanceName = filteredArgs[0] || process.env.PHIO_INSTANCE || 'my-blog'

const INSTANCE_URLS = {
    'my-blog': process.env.PB_PROD_URL || 'https://wiki-bloc.jkim.win',
    'mlt-blog': process.env.MLT_BLOG_URL || 'https://mlt-blog.pockethost.io',
}

const targetUrl =
    process.env.PB_TARGET_URL ||
    INSTANCE_URLS[instanceName] ||
    `https://${instanceName}.pockethost.io`

const username = process.env.PB_TYPEGEN_USERNAME || process.env.PB_TYPEGEN_EMAIL
const password = process.env.PB_TYPEGEN_PASSWORD

const EXCLUDED_FILENAMES = new Set([
    '.DS_Store',
    '.git',
    '.gitignore',
    'app.tailwind.css',
    'tsconfig.json',
    'bun.lock',
    'bun.lockb',
])
const EXCLUDED_SUFFIXES = ['.db', '.db-shm', '.db-wal', '.ts', '.d.ts', '.d.mts', '.map']
const PRUNED_NM_DIRS = new Set(['.bin', '.changeset', 'pbtest', 'test', 'tests', '__tests__', 'src'])
const PRUNED_NM_FILES = new Set([
    '.package-lock.json',
    'tsconfig.json',
    'bun.lock',
    'bun.lockb',
    'CHANGELOG.md',
    'README.md',
])

function shouldCopyEntry(srcPath) {
    const name = path.basename(srcPath)
    if (EXCLUDED_FILENAMES.has(name) || name.startsWith('.git')) {
        return false
    }
    if (name === 'node_modules') {
        return false
    }
    if (EXCLUDED_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
        return false
    }
    return true
}

function pruneDevFilesFromNodeModules(dirPath) {
    if (!fs.existsSync(dirPath)) return
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const fullPath = path.join(dirPath, entry.name)
        if (entry.isDirectory()) {
            if (PRUNED_NM_DIRS.has(entry.name)) {
                fs.rmSync(fullPath, { recursive: true, force: true })
            } else {
                pruneDevFilesFromNodeModules(fullPath)
            }
        } else if (entry.isFile()) {
            if (
                PRUNED_NM_FILES.has(entry.name) ||
                entry.name.endsWith('.d.ts') ||
                entry.name.endsWith('.d.mts') ||
                entry.name.endsWith('.map') ||
                entry.name.endsWith('.ts')
            ) {
                fs.rmSync(fullPath, { force: true })
            }
        }
    }
}

function removeEmptyDirs(dirPath) {
    if (!fs.existsSync(dirPath)) return false
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    let hasFiles = false
    for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name)
        if (entry.isDirectory()) {
            if (removeEmptyDirs(fullPath)) {
                hasFiles = true
            }
        } else {
            hasFiles = true
        }
    }
    if (!hasFiles) {
        fs.rmSync(dirPath, { recursive: true, force: true })
    }
    return hasFiles
}

export function collectDirectoryStats(dirPath) {
    let files = 0
    let bytes = 0
    if (!fs.existsSync(dirPath)) {
        return { files, bytes }
    }
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const fullPath = path.join(dirPath, entry.name)
        if (entry.isDirectory()) {
            const sub = collectDirectoryStats(fullPath)
            files += sub.files
            bytes += sub.bytes
        } else if (entry.isFile()) {
            files += 1
            bytes += fs.statSync(fullPath).size
        }
    }
    return { files, bytes }
}

function formatMB(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function minifyStagedDirectory(dirPath) {
    let minifiedFiles = 0
    if (!fs.existsSync(dirPath)) return minifiedFiles

    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const fullPath = path.join(dirPath, entry.name)
        if (entry.isDirectory()) {
            minifiedFiles += minifyStagedDirectory(fullPath)
            continue
        }
        if (!entry.isFile()) continue

        if (
            entry.name.endsWith('.js') &&
            !entry.name.endsWith('.min.js') &&
            !entry.name.endsWith('.prod.js')
        ) {
            const src = fs.readFileSync(fullPath, 'utf8')
            const { code } = esbuild.transformSync(src, { minify: true, loader: 'js' })
            fs.writeFileSync(fullPath, code, 'utf8')
            minifiedFiles += 1
        } else if (entry.name.endsWith('.css') && !entry.name.endsWith('.min.css')) {
            const src = fs.readFileSync(fullPath, 'utf8')
            const { code } = esbuild.transformSync(src, { minify: true, loader: 'css' })
            fs.writeFileSync(fullPath, code, 'utf8')
            minifiedFiles += 1
        }
    }

    return minifiedFiles
}

export function createProductionBundle(projectRoot, stagingDir) {
    fs.mkdirSync(stagingDir, { recursive: true })

    // 1. Copy all pb_* directories except pb_data and minify JS/CSS
    let minifiedFiles = 0
    const rootEntries = fs.readdirSync(projectRoot, { withFileTypes: true })
    for (const entry of rootEntries) {
        if (!entry.isDirectory()) continue
        if (!entry.name.startsWith('pb_') || entry.name === 'pb_data') continue

        const srcDir = path.join(projectRoot, entry.name)
        const destDir = path.join(stagingDir, entry.name)
        fs.cpSync(srcDir, destDir, {
            recursive: true,
            filter: (src) => shouldCopyEntry(src),
        })
        minifiedFiles += minifyStagedDirectory(destDir)
    }

    // 2. Install production-only node_modules into stagingDir
    const pkgJsonSrc = path.join(projectRoot, 'package.json')
    const pkgLockSrc = path.join(projectRoot, 'package-lock.json')
    if (!fs.existsSync(pkgJsonSrc)) {
        throw new Error('package.json not found in project root')
    }

    const pkgJsonDest = path.join(stagingDir, 'package.json')
    const pkgLockDest = path.join(stagingDir, 'package-lock.json')
    fs.copyFileSync(pkgJsonSrc, pkgJsonDest)

    const hasLockfile = fs.existsSync(pkgLockSrc)
    if (hasLockfile) {
        fs.copyFileSync(pkgLockSrc, pkgLockDest)
    }

    const npmCmd = hasLockfile ? 'ci' : 'install'
    const npmResult = spawnSync(
        'npm',
        [npmCmd, '--omit=dev', '--ignore-scripts', '--no-bin-links'],
        {
            cwd: stagingDir,
            stdio: verbose ? 'inherit' : 'pipe',
            encoding: 'utf8',
            shell: process.platform === 'win32',
        }
    )

    if (npmResult.status !== 0) {
        const stderr = npmResult.stderr || npmResult.stdout || ''
        throw new Error(
            `npm ${npmCmd} --omit=dev failed with exit code ${npmResult.status}: ${stderr}`
        )
    }

    // 3. Remove manifest/lockfiles, .bin symlinks, and dev/test/type/map artifacts
    fs.rmSync(pkgJsonDest, { force: true })
    fs.rmSync(pkgLockDest, { force: true })
    pruneDevFilesFromNodeModules(path.join(stagingDir, 'node_modules'))
    removeEmptyDirs(stagingDir)

    const totalStats = collectDirectoryStats(stagingDir)
    const nodeModulesStats = collectDirectoryStats(path.join(stagingDir, 'node_modules'))

    return {
        totalStats,
        nodeModulesStats,
        minifiedFiles,
    }
}

async function run() {
    console.log('='.repeat(60))
    console.log(`Push to Prod: [${instanceName}]`)
    console.log(`Target URL:   ${targetUrl}`)
    console.log('='.repeat(60))

    // Step 1: Build minified CSS
    console.log('\n[1/4] Building minified Tailwind CSS...')
    if (dryRun) {
        console.log('  [Dry Run] Would execute: npm run build')
    } else {
        const buildResult = spawnSync('npm', ['run', 'build'], {
            stdio: 'inherit',
            shell: process.platform === 'win32',
        })
        if (buildResult.status !== 0) {
            console.error(`\n[ERROR] CSS build failed with exit code ${buildResult.status}`)
            process.exit(buildResult.status || 1)
        }
    }

    // Step 2: Database Schema Migration / Sync
    if (skipMigrate) {
        console.log('\n[2/4] Skipping database migration (--skip-migrate passed)')
    } else {
        console.log(`\n[2/4] Checking and updating database schema on ${targetUrl}...`)
        try {
            if (!username || !password) {
                console.warn(
                    '[WARN] Skipping remote schema sync: PB_TYPEGEN_USERNAME or PB_TYPEGEN_PASSWORD missing in .env'
                )
            } else {
                await setupCollections({
                    url: targetUrl,
                    username,
                    password,
                })
                console.log('  Remote database schema is verified and up-to-date.')
            }
        } catch (err) {
            console.error(
                '[ERROR] Remote database migration failed:',
                err?.response?.message || err?.message || err
            )
            console.error('Aborting deploy to prevent inconsistent state.')
            process.exit(1)
        }
    }

    // Step 3: Bundle & package production files + node_modules
    console.log('\n[3/4] Bundling and packaging production files & node_modules...')
    const projectRoot = process.cwd()
    const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-climb-push-'))

    try {
        const { totalStats, nodeModulesStats, minifiedFiles } = createProductionBundle(projectRoot, stagingDir)
        console.log(
            `  Minified ${minifiedFiles} JS/CSS file(s). Staged ${totalStats.files} files (${formatMB(totalStats.bytes)}) total, including ${nodeModulesStats.files} production node_modules files (${formatMB(nodeModulesStats.bytes)}).`
        )

        // Step 4: Deploy bundle & delete stale files/node_modules in prod
        console.log(
            `\n[4/4] Deploying production bundle and pruning stale files/node_modules on PocketHost (${instanceName})...`
        )
        if (dryRun) {
            console.log(`  [Dry Run] Would sync ${stagingDir} -> ${instanceName}/ via SFTP`)
            console.log(
                '  [Dry Run] Would delete any stale files and stale node_modules in prod.'
            )
            console.log('\n' + '='.repeat(60))
            console.log(`[Dry Run] Push simulated successfully for ${targetUrl}`)
            console.log('='.repeat(60))
            return
        }

        const tsxBin = path.join(projectRoot, 'node_modules', '.bin', 'tsx')
        const syncScript = path.join(projectRoot, 'scripts', 'phio-sync.ts')
        const syncArgs = [syncScript, '--instance', instanceName, '--staging', stagingDir]
        if (verbose) {
            syncArgs.push('--verbose')
        }

        const deployResult = spawnSync(tsxBin, syncArgs, {
            stdio: 'inherit',
            shell: process.platform === 'win32',
        })

        if (deployResult.status !== 0) {
            console.error(`\n[ERROR] Deployment failed with exit code ${deployResult.status}`)
            process.exit(deployResult.status || 1)
        }

        console.log('\n' + '='.repeat(60))
        console.log(`Push complete! Database, app, and production node_modules are synced at ${targetUrl}`)
        console.log('='.repeat(60))
    } finally {
        fs.rmSync(stagingDir, { recursive: true, force: true })
    }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
    run().catch((err) => {
        console.error('Fatal error during push:', err)
        process.exit(1)
    })
}
