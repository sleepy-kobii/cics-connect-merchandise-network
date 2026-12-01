export function money(cents) { return Number(cents ?? 0) / 100; }

/*
 * Display labels — the single source of truth for wording. Stored values are
 * never changed: `processing` is shown as "Pending" and `completed` as
 * "Collected" to match the pickup workflow (Pending → Ready for Pickup →
 * Collected). The client keeps an identical copy in client/js/labels.js.
 */
const LABELS = {
  processing: 'Pending',
  ready_for_pickup: 'Ready for Pickup',
  completed: 'Collected',
  cancelled: 'Cancelled',
};

export function statusLabelOf(status) { return LABELS[status] ?? status; }

const PRODUCT_LABELS = { active: 'Available', archived: 'Not Available' };

export function productStatusLabelOf(status) { return PRODUCT_LABELS[status] ?? status; }

/*
 * Product variant options.
 *
 * A variant is ONE option of ONE option type (Size / Color / Material / Custom),
 * stored in option_type + option_value. Rows created before those columns
 * existed only have the legacy `size` and `color` columns; for those the type
 * and value are derived so every consumer sees one shape.
 */
export const OPTION_TYPES = ['size', 'color', 'material', 'custom'];
export const OPTION_TYPE_LABELS = { size: 'Size', color: 'Color', material: 'Material', custom: 'Custom' };

export function variantOption(v) {
  if (v.option_type && v.option_value) return { type: v.option_type, value: v.option_value };
  if (v.optionType && v.optionValue) return { type: v.optionType, value: v.optionValue };
  const size = v.size ?? v.Size ?? null;
  const color = v.color ?? null;
  if (size && size !== 'One Size') return { type: 'size', value: size };
  if (color && color !== 'Default') return { type: 'color', value: color };
  return { type: 'size', value: 'One Size' };
}

/**
 * Display label for a variant.
 *   row with a real size AND a colour (legacy size × colour rows) -> "L / Navy"
 *   option-typed row                                             -> "Color: Navy", "Material: Cotton", "Size: M"
 *   the plain One Size sentinel                                  -> "One Size"
 */
export function variantLabel(v) {
  const { type, value } = variantOption(v);
  const color = v.color ?? null;
  const hasColor = Boolean(color) && color !== 'Default';
  if (type === 'size' && hasColor) return `${value} / ${color}`;
  if (type === 'size' && value === 'One Size') return 'One Size';
  return `${OPTION_TYPE_LABELS[type] ?? type}: ${value}`;
}

/**
 * Legacy `size` / `color` columns for a new variant. The option itself goes in
 * option_type/option_value; the legacy columns keep the row readable for the
 * size × colour picker of existing products. When the caller supplied the
 * other legacy dimension (e.g. { size: 'XS', color: 'Navy' }) it is kept so the
 * new row is two-dimensional like its siblings.
 */
export function legacyColumnsFor(type, value, raw = {}) {
  const other = (k, fallback) => (typeof raw[k] === 'string' && raw[k].trim() ? raw[k].trim() : fallback);
  if (type === 'size') return { size: value, color: other('color', 'Default') };
  if (type === 'color') return { size: other('size', 'One Size'), color: value };
  return { size: 'One Size', color: 'Default' };
}

/**
 * Picker groups for a product's variants, in a stable order. Each group is
 * { key, label, values }. Legacy two-dimensional products (sizes x colours)
 * keep both groups; option-typed products get one group per distinct type.
 */
export function pickerGroups(variants) {
  const groups = new Map();
  for (const v of variants) {
    const { type, value } = variantOption(v);
    if (type === 'size' && value === 'One Size') continue;
    if (!groups.has(type)) groups.set(type, { key: type, label: OPTION_TYPE_LABELS[type] ?? type, values: [] });
    const g = groups.get(type);
    if (!g.values.includes(value)) g.values.push(value);
  }
  // Legacy rows that carry a real colour alongside a real size add a colour group too.
  const colors = [...new Set(variants.map((v) => v.color).filter((c) => c && c !== 'Default'))];
  if (colors.length && !groups.has('color')) {
    groups.set('color', { key: 'color', label: OPTION_TYPE_LABELS.color, values: colors });
  }
  return [...groups.values()];
}
