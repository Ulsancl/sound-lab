param([int]$AppPid, [string]$DocumentPath, [string]$DialogTitle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class SoundFileDialog {
    private delegate bool EnumProc(IntPtr hwnd, IntPtr ignored);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr ignored);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr ignored);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder value, int max);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder value, int max);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr hwnd, int id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr param, string value);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    public static string Title(IntPtr h) { var s=new StringBuilder(512); GetWindowText(h,s,s.Capacity); return s.ToString(); }
    public static string Class(IntPtr h) { var s=new StringBuilder(256); GetClassName(h,s,s.Capacity); return s.ToString(); }
    public static List<IntPtr> Windows(IntPtr parent) {
        var windows=new List<IntPtr>();
        EnumProc add=delegate(IntPtr h, IntPtr unused){ windows.Add(h); return true; };
        if(parent==IntPtr.Zero) EnumWindows(add,IntPtr.Zero); else EnumChildWindows(parent,add,IntPtr.Zero);
        return windows;
    }
}
'@
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$deadline = [datetime]::UtcNow.AddSeconds(55)
do {
    $windows = [SoundFileDialog]::Windows([IntPtr]::Zero)
    foreach ($handle in $windows) {
        if ([SoundFileDialog]::Class($handle) -ne '#32770' -or [SoundFileDialog]::Title($handle) -cne $DialogTitle) { continue }
        $dialog = $element::FromHandle($handle)
        $all = $dialog.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $edit = $all | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and
            ($_.Current.AutomationId -eq '1001' -or $_.Current.Name -match 'File name') } | Select-Object -First 1
        $accept = [SoundFileDialog]::GetDlgItem($handle, 1)
        if ($accept -eq [IntPtr]::Zero) { continue }
        if ($edit) {
            $value = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value.SetValue($DocumentPath)
            if ($value.Current.Value -cne $DocumentPath) { throw 'Native filename field did not accept the path' }
        } else {
            $field = [SoundFileDialog]::Windows($handle) | Where-Object { [SoundFileDialog]::Class($_) -eq 'Edit' -and [SoundFileDialog]::GetDlgCtrlID($_) -eq 1001 } | Select-Object -First 1
            if (!$field) { continue }
            if ([SoundFileDialog]::SendMessage($field, 12, [IntPtr]::Zero, $DocumentPath) -eq [IntPtr]::Zero) { throw 'Native filename entry failed' }
        }
        if (![SoundFileDialog]::PostMessage($accept, 245, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Native dialog confirmation failed' }
        Write-Output "Accepted $DialogTitle"
        return
    }
    Start-Sleep -Milliseconds 200
} while ([datetime]::UtcNow -lt $deadline)
$visible = $windows | Where-Object { [SoundFileDialog]::IsWindowVisible($_) } | ForEach-Object { [SoundFileDialog]::Class($_) + ' ' + [SoundFileDialog]::Title($_) }
$elements = $all | Where-Object { $_.Current.ControlType -in @([System.Windows.Automation.ControlType]::Edit, [System.Windows.Automation.ControlType]::Button) } | ForEach-Object { $_.Current.AutomationId + ' ' + $_.Current.Name }
throw "File dialog unavailable for $AppPid. Windows: $($visible -join ', '). Controls: $($elements -join ', ')"
