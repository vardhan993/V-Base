import socket, ssl, time

t=time.time()
ctx=ssl.create_default_context()
ctx.check_hostname=False
ctx.verify_mode=ssl.CERT_NONE
s=socket.socket()
s.settimeout(12)
ss=ssl.wrap_socket(s,server_hostname='vbase-api.onrender.com',context=ctx)
print('connecting...')
ss.connect(('vbase-api.onrender.com',443))
print('connected',round(time.time()-t,2))
req=b'GET /health/ready HTTP/1.1\r\nHost: vbase-api.onrender.com\r\nUser-Agent: vbase-deploy-check/1.0\r\nAccept: application/json\r\nConnection: close\r\n\r\n'
ss.sendall(req)
head=b''
t2=time.time()
while True:
    try:
        chunk=ss.recv(1024)
        if not chunk: break
        head+=chunk
        if b'\r\n\r\n' in head: break
    except Exception as e:
        print('recv err',type(e).__name__,repr(e)[:200])
        break
print('head read took',round(time.time()-t2,2),'bytes',len(head))
print(head.decode('utf-8','replace')[:1500])
ss.close()
