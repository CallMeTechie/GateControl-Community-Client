'use strict';

// Signed auto-updates: the public key comes from build/update-signing.pub
// (single source of truth, shipped via extraResources), the placeholder keeps
// the updater disabled, main.js hands key + product to the core Updater, and
// scripts/sign-update.js produces a manifest the core accepts.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PRODUCT = 'community';
const SETUP_PREFIX = 'GateControl Community Client Setup';
const PLACEHOLDER = 'REPLACE_WITH_UPDATE_PUBLIC_KEY';
const pkg = require('../package.json');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gc-sign-test-'));
}

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    pub: publicKey.export({ type: 'spki', format: 'pem' }),
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function runSign(args, env = {}) {
  const e = { ...process.env, ...env };
  delete e.GITHUB_OUTPUT;
  if (!('UPDATE_SIGNING_KEY' in env)) delete e.UPDATE_SIGNING_KEY;
  return spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sign-update.js'), ...args], { env: e, encoding: 'utf8' });
}

function findCore() {
  try {
    return path.dirname(require.resolve('@gatecontrol/client-core/package.json', { paths: [ROOT] }));
  } catch { /* not installed */ }
  for (const dir of [path.join(ROOT, '.core'), path.join(ROOT, '..', 'gatecontrol-client-core')]) {
    if (fs.existsSync(path.join(dir, 'src', 'services', 'updater.js'))) return dir;
  }
  return null;
}

// The key loader itself lives in core (src/utils/update-public-key.js, unit-
// tested there); here it is checked against this app's committed key file.
const coreDir = findCore();
const loadUpdatePublicKey = coreDir
  ? require(path.join(coreDir, 'src', 'utils', 'update-public-key.js')).loadUpdatePublicKey
  : null;

describe('update public key', () => {
  it('the committed key file is either the placeholder or an Ed25519 SPKI PEM', () => {
    const text = fs.readFileSync(path.join(ROOT, 'build', 'update-signing.pub'), 'utf8');
    if (text.includes(PLACEHOLDER)) {
      if (loadUpdatePublicKey) assert.equal(loadUpdatePublicKey({ appRoot: ROOT }), null, 'placeholder must disable the updater');
    } else {
      assert.equal(crypto.createPublicKey(text).asymmetricKeyType, 'ed25519');
      if (loadUpdatePublicKey) assert.equal(loadUpdatePublicKey({ appRoot: ROOT }), text);
    }
  });

  it('ships build/update-signing.pub as resources/update-signing.pub', () => {
    assert.ok(pkg.build.extraResources.some((r) => r.from === 'build/update-signing.pub' && r.to === 'update-signing.pub'));
  });

  it('main.js hands the public key and product to the Updater', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
    const call = main.match(/createSystem\(\{([\s\S]*?)\n\t\}\);/);
    assert.ok(call, 'createSystem({...}) not found');
    assert.match(main, /updater = new UpdateControl\(system\.update, \{ log \}\);/);
    assert.match(call[1], /publicKey:\s*loadUpdatePublicKey\(\{ appRoot: path\.join\(__dirname, '\.\.', '\.\.'\)/);
    assert.match(call[1], new RegExp(`edition:\\s*'${PRODUCT}'`));
    assert.match(main, /loadUpdatePublicKey[\s\S]*?require\('@gatecontrol\/client-core[^']*'\)/);
  });

  it('installing an update goes through the verified updater state', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
    const fn = main.match(/async function installUpdate\(\) \{([\s\S]*?)\n\}/);
    assert.ok(fn, 'async installUpdate() not found');
    // Ready check, re-hash and start come from the updater (core
    // utils/update-install.js: verify before the tunnel goes down, reconnect
    // on a failed start), never from a cached installer path that a manual
    // check does not carry.
    assert.match(fn[1], /createUpdateInstaller\(\{/);
    assert.match(fn[1], /getUpdater: \(\) => updater/);
    assert.match(fn[1], /disconnect: \(\) => disconnectTunnel\(\)/);
    assert.match(fn[1], /reconnect: async \(\) => \{/);
    assert.match(fn[1], /quit: \(\) => quitApp\(\)/);
    assert.ok(!/installerPath|shell\.openPath|pendingUpdate|setTimeout/.test(fn[1]));
  });

  it('the release workflow signs, gates on the key and uploads manifest + signature', () => {
    const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    assert.match(wf, new RegExp(`sign-update\\.js --product ${PRODUCT} --check`));
    assert.match(wf, new RegExp(`sign-update\\.js --product ${PRODUCT} --dist dist`));
    assert.match(wf, /UPDATE_SIGNING_KEY: \$\{\{ secrets\.UPDATE_SIGNING_KEY \}\}/);
    assert.match(wf, /dist\/update-manifest\.json\.sig/);
    assert.match(wf, /dist\/\$\{\{ steps\.sign\.outputs\.fileName \}\}/);
    // the gate runs before the version bump is pushed, and the push only
    // happens after the build was signed (no tag without a release)
    const push = wf.indexOf('git push --atomic origin HEAD:master');
    assert.ok(push > 0, 'atomic push of commit + tag');
    assert.ok(wf.indexOf('--check') < push);
    assert.ok(wf.indexOf(`--product ${PRODUCT} --dist dist`) < push);
    assert.ok(push < wf.indexOf('name: Create GitHub Release'));
    assert.ok(!wf.includes('git push origin master --tags'), 'no push before the build');
  });
});

describe('scripts/sign-update.js', () => {
  function fixture() {
    const dir = tmpDir();
    const dist = path.join(dir, 'dist');
    fs.mkdirSync(dist);
    const installer = Buffer.from(`installer ${Math.random()}`.repeat(500));
    fs.writeFileSync(path.join(dist, `${SETUP_PREFIX} ${pkg.version}.exe`), installer);
    fs.writeFileSync(path.join(dist, `${SETUP_PREFIX} ${pkg.version}.exe.blockmap`), 'x');
    const keys = keyPair();
    fs.writeFileSync(path.join(dir, 'update-signing.pub'), keys.pub);
    return { dir, dist, installer, keys, pubFile: path.join(dir, 'update-signing.pub') };
  }

  it('fails without the secret', () => {
    const f = fixture();
    const r = runSign(['--product', PRODUCT, '--dist', f.dist, '--pub', f.pubFile]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /UPDATE_SIGNING_KEY fehlt/);
    const c = runSign(['--product', PRODUCT, '--check', '--pub', f.pubFile], { UPDATE_SIGNING_KEY: '' });
    assert.equal(c.status, 1);
  });

  it('fails while the committed public key is still the placeholder', () => {
    const f = fixture();
    fs.writeFileSync(f.pubFile, `${PLACEHOLDER}\n`);
    const r = runSign(['--product', PRODUCT, '--check', '--pub', f.pubFile], { UPDATE_SIGNING_KEY: f.keys.priv });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Platzhalter/);
  });

  it('fails when secret and public key do not belong together', () => {
    const f = fixture();
    const r = runSign(['--product', PRODUCT, '--check', '--pub', f.pubFile], { UPDATE_SIGNING_KEY: keyPair().priv });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /passt nicht/);
  });

  it('renames the installer to its asset name and writes a verifiable canonical manifest', () => {
    const f = fixture();
    const check = runSign(['--product', PRODUCT, '--check', '--pub', f.pubFile], { UPDATE_SIGNING_KEY: f.keys.priv });
    assert.equal(check.status, 0, check.stderr);

    const r = runSign(['--product', PRODUCT, '--dist', f.dist, '--pub', f.pubFile], { UPDATE_SIGNING_KEY: f.keys.priv });
    assert.equal(r.status, 0, r.stderr);
    const fileName = `${SETUP_PREFIX.replace(/ /g, '.')}.${pkg.version}.exe`;
    assert.ok(r.stdout.includes(`fileName=${fileName}`), r.stdout);
    assert.ok(fs.existsSync(path.join(f.dist, fileName)));

    const manifest = fs.readFileSync(path.join(f.dist, 'update-manifest.json'), 'utf8');
    const sig = fs.readFileSync(path.join(f.dist, 'update-manifest.json.sig'), 'utf8');
    const expected = JSON.stringify({
      schema: 1, product: PRODUCT, version: pkg.version, fileName,
      sha256: crypto.createHash('sha256').update(f.installer).digest('hex'), size: f.installer.length,
    });
    assert.equal(manifest, expected);
    assert.ok(crypto.verify(null, Buffer.from(manifest), f.keys.pub, Buffer.from(sig, 'base64')));

    // Accepted by the core updater's verifier when that core version has it.
    const coreDir = findCore();
    if (coreDir) {
      const realResolve = Module._resolveFilename;
      Module._resolveFilename = function (request, ...rest) {
        if (request === 'electron') return path.join(__dirname, 'fixtures', 'electron-stub.js');
        return realResolve.call(this, request, ...rest);
      };
      try {
        const Updater = require(path.join(coreDir, 'src', 'services', 'updater.js'));
        if (typeof Updater.verifyUpdateManifest === 'function') {
          const res = Updater.verifyUpdateManifest({
            manifest, signature: sig, publicKey: f.keys.pub, product: PRODUCT,
            offeredVersion: pkg.version, currentVersion: '0.0.1',
          });
          assert.equal(res.ok, true, res.reason);
        }
      } catch (err) {
        if (!/Cannot find module 'axios'/.test(err.message)) throw err;
      } finally {
        Module._resolveFilename = realResolve;
      }
    }
    fs.rmSync(f.dir, { recursive: true, force: true });
  });

  it('refuses a dist folder without exactly one installer', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.dist, `${SETUP_PREFIX} 0.0.0.exe`), 'second');
    const r = runSign(['--product', PRODUCT, '--dist', f.dist, '--pub', f.pubFile], { UPDATE_SIGNING_KEY: f.keys.priv });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /genau ein/);
  });
});
