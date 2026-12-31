# Installs what building a lesson needs, for Install all, or a language for a lesson,
# into this Windows account, without administrator rights. Learn to Code runs it in a VS Code terminal with only the steps that
# are missing, and follows it through the progress file, one line per event: "start <step>", "done <step>",
# "fail <step> <why>" and "end".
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
# When PowerShell 7 started VS Code, its modules come first, which Windows PowerShell can't load (Get-FileHash is in one).
$env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath"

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
  'gcc'           = 'C and C++'
  'bash'          = 'Bash'
  'java'          = 'Java'
  'dotnet'        = 'C#'
  'go'            = 'Go'
  'php'           = 'PHP'
  'ruby'          = 'Ruby'
  'lua'           = 'Lua'
  'rust'          = 'Rust'
  'kotlin'        = 'Kotlin'
  'r'             = 'R'
  'julia'         = 'Julia'
  'dart'          = 'Dart'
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

# The languages' own downloads, and their SHA-256. Each gets its own folder in Learn to Code's, and deleting
# that folder removes the language. Test is the program that has to start, and the argument it starts with; Kotlin's has
# none, because it's a script that needs Java. Setup marks an installer, with what keeps it from changing the rest of the
# account, such as the PATH. If says what to do when the program doesn't start, and Plain what to do instead when the folder
# has letters outside Windows' older code pages, for what can't work there: Java's programs and GCC's linker.
$Languages = @{
  'gcc' = @{ # GCC 14.1, in w64devkit
    Url = 'https://github.com/skeeto/w64devkit/releases/download/v1.23.0/w64devkit-1.23.0.zip'
    Sha256 = '5c7dce6762be3e0dba648a9317790444c0e2f1ef3e677315c115727d7a549539'
    Folder = 'w64devkit'
    Plain = 'Unzip https://github.com/skeeto/w64devkit/releases/download/v1.23.0/w64devkit-1.23.0.zip so that C:\w64devkit\bin has gcc.exe, then try again.'
    Test = @('bin\gcc.exe', '--version')
  }
  'bash' = @{ # Git for Windows' portable version
    Url = 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/PortableGit-2.56.1.2-64-bit.7z.exe'
    Sha256 = '61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391'
    Folder = 'git'
    Test = @('bin\bash.exe', '--version')
  }
  'java' = @{ # Java 25, from Eclipse Temurin
    Url = 'https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jdk_x64_windows_hotspot_25.0.5.1_2.zip'
    Sha256 = '849d380ab0a64d9098e7d3a2de28beb73841c3b255c8284f019ccd8748c5eb5b'
    Folder = 'java'
    Plain = 'Get it from https://adoptium.net and choose to install it for all users, then try again.'
    Test = @('bin\javac.exe', '-version')
  }
  'dotnet' = @{ # Microsoft's .NET 10 SDK
    Url = 'https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.405/dotnet-sdk-10.0.405-win-x64.zip'
    Sha256 = 'd88229e853e254122027af63a802d62bbc70e3e83779b1a7adfebb00def9c794'
    Folder = 'dotnet'
    Test = @('dotnet.exe', '--list-sdks')
  }
  'go' = @{
    Url = 'https://go.dev/dl/go1.27.5.windows-amd64.zip'
    Sha256 = 'd32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847'
    Folder = 'go'
    Test = @('bin\go.exe', 'version')
  }
  'php' = @{ # not 8.6, which needs a newer Visual C++ runtime than most PCs have
    Url = 'https://downloads.php.net/~windows/releases/archives/php-8.5.14-nts-Win32-vs17-x64.zip'
    Sha256 = '4cebe0d74f4945e2713062466d5d7cd32c50868ea38bc5606fe95360d582d8ae'
    Folder = 'php'
    Test = @('php.exe', '--version')
    If = "It needs Microsoft's Visual C++ runtime. Install that from https://aka.ms/vc14/vc_redist.x64.exe (Windows asks for administrator rights), then try again."
  }
  'ruby' = @{ # RubyInstaller
    Url = 'https://github.com/oneclick/rubyinstaller2/releases/download/RubyInstaller-4.0.10-1/rubyinstaller-4.0.10-1-x64.exe'
    Sha256 = 'c32cc62e2d2e28d386393c709c5c2903afbb6b8e9ac4cba94acceafa2b25bdf8'
    Folder = 'ruby'
    Test = @('bin\ruby.exe', '--version')
    Setup = @('/COMPONENTS=ruby', '/TASKS=nomodpath,noassocfiles,noridkinstall') # it takes no tasks for all of them
  }
  'lua' = @{ # LuaBinaries
    Url = 'https://downloads.sourceforge.net/project/luabinaries/5.4.8/Tools%20Executables/lua-5.4.8_Win64_bin.zip'
    Sha256 = '20321e893509e575d2454dd7bbf05342c1f3cb1b3788c0ec5a55ae4279dde169'
    Folder = 'lua'
    Test = @('lua54.exe', '-v')
  }
  'rust' = @{ # the compiler, its library, and what it needs to make Windows programs
    Url = @(
      'https://static.rust-lang.org/dist/2026-12-24/rustc-1.101.0-x86_64-pc-windows-gnu.tar.gz'
      'https://static.rust-lang.org/dist/2026-12-24/rust-std-1.101.0-x86_64-pc-windows-gnu.tar.gz'
      'https://static.rust-lang.org/dist/2026-12-24/rust-mingw-1.101.0-x86_64-pc-windows-gnu.tar.gz'
    )
    Sha256 = @(
      '6e6889270a534bd683eccfd77ab02b85fd7a117c86182943c093f4542fd4d768'
      'ad659fcd7efa25f0507ecc1c41333c515760a2231d4d81330dd682ecf3135e4e'
      '47b0c2af0b844f5c6582f0b388568aec365b5d56fd1232f0bd881b8629b81ffe'
    )
    Folder = 'rust'
    Test = @('bin\rustc.exe', '--version')
  }
  'kotlin' = @{
    Url = 'https://github.com/JetBrains/kotlin/releases/download/v2.5.0/kotlin-compiler-2.5.0.zip'
    Sha256 = 'eed3e0c994d7588d27f74e80c5623a97118006d78ed2c5bb756af97903815a27'
    Folder = 'kotlin'
    Plain = 'Unzip https://github.com/JetBrains/kotlin/releases/download/v2.5.0/kotlin-compiler-2.5.0.zip so that C:\kotlinc\bin has kotlinc.bat, then try again.'
    Test = @('bin\kotlinc.bat')
  }
  'r' = @{
    Url = 'https://cloud.r-project.org/bin/windows/base/old/4.6.2/R-4.6.2-win.exe'
    Sha256 = 'b0b0053baa1963b6d8a28c9642d50107ef9ce2f41c8b9a90e952846c8918b38a'
    Folder = 'r'
    Test = @('bin\Rscript.exe', '--version')
    Setup = @('/TASKS=')
  }
  'julia' = @{
    Url = 'https://julialang-s3.julialang.org/bin/winnt/x64/1.13/julia-1.13.6-win64.zip'
    Sha256 = 'e1035f1d333c5e86091ed6d6913c857e1068fe8f85528d781b052ca619bf7ccf'
    Folder = 'julia'
    Test = @('bin\julia.exe', '--version')
  }
  'dart' = @{
    Url = 'https://storage.googleapis.com/dart-archive/channels/stable/release/3.14.5/sdk/dartsdk-windows-x64-release.zip'
    Sha256 = '179396a62dfd606ee357569587fd7a19fdb37a97470394fde0c2130059ad1449'
    Folder = 'dart'
    Test = @('bin\dart.exe', '--version')
  }
}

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

# What some of curl's exit codes mean. Any other is about the connection.
$CurlErrors = @{
  22 = "The website didn't give the file. It may be out of order, so try again later."
  23 = "Windows couldn't save the download. Is the disk full?"
  35 = "Windows didn't trust the connection to the website. An antivirus or a company network can cause that."
  60 = "Windows didn't trust the connection to the website. An antivirus or a company network can cause that."
}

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
  # A connection that gives almost nothing for a minute has stopped: without these, curl waits for it forever.
  $code = Start-Program "$env:SystemRoot\System32\curl.exe" @('-fL', '--retry', '3', '--connect-timeout', '30', '--speed-limit', '1000', '--speed-time', '60', '-o', $File, $Url)
  if ($DryRun) { return }
  if ($code -ne 0) {
    $why = $CurlErrors[$code]
    if (-not $why) { $why = 'Check the internet connection.' }
    throw "The download failed (curl exit code $code). $why"
  }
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

# Fails the step if a program that was just installed doesn't start.
function Assert-Starts([string]$Exe, [string]$Argument) {
  $name = Split-Path $Exe -Leaf
  for ($try = 1; $true; $try++) {
    try { $p = Start-Process -FilePath $Exe -ArgumentList $Argument -WorkingDirectory (Split-Path $Exe) -WindowStyle Hidden -PassThru; break }
    catch {
      $why = ($_.Exception.Message -replace '^This command cannot be run due to the error: ').TrimEnd('.')
      if ($try -eq 15) { throw "It's downloaded, but Windows didn't start ${name}: $why. If your antivirus says it blocked that file, allow it there, then try again." }
      if ($try -eq 1) { Write-Host "Waiting until $name can start. An antivirus may be checking it first." }
      Start-Sleep -Seconds 2
    }
  }
  $null = $p.Handle # as in Start-Program
  $p.WaitForExit()
  if ($p.ExitCode -ne 0) { throw "It's downloaded, but $name didn't start (exit code $($p.ExitCode))." }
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
  Assert-Starts (Join-Path $folder 'whisper-cli.exe') '--help'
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

# Fails the step if a language's program doesn't start from the folder it was put in.
function Assert-LanguageStarts([hashtable]$Language, [string]$Folder) {
  $exe = Join-Path $Folder $Language.Test[0]
  if (-not (Test-Path -LiteralPath $exe)) { throw "It's downloaded, but $($Language.Test[0]) isn't there." }
  if ($Language.Test.Count -eq 1) { return }
  try { Assert-Starts $exe $Language.Test[1] } catch { throw "$($_.Exception.Message) $($Language.If)" }
}

# Installs a language. What's downloaded is unpacked beside its own folder, and gets that name only once its program has
# started. An installer (Inno Setup's kind) puts its files there itself, and changes nothing else that it can leave out.
function Install-Language([hashtable]$Language) {
  $urls = @($Language.Url)
  $sums = @($Language.Sha256)
  $folder = Join-Path $env:LOCALAPPDATA "Programs\learn-to-code\$($Language.Folder)"
  if ($Language.Plain -and [Text.Encoding]::Default.GetString([Text.Encoding]::Default.GetBytes($folder)) -ne $folder) {
    throw "It can't work in the folder of your Windows account, because its name has letters that many programming tools can't read. $($Language.Plain)"
  }
  $files = @(for ($i = 0; $i -lt $urls.Count; $i++) {
    $name = ($urls[$i] -split '/')[-1]
    Get-CheckedFile $urls[$i] (Join-Path $Work $name) $sums[$i]
    Join-Path $Work $name
  })
  Write-Host "Unpacking it to $folder. This can take a minute or two."
  if ($DryRun) { return }
  if ($Language.Setup) {
    if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force } # a broken or older one
    Invoke-Program $files[0] (@('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER', '/NOICONS', "/DIR=$folder") + $Language.Setup)
    Assert-LanguageStarts $Language $folder
    return
  }
  $new = "$folder.new"
  if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force } # left by a run that was stopped
  $null = New-Item -ItemType Directory -Force $new
  foreach ($file in $files) {
    if ($file -like '*.exe') { # a 7-Zip archive that unpacks itself
      Invoke-Program $file @('-y', "-o$new")
      Remove-Item -LiteralPath $file
      continue
    }
    # Windows' own tar unpacks zips too, much faster than PowerShell. It doesn't understand every letter in a path, so it
    # works from inside the folder. Rust's parts belong in one folder; each has them two folders deep.
    $name = Split-Path $file -Leaf
    $deep = if ($files.Count -gt 1) { @('--strip-components=2') } else { @() }
    Move-Item -LiteralPath $file -Destination $new
    Push-Location -LiteralPath $new
    Invoke-Program "$env:SystemRoot\System32\tar.exe" (@('-xf', $name) + $deep)
    Pop-Location
    Remove-Item -LiteralPath (Join-Path $new $name)
  }
  $inside = @(Get-ChildItem -LiteralPath $new -Force)
  $source = if ($inside.Count -eq 1 -and $inside[0].PSIsContainer) { $inside[0].FullName } else { $new }
  Assert-LanguageStarts $Language $source
  if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force } # a broken or older one
  for ($try = 1; $true; $try++) {
    try { [IO.Directory]::Move($source, $folder); break }
    catch { if ($try -eq 10) { throw }; Start-Sleep -Seconds 1 } # an antivirus may still be reading the new files
  }
  if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force }
}

$list = @($Steps -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
Write-Host "Learn to Code: installing $(@($list | ForEach-Object { $Names[$_] }) -join ', ')" -ForegroundColor Green
if ($DryRun) { Write-Host 'A dry run: the commands are shown, not run.' -ForegroundColor Yellow }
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
      default { Install-Language $Languages[$step] }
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
  Write-Host 'Everything is installed. Learn to Code goes on by itself.' -ForegroundColor Green
  exit 0
} catch {
  $why = ("$($_.Exception.Message)" -replace '\s+', ' ').Trim()
  Add-ProgressLine "fail $current $why"
  $name = if ($current) { $Names[$current] } else { 'the start' }
  Write-Host ''
  Write-Host "It stopped at $($name): $why" -ForegroundColor Red
  if (-not [Console]::IsInputRedirected) { [void](Read-Host 'Press Enter to close this terminal') }
  exit 1
}
