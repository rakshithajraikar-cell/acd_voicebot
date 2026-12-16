# Clean-Clone Verification Script for W5 Backend & Sessions
# Verifies: fresh clone -> venv setup -> pip install -> pytest -> server starts -> health & website checks pass.

param(
    [int]$Port = 8011,
    [switch]$IncludeWorkingTree
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$TempDir = Join-Path $env:TEMP ("aivc-clean-clone-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
$ServerProc = $null

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " W5 Clean-Clone Setup & Release Gate Verification" -ForegroundColor Cyan
Write-Host " Source Repo : $RepoRoot"
Write-Host " Clean Clone : $TempDir"
Write-Host "=================================================================" -ForegroundColor Cyan

try {
    Write-Host "`n[1/5] Creating fresh clone..." -ForegroundColor Yellow
    git clone --local --no-hardlinks $RepoRoot $TempDir | Out-Null

    if ($IncludeWorkingTree) {
        Write-Host "      Syncing uncommitted working tree files for pre-commit verification..." -ForegroundColor DarkGray
        foreach ($folder in @("app", "tests", "docs", "scripts", ".github")) {
            $src = Join-Path $RepoRoot $folder
            $dst = Join-Path $TempDir $folder
            if (Test-Path $src) {
                Copy-Item -Path $src -Destination $TempDir -Recurse -Force
            }
        }
        foreach ($file in @("README.md", "requirements.txt", "run.py", "pytest.ini")) {
            $srcFile = Join-Path $RepoRoot $file
            if (Test-Path $srcFile) {
                Copy-Item -Path $srcFile -Destination (Join-Path $TempDir $file) -Force
            }
        }
    }

    Push-Location $TempDir

    Write-Host "[2/5] Creating fresh virtual environment and installing requirements.txt..." -ForegroundColor Yellow
    python -m venv .venv
    $VenvPython = Join-Path $TempDir ".venv\Scripts\python.exe"
    & $VenvPython -m pip install --disable-pip-version-check -r requirements.txt

    Write-Host "[3/5] Running full automated test suite (python -m pytest)..." -ForegroundColor Yellow
    & $VenvPython -m pytest
    if ($LASTEXITCODE -ne 0) {
        throw "pytest failed with exit code $LASTEXITCODE"
    }

    Write-Host "[4/5] Launching server on port $Port in Mock Mode..." -ForegroundColor Yellow
    $env:PORT = "$Port"
    $env:HOST = "127.0.0.1"
    $env:MOCK_MODE = "true"
    $ServerProc = Start-Process -FilePath $VenvPython -ArgumentList "run.py" -WorkingDirectory $TempDir -PassThru -WindowStyle Hidden

    $Healthy = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        try {
            $HealthRes = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2
            if ($HealthRes.status -eq "ok") {
                $Healthy = $true
                break
            }
        } catch {
            # Wait for startup
        }
    }
    if (-not $Healthy) {
        throw "Server failed to pass /health within 15 seconds."
    }

    Write-Host "[5/5] Verifying /health, /ready, /api/v1/health/aggregate, /, and /openapi.json..." -ForegroundColor Yellow
    $ReadyRes = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/ready" -TimeoutSec 3
    if (-not $ReadyRes.ready) { throw "/ready returned ready=false" }

    $AggRes = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health/aggregate" -TimeoutSec 3
    if ($AggRes.status -ne "ready") { throw "/api/v1/health/aggregate not ready" }

    $DashRes = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 3
    if ($DashRes.Content -notmatch "HEALTH CHECK: PASSED") { throw "Dashboard missing HEALTH CHECK: PASSED" }

    $SpecRes = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/openapi.json" -TimeoutSec 3
    if (-not $SpecRes.paths) { throw "OpenAPI spec missing paths" }

    Write-Host "`nCLEAN-CLONE VERIFICATION PASSED SUCCESSFULLY!" -ForegroundColor Green
}
finally {
    if ($ServerProc -and -not $ServerProc.HasExited) {
        Stop-Process -Id $ServerProc.Id -Force -ErrorAction SilentlyContinue
    }
    Pop-Location -ErrorAction SilentlyContinue
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
