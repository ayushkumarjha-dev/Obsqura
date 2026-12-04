(function () {
  "use strict";

  const admin = window.ObsquraAdmin;
  if (!admin) return;

  const MAX_WIDTH = 1600;
  const WEBP_QUALITY = 0.8;

  const imgState = {
    mode: "inline", // "inline" | "featured"
    pendingBlob: null,
    pendingFilename: "",
    previewObjectUrl: null,
    targetSelection: null,
  };

  const dom = {
    dropWrap: document.getElementById("editor-drop-wrap"),
    bodyInput: document.getElementById("post-body"),
    dateInput: document.getElementById("post-date"),
    insertImageBtn: document.getElementById("insert-image-btn"),
    inlineFileInput: document.getElementById("inline-image-file-input"),
    featuredUploadBtn: document.getElementById("featured-upload-btn"),
    featuredPickBtn: document.getElementById("featured-pick-btn"),
    featuredFileInput: document.getElementById("featured-file-input"),
    dialog: document.getElementById("image-upload-dialog"),
    dialogHeading: document.getElementById("image-dialog-heading"),
    form: document.getElementById("image-upload-form"),
    previewSlot: document.getElementById("image-preview-thumb-slot"),
    statsBox: document.getElementById("image-compression-stats"),
    altInput: document.getElementById("img-opt-alt"),
    captionInput: document.getElementById("img-opt-caption"),
    alignSelect: document.getElementById("img-opt-align"),
    sizeSelect: document.getElementById("img-opt-size"),
    inlineOptionsWrap: document.getElementById("img-inline-options"),
    uploadError: document.getElementById("image-upload-error"),
    submitBtn: document.getElementById("image-upload-submit-btn"),
    cancelBtn: document.getElementById("image-dialog-cancel-btn"),
    cancelTopBtn: document.getElementById("image-dialog-cancel-top"),
    pickerDialog: document.getElementById("image-picker-dialog"),
    pickerGrid: document.getElementById("image-picker-grid"),
  };

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function escapeHtmlAttr(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function escapeHtmlText(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function getTargetYearMonth() {
    const val = dom.dateInput?.value || "";
    const m = val.match(/^(\d{4})-(\d{2})-/);
    if (m) return { year: m[1], month: m[2] };
    const now = new Date();
    return {
      year: String(now.getFullYear()),
      month: String(now.getMonth() + 1).padStart(2, "0"),
    };
  }

  function resolveSiteAssetUrl(repoRootPath) {
    const base = String(admin.config.SITE_BASEURL || "").replace(/\/+$/, "");
    if (repoRootPath.startsWith("/") && base && !repoRootPath.startsWith(`${base}/`)) {
      return `${base}${repoRootPath}`;
    }
    return repoRootPath;
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error("Could not decode image file."));
      };
      img.src = objUrl;
    });
  }

  async function compressToWebP(file) {
    const img = await loadImageFromFile(file);
    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;

    let targetW = origW;
    let targetH = origH;
    if (origW > MAX_WIDTH) {
      targetW = MAX_WIDTH;
      targetH = Math.max(1, Math.round((origH * MAX_WIDTH) / origW));
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const blob = await new Promise((resolve) => {
      canvas.toBlob(
        (b) => {
          if (b && b.type === "image/webp") {
            resolve(b);
          } else {
            canvas.toBlob((jb) => resolve(jb), "image/jpeg", 0.82);
          }
        },
        "image/webp",
        WEBP_QUALITY
      );
    });

    if (!blob) {
      throw new Error("Browser image compression failed.");
    }

    return {
      blob,
      origWidth: origW,
      origHeight: origH,
      newWidth: targetW,
      newHeight: targetH,
      origBytes: file.size,
      newBytes: blob.size,
    };
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error("Failed to read compressed image."));
      reader.readAsDataURL(blob);
    });
  }

  function cleanupPreviewUrl() {
    if (imgState.previewObjectUrl) {
      URL.revokeObjectURL(imgState.previewObjectUrl);
      imgState.previewObjectUrl = null;
    }
    if (dom.previewSlot) {
      dom.previewSlot.replaceChildren();
    }
  }

  function closeUploadDialog() {
    cleanupPreviewUrl();
    imgState.pendingBlob = null;
    imgState.pendingFilename = "";
    imgState.targetSelection = null;
    if (dom.dialog.open) dom.dialog.close();
  }

  async function openImageDialog(file, mode, selectionPos) {
    if (!file || !file.type.startsWith("image/")) {
      admin.showToast("Please choose a valid image file (PNG, JPEG, WebP).", "error");
      return;
    }

    imgState.mode = mode;
    imgState.targetSelection = selectionPos ?? null;
    imgState.pendingFilename = file.name || "image.webp";
    dom.uploadError.hidden = true;
    dom.uploadError.textContent = "";
    dom.altInput.value = "";
    dom.captionInput.value = "";
    dom.alignSelect.value = "center";
    dom.sizeSelect.value = "medium";

    if (mode === "featured") {
      dom.dialogHeading.textContent = "Upload Featured Image";
      dom.inlineOptionsWrap.hidden = true;
      dom.submitBtn.querySelector(".btn-label").textContent = "Upload & Set Featured";
    } else {
      dom.dialogHeading.textContent = "Insert Image";
      dom.inlineOptionsWrap.hidden = false;
      dom.submitBtn.querySelector(".btn-label").textContent = "Upload & Insert";
    }

    dom.statsBox.textContent = "Compressing to WebP in browser...";
    dom.submitBtn.disabled = true;
    dom.dialog.showModal();

    try {
      const info = await compressToWebP(file);
      imgState.pendingBlob = info.blob;

      cleanupPreviewUrl();
      imgState.previewObjectUrl = URL.createObjectURL(info.blob);
      const previewImg = document.createElement("img");
      previewImg.src = imgState.previewObjectUrl;
      previewImg.alt = "Selected image preview";
      dom.previewSlot.replaceChildren(previewImg);

      const savedPct =
        info.origBytes > 0
          ? Math.max(0, Math.round((1 - info.newBytes / info.origBytes) * 100))
          : 0;
      dom.statsBox.textContent =
        `Original: ${formatBytes(info.origBytes)} (${info.origWidth}x${info.origHeight}) -> ` +
        `WebP: ${formatBytes(info.newBytes)} (${info.newWidth}x${info.newHeight}) • Saved ${savedPct}%`;
      dom.submitBtn.disabled = false;
      dom.altInput.focus();
    } catch (err) {
      dom.uploadError.textContent = err.message;
      dom.uploadError.hidden = false;
    }
  }

  function buildFigureSnippet(repoRootPath, alt, caption, align, size) {
    // Chirpy's refactor-content.html automatically applies site.baseurl (/Obsqura) to /assets/... images
    const safeSrc = escapeHtmlAttr(repoRootPath);
    const safeAlt = escapeHtmlAttr(alt);
    const captionHtml = caption
      ? `<figcaption>${escapeHtmlText(caption)}</figcaption>`
      : "";
    return `\n<figure class="img-${align} img-${size}"><img src="${safeSrc}" alt="${safeAlt}" loading="lazy">${captionHtml}</figure>\n`;
  }

  async function handleUploadSubmit(event) {
    event.preventDefault();
    dom.uploadError.hidden = true;

    const alt = dom.altInput.value.trim();
    if (!alt) {
      dom.uploadError.textContent = "Alt text is required.";
      dom.uploadError.hidden = false;
      dom.altInput.focus();
      return;
    }

    if (!imgState.pendingBlob) {
      dom.uploadError.textContent = "Image is still processing.";
      dom.uploadError.hidden = false;
      return;
    }

    const spinner = dom.submitBtn.querySelector(".admin-spinner");
    dom.submitBtn.disabled = true;
    if (spinner) spinner.hidden = false;

    try {
      const dataBase64 = await blobToBase64(imgState.pendingBlob);
      const { year, month } = getTargetYearMonth();

      const res = await admin.apiFetch("/upload-image", {
        method: "POST",
        body: JSON.stringify({
          filename: imgState.pendingFilename,
          mimeType: imgState.pendingBlob.type,
          dataBase64,
          year,
          month,
        }),
      });

      if (imgState.mode === "featured") {
        admin.editor.setFeaturedImage(res.path, alt);
        admin.showToast(`Uploaded featured image to ${res.path}`, "success");
      } else {
        const ta = dom.bodyInput;
        if (typeof imgState.targetSelection === "number") {
          ta.setSelectionRange(imgState.targetSelection, imgState.targetSelection);
        }
        const snippet = buildFigureSnippet(
          res.path,
          alt,
          dom.captionInput.value.trim(),
          dom.alignSelect.value,
          dom.sizeSelect.value
        );
        admin.editor.insertAtCursor(snippet);
        admin.showToast(`Inserted image (${res.path})`, "success");
      }

      closeUploadDialog();
    } catch (err) {
      dom.uploadError.textContent = err.message;
      dom.uploadError.hidden = false;
    } finally {
      dom.submitBtn.disabled = false;
      if (spinner) spinner.hidden = true;
    }
  }

  async function openImagePicker() {
    dom.pickerGrid.innerHTML = '<p class="admin-muted">Loading uploaded images...</p>';
    dom.pickerDialog.showModal();

    try {
      const data = await admin.apiFetch("/images");
      const images = Array.isArray(data.images) ? data.images : [];
      if (!images.length) {
        dom.pickerGrid.innerHTML =
          '<p class="admin-muted">No images in /assets/images/ yet. Use Upload to add one!</p>';
        return;
      }

      dom.pickerGrid.replaceChildren(
        ...images.map((item) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "admin-picker-item";

          const img = document.createElement("img");
          img.src = resolveSiteAssetUrl(item.path);
          img.alt = item.path.split("/").pop() || "Uploaded image";
          img.loading = "lazy";

          const label = document.createElement("span");
          label.className = "admin-picker-path";
          label.textContent = item.path;

          btn.appendChild(img);
          btn.appendChild(label);
          btn.addEventListener("click", () => {
            admin.editor.setFeaturedImage(item.path, "");
            dom.pickerDialog.close();
            admin.showToast(`Selected ${item.path}`, "success");
          });
          return btn;
        })
      );
    } catch (err) {
      dom.pickerGrid.innerHTML = "";
      const p = document.createElement("p");
      p.className = "admin-alert admin-alert-error";
      p.textContent = err.message;
      dom.pickerGrid.appendChild(p);
    }
  }

  function resolveTextareaDropOffset(textarea, clientX, clientY) {
    // Best-effort caret resolution on drop; falls back to current textarea cursor
    if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(clientX, clientY);
      if (pos && pos.offsetNode === textarea && typeof pos.offset === "number") {
        return pos.offset;
      }
    }
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(clientX, clientY);
      if (range && range.startContainer === textarea) {
        return range.startOffset;
      }
    }
    return textarea.selectionStart ?? textarea.value.length;
  }

  function bindEvents() {
    // Drag & drop onto Markdown editor
    ["dragenter", "dragover"].forEach((evt) => {
      dom.dropWrap.addEventListener(evt, (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
          e.preventDefault();
          dom.dropWrap.classList.add("is-dragover");
        }
      });
    });

    ["dragleave", "drop"].forEach((evt) => {
      dom.dropWrap.addEventListener(evt, () => {
        dom.dropWrap.classList.remove("is-dragover");
      });
    });

    dom.dropWrap.addEventListener("drop", (e) => {
      const files = e.dataTransfer?.files;
      if (!files || !files.length) return;
      const imageFile = Array.from(files).find((f) => f.type.startsWith("image/"));
      if (!imageFile) return;
      e.preventDefault();
      const offset = resolveTextareaDropOffset(dom.bodyInput, e.clientX, e.clientY);
      openImageDialog(imageFile, "inline", offset);
    });

    // Clipboard image paste inside editor
    dom.bodyInput.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            openImageDialog(file, "inline", dom.bodyInput.selectionStart ?? dom.bodyInput.value.length);
            break;
          }
        }
      }
    });

    // Toolbar Insert Image button
    dom.insertImageBtn.addEventListener("click", () => {
      dom.inlineFileInput.value = "";
      dom.inlineFileInput.click();
    });
    dom.inlineFileInput.addEventListener("change", () => {
      const file = dom.inlineFileInput.files?.[0];
      if (file) {
        openImageDialog(file, "inline", dom.bodyInput.selectionStart ?? dom.bodyInput.value.length);
      }
    });

    // Featured image Upload & Pick buttons
    dom.featuredUploadBtn.addEventListener("click", () => {
      dom.featuredFileInput.value = "";
      dom.featuredFileInput.click();
    });
    dom.featuredFileInput.addEventListener("change", () => {
      const file = dom.featuredFileInput.files?.[0];
      if (file) {
        openImageDialog(file, "featured", null);
      }
    });
    dom.featuredPickBtn.addEventListener("click", openImagePicker);

    dom.form.addEventListener("submit", handleUploadSubmit);
    dom.cancelBtn.addEventListener("click", closeUploadDialog);
    dom.cancelTopBtn.addEventListener("click", closeUploadDialog);
    dom.dialog.addEventListener("close", cleanupPreviewUrl);
  }

  bindEvents();
})();
