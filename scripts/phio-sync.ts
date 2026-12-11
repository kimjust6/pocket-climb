// @ts-nocheck
import fs from 'fs'
import path from 'path'
import SftpClient from 'ssh2-sftp-client'
import { ensureLoggedIn } from '../node_modules/phio/src/lib/ensureLoggedIn'
import { getClient } from '../node_modules/phio/src/lib/getClient'
import { ensureDeployKey } from '../node_modules/phio/src/lib/deployKey'
import { PHIO_SFTP_HOST, PHIO_SFTP_PORT } from '../node_modules/phio/src/lib/sftpConnection'
import { deploy } from '../node_modules/phio/vendor/ftp-deploy/module'
import { readPrivateKeyForSsh2 } from '../node_modules/phio/vendor/ftp-deploy/sshPrivateKey'

type SyncOptions = {
    instanceName: string
    stagingDir: string
    verbose: boolean
}

function parseArgs(argv: string[]): SyncOptions {
    let instanceName = ''
    let stagingDir = ''
    let verbose = false

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--instance' && argv[i + 1]) {
            instanceName = argv[++i]
        } else if (arg === '--staging' && argv[i + 1]) {
            stagingDir = argv[++i]
        } else if (arg === '--verbose' || arg === '-v') {
            verbose = true
        }
    }

    if (!instanceName) {
        throw new Error('Missing required --instance argument')
    }
    if (!stagingDir) {
        throw new Error('Missing required --staging argument')
    }

    return {
        instanceName,
        stagingDir: path.resolve(stagingDir),
        verbose,
    }
}

async function pruneRemoteDirectory(
    sftp: SftpClient,
    stagingDir: string,
    remoteBase: string,
    relDir: string,
    verbose: boolean,
    stats: { files: number; dirs: number }
): Promise<void> {
    const remoteDir = `${remoteBase}/${relDir}`
    let entries: Array<{ name: string; type: string }>
    try {
        entries = await sftp.list(remoteDir)
    } catch (err: any) {
        const msg = `${err?.message ?? err}`.toLowerCase()
        if (msg.includes('no such file') || msg.includes('not found')) {
            return
        }
        throw err
    }

    for (const entry of entries) {
        if (entry.name === '.' || entry.name === '..') {
            continue
        }

        const relPath = `${relDir}/${entry.name}`
        const remotePath = `${remoteBase}/${relPath}`
        const localPath = path.join(stagingDir, relPath)
        const existsLocally = fs.existsSync(localPath)

        if (!existsLocally) {
            if (entry.type === 'd') {
                if (verbose) {
                    console.log(`  Pruning stale remote directory: ${relPath}/`)
                }
                await sftp.rmdir(remotePath, true)
                stats.dirs += 1
            } else {
                if (verbose) {
                    console.log(`  Pruning stale remote file: ${relPath}`)
                }
                await sftp.delete(remotePath)
                stats.files += 1
            }
            continue
        }

        const localStat = fs.lstatSync(localPath)
        if (entry.type === 'd' && localStat.isDirectory()) {
            await pruneRemoteDirectory(sftp, stagingDir, remoteBase, relPath, verbose, stats)
        } else if (entry.type === 'd' && !localStat.isDirectory()) {
            if (verbose) {
                console.log(`  Removing type-mismatched remote directory: ${relPath}/`)
            }
            await sftp.rmdir(remotePath, true)
            stats.dirs += 1
        }
    }
}

async function pruneStaleProdFiles(
    instanceName: string,
    stagingDir: string,
    email: string,
    privateKeyPath: string,
    verbose: boolean
): Promise<void> {
    const sftp = new SftpClient()
    const privateKey = readPrivateKeyForSsh2(privateKeyPath)
    const stats = { files: 0, dirs: 0 }
    const remoteBase = instanceName.replace(/\/+$/, '')

    try {
        await sftp.connect({
            host: PHIO_SFTP_HOST,
            port: PHIO_SFTP_PORT,
            username: email,
            privateKey,
        })

        const rootEntries = await sftp.list(remoteBase)
        const existingRemoteDirs = new Set(
            rootEntries.filter((e) => e.type === 'd').map((e) => e.name)
        )
        const managedDirs = fs
            .readdirSync(stagingDir, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)

        // Recursively prune stale files/subdirectories inside every managed directory (pb_hooks, pb_public, node_modules, etc.)
        for (const dirName of managedDirs) {
            if (!existingRemoteDirs.has(dirName)) {
                continue
            }
            await pruneRemoteDirectory(sftp, stagingDir, remoteBase, dirName, verbose, stats)
        }
    } finally {
        await sftp.end()
    }

    if (stats.files > 0 || stats.dirs > 0) {
        console.log(
            `Pruned ${stats.files} stale file(s) and ${stats.dirs} stale director(y/ies) from prod.`
        )
    } else {
        console.log('No untracked stale files or stale node_modules found in prod.')
    }
}

async function main(): Promise<void> {
    const { instanceName, stagingDir, verbose } = parseArgs(process.argv.slice(2))

    await ensureLoggedIn()
    const client = await getClient()
    const { privateKeyPath } = await ensureDeployKey(client)
    const email = client.authStore.record?.email
    if (!email) {
        throw new Error("You must be logged in first. Use 'npx phio login'")
    }

    console.log(`Deploying production bundle to ${instanceName} via SFTP...`)
    const originalCwd = process.cwd()
    try {
        // ftp-deploy's getLocalFiles() calls lstatSync(path) relative to process.cwd()
        process.chdir(stagingDir)
        await deploy({
            server: PHIO_SFTP_HOST,
            protocol: 'sftp',
            port: PHIO_SFTP_PORT,
            username: email,
            'private-key-path': privateKeyPath,
            'server-dir': `${instanceName}/`,
            'local-dir': './',
            include: ['**/*'],
            exclude: ['**/.git*', '**/.git*/**', 'pb_data', 'pb_data/**/*'],
            'log-level': verbose ? 'verbose' : 'minimal',
        })
    } finally {
        process.chdir(originalCwd)
    }

    console.log('Checking prod for any untracked stale files or stale node_modules...')
    await pruneStaleProdFiles(instanceName, stagingDir, email, privateKeyPath, verbose)
}

main().catch((err) => {
    console.error('[ERROR] Sync failed:', err?.message || err)
    process.exit(1)
})
