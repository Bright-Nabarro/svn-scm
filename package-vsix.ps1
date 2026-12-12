[CmdletBinding()]
param(
    [switch]$Install,
    [string]$Out = "build/svn-scm.vsix"
)

$ErrorActionPreference = "Stop"

Push-Location $PSScriptRoot
try {
    function Add-PathEntry([string]$Path) {
        if ($Path -and (Test-Path -LiteralPath $Path) -and
            (($env:PATH -split ';') -notcontains $Path)) {
            $env:PATH = "$Path;$env:PATH"
        }
    }

    # Make the script usable from a shell that has not loaded the fnm profile,
    # or one opened before fnm was added to PATH.
    if (-not (Get-Command corepack -ErrorAction SilentlyContinue)) {
        $fnmCommand = Get-Command fnm -ErrorAction SilentlyContinue
        $fnmExe = if ($fnmCommand) { $fnmCommand.Source } else {
            $candidate = Join-Path $env:LOCALAPPDATA "fnm\fnm.exe"
            if (Test-Path -LiteralPath $candidate) { $candidate }
        }

        if ($fnmExe) {
            Add-PathEntry (Split-Path -Parent $fnmExe)
            (& $fnmExe env --shell powershell | Out-String) | Invoke-Expression
        }
    }

    if (-not (Get-Command corepack -ErrorAction SilentlyContinue)) {
        # Last resort: use an installed fnm Node version directly.
        $versionsRoot = Join-Path $env:APPDATA "fnm\node-versions"
        if (Test-Path -LiteralPath $versionsRoot) {
            $nodeInstall = Get-ChildItem -LiteralPath $versionsRoot -Directory |
                Where-Object { $_.Name -match '^v24\.' } |
                Sort-Object Name -Descending |
                ForEach-Object { Join-Path $_.FullName "installation" } |
                Where-Object { Test-Path -LiteralPath (Join-Path $_ "corepack.cmd") } |
                Select-Object -First 1
            if ($nodeInstall) {
                Add-PathEntry $nodeInstall
            }
        }
    }

    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        throw "Node.js was not found. Install Node.js 24, then rerun this script."
    }
    if (-not (Get-Command corepack -ErrorAction SilentlyContinue)) {
        throw "Corepack was not found. Install Node.js 24 (it bundles Corepack), then reopen the terminal."
    }
    if (-not (Test-Path -LiteralPath "node_modules")) {
        throw "Dependencies are not installed. Run 'corepack yarn install --immutable' first."
    }

    $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"

    $outPath = if ([System.IO.Path]::IsPathRooted($Out)) {
        $Out
    }
    else {
        Join-Path $PSScriptRoot $Out
    }
    $outDir = Split-Path -Parent $outPath
    if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
        New-Item -ItemType Directory -Path $outDir | Out-Null
    }

    Write-Host "==> Checks, production build, and VSIX packaging" -ForegroundColor Cyan
    & corepack yarn vsce package --no-yarn -o $outPath
    if ($LASTEXITCODE -ne 0) {
        throw "vsce package failed (exit code $LASTEXITCODE)."
    }

    Write-Host "==> Package size budgets" -ForegroundColor Cyan
    & node scripts/check-package-size.cjs $outPath
    if ($LASTEXITCODE -ne 0) {
        throw "Package size check failed (exit code $LASTEXITCODE)."
    }

    $vsix = Get-Item -LiteralPath $outPath
    Write-Host ("==> Packaged: {0} ({1:N0} bytes)" -f $vsix.FullName, $vsix.Length) -ForegroundColor Green

    if ($Install) {
        $codePath = (Get-Command code -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        if (-not $codePath) {
            $fallback = Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\bin\code.cmd"
            if (Test-Path -LiteralPath $fallback) {
                $codePath = $fallback
            }
        }
        if (-not $codePath) {
            throw "VS Code CLI was not found. Install the VSIX manually from the Extensions view."
        }

        Write-Host "==> Installing into VS Code" -ForegroundColor Cyan
        & $codePath --install-extension $vsix.FullName --force
        if ($LASTEXITCODE -ne 0) {
            throw "VS Code install failed (exit code $LASTEXITCODE)."
        }
        Write-Host "==> Reload the VS Code window to activate the extension." -ForegroundColor Yellow
    }
}
finally {
    Pop-Location
}
