(function (global) {
  'use strict';

  const ITERATIONS = 600000;
  const TE = new TextEncoder();
  const TD = new TextDecoder();

  function isSupported() {
    return Boolean(global.crypto && global.crypto.subtle && typeof global.crypto.getRandomValues === 'function');
  }

  function toB64(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < arr.length; i += chunk) {
      bin += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function fromB64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function isEncryptedEnvelope(obj) {
    return Boolean(
      obj &&
        typeof obj === 'object' &&
        obj.encryptedVault === true &&
        obj.cipher === 'AES-256-GCM' &&
        typeof obj.saltB64 === 'string' &&
        typeof obj.ivB64 === 'string' &&
        typeof obj.dataB64 === 'string'
    );
  }

  async function deriveAesKey(passphrase, saltBytes, iterations) {
    const baseKey = await global.crypto.subtle.importKey(
      'raw',
      TE.encode(String(passphrase)),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return global.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations: iterations || ITERATIONS,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptObject(plainObj, passphrase) {
    if (!isSupported()) {
      throw new Error('Web Crypto API requires HTTPS or localhost.');
    }
    const cleanPass = String(passphrase || '');
    if (cleanPass.length < 4) {
      throw new Error('Passphrase must be at least 4 characters.');
    }
    const salt = global.crypto.getRandomValues(new Uint8Array(16));
    const iv = global.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(cleanPass, salt, ITERATIONS);
    const rawBytes = TE.encode(JSON.stringify(plainObj));
    const cipherBuf = await global.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      rawBytes
    );
    return {
      encryptedVault: true,
      cipher: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA256',
      iterations: ITERATIONS,
      saltB64: toB64(salt),
      ivB64: toB64(iv),
      dataB64: toB64(new Uint8Array(cipherBuf)),
    };
  }

  async function decryptObject(envelope, passphrase) {
    if (!isSupported()) {
      throw new Error('Web Crypto API requires HTTPS or localhost.');
    }
    if (!isEncryptedEnvelope(envelope)) {
      throw new Error('Payload is not a valid AES-256-GCM vault envelope.');
    }
    const salt = fromB64(envelope.saltB64);
    const iv = fromB64(envelope.ivB64);
    const cipherBytes = fromB64(envelope.dataB64);
    const key = await deriveAesKey(String(passphrase || ''), salt, Number(envelope.iterations) || ITERATIONS);
    const plainBuf = await global.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      cipherBytes
    );
    return JSON.parse(TD.decode(plainBuf));
  }

  global.GymVault = {
    isSupported,
    isEncryptedEnvelope,
    encryptObject,
    decryptObject,
  };
})(window);
