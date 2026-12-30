# Screen Hands Phase 2 — Real Windows UI Automation (Accessibility-Tree) Executor.
# Reads UI elements directly via .NET UIAutomationClient (NOT pixels/screenshots).
# Hard safety guarantees enforced at the OS UIA boundary:
#   1. Password fields (IsPassword -or name/id matching password/secret/otp/pin) are NEVER read.
#   2. Esc key (VK_ESCAPE 0x1B) checked before every batched step -> immediate abort.
#   3. DryRun is supported natively: resolves & validates elements with zero UI mutations.
param(
  [ValidateSet("inspect", "snapshot", "batch", "benchmark")]
  [string]$Action = "inspect",
  [string]$WindowTitle = "",
  [int]$MaxDepth = 2,
  [int]$MaxElements = 60,
  [string]$StepsFile = "",
  [switch]$DryRun,
  [switch]$Background
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

# Native Esc key check (VK_ESCAPE = 0x1B) for instant kill switch inside tight local loop
if (-not ("ScreenHandsNative" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ScreenHandsNative {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
  public static bool IsEscapePressed() {
    return (GetAsyncKeyState(0x1B) & 0x8000) != 0;
  }
}
"@
}

$PasswordRegex = '(?i)(password|passwd|passcode|secret|otp|one[- ]time|pin\b|api[_-]?key|token)'

function Test-IsPasswordElement($el) {
  try {
    if ($el.Current.IsPassword) { return $true }
    $nm = [string]$el.Current.Name
    $aid = [string]$el.Current.AutomationId
    if ($nm -match $PasswordRegex -or $aid -match $PasswordRegex) { return $true }
  } catch {}
  return $false
}

function Convert-ElementToDto($el, $depth) {
  $isPw = Test-IsPasswordElement $el
  $val = $null
  if ($isPw) {
    $val = "[REDACTED_PASSWORD_FIELD]"
  } else {
    try {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $rawVal = [string]$vp.Current.Value
        if ($rawVal.Length -gt 120) { $rawVal = $rawVal.Substring(0, 120) }
        $val = $rawVal
      }
    } catch {}
  }
  $rect = $null
  try {
    $r = $el.Current.BoundingRectangle
    if (-not [double]::IsInfinity($r.Width) -and -not [double]::IsInfinity($r.Height)) {
      $rect = @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
    }
  } catch {}
  return @{
    depth = $depth
    name = [string]$el.Current.Name
    automationId = [string]$el.Current.AutomationId
    controlType = [string]$el.Current.ControlType.ProgrammaticName
    className = [string]$el.Current.ClassName
    isEnabled = [bool]$el.Current.IsEnabled
    isPassword = $isPw
    value = $val
    rect = $rect
  }
}

function Find-TargetRoot([string]$titleFilter) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  if (-not $titleFilter) { return $root }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $child = $walker.GetFirstChild($root)
  while ($null -ne $child) {
    try {
      if ([string]$child.Current.Name -like "*$titleFilter*") {
        return $child
      }
    } catch {}
    $child = $walker.GetNextSibling($child)
  }
  return $null
}

function Get-AccessibilityElements($rootEl, [int]$maxD, [int]$maxN) {
  $list = New-Object System.Collections.ArrayList
  if ($null -eq $rootEl) { return $list }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@{ el = $rootEl; depth = 0 })

  while ($queue.Count -gt 0 -and $list.Count -lt $maxN) {
    $item = $queue.Dequeue()
    $cur = $item.el
    $d = $item.depth
    try {
      [void]$list.Add((Convert-ElementToDto $cur $d))
    } catch {}
    if ($d -lt $maxD -and $list.Count -lt $maxN) {
      try {
        $ch = $walker.GetFirstChild($cur)
        while ($null -ne $ch -and ($list.Count + $queue.Count) -lt ($maxN * 2)) {
          $queue.Enqueue(@{ el = $ch; depth = ($d + 1) })
          $ch = $walker.GetNextSibling($ch)
        }
      } catch {}
    }
  }
  return $list
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()

if ($Action -eq "inspect" -or $Action -eq "snapshot") {
  $targetRoot = Find-TargetRoot $WindowTitle
  if ($null -eq $targetRoot) {
    $sw.Stop()
    @{ ok = $false; action = $Action; error = "window_not_found"; windowTitle = $WindowTitle; elapsedMs = $sw.ElapsedMilliseconds } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }
  $els = Get-AccessibilityElements $targetRoot $MaxDepth $MaxElements
  $refMap = @{}
  for ($i = 0; $i -lt $els.Count; $i++) {
    $refId = "@e$($i + 1)"
    $els[$i].ref = $refId
    $refMap[$refId] = @{ name = $els[$i].name; automationId = $els[$i].automationId; controlType = $els[$i].controlType; isPassword = $els[$i].isPassword }
  }
  $sw.Stop()
  @{
    ok = $true
    action = $Action
    windowTitle = if ($WindowTitle) { $WindowTitle } else { "Desktop" }
    count = $els.Count
    elapsedMs = $sw.ElapsedMilliseconds
    refs = $refMap
    elements = $els
  } | ConvertTo-Json -Depth 6 -Compress
  exit 0
}

if ($Action -eq "benchmark") {
  # Benchmark 1: 10 tight-loop Windows UIA accessibility-tree reads (top-level windows + controls)
  $uiaSw = [System.Diagnostics.Stopwatch]::StartNew()
  $lastCount = 0
  for ($i = 0; $i -lt 10; $i++) {
    $els = Get-AccessibilityElements ([System.Windows.Automation.AutomationElement]::RootElement) 1 30
    $lastCount = $els.Count
  }
  $uiaSw.Stop()
  $uiaAvg = [math]::Round($uiaSw.Elapsed.TotalMilliseconds / 10.0, 2)

  # Benchmark 2: 3 full-screen pixel screenshot captures + PNG encode (baseline without VLM round-trip)
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $shotSw = [System.Diagnostics.Stopwatch]::StartNew()
  for ($i = 0; $i -lt 3; $i++) {
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $gfx.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $ms.Dispose()
    $gfx.Dispose()
    $bmp.Dispose()
  }
  $shotSw.Stop()
  $shotAvg = [math]::Round($shotSw.Elapsed.TotalMilliseconds / 3.0, 2)
  $speedup = if ($uiaAvg -gt 0) { [math]::Round($shotAvg / $uiaAvg, 2) } else { 0 }

  @{
    ok = $true
    action = "benchmark"
    screenSize = "$($bounds.Width)x$($bounds.Height)"
    uiaElementsSampled = $lastCount
    uiaAvgMs = $uiaAvg
    screenshotPngAvgMs = $shotAvg
    speedupVsScreenshotCapture = $speedup
    note = "Screenshot time excludes VLM vision inference (typically +1500-4000ms per step); UIA reads structured elements directly."
  } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

if ($Action -eq "batch") {
  if (-not $StepsFile -or -not (Test-Path $StepsFile)) {
    @{ ok = $false; action = "batch"; error = "steps_file_missing" } | ConvertTo-Json -Compress
    exit 1
  }
  $steps = Get-Content $StepsFile -Raw | ConvertFrom-Json
  if ($steps -isnot [System.Array]) { $steps = @($steps) }

  $targetRoot = Find-TargetRoot $WindowTitle
  $results = New-Object System.Collections.ArrayList
  $aborted = $false

  for ($idx = 0; $idx -lt $steps.Count; $idx++) {
    if ([ScreenHandsNative]::IsEscapePressed()) {
      $aborted = $true
      [void]$results.Add(@{ stepIndex = $idx; status = "aborted_by_esc" })
      break
    }
    $step = $steps[$idx]
    $stepSw = [System.Diagnostics.Stopwatch]::StartNew()
    $op = [string]$step.op
    $targetName = [string]$step.target

    if ($targetName -match $PasswordRegex) {
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = "[REDACTED]"; status = "blocked_password_field"; ms = $stepSw.ElapsedMilliseconds })
      continue
    }

    if ($DryRun) {
      $found = $false
      if ($null -ne $targetRoot -and $targetName) {
        $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $targetName)
        $hit = $targetRoot.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        $found = ($null -ne $hit)
      }
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "dry_run_ok"; elementFound = $found; ms = $stepSw.ElapsedMilliseconds })
      continue
    }

    # Live execution on non-password elements only
    if ($null -eq $targetRoot) {
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "window_not_found"; ms = $stepSw.ElapsedMilliseconds })
      continue
    }
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $targetName)
    $el = $targetRoot.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if ($null -eq $el) {
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "element_not_found"; ms = $stepSw.ElapsedMilliseconds })
      continue
    }
    if (Test-IsPasswordElement $el) {
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = "[REDACTED]"; status = "blocked_password_field"; ms = $stepSw.ElapsedMilliseconds })
      continue
    }

    if ($op -eq "read" -or $op -eq "verify") {
      $dto = Convert-ElementToDto $el 0
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "ok"; value = $dto.value; ms = $stepSw.ElapsedMilliseconds })
    } elseif ($op -eq "click") {
      $inv = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
        $inv.Invoke()
        $stepSw.Stop()
        [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "invoked"; ms = $stepSw.ElapsedMilliseconds })
      } else {
        $stepSw.Stop()
        [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "invoke_unsupported"; ms = $stepSw.ElapsedMilliseconds })
      }
    } elseif ($op -eq "setValue") {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $vp.SetValue([string]$step.value)
        $stepSw.Stop()
        [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "value_set"; ms = $stepSw.ElapsedMilliseconds })
      } else {
        $stepSw.Stop()
        [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "value_unsupported"; ms = $stepSw.ElapsedMilliseconds })
      }
    } else {
      $stepSw.Stop()
      [void]$results.Add(@{ stepIndex = $idx; op = $op; target = $targetName; status = "unsupported_op"; ms = $stepSw.ElapsedMilliseconds })
    }
  }

  $sw.Stop()
  @{
    ok = (-not $aborted)
    action = "batch"
    dryRun = [bool]$DryRun
    abortedByEsc = $aborted
    stepsTotal = $steps.Count
    stepsCompleted = $results.Count
    elapsedMs = $sw.ElapsedMilliseconds
    results = $results
  } | ConvertTo-Json -Depth 6 -Compress
  exit 0
}
