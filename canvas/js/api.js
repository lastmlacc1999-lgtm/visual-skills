/**
 * api.js — the single door to A2E.
 *
 * Everything goes through /api/a2e/* served by canvas/server.js, which adds
 * the Authorization header. The token never appears in a request the page
 * makes to a third party, and there is no CORS surface to fight.
 */

export const API = {
  origin: '/api/a2e',
  proxyAvailable: null,

  token() {
    try {
      return localStorage.getItem('a2e-canvas/token') || '';
    } catch {
      return '';
    }
  },

  setToken(token) {
    try {
      if (token) localStorage.setItem('a2e-canvas/token', token);
      else localStorage.removeItem('a2e-canvas/token');
    } catch {
      /* ignore */
    }
  },

  hasToken() {
    return Boolean(this.token());
  },

  async health() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) throw new Error('no proxy');
      const j = await res.json();
      this.proxyAvailable = true;
      this.serverHasToken = Boolean(j.live);
      return j;
    } catch {
      this.proxyAvailable = false;
      return null;
    }
  },

  /** One authenticated call. Throws with the A2E message on business errors. */
  async call(method, path, body) {
    const headers = { 'content-type': 'application/json' };
    const token = this.token();
    if (token) headers['x-a2e-token'] = token;

    let res;
    try {
      res = await fetch(`${this.origin}${path}`, {
        method,
        headers,
        body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body),
        cache: 'no-store',
      });
    } catch (err) {
      throw new Error(
        'Proxy unreachable. Live calls need canvas/server.js running (node canvas/server.js). Static hosting cannot proxy A2E.'
      );
    }

    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { code: res.status, message: text.slice(0, 400) };
    }

    if (!res.ok) {
      const msg = json?.message || json?.msg || json?.errors?.[0]?.msg || `HTTP ${res.status}`;
      throw new Error(`A2E ${res.status}: ${msg}`);
    }
    // A2E wraps business errors in a 200 with a non-zero code in some families
    if (json && typeof json.code === 'number' && json.code !== 0 && json.code !== 200) {
      throw new Error(`A2E code ${json.code}: ${json.message || json.msg || 'request rejected'}`);
    }
    if (json && json.success === false) {
      throw new Error(`A2E: ${json.message || json.msg || 'request rejected'}`);
    }
    return json;
  },
};
