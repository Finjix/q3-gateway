import nacl from 'tweetnacl';

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

// HTTP LAN pages don't have SubtleCrypto. Use a fresh sender key for each form.
export function encrypt(
  publicKey: string,
  purpose: 'invite' | 'setup' | 'settings',
  data: Record<string, unknown>,
) {
  const recipient = Uint8Array.from(atob(publicKey), (v) => v.charCodeAt(0));
  const pair = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const message = new TextEncoder().encode(JSON.stringify({ ...data, purpose }));
  const box = nacl.box(message, nonce, recipient, pair.secretKey);
  return { sender: encode(pair.publicKey), nonce: encode(nonce), box: encode(box) };
}
