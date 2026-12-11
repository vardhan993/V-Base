import sys, socket, ssl, time, http.client, json
url_hostname = 'vbase-api.onrender.com'
url_path = '/health/ready'

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE

t0 = time.time()
try:
    conn = http.client.HTTPSConnection(url_hostname, port=443, timeout=30, context=ctx)
    conn.request('GET', url_path, headers={'User-Agent':'vbase-deploy-check/1.0'})
    resp = conn.getresponse()
    status = resp.status
    body = resp.read()
    conn.close()
    print('status', status)
    print('time', round(time.time()-t0,2))
    print('bytes', len(body))
    print('body', body[:2000].decode('utf-8','replace'))
    if status == 200:
        try:
            j = json.loads(body)
            print('json', json.dumps(j, indent=2)[:1500])
        except Exception as e:
            print('json_parse_err', e)
except Exception as e:
    print('err', type(e).__name__, repr(e)[:400])
