(function () {
  "use strict";

  const admin = window.ObsquraAdmin;
  if (!admin) return;

  const editorState = {
    mode: "create", // "create" | "edit"
    originalPath: "",
    slugManuallyEdited: false,
    postsCache: [],
    postsLoaded: false,
  };

  const dom = {
    modeHeading: document.getElementById("editor-mode-heading"),
    targetPathLabel: document.getElementById("editor-target-path"),
    statusBanner: document.getElementById("editor-status-banner"),
    dirtyIndicator: document.getElementById("dirty-indicator"),
    titleInput: document.getElementById("post-title"),
    slugInput: document.getElementById("post-slug"),
    slugError: document.getElementById("slug-error"),
    syncSlugBtn: document.getElementById("sync-slug-btn"),
    dateInput: document.getElementById("post-date"),
    scheduleBadge: document.getElementById("schedule-badge"),
    authorInput: document.getElementById("post-author"),
    categoriesInput: document.getElementById("post-categories"),
    tagsInput: document.getElementById("post-tags"),
    imagePathInput: document.getElementById("post-image-path"),
    imageAltInput: document.getElementById("post-image-alt"),
    descriptionInput: document.getElementById("post-description"),
    descCounter: document.getElementById("desc-counter"),
    bodyInput: document.getElementById("post-body"),
    wordCount: document.getElementById("word-count"),
    livePreview: document.getElementById("live-preview-content"),
    editorSplit: document.getElementById("editor-split"),
    viewSwitchBtns: document.querySelectorAll(".admin-view-btn"),
    toolBtns: document.querySelectorAll(".admin-tool-btn"),
    resetBtn: document.getElementById("new-post-reset-btn"),
    sitePreviewBtn: document.getElementById("open-site-preview-btn"),
    sitePreviewDialog: document.getElementById("site-preview-dialog"),
    sitePreviewBody: document.getElementById("site-preview-body"),
    saveDraftBtn: document.getElementById("save-draft-btn"),
    publishBtn: document.getElementById("publish-post-btn"),
  };

  function slugify(value) {
    return String(value || "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function getIstDatetimeLocalNow() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date());

    const map = {};
    parts.forEach((p) => {
      map[p.type] = p.value;
    });
    const hour = map.hour === "24" ? "00" : map.hour;
    return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}:${map.second}`;
  }

  function formatDatetimeLocalToJekyll(localVal) {
    // localVal: "YYYY-MM-DDTHH:MM" or "YYYY-MM-DDTHH:MM:SS"
    const m = String(localVal || "").match(
      /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/
    );
    if (!m) return "";
    const sec = m[3] || "00";
    const tz = admin.config.TIMEZONE_OFFSET || "+0530";
    return `${m[1]} ${m[2]}:${sec} ${tz}`;
  }

  function parseJekyllDateToDatetimeLocal(jekyllDate) {
    const m = String(jekyllDate || "")
      .trim()
      .match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2})(?::(\d{2}))?)?/);
    if (!m) return getIstDatetimeLocalNow();
    const time = m[2] || "00:00";
    const sec = m[3] || "00";
    return `${m[1]}T${time}:${sec}`;
  }

  function isFutureIstDate(localVal) {
    const jekyll = formatDatetimeLocalToJekyll(localVal);
    if (!jekyll) return false;
    const iso = jekyll.replace(" ", "T").replace(/\s+([+-]\d{2})(\d{2})$/, "$1:$2");
    const ms = Date.parse(iso);
    return !Number.isNaN(ms) && ms > Date.now();
  }

  function escapeYamlDoubleQuoted(str) {
    return String(str || "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r?\n/g, " ")
      .trim();
  }

  function parseCommaList(str) {
    return String(str || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function formatYamlFlowArray(items) {
    const clean = items.map((item) => item.replace(/[\[\],\r\n]/g, "").trim()).filter(Boolean);
    return `[${clean.join(", ")}]`;
  }

  function buildTargetPostPath() {
    const dateVal = dom.dateInput.value || getIstDatetimeLocalNow();
    const datePart = dateVal.slice(0, 10) || getIstDatetimeLocalNow().slice(0, 10);
    const slug = slugify(dom.slugInput.value) || "untitled-post";
    return `_posts/${datePart}-${slug}.md`;
  }

  function buildMarkdownDocument({ isDraft }) {
    const title = escapeYamlDoubleQuoted(dom.titleInput.value);
    const date = formatDatetimeLocalToJekyll(dom.dateInput.value) || `${getIstDatetimeLocalNow().replace("T", " ")} +0530`;
    const author = (dom.authorInput.value || admin.config.DEFAULT_AUTHOR || "ayushjha").trim();
    const categories = parseCommaList(dom.categoriesInput.value);
    const tags = parseCommaList(dom.tagsInput.value);
    const imagePath = dom.imagePathInput.value.trim();
    const imageAlt = escapeYamlDoubleQuoted(dom.imageAltInput.value);
    const description = escapeYamlDoubleQuoted(dom.descriptionInput.value);

    const lines = [
      "---",
      `title: "${title}"`,
      `date: ${date}`,
      `author: ${author}`,
      `categories: ${formatYamlFlowArray(categories)}`,
      `tags: ${formatYamlFlowArray(tags)}`,
    ];

    if (imagePath) {
      lines.push("image:");
      lines.push(`  path: ${imagePath}`);
      lines.push(`  alt: "${imageAlt || title}"`);
    }

    lines.push(`description: "${description}"`);
    if (isDraft) {
      lines.push("published: false");
    }
    lines.push("---");

    const body = dom.bodyInput.value.replace(/^\r?\n+/, "");
    return `${lines.join("\n")}\n${body}\n`;
  }

  function resolvePreviewAssetUrl(src) {
    if (!src) return "";
    if (/^(https?:|data:|blob:)/i.test(src)) return src;
    const base = String(admin.config.SITE_BASEURL || "").replace(/\/+$/, "");
    if (src.startsWith("/") && base && !src.startsWith(`${base}/`)) {
      return `${base}${src}`;
    }
    return src;
  }

  function preprocessChirpyCallouts(md) {
    // Convert Jekyll Kramdown "{: .prompt-tip}" lines after blockquotes into HTML callouts for preview
    return String(md || "").replace(
      /(^>.*\r?\n)+^\{\:\s*\.prompt-(tip|info|warning|danger)\s*\}\s*$/gm,
      (block, _line, kind) => {
        const text = block
          .replace(/^\{\:\s*\.prompt-(?:tip|info|warning|danger)\s*\}\s*$/m, "")
          .split(/\r?\n/)
          .map((l) => l.replace(/^>\s?/, ""))
          .join("\n")
          .trim();
        return `<blockquote class="prompt-${kind}">\n\n${text}\n\n</blockquote>\n`;
      }
    );
  }

  function renderSanitizedMarkdown(markdownText) {
    if (!window.marked || !window.DOMPurify) {
      return "<p>Loading Markdown preview libraries...</p>";
    }

    const prepared = preprocessChirpyCallouts(markdownText);
    const rawHtml = window.marked.parse(prepared, {
      gfm: true,
      breaks: false,
    });

    const cleanHtml = window.DOMPurify.sanitize(rawHtml, {
      ADD_TAGS: ["figure", "figcaption"],
      ADD_ATTR: ["class", "alt", "src", "title", "loading", "width", "height"],
    });

    const temp = document.createElement("div");
    temp.innerHTML = cleanHtml;
    temp.querySelectorAll("img").forEach((img) => {
      const rawSrc = img.getAttribute("src") || "";
      img.setAttribute("src", resolvePreviewAssetUrl(rawSrc));
    });
    return temp.innerHTML;
  }

  function updateLivePreview() {
    const text = dom.bodyInput.value;
    dom.livePreview.innerHTML = renderSanitizedMarkdown(text);

    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    dom.wordCount.textContent = `${words} word${words === 1 ? "" : "s"}`;
  }

  function updatePathAndBadges() {
    dom.targetPathLabel.textContent = `File: ${buildTargetPostPath()}`;
    const isFuture = isFutureIstDate(dom.dateInput.value);
    dom.scheduleBadge.hidden = !isFuture;

    const publishLabel = dom.publishBtn.querySelector(".btn-label");
    if (publishLabel) {
      if (isFuture) {
        publishLabel.textContent = "Schedule Post";
      } else {
        publishLabel.textContent =
          editorState.mode === "edit" ? "Update Post" : "Publish Post";
      }
    }

    const descLen = dom.descriptionInput.value.length;
    dom.descCounter.textContent = `${descLen} / 160 chars`;
  }

  function checkDuplicateSlug() {
    const slug = slugify(dom.slugInput.value);
    if (!slug) {
      dom.slugError.textContent = "";
      dom.slugError.hidden = true;
      return false;
    }

    const conflict = editorState.postsCache.find((p) => {
      if (editorState.mode === "edit" && p.path === editorState.originalPath) {
        return false;
      }
      return p.slug === slug;
    });

    if (conflict) {
      dom.slugError.textContent = `Duplicate slug "${slug}" already exists in ${conflict.path}. Choose a unique slug.`;
      dom.slugError.hidden = false;
      return true;
    }

    dom.slugError.textContent = "";
    dom.slugError.hidden = true;
    return false;
  }

  function setDirty(dirty) {
    admin.setDirty(dirty);
    dom.dirtyIndicator.hidden = !dirty;
  }

  function showEditorBanner(message, type) {
    dom.statusBanner.className = `admin-alert admin-alert-${type}`;
    dom.statusBanner.textContent = message;
    dom.statusBanner.hidden = false;
  }

  function clearEditorBanner() {
    dom.statusBanner.hidden = true;
    dom.statusBanner.textContent = "";
  }

  async function refreshPostsCache({ rethrow = false } = {}) {
    try {
      const data = await admin.apiFetch("/posts");
      editorState.postsCache = Array.isArray(data.posts) ? data.posts : [];
      editorState.postsLoaded = true;
      checkDuplicateSlug();
      window.dispatchEvent(
        new CustomEvent("obsqura:posts-loaded", {
          detail: { posts: editorState.postsCache },
        })
      );
    } catch (err) {
      window.dispatchEvent(
        new CustomEvent("obsqura:posts-error", {
          detail: { message: err.message || "Failed to load posts." },
        })
      );
      if (rethrow) throw err;
    }
  }

  function validateBeforeSave() {
    clearEditorBanner();
    const title = dom.titleInput.value.trim();
    const slug = slugify(dom.slugInput.value);
    const description = dom.descriptionInput.value.trim();
    const body = dom.bodyInput.value.trim();

    if (!title) {
      showEditorBanner("Title is required.", "error");
      dom.titleInput.focus();
      return false;
    }
    if (!slug) {
      showEditorBanner("Slug is required (letters, numbers, and hyphens).", "error");
      dom.slugInput.focus();
      return false;
    }
    dom.slugInput.value = slug;

    if (checkDuplicateSlug()) {
      showEditorBanner("Cannot publish: a post with this slug already exists.", "error");
      dom.slugInput.focus();
      return false;
    }

    if (!dom.dateInput.value) {
      showEditorBanner("Date and time are required.", "error");
      dom.dateInput.focus();
      return false;
    }
    if (!description) {
      showEditorBanner("Meta description is required.", "error");
      dom.descriptionInput.focus();
      return false;
    }
    if (!body) {
      showEditorBanner("Post body cannot be empty.", "error");
      dom.bodyInput.focus();
      return false;
    }
    return true;
  }

  function setButtonLoading(btn, loading) {
    btn.disabled = loading;
    const spinner = btn.querySelector(".admin-spinner");
    if (spinner) spinner.hidden = !loading;
  }

  async function savePost({ isDraft }) {
    if (!editorState.postsLoaded) {
      await refreshPostsCache();
    }
    if (!validateBeforeSave()) return;

    const targetPath = buildTargetPostPath();
    const markdown = buildMarkdownDocument({ isDraft });
    const title = dom.titleInput.value.trim();
    const activeBtn = isDraft ? dom.saveDraftBtn : dom.publishBtn;
    const otherBtn = isDraft ? dom.publishBtn : dom.saveDraftBtn;

    setButtonLoading(activeBtn, true);
    otherBtn.disabled = true;

    try {
      const result = await admin.apiFetch("/publish", {
        method: "POST",
        body: JSON.stringify({
          mode: editorState.mode,
          path: targetPath,
          originalPath: editorState.originalPath,
          title,
          content: markdown,
        }),
      });

      editorState.mode = "edit";
      editorState.originalPath = result.path || targetPath;
      dom.modeHeading.textContent = "Edit Post";
      setDirty(false);
      updatePathAndBadges();

      const msg = isDraft
        ? `Saved draft to ${editorState.originalPath}`
        : isFutureIstDate(dom.dateInput.value)
        ? `Scheduled post saved to ${editorState.originalPath}`
        : `Published to ${editorState.originalPath}! GitHub Actions will rebuild your site shortly.`;
      showEditorBanner(msg, "success");
      admin.showToast(isDraft ? "Draft saved." : "Post committed to GitHub!", "success");

      await refreshPostsCache();
    } catch (err) {
      showEditorBanner(err.message, "error");
      admin.showToast(err.message, "error");
    } finally {
      setButtonLoading(activeBtn, false);
      otherBtn.disabled = false;
    }
  }

  function openSitePreview() {
    const title = dom.titleInput.value.trim() || "Untitled Post";
    const desc = dom.descriptionInput.value.trim();
    const dateDisplay = formatDatetimeLocalToJekyll(dom.dateInput.value) || "Now";
    const author = dom.authorInput.value.trim() || "ayushjha";
    const imgPath = dom.imagePathInput.value.trim();
    const imgAlt = dom.imageAltInput.value.trim() || title;
    const tags = parseCommaList(dom.tagsInput.value);
    const categories = parseCommaList(dom.categoriesInput.value);

    const wrapper = document.createElement("article");
    wrapper.className = "px-1";

    const header = document.createElement("header");
    const h1 = document.createElement("h1");
    h1.textContent = title;
    header.appendChild(h1);

    if (desc) {
      const p = document.createElement("p");
      p.className = "post-desc fw-light mb-3";
      p.textContent = desc;
      header.appendChild(p);
    }

    const meta = document.createElement("p");
    meta.className = "admin-muted admin-small";
    meta.textContent = `Posted ${dateDisplay} • Written by ${author}${
      categories.length ? ` • Categories: ${categories.join(", ")}` : ""
    }`;
    header.appendChild(meta);

    if (imgPath) {
      const fig = document.createElement("figure");
      const hero = document.createElement("img");
      hero.className = "preview-hero";
      hero.src = resolvePreviewAssetUrl(imgPath);
      hero.alt = imgAlt;
      fig.appendChild(hero);
      if (imgAlt) {
        const cap = document.createElement("figcaption");
        cap.className = "admin-muted admin-small";
        cap.textContent = imgAlt;
        fig.appendChild(cap);
      }
      header.appendChild(fig);
    }

    const bodyDiv = document.createElement("div");
    bodyDiv.className = "content mt-4";
    bodyDiv.innerHTML = renderSanitizedMarkdown(dom.bodyInput.value);

    wrapper.appendChild(header);
    wrapper.appendChild(bodyDiv);

    if (tags.length) {
      const tagBar = document.createElement("div");
      tagBar.className = "preview-tags";
      tags.forEach((t) => {
        const badge = document.createElement("span");
        badge.className = "admin-badge";
        badge.textContent = `#${t}`;
        tagBar.appendChild(badge);
      });
      wrapper.appendChild(tagBar);
    }

    dom.sitePreviewBody.replaceChildren(wrapper);
    dom.sitePreviewDialog.showModal();
  }

  function insertSnippet(type) {
    const ta = dom.bodyInput;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    const selected = ta.value.slice(start, end);

    const snippets = {
      h2: [`## ${selected || "Section Heading"}\n\n`, 3],
      h3: [`### ${selected || "Subheading"}\n\n`, 4],
      bold: [`**${selected || "bold text"}**`, 2],
      italic: [`*${selected || "italic text"}*`, 1],
      link: [`[${selected || "link text"}](https://example.com)`, 1],
      quote: [`> ${selected || "Key takeaway or quote"}\n`, 2],
      code: [`\`\`\`bash\n${selected || "# command here"}\n\`\`\`\n`, 8],
      tip: [`> ${selected || "Helpful security tip here."}\n{: .prompt-tip}\n`, 2],
      warn: [`> ${selected || "Security warning here."}\n{: .prompt-warning}\n`, 2],
    };

    const spec = snippets[type];
    if (!spec) return;
    insertAtCursor(spec[0]);
  }

  function insertAtCursor(text) {
    const ta = dom.bodyInput;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.setRangeText(text, start, end, "end");
    ta.focus();
    setDirty(true);
    updateLivePreview();
  }

  function resetEditor({ confirmIfDirty = true } = {}) {
    if (
      confirmIfDirty &&
      admin.state.isDirty &&
      !window.confirm("Discard unsaved changes and start a new post?")
    ) {
      return;
    }

    editorState.mode = "create";
    editorState.originalPath = "";
    editorState.slugManuallyEdited = false;

    dom.modeHeading.textContent = "New Post";
    dom.titleInput.value = "";
    dom.slugInput.value = "";
    dom.dateInput.value = getIstDatetimeLocalNow();
    dom.authorInput.value = admin.config.DEFAULT_AUTHOR || "ayushjha";
    dom.categoriesInput.value = (
      admin.config.DEFAULT_CATEGORIES || ["Tutorials", "Industry Insights"]
    ).join(", ");
    dom.tagsInput.value = "";
    dom.imagePathInput.value = "";
    dom.imageAltInput.value = "";
    dom.descriptionInput.value = "";
    dom.bodyInput.value = "";

    clearEditorBanner();
    setDirty(false);
    checkDuplicateSlug();
    updatePathAndBadges();
    updateLivePreview();
  }

  function parsePostFrontMatterAndBody(rawMarkdown) {
    const match = String(rawMarkdown || "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!match) {
      return { meta: {}, body: rawMarkdown || "" };
    }

    const yaml = match[1];
    const body = match[2] || "";
    const lines = yaml.split(/\r?\n/);
    const meta = {};

    const unquote = (val) => {
      const s = String(val || "").trim();
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        const inner = s.slice(1, -1);
        return s.startsWith('"')
          ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
          : inner.replace(/''/g, "'");
      }
      return s;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const top = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (!top) continue;
      const key = top[1];
      const val = top[2].trim();

      if (key === "title" || key === "date" || key === "author" || key === "description") {
        meta[key] = unquote(val);
      } else if (key === "published") {
        meta.published = val.toLowerCase() !== "false";
      } else if (key === "categories" || key === "tags") {
        if (val.startsWith("[") && val.endsWith("]")) {
          meta[key] = val
            .slice(1, -1)
            .split(",")
            .map((x) => unquote(x))
            .filter(Boolean);
        } else if (!val) {
          const arr = [];
          while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
            i++;
            arr.push(unquote(lines[i].replace(/^\s+-\s+/, "")));
          }
          meta[key] = arr;
        } else {
          meta[key] = [unquote(val)];
        }
      } else if (key === "image") {
        if (val) {
          meta.image = { path: unquote(val), alt: "" };
        } else {
          const img = { path: "", alt: "" };
          while (i + 1 < lines.length && /^\s{2,}[A-Za-z0-9_]+:/.test(lines[i + 1])) {
            i++;
            const sub = lines[i].match(/^\s+([A-Za-z0-9_]+):\s*(.*)$/);
            if (sub && (sub[1] === "path" || sub[1] === "alt")) {
              img[sub[1]] = unquote(sub[2]);
            }
          }
          meta.image = img;
        }
      }
    }

    return { meta, body };
  }

  function loadPostIntoEditor(path, rawMarkdown) {
    const { meta, body } = parsePostFrontMatterAndBody(rawMarkdown);
    const filename = path.split("/").pop() || "";
    const slug = filename
      .replace(/^\d{4}-\d{2}-\d{2}-/, "")
      .replace(/\.(md|markdown)$/i, "");

    editorState.mode = "edit";
    editorState.originalPath = path;
    editorState.slugManuallyEdited = true;

    dom.modeHeading.textContent = "Edit Post";
    dom.titleInput.value = meta.title || "";
    dom.slugInput.value = slug;
    dom.dateInput.value = parseJekyllDateToDatetimeLocal(meta.date || filename.slice(0, 10));
    dom.authorInput.value = meta.author || admin.config.DEFAULT_AUTHOR || "ayushjha";
    dom.categoriesInput.value = (meta.categories || []).join(", ");
    dom.tagsInput.value = (meta.tags || []).join(", ");
    dom.imagePathInput.value = meta.image?.path || "";
    dom.imageAltInput.value = meta.image?.alt || "";
    dom.descriptionInput.value = meta.description || "";
    dom.bodyInput.value = body;

    clearEditorBanner();
    setDirty(false);
    checkDuplicateSlug();
    updatePathAndBadges();
    updateLivePreview();
    admin.switchTab("editor");
  }

  function bindEvents() {
    dom.titleInput.addEventListener("input", () => {
      if (!editorState.slugManuallyEdited) {
        dom.slugInput.value = slugify(dom.titleInput.value);
        checkDuplicateSlug();
      }
      setDirty(true);
      updatePathAndBadges();
    });

    dom.slugInput.addEventListener("input", () => {
      editorState.slugManuallyEdited = true;
      checkDuplicateSlug();
      setDirty(true);
      updatePathAndBadges();
    });

    dom.syncSlugBtn.addEventListener("click", () => {
      editorState.slugManuallyEdited = false;
      dom.slugInput.value = slugify(dom.titleInput.value);
      checkDuplicateSlug();
      setDirty(true);
      updatePathAndBadges();
    });

    [
      dom.dateInput,
      dom.authorInput,
      dom.categoriesInput,
      dom.tagsInput,
      dom.imagePathInput,
      dom.imageAltInput,
      dom.descriptionInput,
    ].forEach((input) => {
      input.addEventListener("input", () => {
        setDirty(true);
        updatePathAndBadges();
      });
    });

    dom.bodyInput.addEventListener("input", () => {
      setDirty(true);
      updateLivePreview();
    });

    dom.viewSwitchBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const layout = btn.dataset.layout;
        dom.viewSwitchBtns.forEach((b) =>
          b.classList.toggle("is-active", b === btn)
        );
        dom.editorSplit.classList.remove("layout-split", "layout-write", "layout-preview");
        dom.editorSplit.classList.add(`layout-${layout}`);
      });
    });

    dom.toolBtns.forEach((btn) => {
      btn.addEventListener("click", () => insertSnippet(btn.dataset.md));
    });

    dom.resetBtn.addEventListener("click", () => resetEditor({ confirmIfDirty: true }));
    dom.sitePreviewBtn.addEventListener("click", openSitePreview);
    dom.saveDraftBtn.addEventListener("click", () => savePost({ isDraft: true }));
    dom.publishBtn.addEventListener("click", () => savePost({ isDraft: false }));

    window.addEventListener("obsqura:authenticated", () => {
      refreshPostsCache();
    });
  }

  function init() {
    resetEditor({ confirmIfDirty: false });
    bindEvents();

    admin.editor = {
      insertAtCursor,
      loadPostIntoEditor,
      refreshPostsCache,
      setDirty,
      getPostsCache: () => editorState.postsCache,
      resetEditor,
      setFeaturedImage: (path, alt) => {
        dom.imagePathInput.value = path;
        if (alt && !dom.imageAltInput.value.trim()) {
          dom.imageAltInput.value = alt;
        }
        setDirty(true);
        updatePathAndBadges();
      },
    };
  }

  init();
})();
