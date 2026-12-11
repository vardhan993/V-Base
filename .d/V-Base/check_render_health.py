import time, json, sys
import urllib.request, urllib.error, ssl

URL = 'https://vbase-api.onrender.com/health/ready'
ctx = ssl.create_default_context()
ctx.check_hostname = False

def hit():
    req = urllib.request.Request(URL, headers={'User-Agent':'vbase-deploy-check/1.0'})
    try:
        t0 = time.time()
        # pythoncore's urllib read behavior here is what we're trying to probe;
        # we give the connect+first-response a long wait and read with a short per-call read timeout loop.
        r = urllib.request.urlopen(req, timeout=20, context=ctx)
        body = r.read()
        return r.status, time.time()-t0, body.decode('utf-8','replace')
    except urllib.error.HTTPError as e:
        return e.code, time.time()-t0, e.read().decode('utf-8','replace')
    except Exception as e:
        return None, time.time()-t0, repr(e)

for i in range(4):
    t0 = time.time()
    code, elapsed, body = hit()
    print(f'attempt {i} status={code!r} elapsed={elapsed:.2f}s')
    print(body[:1500])
    if code == 200:
        try:
            j = json.loads(body)
            print('READY json:', json.dumps(j, indent=2)[:1200])
            sys.exit(0)
        except Exception:
            print('READY raw body:', body[:1500])
            sys.exit(0)
    if elapsed > 15:
        print('connection timed out after', elapsed, 'seconds; render likely still cold or unavailable')
    time.sleep(10)

print('NOT READY after retries. Last body:', body[:1500])
