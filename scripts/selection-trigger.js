// Firefox/Zen 划词触发器：选中文本后显示右下角小点，悬停或点击后请求翻译。
(function () {
  'use strict';

  window.__immersiveSelectionTriggerActive = true;

  const HOST_ID = '__immersive_translation_selection_ui__';
  const MAX_LENGTH = 5000;
  const DICT_PRONUNCIATION_MAX_LENGTH = 200;
  const HIDE_DELAY_MS = 2500;
  const CLICK_AWAY_DELAY_MS = 300;
  const SELECTION_HOVER_PADDING = 8;
  let pendingText = '';
  let pendingRange = null;
  let selectionTimer = null;
  let hideTimer = null;
  let hideTimerDelay = 0;
  let isTranslating = false;
  let translationToken = 0;
  let repositionFrame = null;
  let speechToken = 0;
  let activeAudio = null;
  let activeAudioUrl = '';
  let activeSpeechAccent = '';
  let pronounceErrorTimer = null;

  function getMessage(key, fallback = '') {
    try {
      const value = chrome?.i18n?.getMessage?.(key);
      if (value) return value;
    } catch {
      // Ignore missing i18n context in tests or torn-down frames.
    }
    return fallback;
  }

  function isChineseText(text) {
    const meaningful = text.replace(/[\s\d.,;:!?()[\]{}'"，。；：！？（）【】「」『』、]/g, '');
    if (!meaningful) return false;
    const chineseCount = (meaningful.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    return chineseCount / meaningful.length > 0.5;
  }

  function hasEnglishText(text) {
    const raw = String(text || '').trim();
    if (!raw) return false;
    const latinCount = (raw.match(/[A-Za-z]/g) || []).length;
    if (latinCount === 0) return false;
    const otherLetters = (raw.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0400-\u04ff]/g) || []).length;
    return latinCount / (latinCount + otherLetters) >= 0.4;
  }

  function isEditableSelection(selection) {
    if (!selection || selection.rangeCount === 0) return false;
    const container = selection.getRangeAt(0).startContainer;
    const element = container.nodeType === Node.TEXT_NODE ? container.parentElement : container;
    return Boolean(element && element.closest('input, textarea, [contenteditable="true"]'));
  }

  function ensureUI() {
    let host = document.getElementById(HOST_ID);
    if (host) return host.shadowRoot;

    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .trigger-shell, .card-shell {
          position: fixed;
          top: 0;
          left: 0;
          right: auto;
          bottom: auto;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: #eef4ff;
          pointer-events: none;
        }
        .trigger-shell[hidden], .card-shell[hidden] { display: none; }
        .trigger {
          width: 10px;
          height: 10px;
          padding: 0;
          border: 0;
          border-radius: 50%;
          background: #8aa8ff;
          box-shadow: 0 0 0 3px rgba(138, 168, 255, .18), 0 5px 14px rgba(15, 23, 42, .32);
          cursor: pointer;
          pointer-events: auto;
          transition: transform .18s ease, background .18s ease;
        }
        .trigger:hover { transform: scale(1.15); background: #b7c8ff; }
        .trigger:focus-visible { outline: 3px solid rgba(183, 200, 255, .75); outline-offset: 4px; }
        .card {
          width: min(360px, calc(100vw - 36px));
          max-height: min(460px, calc(100vh - 44px));
          overflow: auto;
          padding: 14px;
          border: 1px solid rgba(190, 207, 255, .2);
          border-radius: 16px;
          background: rgba(20, 27, 45, .96);
          box-shadow: 0 18px 48px rgba(6, 12, 26, .42);
          backdrop-filter: blur(18px);
          pointer-events: auto;
        }
        .card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
        .label { color: #aebbe0; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; }
        .close, .copy {
          border: 0;
          border-radius: 8px;
          color: #b9c7ed;
          background: transparent;
          cursor: pointer;
          font: inherit;
        }
        .close { width: 26px; height: 26px; font-size: 20px; line-height: 1; }
        .close:hover, .copy:hover { background: rgba(255,255,255,.09); color: #fff; }
        .source { max-height: 76px; overflow: auto; color: #9da9c7; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
        .pronunciation-bar { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
        .pronunciation-bar[hidden] { display: none; }
        .pronounce-btn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border: 1px solid rgba(190, 207, 255, .18);
          border-radius: 999px;
          color: #b9c7ed;
          background: rgba(138, 168, 255, .09);
          cursor: pointer;
          font: inherit;
          font-size: 11px;
          line-height: 1.4;
          transition: background .16s ease, border-color .16s ease, color .16s ease;
        }
        .pronounce-btn:hover { background: rgba(138, 168, 255, .2); border-color: rgba(183, 200, 255, .42); color: #fff; }
        .pronounce-btn:focus-visible { outline: 2px solid rgba(183, 200, 255, .75); outline-offset: 2px; }
        .pronounce-btn.playing { background: rgba(138, 168, 255, .28); border-color: #8aa8ff; color: #fff; }
        .pronounce-icon { width: 12px; height: 12px; flex: 0 0 auto; fill: currentColor; }
        .pronounce-error { color: #ffb5b5; font-size: 11px; margin-left: 4px; }
        .pronounce-error[hidden] { display: none; }
        .divider { height: 1px; margin: 12px 0; background: rgba(190, 207, 255, .14); }
        .result { min-height: 46px; color: #f6f8ff; font-size: 16px; line-height: 1.65; white-space: pre-wrap; word-break: break-word; }
        .loading { color: #aebbe0; font-size: 13px; }
        .error { color: #ffb5b5; font-size: 13px; line-height: 1.5; }
        .card-foot { display: flex; justify-content: flex-end; margin-top: 10px; }
        .copy { padding: 5px 8px; font-size: 12px; }
      </style>
      <div class="trigger-shell" hidden>
        <button class="trigger" type="button" aria-label="翻译选中文本" title="翻译选中文本"></button>
      </div>
      <div class="card-shell" hidden>
        <section class="card" role="dialog" aria-live="polite" aria-label="翻译结果">
          <div class="card-head">
            <span class="label">阿里云翻译</span>
            <button class="close" type="button" data-action="close" aria-label="关闭">×</button>
          </div>
          <div class="source"></div>
          <div class="pronunciation-bar" hidden>
            <button class="pronounce-btn" type="button" data-action="speak" data-accent="us" aria-pressed="false" aria-label="${getMessage('selectionPronounceUsAria', '朗读美式英文发音')}" title="${getMessage('selectionPronounceUsAria', '朗读美式英文发音')}">
              <svg class="pronounce-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4h4l5 4V6L7 10H3zm13.5 2a4.5 4.5 0 0 0-2.5-4.03v8.05A4.49 4.49 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/></svg>
              <span>${getMessage('selectionPronounceUs', '美')}</span>
            </button>
            <button class="pronounce-btn" type="button" data-action="speak" data-accent="uk" aria-pressed="false" aria-label="${getMessage('selectionPronounceUkAria', '朗读英式英文发音')}" title="${getMessage('selectionPronounceUkAria', '朗读英式英文发音')}">
              <svg class="pronounce-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10v4h4l5 4V6L7 10H3zm13.5 2a4.5 4.5 0 0 0-2.5-4.03v8.05A4.49 4.49 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/></svg>
              <span>${getMessage('selectionPronounceUk', '英')}</span>
            </button>
            <span class="pronounce-error" hidden></span>
          </div>
          <div class="divider"></div>
          <div class="result"></div>
          <div class="card-foot"><button class="copy" type="button" data-action="copy">复制译文</button></div>
        </section>
      </div>
    `;

    const trigger = shadow.querySelector('.trigger');
    const startFromPointer = event => {
      event.preventDefault();
      event.stopPropagation();
      translatePending(shadow);
    };
    trigger.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
    });
    trigger.addEventListener('pointerenter', () => {
      cancelScheduledHide();
      translatePending(shadow);
    });
    shadow.querySelector('.card').addEventListener('pointerenter', () => cancelScheduledHide());
    trigger.addEventListener('click', startFromPointer);
    shadow.addEventListener('click', event => {
      const actionTarget = event.target.closest('[data-action]');
      const action = actionTarget?.dataset.action;
      if (action === 'close') hideAll(shadow);
      if (action === 'copy') copyResult(shadow);
      if (action === 'speak') speakEnglish(shadow, actionTarget.dataset.accent || 'us');
    });
    return shadow;
  }

  function getSelectionRects(range) {
    if (!range) return [];
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width || rect.height);
    if (rects.length) return rects;
    const rect = range.getBoundingClientRect();
    return rect && (rect.width || rect.height) ? [rect] : [];
  }

  function getSelectionRect(range) {
    const rects = getSelectionRects(range);
    const rect = rects[rects.length - 1];
    if (!rect || (!rect.width && !rect.height)) return null;
    return rect;
  }

  function isPointInsideSelection(clientX, clientY) {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
    return getSelectionRects(pendingRange).some(rect => (
      clientX >= rect.left - SELECTION_HOVER_PADDING &&
      clientX <= rect.right + SELECTION_HOVER_PADDING &&
      clientY >= rect.top - SELECTION_HOVER_PADDING &&
      clientY <= rect.bottom + SELECTION_HOVER_PADDING
    ));
  }

  function cancelScheduledHide() {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    hideTimerDelay = 0;
  }

  function scheduleHide(shadow, delay = HIDE_DELAY_MS) {
    if (hideTimer !== null) {
      if (delay >= hideTimerDelay) return;
      window.clearTimeout(hideTimer);
    }
    hideTimerDelay = delay;
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      hideTimerDelay = 0;
      hideAll(shadow);
    }, delay);
  }

  function isUIVisible(shadow) {
    return shadow && (
      !shadow.querySelector('.trigger-shell').hidden ||
      !shadow.querySelector('.card-shell').hidden
    );
  }

  function handlePointerMove(event) {
    const host = document.getElementById(HOST_ID);
    if (!host || !pendingRange || !isUIVisible(host.shadowRoot)) return;
    if (activeSpeechAccent) {
      cancelScheduledHide();
      return;
    }

    const eventPath = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const overUI = host.contains(event.target) || eventPath.includes(host);
    if (overUI || isPointInsideSelection(event.clientX, event.clientY)) {
      cancelScheduledHide();
      return;
    }
    scheduleHide(host.shadowRoot);
  }

  function setShellPosition(shell, left, top) {
    shell.style.left = `${Math.round(left)}px`;
    shell.style.top = `${Math.round(top)}px`;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }

  function positionTrigger(shadow) {
    const rect = getSelectionRect(pendingRange);
    if (!rect) return;

    const triggerSize = 10;
    const viewportPadding = 8;
    // 贴着选区末尾：横向与选区右边缘对齐居中，纵向让圆点上沿贴住选区底边。
    let left = rect.right - triggerSize / 2;
    let top = rect.bottom;

    if (left + triggerSize > window.innerWidth - viewportPadding) {
      left = rect.right - triggerSize - triggerSize / 2;
    }
    if (top + triggerSize > window.innerHeight - viewportPadding) {
      top = rect.top - triggerSize - triggerSize / 2;
    }

    setShellPosition(
      shadow.querySelector('.trigger-shell'),
      clamp(left, viewportPadding, window.innerWidth - triggerSize - viewportPadding),
      clamp(top, viewportPadding, window.innerHeight - triggerSize - viewportPadding)
    );
  }

  function positionCard(shadow) {
    const rect = getSelectionRect(pendingRange);
    const card = shadow.querySelector('.card');
    if (!rect || !card) return;

    const gap = 10;
    const viewportPadding = 12;
    const cardWidth = card.offsetWidth;
    const cardHeight = card.offsetHeight;
    let left = rect.right + gap;
    let top = rect.bottom + gap;

    if (left + cardWidth > window.innerWidth - viewportPadding) {
      left = rect.right - cardWidth;
    }
    if (top + cardHeight > window.innerHeight - viewportPadding) {
      top = rect.top - cardHeight - gap;
    }

    setShellPosition(
      shadow.querySelector('.card-shell'),
      clamp(left, viewportPadding, window.innerWidth - cardWidth - viewportPadding),
      clamp(top, viewportPadding, window.innerHeight - cardHeight - viewportPadding)
    );
  }

  function repositionVisibleUI() {
    if (repositionFrame !== null) return;
    repositionFrame = window.requestAnimationFrame(() => {
      repositionFrame = null;
      if (!pendingRange) return;
      const shadow = ensureUI();
      if (!shadow.querySelector('.trigger-shell').hidden) {
        positionTrigger(shadow);
      } else if (!shadow.querySelector('.card-shell').hidden) {
        positionCard(shadow);
      }
    });
  }

  function setPronounceButtonsState(shadow, playingAccent = '') {
    activeSpeechAccent = playingAccent;
    const stopLabel = getMessage('selectionPronounceStopAria', '停止朗读');
    shadow.querySelectorAll('[data-action="speak"]').forEach(button => {
      const accent = button.dataset.accent || 'us';
      const isPlaying = accent === playingAccent;
      const defaultLabel = accent === 'uk'
        ? getMessage('selectionPronounceUkAria', '朗读英式英文发音')
        : getMessage('selectionPronounceUsAria', '朗读美式英文发音');
      button.classList.toggle('playing', isPlaying);
      button.setAttribute('aria-pressed', String(isPlaying));
      button.setAttribute('aria-label', isPlaying ? stopLabel : defaultLabel);
      button.title = isPlaying ? stopLabel : defaultLabel;
    });
  }

  function setPronounceError(shadow, message = '') {
    if (pronounceErrorTimer !== null) {
      window.clearTimeout(pronounceErrorTimer);
      pronounceErrorTimer = null;
    }
    const node = shadow.querySelector('.pronounce-error');
    if (!node) return;
    if (!message) {
      node.textContent = '';
      node.hidden = true;
      return;
    }
    node.textContent = message;
    node.hidden = false;
    pronounceErrorTimer = window.setTimeout(() => {
      pronounceErrorTimer = null;
      node.textContent = '';
      node.hidden = true;
    }, 2500);
  }

  function cleanupActiveAudio() {
    if (activeAudio) {
      try {
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.pause();
        activeAudio.removeAttribute('src');
      } catch {
        // Ignore media teardown errors.
      }
      activeAudio = null;
    }
    if (activeAudioUrl) {
      try {
        URL.revokeObjectURL(activeAudioUrl);
      } catch {
        // Ignore revoke errors.
      }
      activeAudioUrl = '';
    }
  }

  function stopSpeech(shadow) {
    speechToken += 1;
    cleanupActiveAudio();
    try {
      if (window.speechSynthesis && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // Ignore speechSynthesis cancel errors.
    }
    if (shadow) {
      setPronounceButtonsState(shadow, '');
      setPronounceError(shadow, '');
    } else {
      activeSpeechAccent = '';
    }
  }

  function base64ToBlob(base64, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType || 'audio/mpeg' });
  }

  function pickEnglishVoice(accent) {
    if (!window.speechSynthesis || typeof window.speechSynthesis.getVoices !== 'function') return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const targetPrefix = accent === 'uk' ? 'en-gb' : 'en-us';
    const preferredNames = accent === 'uk'
      ? ['daniel', 'serena', 'martha', 'kate', 'google uk english']
      : ['samantha', 'ava', 'allison', 'alex', 'google us english'];
    const matchingAccent = voices.filter(v => String(v.lang || '').toLowerCase().replace('_', '-').startsWith(targetPrefix));
    for (const name of preferredNames) {
      const hit = matchingAccent.find(v => String(v.name || '').toLowerCase().includes(name));
      if (hit) return hit;
    }
    if (matchingAccent.length) return matchingAccent[0];
    return voices.find(v => String(v.lang || '').toLowerCase().startsWith('en')) || null;
  }

  function playWithWebSpeech(shadow, text, accent, token) {
    return new Promise((resolve, reject) => {
      if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
        reject(new Error('Web Speech API unavailable'));
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utterance = new window.SpeechSynthesisUtterance(text);
        utterance.lang = accent === 'uk' ? 'en-GB' : 'en-US';
        const voice = pickEnglishVoice(accent);
        if (voice) utterance.voice = voice;
        utterance.onend = () => {
          if (token === speechToken) setPronounceButtonsState(shadow, '');
          resolve();
        };
        utterance.onerror = event => {
          if (token === speechToken) setPronounceButtonsState(shadow, '');
          reject(new Error(event?.error || 'speechSynthesis error'));
        };
        window.speechSynthesis.speak(utterance);
      } catch (error) {
        if (token === speechToken) setPronounceButtonsState(shadow, '');
        reject(error);
      }
    });
  }

  function requestPronunciationAudio(text, accent) {
    return new Promise((resolve, reject) => {
      if (!chrome?.runtime?.sendMessage) {
        reject(new Error('runtime unavailable'));
        return;
      }
      chrome.runtime.sendMessage({
        action: 'fetchEnglishPronunciation',
        text,
        accent,
      }, response => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.success || !response.data) {
          reject(new Error(response?.error || 'no audio'));
          return;
        }
        resolve(response);
      });
    });
  }

  function playBase64Audio(shadow, base64, mimeType, token) {
    return new Promise((resolve, reject) => {
      cleanupActiveAudio();
      const blob = base64ToBlob(base64, mimeType);
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      activeAudio = audio;
      activeAudioUrl = url;
      const finish = () => {
        if (activeAudio === audio) cleanupActiveAudio();
        if (token === speechToken) setPronounceButtonsState(shadow, '');
      };
      audio.onended = () => {
        finish();
        resolve();
      };
      audio.onerror = () => {
        finish();
        reject(new Error('audio element error'));
      };
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.catch(error => {
          finish();
          reject(error);
        });
      }
    });
  }

  async function speakEnglish(shadow, rawAccent = 'us') {
    const accent = rawAccent === 'uk' ? 'uk' : 'us';
    const text = String(pendingText || shadow.querySelector('.source')?.textContent || '').trim();
    if (!text) return;
    if (activeSpeechAccent === accent) {
      stopSpeech(shadow);
      return;
    }

    stopSpeech(shadow);
    cancelScheduledHide();
    const token = ++speechToken;
    setPronounceButtonsState(shadow, accent);

    const normalizedText = text.replace(/\s+/g, ' ');
    if (normalizedText.length <= DICT_PRONUNCIATION_MAX_LENGTH) {
      try {
        const audioPayload = await requestPronunciationAudio(normalizedText, accent);
        if (token !== speechToken) return;
        await playBase64Audio(shadow, audioPayload.data, audioPayload.mimeType, token);
        return;
      } catch {
        if (token !== speechToken) return;
      }
    }

    try {
      await playWithWebSpeech(shadow, normalizedText, accent, token);
    } catch {
      if (token !== speechToken) return;
      setPronounceButtonsState(shadow, '');
      setPronounceError(shadow, getMessage('selectionPronounceFailed', '发音暂不可用'));
    }
  }

  function showTrigger(text, range) {
    const shadow = ensureUI();
    if (pendingText !== text) {
      stopSpeech(shadow);
      translationToken += 1;
      isTranslating = false;
    }
    cancelScheduledHide();
    pendingText = text;
    pendingRange = range.cloneRange();
    shadow.querySelector('.source').textContent = text;
    const pronunciationBar = shadow.querySelector('.pronunciation-bar');
    if (pronunciationBar) pronunciationBar.hidden = !hasEnglishText(text);
    shadow.querySelector('.result').textContent = '';
    shadow.querySelector('.trigger-shell').hidden = false;
    shadow.querySelector('.card-shell').hidden = true;
    positionTrigger(shadow);
    window.dispatchEvent(new Event('immersive-translation-trigger-change'));
  }

  function hideAll(shadow = ensureUI()) {
    stopSpeech(shadow);
    cancelScheduledHide();
    shadow.querySelector('.trigger-shell').hidden = true;
    shadow.querySelector('.card-shell').hidden = true;
    pendingText = '';
    pendingRange = null;
    isTranslating = false;
    translationToken += 1;
    window.dispatchEvent(new Event('immersive-translation-trigger-change'));
  }

  function renderCard(shadow, state, message) {
    shadow.querySelector('.trigger-shell').hidden = true;
    shadow.querySelector('.card-shell').hidden = false;
    const result = shadow.querySelector('.result');
    result.className = `result ${state}`;
    result.textContent = message;
    shadow.querySelector('[data-action="copy"]').hidden = state !== 'result';
  }

  function translatePending(shadow) {
    if (!pendingText || isTranslating) return;
    const text = pendingText;
    const requestToken = ++translationToken;
    isTranslating = true;
    renderCard(shadow, 'loading', '正在翻译…');
    window.requestAnimationFrame(() => positionCard(shadow));

    chrome.runtime.sendMessage({
      action: 'translateSelection',
      text,
      from: 'auto',
      to: 'zh'
    }, response => {
      isTranslating = false;
      if (requestToken !== translationToken || !pendingRange) return;
      if (chrome.runtime.lastError) {
        renderCard(shadow, 'error', `扩展通信失败：${chrome.runtime.lastError.message}`);
        window.requestAnimationFrame(() => positionCard(shadow));
        return;
      }
      if (!response || !response.success) {
        renderCard(shadow, 'error', response?.error || '翻译失败，请检查阿里云配置');
        window.requestAnimationFrame(() => positionCard(shadow));
        return;
      }
      shadow.querySelector('.result').className = 'result result';
      shadow.querySelector('.result').textContent = response.translation || '没有返回译文';
      shadow.querySelector('[data-action="copy"]').hidden = false;
      window.requestAnimationFrame(() => positionCard(shadow));
    });
  }

  async function copyResult(shadow) {
    const result = shadow.querySelector('.result').textContent;
    if (!result || result === '正在翻译…') return;
    try {
      await navigator.clipboard.writeText(result);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = result;
      textarea.style.cssText = 'position: fixed; opacity: 0;';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    const button = shadow.querySelector('[data-action="copy"]');
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = '复制译文'; }, 1200);
  }

  function inspectSelection() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || isEditableSelection(selection)) return;
    const text = selection.toString().trim();
    if (!text || text.length < 2 || text.length > MAX_LENGTH || isChineseText(text)) return;
    showTrigger(text, selection.getRangeAt(0));
  }

  document.addEventListener('mouseup', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(inspectSelection, 80);
  }, true);

  document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(inspectSelection, 180);
  }, true);

  document.addEventListener('mousedown', event => {
    const host = document.getElementById(HOST_ID);
    const eventPath = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const clickedInsideHost = host && (host.contains(event.target) || eventPath.includes(host));
    if (host && !clickedInsideHost && isUIVisible(host.shadowRoot)) {
      scheduleHide(host.shadowRoot, CLICK_AWAY_DELAY_MS);
    }
  }, true);

  document.addEventListener('pointermove', handlePointerMove, true);

  window.addEventListener('scroll', event => {
    const host = document.getElementById(HOST_ID);
    // 卡片内部滚动时不重新定位（否则卡片会跟着滚出鼠标位置，触发误关闭）。
    if (host && (event.target === host || host.contains(event.target))) return;
    repositionVisibleUI();
  }, true);
  window.addEventListener('resize', repositionVisibleUI);
})();
