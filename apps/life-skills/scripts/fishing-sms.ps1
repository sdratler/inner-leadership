[CmdletBinding()]
param(
  [ValidateSet('Accounts','Check','StoreBeeperToken','Configure','Once','Watch','InstallAtLogon','RemoveAtLogon')]
  [string]$Action = 'Check',
  [string]$AccountId,
  [string]$Line,
  [ValidateSet('google-messages','google-voice-manual')]
  [string]$Mode
)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'FishingAcademy\Beeper'
$runner = Join-Path $PSScriptRoot 'fishing-sms-runner.mjs'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$taskName = 'Fishing Academy SMS ' + $identity.User.Value

if ($Action -in @('Configure','StoreBeeperToken')) {
  $directory = [IO.Directory]::CreateDirectory($folder)
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true,$false)
  $acl.SetOwner($identity.User)
  foreach ($sid in @($identity.User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit, ObjectInherit','None','Allow')
    $acl.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $directory.FullName -AclObject $acl
}

if ($Action -eq 'StoreBeeperToken') {
  Add-Type -AssemblyName System.Security
  $secret = Read-Host -AsSecureString 'Enter the Beeper Desktop token for the Fishing worker'
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ([string]::IsNullOrWhiteSpace($plain)) { throw 'Beeper token is empty.' }
    $protected = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($plain),$null,'CurrentUser')
    $file = Join-Path $folder 'beeper-access.dpapi'
    $candidate = Join-Path $folder (([guid]::NewGuid()).ToString() + '.tmp')
    [IO.File]::WriteAllBytes($candidate,$protected)
    if ([IO.File]::Exists($file)) { [IO.File]::Replace($candidate,$file,[System.Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($candidate,$file) }
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $plain = $null
    $secret.Dispose()
  }
  Write-Output 'Beeper token protected for this Windows user.'
  return
}

if ($Action -eq 'RemoveAtLogon') {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  }
  return
}

$nodeExe = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
if ($Action -eq 'InstallAtLogon') {
  & $nodeExe $runner check
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $start = New-ScheduledTaskAction -Execute $nodeExe -Argument ('"' + $runner + '" watch') -WorkingDirectory $PSScriptRoot
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
  $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $start -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Write-Output 'Fishing Academy SMS is scheduled for the next sign-in.'
  return
}

if ($Action -eq 'Configure') {
  if (-not $AccountId -or -not $Line -or -not $Mode) { throw 'Configure requires AccountId, Line and Mode.' }
  & $nodeExe $runner configure $AccountId $Line $Mode
} else {
  & $nodeExe $runner $Action.ToLowerInvariant()
}
exit $LASTEXITCODE
