const DEFAULT_MAX_BYTES = 25 * 1024 * 1024; // 25 MB (OpenAI Whisper limit)
const DEFAULT_MAX_DURATION_SEC = 1800; // 30 minutes
const DEFAULT_TIMEOUT_MS = 15000;

const ALLOWED_AUDIO_MIMES = new Map([
  ['audio/mpeg', '.mp3'],
  ['audio/mp3', '.mp3'],
  ['audio/wav', '.wav'],
  ['audio/x-wav', '.wav'],
  ['audio/wave', '.wav'],
  ['audio/ogg', '.ogg'],
  ['audio/webm', '.webm'],
  ['audio/mp4', '.m4a'],
  ['audio/m4a', '.m4a'],
  ['audio/x-m4a', '.m4a']
]);

const ALLOWED_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.webm', '.m4a']);

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

function getAllowedHostSuffixes(env = process.env) {
  const custom = String(env.CALL_RECORDING_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return custom.length > 0 ? custom : ['moizvonki.ru'];
}

export function validateSafeRecordingUrl(rawUrl, { allowedHosts = getAllowedHostSuffixes() } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || ''));
  } catch {
    const err = new Error('Некорректный URL записи звонка');
    err.code = 'AUDIO_UNSAFE_URL';
    err.kind = 'PERMANENT';
    throw err;
  }

  if (url.protocol !== 'https:' || url.username || url.password || isPrivateOrLoopbackHost(url.hostname)) {
    const err = new Error('Небезопасный источник записи звонка');
    err.code = 'AUDIO_UNSAFE_URL';
    err.kind = 'PERMANENT';
    throw err;
  }

  const host = url.hostname.toLowerCase();
  const hostAllowed = allowedHosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
  if (!hostAllowed) {
    const err = new Error('Домен записи звонка не входит в разрешённый список');
    err.code = 'AUDIO_UNSAFE_URL';
    err.kind = 'PERMANENT';
    throw err;
  }

  return url;
}

async function releaseResponseBody(response) {
  try {
    if (response?.body && typeof response.body.cancel === 'function') {
      await response.body.cancel();
    }
  } catch {
    // ignore cleanup error
  }
}

async function readBoundedStream(response, maxBytes, abortController) {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          abortController.abort();
          const err = new Error(`Размер аудиозаписи превышает лимит (${maxBytes} байт)`);
          err.code = 'AUDIO_TOO_LARGE';
          err.kind = 'PERMANENT';
          throw err;
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, totalBytes);
    } catch (err) {
      await reader.cancel().catch(() => {});
      abortController.abort();
      throw err;
    }
  }

  // Fallback for mock responses that only implement arrayBuffer()
  const arrayBuf = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.byteLength > maxBytes) {
    abortController.abort();
    const err = new Error(`Размер аудиозаписи превышает лимит (${maxBytes} байт)`);
    err.code = 'AUDIO_TOO_LARGE';
    err.kind = 'PERMANENT';
    throw err;
  }
  return buffer;
}

export async function fetchVerifiedCallRecording({
  recordingUrl,
  durationSeconds = null,
  maxBytes = DEFAULT_MAX_BYTES,
  maxDurationSeconds = DEFAULT_MAX_DURATION_SEC,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  allowedHosts,
  signal = null,
  fetcher = fetch
} = {}) {
  if (signal?.aborted) {
    const err = new Error('Загрузка аудио отменена из-за потери lease');
    err.code = 'LEASE_LOST';
    throw err;
  }

  if (!recordingUrl) {
    const err = new Error('Отсутствует ссылка на запись звонка');
    err.code = 'NO_RECORDING';
    err.kind = 'PERMANENT';
    throw err;
  }

  if (durationSeconds !== null && durationSeconds !== undefined) {
    const dur = Number(durationSeconds);
    if (Number.isFinite(dur) && dur > maxDurationSeconds) {
      const err = new Error(`Длительность записи превышает лимит (${maxDurationSeconds} сек)`);
      err.code = 'AUDIO_DURATION_EXCEEDED';
      err.kind = 'PERMANENT';
      throw err;
    }
  }

  const safeUrl = validateSafeRecordingUrl(recordingUrl, { allowedHosts });
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(new Error('Audio download timeout')), timeoutMs);
  const onExternalAbort = () => abortController.abort(signal.reason || new Error('LEASE_LOST'));
  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let response;
  try {
    response = await fetcher(safeUrl.href, {
      method: 'GET',
      redirect: 'error',
      signal: abortController.signal
    });
  } catch (e) {
    clearTimeout(timeoutId);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
    if (signal?.aborted) {
      const err = new Error('LEASE_LOST');
      err.code = 'LEASE_LOST';
      throw err;
    }
    const isRedirect = String(e?.message || '').toLowerCase().includes('redirect');
    const err = new Error(isRedirect ? 'Редирект при загрузке записи запрещён' : 'Ошибка или таймаут загрузки аудиозаписи');
    err.code = isRedirect ? 'AUDIO_UNSAFE_URL' : 'AUDIO_DOWNLOAD_ERROR';
    err.kind = isRedirect ? 'PERMANENT' : 'TRANSIENT';
    throw err;
  }

  try {
    if (response.status >= 300 && response.status < 400) {
      await releaseResponseBody(response);
      abortController.abort();
      const err = new Error('Редирект при загрузке записи запрещён');
      err.code = 'AUDIO_UNSAFE_URL';
      err.kind = 'PERMANENT';
      throw err;
    }

    if (!response.ok) {
      await releaseResponseBody(response);
      abortController.abort();
      const err = new Error(`Не удалось скачать аудиозапись (HTTP ${response.status})`);
      err.code = 'AUDIO_DOWNLOAD_ERROR';
      err.kind = response.status >= 500 || response.status === 429 ? 'TRANSIENT' : 'PERMANENT';
      throw err;
    }

    const contentTypeRaw = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
    const pathLower = safeUrl.pathname.toLowerCase();
    const matchedExt = [...ALLOWED_EXTENSIONS].find((ext) => pathLower.endsWith(ext)) || null;
    let ext = ALLOWED_AUDIO_MIMES.get(contentTypeRaw) || null;
    if (!ext && contentTypeRaw === 'application/octet-stream' && matchedExt) {
      ext = matchedExt;
    }
    if (!ext) {
      await releaseResponseBody(response);
      abortController.abort();
      const err = new Error(`Неподдерживаемый формат аудио: ${contentTypeRaw || 'unknown'}`);
      err.code = 'AUDIO_UNSUPPORTED_FORMAT';
      err.kind = 'PERMANENT';
      throw err;
    }

    const contentLenHeader = Number(response.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLenHeader) && contentLenHeader > maxBytes) {
      await releaseResponseBody(response);
      abortController.abort();
      const err = new Error(`Размер аудиозаписи превышает лимит (${maxBytes} байт)`);
      err.code = 'AUDIO_TOO_LARGE';
      err.kind = 'PERMANENT';
      throw err;
    }

    const buffer = await readBoundedStream(response, maxBytes, abortController);
    if (buffer.byteLength === 0) {
      const err = new Error('Пустой файл аудиозаписи');
      err.code = 'NO_RECORDING';
      err.kind = 'PERMANENT';
      throw err;
    }

    return {
      buffer,
      contentType: contentTypeRaw || 'audio/mpeg',
      byteLength: buffer.byteLength,
      filename: `call${ext}`
    };
  } finally {
    clearTimeout(timeoutId);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}
