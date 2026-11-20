/*
 * Single HTTP client. All requests go through here so the auth token, error
 * shape, and 401 handling stay consistent across every page.
 */
const TOKEN_KEY = 'cics.token';

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  set token(value) {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  },
  user: JSON.parse(localStorage.getItem('cics.user') || 'null'),
  setUser(user) {
    this.user = user;
    if (user) localStorage.setItem('cics.user', JSON.stringify(user));
    else localStorage.removeItem('cics.user');
  },
  clear() {
    this.token = null;
    this.setUser(null);
  },
};

export class ApiError extends Error {
  constructor(status, payload) {
    super(payload?.error?.message || 'Request failed.');
    this.status = status;
    this.code = payload?.error?.code ?? 'ERROR';
    this.fields = payload?.error?.fields ?? null;
  }
}

async function request(path, { method = 'GET', body, signal } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;

  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, { error: { message: 'Cannot reach the server. Check that it is running.' } });
  }

  if (response.status === 204) return null;

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await response.json() : null;

  if (!response.ok) {
    if (response.status === 401 && auth.token) {
      // Session expired or revoked server-side — force a clean re-login.
      auth.clear();
      if (!location.pathname.startsWith('/login')) {
        location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
      }
    }
    throw new ApiError(response.status, payload);
  }

  return payload;
}

/** Unwraps the { success, data, meta } envelope. */
async function unwrap(path, options) {
  const payload = await request(path, options);
  if (options?.raw) return payload;
  return payload?.meta ? { data: payload.data, meta: payload.meta } : payload?.data;
}

export const api = {
  get: (path, options) => unwrap(path, { ...options, method: 'GET' }),
  post: (path, body, options) => unwrap(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => unwrap(path, { ...options, method: 'PATCH', body }),
  delete: (path, options) => unwrap(path, { ...options, method: 'DELETE' }),

  /**
   * Uploads a binary body and reports progress.
   *
   * fetch() cannot report upload progress, so XMLHttpRequest is used here
   * rather than dragging in a dependency. `onProgress(fraction)` receives a
   * 0..1 value; `signal` supports cancellation.
   */
  upload(path, body, { contentType = 'application/octet-stream', onProgress, signal } = {}) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api${path}`);
      xhr.setRequestHeader('Content-Type', contentType);
      if (auth.token) xhr.setRequestHeader('Authorization', `Bearer ${auth.token}`);

      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
      });

      xhr.addEventListener('load', () => {
        let payload = null;
        try { payload = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(payload?.data ?? null);
        if (xhr.status === 401 && auth.token) {
          auth.clear();
          if (!location.pathname.startsWith('/login')) {
            location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
          }
        }
        reject(new ApiError(xhr.status, payload));
      });
      xhr.addEventListener('error', () => reject(new ApiError(0, {
        error: { message: 'Upload failed. Check your connection and try again.' },
      })));
      xhr.addEventListener('abort', () => reject(new ApiError(0, { error: { message: 'Upload cancelled.' } })));

      if (signal) {
        if (signal.aborted) { xhr.abort(); return; }
        signal.addEventListener('abort', () => xhr.abort(), { once: true });
      }

      xhr.send(body);
    });
  },

  /** Raw response for file downloads (CSV, receipts). */
  async download(path, filename) {
    const headers = {};
    if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
    const response = await fetch(`/api${path}`, { headers });
    if (!response.ok) throw new ApiError(response.status, null);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },
};
