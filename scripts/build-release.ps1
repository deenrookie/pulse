# Use an isolated source copy with fresh web/dist; no input is modified or deleted.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$SourceRoot,
    [Parameter(Mandatory = $true)][string]$FrontendDist,
    [Parameter(Mandatory = $true)][string]$OutputRoot,
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version = '0.3.12'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# Resolve-Path/GetFullPath do not resolve junction targets. Reject links in
# every existing ancestor before creating output or invoking a build tool.
function Assert-PlainPath([string]$Path) {
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Reparse points are not allowed in release paths: $cursor"
        }
        $parent = [IO.Path]::GetDirectoryName($cursor)
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}
foreach ($path in @($SourceRoot, $FrontendDist, $OutputRoot)) {
    if (-not [IO.Path]::IsPathRooted($path)) { throw "Use absolute paths: $path" }
    Assert-PlainPath $path
}
$repo = (Resolve-Path -LiteralPath $SourceRoot).Path
$frontend = (Resolve-Path -LiteralPath $FrontendDist).Path
$out = [IO.Path]::GetFullPath($OutputRoot)
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Assert-PlainPath $workspace
function Test-Within([string]$Child, [string]$Parent) {
    $prefix = $Parent.TrimEnd([char[]]'\/') + [IO.Path]::DirectorySeparatorChar
    return $Child.Equals($Parent, [StringComparison]::OrdinalIgnoreCase) -or $Child.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}
foreach ($inputPath in @($repo, $frontend, $workspace)) {
    if ((Test-Within $out $inputPath) -or (Test-Within $inputPath $out)) { throw 'Output must be independent of inputs and the script workspace.' }
}
if (Test-Path -LiteralPath $out) { throw "Output must not exist: $out" }
foreach ($required in @('go.mod', 'cmd/pulse/main.go', 'README.md', 'web/dist/index.html', 'web/dist/sw.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $repo $required) -PathType Leaf)) { throw "Missing source input: $required" }
}
if ((Get-Content -LiteralPath (Join-Path $repo 'cmd/pulse/main.go') -Raw) -notmatch ('var version = "' + [regex]::Escape($Version) + '"')) { throw 'Source version does not match release version.' }
function Get-DistManifest([string]$Root) {
    Assert-PlainPath $Root
    foreach ($entry in Get-ChildItem -LiteralPath $Root -Recurse -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Frontend must not contain links.' }
    }
    @(Get-ChildItem -LiteralPath $Root -Recurse -File | ForEach-Object {
        if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Frontend must not contain links.' }
        $_.FullName.Substring($Root.Length).Replace('\', '/') + ' ' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    } | Sort-Object)
}
$expected = Get-DistManifest $frontend
$actual = Get-DistManifest (Join-Path $repo 'web/dist')
if ($expected.Count -eq 0 -or (Compare-Object $expected $actual)) { throw 'Embedded dist differs from the supplied fresh frontend.' }
New-Item -ItemType Directory -Path $out | Out-Null
$targets = @(
    @{ Goos = 'windows'; Goarch = 'amd64'; Ext = '.exe' },
    @{ Goos = 'linux'; Goarch = 'amd64'; Ext = '' },
    @{ Goos = 'darwin'; Goarch = 'arm64'; Ext = '' }
)
$saved = @{}
foreach ($key in @('GOOS','GOARCH','CGO_ENABLED')) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
$records = @()
Push-Location -LiteralPath $repo
try {
    foreach ($target in $targets) {
        $env:GOOS = $target.Goos; $env:GOARCH = $target.Goarch; $env:CGO_ENABLED = '0'
        $bin = Join-Path $out "pulse-$($target.Goos)-$($target.Goarch)$($target.Ext)"
        & go build -mod=readonly -trimpath -buildvcs=false -ldflags '-s -w' -o $bin ./cmd/pulse
        $code = $LASTEXITCODE
        $records += @{ platform = "$($target.Goos)/$($target.Goarch)"; exit_code = $code; binary = $bin }
        if ($code -ne 0) { throw "Build failed: $($target.Goos)/$($target.Goarch), exit $code" }
    }
    $pack = @'
import hashlib, pathlib, sys, tarfile, zipfile
repo, out, version = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3]
for platform in ('windows_amd64', 'linux_amd64', 'darwin_arm64'):
    windows = platform.startswith('windows')
    binary = out / ('pulse-' + platform.replace('_', '-') + ('.exe' if windows else ''))
    archive = out / ('pulse_' + version + '_' + platform + ('.zip' if windows else '.tar.gz'))
    if windows:
        with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED) as z:
            z.write(binary, 'pulse.exe')
            z.write(repo / 'README.md', 'README.md')
    else:
        with tarfile.open(archive, 'x:gz') as t:
            for path, name, mode in [(binary, 'pulse', 0o755), (repo / 'README.md', 'README.md', 0o644)]:
                info = t.gettarinfo(str(path), arcname=name)
                info.mode = mode
                info.uid = info.gid = 0
                info.uname = info.gname = ''
                with path.open('rb') as f: t.addfile(info, f)
archives = sorted([*out.glob('*.zip'), *out.glob('*.tar.gz')])
(out / 'SHA256SUMS').write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest() + '  ' + p.name + '\n' for p in archives), encoding='utf-8')
print((out / 'SHA256SUMS').read_text())
'@
    $pack | & python - $repo $out $Version
    if ($LASTEXITCODE -ne 0) { throw "Packaging failed: exit $LASTEXITCODE" }
} finally {
    $records | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'build-records.json') -Encoding utf8
    Pop-Location
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
}
Get-ChildItem -LiteralPath $out | Select-Object Name, Length
