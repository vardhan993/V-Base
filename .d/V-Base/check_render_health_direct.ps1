[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13;
$url = 'https://vbase-api.onrender.com/health/ready';
$t = [System.Diagnostics.Stopwatch]::StartNew();
try {
    $r = [System.Net.WebRequest]::CreateHttp($url);
    $r.Timeout = [int]::MaxValue;
    $r.ReadWriteTimeout = [int]::MaxValue;
    $r.UserAgent = 'vbase-deploy-check/1.0';
    $resp = $r.GetResponse();
    $body = [char[]]::new() -join '';
    $sr = $resp.GetResponseStream();
    $buf = New-Object byte[] 65536;
    $tot = 0;
    $sw = New-Object System.Diagnostics.Stopwatch;
    $sw.Start();
    while ($sw.ElapsedMilliseconds -lt 90000 -and ($read = $sr.Read($buf, 0, $buf.Length)) -gt 0) {
        $tot += $read;
        $body += [System.Text.Encoding]::UTF8.GetString($buf, 0, $read);
    }
    $sw.Stop();
    Write-Output ("status={0} time={1} bytes={2}" -f $resp.StatusCode, [math]::Round($t.Elapsed.TotalSeconds,2), $tot);
    Write-Output $body.Substring(0, [Math]::Min(2000, $body.Length));
}
catch {
    $inner = if ($null -ne $_.Exception.InnerException) { ' inner: ' + $_.Exception.InnerException.Message } else { '' };
    Write-Output ("error={0} detail={1}" -f $_.Exception.GetType().FullName, ($_.Exception.Message + $inner));
}
