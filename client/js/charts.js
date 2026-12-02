import { esc } from './dom.js';

/*
 * Small SVG chart set. A charting library would be an extra ~200 KB dependency
 * for six chart types, so these are purpose-built to match the Figma visuals.
 */

const AXIS = '#e6eaf0';
const LABEL = '#94a3b8';

function emptyChart(message = 'No data yet') {
  return `<div class="chart-empty">${esc(message)}</div>`;
}

/** Vertical bar chart. series: [{ label, value }] */
export function barChart(series, { color = '#2563eb', height = 200, formatValue = null } = {}) {
  if (!series?.length) return emptyChart();
  const width = 560;
  const pad = { top: 18, right: 8, bottom: 26, left: 8 };
  const plotH = height - pad.top - pad.bottom;
  const max = Math.max(...series.map((d) => d.value), 1);
  const slot = (width - pad.left - pad.right) / series.length;
  const barW = Math.min(34, slot * 0.5);

  const bars = series.map((d, i) => {
    const barH = Math.max(2, (d.value / max) * plotH);
    const x = pad.left + slot * i + (slot - barW) / 2;
    const y = pad.top + plotH - barH;
    return `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}"
            rx="3" fill="${color}">
        <title>${esc(d.label)}: ${esc(formatValue ? formatValue(d.value) : d.value)}</title>
      </rect>
      <text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle"
            font-size="9.5" fill="${LABEL}" font-weight="600">${esc(String(d.value))}</text>
      <text x="${(x + barW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle"
            font-size="9.5" fill="${LABEL}">${esc(d.label)}</text>`;
  }).join('');

  return `<div class="chart"><svg viewBox="0 0 ${width} ${height}" role="img">
    <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${width - pad.right}" y2="${pad.top + plotH}"
          stroke="${AXIS}" stroke-width="1"/>
    ${bars}
  </svg></div>`;
}

/** Multi-series grouped bar chart. series: [{ label, values: [n] }], categories: [str] */
export function groupedBarChart(categories, series, { colors = ['#2563eb', '#0d9488', '#7c3aed'], height = 200 } = {}) {
  if (!categories?.length) return emptyChart();
  const width = 560;
  const pad = { top: 16, right: 8, bottom: 26, left: 8 };
  const plotH = height - pad.top - pad.bottom;
  const max = Math.max(...series.flatMap((s) => s.values), 1);
  const slot = (width - pad.left - pad.right) / categories.length;
  const barW = Math.min(14, (slot * 0.6) / series.length);

  const bars = categories.map((cat, ci) => {
    const groupW = barW * series.length + 3 * (series.length - 1);
    return series.map((s, si) => {
      const value = s.values[ci] ?? 0;
      const barH = Math.max(1, (value / max) * plotH);
      const x = pad.left + slot * ci + (slot - groupW) / 2 + si * (barW + 3);
      const y = pad.top + plotH - barH;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}"
        height="${barH.toFixed(1)}" rx="2" fill="${colors[si % colors.length]}">
        <title>${esc(cat)} · ${esc(s.label)}: ${value}</title></rect>`;
    }).join('') + `<text x="${(pad.left + slot * ci + slot / 2).toFixed(1)}" y="${height - 8}"
        text-anchor="middle" font-size="9.5" fill="${LABEL}">${esc(cat)}</text>`;
  }).join('');

  const legend = `<div class="chart__legend">${series.map((s, i) => `
    <span class="chart__legend-item"><span class="chart__swatch" style="background:${colors[i % colors.length]}"></span>${esc(s.label)}</span>
  `).join('')}</div>`;

  return `${legend}<div class="chart"><svg viewBox="0 0 ${width} ${height}" role="img">
    <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${width - pad.right}" y2="${pad.top + plotH}" stroke="${AXIS}"/>
    ${bars}
  </svg></div>`;
}

/** Horizontal bar list — used for "Orders by organization" and best sellers. */
export function horizontalBars(items, { formatValue = null, max: explicitMax = null } = {}) {
  if (!items?.length) return emptyChart();
  const max = explicitMax ?? Math.max(...items.map((i) => i.value), 1);
  return `<div class="hbar-list">${items.map((item) => `
    <div class="hbar">
      <div class="hbar__top">
        <span class="hbar__label">
          ${item.color ? `<span class="chart__swatch" style="background:${item.color}"></span>` : ''}
          ${esc(item.label)}
        </span>
        <span class="hbar__value">${formatValue ? formatValue(item.value) : esc(String(item.value))}</span>
      </div>
      <div class="hbar__track">
        <div class="hbar__fill" style="width:${((item.value / max) * 100).toFixed(1)}%;background:${item.color ?? '#2563eb'}"></div>
      </div>
    </div>`).join('')}</div>`;
}

/** Donut chart. segments: [{ label, value, color }] */
export function donutChart(segments, { size = 150, thickness = 20, centerLabel = '', centerValue = '' } = {}) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  if (!total) return emptyChart();

  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  const arcs = segments.map((segment) => {
    const length = (segment.value / total) * circumference;
    const dash = `<circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none"
      stroke="${segment.color}" stroke-width="${thickness}"
      stroke-dasharray="${length} ${circumference - length}"
      stroke-dashoffset="${-offset}" transform="rotate(-90 ${size / 2} ${size / 2})">
      <title>${esc(segment.label)}: ${esc(segment.value)}</title></circle>`;
    offset += length;
    return dash;
  }).join('');

  return `<div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap">
    <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" style="flex-shrink:0">
      <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="#eef2f7" stroke-width="${thickness}"/>
      ${arcs}
      ${centerValue ? `<text x="${size / 2}" y="${size / 2 - 2}" text-anchor="middle" font-size="22"
        font-weight="700" fill="#0b1220">${esc(String(centerValue))}</text>` : ''}
      ${centerLabel ? `<text x="${size / 2}" y="${size / 2 + 15}" text-anchor="middle" font-size="9.5"
        fill="#94a3b8">${esc(centerLabel)}</text>` : ''}
    </svg>
    <div class="donut-legend" style="flex:1;min-width:130px">
      ${segments.map((s) => `<div class="donut-legend__row">
        <span class="chart__swatch" style="background:${s.color}"></span>
        <span>${esc(s.label)}</span>
        <span>${esc(s.value)}</span>
      </div>`).join('')}
    </div>
  </div>`;
}

