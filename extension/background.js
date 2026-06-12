chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab.url) {
      if (tab.url.includes('youtube.com/watch')) {
        chrome.action.setBadgeText({ tabId: tabId, text: "NX" });
        chrome.action.setBadgeBackgroundColor({ tabId: tabId, color: "#a855f7" });
      } else {
        chrome.action.setBadgeText({ tabId: tabId, text: "" });
      }
    }
  });
  

  chrome.tabs.onActivated.addListener((activeInfo) => {
    chrome.tabs.get(activeInfo.tabId, (tab) => {
      if (!tab.url || !tab.url.includes('youtube.com/watch')) {
        chrome.action.setBadgeText({ tabId: activeInfo.tabId, text: "" });
      } else {
        chrome.action.setBadgeText({ tabId: activeInfo.tabId, text: "NX" });
        chrome.action.setBadgeBackgroundColor({ tabId: activeInfo.tabId, color: "#a855f7" });
      }
    });
  });

  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'LOG_EVENT') {
      // Reenviar al EngineX via fetch
      fetch('http://127.0.0.1:7777/api/download/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level: request.level, message: request.message }),
      }).catch(() => {});
    }
  });