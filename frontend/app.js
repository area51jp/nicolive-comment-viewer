/**
 * ニコ生コメントビュアー - 全機能版
 * メニュー開閉は index.html のインラインスクリプトで登録
 */

// === 状態 ===
let ws = null;
let comments = [];
let pinnedComments = [];
let userCommentCounts = {};
let programInfo = {};
let scrollTimeout = null;
let ttsQueue = [];
let ttsPlaying = false;
let pollIntervalId = null;
const usePyWebViewApi = () => !!(window.pywebview && window.pywebview.api);

// === DOM ===
const programIdInput = document.getElementById('programId');
const connectBtn = document.getElementById('connectBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const statusEl = document.getElementById('status');
const statusText = statusEl.querySelector('.status-text');
const programTitle = document.getElementById('programTitle');
const programStatus = document.getElementById('programStatus');
const statWatchCount = document.getElementById('statWatchCount');
const statActiveCount = document.getElementById('statActiveCount');
const statCommunityLevel = document.getElementById('statCommunityLevel');
const commentContainer = document.getElementById('commentContainer');
const commentScrollInner = document.querySelector('.comment-scroll-inner');
const commentPlaceholder = document.getElementById('commentPlaceholder');
const pinnedCommentsEl = document.getElementById('pinnedComments');
const commentList = document.getElementById('commentList');
const commentCountEl = document.getElementById('commentCount');
const pinnedCountEl = document.getElementById('pinnedCount');
const autoScrollCheckbox = document.getElementById('autoScroll');
const maxCommentsInput = document.getElementById('maxComments');
const searchInput = document.getElementById('searchInput');
const filterUser = document.getElementById('filterUser');
const ngWordsInput = document.getElementById('ngWords');
const highlightWordsInput = document.getElementById('highlightWords');
const alwaysOnTopCheckbox = document.getElementById('alwaysOnTop');
const ttsEnabledCheckbox = document.getElementById('ttsEnabled');
const ttsHighlightOnly = document.getElementById('ttsHighlightOnly');
const ttsEngineSelect = document.getElementById('ttsEngine');
const ttsSpeakerSelect = document.getElementById('ttsSpeaker');
const ttsSpeakerLabel = document.getElementById('ttsSpeakerLabel');
const voicevoxUrl = document.getElementById('voicevoxUrl');
const voicevoxPath = document.getElementById('voicevoxPath');
const voicevoxDetectBtn = document.getElementById('voicevoxDetectBtn');
const voicevoxLaunchBtn = document.getElementById('voicevoxLaunchBtn');
const voicevoxAutoLaunch = document.getElementById('voicevoxAutoLaunch');
const ttsSpeed = document.getElementById('ttsSpeed');
const ttsPitch = document.getElementById('ttsPitch');
const ttsVolume = document.getElementById('ttsVolume');
const ttsMaxChars = document.getElementById('ttsMaxChars');
const ttsSpeedVal = document.getElementById('ttsSpeedVal');
const ttsPitchVal = document.getElementById('ttsPitchVal');
const ttsVolumeVal = document.getElementById('ttsVolumeVal');
const fontSizeSelect = document.getElementById('fontSize');
const designSelect = document.getElementById('design');
const themeSelect = document.getElementById('theme');
const scrollSpeedSelect = document.getElementById('scrollSpeed');
const exportTxtBtn = document.getElementById('exportTxtBtn');
const exportCsvBtn = document.getElementById('exportCsvBtn');
const userRankingEl = document.getElementById('userRanking');
const settingRememberProgramId = document.getElementById('settingRememberProgramId');
const settingAutoScroll = document.getElementById('settingAutoScroll');
const settingMaxComments = document.getElementById('settingMaxComments');
const settingNgEnabled = document.getElementById('settingNgEnabled');
const settingNgWords = document.getElementById('settingNgWords');
const settingShowUserName = document.getElementById('settingShowUserName');
const settingKotehanId = document.getElementById('settingKotehanId');
const settingKotehanName = document.getElementById('settingKotehanName');
const settingKotehanAdd = document.getElementById('settingKotehanAdd');
const settingKotehanList = document.getElementById('settingKotehanList');

// コテハン: user:12345 または hashed_id -> 表示名
let kotehanMap = {};

// === ユーティリティ ===
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function getWsUrl(programId) {
  // file:// で開いている場合はバックエンド固定ポートへ接続
  const host = (window.location.protocol === 'file:' || !window.location.host)
    ? '127.0.0.1:8766'
    : window.location.host;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${host}/ws/${programId}`;
}

function getApiBase() {
  return (window.location.protocol === 'file:' || !window.location.host)
    ? 'http://127.0.0.1:8766'
    : (window.location.protocol + '//' + window.location.host);
}

function setStatus(status, text) {
  statusEl.className = `status ${status}`;
  statusText.textContent = text;
}

// === NGワード・フィルタ・ハイライト ===
function getNgWords() {
  return (ngWordsInput ? ngWordsInput.value : '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

function getHighlightWords() {
  return highlightWordsInput.value.split(',').map(s => s.trim()).filter(Boolean);
}

function isNgComment(content) {
  if (settingNgEnabled && !settingNgEnabled.checked) return false;
  const ng = getNgWords();
  if (!ng.length) return false;
  const lower = content.toLowerCase();
  return ng.some(word => lower.includes(word));
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightText(text) {
  const words = getHighlightWords();
  if (!words.length) return escapeHtml(text);
  let result = escapeHtml(text);
  words.forEach(word => {
    if (!word) return;
    const escaped = escapeRegex(escapeHtml(word));
    result = result.replace(new RegExp(`(${escaped})`, 'gi'), '<mark class="highlight">$1</mark>');
  });
  return result;
}

// === ユーザーランキング更新 ===
function updateUserRanking() {
  const sorted = Object.entries(userCommentCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  userRankingEl.innerHTML = sorted.map(([user, count], i) =>
    `<div class="rank-item">${i + 1}. ${escapeHtml(user)}: ${count}</div>`
  ).join('') || '<span class="muted">-</span>';
}

// === 検索・フィルタ適用 ===
function isCommentVisible(commentData) {
  const search = searchInput.value.trim().toLowerCase();
  const userFilter = filterUser.value.trim();
  if (search && !commentData.content.toLowerCase().includes(search)) return false;
  if (userFilter) {
    const user = commentData.raw_user_id > 0 ? `user:${commentData.raw_user_id}` : commentData.hashed_user_id;
    if (!user.includes(userFilter)) return false;
  }
  return true;
}

// === コメント表示 ===
function createCommentElement(commentData, isPinned = false) {
  const item = document.createElement('div');
  item.className = 'comment-item' + (isPinned ? ' pinned' : '');
  item.dataset.id = commentData.id;

  const color = typeof commentData.color === 'string' && commentData.color.startsWith('#')
    ? commentData.color : commentData.color;
  item.setAttribute('data-color', color.startsWith('#') ? 'custom' : color);

  const userKey = commentData.raw_user_id > 0
    ? `user:${commentData.raw_user_id}` : (commentData.hashed_user_id || '');
  const userDisplay = userKey || '匿名';
  const showUserName = !settingShowUserName || settingShowUserName.checked;
  const fallbackName = showUserName ? (commentData.user_name || commentData.nickname) : null;
  const userName = kotehanMap[userKey] || fallbackName || userDisplay;
  const isPremium = commentData.account_status === 'Premium';

  item.dataset.userKey = userKey;
  item.dataset.fallbackName = fallbackName || userDisplay;

  const contentHtml = highlightText(commentData.content);
  const colorStyle = color.startsWith('#') ? `color: ${color}` : '';

  item.innerHTML = `
    <div class="comment-header">
      <span class="comment-no">#${commentData.no}</span>
      <span class="comment-user-label">ユーザー名:</span>
      <span class="comment-username" title="${escapeHtml(userDisplay)}">${escapeHtml(userName)}</span>
      ${isPremium ? '<span class="premium-badge">★</span>' : ''}
      ${isPinned ? '<button class="unpin-btn" title="ピン解除">📌</button>' : '<button class="pin-btn" title="ピン留め">📌</button>'}
    </div>
    <div class="comment-content" style="${colorStyle}">${contentHtml}</div>
  `;

  if (isPremium) item.classList.add('premium');

  // ピン留めボタン
  const pinBtn = item.querySelector('.pin-btn, .unpin-btn');
  if (pinBtn) {
    pinBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isPinned) {
        unpinComment(commentData.id);
      } else {
        pinComment(commentData);
      }
    });
  }

  item.addEventListener('click', (e) => {
    if (e.target.closest('.pin-btn, .unpin-btn')) return;
    const text = commentData.content;
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      const el = item.querySelector('.comment-content');
      if (el) { el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 400); }
    }).catch(() => {});
  });

  return item;
}

function pinComment(commentData) {
  if (pinnedComments.some(c => c.id === commentData.id)) return;
  pinnedComments.push(commentData);
  renderPinnedComments();
  pinnedCountEl.textContent = pinnedComments.length;
}

function unpinComment(commentId) {
  pinnedComments = pinnedComments.filter(c => c.id !== commentId);
  renderPinnedComments();
  pinnedCountEl.textContent = pinnedComments.length;
}

function updateUserNameForUser(rawUserId, userName) {
  const userKey = `user:${rawUserId}`;
  comments.forEach(c => {
    if (c.raw_user_id === rawUserId) c.user_name = userName;
  });
  pinnedComments.forEach(c => {
    if (c.raw_user_id === rawUserId) c.user_name = userName;
  });
  const displayName = kotehanMap[userKey] || userName;
  const updateSpans = (container) => {
    if (!container) return;
    container.querySelectorAll('.comment-item').forEach(el => {
      if (el.dataset.userKey === userKey) {
        el.dataset.fallbackName = userName;
        const span = el.querySelector('.comment-username');
        if (span) span.textContent = displayName;
      }
    });
  };
  updateSpans(commentList);
  updateSpans(pinnedCommentsEl);
}

function refreshKotehanDisplay(updateFallback = false) {
  const updateContainer = (container) => {
    if (!container) return;
    container.querySelectorAll('.comment-item').forEach(item => {
      const key = item.dataset.userKey;
      if (key === undefined) return;
      if (updateFallback) {
        const id = item.dataset.id;
        const c = comments.find(x => String(x.id) === String(id)) || pinnedComments.find(x => String(x.id) === String(id));
        if (c) {
          const showUserName = !settingShowUserName || settingShowUserName.checked;
          item.dataset.fallbackName = showUserName ? (c.user_name || c.nickname) || (c.raw_user_id > 0 ? `user:${c.raw_user_id}` : c.hashed_user_id || '匿名') : (c.raw_user_id > 0 ? `user:${c.raw_user_id}` : c.hashed_user_id || '匿名');
        }
      }
      const span = item.querySelector('.comment-username');
      if (span) span.textContent = kotehanMap[key] || item.dataset.fallbackName || key || '匿名';
    });
  };
  updateContainer(commentList);
  updateContainer(pinnedCommentsEl);
}

const KOTEHAN_STORAGE_KEY = 'nicoViewer_kotehan';
function loadKotehanMap() {
  try {
    const raw = localStorage.getItem(KOTEHAN_STORAGE_KEY);
    if (raw) kotehanMap = JSON.parse(raw);
    else kotehanMap = {};
  } catch (e) { kotehanMap = {}; }
}
function saveKotehanMap() {
  try { localStorage.setItem(KOTEHAN_STORAGE_KEY, JSON.stringify(kotehanMap)); } catch (e) {}
}
function renderKotehanList() {
  if (!settingKotehanList) return;
  settingKotehanList.innerHTML = Object.entries(kotehanMap).map(([id, name]) =>
    `<div class="menu-kotehan-row"><span class="menu-kotehan-id">${escapeHtml(id)}</span><span class="menu-kotehan-name">${escapeHtml(name)}</span><button type="button" class="btn btn-small menu-kotehan-del" data-kotehan-id="${escapeHtml(id)}">削除</button></div>`
  ).join('') || '<span class="muted">（未登録）</span>';
  settingKotehanList.querySelectorAll('.menu-kotehan-del').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.kotehanId;
      delete kotehanMap[id];
      saveKotehanMap();
      renderKotehanList();
      refreshKotehanDisplay(true);
    });
  });
}

function renderPinnedComments() {
  pinnedCommentsEl.innerHTML = '';
  pinnedComments.forEach(c => {
    pinnedCommentsEl.appendChild(createCommentElement(c, true));
  });
}

function addComment(commentData) {
  if (!commentData || typeof commentData.content !== 'string') return;
  if (isNgComment(commentData.content)) return;
  if (comments.some(c => c.id === commentData.id)) return;

  commentPlaceholder.classList.add('hidden');

  // ユーザーカウント
  const userKey = commentData.raw_user_id > 0 ? `user:${commentData.raw_user_id}` : commentData.hashed_user_id;
  userCommentCounts[userKey] = (userCommentCounts[userKey] || 0) + 1;
  updateUserRanking();

  comments.push(commentData);
  commentCountEl.textContent = comments.length;

  const item = createCommentElement(commentData);
  if (!isCommentVisible(commentData)) item.style.display = 'none';
  item.dataset.rawContent = commentData.content;
  item.dataset.user = userKey;
  item.classList.add('comment-click-copy');
  commentList.appendChild(item);

  const maxComments = parseInt(maxCommentsInput.value, 10) || 200;
  while (commentList.children.length > maxComments) {
    commentList.removeChild(commentList.firstChild);
  }

  // 自動スクロール（速度調整）
  const scrollEl = commentScrollInner || commentContainer;
  if (autoScrollCheckbox.checked && scrollEl) {
    const speed = parseInt(scrollSpeedSelect.value, 10) || 0;
    if (speed === 0) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    } else {
      if (scrollTimeout) clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(() => {
        scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
      }, speed);
    }
  }

  // TTS
  if (!ttsEnabledCheckbox.checked) return;
  const maxLen = parseInt(ttsMaxChars && ttsMaxChars.value ? ttsMaxChars.value : 200, 10) || 200;
  const content = commentData.content.replace(/[^\w\s\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf]/g, '').trim();
  if (content.length === 0 || maxLen < 1) return;
  if (ttsHighlightOnly && ttsHighlightOnly.checked) {
    const words = getHighlightWords();
    if (words.length === 0) return;
    const lower = content.toLowerCase();
    if (!words.some(w => lower.includes(w.trim().toLowerCase()))) return;
  }
  const contentTrim = content.slice(0, maxLen);
  const engine = ttsEngineSelect.value;
  if (engine === 'browser' && 'speechSynthesis' in window) {
    const utterance = new SpeechSynthesisUtterance(contentTrim);
    utterance.lang = 'ja-JP';
    utterance.rate = 1.0;
    window.speechSynthesis.speak(utterance);
  } else if (engine === 'voicevox') {
    ttsQueue.push({ text: contentTrim });
    processTtsQueue();
  }
}

// 読み上げ設定を API に反映（URL・パス）
function syncVoicevoxSettingsToApi() {
  if (!usePyWebViewApi()) return;
  const api = window.pywebview.api;
  if (voicevoxUrl && voicevoxUrl.value) {
    const u = voicevoxUrl.value.trim();
    api.set_voicevox_url(u || 'http://127.0.0.1:50021');
  }
  if (voicevoxPath && voicevoxPath.value) api.set_voicevox_path(voicevoxPath.value.trim());
}

// 読み上げ設定を localStorage に保存
function saveTtsSettings() {
  const o = {};
  if (voicevoxUrl) o.voicevoxUrl = voicevoxUrl.value.trim();
  if (voicevoxPath) o.voicevoxPath = voicevoxPath.value.trim();
  if (ttsHighlightOnly) o.ttsHighlightOnly = ttsHighlightOnly.checked;
  if (ttsSpeed) o.ttsSpeed = ttsSpeed.value;
  if (ttsPitch) o.ttsPitch = ttsPitch.value;
  if (ttsVolume) o.ttsVolume = ttsVolume.value;
  if (ttsMaxChars) o.ttsMaxChars = ttsMaxChars.value;
  try { localStorage.setItem('nicoViewer_tts', JSON.stringify(o)); } catch (e) {}
}

// 読み上げ設定を localStorage から復元し、API から自動起動設定を取得
function loadTtsSettings() {
  try {
    const raw = localStorage.getItem('nicoViewer_tts');
    if (raw) {
      const o = JSON.parse(raw);
      if (voicevoxUrl && o.voicevoxUrl != null) voicevoxUrl.value = o.voicevoxUrl;
      if (voicevoxPath && o.voicevoxPath != null) voicevoxPath.value = o.voicevoxPath;
      if (ttsSpeed && o.ttsSpeed != null) ttsSpeed.value = o.ttsSpeed;
      if (ttsPitch && o.ttsPitch != null) ttsPitch.value = o.ttsPitch;
      if (ttsVolume && o.ttsVolume != null) ttsVolume.value = o.ttsVolume;
      if (ttsMaxChars && o.ttsMaxChars != null) ttsMaxChars.value = o.ttsMaxChars;
      if (ttsHighlightOnly && o.ttsHighlightOnly != null) ttsHighlightOnly.checked = o.ttsHighlightOnly;
    }
    if (ttsSpeedVal && ttsSpeed) ttsSpeedVal.textContent = ttsSpeed.value;
    if (ttsPitchVal && ttsPitch) ttsPitchVal.textContent = ttsPitch.value;
    if (ttsVolumeVal && ttsVolume) ttsVolumeVal.textContent = ttsVolume.value;
    if (usePyWebViewApi() && window.pywebview.api.get_voicevox_auto_launch) {
      try {
        const res = JSON.parse(window.pywebview.api.get_voicevox_auto_launch());
        if (voicevoxAutoLaunch) voicevoxAutoLaunch.checked = res.auto_launch !== false;
      } catch (e) {}
    }
  } catch (e) {}
}

// VOICEVOX 話者一覧を取得してセレクトを埋める
async function loadTtsSpeakers() {
  syncVoicevoxSettingsToApi();
  ttsSpeakerSelect.innerHTML = '<option value="1">読み込み中...</option>';
  try {
    let data;
    if (usePyWebViewApi()) {
      const raw = window.pywebview.api.get_tts_speakers();
      data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } else {
      const base = getApiBase();
      const r = await fetch(base + '/api/tts/speakers');
      data = await r.json();
    }
    const speakers = Array.isArray(data) ? data : (data.speakers || []);
    const options = [];
    speakers.forEach(sp => {
      (sp.styles || []).forEach(style => {
        options.push(`<option value="${style.id}">${escapeHtml(sp.name)} - ${escapeHtml(style.name)}</option>`);
      });
    });
    ttsSpeakerSelect.innerHTML = options.length ? options.join('') : '<option value="1">VOICEVOX 未起動</option>';
  } catch (e) {
    ttsSpeakerSelect.innerHTML = '<option value="1">取得失敗</option>';
  }
}

// VOICEVOX 読み上げキューを順に再生
function processTtsQueue() {
  if (ttsPlaying || ttsQueue.length === 0) return;
  const { text } = ttsQueue.shift();
  const speaker = parseInt(ttsSpeakerSelect.value, 10) || 1;
  const speed = ttsSpeed && ttsSpeed.value ? parseFloat(ttsSpeed.value) : 1;
  const pitch = ttsPitch && ttsPitch.value ? parseFloat(ttsPitch.value) : 0;
  const volume = ttsVolume && ttsVolume.value ? parseFloat(ttsVolume.value) : 1;
  const maxChars = ttsMaxChars && ttsMaxChars.value ? parseInt(ttsMaxChars.value, 10) : 200;
  if (usePyWebViewApi()) {
    window.pywebview.api.tts_speak(text, speaker, speed, pitch, volume, maxChars);
    return;
  }
  ttsPlaying = true;
  const base = getApiBase();
  fetch(base + '/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, speaker }),
  })
    .then(r => {
      if (!r.ok) throw new Error('TTS failed');
      return r.blob();
    })
    .then(blob => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        ttsPlaying = false;
        processTtsQueue();
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        ttsPlaying = false;
        processTtsQueue();
      };
      audio.play();
    })
    .catch(() => {
      ttsPlaying = false;
      processTtsQueue();
    });
}

// 検索・フィルタ変更時に表示を更新
function applyFilters() {
  const search = searchInput.value.trim().toLowerCase();
  const userFilter = filterUser.value.trim();
  commentList.querySelectorAll('.comment-item').forEach(el => {
    el.style.display = '';
    const content = (el.dataset.rawContent || '').toLowerCase();
    const user = el.dataset.user || '';
    if (search && !content.includes(search)) el.style.display = 'none';
    else if (userFilter && !user.includes(userFilter)) el.style.display = 'none';
  });
}

// === エクスポート ===
function exportTxt() {
  const lines = comments.map(c => `[${c.at}] #${c.no} ${c.raw_user_id > 0 ? 'user:' + c.raw_user_id : c.hashed_user_id}: ${c.content}`);
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  downloadBlob(blob, `comments_${Date.now()}.txt`);
}

function exportCsv() {
  const headers = ['時間', 'No', 'ユーザー', 'コメント'];
  const rows = comments.map(c => [
    c.at,
    c.no,
    c.raw_user_id > 0 ? `user:${c.raw_user_id}` : c.hashed_user_id,
    `"${c.content.replace(/"/g, '""')}"`
  ]);
  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `comments_${Date.now()}.csv`);
}

function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ポールで届いたメッセージを1件処理
function handleStreamMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'comment':
      if (msg.data != null) addComment(msg.data);
      break;
    case 'program_info':
      if (msg.data == null) break;
      programInfo = msg.data;
      programTitle.textContent = msg.data.title ?? '-';
      programStatus.textContent = msg.data.status || '';
      programStatus.className = 'status-badge ' + (msg.data.status === 'ON_AIR' ? 'live' : '');
      if (statWatchCount) statWatchCount.textContent = msg.data.watch_count != null ? String(msg.data.watch_count) : '-';
      if (statActiveCount) statActiveCount.textContent = msg.data.active_count != null ? String(msg.data.active_count) : '-';
      if (statCommunityLevel) statCommunityLevel.textContent = msg.data.community_level != null ? String(msg.data.community_level) : '-';
      break;
    case 'error':
      setStatus('error', msg.message || 'エラー');
      break;
    case 'stream_ended':
      setStatus('', 'ストリーム終了');
      disconnectBtn.disabled = true;
      if (pollIntervalId) { clearInterval(pollIntervalId); pollIntervalId = null; }
      break;
    case 'user_name_update':
      if (msg.raw_user_id != null) updateUserNameForUser(msg.raw_user_id, msg.user_name);
      break;
  }
}

// PyWebView API 用ポールループ（コメント取得 + TTS 結果再生）
function pollLoop() {
  const api = window.pywebview && window.pywebview.api;
  if (!api) return;
  try {
    const raw = api.poll_comments();
    if (raw) {
      let msgs;
      try {
        msgs = JSON.parse(raw);
      } catch (e) {
        return;
      }
      if (Array.isArray(msgs)) {
        msgs.forEach(m => {
          try {
            handleStreamMessage(m);
          } catch (e) { /* 1件失敗しても他を続行 */ }
        });
      }
    }
    if (!ttsPlaying && api.poll_tts_result) {
      const b64 = api.poll_tts_result();
      if (b64) {
        ttsPlaying = true;
        const audio = new Audio('data:audio/wav;base64,' + b64);
        audio.onended = () => { ttsPlaying = false; processTtsQueue(); };
        audio.onerror = () => { ttsPlaying = false; processTtsQueue(); };
        audio.play();
      }
    }
  } catch (e) { /* ignore */ }
}

// === 接続 ===
function connect() {
  const programId = programIdInput.value.trim();
  if (!programId) {
    setStatus('error', '放送IDを入力してください');
    return;
  }
  if (!programId.startsWith('lv') && !programId.startsWith('ch')) {
    setStatus('error', 'lv または ch で始まるIDを入力してください');
    return;
  }

  const remember = settingRememberProgramId ? settingRememberProgramId.checked : true;
  if (remember) try { localStorage.setItem('nicoViewer_lastProgramId', programId); } catch (e) {}

  connectBtn.disabled = true;
  connectBtn.querySelector('.btn-text').hidden = true;
  connectBtn.querySelector('.btn-loading').hidden = false;
  setStatus('', '接続中...');

  comments = [];
  pinnedComments = [];
  userCommentCounts = {};
  commentList.innerHTML = '';
  pinnedCommentsEl.innerHTML = '';
  commentCountEl.textContent = '0';
  pinnedCountEl.textContent = '0';
  updateUserRanking();
  commentPlaceholder.classList.remove('hidden');
  if (statWatchCount) statWatchCount.textContent = '-';
  if (statActiveCount) statActiveCount.textContent = '-';
  if (statCommunityLevel) statCommunityLevel.textContent = '-';

  if (usePyWebViewApi()) {
    let result;
    try {
      result = window.pywebview.api.connect(programId);
    } catch (e) {
      setStatus('error', '接続に失敗しました');
      connectBtn.disabled = false;
      connectBtn.querySelector('.btn-text').hidden = false;
      connectBtn.querySelector('.btn-loading').hidden = true;
      return;
    }
    if (typeof result === 'string' && result.startsWith('{')) {
      try {
        const parsed = JSON.parse(result);
        if (parsed && parsed.ok === false && parsed.error) {
          setStatus('error', parsed.error);
          connectBtn.disabled = false;
          connectBtn.querySelector('.btn-text').hidden = false;
          connectBtn.querySelector('.btn-loading').hidden = true;
          return;
        }
      } catch (e) { /* fall through to success */ }
    }
    setStatus('connected', '接続中');
    disconnectBtn.disabled = false;
    connectBtn.disabled = false;
    connectBtn.querySelector('.btn-text').hidden = false;
    connectBtn.querySelector('.btn-loading').hidden = true;
    if (pollIntervalId) clearInterval(pollIntervalId);
    pollIntervalId = setInterval(pollLoop, 100);
    return;
  }

  ws = new WebSocket(getWsUrl(programId));
  ws.onopen = () => {
    setStatus('connected', '接続中');
    disconnectBtn.disabled = false;
    connectBtn.disabled = false;
    connectBtn.querySelector('.btn-text').hidden = false;
    connectBtn.querySelector('.btn-loading').hidden = true;
  };
  ws.onmessage = (event) => {
    try {
      handleStreamMessage(JSON.parse(event.data));
    } catch (e) {
      console.error(e);
    }
  };
  ws.onerror = () => setStatus('error', '接続エラー');
  ws.onclose = () => {
    connectBtn.disabled = false;
    connectBtn.querySelector('.btn-text').hidden = false;
    connectBtn.querySelector('.btn-loading').hidden = true;
    if (statusEl.classList.contains('connected')) setStatus('', '切断されました');
    disconnectBtn.disabled = true;
  };
}

function disconnect() {
  if (usePyWebViewApi()) {
    if (window.pywebview && window.pywebview.api) window.pywebview.api.disconnect();
    if (pollIntervalId) { clearInterval(pollIntervalId); pollIntervalId = null; }
    setStatus('', '切断しました');
    disconnectBtn.disabled = true;
    connectBtn.disabled = false;
    connectBtn.querySelector('.btn-text').hidden = false;
    connectBtn.querySelector('.btn-loading').hidden = true;
    return;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'stop' }));
    ws.close();
  }
}

// === デザイン・テーマ・フォント ===
const DESIGN_STORAGE_KEY = 'nicoViewer_design';
const THEME_STORAGE_KEY = 'nicoViewer_theme';

function applyDesign(design) {
  document.body.classList.remove('design-default', 'design-2ch', 'design-pop');
  document.body.classList.add('design-' + (design === 'default' ? 'default' : design));
  if (design === 'default' && themeSelect) {
    applyTheme(themeSelect.value);
  } else {
    document.body.classList.remove('theme-dark', 'theme-light');
  }
  const themeRow = document.querySelector('.menu-option-design-theme');
  if (themeRow) themeRow.style.display = design === 'default' ? '' : 'none';
  try { localStorage.setItem(DESIGN_STORAGE_KEY, design); } catch (e) {}
}

function applyTheme(theme) {
  document.body.classList.remove('theme-dark', 'theme-light');
  document.body.classList.add('theme-' + theme);
  try { localStorage.setItem(THEME_STORAGE_KEY, theme); } catch (e) {}
}

function applyFontSize(size) {
  document.documentElement.style.setProperty('--comment-font-size', size + 'px');
}

// === 常に前面（PyWebView連携） ===
function setAlwaysOnTop(value) {
  if (window.pywebview && window.pywebview.api) {
    window.pywebview.api.set_always_on_top(value);
  }
}

// === イベント ===
connectBtn.addEventListener('click', connect);
disconnectBtn.addEventListener('click', disconnect);
programIdInput.addEventListener('keypress', e => { if (e.key === 'Enter') connect(); });

searchInput.addEventListener('input', applyFilters);
filterUser.addEventListener('input', applyFilters);
ngWordsInput.addEventListener('input', () => { try { localStorage.setItem('nicoViewer_ngWords', ngWordsInput.value); } catch (e) {} });
highlightWordsInput.addEventListener('input', () => {
  commentList.querySelectorAll('.comment-item').forEach(el => {
    const content = el.dataset.rawContent || '';
    const contentEl = el.querySelector('.comment-content');
    const colorStyle = contentEl.style.cssText;
    contentEl.innerHTML = highlightText(content);
    contentEl.style.cssText = colorStyle;
  });
});

alwaysOnTopCheckbox.addEventListener('change', e => {
  setAlwaysOnTop(e.target.checked);
});

function updateTtsSpeakerVisibility() {
  ttsSpeakerLabel.style.display = ttsEngineSelect.value === 'voicevox' ? '' : 'none';
}
ttsEngineSelect.addEventListener('change', updateTtsSpeakerVisibility);
if (ttsHighlightOnly) ttsHighlightOnly.addEventListener('change', saveTtsSettings);

if (voicevoxUrl) {
  voicevoxUrl.addEventListener('change', () => { saveTtsSettings(); syncVoicevoxSettingsToApi(); });
  voicevoxUrl.addEventListener('blur', () => { saveTtsSettings(); syncVoicevoxSettingsToApi(); });
}
if (voicevoxPath) {
  voicevoxPath.addEventListener('change', () => { saveTtsSettings(); syncVoicevoxSettingsToApi(); });
  voicevoxPath.addEventListener('blur', () => { saveTtsSettings(); syncVoicevoxSettingsToApi(); });
}
if (voicevoxDetectBtn) {
  voicevoxDetectBtn.addEventListener('click', () => {
    if (!usePyWebViewApi()) return;
    const raw = window.pywebview.api.detect_voicevox_path();
    let arr = [];
    try { arr = JSON.parse(raw); } catch (e) {}
    if (arr.length > 0) {
      voicevoxPath.value = arr[0];
      window.pywebview.api.set_voicevox_path(arr[0]);
      saveTtsSettings();
    } else {
      voicevoxPath.placeholder = '見つかりませんでした';
    }
  });
}
if (voicevoxAutoLaunch) {
  voicevoxAutoLaunch.addEventListener('change', () => {
    if (usePyWebViewApi() && window.pywebview.api.set_voicevox_auto_launch) {
      window.pywebview.api.set_voicevox_auto_launch(voicevoxAutoLaunch.checked);
    }
  });
}
if (voicevoxLaunchBtn) {
  voicevoxLaunchBtn.addEventListener('click', () => {
    if (!usePyWebViewApi()) return;
    saveTtsSettings();
    syncVoicevoxSettingsToApi();
    const raw = window.pywebview.api.launch_voicevox();
    try {
      const res = JSON.parse(raw);
      if (res && !res.ok) alert(res.error || '起動に失敗しました');
    } catch (e) {}
  });
}
if (ttsSpeed) {
  ttsSpeed.addEventListener('input', () => { if (ttsSpeedVal) ttsSpeedVal.textContent = ttsSpeed.value; saveTtsSettings(); });
}
if (ttsPitch) {
  ttsPitch.addEventListener('input', () => { if (ttsPitchVal) ttsPitchVal.textContent = ttsPitch.value; saveTtsSettings(); });
}
if (ttsVolume) {
  ttsVolume.addEventListener('input', () => { if (ttsVolumeVal) ttsVolumeVal.textContent = ttsVolume.value; saveTtsSettings(); });
}
if (ttsMaxChars) ttsMaxChars.addEventListener('change', saveTtsSettings);

fontSizeSelect.addEventListener('change', e => {
  applyFontSize(e.target.value);
});

if (designSelect) {
  designSelect.addEventListener('change', e => {
    applyDesign(e.target.value);
  });
}
themeSelect.addEventListener('change', e => {
  applyTheme(e.target.value);
});

scrollSpeedSelect.addEventListener('change', () => {});

exportTxtBtn.addEventListener('click', exportTxt);
exportCsvBtn.addEventListener('click', exportCsv);

// ヘルプモーダル
const helpModal = document.getElementById('helpModal');
const helpModalTitle = document.getElementById('helpModalTitle');
const helpModalBody = document.getElementById('helpModalBody');
const helpModalClose = document.getElementById('helpModalClose');
const helpUsageBtn = document.getElementById('helpUsageBtn');
const helpAboutBtn = document.getElementById('helpAboutBtn');
const helpCheckUpdateBtn = document.getElementById('helpCheckUpdateBtn');

function showHelpModal(title, bodyHtml) {
  if (!helpModal || !helpModalTitle || !helpModalBody) return;
  helpModalTitle.textContent = title;
  helpModalBody.innerHTML = bodyHtml;
  helpModal.hidden = false;
  helpModal.setAttribute('aria-hidden', 'false');
}

function closeHelpModal() {
  if (!helpModal) return;
  helpModal.hidden = true;
  helpModal.setAttribute('aria-hidden', 'true');
}

const HELP_USAGE_HTML = `<p><strong>接続</strong></p>
<p>放送ID（lv または ch で始まるID）を入力して「接続」をクリックします。<kbd>Ctrl</kbd>+<kbd>Enter</kbd> でも接続できます。</p>
<p><strong>切断</strong></p>
<p>「切断」ボタンまたは <kbd>Esc</kbd> キーで切断します。</p>
<p><strong>コメント操作</strong></p>
<p>コメントをクリックでクリップボードにコピー。📌ボタンでピン留めできます。</p>
<p><strong>ツールバー</strong></p>
<p>検索・ユーザーフィルタ・NGワード・ハイライトはツールバーの入力欄で設定します。詳細は「設定」メニューから。</p>
<p><strong>読み上げ</strong></p>
<p>「表示」メニューで読み上げを有効にし、VOICEVOX の場合は「読み上げ」メニューで話者・速度などを設定できます。</p>`;

let appVersion = '';
function buildAboutHtml() {
  const v = appVersion ? `バージョン ${appVersion}` : '';
  return `<p><strong>ニコ生コメントビュアー</strong> ${v}</p>
<p>配信者向けデスクトップアプリです。ニコニコ生放送のコメントを表示・検索・ピン留め・読み上げ（VOICEVOX対応）できます。</p>
<p>PyWebView + NDGRClient で動作しています。</p>`;
}

function showUpdateResult(data) {
  if (!helpModal || !helpModalTitle || !helpModalBody) return;
  if (data.current) appVersion = data.current;
  helpModalTitle.textContent = 'アップデートを確認';
  let html = '';
  if (!data.ok) {
    html = `<p>確認に失敗しました。</p><p>${escapeHtml(data.error || '')}</p><p>現在のバージョン: ${escapeHtml(data.current || '')}</p>`;
  } else if (data.update_available) {
    html = `<p><strong>新しいバージョンがあります</strong></p>
<p>現在: ${escapeHtml(data.current || '')} → 最新: ${escapeHtml(data.latest || '')}</p>
<p><a href="${(data.url || '#').replace(/"/g, '&quot;')}" target="_blank" rel="noopener">リリースページを開く</a></p>
${data.body ? `<p class="help-update-body">${escapeHtml(data.body).replace(/\n/g, '<br>')}</p>` : ''}`;
  } else {
    html = `<p>お使いのバージョンは最新です。</p><p>現在のバージョン: ${escapeHtml(data.current || '')}</p>`;
    if (data.message) html += `<p class="muted">${escapeHtml(data.message)}</p>`;
  }
  helpModalBody.innerHTML = html;
  helpModal.hidden = false;
  helpModal.setAttribute('aria-hidden', 'false');
}

if (helpUsageBtn) helpUsageBtn.addEventListener('click', () => { showHelpModal('使い方', HELP_USAGE_HTML); });
if (helpAboutBtn) {
  helpAboutBtn.addEventListener('click', () => {
    if (!appVersion && window.pywebview && window.pywebview.api) {
      try {
        const raw = window.pywebview.api.get_version();
        const data = JSON.parse(raw);
        if (data && data.version) appVersion = data.version;
      } catch (e) {}
    }
    showHelpModal('バージョン情報', buildAboutHtml());
  });
}
if (helpCheckUpdateBtn) {
  helpCheckUpdateBtn.addEventListener('click', () => {
    showHelpModal('アップデートを確認', '<p>確認中...</p>');
    if (!window.pywebview || !window.pywebview.api) {
      helpModalBody.innerHTML = '<p>この環境ではアップデート確認ができません。</p>';
      return;
    }
    try {
      const raw = window.pywebview.api.check_update();
      if (typeof raw !== 'string' || !raw.trim()) {
        helpModalBody.innerHTML = '<p>確認に失敗しました。（応答がありません）</p>';
        return;
      }
      const trimmed = raw.trim();
      if (!trimmed.startsWith('{')) {
        helpModalBody.innerHTML = '<p>確認に失敗しました。</p><p class="muted">' + escapeHtml(trimmed.substring(0, 300)) + '</p>';
        return;
      }
      const data = JSON.parse(raw);
      showUpdateResult(data);
    } catch (e) {
      const msg = (e && e.message) ? e.message : '不明なエラー';
      helpModalBody.innerHTML = '<p>確認に失敗しました。</p><p class="muted">' + escapeHtml(String(msg)) + '</p>';
    }
  });
}
if (helpModalClose) helpModalClose.addEventListener('click', closeHelpModal);
if (helpModal) {
  const backdrop = helpModal.querySelector('.help-modal-backdrop');
  if (backdrop) backdrop.addEventListener('click', closeHelpModal);
}

// 前回の放送IDを復元
try {
  const remember = localStorage.getItem('nicoViewer_rememberProgramId');
  if (settingRememberProgramId) settingRememberProgramId.checked = remember !== 'false';
  const last = localStorage.getItem('nicoViewer_lastProgramId');
  if (last && programIdInput && (settingRememberProgramId ? settingRememberProgramId.checked : true)) programIdInput.value = last;
} catch (e) {}

// NG・表示・コテハンの初期読み込み
try {
  if (settingNgEnabled) settingNgEnabled.checked = localStorage.getItem('nicoViewer_ngEnabled') !== 'false';
  const ngWords = localStorage.getItem('nicoViewer_ngWords');
  if (ngWords != null && ngWordsInput) ngWordsInput.value = ngWords;
  if (settingShowUserName) settingShowUserName.checked = localStorage.getItem('nicoViewer_showUserName') !== 'false';
} catch (e) {}
loadKotehanMap();

// 設定メニュー ⇔ 実際のコントロールの同期
function syncSettingsFromControls() {
  if (!autoScrollCheckbox || !settingAutoScroll) return;
  settingAutoScroll.checked = autoScrollCheckbox.checked;
  if (settingMaxComments && maxCommentsInput) settingMaxComments.value = maxCommentsInput.value;
  if (settingNgWords && ngWordsInput) settingNgWords.value = ngWordsInput.value;
  if (settingNgEnabled) settingNgEnabled.checked = localStorage.getItem('nicoViewer_ngEnabled') !== 'false';
  if (settingShowUserName) settingShowUserName.checked = localStorage.getItem('nicoViewer_showUserName') !== 'false';
  renderKotehanList();
}
document.getElementById('menuSettings')?.addEventListener('mousedown', function syncOnOpen() { syncSettingsFromControls(); });
if (settingRememberProgramId) settingRememberProgramId.addEventListener('change', () => { try { localStorage.setItem('nicoViewer_rememberProgramId', settingRememberProgramId.checked ? 'true' : 'false'); } catch (e) {} });
if (settingAutoScroll) settingAutoScroll.addEventListener('change', () => { if (autoScrollCheckbox) autoScrollCheckbox.checked = settingAutoScroll.checked; });
if (settingMaxComments) settingMaxComments.addEventListener('change', () => { if (maxCommentsInput) maxCommentsInput.value = settingMaxComments.value; });
if (settingNgWords) settingNgWords.addEventListener('input', () => { if (ngWordsInput) ngWordsInput.value = settingNgWords.value; try { localStorage.setItem('nicoViewer_ngWords', settingNgWords.value); } catch (e) {} });
if (settingNgWords) settingNgWords.addEventListener('change', () => { if (ngWordsInput) ngWordsInput.value = settingNgWords.value; try { localStorage.setItem('nicoViewer_ngWords', settingNgWords.value); } catch (e) {} });
if (settingNgEnabled) settingNgEnabled.addEventListener('change', () => { try { localStorage.setItem('nicoViewer_ngEnabled', settingNgEnabled.checked ? 'true' : 'false'); } catch (e) {} });
if (settingShowUserName) settingShowUserName.addEventListener('change', () => { try { localStorage.setItem('nicoViewer_showUserName', settingShowUserName.checked ? 'true' : 'false'); refreshKotehanDisplay(true); } catch (e) {} });
if (settingKotehanAdd) settingKotehanAdd.addEventListener('click', () => {
  const id = (settingKotehanId && settingKotehanId.value ? settingKotehanId.value.trim() : '') || '';
  const name = (settingKotehanName && settingKotehanName.value ? settingKotehanName.value.trim() : '') || '';
  if (!id || !name) return;
  kotehanMap[id] = name;
  saveKotehanMap();
  if (settingKotehanId) settingKotehanId.value = '';
  if (settingKotehanName) settingKotehanName.value = '';
  renderKotehanList();
  refreshKotehanDisplay(true);
});

// キーボードショートカット
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (helpModal && !helpModal.hidden) {
      closeHelpModal();
      return;
    }
    disconnect();
    return;
  }
  if (e.ctrlKey && e.key === 'Enter') {
    e.preventDefault();
    connect();
  }
});

// 初期化（デザイン・テーマ・フォント）
const savedDesign = localStorage.getItem(DESIGN_STORAGE_KEY) || 'default';
if (designSelect) {
  designSelect.value = savedDesign;
  applyDesign(savedDesign);
}
const savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'dark';
if (themeSelect) themeSelect.value = savedTheme;
applyTheme(savedTheme);
applyFontSize(fontSizeSelect.value);
loadTtsSettings();
updateTtsSpeakerVisibility();
syncVoicevoxSettingsToApi();
loadTtsSpeakers();
syncSettingsFromControls();
