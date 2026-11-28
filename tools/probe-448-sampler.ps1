# Probe for #448 only: once a second, the machine's CPU use and the four busiest processes.
param([string]$Out)
$cores = [Environment]::ProcessorCount
$previous = @{}
while ($true) {
  $now = [DateTime]::UtcNow
  $rows = foreach ($process in Get-Process) {
    try { $cpu = $process.TotalProcessorTime.TotalMilliseconds } catch { continue }
    $key = "$($process.Id)"
    $delta = if ($previous.ContainsKey($key)) { $cpu - $previous[$key] } else { 0 }
    $previous[$key] = $cpu
    [pscustomobject]@{ Name = $process.ProcessName; Delta = $delta }
  }
  $total = ($rows | Measure-Object Delta -Sum).Sum
  $top = $rows | Sort-Object Delta -Descending | Select-Object -First 4
  $line = "$($now.ToString('HH:mm:ss.f')) total=$([int]($total / 10 / $cores))% " + (($top | ForEach-Object { "$($_.Name)=$([int]($_.Delta / 10))" }) -join ' ')
  Add-Content -LiteralPath $Out -Value $line
  Start-Sleep -Milliseconds 1000
}
