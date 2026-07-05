import sodium from "libsodium-wrappers";

const MASTER_KEY_BYTES = 32;

function loadMasterKey(): Uint8Array {
  const raw = process.env.MASTER_KEY;
  if (!raw) {
    throw new Error("MASTER_KEY environment variable is not set");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== MASTER_KEY_BYTES) {
    throw new Error(
      `MASTER_KEY must decode to exactly ${MASTER_KEY_BYTES} bytes of base64`
    );
  }
  return new Uint8Array(key);
}

/**
 * Encrypts a secret with libsodium crypto_secretbox (XSalsa20-Poly1305).
 * Output format: base64(nonce || ciphertext).
 */
export async function encryptSecret(plaintext: string): Promise<string> {
  await sodium.ready;
  const key = loadMasterKey();
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
  const ciphertext = sodium.crypto_secretbox_easy(
    sodium.from_string(plaintext),
    nonce,
    key
  );
  const combined = new Uint8Array(nonce.length + ciphertext.length);
  combined.set(nonce);
  combined.set(ciphertext, nonce.length);
  return Buffer.from(combined).toString("base64");
}

/**
 * Decrypts a payload produced by encryptSecret. Throws on tampering,
 * wrong key, or malformed input. Error messages never include key
 * material or payload contents.
 */
export async function decryptSecret(encoded: string): Promise<string> {
  await sodium.ready;
  const key = loadMasterKey();
  const combined = new Uint8Array(Buffer.from(encoded, "base64"));
  const minimumLength =
    sodium.crypto_secretbox_NONCEBYTES + sodium.crypto_secretbox_MACBYTES;
  if (combined.length < minimumLength) {
    throw new Error("Encrypted payload is malformed");
  }
  const nonce = combined.slice(0, sodium.crypto_secretbox_NONCEBYTES);
  const ciphertext = combined.slice(sodium.crypto_secretbox_NONCEBYTES);
  let plaintext: Uint8Array;
  try {
    plaintext = sodium.crypto_secretbox_open_easy(ciphertext, nonce, key);
  } catch {
    throw new Error("Decryption failed: wrong key or tampered payload");
  }
  return sodium.to_string(plaintext);
}
