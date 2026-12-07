import { spawnSync } from 'node:child_process'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { archPkgver, checkVersions } from './release.mjs'

export async function buildArchPackage({ root = process.cwd(), binaryPath, outputDir } = {}) {
  const repoRoot = resolve(root)
  const { version } = await checkVersions(repoRoot)
  const binary = resolve(
    repoRoot,
    binaryPath ?? process.env.REPEATY_DESKTOP_BINARY ?? 'src-tauri/target/release/repeaty-desktop',
  )
  const binaryStat = await lstat(binary)
  if (!binaryStat.isFile() || binaryStat.isSymbolicLink() || binaryStat.size <= 0)
    throw new Error('Expected a non-empty regular binary at ' + binary)

  const pkgbuildPath = join(repoRoot, 'packaging/arch/PKGBUILD')
  const desktopPath = join(repoRoot, 'packaging/arch/repeaty.desktop')
  const pkgbuildText = await readFile(pkgbuildPath, 'utf8')
  const expectedPkgver = archPkgver(version)
  const actualPkgver = /^pkgver=([^\s#]+)/m.exec(pkgbuildText)?.[1]
  const pkgrel = /^pkgrel=([^\s#]+)/m.exec(pkgbuildText)?.[1]
  if (actualPkgver !== expectedPkgver)
    throw new Error(
      'packaging/arch/PKGBUILD pkgver mismatch: expected ' +
        expectedPkgver +
        ', found ' +
        actualPkgver,
    )
  if (!pkgrel) throw new Error('packaging/arch/PKGBUILD is missing pkgrel')

  const bundleDir = resolve(repoRoot, outputDir ?? 'src-tauri/target/release/bundle/arch')
  const staging = await mkdtemp(join(tmpdir(), 'repeaty-arch-pkg-'))
  try {
    const pkgdest = join(staging, 'out')
    await mkdir(pkgdest, { recursive: true })
    await copyFile(pkgbuildPath, join(staging, 'PKGBUILD'))
    await copyFile(desktopPath, join(staging, 'repeaty.desktop'))

    const result = spawnSync('makepkg', ['--nodeps', '--force'], {
      cwd: staging,
      stdio: 'inherit',
      env: {
        ...process.env,
        PACKAGER: process.env.PACKAGER ?? 'Repeaty <https://github.com/KraHsu/repeaty>',
        REPEATY_SOURCE_DIR: repoRoot,
        REPEATY_PREBUILT_BINARY: binary,
        PKGDEST: pkgdest,
        PKGEXT: '.pkg.tar.zst',
      },
    })
    if (result.error) throw result.error
    if (result.status !== 0)
      throw new Error('makepkg exited with status ' + String(result.status ?? result.signal))

    const expectedBuilt = 'repeaty-' + actualPkgver + '-' + pkgrel + '-x86_64.pkg.tar.zst'
    const builtFiles = (await readdir(pkgdest)).filter((entry) => entry.endsWith('.pkg.tar.zst'))
    if (builtFiles.length !== 1 || builtFiles[0] !== expectedBuilt)
      throw new Error(
        'Expected single Arch package ' + expectedBuilt + ', found: ' + builtFiles.join(', '),
      )

    const builtPath = join(pkgdest, expectedBuilt)
    const builtStat = await lstat(builtPath)
    if (!builtStat.isFile() || builtStat.isSymbolicLink() || builtStat.size <= 0)
      throw new Error('Built Arch package is invalid: ' + builtPath)

    await mkdir(bundleDir, { recursive: true })
    for (const entry of await readdir(bundleDir)) {
      if (entry.endsWith('.pkg.tar.zst')) await rm(join(bundleDir, entry), { force: true })
    }
    const targetName = 'Repeaty_' + version + '_x86_64.pkg.tar.zst'
    const targetPath = join(bundleDir, targetName)
    await copyFile(builtPath, targetPath)
    return targetPath
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function main() {
  const outputPath = await buildArchPackage()
  console.log('Built Arch Linux package: ' + outputPath)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
