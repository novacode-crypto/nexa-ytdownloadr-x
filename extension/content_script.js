/**
 * content_script.js — Isolated world
 * Puente entre popup.js y injector.js (MAIN world).
 */
console.log('[NexaContent] Content script cargado.');

// ─── SOLICITUD PUNTUAL DEL POPUP ──────────────────────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action !== 'GET_VIDEO_DATA') return;
  
  console.log('[NexaContent] GET_VIDEO_DATA → reenviando al injector...');
  window.postMessage({ type: 'NEXA_REQUEST_DATA' }, '*');
  
  const listener = (event) => {
    if (event.source !== window) return;
    if (event.data?.type !== 'NEXA_INJECTOR_DATA') return;
    
    window.removeEventListener('message', listener);
    clearTimeout(timeoutId);
    console.log('[NexaContent] Datos recibidos del injector:', event.data.payload);
    sendResponse(event.data.payload);
  };
  
  window.addEventListener('message', listener);
  
  const timeoutId = setTimeout(() => {
    window.removeEventListener('message', listener);
    console.warn('[NexaContent] Timeout: el injector no respondió.');
    sendResponse({ success: false, error: 'Timeout del inyector' });
  }, 6000);
  
  return true;
});

// ─── SPA NAVIGATION: propagar cambio de video al popup ───────────
window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  
  if (event.data?.type === 'NEXA_VIDEO_CHANGED') {
    const payload = event.data.payload;
    console.log('[NexaContent] Video cambiado:', payload?.videoId);
    
    try {
      sessionStorage.setItem('nexa_last_video', JSON.stringify(payload));
    } catch (_) {}

    if (payload?.success && payload?.videoId !== 'unknown') {
      chrome.runtime.sendMessage({ action: 'SET_NX_BADGE', isActive: true });
    }
    
    chrome.runtime.sendMessage({ action: 'VIDEO_CHANGED' });
  }
  
  if (event.data?.type === 'NEXA_INJECTOR_DATA') {
    const payload = event.data.payload;
    const isYouTubeVideo = payload?.success && payload?.videoId !== 'unknown';
    chrome.runtime.sendMessage({ action: 'SET_NX_BADGE', isActive: isYouTubeVideo });
  }
});