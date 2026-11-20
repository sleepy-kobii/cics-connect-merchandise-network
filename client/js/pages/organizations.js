import { api } from '../api.js';
import { esc, iconSvg, loadingBlock, errorBlock } from '../dom.js';
import { studentLayout, wireLayoutEvents } from '../layouts.js';

export async function organizationsPage({ outlet }) {
  outlet.innerHTML = studentLayout(`
    <div class="container page">
      <div class="page-head">
        <div class="page-head__text">
          <h1>Organizations</h1>
          <p class="page-head__sub">The CICS organizations that publish merchandise on CICS Connect.</p>
        </div>
      </div>
      <div id="orgs-body">${loadingBlock('Loading organizations…')}</div>
    </div>`);
  wireLayoutEvents(outlet);

  const body = outlet.querySelector('#orgs-body');

  try {
    const orgs = await api.get('/organizations');
    body.innerHTML = `<div class="org-grid" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px">
      ${orgs.map((org) => `
        <div class="card">
          <div class="card__body">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
              <span class="org-card__icon" style="width:42px;height:42px;font-size:12px;background:${org.accentColor}1a;color:${org.accentColor}">
                ${esc(org.code.slice(0, 2))}
              </span>
              <div>
                <div class="strong" style="font-size:15px">${esc(org.code)}</div>
                <div class="tiny muted">${esc(org.category)}</div>
              </div>
              <span class="badge badge--green ml-auto">Active</span>
            </div>
            <p class="small muted" style="margin-bottom:14px;min-height:38px">${esc(org.description)}</p>
            <div class="info-list" style="margin-bottom:16px">
              <div class="info-row"><span class="info-row__label">Products</span><span class="info-row__value">${org.productCount}</span></div>
              <div class="info-row"><span class="info-row__label">Organization leaders</span><span class="info-row__value">${org.leaderCount}</span></div>
            </div>
            <a class="btn btn--primary btn--block btn--sm" href="/catalog?org=${encodeURIComponent(org.code)}" data-link>
              ${iconSvg('cart')} Shop ${esc(org.code)}
            </a>
          </div>
        </div>`).join('')}
    </div>`;
  } catch (err) {
    body.innerHTML = errorBlock(err.message);
  }
}
