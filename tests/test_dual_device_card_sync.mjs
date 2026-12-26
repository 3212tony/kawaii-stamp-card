import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
const swJs = fs.readFileSync(path.join(repoRoot, 'sw.js'), 'utf8');

function extractBraceBlock(source, startMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing marker in index.html: ${startMarker}`);
  let searchFrom = start + startMarker.length;
  // For function declarations like `function foo(a, opts = {}) {`, skip parameter list parens first
  if (startMarker.endsWith('(')) {
    let pDepth = 1;
    while (searchFrom < source.length && pDepth > 0) {
      if (source[searchFrom] === '(') pDepth++;
      else if (source[searchFrom] === ')') pDepth--;
      searchFrom++;
    }
  }
  const openIdx = source.indexOf('{', searchFrom);
  assert.notEqual(openIdx, -1, `Missing '{' after marker: ${startMarker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  // Stack tracks template literal nesting: each entry is the brace depth of its `${...}` expression
  const tplExprDepths = [];
  let inTemplate = false;
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '$' && next === '{') {
        tplExprDepths.push(depth);
        depth++;
        inTemplate = false;
        i++;
        continue;
      }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (tplExprDepths.length > 0 && depth === tplExprDepths[tplExprDepths.length - 1]) {
        tplExprDepths.pop();
        inTemplate = true;
        continue;
      }
      if (depth === 0) {
        let end = i + 1;
        if (source.slice(end, end + 4) === ')();') end += 4;
        else if (source[end] === ';') end += 1;
        return source.slice(start, end);
      }
    }
  }
  throw new Error(`Unbalanced braces for marker: ${startMarker}`);
}

function extractLine(source, pattern) {
  const m = source.match(pattern);
  assert.ok(m, `Missing line matching: ${pattern}`);
  return m[0];
}

function createMockLocalStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
    _dump: () => Object.fromEntries(map.entries())
  };
}

function createMockIndexedDB(backingStore = new Map(), delayMs = 8) {
  return {
    _backingStore: backingStore,
    open() {
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        transaction() {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              return {
                get(key) {
                  const r = { result: undefined, onsuccess: null, onerror: null };
                  setTimeout(() => {
                    const raw = backingStore.get(key);
                    r.result = raw === undefined ? undefined : JSON.parse(raw);
                    r.onsuccess?.();
                    tx.oncomplete?.();
                  }, delayMs);
                  return r;
                },
                put(val, key) {
                  setTimeout(() => {
                    backingStore.set(key, JSON.stringify(val));
                    tx.oncomplete?.();
                  }, delayMs);
                },
                delete(key) {
                  setTimeout(() => {
                    backingStore.delete(key);
                    tx.oncomplete?.();
                  }, delayMs);
                }
              };
            }
          };
          return tx;
        }
      };
      setTimeout(() => {
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 1);
      return req;
    }
  };
}

function createSharedCloud() {
  const docs = new Map();
  const makeKey = (parts) => parts.join('/');
  return {
    _docs: docs,
    createClient(uid) {
      return {
        uid,
        fb: {
          db: {},
          appId: 'test-app',
          doc: (_db, ...parts) => makeKey(parts),
          async getDoc(ref) {
            const raw = docs.get(ref);
            return {
              exists: () => raw !== undefined,
              data: () => (raw === undefined ? undefined : JSON.parse(raw))
            };
          },
          async setDoc(ref, val) {
            docs.set(ref, JSON.stringify(val));
          },
          onSnapshot: () => () => {}
        }
      };
    }
  };
}

function createDeviceSandbox({ uid, cloud, idbBacking = new Map(), localStorageMock = createMockLocalStorage(), hash = '', delayMs = 8, standalone = true }) {
  const storagePersistCalls = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const toasts = [];
  const screens = [];
  const client = cloud.createClient(uid);

  const locationObj = {
    protocol: 'https:',
    origin: 'https://kawaii.example.com',
    pathname: '/',
    href: `https://kawaii.example.com/${hash}`,
    hash,
    search: ''
  };

  const sandbox = {
    console,
    TextEncoder,
    TextDecoder,
    URLSearchParams,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Uint8Array,
    Map,
    Set,
    Promise,
    localStorage: localStorageMock,
    indexedDB: createMockIndexedDB(idbBacking, delayMs),
    memStore: new Map(),
    document: {
      cookie: '',
      visibilityState: 'visible',
      getElementById: () => null,
      addEventListener: (ev, fn) => { (docListeners.get(ev) || docListeners.set(ev, []).get(ev)).push(fn); }
    },
    history: {
      replaceState: (_s, _t, url) => {
        const idx = String(url).indexOf('#');
        locationObj.hash = idx >= 0 ? String(url).slice(idx) : '';
        locationObj.href = `https://kawaii.example.com${url}`;
      }
    },
    location: locationObj,
    navigator: {
      userAgent: 'TestBrowser',
      standalone,
      storage: {
        persisted: async () => false,
        persist: async () => { storagePersistCalls.push(Date.now()); return true; }
      }
    },
    matchMedia: () => ({ matches: standalone }),
    addEventListener: (ev, fn) => { (winListeners.get(ev) || winListeners.set(ev, []).get(ev)).push(fn); },
    // Minimal UI/config stubs required by extracted real helpers
    THEMES: { cat: { id: 'cat', name: '麻糬橘貓', emoji: '🐱', quotes: [] }, bear: { id: 'bear', name: '奶茶小熊', emoji: '🧸', quotes: [] } },
    DEFAULT_REWARDS: [{ id: 'r_1', emoji: '🍰', title: '甜點一份', cost: 5, desc: '' }],
    DEFAULT_SCRATCH_PRIZES: ['抱抱一次'],
    DEFAULT_WHEEL_OPTIONS: ['拉麵', '壽司'],
    CUSTOM_SLOT_PRESETS: { top: { slot: 'hat' } },
    MOOD_PRESETS: [{ id: 'happy' }],
    syncNewAchievements: () => {},
    showToast: (msg, type) => toasts.push({ msg, type }),
    applyTheme: () => {},
    subscribeToCard: () => {},
    openMainScreen: () => screens.push('main'),
    renderWelcomeScreen: () => screens.push('welcome'),
    attemptBindByCode: async () => false,
    initCloudEngine: async () => true,
    initSwipe: () => {}
  };
  sandbox.window = sandbox;

  const snippet = [
    extractBraceBlock(html, 'const STORAGE_KEYS ='),
    extractLine(html, /const VALID_SLOTS = \[[^\]]+\];/),
    extractLine(html, /const B32 = '[^']+';/),
    extractBraceBlock(html, 'function readCookieJson('),
    extractBraceBlock(html, 'function writeCookieJson('),
    extractBraceBlock(html, 'const safeStorage ='),
    extractBraceBlock(html, 'const idbStore ='),
    extractBraceBlock(html, 'async function requestPersistentStorageIfPWA('),
    extractBraceBlock(html, 'async function hydrateStorageFromIDB('),
    extractLine(html, /const cloneObj = .*?;/),
    extractLine(html, /const randId = .*?;/),
    extractBraceBlock(html, 'const getTodayKey ='),
    extractBraceBlock(html, 'const isStandalonePWA ='),
    extractBraceBlock(html, 'function utf8ToBase32('),
    extractBraceBlock(html, 'function base32ToUtf8('),
    extractBraceBlock(html, 'function utf8ToB64Url('),
    extractBraceBlock(html, 'function b64UrlToUtf8('),
    extractBraceBlock(html, 'function computeSig('),
    extractBraceBlock(html, 'function timingSafeEqualStr('),
    extractBraceBlock(html, 'function computePinHash('),
    extractBraceBlock(html, 'function getOrComputePinHash('),
    extractBraceBlock(html, 'function verifyCardPin('),
    extractBraceBlock(html, 'const generateSignedStampCode ='),
    extractBraceBlock(html, 'function verifySignedStampCode('),
    extractBraceBlock(html, 'const state ='),
    extractBraceBlock(html, 'function sanitizeForCloud('),
    extractBraceBlock(html, 'function syncUrlCardHash('),
    extractLine(html, /const getLocalCardsMap = .*?;/),
    'let idbCardWriteChain = Promise.resolve();',
    'let swipeInited = false;',
    extractBraceBlock(html, 'function saveLocalCard('),
    extractBraceBlock(html, 'function flushDurabilityState('),
    extractBraceBlock(html, 'async function loadCloudBindingIfMissing('),
    extractBraceBlock(html, 'async function saveDeviceBinding('),
    extractBraceBlock(html, 'async function persistCard('),
    extractBraceBlock(html, 'async function fetchCardById('),
    extractBraceBlock(html, 'function normalizeCard('),
    extractBraceBlock(html, 'function getValidLiveBaseUrl('),
    extractBraceBlock(html, 'function buildCompactCardPayload('),
    extractBraceBlock(html, 'function buildInviteCode('),
    extractBraceBlock(html, 'function buildShareLink('),
    extractBraceBlock(html, 'async function bootstrapApp(')
  ].join('\n\n');

  const ctx = vm.createContext(sandbox);
  const exportsSnippet = `
    globalThis.__api = {
      state,
      idbStore,
      safeStorage,
      cloneObj,
      b64UrlToUtf8,
      utf8ToB64Url,
      computePinHash,
      getOrComputePinHash,
      verifyCardPin,
      generateSignedStampCode,
      verifySignedStampCode,
      saveLocalCard,
      flushDurabilityState,
      saveDeviceBinding,
      persistCard,
      fetchCardById,
      normalizeCard,
      buildCompactCardPayload,
      buildInviteCode,
      buildShareLink,
      hydrateStorageFromIDB,
      bootstrapApp
    };
  `;
  vm.runInContext(snippet + '\n' + exportsSnippet, ctx, { filename: 'extracted-from-index.js' });
  const api = sandbox.__api || vm.runInContext('__api', ctx);

  // Attach cloud engine mock
  api.state.cloudReady = true;
  api.state.user = { uid: client.uid };
  api.state.fb = client.fb;

  return {
    ctx,
    sandbox: api,
    state: api.state,
    localStorageMock,
    idbBacking,
    storagePersistCalls,
    toasts,
    screens,
    parseInviteCode(code) {
      const m = String(code).match(/CARD_([A-Za-z0-9_-]+)/);
      assert.ok(m, 'Expected CARD_ prefix');
      return JSON.parse(api.b64UrlToUtf8(m[1]));
    }
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${passed}. ${name}`);
}

const sharedCloud = createSharedCloud();

// 1) SW v7 + no-cache checks
await test('sw.js uses v7 cache and fetch(req, { cache: "no-cache" })', async () => {
  assert.match(swJs, /const\s+CACHE_NAME\s*=\s*'kawaii-stamp-card-v7';/);
  assert.match(swJs, /fetch\(req,\s*\{\s*cache:\s*'no-cache'\s*\}\)/);
  assert.match(html, /swReg\?\.update\?\.?\(\)/);
  assert.match(html, /集點卡已更新新版，點此刷新（點數已保存）/);
  assert.match(html, /pagehide/);
  assert.match(html, /visibilitychange/);
});

// Shared state across dual-device scenarios
const devAIdb = new Map();
const devBIdb = new Map();
const devA = createDeviceSandbox({ uid: 'creator-a', cloud: sharedCloud, idbBacking: devAIdb });
const devB = createDeviceSandbox({ uid: 'holder-b', cloud: sharedCloud, idbBacking: devBIdb });

let inviteCode = '';
let cardId = '';
let stampCode = '';

// 2) Device A creates card with custom PIN 2580 -> CARD_ invite code hides plaintext PIN & key "p"
await test('Device A creates card (PIN 2580) -> CARD_ & cloud payload strip plaintext PIN', async () => {
  const cardA = devA.sandbox.normalizeCard({
    cardId: 'MING99',
    secretSalt: 'SALT8888',
    title: '明寶貝專屬集點卡',
    holderName: '寶貝',
    theme: 'cat',
    slotsPerCard: 10,
    pin: '2580'
  });
  await devA.sandbox.persistCard(cardA);
  await devA.sandbox.saveDeviceBinding({ cardId: cardA.cardId, role: 'creator', managedCards: [cardA.cardId] });

  cardId = cardA.cardId;
  inviteCode = devA.sandbox.buildInviteCode(devA.state.card);

  const decoded = devA.parseInviteCode(inviteCode);
  assert.equal(Object.prototype.hasOwnProperty.call(decoded, 'p'), false, 'CARD_ payload must not contain key "p"');
  assert.ok(typeof decoded.ph === 'string' && decoded.ph.length >= 6, 'CARD_ payload must contain hashed "ph"');
  assert.equal(JSON.stringify(decoded).includes('2580'), false, 'CARD_ decoded JSON must not contain plaintext "2580"');

  const cloudRef = 'artifacts/test-app/public/data/stamp_cards/MING99';
  const cloudDoc = JSON.parse(sharedCloud._docs.get(cloudRef));
  assert.equal(Object.prototype.hasOwnProperty.call(cloudDoc, 'pin'), false, 'Cloud doc must not contain plaintext pin');
  assert.equal(cloudDoc.pinHash, decoded.ph, 'Cloud doc pinHash must match CARD_ ph');
});

// 3) Device B binds via CARD_ code and verifies PIN
await test('Device B binds via CARD_ code and verifies PIN 2580 vs 0000', async () => {
  const cfg = devB.parseInviteCode(inviteCode);
  const cardB = devB.sandbox.normalizeCard({
    cardId: cfg.id,
    secretSalt: cfg.s,
    title: cfg.t,
    holderName: cfg.h,
    theme: cfg.th,
    slotsPerCard: cfg.sl,
    pinHash: cfg.ph,
    pin: cfg.p
  });
  await devB.sandbox.saveLocalCard(cardB);
  await devB.sandbox.saveDeviceBinding({ cardId: cardB.cardId, role: 'holder', managedCards: [] });
  devB.state.card = cardB;

  assert.equal(devB.sandbox.verifyCardPin(cardB, '2580'), true);
  assert.equal(devB.sandbox.verifyCardPin(cardB, '0000'), false);
  assert.equal(devB.sandbox.verifyCardPin(cardB, '258'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cardB, 'pin'), false);
});

// 4) Device A generates K3- signed stamp code -> Device B redeems -> replay rejected
await test('K3- signed stamp code redeemed on Device B and replay rejected', async () => {
  stampCode = devA.sandbox.generateSignedStampCode(devA.state.card, 2, '今天超乖');
  assert.ok(stampCode.startsWith('K3-'));

  const first = devB.sandbox.verifySignedStampCode(devB.state.card, stampCode);
  assert.equal(first.ok, true);
  assert.equal(first.points, 2);

  const updated = devB.sandbox.cloneObj(devB.state.card);
  updated.availablePoints += first.points;
  updated.totalEarned += first.points;
  updated.currentStamps.push({ note: first.note, at: Date.now() });
  updated.usedCodes.push(first.nonce);
  await devB.sandbox.persistCard(updated);

  const replay = devB.sandbox.verifySignedStampCode(devB.state.card, stampCode);
  assert.equal(replay.ok, false);
  assert.match(replay.error, /領取過/);

  // Concurrent rapid saveLocalCard queue preserves latest stamp count
  const c1 = devB.sandbox.cloneObj(devB.state.card);
  c1.availablePoints = 3; c1.updatedAt = Date.now() + 1;
  const c2 = devB.sandbox.cloneObj(devB.state.card);
  c2.availablePoints = 4; c2.updatedAt = Date.now() + 2;
  const c3 = devB.sandbox.cloneObj(devB.state.card);
  c3.availablePoints = 5; c3.totalEarned = 5; c3.updatedAt = Date.now() + 3;
  const p1 = devB.sandbox.saveLocalCard(c1);
  const p2 = devB.sandbox.saveLocalCard(c2);
  const p3 = devB.sandbox.saveLocalCard(c3);
  await Promise.all([p1, p2, p3]);
  const idbSaved = JSON.parse(devBIdb.get('kawaii_stamp_v3_cards'));
  assert.equal(idbSaved[cardId].availablePoints, 5);

  // Persist final state to cloud for Device A sync check
  await devB.sandbox.persistCard(c3);
});

// 5) Scratch-card / voucher redeemed on Device B with PIN check -> synced to Device A
await test('Voucher redeemed on Device B enforces PIN 2580 and syncs to Device A', async () => {
  const bCard = devB.sandbox.cloneObj(devB.state.card);
  bCard.vouchers.unshift({
    id: 'S-SCRATCH1',
    rewardTitle: '免做家事券',
    rewardEmoji: '🎟️',
    cost: 0,
    source: 'scratch',
    redeemedAt: Date.now(),
    status: 'pending',
    verifiedAt: null
  });
  await devB.sandbox.persistCard(bCard);

  assert.equal(devB.sandbox.verifyCardPin(devB.state.card, '0000'), false, 'Wrong PIN must fail');
  assert.equal(devB.sandbox.verifyCardPin(devB.state.card, '2580'), true, 'Correct PIN must pass');

  const verifiedB = devB.sandbox.cloneObj(devB.state.card);
  verifiedB.vouchers[0].status = 'used';
  verifiedB.vouchers[0].verifiedAt = Date.now();
  await devB.sandbox.persistCard(verifiedB);

  const fetchedA = await devA.sandbox.fetchCardById(cardId);
  assert.equal(fetchedA.vouchers.length, 1);
  assert.equal(fetchedA.vouchers[0].id, 'S-SCRATCH1');
  assert.equal(fetchedA.vouchers[0].status, 'used');
});

// 6) Wipe Device B's localStorage & URL hash -> cold restart recovers from async IDB
await test('Cold restart after wiping localStorage & URL hash recovers from IndexedDB', async () => {
  // Offline recovery test (cloud disabled) with BINDING present in IDB
  const devBReloaded = createDeviceSandbox({
    uid: 'holder-b',
    cloud: sharedCloud,
    idbBacking: devBIdb,
    localStorageMock: createMockLocalStorage(),
    hash: '',
    standalone: true
  });
  devBReloaded.state.cloudReady = false;
  devBReloaded.state.user = null;

  await devBReloaded.sandbox.bootstrapApp();
  assert.ok(devBReloaded.screens.includes('main'), 'Should auto-enter main screen instead of welcome');
  assert.equal(devBReloaded.state.card.cardId, cardId);
  assert.equal(devBReloaded.state.card.availablePoints, 5);
  assert.equal(devBReloaded.state.card.vouchers[0].status, 'used');
  assert.ok(devBReloaded.storagePersistCalls.length >= 1, 'Should request navigator.storage.persist() in standalone PWA');
});

// 6b) BINDING missing from BOTH localStorage AND IDB while LOCAL_CARDS has multiple cards -> recover highest updatedAt
await test('Cold restart with missing BINDING auto-recovers highest updatedAt card from IDB', async () => {
  const orphanIdb = new Map();
  const older = devB.sandbox.normalizeCard({ cardId: 'OLD001', secretSalt: 'S1', title: '舊卡', pin: '1111', updatedAt: 1000 });
  const newer = devB.sandbox.normalizeCard({ cardId: 'NEW999', secretSalt: 'S2', title: '最新卡', pin: '2580', availablePoints: 7, totalEarned: 7, updatedAt: 9999999 });
  orphanIdb.set('kawaii_stamp_v3_cards', JSON.stringify({ OLD001: older, NEW999: newer }));
  // Intentionally NO binding key in orphanIdb or localStorage

  const devBOrphan = createDeviceSandbox({
    uid: 'holder-orphan',
    cloud: sharedCloud,
    idbBacking: orphanIdb,
    localStorageMock: createMockLocalStorage(),
    hash: '',
    standalone: true
  });
  devBOrphan.state.cloudReady = false;
  devBOrphan.state.user = null;

  await devBOrphan.sandbox.bootstrapApp();
  assert.ok(devBOrphan.screens.includes('main'));
  assert.equal(devBOrphan.state.card.cardId, 'NEW999');
  assert.equal(devBOrphan.state.card.availablePoints, 7);
  assert.equal(devBOrphan.state.binding.cardId, 'NEW999');
});

// 7) Legacy card with plaintext pin: "1357" and no pinHash upgrades seamlessly
await test('Legacy plaintext pin card (1357) and legacy CARD_ payload upgrade seamlessly', async () => {
  const legacyRaw = {
    cardId: 'LEG123',
    secretSalt: 'OLDSALT1',
    title: '舊版集點卡',
    holderName: '寶貝',
    theme: 'bear',
    slotsPerCard: 10,
    pin: '1357',
    rewards: [{ id: 'r_1', emoji: '🎁', title: '禮物', cost: 5 }]
  };
  // Before normalization, verifyCardPin still accepts legacy plaintext pin
  assert.equal(devA.sandbox.verifyCardPin(legacyRaw, '1357'), true);
  assert.equal(devA.sandbox.verifyCardPin(legacyRaw, '0000'), false);

  // Persist upgrades to pinHash and strips plaintext pin from cloud copy
  await devA.sandbox.persistCard(legacyRaw);
  const upgraded = devA.state.card;
  assert.ok(upgraded.pinHash && upgraded.pinHash.length >= 6);
  assert.equal(Object.prototype.hasOwnProperty.call(upgraded, 'pin'), false);
  assert.equal(devA.sandbox.verifyCardPin(upgraded, '1357'), true);
  assert.equal(devA.sandbox.verifyCardPin(upgraded, '0000'), false);

  const cloudLegacy = JSON.parse(sharedCloud._docs.get('artifacts/test-app/public/data/stamp_cards/LEG123'));
  assert.equal(Object.prototype.hasOwnProperty.call(cloudLegacy, 'pin'), false);
  assert.equal(cloudLegacy.pinHash, upgraded.pinHash);

  // Legacy CARD_ invite code with "p" field parses cleanly
  const legacyInviteB64 = devB.sandbox.utf8ToB64Url(JSON.stringify({
    id: 'LEG456', s: 'OLDSALT2', t: '舊邀請卡', h: '你', th: 'cat', sl: 10, p: '1357'
  }));
  const legacyCfg = devB.parseInviteCode(`CARD_${legacyInviteB64}`);
  const imported = devB.sandbox.normalizeCard({
    cardId: legacyCfg.id,
    secretSalt: legacyCfg.s,
    title: legacyCfg.t,
    holderName: legacyCfg.h,
    theme: legacyCfg.th,
    slotsPerCard: legacyCfg.sl,
    pinHash: legacyCfg.ph,
    pin: legacyCfg.p
  });
  assert.equal(devB.sandbox.verifyCardPin(imported, '1357'), true);
  assert.equal(devB.sandbox.verifyCardPin(imported, '9999'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(imported, 'pin'), false);
});

console.log(`\nALL ${passed} DUAL-DEVICE & PWA PERSISTENCE TESTS PASSED!`);
