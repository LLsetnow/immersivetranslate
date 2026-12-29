const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const settingsSource = fs.readFileSync(path.join(ROOT, 'scripts/manga-backend-settings.js'), 'utf8');
const messages = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales/zh_CN/messages.json'), 'utf8'));

function createSettingsContext({ platform = 'MacIntel', storage = {}, fetchImpl } = {}) {
  const chrome = {
    i18n: {
      getMessage(key, subs) {
        const entry = messages[key];
        if (!entry) return '';
        let text = entry.message;
        const list = Array.isArray(subs) ? subs : subs === undefined ? [] : [subs];
        list.forEach((value, idx) => {
          text = text.replace(`$${idx + 1}`, String(value));
        });
        return text;
      },
    },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(storage, k)) out[k] = storage[k];
          }
          cb(out);
        },
      },
    },
  };
  const sandbox = {
    URL,
    chrome,
    navigator: { platform },
    fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(settingsSource, sandbox, { filename: 'manga-backend-settings.js' });
  return sandbox.MangaBackendSettings;
}

test('normalizeMode keeps only local and cloud, mapping legacy modes to cloud', () => {
  const settings = createSettingsContext();
  assert.equal(settings.normalizeMode('local'), 'local');
  assert.equal(settings.normalizeMode('cloud'), 'cloud');
  assert.equal(settings.normalizeMode('windows'), 'cloud');
  assert.equal(settings.normalizeMode('aigate'), 'cloud');
  assert.equal(settings.normalizeMode(undefined), 'cloud');
  assert.equal(settings.label('local'), '本地');
  assert.equal(settings.label('cloud'), '云端');
});

test('setCloudEndpoint accepts bare ip:port and full http(s) URLs, rejects invalid input', () => {
  const settings = createSettingsContext();
  assert.equal(settings.setCloudEndpoint('127.0.0.1:15003'), 'http://127.0.0.1:15003');
  assert.equal(settings.setCloudEndpoint('192.168.31.226:5003/'), 'http://192.168.31.226:5003');
  assert.equal(settings.setCloudEndpoint('http://10.0.0.8:5003///'), 'http://10.0.0.8:5003');
  assert.equal(settings.setCloudEndpoint('https://gpu.example.com:8443'), 'https://gpu.example.com:8443');

  for (const invalid of ['', '   ', 'ftp://127.0.0.1:5003', 'http://127.0.0.1:5003/api', 'http://a:b@127.0.0.1:5003', '127.0.0.1:70000', 'http://127.0.0.1:5003?x=1']) {
    assert.throws(() => settings.setCloudEndpoint(invalid), /云端地址格式无效/);
  }
});

test('loadCloudEndpoint reads saved storage and preserves backward-compatible keys', async () => {
  const settings = createSettingsContext({ storage: { mangaWindowsEndpoint: '192.168.31.226:5003' } });
  assert.equal(await settings.loadCloudEndpoint(), 'http://192.168.31.226:5003');
  assert.equal(settings.configKey('cloud'), 'mangaWindowsTranslatorConfig');
  assert.equal(settings.configKey('local'), 'mangaTranslatorConfig');
  assert.equal(settings.outputKey('cloud'), 'mangaWindowsOutputFolder');
  assert.equal(settings.outputKey('local'), 'mangaOutputFolder');
});

test('fetchCloudInfo accepts any compatible shared v2 server regardless of projectRoot', async () => {
  const requested = [];
  let payload = {
    service: 'manga-translator-ui',
    mode: 'shared',
    protocol: 'manga-translator-ui-shared-v2',
    configApiVersion: 2,
    pid: 1234,
    projectRoot: '/content/aiserver-manga',
  };
  const settings = createSettingsContext({
    storage: { mangaWindowsEndpoint: '127.0.0.1:15004' },
    fetchImpl: async url => {
      requested.push(url);
      return { ok: true, status: 200, json: async () => payload };
    },
  });

  const infoLinux = await settings.fetchCloudInfo();
  assert.equal(infoLinux.pid, 1234);
  assert.equal(requested[0], 'http://127.0.0.1:15004/backend_info');

  payload = { ...payload, projectRoot: 'E:\\AI\\manga-translator-ui' };
  const infoWin = await settings.fetchCloudInfo();
  assert.equal(infoWin.projectRoot, 'E:\\AI\\manga-translator-ui');

  payload = { ...payload, configApiVersion: 1 };
  await assert.rejects(() => settings.fetchCloudInfo(), /云端后端身份或配置接口不匹配/);
});

test('UI has only local and cloud options and no AIGate controls', () => {
  const html = fs.readFileSync(path.join(ROOT, 'manga/manga.html'), 'utf8');
  const selectMatch = html.match(/<select id="manga-backend-mode">([\s\S]*?)<\/select>/);
  assert.ok(selectMatch, 'backend mode select should exist');
  const options = Array.from(selectMatch[1].matchAll(/<option value="([^"]+)"/g)).map(m => m[1]);
  assert.deepEqual(options, ['local', 'cloud']);
  assert.ok(!/aigate/i.test(html), 'manga.html should not reference AIGate');
  assert.ok(html.includes('id="server-endpoint"'), 'cloud endpoint input should exist');

  const popupHtml = fs.readFileSync(path.join(ROOT, 'popup/popup.html'), 'utf8');
  assert.ok(!/aigate/i.test(popupHtml), 'popup.html should not reference AIGate');
});
