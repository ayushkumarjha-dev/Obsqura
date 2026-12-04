(function () {
  "use strict";

  const CONFIG = window.OBSQURA_ADMIN_CONFIG || {};
  const TOKEN_KEY = "obsqura_admin_token";
  const EXP_KEY = "obsqura_admin_exp";

  const state = {
    token: null,
    expiresAt: 0,
    timerId: null,
    isDirty: false,
  };

  const dom = {
    loginView: document.getElementById("login-view"),
    adminView: document.getElementById("admin-view"),
    workerWarning: document.getElementById("worker-config-warning"),
    loginForm: document.getElementById("login-form"),
    loginPassword: document.getElementById("login-password"),
    togglePasswordBtn: document.getElementById("toggle-password-btn"),
    loginError: document.getElementById("login-error"),
    loginSubmitBtn: document.getElementById("login-submit-btn"),
    sessionTimer: document.getElementById("session-timer"),
    logoutBtn: document.getElementById("logout-btn"),
    themeToggleBtn: document.getElementById("theme-toggle-btn"),
    loginThemeToggle: document.getElementById("login-theme-toggle"),
    toastRegion: document.getElementById("toast-region"),
    tabs: document.querySelectorAll(".admin-tab"),
    panels: {
      dashboard: document.getElementById("tab-dashboard"),
      editor: document.getElementById("tab-editor"),
    },
  };

  function getWorkerBaseUrl() {
    return String(CONFIG.WORKER_URL || "").trim().replace(/\/+$/, "");
  }

  function isWorkerConfigured() {
    const url = getWorkerBaseUrl();
    return Boolean(url && !url.includes("YOUR-SUBDOMAIN"));
  }

  function showToast(message, type = "info") {
    const el = document.createElement("div");
    el.className = `admin-toast admin-toast-${type}`;
    el.textContent = message;
    dom.toastRegion.appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-mode") || "light";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-mode", next);
    try {
      sessionStorage.setItem("mode", next);
      localStorage.setItem("obsqura_admin_mode", next);
    } catch {}
  }

  function setLoading(button, loading) {
    button.disabled = loading;
    const spinner = button.querySelector(".admin-spinner");
    if (spinner) spinner.hidden = !loading;
  }

  function showLoginError(msg) {
    dom.loginError.textContent = msg;
    dom.loginError.hidden = false;
  }

  function clearLoginError() {
    dom.loginError.textContent = "";
    dom.loginError.hidden = true;
  }

  function saveSession(token, expiresAt) {
    state.token = token;
    state.expiresAt = expiresAt;
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(EXP_KEY, String(expiresAt));
  }

  function clearSession() {
    state.token = null;
    state.expiresAt = 0;
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(EXP_KEY);
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function loadStoredSession() {
    const token = sessionStorage.getItem(TOKEN_KEY);
    const exp = Number(sessionStorage.getItem(EXP_KEY) || "0");
    if (!token || !exp || exp <= Date.now()) {
      clearSession();
      return false;
    }
    state.token = token;
    state.expiresAt = exp;
    return true;
  }

  function formatRemaining(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`;
    return `${mins}m ${String(secs).padStart(2, "0")}s`;
  }

  function startSessionTicker() {
    if (state.timerId) clearInterval(state.timerId);

    const tick = () => {
      const remaining = state.expiresAt - Date.now();
      if (remaining <= 0) {
        logout("Your 2-hour session expired. Please sign in again.");
        return;
      }
      dom.sessionTimer.textContent = `Session: ${formatRemaining(remaining)}`;
    };

    tick();
    state.timerId = setInterval(tick, 1000);
  }

  function enterAdminWorkspace() {
    dom.loginView.hidden = true;
    dom.adminView.hidden = false;
    startSessionTicker();
    window.dispatchEvent(new CustomEvent("obsqura:authenticated"));
  }

  function logout(reason) {
    clearSession();
    state.isDirty = false;
    dom.adminView.hidden = true;
    dom.loginView.hidden = false;
    dom.loginPassword.value = "";
    dom.sessionTimer.textContent = "Session: --";
    if (reason) {
      showLoginError(reason);
    } else {
      clearLoginError();
      showToast("Logged out.", "info");
    }
  }

  async function apiFetch(endpoint, options = {}) {
    if (!isWorkerConfigured()) {
      throw new Error("WORKER_URL is not configured in config.js.");
    }
    if (!state.token || state.expiresAt <= Date.now()) {
      logout("Session expired. Please sign in again.");
      throw new Error("Session expired.");
    }

    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${state.token}`);
    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetch(`${getWorkerBaseUrl()}${endpoint}`, {
      ...options,
      headers,
    });

    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      logout(data.error || "Session expired or unauthorized.");
      throw new Error(data.error || "Unauthorized.");
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status}).`);
    }
    return data;
  }

  function switchTab(tabName) {
    dom.tabs.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === tabName);
    });
    Object.entries(dom.panels).forEach(([key, el]) => {
      if (el) el.hidden = key !== tabName;
    });
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    clearLoginError();

    if (!isWorkerConfigured()) {
      showLoginError(
        "Update WORKER_URL in admin-eb428c32bedcb417/config.js with your Cloudflare Worker URL first."
      );
      return;
    }

    const password = dom.loginPassword.value;
    if (!password) {
      showLoginError("Please enter your admin password.");
      dom.loginPassword.focus();
      return;
    }

    setLoading(dom.loginSubmitBtn, true);
    try {
      const res = await fetch(`${getWorkerBaseUrl()}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const extra =
          typeof data.attemptsRemaining === "number"
            ? ` (${data.attemptsRemaining} attempt(s) remaining)`
            : "";
        showLoginError((data.error || `Login failed (${res.status}).`) + extra);
        return;
      }

      saveSession(data.token, data.expiresAt || Date.now() + 2 * 60 * 60 * 1000);
      dom.loginPassword.value = "";
      enterAdminWorkspace();
      showToast("Signed in successfully.", "success");
    } catch (err) {
      showLoginError(
        `Could not reach Worker (${err.message}). Check WORKER_URL and CORS settings.`
      );
    } finally {
      setLoading(dom.loginSubmitBtn, false);
    }
  }

  function init() {
    if (!isWorkerConfigured()) {
      dom.workerWarning.hidden = false;
    }

    dom.togglePasswordBtn.addEventListener("click", () => {
      const isPassword = dom.loginPassword.type === "password";
      dom.loginPassword.type = isPassword ? "text" : "password";
      dom.togglePasswordBtn.textContent = isPassword ? "Hide" : "Show";
    });

    dom.loginForm.addEventListener("submit", handleLoginSubmit);
    dom.logoutBtn.addEventListener("click", () => {
      if (state.isDirty && !window.confirm("You have unsaved changes. Log out anyway?")) {
        return;
      }
      logout();
    });

    dom.themeToggleBtn.addEventListener("click", toggleTheme);
    dom.loginThemeToggle.addEventListener("click", toggleTheme);

    dom.tabs.forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    window.addEventListener("beforeunload", (e) => {
      if (state.isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.token && state.expiresAt <= Date.now()) {
        logout("Your session expired while away. Please sign in again.");
      }
    });

    // Expose safe shared API for editor & dashboard modules
    window.ObsquraAdmin = {
      config: CONFIG,
      state,
      apiFetch,
      showToast,
      switchTab,
      setDirty: (dirty) => {
        state.isDirty = Boolean(dirty);
      },
    };

    if (loadStoredSession()) {
      enterAdminWorkspace();
    }
  }

  init();
})();
