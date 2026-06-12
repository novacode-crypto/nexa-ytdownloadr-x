/**
 * injector.js — MAIN world
 * Lee datos del video de YouTube y responde al content_script via postMessage.
 * Soporta SPA navigation (YouTube no recarga la página al cambiar de video).
 */
(function () {
  'use strict';

  console.log('[NexaInjector] Cargado en MAIN world.');

  // ─── UTILIDADES ────────────────────────────────────────────────

  function getVideoIdFromUrl() {
    try {
      return new URLSearchParams(window.location.search).get('v') || 'unknown';
    } catch (_) { return 'unknown'; }
  }

  function waitForPlayerResponse(maxWaitMs = 5000) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        const pr = window.ytInitialPlayerResponse;
        const urlId = getVideoIdFromUrl();
        // Verificar que el playerResponse corresponda al video actual en la URL
        if (pr && pr.videoDetails && pr.videoDetails.videoId === urlId) {
          return resolve(pr);
        }
        if (Date.now() - start > maxWaitMs) {
          // Timeout: devolver lo que haya aunque no coincida
          return resolve(pr || null);
        }
        setTimeout(check, 150);
      };
      check();
    });
  }

  // ─── EXTRACCIÓN ────────────────────────────────────────────────

  function extractTitle(pr) {
    try { if (pr?.videoDetails?.title) return pr.videoDetails.title; } catch (_) {}
    try {
      const el = document.querySelector('h1.ytd-video-primary-info-renderer yt-formatted-string');
      if (el?.textContent) return el.textContent.trim();
    } catch (_) {}
    return 'Título no disponible';
  }

  function extractDuration(pr) {
    try {
      const raw = pr?.videoDetails?.lengthSeconds;
      if (raw) return parseInt(raw, 10);
    } catch (_) {}
    return 0;
  }

  function extractQualities(pr) {
    try {
      if (!pr?.streamingData) return [];
  
      const formats = [
        ...(pr.streamingData.formats || []),
        ...(pr.streamingData.adaptiveFormats || []),
      ];
  
      const videoMap = new Map();
      const audioMap = new Map();
  
      for (const f of formats) {
        const mime = f.mimeType || '';
        const isVideo = mime.startsWith('video/');
        const isAudio = mime.startsWith('audio/') && !isVideo;
        const bitrate = f.averageBitrate || f.bitrate || 0;
  
        // VIDEO: Solo 480p para arriba
        if (isVideo && f.qualityLabel && f.height) {
          if (f.height <= 480) continue; 
          const label = f.qualityLabel.replace(/(\d+p)\d+/, '$1');
          if (!videoMap.has(label) || bitrate > videoMap.get(label).bitrate) {
            videoMap.set(label, {
              type: 'video',
              itag: f.itag,
              label,
              bitrate,
              height: f.height,
              fps: f.fps || 30,
            });
          }
        }
  
        // AUDIO: Solo 128kbps para arriba
        if (isAudio) {
          const bitrateKbps = Math.round(bitrate / 1000);
          if (bitrateKbps < 128) continue; // Filtrar < 128kbps
  
          const label = `${bitrateKbps}kbps`;
          if (!audioMap.has(label) || bitrate > audioMap.get(label).bitrate) {
            audioMap.set(label, {
              type: 'audio',
              itag: f.itag,
              label,
              bitrate,
            });
          }
        }
      }
  
      const videos = [...videoMap.values()].sort((a, b) => b.height - a.height);
      const audios = [...audioMap.values()].sort((a, b) => b.bitrate - a.bitrate);
  
      return [...videos, ...audios];
    } catch (e) {
      console.error('[NexaInjector] Error extrayendo calidades:', e);
      return [];
    }
  }
  
  async function buildPayload() {
    const pr = await waitForPlayerResponse(5000);

    if (!pr) {
      return { success: false, error: 'ytInitialPlayerResponse no disponible' };
    }

    const videoId = pr.videoDetails?.videoId || getVideoIdFromUrl();
    const title = extractTitle(pr);
    const duration = extractDuration(pr);
    const qualities = extractQualities(pr);
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const thumbnail = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;

    console.log(`[NexaInjector] Video: "${title}" | Duración: ${duration}s | Calidades: ${qualities.length}`);

    return { success: true, videoId, title, duration, thumbnail, url, qualities };
  }

  // ─── LISTENER: solicitudes del content_script ──────────────────

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    if (event.data?.type !== 'NEXA_REQUEST_DATA') return;

    console.log('[NexaInjector] GET_VIDEO_DATA recibido.');
    const payload = await buildPayload();
    window.postMessage({ type: 'NEXA_INJECTOR_DATA', payload }, '*');
  });

  // ─── SPA NAVIGATION: YouTube cambia URL sin recargar ──────────
  // Escuchar el evento nativo de YouTube para navegación entre videos

  document.addEventListener('yt-navigate-finish', async () => {
    const videoId = getVideoIdFromUrl();
    if (!videoId || videoId === 'unknown') return;

    console.log('[NexaInjector] yt-navigate-finish detectado. Video:', videoId);

    // Esperar a que ytInitialPlayerResponse se actualice con el nuevo video
    const payload = await buildPayload();
    window.postMessage({ type: 'NEXA_VIDEO_CHANGED', payload }, '*');
  });

})();
