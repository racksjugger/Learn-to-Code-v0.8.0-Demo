# Install all: installs what building a lesson needs into this Windows account, without
# administrator rights. Learn to Code runs it in a VS Code terminal with only the steps that are missing, and follows it
# through the progress file, one line per event: "start <step>", "done <step>", "fail <step> <why>" and "end".
# Keep this file ASCII: Windows PowerShell 5.1 reads a script without a byte order mark in the ANSI code page.
param(
  [Parameter(Mandatory = $true)][string]$Steps, # step names, comma-separated, in the order below (src/install.ts)
  [Parameter(Mandatory = $true)][string]$Progress, # the progress file; downloads go in its folder
  [switch]$DryRun, # show the commands without running them (LEARN_TO_CODE_INSTALL_DRY_RUN)
  [string]$FailAt = '', # in a dry run: the step that pretends to fail
  [double]$StepSeconds = 1 # in a dry run: how long each step pretends to take
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The steps this script knows, in the order they run, with their names in the terminal.
$Names = [ordered]@{
  'claude'        = 'Claude Code'
  'claude-login'  = 'Claude Code login'
  'uv'            = 'uv'
  'agent-reach'   = 'Agent Reach'
  'curl-cffi'     = 'curl_cffi'
  'deno'          = 'Deno'
  'ffmpeg'        = 'ffmpeg'
  'whisper'       = 'Whisper'
  'whisper-model' = 'Whisper model'
}

# Agent Reach's release on GitHub and its SHA-256 (the agent-reach package on PyPI is an impostor).
$AgentReachUrl = 'https://github.com/Panniantong/Agent-Reach/releases/download/v1.6.1/agent_reach-1.6.1-py3-none-any.whl'
$AgentReachSha256 = '6a1085cae53118c5f1271ab24041e55ec17c509932612b919208f04d10183acb'

# Whisper (whisper.cpp with Vulkan, for any graphics card) from its release on GitHub, its model from a fixed commit of
# whisper.cpp's page on Hugging Face, and their SHA-256.
$WhisperUrl = 'https://github.com/racksjugger/Whisper-AI-Vulkan/releases/download/v1.9.5-vulkan.1/whisper-v1.9.5-vulkan-win-x64.zip'
$WhisperSha256 = '7dfd0187ca2a4d66412043e238da2ae55d5a2e4568cb79876f4976e3f9ae31c8'
$ModelUrl = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin'
$ModelSha256 = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2'

# uv checks HTTPS certificates with Windows' own list, as browsers do, so an antivirus that scans HTTPS doesn't stop it.
$env:UV_SYSTEM_CERTS = '1'

# winget's exit codes that mean the package is there: 0x8A15002B (no newer version) and 0x8A150061 (already installed).
$WingetDone = @(0, -1978335189, -1978335135)
# What some of winget's other exit codes mean.
$WingetErrors = @{
  '0x8A15003A' = 'winget is turned off on this PC by an administrator (Group Policy).'
  '0x8A150019' = 'winget says this needs administrator rights.'
  '0x8A150008' = 'The download failed. Check the internet connection.'
  '0x8A150107' = 'There is no internet connection.'
  '0x8A15002D' = 'Windows or an antivirus blocked the installer.'
  '0x8A15010C' = 'The installation was cancelled.'
  '0x8A150109' = 'Restart the PC to finish the installation, then click Install all again.'
}

$Work = Split-Path -Parent $Progress

# Adds a line to the progress file that Learn to Code reads.
function Add-ProgressLine([string]$Line) {
  [IO.File]::AppendAllText($Progress, "$Line`n")
}

# Reads the PATH again from Windows, so that the programs earlier steps installed are found.
function Update-Path {
  $seen = @{}
  $dirs = foreach ($list in @($env:Path, [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'))) {
    foreach ($dir in "$list" -split ';') {
      $key = $dir.Trim().Trim('"').TrimEnd('\').ToLowerInvariant()
      if ($key -and -not $seen.ContainsKey($key)) {
        $seen[$key] = $true
        $dir.Trim()
      }
    }
  }
  $env:Path = $dirs -join ';'
}

# Quotes arguments for a Windows command line, so that ones with spaces or quotes arrive as they are.
function Join-Arguments([string[]]$Arguments) {
  $quoted = foreach ($a in $Arguments) {
    if ($a -and $a -notmatch '[\s"]') { $a }
    else { '"' + (($a -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }
  }
  $quoted -join ' '
}

# Shows a command and runs it in this terminal, so that it can ask questions there; returns its exit code (0 in a dry run).
function Start-Program([string]$Exe, [string[]]$Arguments) {
  Write-Host "> $Exe $(Join-Arguments $Arguments)" -ForegroundColor Cyan
  if ($DryRun) { return 0 }
  $p = Start-Process -FilePath $Exe -ArgumentList (Join-Arguments $Arguments) -NoNewWindow -PassThru
  $null = $p.Handle # Windows PowerShell can read the exit code only if it got the handle while the program ran
  $p.WaitForExit()
  return $p.ExitCode
}

# Runs a program with Start-Program and fails the step if it doesn't succeed.
function Invoke-Program([string]$Exe, [string[]]$Arguments) {
  $code = Start-Program $Exe $Arguments
  if ($code -ne 0) { throw "$(Split-Path $Exe -Leaf) stopped with exit code $code. Its message is in the terminal." }
}

# Downloads a file and checks its SHA-256, so that a changed or damaged download is never used.
function Get-CheckedFile([string]$Url, [string]$File, [string]$Sha256) {
  $code = Start-Program "$env:SystemRoot\System32\curl.exe" @('-fL', '--retry', '3', '-o', $File, $Url)
  if ($DryRun) { return }
  if ($code -ne 0) { throw "The download failed (curl exit code $code). Check the internet connection." }
  $hash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
  if ($hash -ne $Sha256) {
    Remove-Item -LiteralPath $File
    throw "The download isn't the expected file (its SHA-256 is $hash), so it wasn't used."
  }
}

# Returns winget, setting it up first on a new Windows account, where the Microsoft Store may not have done that yet.
function Find-Winget {
  $cmd = Get-Command winget.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cmd -and -not $DryRun) {
    Write-Host 'Setting up winget for this Windows account...'
    try { Add-AppxPackage -RegisterByFamilyName -MainPackage Microsoft.DesktopAppInstaller_8wekyb3d8bbwe } catch { Write-Host $_.Exception.Message }
    $cmd = Get-Command winget.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  }
  if ($cmd) { return $cmd.Source }
  if ($DryRun) { return 'winget.exe' }
  throw 'winget is missing. Install "App Installer" from the Microsoft Store, then click Install all again.'
}

# Installs a package with winget into this Windows account; a package that's already installed counts as done.
function Install-WingetPackage([string]$Id, [string[]]$More = @()) {
  $code = Start-Program (Find-Winget) (@('install', '--id', $Id, '-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements') + $More)
  if ($WingetDone -contains $code) { return }
  $hex = '0x{0:X8}' -f $code
  $why = $WingetErrors[$hex]
  if (-not $why) { $why = "winget couldn't install it (error $hex). Its message is in the terminal." }
  throw $why
}

# Returns Claude Code's program: claude.exe on the PATH or where Anthropic's installer puts it, else npm's claude.cmd.
function Find-Claude {
  $exe = Get-Command claude.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($exe) { return $exe.Source }
  $native = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
  if (Test-Path -LiteralPath $native) { return $native }
  $cmd = Get-Command claude.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  if ($DryRun) { return 'claude.exe' }
}

# Installs Claude Code with Anthropic's installer, in a PowerShell of its own so that the installer can't end this script.
function Install-Claude {
  $tls = '[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072' # adds TLS 1.2, which old settings leave out
  $code = Start-Program "$PSHOME\powershell.exe" @('-NoProfile', '-Command', "$tls; irm https://claude.ai/install.ps1 | iex")
  if ($code -ne 0) { throw "Anthropic's installer stopped with exit code $code. Its message is in the terminal." }
  if (-not (Find-Claude)) { throw "Anthropic's installer finished, but Claude Code isn't there." }
}

# Logs in to Claude Code in the browser, then checks that the login worked.
function Connect-Claude {
  $claude = Find-Claude
  if (-not $claude) { throw 'Claude Code is missing.' }
  Write-Host 'Claude Code opens your browser. Log in there with your Claude account (Pro, Max, Team or Enterprise).' -ForegroundColor Yellow
  [void](Start-Program $claude @('auth', 'login'))
  if ($DryRun) { return }
  $ErrorActionPreference = 'Continue' # what claude writes to its error output isn't a failure here
  $status = (& $claude auth status 2>$null) -join "`n" # never shown: it has the account's email address
  $loggedIn = $true # an answer that can't be read counts as logged in, as in src/setup.ts
  try { $loggedIn = (ConvertFrom-Json $status).loggedIn -ne $false } catch { }
  if (-not $loggedIn) { throw "The login didn't finish. Click Install all to try again." }
}

# Returns uv: on the PATH, or in winget's folder for programs when the PATH hasn't caught up.
function Find-Uv {
  $cmd = Get-Command uv.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  $link = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\uv.exe'
  if (Test-Path -LiteralPath $link) { return $link }
  if ($DryRun) { return 'uv.exe' }
  throw 'uv is missing. Click Install all again.'
}

# Installs Agent Reach from its GitHub release, checking the download, with yt-dlp and curl_cffi; then puts it on the PATH.
function Install-AgentReach {
  $uv = Find-Uv
  $name = ($AgentReachUrl -split '/')[-1] # uv reads the version from the wheel's name
  $wheel = Join-Path $Work $name
  Get-CheckedFile $AgentReachUrl $wheel $AgentReachSha256
  Invoke-Program $uv @('tool', 'install', '--force', $wheel, '--with', 'yt-dlp[curl-cffi]') # --force: replace a broken or partial install
  Invoke-Program $uv @('tool', 'update-shell')
}

# Adds curl_cffi to the yt-dlp of an Agent Reach that was installed without it.
function Install-CurlCffi {
  $python = Join-Path $env:APPDATA 'uv\tools\agent-reach\Scripts\python.exe'
  if (-not $DryRun -and -not (Test-Path -LiteralPath $python)) { throw "Agent Reach's Python isn't in $python." }
  Invoke-Program (Find-Uv) @('pip', 'install', '--python', $python, 'yt-dlp[curl-cffi]')
}

# Installs Whisper in a folder of its own, where src/media/whisper.ts looks for it, and checks that it starts.
function Install-Whisper {
  $zip = Join-Path $Work 'whisper.zip'
  Get-CheckedFile $WhisperUrl $zip $WhisperSha256
  $folder = Join-Path $env:LOCALAPPDATA 'Programs\whisper.cpp-vulkan'
  Write-Host "Unzipping it to $folder"
  if ($DryRun) { return }
  $new = Join-Path $Work 'whisper'
  Expand-Archive -LiteralPath $zip -DestinationPath $new -Force
  Remove-Item -LiteralPath $zip
  $null = New-Item -ItemType Directory -Force (Split-Path $folder)
  if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force } # a broken or partial install
  Move-Item -LiteralPath $new -Destination $folder
  $p = Start-Process -FilePath (Join-Path $folder 'whisper-cli.exe') -ArgumentList '--help' -WorkingDirectory $folder -WindowStyle Hidden -PassThru
  $null = $p.Handle # as in Start-Program
  $p.WaitForExit()
  if ($p.ExitCode -ne 0) { throw "Whisper is installed, but didn't start (exit code $($p.ExitCode))." }
}

# Downloads Whisper's model next to where a hand-installed Whisper keeps it; it gets its name only once it's checked.
function Install-WhisperModel {
  $folder = Join-Path $env:LOCALAPPDATA 'Programs\whisper.cpp\models'
  $part = Join-Path $Work 'model.part'
  Write-Host 'The model is about 550 MB, so this can take a few minutes.'
  Get-CheckedFile $ModelUrl $part $ModelSha256
  if ($DryRun) { return }
  $null = New-Item -ItemType Directory -Force $folder
  Move-Item -LiteralPath $part -Destination (Join-Path $folder ($ModelUrl -split '/')[-1]) -Force
}

Write-Host 'Learn to Code: Install all' -ForegroundColor Green
if ($DryRun) { Write-Host 'A dry run: the commands are shown, not run.' -ForegroundColor Yellow }
$list = @($Steps -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$current = ''
try {
  $unknown = @($list | Where-Object { -not $Names.Contains($_) })
  if ($unknown.Count) { throw "This script doesn't know the step $($unknown -join ', ')." }
  Update-Path # the terminal has VS Code's PATH, from when it started
  foreach ($step in $list) {
    $current = $step
    Add-ProgressLine "start $step"
    Write-Host ''
    Write-Host "== $($Names[$step]) ==" -ForegroundColor Green
    switch ($step) {
      'claude' { Install-Claude }
      'claude-login' { Connect-Claude }
      'uv' { Install-WingetPackage 'astral-sh.uv' }
      'agent-reach' { Install-AgentReach }
      'curl-cffi' { Install-CurlCffi }
      'deno' { Install-WingetPackage 'DenoLand.Deno' }
      'ffmpeg' { Install-WingetPackage 'Gyan.FFmpeg' @('--scope', 'user') }
      'whisper' { Install-Whisper }
      'whisper-model' { Install-WhisperModel }
    }
    if ($DryRun) {
      Start-Sleep -Milliseconds ([int]($StepSeconds * 1000))
      if ($step -eq $FailAt) { throw 'A pretend failure, for testing (dry run).' }
    }
    Update-Path
    Add-ProgressLine "done $step"
  }
  Add-ProgressLine 'end'
  Write-Host ''
  Write-Host 'Everything is installed. Learn to Code checks the setup again now.' -ForegroundColor Green
  exit 0
} catch {
  $why = ("$($_.Exception.Message)" -replace '\s+', ' ').Trim()
  Add-ProgressLine "fail $current $why"
  $name = if ($current) { $Names[$current] } else { 'the start' }
  Write-Host ''
  Write-Host "Install all stopped at $($name): $why" -ForegroundColor Red
  if (-not [Console]::IsInputRedirected) { [void](Read-Host 'Press Enter to close this terminal') }
  exit 1
}
