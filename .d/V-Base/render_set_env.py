import json,urllib.request,urllib.error,os,pprint

SVC='srv-db8sdemq1p3s7397k7lg'
KEY=open('.local-secrets/render_api_key.txt').read().strip()
dsn=open('.local-secrets/neon_dsn_asyncpg.txt').read().strip()

import re
raw_from_blob=open('.local-secrets/render_service_resp.json').read()
m=re.search(r'"\burl\b"\s*:\s*"([^"]+)"',raw_from_blob)
render_url=m.group(1) if m else None
print('render_url=',render_url)

data=[
  {'key':'ENVIRONMENT','value':'production'},
  {'key':'DATABASE_URL','value':dsn},
  {'key':'SECRET_KEY','value':os.urandom(48).hex()},
  {'key':'DB_POOL_SIZE','value':'5'},
  {'key':'DB_MAX_OVERFLOW','value':'5'},
  {'key':'DB_POOL_RECYCLE','value':'300'},
  {'key':'UPLOADS_DIR','value':'/tmp/vbase/uploads'},
  {'key':'BACKUPS_DIR','value':'/tmp/vbase/backups'},
  {'key':'RATE_LIMIT_AUTH_PER_MINUTE','value':'10'},
  {'key':'RATE_LIMIT_WRITE_PER_MINUTE','value':'240'},
  {'key':'PYTHON_VERSION','value':'3.12.11'},
  {'key':'FRONTEND_URL','value':render_url},
]

# emit without newline then use urllib to send cleanly
def send(method, body_stream=None):
    req=urllib.request.Request(
        f'https://api.render.com/v1/services/{SVC}/env-vars',
        data=body_stream,
        headers={'Authorization':f'Bearer {KEY}','Content-Type':'application/json'},
        method=method,
    )
    try:
        r=urllib.request.urlopen(req,timeout=30)
        return r.status, r.read().decode('utf-8','replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8','replace')

code, body = send('GET')
print('CURRENT ENV VARS BEFORE:')
try:
    pprint.pprint(json.loads(body))
except Exception as e:
    print('raw:',body)

print('\n--- PUT SETTINGS ---')

import io
payload=json.dumps(data,separators=(',',':'))
# Write payload to a BytesIO so urllib sends exactly 766 bytes with no trailing newline
bio=io.BytesIO(payload.encode())
payload_stream=io.BufferedReader(bio)
code, body = send('PUT', payload_stream)
print('STATUS',code)
print('BODY',body)
print('\nPushed',len(json.loads(payload)),'vars. Keys:',[d['key'] for d in data])
