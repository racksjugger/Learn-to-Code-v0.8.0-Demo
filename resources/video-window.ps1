# The video beside VS Code. Opens a YouTube video in the user's own browser as a window without
# tabs, with VS Code on the left half of the screen and the video on the right half, and jumps to other times in it
# through Windows' media controls (the ones behind a keyboard's play and pause keys).
#
# src/videoWindow.ts starts this for the first video link, and it runs until the video is closed, or VS Code is. It reads
# one request per line, as JSON: {"videoId":"...","url":"https://...","seconds":95}. It writes one answer per line:
#   {"did":"opened","width":640}     or "jumped"; width is VS Code's new width, or 0 if it wasn't moved
#   {"error":"..."}                  nothing could be opened
#   {"closed":true,"restored":true}  (not an answer) the video was closed, and whether VS Code got its old place back
param(
  [Parameter(Mandatory)][int]$VSCode, # VS Code's main process, which owns its windows
  [string]$ProfileFolder = $env:LEARN_TO_CODE_BROWSER_PROFILE # for tests: a browser profile other than the user's own
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public struct Area { public int Left, Top, Right, Bottom; }
public struct Placement { public int Size, Flags, Show, MinX, MinY, MaxX, MaxY; public Area Normal; }

// Where a window was, to put it back later.
public class Spot { public IntPtr Window; public bool Maximized; public Placement Placement; public Area Outer; }

public static class Win {
  struct MonitorInfo { public int Size; public Area All, Work; public int Flags; }
  delegate bool Each(IntPtr window, IntPtr unused);

  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr unused);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Area area);
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr window, ref Placement placement);
  [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr window, ref Placement placement);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Area value, int size);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int AssocQueryString(int flags, int what, string protocol, string verb, StringBuilder text, ref uint size);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);

  const uint KeepSize = 0x1, KeepPlace = 0x2, KeepOrder = 0x4, DontActivate = 0x10;

  // Makes places and sizes real pixels, whatever the screen's scaling.
  public static void UseRealPixels() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }

  // Returns the program that opens web links: the user's browser.
  public static string Browser() {
    var text = new StringBuilder(1024);
    uint size = 1024;
    return AssocQueryString(0x1000, 2, "https", "open", text, ref size) == 0 ? text.ToString() : "";
  }

  // Lists the main windows of Chrome, Edge and VS Code (they're all made the same way), the frontmost first.
  public static IntPtr[] List() {
    var found = new List<IntPtr>();
    EnumWindows(delegate(IntPtr window, IntPtr unused) {
      var name = new StringBuilder(64);
      GetClassName(window, name, name.Capacity);
      if (IsWindowVisible(window) && name.ToString() == "Chrome_WidgetWin_1" && Title(window) != "") found.Add(window);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }

  // Returns the process a window belongs to.
  public static int ProcessOf(IntPtr window) { uint process; GetWindowThreadProcessId(window, out process); return (int)process; }

  // Returns a window's title.
  public static string Title(IntPtr window) { var text = new StringBuilder(1024); GetWindowText(window, text, text.Capacity); return text.ToString(); }

  // Returns the part of a window that can be seen, without the invisible edges around it.
  public static Area Frame(IntPtr window) {
    Area area;
    if (DwmGetWindowAttribute(window, 9, out area, 16) != 0) GetWindowRect(window, out area);
    return area;
  }

  // Returns the screen a window is on, without the taskbar.
  public static Area Screen(IntPtr window) { return Monitor(window).Work; }

  // Returns what Windows knows about the screen a window is on.
  static MonitorInfo Monitor(IntPtr window) {
    var info = new MonitorInfo();
    info.Size = Marshal.SizeOf(info);
    GetMonitorInfo(MonitorFromWindow(window, 2), ref info);
    return info;
  }

  // Says whether a window is in full screen (F11): it fills the whole screen, and has no edges to resize it by.
  public static bool IsFullScreen(IntPtr window) {
    Area frame = Frame(window), all = Monitor(window).All;
    bool fills = frame.Left <= all.Left && frame.Top <= all.Top && frame.Right >= all.Right && frame.Bottom >= all.Bottom;
    return fills && (GetWindowLong(window, -16) & 0x40000) == 0;
  }

  // Returns a window's width in the units programs lay themselves out in.
  public static int Width(IntPtr window) { Area frame = Frame(window); return (int)((frame.Right - frame.Left) * 96 / Math.Max(96, GetDpiForWindow(window))); }

  // Moves and resizes a window so that what can be seen of it fills an area.
  public static void Put(IntPtr window, Area area) {
    if (IsZoomed(window) || IsIconic(window)) ShowWindow(window, 4);
    Area outer, frame = Frame(window);
    GetWindowRect(window, out outer);
    int left = area.Left + outer.Left - frame.Left, top = area.Top + outer.Top - frame.Top;
    int right = area.Right + outer.Right - frame.Right, bottom = area.Bottom + outer.Bottom - frame.Bottom;
    SetWindowPos(window, IntPtr.Zero, left, top, right - left, bottom - top, KeepOrder | DontActivate);
  }

  // Brings a window in front of the others, without making it the active one.
  public static void Raise(IntPtr window) {
    if (IsIconic(window)) ShowWindow(window, 4);
    SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, KeepSize | KeepPlace | DontActivate);
    SetWindowPos(window, new IntPtr(-2), 0, 0, 0, 0, KeepSize | KeepPlace | DontActivate);
  }

  // Remembers where a window is.
  public static Spot Remember(IntPtr window) {
    var spot = new Spot();
    spot.Window = window;
    spot.Maximized = IsZoomed(window);
    spot.Placement.Size = Marshal.SizeOf(spot.Placement);
    GetWindowPlacement(window, ref spot.Placement);
    GetWindowRect(window, out spot.Outer);
    return spot;
  }

  // Puts a window back where it was.
  public static void PutBack(Spot spot) {
    Area a = spot.Outer;
    if (spot.Maximized) SetWindowPlacement(spot.Window, ref spot.Placement);
    else SetWindowPos(spot.Window, IntPtr.Zero, a.Left, a.Top, a.Right - a.Left, a.Bottom - a.Top, KeepOrder | DontActivate);
  }

  // Asks a window to close.
  public static void Close(IntPtr window) { PostMessage(window, 0x10, IntPtr.Zero, IntPtr.Zero); }

  // Says how much of a window (0 to 1) another one covers, or would cover if it were in front.
  public static double Covered(IntPtr window, IntPtr by) {
    if (IsIconic(by)) return 0;
    Area a = Frame(window), b = Frame(by);
    double width = Math.Min(a.Right, b.Right) - Math.Max(a.Left, b.Left), height = Math.Min(a.Bottom, b.Bottom) - Math.Max(a.Top, b.Top);
    return width <= 0 || height <= 0 ? 0 : width * height / Math.Max(1.0, (double)(a.Right - a.Left) * (a.Bottom - a.Top));
  }
}
'@
[Win]::UseRealPixels()
$none = [IntPtr]::Zero

$video = $none                   # the video's window
$videoId = ''
$title = ''                      # that window's title once the video has loaded, such as "Build a stopwatch - YouTube"
$openedAt = [DateTime]::MinValue
$wanted = $null                  # a time to jump to as soon as the video can, while it's loading or showing an ad
$oldSpot = $null                 # where VS Code was before it moved to the left half
$newPlace = $null                # where VS Code was put

# Makes an area.
function New-Area([int]$left, [int]$top, [int]$right, [int]$bottom) {
  $area = New-Object Area
  $area.Left = $left; $area.Top = $top; $area.Right = $right; $area.Bottom = $bottom
  $area
}

# Returns the user's browser, which has to be Chrome or Edge.
function Get-Browser {
  $browser = [Win]::Browser()
  if ($browser -notmatch '\\(chrome|msedge)\.exe$') { throw "The default browser isn't Chrome or Edge ($browser)." }
  $browser
}

# Lists a browser's windows.
function Get-BrowserWindows([string]$name) {
  [Win]::List() | Where-Object { (Get-Process -Id ([Win]::ProcessOf($_)) -ErrorAction SilentlyContinue).ProcessName -eq $name }
}

# Returns the VS Code window the learner is using: the frontmost one.
function Get-CodeWindow { [Win]::List() | Where-Object { [Win]::ProcessOf($_) -eq $VSCode } | Select-Object -First 1 }

# Returns the video window's title, without the number of notifications YouTube can put before it.
function Get-VideoTitle { [Win]::Title($video) -replace '^\(\d+\+?\)\s+' }

# Returns how many seconds the video's window has been open.
function Get-Age { ((Get-Date) - $openedAt).TotalSeconds }

# Opens a page in a new browser window without tabs and returns that window, or zero if it didn't show up.
function Open-Page([string]$url) {
  $browser = Get-Browser
  $name = [IO.Path]::GetFileNameWithoutExtension($browser)
  $before = @(Get-BrowserWindows $name)
  $arguments = @("--app=$url")
  if ($ProfileFolder) { $arguments += "--user-data-dir=`"$ProfileFolder`"", '--no-first-run', '--no-default-browser-check' }
  Start-Process -FilePath $browser -ArgumentList $arguments
  $giveUp = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $giveUp) {
    Start-Sleep -Milliseconds 100
    foreach ($window in @(Get-BrowserWindows $name)) {
      # A window with tabs has the browser's name in its title.
      if ($before -notcontains $window -and [Win]::Title($window) -notmatch '(Google Chrome|Microsoft\W*Edge)$') { return $window }
    }
  }
  $none
}

# Says whether VS Code is still where the split put it.
function Test-CodeInPlace {
  if (-not $oldSpot -or -not [Win]::IsWindow($oldSpot.Window)) { return $false }
  $now = [Win]::Frame($oldSpot.Window)
  -not ('Left', 'Top', 'Right', 'Bottom' | Where-Object { [Math]::Abs($now.$_ - $newPlace.$_) -gt 2 })
}

# Puts VS Code on the left half of its screen and the video on the right half; returns VS Code's width, or 0 if it can't be moved.
function Split-Screen {
  $code = Get-CodeWindow
  if (-not $code -or [Win]::IsFullScreen($code)) { return 0 }
  if (-not (Test-CodeInPlace) -or $oldSpot.Window -ne $code) { $script:oldSpot = [Win]::Remember($code) }
  $screen = [Win]::Screen($code)
  $middle = [int][Math]::Floor(($screen.Left + $screen.Right) / 2)
  [Win]::Put($code, (New-Area $screen.Left $screen.Top $middle $screen.Bottom))
  [Win]::Put($video, (New-Area $middle $screen.Top $screen.Right $screen.Bottom))
  Start-Sleep -Milliseconds 150
  $script:newPlace = [Win]::Frame($code)
  [Win]::Width($code)
}

# Waits for one of Windows' own operations (they aren't made for PowerShell) and returns its result.
function Wait-For($operation, [Type]$type) {
  if (-not $script:asTask) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTask = [WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  }
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  if (-not $task.Wait(4000)) { throw 'Windows didn''t answer.' }
  $task.Result
}

# Jumps to a time in the video and plays it, through Windows' media controls; returns false if the video isn't among them (yet).
function Set-VideoTime([double]$seconds) {
  if (-not $title -or (Get-VideoTitle) -ne $title) { return $false } # another page, or still loading
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $aboutType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  try {
    $manager = Wait-For ($managerType::RequestAsync()) $managerType
    foreach ($session in $manager.GetSessions()) {
      $name = (Wait-For ($session.TryGetMediaPropertiesAsync()) $aboutType).Title
      if (-not $name -or -not $title.Contains($name.Trim())) { continue } # something else that's playing
      if (-not $session.GetPlaybackInfo().Controls.IsPlaybackPositionEnabled) { continue }
      if (-not (Wait-For ($session.TryChangePlaybackPositionAsync([long]($seconds * 1e7))) ([bool]))) { continue }
      [void](Wait-For ($session.TryPlayAsync()) ([bool]))
      return $true
    }
  } catch { } # it has just been closed, for example
  $false
}

# Shows a video at a time: jumps there if it's the one that's open, or else opens it in a new window, in place of the old one.
function Show-Video($request) {
  $old = if ([Win]::IsWindow($video)) { $video } else { $none }
  if ($old -ne $none) { [Win]::Raise($old) }
  $script:wanted = $null
  $jumped = $false
  if ($old -ne $none -and $request.videoId -eq $videoId) {
    $jumped = Set-VideoTime $request.seconds
    if (-not $jumped -and (Get-Age) -lt 60) {
      $script:wanted = $request.seconds
      $jumped = $true
    }
  }
  if (-not $jumped) {
    $new = Open-Page $request.url
    if ($new -eq $none) { return @{ did = 'opened'; width = 0 } } # it's in the browser somewhere
    $script:video = $new
    $script:videoId = $request.videoId
    $script:title = ''
    $script:openedAt = Get-Date
    if ($old -ne $none) {
      [Win]::Put($new, [Win]::Frame($old))
      if ([Win]::Title($old) -match 'youtube') { [Win]::Close($old) } # or else it's another site by now
    }
  }
  # VS Code makes room for the first window, and again if it was moved over the video since.
  $code = Get-CodeWindow
  $split = $old -eq $none -or ($code -and -not (Test-CodeInPlace) -and [Win]::Covered($video, $code) -gt 0.05)
  @{ did = $(if ($jumped) { 'jumped' } else { 'opened' }); width = $(if ($split) { Split-Screen } else { 0 }) }
}

$utf8 = New-Object Text.UTF8Encoding $false
$requests = New-Object IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$answers = New-Object IO.StreamWriter ([Console]::OpenStandardOutput()), $utf8
$answers.AutoFlush = $true

$next = $requests.ReadLineAsync()
while ($true) {
  if ($next.Wait(500)) {
    if ($null -eq $next.Result) { break } # VS Code was closed
    $request = $next.Result | ConvertFrom-Json
    $answer = try { Show-Video $request } catch { @{ error = "$_" } }
    $answers.WriteLine(($answer | ConvertTo-Json -Compress))
    if ($video -eq $none) { break }
    $next = $requests.ReadLineAsync()
  }
  if ($video -eq $none) { continue } # the first request isn't in yet
  if (-not [Win]::IsWindow($video)) {
    $restored = Test-CodeInPlace
    if ($restored) { [Win]::PutBack($oldSpot) }
    $answers.WriteLine((@{ closed = $true; restored = $restored } | ConvertTo-Json -Compress))
    break
  }
  if (-not $title) {
    $now = Get-VideoTitle
    if ($now -match '. - YouTube$') { $title = $now }
  }
  if ($null -ne $wanted -and ((Get-Age) -gt 120 -or (Set-VideoTime $wanted))) { $wanted = $null }
}
