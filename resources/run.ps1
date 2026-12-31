# Runs a lesson's program. Learn to Code starts this in a VS Code terminal when the learner clicks
# Run, with a job file: the folder with the learner's code, and the commands as a program and its arguments.
# Keep this file ASCII: Windows PowerShell 5.1 reads a script without a byte order mark in the ANSI code page.
param([Parameter(Mandatory = $true)][string]$Job)

$ErrorActionPreference = 'Stop'
$run = ConvertFrom-Json ([IO.File]::ReadAllText($Job))
Remove-Item -LiteralPath $Job # shows Learn to Code that this script runs: an administrator can turn scripts off

# What some of Windows' exit codes mean, for a program that Windows had to stop.
$Crashes = @{
  '0xC0000005' = "The program crashed: it used memory that isn't its own, for example through a pointer that points nowhere."
  '0xC00000FD' = 'The program crashed: it ran out of stack memory, for example because a function keeps calling itself.'
  '0xC0000094' = 'The program crashed: it divided a whole number by zero.'
  '0xC0000374' = "The program crashed: it damaged its memory, for example by writing past the end of an array."
  '0xC0000409' = "The program crashed: it damaged its memory, for example by writing past the end of an array."
  '0xC0000135' = 'The program needs a library (a .dll file) that is not on this PC.'
  '0xC000013A' = 'You stopped the program.'
  '0xE0434352' = 'The program stopped because of the error above, which its code does not deal with.' # .NET
}

# Tells whether an antivirus besides Windows' own is on. Avast, for one, tries every program it has never seen for half a
# minute before the program can start.
function Test-Antivirus {
  try {
    $found = (New-Object Management.ManagementObjectSearcher 'root\SecurityCenter2', 'SELECT displayName, productState FROM AntiVirusProduct').Get()
    return [bool]($found | Where-Object { $_.displayName -notmatch 'Defender' -and ($_.productState -band 0x1000) })
  } catch { return $false }
}

$code = 0
$ended = $false
try {
  # Accents and other letters come out wrong in the console's old code pages.
  [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
  [Console]::InputEncoding = New-Object Text.UTF8Encoding $false
  Set-Location -LiteralPath $run.folder
  foreach ($command in $run.commands) {
    foreach ($e in $command.env.PSObject.Properties) { Set-Item -LiteralPath "env:$($e.Name)" -Value $e.Value }
    Write-Host "> $($command.show)" -ForegroundColor Cyan
    if ($command.fresh -and (Test-Antivirus)) { Write-Host 'Your antivirus may check a new program before it starts. That can take half a minute.' -ForegroundColor DarkGray }
    $list = @($command.args)
    & $command.program @list
    $code = $LASTEXITCODE
    if ($code -ne 0) { break }
  }
  $ended = $true
} catch {
  $code = 1
  Write-Host "Windows didn't start $(Split-Path $command.program -Leaf): $($_.Exception.Message)" -ForegroundColor Red
  Write-Host 'An antivirus can do this to a program that was made a moment ago. If yours says it blocked the file, allow it there, then click Run again.'
} finally {
  # Ctrl+C comes here too, and then only these direct calls still write.
  [Console]::ResetColor()
  [Console]::WriteLine()
  if ($ended) {
    $crash = $Crashes[('0x{0:X8}' -f $code)]
    if ($code -eq 0) { [Console]::WriteLine('The program has ended.') }
    elseif ($crash) { [Console]::WriteLine($crash) }
    else { [Console]::WriteLine("The program ended with exit code $code.") }
  }
  if ($code -ne 0 -and $run.unfinished) { [Console]::WriteLine("This lesson isn't finished yet, so some of the program's code can still be missing. Run it again after the next steps.") }
  if (-not [Console]::IsInputRedirected) {
    while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) } # typed while the program ran
    [Console]::Write('Press Enter to close this terminal.')
    while ([Console]::ReadKey($true).Key -ne 'Enter') { }
  }
  [Environment]::Exit(0) # VS Code shows an error message for any other code
}
