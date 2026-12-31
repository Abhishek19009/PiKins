param([string]$Plan, [switch]$LibraryOnly, [switch]$Recover)
$ErrorActionPreference = 'Stop'

function Write-UpdateJson($File, $Value) {
    $Temporary = $File + '.tmp'
    [IO.File]::WriteAllText($Temporary, ($Value | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $Temporary -Destination $File -Force
}
function Move-UpdatePath($Source, $Destination) {
    for ($Attempt = 0; $Attempt -lt 40; $Attempt++) {
        try { Move-Item -LiteralPath $Source -Destination $Destination; return }
        catch { if ($Attempt -eq 39) { throw }; Start-Sleep -Milliseconds 250 }
    }
}
function Assert-AppPath($Name) {
    $Parts = $Name -split '/'
    foreach ($Part in $Parts) {
        if (!$Part -or $Part -in @('.', '..') -or $Part -match '[\\:\x00-\x1f]' -or $Part -match '[. ]$' -or $Part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)') { throw 'Unsafe update file.' }
    }
    $Root = $Parts[0]
    if ($Root -notin @('PiKins.exe', 'resources', 'locales', 'LICENSE', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'version', 'icudtl.dat', 'resources.pak', 'vk_swiftshader_icd.json') -and $Root -notmatch '^(chrome_[a-z0-9_]+\.pak|[a-z0-9_-]+\.dll|[a-z0-9_-]+\.bin)$') { throw 'Unexpected update file.' }
    if ($Parts.Count -gt 1 -and $Root -notin @('resources', 'locales')) { throw 'Unexpected update directory.' }
}
function Assert-UpdatePayload($Job) {
    if ((Get-Item -LiteralPath $Job.payload -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Update payload is a link.' }
    if ((Get-FileHash -LiteralPath $Job.payload -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Job.sha256) { throw 'Update checksum verification failed. The existing app was not replaced.' }
    if ($Job.mode -eq 'portable') {
        if ((Get-Item -LiteralPath $Job.stage -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Update staging folder is a link.' }
        $Actual = @(Get-ChildItem -LiteralPath $Job.stage -Recurse -Force)
        foreach ($Item in $Actual) { if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Update staging contains a link.' } }
        if (@($Actual | Where-Object { !$_.PSIsContainer }).Count -ne @($Job.files).Count) { throw 'Update staging files changed.' }
        foreach ($File in $Job.files) {
            Assert-AppPath $File.path
            $Target = Join-Path $Job.stage $File.path
            $Item = Get-Item -LiteralPath $Target
            if ($Item.PSIsContainer -or $Item.Length -ne $File.size -or (Get-FileHash -LiteralPath $Target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $File.sha256) { throw 'An update staging file failed verification.' }
        }
    }
}
function Test-UpdatePending($Job, $Work) {
    try {
        $Pending = Get-Content -LiteralPath (Join-Path $Job.profile '.app-update-pending.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($Pending.nonce -ne $Job.nonce -or $Pending.version -ne $Job.version) { return $false }
        $Cancel = Join-Path $Work 'cancel.json'
        if (Test-Path -LiteralPath $Cancel) { $Value = Get-Content -LiteralPath $Cancel -Raw -Encoding UTF8 | ConvertFrom-Json; if ($Value.nonce -eq $Job.nonce) { return $false } }
        return $true
    } catch { return $false }
}
function Stop-CanceledUpdate($Job, $Work) {
    if (!(Test-UpdatePending $Job $Work)) { Write-UpdateJson (Join-Path $Work 'canceled.json') @{ nonce = $Job.nonce }; exit 0 }
}
function Get-ProfileCompatibility($Profile) {
    $Marker = Join-Path $Profile '.pikins-profile-format.json'
    if (Test-Path -LiteralPath $Marker) {
        $Item = Get-Item -LiteralPath $Marker -Force
        if ($Item.PSIsContainer -or $Item.Length -gt 4096 -or ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe profile compatibility declaration.' }
        $Value = Get-Content -LiteralPath $Marker -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($Value.protocol -ne 1 -or $Value.format -notmatch '^[a-z0-9-]{1,100}$') { throw 'Invalid profile compatibility declaration.' }
        return 'declared:' + $Value.format
    }
    if (Test-Path -LiteralPath (Join-Path $Profile 'pikins.sqlite')) { return 'unversioned-sqlite' }
    if (Test-Path -LiteralPath (Join-Path $Profile 'pikins.json')) { return 'legacy-json' }
    return 'unversioned-empty'
}
function Assert-ProfileRollback($Job, $Journal) {
    if (!$Job.profile) { return } # Library-only app-file fixtures have no profile.
    $Acknowledgment = Join-Path (Split-Path -Parent $Job.payload) 'started.json'
    if (Test-Path -LiteralPath $Acknowledgment) {
        $Status = Get-Content -LiteralPath $Acknowledgment -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($Status.version -eq $Job.version -and $Status.nonce -eq $Job.nonce) { throw 'Startup was already acknowledged. Keep the current app and newer user work; do not run rollback recovery.' }
    }
    if (!$Journal.profileCompatibility -or (Get-ProfileCompatibility $Job.profile) -ne $Journal.profileCompatibility) {
        throw 'Profile compatibility changed before startup confirmation. Old binaries were NOT restored or launched. The current profile and previous app backup are preserved; repair or reopen the updated app with a compatible version.'
    }
}
function Restore-PortableFiles($Job, $Journal) {
    if (Test-Path -LiteralPath (Join-Path $Journal.backup 'recovered.json')) { return }
    Assert-ProfileRollback $Job $Journal
    foreach ($Name in $Journal.placed) {
        Assert-AppPath $Name
        if ($Name -in $Journal.previous -and !(Test-Path -LiteralPath (Join-Path $Journal.backup $Name))) { continue }
        $Target = Join-Path $Job.directory $Name
        if (Test-Path -LiteralPath $Target) { Remove-Item -LiteralPath $Target -Recurse -Force }
    }
    foreach ($Name in $Journal.previous) {
        Assert-AppPath $Name
        $Saved = Join-Path $Journal.backup $Name
        if (Test-Path -LiteralPath $Saved) { Move-UpdatePath $Saved (Join-Path $Job.directory $Name) }
    }
    Write-UpdateJson (Join-Path $Journal.backup 'recovered.json') @{ ok = $true }
}
function Install-PortableFiles($Job) {
    $Backup = Join-Path $Job.directory ('.pikins-update-backup-' + $Job.nonce)
    New-Item -ItemType Directory -Path $Backup | Out-Null
    $Compatibility = if ($Job.profile) { Get-ProfileCompatibility $Job.profile } else { 'not-tracked' }
    $Journal = @{ backup = $Backup; previous = @(); placed = @(); profileCompatibility = $Compatibility }
    Write-UpdateJson (Join-Path $Backup 'plan.json') $Job
    Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $Backup 'recover.ps1')
    try {
        $Names = @($Job.files | ForEach-Object { ($_.path -split '/')[0] } | Sort-Object -Unique)
        foreach ($Name in $Names) {
            Assert-AppPath $Name
            $Target = Join-Path $Job.directory $Name
            if (Test-Path -LiteralPath $Target) {
                if ((Get-Item -LiteralPath $Target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Existing app path is a link.' }
                $Journal.previous += $Name
                Write-UpdateJson (Join-Path $Backup 'journal.json') $Journal
                Move-UpdatePath $Target (Join-Path $Backup $Name)
            }
            $Journal.placed += $Name
            Write-UpdateJson (Join-Path $Backup 'journal.json') $Journal
            Move-UpdatePath (Join-Path $Job.stage $Name) $Target
        }
        return $Journal
    } catch {
        try { Restore-PortableFiles $Job $Journal }
        catch { throw "Portable rollback needs recovery from $Backup. Close PiKins and run recover.ps1 -Recover from that folder." }
        throw
    }
}
if ($LibraryOnly) { return }
if (!$Plan -and $Recover) { $Plan = Join-Path $PSScriptRoot 'plan.json' }
$Job = $null; $ParentExited = $false; $Journal = $null; $NewApp = $null; $RollbackFailed = $false
try {
    $Job = Get-Content -LiteralPath $Plan -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($Job.nonce -notmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or $Job.version -notmatch '^\d+\.\d+\.\d+$' -or $Job.mode -notin @('installed', 'portable') -or $Job.sha256 -notmatch '^[a-f0-9]{64}$') { throw 'Invalid update plan.' }
    if ($Recover) {
        $Backup = Join-Path $Job.directory ('.pikins-update-backup-' + $Job.nonce)
        if ([IO.Path]::GetFullPath($PSScriptRoot) -ne [IO.Path]::GetFullPath($Backup)) { throw 'Recovery must run from the original rollback folder.' }
        $Saved = Get-Content -LiteralPath (Join-Path $Backup 'journal.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ([IO.Path]::GetFullPath($Saved.backup) -ne [IO.Path]::GetFullPath($Backup)) { throw 'Invalid rollback folder.' }
        Restore-PortableFiles $Job $Saved
        Write-Output 'Original compatible PiKins app files restored. Your app data was not changed.'
        exit 0
    }
    $Work = Split-Path -Parent $Plan
    if ([IO.Path]::GetFullPath($Work) -ne [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) ('pikins-update-' + $Job.nonce)))) { throw 'Invalid update work folder.' }
    $Suffix = if ($Job.mode -eq 'installed') { '-setup.exe' } else { '-portable.zip' }
    $PayloadPath = [IO.Path]::GetFullPath($Job.payload)
    $ExpectedPayloads = @([IO.Path]::GetFullPath((Join-Path $Work ('PiKins-' + $Job.version + '-win-x64' + $Suffix))))
    if ($Job.mode -eq 'portable') { $ExpectedPayloads += [IO.Path]::GetFullPath((Join-Path $Work ('PiKins-' + $Job.version + '-win-x64.zip'))) }
    if ($PayloadPath -notin $ExpectedPayloads) { throw 'Invalid update payload path.' }
    if ((Get-Item -LiteralPath $Job.directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'App folder is a link.' }
    if ($Job.mode -eq 'portable' -and ([IO.Path]::GetFullPath((Split-Path -Parent $Job.stage)) -ne [IO.Path]::GetFullPath($Job.directory) -or (Split-Path -Leaf $Job.stage) -notlike '.pikins-update-stage-*')) { throw 'Invalid staging folder.' }
    if (!$Job.profile -or ![IO.Path]::IsPathRooted($Job.profile)) { throw 'Invalid profile path.' }
    Get-ProfileCompatibility $Job.profile | Out-Null
    $Parent = Get-Process -Id $Job.parent
    $PreviousExecutable = Split-Path -Leaf $Parent.Path
    if ($PreviousExecutable -ne 'PiKins.exe' -or [IO.Path]::GetFullPath($Parent.Path) -ne [IO.Path]::GetFullPath((Join-Path $Job.directory $PreviousExecutable))) { throw 'Invalid app process.' }
    Assert-UpdatePayload $Job
    Stop-CanceledUpdate $Job $Work
    Write-UpdateJson (Join-Path $Work 'ready.json') @{ nonce = $Job.nonce; pid = $PID }
    $Deadline = [DateTime]::UtcNow.AddSeconds(120)
    while (!$Parent.WaitForExit(200)) {
        Stop-CanceledUpdate $Job $Work
        if ([DateTime]::UtcNow -gt $Deadline) { throw 'PiKins did not close. The existing app was not replaced.' }
    }
    Stop-CanceledUpdate $Job $Work
    $ParentExited = $true
    Assert-UpdatePayload $Job
    Stop-CanceledUpdate $Job $Work
    if ($Job.mode -eq 'installed') {
        $Arguments = '/S --updated --force-run /D=' + $Job.directory
        if ($Job.elevate) { $Arguments = '/S --updated --force-run /allusers /D=' + $Job.directory }
        $Start = @{ FilePath = $Job.payload; ArgumentList = $Arguments; PassThru = $true; Wait = $true }
        if ($Job.elevate) { $Start.Verb = 'RunAs' }
        $Installer = Start-Process @Start
        if ($Installer.ExitCode -ne 0) { throw "The installer did not complete (exit $($Installer.ExitCode)). Reopen PiKins or run the downloaded installer manually." }
    } else {
        $Journal = Install-PortableFiles $Job
        $Executables = @($Job.files | Where-Object { $_.path -eq 'PiKins.exe' })
        if ($Executables.Count -ne 1) { throw 'Update requires one application executable.' }
        $NewApp = Start-Process -FilePath (Join-Path $Job.directory $Executables[0].path) -PassThru
    }
    $Started = $false
    for ($Attempt = 0; $Attempt -lt 180; $Attempt++) {
        $Marker = Join-Path $Work 'started.json'
        if (Test-Path -LiteralPath $Marker) {
            try { $Status = Get-Content -LiteralPath $Marker -Raw -Encoding UTF8 | ConvertFrom-Json; if ($Status.version -eq $Job.version -and $Status.nonce -eq $Job.nonce) { $Started = $true; break } } catch { }
        }
        if ($NewApp -and $NewApp.HasExited) { break }
        Start-Sleep -Milliseconds 500
    }
    if (!$Started) { throw 'The updated app did not confirm a successful startup. The portable update will be rolled back; installed apps may need to be reopened manually.' }
    Write-UpdateJson (Join-Path $Job.profile '.app-update-result.json') @{ ok = $true; version = $Job.version; nonce = $Job.nonce }
    Remove-Item -LiteralPath (Join-Path $Job.profile '.app-update-pending.json') -Force -ErrorAction SilentlyContinue
    if ($Journal) { Remove-Item -LiteralPath $Journal.backup -Recurse -Force -ErrorAction SilentlyContinue }
    if ($Job.stage) { Remove-Item -LiteralPath $Job.stage -Recurse -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
} catch {
    $Message = $_.Exception.Message
    if ($Message -like 'Portable rollback needs recovery*') { $RollbackFailed = $true }
    if ($Journal) {
        try {
            if ($NewApp -and !$NewApp.HasExited) {
                & "$env:SystemRoot\System32\taskkill.exe" /PID $NewApp.Id /T /F | Out-Null
                if (!$NewApp.WaitForExit(10000)) { throw 'The updated process did not stop; rollback is blocked.' }
            }
            Restore-PortableFiles $Job $Journal
        } catch { $RollbackFailed = $true; $Message = "Update failed; automatic rollback is blocked. $($_.Exception.Message) Previous app files are safe in $($Journal.backup). Preserve the profile and use a compatible app version; do not downgrade a migrated profile." }
    }
    if ($Job) {
        try {
            Write-UpdateJson (Join-Path $Job.profile '.app-update-result.json') @{ ok = $false; message = $Message; nonce = $Job.nonce }
            Remove-Item -LiteralPath (Join-Path $Job.profile '.app-update-pending.json') -Force -ErrorAction SilentlyContinue
            if ($ParentExited -and !$RollbackFailed) { Start-Process -FilePath (Join-Path $Job.directory $PreviousExecutable) }
        } catch { }
    }
    exit 1
}
