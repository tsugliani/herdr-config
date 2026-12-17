# Windows: herdr.sh from PowerShell. PowerShell doesn't run a .sh (it opens it in whatever
# app .sh files belong to), and Git for Windows leaves bash.exe off PATH, so this finds
# Git's bash and runs herdr.sh with it. Same commands:
#
#   .\herdr.ps1 install [--force]
#   .\herdr.ps1 pull | status | uninstall
#
# First it checks for what the setup needs, and offers to install what's missing with winget:
#   Git for Windows (Git.Git)   bash for herdr.sh, sh for the mods' scripts, git for the git mods
#   jq (jqlang.jq)              keys.json and Claude Code's statusLine (the session bar's usage)
# If Windows refuses to run scripts:  powershell -ExecutionPolicy Bypass -File .\herdr.ps1 install
$ErrorActionPreference = 'Stop'

# A new install puts itself on PATH for new shells only: read PATH again for this one.
function Update-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# Asks before installing with winget. $true once it's installed.
function Install-Missing([string]$what, [string]$id) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "$what is missing, and winget isn't here to install it: install $id yourself (scoop or its website)."
    return $false
  }
  $answer = Read-Host "$what is missing. Install it now with 'winget install --id $id'? [y/N]"
  if ($answer -notmatch '^(y|yes)$') { return $false }
  winget install --id $id --exact --source winget --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) { Write-Host "winget couldn't install $id (exit $LASTEXITCODE)."; return $false }
  Update-Path
  return $true
}

# Git for Windows' bin\bash.exe (the one that puts Git's tools on PATH): beside the git on
# PATH, else where its installers put it. A Scoop install is taken through its `current`
# link, so a path saved from it (Claude Code's statusLine) survives Git updates.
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
  foreach ($b in $tries) { if (Test-Path -LiteralPath $b -PathType Leaf) { return $b } }
  return $null
}

$bash = Find-GitBash
if (-not $bash) {
  if (Install-Missing 'Git for Windows' 'Git.Git') { $bash = Find-GitBash }
  if (-not $bash) { Write-Host 'herdr.sh needs Git for Windows (winget install Git.Git, or scoop install git).'; exit 1 }
}

if (-not (Get-Command jq -ErrorAction SilentlyContinue)) {
  if (-not (Install-Missing 'jq' 'jqlang.jq')) {
    Write-Host 'Going on without jq: keys.json and the session bar''s Claude usage are skipped.'
  }
}

$script = (Join-Path $PSScriptRoot 'herdr.sh') -replace '\\', '/'
& $bash $script @args
exit $LASTEXITCODE
