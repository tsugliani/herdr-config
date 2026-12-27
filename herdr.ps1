# Installs this repo's layouts and mods into the Herdr app's home, and brings changes made
# there back. Windows' twin of herdr.sh (macOS, Linux): the same commands, the same result.
#
#   .\herdr.ps1 install [--force]   copy layouts\, themes\, mods\ and keys.json into Herdr, check
#                                   the mods, switch layout and theme, and point Claude Code's
#                                   statusLine at the session bar's script, here and on each
#                                   connected machine with Claude Code
#   .\herdr.ps1 pull                copy edits made in Herdr back into this repo
#   .\herdr.ps1 status              what differs between this repo and Herdr
#   .\herdr.ps1 uninstall           remove them from Herdr (back to the main layout, the previous
#                                   statusLine and keys)
#
# Needs Git for Windows: the mods run git, and their scripts (and the statusLine script) run
# in Git's sh. The statusLine script also needs jq. install offers to get either with winget.
# HERDR_APP_HOME picks another Herdr home (default ~\.config\herdr-app).
# If Windows refuses to run scripts:  powershell -ExecutionPolicy Bypass -File .\herdr.ps1 install
# Runs in Windows PowerShell 5.1 and PowerShell 7.
$ErrorActionPreference = 'Stop'

$Repo = $PSScriptRoot
$HomeDir = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }
$Layout = 'herdr-tsugliani-git'
$Theme = 'herdr-tsugliani-theme'
$ClaudeDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$ClaudeSettings = Join-Path $ClaudeDir 'settings.json'
$Backups = Join-Path $HomeDir 'backups'
$StatusLineScript = Join-Path $HomeDir 'mods\herdr-tsugliani-session-bar\claude-statusline.sh'
$StatusLinePrev = Join-Path $Backups 'claude-statusline.prev.json'
$Keys = Join-Path $Repo 'keys.json'
$KeysHome = Join-Path $HomeDir 'keys.json'
$KeysPrev = Join-Path $Backups 'keys.prev.json'
# Herdr writes these into every mod folder; they are not ours to keep.
function Test-Excluded([string]$name) { $name -like '*.d.ts' -or $name -eq 'jsconfig.json' -or $name.StartsWith('.') }

# -- Files ----------------------------------------------------------------------------------

# UTF-8 without a BOM (Windows PowerShell's UTF8 writes one, which JSON readers refuse).
function Write-Text([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false))
}
function Read-Json([string]$path) { Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json }
function Write-Json([string]$path, $value) { Write-Text $path (($value | ConvertTo-Json -Depth 100) + "`n") }
function New-Dir([string]$path) { if (-not (Test-Path -LiteralPath $path)) { New-Item -ItemType Directory -Path $path | Out-Null } }
function Stamp { Get-Date -Format 'yyyyMMdd-HHmmss' }

# A folder's files (not excluded names, at any depth), as relative paths with /.
function Get-Tree([string]$dir) {
  $items = @()
  if (-not (Test-Path -LiteralPath $dir)) { return $items }
  foreach ($e in Get-ChildItem -LiteralPath $dir -Force) {
    if (Test-Excluded $e.Name) { continue }
    if ($e.PSIsContainer) { foreach ($sub in Get-Tree $e.FullName) { $items += "$($e.Name)/$sub" } }
    else { $items += $e.Name }
  }
  return $items
}

# Makes dst like src (rsync -a --delete): excluded names are neither copied nor deleted.
function Sync-Dir([string]$src, [string]$dst) {
  New-Dir $dst
  foreach ($e in @(Get-ChildItem -LiteralPath $dst -Force)) {
    if (Test-Excluded $e.Name) { continue }
    $twin = Join-Path $src $e.Name
    if (-not (Test-Path -LiteralPath $twin) -or ((Get-Item -LiteralPath $twin -Force).PSIsContainer -ne $e.PSIsContainer)) {
      Remove-Item -LiteralPath $e.FullName -Recurse -Force
    }
  }
  foreach ($e in Get-ChildItem -LiteralPath $src -Force) {
    if (Test-Excluded $e.Name) { continue }
    $to = Join-Path $dst $e.Name
    if ($e.PSIsContainer) { Sync-Dir $e.FullName $to }
    else { Copy-Item -LiteralPath $e.FullName -Destination $to -Force }
  }
}

# Whether two folders hold the same files with the same bytes (excluded names aside).
function Test-SameDir([string]$a, [string]$b) {
  $ta = @(Get-Tree $a | Sort-Object); $tb = @(Get-Tree $b | Sort-Object)
  if (($ta -join "`n") -cne ($tb -join "`n")) { return $false }
  foreach ($f in $ta) {
    if ((Get-FileHash -LiteralPath (Join-Path $a $f)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $b $f)).Hash) { return $false }
  }
  return $true
}
function Test-SameFile([string]$a, [string]$b) { (Get-FileHash -LiteralPath $a).Hash -eq (Get-FileHash -LiteralPath $b).Hash }

function Get-Mods { Get-ChildItem -LiteralPath (Join-Path $Repo 'mods') -Directory | ForEach-Object { $_.Name } }
# Single files, as paths under the home: layouts and themes.
function Get-Files {
  foreach ($d in 'layouts', 'themes') {
    $p = Join-Path $Repo $d
    if (Test-Path -LiteralPath $p) { Get-ChildItem -LiteralPath $p -File | ForEach-Object { "$d\$($_.Name)" } }
  }
}

# Items whose installed copy differs from this repo (a name taken by something else, or local edits).
function Get-Conflicts {
  $out = @()
  foreach ($m in Get-Mods) {
    $h = Join-Path $HomeDir "mods\$m"
    if ((Test-Path -LiteralPath $h) -and -not (Test-SameDir (Join-Path $Repo "mods\$m") $h)) { $out += "mods\$m" }
  }
  foreach ($f in Get-Files) {
    $h = Join-Path $HomeDir $f
    if ((Test-Path -LiteralPath $h) -and -not (Test-SameFile (Join-Path $Repo $f) $h)) { $out += $f }
  }
  if ((Test-Path -LiteralPath $Keys) -and (Test-Path -LiteralPath $KeysHome) -and -not (Test-SameKeys)) { $out += 'keys.json' }
  return $out
}

# -- Keys: this repo's keys.json, Herdr's whole keymap -------------------------------------

# The same JSON whatever the spacing or key order (jq -S).
function ConvertTo-Canonical($v) {
  if ($v -is [System.Management.Automation.PSCustomObject]) {
    $o = [ordered]@{}
    foreach ($p in ($v.PSObject.Properties | Sort-Object Name)) { $o[$p.Name] = ConvertTo-Canonical $p.Value }
    return $o
  }
  if ($v -is [System.Collections.IList]) { return , @($v | ForEach-Object { ConvertTo-Canonical $_ }) }
  return $v
}
function Get-CanonicalJson([string]$path) { ConvertTo-Canonical (Read-Json $path) | ConvertTo-Json -Depth 100 -Compress }
function Test-SameKeys { try { (Get-CanonicalJson $Keys) -ceq (Get-CanonicalJson $KeysHome) } catch { $false } }

function Install-Keys {
  if (-not (Test-Path -LiteralPath $Keys)) { return }
  try { Read-Json $Keys | Out-Null } catch { Write-Host "keys.json isn't valid JSON: not installed"; return }
  if (Test-Path -LiteralPath $KeysHome) {
    if (-not (Test-Path -LiteralPath $KeysPrev)) { New-Dir $Backups; Copy-Item -LiteralPath $KeysHome -Destination $KeysPrev }
    if (Test-SameKeys) { Write-Host "Herdr's keys already match keys.json"; return }
  }
  Copy-Item -LiteralPath $Keys -Destination $KeysHome -Force
  Write-Host 'installed keys.json'
}

function Pull-Keys {
  if ((Test-Path -LiteralPath $Keys) -and (Test-Path -LiteralPath $KeysHome)) { Copy-Item -LiteralPath $KeysHome -Destination $Keys -Force }
}

# Herdr's keys.json goes back to how install first found it.
function Uninstall-Keys {
  if (-not (Test-Path -LiteralPath $KeysPrev)) { return }
  Move-Item -LiteralPath $KeysPrev -Destination $KeysHome -Force
  Write-Host "restored Herdr's previous keys"
}

# -- Git for Windows and jq -----------------------------------------------------------------

# A new install puts itself on PATH for new shells only: read PATH again for this one.
function Update-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# Asks before installing with winget. $true once it's installed.
function Install-Missing([string]$what, [string]$id, [string]$why) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "$what is missing ($why): install $id (winget or scoop)."
    return $false
  }
  $answer = Read-Host "$what is missing ($why). Install it now with 'winget install --id $id'? [y/N]"
  if ($answer -notmatch '^(y|yes)$') { return $false }
  winget install --id $id --exact --source winget --accept-package-agreements --accept-source-agreements | Out-Host
  if ($LASTEXITCODE -ne 0) { Write-Host "winget couldn't install $id (exit $LASTEXITCODE)."; return $false }
  Update-Path
  return $true
}

# Git for Windows' bin\bash.exe (the one that puts Git's tools on PATH): beside the git on
# PATH, else where its installers put it. A Scoop install is taken through its `current`
# link, so the statusLine saved from it survives Git updates.
function Find-GitBash {
  $tries = @()
  if (Get-Command git -ErrorAction SilentlyContinue) {
    $exec = & git --exec-path 2>$null
    if ($LASTEXITCODE -eq 0 -and $exec) {
      $root = (("$exec".Trim()) -replace '\\', '/') -replace '/(mingw64|mingw32|clangarm64|ucrt64)/libexec/git-core$', ''
      $tries += ($root -replace '/scoop/apps/git/[^/]+$', '/scoop/apps/git/current') + '/bin/bash.exe'
      $tries += "$root/bin/bash.exe"
    }
  }
  $tries += "$env:ProgramFiles\Git\bin\bash.exe", "$env:USERPROFILE\scoop\apps\git\current\bin\bash.exe", "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe"
  foreach ($b in $tries) { if ($b -and (Test-Path -LiteralPath $b -PathType Leaf)) { return ($b -replace '\\', '/') } }
  return $null
}

# -- Claude Code's statusLine: the session bar's script, through Git's bash ----------------

# What statusLine runs: Git's bash by its full path (Claude Code may start it from cmd.exe,
# where a .sh means nothing and bash isn't on PATH). $null without Git.
function Get-StatusLineCommand {
  $bash = Find-GitBash
  if (-not $bash) { return $null }
  return "`"$bash`" `"$($StatusLineScript -replace '\\', '/')`""
}
function Get-StatusLineNow {
  if (-not (Test-Path -LiteralPath $ClaudeSettings)) { return '' }
  try { $s = Read-Json $ClaudeSettings } catch { return '' }
  if ($s -and $s.statusLine -and $s.statusLine.command) { return [string]$s.statusLine.command }
  return ''
}
# Ours: the command install writes, whichever Git's bash it named.
function Test-OurStatusLine([string]$cmd) { $cmd -like "*`"$($StatusLineScript -replace '\\', '/')`"" }

function Install-StatusLine {
  $cmd = Get-StatusLineCommand
  if (-not $cmd) { Write-Host "No Git for Windows: Claude usage won't show in the session bar"; return }
  if (-not (Get-Command jq -ErrorAction SilentlyContinue)) { Write-Host "jq is missing (winget install jqlang.jq): Claude usage won't show in the session bar until it's there" }
  if (-not (Test-Path -LiteralPath $ClaudeSettings)) { New-Dir $ClaudeDir; Write-Text $ClaudeSettings "{}`n" }
  $now = Get-StatusLineNow
  if ($now -eq $cmd) { Write-Host "Claude Code's statusLine already runs claude-statusline.sh"; return }
  New-Dir $Backups
  Copy-Item -LiteralPath $ClaudeSettings -Destination (Join-Path $Backups "claude-settings-$(Stamp).json")
  $s = Read-Json $ClaudeSettings
  if ($null -eq $s) { $s = New-Object PSObject }
  # A command of ours from an earlier Git keeps the first install's previous value.
  if (-not (Test-OurStatusLine $now)) {
    $prev = if ($s.PSObject.Properties['statusLine']) { $s.statusLine } else { $null }
    Write-Json $StatusLinePrev $prev
  }
  $s | Add-Member -NotePropertyName statusLine -NotePropertyValue ([ordered]@{ type = 'command'; command = $cmd }) -Force
  Write-Json $ClaudeSettings $s
  Write-Host "Claude Code's statusLine now runs claude-statusline.sh: usage shows after each session's next reply"
}

function Uninstall-StatusLine {
  if (-not (Test-OurStatusLine (Get-StatusLineNow))) { return }
  $s = Read-Json $ClaudeSettings
  $prev = $null
  if (Test-Path -LiteralPath $StatusLinePrev) { try { $prev = Read-Json $StatusLinePrev } catch { $prev = $null } }
  if ($null -ne $prev) {
    $s | Add-Member -NotePropertyName statusLine -NotePropertyValue $prev -Force
    Write-Host "restored Claude Code's previous statusLine"
  } else {
    $s.PSObject.Properties.Remove('statusLine')
    Write-Host "removed Claude Code's statusLine"
  }
  Write-Json $ClaudeSettings $s
  Remove-Item -LiteralPath $StatusLinePrev -Force -ErrorAction SilentlyContinue
}

# -- The same on the other machines (hc machine ls), each from its own home -----------------
# The scripts are herdr.sh's. They travel base64-encoded in one argument with no quotes in
# it, so Windows' command-line quoting can't mangle them; the statusLine script rides inside.

$RemoteCommon = @'
d=$HOME/.local/share/herdr-tsugliani-session-bar; s="$HOME/.claude/settings.json"; me="$d/claude-statusline.sh"
now() { [ -f "$s" ] && jq -r ".statusLine.command // \"\"" "$s" 2>/dev/null || true; }
# This config is installed on that machine itself: its own script and setting stay.
own() { c="$(now)"; case "$c" in */mods/herdr-tsugliani-session-bar/claude-statusline.sh) [ -x "$c" ] ;; *) false ;; esac; }
'@
$RemoteInstall = @'
{ command -v claude || [ -x "$HOME/.local/bin/claude" ]; } >/dev/null 2>&1 || { echo no-claude; exit 0; }
command -v jq >/dev/null 2>&1 || { echo no-jq; exit 0; }
own && { echo own; exit 0; }
mkdir -p "$d/backups" && printf %s "$SCRIPT_B64" | base64 -d > "$me.tmp" && chmod +x "$me.tmp" && mv -f "$me.tmp" "$me" || exit 1
[ "$(now)" = "$me" ] && { echo already; exit 0; }
[ -f "$s" ] || { mkdir -p "$HOME/.claude"; echo "{}" > "$s"; }
cp "$s" "$d/backups/settings-$(date +%Y%m%d-%H%M%S).json"
jq ".statusLine // null" "$s" > "$d/statusline.prev.json"
jq --arg c "$me" ".statusLine = {type: \"command\", command: \$c}" "$s" > "$s.tmp" && mv -f "$s.tmp" "$s" && echo set
'@
$RemoteUninstall = @'
command -v jq >/dev/null 2>&1 || exit 0
if [ "$(now)" = "$me" ]; then
  p="$d/statusline.prev.json"
  if [ -s "$p" ] && [ "$(cat "$p")" != null ]; then jq --slurpfile p "$p" ".statusLine = \$p[0]" "$s" > "$s.tmp"
  else jq "del(.statusLine)" "$s" > "$s.tmp"; fi
  mv -f "$s.tmp" "$s" && echo restored
fi
rm -f "$me" "$d/statusline.prev.json"
'@
$RemoteStatus = @'
{ command -v claude || [ -x "$HOME/.local/bin/claude" ]; } >/dev/null 2>&1 || { echo no-claude; exit 0; }
if [ "$(now)" = "$me" ]; then echo ours; elif own; then echo own; else echo other; fi
'@

function ConvertTo-B64([byte[]]$bytes) { [Convert]::ToBase64String($bytes) }
function ConvertTo-B64Text([string]$text) { ConvertTo-B64 ([Text.Encoding]::UTF8.GetBytes(($text -replace "`r", ''))) }

$Hc = $null
function Find-Hc {
  $c = Get-Command hc -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $p = Join-Path $HOME '.local\bin\hc.exe'
  if (Test-Path -LiteralPath $p) { return $p }
  return $null
}

function Get-Machines([bool]$connected) {
  if (-not $Hc) { return @() }
  try { $ls = (& $Hc machine ls --json 2>$null | Out-String) | ConvertFrom-Json } catch { return @() }
  return @($ls.machines | Where-Object { ($_.state -eq 'connected') -eq $connected -and -not $_.temporary } | ForEach-Object { $_.name })
}

# Runs one of the scripts above with sh on machine $m; its output, trimmed ("failed: ..." if hc fails).
function Invoke-Remote([string]$m, [string]$body, [string]$extra = '') {
  $b64 = ConvertTo-B64Text ($extra + $RemoteCommon + "`n" + $body)
  $out = & $Hc exec --on $m sh -c "printf %s $b64 | base64 -d | sh" 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { return "failed: $($out.Trim())" }
  return $out.Trim()
}

function Install-RemoteStatusLine {
  if (-not $Hc) { return }
  $script = ConvertTo-B64 ([IO.File]::ReadAllBytes((Join-Path $Repo 'mods\herdr-tsugliani-session-bar\claude-statusline.sh')))
  foreach ($m in Get-Machines $true) {
    $r = Invoke-Remote $m $RemoteInstall "SCRIPT_B64=$script`n"
    switch -Regex ($r) {
      '^set$' { Write-Host "${m}: Claude Code's statusLine now runs claude-statusline.sh" }
      '^already$' { Write-Host "${m}: Claude Code's statusLine already runs claude-statusline.sh (script updated)" }
      '^own$' { Write-Host "${m}: has its own install of this config, left alone (update it there)" }
      '^no-claude$' { }
      '^no-jq$' { Write-Host "${m}: jq is missing there: its Claude usage won't show in the session bar" }
      default { Write-Host "${m}: couldn't set Claude Code's statusLine: $r" }
    }
  }
  foreach ($m in Get-Machines $false) { Write-Host "${m}: not connected, its statusLine was left alone" }
}

function Uninstall-RemoteStatusLine {
  if (-not $Hc) { return }
  foreach ($m in Get-Machines $true) {
    $r = Invoke-Remote $m $RemoteUninstall
    if ($r -eq 'restored') { Write-Host "${m}: restored Claude Code's previous statusLine" }
    elseif ($r) { Write-Host "${m}: couldn't restore Claude Code's statusLine: $r" }
  }
}

# -- Herdr ----------------------------------------------------------------------------------

function Find-HerdrApp {
  $c = Get-Command herdr-app -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  return $null
}
# Runs herdr-app and waits for it: on Windows it can be a GUI program, which '&' doesn't
# wait for, so its output would land after the script ends. Returns its exit code and what
# it wrote, without the reload WARN lines every check prints.
function Invoke-App([string]$app, [string[]]$argv) {
  $out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
  try {
    $line = ($argv | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $p = Start-Process -FilePath $app -ArgumentList $line -Wait -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    $text = [IO.File]::ReadAllText($out) + [IO.File]::ReadAllText($err)
    $kept = ($text -split "\r?\n") | Where-Object { $_.Trim() -and $_ -notmatch 'stranded script tasks' }
    return [pscustomobject]@{ Code = $p.ExitCode; Text = ($kept -join "`n") }
  } catch {
    return [pscustomobject]@{ Code = 1; Text = "$_" }
  } finally {
    Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
  }
}
function Get-HerdrStatus([string]$app) {
  if (-not $app) { return $null }
  $r = Invoke-App $app @('status')
  if ($r.Code -ne 0) { return $null }
  return $r.Text
}
# Checks every installed mod: one line when all pass, else each failure with its output.
function Test-Mods([string]$app) {
  $mods = @(Get-Mods); $failed = 0
  foreach ($m in $mods) {
    $r = Invoke-App $app @('check', (Join-Path $HomeDir "mods\$m"))
    if ($r.Code -ne 0) {
      $failed++
      Write-Host "check failed: mods\$m"
      ($r.Text -split "`n") | Where-Object { $_ -notmatch '^check passed' } | ForEach-Object { Write-Host "  $_" }
    }
  }
  if ($failed) { Write-Host "$failed of $($mods.Count) mods failed Herdr's check" }
  else { Write-Host "checked $($mods.Count) mods: all pass" }
}

# -- Commands -------------------------------------------------------------------------------

function Invoke-Install([bool]$force) {
  if (-not (Test-Path -LiteralPath $HomeDir)) { Write-Host "No Herdr home at $HomeDir (start Herdr once first)"; exit 1 }
  if (-not (Find-GitBash)) {
    if (-not (Install-Missing 'Git for Windows' 'Git.Git' 'the mods run git and sh')) { Write-Host 'Going on without Git: the git mods and the session bar will not work.' }
  }
  if (-not (Get-Command jq -ErrorAction SilentlyContinue)) {
    [void](Install-Missing 'jq' 'jqlang.jq' "the session bar's Claude usage")
  }
  $clash = @(Get-Conflicts)
  if ($clash.Count) {
    if (-not $force) {
      Write-Host "These already exist in $HomeDir and differ from this repo:"
      $clash | ForEach-Object { Write-Host "  $_" }
      Write-Host "Run '.\herdr.ps1 pull' to keep the installed version, or '.\herdr.ps1 install --force' to replace it (a backup is kept)."
      exit 1
    }
    $backup = Join-Path $Backups (Stamp)
    foreach ($item in $clash) {
      $to = Join-Path $backup $item
      New-Dir (Split-Path $to -Parent)
      Copy-Item -LiteralPath (Join-Path $HomeDir $item) -Destination $to -Recurse -Force
    }
    Write-Host "Backed up to $backup"
  }
  foreach ($d in 'mods', 'layouts', 'themes') { New-Dir (Join-Path $HomeDir $d) }
  foreach ($m in Get-Mods) { Sync-Dir (Join-Path $Repo "mods\$m") (Join-Path $HomeDir "mods\$m"); Write-Host "installed mods\$m" }
  foreach ($f in Get-Files) { Copy-Item -LiteralPath (Join-Path $Repo $f) -Destination (Join-Path $HomeDir $f) -Force; Write-Host "installed $f" }
  Install-Keys
  Install-StatusLine
  Install-RemoteStatusLine
  $app = Find-HerdrApp
  if (Get-HerdrStatus $app) {
    Test-Mods $app
    if ((Invoke-App $app @('do', 'layout.switch', '--name', $Layout)).Code -eq 0) { Write-Host "switched to the $Layout layout (ctrl-shift-l cycles layouts)" }
    if ((Invoke-App $app @('do', 'app.theme', '--name', $Theme)).Code -eq 0) { Write-Host "switched to the $Theme theme" }
  } else {
    Write-Host "Herdr isn't running (or herdr-app isn't on PATH): pick the $Layout layout and $Theme theme in Settings > Look."
  }
}

function Invoke-Pull {
  foreach ($m in Get-Mods) {
    $h = Join-Path $HomeDir "mods\$m"
    if (-not (Test-Path -LiteralPath $h)) { Write-Host "skip mods\$m (not installed)"; continue }
    Sync-Dir $h (Join-Path $Repo "mods\$m")
  }
  foreach ($f in Get-Files) {
    $h = Join-Path $HomeDir $f
    if (Test-Path -LiteralPath $h) { Copy-Item -LiteralPath $h -Destination (Join-Path $Repo $f) -Force }
  }
  Pull-Keys
  Write-Host "pulled into $Repo"
}

function Invoke-Status {
  $clash = @(Get-Conflicts)
  foreach ($m in Get-Mods) { if (-not (Test-Path -LiteralPath (Join-Path $HomeDir "mods\$m"))) { Write-Host "not installed: mods\$m" } }
  foreach ($f in Get-Files) { if (-not (Test-Path -LiteralPath (Join-Path $HomeDir $f))) { Write-Host "not installed: $f" } }
  if ((Test-Path -LiteralPath $Keys) -and -not (Test-Path -LiteralPath $KeysHome)) { Write-Host 'not installed: keys.json' }
  if ($clash.Count) { Write-Host 'differs:'; $clash | ForEach-Object { Write-Host "  $_" } } else { Write-Host 'installed copies match this repo' }
  $sl = Get-StatusLineNow
  if (Test-OurStatusLine $sl) { Write-Host "Claude Code's statusLine runs claude-statusline.sh" }
  elseif ($sl) { Write-Host "Claude Code's statusLine is something else (no usage in the session bar): $($sl.Substring(0, [Math]::Min(60, $sl.Length)))..." }
  else { Write-Host 'Claude Code has no statusLine (no usage in the session bar)' }
  if (-not $Hc) { return }
  foreach ($m in Get-Machines $true) {
    $r = Invoke-Remote $m $RemoteStatus
    switch -Regex ($r) {
      '^ours$' { Write-Host "${m}: Claude Code's statusLine runs claude-statusline.sh" }
      '^own$' { Write-Host "${m}: Claude Code's statusLine runs its own install's claude-statusline.sh" }
      '^other$' { Write-Host "${m}: Claude Code's statusLine is something else (no usage in the session bar)" }
      '^no-claude$' { }
      default { Write-Host "${m}: couldn't check Claude Code's statusLine" }
    }
  }
}

function Invoke-Uninstall {
  $app = Find-HerdrApp
  $st = Get-HerdrStatus $app
  if ($st -and $st -match "`"layout`":\s*`"$Layout`"") { [void](Invoke-App $app @('do', 'layout.switch', '--name', 'main')) }
  Uninstall-StatusLine
  Uninstall-RemoteStatusLine
  Uninstall-Keys
  foreach ($m in Get-Mods) { Remove-Item -LiteralPath (Join-Path $HomeDir "mods\$m") -Recurse -Force -ErrorAction SilentlyContinue; Write-Host "removed mods\$m" }
  foreach ($f in Get-Files) { Remove-Item -LiteralPath (Join-Path $HomeDir $f) -Force -ErrorAction SilentlyContinue; Write-Host "removed $f" }
}

$Hc = Find-Hc
switch ($args[0]) {
  'install' { Invoke-Install ($args[1] -eq '--force') }
  'pull' { Invoke-Pull }
  'status' { Invoke-Status }
  'uninstall' { Invoke-Uninstall }
  default {
    Get-Content -LiteralPath $PSCommandPath -TotalCount 12 | Select-Object -Skip 3 | ForEach-Object { $_ -replace '^# ?', '' }
    exit 1
  }
}
