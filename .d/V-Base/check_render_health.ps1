[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13

$url = 'https://vbase-api.onrender.com/health/ready'
$cli = New-Object System.Net.Http.HttpClient
$cli.Timeout = [TimeSpan]::FromSeconds(90)
$cli.DefaultRequestHeaders.UserAgent.ParseAdd('vbase-deploy-check/1.0')

$t = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $resp = $cli.GetAsync($url).GetAwaiter().GetResult()
    $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    Write-Output "status=$($resp.StatusCode) time=$([math]::Round($t.Elapsed.TotalSeconds,2)) bytes=$($body.Length)"
    Write-Output $body.Substring(0,[Math]::Min(2000,$body.Length))
}
catch {
    $detail = $_.Exception.Message
    if ($null -ne $_.Exception.InnerException) { $detail += ' inner: ' + $_.Exception.InnerException.Message }
    Write-Output ('error={0} detail={1}' -f $_.Exception.GetType().FullName, $detail)
}
