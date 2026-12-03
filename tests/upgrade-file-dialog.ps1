param([int]$AppPid, [string]$DocumentPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$pidCondition = [System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty, $AppPid)
$dialogCondition = [System.Windows.Automation.PropertyCondition]::new($element::ClassNameProperty, '#32770')
$filenameId = [System.Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, '1001')
$editType = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
$filenameCondition = [System.Windows.Automation.AndCondition]::new($filenameId, $editType)
$acceptId = [System.Windows.Automation.PropertyCondition]::new($element::AutomationIdProperty, '1')
$deadline = [datetime]::UtcNow.AddSeconds(55)
do {
    foreach ($window in $element::RootElement.FindAll($scope::Children, $pidCondition)) {
        $dialog = if ($window.Current.ClassName -eq '#32770') { $window } else { $window.FindFirst($scope::Descendants, $dialogCondition) }
        if (!$dialog) { continue }
        $edit = $dialog.FindFirst($scope::Descendants, $filenameCondition)
        $ok = $dialog.FindFirst($scope::Descendants, $acceptId)
        if (!$edit -or !$ok) { continue }
        $value = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        $value.SetValue($DocumentPath)
        if ($value.Current.Value -cne $DocumentPath) { throw 'Native filename field did not accept the project path' }
        $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        Write-Output 'Accepted the native file dialog'
        return
    }
    Start-Sleep -Milliseconds 200
} while ([datetime]::UtcNow -lt $deadline)
throw "File dialog or filename control was unavailable for application PID $AppPid"
