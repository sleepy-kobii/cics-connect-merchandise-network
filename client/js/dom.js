/*
 * Tiny DOM helpers. Deliberately not a framework — the course requires plain
 * HTML/CSS/JS, and template strings keep each page readable.
 */

/** Escapes untrusted text before it is interpolated into innerHTML. */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Builds an element from an HTML string. */
export function h(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}

export function qs(selector, root = document) { return root.querySelector(selector); }

export function fmtMoney(amount) {
  const value = Number(amount ?? 0);
  return `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function fmtDate(iso, { withTime = false } = {}) {
  if (!iso) return '—';
  const date = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-PH', {
    month: 'short', day: 'numeric', year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
}

export function fmtRelative(iso) {
  if (!iso) return '—';
  const date = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  const diffMs = Date.now() - date.getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return fmtDate(iso);
}

export function initials(name) {
  return String(name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

export function debounce(fn, wait = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

/**
 * Merchandise artwork is rendered as a deterministic SVG tile rather than
 * bundling binary photos. It keeps the repo small and works offline.
 */
function productArtwork(name, seed = 0) {
  const palettes = [
    ['#dbeafe', '#93c5fd', '#2563eb'],
    ['#e0e7ff', '#a5b4fc', '#4f46e5'],
    ['#ccfbf1', '#5eead4', '#0d9488'],
    ['#fef3c7', '#fcd34d', '#d97706'],
    ['#ede9fe', '#c4b5fd', '#7c3aed'],
    ['#fee2e2', '#fca5a5', '#dc2626'],
  ];
  const [from, to, ink] = palettes[seed % palettes.length];
  const label = initials(name).slice(0, 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>
    </linearGradient></defs>
    <rect width="400" height="300" fill="url(#g)"/>
    <circle cx="322" cy="62" r="86" fill="${ink}" opacity="0.09"/>
    <circle cx="70" cy="252" r="66" fill="${ink}" opacity="0.07"/>
    <text x="200" y="150" text-anchor="middle" dominant-baseline="middle"
      font-family="Inter,Arial,sans-serif" font-size="86" font-weight="800"
      fill="${ink}" opacity="0.42" letter-spacing="-4">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Renders the uploaded photo when the record has one, otherwise the generated
 * SVG tile. Product records carry `imageUrl` (Supabase Storage public URL);
 * order lines carry `imageUrl` too, so the same helper works everywhere.
 */
export function mediaMarkup(item, { size = 'card' } = {}) {
  const name = item?.name ?? item?.productName ?? 'Item';
  // Stored paths are relative ('assets/products/x.svg'). Injected into a page
  // at /admin/... a bare relative src resolves to /admin/assets/... and 404s,
  // so root-anchor anything that is not already absolute or a data URI.
  const raw = item?.imageUrl || item?.image_url || '';
  const uploaded = raw && !/^(?:[a-z]+:|\/)/i.test(raw) ? `/${raw}` : raw;
  const art = productArtwork(name, (item?.id ?? name.length) + name.length);
  const src = uploaded || art;
  // Uploaded URLs are remote and can 404 once an object is deleted. Record the
  // fallback on the element and let the delegated listener below swap it in:
  // the app ships a strict CSP (script-src 'self'), so inline onerror handlers
  // are blocked and must not be used.
  const fallbackAttr = uploaded ? ` data-fallback-src="${esc(art)}"` : '';
  return `<img src="${esc(src)}" alt="${esc(name)}" loading="lazy"${fallbackAttr} />`;
}

// One delegated listener covers every image rendered by mediaMarkup, including
// ones inserted after this module loads. `error` does not bubble, so it is
// captured during the capture phase.
if (typeof document !== 'undefined') {
  document.addEventListener('error', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.dataset?.fallbackSrc && img.src !== img.dataset.fallbackSrc) {
      img.src = img.dataset.fallbackSrc;
      delete img.dataset.fallbackSrc;
    }
  }, true);
}

/* ------------------------------------------------------------------ toasts */
let toastHost = null;
function ensureToastHost() {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toast-stack';
    document.body.appendChild(toastHost);
  }
  return toastHost;
}

export function toast(message, type = 'info') {
  const host = ensureToastHost();
  const el = h(`<div class="toast toast--${type}" role="status">
    <span>${esc(message)}</span>
    <button class="toast__close" aria-label="Dismiss">×</button>
  </div>`);
  const remove = () => el.remove();
  el.querySelector('.toast__close').addEventListener('click', remove);
  host.appendChild(el);
  setTimeout(remove, type === 'error' ? 6000 : 3800);
}

/* ------------------------------------------------------------------- modal */
export function openModal({ title, subtitle, body, footer, wide = false, onClose }) {
  const backdrop = h(`<div class="modal-backdrop" role="dialog" aria-modal="true">
    <div class="modal ${wide ? 'modal--wide' : ''}">
      <div class="modal__head">
        <div>
          <h3 class="modal__title">${esc(title)}</h3>
          ${subtitle ? `<p class="modal__sub">${esc(subtitle)}</p>` : ''}
        </div>
        <button class="modal__close" aria-label="Close">×</button>
      </div>
      <div class="modal__body"></div>
      ${footer ? '<div class="modal__foot"></div>' : ''}
    </div>
  </div>`);

  const bodyEl = backdrop.querySelector('.modal__body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);

  const footEl = backdrop.querySelector('.modal__foot');
  if (footEl && footer) {
    if (typeof footer === 'string') footEl.innerHTML = footer;
    else footEl.appendChild(footer);
  }

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (event) => { if (event.key === 'Escape') close(); };

  backdrop.querySelector('.modal__close').addEventListener('click', close);
  backdrop.addEventListener('click', (event) => { if (event.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);

  document.body.appendChild(backdrop);
  backdrop.querySelector('input, select, textarea, button.btn--primary')?.focus();
  return { close, root: backdrop };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const modal = openModal({
      title,
      body: `<p class="muted" style="font-size:13px">${esc(message)}</p>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-act="ok">${esc(confirmLabel)}</button>`,
      onClose: () => { if (!settled) resolve(false); },
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', () => {
      settled = true; modal.close(); resolve(false);
    });
    modal.root.querySelector('[data-act="ok"]').addEventListener('click', () => {
      settled = true; modal.close(); resolve(true);
    });
  });
}

/* ------------------------------------------------------------------ states */
export function skeletonCards(count = 8) {
  return `<div class="product-grid">${'<div class="skeleton skeleton--card"></div>'.repeat(count)}</div>`;
}

export function skeletonKpis(count = 4) {
  return `<div class="kpi-grid">${'<div class="skeleton skeleton--kpi"></div>'.repeat(count)}</div>`;
}

export function loadingBlock(label = 'Loading…') {
  return `<div class="loading-block"><div class="spinner"></div><span>${esc(label)}</span></div>`;
}

export function emptyState({ icon = 'box', title, message, action = '' }) {
  return `<div class="empty-state">
    <div class="empty-state__icon">${iconSvg(icon)}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(message)}</p>
    ${action}
  </div>`;
}

export function errorBlock(message) {
  return `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(message)}</span></div>`;
}

/* ------------------------------------------------------------------- icons */
const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  tag: '<path d="M20.6 13.4 12 22l-9-9V4h9l8.6 8.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.6 12.4a2 2 0 0 0 2 1.6h8.2a2 2 0 0 0 2-1.6L21 7H6"/>',
  box: '<path d="m21 8-9-5-9 5v8l9 5 9-5V8Z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/>',
  store: '<path d="M3 9.5 4.5 4h15L21 9.5"/><path d="M3 9.5a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 11.5V20h14v-8.5"/><path d="M10 20v-5h4v5"/>',
  users: '<path d="M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="3.2"/><path d="M22 20v-2a4 4 0 0 0-3-3.8"/><path d="M16 3.2A4 4 0 0 1 16 11"/>',
  org: '<rect x="3" y="8" width="8" height="13" rx="1"/><rect x="13" y="3" width="8" height="18" rx="1"/><path d="M6 12h2M6 16h2M16 7h2M16 11h2M16 15h2"/>',
  activity: '<path d="M2 12h4l3 8 4-16 3 8h6"/>',
  router: '<rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 17h.01M10 17h.01M12 9V4M9 6l3-3 3 3"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>',
  network: '<rect x="9" y="2" width="6" height="5" rx="1"/><rect x="2" y="17" width="6" height="5" rx="1"/><rect x="16" y="17" width="6" height="5" rx="1"/><path d="M12 7v5M5 17v-3h14v3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18Z"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  chart: '<path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="7" rx=".5"/><rect x="13" y="7" width="3" height="11" rx=".5"/><rect x="19" y="13" width="3" height="5" rx=".5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 8a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V2a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H22a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
  bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  check: '<path d="m20 6-11 11-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  truck: '<rect x="2" y="6" width="12" height="10" rx="1"/><path d="M14 9h4l3 3v4h-7"/><circle cx="7" cy="18" r="1.6"/><circle cx="17" cy="18" r="1.6"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  receipt: '<path d="M5 3v18l2.5-1.5L10 21l2-1.5L14 21l2.5-1.5L19 21V3l-2.5 1.5L14 3l-2 1.5L10 3 7.5 4.5 5 3Z"/><path d="M9 8h6M9 12h6"/>',
  download: '<path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M15.5 3.5a2.1 2.1 0 0 1 3 3L7 18l-4 1 1-4Z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  logout: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17-5-5 5-5"/><path d="M5 12h12"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8.5 8 9 4.5-.5 8-4 8-9V6Z"/><path d="m9 12 2 2 4-4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  wifi: '<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r=".8"/>',
  // Role-selector icons. Drawn on the same 24x24 grid with the same stroke
  // weight as the rest of the set so they sit optically level with each other.
  building: '<path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M14 9h4a2 2 0 0 1 2 2v10"/><path d="M2 21h20"/><path d="M8 7h2M8 11h2M8 15h2M17 13h.01M17 17h.01"/>',
  graduation: '<path d="M22 9 12 4 2 9l10 5Z"/><path d="M6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5"/><path d="M22 9v5"/>',
};

export function iconSvg(name, cls = '', size = null) {
  const path = ICONS[name] ?? ICONS.box;
  // Emitting width/height matters: the global safety-net rule
  // `svg:not(.chart svg):not([width])` forces 16px and outranks most class
  // selectors, so an icon that needs another size must carry the attribute.
  const dims = size ? ` width="${size}" height="${size}"` : '';
  return `<svg class="${cls}"${dims} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
