// Shared by extension pages, the background service, and the manga overlay.
const DEFAULT_CLOUD_ENDPOINT = globalThis.navigator?.platform?.startsWith('Win')
  ? 'http://127.0.0.1:5003'
  : 'http://127.0.0.1:15003';
let configuredCloudEndpoint = DEFAULT_CLOUD_ENDPOINT;

function getLocalizedMessage(key, substitutions, fallback) {
  const translated = globalThis.chrome?.i18n?.getMessage?.(key, substitutions);
  return translated || fallback;
}

function normalizeCloudEndpoint(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) {
    throw new Error(getLocalizedMessage('mangaCloudEndpointInvalid', undefined, '云端地址格式无效，请填写 IP:端口 或 http(s)://IP:端口'));
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  const candidate = hasScheme ? raw : `http://${raw}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(getLocalizedMessage('mangaCloudEndpointInvalid', undefined, '云端地址格式无效，请填写 IP:端口 或 http(s)://IP:端口'));
  }
  if (!['http:', 'https:'].includes(parsed.protocol)
    || !parsed.hostname
    || parsed.username
    || parsed.password
    || parsed.pathname !== '/'
    || parsed.search
    || parsed.hash) {
    throw new Error(getLocalizedMessage('mangaCloudEndpointInvalid', undefined, '云端地址格式无效，请填写 IP:端口 或 http(s)://IP:端口'));
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(getLocalizedMessage('mangaCloudEndpointInvalid', undefined, '云端地址格式无效，请填写 IP:端口 或 http(s)://IP:端口'));
    }
  }
  return parsed.origin;
}

globalThis.MangaBackendSettings = Object.freeze({
  endpointStorageKey: 'mangaWindowsEndpoint',
  protocol: 'manga-translator-ui-shared-v2',

  get cloudEndpoint() { return configuredCloudEndpoint; },
  get windowsEndpoint() { return configuredCloudEndpoint; },

  normalizeCloudEndpoint,

  setCloudEndpoint(value) {
    configuredCloudEndpoint = normalizeCloudEndpoint(value);
    return configuredCloudEndpoint;
  },

  setWindowsEndpoint(value) {
    return this.setCloudEndpoint(value);
  },

  async loadCloudEndpoint() {
    if (globalThis.chrome?.storage?.local) {
      const saved = await new Promise(resolve => chrome.storage.local.get([this.endpointStorageKey], resolve));
      if (saved?.[this.endpointStorageKey]) {
        try {
          this.setCloudEndpoint(saved[this.endpointStorageKey]);
        } catch {
          configuredCloudEndpoint = DEFAULT_CLOUD_ENDPOINT;
        }
      } else {
        configuredCloudEndpoint = DEFAULT_CLOUD_ENDPOINT;
      }
    }
    return configuredCloudEndpoint;
  },

  loadWindowsEndpoint() {
    return this.loadCloudEndpoint();
  },

  localizePage() {
    for (const element of document.querySelectorAll('[data-i18n]')) {
      element.textContent = chrome.i18n.getMessage(element.dataset.i18n);
    }
    for (const element of document.querySelectorAll('[data-i18n-placeholder]')) {
      element.placeholder = chrome.i18n.getMessage(element.dataset.i18nPlaceholder);
    }
  },

  normalizeMode(value) {
    return value === 'local' ? 'local' : 'cloud';
  },

  label(mode) {
    const labels = { local: 'mangaLocal', cloud: 'mangaCloud' };
    return chrome.i18n.getMessage(labels[this.normalizeMode(mode)]);
  },

  configKey(mode) {
    return this.normalizeMode(mode) === 'cloud' ? 'mangaWindowsTranslatorConfig' : 'mangaTranslatorConfig';
  },

  outputKey(mode) {
    return this.normalizeMode(mode) === 'cloud' ? 'mangaWindowsOutputFolder' : 'mangaOutputFolder';
  },

  async fetchCloudInfo() {
    const endpoint = await this.loadCloudEndpoint();
    const response = await fetch(`${endpoint}/backend_info`, { cache: 'no-store' });
    if (!response.ok) throw new Error(chrome.i18n.getMessage('mangaHttpError', String(response.status)));
    const info = await response.json();
    if (info?.service !== 'manga-translator-ui'
      || info.mode !== 'shared'
      || info.protocol !== this.protocol
      || !(Number(info.configApiVersion) >= 2)) {
      throw new Error(chrome.i18n.getMessage('mangaInvalidServer'));
    }
    return info;
  },

  fetchWindowsInfo() {
    return this.fetchCloudInfo();
  },

  async readCloudConfig() {
    await this.fetchCloudInfo();
    const response = await fetch(`${this.cloudEndpoint}/config`, { cache: 'no-store' });
    if (!response.ok) throw new Error(chrome.i18n.getMessage('mangaCloudConfigError', String(response.status)));
    return response.json();
  },

  readWindowsConfig() {
    return this.readCloudConfig();
  },
});
