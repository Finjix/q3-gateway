import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createServer as createListener, isIPv4, type Socket } from 'node:net';
import { join } from 'node:path';
import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import forge from 'node-forge';
import { dpapi } from './protection.js';

const day = 86400000;
const pki = forge.pki;
export const caName = 'Q3-Gateway-CA.cer';

function identity(name: string, days: number, bits: number) {
  const pair = generateKeyPairSync('rsa', {
    modulusLength: bits,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const cert = pki.createCertificate();
  cert.serialNumber = '01' + randomBytes(15).toString('hex');
  cert.publicKey = pki.publicKeyFromPem(pair.publicKey);
  cert.validity.notBefore = new Date(Date.now() - 5 * 60000);
  cert.validity.notAfter = new Date(Date.now() + days * day);
  cert.setSubject([{ name: 'commonName', value: name }]);
  return { cert, key: pair.privateKey };
}

function newIssuer() {
  const { cert, key } = identity(
    'Q3 Gateway LAN CA ' + randomBytes(4).toString('hex').toUpperCase(),
    3650,
    3072,
  );
  cert.setIssuer(cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', critical: true, cA: true, pathLenConstraint: 0 },
    { name: 'keyUsage', critical: true, keyCertSign: true, cRLSign: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(pki.privateKeyFromPem(key), forge.md.sha256.create());
  return Buffer.from(JSON.stringify({ cert: pki.certificateToPem(cert), key }));
}

// Keep the signing key out of the client export directory. Never silently replace an existing CA.
function issuer(data: string) {
  const folder = join(data, 'tls');
  const clients = join(data, 'client');
  const file = join(folder, 'issuer.dat');
  const output = join(clients, caName);
  const windows = process.platform === 'win32';
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  mkdirSync(clients, { recursive: true });
  if (!existsSync(file)) {
    if (existsSync(output)) throw Error('缺少签发密钥，请恢复 data/tls/issuer.dat');
    const created = newIssuer();
    writeFileSync(file, windows ? dpapi('Protect', created) : created, { flag: 'wx', mode: 0o600 });
  }
  const saved = readFileSync(file);
  const restored = JSON.parse((windows ? dpapi('Unprotect', saved) : saved).toString('utf8'));
  const ca = new X509Certificate(restored.cert);
  if (!ca.ca || !ca.verify(ca.publicKey) || Date.parse(ca.validTo) < Date.now() + day)
    throw Error('根证书已失效，请更新并重新分发证书');
  if (!existsSync(output)) writeFileSync(output, ca.raw, { flag: 'wx' });
  else if (!ca.raw.equals(readFileSync(output))) throw Error('客户端证书和网关签发密钥不匹配');
  return { ca, signer: pki.privateKeyFromPem(restored.key), root: pki.certificateFromPem(restored.cert) };
}

export function issueCertificate(data: string, host: string) {
  if (!isIPv4(host)) throw Error('HTTPS 需要 IPv4 地址');
  const { ca, signer, root } = issuer(data);
  const { cert, key } = identity(host, 365, 2048);
  cert.setIssuer(root.subject.attributes);
  if (cert.validity.notAfter > root.validity.notAfter) cert.validity.notAfter = root.validity.notAfter;
  cert.setExtensions([
    { name: 'basicConstraints', critical: true, cA: false },
    { name: 'keyUsage', critical: true, digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [{ type: 7, ip: host }] },
    { name: 'subjectKeyIdentifier' },
    { name: 'authorityKeyIdentifier', keyIdentifier: root.generateSubjectKeyIdentifier().getBytes() },
  ]);
  cert.sign(signer, forge.md.sha256.create());
  const pem = pki.certificateToPem(cert);
  const leaf = new X509Certificate(pem);
  if (!leaf.verify(ca.publicKey) || !leaf.checkIP(host)) throw Error('网关证书校验失败');
  return { ca, cert: pem, key, expires: cert.validity.notAfter.getTime() };
}

// Share one port without proxying requests or changing the peer IP. HTTP methods start
// with ASCII letters. A TLS ClientHello starts with the handshake record type (0x16).
export async function startGateway(app: FastifyInstance, data: string, host: string, port: number) {
  const material = issueCertificate(data, host);
  const server = createServer(
    {
      key: material.key,
      cert: material.cert,
      minVersion: 'TLSv1.2',
      requestTimeout: 90000,
    },
    (req, res) => app.routing(req, res),
  );
  const sockets = new Set<Socket>();
  const listener = createListener((socket) => {
    sockets.add(socket);
    const timeout = () => socket.destroy();
    socket.once('error', timeout);
    socket.once('close', () => sockets.delete(socket));
    socket.setTimeout(10000, timeout);
    socket.once('data', (chunk: Buffer) => {
      socket.setTimeout(0);
      socket.off('timeout', timeout);
      socket.pause();
      socket.unshift(chunk);
      if (chunk[0] === 0x16) {
        // TLSSocket reads the buffered ClientHello when taking over this paused socket.
        server.emit('connection', socket);
      } else {
        app.server.emit('connection', socket);
        socket.resume();
      }
    });
  });
  listener.listen(port, host);
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('网关监听失败');
  const url = new URL('https://' + host + ':' + address.port).origin;
  const ca = material.ca;
  let expires = material.expires;
  const renewal = setInterval(() => {
    if (expires > Date.now() + 30 * day) return;
    try {
      const fresh = issueCertificate(data, host);
      if (!ca.raw.equals(fresh.ca.raw)) throw Error('根证书发生变化');
      server.setSecureContext({ cert: fresh.cert, key: fresh.key, minVersion: 'TLSv1.2' });
      expires = fresh.expires;
    } catch {
      console.error('HTTPS 证书续签失败，请检查 data/tls 和根证书有效期');
    }
  }, day);
  renewal.unref();
  return {
    url,
    webUrl: new URL('http://' + host + ':' + address.port).origin,
    ca,
    close() {
      clearInterval(renewal);
      return new Promise<void>((resolve) => {
        // The TCP listener owns the sockets, including incomplete TLS handshakes
        // and idle connections that the unbound HTTP parsers may not track.
        const drain = setTimeout(() => {
          for (const socket of sockets) socket.destroy();
        }, 1500);
        drain.unref();
        listener.close(() => {
          clearTimeout(drain);
          resolve();
        });
        server.closeIdleConnections();
        app.server.closeIdleConnections();
      });
    },
  };
}
