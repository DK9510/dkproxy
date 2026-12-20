param(
  [Parameter(Mandatory=$true)][string]$Action,
  [string]$Arg = '',
  [string]$Arg2 = '',
  [string]$Button = 'Select Folder',
  [int]$EditId = 1152
)

# Dkproxy smoke helper: looks at and drives the native Windows file dialogs the app opens in the
# Chromium-host build (dkproxy desktop). The dialogs are real OS windows, so a Playwright smoke
# cannot see them by itself - it calls this script instead.
#
#   list   [title-part]                 visible top-level windows of dkproxy*.exe (hwnd, pid, rect, title)
#   all                                 every visible top-level window (z-order: first = topmost)
#   drive  -Arg <title-part> -Arg2 <value> [-Button <caption>] [-EditId <id>]
#                                       WM_SETTEXT the dialog's edit and click the button (default
#                                       "Select Folder"; a save dialog's file edit is id 1001)
#   click  -Arg <title-part> -Arg2 <button>   click a dialog button by its caption (e.g. Cancel)
#   shot   -Arg <title-part> -Arg2 <png>      capture just that window's rectangle
#
# Everything is done with window messages: no SendKeys, so nothing can leak into another window.

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class DlgTool {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool SendMessageW(IntPtr h, uint msg, IntPtr w, string l);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public struct RECT { public int L, T, R, B; }

  public static List<string> Listing() {
    var rows = new List<string>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      var sb = new StringBuilder(512); GetWindowTextW(h, sb, 512);
      if (sb.Length == 0) return true;
      RECT r; GetWindowRect(h, out r);
      rows.Add(string.Format("{0}\t{1}\t{2}x{3}@{4},{5}\t{6}", h.ToInt64(), pid, r.R - r.L, r.B - r.T, r.L, r.T, sb));
      return true;
    }, IntPtr.Zero);
    return rows;
  }
  public static IntPtr FindTop(string part) {
    IntPtr hit = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256); GetWindowTextW(h, sb, 256);
      if (string.Equals(sb.ToString(), part, StringComparison.OrdinalIgnoreCase)) { hit = h; return false; }
      return true;
    }, IntPtr.Zero);
    return hit;
  }
  public static IntPtr ChildById(IntPtr parent, int id, string cls) {
    IntPtr hit = IntPtr.Zero;
    EnumChildWindows(parent, delegate(IntPtr h, IntPtr l) {
      if (GetDlgCtrlID(h) != id) return true;
      var c = new StringBuilder(128); GetClassNameW(h, c, 128);
      if (!string.Equals(c.ToString(), cls, StringComparison.OrdinalIgnoreCase)) return true;
      hit = h; return false;
    }, IntPtr.Zero);
    return hit;
  }
  public static IntPtr ChildByText(IntPtr parent, string text) {
    IntPtr hit = IntPtr.Zero;
    EnumChildWindows(parent, delegate(IntPtr h, IntPtr l) {
      var t = new StringBuilder(256); GetWindowTextW(h, t, 256);
      if (string.Equals(t.ToString().Replace("&", ""), text, StringComparison.OrdinalIgnoreCase)) { hit = h; return false; }
      return true;
    }, IntPtr.Zero);
    return hit;
  }
  public static bool Rect(IntPtr h, out RECT r) { return GetWindowRect(h, out r); }
}
"@

function Get-DkproxyPids {
  @(Get-Process | Where-Object { $_.ProcessName -like 'dkproxy*' } | ForEach-Object { $_.Id })
}

switch ($Action) {
  'list' {
    $pids = @(Get-DkproxyPids)
    [DlgTool]::Listing() | ForEach-Object {
      $parts = $_ -split "`t"
      if ($pids -contains [int]$parts[1] -and ($Arg -eq '' -or $parts[3] -like "*$Arg*")) { $_ }
    }
  }
  'all' { [DlgTool]::Listing() }
  'click' {
    $dlg = [DlgTool]::FindTop($Arg)
    if ($dlg -eq [IntPtr]::Zero) { "dialog not found: $Arg"; exit 1 }
    $btn = [DlgTool]::ChildByText($dlg, $Arg2)
    if ($btn -eq [IntPtr]::Zero) { "button not found: $Arg2"; exit 1 }
    [void][DlgTool]::PostMessageW($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)   # BM_CLICK
    "clicked '$Arg2' hwnd=$($btn.ToInt64())"
  }
  'drive' {
    $dlg = [DlgTool]::FindTop($Arg)
    if ($dlg -eq [IntPtr]::Zero) { "dialog not found: $Arg"; exit 1 }
    $edit = [DlgTool]::ChildById($dlg, $EditId, 'Edit')
    if ($edit -eq [IntPtr]::Zero) { "edit id $EditId not found"; exit 1 }
    $ok = [DlgTool]::SendMessageW($edit, 0x000C, [IntPtr]::Zero, $Arg2).ToString()   # WM_SETTEXT
    Start-Sleep -Milliseconds 300
    $b = [DlgTool]::ChildByText($dlg, $Button)
    if ($b -eq [IntPtr]::Zero) { "button not found: $Button"; exit 1 }
    [void][DlgTool]::PostMessageW($b, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)   # BM_CLICK
    "edit set=$ok, clicked '$Button'"
  }
  'shot' {
    $h = [DlgTool]::FindTop($Arg)
    if ($h -eq [IntPtr]::Zero) { "window not found: $Arg"; exit 1 }
    $r = New-Object DlgTool+RECT
    [void][DlgTool]::Rect($h, [ref]$r)
    $w = $r.R - $r.L; $hh = $r.B - $r.T
    $bmp = New-Object System.Drawing.Bitmap $w, $hh
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size)
    $bmp.Save($Arg2, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    "saved $Arg2 (${w}x${hh})"
  }
  default { "unknown action $Action" }
}
