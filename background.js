'use strict';

const SCRIPT_IDS = { page: 'gpt-sync-worker-main', relay: 'gpt-sync-worker-relay' };
let activeBatch = null;
let rateLimitLevel = 0;
let rateLimitResumeRequested = false;
let activeDiagnostic = null;
let lastAssetResolverAt = 0;

const ARCHIVE_SPEED_PROFILES = {
  responsive: { assetDelayMs: 1500, label: 'Responsive', progressIntervalMs: 1200, reusedProgressEvery: 10 },
  balanced: { assetDelayMs: 400, label: 'Balanced', progressIntervalMs: 350, reusedProgressEvery: 3 },
  fast: { assetDelayMs: 75, label: 'Fast', progressIntervalMs: 100, reusedProgressEvery: 1 },
  lowImpact: { assetDelayMs: 2500, label: 'Low impact', progressIntervalMs: 1800, reusedProgressEvery: 15 }
};

async function getArchiveSpeedProfile() {
  const stored = await chrome.storage.local.get('archiveSpeed');
  const key = Object.prototype.hasOwnProperty.call(ARCHIVE_SPEED_PROFILES, stored.archiveSpeed) ? stored.archiveSpeed : 'responsive';
  return { key, ...ARCHIVE_SPEED_PROFILES[key] };
}

async function loadSyncCatalog() {
  const stored = await chrome.storage.local.get(['syncCatalog', 'batchArchiveState']);
  const catalog = stored.syncCatalog && typeof stored.syncCatalog === 'object' ? stored.syncCatalog : {};
  // Migrate the last successful v0.7.8 batch so the completed stress test becomes
  // the initial incremental-sync baseline without downloading it again.
  if (!Object.keys(catalog).length && Array.isArray(stored.batchArchiveState?.results)) {
    for (const result of stored.batchArchiveState.results) {
      if (!result?.id) continue;
      const updateTime = result?.metadata?.updateTime ?? result?.metadata?.update_time ?? null;
      catalog[String(result.id)] = {
        conversationId: String(result.id),
        title: String(result.title || result?.metadata?.title || 'Untitled conversation'),
        updateTime,
        completedAt: result.at || stored.batchArchiveState.finishedAt || new Date().toISOString(),
        folder: result?.saved?.folder || null,
        assetSummary: result?.saved?.assets || result?.metadata?.assetDownloadSummary || null,
        status: 'completed'
      };
    }
    await chrome.storage.local.set({ syncCatalog: catalog });
  }
  return catalog;
}

async function saveSyncCatalogEntry(item, metadata, saved) {
  const catalog = await loadSyncCatalog();
  catalog[String(item.id)] = {
    conversationId: String(item.id),
    title: String(item.title || metadata?.title || 'Untitled conversation'),
    updateTime: item.updateTime ?? metadata?.updateTime ?? metadata?.update_time ?? null,
    completedAt: new Date().toISOString(),
    folder: saved?.folder || null,
    assetSummary: saved?.assets || metadata?.assetDownloadSummary || null,
    status: 'completed'
  };
  await chrome.storage.local.set({ syncCatalog: catalog });
}

function normalizeUpdateTime(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    // ChatGPT conversation responses use Unix seconds, while some APIs may use milliseconds.
    return numeric > 1e12 ? numeric / 1000 : numeric;
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed / 1000 : null;
}

function sameUpdateTime(localValue, discoveredValue) {
  const local = normalizeUpdateTime(localValue);
  const discovered = normalizeUpdateTime(discoveredValue);
  if (local == null || discovered == null) return false;
  // The conversation endpoint can report a slightly newer update time than the list endpoint.
  // A local archive is unchanged when it is at least as new as the discovered list record.
  return local + 1 >= discovered;
}

async function findCompletedArchiveDownload(conversationId) {
  try {
    const matches = await chrome.downloads.search({ query: [String(conversationId)], limit: 200, orderBy: ['-startTime'] });
    return matches.find((item) => {
      if (!item || item.state !== 'complete' || item.exists === false) return false;
      const name = String(item.filename || '').replace(/\\/g, '/');
      return name.includes(`(${conversationId})/`) && /\/(metadata|conversation|assets)\.json$/i.test(name);
    }) || null;
  } catch {
    return null;
  }
}

async function bootstrapCatalogFromDownloadHistory(items, catalog) {
  let changed = false;
  for (const item of items) {
    // Never replace a local-folder verification result. Incomplete entries are
    // authoritative repair instructions, even when Chrome download history
    // contains older completed files for the same conversation.
    if (catalog[item.id]) continue;
    const existing = await findCompletedArchiveDownload(item.id);
    if (!existing) continue;
    catalog[item.id] = {
      conversationId: String(item.id),
      title: String(item.title || 'Untitled conversation'),
      updateTime: item.updateTime ?? null,
      completedAt: existing.endTime || existing.startTime || new Date().toISOString(),
      folder: null,
      assetSummary: null,
      status: 'completed',
      importedFromDownloads: true
    };
    changed = true;
  }
  if (changed) await chrome.storage.local.set({ syncCatalog: catalog });
  return catalog;
}


function localEntryRepairScore(entry) {
  const integrity = entry?.integrity || {};
  return Number(integrity.missing || 0) + Number(integrity.sizeMismatch || 0) + Number(integrity.unresolved || 0);
}

function chooseCanonicalLocalEntry(entries) {
  return [...entries].sort((a, b) => {
    const aComplete = a?.status !== 'incomplete' && a?.integrity?.ok !== false;
    const bComplete = b?.status !== 'incomplete' && b?.integrity?.ok !== false;
    if (aComplete !== bComplete) return aComplete ? -1 : 1;
    const repairDifference = localEntryRepairScore(a) - localEntryRepairScore(b);
    if (repairDifference) return repairDifference;
    const updateDifference = (normalizeUpdateTime(b?.updateTime ?? b?.update_time) || 0) - (normalizeUpdateTime(a?.updateTime ?? a?.update_time) || 0);
    if (updateDifference) return updateDifference;
    return String(b?.archivedAt || b?.completedAt || '').localeCompare(String(a?.archivedAt || a?.completedAt || ''));
  })[0] || null;
}

async function importLocalArchiveCatalog(entries) {
  if (!Array.isArray(entries)) throw new Error('Local archive catalog must be an array.');
  const catalog = await loadSyncCatalog();
  const grouped = new Map();
  for (const entry of entries) {
    const id = String(entry?.conversationId || entry?.id || '').trim();
    if (!id) continue;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(entry);
  }

  let imported = 0;
  let duplicateIds = 0;
  let duplicateFolders = 0;
  for (const [id, candidates] of grouped.entries()) {
    const entry = chooseCanonicalLocalEntry(candidates);
    if (!entry) continue;
    if (candidates.length > 1) {
      duplicateIds += 1;
      duplicateFolders += candidates.length - 1;
    }
    catalog[id] = {
      conversationId: id,
      title: String(entry?.title || 'Untitled conversation'),
      updateTime: entry?.updateTime ?? entry?.update_time ?? null,
      completedAt: entry?.archivedAt || entry?.completedAt || new Date().toISOString(),
      folder: entry?.folder || null,
      assetSummary: entry?.assetSummary || null,
      integrity: entry?.integrity || null,
      status: entry?.status === 'incomplete' || entry?.integrity?.ok === false ? 'incomplete' : 'completed',
      importedFromLocalFolder: true,
      localMetadataPath: entry?.metadataPath || null,
      localAssetsPath: entry?.assetsPath || null,
      duplicateFolders: candidates.filter((candidate) => candidate !== entry).map((candidate) => candidate?.folder).filter(Boolean)
    };
    imported += 1;
  }
  const importedEntries = Object.values(catalog).filter((x) => x?.importedFromLocalFolder);
  const complete = importedEntries.filter((x) => x.status === 'completed').length;
  const incomplete = importedEntries.filter((x) => x.status !== 'completed').length;
  const localArchiveImport = { imported, complete, incomplete, duplicateIds, duplicateFolders, scannedAt: new Date().toISOString() };
  await chrome.storage.local.set({ syncCatalog: catalog, localArchiveImport });
  return { imported, complete, incomplete, duplicateIds, duplicateFolders, totalCatalogEntries: Object.keys(catalog).length };
}


async function buildSyncPlan(items) {
  const cleanItems = (Array.isArray(items) ? items : []).filter((x) => x && x.id).map((x) => ({
    id: String(x.id),
    title: String(x.title || 'Untitled conversation'),
    archived: Boolean(x.archived),
    updateTime: x.updateTime ?? x.update_time ?? null
  }));
  const catalog = await loadSyncCatalog();
  const rows = cleanItems.map((item) => {
    const previous = catalog[item.id] || null;
    const localTime = normalizeUpdateTime(previous?.updateTime);
    const discoveredTime = normalizeUpdateTime(item.updateTime);
    let action = 'archive';
    let reason = 'No matching completed local archive was found.';
    if (previous?.status === 'incomplete') {
      const integrity = previous?.integrity || {};
      reason = `Local archive needs repair: ${integrity.missing || 0} missing, ${integrity.sizeMismatch || 0} size mismatches, ${integrity.unresolved || 0} unresolved assets.`;
    } else if (previous?.status === 'completed') {
      if (sameUpdateTime(previous.updateTime, item.updateTime)) {
        action = 'skip';
        reason = 'Local archive is equal to or newer than the discovered conversation.';
      } else if (localTime == null) {
        reason = 'Local metadata has no usable update time.';
      } else if (discoveredTime == null) {
        reason = 'Discovery has no usable update time, so GPT Sync cannot safely skip it.';
      } else {
        reason = 'The discovered conversation is newer than the local archive.';
      }
    }
    return {
      ...item, action, reason,
      localUpdateTime: previous?.updateTime ?? null,
      discoveredUpdateTime: item.updateTime ?? null,
      normalizedLocalTime: localTime,
      normalizedDiscoveredTime: discoveredTime,
      importedFromLocalFolder: Boolean(previous?.importedFromLocalFolder),
      localFolder: previous?.folder || null
    };
  });
  return {
    total: rows.length,
    unchanged: rows.filter((x) => x.action === 'skip').length,
    toArchive: rows.filter((x) => x.action === 'archive').length,
    rows
  };
}

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') }));

async function registerWorkerScripts() {
  await unregisterWorkerScripts();
  await chrome.scripting.registerContentScripts([
    { id: SCRIPT_IDS.page, matches: ['https://chatgpt.com/*'], js: ['page-bridge.js'], runAt: 'document_start', world: 'MAIN', persistAcrossSessions: false },
    { id: SCRIPT_IDS.relay, matches: ['https://chatgpt.com/*'], js: ['content.js'], runAt: 'document_start', world: 'ISOLATED', persistAcrossSessions: false }
  ]);
}
async function unregisterWorkerScripts() {
  const registered = await chrome.scripting.getRegisteredContentScripts();
  const ids = registered.map((s) => s.id).filter((id) => Object.values(SCRIPT_IDS).includes(id));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
}
function waitForTabComplete(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(onUpdated); reject(new Error('The temporary ChatGPT worker tab did not finish loading.')); }, timeoutMs);
    function onUpdated(id, info, tab) {
      if (id !== tabId || info.status !== 'complete') return;
      clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpdated); resolve(tab);
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function withTimeout(promise, timeoutMs, label = 'Operation') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}
async function requestWorker(tabId, payload, timeoutMs = 45000) {
  const started = Date.now(); let lastError = null;
  while (Date.now() - started < timeoutMs) {
    const remaining = Math.max(1000, timeoutMs - (Date.now() - started));
    try {
      const response = await withTimeout(
        chrome.tabs.sendMessage(tabId, payload),
        Math.min(remaining, 20000),
        payload?.type || 'Worker request'
      );
      if (response?.ok) return response;
      lastError = new Error(response?.error || 'Worker request failed.');
      if (!/No native ChatGPT conversation request|bridge|template/i.test(lastError.message)) throw lastError;
    } catch (error) {
      lastError = error;
      const message = String(error?.message || error || '');
      if (/timed out/i.test(message)) throw error;
      // Only retry while the relay/page bridge is still starting. HTTP/auth and
      // resolver failures must reach the asset recovery layer immediately so it
      // can rebuild the worker instead of burning the entire deadline.
      if (!/No native ChatGPT conversation request|bridge|template|Receiving end does not exist|Could not establish connection/i.test(message)) {
        throw error;
      }
    }
    await sleep(150);
  }
  throw new Error(`Temporary worker did not become ready: ${String(lastError?.message || lastError || 'timeout')}`);
}

function extensionForMime(mimeType) {
  const map = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
    'application/zip': '.zip', 'application/x-zip-compressed': '.zip', 'text/plain': '.txt',
    'application/json': '.json', 'application/pdf': '.pdf'
  };
  return map[String(mimeType || '').toLowerCase()] || '';
}
function safeAssetFilename(asset, resolver) {
  const preferred = asset?.localFilename || resolver?.fileName || asset?.name || asset?.filename || null;
  if (preferred) return safeSegment(preferred, asset?.fileId || 'asset.bin');
  const ext = extensionForMime(resolver?.mimeType || asset?.mimeType);
  return safeSegment(`${asset?.fileId || 'asset'}${ext || '.bin'}`, 'asset.bin');
}

function appendFileIdToFilename(filename, fileId, attempt = 0) {
  const safeName = safeSegment(filename, fileId || 'asset.bin');
  const match = safeName.match(/^(.*?)(\.[a-zA-Z0-9]{1,12})$/);
  const stem = match ? match[1] : safeName;
  const ext = match ? match[2] : '';
  const suffix = safeSegment(fileId || 'duplicate', 'duplicate');
  return `${stem}__${suffix}${attempt > 0 ? `_${attempt + 1}` : ''}${ext}`;
}

function assignCollisionSafeAssetPaths(inputAssets) {
  const prepared = (Array.isArray(inputAssets) ? inputAssets : []).map((asset) => {
    const category = asset?.category === 'Images' ? 'Images' : 'Attachments';
    const requested = safeSegment(
      asset?.localFilename || asset?.filename || asset?.name || asset?.fileId || 'asset.bin',
      asset?.fileId || 'asset.bin'
    );
    return { asset, category, requested, key: `${category}/${requested}`.toLowerCase() };
  });
  const counts = prepared.reduce((map, item) => map.set(item.key, (map.get(item.key) || 0) + 1), new Map());
  const used = new Set();
  const firstOwner = new Map();

  return prepared.map(({ asset, category, requested, key }) => {
    const collisionGroup = (counts.get(key) || 0) > 1;
    let localFilename = requested;
    let collisionRenamed = false;
    let collisionWithFileId = null;

    if (used.has(key)) {
      collisionRenamed = true;
      collisionWithFileId = firstOwner.get(key) || null;
      let attempt = 0;
      do {
        localFilename = appendFileIdToFilename(requested, asset?.fileId, attempt);
        attempt += 1;
      } while (used.has(`${category}/${localFilename}`.toLowerCase()));
    }

    used.add(`${category}/${localFilename}`.toLowerCase());
    if (!firstOwner.has(key)) firstOwner.set(key, asset?.fileId || null);

    return {
      ...asset,
      category,
      localFilename,
      localPath: `assets/${category}/${localFilename}`,
      ...(collisionGroup ? {
        collisionGroup: true,
        collisionOriginalFilename: requested,
        collisionPrimary: !collisionRenamed
      } : {}),
      ...(collisionRenamed ? {
        collisionRenamed: true,
        collisionWithFileId
      } : {})
    };
  });
}

async function withTemporaryWorker(callback, targetUrl = null) {
  let workerTabId = null;
  try {
    await registerWorkerScripts();
    const workerUrl = targetUrl || `https://chatgpt.com/?gpt-sync-worker=${Date.now()}`;
    const tab = await chrome.tabs.create({ url: workerUrl, active: false });
    if (!tab.id) throw new Error('Chrome did not create the temporary worker tab.');
    workerTabId = tab.id;
    await waitForTabComplete(workerTabId);
    return await callback(workerTabId, workerUrl);
  } finally {
    if (workerTabId) { try { await chrome.tabs.remove(workerTabId); } catch {} }
    try { await unregisterWorkerScripts(); } catch {}
  }
}

async function createPersistentWorker(targetUrl = null) {
  await registerWorkerScripts();
  const workerUrl = targetUrl || `https://chatgpt.com/?gpt-sync-worker=${Date.now()}`;
  const tab = await chrome.tabs.create({ url: workerUrl, active: false });
  if (!tab.id) throw new Error('Chrome did not create the temporary worker tab.');
  await waitForTabComplete(tab.id);
  await sleep(400);
  return { tabId: tab.id, url: workerUrl };
}

async function closePersistentWorker(session) {
  if (session?.tabId) {
    try { await chrome.tabs.remove(session.tabId); } catch {}
    session.tabId = null;
  }
}

async function rebuildPersistentWorker(session, targetUrl) {
  await closePersistentWorker(session);
  const replacement = await createPersistentWorker(targetUrl);
  session.tabId = replacement.tabId;
  session.url = replacement.url;
  session.rebuilds = (session.rebuilds || 0) + 1;
  return session;
}


async function runProjectInventory(projectIds = []) {
  const ids = [...new Set((projectIds || []).map((value) => String(value || '')).filter((value) => /^g-p-[a-zA-Z0-9]+$/.test(value)))];
  const targets = ids.length ? ids : [null];
  const reports = [];
  for (const projectId of targets) {
    const targetUrl = projectId ? `https://chatgpt.com/g/${projectId}` : null;
    const report = await withTemporaryWorker(async (tabId, workerUrl) => {
      await sleep(2500);
      const response = await requestWorker(tabId, { type: 'GPT_SYNC_PROJECT_INVENTORY_PAGE' }, 45000);
      if (!response?.ok) throw new Error(response?.error || 'Project inventory probe failed.');
      return { ...response.result, workerUrl };
    }, targetUrl);
    reports.push(report);
  }
  const files = new Map();
  const projects = new Map();
  const captures = [];
  for (const report of reports) {
    for (const item of report.files || []) {
      if (!item?.fileId || !item?.projectId || item.projectId !== report.projectId) continue;
      const key = `${item.projectId}:${item.fileId}`;
      if (!files.has(key)) files.set(key, item);
    }
    for (const item of report.projects || []) {
      if (item?.projectId && item.projectId === report.projectId) projects.set(item.projectId, { ...(projects.get(item.projectId) || {}), ...item });
    }
    captures.push(...(report.captures || []));
  }
  return {
    capturedAt: new Date().toISOString(),
    phase: 'project-inventory-direct-endpoint',
    requestedProjectIds: ids,
    projects: [...projects.values()],
    files: [...files.values()],
    counts: { requestedProjects: ids.length, discoveredProjects: projects.size, uniqueFiles: files.size, capturedRequests: captures.length },
    reports,
    note: 'Files are attributed only from each project’s matching direct gizmo response. Global sidebar file records are excluded, and exported captures omit private request headers.'
  };
}

async function runPassiveDiscovery(includeArchived, pageSize) {
  return withTemporaryWorker(async (tabId, workerUrl) => {
    const response = await requestWorker(tabId, { type: 'GPT_SYNC_DISCOVER_PAGE', includeArchived: includeArchived !== false, pageSize: Number(pageSize) || 100 });
    return { ...response, worker: { temporary: true, closedAfterSync: true, url: workerUrl } };
  });
}
function safeSegment(value, fallback = 'Untitled conversation') {
  const cleaned = String(value || fallback).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/[. ]+$/g, '').trim();
  return (cleaned || fallback).slice(0, 120);
}
function assetSourceContext(asset) {
  const mime = String(asset?.mimeType || asset?.mime_type || '').toLowerCase();
  const contentType = String(asset?.contentType || asset?.content_type || '').toLowerCase();
  const source = String(asset?.source || '').toLowerCase();
  const hasLibraryFileId = Boolean(asset?.library_file_id || asset?.libraryFileId);
  let sourceType = 'attachment';
  if (/image_asset_pointer/.test(contentType) || mime.startsWith('image/')) sourceType = 'image';
  if (hasLibraryFileId) sourceType = 'library_file';
  if (/paste/.test(source) || asset?.is_big_paste) sourceType = 'pasted_file';
  if (/generated|dall|imagegen/.test(source)) sourceType = 'generated_image';
  return {
    sourceType,
    hasLibraryFileId,
    libraryFileId: asset?.library_file_id || asset?.libraryFileId || null,
    mimeType: asset?.mimeType || asset?.mime_type || null,
    contentType: asset?.contentType || asset?.content_type || null,
    originalSource: asset?.source || null
  };
}

function classifyAssetFailure(message) {
  const text = String(message || '').toLowerCase();
  if (/\b(404|410)\b|not found|gone|file.*missing/.test(text)) return 'confirmed_missing';
  if (/too many requests|\b429\b|rate[ -]?limit|temporarily limited access/.test(text)) return 'rate_limited';
  if (/\b403\b|forbidden/.test(text)) return 'inaccessible_source';
  if (/\b401\b|unauthori[sz]ed|authentication|sign[ -]?in/.test(text)) return 'auth_failure';
  if (/timed out|timeout|worker did not become ready|\b5\d\d\b|network|temporar/.test(text)) return 'temporary_failure';
  return 'resolver_failed';
}


async function waitForRateLimitCooldown(reason) {
  const cooldowns = [5, 10, 20];
  const minutes = cooldowns[Math.min(rateLimitLevel, cooldowns.length - 1)];
  rateLimitLevel = Math.min(rateLimitLevel + 1, cooldowns.length - 1);
  rateLimitResumeRequested = false;
  const until = Date.now() + minutes * 60 * 1000;
  if (activeBatch) {
    activeBatch.rateLimitHistory = activeBatch.rateLimitHistory || [];
    activeBatch.rateLimitHistory.push({ type: 'cooldown_started', at: new Date().toISOString(), reason, cooldownMinutes: minutes, resumeAt: new Date(until).toISOString() });
  }
  while (Date.now() < until && !rateLimitResumeRequested) {
    if (activeBatch?.status === 'running') {
      activeBatch.rateLimit = { active: true, reason, cooldownMinutes: minutes, resumeAt: new Date(until).toISOString() };
      activeBatch.current = { ...(activeBatch.current || {}), rateLimited: true, rateLimitReason: reason, resumeAt: new Date(until).toISOString() };
      await emitBatchProgress(publicBatchState(activeBatch), true);
    }
    await sleep(Math.min(1000, Math.max(1, until - Date.now())));
  }
  if (activeBatch) {
    const resumedAt = new Date().toISOString();
    activeBatch.rateLimit = { active: false, resumedAt, manual: rateLimitResumeRequested };
    activeBatch.rateLimitHistory = activeBatch.rateLimitHistory || [];
    activeBatch.rateLimitHistory.push({ type: 'cooldown_resumed', at: resumedAt, manual: rateLimitResumeRequested });
    activeBatch.current = { ...(activeBatch.current || {}), rateLimited: false, resumeAt: null };
    await emitBatchProgress(publicBatchState(activeBatch), true);
  }
  rateLimitResumeRequested = false;
}

async function paceAssetResolver() {
  const minimumGapMs = 2500;
  const waitMs = Math.max(0, minimumGapMs - (Date.now() - lastAssetResolverAt));
  if (waitMs) await sleep(waitMs);
  lastAssetResolverAt = Date.now();
}

async function resolveAssetWithBackoff(worker, conversationId, asset, progressCallback = null) {
  // Healthy assets get a fast probe. A timeout or authentication failure causes
  // the conversation-bound worker to be rebuilt before one full retry.
  const configuredRetryMs = Math.max(45000, await getConversationRetryTimeoutMs() || 90000);
  const attempts = [8000, configuredRetryMs];
  let lastMessage = 'Asset resolver failed.';
  let lastClass = 'resolver_failed';

  for (let index = 0; index < attempts.length; index += 1) {
    if (progressCallback) await progressCallback({ attempt: index + 1, attempts: attempts.length, asset });
    try {
      await paceAssetResolver();
      const tabId = typeof worker === 'object' ? worker.tabId : worker;
      const attemptTimeoutMs = attempts[index];
      const resolved = await requestWorker(tabId, {
        type: 'GPT_SYNC_RESOLVE_ASSET_PAGE',
        conversationId,
        fileId: asset.fileId,
        timeoutMs: attemptTimeoutMs
      }, attemptTimeoutMs + 1500);
      if (!resolved?.ok) throw new Error(resolved?.error || 'Asset resolver failed.');
      if (typeof worker === 'object') worker.consecutiveAuthFailures = 0;
      return resolved.result;
    } catch (error) {
      lastMessage = String(error?.message || error || 'Asset resolver failed.');
      lastClass = classifyAssetFailure(lastMessage);
      if (lastClass === 'inaccessible_source') {
        return {
          unavailable: false,
          sourceMissing: false,
          failureClass: 'inaccessible_source',
          retryable: false,
          error: lastMessage,
          fileId: asset?.fileId || null,
          conversationId,
          sourceContext: assetSourceContext(asset)
        };
      }
      if (typeof worker === 'object' && lastClass === 'auth_failure') {
        worker.consecutiveAuthFailures = (worker.consecutiveAuthFailures || 0) + 1;
      }
      if (lastClass === 'rate_limited' || (lastClass === 'auth_failure' && typeof worker === 'object' && worker.consecutiveAuthFailures >= 2)) {
        await waitForRateLimitCooldown(lastMessage);
        if (typeof worker === 'object') worker.consecutiveAuthFailures = 0;
        try {
          const conversationUrl = `https://chatgpt.com/c/${encodeURIComponent(conversationId)}?gpt-sync-worker=${Date.now()}`;
          if (typeof worker === 'object') await rebuildPersistentWorker(worker, conversationUrl);
        } catch (rebuildError) {
          lastMessage = `Worker rebuild after cooldown failed: ${String(rebuildError?.message || rebuildError)}`;
          lastClass = classifyAssetFailure(lastMessage);
          break;
        }
        continue;
      }
      if (index < attempts.length - 1) {
        if (typeof worker === 'object' && (lastClass === 'auth_failure' || lastClass === 'temporary_failure')) {
          const conversationUrl = `https://chatgpt.com/c/${encodeURIComponent(conversationId)}?gpt-sync-worker=${Date.now()}`;
          try {
            await rebuildPersistentWorker(worker, conversationUrl);
          } catch (rebuildError) {
            lastMessage = `Worker rebuild failed: ${String(rebuildError?.message || rebuildError)}`;
            lastClass = classifyAssetFailure(lastMessage);
            break;
          }
        } else {
          await sleep(750);
        }
      }
    }
  }

  const confirmedMissing = lastClass === 'confirmed_missing';
  return {
    unavailable: confirmedMissing,
    sourceMissing: confirmedMissing,
    failureClass: lastClass,
    retryable: !confirmedMissing,
    error: lastMessage,
    fileId: asset?.fileId || null,
    conversationId,
    sourceContext: assetSourceContext(asset)
  };
}

async function getConversationRetryTimeoutMs() {
  const stored = await chrome.storage.local.get(['conversationRetryMode', 'conversationRetryCustom']);
  const rawMode = String(stored.conversationRetryMode ?? '90');
  const legacyMap = { '1': '45', '2': '90' };
  const mode = legacyMap[rawMode] || rawMode;
  if (mode === '0') return 0;
  const rawSeconds = mode === 'custom' ? stored.conversationRetryCustom : mode;
  const parsed = Number.parseInt(String(rawSeconds), 10);
  const seconds = Number.isFinite(parsed) ? Math.max(1, Math.min(1800, parsed)) : 90;
  return seconds * 1000;
}

async function requestArchivePageWithRetry(tabId, conversationId) {
  const retryTimeoutMs = await getConversationRetryTimeoutMs();
  try {
    return await requestWorker(
      tabId,
      { type: 'GPT_SYNC_ARCHIVE_PAGE', conversationId },
      20000
    );
  } catch (error) {
    const message = String(error?.message || error || 'Archive request failed.');
    const timedOut = /GPT_SYNC_ARCHIVE_PAGE timed out|timed out/i.test(message);
    if (!timedOut || retryTimeoutMs <= 0) throw error;
    await sleep(750);
    return requestWorker(
      tabId,
      { type: 'GPT_SYNC_ARCHIVE_PAGE', conversationId },
      retryTimeoutMs
    );
  }
}

function safeProjectPath(value, fallback = 'Project') {
  const cleaned = String(value || fallback).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/[. ]+$/g, '').trim();
  return (cleaned || fallback).slice(0, 120);
}

function projectDisplayName(project, report) {
  if (project?.name) return String(project.name);
  const pageUrl = String(report?.pageUrl || '');
  const slug = pageUrl.match(/g-p-[a-zA-Z0-9]+-([^/]+)\/project/)?.[1];
  if (slug) return slug.split('-').filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
  return project?.projectId || report?.projectId || 'Project';
}

async function resolveProjectFileWithWorker(worker, file) {
  try {
    await paceAssetResolver();
    const response = await requestWorker(worker.tabId, { type: 'GPT_SYNC_RESOLVE_PROJECT_FILE_PAGE', projectId: file.projectId, fileId: file.fileId, timeoutMs: 45000 }, 47000);
    if (!response?.ok) throw new Error(response?.error || 'Project file resolver failed.');
    return response.result;
  } catch (error) {
    const message = String(error?.message || error);
    const failureClass = classifyAssetFailure(message);
    return { fileId: file?.fileId || null, signedUrl: null, failureClass, sourceMissing: failureClass === 'confirmed_missing', retryable: !['confirmed_missing','inaccessible_source'].includes(failureClass), error: message };
  }
}

async function probeProjectFileResolvers(inventory) {
  const reportsById = new Map((inventory?.reports || []).map((report) => [report.projectId, report]));
  const projects = Array.isArray(inventory?.projects) ? inventory.projects : [];
  const files = Array.isArray(inventory?.files) ? inventory.files : [];
  const projectResults = [];
  for (const project of projects) {
    const projectId = project.projectId;
    const report = reportsById.get(projectId) || null;
    const projectFiles = files.filter((file) => file.projectId === projectId);
    const name = projectDisplayName(project, report);
    const result = { projectId, name, total: projectFiles.length, files: [] };
    if (!projectFiles.length) { projectResults.push(result); continue; }
    let worker = null;
    try {
      worker = await createPersistentWorker(report?.workerUrl || `https://chatgpt.com/g/${projectId}`);
      for (const file of projectFiles) {
        const response = await requestWorker(worker.tabId, { type: 'GPT_SYNC_PROBE_PROJECT_FILE_RESOLVER_PAGE', projectId, fileId: file.fileId, timeoutMs: 90000 }, 95000);
        result.files.push({ fileId: file.fileId, name: file.name, sizeBytes: file.sizeBytes, probe: response?.ok ? response.result : { error: response?.error || 'Resolver probe failed.' } });
      }
    } finally {
      await closePersistentWorker(worker);
      try { await unregisterWorkerScripts(); } catch {}
    }
    projectResults.push(result);
  }
  const variants = {};
  for (const project of projectResults) for (const file of project.files) for (const item of file.probe?.results || []) {
    const row = variants[item.variant] ||= { attempts: 0, success: 0, statuses: {} };
    row.attempts += 1; if (item.ok && item.signedUrlReturned) row.success += 1;
    const key = String(item.status ?? 'network'); row.statuses[key] = (row.statuses[key] || 0) + 1;
  }
  return { capturedAt: new Date().toISOString(), phase: 'project-file-resolver-probe', summary: { projects: projectResults.length, files: files.length, variants }, projects: projectResults, note: 'This diagnostic tests project-aware resolver query variants. Signed URLs and private request headers are not exported.' };
}

async function archiveProjectInventory(inventory) {
  const reportsById = new Map((inventory?.reports || []).map((report) => [report.projectId, report]));
  const projects = Array.isArray(inventory?.projects) ? inventory.projects : [];
  const files = Array.isArray(inventory?.files) ? inventory.files : [];
  const results = [];
  for (const project of projects) {
    const projectId = project.projectId;
    const report = reportsById.get(projectId) || null;
    const projectFiles = files.filter((file) => file.projectId === projectId);
    const name = projectDisplayName(project, report);
    const folder = `GPT Sync/Projects/${safeProjectPath(name)} (${safeProjectPath(projectId, 'project')})`;
    const projectResult = { projectId, name, folder, total: projectFiles.length, downloaded: 0, reused: 0, inaccessibleSource: 0, sourceMissing: 0, failed: 0, files: [] };
    let worker = null;
    try {
      const targetUrl = report?.workerUrl || (projectId ? `https://chatgpt.com/g/${projectId}` : 'https://chatgpt.com/');
      worker = await createPersistentWorker(targetUrl);
      for (const file of projectFiles) {
        const filename = safeProjectPath(file.name || `${file.fileId}.bin`, `${file.fileId}.bin`);
        const relative = `${folder}/Files/${filename}`;
        const existing = await selectedArchiveFileInfo(relative);
        if (existing?.exists) {
          projectResult.reused += 1;
          projectResult.files.push({ ...file, localPath: `Files/${filename}`, state: 'reused', localFile: existing });
          continue;
        }
        const resolver = await resolveProjectFileWithWorker(worker, file);
        if (!resolver?.signedUrl) {
          const state = resolver?.sourceMissing ? 'source_missing' : resolver?.failureClass === 'inaccessible_source' ? 'inaccessible_source' : 'failed';
          if (state === 'source_missing') projectResult.sourceMissing += 1;
          else if (state === 'inaccessible_source') projectResult.inaccessibleSource += 1;
          else projectResult.failed += 1;
          projectResult.files.push({ ...file, localPath: `Files/${filename}`, state, resolver: { ...resolver, signedUrl: undefined } });
          continue;
        }
        try {
          const status = await requestSelectedArchiveWrite({ path: relative, url: resolver.signedUrl, expectedSizeBytes: Number(file.sizeBytes) || null });
          const expectedSize = Number(file.sizeBytes) || null;
          const actualSize = Number(status.size || 0) || null;
          const sizeVerified = status.ok && expectedSize != null && actualSize != null ? actualSize === expectedSize : null;
          const integrity = {
            expectedSizeBytes: expectedSize,
            actualSizeBytes: actualSize,
            sizeVerified,
            note: sizeVerified === null ? 'Chrome did not expose enough byte information for a size comparison.' : sizeVerified ? 'Downloaded byte count matches the project inventory.' : 'Downloaded byte count does not match the project inventory.'
          };
          const downloadOk = status.ok && sizeVerified !== false;
          if (downloadOk) projectResult.downloaded += 1; else projectResult.failed += 1;
          projectResult.files.push({ ...file, localPath: `Files/${filename}`, state: downloadOk ? 'downloaded' : 'failed', download: { ...status }, integrity, resolver: { ...resolver, signedUrl: '[omitted]' } });
        } catch (error) {
          projectResult.failed += 1;
          projectResult.files.push({ ...file, localPath: `Files/${filename}`, state: 'failed', error: String(error?.message || error) });
        }
      }
      const projectJson = { archivedAt: new Date().toISOString(), projectId, name, sourcePage: report?.pageUrl || null, fileCount: projectFiles.length };
      await downloadTextFile(`${folder}/project.json`, 'application/json', JSON.stringify(projectJson, null, 2));
      await downloadTextFile(`${folder}/files.json`, 'application/json', JSON.stringify(projectResult, null, 2));
    } finally {
      await closePersistentWorker(worker);
      try { await unregisterWorkerScripts(); } catch {}
    }
    results.push(projectResult);
  }
  const summary = results.reduce((acc, item) => { acc.projects += 1; acc.total += item.total; acc.downloaded += item.downloaded; acc.reused += item.reused; acc.inaccessibleSource += item.inaccessibleSource; acc.sourceMissing += item.sourceMissing; acc.failed += item.failed; return acc; }, { projects: 0, total: 0, downloaded: 0, reused: 0, inaccessibleSource: 0, sourceMissing: 0, failed: 0 });
  return { capturedAt: new Date().toISOString(), phase: 'project-file-archive', summary, projects: results };
}

async function runPassiveArchive(conversationId) {
  const conversationUrl = `https://chatgpt.com/c/${encodeURIComponent(conversationId)}?gpt-sync-worker=${Date.now()}`;
  let worker = null;
  try {
    worker = await createPersistentWorker(conversationUrl);
    const response = await requestArchivePageWithRetry(worker.tabId, conversationId);
    if (!response?.ok) return response;
    const saved = await saveArchiveBundle(response.result, null, async (asset) => {
      if (!asset?.fileId) throw new Error('Asset has no file ID.');
      return resolveAssetWithBackoff(worker, conversationId, asset);
    });
    return { ...response, saved, worker: { temporary: true, closedAfterSync: true, url: worker.url, conversationBound: true, rebuilds: worker.rebuilds || 0 } };
  } finally {
    await closePersistentWorker(worker);
    try { await unregisterWorkerScripts(); } catch {}
  }
}

async function requestSelectedArchiveWrite(payload) {
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_WRITE_SELECTED_ARCHIVE_FILE', ...payload });
  if (!response?.ok) throw new Error(response?.error || 'The selected archive folder could not be written. Keep the GPT Sync dashboard open and grant read/write permission.');
  return response;
}

async function selectedArchiveFileInfo(path) {
  try {
    return await chrome.runtime.sendMessage({ type: 'GPT_SYNC_SELECTED_ARCHIVE_FILE_INFO', path });
  } catch (error) {
    return { ok: false, exists: false, error: String(error?.message || error) };
  }
}

async function downloadTextFile(filename, mimeType, text) {
  return requestSelectedArchiveWrite({ path: filename, mimeType, text });
}

function waitForDownload(downloadId, timeoutMs = 45000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      resolve(result);
    };
    const timer = setTimeout(async () => {
      try {
        const [item] = await chrome.downloads.search({ id: downloadId });
        finish({ ok: item?.state === 'complete', state: item?.state || 'timeout', error: item?.error || 'timeout', bytesReceived: item?.bytesReceived || 0, totalBytes: item?.totalBytes || 0 });
      } catch { finish({ ok: false, state: 'timeout', error: 'timeout' }); }
    }, timeoutMs);
    function onChanged(delta) {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === 'complete') { chrome.downloads.search({ id: downloadId }).then(([item]) => finish({ ok: true, state: 'complete', bytesReceived: item?.bytesReceived || 0, totalBytes: item?.totalBytes || 0, filename: item?.filename || null, mime: item?.mime || null })).catch(() => finish({ ok: true, state: 'complete' })); }
      if (delta.state?.current === 'interrupted') finish({ ok: false, state: 'interrupted', error: delta.error?.current || 'interrupted' });
    }
    chrome.downloads.onChanged.addListener(onChanged);
  });
}

async function findExistingCompletedDownload(relativeFilename) {
  try {
    const items = await chrome.downloads.search({ query: [relativeFilename], limit: 100, orderBy: ['-startTime'] });
    const normal = String(relativeFilename || '').replace(/\\/g, '/');
    return items.find((item) => item?.state === 'complete' && String(item.filename || '').replace(/\\/g, '/').endsWith(normal)) || null;
  } catch {
    return null;
  }
}

async function downloadAsset(asset, folder, resolveAsset = null) {
  if (!asset?.localPath) return { ...asset, download: { ok: false, skipped: true, error: 'No local asset path was available.' } };
  try {
    let sourceUrl = asset.sourceUrl || null;
    let resolver = null;
    if (!sourceUrl && asset.fileId && resolveAsset) {
      resolver = await resolveAsset(asset);
      sourceUrl = resolver?.signedUrl || null;
    }
    if (!sourceUrl) {
      const sourceMissing = Boolean(resolver?.sourceMissing);
      const failureClass = resolver?.failureClass || 'resolver_failed';
      return {
        ...asset,
        resolver,
        download: {
          ok: false,
          skipped: false,
          sourceMissing,
          retryable: !sourceMissing && failureClass !== 'inaccessible_source',
          failureClass,
          state: sourceMissing ? 'source_missing' : failureClass,
          error: resolver?.error || 'No signed downloadable URL was available.'
        }
      };
    }
    const category = asset.category === 'Images' ? 'Images' : 'Attachments';
    const localFilename = safeAssetFilename(asset, resolver);
    const localPath = `assets/${category}/${localFilename}`;
    const filename = `${folder}/${localPath}`;
    const existing = asset?.collisionGroup ? null : await selectedArchiveFileInfo(filename);
    if (existing?.exists) {
      return {
        ...asset,
        localFilename,
        localPath,
        sourceUrl: '[signed URL omitted]',
        resolver: resolver ? { ...resolver, signedUrl: '[omitted]' } : null,
        download: { ok: true, reused: true, state: 'existing', localFile: existing, filename }
      };
    }
    const status = await requestSelectedArchiveWrite({ path: filename, url: sourceUrl, expectedSizeBytes: Number(asset.sizeBytes || asset.size || 0) || null });
    return { ...asset, localFilename, localPath, sourceUrl: '[signed URL omitted]', resolver: resolver ? { ...resolver, signedUrl: '[omitted]' } : null, download: { filename, ...status, state: 'complete' } };
  } catch (error) {
    const message = String(error?.message || error);
    const failureClass = classifyAssetFailure(message);
    const sourceMissing = failureClass === 'confirmed_missing';
    return {
      ...asset,
      download: {
        ok: false,
        sourceMissing,
        retryable: !sourceMissing && failureClass !== 'inaccessible_source',
        failureClass,
        state: sourceMissing ? 'source_missing' : failureClass,
        error: message
      }
    };
  }
}


function assetIdentityKeys(asset) {
  const keys = [];
  if (asset?.fileId) keys.push(`id:${String(asset.fileId)}`);
  if (asset?.localPath) keys.push(`path:${String(asset.localPath).toLowerCase()}`);
  const name = asset?.localFilename || asset?.filename || asset?.name;
  if (name) keys.push(`name:${String(name).toLowerCase()}`);
  return keys;
}

function buildPreviousAssetLookup(previous) {
  const lookup = new Map();
  const details = Array.isArray(previous?.integrity?.assetDetails) ? previous.integrity.assetDetails : [];
  for (const detail of details) {
    for (const key of assetIdentityKeys({
      fileId: detail?.fileId,
      localPath: detail?.localPath,
      localFilename: detail?.filename
    })) {
      if (!lookup.has(key)) lookup.set(key, detail);
    }
  }
  return lookup;
}

function findPreviousAssetDetail(asset, lookup) {
  for (const key of assetIdentityKeys(asset)) {
    const match = lookup.get(key);
    if (match) return match;
  }
  return null;
}

function reusablePreviousAsset(asset, detail) {
  if (asset?.collisionGroup) return null;
  if (!detail) return null;
  if (detail.state === 'inaccessible_source') {
    const previousAsset = detail.previousAsset && typeof detail.previousAsset === 'object' ? detail.previousAsset : null;
    if (!previousAsset) return null;
    return {
      ...asset,
      ...previousAsset,
      download: {
        ...(previousAsset.download || {}),
        ok: false,
        sourceMissing: false,
        retryable: false,
        failureClass: 'inaccessible_source',
        state: 'inaccessible_source',
        reused: false,
        retainedDecision: true,
        repairDecision: 'inaccessible_source',
        repairReason: detail.reason || 'The source object returned HTTP 403 while known-good controls succeeded.'
      }
    };
  }
  if (detail.state !== 'verified' && detail.state !== 'source_missing') return null;
  const previousAsset = detail.previousAsset && typeof detail.previousAsset === 'object' ? detail.previousAsset : null;
  if (!previousAsset) return null;
  if (detail.state === 'source_missing') {
    const priorMessage = String(previousAsset?.download?.error || previousAsset?.resolver?.error || detail.reason || '');
    const priorClass = previousAsset?.download?.failureClass || previousAsset?.resolver?.failureClass || classifyAssetFailure(priorMessage);
    // Older GPT Sync versions incorrectly made timeouts and 403 responses permanent.
    // Force those records back through the resolver; only repeated 404/410 remains reusable.
    if (priorClass !== 'confirmed_missing') return null;
    return {
      ...asset,
      ...previousAsset,
      download: {
        ...(previousAsset.download || {}),
        ok: false,
        sourceMissing: true,
        failureClass: 'confirmed_missing',
        state: 'source_missing',
        reused: false,
        retainedDecision: true,
        repairDecision: 'source_missing',
        repairReason: detail.reason || 'Previously confirmed missing after repeated 404/410 responses.'
      }
    };
  }
  return {
    ...asset,
    ...previousAsset,
    download: {
      ...(previousAsset.download || {}),
      ok: true,
      reused: true,
      state: 'verified_local',
      repairDecision: 'already_verified',
      repairReason: detail.reason || 'Existing local file was verified.'
    }
  };
}


function redactDiagnosticValue(value) {
  const text = String(value == null ? '' : value);
  if (/^https?:/i.test(text)) return text.replace(/([?&](?:token|sig|signature|key|auth|expires)=[^&]+)/ig, '$1'.replace(/=.*/, '=[redacted]'));
  return text;
}
function diagnosticEvent(session, type, details = {}) {
  const at = new Date().toISOString();
  const event = { seq: session.events.length + 1, at, elapsedMs: Date.now() - session.startedMs, type, ...details };
  session.events.push(event);
  return event;
}
function diagnosticRequestCounts(events, nowMs = Date.now()) {
  const timestamps = events.filter(e => e.type === 'asset_attempt_start').map(e => Date.parse(e.at)).filter(Number.isFinite);
  const count = mins => timestamps.filter(t => nowMs - t <= mins * 60000).length;
  return { last1Minute: count(1), last5Minutes: count(5), last15Minutes: count(15) };
}
async function runFullDiagnostic(conversationId, maxAssets = 15) {
  if (activeDiagnostic?.status === 'running') throw new Error('A full diagnostic is already running.');
  const session = activeDiagnostic = {
    id: crypto.randomUUID(), version: '1.2.9', status: 'running', startedAt: new Date().toISOString(), startedMs: Date.now(),
    conversationId: String(conversationId || ''), maxAssets: Math.max(1, Math.min(15, Number(maxAssets) || 15)),
    environment: { userAgent: navigator.userAgent, platform: navigator.platform, extensionId: chrome.runtime.id },
    configuration: { mode:'comparative-file-diagnostic', requestTimeoutMs:15000 },
    workerLifecycle: [], requests: [], comparisons: [], rateLimitEvents: [], localFileDecisions: [], events: [], errors: []
  };
  let worker = null;
  try {
    diagnosticEvent(session, 'diagnostic_started', { conversationId: session.conversationId, mode:'comparative-file-diagnostic' });
    const workerUrl = `https://chatgpt.com/c/${encodeURIComponent(session.conversationId)}?gpt-sync-diagnostic=${Date.now()}`;
    const createStart = Date.now();
    worker = await createPersistentWorker(workerUrl);
    session.workerLifecycle.push({ type:'created', at:new Date().toISOString(), tabId:worker.tabId, url:'[chatgpt worker URL]', elapsedMs:Date.now()-createStart });
    diagnosticEvent(session, 'worker_created', { tabId: worker.tabId, elapsedMs: Date.now()-createStart });

    const pageInfo = await requestWorker(worker.tabId, { type:'GPT_SYNC_DIAGNOSTICS_PAGE' }, 15000);
    session.workerPage = pageInfo?.ok ? pageInfo.result : { error:pageInfo?.error||'page diagnostics unavailable' };
    diagnosticEvent(session, 'worker_page_captured', { pageUrl:session.workerPage?.pageUrl||null, nativeTemplateReady:Boolean(session.workerPage?.nativeTemplateReady) });

    const archiveStart = Date.now();
    diagnosticEvent(session, 'conversation_probe_start');
    const bundleResponse = await requestWorker(worker.tabId, { type:'GPT_SYNC_ARCHIVE_PAGE', conversationId:session.conversationId }, 30000);
    if (!bundleResponse?.ok) throw new Error(bundleResponse?.error || 'Conversation diagnostic fetch failed.');
    const bundle = bundleResponse.result;
    const assets = (Array.isArray(bundle?.assets) ? bundle.assets : []).filter(a => a?.fileId);
    session.assetReferencesFound = assets.length;
    session.conversationTitle = bundle?.metadata?.title || null;
    session.conversationProbe = { ok:true, status:bundle?.metadata?.request?.status||200, elapsedMs:Date.now()-archiveStart, assetReferences:assets.length };
    diagnosticEvent(session, 'conversation_probe_complete', session.conversationProbe);

    const probes = [];
    if (assets[0]) probes.push({ label:'selected_first_asset', conversationId:session.conversationId, asset:assets[0], source:'selected conversation' });
    if (assets[1]) probes.push({ label:'selected_second_asset', conversationId:session.conversationId, asset:assets[1], source:'selected conversation' });
    // These two references previously returned HTTP 200 in this archive and act as controls.
    probes.push({ label:'previously_successful_image', conversationId:'6a61e4d8-1bbc-83ec-9d54-fcbd9c7dafe4', asset:{fileId:'file_00000000d2a081f78e19348e6faf2549',category:'Images'}, source:'known-good historical control' });
    probes.push({ label:'previously_successful_attachment', conversationId:'6a61e4d8-1bbc-83ec-9d54-fcbd9c7dafe4', asset:{fileId:'file_000000006c7471fb841222b35703e80b',category:'Attachments'}, source:'known-good historical control' });

    for (let i=0;i<probes.length;i++) {
      const probe=probes[i];
      if (i>0) await sleep(2500);
      const started=Date.now();
      const req={probeIndex:i+1,label:probe.label,source:probe.source,conversationId:probe.conversationId,fileId:probe.asset.fileId,category:probe.asset.category||null,timeoutMs:15000,startAt:new Date().toISOString()};
      session.requests.push(req); diagnosticEvent(session,'file_probe_start',req);
      const response = await requestWorker(worker.tabId,{type:'GPT_SYNC_RESOLVE_ASSET_DIAGNOSTIC_PAGE',conversationId:probe.conversationId,fileId:probe.asset.fileId,timeoutMs:15000},16500);
      req.elapsedMs=Date.now()-started; req.finishedAt=new Date().toISOString();
      if (!response?.ok) {
        req.ok=false; req.error=response?.error||'Diagnostic bridge failed'; req.failureClass='bridge_failure';
      } else {
        Object.assign(req,response.result||{});
        req.ok=Boolean(response.result?.ok);
        if (!req.ok) {
          if (Number(req.status)===403) req.failureClass='forbidden_unknown';
          else if (Number(req.status)===401) req.failureClass='auth_failure';
          else if (Number(req.status)===404||Number(req.status)===410) req.failureClass='confirmed_missing';
          else if (Number(req.status)===429||/too many requests/i.test(req.responsePreview||'')) req.failureClass='rate_limited';
          else req.failureClass='http_failure';
        }
      }
      diagnosticEvent(session,req.ok?'file_probe_complete':'file_probe_failed',{label:req.label,fileId:req.fileId,status:req.status||null,failureClass:req.failureClass||null,elapsedMs:req.elapsedMs,responsePreview:req.responsePreview||null});
    }

    const selected=session.requests.filter(r=>r.source==='selected conversation');
    const controls=session.requests.filter(r=>r.source==='known-good historical control');
    session.comparison = {
      selectedSuccess:selected.filter(r=>r.ok).length,
      selectedFailed:selected.filter(r=>!r.ok).length,
      controlSuccess:controls.filter(r=>r.ok).length,
      controlFailed:controls.filter(r=>!r.ok).length,
      interpretation: controls.some(r=>r.ok) && selected.every(r=>!r.ok) ? 'asset_specific_or_context_specific' : controls.every(r=>!r.ok) ? 'file_endpoint_replay_or_file_auth_problem' : selected.some(r=>r.ok) ? 'mixed_asset_availability' : 'inconclusive'
    };
    diagnosticEvent(session,'comparison_complete',session.comparison);
    session.status='completed';
  } catch(e) {
    session.status='failed'; session.errors.push({at:new Date().toISOString(),error:String(e?.message||e)}); diagnosticEvent(session,'diagnostic_failed',{error:String(e?.message||e)});
  } finally {
    if(worker){ const t=Date.now(); await closePersistentWorker(worker); session.workerLifecycle.push({type:'closed',at:new Date().toISOString(),elapsedMs:Date.now()-t}); diagnosticEvent(session,'worker_closed'); }
    session.finishedAt=new Date().toISOString(); session.durationMs=Date.now()-session.startedMs;
    const successes=session.requests.filter(r=>r.ok); const failures=session.requests.filter(r=>r.ok===false);
    session.summary={testedAssets:session.requests.length,successful:successes.length,failed:failures.length,rateLimitEvents:session.requests.filter(r=>r.failureClass==='rate_limited').length,assetReferencesFound:session.assetReferencesFound||0,selectedAssets:session.requests.length,diagnosticComplete:session.requests.length>=3,averageSuccessMs:successes.length?Math.round(successes.reduce((a,b)=>a+(b.elapsedMs||0),0)/successes.length):null,failuresByClass:failures.reduce((a,r)=>(a[r.failureClass||'unknown']=(a[r.failureClass||'unknown']||0)+1,a),{}),comparison:session.comparison||null};
    await chrome.storage.local.set({lastFullDiagnostic:session});
  }
  return session;
}

async function saveArchiveBundle(bundle, progressCallback = null, resolveAsset = null, shouldStop = null, preferredFolder = null, previousArchive = null) {
  const speedProfile = await getArchiveSpeedProfile();
  const title = safeSegment(bundle?.metadata?.title);
  const id = safeSegment(bundle?.metadata?.conversationId, 'unknown-id');
  const folder = preferredFolder || `GPT Sync/Conversations/${title} (${id})`;
  const documentIds = [];
  const assets = assignCollisionSafeAssetPaths(Array.isArray(bundle.assets) ? bundle.assets : []);
  const previousAssetLookup = buildPreviousAssetLookup(previousArchive);
  const previousDetails = assets.map((asset) => findPreviousAssetDetail(asset, previousAssetLookup));
  const assetResults = assets.map((asset, index) => reusablePreviousAsset(asset, previousDetails[index]) || ({
    ...asset,
    download: {
      ok: false,
      pending: true,
      state: 'pending',
      repairDecision: previousDetails[index]?.state || 'new_or_unverified',
      repairReason: previousDetails[index]?.reason || 'No verified local copy was found.'
    }
  }));

  documentIds.push(await downloadTextFile(`${folder}/conversation.json`, 'application/json', JSON.stringify(bundle.conversation, null, 2)));
  documentIds.push(await downloadTextFile(`${folder}/conversation.md`, 'text/markdown', bundle.markdown || ''));

  const buildProgressSnapshot = (stage, currentIndex = null) => {
    const reused = assetResults.filter((item) => item.download?.ok === true && item.download?.reused === true).length;
    const downloaded = assetResults.filter((item) => item.download?.ok === true && item.download?.reused !== true).length;
    const pending = assetResults.filter((item) => item.download?.pending === true).length;
    const sourceMissing = assetResults.filter((item) => item.download?.sourceMissing === true || item.download?.state === 'source_missing').length;
    const inaccessibleSource = assetResults.filter((item) => item.download?.state === 'inaccessible_source' || item.download?.failureClass === 'inaccessible_source').length;
    const skipped = assetResults.filter((item) => item.download?.skipped === true).length;
    const complete = downloaded + reused;
    const failed = assetResults.filter((item) => !item.download?.ok && !item.download?.pending && !item.download?.skipped && !item.download?.sourceMissing && item.download?.state !== 'source_missing' && item.download?.state !== 'inaccessible_source' && item.download?.failureClass !== 'inaccessible_source').length;
    const metadata = {
      ...bundle.metadata,
      assetDownloadSummary: { total: assets.length, complete, downloaded, reused, inaccessibleSource, sourceMissing, failed, skipped, pending },
      assetArchiveProgress: { stage, currentIndex, updatedAt: new Date().toISOString() }
    };
    return { metadata, assetResults };
  };

  const persistProgressInternally = async (stage, currentIndex = null) => {
    const snapshot = buildProgressSnapshot(stage, currentIndex);
    await chrome.storage.local.set({
      currentArchiveProgress: {
        folder,
        metadata: snapshot.metadata,
        assets: snapshot.assetResults,
        updatedAt: new Date().toISOString()
      }
    });
    return snapshot.metadata;
  };

  // Keep per-asset progress inside extension storage. Export the JSON reports only once
  // after processing so Chrome does not open repeated Save As dialogs.
  let finalMetadata = await persistProgressInternally('initialised', null);

  let stopped = false;
  let lastProcessedIndex = null;
  for (let index = 0; index < assets.length; index += 1) {
    // A stop request is graceful: never interrupt the file already being resolved or
    // downloaded. Finish it, save partial reports, then do not start the next asset.
    if (index > 0 && shouldStop && shouldStop()) {
      stopped = true;
      break;
    }
    if (assetResults[index]?.download?.reused === true || assetResults[index]?.download?.retainedDecision === true) {
      // Reused assets require no network or download-manager work. In responsive
      // modes, batch their progress updates so large conversations do not flood
      // extension storage and Chrome's UI message loop.
      const reportEvery = Math.max(1, Number(speedProfile.reusedProgressEvery) || 1);
      const shouldReport = index === 0 || index === assets.length - 1 || ((index + 1) % reportEvery === 0);
      if (shouldReport && progressCallback) await progressCallback({ index, total: assets.length, asset: assetResults[index], stage: 'reused', reason: assetResults[index]?.download?.repairReason || null });
      lastProcessedIndex = index;
      if (shouldReport) finalMetadata = await persistProgressInternally('processing', index);
      continue;
    }
    if (progressCallback) await progressCallback({ index, total: assets.length, asset: assets[index], stage: 'resolving', reason: assetResults[index]?.download?.repairReason || null });
    assetResults[index] = await downloadAsset(assets[index], folder, resolveAsset);
    assetResults[index].download = {
      ...(assetResults[index].download || {}),
      repairDecision: previousDetails[index]?.state || 'new_or_unverified',
      repairReason: previousDetails[index]?.reason || 'No verified local copy was found.'
    };
    lastProcessedIndex = index;
    finalMetadata = await persistProgressInternally('processing', index);
    if (shouldStop && shouldStop()) {
      stopped = true;
      break;
    }
    // Give Chrome's download manager, renderer and disk writer time to breathe.
    // Responsive is the default so active Chrome tabs remain usable. Faster modes are available for unattended runs.
    await sleep(speedProfile.assetDelayMs);
  }

  finalMetadata = await persistProgressInternally(stopped ? 'stopped' : 'completed', lastProcessedIndex);
  documentIds.push(await downloadTextFile(`${folder}/metadata.json`, 'application/json', JSON.stringify(finalMetadata, null, 2)));
  documentIds.push(await downloadTextFile(`${folder}/assets.json`, 'application/json', JSON.stringify(assetResults, null, 2)));
  const summary = finalMetadata.assetDownloadSummary;
  return {
    folder,
    stopped,
    downloadIds: documentIds,
    assets: { total: summary.total, complete: summary.complete ?? ((summary.downloaded || 0) + (summary.reused || 0)), downloaded: summary.downloaded, reused: summary.reused || 0, inaccessibleSource: summary.inaccessibleSource || 0, sourceMissing: summary.sourceMissing, failed: summary.failed, skipped: summary.skipped, pending: summary.pending },
    assetResults,
    speedProfile: speedProfile.key
  };
}
let lastBatchProgressEmitAt = 0;
async function emitBatchProgress(state, force = false) {
  const profile = await getArchiveSpeedProfile();
  const now = Date.now();
  const terminal = state?.status && state.status !== 'running';
  const important = terminal || state?.current == null || state?.stopRequested;
  if (!force && !important && now - lastBatchProgressEmitAt < (profile.progressIntervalMs || 0)) return;
  lastBatchProgressEmitAt = now;
  await chrome.storage.local.set({ batchArchiveState: state });
  try { await chrome.runtime.sendMessage({ type: 'GPT_SYNC_BATCH_PROGRESS', state }); } catch {}
}
function publicBatchState(batch) {
  if (!batch) return null;
  return {
    id: batch.id, status: batch.status, startedAt: batch.startedAt, finishedAt: batch.finishedAt || null,
    total: batch.items.length, completed: batch.completed, skipped: batch.skipped || 0, failed: batch.failed, currentIndex: batch.currentIndex,
    current: batch.current || null, stopRequested: batch.stopRequested, rateLimit: batch.rateLimit || null, rateLimitHistory: batch.rateLimitHistory || [],
    results: batch.results.slice(), errors: batch.errors.slice()
  };
}
async function startBatchArchive(items, retryCount = 0) {
  if (activeBatch && activeBatch.status === 'running') throw new Error('A batch archive is already running.');
  const cleanItems = (Array.isArray(items) ? items : []).filter((x) => x && x.id).map((x) => ({ id: String(x.id), title: String(x.title || 'Untitled conversation'), archived: Boolean(x.archived), updateTime: x.updateTime || null }));
  if (!cleanItems.length) throw new Error('No conversations were selected for batch archiving.');
  activeBatch = {
    id: crypto.randomUUID(), status: 'running', startedAt: new Date().toISOString(), finishedAt: null,
    items: cleanItems, completed: 0, skipped: 0, failed: 0, currentIndex: -1, current: null,
    stopRequested: false, rateLimit: null, rateLimitHistory: [], retryCount: Math.max(0, Math.min(5, Number(retryCount) || 0)), results: [], errors: []
  };
  await emitBatchProgress(publicBatchState(activeBatch));
  void processBatch(activeBatch);
  return publicBatchState(activeBatch);
}
async function navigateWorkerToConversation(tabId, conversationId) {
  const url = `https://chatgpt.com/c/${encodeURIComponent(conversationId)}?gpt-sync-worker=${Date.now()}`;
  await chrome.tabs.update(tabId, { url, active: false });
  await waitForTabComplete(tabId);
  await sleep(400);
  return url;
}

async function processBatch(batch) {
  let worker = null;
  try {
    worker = await createPersistentWorker();
    {
      const catalog = await bootstrapCatalogFromDownloadHistory(batch.items, await loadSyncCatalog());
      for (let index = 0; index < batch.items.length; index += 1) {
        if (batch.stopRequested) break;
        const item = batch.items[index];
        batch.currentIndex = index; batch.current = item;
        const previous = catalog[item.id];
        const localIntegrityOk = previous?.integrity?.ok !== false;
        if (previous?.status === 'completed' && localIntegrityOk && sameUpdateTime(previous.updateTime, item.updateTime)) {
          batch.skipped += 1;
          batch.results.push({ id: item.id, title: item.title, skippedUnchanged: true, previous, at: new Date().toISOString() });
          await emitBatchProgress(publicBatchState(batch));
          continue;
        }
        worker.url = await navigateWorkerToConversation(worker.tabId, item.id);
        await emitBatchProgress(publicBatchState(batch));
        let lastError = null; let saved = null; let metadata = null;
        for (let attempt = 0; attempt <= batch.retryCount; attempt += 1) {
          if (batch.stopRequested) break;
          try {
            const response = await requestArchivePageWithRetry(worker.tabId, item.id);
            if (!response?.ok) throw new Error(response?.error || 'Archive failed.');
            metadata = response.result.metadata;
            saved = await saveArchiveBundle(response.result, async ({ index: assetIndex, total: assetTotal, asset, stage, reason }) => {
              const assetReason = stage === 'reused'
                ? (reason || 'Verified local file; no download required.')
                : stage === 'downloading'
                  ? (reason || 'Starting Chrome download.')
                  : stage === 'checking'
                    ? (reason || 'Checking local archive.')
                    : stage === 'unavailable'
                      ? (reason || 'Source file is unavailable.')
                      : (reason ? `Repair reason: ${reason}` : null);
              batch.current = { ...item, assetIndex, assetTotal, assetName: asset?.localFilename || asset?.filename || asset?.name || null, assetStage: stage || null, assetReason, stoppingAfterCurrentFile: batch.stopRequested };
              await emitBatchProgress(publicBatchState(batch));
            }, async (asset) => {
              if (!asset?.fileId) throw new Error('Asset has no file ID.');
              return resolveAssetWithBackoff(worker, item.id, asset, async ({ attempt, attempts }) => {
                batch.current = { ...item, assetIndex: batch.current?.assetIndex, assetTotal: batch.current?.assetTotal, assetName: asset?.localFilename || asset?.filename || asset?.name || null, resolverAttempt: attempt, resolverAttempts: attempts, stoppingAfterCurrentFile: batch.stopRequested };
                await emitBatchProgress(publicBatchState(batch));
              });
            }, () => batch.stopRequested, previous?.folder || null, previous || null);
            metadata = { ...metadata, assetDownloadSummary: saved.assets };
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            if (attempt < batch.retryCount) await sleep(300 * (attempt + 1));
          }
        }
        if (batch.stopRequested) {
          if (saved) {
            batch.results.push({ id: item.id, title: item.title, partial: true, metadata: { ...metadata, assetDownloadSummary: saved.assets }, saved, at: new Date().toISOString() });
            await emitBatchProgress(publicBatchState(batch));
          }
          break;
        }
        if (lastError) {
          batch.failed += 1;
          batch.errors.push({ id: item.id, title: item.title, error: String(lastError?.message || lastError), at: new Date().toISOString() });
        } else {
          batch.completed += 1;
          await saveSyncCatalogEntry(item, metadata, saved);
          batch.results.push({ id: item.id, title: item.title, metadata, saved, at: new Date().toISOString() });
        }
        await emitBatchProgress(publicBatchState(batch));
      }
    }
    batch.status = batch.stopRequested ? 'stopped' : (batch.failed ? 'completed-with-errors' : 'completed');
  } catch (error) {
    batch.status = batch.stopRequested ? 'stopped' : 'failed';
    batch.errors.push({ id: batch.current?.id || null, title: batch.current?.title || null, error: String(error?.message || error), at: new Date().toISOString() });
  } finally {
    await closePersistentWorker(worker);
    try { await unregisterWorkerScripts(); } catch {}
    batch.current = null; batch.finishedAt = new Date().toISOString();
    await emitBatchProgress(publicBatchState(batch));
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'GPT_SYNC_OPEN_CHATGPT') {
    chrome.tabs.create({ url: 'https://chatgpt.com/' }).then((tab) => sendResponse({ ok: true, tabId: tab.id })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_FIND_TAB') {
    chrome.tabs.query({ url: ['https://chatgpt.com/*'] }).then((tabs) => sendResponse({ ok: true, tab: tabs[0] ? { id: tabs[0].id, url: tabs[0].url, title: tabs[0].title } : null })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_DISCOVER') {
    runPassiveDiscovery(message.includeArchived !== false, message.pageSize).then(sendResponse).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }

  if (message.type === 'GPT_SYNC_PROJECT_INVENTORY') {
    runProjectInventory(message.projectIds).then((result) => sendResponse({ ok: true, result })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_PROBE_PROJECT_FILE_RESOLVERS') {
    probeProjectFileResolvers(message.inventory).then((result) => sendResponse({ ok: true, result })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_ARCHIVE_PROJECT_FILES') {
    archiveProjectInventory(message.inventory).then((result) => sendResponse({ ok: true, result })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_EXPORT_PROJECT_RESOLVER_PROBE') {
    const payload = JSON.stringify(message.data || {}, null, 2); const url = `data:application/json;charset=utf-8,${encodeURIComponent(payload)}`; const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    chrome.downloads.download({ url, filename: `GPT Sync/Diagnostics/project-resolver-probe-${stamp}.json`, saveAs: false }).then((downloadId) => sendResponse({ ok: true, downloadId })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_EXPORT_PROJECT_ARCHIVE') {
    const payload = JSON.stringify(message.data || {}, null, 2); const url = `data:application/json;charset=utf-8,${encodeURIComponent(payload)}`; const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    chrome.downloads.download({ url, filename: `GPT Sync/Diagnostics/project-archive-${stamp}.json`, saveAs: false }).then((downloadId) => sendResponse({ ok: true, downloadId })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_EXPORT_PROJECT_INVENTORY') {
    const payload = JSON.stringify(message.data || {}, null, 2); const url = `data:application/json;charset=utf-8,${encodeURIComponent(payload)}`; const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    chrome.downloads.download({ url, filename: `GPT Sync/Diagnostics/project-inventory-${stamp}.json`, saveAs: false }).then((downloadId) => sendResponse({ ok: true, downloadId })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_ARCHIVE_ONE') {
    runPassiveArchive(message.conversationId).then((response) => {
      if (!response?.ok) return sendResponse(response);
      sendResponse({ ok: true, result: response.result.metadata, saved: response.saved });
    }).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_IMPORT_LOCAL_CATALOG') {
    importLocalArchiveCatalog(message.entries).then((result) => sendResponse({ ok: true, result })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_CLEAR_SYNC_CATALOG') {
    chrome.storage.local.remove(['syncCatalog', 'localArchiveImport']).then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_SYNC_PLAN') {
    buildSyncPlan(message.items).then((result) => sendResponse({ ok: true, result })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_BATCH_START') {
    startBatchArchive(message.items, message.retryCount).then((state) => sendResponse({ ok: true, state })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
  if (message.type === 'GPT_SYNC_BATCH_STOP') {
    if (activeBatch && activeBatch.status === 'running') activeBatch.stopRequested = true;
    const state = publicBatchState(activeBatch);
    if (state) emitBatchProgress(state);
    sendResponse({ ok: true, state }); return false;
  }
  if (message.type === 'GPT_SYNC_RATE_LIMIT_RESUME') {
    rateLimitResumeRequested = true;
    sendResponse({ ok: true, state: publicBatchState(activeBatch) }); return false;
  }
  if (message.type === 'GPT_SYNC_BATCH_STATUS') {
    chrome.storage.local.get('batchArchiveState').then((stored) => sendResponse({ ok: true, state: publicBatchState(activeBatch) || stored.batchArchiveState || null })); return true;
  }
  if (message.type === 'GPT_SYNC_FULL_DIAGNOSTIC_START') {
    runFullDiagnostic(message.conversationId, message.maxAssets).then((result) => sendResponse({ ok:true, result })).catch((e)=>sendResponse({ok:false,error:String(e?.message||e)})); return true;
  }
  if (message.type === 'GPT_SYNC_FULL_DIAGNOSTIC_STOP') { if(activeDiagnostic) activeDiagnostic.stopRequested=true; sendResponse({ok:true}); return false; }
  if (message.type === 'GPT_SYNC_FULL_DIAGNOSTIC_STATUS') { chrome.storage.local.get('lastFullDiagnostic').then(x=>sendResponse({ok:true,result:activeDiagnostic||x.lastFullDiagnostic||null})); return true; }
  if (message.type === 'GPT_SYNC_EXPORT_FULL_DIAGNOSTIC') {
    const data=message.data||activeDiagnostic||{}; const stamp=new Date().toISOString().replace(/[:.]/g,'-');
    const report=[`GPT Sync Comparative File Diagnostic v1.4.0 (v1.2.6 discovery baseline)`,`Status: ${data.status||'unknown'}`,`Started: ${data.startedAt||''}`,`Duration: ${data.durationMs||0} ms`,`Conversation: ${data.conversationTitle||''} (${data.conversationId||''})`,`Asset references found: ${data.summary?.assetReferencesFound||0}`,`Selected for test: ${data.summary?.selectedAssets||0}`,`Tested assets: ${data.summary?.testedAssets||0}`,`Diagnostic complete: ${data.summary?.diagnosticComplete?'yes':'no'}`,data.incompleteReason?`Incomplete reason: ${data.incompleteReason}`:null,`Successful: ${data.summary?.successful||0}`,`Failed: ${data.summary?.failed||0}`,`Rate-limit events: ${data.summary?.rateLimitEvents||0}`,`Average successful resolver time: ${data.summary?.averageSuccessMs??'n/a'} ms`,`Failure classes: ${JSON.stringify(data.summary?.failuresByClass||{})}`,`Comparison: ${JSON.stringify(data.summary?.comparison||{})}`,'','See the JSON file for the complete redacted request timeline.'].filter(Boolean).join('\n');
    Promise.all([chrome.downloads.download({url:`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(data,null,2))}`,filename:`GPT Sync/Diagnostics/full-diagnostic-${stamp}.json`,saveAs:false}),chrome.downloads.download({url:`data:text/plain;charset=utf-8,${encodeURIComponent(report)}`,filename:`GPT Sync/Diagnostics/full-diagnostic-${stamp}-REPORT.txt`,saveAs:false})]).then(ids=>sendResponse({ok:true,downloadIds:ids})).catch(e=>sendResponse({ok:false,error:String(e?.message||e)})); return true;
  }
  if (message.type === 'GPT_SYNC_DIAGNOSTICS') {
    sendResponse({ ok: true, result: { mode: 'passive-worker', persistentHooks: false, normalChatGptTabsModified: false, batchWorkerReuse: true, note: 'Discovery, archiving and authenticated asset URL resolution run only inside temporary worker tabs.' } }); return false;
  }
  if (message.type === 'GPT_SYNC_EXPORT_DIAGNOSTICS' || message.type === 'GPT_SYNC_EXPORT' || message.type === 'GPT_SYNC_EXPORT_BATCH') {
    const payload = JSON.stringify(message.data || {}, null, 2); const url = `data:application/json;charset=utf-8,${encodeURIComponent(payload)}`; const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = message.type === 'GPT_SYNC_EXPORT' ? `GPT Sync/Diagnostics/conversation-discovery-${stamp}.json` : message.type === 'GPT_SYNC_EXPORT_BATCH' ? `GPT Sync/Diagnostics/batch-archive-${stamp}.json` : `GPT Sync/Diagnostics/request-diff-${stamp}.json`;
    chrome.downloads.download({ url, filename, saveAs: false }).then((downloadId) => sendResponse({ ok: true, downloadId })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) })); return true;
  }
});
