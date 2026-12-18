param([switch]$Background, [string]$TestPrinter = '')
$ErrorActionPreference = 'Stop'
$script:BackgroundMode = [bool]$Background
$script:LogPath = Join-Path $env:LOCALAPPDATA 'PrintKiosk\logs\connector.log'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$ConfigPath = Join-Path $Root 'connection.json'
$Version = 'r10.4-live-report-qr'
$IntervalSeconds = 20
$script:Printers = @()
$script:LastHeartbeat = [DateTime]::MinValue
$script:LastAttempt = [DateTime]::MinValue
$script:DeviceFacts = @{}
$script:HasShownFullDiagnostics = $false
$script:LastCommandPoll = [DateTime]::MinValue
$script:DiagnosticsJob = $null
$script:DiagnosticsJobStartedAt = $null
$script:LastFullDiagnostics = [DateTime]::MinValue
$script:ReportedQueueCount = 0
$script:ReportedPhysicalQueueCount = 0

function Write-Info([string]$Message) {
  if ($script:BackgroundMode) {
    try {
      $folder = Split-Path -Parent $script:LogPath
      if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder -Force | Out-Null }
      $line = ('[{0}] {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Message)
      Add-Content -LiteralPath $script:LogPath -Value $line -Encoding UTF8
    } catch { }
  } else { Write-Host $Message }
}
function Get-SecretHash {
  $bytes = [Text.Encoding]::UTF8.GetBytes([string]$script:Config.agentSecret)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function Get-PrinterHardwareInventory {
  # Device Manager discovery is separate from the Windows spooler queue scan.
  # This catches a USB/network printer that Windows sees as hardware even when
  # its vendor print driver has not yet created a usable queue.
  $items = @()
  $seen = @{}
  $pattern = '(?i)(printer|printing support|print queue|epson\s+(?:ecotank|workforce|expression|stylus|et[- ]?\d{3,5}|wf[- ]?\d{3,5}|l\d{3,5}|m\d{3,5})|canon\s+(?:pixma|maxify|imageclass|i-sensys|lbp|mf[- ]?\d{3,5}|g\d{3,5}|ts\d{3,5}|tr\d{3,5})|(?:hp|hewlett[- ]packard)\s+(?:laserjet|deskjet|officejet|smart tank|color laserjet|neverstop)|brother\s+(?:hl|dcp|mfc|pt)[- ]?\d{3,5}|xerox\s+(?:versalink|workcentre|phaser)|kyocera\s+ecosys|ricoh\s+(?:sp|mp|im|aficio)|pantum\s+(?:p|m)\d{3,5}|zebra\s+zd\d{3,5}|lexmark\s+(?:ms|mx|cs|cx)\d{3,5}|star micronics.*(?:tsp|mcp))'
  try {
    $devices = @(Get-PnpDevice -PresentOnly -ErrorAction Stop | Where-Object {
      ($_.Class -match '(?i)printer|printqueue') -or ([string]$_.FriendlyName -match $pattern)
    } | Select-Object -First 80)
    foreach ($device in $devices) {
      $instanceId = [string]$device.InstanceId
      $key = if ($instanceId) { $instanceId } else { [string]$device.FriendlyName }
      if (-not $key -or $seen.ContainsKey($key)) { continue }
      $seen[$key] = $true
      $items += [pscustomobject]@{
        name = [string]$device.FriendlyName
        manufacturer = [string]$device.Manufacturer
        status = [string]$device.Status
        class = [string]$device.Class
        instance_id = $instanceId
        problem_code = if ($null -ne $device.ProblemCode) { [int]$device.ProblemCode } else { $null }
        present = $true
        source = 'Windows Plug and Play / Device Manager'
      }
    }
  } catch { }
  return @($items)
}

function Get-DeviceFacts {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
  $computer = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
  $cpu = Get-CimInstance -ClassName Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
  $drive = $env:SystemDrive
  $disk = if ($drive) { Get-CimInstance -ClassName Win32_LogicalDisk -Filter ("DeviceID='$drive'") -ErrorAction SilentlyContinue | Select-Object -First 1 } else { $null }
  $systemVolumes = @()
  try {
    $systemVolumes = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop | ForEach-Object {
      [pscustomobject]@{
        drive = [string]$_.DeviceID
        volume_name = [string]$_.VolumeName
        file_system = [string]$_.FileSystem
        total_gb = if ($_.Size) { [math]::Round(([double]$_.Size / 1GB), 1) } else { $null }
        free_gb = if ($_.FreeSpace) { [math]::Round(([double]$_.FreeSpace / 1GB), 1) } else { $null }
      }
    })
  } catch { }
  $physicalDisks = @()
  try {
    $physicalDisks = @(Get-CimInstance -ClassName Win32_DiskDrive -ErrorAction Stop | Select-Object -First 12 | ForEach-Object {
      [pscustomobject]@{
        model = [string]$_.Model
        manufacturer = [string]$_.Manufacturer
        interface_type = [string]$_.InterfaceType
        media_type = [string]$_.MediaType
        size_gb = if ($_.Size) { [math]::Round(([double]$_.Size / 1GB), 1) } else { $null }
        partitions = [int]$_.Partitions
        status = [string]$_.Status
      }
    })
  } catch { }
  $bios = $null
  try { $bios = Get-CimInstance -ClassName Win32_BIOS -ErrorAction Stop | Select-Object -First 1 } catch { }
  $biosReleaseDate = ''
  if ($bios -and $bios.ReleaseDate) {
    try { $biosReleaseDate = ([datetime]$bios.ReleaseDate).ToUniversalTime().ToString('yyyy-MM-dd') }
    catch { $biosReleaseDate = [string]$bios.ReleaseDate }
  }
  $baseboard = $null
  try { $baseboard = Get-CimInstance -ClassName Win32_BaseBoard -ErrorAction Stop | Select-Object -First 1 } catch { }
  $memoryModules = @()
  try {
    $memoryModules = @(Get-CimInstance -ClassName Win32_PhysicalMemory -ErrorAction Stop | Select-Object -First 16 | ForEach-Object {
      [pscustomobject]@{
        capacity_gb = if ($_.Capacity) { [math]::Round(([double]$_.Capacity / 1GB), 1) } else { $null }
        speed_mhz = if ($_.Speed) { [int]$_.Speed } else { $null }
        configured_speed_mhz = if ($_.ConfiguredClockSpeed) { [int]$_.ConfiguredClockSpeed } else { $null }
        memory_type = [int]$_.SMBIOSMemoryType
        manufacturer = [string]$_.Manufacturer
      }
    })
  } catch { }
  $totalRam = if ($computer) { [math]::Round(([double]$computer.TotalPhysicalMemory / 1GB), 1) } else { $null }
  $freeRam = if ($os) { [math]::Round(([double]$os.FreePhysicalMemory * 1KB / 1GB), 1) } else { $null }
  $uptime = if ($os) { [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1) } else { $null }
  $spooler = Get-Service -Name Spooler -ErrorAction SilentlyContinue
  $windowsProduct = ''
  try { $windowsProduct = [string](Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop).ProductName } catch { }
  $network = @()
  try {
    $network = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 6 | ForEach-Object {
      [pscustomobject]@{
        name = [string]$_.Name
        description = [string]$_.InterfaceDescription
        status = [string]$_.Status
        link_speed = [string]$_.LinkSpeed
        interface_type = [string]$_.MediaType
      }
    })
  } catch { }
  $ipConfigurations = @()
  try {
    $ipConfigurations = @(Get-NetIPConfiguration -ErrorAction Stop | Where-Object { $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 8 | ForEach-Object {
      [pscustomobject]@{
        adapter = [string]$_.InterfaceAlias
        ipv4_addresses = @($_.IPv4Address | ForEach-Object { [string]$_.IPAddress })
        default_gateways = @($_.IPv4DefaultGateway | ForEach-Object { [string]$_.NextHop })
        dns_servers = @($_.DNSServer.ServerAddresses | Select-Object -First 4)
      }
    })
  } catch { }
  $printerDrivers = @()
  try {
    $printerDrivers = @(Get-PrinterDriver -ErrorAction Stop | Select-Object -First 40 | ForEach-Object {
      [pscustomobject]@{ name=[string]$_.Name; manufacturer=[string]$_.Manufacturer; major_version=[string]$_.MajorVersion; version=[string]$_.Version; inf_path=[string]$_.InfPath }
    })
  } catch { }
  $pnpPrinters = @()
  try {
    $pnpPrinters = @(Get-PnpDevice -Class Printer -ErrorAction Stop | Select-Object -First 40 | ForEach-Object {
      [pscustomobject]@{ name=[string]$_.FriendlyName; manufacturer=[string]$_.Manufacturer; status=[string]$_.Status; problem_code=[int]$_.ProblemCode; present=[bool]$_.Present }
    })
  } catch { }
  $printerHardwareDevices = @(Get-PrinterHardwareInventory)
  $usbPrinterDevices = @()
  try {
    $usbPrinterDevices = @(Get-PnpDevice -PresentOnly -ErrorAction Stop | Where-Object { $_.Class -match 'USB' -and ($_.FriendlyName -match 'printer|Epson|Canon|HP|Brother|Xerox|Kyocera|Ricoh|Pantum') } | Select-Object -First 30 | ForEach-Object {
      [pscustomobject]@{ name=[string]$_.FriendlyName; manufacturer=[string]$_.Manufacturer; status=[string]$_.Status; class=[string]$_.Class }
    })
  } catch { }
  $printEvents = @()
  try {
    $printEvents = @(Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-PrintService/Operational'; StartTime=(Get-Date).AddHours(-24) } -MaxEvents 12 -ErrorAction Stop | Where-Object { $_.Level -in @(2,3) } | Select-Object -First 8 | ForEach-Object {
      [pscustomobject]@{ id=[int]$_.Id; level=[string]$_.LevelDisplayName; time_utc=$_.TimeCreated.ToUniversalTime().ToString('o'); provider=[string]$_.ProviderName }
    })
  } catch { }
  return @{
    host_name = [string]$env:COMPUTERNAME
    computer_manufacturer = [string]$computer.Manufacturer
    computer_model = [string]$computer.Model
    operating_system = [string]$os.Caption
    windows_product_name = $windowsProduct
    os_version = [string]$os.Version
    os_build = [string]$os.BuildNumber
    architecture = [string]$os.OSArchitecture
    powershell_version = [string]$PSVersionTable.PSVersion.ToString()
    powershell_edition = [string]$PSVersionTable.PSEdition
    processor = [string]$cpu.Name
    cpu_cores = if ($cpu) { [int]$cpu.NumberOfCores } else { $null }
    logical_processors = if ($cpu) { [int]$cpu.NumberOfLogicalProcessors } else { $null }
    processor_architecture = if ($cpu) { [int]$cpu.Architecture } else { $null }
    bios_manufacturer = if ($bios) { [string]$bios.Manufacturer } else { '' }
    bios_version = if ($bios) { @($bios.SMBIOSBIOSVersion, $bios.Version) -join ' · ' } else { '' }
    bios_release_date = $biosReleaseDate
    baseboard_manufacturer = if ($baseboard) { [string]$baseboard.Manufacturer } else { '' }
    baseboard_product = if ($baseboard) { [string]$baseboard.Product } else { '' }
    memory_modules = $memoryModules
    total_memory_gb = $totalRam
    free_memory_gb = $freeRam
    system_drive = [string]$drive
    system_drive_total_gb = if ($disk) { [math]::Round(([double]$disk.Size / 1GB), 1) } else { $null }
    system_drive_free_gb = if ($disk) { [math]::Round(([double]$disk.FreeSpace / 1GB), 1) } else { $null }
    system_volumes = $systemVolumes
    physical_disks = $physicalDisks
    uptime_hours = $uptime
    print_spooler_status = if ($spooler) { [string]$spooler.Status } else { 'Not available' }
    print_spooler_start_type = if ($spooler) { [string]$spooler.StartType } else { 'Not available' }
    physical_network_adapters = $network
    network_ip_configuration = $ipConfigurations
    installed_printer_drivers = $printerDrivers
    printer_pnp_devices = $pnpPrinters
    printer_hardware_devices = $printerHardwareDevices
    printer_hardware_device_count = [int]$printerHardwareDevices.Count
    related_usb_printer_devices = $usbPrinterDevices
    recent_print_service_warnings = $printEvents
    windows_printer_queue_count = [int]$script:ReportedQueueCount
    physical_printer_queue_count = [int]$script:ReportedPhysicalQueueCount
    diagnostics_status = 'complete'
    collected_at = (Get-Date).ToUniversalTime().ToString('o')
    collection_source = 'Windows system, PowerShell, network adapter and printer inventory'
  }
}
function Get-ErrorStateLabel([int]$State) {
  switch ($State) {
    2 { 'No error' }
    3 { 'Low paper' }
    4 { 'Out of paper' }
    5 { 'Low toner / ink' }
    6 { 'Out of toner / ink' }
    7 { 'Cover or door open' }
    8 { 'Paper jam' }
    9 { 'Service requested' }
    10 { 'Output bin full' }
    11 { 'Paper problem' }
    12 { 'Cannot print page' }
    13 { 'User intervention required' }
    default { 'Not reported by driver' }
  }
}
function Get-InstalledPrinters {
  $wmiRows = @()
  try { $wmiRows = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop) } catch { }
  $wmiByName = @{}
  foreach ($row in $wmiRows) { $wmiByName[[string]$row.Name] = $row }
  $rows = @()
  try { $queues = @(Get-Printer -ErrorAction Stop) }
  catch {
    # Fallback for Windows editions where PrintManagement cmdlets are not available.
    $queues = @($wmiRows | ForEach-Object { [pscustomobject]@{ Name=$_.Name; DriverName=$_.DriverName; PortName=$_.PortName; PrinterStatus=$_.PrinterStatus; WorkOffline=$_.WorkOffline; Shared=$_.Shared; Type='WMI' } })
  }
  foreach ($printer in $queues) {
    $name = [string]$printer.Name
    if (-not $name) { continue }
    $wmi = $wmiByName[$name]
    $driverName = [string]$printer.DriverName
    $portName = [string]$printer.PortName
    $virtualPattern = '(?i)(^|[^a-z0-9])(fax|onenote|xps document writer|microsoft print to pdf|pdf writer|document image writer|send to onenote|adobe pdf|snagit|cutepdf|bullzip|dopdf|remote desktop easy print|pdfcreator|print to file|office document image writer)([^a-z0-9]|$)'
    $isVirtual = ($name -match $virtualPattern) -or ($driverName -match $virtualPattern) -or ($portName -match '(?i)^(SHRFAX:|PORTPROMPT:|NUL:|FILE:|XPSPORT:|PDF:)$')
    $queueKind = if ($isVirtual) { 'virtual' } else { 'physical' }
    $errorState = if ($wmi) { [int]$wmi.ExtendedDetectedErrorState } else { 0 }
    $errorLabel = Get-ErrorStateLabel $errorState
    $status = [string]$printer.PrinterStatus
    if ($wmi -and $wmi.WorkOffline) { $status = 'Offline' }
    if ($errorState -in @(4,6,7,8,9,10,11,12,13)) { $status = 'Error' }
    $config = $null
    try { $config = Get-PrintConfiguration -PrinterName $name -ErrorAction Stop } catch { }
    $sizes = @()
    if ($wmi -and $wmi.PrinterPaperNames) { $sizes = @($wmi.PrinterPaperNames | ForEach-Object { [string]$_ } | Where-Object { $_ }) }
    if (-not $sizes.Count -and $config -and $config.PaperSize) { $sizes = @([string]$config.PaperSize) }
    $capabilityCodes = if ($wmi -and $wmi.Capabilities) { @($wmi.Capabilities | ForEach-Object { [int]$_ }) } else { @() }
    $capabilityDescriptions = if ($wmi -and $wmi.CapabilityDescriptions) { @($wmi.CapabilityDescriptions | ForEach-Object { [string]$_ }) } else { @() }
    $supportsColor = if ($wmi -and ($capabilityCodes -contains 2 -or ($capabilityDescriptions -match 'Color Printing'))) { $true } elseif ($wmi -and $wmi.Capabilities) { $false } else { $null }
    $supportsDuplex = if ($wmi -and ($capabilityCodes -contains 3 -or $capabilityCodes -contains 13 -or $capabilityCodes -contains 14 -or ($capabilityDescriptions -match 'Duplex|Two.?Sided'))) { $true } elseif ($wmi -and $wmi.Capabilities) { $false } else { $null }
    $duplexMode = if ($config) { [string]$config.DuplexingMode } else { '' }
    $shared = if ($null -ne $printer.Shared) { [bool]$printer.Shared } elseif ($wmi) { [bool]$wmi.Shared } else { $false }
    $portInfo = $null
    if ($portName) { try { $portInfo = Get-PrinterPort -Name $portName -ErrorAction Stop | Select-Object -First 1 } catch { } }
    $driverInfo = $null
    if ($driverName) { try { $driverInfo = Get-PrinterDriver -Name $driverName -ErrorAction Stop | Select-Object -First 1 } catch { } }
    $jobs = @()
    try { $jobs = @(Get-PrintJob -PrinterName $name -ErrorAction Stop) } catch { }
    $printerDevice = $null
    try { $printerDevice = Get-PnpDevice -Class Printer -ErrorAction Stop | Where-Object { $_.FriendlyName -eq $name -or $_.FriendlyName -like ($name + '*') } | Select-Object -First 1 } catch { }
    $rows += [pscustomobject]@{
      name = $name
      driverName = $driverName
      driverVersion = if ($driverInfo -and $driverInfo.Version) { [string]$driverInfo.Version } else { '' }
      driverManufacturer = if ($driverInfo) { [string]$driverInfo.Manufacturer } else { '' }
      driverMajorVersion = if ($driverInfo) { [string]$driverInfo.MajorVersion } else { '' }
      driverInfPath = if ($driverInfo) { [string]$driverInfo.InfPath } else { '' }
      pnpDeviceManufacturer = if ($printerDevice) { [string]$printerDevice.Manufacturer } else { '' }
      pnpDeviceStatus = if ($printerDevice) { [string]$printerDevice.Status } else { 'Not matched' }
      pnpDeviceInstanceId = if ($printerDevice) { [string]$printerDevice.InstanceId } else { '' }
      pnpDeviceClass = if ($printerDevice) { [string]$printerDevice.Class } else { '' }
      wmiAvailability = if ($wmi) { [string]$wmi.Availability } else { '' }
      wmiPrinterStatus = if ($wmi) { [string]$wmi.PrinterStatus } else { '' }
      wmiHorizontalResolution = if ($wmi) { [string]$wmi.HorizontalResolution } else { '' }
      wmiVerticalResolution = if ($wmi) { [string]$wmi.VerticalResolution } else { '' }
      wmiMaxCopies = if ($wmi) { [string]$wmi.MaxCopies } else { '' }
      wmiPrintQuality = if ($wmi) { [string]$wmi.PrintQuality } else { '' }
      wmiPaperSizes = if ($wmi -and $wmi.PaperSizes) { @($wmi.PaperSizes | ForEach-Object { [string]$_ }) } else { @() }
      wmiCapabilities = @($capabilityCodes)
      wmiCapabilityDescriptions = @($capabilityDescriptions)
      queuedJobCount = [int]$jobs.Count
      queuedJobs = @($jobs | Select-Object -First 10 | ForEach-Object { [pscustomobject]@{ id=[string]$_.ID; status=[string]$_.JobStatus; submitted_time=if ($_.SubmittedTime) { ([datetime]$_.SubmittedTime).ToUniversalTime().ToString('o') } else { '' }; size_bytes=[long]$_.Size } })
      configurationColor = if ($config -and $null -ne $config.Color) { [string]$config.Color } else { 'Not reported' }
      configurationPrintQuality = if ($config) { [string]$config.PrintQuality } else { '' }
      configurationNUp = if ($config) { [string]$config.NUp } else { '' }
      configurationMediaType = if ($config) { [string]$config.MediaType } else { '' }
      configurationInputBin = if ($config) { [string]$config.InputBin } else { '' }
      configurationOutputBin = if ($config) { [string]$config.OutputBin } else { '' }
      configurationCollate = if ($config) { [string]$config.Collate } else { '' }
      configurationCopies = if ($config) { [string]$config.Copies } else { '' }
      portName = $portName
      portMonitorName = if ($portInfo) { [string]$portInfo.PortMonitor } else { '' }
      portDescription = if ($portInfo) { [string]$portInfo.Description } else { '' }
      portProtocol = if ($portInfo) { [string]$portInfo.Protocol } else { '' }
      portHostAddress = if ($portInfo) { [string]$portInfo.PrinterHostAddress } else { '' }
      portSnmpEnabled = if ($portInfo -and $null -ne $portInfo.SNMPEnabled) { [bool]$portInfo.SNMPEnabled } else { $null }
      portNumber = if ($portInfo) { [string]$portInfo.PortNumber } else { '' }
      printerHostAddress = if ($portInfo) { [string]$portInfo.PrinterHostAddress } else { '' }
      status = $status
      workOffline = [bool]$printer.WorkOffline -or ($wmi -and [bool]$wmi.WorkOffline)
      type = [string]$printer.Type
      default = if ($wmi) { [bool]$wmi.Default } else { $false }
      isShared = $shared
      isLocal = -not $shared
      isVirtual = [bool]$isVirtual
      queueKind = $queueKind
      customerPrintingAllowed = -not $isVirtual
      supportsColor = $supportsColor
      supportsDuplex = if ($null -eq $supportsDuplex) { $null } else { [bool]$supportsDuplex }
      duplexMode = $duplexMode
      paperSizeDefault = if ($config) { [string]$config.PaperSize } else { '' }
      supportedPaperSizes = @($sizes | Select-Object -Unique)
      errorState = $errorState
      errorStateLabel = $errorLabel
      errorDescription = if ($wmi) { [string]$wmi.ErrorDescription } else { '' }
      paperCondition = if ($errorState -eq 3) { 'low' } elseif ($errorState -eq 4) { 'out' } else { 'not_reported' }
      consumableCondition = if ($errorState -eq 5) { 'low' } elseif ($errorState -eq 6) { 'out' } else { 'not_reported' }
      capabilitySource = if ($config -or $wmi) { 'Windows driver / WMI' } else { 'Windows queue only' }
    }
  }
  return @($rows)
}
function Send-Report([string]$Status = 'online', [string]$LastError = '') {
  $driverCount = @($script:DeviceFacts.installed_printer_drivers).Count
  $pnpCount = @($script:DeviceFacts.printer_pnp_devices).Count
  $usbCount = @($script:DeviceFacts.related_usb_printer_devices).Count
  Write-Info ("Sending admin report · device {0} · {1} facts · {2} queues · {3} printer drivers · {4} PnP printers · {5} related USB devices" -f ([string]$script:Config.deviceId).Substring(0,[Math]::Min(8,([string]$script:Config.deviceId).Length)),$script:DeviceFacts.Count,$script:Printers.Count,$driverCount,$pnpCount,$usbCount)
  $payload = @{
    p_device_id = [string]$script:Config.deviceId
    p_secret_hash = (Get-SecretHash)
    p_host_name = [string]$env:COMPUTERNAME
    p_platform = 'win32'
    p_agent_version = $Version
    p_installed_printers = @($script:Printers)
    p_device_facts = $script:DeviceFacts
    p_status = $Status
    p_last_error = $(if ($LastError) { $LastError } else { $null })
  }
  $body = $payload | ConvertTo-Json -Depth 12 -Compress
  $uri = ([string]$script:Config.supabaseUrl).TrimEnd('/') + '/rest/v1/rpc/report_printkiosk_agent_v4'
  $anonKey = [string]$script:Config.supabaseAnonKey
  $headers = @{
    apikey = $anonKey
    Authorization = ('Bearer ' + $anonKey)
    Accept = 'application/json'
  }
  $script:LastAttempt = Get-Date
  try {
    Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec 20 | Out-Null
    $script:LastHeartbeat = Get-Date
  }
  catch {
    $statusCode = $null
    $responseBody = ''
    $response = $_.Exception.Response
    if ($response) {
      try { $statusCode = [int]$response.StatusCode } catch { }
      try {
        $stream = $response.GetResponseStream()
        if ($stream) {
          $reader = New-Object System.IO.StreamReader($stream)
          try { $responseBody = $reader.ReadToEnd() } finally { $reader.Dispose() }
        }
      } catch { }
    }
    $detail = ''
    if ($responseBody) {
      try {
        $parsed = $responseBody | ConvertFrom-Json
        $parts = @($parsed.message, $parsed.details, $parsed.hint, $parsed.code) | Where-Object { $_ }
        $detail = ($parts -join ' | ')
      } catch { $detail = $responseBody }
    }
    if (-not $detail) { $detail = $_.Exception.Message }
    if ($detail.Length -gt 900) { $detail = $detail.Substring(0,900) }
    if ($statusCode) { throw ('Supabase heartbeat HTTP {0}: {1}' -f $statusCode,$detail) }
    throw ('Supabase heartbeat failed: ' + $detail)
  }
}
function Show-DeviceFacts {
  $facts = $script:DeviceFacts
  Write-Info 'WINDOWS / HARDWARE SUMMARY'
  Write-Info ("  Computer: {0} | {1} {2}" -f $facts.host_name,$facts.computer_manufacturer,$facts.computer_model)
  Write-Info ("  OS: {0} | version {1} | build {2} | {3}" -f $facts.operating_system,$facts.os_version,$facts.os_build,$facts.architecture)
  Write-Info ("  CPU: {0} | {1} core(s) / {2} logical processor(s)" -f $facts.processor,$facts.cpu_cores,$facts.logical_processors)
  Write-Info ("  Memory: {0} GB total | {1} GB free" -f $facts.total_memory_gb,$facts.free_memory_gb)
  Write-Info ("  System drive {0}: {1} GB total | {2} GB free | uptime {3} hours" -f $facts.system_drive,$facts.system_drive_total_gb,$facts.system_drive_free_gb,$facts.uptime_hours)
  Write-Info ("  PowerShell: {0} ({1}) | Print Spooler: {2} ({3})" -f $facts.powershell_version,$facts.powershell_edition,$facts.print_spooler_status,$facts.print_spooler_start_type)
  if ($facts.bios_manufacturer -or $facts.bios_version) { Write-Info ("  BIOS: {0} | {1} | released {2}" -f $facts.bios_manufacturer,$facts.bios_version,$facts.bios_release_date) }
  if ($facts.baseboard_manufacturer -or $facts.baseboard_product) { Write-Info ("  Mainboard: {0} | {1}" -f $facts.baseboard_manufacturer,$facts.baseboard_product) }
  foreach ($volume in @($facts.system_volumes | Where-Object { $_ })) { Write-Info ("  Storage volume {0}: {1} GB total | {2} GB free | {3} | {4}" -f $volume.drive,$volume.total_gb,$volume.free_gb,$volume.file_system,$volume.volume_name) }
  foreach ($physicalDisk in @($facts.physical_disks | Where-Object { $_ })) { Write-Info ("  Physical disk: {0} | {1} | {2} GB | {3} | {4}" -f $physicalDisk.model,$physicalDisk.interface_type,$physicalDisk.size_gb,$physicalDisk.media_type,$physicalDisk.status) }
  foreach ($module in @($facts.memory_modules | Where-Object { $_ })) { Write-Info ("  RAM module: {0} GB | {1} MHz | {2}" -f $module.capacity_gb,$module.configured_speed_mhz,$module.manufacturer) }
  $adapters = @($facts.physical_network_adapters | Where-Object { $_ })
  if ($adapters.Count -gt 0) {
    Write-Info 'ACTIVE PHYSICAL NETWORK ADAPTERS'
    foreach ($adapter in $adapters) { Write-Info ("  {0} | {1} | {2}" -f $adapter.name,$adapter.description,$adapter.link_speed) }
  }
  $ipRows = @($facts.network_ip_configuration | Where-Object { $_ })
  if ($ipRows.Count -gt 0) {
    Write-Info 'LOCAL NETWORK CONFIGURATION'
    foreach ($row in $ipRows) {
      $ips = (@($row.ipv4_addresses | Where-Object { $_ }) -join ', ')
      $gateways = (@($row.default_gateways | Where-Object { $_ }) -join ', ')
      Write-Info ("  {0} | IPv4: {1} | gateway: {2}" -f $row.adapter,$ips,$gateways)
    }
  }
  $drivers = @($facts.installed_printer_drivers | Where-Object { $_ })
  Write-Info ("INSTALLED PRINTER DRIVERS · {0}" -f $drivers.Count)
  foreach ($driver in ($drivers | Select-Object -First 20)) { Write-Info ("  {0} | {1} | version {2}" -f $driver.name,$driver.manufacturer,$driver.version) }
  $pnp = @($facts.printer_pnp_devices | Where-Object { $_ })
  $hardware = @($facts.printer_hardware_devices | Where-Object { $_ })
  $usb = @($facts.related_usb_printer_devices | Where-Object { $_ })
  Write-Info ("DEVICE MANAGER · {0} printer-class device(s) | {1} printer-hardware candidate(s) | {2} related USB device(s)" -f $pnp.Count,$hardware.Count,$usb.Count)
  foreach ($device in $hardware) { Write-Info ("  Printer hardware candidate: {0} | {1} | {2} | {3}" -f $device.name,$device.manufacturer,$device.class,$device.status) }
  foreach ($device in $pnp) { Write-Info ("  Printer PnP: {0} | {1} | {2} | present {3}" -f $device.name,$device.manufacturer,$device.status,$device.present) }
  foreach ($device in $usb | Select-Object -First 15) { Write-Info ("  USB: {0} | {1} | {2}" -f $device.name,$device.manufacturer,$device.status) }
  $events = @($facts.recent_print_service_warnings | Where-Object { $_ })
  if ($events.Count -gt 0) {
    Write-Info 'RECENT PRINT SERVICE WARNINGS (metadata only)'
    foreach ($event in $events) { Write-Info ("  Event {0} | {1} | {2} | {3}" -f $event.id,$event.level,$event.time_utc,$event.provider) }
  } else { Write-Info 'Recent PrintService warning events: none reported or operational log unavailable.' }
}
function Show-Printers {
  if (-not $script:Printers -or $script:Printers.Count -eq 0) { Write-Info 'No installed printers found. Connect a printer or install its driver, then type refresh.'; return }
  Write-Info 'Printers detected by Windows:'
  $physicalIndex = 0
  foreach ($printer in $script:Printers) {
    if ($printer.isVirtual) {
      Write-Info ("  [BLOCKED VIRTUAL] {0} | {1} | {2}" -f $printer.name,$printer.driverName,$printer.portName)
    } else {
      $physicalIndex++
      Write-Info ("  {0}. PHYSICAL CANDIDATE | {1} | {2} | {3} | {4}" -f $physicalIndex,$printer.name,$printer.driverName,$printer.portName,$printer.status)
      if ($printer.errorStateLabel -and $printer.errorStateLabel -ne 'No error' -and $printer.errorStateLabel -ne 'Not reported by driver') { Write-Info ("     Device alert: {0}" -f $printer.errorStateLabel) }
    }
  }
  if ($physicalIndex -eq 0) { Write-Info 'No physical Windows print queue is installed. Virtual queues cannot be tested or receive customer jobs.' }
  else { Write-Info ("Use test 1 through test {0} for a physical test page. Virtual queues do not use a number." -f $physicalIndex) }
}
function Send-TestPage([int]$Number) {
  $physicalPrinters = @($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' })
  $index = $Number - 1
  if ($index -lt 0 -or $index -ge $physicalPrinters.Count) {
    $reason = if ($physicalPrinters.Count -gt 0) { 'Invalid physical printer number.' } else { 'Windows has not detected a physical printer queue. Virtual queues are blocked.' }
    Write-Info $reason
    return @{ ok=$false; windows_accepted=$false; message=$reason }
  }
  $target = $physicalPrinters[$index]
  $testText = @('PRINTKIOSK PRINTER CONNECTION TEST',('Shop: ' + [string]$script:Config.shopName),('Computer: ' + [string]$env:COMPUTERNAME),('Printer: ' + [string]$target.name),('Driver: ' + [string]$target.driverName),('Time: ' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')),'','If this page came out of the printer, the physical connection is verified.') -join [Environment]::NewLine
  try {
    $testText | Out-Printer -Name ([string]$target.name) -ErrorAction Stop
    $message = "Windows accepted the test page for '$($target.name)'. Check that a physical page came out."
    Write-Info $message
    return @{ ok=$true; windows_accepted=$true; printer_name=[string]$target.name; message=$message; submitted_at=(Get-Date).ToUniversalTime().ToString('o') }
  } catch {
    $message = 'Test print failed: ' + [string]$_.Exception.Message
    Write-Info $message
    return @{ ok=$false; windows_accepted=$false; printer_name=[string]$target.name; message=$message; submitted_at=(Get-Date).ToUniversalTime().ToString('o') }
  }
}
function Update-PrinterCounts {
  $script:ReportedQueueCount = [int]$script:Printers.Count
  $script:ReportedPhysicalQueueCount = [int](@($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' }).Count)
  if ($script:DeviceFacts -isnot [System.Collections.IDictionary]) {
    $normalizedFacts = @{}
    if ($null -ne $script:DeviceFacts) { foreach ($property in $script:DeviceFacts.PSObject.Properties) { $normalizedFacts[$property.Name] = $property.Value } }
    $script:DeviceFacts = $normalizedFacts
  }
  $script:DeviceFacts.windows_printer_queue_count = $script:ReportedQueueCount
  $script:DeviceFacts.physical_printer_queue_count = $script:ReportedPhysicalQueueCount
  $script:DeviceFacts.diagnostics_status = if ($script:LastFullDiagnostics -gt [DateTime]::MinValue) { 'complete' } elseif ($script:DiagnosticsJob) { 'collecting' } else { 'pending' }
  $script:DeviceFacts.printer_scan_at = (Get-Date).ToUniversalTime().ToString('o')
}
function Start-FullDiagnosticsCollection {
  if ($script:DiagnosticsJob -and $script:DiagnosticsJob.State -eq 'Running') {
    Write-Info 'Extended Windows diagnostics are already collecting in the background; printer checks and laptop commands remain active.'
    return
  }
  if ($script:DiagnosticsJob) { try { Remove-Job -Job $script:DiagnosticsJob -Force -ErrorAction SilentlyContinue } catch { }; $script:DiagnosticsJob = $null }
  $functionBody = (Get-Command Get-DeviceFacts -CommandType Function).Definition
  $hardwareFunctionBody = (Get-Command Get-PrinterHardwareInventory -CommandType Function).Definition
  $queueCount = [int]$script:Printers.Count
  $physicalCount = [int](@($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' }).Count)
  $worker = {
    param($Body, $HardwareBody, $QueueCount, $PhysicalCount)
    Set-Item -Path Function:Get-PrinterHardwareInventory -Value ([scriptblock]::Create([string]$HardwareBody))
    $script:ReportedQueueCount = [int]$QueueCount
    $script:ReportedPhysicalQueueCount = [int]$PhysicalCount
    $script:Printers = @()
    Set-Item -Path Function:Get-DeviceFacts -Value ([scriptblock]::Create([string]$Body))
    Get-DeviceFacts
  }
  $script:DiagnosticsJob = Start-Job -ScriptBlock $worker -ArgumentList $functionBody,$hardwareFunctionBody,$queueCount,$physicalCount
  $script:DiagnosticsJobStartedAt = Get-Date
  $script:DeviceFacts.diagnostics_status = 'collecting'
  $script:DeviceFacts.diagnostics_started_at = $script:DiagnosticsJobStartedAt.ToUniversalTime().ToString('o')
  try {
    Send-Report 'online'
    Write-Info 'Extended diagnostics status accepted by Supabase · report marked collecting.'
  } catch {
    Write-Info ('Could not publish the collecting status yet: ' + $_.Exception.Message)
  }
  Write-Info 'Extended Windows hardware, network, BIOS, storage, driver and PrintService diagnostics started in the background. Printer scans and remote printer tests will continue while this runs.'
}
function Complete-FullDiagnosticsCollection {
  if (-not $script:DiagnosticsJob) { return }
  if ($script:DiagnosticsJob.State -eq 'Running') { return }
  $job = $script:DiagnosticsJob
  $script:DiagnosticsJob = $null
  try {
    if ($job.State -eq 'Completed') {
      $received = @(Receive-Job -Job $job -ErrorAction Stop)
      $result = $received | Where-Object { $_ -is [System.Collections.IDictionary] -and $_.Count -gt 0 } | Select-Object -Last 1
      if ($null -eq $result) { throw 'The diagnostics worker returned no complete device-facts object.' }
      $script:DeviceFacts = @{} + $result
      # Re-scan the PnP devices in the main connector session so a phone-initiated
      # scan that happened during the longer diagnostics job is not overwritten
      # by an older hardware snapshot from the worker.
      $script:DeviceFacts.printer_hardware_devices = @(Get-PrinterHardwareInventory)
      $script:DeviceFacts.printer_hardware_device_count = [int]@($script:DeviceFacts.printer_hardware_devices).Count
      $script:DeviceFacts.diagnostics_status = 'complete'
      $script:DeviceFacts.diagnostics_completed_at = (Get-Date).ToUniversalTime().ToString('o')
      Update-PrinterCounts
      $script:LastFullDiagnostics = Get-Date
      Show-DeviceFacts
      try {
        Send-Report 'online'
        Write-Info 'FULL WINDOWS DIAGNOSTICS ACCEPTED BY SUPABASE · admin phone report updated.'
      } catch {
        Write-Info ('Full diagnostics were collected but the admin report could not be uploaded yet: ' + $_.Exception.Message)
      }
    } else {
      $jobError = (Receive-Job -Job $job -ErrorAction SilentlyContinue 2>&1 | Out-String).Trim()
      if (-not $jobError) { $jobError = 'The diagnostics worker stopped before returning a report.' }
      $script:DeviceFacts.diagnostics_status = 'partial'
      $script:DeviceFacts.diagnostics_error = $jobError.Substring(0,[Math]::Min(700,$jobError.Length))
      $script:LastFullDiagnostics = Get-Date
      Update-PrinterCounts
      try { Send-Report 'online' } catch { Write-Info ('Could not upload the partial diagnostics status: ' + $_.Exception.Message) }
      Write-Info ('Extended diagnostics did not complete: ' + $script:DeviceFacts.diagnostics_error)
    }
  } catch {
    $message = [string]$_.Exception.Message
    $script:DeviceFacts.diagnostics_status = 'partial'
    $script:DeviceFacts.diagnostics_error = $message.Substring(0,[Math]::Min(700,$message.Length))
    $script:LastFullDiagnostics = Get-Date
    Update-PrinterCounts
    try { Send-Report 'online' } catch { Write-Info ('Could not upload diagnostics error status: ' + $_.Exception.Message) }
    Write-Info ('Extended diagnostics report problem: ' + $message)
  } finally {
    try { Remove-Job -Job $job -Force -ErrorAction SilentlyContinue } catch { }
  }
}
function Refresh-Printers([switch]$FullDiagnostics) {
  $script:LastAttempt = Get-Date
  Write-Info 'RUNNING WINDOWS PRINTER QUEUE SCAN · checking Windows print spooler queues, drivers, ports, device status, capabilities and pending jobs.'
  try {
    $script:Printers = @(Get-InstalledPrinters)
    $script:DeviceFacts.printer_hardware_devices = @(Get-PrinterHardwareInventory)
    $script:DeviceFacts.printer_hardware_device_count = [int]@($script:DeviceFacts.printer_hardware_devices).Count
    Update-PrinterCounts
    Write-Info ("Windows printer scan complete · {0} queue(s) · {1} physical candidates · {2} virtual queues" -f $script:Printers.Count,(@($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' }).Count),(@($script:Printers | Where-Object { $_.isVirtual -or $_.queueKind -eq 'virtual' }).Count))
    Show-Printers
  } catch {
    Write-Info ("Windows printer discovery problem: {0}" -f $_.Exception.Message)
    return
  }

  # Send queue discovery immediately. Do not hold the first admin heartbeat hostage
  # while slow CIM / BIOS / Device Manager queries are still running.
  try {
    Send-Report 'online'
    Write-Info ("PRINTER INVENTORY REPORT ACCEPTED · {0} queue(s), {1} physical candidate(s) · {2}" -f $script:Printers.Count,$script:ReportedPhysicalQueueCount,(Get-Date).ToString('HH:mm:ss'))
  } catch {
    Write-Info ("Connection problem: {0}" -f $_.Exception.Message)
  }

  if ($FullDiagnostics -or (-not $script:DiagnosticsJob -and $script:LastFullDiagnostics -eq [DateTime]::MinValue) -or ((Get-Date)-$script:LastFullDiagnostics).TotalSeconds -ge 900) {
    Start-FullDiagnosticsCollection
  }
  Process-QueuedPrintJob
}
function Complete-AgentCommand($Command, [string]$Status, [hashtable]$Result) {
  try {
    Invoke-AgentRpc 'complete_printkiosk_agent_command_v1' @{
      p_device_id = [string]$script:Config.deviceId
      p_secret_hash = (Get-SecretHash)
      p_command_id = [string]$Command.command_id
      p_status = $Status
      p_result = $Result
    } | Out-Null
  } catch { Write-Info ('Could not return the printer command result to the admin phone: ' + $_.Exception.Message) }
}
function Process-AgentCommand {
  if (((Get-Date)-$script:LastCommandPoll).TotalSeconds -lt 3) { return }
  $script:LastCommandPoll = Get-Date
  $command = $null
  try {
    $command = Invoke-AgentRpc 'poll_printkiosk_agent_command_v1' @{
      p_device_id = [string]$script:Config.deviceId
      p_secret_hash = (Get-SecretHash)
    }
    if (-not $command -or -not $command.command_id) { return }
    Write-Info ("ADMIN PHONE COMMAND RECEIVED · {0}" -f [string]$command.command_type)
    switch ([string]$command.command_type) {
      'scan_printers' {
        $script:Printers = @(Get-InstalledPrinters)
        $script:DeviceFacts.printer_hardware_devices = @(Get-PrinterHardwareInventory)
        $script:DeviceFacts.printer_hardware_device_count = [int]@($script:DeviceFacts.printer_hardware_devices).Count
        Update-PrinterCounts
        Send-Report 'online'
        Write-Info ('ADMIN-REQUESTED INVENTORY REPORT ACCEPTED · {0} Windows queue(s).' -f $script:Printers.Count)
        $physical = @($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' })
        $scanMessage = if ($physical.Count -gt 0) { 'Windows scan completed and physical printer candidate(s) were found.' } else { 'Windows scan completed. No physical printer queue is installed; virtual queues were excluded.' }
        $result = @{ queue_count=[int]$script:Printers.Count; physical_count=[int]$physical.Count; virtual_count=[int](@($script:Printers | Where-Object { $_.isVirtual -or $_.queueKind -eq 'virtual' }).Count); printer_names=@($script:Printers | ForEach-Object { [string]$_.name }); scanned_at=(Get-Date).ToUniversalTime().ToString('o'); message=$scanMessage }
        Complete-AgentCommand $command 'completed' $result
        Write-Info ('ADMIN PRINTER SCAN COMPLETE · ' + $result.message)
      }
      'full_diagnostics' {
        # A full refresh always includes a fresh Windows printer queue/driver scan first.
        $script:Printers = @(Get-InstalledPrinters)
        $script:DeviceFacts.printer_hardware_devices = @(Get-PrinterHardwareInventory)
        $script:DeviceFacts.printer_hardware_device_count = [int]@($script:DeviceFacts.printer_hardware_devices).Count
        Update-PrinterCounts
        Send-Report 'online'
        Write-Info ('FULL REFRESH · printer inventory report accepted · {0} queue(s), {1} physical candidate(s).' -f $script:Printers.Count,$script:ReportedPhysicalQueueCount)
        Start-FullDiagnosticsCollection
        Complete-AgentCommand $command 'completed' @{ diagnostics_status='collecting'; printer_scan_completed=$true; queue_count=[int]$script:Printers.Count; physical_count=[int]$script:ReportedPhysicalQueueCount; started_at=(Get-Date).ToUniversalTime().ToString('o'); message='Fresh Windows printer scan accepted. Extended hardware diagnostics are now collecting in the background.' }
      }
      'test_printer' {
        $script:Printers = @(Get-InstalledPrinters)
        $script:DeviceFacts.printer_hardware_devices = @(Get-PrinterHardwareInventory)
        $script:DeviceFacts.printer_hardware_device_count = [int]@($script:DeviceFacts.printer_hardware_devices).Count
        Update-PrinterCounts
        $targetName = [string]$command.printer_name
        $targetIndex = -1
        $physical = @($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' })
        for ($i=0; $i -lt $physical.Count; $i++) { if ([string]::Equals([string]$physical[$i].name,$targetName,[StringComparison]::OrdinalIgnoreCase)) { $targetIndex=$i; break } }
        if ($targetIndex -lt 0) {
          $testResult = @{ ok=$false; windows_accepted=$false; printer_name=$targetName; message='The selected physical printer queue is no longer installed. Test stopped; run a fresh printer scan.' }
        } else {
          $testResult = Send-TestPage ($targetIndex + 1)
        }
        try { Send-Report 'online' } catch { Write-Info ('Test result was created but the general inventory heartbeat failed: ' + $_.Exception.Message) }
        Complete-AgentCommand $command $(if($testResult.ok){'completed'}else{'failed'}) $testResult
        Write-Info ('ADMIN-REQUESTED PHYSICAL PRINTER TEST · ' + [string]$testResult.message)
      }
      default {
        Complete-AgentCommand $command 'failed' @{ message='This connector version does not support the requested command.' }
        Write-Info ('Unsupported admin command: ' + [string]$command.command_type)
      }
    }
  } catch {
    $commandError = [string]$_.Exception.Message
    if ($command -and $command.command_id) {
      Complete-AgentCommand $command 'failed' @{ message=$commandError.Substring(0,[Math]::Min(700,$commandError.Length)); failed_at=(Get-Date).ToUniversalTime().ToString('o') }
    }
    Write-Info ('Admin phone printer command failed: ' + $commandError)
  }
}

function Invoke-AgentRpc([string]$FunctionName, [hashtable]$Payload) {
  $uri = ([string]$script:Config.supabaseUrl).TrimEnd('/') + '/rest/v1/rpc/' + $FunctionName
  $anonKey = [string]$script:Config.supabaseAnonKey
  $headers = @{ apikey=$anonKey; Authorization=('Bearer ' + $anonKey); Accept='application/json' }
  $body = $Payload | ConvertTo-Json -Depth 12 -Compress
  try {
    return Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec 40
  } catch {
    $responseBody = ''
    try {
      $response = $_.Exception.Response
      if ($response) {
        $stream = $response.GetResponseStream()
        if ($stream) { $reader = New-Object System.IO.StreamReader($stream); try { $responseBody = $reader.ReadToEnd() } finally { $reader.Dispose() } }
      }
    } catch { }
    if ($responseBody) { throw ($FunctionName + ' rejected the connector request: ' + $responseBody) }
    throw ($FunctionName + ' failed: ' + $_.Exception.Message)
  }
}
function Get-SumatraPdfPath {
  $toolsRoot = Join-Path $env:LOCALAPPDATA 'PrintKiosk\tools\SumatraPDF-3.6.1'
  $exePath = Join-Path $toolsRoot 'SumatraPDF.exe'
  if (Test-Path -LiteralPath $exePath) { return $exePath }
  $is64 = [Environment]::Is64BitOperatingSystem
  $isArm = [int]$script:DeviceFacts.processor_architecture -eq 12
  if ($isArm) {
    $url = 'https://www.sumatrapdfreader.org/dl/rel/3.6.1/SumatraPDF-3.6.1-arm64.zip'
    $expectedHash = 'f21091ca6741e4049b0ca375121708a7959803d39336f0468084808943667ffe'
  } elseif ($is64) {
    $url = 'https://www.sumatrapdfreader.org/dl/rel/3.6.1/SumatraPDF-3.6.1-64.zip'
    $expectedHash = '98b33a518d42986856d225064b0cd2d3643ecf78cbf84ab873d26cc51877a544'
  } else {
    $url = 'https://www.sumatrapdfreader.org/dl/rel/3.6.1/SumatraPDF-3.6.1.zip'
    $expectedHash = '670e694a5c91633d28ab0df689b4dbf92021183cfe82270ae552cb617a0a07ed'
  }
  $parent = Split-Path -Parent $toolsRoot
  if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  $archive = Join-Path $parent 'SumatraPDF-3.6.1-portable.zip'
  $tempRoot = $toolsRoot + '.extracting'
  Write-Info 'Preparing the PDF print engine (portable SumatraPDF 3.6.1, checksum verified)...'
  Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing -TimeoutSec 90
  $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) { Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue; throw 'The PDF print engine download failed its SHA-256 integrity check. No customer document was printed.' }
  if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
  New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($archive, $tempRoot)
  $foundExe = Get-ChildItem -LiteralPath $tempRoot -Filter 'SumatraPDF*.exe' -Recurse -File | Select-Object -First 1
  if (-not $foundExe) { throw 'The verified PDF print engine archive did not contain a SumatraPDF executable.' }
  if (Test-Path -LiteralPath $toolsRoot) { Remove-Item -LiteralPath $toolsRoot -Recurse -Force }
  $finalExeInTemp = Join-Path $tempRoot 'SumatraPDF.exe'
  if ($foundExe.FullName -ne $finalExeInTemp) { Move-Item -LiteralPath $foundExe.FullName -Destination $finalExeInTemp -Force }
  Move-Item -LiteralPath $tempRoot -Destination $toolsRoot -Force
  Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue
  return $exePath
}
function Complete-QueuedPrintJob($Job, [string]$Result, [string]$ErrorText='') {
  $payload = @{
    p_device_id = [string]$script:Config.deviceId
    p_secret_hash = (Get-SecretHash)
    p_queue_id = [string]$Job.queue_id
    p_claim_token = [string]$Job.claim_token
    p_result = $Result
    p_error = $(if ($ErrorText) { $ErrorText } else { $null })
  }
  return Invoke-AgentRpc 'complete_printkiosk_print_job' $payload
}
function Process-QueuedPrintJob {
  $job = $null
  $pdfPath = $null
  try {
    $job = Invoke-AgentRpc 'claim_printkiosk_print_job' @{
      p_device_id = [string]$script:Config.deviceId
      p_secret_hash = (Get-SecretHash)
    }
    if (-not $job -or -not $job.queue_id) { return }
    Write-Info ("A paid customer order was assigned for '{0}'. Preparing a private PDF download..." -f $job.local_printer_name)
    $printer = @($script:Printers | Where-Object { $_.name -ceq [string]$job.local_printer_name -and -not $_.isVirtual }) | Select-Object -First 1
    if (-not $printer) { throw 'The exact mapped physical printer is not currently installed in Windows. The job will be marked failed; check the printer mapping before retrying.' }
    $signed = [Uri][string]$job.signed_download_url
    $supabaseHost = ([Uri][string]$script:Config.supabaseUrl).Host
    if ($signed.Scheme -ne 'https' -or $signed.Host -ne $supabaseHost -or $signed.AbsolutePath -notmatch '^/storage/v1/object/sign/print-job-files/') {
      throw 'The queued PDF URL did not match this PrintKiosk project private storage host. Download stopped for security.'
    }
    if ($signed.Query -notmatch 'token=') { throw 'The private PDF link is missing its temporary download token.' }
    $jobsRoot = Join-Path $env:LOCALAPPDATA 'PrintKiosk\jobs'
    if (-not (Test-Path -LiteralPath $jobsRoot)) { New-Item -ItemType Directory -Path $jobsRoot -Force | Out-Null }
    $pdfPath = Join-Path $jobsRoot (([string]$job.job_id) + '.pdf')
    if (Test-Path -LiteralPath $pdfPath) { Remove-Item -LiteralPath $pdfPath -Force }
    Invoke-WebRequest -Uri ([string]$job.signed_download_url) -OutFile $pdfPath -UseBasicParsing -TimeoutSec 120
    $file = Get-Item -LiteralPath $pdfPath
    if ($file.Length -lt 5 -or $file.Length -gt 20MB) { throw 'The downloaded PDF is empty or exceeds the 20 MB shop upload limit.' }
    $stream = [System.IO.File]::OpenRead($pdfPath)
    try {
      $headerBytes = New-Object byte[] 5
      $read = $stream.Read($headerBytes,0,5)
      $headerText = [Text.Encoding]::ASCII.GetString($headerBytes,0,$read)
      if ($headerText -ne '%PDF-') { throw 'The private download is not a valid PDF. Printing was stopped.' }
    } finally { $stream.Dispose() }
    $sumatra = Get-SumatraPdfPath
    $copies = [math]::Max(1,[math]::Min(50,[int]$job.copies))
    $paper = [string]$job.paper_size
    if ($paper -notmatch '^[A-Za-z0-9 .x-]{2,40}$') { throw 'The selected paper size contains unsupported characters. Ask staff to correct the printer settings.' }
    $settings = @(("{0}x" -f $copies),'fit',("paper={0}" -f $paper))
    if ([string]$job.color_mode -eq 'color') { $settings += 'color' } else { $settings += 'monochrome' }
    if ([string]$job.sides -eq 'duplex') { $settings += 'duplexlong' } else { $settings += 'simplex' }
    $settings += 'ignore-pdf-print-settings'
    $settingsText = $settings -join ','
    Write-Info ("Printing '{0}' · {1} copy/copies · {2} · {3} · {4}" -f $job.filename,$copies,$job.color_mode,$job.sides,$paper)
    $printArgs = @('-print-to',[string]$job.local_printer_name,'-print-settings',$settingsText,'-silent',$pdfPath)
    & $sumatra @printArgs
    $exitCode = [int]$LASTEXITCODE
    if ($exitCode -eq 0) {
      Complete-QueuedPrintJob $job 'submitted' '' | Out-Null
      Write-Info 'Windows accepted the PDF print task. Ask the attendant to check the physical pages before marking the order completed.'
    } else {
      $reason = switch ($exitCode) {
        2 { 'The PDF could not be opened or is unsupported.' }
        3 { 'The PDF document does not permit printing.' }
        4 { 'The selected Windows printer does not exist.' }
        5 { 'The Windows printer driver or device reported a print failure.' }
        6 { 'Windows policy blocked this print operation.' }
        default { 'The PDF print engine returned an unexpected error code ' + $exitCode + '.' }
      }
      Complete-QueuedPrintJob $job 'failed' $reason | Out-Null
      Write-Info ('Customer print failed: ' + $reason)
    }
  } catch {
    $message = [string]$_.Exception.Message
    if ($message.Length -gt 650) { $message = $message.Substring(0,650) }
    if ($job -and $job.queue_id) {
      try { Complete-QueuedPrintJob $job 'failed' $message | Out-Null } catch { Write-Info ('Could not update the print task status: ' + $_.Exception.Message) }
    }
    Write-Info ('Customer print queue: ' + $message)
  } finally {
    if ($pdfPath -and (Test-Path -LiteralPath $pdfPath)) { Remove-Item -LiteralPath $pdfPath -Force -ErrorAction SilentlyContinue }
  }
}

try {
  if (-not (Test-Path -LiteralPath $ConfigPath)) { throw 'connection.json is missing. Extract the complete PrintKiosk connector ZIP again.' }
  $script:Config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($field in @('supabaseUrl','supabaseAnonKey','deviceId','agentSecret','shopName')) { if (-not $script:Config.$field) { throw ("The setup is missing {0}. Download a fresh connector from PrintKiosk." -f $field) } }
  if ([string]$script:Config.agentSecret.Length -lt 32) { throw 'The computer pairing key is incomplete. Download a fresh connector.' }
  if ($TestPrinter) {
    $script:Printers = @(Get-InstalledPrinters)
    $physicalPrinters = @($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' })
    $targetIndex = -1
    for ($i = 0; $i -lt $physicalPrinters.Count; $i++) { if ([string]::Equals([string]$physicalPrinters[$i].name, $TestPrinter, [StringComparison]::OrdinalIgnoreCase)) { $targetIndex = $i; break } }
    if ($targetIndex -lt 0) { Show-Printers; throw "No physical printer queue named '$TestPrinter' was found. No heartbeat or customer job was started." }
    Write-Host 'PRINTKIOSK · ISOLATED PHYSICAL PRINTER TEST' -ForegroundColor Cyan
    Write-Host 'This command only sends a local test page. It does not send a Supabase heartbeat or claim a customer job.'
    Send-TestPage ($targetIndex + 1)
    exit 0
  }
  if (-not $script:BackgroundMode) { Clear-Host }
  Write-Info ('PRINTKIOSK ' + $Version + ' · LAPTOP CONNECTOR')
  Write-Info 'This computer is securely linked to your shop.'
  Write-Info ('Business: ' + [string]$script:Config.businessName)
  Write-Info ('Shop: ' + [string]$script:Config.shopName)
  Write-Info ('Computer: ' + [string]$env:COMPUTERNAME)
  Write-Info ('Connector version: ' + $Version)
  Write-Info ('Approved device ID prefix: ' + ([string]$script:Config.deviceId).Substring(0,[Math]::Min(8,([string]$script:Config.deviceId).Length)))
  Write-Info 'Collecting Windows, BIOS/mainboard, CPU, RAM modules, all fixed storage volumes, physical disks, network/DNS, USB/PnP, printer drivers, full queue/port/capability and active queue-job diagnostics...'
  Write-Info 'Starting the secure PrintKiosk heartbeat and checking the shop printer queue...'
  Write-Info 'The connector keeps the pairing secret on this laptop and downloads customer PDFs only when an owner-approved job is queued.'
  Write-Info '------------------------------------------------------'
  $quickOsVersion = [Environment]::OSVersion.Version
  $quickArchitecture = if ([Environment]::Is64BitOperatingSystem) { '64-bit' } else { '32-bit' }
  $quickProductName = ''
  try { $quickProductName = [string](Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop).ProductName } catch { }
  $script:DeviceFacts = @{
    host_name = [string]$env:COMPUTERNAME
    operating_system = if ($quickProductName) { $quickProductName } else { 'Windows' }
    windows_product_name = $quickProductName
    os_version = [string]$quickOsVersion.ToString()
    os_build = [string]$quickOsVersion.Build
    architecture = $quickArchitecture
    powershell_version = [string]$PSVersionTable.PSVersion.ToString()
    powershell_edition = [string]$PSVersionTable.PSEdition
    diagnostics_status = 'collecting'
    diagnostics_started_at = (Get-Date).ToUniversalTime().ToString('o')
    collection_source = 'Windows connector · quick system identity; extended diagnostics continue in background'
  }
  # Report that the approved laptop is alive before any WMI, spooler or PnP scan.
  # The empty queue list is an honest initial snapshot; the full queue inventory
  # is sent by Refresh-Printers as soon as the separate scan completes.
  try {
    Send-Report 'online'
    Write-Info ('INITIAL CONNECTOR HEARTBEAT ACCEPTED BY SUPABASE · {0}' -f (Get-Date).ToString('HH:mm:ss'))
  } catch {
    Write-Info ('Initial connectivity heartbeat failed: ' + $_.Exception.Message)
  }
  Refresh-Printers -FullDiagnostics
  $physicalCount = @($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' }).Count
  if ($physicalCount -eq 0) {
    Write-Info 'No physical printer queue is installed yet. Virtual queues (Fax, XPS and Print to PDF) cannot receive customer jobs.'
    Write-Info 'Install the official printer driver and add the USB or Wi-Fi printer in Windows. PrintKiosk will discover it on the next check.'
    if (-not $script:BackgroundMode) { try { Start-Process 'ms-settings:printers' -ErrorAction Stop } catch { Write-Info 'Open Windows Settings → Bluetooth & devices → Printers & scanners.' } }
  }
  if ($script:BackgroundMode) {
    Write-Info 'Background connector installed. It starts at Windows sign-in and checks printer queues and approved jobs every 20 seconds.'
    while ($true) {
      Complete-FullDiagnosticsCollection
      Process-AgentCommand
      if (((Get-Date) - $script:LastAttempt).TotalSeconds -ge $IntervalSeconds) { Refresh-Printers }
      Start-Sleep -Seconds 1
    }
  } else {
    if (@($script:Printers | Where-Object { -not $_.isVirtual -and $_.queueKind -ne 'virtual' }).Count -gt 0) {
      $choice = Read-Host ('Enter a physical printer number (1-' + $physicalCount + ') to send a test page now, or press Enter to skip')
      if ($choice -match '^\d+$') { Send-TestPage ([int]$choice) } elseif ($choice.Trim()) { Write-Info ('Enter a number from 1 to ' + $physicalCount + ', or press Enter to skip.') }
    }
    Write-Info ''
    Write-Info 'Connector is running in the foreground. Keep this window open while the shop is open.'
    Write-Info 'Commands: list | refresh | test 1 | help | quit. Use physical printer numbers only; virtual queues are blocked.'
    $buffer = ''
    while ($true) {
      Complete-FullDiagnosticsCollection
      Process-AgentCommand
      if (((Get-Date) - $script:LastAttempt).TotalSeconds -ge $IntervalSeconds) { Refresh-Printers }
      if ([Console]::KeyAvailable) {
        $key = [Console]::ReadKey($true)
        if ($key.Key -eq [ConsoleKey]::Enter) {
          Write-Host ''; $command = $buffer.Trim(); $buffer = ''
          if ($command -match '^(q|quit|exit)$') { break }
          elseif ($command -match '^(l|list)$') { try { $script:Printers = @(Get-InstalledPrinters); Show-Printers } catch { Write-Info $_.Exception.Message } }
          elseif ($command -match '^(r|refresh)$') { Refresh-Printers }
          elseif ($command -match '^(t|test)\s+(\d+)$') { Send-TestPage ([int]$Matches[2]) }
          elseif ($command -match '^(help|\?)$') { Write-Info 'list = show detected printers · refresh = check now · test 1 = send a test page · quit = close connector' }
          elseif ($command) { Write-Info 'Command not recognised. Type help.' }
        } elseif ($key.Key -eq [ConsoleKey]::Backspace) {
          if ($buffer.Length -gt 0) { $buffer = $buffer.Substring(0,$buffer.Length-1); Write-Host -NoNewline "`b `b" }
        } elseif (-not [char]::IsControl($key.KeyChar)) { $buffer += $key.KeyChar; Write-Host -NoNewline $key.KeyChar }
      }
      Start-Sleep -Milliseconds 150
    }
    try { Send-Report 'offline' } catch { }
    Write-Info 'Computer connection closed.'
  }
} catch {
  $failureMessage = [string]$_.Exception.Message
  Write-Host ''; Write-Host ('PRINTKIOSK CONNECTION ERROR: ' + $failureMessage) -ForegroundColor Red
  if ($script:Config -and $script:Config.deviceId -and $script:Config.agentSecret -and $script:Config.supabaseUrl) {
    try {
      Send-Report 'error' $failureMessage
      Write-Host 'The dashboard has been updated: this laptop reported a setup error.' -ForegroundColor Yellow
    } catch {
      Write-Host 'The error could not be sent to the dashboard. Check the laptop internet connection.' -ForegroundColor Yellow
    }
  }
  Write-Info 'Check the internet connection and the Windows printer settings.'
  if ($script:DiagnosticsJob) { try { Stop-Job -Job $script:DiagnosticsJob -ErrorAction SilentlyContinue; Remove-Job -Job $script:DiagnosticsJob -Force -ErrorAction SilentlyContinue } catch { } }
  if (-not $script:BackgroundMode) { Read-Host 'Press Enter to close' }
  exit 1
}
