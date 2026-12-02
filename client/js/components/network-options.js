import { api } from '../api.js';
import { esc } from '../dom.js';

/**
 * Option lists for the network forms, read from the registry rather than
 * hardcoded (VLANs used to be a fixed 10/20/30/40 list).
 */
export async function fetchVlans() {
  try {
    const list = await api.get('/admin/network/vlans');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function fetchDevices() {
  try {
    const { data } = await api.get('/admin/devices?limit=500');
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/** `<option>`s for a VLAN select. `selected` is the VLAN number (not the row id). */
export function vlanOptions(vlans, selected = null, { none = 'No VLAN', noneValue = '' } = {}) {
  const current = selected === null || selected === undefined || selected === '' ? noneValue : String(selected);
  const options = vlans.map((v) => `<option value="${v.vlanId}" ${String(v.vlanId) === current ? 'selected' : ''}>`
    + `${v.vlanId} — ${esc(v.name)}${v.subnet ? ` (${esc(v.subnet)})` : ''}</option>`).join('');
  return `<option value="${noneValue}" ${current === noneValue ? 'selected' : ''}>${esc(none)}</option>${options}`;
}

export function deviceOptions(devices, selected = null, { none = '— None —', noneValue = '' } = {}) {
  const current = selected === null || selected === undefined || selected === '' ? noneValue : String(selected);
  return `<option value="${noneValue}" ${current === noneValue ? 'selected' : ''}>${esc(none)}</option>`
    + devices.map((d) => `<option value="${d.id}" ${String(d.id) === current ? 'selected' : ''}>${esc(d.hostname)} — ${esc(d.deviceName)} (${esc(d.status)})</option>`).join('');
}
