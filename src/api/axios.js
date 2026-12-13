/**
 * =============================================================================
 *  axios CLIENT (frontend <-> Laravel API bridge)
 * =============================================================================
 *
 *  PURPOSE
 *  -------
 *  The single, centrally-configured HTTP client every page uses to talk to the
 *  Laravel backend. Two instances are exported:
 *    1. `api`     -> every JSON /api/* request (login, register, user, loans...).
 *    2. `sanctum` -> reserved for CSRF/bootstrap calls if Sanctum gets added
 *                    later; currently only used by auth.js helpers.
 *
 *  WHERE IT IS CONNECTED
 *  ---------------------
 *  - Points at the backend via `import.meta.env.VITE_API_URL` (see `.env` in
 *    this folder: `VITE_API_URL=http://localhost:8000`). The Laravel server is
 *    started with `php artisan serve` (default port 8000).
 *  - `baseURL: ${baseURL}/api` -> matches `routes/api.php` (all route prefixes
 *    are /api/*), so auth.js/loans.js call e.g. `api.post("/login")`.
 *  - `withCredentials: true`  -> REQUIRED for the cookie/session auth on the
 *    backend (see AuthController docblock). Without it the session cookie is
 *    not stored and every 401s.
 *
 *  WHERE IT IS CALLED
 *  ------------------
 *  - `../api/auth`  (jsx: AuthContext, Login, Register, Dashboard) -> uses `api`
 *    and `sanctum` for the auth endpoints.
 *  - `../api/loans` (jsx: Dashboard, LoanList, LoanForm)           -> uses `api`
 *    for the loans endpoints.
 *  - It is NOT called directly by any component; components always import the
 *    thin wrappers in auth.js / loans.js.
 *
 *  PATTERN
 *  -------
 *  Axios instance factory:
 *    - response interceptor: any 401 (expired/missing session) hard-redirects
 *      `window.location.href = "/login"` so protected pages kick you out cleanly
 *      (matches ProtectedRoute.jsx behaviour for client-side navigation too).
 *    - Otherwise errors are re-thrown untouched so call sites can read
 *      `err.response.data.message` / `err.response.data.errors`.
 * =============================================================================
 */

import axios from "axios";

const API_ROOT = `${import.meta.env.VITE_API_URL ?? ""}/api`;

let csrfToken = null;
let csrfPromise = null;

export function fetchCsrfToken(force = false) {
  if (!force && csrfToken) return Promise.resolve(csrfToken);
  if (!force && csrfPromise) return csrfPromise;

  csrfPromise = axios
    .create({ withCredentials: true })
    .get(`${API_ROOT}/csrf-token`)
    .then(({ data }) => (csrfToken = data.csrf_token))
    .finally(() => { csrfPromise = null; });

  return csrfPromise;
}

const api = axios.create({
  withCredentials: true,
  headers: { 
    Accept: "application/json"
   },
});

api.interceptors.request.use(async (config) => {
  if (["get", "head", "options"].includes(config.method?.toLowerCase())) {
    return config;
  }
  const token = await fetchCsrfToken();
  config.headers.set("X-CSRF-TOKEN", token);
  return config;
});

const PUBLIC_PATHS = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
];


api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;

    // Session expired mid-tab: refresh token and retry the write once.
    if (error.response?.status === 419 && original && !original._csrfRetried) {
      original._csrfRetried = true;
      original.headers.set("X-CSRF-TOKEN", await fetchCsrfToken(true));
      return api(original);
    }

    if (
      error.response?.status === 401 &&
      !PUBLIC_PATHS.includes(window.location.pathname)
    ) {
      window.location.href = "/login";
    }
    return Promise.reject(error);
  }
);

export default api;