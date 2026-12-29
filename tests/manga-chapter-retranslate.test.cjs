const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../scripts/manga-page.js'), 'utf8');
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

test('start sends all originals with a new task, resume retains its generation', async () => {
  const saved = {};
  const baseTaskId = 'manga-0123456789abcdef';
  const entries = Array.from({ length: 3 }, (_, index) => ({
    url: `https://example.test/${index}.png`,
    resultUrl: `blob:old-${index}`,
    completed: index !== 2,
    cached: index !== 2,
    failed: index === 2,
  }));
  const cache = new Map([[baseTaskId, new Set(entries.slice(0, 2).map(entry => entry.url))]]);
  const state = {
    entries, taskId: baseTaskId, progressTasks: new Map(), translated: 2, failed: 1,
    cacheAvailable: true, cacheRestored: true, cacheRestorePending: new Set(),
  };
  const applied = [];
  const batches = [];
  const revoked = [];
  let sequence = 0;
  let backendReady = true;
  const page = {
    state, baseTaskId, currentProgressTask: {}, currentChapterLabel: 'Test',
    chrome: { runtime: {}, storage: { local: {
      get: (key, cb) => cb(saved),
      set: (value, cb) => { Object.assign(saved, value); cb(); },
    } } },
    URL: { revokeObjectURL: url => revoked.push(url) },
    console,
    crypto: { randomUUID: () => `test-run-${++sequence}` },
    sendMessage: async () => ({ success: backendReady }),
    processEntries: async (items, { retry = false } = {}) => {
      const existing = cache.get(state.taskId) || new Set();
      const urls = items.filter(entry => !entry.completed).map(entry => entry.url);
      batches.push({ task: state.taskId, urls, retry, reused: urls.filter(url => existing.has(url)) });
      urls.slice(0, retry ? urls.length : 2).forEach(url => {
        existing.add(url);
        entries.find(entry => entry.url === url).completed = true;
      });
      cache.set(state.taskId, existing);
    },
    getIncompleteEntries: () => entries.filter(entry => !entry.completed),
    setAllImageSources: showOriginal => applied.push(entries.map(entry => showOriginal ? entry.url : entry.resultUrl)),
    createProgressTask: taskId => ({ taskId }),
    waitForCacheRestoreIdle: async () => {},
  };
  for (const key of [
    'resetProcessingClock', 'setRunningControls', 'setStatus', 'cancelPendingCacheRestores',
    'setActiveProgressTask', 'applyPreparedPluginBatchSize', 'setProgressBackend',
    'startProcessingClock', 'stopProcessingClock', 'syncSavedBackendBadge',
  ]) page[key] = () => {};
  const context = vm.createContext(page);
  vm.runInContext(
    section('  function createRunId', '  function isImageUrl')
      + section('  async function translateCurrentPage', '  function translateNextManga18Chapter'),
    context,
  );
  assert.equal(await page.loadChapterTaskId(baseTaskId), baseTaskId);

  backendReady = false;
  await page.translateCurrentPage();
  assert.equal(state.taskId, baseTaskId);
  assert.equal(batches.length, 0);
  assert.equal(revoked.length, 0);

  backendReady = true;
  await page.translateCurrentPage();
  const first = state.taskId;
  assert.notEqual(first, baseTaskId);
  assert.equal(await page.loadChapterTaskId(baseTaskId), first);
  assert.deepEqual(applied[0], entries.map(entry => entry.url));
  assert.deepEqual(batches[0], { task: first, urls: entries.map(entry => entry.url), retry: false, reused: [] });
  assert.equal(revoked.length, 3);
  assert.equal(cache.get(baseTaskId).size, 2);

  state.cacheAvailable = true;
  await page.continueIncompletePages();
  assert.deepEqual(batches[1], { task: first, urls: [entries[2].url], retry: true, reused: [] });

  await page.translateCurrentPage();
  assert.notEqual(state.taskId, first);
  assert.equal(await page.loadChapterTaskId(baseTaskId), state.taskId);
  assert.deepEqual(batches[2].reused, []);
  assert.equal(batches[2].urls.length, 3);
});
