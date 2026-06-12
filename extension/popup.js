// extension/popup.js
const getEl = (id) => document.getElementById(id) || {
  set textContent(v) {}, set innerHTML(v) {}, set src(v) {}, set disabled(v) {}, set style(v) {},
  classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, click() {}
};

let appState = { videoData: null, downloadType: 'video', selectedQuality: null };
let currentEventSource = null;
let activeToast = null;

document.addEventListener('DOMContentLoaded', async () => {
  await init();
  setupGlobalListeners();
});

async function init() {
  await checkBackendHealth();
  await loadCurrentVideoData();
}

async function checkBackendHealth() {
  const pill = getEl('enginePill');
  try {
    await fetch('http://127.0.0.1:7777/api/health', { method: 'GET', signal: AbortSignal.timeout(2000) });
    pill.textContent = 'EngineX Activo';
    pill.classList.remove('nexa-pill--offline');
    pill.classList.add('nexa-pill--active');
  } catch (_) {
    pill.textContent = 'EngineX Offline';
    pill.classList.remove('nexa-pill--active');
    pill.classList.add('nexa-pill--offline');
  }
}

async function loadCurrentVideoData() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.url.includes('youtube.com/watch')) {
      showPlaceholder('Navega a un video de YouTube para comenzar');
      getEl('downloadBtn').disabled = true;
      return;
    }

    const responseData = await chrome.tabs.sendMessage(tab.id, { action: 'GET_VIDEO_DATA' });

    if (responseData && responseData.success) {
      appState.videoData = responseData;
      renderVideoInfo(responseData);
      renderQualityBadges();
      getEl('downloadBtn').disabled = false;
    } else {
      showPlaceholder('No se pudo extraer la información. Recarga la página.');
      getEl('downloadBtn').disabled = true;
    }
  } catch (error) {
    console.warn('[NexaPopup] Error:', error.message);
    showToast('Error de conexión con la pestaña', 'error');
    showPlaceholder('Error de conexión. Recarga la página de YouTube.');
    getEl('downloadBtn').disabled = true;
  }
}

function renderVideoInfo(data) {
  getEl('videoTitle').textContent = data.title || 'Título no disponible';
  getEl('durationBadge').textContent = data.duration ? formatDuration(data.duration) : '--:--';
  const thumb = getEl('videoThumbnail');
  thumb.src = (data.videoId && data.videoId !== 'unknown')
    ? `https://i.ytimg.com/vi/${data.videoId}/mqdefault.jpg`
    : 'assets/icons/thumbnail.jpg';
  thumb.style.display = 'block';
  
  const urlEl = getEl('videoUrl');
  if (data.videoId && data.videoId !== 'unknown') {
    urlEl.textContent = `youtube.com/watch?v=${data.videoId}`;
    urlEl.title = `https://www.youtube.com/watch?v=${data.videoId}`;
  } else {
    urlEl.textContent = 'URL no disponible';
  }
}

function calculateEstimatedSize(selectedQuality, allQualities, durationSeconds) {
  if (!selectedQuality || !durationSeconds) return null;
  const videoBitrate = selectedQuality.bitrate || 0;
  if (videoBitrate === 0) return null;
  let totalBitrate = videoBitrate;
  if (selectedQuality.type === 'video') {
    const bestAudio = allQualities.filter(q => q.type === 'audio').sort((a, b) => b.bitrate - a.bitrate)[0];
    totalBitrate += bestAudio?.bitrate || 128000;
  }
  const sizeBytes = (totalBitrate * durationSeconds) / 8;
  const sizeMB = (sizeBytes / (1024 * 1024)) * 1.03;
  return sizeMB < 1 ? '< 1 MB' : `~${Math.round(sizeMB)} MB`;
}

function renderQualityBadges() {
  const container = getEl('qualityBadges');
  const sizeTextEl = getEl('estimatedSizeText');
  if (!appState.videoData?.qualities) {
    container.innerHTML = '<div class="nexa-quality-badge nexa-quality-badge--placeholder">No disponible</div>';
    sizeTextEl.textContent = '';
    return;
  }
  const filtered = appState.videoData.qualities.filter(q => q.type === appState.downloadType);
  if (filtered.length === 0) {
    container.innerHTML = '<div class="nexa-quality-badge nexa-quality-badge--placeholder">Sin formatos</div>';
    sizeTextEl.textContent = '';
    appState.selectedQuality = null;
    return;
  }
  appState.selectedQuality = filtered[0];
  container.innerHTML = '';
  filtered.forEach((quality, index) => {
    const badge = document.createElement('div');
    badge.className = 'nexa-quality-badge' + (index === 0 ? ' nexa-quality-badge--active' : '');
    badge.textContent = quality.label;
    badge.dataset.itag = quality.itag;
    badge.addEventListener('click', () => {
      container.querySelectorAll('.nexa-quality-badge').forEach(b => b.classList.remove('nexa-quality-badge--active'));
      badge.classList.add('nexa-quality-badge--active');
      appState.selectedQuality = quality;
      updateEstimatedSize(quality);
    });
    container.appendChild(badge);
  });
  updateEstimatedSize(appState.selectedQuality);
}

function updateEstimatedSize(quality) {
  const sizeTextEl = getEl('estimatedSizeText');
  const size = calculateEstimatedSize(quality, appState.videoData?.qualities || [], appState.videoData?.duration);
  sizeTextEl.textContent = size ? `Tamaño estimado: ${size}` : '';
}

function setupGlobalListeners() {
  getEl('toggleVideo').addEventListener('click', () => {
    if (appState.downloadType === 'video') return;
    appState.downloadType = 'video';
    getEl('toggleVideo').classList.add('nexa-toggle--active');
    getEl('toggleAudio').classList.remove('nexa-toggle--active');
    renderQualityBadges();
  });
  getEl('toggleAudio').addEventListener('click', () => {
    if (appState.downloadType === 'audio') return;
    appState.downloadType = 'audio';
    getEl('toggleAudio').classList.add('nexa-toggle--active');
    getEl('toggleVideo').classList.remove('nexa-toggle--active');
    renderQualityBadges();
  });
  getEl('downloadBtn').addEventListener('click', handleDownloadOrCancel);

  // SOLUCIÓN SPA: Escuchar cambios de video desde el content script
  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'VIDEO_CHANGED') {
      console.log('[NexaPopup] Video cambiado, limpiando estado y recargando...');
      appState.videoData = null;
      appState.selectedQuality = null;
      loadCurrentVideoData();
    }
  });
}

async function handleDownloadOrCancel() {
  const downloadBtn = getEl('downloadBtn');
  if (downloadBtn.classList.contains('nexa-btn--canceling')) {
    await cancelCurrentDownload();
    return;
  }

  if (!appState.videoData || !appState.selectedQuality) return;
  const progressContainer = getEl('progressContainer');
  const progressBar = getEl('progressBar');
  const progressText = getEl('progressText');
  const progressSpeed = getEl('progressSpeed');

  downloadBtn.disabled = true;
  downloadBtn.textContent = 'Iniciando...';
  progressContainer.classList.add('is-active');
  progressBar.style.width = '0%';
  progressText.textContent = '0%';
  if (progressSpeed) progressSpeed.textContent = 'Conectando con el motor...';

  const videoUrl = appState.videoData.url || `https://www.youtube.com/watch?v=${appState.videoData.videoId}`;
  const payload = { url: videoUrl, type: appState.downloadType, quality: appState.selectedQuality.label };

  try {
    const response = await fetch('http://127.0.0.1:7777/api/download/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!result.success) throw new Error(result.error || 'Error al iniciar descarga');

    downloadBtn.classList.add('nexa-btn--canceling');
    downloadBtn.innerHTML = '<svg class="nexa-btn-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg> Cancelar';
    downloadBtn.disabled = false;

    if (progressSpeed) progressSpeed.textContent = 'Preparando archivos...';
    showToast('Descarga iniciada', 'info');
    connectToSSE(result.downloadId);
  } catch (error) {
    console.error('[NexaPopup] Error de descarga:', error);
    showToast(error.message, 'error');
    resetToInitialState();
  }
}

async function cancelCurrentDownload() {
  showToast('Cancelando descarga...', 'warning');
  resetToInitialState();
}

function connectToSSE(downloadId) {
  if (currentEventSource) currentEventSource.close();
  currentEventSource = new EventSource(`http://127.0.0.1:7777/api/download/progress/${downloadId}`);

  currentEventSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      console.log('[NexaPopup] Progreso SSE recibido:', data);
      
      const progressBar = getEl('progressBar');
      const progressText = getEl('progressText');
      const progressSpeed = getEl('progressSpeed');

      if (progressBar) progressBar.style.width = `${data.progress}%`;
      if (progressText) progressText.textContent = `${Math.round(data.progress)}%`;

      if (progressSpeed) {
        if (data.status === 'downloading') progressSpeed.textContent = `Descargando a ${data.speed}`;
        else if (data.status === 'completed') progressSpeed.textContent = 'Descarga finalizada';
        else if (data.status === 'error') progressSpeed.textContent = 'Error en el proceso';
        else if (data.status === 'cancelled') progressSpeed.textContent = 'Cancelada por el usuario';
      }

      if (data.status === 'completed') {
        currentEventSource.close();
        currentEventSource = null;
        showToast('Descarga completada con éxito', 'success', 5000);
        setTimeout(() => resetToInitialState(), 1500);
      } else if (data.status === 'error' || data.status === 'cancelled') {
        currentEventSource.close();
        currentEventSource = null;
        showToast(data.status === 'cancelled' ? 'Descarga cancelada' : (data.error || 'Error en la descarga'), 'error');
        resetToInitialState();
      }
    } catch (err) {
      console.error('[NexaPopup] Error parseando SSE:', err, event.data);
    }
  };

  currentEventSource.onerror = () => {
    console.error('[NexaPopup] Error de conexión SSE');
    if (currentEventSource) { currentEventSource.close(); currentEventSource = null; }
    showToast('Conexión SSE perdida', 'error');
    resetToInitialState();
  };
}

function resetToInitialState() {
  const downloadBtn = getEl('downloadBtn');
  const progressContainer = getEl('progressContainer');
  const progressBar = getEl('progressBar');
  const progressText = getEl('progressText');
  const progressSpeed = getEl('progressSpeed');

  if (downloadBtn) {
    downloadBtn.disabled = false;
    downloadBtn.classList.remove('nexa-btn--canceling');
    downloadBtn.innerHTML = '<svg class="nexa-btn-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg> Iniciar Descarga';
  }
  if (progressContainer) progressContainer.classList.remove('is-active');
  if (progressBar) { progressBar.style.width = '0%'; progressBar.style.background = ''; }
  if (progressText) progressText.textContent = '0%';
  if (progressSpeed) progressSpeed.textContent = '';
}

function showPlaceholder(message) {
  getEl('videoTitle').textContent = message;
  getEl('durationBadge').textContent = '--:--';
  const thumb = getEl('videoThumbnail');
  thumb.src = 'assets/icons/thumbnail.jpg';
  thumb.style.display = 'block';
  getEl('videoUrl').textContent = '--';
  const qualityContainer = getEl('qualityBadges');
  qualityContainer.innerHTML = '<div class="nexa-quality-badge nexa-quality-badge--placeholder">Detectando...</div>';
  getEl('estimatedSizeText').textContent = '';
}

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ═══════════════════════════════════════════════════════════════
// SISTEMA DE TOASTS (Uno solo a la vez)
// ═══════════════════════════════════════════════════════════════
function showToast(message, type = 'info', duration = 4000) {
  if (activeToast) { activeToast.remove(); activeToast = null; }

  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    container.className = 'nexa-toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `nexa-toast nexa-toast--${type}`;

  const icons = {
    info: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>',
    success: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z"/></svg>'
  };

  toast.innerHTML = `
    <div class="nexa-toast-icon">${icons[type] || icons.info}</div>
    <div class="nexa-toast-message">${message}</div>
    <svg class="nexa-toast-close" viewBox="0 0 24 24" fill="currentColor">
      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
    </svg>
  `;

  toast.querySelector('.nexa-toast-close').addEventListener('click', () => {
    if (activeToast === toast) { activeToast.remove(); activeToast = null; }
  });
  
  container.appendChild(toast);
  activeToast = toast;

  requestAnimationFrame(() => toast.classList.add('show'));
  if (duration > 0) setTimeout(() => {
    if (activeToast === toast) { activeToast.remove(); activeToast = null; }
  }, duration);
}