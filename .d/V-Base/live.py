import sys, socket, ssl, time
import http.client
import urllib.request, urllib.error

url = 'https://vbase-api.onrender.com/health/ready'

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE

t0 = time.time()
try:
    with http.client.HTTPSConnection('vbase-api.onrender.com', port=443, timeout=30, context=ctx) as conn:
        conn.request('GET', '/health/ready', headers={'User-Agent':'vbase-deploy-check/1.0'})
        resp = conn.getresponse()
        status = resp.status
        body = resp.read()
        print('status', status)
        print('time', round(time.time()-t0,2))
        print('bytes', len(body))
        print('body', body[:2000].decode('utf-8','replace'))
        if status == 200:
            try:
                import json
                j = json.loads(body)
                print('json', json.dumps(j, indent=2)[:1500])
            except Exception as e:
                print('json_parse_err', e)
except Exception as e:
    print('err', type(e).__name__, repr(e)[:400])
