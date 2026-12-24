import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
// Exercise Express and NDJSON without opening a listening port.
export function post(app, url, body, observe = () => {}) {
  return new Promise((resolve, reject) => {
    const bytes = Buffer.from(JSON.stringify(body));
    const socket = Object.assign(new Duplex({ read() {}, write(c, enc, cb) { cb(); } }),
      { remoteAddress: '127.0.0.1', localPort: 3000 });
    const req = Object.assign(new IncomingMessage(socket), { method: 'POST', url,
      headers: { host: '127.0.0.1:3000', 'content-type': 'application/json', 'content-length': String(bytes.length) } });
    req.complete = true;
    req.push(bytes);
    req.push(null);
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    let text = '';
    res.write = chunk => { text += chunk; observe(chunk); return true; };
    const end = res.end.bind(res);
    res.end = chunk => { if (chunk) text += chunk; return end(); };
    res.on('finish', () => res.statusCode === 200 ? resolve(text) : reject(Error(text)));
    app(req, res);
  });
}

