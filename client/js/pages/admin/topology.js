import { api } from '../../api.js';
import { esc, iconSvg, errorBlock, loadingBlock, toast, openModal, confirmDialog } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { navigate } from '../../router.js';
import { fetchDevices, deviceOptions } from '../../components/network-options.js';

const TYPE_LABEL = {
  router: 'Router', switch: 'Switch', access_point: 'Access point',
  firewall: 'Firewall', server: 'Server',
};

const STATUS_COLOR = {
  online: 'var(--green-600)',
  offline: 'var(--red-600)',
  maintenance: 'var(--amber-600)',
};

/**
 * Network topology.
 *
 * The tree is plain nested flexbox, but the connectors are *not* CSS pseudo
 * elements. Each parent→child link is drawn as an SVG path computed from the
 * measured rectangles of the two nodes, so a line can never drift away from the
 * boxes it joins — whatever the node widths, however deep the tree, and at any
 * zoom level. Lines are redrawn when the tree resizes.
 *
 * Zoom and pan are supported because a real topology does not fit a laptop
 * screen: wheel/pinch to zoom, drag to pan, and a Fit button that resets the
 * scale so the whole map is visible.
 */
function buildTree(nodes, links) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const childrenOf = new Map();
  const hasParent = new Set();

  for (const link of links) {
    // Guard against an uplink row pointing at a device that no longer exists.
    if (!byId.has(link.parent) || !byId.has(link.child)) continue;
    if (!childrenOf.has(link.parent)) childrenOf.set(link.parent, []);
    childrenOf.get(link.parent).push(link.child);
    hasParent.add(link.child);
  }

  const nodeMarkup = (node) => `
    <div class="topo-node topo-node--${node.status}" data-node-id="${node.id}" role="link" tabindex="0"
         title="${esc(node.hostname)} · ${esc(node.label ?? '')} · ${esc(node.location ?? '')} — open device details">
      <span class="topo-node__dot" style="background:${STATUS_COLOR[node.status] ?? 'var(--text-400)'}"></span>
      <span class="topo-node__text">
        <span class="topo-node__name">${esc(node.hostname)}</span>
        <span class="topo-node__type">${esc(TYPE_LABEL[node.type] ?? node.type)}</span>
      </span>
    </div>`;

  function branch(nodeId, depth = 0) {
    const node = byId.get(nodeId);
    if (!node || depth > 6) return '';
    const children = (childrenOf.get(nodeId) ?? []).filter((id) => byId.has(id));
    return `<div class="topo-branch">
      ${nodeMarkup(node)}
      ${children.length ? `<div class="topo-children">
        ${children.map((id) => branch(id, depth + 1)).join('')}
      </div>` : ''}
    </div>`;
  }

  const roots = nodes.filter((n) => !hasParent.has(n.id));
  // A device with no uplink and no children is *unlinked*, not a second root.
  // Drawing it inside the tree would stack it under an unrelated node and read
  // as a parent-child relationship that does not exist in the data.
  const unlinked = roots.filter((n) => !(childrenOf.get(n.id) ?? []).length);
  const realRoots = roots.filter((n) => (childrenOf.get(n.id) ?? []).length);

  // If nothing is linked at all, show the devices as one flat row rather than a
  // column of 15 disconnected boxes.
  const displayRoots = realRoots.length ? realRoots : [];

  const unlinkedBlock = unlinked.length ? `
    <div class="topo-orphans">
      <div class="topo-orphans__title">
        Unlinked devices
        <span class="topo-orphans__count">${unlinked.length}</span>
      </div>
      <p class="topo-orphans__note">These devices have no uplink record, so they cannot be placed in the hierarchy.</p>
      <div class="topo-orphans__row">${unlinked.sort((a, b) => a.hostname.localeCompare(b.hostname)).map(nodeMarkup).join('')}</div>
    </div>` : '';

  if (!displayRoots.length) {
    // No hierarchy to draw; every device goes in the unlinked row.
    return { tree: '', orphans: unlinkedBlock, hasTree: false };
  }

  return {
    tree: `<div class="topo-tree">${displayRoots.map((r) => branch(r.id)).join('')}</div>`,
    orphans: unlinkedBlock,
    hasTree: true,
  };
}

export async function adminTopologyPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Network topology</h1>
        <p class="page-head__sub">Logical view of core infrastructure and connected CICS devices.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="refresh-topology">${iconSvg('refresh')} Refresh</button>
        <button class="btn btn--primary" id="manage-links">${iconSvg('network')} Manage connections</button>
      </div>
    </div>
    <div id="topo-body">${loadingBlock('Building topology…')}</div>
  `, 'Network topology');
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('#topo-body');

  // View transform: translate then uniform scale, origin at the top-left.
  const view = { scale: 1, x: 0, y: 0, fitted: true };
  let stage = null;
  let tree = null;
  let svg = null;
  let resizeObserver = null;

  /**
   * Keeps the map from being dragged out of sight.
   *
   * The stage may be larger than the viewport (that is the point of panning),
   * but it must never be panned so far that it disappears: at least a slice of
   * it stays on screen in each axis. When the stage is smaller than the
   * viewport it is kept fully inside instead.
   */
  function clampPan() {
    if (!stage) return;
    const viewport = stage.parentElement;
    if (!viewport) return;
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const sw = (tree?.scrollWidth ?? 0) * view.scale;
    const sh = (tree?.scrollHeight ?? 0) * view.scale;
    if (!sw || !sh) return;

    const margin = 80; // how much of the map must stay visible
    view.x = sw <= vw
      ? Math.min(Math.max(view.x, 0), vw - sw)
      : Math.min(Math.max(view.x, vw - sw - margin), margin);
    view.y = sh <= vh
      ? Math.min(Math.max(view.y, 0), vh - sh)
      : Math.min(Math.max(view.y, vh - sh - margin), margin);
  }

  function applyTransform() {
    if (!stage) return;
    clampPan();
    stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    const label = document.getElementById('topo-zoom-label');
    if (label) label.textContent = `${Math.round(view.scale * 100)}%`;
  }

  /**
   * Draws every parent→child connector from live geometry.
   *
   * Coordinates are taken in the stage's own (unscaled) space: the stage's
   * bounding rect already includes the pan and the scale, so dividing the
   * difference by the scale converts back to layout units — the units the SVG
   * inside the stage uses.
   */
  function drawLinks(links) {
    if (!stage || !svg || !tree) return;
    const stageRect = stage.getBoundingClientRect();
    const scale = view.scale || 1;

    const box = (id) => {
      const el = tree.querySelector(`[data-node-id="${id}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const left = (r.left - stageRect.left) / scale;
      const top = (r.top - stageRect.top) / scale;
      return {
        left,
        top,
        right: left + r.width / scale,
        bottom: top + r.height / scale,
        cx: left + r.width / scale / 2,
      };
    };

    // The SVG must cover the whole tree at layout scale.
    const width = tree.scrollWidth;
    const height = tree.scrollHeight;
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const paths = [];
    for (const link of links) {
      const parent = box(link.parent);
      const child = box(link.child);
      if (!parent || !child) continue;

      // Straight down, across, then down into the child: an elbow that always
      // meets both boxes exactly at their edges.
      const startY = parent.bottom;
      const endY = child.top;
      const midY = startY + (endY - startY) / 2;
      const endX = child.cx;

      // A single-child chain reads better as one straight drop.
      const d = Math.abs(parent.cx - endX) < 0.75
        ? `M ${parent.cx} ${startY} L ${endX} ${endY}`
        : `M ${parent.cx} ${startY} L ${parent.cx} ${midY} L ${endX} ${midY} L ${endX} ${endY}`;

      paths.push(`<path d="${d}" class="topo-link" />`);
    }

    svg.innerHTML = paths.join('');
  }

  function fitToScreen() {
    if (!stage || !tree) return;
    const viewport = stage.parentElement;
    if (!viewport) return;
    const treeWidth = tree.scrollWidth;
    const treeHeight = tree.scrollHeight;
    if (!treeWidth || !treeHeight) return;

    const pad = 28;
    const availableWidth = viewport.clientWidth - pad * 2;
    // The viewport has a max height; never scale below a legible floor, and let
    // the user pan when the map is genuinely too big.
    const availableHeight = Math.max(320, viewport.clientHeight - pad * 2);
    const scale = Math.min(availableWidth / treeWidth, availableHeight / treeHeight, 1);
    view.scale = Math.max(0.45, scale);
    view.x = Math.max(pad, (viewport.clientWidth - treeWidth * view.scale) / 2);
    view.y = pad;
    view.fitted = true;
    stage.style.width = `${treeWidth}px`;
    stage.style.height = `${treeHeight}px`;
    applyTransform();
    drawLinks(currentLinks);
  }

  let currentLinks = [];

  function zoomBy(factor, originX, originY) {
    if (!stage) return;
    const viewport = stage.parentElement;
    const next = Math.min(2.5, Math.max(0.35, view.scale * factor));
    const rect = viewport.getBoundingClientRect();
    const ox = originX ?? rect.width / 2;
    const oy = originY ?? rect.height / 2;
    // Keep the point under the cursor fixed while scaling.
    view.x = ox - (ox - view.x) * (next / view.scale);
    view.y = oy - (oy - view.y) * (next / view.scale);
    view.scale = next;
    view.fitted = false;
    applyTransform();
    drawLinks(currentLinks);
  }

  function wireInteractions(viewport) {
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    viewport.addEventListener('wheel', (event) => {
      // Only treat the wheel as zoom when the pointer is over the map.
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });

    viewport.addEventListener('pointerdown', (event) => {
      if (event.target.closest('.topo-node')) return;
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('is-panning');
    });
    viewport.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      view.x += event.clientX - lastX;
      view.y += event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      view.fitted = false;
      applyTransform();
    });
    const endDrag = (event) => {
      if (!dragging) return;
      dragging = false;
      viewport.classList.remove('is-panning');
      try { viewport.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    };
    viewport.addEventListener('pointerup', endDrag);
    viewport.addEventListener('pointercancel', endDrag);

    // Touch pinch zoom, kept separate from the pointer handlers above.
    let pinchStart = null;
    viewport.addEventListener('touchstart', (event) => {
      if (event.touches.length === 2) {
        const [a, b] = event.touches;
        pinchStart = { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), scale: view.scale };
      }
    }, { passive: true });
    viewport.addEventListener('touchmove', (event) => {
      if (event.touches.length !== 2 || !pinchStart) return;
      event.preventDefault();
      const [a, b] = event.touches;
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinchStart.distance > 0) zoomBy(distance / pinchStart.distance, undefined, undefined);
      pinchStart = { distance, scale: view.scale };
    }, { passive: false });
    viewport.addEventListener('touchend', () => { pinchStart = null; }, { passive: true });
  }

  async function load() {
    try {
      const { nodes, links } = await api.get('/admin/network/topology');
      currentLinks = links;

      const counts = { online: 0, offline: 0, maintenance: 0 };
      for (const node of nodes) counts[node.status] = (counts[node.status] ?? 0) + 1;

      const built = buildTree(nodes, links);

      body.innerHTML = `
        <div class="card" style="margin-bottom:14px"><div class="card__body"
          style="display:flex;gap:18px;flex-wrap:wrap;align-items:center">
          <div class="topo-status-legend">
            <span><span class="topo-legend-dot" style="background:var(--green-600)"></span>Online — ${counts.online}</span>
            <span><span class="topo-legend-dot" style="background:var(--red-600)"></span>Offline — ${counts.offline}</span>
            <span><span class="topo-legend-dot" style="background:var(--amber-600)"></span>Maintenance — ${counts.maintenance}</span>
          </div>
          <span class="badge badge--blue ml-auto">${nodes.length} devices · ${links.length} links</span>
        </div></div>

        <div class="card">
          <div class="card__head topo-card-head">
            <div><div class="card__title">Topology map</div>
              <div class="card__sub">Hierarchy derived from uplink records · drag to pan, scroll to zoom</div></div>
            ${built?.hasTree ? `<div class="topo-zoom">
              <button class="topo-zoom__btn" data-zoom="out" aria-label="Zoom out" title="Zoom out">−</button>
              <span class="topo-zoom__value" id="topo-zoom-label">100%</span>
              <button class="topo-zoom__btn" data-zoom="in" aria-label="Zoom in" title="Zoom in">+</button>
              <button class="btn btn--ghost btn--xs" data-zoom="fit">Fit to screen</button>
            </div>` : ''}
          </div>
          <div class="card__body" style="padding:0">
            ${built?.hasTree
              ? `<div class="topo-viewport" id="topo-viewport">
                   <div class="topo-stage" id="topo-stage">
                     <svg class="topo-links" aria-hidden="true"></svg>
                     ${built.tree}
                   </div>
                 </div>`
              : ''}
            ${built?.orphans ?? ''}
          </div>
        </div>

        <p class="tiny muted" style="margin-top:12px">
          ${counts.offline > 0
            ? `${counts.offline} device${counts.offline === 1 ? '' : 's'} currently offline. Devices marked red may be causing downstream disconnections.`
            : nodes.length ? 'All devices are reachable. No upstream failures detected.'
              : 'No network devices have been registered yet.'}
        </p>`;

      if (!built?.hasTree) return;

      const viewport = body.querySelector('#topo-viewport');
      stage = body.querySelector('#topo-stage');
      tree = stage.querySelector('.topo-tree');
      svg = stage.querySelector('.topo-links');

      wireInteractions(viewport);

      body.querySelectorAll('[data-zoom]').forEach((button) => {
        button.addEventListener('click', () => {
          const action = button.dataset.zoom;
          if (action === 'in') zoomBy(1.2);
          else if (action === 'out') zoomBy(1 / 1.2);
          else fitToScreen();
        });
      });

      // Measure after layout has settled, then whenever the tree changes size.
      requestAnimationFrame(() => {
        fitToScreen();
        if (resizeObserver) resizeObserver.disconnect();
        resizeObserver = new ResizeObserver(() => drawLinks(currentLinks));
        resizeObserver.observe(tree);
      });
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
  }

  outlet.querySelector('#refresh-topology').addEventListener('click', () => {
    toast('Topology refreshed.');
    load();
  });

  // Nodes open the device page. Panning never starts on a node (see
  // wireInteractions), so a click on a node is always a navigation.
  body.addEventListener('click', (event) => {
    const node = event.target.closest('[data-node-id]');
    if (!node) return;
    navigate(`/admin/network/devices/${node.dataset.nodeId}`);
  });
  body.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const node = event.target.closest('[data-node-id]');
    if (!node) return;
    event.preventDefault();
    navigate(`/admin/network/devices/${node.dataset.nodeId}`);
  });

  /**
   * Uplink records behind the map. Every link is manual — nothing is
   * discovered — and a device has at most one uplink, so the editor offers
   * "add / repoint / remove" rather than free-form edges.
   */
  outlet.querySelector('#manage-links').addEventListener('click', async () => {
    const [devices, links] = await Promise.all([fetchDevices(), api.get('/admin/network/links')]);
    const hostnames = Object.fromEntries(devices.map((d) => [d.id, d.hostname]));
    const hostname = (id) => hostnames[id] ?? `#${id}`;
    const modal = openModal({
      title: 'Manage connections',
      subtitle: 'Each device has one uplink. Connections are manual records; nothing is auto-discovered.',
      wide: true,
      body: `<div id="links-editor">
        <table class="table" style="font-size:12.5px">
          <thead><tr><th>Uplink (parent)</th><th>Connected device (child)</th><th>Source</th><th></th></tr></thead>
          <tbody>
            ${links.map((l) => `<tr data-link="${l.id}" data-child-name="${esc(l.childHostname ?? hostname(l.child))}">
              <td><select class="select" data-link-parent aria-label="Uplink for ${esc(hostname(l.child))}">${deviceOptions(devices, l.parent, { none: '— none —' })}</select></td>
              <td class="table__strong">${esc(hostname(l.child))}</td>
              <td class="tiny muted">${l.source === 'discovered' ? 'discovered' : 'manual'}</td>
              <td><button type="button" class="btn btn--danger btn--xs" data-link-remove="${l.id}" aria-label="Remove connection">✕</button></td>
            </tr>`).join('') || '<tr><td colspan="4" class="muted">No connections yet. Add the first one below.</td></tr>'}
          </tbody>
        </table>
        <div class="form-row" style="margin-top:14px">
          <div class="field"><label class="field__label">Connected device (child)</label>
            <select class="select" id="new-link-child">${deviceOptions(devices, '', { none: '— select device —', noneValue: '' })}</select></div>
          <div class="field"><label class="field__label">Uplink (parent)</label>
            <select class="select" id="new-link-parent">${deviceOptions(devices, '', { none: '— select uplink —', noneValue: '' })}</select></div>
        </div>
        <div id="links-alert"></div>
      </div>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Close</button>
               <button class="btn btn--primary" id="add-link">${iconSvg('plus')} Add connection</button>`,
    });
    const alertEl = modal.root.querySelector('#links-alert');
    const fail = (err) => { alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`; };
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', () => { modal.close(); load(); });
    modal.root.querySelector('#add-link').addEventListener('click', async () => {
      const child = modal.root.querySelector('#new-link-child').value;
      const parent = modal.root.querySelector('#new-link-parent').value;
      if (!child || !parent) { fail(new Error('Choose both the connected device and its uplink.')); return; }
      try {
        await api.post('/admin/network/links', { parentDeviceId: Number(parent), childDeviceId: Number(child), source: 'manual' });
        toast('Connection added.', 'success');
        modal.close();
        load();
        outlet.querySelector('#manage-links').click();
      } catch (err) { fail(err); }
    });
    modal.root.querySelectorAll('[data-link-remove]').forEach((button) => button.addEventListener('click', async () => {
      const row = button.closest('[data-link]');
      if (!(await confirmDialog({ title: 'Remove connection?', message: `${row.dataset.childName} will appear as unlinked in the topology.`, confirmLabel: 'Remove', danger: true }))) return;
      try { await api.delete(`/admin/network/links/${button.dataset.linkRemove}`); row.remove(); toast('Connection removed.', 'success'); } catch (err) { fail(err); }
    }));
    modal.root.querySelectorAll('[data-link-parent]').forEach((select) => select.addEventListener('change', async () => {
      const row = select.closest('[data-link]');
      try {
        await api.patch(`/admin/network/links/${row.dataset.link}`, { parentDeviceId: Number(select.value) });
        toast('Uplink updated.', 'success');
      } catch (err) { fail(err); load(); }
    }));
  });

  await load();
}
