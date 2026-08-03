'use strict';
const REQUEST_EVENT = 'gpt-sync-discovery-request';
const RESPONSE_EVENT = 'gpt-sync-discovery-response';
function requestPage(options, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const effectiveTimeoutMs = Math.max(1000, Number(timeoutMs) || 90000);
    const timeout = setTimeout(() => { window.removeEventListener(RESPONSE_EVENT, onResponse); reject(new Error(`Timed out waiting for the ChatGPT page bridge after ${Math.round(effectiveTimeoutMs / 1000)} seconds.`)); }, effectiveTimeoutMs);
    function onResponse(event) {
      const detail = event.detail || {};
      if (detail.requestId !== requestId) return;
      clearTimeout(timeout); window.removeEventListener(RESPONSE_EVENT, onResponse);
      if (detail.ok) resolve(detail.result); else reject(Object.assign(new Error(detail.error || 'Request failed.'), { logs: detail.logs || [] }));
    }
    window.addEventListener(RESPONSE_EVENT, onResponse);
    window.dispatchEvent(new CustomEvent(REQUEST_EVENT, { detail: { requestId, ...options } }));
  });
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'GPT_SYNC_DISCOVER_PAGE') {
    requestPage({ action: 'discover', includeArchived: message.includeArchived !== false, pageSize: message.pageSize })
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error), logs: error?.logs || [] }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_ARCHIVE_PAGE') {
    requestPage({ action: 'archive', conversationId: message.conversationId })
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_RESOLVE_ASSET_PAGE') {
    requestPage({ action: 'resolveAsset', conversationId: message.conversationId, fileId: message.fileId }, message.timeoutMs)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_RESOLVE_PROJECT_FILE_PAGE') {
    requestPage({ action: 'resolveProjectFile', projectId: message.projectId, fileId: message.fileId }, message.timeoutMs)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_PROBE_PROJECT_FILE_RESOLVER_PAGE') {
    requestPage({ action: 'probeProjectFileResolver', projectId: message.projectId, fileId: message.fileId }, message.timeoutMs)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_RESOLVE_ASSET_DIAGNOSTIC_PAGE') {
    requestPage({ action: 'resolveAssetDiagnostic', conversationId: message.conversationId, fileId: message.fileId }, message.timeoutMs)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message?.type === 'GPT_SYNC_PROJECT_INVENTORY_PAGE') {
    requestPage({ action: 'projectInventory' })
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_DIAGNOSTICS_PAGE') {
    requestPage({ action: 'diagnostics' })
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
});
