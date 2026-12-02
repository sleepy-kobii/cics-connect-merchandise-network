import { api } from '../../api.js';
import { esc, iconSvg, errorBlock, emptyState, toast, openModal, confirmDialog } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

/*
 * Pickup location administration.
 *
 * Locations are loaded from the database (never hardcoded), can be created and
 * edited, and are activated / deactivated rather than deleted — orders keep
 * referencing them. A location that lists time slots requires students to book a
 * date and slot at checkout; the rules (lead time, booking window, per-slot
 * capacity) are enforced by the server.
 */
export async function adminPickupPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Pickup locations</h1>
        <p class="page-head__sub">Where students collect orders. Deactivate a location to hide it from checkout; existing orders keep their details.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--primary" id="add-location">${iconSvg('plus')} Add location</button>
      </div>
    </div>
    <div id="pickup-body"><div class="loading-block"><div class="spinner"></div><span>Loading…</span></div></div>`);
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('#pickup-body');
  let locations = [];

  async function load() {
    try {
      locations = await api.get('/admin/pickup-locations');
      render();
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
  }

  function render() {
    if (!locations.length) {
      body.innerHTML = emptyState({
        icon: 'pin',
        title: 'No pickup locations yet',
        message: 'Add the desk or office where students collect their orders. Checkout stays unavailable until at least one location is active.',
      });
    } else {
      body.innerHTML = `
      <div class="card"><div class="table-wrap"><table class="table" id="pickup-table">
        <thead><tr>
          <th>Location</th><th>Building / room</th><th>Open hours</th><th>Pickup schedule</th><th>Orders</th><th>Status</th><th></th>
        </tr></thead>
        <tbody>
          ${locations.map((l) => `
            <tr>
              <td><div class="table__strong">${esc(l.name)}</div>
                  ${l.instructions ? `<div class="tiny muted" style="white-space:normal;max-width:260px">${esc(l.instructions)}</div>` : ''}</td>
              <td>${esc([l.building, l.room].filter(Boolean).join(' · ') || '—')}</td>
              <td>${esc(l.openHours || '—')}</td>
              <td>${l.schedulingEnabled
                ? `<span class="badge badge--blue">${l.timeSlots.length} slot${l.timeSlots.length === 1 ? '' : 's'}</span>
                   <div class="tiny muted">${esc(l.timeSlots.join(', '))}</div>
                   <div class="tiny muted">${l.leadDays}-day lead · up to ${l.maxAdvanceDays} days ahead · ${l.slotCapacity > 0 ? `${l.slotCapacity} per slot` : 'no cap'}</div>`
                : '<span class="badge badge--gray">No booking</span><div class="tiny muted">Any time during open hours</div>'}</td>
              <td>${l.orderCount ?? 0}</td>
              <td><span class="badge ${l.status === 'active' ? 'badge--green' : 'badge--gray'}">${l.status === 'active' ? 'Active' : 'Inactive'}</span></td>
              <td><div class="table__actions">
                <button class="btn btn--ghost btn--xs" data-edit="${l.id}">${iconSvg('edit')} Edit</button>
                <button class="btn ${l.status === 'active' ? 'btn--danger' : 'btn--primary'} btn--xs" data-toggle="${l.id}">
                  ${l.status === 'active' ? 'Deactivate' : 'Activate'}</button>
              </div></td>
            </tr>`).join('')}
        </tbody>
      </table></div></div>`;
    }

    body.querySelectorAll('[data-edit]').forEach((button) => {
      button.addEventListener('click', () => openForm(locations.find((l) => l.id === Number(button.dataset.edit)), load));
    });
    body.querySelectorAll('[data-toggle]').forEach((button) => {
      button.addEventListener('click', async () => {
        const location = locations.find((l) => l.id === Number(button.dataset.toggle));
        const deactivating = location.status === 'active';
        if (deactivating) {
          const ok = await confirmDialog({
            title: `Deactivate ${location.name}?`,
            message: 'Students will no longer be able to choose this location at checkout. Existing orders are not affected and you can activate it again later.',
            confirmLabel: 'Deactivate', danger: true,
          });
          if (!ok) return;
        }
        try {
          await api.patch(`/admin/pickup-locations/${location.id}`, { status: deactivating ? 'inactive' : 'active' });
          toast(`${location.name} ${deactivating ? 'deactivated' : 'activated'}.`, 'success');
          load();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  outlet.querySelector('#add-location').addEventListener('click', () => openForm(null, load));

  function openForm(location, reload) {
    const isEdit = Boolean(location);
    const modal = openModal({
      title: isEdit ? `Edit ${location.name}` : 'Add pickup location',
      subtitle: isEdit ? undefined : 'Students see the name, building/room, open hours and instructions on the checkout cards.',
      wide: true,
      body: `<form id="loc-form">
        <div class="form-row">
          <div class="field"><label class="field__label">Location name <span style="color:var(--red-600)">*</span></label>
            <input class="input" id="l-name" value="${esc(location?.name ?? '')}" placeholder="e.g. JPCS Office" required maxlength="80" />
            <span class="field__error hidden" data-error="name"></span></div>
          <div class="field"><label class="field__label">Status</label>
            <select class="select" id="l-status">
              <option value="active" ${!location || location.status === 'active' ? 'selected' : ''}>Active — offered at checkout</option>
              <option value="inactive" ${location?.status === 'inactive' ? 'selected' : ''}>Inactive — hidden from checkout</option>
            </select></div>
        </div>
        <div class="form-row">
          <div class="field"><label class="field__label">Building</label>
            <input class="input" id="l-building" value="${esc(location?.building ?? '')}" placeholder="e.g. CICS Building" maxlength="80" /></div>
          <div class="field"><label class="field__label">Room / counter</label>
            <input class="input" id="l-room" value="${esc(location?.room ?? '')}" placeholder="e.g. Room 204" maxlength="40" /></div>
        </div>
        <div class="field"><label class="field__label">Open hours</label>
          <input class="input" id="l-hours" value="${esc(location?.openHours ?? '')}" placeholder="e.g. Mon-Fri, 8:00 AM - 5:00 PM" maxlength="80" /></div>
        <div class="field"><label class="field__label">Pickup instructions</label>
          <textarea class="input" id="l-instructions" rows="2" maxlength="500"
            placeholder="e.g. Show your student ID and order code at the counter. Bring exact amount."
            style="min-height:64px;resize:vertical">${esc(location?.instructions ?? '')}</textarea>
          <span class="field__hint">Shown on the checkout card with this location.</span></div>

        <div class="card" style="margin:4px 0 12px;box-shadow:none;background:var(--bg-subtle)"><div class="card__body">
          <div class="card__title" style="font-size:13px;margin-bottom:8px">Pickup schedule (optional)</div>
          <div class="field"><label class="field__label">Time slots</label>
            <textarea class="input" id="l-slots" rows="3"
              placeholder="One per line, 24-hour format — e.g.&#10;09:00-10:00&#10;10:00-11:00&#10;13:00-14:00"
              style="min-height:70px;resize:vertical;font-family:ui-monospace,monospace">${esc((location?.timeSlots ?? []).join('\n'))}</textarea>
            <span class="field__hint">Leave empty to let students pick up any time during open hours. When set, a pickup date and slot become required at checkout.</span>
            <span class="field__error hidden" data-error="timeSlots"></span></div>
          <div class="form-row">
            <div class="field"><label class="field__label">Lead time (days)</label>
              <input class="input" id="l-lead" type="number" min="0" max="60" value="${location?.leadDays ?? 0}" />
              <span class="field__hint">Earliest bookable date is today + N days.</span></div>
            <div class="field"><label class="field__label">Book up to (days ahead)</label>
              <input class="input" id="l-advance" type="number" min="1" max="120" value="${location?.maxAdvanceDays ?? 14}" /></div>
            <div class="field"><label class="field__label">Orders per slot</label>
              <input class="input" id="l-capacity" type="number" min="0" max="500" value="${location?.slotCapacity ?? 0}" />
              <span class="field__hint">0 = no limit. A full slot is shown as unavailable.</span></div>
          </div>
        </div></div>
        <div id="loc-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">${isEdit ? 'Save changes' : 'Create location'}</button>`,
    });

    const root = modal.root;
    const setError = (key, message) => {
      const holder = root.querySelector(`[data-error="${key}"]`);
      if (!holder) return;
      holder.textContent = message ?? '';
      holder.classList.toggle('hidden', !message);
    };

    root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      root.querySelectorAll('[data-error]').forEach((el) => { el.textContent = ''; el.classList.add('hidden'); });
      root.querySelector('#loc-alert').innerHTML = '';
      const payload = {
        name: root.querySelector('#l-name').value.trim(),
        status: root.querySelector('#l-status').value,
        building: root.querySelector('#l-building').value.trim(),
        room: root.querySelector('#l-room').value.trim(),
        openHours: root.querySelector('#l-hours').value.trim(),
        instructions: root.querySelector('#l-instructions').value.trim(),
        timeSlots: root.querySelector('#l-slots').value.trim(),
        leadDays: Number(root.querySelector('#l-lead').value || 0),
        maxAdvanceDays: Number(root.querySelector('#l-advance').value || 14),
        slotCapacity: Number(root.querySelector('#l-capacity').value || 0),
      };
      if (!payload.name) { setError('name', 'Location name is required.'); root.querySelector('#l-name').focus(); return; }

      button.disabled = true;
      try {
        if (isEdit) await api.patch(`/admin/pickup-locations/${location.id}`, payload);
        else await api.post('/admin/pickup-locations', payload);
        toast(isEdit ? 'Pickup location updated.' : 'Pickup location created.', 'success');
        modal.close();
        reload();
      } catch (err) {
        if (err.fields) for (const [key, message] of Object.entries(err.fields)) setError(key, message);
        root.querySelector('#loc-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  load();
}
