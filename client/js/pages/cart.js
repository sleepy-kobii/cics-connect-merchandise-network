import { api, auth } from '../api.js';
import { esc, fmtMoney, iconSvg, loadingBlock, errorBlock, emptyState, mediaMarkup, toast } from '../dom.js';
import { studentLayout, wireLayoutEvents, refreshCartBadge } from '../layouts.js';
import { navigate } from '../router.js';
import { renderRecommended } from '../components/recommended.js';

const RECOMMENDED_CARD = `
  <div class="card" style="margin-top:16px">
    <div class="card__head"><div>
      <div class="card__title">Recommended merchandise</div>
      <div class="card__sub">Available items from each CICS organization. Add more before you place your order — each organization becomes its own order.</div>
    </div></div>
    <div class="card__body" id="recommended"></div>
  </div>`;

function stepsMarkup(active) {
  const steps = [
    { key: 'cart', label: 'Cart' },
    { key: 'details', label: 'Details' },
    { key: 'confirmation', label: 'Confirmation' },
  ];
  const activeIndex = steps.findIndex((s) => s.key === active);
  return `<div class="steps">
    ${steps.map((step, index) => `
      <div class="step ${index < activeIndex ? 'is-done' : index === activeIndex ? 'is-active' : ''}">
        <span class="step__num">${index < activeIndex ? '✓' : index + 1}</span>
        <span>${step.label}</span>
      </div>
      ${index < steps.length - 1 ? '<span class="step__line"></span>' : ''}`).join('')}
  </div>`;
}

export async function cartPage({ outlet }) {
  outlet.innerHTML = studentLayout(`
    <div class="container" style="padding:22px 24px 48px;">
      ${stepsMarkup('cart')}
      <div id="cart-body">${loadingBlock('Loading your cart…')}</div>
    </div>`);
  wireLayoutEvents(outlet);

  const body = outlet.querySelector('#cart-body');
  const user = auth.user;
  let cart = null;
  let locations = [];
  let stage = 'cart';

  async function load() {
    try {
      [cart, locations] = await Promise.all([api.get('/cart'), api.get('/pickup-locations')]);
      refreshCartBadge(outlet);
      render();
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
  }

  function render() {
    if (!cart.items.length && stage === 'cart') {
      body.innerHTML = emptyState({
        icon: 'cart',
        title: 'Your cart is empty',
        message: 'Browse the merchandise catalog and add items from INTESS, ACCESS, JPCS, or the Student Council.',
        action: '<a class="btn btn--primary" href="/catalog" data-link>Browse catalog</a>',
      });
      return;
    }

    if (stage === 'cart') renderCartStage();
    else renderDetailsStage();
  }

  function renderCartStage() {
    body.innerHTML = `
      <div class="cart-layout">
        <div>
          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__title">Shopping cart</div>
                <div class="card__sub">${cart.itemCount} item${cart.itemCount === 1 ? '' : 's'}</div>
              </div>
            </div>
            <div class="card__body" style="padding-top:0;padding-bottom:8px">
              ${cart.items.map((item) => `
                <div class="cart-item" data-item="${item.id}">
                  <div class="cart-item__media">${mediaMarkup(item)}</div>
                  <div class="cart-item__info">
                    <div class="cart-item__name">${esc(item.name)}</div>
                    <div class="cart-item__variant">${esc(item.variantLabel)} · ${esc(item.organization.code)}</div>
                    <div class="cart-item__controls">
                      <div class="qty-stepper">
                        <button data-cart-qty="-1" ${item.quantity <= 1 ? 'disabled' : ''} aria-label="Decrease">−</button>
                        <span class="qty-stepper__value">${item.quantity}</span>
                        <button data-cart-qty="1" ${item.quantity >= item.stock ? 'disabled' : ''} aria-label="Increase">+</button>
                      </div>
                      <button class="cart-remove" data-remove>Remove</button>
                    </div>
                  </div>
                  <div class="cart-item__right">
                    <span class="cart-item__price">${fmtMoney(item.lineTotal)}</span>
                    <span class="tiny muted">${fmtMoney(item.unitPrice)} each</span>
                  </div>
                </div>`).join('')}
            </div>
            <div class="pagination" style="justify-content:space-between">
              <a class="link-btn" href="/catalog" data-link>← Continue shopping</a>
              <span class="strong">Subtotal ${fmtMoney(cart.subtotal)}</span>
            </div>
          </div>
          ${RECOMMENDED_CARD}
        </div>

        <aside>
          <div class="card"><div class="card__head"><div class="card__title">Order summary</div></div>
            <div class="card__body">
              <div class="summary-list">
                <div class="summary-row"><span>Items (${cart.itemCount})</span><span>${fmtMoney(cart.subtotal)}</span></div>
                <div class="summary-row"><span>Discount</span><span>${cart.discount ? `− ${fmtMoney(cart.discount)}` : '₱0'}</span></div>
                <div class="summary-row"><span>Pickup</span><span class="summary-row--free">Free</span></div>
                <div class="summary-row summary-row--total"><span>Total</span><span>${fmtMoney(cart.total)}</span></div>
              </div>
              <button class="btn btn--primary btn--block" id="continue-order" style="margin-top:16px">
                Continue Order
              </button>
              <p class="tiny muted center" style="margin-top:10px">Pay at pickup — cash accepted at the counter.</p>
            </div>
          </div>
        </aside>
      </div>`;

    wireCartStage();
    renderRecommended(body.querySelector('#recommended'), { onAdded: refreshAfterAdd });
  }

  /**
   * After a recommended item is added: refresh the cart and totals. The cart
   * stage is re-rendered wholesale; the details stage is updated in place so
   * the contact form the student may have filled in is not lost.
   */
  async function refreshAfterAdd() {
    try {
      cart = await api.get('/cart');
      refreshCartBadge(outlet);
      if (stage === 'cart') { render(); return; }
      const list = body.querySelector('#summary-list');
      if (list) list.innerHTML = summaryRowsMarkup();
    } catch { /* badge/summary are non-critical */ }
  }

  function summaryRowsMarkup() {
    return `${cart.items.map((i) => `<div class="summary-row">
        <span>${i.quantity} × ${esc(i.name)}</span><span>${fmtMoney(i.lineTotal)}</span></div>`).join('')}
      <div class="summary-row summary-row--total"><span>Total</span><span>${fmtMoney(cart.total)}</span></div>`;
  }

  function wireCartStage() {
    body.querySelectorAll('[data-item]').forEach((row) => {
      const itemId = Number(row.dataset.item);
      const item = cart.items.find((i) => i.id === itemId);

      row.querySelectorAll('[data-cart-qty]').forEach((button) => {
        button.addEventListener('click', async () => {
          const next = item.quantity + Number(button.dataset.cartQty);
          if (next < 1) return;
          try {
            cart = await api.patch(`/cart/items/${itemId}`, { quantity: next });
            refreshCartBadge(outlet);
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });

      row.querySelector('[data-remove]').addEventListener('click', async () => {
        try {
          cart = await api.delete(`/cart/items/${itemId}`);
          toast('Item removed from cart.', 'success');
          refreshCartBadge(outlet);
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    body.querySelector('#continue-order').addEventListener('click', () => {
      stage = 'details';
      render();
    });
  }

  async function renderDetailsStage() {
    const defaultLocation = locations[0]?.id;
    body.innerHTML = `
      <div class="cart-layout">
        <div>
          <div class="card" style="margin-bottom:16px">
            <div class="card__head"><div class="card__title">Student &amp; contact details</div></div>
            <div class="card__body">
              <form id="checkout-form" novalidate>
                <div class="form-row">
                  <div class="field">
                    <label class="field__label" for="contactName">Student name</label>
                    <input class="input" id="contactName" value="${esc(user?.fullName ?? '')}" required />
                  </div>
                  <div class="field">
                    <label class="field__label" for="studentId">Student ID</label>
                    <input class="input" id="studentId" value="${esc(user?.studentId ?? '')}" readonly
                           style="background:var(--bg-subtle)" />
                  </div>
                </div>
                <div class="form-row">
                  <div class="field">
                    <label class="field__label" for="contactEmail">CICS email</label>
                    <input class="input" id="contactEmail" type="email" value="${esc(user?.email ?? '')}" required />
                  </div>
                  <div class="field">
                    <label class="field__label" for="contactMobile">Mobile number</label>
                    <input class="input" id="contactMobile" value="${esc(user?.mobileNumber ?? '')}"
                           placeholder="+63 917 000 0000" required />
                  </div>
                </div>
                <div class="alert alert--info" style="margin-bottom:0">
                  ${iconSvg('shield')}<span>Your student ID is verified at the pickup counter before release.</span>
                </div>
              </form>
            </div>
          </div>

          <div class="card">
            <div class="card__head"><div>
              <div class="card__title">Pickup location</div>
              <div class="card__sub">Choose one. Loaded from the registrar of pickup locations.</div>
            </div></div>
            <div class="card__body">
              <div class="pickup-options">
                ${locations.map((loc) => `
                  <button type="button" class="pickup-option ${loc.id === defaultLocation ? 'is-active' : ''}"
                    data-location="${loc.id}" aria-pressed="${loc.id === defaultLocation}">
                    <span class="pickup-option__name">${esc(loc.name)}
                      ${loc.schedulingEnabled ? '<span class="badge badge--blue" style="margin-left:6px">Book a slot</span>' : ''}</span>
                    <span class="pickup-option__meta">${esc([loc.building, loc.room].filter(Boolean).join(' · '))}</span>
                    <span class="pickup-option__meta">${esc(loc.openHours)}</span>
                    ${loc.instructions ? `<span class="pickup-option__meta" style="white-space:normal">${esc(loc.instructions)}</span>` : ''}
                  </button>`).join('')}
              </div>
              <div id="schedule-slot"></div>
            </div>
          </div>
          ${RECOMMENDED_CARD}
        </div>

        <aside>
          <div class="card"><div class="card__head"><div class="card__title">Order summary</div></div>
            <div class="card__body">
              <div class="summary-list" id="summary-list">
                ${summaryRowsMarkup()}
              </div>
              <button class="btn btn--primary btn--block" id="place-order" style="margin-top:16px">
                Place order
              </button>
              <button class="btn btn--ghost btn--block" id="back-to-cart" style="margin-top:8px">Back to cart</button>
              <p class="tiny muted center" style="margin-top:10px">Pay at pickup — cash accepted at the counter.</p>
            </div>
          </div>
        </aside>
      </div>`;

    // ---- Pickup location + schedule -------------------------------------
    let selectedLocation = locations.find((l) => l.id === defaultLocation) ?? null;
    let schedule = { date: null, slot: null };

    /** Date + time-slot picker for locations that book slots; hidden otherwise. */
    async function renderSchedule() {
      const holder = body.querySelector('#schedule-slot');
      if (!holder) return;
      schedule = { date: null, slot: null };
      if (!selectedLocation?.schedulingEnabled) { holder.innerHTML = ''; return; }

      holder.innerHTML = `
        <div class="card" style="margin-top:16px;box-shadow:none;background:var(--bg-subtle)" id="schedule-card"><div class="card__body">
          <div class="field">
            <label class="field__label" for="pickup-date">Pickup date <span style="color:var(--red-600)">*</span></label>
            <input class="input" id="pickup-date" type="date" style="max-width:220px" />
            <span class="field__hint" id="pickup-date-hint">Loading available dates…</span>
          </div>
          <div class="field" style="margin-top:12px">
            <label class="field__label">Time slot <span style="color:var(--red-600)">*</span></label>
            <div class="pickup-options" id="slot-options"><div class="tiny muted">Choose a date to see the slots.</div></div>
          </div>
        </div></div>`;

      const dateInput = holder.querySelector('#pickup-date');
      const hint = holder.querySelector('#pickup-date-hint');
      let availability = null;
      try {
        availability = await api.get(`/pickup-locations/${selectedLocation.id}/availability`);
      } catch (err) {
        hint.textContent = err.message;
        return;
      }
      dateInput.min = availability.minDate;
      dateInput.max = availability.maxDate;
      dateInput.value = availability.minDate;
      schedule.date = availability.minDate;
      hint.textContent = `Bookable from ${availability.minDate} up to ${availability.maxDate}${availability.slotCapacity > 0 ? ` · ${availability.slotCapacity} order${availability.slotCapacity === 1 ? '' : 's'} per slot` : ''}.`;

      dateInput.addEventListener('change', () => loadSlots());

      async function loadSlots() {
        const date = dateInput.value;
        const options = holder.querySelector('#slot-options');
        schedule = { date: null, slot: null };
        if (!date) { options.innerHTML = '<div class="tiny muted">Choose a date to see the slots.</div>'; return; }
        options.innerHTML = '<div class="tiny muted">Loading slots…</div>';
        try {
          const info = await api.get(`/pickup-locations/${selectedLocation.id}/availability?date=${encodeURIComponent(date)}`);
          if (!info.slots?.length) { options.innerHTML = '<div class="tiny muted">No slots offered on this date.</div>'; return; }
          options.innerHTML = info.slots.map((s) => `
            <button type="button" class="pickup-option" data-slot="${esc(s.slot)}" ${s.available ? '' : 'disabled title="Fully booked"'}>
              <span class="pickup-option__name">${esc(s.slot)}${s.available ? '' : ' · <span class="badge badge--gray">Full</span>'}</span>
              ${s.available && s.remaining !== null ? `<span class="pickup-option__meta">${s.remaining} left</span>` : ''}
            </button>`).join('');
          options.querySelectorAll('[data-slot]:not([disabled])').forEach((button) => {
            button.addEventListener('click', () => {
              options.querySelectorAll('[data-slot]').forEach((b) => { b.classList.remove('is-active'); b.setAttribute('aria-pressed', 'false'); });
              button.classList.add('is-active');
              button.setAttribute('aria-pressed', 'true');
              schedule = { date, slot: button.dataset.slot };
            });
          });
          schedule = { date, slot: null };
        } catch (err) {
          options.innerHTML = `<div class="tiny" style="color:var(--red-600)">${esc(err.message)}</div>`;
        }
      }
      await loadSlots();
    }

    body.querySelectorAll('[data-location]').forEach((button) => {
      button.addEventListener('click', () => {
        body.querySelectorAll('[data-location]').forEach((b) => { b.classList.remove('is-active'); b.setAttribute('aria-pressed', 'false'); });
        button.classList.add('is-active');
        button.setAttribute('aria-pressed', 'true');
        selectedLocation = locations.find((l) => l.id === Number(button.dataset.location)) ?? null;
        renderSchedule();
      });
    });
    await renderSchedule();
    renderRecommended(body.querySelector('#recommended'), { onAdded: refreshAfterAdd });

    body.querySelector('#back-to-cart').addEventListener('click', () => { stage = 'cart'; render(); });

    body.querySelector('#place-order').addEventListener('click', async (event) => {
      const form = body.querySelector('#checkout-form');
      const button = event.currentTarget;

      // Client-side gate for the schedule (the server enforces it regardless).
      if (selectedLocation?.schedulingEnabled && (!schedule.date || !schedule.slot)) {
        form.querySelector('.alert--error')?.remove();
        form.insertAdjacentHTML('afterbegin',
          `<div class="alert alert--error">${iconSvg('alert')}<span>Please choose a pickup date and time slot for ${esc(selectedLocation.name)}.</span></div>`);
        body.querySelector('#schedule-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }

      button.disabled = true;
      button.textContent = 'Placing order…';

      try {
        const order = await api.post('/orders', {
          pickupLocationId: selectedLocation?.id,
          contactName: body.querySelector('#contactName').value.trim(),
          contactEmail: body.querySelector('#contactEmail').value.trim(),
          contactMobile: body.querySelector('#contactMobile').value.trim(),
          pickupDate: selectedLocation?.schedulingEnabled ? schedule.date : undefined,
          pickupTimeSlot: selectedLocation?.schedulingEnabled ? schedule.slot : undefined,
        });
        refreshCartBadge(outlet);
        if (order.orderCount > 1) {
          // Mixed-organization cart: the server created one order per organization
          // in a single transaction; send the student to the first and list all.
          toast(`${order.orderCount} orders placed — one per organization.`, 'success');
          navigate(`/orders/${order.orderCode}?placed=1&codes=${encodeURIComponent(order.orderCodes.join(','))}`);
        } else {
          toast(`Order ${order.orderCode} placed!`, 'success');
          navigate(`/orders/${order.orderCode}?placed=1`);
        }
      } catch (err) {
        if (err.fields) {
          const first = Object.keys(err.fields)[0];
          body.querySelector(`#${first}`)?.classList.add('is-invalid');
        }
        // Replace any previous error instead of stacking a new one per attempt.
        body.querySelector('#checkout-form .alert--error')?.remove();
        body.querySelector('#checkout-form').insertAdjacentHTML('afterbegin',
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`);
        button.disabled = false;
        button.textContent = 'Place order';
      }
    });
  }

  load();
}
