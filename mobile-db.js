(function (global) {
  'use strict';

  const DB_NAME = 'ironpulse_mobile_db_v1';
  const DB_VERSION = 1;
  const MAX_LOCAL_BACKUPS = 10;
  const PBKDF2_ITERS = 120000;
  const AVATAR_PALETTE = ['#00f3ff', '#bc13fe', '#10b981', '#f59e0b', '#ff007f', '#38bdf8'];

  let dbPromise = null;

  function isSupported() {
    return typeof indexedDB !== 'undefined';
  }

  function requestPersistentStorage() {
    try {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        return navigator.storage.persist().catch(() => false);
      }
    } catch (_) {}
    return Promise.resolve(false);
  }

  function openDb() {
    if (!isSupported()) return Promise.reject(new Error('IndexedDB unavailable'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains('states')) {
          db.createObjectStore('states', { keyPath: 'userKey' });
        }
        if (!db.objectStoreNames.contains('backups')) {
          const b = db.createObjectStore('backups', { keyPath: 'id' });
          b.createIndex('byUser', 'userKey', { unique: false });
        }
        if (!db.objectStoreNames.contains('users')) {
          db.createObjectStore('users', { keyPath: 'username' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
    });
    return dbPromise;
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  function idbReq(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
    });
  }

  async function putMeta(key, value) {
    if (!isSupported()) return;
    const db = await openDb();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value, updatedAt: new Date().toISOString() });
    await txDone(tx);
  }

  async function getMeta(key) {
    if (!isSupported()) return null;
    const db = await openDb();
    const tx = db.transaction('meta', 'readonly');
    const row = await idbReq(tx.objectStore('meta').get(key));
    return row ? row.value : null;
  }

  async function readState(userKey) {
    if (!isSupported()) return null;
    try {
      const db = await openDb();
      const tx = db.transaction('states', 'readonly');
      const row = await idbReq(tx.objectStore('states').get(userKey || 'local'));
      return row || null;
    } catch (_) {
      return null;
    }
  }

  async function saveStateWithBackup(userKey, stateObj, opts) {
    if (!isSupported()) return null;
    const key = userKey || 'local';
    const now = new Date();
    const nowIso = now.toISOString();
    const db = await openDb();
    const existing = await readState(key);
    const prevVer = existing && Number(existing.version) ? Number(existing.version) : 0;
    const newVer = prevVer + 1;

    const tx = db.transaction(['states', 'backups'], 'readwrite');
    const stateStore = tx.objectStore('states');
    const bkpStore = tx.objectStore('backups');

    if (opts && opts.createSnapshot && existing && existing.state) {
      const stamp = nowIso.replace(/[:T]/g, '-').slice(0, 19);
      const snapName = `snapshot-${stamp}-v${prevVer}.json`;
      const rawStr = JSON.stringify({ version: prevVer, updatedAt: existing.updatedAt, state: existing.state });
      bkpStore.put({
        id: `${key}::${snapName}`,
        userKey: key,
        name: snapName,
        sizeBytes: rawStr.length,
        createdAt: nowIso,
        state: existing.state,
      });
    }

    stateStore.put({
      userKey: key,
      version: newVer,
      updatedAt: nowIso,
      state: stateObj,
    });
    await txDone(tx);

    if (opts && opts.createSnapshot) {
      await pruneBackups(key);
    }
    return { version: newVer, updatedAt: nowIso };
  }

  async function pruneBackups(userKey) {
    const list = await listBackups(userKey);
    if (list.length <= MAX_LOCAL_BACKUPS) return;
    const db = await openDb();
    const tx = db.transaction('backups', 'readwrite');
    const store = tx.objectStore('backups');
    list.slice(MAX_LOCAL_BACKUPS).forEach((item) => {
      store.delete(`${userKey || 'local'}::${item.name}`);
    });
    await txDone(tx);
  }

  async function listBackups(userKey) {
    if (!isSupported()) return [];
    try {
      const db = await openDb();
      const tx = db.transaction('backups', 'readonly');
      const idx = tx.objectStore('backups').index('byUser');
      const rows = await idbReq(idx.getAll(userKey || 'local'));
      return (rows || [])
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .map((r) => ({ name: r.name, sizeBytes: Number(r.sizeBytes) || 0, createdAt: r.createdAt }));
    } catch (_) {
      return [];
    }
  }

  async function restoreBackup(userKey, snapName) {
    if (!isSupported()) return null;
    const key = userKey || 'local';
    const db = await openDb();
    const tx = db.transaction('backups', 'readonly');
    const row = await idbReq(tx.objectStore('backups').get(`${key}::${snapName}`));
    if (!row || !row.state) return null;
    await saveStateWithBackup(key, row.state, { createSnapshot: true });
    return row.state;
  }

  // --- Client PBKDF2 Multi-User Mode (for Cloud-Free / Offline Phone Storage) ---
  function bytesToHex(arr) {
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  async function pbkdf2Hex(secret, saltHex) {
    const subtle = global.crypto && global.crypto.subtle;
    if (!subtle) throw new Error('Web Crypto API unavailable');
    const salt = saltHex ? hexToBytes(saltHex) : global.crypto.getRandomValues(new Uint8Array(16));
    const keyMat = await subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveBits']);
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
      keyMat,
      256
    );
    return { saltHex: bytesToHex(salt), hashHex: bytesToHex(new Uint8Array(bits)) };
  }

  function makeRecoveryCode() {
    const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const rnd = global.crypto.getRandomValues(new Uint8Array(12));
    const chars = Array.from(rnd, (b) => alpha[b % alpha.length]).join('');
    return `IPGW-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  }

  function normalizeRecCode(code) {
    return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function validateCredential(secret, mode) {
    const pwMode = mode === 'passphrase' ? 'passphrase' : 'pin';
    if (pwMode === 'pin') {
      if (!/^\d{4,12}$/.test(secret)) {
        throw new Error('Passcode must be 4-12 digits (numbers only).');
      }
      return 'pin';
    }
    if (secret.length < 8 || secret.length > 64 || secret !== secret.trim() || !/[a-zA-Z]/.test(secret)) {
      throw new Error('Pro Passphrase must be 8-64 chars with letters & numbers/symbols.');
    }
    return 'passphrase';
  }

  function publicUserShape(row) {
    return {
      id: row.username,
      username: row.username,
      displayName: row.displayName || row.username,
      role: row.role || 'athlete',
      has2fa: false,
      hasRecoveryKey: Boolean(row.recHash),
      avatarColor: row.avatarColor || '#00f3ff',
      pwMode: row.pwMode || 'pin',
      lastLoginAt: row.lastLoginAt || '',
      onDeviceOnly: true,
    };
  }

  async function listLocalUsers() {
    if (!isSupported()) return [];
    const db = await openDb();
    const tx = db.transaction('users', 'readonly');
    const rows = await idbReq(tx.objectStore('users').getAll());
    return (rows || [])
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .map(publicUserShape);
  }

  async function getLocalUserRecord(username) {
    const cleanU = String(username || '').trim().toLowerCase();
    if (!cleanU) return null;
    const db = await openDb();
    const tx = db.transaction('users', 'readonly');
    return (await idbReq(tx.objectStore('users').get(cleanU))) || null;
  }

  async function registerLocalUser(username, displayName, password, pwMode) {
    const cleanU = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(cleanU)) {
      throw new Error('Username must be 3-32 chars (letters, numbers, _, ., -).');
    }
    const mode = validateCredential(password, pwMode);
    const existing = await listLocalUsers();
    if (existing.some((u) => u.username === cleanU)) {
      throw new Error('Username already exists on this device.');
    }
    const pwRes = await pbkdf2Hex(password);
    const recoveryKey = makeRecoveryCode();
    const recRes = await pbkdf2Hex(normalizeRecCode(recoveryKey));
    const role = existing.length === 0 ? 'admin' : 'athlete';
    const avatarColor = AVATAR_PALETTE[existing.length % AVATAR_PALETTE.length];
    const nowIso = new Date().toISOString();
    const rec = {
      username: cleanU,
      displayName: (displayName || cleanU).trim().slice(0, 48) || cleanU,
      role,
      pwMode: mode,
      pwSalt: pwRes.saltHex,
      pwHash: pwRes.hashHex,
      recSalt: recRes.saltHex,
      recHash: recRes.hashHex,
      avatarColor,
      createdAt: nowIso,
      lastLoginAt: nowIso,
    };
    const db = await openDb();
    const tx = db.transaction('users', 'readwrite');
    tx.objectStore('users').put(rec);
    await txDone(tx);
    await putMeta('active_local_user', cleanU);
    return { user: publicUserShape(rec), recoveryKey, accounts: await listLocalUsers() };
  }

  async function loginLocalUser(username, password) {
    const row = await getLocalUserRecord(username);
    if (!row) throw new Error('Invalid username or passcode');
    const cand = await pbkdf2Hex(password, row.pwSalt);
    if (cand.hashHex !== row.pwHash) throw new Error('Invalid username or passcode');
    row.lastLoginAt = new Date().toISOString();
    const db = await openDb();
    const tx = db.transaction('users', 'readwrite');
    tx.objectStore('users').put(row);
    await txDone(tx);
    await putMeta('active_local_user', row.username);
    return { user: publicUserShape(row), accounts: await listLocalUsers() };
  }

  async function changeLocalPassword(username, currentPassword, newPassword, newMode) {
    const row = await getLocalUserRecord(username);
    if (!row) throw new Error('Account not found');
    const cand = await pbkdf2Hex(currentPassword, row.pwSalt);
    if (cand.hashHex !== row.pwHash) throw new Error('Current passcode / passphrase is incorrect');
    const mode = validateCredential(newPassword, newMode || row.pwMode);
    const nextPw = await pbkdf2Hex(newPassword);
    row.pwMode = mode;
    row.pwSalt = nextPw.saltHex;
    row.pwHash = nextPw.hashHex;
    const db = await openDb();
    const tx = db.transaction('users', 'readwrite');
    tx.objectStore('users').put(row);
    await txDone(tx);
    return { pwMode: mode };
  }

  async function recoverLocalUser(username, recoveryKey, newPassword, newMode) {
    const row = await getLocalUserRecord(username);
    if (!row) throw new Error('Username or recovery key is invalid');
    const cand = await pbkdf2Hex(normalizeRecCode(recoveryKey), row.recSalt);
    if (cand.hashHex !== row.recHash) throw new Error('Username or recovery key is invalid');
    const mode = validateCredential(newPassword, newMode || row.pwMode);
    const nextPw = await pbkdf2Hex(newPassword);
    const nextRecPlain = makeRecoveryCode();
    const nextRec = await pbkdf2Hex(normalizeRecCode(nextRecPlain));
    row.pwMode = mode;
    row.pwSalt = nextPw.saltHex;
    row.pwHash = nextPw.hashHex;
    row.recSalt = nextRec.saltHex;
    row.recHash = nextRec.hashHex;
    row.lastLoginAt = new Date().toISOString();
    const db = await openDb();
    const tx = db.transaction('users', 'readwrite');
    tx.objectStore('users').put(row);
    await txDone(tx);
    await putMeta('active_local_user', row.username);
    return { user: publicUserShape(row), recoveryKey: nextRecPlain, accounts: await listLocalUsers() };
  }

  async function getActiveLocalUser() {
    const uname = await getMeta('active_local_user');
    if (!uname) return null;
    const row = await getLocalUserRecord(uname);
    return row ? publicUserShape(row) : null;
  }

  async function logoutLocalUser() {
    await putMeta('active_local_user', '');
  }

  global.IronPulseMobileDB = {
    isSupported,
    requestPersistentStorage,
    readState,
    saveStateWithBackup,
    listBackups,
    restoreBackup,
    listLocalUsers,
    registerLocalUser,
    loginLocalUser,
    changeLocalPassword,
    recoverLocalUser,
    getActiveLocalUser,
    logoutLocalUser,
  };
})(window);
