// Shared by extension pages, the background service, and the manga overlay.
globalThis.MangaBackendSettings = Object.freeze({
  windowsEndpoint: globalThis.navigator?.platform?.startsWith('Win')
    ? 'http://127.0.0.1:5003'
    : 'http://192.168.31.226:5003',
  windowsProjectRoot: 'e:/ai/manga-translator-ui',
  protocol: 'manga-translator-ui-shared-v2',

  localizePage() {
    for (const element of document.querySelectorAll('[data-i18n]')) {
      element.textContent = chrome.i18n.getMessage(element.dataset.i18n);
    }
  },

  normalizeMode(value) {
    return ['local', 'windows', 'aigate'].includes(value) ? value : 'windows';
  },

  label(mode) {
    const labels = { local: 'mangaLocal', windows: 'mangaWindows', aigate: 'mangaAigate' };
    return chrome.i18n.getMessage(labels[this.normalizeMode(mode)]);
  },

  configKey(mode) {
    return mode === 'windows' ? 'mangaWindowsTranslatorConfig' : 'mangaTranslatorConfig';
  },

  outputKey(mode) {
    return mode === 'windows' ? 'mangaWindowsOutputFolder' : 'mangaOutputFolder';
  },

  async fetchWindowsInfo() {
    const response = await fetch(`${this.windowsEndpoint}/backend_info`, { cache: 'no-store' });
    if (!response.ok) throw new Error(chrome.i18n.getMessage('mangaHttpError', String(response.status)));
    const info = await response.json();
    if (info?.service !== 'manga-translator-ui' || info.mode !== 'shared' ||
        info.protocol !== this.protocol || !(Number(info.configApiVersion) >= 2) ||
        String(info.projectRoot || '').replaceAll('\\', '/').toLowerCase() !== this.windowsProjectRoot) {
      throw new Error(chrome.i18n.getMessage('mangaInvalidServer'));
    }
    return info;
  },

  async readWindowsConfig() {
    await this.fetchWindowsInfo();
    const response = await fetch(`${this.windowsEndpoint}/config`, { cache: 'no-store' });
    if (!response.ok) throw new Error(chrome.i18n.getMessage('mangaWindowsConfigError', String(response.status)));
    return response.json();
  },
});
