import { afterEach, expect, test } from 'bun:test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const repo = resolve(import.meta.dir, '..')
const roots: string[] = []
const powershell = process.env.LUMIVERSE_TEST_POWERSHELL ?? (process.platform === 'win32' ? 'powershell.exe' : Bun.which('pwsh'))
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lumiverse start dependencies '))
  roots.push(root)
  const healthy = join(root, 'healthy frontend')
  const frontend = join(root, 'selected frontend')
  const install = (base: string, name: string, source: string, extra = {}) => {
    const dir = join(base, 'node_modules', ...name.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js', ...extra }))
    writeFileSync(join(dir, 'index.js'), source)
    return dir
  }
  mkdirSync(healthy, { recursive: true })
  writeFileSync(join(healthy, 'package.json'), '{}')
  install(healthy, '@better-auth/oauth-provider', 'export {};', { exports: { './client': './index.js' } })
  install(healthy, 'vite', 'export {};')
  const plugin = install(healthy, 'vite-plugin-pwa', 'export {};', { exports: { import: './index.js', require: './index.cjs' } })
  writeFileSync(join(plugin, 'index.cjs'), 'module.exports = {};')
  const workbox = install(plugin, 'workbox-build', "import '@apideck/better-ajv-errors'; export {};")
  const helper = install(workbox, '@apideck/better-ajv-errors', 'export {};')
  writeFileSync(join(healthy, 'node_modules/.lumiverse-install-complete'), 'complete')
  cpSync(healthy, frontend, { recursive: true })
  const missing = join(frontend, helper.slice(healthy.length + 1), 'index.js')
  rmSync(missing)
  return { root, healthy, frontend, missing }
}

test('the shared start-script probe rejects missing nested Workbox files in a frontend path with spaces', () => {
  const { frontend, missing } = fixture()
  const check = () => Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', join(repo, 'scripts/frontend-dependency-probe.mjs'), 'all'], {
    cwd: frontend, stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
  })
  const broken = check()
  expect(broken.exitCode).not.toBe(0)
  expect(broken.stderr.toString()).toContain('@apideck/better-ajv-errors')
  writeFileSync(missing, 'export {};')
  expect(check().exitCode).toBe(0)
})

test('build validation loads the PWA import entry used by Vite even if the CommonJS entry is healthy', () => {
  const { frontend, missing } = fixture()
  writeFileSync(missing, 'export {};')
  rmSync(join(frontend, 'node_modules/vite-plugin-pwa/index.js'))
  const result = Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', join(repo, 'scripts/frontend-dependency-probe.mjs'), 'build'], {
    cwd: frontend, stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
  })
  expect(result.exitCode).not.toBe(0)
  expect(result.stderr.toString()).toContain('vite-plugin-pwa')
})

test.skipIf(process.platform === 'win32')('start.sh detects and repairs the missing Workbox dependency before declaring the install complete', () => {
  const { root, frontend, healthy, missing } = fixture()
  const source = readFileSync(join(repo, 'start.sh'), 'utf8')
  const functions = ['verify_frontend_dependencies', 'verify_dependencies', 'install_deps'].map(name => {
    const match = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))
    if (!match) throw new Error(`Missing start.sh function: ${name}`)
    return match[0]
  }).join('\n')
  const harness = join(root, 'check.sh')
  writeFileSync(harness, `set -euo pipefail
BACKEND_DIR="$1"
TEST_BUN="$2"
TEST_FRONTEND="$3"
TEST_HEALTHY="$4"
IS_TERMUX=false
IS_PROOT=false
installs=0
info() { echo "$*"; }
warn() { echo "$*"; }
err() { echo "$*" >&2; }
ok() { echo "$*"; }
_bun() {
  if [[ "$1" == pm ]]; then return 0; fi
  "$TEST_BUN" "$@"
}
run_bun_dependency_install() {
  installs=$((installs + 1))
  if [[ "$installs" == 2 ]]; then cp -R "$TEST_HEALTHY/node_modules" "$1/node_modules"; fi
}
repair_termux_frontend_native_deps() { :; }
${functions}
install_deps "$TEST_FRONTEND" frontend
echo "INSTALL_COUNT=$installs"
`)
  const result = Bun.spawnSync(['bash', harness, repo, process.execPath, frontend, healthy], { stdout: 'pipe', stderr: 'pipe', timeout: 10_000 })
  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString()).toContain('INSTALL_COUNT=2')
  expect(result.stdout.toString()).toContain('frontend dependency tree repaired')
  expect(existsSync(missing)).toBe(true)
})

for (const scenario of ['repair', 'build-failure']) test.skipIf(!powershell)(`start.ps1 ${scenario === 'repair' ? 'repairs missing Workbox files before building' : 'rejects failed builds without reporting success'}`, () => {
  const { root, frontend, healthy, missing } = fixture()
  const harness = join(root, 'check.ps1')
  writeFileSync(harness, `
$ErrorActionPreference = 'Stop'
$BackendDir = $env:TEST_REPO
$FrontendPath = $env:TEST_FRONTEND
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $BackendDir 'start.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$names = @('Test-DependencyLoad', 'Install-Deps', 'Build-Frontend', 'Write-Info', 'Write-Ok', 'Write-Warn', 'Write-Err')
$functions = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names }, $true)
foreach ($definition in $functions) { Invoke-Expression $definition.Extent.Text }
$script:installs = 0
function Invoke-BunDependencyInstall {
  param([string]$Dir)
  $script:installs++
  if ($script:installs -eq 2) { Copy-Item (Join-Path $env:TEST_HEALTHY 'node_modules') $Dir -Recurse }
}
function bun {
  if ($args[0] -eq 'pm') { $global:LASTEXITCODE = 0; return }
  if ($args[0] -eq 'run') { $global:LASTEXITCODE = 23; return }
  & $env:TEST_BUN @args
}
if ($env:TEST_SCENARIO -eq 'repair') {
  Install-Deps $FrontendPath 'frontend'
  if ($script:installs -ne 2) { throw "Expected repair, got $script:installs install(s)" }
  Write-Output 'REPAIRED'
} else {
  function Install-Deps { }
  try { Build-Frontend } catch {
    if ($_.Exception.Message -notmatch 'Frontend build failed with exit code 23') { throw }
    Write-Output 'BUILD_FAILURE_CAUGHT'
    exit 0
  }
  throw 'Build-Frontend accepted a failed build'
}
`)
  const result = Bun.spawnSync([powershell!, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harness], {
    cwd: root,
    env: { ...process.env, TEST_REPO: repo, TEST_FRONTEND: frontend, TEST_HEALTHY: healthy, TEST_BUN: process.execPath, TEST_SCENARIO: scenario },
    stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
  })
  if (result.exitCode !== 0) throw new Error(result.stdout.toString() + '\n' + result.stderr.toString())
  if (scenario === 'repair') {
    expect(result.stdout.toString()).toContain('REPAIRED')
    expect(existsSync(missing)).toBe(true)
  } else {
    expect(result.stdout.toString()).toContain('BUILD_FAILURE_CAUGHT')
    expect(result.stdout.toString()).not.toContain('Frontend built ->')
  }
}, 30_000)
