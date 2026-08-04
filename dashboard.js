'use strict';

const $ = (id) => document.getElementById(id);
let discoveryData = null;
let projectInventoryData = null;
let projectArchiveData = null;
let projectResolverProbeData = null;
let unifiedAuditData = null;
let manualRecoveryData = null;
let lastArchiveScan = null;
let localOnlyReport = null;
let lastAutomaticLibraryRefreshKey = null;

function setMessage(text, kind = '') {
  $('message').textContent = text;
  $('message').className = kind;
  updateHeaderHealth(kind);
}

const UI_SECTION_STATE_KEY = 'gptSyncUiSectionStateV1';
const LAST_SYNC_KEY = 'gptSyncLastSyncAt';

function updateHeaderHealth(kind = '') {
  const badge = $('topHealthBadge');
  if (!badge) return;
  const failed = Number(batchState?.failed || 0);
  const pending = Number(batchState?.pending || 0);
  const scanProblems = Number(lastArchiveScan?.invalidMetadataFolders?.length || 0) + Number((lastArchiveScan?.entries || []).filter((entry) => !entry?.integrity?.ok).length || 0);
  let label = 'Ready';
  let tone = 'neutral';
  if (kind === 'error' || failed > 0 || scanProblems > 0) { label = 'Attention needed'; tone = 'attention'; }
  else if (lastArchiveScan && pending === 0) { label = 'Archive healthy'; tone = 'healthy'; }
  badge.textContent = label;
  badge.className = `health-badge ${tone}`;
  if ($('healthHeadline')) $('healthHeadline').textContent = label;
  if ($('healthDescription')) {
    $('healthDescription').textContent = tone === 'healthy'
      ? 'The selected local archive has been verified with no pending local repairs.'
      : tone === 'attention'
        ? 'Review the status and audit details for items that need attention.'
        : 'Run discovery and verify your archive for a complete status.';
  }
}

async function setLastSyncTimestamp(value = Date.now()) {
  const timestamp = normalizeTimestamp(value) || Date.now();
  await chrome.storage.local.set({ [LAST_SYNC_KEY]: timestamp });
  renderLastSyncTimestamp(timestamp);
}

function renderLastSyncTimestamp(value) {
  const target = $('lastSyncTime');
  if (!target) return;
  target.textContent = value ? formatFriendlyDate(value) : 'Never';
  target.title = value ? timestampTitle(value) : '';
}

async function restoreUiPreferences() {
  const stored = await chrome.storage.local.get([UI_SECTION_STATE_KEY, LAST_SYNC_KEY]);
  const states = stored[UI_SECTION_STATE_KEY] || {};
  document.querySelectorAll('details.panel').forEach((section, index) => {
    const key = section.id || section.dataset.uiSectionKey || `${section.className}:${index}`;
    section.dataset.uiSectionKey = key;
    if (Object.prototype.hasOwnProperty.call(states, key)) section.open = Boolean(states[key]);
    section.addEventListener('toggle', async () => {
      const current = (await chrome.storage.local.get(UI_SECTION_STATE_KEY))[UI_SECTION_STATE_KEY] || {};
      current[key] = section.open;
      await chrome.storage.local.set({ [UI_SECTION_STATE_KEY]: current });
    });
  });
  renderLastSyncTimestamp(stored[LAST_SYNC_KEY] || 0);
}

async function resetUiLayout() {
  await chrome.storage.local.remove(UI_SECTION_STATE_KEY);
  document.querySelectorAll('details.panel').forEach((section) => {
    section.open = section.classList.contains('primary-actions') || section.classList.contains('archive-status-section') || section.id === 'libraryPanel' || (section.classList.contains('main-section') && !section.querySelector('#queueProgress'));
  });
  setMessage('UI layout reset to the default section arrangement.', 'success');
}

function disabledReason(id) {
  const reasons = {
    archiveAll: 'Run conversation discovery first.',
    scanArchiveFolder: 'Choose an archive folder first.',
    openLibrary: 'Choose an archive folder first.',
    checkSyncPlan: 'Run conversation discovery first.',
    scanProjects: 'Run conversation discovery first.',
    exportProjectInventory: 'Probe project files first.',
    probeProjectResolver: 'Probe project files first.',
    archiveProjectFiles: 'Probe project files and find project files first.',
    runUnifiedAudit: 'Choose the archive folder, run discovery, and probe project files first.',
    exportUnifiedAudit: 'Run the complete archive audit first.',
    showRecoveryList: 'Run the complete archive audit first.',
    exportRecoveryList: 'Run the complete archive audit first.',
    refreshLibrary: 'Choose an archive folder first.'
  };
  return reasons[id] || 'This action is not available yet.';
}

function refreshDisabledTooltips() {
  document.querySelectorAll('button').forEach((button) => {
    if (button.disabled) button.title = disabledReason(button.id);
    else if (button.title === disabledReason(button.id) || button.dataset.gptSyncDisabledTitle === '1') button.removeAttribute('title');
    button.dataset.gptSyncDisabledTitle = button.disabled ? '1' : '0';
  });
}

function renderLog(logs = []) {
  if (!logs.length) { $('log').textContent = 'No requests yet.'; return; }
  $('log').textContent = logs.map((entry) => {
    const time = entry.time ? new Date(entry.time).toLocaleTimeString() : '';
    return `${time}  ${entry.method || ''} ${entry.path || ''}\n${entry.status || 'ERR'}  returned=${entry.returned ?? '-'} total=${entry.total ?? '-'} elapsed=${entry.elapsedMs ?? '-'}ms`;
  }).join('\n\n');
}


function normalizeTimestamp(value) {
  if (value == null || value === '') return 0;
  const number = Number(value);
  const date = Number.isFinite(number)
    ? new Date(number > 1e12 ? number : number * 1000)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}

function formatFriendlyDate(value) {
  const time = normalizeTimestamp(value);
  if (!time) return 'Unknown date';
  return new Intl.DateTimeFormat(undefined, {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit'
  }).format(new Date(time));
}

function timestampTitle(value) {
  const time = normalizeTimestamp(value);
  return time ? new Date(time).toISOString() : '';
}

function renderResults() {
  if (!discoveryData) return;
  const query = $('search').value.trim().toLowerCase();
  const filter = $('filter').value;
  const all = [
    ...discoveryData.active.map((x) => ({ ...x, archived: false })),
    ...discoveryData.archived.map((x) => ({ ...x, archived: true }))
  ].filter((item) => {
    if (filter === 'active' && item.archived) return false;
    if (filter === 'archived' && !item.archived) return false;
    return !query || `${item.title} ${item.id}`.toLowerCase().includes(query);
  });

  $('results').className = 'results';
  $('results').innerHTML = all.length ? all.map((item) => `
    <div class="item">
      <span class="badge ${item.archived ? 'archived' : ''}">${item.archived ? 'Archived' : 'Active'}</span>
      <div><strong>${escapeHtml(item.title)}</strong><br><small>${escapeHtml(item.id || '')}</small></div>
      <small title="${escapeHtml(timestampTitle(item.updateTime))}">Updated: ${escapeHtml(formatFriendlyDate(item.updateTime))}</small>
      <button class="archive-button secondary" data-conversation-id="${escapeHtml(item.id || '')}" data-title="${escapeHtml(item.title || '')}">Archive</button>
    </div>`).join('') : '<p class="muted">No matching conversations.</p>';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ '&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;' }[char]));
}

async function findTab() {
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_FIND_TAB' });
  if (response?.tab) {
    $('tabInfo').textContent = `Using: ${response.tab.url}`;
    $('bridge').textContent = 'Tab found';
    return true;
  }
  $('tabInfo').textContent = 'No ChatGPT tab found.';
  $('bridge').textContent = 'No tab';
  return false;
}


function speedLabel(value = $('archiveSpeed')?.value) {
  return value === 'lowImpact' ? 'Low impact' : value === 'fast' ? 'Fast' : value === 'balanced' ? 'Balanced' : 'Responsive';
}

function setSyncControlsRunning(running) {
  const ids = ['discover', 'scanProjects', 'exportProjectInventory', 'diagnose', 'chooseArchiveFolder', 'scanArchiveFolder', 'checkSyncPlan', 'findLocalOnly', 'openLibrary', 'includeArchived', 'archiveSpeed', 'conversationRetryCount', 'customRetryCount', 'libraryProjectFilter'];
  for (const id of ids) {
    const element = $(id);
    if (element) element.disabled = Boolean(running);
  }
  if (!running) {
    $('scanArchiveFolder').disabled = !archiveDirectoryHandle;
    $('checkSyncPlan').disabled = !discoveryData;
    $('scanProjects').disabled = !discoveryData;
    updateLocalOnlyButton();
  }
}

async function loadArchiveSpeedSetting() {
  const stored = await chrome.storage.local.get('archiveSpeed');
  const value = ['responsive', 'balanced', 'fast', 'lowImpact'].includes(stored.archiveSpeed) ? stored.archiveSpeed : 'responsive';
  $('archiveSpeed').value = value;
}

$('archiveSpeed').addEventListener('change', async () => {
  const stored = await chrome.storage.local.get('archiveSpeed');
  const previous = ['responsive', 'balanced', 'fast', 'lowImpact'].includes(stored.archiveSpeed) ? stored.archiveSpeed : 'responsive';
  const value = $('archiveSpeed').value;
  if (value === 'fast' && previous !== 'fast') {
    const confirmed = confirm('Fast mode is intended for unattended syncing and may make Chrome feel less responsive. Continue?');
    if (!confirmed) {
      $('archiveSpeed').value = previous;
      return;
    }
  }
  await chrome.storage.local.set({ archiveSpeed: value });
  const label = speedLabel(value);
  setMessage(`${label} download mode selected. It will apply to the next asset.`, 'success');
  if (batchState) renderBatchState(batchState);
});

void loadArchiveSpeedSetting();

function normaliseRetryTimeout(value, fallback = 90) {
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(1800, parsed)) : fallback;
}

function selectedRetryTimeout() {
  const mode = $('conversationRetryCount').value;
  if (mode === '0') return 0;
  return mode === 'custom'
    ? normaliseRetryTimeout($('customRetryCount').value, 300)
    : normaliseRetryTimeout(mode, 90);
}

function updateCustomRetryVisibility() {
  const custom = $('conversationRetryCount').value === 'custom';
  $('customRetryLabel').hidden = !custom;
  $('customRetryCount').disabled = !custom || Boolean(batchState?.status === 'running');
}

async function loadConversationRetrySetting() {
  const stored = await chrome.storage.local.get(['conversationRetryMode', 'conversationRetryCustom']);
  const rawMode = String(stored.conversationRetryMode ?? '90');
  const legacyMap = { '1': '45', '2': '90' };
  const migratedMode = legacyMap[rawMode] || rawMode;
  const mode = ['0', '45', '90', 'custom'].includes(migratedMode) ? migratedMode : '90';
  $('conversationRetryCount').value = mode;
  $('customRetryCount').value = normaliseRetryTimeout(stored.conversationRetryCustom, 300);
  updateCustomRetryVisibility();
}

async function saveConversationRetrySetting() {
  const mode = $('conversationRetryCount').value;
  const custom = normaliseRetryTimeout($('customRetryCount').value, 300);
  $('customRetryCount').value = custom;
  await chrome.storage.local.set({ conversationRetryMode: mode, conversationRetryCustom: custom });
  const timeout = selectedRetryTimeout();
  setMessage(timeout === 0 ? 'Conversation retries disabled.' : `Conversation retry timeout set to ${timeout} seconds.`, 'success');
}

$('conversationRetryCount').addEventListener('change', async () => {
  updateCustomRetryVisibility();
  await saveConversationRetrySetting();
});
$('customRetryCount').addEventListener('change', saveConversationRetrySetting);
$('customRetryCount').addEventListener('blur', saveConversationRetrySetting);

void loadConversationRetrySetting();


$('openChatgpt').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'GPT_SYNC_OPEN_CHATGPT' });
  setMessage('ChatGPT opened. Sign in if needed, then reload this dashboard or run discovery.');
});

$('discover').addEventListener('click', async () => {
  $('discover').disabled = true;
  $('export').disabled = true;
  setMessage('Discovering active and archived conversations…');
  $('bridge').textContent = 'Connecting';
  $('auth').textContent = 'Checking';
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'GPT_SYNC_DISCOVER',
      includeArchived: $('includeArchived').checked,
      pageSize: 100
    });
    if (!response?.ok) throw Object.assign(new Error(response?.error || 'Discovery failed.'), { logs: response?.logs || [] });
    discoveryData = response.result;
    $('bridge').textContent = 'Connected';
    $('auth').textContent = 'Valid';
    $('active').textContent = discoveryData.counts.active;
    $('archived').textContent = discoveryData.counts.archived;
    $('total').textContent = discoveryData.counts.total;
    const last = discoveryData.logs.at(-1);
    $('lastStatus').textContent = last ? `${last.status} OK` : 'OK';
    $('tabInfo').textContent = `Using: ${response.tab?.url || discoveryData.pageUrl}`;
    renderLog(discoveryData.logs);
    $('search').disabled = false;
    $('filter').disabled = false;
    $('export').disabled = false;
    $('archiveAll').disabled = false;
    $('checkSyncPlan').disabled = false;
    $('scanProjects').disabled = false;
    updateLocalOnlyButton();
    renderResults();
    populateFullDiagnosticConversationSelector();
    setMessage(`Discovery complete: ${discoveryData.counts.active} active and ${discoveryData.counts.archived} archived conversations.`, 'success');
    await chrome.storage.local.set({ lastDiscovery: discoveryData });
  } catch (error) {
    $('bridge').textContent = 'Failed';
    $('auth').textContent = 'Failed';
    $('lastStatus').textContent = 'Error';
    renderLog(error.logs || []);
    setMessage(String(error.message || error), 'error');
  } finally {
    $('discover').disabled = false;
  }
});




let singleArchiveProgressTimer = null;

function formatArchiveProgress(progress, title) {
  const metadata = progress?.metadata || {};
  const summary = metadata.assetDownloadSummary || {};
  const state = metadata.assetArchiveProgress || {};
  const total = Number(summary.total || 0);
  const index = Number.isInteger(state.currentIndex) ? state.currentIndex : null;
  const checked = index === null ? 0 : Math.min(total, index + 1);
  const downloaded = Number(summary.downloaded || 0);
  const reused = Number(summary.reused || 0);
  const complete = Number(summary.complete ?? (downloaded + reused));
  const inaccessible = Number(summary.inaccessibleSource || 0);
  const missing = Number(summary.sourceMissing || 0);
  const failed = Number(summary.failed || 0);
  const pending = Number(summary.pending || 0);
  const current = Array.isArray(progress?.assets) && index !== null ? progress.assets[index] : null;
  const name = current?.name || current?.filename || current?.localFilename || current?.fileId || 'Preparing archive';
  if (state.stage === 'completed') {
    return `Finishing “${title}” — ${complete} complete: ${downloaded} downloaded, ${reused} reused; inaccessible ${inaccessible}, missing ${missing}, failed ${failed}.`;
  }
  if (state.stage === 'initialised') {
    return `Preparing “${title}” — ${total} assets found.`;
  }
  return `Archiving “${title}” — checking asset ${Math.max(1, checked)} of ${total}: ${name}
Complete: ${complete}  Downloaded: ${downloaded}  Reused: ${reused}  Inaccessible: ${inaccessible}  Missing: ${missing}  Failed: ${failed}  Pending: ${pending}`;
}

function startSingleArchiveProgress(title, button) {
  stopSingleArchiveProgress();
  const tick = async () => {
    try {
      const stored = await chrome.storage.local.get('currentArchiveProgress');
      const progress = stored.currentArchiveProgress;
      if (!progress?.metadata) return;
      const text = formatArchiveProgress(progress, title);
      setMessage(text);
      const state = progress.metadata.assetArchiveProgress || {};
      const summary = progress.metadata.assetDownloadSummary || {};
      const total = Number(summary.total || 0);
      const checked = Number.isInteger(state.currentIndex) ? Math.min(total, state.currentIndex + 1) : 0;
      button.textContent = total ? `${checked}/${total}` : 'Archiving…';
    } catch {}
  };
  void tick();
  singleArchiveProgressTimer = setInterval(tick, 1000);
}

function stopSingleArchiveProgress() {
  if (singleArchiveProgressTimer) clearInterval(singleArchiveProgressTimer);
  singleArchiveProgressTimer = null;
}

$('results').addEventListener('click', async (event) => {
  const button = event.target.closest('.archive-button');
  if (!button) return;
  const conversationId = button.dataset.conversationId;
  const title = button.dataset.title || 'conversation';
  if (!conversationId) return;
  button.disabled = true;
  button.classList.add('busy');
  button.textContent = 'Archiving…';
  setMessage(`Archiving “${title}” in a temporary worker tab…`);
  startSingleArchiveProgress(title, button);
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_ARCHIVE_ONE', conversationId });
    if (!response?.ok) throw new Error(response?.error || 'Archive failed.');
    stopSingleArchiveProgress();
    setMessage(`Archived “${title}” to Downloads/${response.saved.folder}.`, 'success');
    button.textContent = 'Saved';
  } catch (error) {
    stopSingleArchiveProgress();
    button.disabled = false;
    button.classList.remove('busy');
    button.textContent = 'Retry';
    setMessage(String(error?.message || error), 'error');
  }
});


$('scanProjects').addEventListener('click', async () => {
  $('scanProjects').disabled = true;
  $('exportProjectInventory').disabled = true;
  setMessage('Probing ChatGPT project pages for file inventory records…');
  try {
    const items = allDiscoveredItems();
    const projectIds = [...new Set(items.map((item) => item.gizmoId).filter((id) => /^g-p-[a-zA-Z0-9]+$/.test(String(id || ''))))];
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_PROJECT_INVENTORY', projectIds });
    if (!response?.ok) throw new Error(response?.error || 'Project inventory probe failed.');
    projectInventoryData = response.result;
    await chrome.storage.local.set({ lastProjectInventory: projectInventoryData });
    const counts = projectInventoryData.counts || {};
    $('projectInventoryLog').textContent = [
      `Requested projects: ${counts.requestedProjects || 0}`,
      `Projects observed: ${counts.discoveredProjects || 0}`,
      `Unique file records observed: ${counts.uniqueFiles || 0}`,
      `Native project/file requests captured: ${counts.capturedRequests || 0}`,
      '',
      projectInventoryData.note || ''
    ].join('\n');
    $('exportProjectInventory').disabled = false;
    $('archiveProjectFiles').disabled = !(counts.uniqueFiles > 0);
    $('probeProjectResolver').disabled = !(counts.uniqueFiles > 0);
    $('runUnifiedAudit').disabled = !(archiveDirectoryHandle && discoveryData && projectInventoryData);
    setMessage(`Project inventory probe complete: ${counts.uniqueFiles || 0} unique file records observed.`, counts.uniqueFiles ? 'success' : 'error');
  } catch (error) {
    $('projectInventoryLog').textContent = String(error?.message || error);
    setMessage(`Project inventory probe failed: ${error?.message || error}`, 'error');
  } finally {
    $('scanProjects').disabled = !discoveryData;
  }
});

$('probeProjectResolver').addEventListener('click', async () => {
  if (!projectInventoryData) return;
  $('probeProjectResolver').disabled = true;
  $('exportProjectResolver').disabled = true;
  setMessage('Testing project-aware file resolver variants…');
  $('projectInventoryLog').textContent += '\n\nProject resolver probe is running…';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_PROBE_PROJECT_FILE_RESOLVERS', inventory: projectInventoryData });
    if (!response?.ok) throw new Error(response?.error || 'Project resolver probe failed.');
    projectResolverProbeData = response.result;
    await chrome.storage.local.set({ lastProjectResolverProbe: projectResolverProbeData });
    const variants = projectResolverProbeData.summary?.variants || {};
    $('projectInventoryLog').textContent = ['Project resolver probe complete:', ...Object.entries(variants).map(([name, row]) => `${name}: ${row.success || 0}/${row.attempts || 0} successful; statuses ${JSON.stringify(row.statuses || {})}`)].join('\n');
    $('exportProjectResolver').disabled = false;
    const success = Object.values(variants).some((row) => (row.success || 0) > 0);
    setMessage(success ? 'A working project-file resolver variant was found. Export the probe report.' : 'No tested resolver variant returned a signed URL. Export the probe report.', success ? 'success' : 'error');
  } catch (error) {
    $('projectInventoryLog').textContent += `\n\nProbe failed: ${error?.message || error}`;
    setMessage(`Project resolver probe failed: ${error?.message || error}`, 'error');
  } finally {
    $('probeProjectResolver').disabled = !projectInventoryData?.counts?.uniqueFiles;
  }
});

$('exportProjectResolver').addEventListener('click', async () => {
  if (!projectResolverProbeData) return;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_EXPORT_PROJECT_RESOLVER_PROBE', data: projectResolverProbeData });
  setMessage(response?.ok ? 'Project resolver probe exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok ? 'success' : 'error');
});

$('archiveProjectFiles').addEventListener('click', async () => {
  if (!projectInventoryData) return;
  $('archiveProjectFiles').disabled = true;
  $('exportProjectArchive').disabled = true;
  setMessage('Archiving project-only files… Keep Chrome open until this finishes.');
  $('projectInventoryLog').textContent += '\n\nProject file archive is running…';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_ARCHIVE_PROJECT_FILES', inventory: projectInventoryData });
    if (!response?.ok) throw new Error(response?.error || 'Project file archive failed.');
    projectArchiveData = response.result;
    await chrome.storage.local.set({ lastProjectArchive: projectArchiveData });
    const summary = projectArchiveData.summary || {};
    $('projectInventoryLog').textContent = [
      `Projects processed: ${summary.projects || 0}`,
      `Project files discovered: ${summary.total || 0}`,
      `Downloaded: ${summary.downloaded || 0}`,
      `Reused locally: ${summary.reused || 0}`,
      `Inaccessible source: ${summary.inaccessibleSource || 0}`,
      `Source missing: ${summary.sourceMissing || 0}`,
      `Failed: ${summary.failed || 0}`
    ].join('\n');
    $('exportProjectArchive').disabled = false;
    setMessage(`Project archive complete: ${(summary.downloaded || 0) + (summary.reused || 0)} of ${summary.total || 0} files are local.`, summary.failed ? 'error' : 'success');
  } catch (error) {
    $('projectInventoryLog').textContent += `\n\nArchive failed: ${error?.message || error}`;
    setMessage(`Project file archive failed: ${error?.message || error}`, 'error');
  } finally {
    $('archiveProjectFiles').disabled = !projectInventoryData?.counts?.uniqueFiles;
  }
});



function projectArchiveStateMap() {
  const map = new Map();
  for (const project of projectArchiveData?.projects || []) {
    for (const file of project.files || []) map.set(`${project.projectId}:${file.fileId}`, file);
  }
  return map;
}

async function findProjectFileInSelectedTree(projectId, filename, maxDepth = 8) {
  if (!archiveDirectoryHandle) return null;
  const targetName = String(filename || '').toLowerCase();
  const targetProject = String(projectId || '').toLowerCase();
  let checked = 0;
  async function walk(dir, parts, depth) {
    if (depth > maxDepth || checked > 4000) return null;
    checked += 1;
    const joined = parts.join('/').toLowerCase();
    try {
      const handle = await dir.getFileHandle(filename);
      if (!targetProject || joined.includes(targetProject)) return { handle, path: [...parts, filename].join('/') };
    } catch {}
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== 'directory' || name.startsWith('.')) continue;
      const result = await walk(handle, [...parts, name], depth + 1);
      if (result) return result;
    }
    return null;
  }
  return walk(archiveDirectoryHandle, [archiveDirectoryHandle.name], 0);
}

function collectAssetMetadata(assetDetail) {
  const source = assetDetail?.previousAsset && typeof assetDetail.previousAsset === 'object' ? assetDetail.previousAsset : {};
  const values = new Map();
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 5) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 50)) visit(item, depth + 1);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      const normalized = String(key).toLowerCase();
      if (item != null && (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) {
        if (!values.has(normalized)) values.set(normalized, item);
      } else if (item && typeof item === 'object') visit(item, depth + 1);
    }
  };
  visit(source);
  const pick = (...keys) => {
    for (const key of keys) if (values.has(key)) return values.get(key);
    return null;
  };
  const fileId = assetDetail?.fileId || pick('file_id', 'fileid', 'id');
  const fallbackName = assetDetail?.filename || source?.localFilename || source?.filename || source?.name || (fileId ? `${fileId}.bin` : null);
  const candidates = [
    pick('original_filename', 'originalfilename'), pick('file_name', 'filename'), pick('upload_name', 'display_name'),
    source?.filename, source?.name, source?.localFilename
  ].filter((value) => typeof value === 'string' && value.trim());
  const isFallback = (value) => {
    const text = String(value || '').trim();
    if (!text) return true;
    if (fileId && text.toLowerCase().startsWith(String(fileId).toLowerCase())) return true;
    return /^file_[0-9a-f]+\.(bin|dat)$/i.test(text);
  };
  const originalFilename = candidates.find((value) => !isFallback(value)) || null;
  const messageId = pick('message_id', 'messageid', 'parent_message_id', 'parentmessageid');
  const messageTime = pick('message_time', 'create_time', 'created_at', 'creation_time', 'timestamp', 'time');
  const mimeType = pick('mime_type', 'mimetype', 'content_type', 'contenttype', 'type') || source?.mimeType || null;
  const download = source?.download && typeof source.download === 'object' ? source.download : {};
  return {
    originalFilename,
    fallbackFilename: fallbackName,
    mimeType,
    messageId: messageId ? String(messageId) : null,
    messageTime: messageTime ?? null,
    sourceKind: pick('file_response_type', 'asset_type', 'attachment_type', 'location') || null,
    repairOutcome: download.state || download.failureClass || (download.ok === true ? 'downloaded' : null),
    repairError: download.error || null
  };
}

function conversationAuditFromScan(scan) {
  const records = [];
  for (const entry of scan?.entries || []) {
    for (const asset of entry.integrity?.assetDetails || []) {
      const metadata = collectAssetMetadata(asset);
      records.push({
        scope: 'conversation', conversationId: entry.conversationId, title: entry.title,
        fileId: asset.fileId, name: metadata.originalFilename || asset.filename,
        originalFilename: metadata.originalFilename, fallbackFilename: metadata.fallbackFilename,
        mimeType: metadata.mimeType, messageId: metadata.messageId, messageTime: metadata.messageTime,
        sourceKind: metadata.sourceKind, repairOutcome: metadata.repairOutcome, repairError: metadata.repairError,
        conversationUrl: entry.conversationId ? `https://chatgpt.com/c/${entry.conversationId}` : null,
        localPath: asset.localPath, state: asset.state, reason: asset.reason || null,
        expectedSizeBytes: asset.expectedSize ?? null, actualSizeBytes: asset.localSize ?? null
      });
    }
  }
  return records;
}

function buildManualRecoveryReport(audit) {
  const attentionStates = new Set(['unresolved', 'missing', 'not_yet_archived', 'failed', 'size_mismatch', 'inaccessible_source', 'source_missing']);
  const records = (audit?.records || []).filter((record) => attentionStates.has(record.state)).map((record, index) => ({
    index: index + 1,
    scope: record.scope,
    conversationTitle: record.title || null,
    conversationId: record.conversationId || null,
    conversationUrl: record.conversationUrl || (record.conversationId ? `https://chatgpt.com/c/${record.conversationId}` : null),
    projectId: record.projectId || null,
    messageId: record.messageId || null,
    messageTime: record.messageTime || null,
    fileId: record.fileId || null,
    originalFilename: record.originalFilename || null,
    fallbackFilename: record.fallbackFilename || record.name || null,
    bestFilename: record.originalFilename || record.name || record.fallbackFilename || (record.fileId ? `${record.fileId}.bin` : 'unknown'),
    mimeType: record.mimeType || null,
    sourceKind: record.sourceKind || null,
    expectedSizeBytes: record.expectedSizeBytes ?? null,
    actualSizeBytes: record.actualSizeBytes ?? null,
    localPath: record.localPath || null,
    state: record.state,
    reason: record.reason || null,
    repairOutcome: record.repairOutcome || null,
    repairError: record.repairError || null,
    manualCheck: record.conversationId ? 'Open the conversation URL and search around the attachment message. Match by filename, file ID, size, or message time.' : 'Review the matching Project file inventory.'
  }));
  const byConversation = {};
  for (const record of records) {
    const key = record.conversationTitle || record.projectId || record.scope || 'Unknown';
    byConversation[key] = (byConversation[key] || 0) + 1;
  }
  return {
    capturedAt: new Date().toISOString(),
    phase: 'manual-recovery-list-v1',
    summary: { total: records.length, byConversation },
    records,
    note: 'Signed download URLs, authentication headers, and private request tokens are deliberately excluded.'
  };
}

function renderManualRecoveryList(report) {
  const records = report?.records || [];
  if (!records.length) {
    $('recoveryListLog').textContent = 'No files need manual attention.';
    return;
  }
  $('recoveryListLog').textContent = records.map((record) => {
    const size = record.expectedSizeBytes == null ? 'unknown size' : `${Number(record.expectedSizeBytes).toLocaleString()} bytes`;
    const original = record.originalFilename ? `Original: ${record.originalFilename}` : 'Original filename: not exposed by ChatGPT metadata';
    const location = record.messageId ? `Message: ${record.messageId}` : record.messageTime ? `Message time: ${record.messageTime}` : 'Message location: unavailable';
    return `[${record.index}] ${record.conversationTitle || record.projectId || record.scope}
${original}
Fallback: ${record.fallbackFilename || 'unknown'}
File ID: ${record.fileId || 'unknown'}
State: ${record.state} — ${record.reason || 'No reason recorded'}
Size: ${size}
${location}
Open: ${record.conversationUrl || 'Project inventory'}`;
  }).join('\n\n');
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function manualRecoveryCsv(report) {
  const columns = ['conversationTitle','conversationId','conversationUrl','messageId','messageTime','fileId','originalFilename','fallbackFilename','bestFilename','mimeType','expectedSizeBytes','state','reason','repairOutcome','repairError','localPath'];
  return [columns.join(','), ...(report?.records || []).map((record) => columns.map((column) => csvEscape(record[column])).join(','))].join('\r\n');
}

async function runCompleteArchiveAudit() {
  if (!archiveDirectoryHandle) throw new Error('Choose the local GPT Sync archive folder first.');
  if (!discoveryData) throw new Error('Run conversation discovery first.');
  if (!projectInventoryData) throw new Error('Run “Probe project files” first.');
  const scan = await scanSelectedArchiveFolder(true, false);
  const records = conversationAuditFromScan(scan);
  const prior = projectArchiveStateMap();
  for (const file of projectInventoryData.files || []) {
    const filename = file.name || `${file.fileId}.bin`;
    const found = await findProjectFileInSelectedTree(file.projectId, filename);
    const previous = prior.get(`${file.projectId}:${file.fileId}`);
    if (found) {
      const local = await found.handle.getFile();
      const expected = Number(file.sizeBytes) || null;
      const valid = expected == null || local.size === expected;
      records.push({ scope: 'project', projectId: file.projectId, fileId: file.fileId, name: filename,
        localPath: found.path, state: valid ? 'verified' : 'failed',
        expectedSizeBytes: expected, actualSizeBytes: local.size,
        reason: valid ? 'Local file exists and its size matches the project inventory.' : 'Local file size does not match the project inventory.' });
    } else {
      const oldState = previous?.state;
      const state = oldState === 'inaccessible_source' ? 'inaccessible_source' : oldState === 'source_missing' ? 'source_missing' : oldState === 'failed' ? 'failed' : 'not_yet_archived';
      records.push({ scope: 'project', projectId: file.projectId, fileId: file.fileId, name: filename,
        localPath: previous?.localPath || null, state, expectedSizeBytes: Number(file.sizeBytes) || null,
        actualSizeBytes: null, reason: state === 'not_yet_archived' ? 'Discovered in the ChatGPT Project inventory but not found locally.' : previous?.error || previous?.resolver?.error || null });
    }
  }
  const counts = { total: records.length, verified: 0, inaccessibleSource: 0, sourceMissing: 0, failed: 0, notYetArchived: 0 };
  for (const record of records) {
    if (record.state === 'verified' || record.state === 'valid') counts.verified += 1;
    else if (record.state === 'inaccessible_source') counts.inaccessibleSource += 1;
    else if (record.state === 'source_missing') counts.sourceMissing += 1;
    else if (record.state === 'missing' || record.state === 'unresolved' || record.state === 'not_yet_archived') counts.notYetArchived += 1;
    else counts.failed += 1;
  }
  return {
    capturedAt: new Date().toISOString(), phase: 'complete-archive-audit-v1',
    summary: { ...counts, conversationAssets: records.filter((x) => x.scope === 'conversation').length, projectFiles: records.filter((x) => x.scope === 'project').length,
      complete: counts.verified + counts.inaccessibleSource + counts.sourceMissing === counts.total && counts.failed === 0 && counts.notYetArchived === 0 },
    records,
    note: 'Every discovered conversation asset and direct project file is classified as verified locally, inaccessible at source, missing at source, failed, or not yet archived.'
  };
}

$('exportProjectArchive').addEventListener('click', async () => {
  if (!projectArchiveData) return;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_EXPORT_PROJECT_ARCHIVE', data: projectArchiveData });
  setMessage(response?.ok ? 'Project archive report exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok ? 'success' : 'error');
});



$('runUnifiedAudit').addEventListener('click', async () => {
  $('runUnifiedAudit').disabled = true;
  $('exportUnifiedAudit').disabled = true;
  setMessage('Running the complete archive audit…');
  try {
    unifiedAuditData = await runCompleteArchiveAudit();
    await chrome.storage.local.set({ lastUnifiedAudit: unifiedAuditData });
    const s = unifiedAuditData.summary;
    $('unifiedAuditLog').textContent = [
      `Conversation assets: ${s.conversationAssets}`,
      `Project files: ${s.projectFiles}`,
      `Verified locally: ${s.verified}`,
      `Inaccessible source: ${s.inaccessibleSource}`,
      `Source missing: ${s.sourceMissing}`,
      `Failed integrity: ${s.failed}`,
      `Not yet archived: ${s.notYetArchived}`,
      `Complete: ${s.complete ? 'YES' : 'NO'}`
    ].join('\n');
    $('exportUnifiedAudit').disabled = false;
    manualRecoveryData = buildManualRecoveryReport(unifiedAuditData);
    $('showRecoveryList').disabled = false;
    $('exportRecoveryList').disabled = false;
    setMessage(s.complete ? 'Complete archive audit passed.' : 'Complete archive audit found files needing attention.', s.complete ? 'success' : 'error');
  } catch (error) {
    $('unifiedAuditLog').textContent = String(error?.message || error);
    setMessage(`Complete archive audit failed: ${error?.message || error}`, 'error');
  } finally {
    $('runUnifiedAudit').disabled = !(archiveDirectoryHandle && discoveryData && projectInventoryData);
  }
});

$('showRecoveryList').addEventListener('click', () => {
  if (!manualRecoveryData && unifiedAuditData) manualRecoveryData = buildManualRecoveryReport(unifiedAuditData);
  renderManualRecoveryList(manualRecoveryData);
  setMessage(`${manualRecoveryData?.summary?.total || 0} files listed for manual recovery.`, manualRecoveryData?.summary?.total ? 'error' : 'success');
});

$('exportRecoveryList').addEventListener('click', async () => {
  if (!manualRecoveryData && unifiedAuditData) manualRecoveryData = buildManualRecoveryReport(unifiedAuditData);
  if (!manualRecoveryData) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const jsonBlob = new Blob([JSON.stringify(manualRecoveryData, null, 2)], { type: 'application/json' });
  const csvBlob = new Blob([manualRecoveryCsv(manualRecoveryData)], { type: 'text/csv' });
  const jsonUrl = URL.createObjectURL(jsonBlob);
  const csvUrl = URL.createObjectURL(csvBlob);
  try {
    await chrome.downloads.download({ url: jsonUrl, filename: `GPT Sync/Diagnostics/manual-recovery-${stamp}.json`, saveAs: false });
    await chrome.downloads.download({ url: csvUrl, filename: `GPT Sync/Diagnostics/manual-recovery-${stamp}.csv`, saveAs: false });
    setMessage('Manual recovery list exported as JSON and CSV.', 'success');
  } catch (error) {
    setMessage(`Recovery export failed: ${error?.message || error}`, 'error');
  } finally {
    setTimeout(() => { URL.revokeObjectURL(jsonUrl); URL.revokeObjectURL(csvUrl); }, 30000);
  }
});

$('exportUnifiedAudit').addEventListener('click', async () => {
  if (!unifiedAuditData) return;
  const blob = new Blob([JSON.stringify(unifiedAuditData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    await chrome.downloads.download({ url, filename: `GPT Sync/Diagnostics/complete-archive-audit-${stamp}.json`, saveAs: false });
    setMessage('Complete archive audit exported to Downloads/GPT Sync/Diagnostics.', 'success');
  } catch (error) {
    setMessage(`Export failed: ${error?.message || error}`, 'error');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
});

$('exportProjectInventory').addEventListener('click', async () => {
  if (!projectInventoryData) return;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_EXPORT_PROJECT_INVENTORY', data: projectInventoryData });
  setMessage(response?.ok ? 'Project inventory exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok ? 'success' : 'error');
});

$('export').addEventListener('click', async () => {
  if (!discoveryData) return;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_EXPORT', data: discoveryData });
  setMessage(response?.ok ? 'Discovery JSON exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok ? 'success' : 'error');
});

$('clear').addEventListener('click', () => renderLog([]));
$('search').addEventListener('input', renderResults);
$('filter').addEventListener('change', renderResults);

(async () => {
  await findTab();
  const stored = await chrome.storage.local.get(['lastDiscovery', 'lastProjectInventory', 'lastProjectArchive', 'lastProjectResolverProbe', 'lastUnifiedAudit']);
  if (stored.lastProjectInventory) {
    projectInventoryData = stored.lastProjectInventory;
    const counts = projectInventoryData.counts || {};
    $('projectInventoryLog').textContent = `Last project probe: ${counts.uniqueFiles || 0} unique file records across ${counts.discoveredProjects || 0} observed projects.`;
    $('exportProjectInventory').disabled = false;
    $('archiveProjectFiles').disabled = !(counts.uniqueFiles > 0);
    $('probeProjectResolver').disabled = !(counts.uniqueFiles > 0);
    $('runUnifiedAudit').disabled = !(archiveDirectoryHandle && discoveryData && projectInventoryData);
  }
  if (stored.lastProjectResolverProbe) {
    projectResolverProbeData = stored.lastProjectResolverProbe;
    $('exportProjectResolver').disabled = false;
  }
  if (stored.lastProjectArchive) {
    projectArchiveData = stored.lastProjectArchive;
    $('exportProjectArchive').disabled = false;
  }
  if (stored.lastUnifiedAudit) {
    unifiedAuditData = stored.lastUnifiedAudit;
    $('exportUnifiedAudit').disabled = false;
    manualRecoveryData = buildManualRecoveryReport(unifiedAuditData);
    $('showRecoveryList').disabled = false;
    $('exportRecoveryList').disabled = false;
  }
  if (stored.lastDiscovery) {
    discoveryData = stored.lastDiscovery;
    $('active').textContent = discoveryData.counts?.active ?? 0;
    $('archived').textContent = discoveryData.counts?.archived ?? 0;
    $('total').textContent = discoveryData.counts?.total ?? 0;
    $('search').disabled = false;
    $('filter').disabled = false;
    $('export').disabled = false;
    $('archiveAll').disabled = false;
    $('checkSyncPlan').disabled = false;
    $('scanProjects').disabled = false;
    updateLocalOnlyButton();
    renderLog(discoveryData.logs || []);
    renderResults();
    $('runUnifiedAudit').disabled = !(archiveDirectoryHandle && discoveryData && projectInventoryData);
    setMessage('Loaded the most recent local discovery result. Run discovery to refresh it.');
  }
})();

let diagnosticsData = null;
function renderDiagnostics(data) {
  if (data?.mode === 'passive-worker') {
    $('diagnosticLog').textContent = [
      `Mode: ${data.mode}`,
      `Persistent hooks: ${data.persistentHooks ? 'yes' : 'no'}`,
      `Normal ChatGPT tabs modified: ${data.normalChatGptTabsModified ? 'yes' : 'no'}`,
      data.note || ''
    ].filter(Boolean).join('\n');
    return;
  }
  $('diagnosticLog').textContent = JSON.stringify(data || {}, null, 2);
}

$('diagnose').addEventListener('click', async () => {
  $('diagnose').disabled = true;
  $('exportDiagnostics').disabled = true;
  setMessage('Testing the connection to your signed-in ChatGPT session…');
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_DIAGNOSTICS' });
    if (!response?.ok) throw new Error(response?.error || 'Diagnostics failed.');
    diagnosticsData = response.result;
    renderDiagnostics(diagnosticsData);
    $('exportDiagnostics').disabled = false;
    await chrome.storage.local.set({ lastRequestDiagnostics: diagnosticsData });
    setMessage('ChatGPT connection test passed. No conversations were downloaded.', 'success');
  } catch (error) {
    setMessage(String(error?.message || error), 'error');
  } finally {
    $('diagnose').disabled = false;
  }
});

$('exportDiagnostics').addEventListener('click', async () => {
  if (!diagnosticsData) return;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_EXPORT_DIAGNOSTICS', data: diagnosticsData });
  setMessage(response?.ok ? 'Request diagnostics exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok ? 'success' : 'error');
});

chrome.storage.local.get('lastRequestDiagnostics').then((stored) => {
  if (stored.lastRequestDiagnostics) {
    diagnosticsData = stored.lastRequestDiagnostics;
    renderDiagnostics(diagnosticsData);
    $('exportDiagnostics').disabled = false;
  }
});

let batchState = null;

function allDiscoveredItems() {
  if (!discoveryData) return [];
  return [
    ...(discoveryData.active || []).map((x) => ({ ...x, archived: false })),
    ...(discoveryData.archived || []).map((x) => ({ ...x, archived: true }))
  ];
}

function renderBatchState(state) {
  batchState = state || null;
  const total = Number(state?.total || 0);
  const completed = Number(state?.completed || 0);
  const skipped = Number(state?.skipped || 0);
  const failed = Number(state?.failed || 0);
  const processed = completed + skipped + failed;
  $('queueProgress').textContent = `${processed} / ${total}`;
  const statusText = state?.stopRequested && state?.status === 'running' ? 'Stopping after current file' : (state?.status || 'Idle');
  $('queueStatus').textContent = `${statusText} · ${speedLabel(state?.speedProfile || $('archiveSpeed').value)}`;
  $('queueFailed').textContent = `Unchanged: ${skipped} · Failed: ${failed}`;
  $('queueBar').max = Math.max(1, total);
  $('queueBar').value = Math.min(total, processed);
  if (state?.current) {
    const assetPart = Number.isInteger(state.current.assetIndex)
      ? ` — asset ${state.current.assetIndex + 1} of ${state.current.assetTotal || '?'}${state.current.assetName ? `: ${state.current.assetName}` : ''}`
      : '';
    const attemptPart = state.current.resolverAttempt
      ? ` — resolver attempt ${state.current.resolverAttempt} of ${state.current.resolverAttempts || 1}`
      : '';
    const stopPart = state?.stopRequested ? ' — stopping after this file' : '';
    const stageLabels = {
      checking: 'Checking',
      reused: 'Reused locally',
      downloading: 'Downloading',
      unavailable: 'Unavailable',
      repair: 'Repairing'
    };
    const stagePart = state.current.assetStage && stageLabels[state.current.assetStage]
      ? ` — ${stageLabels[state.current.assetStage]}`
      : '';
    const reasonPart = state.current.assetReason ? ` — ${state.current.assetReason}` : '';
    $('queueCurrent').textContent = `Current: ${state.current.title} (${state.current.id})${assetPart}${stagePart}${attemptPart}${reasonPart}${stopPart}`;
  } else {
    $('queueCurrent').textContent = state?.finishedAt ? `Finished: ${new Date(state.finishedAt).toLocaleString()}` : 'No batch archive is running.';
  }
  const lines = [];
  for (const item of state?.results || []) lines.push(`${item.skippedUnchanged ? 'UNCHANGED' : 'SAVED'}  ${item.title}\n${item.saved?.folder || item.previous?.folder || item.id}`);
  for (const item of state?.errors || []) lines.push(`FAILED ${item.title || item.id || 'Unknown'}\n${item.error}`);
  for (const event of state?.rateLimitHistory || []) {
    const when = event.at ? new Date(event.at).toLocaleString() : 'Unknown time';
    if (event.type === 'cooldown_started') lines.push(`RATE LIMIT ${when}\nPaused for ${event.cooldownMinutes || '?'} minute(s): ${event.reason || 'Too many requests'}`);
    if (event.type === 'cooldown_resumed') lines.push(`RESUMED ${when}\n${event.manual ? 'Manual resume requested.' : 'Cooldown completed automatically.'}`);
  }
  $('queueLog').textContent = lines.length ? lines.join('\n\n') : 'No queue activity yet.';
  const running = state?.status === 'running';
  $('stopBatch').disabled = !running || Boolean(state?.stopRequested);
  $('resumeRateLimit').disabled = !Boolean(state?.rateLimit?.active || state?.current?.rateLimited);
  if (state?.current?.rateLimited && state?.current?.resumeAt) {
    const remaining = Math.max(0, new Date(state.current.resumeAt).getTime() - Date.now());
    const mm = String(Math.floor(remaining / 60000)).padStart(2, '0');
    const ss = String(Math.floor((remaining % 60000) / 1000)).padStart(2, '0');
    $('queueCurrent').textContent += ` — Rate limited; resuming in ${mm}:${ss}`;
  }
  $('archiveAll').disabled = running || !discoveryData;
  $('exportBatch').disabled = !state;
  if ($('exportBatchTop')) $('exportBatchTop').disabled = !state;
  setSyncControlsRunning(running);
}

$('archiveAll').addEventListener('click', async () => {
  const items = allDiscoveredItems();
  if (!items.length) return;
  if ($('archiveSpeed').value === 'fast') {
    const fastConfirmed = confirm('Fast mode may reduce Chrome responsiveness. It is best used while Chrome is unattended. Continue in Fast mode?');
    if (!fastConfirmed) return;
  }
  const confirmed = confirm(`Sync all ${items.length} discovered conversations?

GPT Sync will rescan the selected local archive folder first, verify each downloaded asset exists and matches its recorded file size, then download only new, changed, missing, or mismatched data.`);
  if (!confirmed) return;
  $('archiveAll').disabled = true;
  setMessage('Rescanning and verifying the selected local archive folder…');
  try {
    if (!archiveDirectoryHandle) throw new Error('Choose your existing GPT Sync archive folder before archiving. GPT Sync will not fall back to redownloading everything.');
    const scan = await scanSelectedArchiveFolder(true, true);
    setMessage(scan.entries.length
      ? `Verified ${scan.entries.length} local conversation archives. Starting incremental archive…`
      : 'Empty archive folder confirmed. Starting a fresh full archive…');
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_BATCH_START', items, retryCount: 0 });
    if (!response?.ok) throw new Error(response?.error || 'Could not start the archive queue.');
    renderBatchState(response.state);
    setMessage('Batch archive started after local verification.', 'success');
  } catch (error) {
    $('archiveAll').disabled = false;
    $('checkSyncPlan').disabled = false;
    setMessage(String(error?.message || error), 'error');
  }
});

$('stopBatch').addEventListener('click', async () => {
  $('stopBatch').disabled = true;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_BATCH_STOP' });
  if (response?.state) renderBatchState(response.state);
  setMessage('Stop requested. GPT Sync will finish the file currently being handled, save partial reports, then stop before the next file.', 'success');
});


$('resumeRateLimit').addEventListener('click', async () => {
  $('resumeRateLimit').disabled = true;
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_RATE_LIMIT_RESUME' });
  if (response?.state) renderBatchState(response.state);
  setMessage('Rate-limit cooldown bypass requested. The current asset will retry when the worker is ready.', 'success');
});

async function exportBatchReport() {
  if (!batchState) {
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_BATCH_STATUS' });
    if (response?.state) renderBatchState(response.state);
  }
  if (!batchState) {
    setMessage('No batch archive report is available yet. Start Sync archive first.', 'error');
    return;
  }
  const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_EXPORT_BATCH', data: batchState });
  setMessage(response?.ok ? 'Batch archive report exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok ? 'success' : 'error');
}

$('exportBatch').addEventListener('click', exportBatchReport);
$('exportBatchTop')?.addEventListener('click', exportBatchReport);

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'GPT_SYNC_BATCH_PROGRESS') return;
  renderBatchState(message.state);
  const state = message.state;
  if (state?.status === 'completed' || state?.status === 'completed-with-errors') {
    const failed = state.failed || 0;
    const kind = failed ? 'error' : 'success';
    const baseMessage = `${state.total} checked · ${state.completed} updated · ${state.skipped || 0} unchanged · ${failed} failed`;
    const refreshKey = `${state.finishedAt || ''}:${state.total || 0}:${state.completed || 0}:${state.skipped || 0}:${failed}`;
    setMessage(`${baseMessage} · Refreshing local library…`, kind);
    setLastSyncTimestamp(state.finishedAt || Date.now()).catch(() => {});

    if (archiveDirectoryHandle && refreshKey !== lastAutomaticLibraryRefreshKey) {
      lastAutomaticLibraryRefreshKey = refreshKey;
      refreshLocalLibrary(false, { scroll: false, announce: false })
        .then(() => setMessage(`${baseMessage} · Local library refreshed`, kind))
        .catch((error) => setMessage(`${baseMessage} · Library refresh failed: ${String(error?.message || error)}`, 'error'));
    } else if (!archiveDirectoryHandle) {
      setMessage(`${baseMessage} · Choose the archive folder to refresh the local library`, kind);
    }
  } else if (state?.status === 'stopped') setMessage(`Batch archive stopped after ${state.completed + (state.skipped || 0) + state.failed} of ${state.total}.`, 'error');
  else if (state?.status === 'failed') setMessage('Batch archive failed. Export the queue report for details.', 'error');
});

chrome.runtime.sendMessage({ type: 'GPT_SYNC_BATCH_STATUS' }).then((response) => {
  if (response?.state) renderBatchState(response.state);
});



function discoveredItemsForSync() {
  if (!discoveryData) return [];
  return [
    ...discoveryData.active.map((x) => ({ ...x, archived: false })),
    ...discoveryData.archived.map((x) => ({ ...x, archived: true }))
  ];
}

$('checkSyncPlan').addEventListener('click', async () => {
  try {
    const items = discoveredItemsForSync();
    if (!items.length) throw new Error('Run discovery first.');
    $('checkSyncPlan').disabled = true;
    setMessage('Comparing discovered conversations with the local archive catalog…');
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_SYNC_PLAN', items });
    if (!response?.ok) throw new Error(response?.error || 'Could not build the sync plan.');
    const plan = response.result;
    const problems = plan.rows.filter((x) => x.action === 'archive').slice(0, 20);
    $('queueLog').textContent = [
      `Sync plan only — no files were downloaded.`,
      `Unchanged: ${plan.unchanged}`,
      `Would archive: ${plan.toArchive}`,
      '',
      ...(problems.length ? problems.map((x) => `${x.title} (${x.id})\n  ${x.reason}\n  local=${x.localUpdateTime ?? 'missing'} discovered=${x.discoveredUpdateTime ?? 'missing'}`) : ['All discovered conversations are unchanged.'])
    ].join('\n');
    setMessage(`Sync plan: ${plan.unchanged} unchanged, ${plan.toArchive} would be archived. No downloads started.`, plan.toArchive ? '' : 'success');
  } catch (error) {
    setMessage(String(error?.message || error), 'error');
  } finally {
    $('checkSyncPlan').disabled = !discoveryData;
    $('scanProjects').disabled = !discoveryData;
  }
});


function updateLocalOnlyButton() {
  const button = $('findLocalOnly');
  if (button) button.disabled = !(discoveryData && ((lastArchiveScan?.entries?.length || 0) + (lastArchiveScan?.invalidMetadataFolders?.length || 0) > 0));
}

function buildLocalOnlyReport() {
  if (!discoveryData) throw new Error('Run discovery first.');
  if (!lastArchiveScan?.entries?.length && !lastArchiveScan?.invalidMetadataFolders?.length) throw new Error('Scan the local archive folder first.');

  const remoteIds = new Set(discoveredItemsForSync().map((item) => String(item.id || '')).filter(Boolean));
  const entries = Array.isArray(lastArchiveScan.entries) ? lastArchiveScan.entries : [];
  const invalidMetadataFolders = Array.isArray(lastArchiveScan.invalidMetadataFolders) ? lastArchiveScan.invalidMetadataFolders : [];
  const byId = new Map();

  for (const entry of entries) {
    const id = String(entry.conversationId || '').trim();
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(entry);
  }

  const duplicateGroups = [...byId.entries()]
    .filter(([, folders]) => folders.length > 1)
    .map(([conversationId, folders]) => ({
      conversationId,
      title: folders.find((entry) => entry.title)?.title || 'Untitled',
      folderCount: folders.length,
      folders: folders.map((entry) => ({
        folder: entry.folder,
        title: entry.title,
        updateTime: entry.updateTime,
        status: entry.status,
        integrity: entry.integrity
      })).sort((a, b) => String(a.folder || '').localeCompare(String(b.folder || '')))
    }))
    .sort((a, b) => a.conversationId.localeCompare(b.conversationId));

  const localOnly = [...byId.entries()]
    .filter(([id]) => !remoteIds.has(id))
    .flatMap(([, folders]) => folders)
    .sort((a, b) => String(a.folder || '').localeCompare(String(b.folder || '')));

  const uniqueLocalIds = byId.size;
  const candidateFolderCount = entries.length + invalidMetadataFolders.length;
  const duplicateExtraFolderCount = duplicateGroups.reduce((sum, group) => sum + Math.max(0, group.folderCount - 1), 0);

  return {
    generatedAt: new Date().toISOString(),
    discoveredCount: remoteIds.size,
    candidateFolderCount,
    validConversationFolders: entries.length,
    uniqueLocalIds,
    localOnlyCount: localOnly.length,
    duplicateGroupCount: duplicateGroups.length,
    duplicateExtraFolderCount,
    invalidMetadataCount: invalidMetadataFolders.length,
    localOnly: localOnly.map((entry) => ({
      conversationId: entry.conversationId,
      title: entry.title,
      folder: entry.folder,
      updateTime: entry.updateTime,
      status: entry.status,
      integrity: entry.integrity
    })),
    duplicateGroups,
    invalidMetadataFolders
  };
}

function renderLocalOnlyReport(report) {
  const lines = [
    `Candidate folders scanned: ${report.candidateFolderCount}`,
    `Valid conversation folders: ${report.validConversationFolders}`,
    `Unique local conversation IDs: ${report.uniqueLocalIds}`,
    `Conversations returned by ChatGPT: ${report.discoveredCount}`,
    '',
    `Local-only conversation folders: ${report.localOnlyCount}`,
    `Duplicate conversation ID groups: ${report.duplicateGroupCount}`,
    `Extra folders caused by duplicates: ${report.duplicateExtraFolderCount}`,
    `Folders with missing or invalid metadata: ${report.invalidMetadataCount}`,
    ''
  ];

  if (report.localOnly.length) {
    lines.push('LOCAL-ONLY CONVERSATIONS');
    for (const entry of report.localOnly) {
      lines.push(`${entry.title || 'Untitled'} (${entry.conversationId})`);
      lines.push(`  Folder: ${entry.folder}`);
      lines.push(`  Local status: ${entry.status || 'unknown'}`);
      lines.push(`  Last archived update: ${entry.updateTime || 'unknown'}`);
      lines.push('');
    }
  } else {
    lines.push('LOCAL-ONLY CONVERSATIONS');
    lines.push('  None found.');
    lines.push('');
  }

  if (report.duplicateGroups.length) {
    lines.push('DUPLICATE CONVERSATION IDS');
    for (const group of report.duplicateGroups) {
      lines.push(`${group.title || 'Untitled'} (${group.conversationId}) — ${group.folderCount} folders`);
      for (const folder of group.folders) {
        lines.push(`  ${folder.folder}`);
        lines.push(`    status=${folder.status || 'unknown'} updated=${folder.updateTime || 'unknown'}`);
      }
      lines.push('');
    }
  } else {
    lines.push('DUPLICATE CONVERSATION IDS');
    lines.push('  None found.');
    lines.push('');
  }

  if (report.invalidMetadataFolders.length) {
    lines.push('INVALID OR MISSING CONVERSATION IDS');
    for (const entry of report.invalidMetadataFolders) {
      lines.push(`${entry.folder}`);
      lines.push(`  ${entry.reason || 'metadata.json is invalid or has no conversation ID'}`);
      lines.push('');
    }
  } else {
    lines.push('INVALID OR MISSING CONVERSATION IDS');
    lines.push('  None found.');
  }

  $('localOnlyLog').textContent = lines.join('\n').trimEnd();
  $('exportLocalOnly').disabled = false;
}

$('findLocalOnly').addEventListener('click', () => {
  try {
    localOnlyReport = buildLocalOnlyReport();
    renderLocalOnlyReport(localOnlyReport);
    const issues = localOnlyReport.localOnlyCount + localOnlyReport.duplicateExtraFolderCount + localOnlyReport.invalidMetadataCount;
    setMessage(issues
      ? `Archive audit found ${issues} folder issue${issues === 1 ? '' : 's'}. Review the Local archive audit panel; nothing was deleted.`
      : 'Local archive audit found no local-only, duplicate, or invalid conversation folders.', issues ? '' : 'success');
  } catch (error) {
    setMessage(String(error?.message || error), 'error');
  }
});

$('exportLocalOnly').addEventListener('click', async () => {
  if (!localOnlyReport) return;
  const blob = new Blob([JSON.stringify(localOnlyReport, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({
      url,
      filename: `GPT Sync/Diagnostics/local-archive-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      saveAs: false,
      conflictAction: 'uniquify'
    });
    setMessage('Local archive audit exported to Downloads/GPT Sync/Diagnostics.', 'success');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
});

// Local archive folder scanner -------------------------------------------------
const ARCHIVE_DB_NAME = 'gpt-sync-local-archive';
const ARCHIVE_DB_STORE = 'handles';
const ARCHIVE_HANDLE_KEY = 'archive-root';
let archiveDirectoryHandle = null;

function openArchiveHandleDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(ARCHIVE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(ARCHIVE_DB_STORE)) request.result.createObjectStore(ARCHIVE_DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open the archive-handle database.'));
  });
}

async function saveArchiveDirectoryHandle(handle) {
  const db = await openArchiveHandleDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(ARCHIVE_DB_STORE, 'readwrite');
    tx.objectStore(ARCHIVE_DB_STORE).put(handle, ARCHIVE_HANDLE_KEY);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('Could not save the archive folder permission.'));
  });
  db.close();
}

async function loadArchiveDirectoryHandle() {
  const db = await openArchiveHandleDb();
  const handle = await new Promise((resolve, reject) => {
    const tx = db.transaction(ARCHIVE_DB_STORE, 'readonly');
    const request = tx.objectStore(ARCHIVE_DB_STORE).get(ARCHIVE_HANDLE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not load the archive folder permission.'));
  });
  db.close();
  return handle;
}

async function ensureArchivePermission(handle, requestAccess = false, mode = 'read') {
  if (!handle) return false;
  const options = { mode };
  if ((await handle.queryPermission(options)) === 'granted') return true;
  if (!requestAccess) return false;
  return (await handle.requestPermission(options)) === 'granted';
}



function normaliseArchiveRelativePath(path) {
  const cleaned = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return cleaned.replace(/^GPT Sync\//i, '');
}

async function getArchiveFileHandle(relativePath, create = false) {
  if (!archiveDirectoryHandle) throw new Error('No archive folder is selected.');
  const parts = normaliseArchiveRelativePath(relativePath).split('/').filter(Boolean);
  if (!parts.length) throw new Error('Archive write path is empty.');
  let directory = archiveDirectoryHandle;
  for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, { create });
  return directory.getFileHandle(parts.at(-1), { create });
}

async function writeSelectedArchiveFile(message) {
  if (!archiveDirectoryHandle) archiveDirectoryHandle = await loadArchiveDirectoryHandle();
  if (!archiveDirectoryHandle) throw new Error('Choose the archive folder before syncing.');
  if (!(await ensureArchivePermission(archiveDirectoryHandle, true, 'readwrite'))) {
    throw new Error('Read and write access to the selected archive folder was not granted.');
  }
  const relativePath = normaliseArchiveRelativePath(message.path);
  const fileHandle = await getArchiveFileHandle(relativePath, true);
  const writable = await fileHandle.createWritable();
  try {
    if (message.url) {
      const response = await fetch(message.url, { credentials: 'include' });
      if (!response.ok) throw new Error(`Archive source request failed with HTTP ${response.status}.`);
      await writable.write(await response.blob());
    } else {
      await writable.write(new Blob([String(message.text ?? '')], { type: message.mimeType || 'text/plain' }));
    }
    await writable.close();
  } catch (error) {
    try { await writable.abort(); } catch {}
    throw error;
  }
  const file = await fileHandle.getFile();
  return { ok: true, path: relativePath, size: file.size, mimeType: file.type || message.mimeType || null };
}

async function selectedArchiveFileInfo(path) {
  if (!archiveDirectoryHandle) archiveDirectoryHandle = await loadArchiveDirectoryHandle();
  if (!archiveDirectoryHandle) return { ok: false, exists: false, error: 'No archive folder is selected.' };
  if (!(await ensureArchivePermission(archiveDirectoryHandle, false, 'read'))) return { ok: false, exists: false, error: 'Archive folder permission is unavailable.' };
  try {
    const handle = await getArchiveFileHandle(path, false);
    const file = await handle.getFile();
    return { ok: true, exists: true, path: normaliseArchiveRelativePath(path), size: file.size, mimeType: file.type || null };
  } catch (error) {
    if (error?.name === 'NotFoundError') return { ok: true, exists: false, path: normaliseArchiveRelativePath(path) };
    return { ok: false, exists: false, error: String(error?.message || error) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'GPT_SYNC_WRITE_SELECTED_ARCHIVE_FILE') {
    writeSelectedArchiveFile(message).then(sendResponse).catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'GPT_SYNC_SELECTED_ARCHIVE_FILE_INFO') {
    selectedArchiveFileInfo(message.path).then(sendResponse).catch((error) => sendResponse({ ok: false, exists: false, error: String(error?.message || error) }));
    return true;
  }
});

function setArchiveFolderStatus(text, isError = false) {
  const el = $('archiveFolderInfo');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('error', Boolean(isError));
}

async function readJsonFile(directoryHandle, filename) {
  try {
    const handle = await directoryHandle.getFileHandle(filename);
    const file = await handle.getFile();
    return JSON.parse(await file.text());
  } catch {
    return null;
  }
}

async function inspectJsonFile(directoryHandle, filename) {
  try {
    const handle = await directoryHandle.getFileHandle(filename);
    const file = await handle.getFile();
    const text = await file.text();
    try {
      return { exists: true, valid: true, value: JSON.parse(text), size: file.size };
    } catch (error) {
      return { exists: true, valid: false, value: null, size: file.size, error: String(error?.message || error) };
    }
  } catch (error) {
    if (error?.name === 'NotFoundError') return { exists: false, valid: false, value: null, size: null };
    return { exists: false, valid: false, value: null, size: null, error: String(error?.message || error) };
  }
}

async function getFileByRelativePath(directoryHandle, relativePath) {
  const parts = String(relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return null;
  let current = directoryHandle;
  for (let index = 0; index < parts.length - 1; index += 1) current = await current.getDirectoryHandle(parts[index]);
  const handle = await current.getFileHandle(parts[parts.length - 1]);
  return handle.getFile();
}

async function findFileByAssetId(directoryHandle, relativePath, fileId) {
  if (!fileId) return null;
  const parts = String(relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return null;
  let current = directoryHandle;
  for (let index = 0; index < parts.length - 1; index += 1) current = await current.getDirectoryHandle(parts[index]);
  const prefix = String(fileId).toLowerCase();
  for await (const [name, handle] of current.entries()) {
    if (handle.kind !== 'file') continue;
    const lower = String(name).toLowerCase();
    if (lower === prefix || lower.startsWith(`${prefix}.`)) {
      return { file: await handle.getFile(), name };
    }
  }
  return null;
}

function expectedAssetSize(asset) {
  for (const value of [asset?.size, asset?.sizeBytes, asset?.file_size_bytes, asset?.resolver?.fileSizeBytes, asset?.resolver?.file_size_bytes, asset?.resolver?.response?.file_size_bytes]) {
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return null;
}

function isImageAsset(asset) {
  const mime = String(asset?.mimeType || asset?.mime_type || '').toLowerCase();
  const contentType = String(asset?.contentType || '').toLowerCase();
  const category = String(asset?.category || '').toLowerCase();
  return mime.startsWith('image/')
    || contentType === 'image_asset_pointer'
    || category === 'images'
    || (Number(asset?.width) > 0 && Number(asset?.height) > 0);
}

async function detectImageSignature(file) {
  if (!file || file.size <= 0) return null;
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const matches = (...values) => values.every((value, index) => bytes[index] === value);
  if (bytes.length >= 8 && matches(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (bytes.length >= 3 && matches(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 6) {
    const header = String.fromCharCode(...bytes.slice(0, 6));
    if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(...bytes.slice(0, 4));
    const webp = String.fromCharCode(...bytes.slice(8, 12));
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp';
  }
  if (bytes.length >= 2 && matches(0x42, 0x4d)) return 'image/bmp';
  return null;
}

async function assessLocalAssetFile(file, asset, expected, label) {
  if (file.size === 0 && expected !== 0) {
    return {
      valid: false,
      state: 'zero_bytes',
      reason: `${label} is zero bytes${expected == null ? '' : `; expected ${expected}`}.`
    };
  }
  if (expected != null && file.size !== expected) {
    if (isImageAsset(asset)) {
      const detectedMimeType = await detectImageSignature(file);
      if (detectedMimeType) {
        return {
          valid: true,
          state: 'verified',
          detectedMimeType,
          advisorySizeMismatch: true,
          reason: `${label} is a valid ${detectedMimeType} (${file.size} bytes). ChatGPT reported ${expected} bytes, so the remote size was treated as advisory.`
        };
      }
    }
    return {
      valid: false,
      state: 'size_mismatch',
      reason: `${label} is ${file.size} bytes; expected ${expected}.`
    };
  }
  return {
    valid: true,
    state: 'verified',
    reason: expected == null ? `${label} exists (${file.size} bytes); no expected size was recorded.` : `${label} exists and matches ${expected} bytes.`
  };
}

async function verifyLocalAssets(directoryHandle, assets) {
  if (!Array.isArray(assets)) return { ok: false, checked: 0, valid: 0, missing: 0, sizeMismatch: 0, unresolved: 0, problems: ['assets.json is missing or invalid'], assetDetails: [] };
  const result = { ok: true, checked: 0, valid: 0, missing: 0, sizeMismatch: 0, unresolved: 0, problems: [], assetDetails: [] };
  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index];
    const detail = {
      index,
      fileId: asset?.fileId || null,
      localPath: asset?.localPath || null,
      filename: asset?.localFilename || asset?.filename || asset?.name || null,
      expectedSize: expectedAssetSize(asset),
      localSize: null,
      state: 'unresolved',
      reason: null,
      previousAsset: asset
    };
    const inaccessibleSource = asset?.download?.state === 'inaccessible_source' || asset?.download?.failureClass === 'inaccessible_source';
    if (inaccessibleSource) {
      detail.state = 'inaccessible_source';
      detail.reason = 'Source object is inaccessible (HTTP 403); local file was not available.';
      result.assetDetails.push(detail);
      continue;
    }
    const sourceMissing = asset?.download?.state === 'source_missing' || asset?.download?.sourceMissing === true;
    if (sourceMissing) {
      detail.state = 'source_missing';
      detail.reason = 'Previously confirmed unavailable at source.';
      result.assetDetails.push(detail);
      continue;
    }
    if (asset?.download?.ok !== true) {
      result.unresolved += 1;
      detail.state = 'unresolved';
      detail.reason = 'Asset is not marked as successfully downloaded.';
      result.problems.push(`${asset?.localPath || asset?.fileId || 'unknown asset'} is not marked downloaded`);
      result.assetDetails.push(detail);
      continue;
    }
    result.checked += 1;
    const relativePath = asset?.localPath;
    if (!relativePath) {
      result.missing += 1;
      detail.state = 'missing';
      detail.reason = 'Downloaded asset has no recorded local path.';
      result.problems.push(`${asset?.fileId || 'unknown asset'} has no local path`);
      result.assetDetails.push(detail);
      continue;
    }
    try {
      const file = await getFileByRelativePath(directoryHandle, relativePath);
      detail.localSize = file.size;
      const expected = detail.expectedSize;
      const assessment = await assessLocalAssetFile(file, asset, expected, 'Local file');
      detail.state = assessment.state;
      detail.reason = assessment.reason;
      if (assessment.detectedMimeType) detail.detectedMimeType = assessment.detectedMimeType;
      if (assessment.advisorySizeMismatch) detail.advisorySizeMismatch = true;
      if (assessment.valid) {
        result.valid += 1;
      } else {
        result.sizeMismatch += 1;
        result.problems.push(`${relativePath}: ${assessment.reason}`);
      }
    } catch {
      try {
        const alternate = await findFileByAssetId(directoryHandle, relativePath, asset?.fileId);
        if (!alternate) throw new Error('No matching file ID found.');
        const file = alternate.file;
        detail.localSize = file.size;
        const expected = detail.expectedSize;
        const originalName = String(relativePath).split('/').pop();
        detail.matchedFilename = alternate.name;
        detail.matchedByFileId = alternate.name !== originalName;
        const assessment = await assessLocalAssetFile(file, asset, expected, `File-ID match ${alternate.name}`);
        detail.state = assessment.state;
        detail.reason = assessment.reason;
        if (assessment.detectedMimeType) detail.detectedMimeType = assessment.detectedMimeType;
        if (assessment.advisorySizeMismatch) detail.advisorySizeMismatch = true;
        if (assessment.valid) {
          result.valid += 1;
          detail.localPath = String(relativePath).replace(/[^/]+$/, alternate.name);
          detail.filename = alternate.name;
        } else {
          result.sizeMismatch += 1;
          result.problems.push(`${relativePath}: ${assessment.reason}`);
        }
      } catch {
        result.missing += 1;
        detail.state = 'missing';
        detail.reason = 'Recorded local file is missing and no same-ID file was found.';
        result.problems.push(`${relativePath}: file is missing and no same-ID file was found`);
      }
    }
    result.assetDetails.push(detail);
  }
  result.ok = result.missing === 0 && result.sizeMismatch === 0 && result.unresolved === 0;
  return result;
}

async function scanArchiveTree(rootHandle) {
  const entries = [];
  const invalidMetadataFolders = [];
  let directoriesChecked = 0;
  let metadataFiles = 0;

  async function walk(directoryHandle, parts, depth) {
    if (depth > 8) return;
    directoriesChecked += 1;
    if (directoriesChecked % 20 === 0) setArchiveFolderStatus(`Scanning ${rootHandle.name}… ${directoriesChecked} folders checked, ${metadataFiles} metadata files found.`);

    const metadataInspection = await inspectJsonFile(directoryHandle, 'metadata.json');
    if (metadataInspection.exists) {
      metadataFiles += 1;
      const folder = parts.join('/');
      const metadata = metadataInspection.value;
      if (!metadataInspection.valid || !metadata || !(metadata.conversationId || metadata.conversation_id)) {
        invalidMetadataFolders.push({
          folder,
          metadataPath: `${folder}/metadata.json`,
          reason: !metadataInspection.valid
            ? `metadata.json could not be parsed${metadataInspection.error ? `: ${metadataInspection.error}` : ''}`
            : 'metadata.json has no conversationId or conversation_id',
          metadataSize: metadataInspection.size
        });
        return;
      }

      const assets = await readJsonFile(directoryHandle, 'assets.json');
      const conversationId = String(metadata.conversationId || metadata.conversation_id);
      const integrity = await verifyLocalAssets(directoryHandle, assets);
      entries.push({
        conversationId,
        title: metadata.title || directoryHandle.name,
        updateTime: metadata.updateTime ?? metadata.update_time ?? null,
        archivedAt: metadata.archivedAt || null,
        folder,
        metadataPath: `${folder}/metadata.json`,
        assetsPath: assets ? `${folder}/assets.json` : null,
        integrity,
        status: integrity.ok ? 'completed' : 'incomplete',
        assetSummary: metadata.assetDownloadSummary || (Array.isArray(assets) ? {
          total: assets.length,
          downloaded: assets.filter((x) => x?.download?.ok === true).length,
          sourceMissing: assets.filter((x) => x?.download?.state === 'source_missing' || x?.download?.sourceMissing).length
        } : null)
      });
      // A conversation archive folder is self-contained; no need to scan its assets subfolders.
      return;
    }

    for await (const [name, handle] of directoryHandle.entries()) {
      if (handle.kind !== 'directory') continue;
      if (name === 'assets' || name.startsWith('.')) continue;
      await walk(handle, [...parts, name], depth + 1);
    }
  }

  await walk(rootHandle, [rootHandle.name], 0);
  return { entries, invalidMetadataFolders, directoriesChecked, metadataFiles };
}

async function scanSelectedArchiveFolder(requestAccess = true, allowEmpty = false) {
  if (!archiveDirectoryHandle) throw new Error('Choose the existing GPT Sync archive folder first.');
  if (!(await ensureArchivePermission(archiveDirectoryHandle, requestAccess, 'readwrite'))) throw new Error('Read and write access to the selected archive folder was not granted.');
  $('scanArchiveFolder').disabled = true;
  setArchiveFolderStatus(`Scanning ${archiveDirectoryHandle.name}…`);
  try {
    const scan = await scanArchiveTree(archiveDirectoryHandle);
    lastArchiveScan = scan;
    updateLocalOnlyButton();
    if (!scan.entries.length && !allowEmpty) throw new Error('No GPT Sync metadata.json files were found in the selected folder. Select the GPT Sync folder or a parent containing it.');
    if (!scan.entries.length && allowEmpty) {
      const cleared = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_CLEAR_SYNC_CATALOG' });
      if (!cleared?.ok) throw new Error(cleared?.error || 'Could not initialise a fresh local archive catalog.');
    }
    const response = await chrome.runtime.sendMessage({ type: 'GPT_SYNC_IMPORT_LOCAL_CATALOG', entries: scan.entries });
    if (!response?.ok) throw new Error(response?.error || 'Could not import the local archive catalog.');
    const candidateCount = scan.entries.length + (scan.invalidMetadataFolders?.length || 0);
    const uniqueIdCount = new Set(scan.entries.map((entry) => String(entry.conversationId || '')).filter(Boolean)).size;
    const duplicateExtraCount = Math.max(0, scan.entries.length - uniqueIdCount);
    if (!scan.entries.length) {
      setArchiveFolderStatus(`Fresh archive folder ready: ${archiveDirectoryHandle.name}. No existing GPT Sync metadata was found.`);
      setMessage('Fresh archive folder initialised. All discovered conversations will be archived as new.', 'success');
    } else {
      setArchiveFolderStatus(`Local archive verified: ${candidateCount} candidate folders; ${uniqueIdCount} unique conversations, ${duplicateExtraCount} duplicate folder${duplicateExtraCount === 1 ? '' : 's'}, ${scan.invalidMetadataFolders?.length || 0} invalid metadata folder${(scan.invalidMetadataFolders?.length || 0) === 1 ? '' : 's'}; ${scan.entries.filter((x) => x.integrity?.ok).length} complete and ${scan.entries.filter((x) => !x.integrity?.ok).length} needing repair.`);
      setMessage(`Verified ${response.result.imported} valid local archives: ${response.result.complete} complete, ${response.result.incomplete} needing repair. Run “Check archive folders” to identify duplicates or invalid folders.`, 'success');
    }
    updateHeaderHealth();
    refreshDisabledTooltips();
    return scan;
  } finally {
    $('scanArchiveFolder').disabled = false;
    refreshDisabledTooltips();
  }
}


$('openArchiveFolder').addEventListener('click', () => {
  if (!archiveDirectoryHandle) {
    setMessage('Choose the archive folder first.', 'error');
    return;
  }
  setMessage(`Active archive folder: ${archiveDirectoryHandle.name}. Chrome does not provide extensions with a reliable way to reveal an arbitrary selected folder in the system file manager.`, 'success');
});

$('chooseArchiveFolder').addEventListener('click', async () => {
  try {
    if (!window.showDirectoryPicker) throw new Error('This Chrome version does not provide the folder picker required by GPT Sync.');
    archiveDirectoryHandle = await window.showDirectoryPicker({ id: 'gpt-sync-archive-root', mode: 'readwrite', startIn: 'downloads' });
    await saveArchiveDirectoryHandle(archiveDirectoryHandle);
    $('scanArchiveFolder').disabled = false;
    $('openLibrary').disabled = false;
    setArchiveFolderStatus(`Selected: ${archiveDirectoryHandle.name}. Scanning now…`);
    await scanSelectedArchiveFolder(false);
    await refreshLocalLibrary(false);
    $('runUnifiedAudit').disabled = !(archiveDirectoryHandle && discoveryData && projectInventoryData);
  } catch (error) {
    if (error?.name === 'AbortError') return;
    setArchiveFolderStatus(String(error?.message || error), true);
    setMessage(String(error?.message || error), 'error');
  }
});

$('scanArchiveFolder').addEventListener('click', async () => {
  try {
    await scanSelectedArchiveFolder(true);
    await refreshLocalLibrary(false);
  } catch (error) {
    setArchiveFolderStatus(String(error?.message || error), true);
    setMessage(String(error?.message || error), 'error');
  }
});

(async () => {
  try {
    archiveDirectoryHandle = await loadArchiveDirectoryHandle();
    if (!archiveDirectoryHandle) return;
    $('scanArchiveFolder').disabled = false;
    $('openLibrary').disabled = false;
    const granted = await ensureArchivePermission(archiveDirectoryHandle, false, 'readwrite');
    setArchiveFolderStatus(granted
      ? `Remembered archive folder: ${archiveDirectoryHandle.name}. Refreshing the local library…`
      : `Remembered archive folder: ${archiveDirectoryHandle.name}. Click “Verify local archive” to restore read/write access.`);
    if (granted) {
      try {
        await scanSelectedArchiveFolder(false);
        await refreshLocalLibrary(false);
      } catch (refreshError) {
        setArchiveFolderStatus(`Remembered archive folder: ${archiveDirectoryHandle.name}. Automatic library refresh failed: ${String(refreshError?.message || refreshError)}`, true);
      }
    }
  } catch (error) {
    setArchiveFolderStatus(`Could not restore the saved archive folder: ${String(error?.message || error)}`, true);
  }
})();

// Local archive library -------------------------------------------------------
let localLibrary = [];
let libraryObjectUrls = [];
let libraryRenderTimer = null;
const LIBRARY_RESULT_LIMIT = 100;

function revokeLibraryObjectUrls() {
  for (const url of libraryObjectUrls) URL.revokeObjectURL(url);
  libraryObjectUrls = [];
}

async function readTextFile(directoryHandle, filename) {
  try {
    const handle = await directoryHandle.getFileHandle(filename);
    return await (await handle.getFile()).text();
  } catch {
    return '';
  }
}

function libraryIsImage(asset) {
  return isImageAsset(asset);
}

function libraryAssetCounts(assets) {
  const rows = Array.isArray(assets) ? assets : [];
  const images = rows.filter(libraryIsImage);
  const attachments = rows.filter((asset) => !libraryIsImage(asset));
  const missing = rows.filter((asset) => asset?.download?.state === 'source_missing' || asset?.download?.sourceMissing === true || asset?.download?.ok !== true);
  return { images: images.length, attachments: attachments.length, missing: missing.length };
}

function projectNameFromMetadata(metadata, pathParts) {
  const direct = metadata?.projectName || metadata?.project_name || metadata?.project?.name || metadata?.project?.title;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  const parts = Array.isArray(pathParts) ? pathParts : [];
  const projectIndex = parts.findIndex((part) => /^projects?$/i.test(String(part)));
  if (projectIndex >= 0 && parts[projectIndex + 1]) return String(parts[projectIndex + 1]);

  return 'Unassigned';
}

function projectKey(name) {
  return String(name || 'Unassigned').trim().toLowerCase();
}

async function buildLocalLibrary(rootHandle) {
  const items = [];
  let foldersChecked = 0;

  async function walk(directoryHandle, pathParts, depth) {
    if (depth > 8) return;
    foldersChecked += 1;
    if (foldersChecked % 10 === 0) {
      $('libraryStatus').textContent = `Building lightweight library… ${foldersChecked} folders checked.`;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const metadata = await readJsonFile(directoryHandle, 'metadata.json');
    if (metadata && (metadata.conversationId || metadata.conversation_id)) {
      const assets = await readJsonFile(directoryHandle, 'assets.json') || [];
      const counts = libraryAssetCounts(assets);
      const filenames = assets.map((asset) => asset?.name || asset?.filename || asset?.localFilename || asset?.fileId || '').filter(Boolean).join(' ');
      const title = metadata.title || directoryHandle.name;
      const id = String(metadata.conversationId || metadata.conversation_id);
      const projectName = projectNameFromMetadata(metadata, pathParts);
      items.push({
        id,
        title,
        projectName,
        projectKey: projectKey(projectName),
        updateTime: metadata.updateTime ?? metadata.update_time ?? null,
        archivedAt: metadata.archivedAt || null,
        directoryHandle,
        folder: pathParts.join('/'),
        metadata,
        assets,
        counts,
        searchText: `${title} ${id} ${projectName} ${filenames}`.toLowerCase()
      });
      return;
    }

    for await (const [name, handle] of directoryHandle.entries()) {
      if (handle.kind !== 'directory' || name === 'assets' || name.startsWith('.')) continue;
      await walk(handle, [...pathParts, name], depth + 1);
    }
  }

  await walk(rootHandle, [rootHandle.name], 0);
  items.sort((a, b) => {
    const at = normalizeLibraryDate(a.updateTime || a.archivedAt || 0);
    const bt = normalizeLibraryDate(b.updateTime || b.archivedAt || 0);
    return bt - at || a.title.localeCompare(b.title);
  });
  return items;
}

function normalizeLibraryDate(value) {
  return normalizeTimestamp(value);
}

function formatLibraryDate(value) {
  return formatFriendlyDate(value);
}

function renderLocalLibrary() {
  const query = $('librarySearch').value.trim().toLowerCase();
  const filter = $('libraryFilter').value;
  const selectedProject = $('libraryProjectFilter').value;
  const words = query.split(/\s+/).filter(Boolean);
  const matches = localLibrary.filter((item) => {
    if (filter === 'images' && item.counts.images === 0) return false;
    if (filter === 'attachments' && item.counts.attachments === 0) return false;
    if (filter === 'missing' && item.counts.missing === 0) return false;
    if (selectedProject !== 'all' && item.projectKey !== selectedProject) return false;
    return words.every((word) => item.searchText.includes(word));
  });

  const limited = matches.slice(0, LIBRARY_RESULT_LIMIT);
  const groups = new Map();
  for (const item of limited) {
    if (!groups.has(item.projectName)) groups.set(item.projectName, []);
    groups.get(item.projectName).push(item);
  }

  const orderedGroups = [...groups.entries()].sort(([a], [b]) => {
    if (a === 'Unassigned') return 1;
    if (b === 'Unassigned') return -1;
    return a.localeCompare(b);
  });

  $('libraryResults').innerHTML = orderedGroups.length ? orderedGroups.map(([name, items]) => `
    <details class="library-project" open>
      <summary><strong>${escapeHtml(name)}</strong><span>${items.length} conversation${items.length === 1 ? '' : 's'}</span></summary>
      <div class="library-project-items">
        ${items.map((item) => `
          <article class="library-card" data-library-id="${escapeHtml(item.id)}">
            <div class="library-card-head">
              <div><h3>${escapeHtml(item.title)}</h3><small class="muted">${escapeHtml(item.id)}</small></div>
              <div class="library-actions">
                <button class="small secondary library-open" data-library-id="${escapeHtml(item.id)}">Read conversation</button>
                <button class="small secondary library-images" data-library-id="${escapeHtml(item.id)}" ${item.counts.images ? '' : 'disabled'}>Images (${item.counts.images})</button>
                <button class="small secondary library-attachments" data-library-id="${escapeHtml(item.id)}" ${item.counts.attachments ? '' : 'disabled'}>Files (${item.counts.attachments})</button>
              </div>
            </div>
            <div class="library-meta">
              <span>Project: ${escapeHtml(item.projectName)}</span>
              <span title="${escapeHtml(timestampTitle(item.updateTime))}">Updated: ${escapeHtml(formatLibraryDate(item.updateTime))}</span>
              <span>Images: ${item.counts.images}</span>
              <span>Attachments: ${item.counts.attachments}</span>
              <span>Unavailable: ${item.counts.missing}</span>
            </div>
          </article>`).join('')}
      </div>
    </details>`).join('') : '<p class="muted">No local conversations match this search.</p>';

  const suffix = matches.length > LIBRARY_RESULT_LIMIT ? ` Showing the first ${LIBRARY_RESULT_LIMIT} for performance.` : '';
  $('libraryStatus').textContent = `Showing ${limited.length} of ${matches.length} matching conversations (${localLibrary.length} indexed).${suffix}`;
}

function scheduleLibraryRender() {
  clearTimeout(libraryRenderTimer);
  libraryRenderTimer = setTimeout(renderLocalLibrary, 180);
}

async function refreshLocalLibrary(requestAccess = true, options = {}) {
  const { scroll = true, announce = true } = options;
  if (!archiveDirectoryHandle) throw new Error('Choose the existing GPT Sync archive folder first.');
  if (!(await ensureArchivePermission(archiveDirectoryHandle, requestAccess, 'readwrite'))) throw new Error('Read and write access to the selected archive folder was not granted.');
  $('openLibrary').disabled = true;
  $('refreshLibrary').disabled = true;
  $('libraryStatus').textContent = `Building lightweight local library from ${archiveDirectoryHandle.name}…`;
  try {
    localLibrary = await buildLocalLibrary(archiveDirectoryHandle);
    const imageCount = localLibrary.reduce((sum, item) => sum + item.counts.images, 0);
    const attachmentCount = localLibrary.reduce((sum, item) => sum + item.counts.attachments, 0);
    $('libraryConversationCount').textContent = localLibrary.length;
    $('libraryImageCount').textContent = imageCount;
    $('libraryAttachmentCount').textContent = attachmentCount;
    $('librarySearch').disabled = false;
    $('libraryFilter').disabled = false;
    const projectSelect = $('libraryProjectFilter');
    const priorProject = (await chrome.storage.local.get('libraryProjectFilter')).libraryProjectFilter || 'all';
    const projectNames = [...new Set(localLibrary.map((item) => item.projectName))].sort((a, b) => {
      if (a === 'Unassigned') return 1;
      if (b === 'Unassigned') return -1;
      return a.localeCompare(b);
    });
    projectSelect.innerHTML = '<option value="all">All projects</option>' + projectNames.map((name) => {
      const count = localLibrary.filter((item) => item.projectName === name).length;
      return `<option value="${escapeHtml(projectKey(name))}">${escapeHtml(name)} (${count})</option>`;
    }).join('');
    projectSelect.value = [...projectSelect.options].some((option) => option.value === priorProject) ? priorProject : 'all';
    projectSelect.disabled = false;
    $('refreshLibrary').disabled = false;
    renderLocalLibrary();
    if (scroll) { $('libraryPanel').open = true; $('libraryPanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    if (announce) setMessage(`Local library ready: ${localLibrary.length} conversations indexed without loading message bodies.`, 'success');
  } finally {
    $('openLibrary').disabled = false;
  }
}

function findLibraryItem(id) {
  return localLibrary.find((item) => item.id === id) || null;
}

function inlineMarkdown(text) {
  let value = escapeHtml(String(text || ''));
  value = value.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  value = value.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  value = value.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  value = value.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');
  value = value.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return value;
}

function renderMarkdownSafe(markdown) {
  const source = String(markdown || '').replace(/\r\n?/g, '\n');
  const codeBlocks = [];
  const protectedSource = source.replace(/```([^\n]*)\n([\s\S]*?)```/g, (_match, language, code) => {
    const token = `@@GPTSYNC_CODE_${codeBlocks.length}@@`;
    codeBlocks.push(`<pre class="reader-code"><div class="reader-code-language">${escapeHtml(language.trim() || 'code')}</div><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return token;
  });
  const lines = protectedSource.split('\n');
  const html = [];
  let paragraph = [];
  let listType = null;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (listType) html.push(`</${listType}>`);
    listType = null;
  };
  for (const line of lines) {
    const tokenMatch = line.match(/^@@GPTSYNC_CODE_(\d+)@@$/);
    if (tokenMatch) { flushParagraph(); closeList(); html.push(codeBlocks[Number(tokenMatch[1])]); continue; }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) { flushParagraph(); closeList(); const level = Math.min(4, heading[1].length + 2); html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`); continue; }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) { flushParagraph(); closeList(); html.push(`<blockquote>${inlineMarkdown(quote[1])}</blockquote>`); continue; }
    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (unordered || ordered) {
      flushParagraph();
      const wanted = unordered ? 'ul' : 'ol';
      if (listType !== wanted) { closeList(); listType = wanted; html.push(`<${wanted}>`); }
      html.push(`<li>${inlineMarkdown((unordered || ordered)[1])}</li>`);
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) { flushParagraph(); closeList(); html.push('<hr>'); continue; }
    if (!line.trim()) { flushParagraph(); closeList(); continue; }
    paragraph.push(line);
  }
  flushParagraph(); closeList();
  return html.join('');
}

function extractConversationMessages(conversation) {
  const mapping = conversation?.mapping;
  if (!mapping || typeof mapping !== 'object') return [];
  const messages = [];
  for (const node of Object.values(mapping)) {
    const message = node?.message;
    if (!message || message?.metadata?.is_visually_hidden_from_conversation) continue;
    const role = message?.author?.role || 'unknown';
    if (!['user', 'assistant', 'tool'].includes(role)) continue;
    const parts = Array.isArray(message?.content?.parts) ? message.content.parts : [];
    const text = parts.map((part) => typeof part === 'string' ? part : part?.text || '').filter(Boolean).join('\n\n');
    if (!text.trim()) continue;
    messages.push({ id: message.id, role, timestamp: message.create_time || message.update_time || null, text });
  }
  messages.sort((a, b) => normalizeTimestamp(a.timestamp) - normalizeTimestamp(b.timestamp));
  return messages;
}

function parseMarkdownConversation(markdown) {
  const source = String(markdown || '').replace(/\r\n?/g, '\n');
  const marker = /^## (User|Assistant|Tool)(?:\s+—\s+(.+))?$/gm;
  const found = [...source.matchAll(marker)];
  if (!found.length) return [];
  return found.map((match, index) => ({
    id: `markdown-${index}`,
    role: match[1].toLowerCase(),
    timestamp: match[2] || null,
    text: source.slice(match.index + match[0].length, found[index + 1]?.index ?? source.length).trim()
  })).filter((message) => message.text);
}

function readerRoleLabel(role) {
  return role === 'user' ? 'You' : role === 'assistant' ? 'Assistant' : 'Tool';
}

function renderConversationMessages(messages, item) {
  const byMessage = new Map();
  for (const asset of item.assets || []) {
    const messageId = asset?.messageId;
    if (!messageId) continue;
    if (!byMessage.has(messageId)) byMessage.set(messageId, []);
    byMessage.get(messageId).push(asset);
  }
  return messages.map((message, index) => {
    const related = byMessage.get(message.id) || [];
    const assets = related.length ? `<div class="reader-message-assets">${related.map((asset) => {
      const label = asset?.name || asset?.filename || asset?.localFilename || asset?.fileId || 'attachment';
      const state = asset?.download?.state === 'source_missing' ? 'unavailable' : asset?.download?.ok === true ? 'local' : 'not archived';
      return `<span title="${escapeHtml(asset?.localPath || asset?.fileId || '')}">${escapeHtml(label)} · ${escapeHtml(state)}</span>`;
    }).join('')}</div>` : '';
    return `<article class="reader-message role-${escapeHtml(message.role)}" id="reader-message-${index}">
      <header><strong>${escapeHtml(readerRoleLabel(message.role))}</strong><time title="${escapeHtml(timestampTitle(message.timestamp))}">${escapeHtml(formatLibraryDate(message.timestamp))}</time></header>
      <div class="reader-message-body">${renderMarkdownSafe(message.text)}</div>${assets}
    </article>`;
  }).join('');
}

async function showConversation(item) {
  $('conversationDialogTitle').textContent = item.title;
  $('conversationDialogMeta').textContent = `${item.id} · Updated ${formatLibraryDate(item.updateTime)} · ${item.folder}`;
  $('conversationDialogBody').innerHTML = '<p class="muted">Loading conversation from disk…</p>';
  $('conversationDialog').showModal();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const conversationJson = await readJsonFile(item.directoryHandle, 'conversation.json');
  let messages = extractConversationMessages(conversationJson);
  if (!messages.length) {
    const markdown = await readTextFile(item.directoryHandle, 'conversation.md');
    messages = parseMarkdownConversation(markdown);
    if (!messages.length && markdown) {
      $('conversationDialogBody').innerHTML = `<article class="reader-message role-assistant"><div class="reader-message-body">${renderMarkdownSafe(markdown)}</div></article>`;
      return;
    }
  }
  if (!messages.length) {
    $('conversationDialogBody').innerHTML = '<p class="muted">No readable conversation messages were found.</p>';
    return;
  }

  const chunks = [];
  for (let index = 0; index < messages.length; index += 50) {
    chunks.push(renderConversationMessages(messages.slice(index, index + 50), item));
  }
  $('conversationDialogBody').innerHTML = chunks.join('');
  $('conversationDialogBody').scrollTop = 0;
}

async function getLibraryAssetFile(item, asset) {
  if (!asset?.localPath) return null;
  try {
    return await getFileByRelativePath(item.directoryHandle, asset.localPath);
  } catch {
    const alternate = await findFileByAssetId(item.directoryHandle, asset.localPath, asset?.fileId);
    return alternate?.file || null;
  }
}

async function showImageGallery(item) {
  revokeLibraryObjectUrls();
  $('imageDialogTitle').textContent = `${item.title} — Images`;
  $('imageDialogMeta').textContent = `Checking ${item.counts.images} image references in ${item.id}…`;
  $('imageGallery').innerHTML = '<p class="image-empty">Loading local images…</p>';
  $('imageDialog').showModal();

  const imageAssets = item.assets.filter(libraryIsImage);
  const tiles = [];
  let omittedCount = 0;

  for (let index = 0; index < imageAssets.length; index += 1) {
    const asset = imageAssets[index];
    const label = asset?.name || asset?.filename || asset?.localFilename || asset?.fileId || 'image';
    try {
      const file = await getLibraryAssetFile(item, asset);
      if (!file) {
        omittedCount += 1;
        continue;
      }

      const mime = await detectImageSignature(file) || file.type || asset?.mimeType || asset?.mime_type || '';
      if (!String(mime).startsWith('image/')) {
        omittedCount += 1;
        continue;
      }

      const url = URL.createObjectURL(file.type === mime ? file : new Blob([file], { type: mime }));
      libraryObjectUrls.push(url);
      tiles.push(`<figure class="image-tile"><a href="${escapeHtml(url)}" target="_blank" rel="noopener"><img loading="lazy" decoding="async" src="${escapeHtml(url)}" alt="${escapeHtml(label)}"></a><figcaption>${escapeHtml(label)}<br>${file.size.toLocaleString()} bytes</figcaption></figure>`);
    } catch {
      omittedCount += 1;
    }

    if (index % 6 === 5) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const availableCount = tiles.length;
  const summaryParts = [`${availableCount} available locally`];
  if (omittedCount) summaryParts.push(`${omittedCount} unavailable omitted`);
  $('imageDialogMeta').textContent = `${summaryParts.join(' · ')} · ${item.id}`;

  if (availableCount) {
    $('imageGallery').innerHTML = tiles.join('');
  } else if (imageAssets.length) {
    $('imageGallery').innerHTML = '<p class="image-empty">No locally available images could be previewed. Unavailable references remain recorded in diagnostics and audit reports.</p>';
  } else {
    $('imageGallery').innerHTML = '<p class="image-empty">No images are recorded for this conversation.</p>';
  }
}

async function showAttachments(item) {
  $('attachmentDialogTitle').textContent = `${item.title} — Attachments`;
  $('attachmentDialogMeta').textContent = `${item.counts.attachments} non-image file references in ${item.id}`;
  const rows = item.assets.filter((asset) => !libraryIsImage(asset));
  $('attachmentList').innerHTML = rows.length ? rows.map((asset) => {
    const name = asset?.name || asset?.filename || asset?.localFilename || asset?.fileId || 'attachment';
    const size = Number(asset?.sizeBytes || asset?.size || asset?.file_size_bytes);
    const state = asset?.download?.state === 'source_missing' ? 'Unavailable at source' : asset?.download?.ok === true ? 'Archived locally' : 'Not archived';
    return `<div class="attachment-row"><div><strong>${escapeHtml(name)}</strong><br><code>${escapeHtml(asset?.localPath || asset?.fileId || '')}</code></div><small>${escapeHtml(state)}${Number.isFinite(size) ? ` · ${size.toLocaleString()} bytes` : ''}</small></div>`;
  }).join('') : '<p class="muted">No non-image attachments are recorded for this conversation.</p>';
  $('attachmentDialog').showModal();
}

$('openLibrary').addEventListener('click', async () => {
  $('libraryPanel').open = true;
  try { await refreshLocalLibrary(true); }
  catch (error) { setMessage(String(error?.message || error), 'error'); }
});
$('refreshLibrary').addEventListener('click', async () => {
  try { await refreshLocalLibrary(true); }
  catch (error) { setMessage(String(error?.message || error), 'error'); }
});
$('librarySearch').addEventListener('input', scheduleLibraryRender);
$('libraryFilter').addEventListener('change', renderLocalLibrary);
$('libraryProjectFilter').addEventListener('change', async () => {
  await chrome.storage.local.set({ libraryProjectFilter: $('libraryProjectFilter').value });
  renderLocalLibrary();
});
$('libraryResults').addEventListener('click', async (event) => {
  const open = event.target.closest('.library-open');
  const images = event.target.closest('.library-images');
  const attachments = event.target.closest('.library-attachments');
  const id = open?.dataset.libraryId || images?.dataset.libraryId || attachments?.dataset.libraryId;
  if (!id) return;
  const item = findLibraryItem(id);
  if (!item) return;
  if (open) await showConversation(item);
  if (images) await showImageGallery(item);
  if (attachments) await showAttachments(item);
});
$('closeConversationDialog').addEventListener('click', () => $('conversationDialog').close());
$('readerJumpTop').addEventListener('click', () => $('conversationDialogBody').scrollTo({ top: 0, behavior: 'smooth' }));
$('readerJumpBottom').addEventListener('click', () => $('conversationDialogBody').scrollTo({ top: $('conversationDialogBody').scrollHeight, behavior: 'smooth' }));
$('closeImageDialog').addEventListener('click', () => { $('imageDialog').close(); revokeLibraryObjectUrls(); });
$('closeAttachmentDialog').addEventListener('click', () => $('attachmentDialog').close());
$('imageDialog').addEventListener('close', revokeLibraryObjectUrls);

// Restore the library button when a remembered archive folder is available.
(async () => {
  try {
    const handle = archiveDirectoryHandle || await loadArchiveDirectoryHandle();
    if (handle) $('openLibrary').disabled = false;
  } catch {}
})();

function populateFullDiagnosticConversationSelector() {
  const select = $('fullDiagnosticConversation');
  if (!select) return;
  const items = allDiscoveredItems();
  const previous = select.value;
  select.replaceChildren();
  if (!items.length) {
    const option = document.createElement('option'); option.value=''; option.textContent='Run discovery first'; select.appendChild(option); select.disabled=true; return;
  }
  const preferred = items.find(x => /^(create rings in ae|gpt sync)$/i.test(String(x.title||'').trim())) || items[0];
  for (const item of items.sort((a,b)=>String(a.title||'').localeCompare(String(b.title||'')))) {
    const option=document.createElement('option'); option.value=item.id; option.textContent=`${item.title || item.id}${item.archived ? ' (archived)' : ''}`; select.appendChild(option);
  }
  select.disabled=false;
  select.value = items.some(x=>x.id===previous) ? previous : preferred.id;
}

let fullDiagnosticData = null;
function renderFullDiagnostic(data) {
  fullDiagnosticData = data || null;
  const log = $('fullDiagnosticLog');
  if (!log) return;
  if (!data) { log.textContent = 'No full diagnostic has been run.'; return; }
  const s = data.summary || {};
  log.textContent = [
    `Status: ${data.status || 'unknown'}`,
    `Conversation: ${data.conversationTitle || '—'} (${data.conversationId || '—'})`,
    `Asset references found: ${s.assetReferencesFound || data.assetReferencesFound || 0}`,
    `Selected for test: ${s.selectedAssets || data.selectedAssets || 0}`,
    `Diagnostic complete: ${s.diagnosticComplete ? 'yes' : 'no'}`,
    ...(data.incompleteReason ? [`Incomplete reason: ${data.incompleteReason}`] : []),
    `Duration: ${Math.round((data.durationMs || 0) / 1000)} seconds`,
    `Assets tested: ${s.testedAssets || 0}`,
    `Successful: ${s.successful || 0}`,
    `Failed: ${s.failed || 0}`,
    `Rate-limit events: ${s.rateLimitEvents || 0}`,
    `Average successful resolver: ${s.averageSuccessMs == null ? '—' : `${s.averageSuccessMs} ms`}`,
    `Failure classes: ${JSON.stringify(s.failuresByClass || {})}`,
    '',
    ...(data.requests || []).map(r => `#${r.assetIndex} ${r.ok ? 'OK' : 'FAIL'} · ${r.elapsedMs || 0} ms · ${r.httpStatus || r.failureClass || 'unknown'} · ${r.fileId}`)
  ].join('\n');
  $('exportFullDiagnostic').disabled = !data.finishedAt;
  $('runFullDiagnostic').disabled = data.status === 'running';
  $('stopFullDiagnostic').disabled = data.status !== 'running';
}
$('runFullDiagnostic')?.addEventListener('click', async () => {
  const selectedId = $('fullDiagnosticConversation')?.value;
  const item = allDiscoveredItems().find(x => x.id === selectedId);
  if (!item) { setMessage('Run discovery and select a conversation to diagnose.', 'error'); return; }
  $('runFullDiagnostic').disabled = true; $('stopFullDiagnostic').disabled = false;
  $('fullDiagnosticLog').textContent = `Inspecting “${item.title}” and preparing up to 15 asset requests…`;
  const response = await chrome.runtime.sendMessage({ type:'GPT_SYNC_FULL_DIAGNOSTIC_START', conversationId:item.id, maxAssets:15 });
  if (!response?.ok) { setMessage(response?.error || 'Full diagnostic failed.', 'error'); $('runFullDiagnostic').disabled=false; return; }
  renderFullDiagnostic(response.result);
  const exported = await chrome.runtime.sendMessage({type:'GPT_SYNC_EXPORT_FULL_DIAGNOSTIC',data:response.result});
  const complete = Boolean(response.result.summary?.diagnosticComplete);
  setMessage(exported?.ok ? (complete ? 'Diagnostic complete; JSON and REPORT.txt were exported automatically.' : 'Diagnostic was incomplete; JSON and REPORT.txt were exported automatically. Select a conversation with more assets and run again.') : `Diagnostic finished but automatic export failed: ${exported?.error}`, complete && exported?.ok ? 'success' : 'error');
});
$('stopFullDiagnostic')?.addEventListener('click', async () => { await chrome.runtime.sendMessage({type:'GPT_SYNC_FULL_DIAGNOSTIC_STOP'}); setMessage('Diagnostic will stop after the current request.', 'success'); });
$('exportFullDiagnostic')?.addEventListener('click', async () => {
  const response=await chrome.runtime.sendMessage({type:'GPT_SYNC_EXPORT_FULL_DIAGNOSTIC',data:fullDiagnosticData});
  setMessage(response?.ok ? 'Full diagnostic JSON and REPORT.txt exported to Downloads/GPT Sync/Diagnostics.' : `Export failed: ${response?.error}`, response?.ok?'success':'error');
});
populateFullDiagnosticConversationSelector();
chrome.runtime.sendMessage({type:'GPT_SYNC_FULL_DIAGNOSTIC_STATUS'}).then(r=>{ if(r?.result) renderFullDiagnostic(r.result); }).catch(()=>{});


// v1.5.4 release-candidate UI preferences and guidance.
$('resetUiLayout')?.addEventListener('click', resetUiLayout);
restoreUiPreferences().catch(() => {});
refreshDisabledTooltips();
new MutationObserver(refreshDisabledTooltips).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['disabled'] });
updateHeaderHealth();
