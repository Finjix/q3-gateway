import nacl from 'tweetnacl';

const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) => Uint8Array.from(atob(text), (v) => v.charCodeAt(0));

// HTTP LAN pages don't have SubtleCrypto. Use a fresh sender key for each form.
export function encrypt(
  publicKey: string,
  purpose: 'invite' | 'setup' | 'settings',
  data: Record<string, unknown>,
) {
  return request(publicKey, purpose, data).packet;
}

function request(publicKey: string, purpose: string, data: Record<string, unknown>) {
  const recipient = decode(publicKey);
  const pair = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const message = new TextEncoder().encode(JSON.stringify({ ...data, purpose }));
  const box = nacl.box(message, nonce, recipient, pair.secretKey);
  const packet = { sender: encode(pair.publicKey), nonce: encode(nonce), box: encode(box) };
  return { packet, recipient, pair };
}

export function revealRequest(publicKey: string, version: number, field: 'upstreamKey' | 'inviteCode') {
  return readable(request(publicKey, 'reveal', { version, field }));
}

export function keyRevealRequest(publicKey: string, id: number) {
  return readable(request(publicKey, 'revealKey', { id }));
}

function readable({ packet, recipient, pair }: ReturnType<typeof request>) {
  return {
    packet,
    read(response: Record<string, string>): string {
      const bytes = nacl.box.open(decode(response.box), decode(response.nonce), recipient, pair.secretKey);
      if (!bytes) throw Error('无法读取当前值，请刷新后重试');
      const { value } = JSON.parse(new TextDecoder().decode(bytes));
      if (typeof value !== 'string') throw Error('当前值无效');
      return value;
    },
  };
}
