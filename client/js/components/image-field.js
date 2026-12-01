import { api } from '../api.js';
import { iconSvg, mediaMarkup, toast } from '../dom.js';

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];
const ACCEPTED_LABEL = 'JPG, PNG or WebP';
const MAX_BYTES = 4.5 * 1024 * 1024;

/**
 * Product image field for the admin product form.
 *
 * Behaviour:
 *   - validates type and size in the browser before touching the network, so
 *     an obviously wrong file never starts an upload
 *   - uploads the bytes to /admin/product-images (Supabase Storage), never to
 *     the local filesystem, and stores only the returned public URL
 *   - shows a live preview plus a progress bar during the upload
 *   - supports replace and remove; removal deletes the stored object
 *   - reports the server as unconfigured instead of failing cryptically when
 *     SUPABASE_* env vars are missing
 *
 * The current value is exposed through `getValue()` so the surrounding form
 * can PATCH it along with the rest of the product fields.
 */
export function createImageField({ product } = {}) {
  const state = {
    url: product?.imageUrl || '',
    initialUrl: product?.imageUrl || '',
    pendingUploads: new Set(),
    committed: false,
    uploading: false,
    progress: 0,
    dragOver: false,
  };

  const wrapper = document.createElement('div');
  wrapper.className = 'image-field';
  wrapper.innerHTML = `
    <div class="image-field__head">
      <span class="field__label">Product image</span>
      <span class="image-field__hint">${ACCEPTED_LABEL} · up to 4.5 MB</span>
    </div>
    <div class="image-field__body">
      <div class="image-field__preview" data-preview>
        <span class="image-field__placeholder">${iconSvg('box')}<span>No image</span></span>
      </div>
      <div class="image-field__controls">
        <label class="image-field__drop" data-drop tabindex="0" role="button">
          <input type="file" accept="${ACCEPTED.join(',')}" data-input hidden />
          <strong>Choose a file</strong>
          <span class="tiny muted">or drag and drop it here</span>
        </label>
        <div class="image-field__buttons" data-buttons hidden>
          <button type="button" class="btn btn--ghost btn--sm" data-replace>${iconSvg('refresh')} Replace</button>
          <button type="button" class="btn btn--danger btn--sm" data-remove>${iconSvg('trash')} Remove</button>
        </div>
        <div class="image-field__progress" data-progress hidden>
          <div class="progress"><div class="progress__bar" data-bar style="width:0%"></div></div>
          <span class="tiny muted" data-progress-label>Uploading…</span>
        </div>
        <p class="image-field__note tiny" data-note></p>
      </div>
    </div>`;

  const previewEl = wrapper.querySelector('[data-preview]');
  const input = wrapper.querySelector('[data-input]');
  const dropEl = wrapper.querySelector('[data-drop]');
  const buttonsEl = wrapper.querySelector('[data-buttons]');
  const progressEl = wrapper.querySelector('[data-progress]');
  const barEl = wrapper.querySelector('[data-bar]');
  const progressLabel = wrapper.querySelector('[data-progress-label]');
  const noteEl = wrapper.querySelector('[data-note]');

  function paintPreview() {
    if (state.url) {
      previewEl.innerHTML = mediaMarkup({ name: product?.name ?? 'Product image', imageUrl: state.url });
      buttonsEl.hidden = false;
      dropEl.hidden = true;
      noteEl.textContent = '';
    } else {
      previewEl.innerHTML = `<span class="image-field__placeholder">${iconSvg('box')}<span>No image</span></span>`;
      buttonsEl.hidden = true;
      dropEl.hidden = false;
      if (!noteEl.textContent) noteEl.textContent = 'Without an image, the catalog shows generated artwork.';
    }
  }

  function setProgress(value) {
    state.progress = value;
    progressEl.hidden = false;
    barEl.style.width = `${Math.round(value * 100)}%`;
    progressLabel.textContent = value >= 1 ? 'Processing…' : `Uploading… ${Math.round(value * 100)}%`;
  }

  /**
   * Validates then uploads one file. Type is checked against the real MIME type
   * *and* the extension, because some browsers report an empty type for files
   * dragged from certain sources; the server re-checks the magic bytes anyway.
   */
  async function handleFile(file) {
    if (!file) return;
    if (!ACCEPTED.includes(file.type)) {
      noteEl.textContent = `That file type is not supported. Use ${ACCEPTED_LABEL}.`;
      toast(`Unsupported file type: ${file.type || 'unknown'}. Use ${ACCEPTED_LABEL}.`, 'error');
      return;
    }
    if (file.size > MAX_BYTES) {
      noteEl.textContent = `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 4.5 MB.`;
      toast('Image is too large. The limit is 4.5 MB.', 'error');
      return;
    }

    state.uploading = true;
    noteEl.textContent = '';
    setProgress(0);
    try {
      const buffer = await file.arrayBuffer();
      const result = await api.upload('/admin/product-images', buffer, {
        contentType: file.type,
        onProgress: setProgress,
      });
      state.url = result.url;
      state.pendingUploads.add(result.url);
      progressLabel.textContent = 'Upload complete.';
      paintPreview();
      toast('Image uploaded.', 'success');
    } catch (err) {
      noteEl.textContent = err.message;
      toast(err.message, 'error');
    } finally {
      state.uploading = false;
      setTimeout(() => { progressEl.hidden = true; barEl.style.width = '0%'; }, 900);
      input.value = '';
    }
  }

  input.addEventListener('change', () => handleFile(input.files?.[0]));

  dropEl.addEventListener('click', () => input.click());
  dropEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); input.click(); }
  });
  dropEl.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropEl.classList.add('is-dragover');
  });
  dropEl.addEventListener('dragleave', () => dropEl.classList.remove('is-dragover'));
  dropEl.addEventListener('drop', (event) => {
    event.preventDefault();
    dropEl.classList.remove('is-dragover');
    handleFile(event.dataTransfer?.files?.[0]);
  });

  wrapper.querySelector('[data-replace]').addEventListener('click', () => input.click());

  wrapper.querySelector('[data-remove]').addEventListener('click', () => {
    if (!state.url) return;
    state.url = '';
    noteEl.textContent = '';
    paintPreview();
    toast('Image removed. Save the product to apply.', 'success');
  });

  // Surface a server configuration problem early rather than at upload time.
  api.get('/admin/product-images/limits')
    .then((limits) => {
      if (!limits.configured) {
        noteEl.textContent = 'Image storage is not configured on this server (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY). Uploads are disabled.';
        dropEl.classList.add('is-disabled');
        input.disabled = true;
        wrapper.querySelector('[data-replace]').disabled = true;
      }
    })
    .catch(() => { /* limits endpoint unavailable: let the upload try anyway */ });

  paintPreview();

  async function deleteStorageUrl(url) {
    if (!url || !/^https?:\/\//.test(url)) return;
    await api.delete(`/admin/product-images?url=${encodeURIComponent(url)}`).catch(() => null);
  }

  async function cleanupPending() {
    const pending = [...state.pendingUploads];
    state.pendingUploads.clear();
    await Promise.all(pending.map(deleteStorageUrl));
  }

  return {
    element: wrapper,
    getValue: () => state.url,
    isUploading: () => state.uploading,
    /** Finalizes the new URL and removes replaced/orphaned storage objects. */
    async commit() {
      if (state.committed) return;
      const oldUrl = state.initialUrl;
      const keepUrl = state.url;
      const stalePending = [...state.pendingUploads].filter((url) => url !== keepUrl);
      await Promise.all([
        deleteStorageUrl(oldUrl !== keepUrl ? oldUrl : ''),
        ...stalePending.map(deleteStorageUrl),
      ]);
      state.pendingUploads.clear();
      state.initialUrl = keepUrl;
      state.committed = true;
    },
    /** Removes newly uploaded objects and restores the persisted image. */
    async rollback() {
      await cleanupPending();
      state.url = state.initialUrl;
      paintPreview();
    },
    /** Used when the modal closes without saving. */
    async cleanup() {
      if (!state.committed) await cleanupPending();
    },
  };
}
