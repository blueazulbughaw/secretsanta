// Tiny fetch wrapper. All requests same-origin with the auth cookie.
//
// When the connection drops (weak phone signal, Wi-Fi switching, the server restarting),
// fetch() itself throws and the browser's own words ("Failed to fetch", "Load failed")
// would reach the screen. Instead: requests that are safe to send twice (reading data and
// signing in) are tried once more after a short pause, and anything that still can't get
// through shows a plain sentence. Other changes are never resent automatically - if the
// first one did reach the server, a second could add a gift twice.
const OFFLINE_MESSAGE = "We couldn't reach Secret Santa. Please check your internet connection and try again.";
const RETRY_SAFE = ["/auth/login-password", "/auth/admin-login"];

async function apiFetch(method, path, opts) {
  const retry = method === "GET" || RETRY_SAFE.includes(path);
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch("/api" + path, opts);
    } catch (_) {
      if (!retry || attempt >= 1) {
        const err = new Error(OFFLINE_MESSAGE);
        err.status = 0;
        err.offline = true;
        throw err;
      }
      await new Promise(r => setTimeout(r, 1500));
    }
  }
}

async function apiResult(res) {
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) {
    const err = new Error(data.error || "Something went wrong. Please try again.");
    err.status = res.status;
    throw err;
  }
  return data;
}

const api = {
  async call(method, path, body) {
    const opts = { method, headers: {}, credentials: "same-origin" };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    return apiResult(await apiFetch(method, path, opts));
  },
  get:   (p)    => api.call("GET", p),
  post:  (p, b) => api.call("POST", p, b || {}),
  put:   (p, b) => api.call("PUT", p, b || {}),
  patch: (p, b) => api.call("PATCH", p, b || {}),
  del:   (p)    => api.call("DELETE", p),
  async sendForm(method, path, formData) {
    return apiResult(await apiFetch(method, path, { method, credentials: "same-origin", body: formData }));
  },
  postForm:  (p, fd) => api.sendForm("POST", p, fd),
  patchForm: (p, fd) => api.sendForm("PATCH", p, fd),
};
