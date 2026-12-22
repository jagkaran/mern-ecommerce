import { useEffect, useRef, useCallback } from "react";
import axios from "axios";

/**
 * useCsrfToken — per-instance CSRF token.
 *
 * Replaces the previous module-level `let _csrfToken = null;` singleton which
 * had two problems:
 *   1) Two <App /> instances (HMR, StrictMode double-mount, parallel tests)
 *      could each set the singleton, last write wins.
 *   2) After logout the token was still attached to mutating requests until
 *      the next /csrf-token refresh.
 *
 * Each useCsrfToken() call uses its own useRef, so the lifetime is tied to
 * the calling component. The returned `applyCsrf(headers)` mutator is a stable
 * callback for use inside an axios request interceptor.
 */
// Mounted-instance handle so plain functions (Redux thunks cannot call
// hooks) can still trigger a CSRF refresh after login/logout rotate the
// session and invalidate the previously issued token.
let mountedInstance = null;

export function useCsrfToken() {
  const tokenRef = useRef(null);
  const inflightRef = useRef(null);

  const setToken = useCallback((token) => {
    tokenRef.current = token || null;
  }, []);

  const refresh = useCallback(async () => {
    try {
      // Dedupe concurrent fetches
      if (inflightRef.current) return inflightRef.current;
      inflightRef.current = axios
        .get("/api/v1/csrf-token")
        .then((res) => {
          tokenRef.current = res.data.csrfToken || null;
        })
        .catch(() => {
          tokenRef.current = null;
        })
        .finally(() => {
          inflightRef.current = null;
        });
      return inflightRef.current;
    } catch {
      tokenRef.current = null;
      return null;
    }
  }, []);

  // Mutator — pass to axios.interceptors.request.use
  const applyCsrf = useCallback((config) => {
    const method = (config.method || "get").toLowerCase();
    const mutating = ["post", "put", "delete", "patch"].includes(method);
    if (mutating && tokenRef.current) {
      config.headers = config.headers || {};
      config.headers["X-CSRF-Token"] = tokenRef.current;
    }
    return config;
  }, []);

  const clear = useCallback(() => {
    tokenRef.current = null;
  }, []);

  // One-time setup: withCredentials + interceptor + initial fetch
  useEffect(() => {
    axios.defaults.withCredentials = true;
    const interceptor = axios.interceptors.request.use(applyCsrf);
    refresh();
    const instance = { refresh, clear, setToken };
    mountedInstance = instance;
    return () => {
      axios.interceptors.request.eject(interceptor);
      if (mountedInstance === instance) mountedInstance = null;
    };
    // applyCsrf is stable; refresh is stable
  }, [applyCsrf, refresh, clear, setToken]);

  return { tokenRef, refresh, clear, setToken };
}

export default useCsrfToken;

/**
 * refreshCsrfToken — fetch a fresh CSRF token from outside a component.
 *
 * Use after login/register/logout: those rotate the session (the JWT
 * cookie), which invalidates the CSRF token bound to the previous session
 * identifier, so the next mutating request would otherwise be 403'd.
 * Clears the stale token first, then fetches a fresh one. Safe to call
 * when no instance is mounted (fetch only; the instance refreshes on mount).
 */
export async function refreshCsrfToken() {
  if (mountedInstance) {
    mountedInstance.clear();
    return mountedInstance.refresh();
  }
  try {
    const res = await axios.get("/api/v1/csrf-token");
    return res.data.csrfToken || null;
  } catch {
    return null;
  }
}
