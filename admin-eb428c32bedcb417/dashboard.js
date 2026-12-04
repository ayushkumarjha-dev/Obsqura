(function () {
  "use strict";

  const admin = window.ObsquraAdmin;
  if (!admin) return;

  const PAGE_SIZE = 30;

  const dashState = {
    posts: [],
    filtered: [],
    page: 1,
    pendingDeletePost: null,
  };

  const dom = {
    refreshBtn: document.getElementById("refresh-posts-btn"),
    newPostBtn: document.getElementById("dashboard-new-post-btn"),
    statTotal: document.getElementById("stat-total"),
    statPublished: document.getElementById("stat-published"),
    statDraft: document.getElementById("stat-draft"),
    statScheduled: document.getElementById("stat-scheduled"),
    searchInput: document.getElementById("posts-search-input"),
    statusFilter: document.getElementById("posts-status-filter"),
    errorBox: document.getElementById("dashboard-error"),
    listContainer: document.getElementById("posts-list-container"),
    pagination: document.getElementById("posts-pagination"),
    prevBtn: document.getElementById("posts-prev-btn"),
    nextBtn: document.getElementById("posts-next-btn"),
    pageInfo: document.getElementById("posts-page-info"),
    deleteDialog: document.getElementById("delete-confirm-dialog"),
    deleteMessage: document.getElementById("delete-dialog-message"),
    deleteError: document.getElementById("delete-dialog-error"),
    deleteCancelBtn: document.getElementById("delete-cancel-btn"),
    deleteConfirmBtn: document.getElementById("delete-confirm-btn"),
  };

  function setButtonLoading(btn, loading) {
    btn.disabled = loading;
    const spinner = btn.querySelector(".admin-spinner");
    if (spinner) spinner.hidden = !loading;
  }

  function updateStats() {
    const counts = { published: 0, draft: 0, scheduled: 0 };
    dashState.posts.forEach((p) => {
      if (p.status === "draft") counts.draft++;
      else if (p.status === "scheduled") counts.scheduled++;
      else counts.published++;
    });

    dom.statTotal.textContent = String(dashState.posts.length);
    dom.statPublished.textContent = String(counts.published);
    dom.statDraft.textContent = String(counts.draft);
    dom.statScheduled.textContent = String(counts.scheduled);
  }

  function applyFilters() {
    const query = dom.searchInput.value.trim().toLowerCase();
    const status = dom.statusFilter.value;

    dashState.filtered = dashState.posts.filter((p) => {
      if (status !== "all" && p.status !== status) return false;
      if (!query) return true;
      const haystack = [
        p.title,
        p.slug,
        p.filename,
        ...(p.categories || []),
        ...(p.tags || []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });

    dashState.page = 1;
    renderList();
  }

  function buildLivePostUrl(slug) {
    const base = String(admin.config.SITE_BASEURL || "").replace(/\/+$/, "");
    return `${base}/posts/${encodeURIComponent(slug)}/`;
  }

  function renderList() {
    const total = dashState.filtered.length;
    if (!total) {
      dom.listContainer.innerHTML =
        '<p class="admin-muted">No posts match your current search or filter.</p>';
      dom.pagination.hidden = true;
      return;
    }

    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (dashState.page > totalPages) dashState.page = totalPages;

    const startIdx = (dashState.page - 1) * PAGE_SIZE;
    const slice = dashState.filtered.slice(startIdx, startIdx + PAGE_SIZE);

    const rows = slice.map((post) => {
      const row = document.createElement("div");
      row.className = "admin-post-row";

      const info = document.createElement("div");
      info.className = "admin-post-info";

      const titleLine = document.createElement("div");
      titleLine.className = "admin-post-title-line";

      const h3 = document.createElement("h3");
      h3.className = "admin-post-title";
      h3.textContent = post.title || post.slug;

      const badge = document.createElement("span");
      badge.className = `admin-badge admin-status-${post.status}`;
      badge.textContent =
        post.status === "draft"
          ? "Draft"
          : post.status === "scheduled"
          ? "Scheduled"
          : "Published";

      titleLine.appendChild(h3);
      titleLine.appendChild(badge);

      const meta = document.createElement("div");
      meta.className = "admin-post-meta";
      const cats = (post.categories || []).join(", ");
      meta.textContent = `${post.date || post.filename.slice(0, 10)} • ${post.path}${
        cats ? ` • ${cats}` : ""
      }`;

      info.appendChild(titleLine);
      info.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "admin-post-actions";

      if (post.status === "published") {
        const viewLink = document.createElement("a");
        viewLink.href = buildLivePostUrl(post.slug);
        viewLink.target = "_blank";
        viewLink.rel = "noopener noreferrer";
        viewLink.className = "admin-btn admin-btn-ghost admin-btn-sm";
        viewLink.textContent = "View";
        actions.appendChild(viewLink);
      }

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "admin-btn admin-btn-outline admin-btn-sm";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => handleEditClick(post, editBtn));

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "admin-btn admin-btn-ghost admin-btn-sm";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", () => openDeleteConfirm(post));

      actions.appendChild(editBtn);
      actions.appendChild(deleteBtn);

      row.appendChild(info);
      row.appendChild(actions);
      return row;
    });

    dom.listContainer.replaceChildren(...rows);

    if (totalPages > 1) {
      dom.pagination.hidden = false;
      dom.pageInfo.textContent = `Page ${dashState.page} of ${totalPages} (${total} posts)`;
      dom.prevBtn.disabled = dashState.page <= 1;
      dom.nextBtn.disabled = dashState.page >= totalPages;
    } else {
      dom.pagination.hidden = true;
    }
  }

  async function loadPosts() {
    dom.errorBox.hidden = true;
    setButtonLoading(dom.refreshBtn, true);
    if (!dashState.posts.length) {
      dom.listContainer.innerHTML = '<p class="admin-muted">Loading posts from GitHub...</p>';
    }

    try {
      await admin.editor.refreshPostsCache({ rethrow: true });
      dashState.posts = admin.editor.getPostsCache();
      updateStats();
      applyFilters();
    } catch (err) {
      dom.errorBox.textContent = err.message;
      dom.errorBox.hidden = false;
      dom.listContainer.innerHTML = "";
    } finally {
      setButtonLoading(dom.refreshBtn, false);
    }
  }

  async function handleEditClick(post, btn) {
    if (
      admin.state.isDirty &&
      !window.confirm("You have unsaved changes in the editor. Open this post anyway?")
    ) {
      return;
    }

    btn.disabled = true;
    btn.textContent = "Loading...";
    try {
      const data = await admin.apiFetch(
        `/post?path=${encodeURIComponent(post.path)}`
      );
      admin.editor.loadPostIntoEditor(data.path, data.content);
      admin.showToast(`Loaded "${post.title || post.slug}"`, "info");
    } catch (err) {
      admin.showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Edit";
    }
  }

  function openDeleteConfirm(post) {
    dashState.pendingDeletePost = post;
    dom.deleteError.hidden = true;
    dom.deleteError.textContent = "";
    dom.deleteMessage.textContent = `Delete "${post.title || post.slug}" (${post.path})?`;
    dom.deleteDialog.showModal();
  }

  async function confirmDelete() {
    const post = dashState.pendingDeletePost;
    if (!post) return;

    dom.deleteError.hidden = true;
    setButtonLoading(dom.deleteConfirmBtn, true);
    dom.deleteCancelBtn.disabled = true;

    try {
      await admin.apiFetch("/delete", {
        method: "POST",
        body: JSON.stringify({ path: post.path }),
      });

      dom.deleteDialog.close();
      dashState.pendingDeletePost = null;
      admin.showToast(`Deleted ${post.path}`, "success");
      await loadPosts();
    } catch (err) {
      dom.deleteError.textContent = err.message;
      dom.deleteError.hidden = false;
    } finally {
      setButtonLoading(dom.deleteConfirmBtn, false);
      dom.deleteCancelBtn.disabled = false;
    }
  }

  function bindEvents() {
    dom.refreshBtn.addEventListener("click", loadPosts);
    dom.newPostBtn.addEventListener("click", () => {
      admin.editor.resetEditor({ confirmIfDirty: true });
      admin.switchTab("editor");
    });

    dom.searchInput.addEventListener("input", applyFilters);
    dom.statusFilter.addEventListener("change", applyFilters);

    dom.prevBtn.addEventListener("click", () => {
      if (dashState.page > 1) {
        dashState.page--;
        renderList();
      }
    });

    dom.nextBtn.addEventListener("click", () => {
      const totalPages = Math.max(1, Math.ceil(dashState.filtered.length / PAGE_SIZE));
      if (dashState.page < totalPages) {
        dashState.page++;
        renderList();
      }
    });

    dom.deleteCancelBtn.addEventListener("click", () => {
      dashState.pendingDeletePost = null;
      dom.deleteDialog.close();
    });

    dom.deleteConfirmBtn.addEventListener("click", confirmDelete);

    window.addEventListener("obsqura:posts-loaded", (e) => {
      dom.errorBox.hidden = true;
      dashState.posts = Array.isArray(e.detail?.posts) ? e.detail.posts : [];
      updateStats();
      applyFilters();
    });

    window.addEventListener("obsqura:posts-error", (e) => {
      dom.errorBox.textContent = e.detail?.message || "Failed to load posts.";
      dom.errorBox.hidden = false;
      if (!dashState.posts.length) {
        dom.listContainer.innerHTML = "";
      }
    });

    window.addEventListener("obsqura:authenticated", () => {
      dom.listContainer.innerHTML = '<p class="admin-muted">Loading posts from GitHub...</p>';
    });
  }

  bindEvents();
})();
