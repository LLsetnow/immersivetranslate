const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const triggerSource = fs.readFileSync(path.join(ROOT, 'scripts/selection-trigger.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(ROOT, 'scripts/background.js'), 'utf8');
const messages = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales/zh_CN/messages.json'), 'utf8'));

function extractSlice(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `Missing slice ${from} -> ${to}`);
  return source.slice(start, end);
}

test('hasEnglishText identifies English phrases and excludes non-English text', () => {
  const code = extractSlice(triggerSource, '  function hasEnglishText', '  function isEditableSelection');
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx);

  assert.equal(ctx.hasEnglishText('Key takeaways'), true);
  assert.equal(ctx.hasEnglishText('hello'), true);
  assert.equal(ctx.hasEnglishText('2026 AI trends'), true);
  assert.equal(ctx.hasEnglishText('Key takeaways 要点'), true);
  assert.equal(ctx.hasEnglishText('こんにちは AI'), false);
  assert.equal(ctx.hasEnglishText('한국어 테스트'), false);
  assert.equal(ctx.hasEnglishText('12345'), false);
  assert.equal(ctx.hasEnglishText('   '), false);
});

test('pickEnglishVoice selects preferred US/UK voices with graceful fallback', () => {
  const code = extractSlice(triggerSource, '  function pickEnglishVoice', '  function playWithWebSpeech');
  const voices = [
    { name: 'Tingting', lang: 'zh-CN' },
    { name: 'Fred', lang: 'en-US' },
    { name: 'Samantha', lang: 'en-US' },
    { name: 'Daniel', lang: 'en-GB' },
  ];
  const ctx = vm.createContext({
    window: { speechSynthesis: { getVoices: () => voices } },
  });
  vm.runInContext(code, ctx);

  assert.equal(ctx.pickEnglishVoice('us').name, 'Samantha');
  assert.equal(ctx.pickEnglishVoice('uk').name, 'Daniel');
});

test('fetchEnglishPronunciation fetches US/UK MP3, caches repeated lookups, and validates responses', async () => {
  const b64Code = extractSlice(backgroundSource, 'function arrayBufferToBase64', 'function createFrameStreamBuffer');
  const pronCode = extractSlice(
    backgroundSource,
    'const PRONUNCIATION_MAX_LENGTH = 200;',
    'chrome.runtime.onMessage.addListener',
  );
  const fetchedUrls = [];
  let responseKind = 'audio';
  const sampleBytes = Uint8Array.from([0xff, 0xfb, 0x90, 0x64]).buffer;

  const ctx = vm.createContext({
    btoa: str => Buffer.from(str, 'binary').toString('base64'),
    AbortController,
    setTimeout,
    clearTimeout,
    Uint8Array,
    Map,
    encodeURIComponent,
    fetch: async url => {
      fetchedUrls.push(url);
      if (responseKind === 'html') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/html' },
          arrayBuffer: async () => sampleBytes,
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg; charset=binary' },
        arrayBuffer: async () => sampleBytes,
      };
    },
  });
  vm.runInContext(`${b64Code}\n${pronCode}`, ctx);

  const usFirst = await ctx.fetchEnglishPronunciation('Key takeaways', 'us');
  assert.equal(usFirst.mimeType, 'audio/mpeg');
  assert.equal(usFirst.data, Buffer.from([0xff, 0xfb, 0x90, 0x64]).toString('base64'));
  assert.equal(fetchedUrls.length, 1);
  assert.ok(fetchedUrls[0].includes('type=2'));
  assert.ok(fetchedUrls[0].includes('Key%20takeaways'));

  // Cache hit (case-insensitive) should not trigger another network call.
  const usSecond = await ctx.fetchEnglishPronunciation('  key   takeaways ', 'us');
  assert.deepEqual(usSecond, usFirst);
  assert.equal(fetchedUrls.length, 1);

  const uk = await ctx.fetchEnglishPronunciation('Key takeaways', 'uk');
  assert.equal(uk.mimeType, 'audio/mpeg');
  assert.equal(fetchedUrls.length, 2);
  assert.ok(fetchedUrls[1].includes('type=1'));

  await assert.rejects(() => ctx.fetchEnglishPronunciation('a'.repeat(201), 'us'), /文本长度/);

  responseKind = 'html';
  await assert.rejects(() => ctx.fetchEnglishPronunciation('different word', 'us'), /未返回音频/);
});

test('selection pronunciation i18n keys exist in zh_CN locale', () => {
  for (const key of [
    'selectionPronounceUs',
    'selectionPronounceUk',
    'selectionPronounceUsAria',
    'selectionPronounceUkAria',
    'selectionPronounceStopAria',
    'selectionPronounceFailed',
  ]) {
    assert.ok(messages[key]?.message, `Missing i18n key: ${key}`);
  }
});
