'use strict';

(() => {
  if (window.__GPT_SYNC_PASSIVE_WORKER_BRIDGE__) return;
  window.__GPT_SYNC_PASSIVE_WORKER_BRIDGE__ = true;

  const REQUEST_EVENT = 'gpt-sync-discovery-request';
  const RESPONSE_EVENT = 'gpt-sync-discovery-response';
  const originalFetch = window.fetch.bind(window);
  const nativeCaptures = [];
  const projectCaptures = [];
  let nativeTemplate = null;
  const projectTemplates = new Map();

  const SENSITIVE_HEADERS = new Set([
    'authorization', 'cookie', 'set-cookie', 'x-access-token', 'proxy-authorization'
  ]);

  function isConversationUrl(value) {
    try {
      const url = new URL(typeof value === 'string' ? value : value.url, location.origin);
      return url.pathname === '/backend-api/conversations';
    } catch {
      return false;
    }
  }


  function isProjectInventoryUrl(value) {
    try {
      const url = new URL(typeof value === 'string' ? value : value.url, location.origin);
      const path = url.pathname.toLowerCase();
      if (!path.startsWith('/backend-api/')) return false;
      if (path.includes('/files/download/')) return false;
      return path.includes('project') || path.includes('gizmo') || path.includes('/files') || path.includes('workspace');
    } catch {
      return false;
    }
  }

  function normaliseDirectProjectFile(value, projectId) {
    if (!value || typeof value !== 'object') return null;
    const rawId = value.file_id || value.fileId || value.id || null;
    const fileId = typeof rawId === 'string' && /^file_[a-zA-Z0-9]+$/.test(rawId) ? rawId : null;
    if (!fileId) return null;
    return {
      fileId,
      libraryFileId: value.library_file_id || value.libraryFileId || null,
      name: value.name || value.file_name || value.filename || value.title || null,
      mimeType: value.mime_type || value.mimeType || value.content_type || null,
      sizeBytes: Number(value.size_bytes || value.file_size_bytes || value.size || 0) || null,
      projectId,
      location: value.location || null,
      type: value.type || null,
      fileResponseType: value.file_response_type || null,
      createdAt: value.created_at || null,
      lastModified: value.last_modified || null,
      metadata: value.metadata && typeof value.metadata === 'object' ? value.metadata : null,
      sourceShape: Object.keys(value).sort()
    };
  }

  function collectFileRecords(value, output = [], seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return output;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) collectFileRecords(item, output, seen);
      return output;
    }
    const rawId = value.file_id || value.fileId || value.id || value.asset_id || null;
    const fileId = typeof rawId === 'string' && /^file_[a-zA-Z0-9]+$/.test(rawId) ? rawId : null;
    if (fileId) {
      output.push({
        fileId,
        name: value.name || value.file_name || value.filename || value.title || null,
        mimeType: value.mime_type || value.mimeType || value.content_type || null,
        sizeBytes: Number(value.size_bytes || value.file_size_bytes || value.size || 0) || null,
        projectId: value.project_id || value.gizmo_id || value.gizmoId || null,
        sourceShape: Object.keys(value).sort()
      });
    }
    for (const child of Object.values(value)) collectFileRecords(child, output, seen);
    return output;
  }

  function collectProjectRecords(value, output = [], seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return output;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) collectProjectRecords(item, output, seen);
      return output;
    }
    const rawId = value.gizmo_id || value.gizmoId || value.project_id || value.projectId || value.id || null;
    const projectId = typeof rawId === 'string' && /^g-p-[a-zA-Z0-9]+$/.test(rawId) ? rawId : null;
    if (projectId) output.push({ projectId, name: value.name || value.title || value.display_name || null });
    for (const child of Object.values(value)) collectProjectRecords(child, output, seen);
    return output;
  }

  function headersToObject(headers, redact = true) {
    const output = {};
    try {
      for (const [name, value] of new Headers(headers || {}).entries()) {
        const key = name.toLowerCase();
        output[key] = redact && SENSITIVE_HEADERS.has(key) ? '[redacted]' : value;
      }
    } catch { /* best effort */ }
    return output;
  }

  function requestSummary(request) {
    const url = new URL(request.url, location.origin);
    return {
      url: url.href,
      path: `${url.pathname}${url.search}`,
      method: request.method,
      mode: request.mode,
      credentials: request.credentials,
      cache: request.cache,
      redirect: request.redirect,
      referrer: request.referrer || null,
      referrerPolicy: request.referrerPolicy || null,
      headers: headersToObject(request.headers, true)
    };
  }

  async function parseResponse(response) {
    const text = await response.clone().text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { /* handled by caller */ }
    return { text, data };
  }

  async function responseSummary(response) {
    const summary = {
      status: response.status,
      statusText: response.statusText,
      ok: response.ok,
      type: response.type,
      redirected: response.redirected,
      responseHeaders: headersToObject(response.headers, true),
      itemCount: null,
      total: null,
      shape: null
    };
    try {
      const { text, data } = await parseResponse(response);
      summary.bodyBytes = new TextEncoder().encode(text).length;
      summary.shape = data && typeof data === 'object' ? Object.keys(data).sort() : typeof data;
      if (Array.isArray(data?.items)) summary.itemCount = data.items.length;
      if (Number.isFinite(Number(data?.total))) summary.total = Number(data.total);
    } catch (error) {
      summary.parseError = String(error?.message || error);
    }
    return summary;
  }

  window.fetch = async function gptSyncObservedFetch(input, init) {
    let request;
    try { request = new Request(input, init); }
    catch { return originalFetch(input, init); }

    const conversationRequest = isConversationUrl(request);
    const projectRequest = isProjectInventoryUrl(request);
    if (!conversationRequest && !projectRequest) return originalFetch(input, init);

    // Preserve exact clones of requests created by ChatGPT itself. These retain
    // the page authorization/account context that extension-created requests lack.
    if (conversationRequest) { try { nativeTemplate = request.clone(); } catch { /* keep previous template */ } }
    if (projectRequest) {
      try {
        const requestUrl = new URL(request.url, location.origin);
        const directMatch = requestUrl.pathname.match(/^\/backend-api\/gizmos\/(g-p-[a-zA-Z0-9]+)$/);
        if (directMatch?.[1]) projectTemplates.set(directMatch[1], request.clone());
      } catch { /* a later direct project request may still be captured */ }
    }

    const startedAt = new Date().toISOString();
    const started = performance.now();
    try {
      const response = await originalFetch(request);
      const capture = {
        source: 'chatgpt-native',
        startedAt,
        elapsedMs: Math.round(performance.now() - started),
        request: requestSummary(request),
        response: await responseSummary(response)
      };
      if (conversationRequest) {
        nativeCaptures.push(capture);
        if (nativeCaptures.length > 30) nativeCaptures.shift();
      }
      if (projectRequest) {
        try {
          const parsed = await parseResponse(response);
          const requestUrl = new URL(request.url, location.origin);
          const directMatch = requestUrl.pathname.match(/^\/backend-api\/gizmos\/(g-p-[a-zA-Z0-9]+)$/);
          capture.directProjectId = directMatch?.[1] || null;
          capture.files = collectFileRecords(parsed.data);
          capture.projects = collectProjectRecords(parsed.data);
          capture.directProjectFiles = capture.directProjectId && Array.isArray(parsed.data?.files)
            ? parsed.data.files.map((item) => normaliseDirectProjectFile(item, capture.directProjectId)).filter(Boolean)
            : [];
        } catch (error) {
          capture.inventoryParseError = String(error?.message || error);
        }
        projectCaptures.push(capture);
        if (projectCaptures.length > 100) projectCaptures.shift();
      }
      return response;
    } catch (error) {
      nativeCaptures.push({
        source: 'chatgpt-native', startedAt,
        elapsedMs: Math.round(performance.now() - started),
        request: requestSummary(request), error: String(error?.message || error)
      });
      throw error;
    }
  };

  function normaliseItem(item, archivedFallback) {
    return {
      id: item?.id || null,
      title: item?.title || 'Untitled conversation',
      createTime: item?.create_time || null,
      updateTime: item?.update_time || null,
      archived: typeof item?.is_archived === 'boolean' ? item.is_archived : archivedFallback,
      starred: typeof item?.is_starred === 'boolean' ? item.is_starred : null,
      pinnedTime: item?.pinned_time || null,
      workspaceId: item?.workspace_id || null,
      gizmoId: item?.gizmo_id || null,
      conversationTemplateId: item?.conversation_template_id || null,
      temporary: Boolean(item?.is_temporary_chat),
      automation: Boolean(item?.is_automation_conversation)
    };
  }

  function makeNativeRequest(path) {
    if (!nativeTemplate) {
      throw new Error('No native ChatGPT conversation request has been captured. Reload the ChatGPT tab, wait for the sidebar to load, then run discovery again.');
    }
    const url = new URL(path, location.origin);
    // Construct from the native Request first so its method, credentials, mode,
    // redirect policy and private authorization headers are retained in memory.
    return new Request(url.href, nativeTemplate.clone());
  }

  function makeProjectRequest(projectId, path) {
    const template = projectTemplates.get(projectId);
    if (!template) {
      throw new Error(`No native direct project request has been captured for ${projectId}. Wait for the project page to finish loading, then retry the probe.`);
    }
    const url = new URL(path, location.origin);
    return new Request(url.href, template.clone());
  }

  async function fetchNativePage({ archived, starred, offset, limit }) {
    const params = new URLSearchParams({
      offset: String(offset), limit: String(limit), order: 'updated',
      is_archived: String(Boolean(archived))
    });
    if (!archived && typeof starred === 'boolean') params.set('is_starred', String(starred));
    const path = `/backend-api/conversations?${params.toString()}`;
    const request = makeNativeRequest(path);
    const started = performance.now();
    const response = await originalFetch(request);
    const elapsedMs = Math.round(performance.now() - started);
    const { text, data } = await parseResponse(response);
    if (!response.ok) {
      const detail = data?.detail || data?.error || text.slice(0, 300) || response.statusText;
      throw new Error(`${path} returned HTTP ${response.status}: ${detail}`);
    }
    if (!data || !Array.isArray(data.items)) throw new Error(`${path} returned an unexpected response shape.`);
    return {
      path, status: response.status, elapsedMs,
      total: Number(data.total) || data.items.length,
      items: data.items.map((item) => normaliseItem(item, archived))
    };
  }

  async function fetchAllCategory({ archived, starred, pageSize, logs, label }) {
    const items = [];
    let offset = 0;
    let expectedTotal = null;
    for (let page = 0; page < 10000; page += 1) {
      const result = await fetchNativePage({ archived, starred, offset, limit: pageSize });
      logs.push({
        time: new Date().toISOString(), category: label, method: 'GET',
        path: result.path, status: result.status, elapsedMs: result.elapsedMs,
        returned: result.items.length, total: result.total
      });
      if (expectedTotal === null) expectedTotal = result.total;
      items.push(...result.items);
      offset += result.items.length;
      if (!result.items.length || offset >= result.total || result.items.length < pageSize) break;
    }
    return { items, total: expectedTotal ?? items.length };
  }

  async function discover(includeArchived, pageSize) {
    const logs = [];
    // ChatGPT's current native request explicitly separates starred and unstarred
    // active conversations, so scan both and de-duplicate them.
    const unstarred = await fetchAllCategory({ archived: false, starred: false, pageSize, logs, label: 'active-unstarred' });
    const starred = await fetchAllCategory({ archived: false, starred: true, pageSize, logs, label: 'active-starred' });
    const archived = includeArchived
      ? await fetchAllCategory({ archived: true, starred: null, pageSize, logs, label: 'archived' })
      : { items: [], total: 0 };

    const activeMap = new Map();
    for (const item of [...unstarred.items, ...starred.items]) if (item.id) activeMap.set(item.id, item);
    const archivedMap = new Map();
    for (const item of archived.items) if (item.id) archivedMap.set(item.id, item);

    const activeItems = [...activeMap.values()];
    const archivedItems = [...archivedMap.values()];
    return {
      capturedAt: new Date().toISOString(),
      pageUrl: location.href,
      source: 'temporary-native-request-template',
      active: activeItems,
      archived: archivedItems,
      counts: {
        active: activeItems.length,
        archived: archivedItems.length,
        total: activeItems.length + archivedItems.length,
        starred: activeItems.filter((item) => item.starred).length
      },
      reportedTotals: {
        activeUnstarred: unstarred.total,
        activeStarred: starred.total,
        archived: archived.total
      },
      nativeCaptureCount: nativeCaptures.length,
      nativeTemplate: nativeTemplate ? requestSummary(nativeTemplate) : null,
      logs
    };
  }


  function safeAssetName(value, fallback = 'asset') {
    const cleaned = String(value || fallback)
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/[. ]+$/g, '')
      .trim();
    return (cleaned || fallback).slice(0, 140);
  }

  function fileIdFromPointer(pointer) {
    const value = String(pointer || '');
    const match = value.match(/(?:sediment:\/\/|file[-_:])?(file_[a-zA-Z0-9]+)/i);
    return match ? match[1] : null;
  }

  function extensionForAsset(asset) {
    const filename = String(asset.filename || '');
    const existing = filename.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1];
    if (existing) return existing.toLowerCase();
    const mime = String(asset.mimeType || asset.mime_type || '').toLowerCase();
    const map = {
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
      'image/svg+xml': 'svg', 'application/pdf': 'pdf', 'application/zip': 'zip',
      'text/plain': 'txt', 'text/csv': 'csv', 'application/json': 'json',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx'
    };
    return map[mime] || 'bin';
  }

  function collectAssetMetadata(data) {
    const raw = [];
    const mapping = data?.mapping && typeof data.mapping === 'object' ? data.mapping : {};
    for (const node of Object.values(mapping)) {
      const message = node?.message;
      const content = message?.content;
      for (const part of Array.isArray(content?.parts) ? content.parts : []) {
        if (!part || typeof part !== 'object') continue;
        const fileId = part.id || fileIdFromPointer(part.asset_pointer);
        const item = {
          messageId: message?.id || null,
          contentType: part.content_type || part.type || null,
          assetPointer: part.asset_pointer || null,
          fileId: fileId || null,
          filename: part.name || part.filename || null,
          mimeType: part.mime_type || null,
          sizeBytes: part.size_bytes || null,
          width: part.width || null,
          height: part.height || null,
          source: part.source || null
        };
        if (item.fileId || item.assetPointer || item.filename) raw.push(item);
      }
      const metadata = message?.metadata || {};
      for (const attachment of Array.isArray(metadata.attachments) ? metadata.attachments : []) {
        raw.push({ messageId: message?.id || null, fileId: attachment.id || null, ...attachment });
      }
    }

    const unique = new Map();
    const usedPaths = new Set();
    const firstOwner = new Map();
    for (const item of raw) {
      const fileId = item.fileId || fileIdFromPointer(item.assetPointer);
      const key = fileId || `${item.messageId || ''}:${item.filename || ''}:${item.assetPointer || ''}`;
      if (!key || unique.has(key)) continue;
      const category = String(item.mimeType || item.mime_type || '').startsWith('image/') || /image_asset_pointer/i.test(String(item.contentType || '')) ? 'Images' : 'Attachments';
      const extension = extensionForAsset(item);
      const base = safeAssetName(item.filename || fileId || `asset-${unique.size + 1}`);
      const requestedFilename = /\.[a-zA-Z0-9]{1,8}$/.test(base) ? base : `${base}.${extension}`;
      const requestedKey = `${category}/${requestedFilename}`.toLowerCase();
      let filename = requestedFilename;
      let collisionRenamed = false;
      let collisionWithFileId = null;
      if (usedPaths.has(requestedKey)) {
        collisionRenamed = true;
        collisionWithFileId = firstOwner.get(requestedKey) || null;
        const match = requestedFilename.match(/^(.*?)(\.[a-zA-Z0-9]{1,12})$/);
        const stem = match ? match[1] : requestedFilename;
        const ext = match ? match[2] : '';
        const suffix = safeAssetName(fileId || 'duplicate');
        let attempt = 0;
        do {
          filename = `${stem}__${suffix}${attempt > 0 ? `_${attempt + 1}` : ''}${ext}`;
          attempt += 1;
        } while (usedPaths.has(`${category}/${filename}`.toLowerCase()));
      }
      usedPaths.add(`${category}/${filename}`.toLowerCase());
      if (!firstOwner.has(requestedKey)) firstOwner.set(requestedKey, fileId || null);
      const sourceUrl = null;
      unique.set(key, {
        ...item,
        fileId,
        mimeType: item.mimeType || item.mime_type || null,
        category,
        localFilename: filename,
        localPath: `assets/${category}/${filename}`,
        ...(collisionRenamed ? { collisionRenamed: true, collisionOriginalFilename: requestedFilename, collisionWithFileId } : {}),
        sourceUrl,
        downloadable: Boolean(fileId),
        resolverPath: fileId ? `/backend-api/files/download/${encodeURIComponent(fileId)}` : null
      });
    }
    return [...unique.values()];
  }

  function textFromContent(content) {
    if (!content) return '';
    if (Array.isArray(content.parts)) {
      return content.parts.map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          if (typeof part.text === 'string') return part.text;
          if (typeof part.content === 'string') return part.content;
          return '';
        }
        return String(part ?? '');
      }).filter(Boolean).join('\n');
    }
    if (typeof content.text === 'string') return content.text;
    return '';
  }

  function conversationToMarkdown(data, assets) {
    const title = data?.title || 'Untitled conversation';
    const lines = [`# ${title}`, '', `Conversation ID: ${data?.conversation_id || data?.id || 'unknown'}`, ''];
    const byMessage = new Map();
    for (const asset of assets || []) {
      if (!asset.messageId) continue;
      if (!byMessage.has(asset.messageId)) byMessage.set(asset.messageId, []);
      byMessage.get(asset.messageId).push(asset);
    }
    const mapping = data?.mapping && typeof data.mapping === 'object' ? data.mapping : {};
    const nodes = Object.values(mapping)
      .filter((node) => node?.message)
      .sort((a, b) => Number(a.message?.create_time || 0) - Number(b.message?.create_time || 0));
    for (const node of nodes) {
      const message = node.message || {};
      const role = message.author?.role || 'unknown';
      if (!['user', 'assistant', 'tool'].includes(role)) continue;
      const name = role === 'assistant' ? 'Assistant' : role === 'user' ? 'User' : 'Tool';
      const text = textFromContent(message.content).trim();
      const messageAssets = byMessage.get(message.id) || [];
      if (!text && !messageAssets.length) continue;
      const timestamp = message.create_time ? new Date(Number(message.create_time) * 1000).toISOString() : null;
      lines.push(`## ${name}${timestamp ? ` — ${timestamp}` : ''}`, '');
      if (text) lines.push(text, '');
      for (const asset of messageAssets) {
        const label = asset.filename || asset.localFilename || 'asset';
        if (asset.category === 'Images') lines.push(`![${label}](${asset.localPath})`, '');
        else lines.push(`[${label}](${asset.localPath})`, '');
      }
    }
    return lines.join('\n').trim() + '\n';
  }

  async function archiveConversation(conversationId) {
    if (!conversationId || !/^[a-zA-Z0-9-]+$/.test(conversationId)) throw new Error('A valid conversation ID is required.');
    const path = `/backend-api/conversation/${encodeURIComponent(conversationId)}`;
    const request = makeNativeRequest(path);
    const started = performance.now();
    const response = await originalFetch(request);
    const elapsedMs = Math.round(performance.now() - started);
    const { text, data } = await parseResponse(response);
    if (!response.ok) {
      const detail = data?.detail || data?.error || text.slice(0, 300) || response.statusText;
      throw new Error(`${path} returned HTTP ${response.status}: ${detail}`);
    }
    if (!data || typeof data !== 'object' || !data.mapping) throw new Error(`${path} returned an unexpected response shape.`);
    const assets = collectAssetMetadata(data);
    const metadata = {
      archivedAt: new Date().toISOString(),
      source: 'temporary-native-request-template',
      conversationId,
      title: data.title || 'Untitled conversation',
      createTime: data.create_time || null,
      updateTime: data.update_time || null,
      currentNode: data.current_node || null,
      projectId: data.gizmo_id || null,
      projectType: data.gizmo_type || null,
      workspaceId: data.workspace_id || null,
      messageCount: Object.values(data.mapping).filter((node) => node?.message).length,
      assetReferences: assets.length,
      request: { path, status: response.status, elapsedMs }
    };
    return {
      metadata,
      markdown: conversationToMarkdown(data, assets),
      conversation: data,
      assets
    };
  }


  async function resolveAsset(conversationId, fileId) {
    if (!conversationId || !/^[a-zA-Z0-9-]+$/.test(conversationId)) throw new Error('A valid conversation ID is required.');
    if (!fileId || !/^file_[a-zA-Z0-9]+$/.test(fileId)) throw new Error('A valid file ID is required.');
    const params = new URLSearchParams({
      conversation_id: conversationId,
      inline: 'false',
      download_intent: 'false'
    });
    const path = `/backend-api/files/download/${encodeURIComponent(fileId)}?${params.toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    const request = new Request(makeNativeRequest(path), { signal: controller.signal });
    const started = performance.now();
    let response;
    try {
      response = await originalFetch(request);
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error(`${path} timed out after 45 seconds.`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    const elapsedMs = Math.round(performance.now() - started);

    let signedUrl = response.redirected && response.url ? response.url : null;
    let responseShape = null;
    let detail = null;
    const contentType = response.headers.get('content-type') || '';

    if (!signedUrl && /json/i.test(contentType)) {
      const text = await response.clone().text();
      let data = null;
      try { data = text ? JSON.parse(text) : {}; } catch {}
      responseShape = data && typeof data === 'object' ? Object.keys(data).sort() : null;
      signedUrl = data?.download_url || data?.url || data?.signed_url || data?.content_url || null;
      detail = data?.detail || data?.error || null;
    }

    if (!response.ok) {
      let responsePreview = detail;
      if (!responsePreview) {
        try { responsePreview = (await response.clone().text()).slice(0, 300); } catch {}
      }
      throw new Error(`${path} returned HTTP ${response.status}: ${responsePreview || response.statusText || 'asset resolver failed'}`);
    }

    if (!signedUrl) {
      const locationHeader = response.headers.get('location');
      if (locationHeader) signedUrl = new URL(locationHeader, location.origin).href;
    }

    if (!signedUrl) {
      throw new Error(`${path} did not return a signed asset URL (status ${response.status}, content-type ${contentType || 'unknown'}).`);
    }

    return {
      fileId, conversationId, resolverPath: path, signedUrl,
      status: response.status, redirected: response.redirected, finalUrl: response.url || null,
      contentType, responseShape, elapsedMs
    };
  }

  async function resolveProjectFile(projectId, fileId) {
    if (!fileId || !/^file_[a-zA-Z0-9]+$/.test(fileId)) throw new Error('A valid file ID is required.');
    if (!projectId || !/^g-p-[a-zA-Z0-9]+$/.test(projectId)) throw new Error('A valid project ID is required.');
    const params = new URLSearchParams({ gizmo_id: projectId, inline: 'false', download_intent: 'false' });
    const path = `/backend-api/files/download/${encodeURIComponent(fileId)}?${params.toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    const request = new Request(makeProjectRequest(projectId, path), { signal: controller.signal });
    const started = performance.now();
    let response;
    try { response = await originalFetch(request); }
    catch (error) { if (error?.name === 'AbortError') throw new Error(`${path} timed out after 45 seconds.`); throw error; }
    finally { clearTimeout(timeout); }
    const elapsedMs = Math.round(performance.now() - started);
    const contentType = response.headers.get('content-type') || '';
    let signedUrl = response.redirected && response.url ? response.url : null;
    let data = null;
    if (!signedUrl && /json/i.test(contentType)) {
      const text = await response.clone().text();
      try { data = text ? JSON.parse(text) : {}; } catch {}
      signedUrl = data?.download_url || data?.url || data?.signed_url || data?.content_url || null;
    }
    if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}: ${data?.detail || data?.error || response.statusText || 'project file resolver failed'}`);
    if (!signedUrl) { const locationHeader = response.headers.get('location'); if (locationHeader) signedUrl = new URL(locationHeader, location.origin).href; }
    if (!signedUrl) throw new Error(`${path} did not return a signed project file URL.`);
    return { fileId, projectId, resolverPath: path, resolverContext: 'gizmo_id', signedUrl, status: response.status, redirected: response.redirected, finalUrl: response.url || null, contentType, responseShape: data && typeof data === 'object' ? Object.keys(data).sort() : null, elapsedMs };
  }

  async function probeProjectFileResolver(projectId, fileId) {
    if (!projectId || !/^g-p-[a-zA-Z0-9]+$/.test(projectId)) throw new Error('A valid project ID is required.');
    if (!fileId || !/^file_[a-zA-Z0-9]+$/.test(fileId)) throw new Error('A valid file ID is required.');
    const variants = [
      { name: 'no_context', params: { inline: 'false', download_intent: 'false' } },
      { name: 'project_id', params: { project_id: projectId, inline: 'false', download_intent: 'false' } },
      { name: 'gizmo_id', params: { gizmo_id: projectId, inline: 'false', download_intent: 'false' } },
      { name: 'conversation_id_project', params: { conversation_id: projectId, inline: 'false', download_intent: 'false' } },
      { name: 'project_and_gizmo', params: { project_id: projectId, gizmo_id: projectId, inline: 'false', download_intent: 'false' } }
    ];
    const results = [];
    for (const variant of variants) {
      const params = new URLSearchParams(variant.params);
      const path = `/backend-api/files/download/${encodeURIComponent(fileId)}?${params.toString()}`;
      const started = performance.now();
      let response;
      try { response = await originalFetch(makeProjectRequest(projectId, path)); }
      catch (error) { results.push({ variant: variant.name, path, ok: false, networkError: String(error?.message || error), elapsedMs: Math.round(performance.now()-started) }); continue; }
      const contentType = response.headers.get('content-type') || '';
      let text = ''; let data = null;
      try { text = await response.clone().text(); } catch {}
      if (/json/i.test(contentType)) { try { data = text ? JSON.parse(text) : {}; } catch {} }
      const signedUrl = data?.download_url || data?.url || data?.signed_url || data?.content_url || (response.redirected ? response.url : null);
      results.push({
        variant: variant.name, path, ok: response.ok, status: response.status, statusText: response.statusText,
        redirected: Boolean(response.redirected), contentType, signedUrlReturned: Boolean(signedUrl),
        responseShape: data && typeof data === 'object' ? Object.keys(data).sort() : null,
        responsePreview: String(data?.detail || data?.error || text || '').slice(0, 300),
        elapsedMs: Math.round(performance.now()-started)
      });
    }
    return { capturedAt: new Date().toISOString(), projectId, fileId, pageUrl: location.href, results };
  }

  async function resolveAssetDiagnostic(conversationId, fileId) {
    if (!conversationId || !/^[a-zA-Z0-9-]+$/.test(conversationId)) throw new Error('A valid conversation ID is required.');
    if (!fileId || !/^file_[a-zA-Z0-9]+$/.test(fileId)) throw new Error('A valid file ID is required.');
    const params = new URLSearchParams({ conversation_id: conversationId, inline: 'false', download_intent: 'false' });
    const path = `/backend-api/files/download/${encodeURIComponent(fileId)}?${params.toString()}`;
    const request = makeNativeRequest(path);
    const started = performance.now();
    let response;
    try { response = await originalFetch(request); }
    catch (error) { return { ok:false, networkError:String(error?.message||error), fileId, conversationId, resolverPath:path, elapsedMs:Math.round(performance.now()-started) }; }
    const elapsedMs = Math.round(performance.now()-started);
    const contentType = response.headers.get('content-type') || '';
    let text = '';
    try { text = await response.clone().text(); } catch {}
    let data = null;
    if (/json/i.test(contentType)) { try { data = text ? JSON.parse(text) : {}; } catch {} }
    const signedUrl = data?.download_url || data?.url || data?.signed_url || data?.content_url || (response.redirected ? response.url : null);
    const selectedHeaders = {};
    for (const name of ['content-type','retry-after','x-request-id','cf-ray','server','location']) {
      const value = response.headers.get(name); if (value) selectedHeaders[name] = /location/i.test(name) ? '[redacted URL]' : value;
    }
    return {
      ok: response.ok, fileId, conversationId, resolverPath:path, status:response.status, statusText:response.statusText,
      redirected:Boolean(response.redirected), finalUrl:response.url ? response.url.replace(/([?&](?:token|sig|signature|key|auth|expires)=[^&]+)/ig, '$1'.replace(/=.*/, '=[redacted]')) : null,
      contentType, selectedHeaders, responsePreview:(data?.detail || data?.error || text || '').slice(0,500),
      responseShape:data && typeof data==='object' ? Object.keys(data).sort() : null, signedUrlReturned:Boolean(signedUrl), elapsedMs,
      requestTemplate: requestSummary(request)
    };
  }


  function projectInventory() {
    const pathProjectId = location.pathname.match(/\/g\/(g-p-[a-zA-Z0-9]+)/)?.[1] || null;
    const files = new Map();
    const projects = new Map();
    const directCaptures = projectCaptures.filter((capture) => capture.directProjectId === pathProjectId);

    for (const capture of directCaptures) {
      for (const item of capture.directProjectFiles || []) {
        if (!files.has(item.fileId)) files.set(item.fileId, item);
      }
      for (const item of capture.projects || []) {
        if (item?.projectId === pathProjectId) {
          const prior = projects.get(item.projectId) || {};
          projects.set(item.projectId, { ...prior, ...item });
        }
      }
    }
    if (pathProjectId && !projects.has(pathProjectId)) projects.set(pathProjectId, { projectId: pathProjectId, name: null });

    return {
      capturedAt: new Date().toISOString(),
      pageUrl: location.href,
      projectId: pathProjectId,
      projects: [...projects.values()],
      files: [...files.values()],
      counts: { projects: projects.size, uniqueFiles: files.size, capturedRequests: projectCaptures.length, directProjectRequests: directCaptures.length },
      captures: projectCaptures.map((capture) => ({
        startedAt: capture.startedAt,
        elapsedMs: capture.elapsedMs,
        request: { path: capture.request?.path || null, method: capture.request?.method || null },
        response: {
          status: capture.response?.status ?? null,
          ok: capture.response?.ok ?? null,
          itemCount: capture.response?.itemCount ?? null,
          total: capture.response?.total ?? null,
          shape: capture.response?.shape ?? null,
          bodyBytes: capture.response?.bodyBytes ?? null
        },
        directProjectId: capture.directProjectId || null,
        directProjectFileCount: capture.directProjectFiles?.length || 0,
        inventoryParseError: capture.inventoryParseError || null
      })),
      note: 'Project files are accepted only from the matching direct /backend-api/gizmos/<projectId> response. Sidebar and unrelated project records are excluded.'
    };
  }

  function diagnostics() {
    return {
      capturedAt: new Date().toISOString(),
      pageUrl: location.href,
      pageContext: {
        origin: location.origin,
        pathname: location.pathname,
        visibilityState: document.visibilityState,
        userAgent: navigator.userAgent
      },
      nativeCaptureCount: nativeCaptures.length,
      nativeCaptures: nativeCaptures.slice(-10),
      nativeTemplateReady: Boolean(nativeTemplate),
      projectTemplateIds: [...projectTemplates.keys()],
      nativeTemplate: nativeTemplate ? requestSummary(nativeTemplate) : null,
      notes: [
        'Sensitive header values are redacted from this report.',
        'Discovery uses an in-memory clone of ChatGPT’s own successful request template.',
                'This bridge runs only in GPT Sync’s temporary worker tab and disappears when that tab closes.'
      ]
    };
  }

  window.addEventListener(REQUEST_EVENT, async (event) => {
    const detail = event.detail || {};
    const requestId = detail.requestId;
    if (!requestId) return;
    try {
      let result;
      if (detail.action === 'diagnostics') result = diagnostics();
      else if (detail.action === 'archive') result = await archiveConversation(detail.conversationId);
      else if (detail.action === 'resolveAsset') result = await resolveAsset(detail.conversationId, detail.fileId);
      else if (detail.action === 'resolveAssetDiagnostic') result = await resolveAssetDiagnostic(detail.conversationId, detail.fileId);
      else if (detail.action === 'resolveProjectFile') result = await resolveProjectFile(detail.projectId, detail.fileId);
      else if (detail.action === 'probeProjectFileResolver') result = await probeProjectFileResolver(detail.projectId, detail.fileId);
      else if (detail.action === 'projectInventory') result = projectInventory();
      else result = await discover(detail.includeArchived !== false, Math.min(100, Math.max(10, Number(detail.pageSize) || 100)));
      window.dispatchEvent(new CustomEvent(RESPONSE_EVENT, { detail: { requestId, ok: true, result } }));
    } catch (error) {
      window.dispatchEvent(new CustomEvent(RESPONSE_EVENT, {
        detail: { requestId, ok: false, error: String(error?.message || error) }
      }));
    }
  });
})();
