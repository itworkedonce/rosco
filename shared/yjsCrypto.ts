function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('WebCrypto SubtleCrypto API is not available in this runtime.')
  }
  return subtle
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  const base64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64')
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeBase64Url(encoded: string): Uint8Array {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/')
  const padLen = (4 - (normalized.length % 4)) % 4
  const padded = normalized + '='.repeat(padLen)
  if (typeof atob === 'function') {
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  }
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

export interface EncryptedYjsEnvelope {
  iv: string
  ciphertext: string
}

/** Generate a fresh 256-bit AES-GCM room key for end-to-end encrypted Yjs live sessions. */
export async function generateRoomKey(): Promise<CryptoKey> {
  return getSubtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

/** Export an AES-256-GCM room key to a compact base64url string suitable for URL fragments or room invites. */
export async function exportRoomKey(key: CryptoKey): Promise<string> {
  const raw = await getSubtle().exportKey('raw', key)
  return encodeBase64Url(new Uint8Array(raw))
}

/** Import a base64url-encoded AES-256-GCM room key. */
export async function importRoomKey(encoded: string): Promise<CryptoKey> {
  const bytes = decodeBase64Url(encoded.trim())
  if (bytes.byteLength !== 32) {
    throw new Error(`Invalid AES-256-GCM key length: expected 32 bytes, got ${bytes.byteLength}.`)
  }
  return getSubtle().importKey('raw', toArrayBuffer(bytes), { name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ])
}

/** Encrypt a binary Yjs update using AES-256-GCM with a fresh 96-bit random IV. */
export async function encryptYjsUpdate(key: CryptoKey, update: Uint8Array): Promise<EncryptedYjsEnvelope> {
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(iv)
  const encrypted = await getSubtle().encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(update))
  return {
    iv: encodeBase64Url(iv),
    ciphertext: encodeBase64Url(new Uint8Array(encrypted)),
  }
}

/** Decrypt an AES-256-GCM encrypted Yjs update envelope back into raw Yjs update bytes. */
export async function decryptYjsUpdate(key: CryptoKey, envelope: EncryptedYjsEnvelope): Promise<Uint8Array> {
  const iv = decodeBase64Url(envelope.iv)
  const ciphertext = decodeBase64Url(envelope.ciphertext)
  const decrypted = await getSubtle().decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ciphertext),
  )
  return new Uint8Array(decrypted)
}
