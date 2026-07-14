/* =========================================================
   TrackExpress — Frontend logic (vanilla JS SPA)
   ========================================================= */

const STATUS_STEPS = ['Order Placed', 'Picked Up', 'In Transit', 'Out for Delivery', 'Delivered'];

const state = {
  token: localStorage.getItem('tx_token') || null,
  user: null,
  socket: null,
  currentPanel: 'overview',
  deliveryPeopleCache: [],
};

/* ---------------------------------------------------------
   API helper
   --------------------------------------------------------- */
async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  let data = {};
  try { data = await res.json(); } catch (e) { /* no body */ }

  if (!res.ok) {
    throw new Error(data.message || 'Something went wrong. Please try again.');
  }
  return data;
}

/* ---------------------------------------------------------
   Toasts
   --------------------------------------------------------- */
function toast(message, type = 'info') {
  const stack = document.getElementById('toastStack');
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(20px)';
    el.style.transition = 'all .25s ease';
    setTimeout(() => el.remove(), 250);
  }, 3600);
}

/* ---------------------------------------------------------
   Helpers
   --------------------------------------------------------- */
function statusSlug(status) {
  return status.toLowerCase().replace(/[^a-z]/g, '');
}
function statusBadge(status) {
  return `<span class="badge badge--${statusSlug(status)}">${status}</span>`;
}
function statusStamp(status) {
  return `<span class="stamp stamp--${statusSlug(status)}">${status}</span>`;
}
function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function initials(name = '?') {
  return name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
}
function escapeHtml(str = '') {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function buildTimeline(shipment) {
  if (shipment.status === 'Cancelled') {
    return `<div class="stamp stamp--cancelled" style="font-size:14px;padding:12px 20px;">This shipment was cancelled</div>`;
  }
  const currentIdx = STATUS_STEPS.indexOf(shipment.status);
  const fillPct = currentIdx <= 0 ? 0 : (currentIdx / (STATUS_STEPS.length - 1)) * 100;
  const steps = STATUS_STEPS.map((step, i) => {
    let cls = '';
    if (i < currentIdx) cls = 'is-done';
    else if (i === currentIdx) cls = 'is-current';
    const icon = i < currentIdx ? '✓' : (i === currentIdx ? '●' : '');
    return `<div class="timeline__step ${cls}">
      <div class="timeline__dot">${icon}</div>
      <div class="timeline__label">${step}</div>
    </div>`;
  }).join('');
  return `<div class="timeline">
    <div class="timeline__fill" style="width:calc(${fillPct}% - ${fillPct > 0 ? '0px' : '0px'});"></div>
    ${steps}
  </div>`;
}

function buildHistory(shipment) {
  const items = [...shipment.statusHistory].reverse().map((h) => `
    <div class="history-item">
      <div class="history-item__dot"></div>
      <div>
        <div><b>${h.status}</b>${h.location ? ' · ' + escapeHtml(h.location) : ''}</div>
        ${h.note ? `<div style="color:var(--slate);">${escapeHtml(h.note)}</div>` : ''}
        <div class="history-item__time">${fmtDate(h.timestamp)}</div>
      </div>
    </div>`).join('');
  return `<div class="history-list">${items || '<p style="color:var(--slate-light);">No history yet.</p>'}</div>`;
}

/* ---------------------------------------------------------
   Modals
   --------------------------------------------------------- */
const authModal = document.getElementById('authModal');
const genericModal = document.getElementById('genericModal');

function openAuthModal(tab = 'login') {
  authModal.style.display = 'flex';
  switchAuthTab(tab);
}
function closeAuthModal() { authModal.style.display = 'none'; }
function switchAuthTab(tab) {
  document.querySelectorAll('.modal__tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
  document.getElementById('loginForm').style.display = tab === 'login' ? 'flex' : 'none';
  document.getElementById('registerForm').style.display = tab === 'register' ? 'flex' : 'none';
}
function openGenericModal(html) {
  document.getElementById('genericModalBody').innerHTML = html;
  genericModal.style.display = 'flex';
}
function closeGenericModal() { genericModal.style.display = 'none'; }

document.getElementById('btnOpenLogin').onclick = () => openAuthModal('login');
document.getElementById('btnOpenRegister').onclick = () => openAuthModal('register');
document.getElementById('btnHeroRegister').onclick = () => openAuthModal('register');
document.getElementById('btnCloseAuth').onclick = closeAuthModal;
document.getElementById('btnCloseGeneric').onclick = closeGenericModal;
authModal.addEventListener('click', (e) => { if (e.target === authModal) closeAuthModal(); });
genericModal.addEventListener('click', (e) => { if (e.target === genericModal) closeGenericModal(); });
document.querySelectorAll('.modal__tab').forEach((t) => t.onclick = () => switchAuthTab(t.dataset.tab));

/* Mobile nav */
const siteNav = document.querySelector('.site-nav');
document.getElementById('btnHamburger').onclick = () => siteNav.classList.toggle('is-open');
document.getElementById('btnSidebarToggle').onclick = () => document.getElementById('sidebar').classList.toggle('is-open');

/* ---------------------------------------------------------
   Auth flows
   --------------------------------------------------------- */
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const errEl = document.getElementById('loginError');
  errEl.textContent = '';
  try {
    const { token, user } = await api('/auth/login', { method: 'POST', body: Object.fromEntries(form) });
    onAuthSuccess(token, user);
    closeAuthModal();
    toast(`Welcome back, ${user.name.split(' ')[0]}!`, 'success');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

document.getElementById('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const errEl = document.getElementById('registerError');
  errEl.textContent = '';
  try {
    const { token, user } = await api('/auth/register', { method: 'POST', body: Object.fromEntries(form) });
    onAuthSuccess(token, user);
    closeAuthModal();
    toast(`Account created — welcome, ${user.name.split(' ')[0]}!`, 'success');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

document.getElementById('btnLogout').onclick = () => {
  localStorage.removeItem('tx_token');
  state.token = null;
  state.user = null;
  if (state.socket) state.socket.disconnect();
  toast('Logged out.', 'info');
  showLanding();
};

function onAuthSuccess(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem('tx_token', token);
  connectSocket();
  showApp();
}

/* ---------------------------------------------------------
   Socket.io
   --------------------------------------------------------- */
function connectSocket() {
  if (state.socket) state.socket.disconnect();
  state.socket = io();
  state.socket.on('connect', () => {
    state.socket.emit('joinUser', state.user._id);
  });
  state.socket.on('shipmentUpdated', (shipment) => {
    toast(`Shipment ${shipment.trackingId} updated → ${shipment.status}`, 'info');
    refreshCurrentPanel();
  });
  state.socket.on('shipmentAssigned', (shipment) => {
    toast(`New delivery assigned: ${shipment.trackingId}`, 'success');
    refreshCurrentPanel();
  });
  state.socket.on('shipmentDeleted', () => refreshCurrentPanel());
}

/* ---------------------------------------------------------
   View switching: landing <-> app
   --------------------------------------------------------- */
function showLanding() {
  document.getElementById('view-landing').style.display = 'block';
  document.getElementById('view-app').style.display = 'none';
}
function showApp() {
  document.getElementById('view-landing').style.display = 'none';
  document.getElementById('view-app').style.display = 'block';
  renderSidebar();
  navigate(navDefaultFor(state.user.role));
}
document.querySelectorAll('[data-nav="landing"]').forEach((el) => el.addEventListener('click', (e) => {
  e.preventDefault();
  showLanding();
}));

/* ---------------------------------------------------------
   Sidebar / navigation config
   --------------------------------------------------------- */
const NAV_CONFIG = {
  admin: [
    { id: 'overview', label: 'Overview', icon: '📊' },
    { id: 'shipments', label: 'All Shipments', icon: '📦' },
    { id: 'newShipment', label: 'Book Shipment', icon: '➕' },
    { id: 'personnel', label: 'Delivery Personnel', icon: '🧭' },
  ],
  delivery: [
    { id: 'overview', label: 'Overview', icon: '📊' },
    { id: 'myDeliveries', label: 'My Deliveries', icon: '🚚' },
  ],
  customer: [
    { id: 'overview', label: 'Overview', icon: '📊' },
    { id: 'myShipments', label: 'My Shipments', icon: '📦' },
    { id: 'newShipment', label: 'Book Pickup', icon: '➕' },
    { id: 'trackApp', label: 'Track a Parcel', icon: '📡' },
  ],
};
function navDefaultFor(role) { return 'overview'; }

function renderSidebar() {
  const nav = NAV_CONFIG[state.user.role] || [];
  document.getElementById('sidebarNav').innerHTML = nav.map((item) => `
    <button class="sidebar__link" data-panel="${item.id}">
      <span class="sidebar__icon">${item.icon}</span> ${item.label}
    </button>`).join('');

  document.querySelectorAll('.sidebar__link').forEach((btn) => {
    btn.onclick = () => navigate(btn.dataset.panel);
  });

  document.getElementById('sidebarUser').innerHTML = `
    <div class="sidebar__avatar" style="background:${state.user.avatarColor || '#F2A93B'}">${initials(state.user.name)}</div>
    <div>
      <div class="sidebar__user-name">${escapeHtml(state.user.name)}</div>
      <div class="sidebar__user-role">${state.user.role}</div>
    </div>`;
}

const PANEL_TITLES = {
  overview: 'Overview',
  shipments: 'All Shipments',
  newShipment: state.user?.role === 'customer' ? 'Book Pickup' : 'Book Shipment',
  personnel: 'Delivery Personnel',
  myDeliveries: 'My Deliveries',
  myShipments: 'My Shipments',
  trackApp: 'Track a Parcel',
};

function navigate(panelId) {
  state.currentPanel = panelId;
  document.querySelectorAll('.sidebar__link').forEach((b) => b.classList.toggle('is-active', b.dataset.panel === panelId));
  document.getElementById('sidebar').classList.remove('is-open');
  document.getElementById('pageTitle').textContent = panelId === 'newShipment'
    ? (state.user.role === 'customer' ? 'Book Pickup' : 'Book Shipment')
    : (PANEL_TITLES[panelId] || 'TrackExpress');
  renderPanel(panelId);
}
function refreshCurrentPanel() { renderPanel(state.currentPanel, true); }

const content = () => document.getElementById('appContent');
function loadingHtml() { return `<div class="loading-row"><span class="spinner"></span> Loading…</div>`; }

async function renderPanel(panelId) {
  content().innerHTML = loadingHtml();
  try {
    if (panelId === 'overview') return renderOverview();
    if (panelId === 'shipments') return renderShipmentsList({ scope: 'all' });
    if (panelId === 'myShipments') return renderShipmentsList({ scope: 'mine' });
    if (panelId === 'myDeliveries') return renderShipmentsList({ scope: 'assigned' });
    if (panelId === 'newShipment') return renderNewShipmentForm();
    if (panelId === 'personnel') return renderPersonnel();
    if (panelId === 'trackApp') return renderTrackAppPanel();
  } catch (err) {
    content().innerHTML = `<div class="empty-state"><div class="empty-state__icon">⚠️</div><p>${err.message}</p></div>`;
  }
}

/* ---------------------------------------------------------
   Panel: Overview
   --------------------------------------------------------- */
async function renderOverview() {
  const stats = await api('/stats/dashboard');
  const cards = [
    { label: 'Total shipments', value: stats.total, cls: '' },
    { label: 'Delivered', value: stats.delivered, cls: 'stat-card--teal' },
    { label: 'In transit', value: stats.inTransit, cls: 'stat-card--amber' },
    { label: 'Pending pickup', value: stats.pending, cls: '' },
    { label: 'Cancelled', value: stats.cancelled, cls: 'stat-card--rust' },
  ];
  if (stats.deliveryPersonnelCount !== null && stats.deliveryPersonnelCount !== undefined) {
    cards.push({ label: 'Delivery crew', value: stats.deliveryPersonnelCount, cls: 'stat-card--amber' });
  }

  const recentRows = stats.recent.map((s) => `
    <div class="shipment-row">
      <div><span class="shipment-row__label">Tracking ID</span><span class="shipment-row__id">${s.trackingId}</span></div>
      <div><span class="shipment-row__label">Route</span>${escapeHtml(s.sender.name)} → ${escapeHtml(s.receiver.name)}</div>
      <div><span class="shipment-row__label">Status</span>${statusBadge(s.status)}</div>
      <div><span class="shipment-row__label">Assigned</span>${s.assignedTo ? escapeHtml(s.assignedTo.name) : '—'}</div>
      <div><span class="shipment-row__label">Booked</span>${fmtDate(s.createdAt)}</div>
      <div class="shipment-row__actions"><button class="btn btn--ghost btn--sm" data-view="${s._id}">View</button></div>
    </div>`).join('');

  content().innerHTML = `
    <div class="stat-grid">${cards.map((c) => `
      <div class="stat-card ${c.cls}"><div class="stat-card__label">${c.label}</div><div class="stat-card__value">${c.value}</div></div>`).join('')}</div>
    <h3 style="font-family:var(--font-display); margin: 26px 0 14px;">Recent activity</h3>
    <div class="shipment-list">${recentRows || `<div class="empty-state"><div class="empty-state__icon">📭</div><p>Nothing here yet.</p></div>`}</div>
  `;
  content().querySelectorAll('[data-view]').forEach((btn) => btn.onclick = () => openShipmentDetail(btn.dataset.view));
}

/* ---------------------------------------------------------
   Panel: Shipments list (scoped by role via backend already,
   'scope' just controls copy + which actions are shown)
   --------------------------------------------------------- */
async function renderShipmentsList({ scope }, searchQuery = '', statusFilter = '') {
  let query = '';
  const params = [];
  if (searchQuery) params.push(`q=${encodeURIComponent(searchQuery)}`);
  if (statusFilter) params.push(`status=${encodeURIComponent(statusFilter)}`);
  if (params.length) query = `?${params.join('&')}`;

  const { shipments } = await api(`/shipments${query}`);
  const isAdmin = state.user.role === 'admin';
  const isDelivery = state.user.role === 'delivery';

  const rows = shipments.map((s) => `
    <div class="shipment-row">
      <div><span class="shipment-row__label">Tracking ID</span><span class="shipment-row__id">${s.trackingId}</span><div class="shipment-row__sub">${s.priority} · ${s.weightKg}kg</div></div>
      <div><span class="shipment-row__label">Route</span>${escapeHtml(s.sender.name)} → ${escapeHtml(s.receiver.name)}<div class="shipment-row__sub">${escapeHtml(s.receiver.address)}</div></div>
      <div><span class="shipment-row__label">Status</span>${statusBadge(s.status)}</div>
      <div><span class="shipment-row__label">Assigned to</span>${s.assignedTo ? escapeHtml(s.assignedTo.name) : '<span style="color:var(--slate-light);">Unassigned</span>'}</div>
      <div><span class="shipment-row__label">Booked</span>${fmtDate(s.createdAt)}</div>
      <div class="shipment-row__actions">
        <button class="btn btn--ghost btn--sm" data-view="${s._id}">View</button>
        ${isAdmin ? `<button class="btn btn--teal btn--sm" data-assign="${s._id}">Assign</button>` : ''}
        ${(isAdmin || isDelivery) ? `<button class="btn btn--primary btn--sm" data-update="${s._id}">Update</button>` : ''}
      </div>
    </div>`).join('');

  content().innerHTML = `
    <div class="panel-toolbar">
      <div class="panel-toolbar__search">
        <input type="text" id="searchInput" placeholder="Search by tracking ID or name…" value="${escapeHtml(searchQuery)}" />
        <select id="statusFilterSelect">
          <option value="">All statuses</option>
          ${[...STATUS_STEPS, 'Cancelled'].map((s) => `<option value="${s}" ${statusFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      ${(state.user.role === 'admin' || state.user.role === 'customer') ? `<button class="btn btn--primary" id="btnQuickNew">+ Book shipment</button>` : ''}
    </div>
    <div class="shipment-list">${rows || `<div class="empty-state"><div class="empty-state__icon">📭</div><p>No shipments found${scope === 'assigned' ? ' — nothing assigned to you yet.' : '.'}</p></div>`}</div>
  `;

  const doSearch = debounce(() => {
    renderShipmentsList({ scope }, document.getElementById('searchInput').value, document.getElementById('statusFilterSelect').value);
  }, 350);
  const searchInput = document.getElementById('searchInput');
  if (searchInput) searchInput.oninput = doSearch;
  const statusSelect = document.getElementById('statusFilterSelect');
  if (statusSelect) statusSelect.onchange = doSearch;
  const quickNew = document.getElementById('btnQuickNew');
  if (quickNew) quickNew.onclick = () => navigate('newShipment');

  content().querySelectorAll('[data-view]').forEach((btn) => btn.onclick = () => openShipmentDetail(btn.dataset.view));
  content().querySelectorAll('[data-assign]').forEach((btn) => btn.onclick = () => openAssignModal(btn.dataset.assign));
  content().querySelectorAll('[data-update]').forEach((btn) => btn.onclick = () => openUpdateStatusModal(btn.dataset.update));
}

function debounce(fn, delay) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), delay); };
}

/* ---------------------------------------------------------
   Shipment detail modal
   --------------------------------------------------------- */
async function openShipmentDetail(id) {
  openGenericModal(loadingHtml());
  try {
    const { shipment: s } = await api(`/shipments/${id}`);
    const isAdmin = state.user.role === 'admin';
    const isDelivery = state.user.role === 'delivery';
    openGenericModal(`
      <div class="track-result__head">
        <div>
          <div class="track-result__id">${s.trackingId}</div>
          <div style="color:var(--slate); font-size:13px; margin-top:4px;">Booked ${fmtDate(s.createdAt)} by ${escapeHtml(s.createdBy?.name || '—')}</div>
        </div>
        ${statusStamp(s.status)}
      </div>
      ${buildTimeline(s)}
      <div class="track-result__meta" style="margin-top:26px;">
        <div><b>Sender</b>${escapeHtml(s.sender.name)}<br><span style="color:var(--slate);">${escapeHtml(s.sender.address)}</span></div>
        <div><b>Receiver</b>${escapeHtml(s.receiver.name)}<br><span style="color:var(--slate);">${escapeHtml(s.receiver.address)}</span></div>
        <div><b>Package</b>${escapeHtml(s.packageType)}, ${s.weightKg}kg</div>
        <div><b>Priority</b>${s.priority}${s.codAmount ? ` · COD ₹${s.codAmount}` : ''}</div>
      </div>
      <div style="margin-top:16px; display:flex; gap:10px; flex-wrap:wrap;">
        ${s.assignedTo ? `<span class="badge badge--transit">Rider: ${escapeHtml(s.assignedTo.name)} · ${escapeHtml(s.assignedTo.phone || '')}</span>` : `<span class="badge badge--placed">Not yet assigned</span>`}
      </div>
      ${buildHistory(s)}
      <div style="margin-top:20px; display:flex; gap:10px; flex-wrap:wrap; border-top:1px solid var(--line); padding-top:20px;">
        ${isAdmin ? `<button class="btn btn--teal btn--sm" id="modalAssignBtn">Assign / reassign rider</button>` : ''}
        ${(isAdmin || isDelivery) && s.status !== 'Delivered' && s.status !== 'Cancelled' ? `<button class="btn btn--primary btn--sm" id="modalUpdateBtn">Update status</button>` : ''}
        ${isAdmin ? `<button class="btn btn--danger btn--sm" id="modalDeleteBtn">Delete shipment</button>` : ''}
      </div>
    `);
    const assignBtn = document.getElementById('modalAssignBtn');
    if (assignBtn) assignBtn.onclick = () => openAssignModal(s._id);
    const updateBtn = document.getElementById('modalUpdateBtn');
    if (updateBtn) updateBtn.onclick = () => openUpdateStatusModal(s._id);
    const deleteBtn = document.getElementById('modalDeleteBtn');
    if (deleteBtn) deleteBtn.onclick = () => deleteShipment(s._id);
  } catch (err) {
    openGenericModal(`<p class="form-error">${err.message}</p>`);
  }
}

async function deleteShipment(id) {
  if (!confirm('Delete this shipment permanently? This cannot be undone.')) return;
  try {
    await api(`/shipments/${id}`, { method: 'DELETE' });
    toast('Shipment deleted.', 'success');
    closeGenericModal();
    refreshCurrentPanel();
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ---------------------------------------------------------
   Assign modal (admin)
   --------------------------------------------------------- */
async function openAssignModal(shipmentId) {
  openGenericModal(loadingHtml());
  try {
    const { users } = await api('/users?role=delivery');
    if (!users.length) {
      openGenericModal(`<div class="empty-state"><div class="empty-state__icon">🧭</div><p>No delivery personnel yet. Add one from the "Delivery Personnel" panel first.</p></div>`);
      return;
    }
    openGenericModal(`
      <h3 style="font-family:var(--font-display); margin-top:0;">Assign a rider</h3>
      <div class="people-grid" style="grid-template-columns:1fr 1fr;">
        ${users.map((u) => `
          <div class="person-card" style="text-align:left; display:flex; align-items:center; gap:12px;">
            <div class="person-card__avatar" style="background:${u.avatarColor}; margin:0;">${initials(u.name)}</div>
            <div style="flex:1;">
              <div class="person-card__name">${escapeHtml(u.name)}</div>
              <div class="person-card__meta">${escapeHtml(u.vehicle || 'No vehicle listed')}</div>
            </div>
            <button class="btn btn--primary btn--sm" data-pick="${u._id}">Assign</button>
          </div>`).join('')}
      </div>
    `);
    content(); // no-op, keep linter happy
    document.querySelectorAll('[data-pick]').forEach((btn) => btn.onclick = async () => {
      try {
        await api(`/shipments/${shipmentId}/assign`, { method: 'PATCH', body: { deliveryPersonId: btn.dataset.pick } });
        toast('Rider assigned.', 'success');
        closeGenericModal();
        refreshCurrentPanel();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  } catch (err) {
    openGenericModal(`<p class="form-error">${err.message}</p>`);
  }
}

/* ---------------------------------------------------------
   Update status modal (admin / delivery)
   --------------------------------------------------------- */
async function openUpdateStatusModal(shipmentId) {
  openGenericModal(loadingHtml());
  const { shipment: s } = await api(`/shipments/${shipmentId}`);
  const options = [...STATUS_STEPS, 'Cancelled'];
  openGenericModal(`
    <h3 style="font-family:var(--font-display); margin-top:0;">Update status — ${s.trackingId}</h3>
    <form id="statusForm" class="form-grid">
      <label class="span-2">New status
        <select name="status" required>
          ${options.map((o) => `<option value="${o}" ${o === s.status ? 'selected' : ''}>${o}</option>`).join('')}
        </select>
      </label>
      <label class="span-2">Current location
        <input type="text" name="location" placeholder="e.g. Sector 12 Hub, Noida" value="${escapeHtml(s.currentLocation || '')}" />
      </label>
      <label class="span-2">Note (optional)
        <input type="text" name="note" placeholder="e.g. Left with security guard" />
      </label>
      <button class="btn btn--primary btn--block span-2" type="submit">Save update</button>
    </form>
  `);
  document.getElementById('statusForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      await api(`/shipments/${shipmentId}/status`, { method: 'PATCH', body });
      toast('Status updated.', 'success');
      closeGenericModal();
      refreshCurrentPanel();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

/* ---------------------------------------------------------
   Panel: New shipment
   --------------------------------------------------------- */
async function renderNewShipmentForm() {
  content().innerHTML = `
    <div class="detail-card" style="max-width:760px;">
      <form id="newShipmentForm" class="form-grid">
        <div class="form-section-title">Sender</div>
        <label>Full name<input type="text" name="senderName" required /></label>
        <label>Phone<input type="tel" name="senderPhone" required /></label>
        <label class="span-2">Pickup address<textarea name="senderAddress" rows="2" required></textarea></label>

        <div class="form-section-title">Receiver</div>
        <label>Full name<input type="text" name="receiverName" required /></label>
        <label>Phone<input type="tel" name="receiverPhone" required /></label>
        <label class="span-2">Delivery address<textarea name="receiverAddress" rows="2" required></textarea></label>

        <div class="form-section-title">Package</div>
        <label>Package type
          <select name="packageType">
            <option>Parcel</option><option>Document</option><option>Fragile</option><option>Electronics</option><option>Food</option>
          </select>
        </label>
        <label>Weight (kg)<input type="number" name="weightKg" min="0.1" step="0.1" value="1" required /></label>
        <label>Priority
          <select name="priority">
            <option>Standard</option><option>Express</option><option>Same-Day</option>
          </select>
        </label>
        <label>Cash on delivery (₹, 0 if prepaid)<input type="number" name="codAmount" min="0" value="0" /></label>
        <label class="span-2">Estimated delivery date<input type="date" name="estimatedDelivery" /></label>

        <button class="btn btn--primary btn--block span-2" type="submit">Book shipment</button>
      </form>
    </div>
  `;

  document.getElementById('newShipmentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const body = {
      sender: { name: f.senderName, phone: f.senderPhone, address: f.senderAddress },
      receiver: { name: f.receiverName, phone: f.receiverPhone, address: f.receiverAddress },
      packageType: f.packageType,
      weightKg: Number(f.weightKg),
      priority: f.priority,
      codAmount: Number(f.codAmount || 0),
      estimatedDelivery: f.estimatedDelivery || undefined,
    };
    try {
      const { shipment } = await api('/shipments', { method: 'POST', body });
      toast(`Shipment booked — tracking ID ${shipment.trackingId}`, 'success');
      navigate(state.user.role === 'customer' ? 'myShipments' : 'shipments');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

/* ---------------------------------------------------------
   Panel: Delivery personnel (admin)
   --------------------------------------------------------- */
async function renderPersonnel() {
  const { users } = await api('/users?role=delivery');
  content().innerHTML = `
    <div class="panel-toolbar">
      <div></div>
      <button class="btn btn--primary" id="btnAddPerson">+ Add delivery person</button>
    </div>
    <div class="people-grid">
      ${users.map((u) => `
        <div class="person-card">
          <div class="person-card__avatar" style="background:${u.avatarColor}">${initials(u.name)}</div>
          <div class="person-card__name">${escapeHtml(u.name)}</div>
          <div class="person-card__meta">${escapeHtml(u.email)}</div>
          <div class="person-card__meta">${escapeHtml(u.vehicle || 'No vehicle listed')} ${u.phone ? '· ' + escapeHtml(u.phone) : ''}</div>
          <span class="badge ${u.isActive ? 'badge--delivered' : 'badge--cancelled'}">${u.isActive ? 'Active' : 'Deactivated'}</span>
          <div style="margin-top:12px; display:flex; gap:8px; justify-content:center;">
            <button class="btn btn--ghost btn--sm" data-toggle="${u._id}" data-active="${u.isActive}">${u.isActive ? 'Deactivate' : 'Activate'}</button>
            <button class="btn btn--danger btn--sm" data-remove="${u._id}">Remove</button>
          </div>
        </div>`).join('') || `<div class="empty-state"><div class="empty-state__icon">🧭</div><p>No delivery personnel yet. Add your first rider.</p></div>`}
    </div>
  `;
  document.getElementById('btnAddPerson').onclick = openAddPersonModal;
  content().querySelectorAll('[data-toggle]').forEach((btn) => btn.onclick = async () => {
    try {
      await api(`/users/${btn.dataset.toggle}`, { method: 'PATCH', body: { isActive: btn.dataset.active !== 'true' } });
      toast('Updated.', 'success');
      renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
  content().querySelectorAll('[data-remove]').forEach((btn) => btn.onclick = async () => {
    if (!confirm('Remove this delivery person? Existing assignments will remain but they will no longer be selectable.')) return;
    try {
      await api(`/users/${btn.dataset.remove}`, { method: 'DELETE' });
      toast('Removed.', 'success');
      renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
}

function openAddPersonModal() {
  openGenericModal(`
    <h3 style="font-family:var(--font-display); margin-top:0;">Add delivery personnel</h3>
    <form id="addPersonForm" class="form-grid">
      <label>Full name<input type="text" name="name" required /></label>
      <label>Email<input type="email" name="email" required /></label>
      <label>Phone<input type="tel" name="phone" /></label>
      <label>Vehicle<input type="text" name="vehicle" placeholder="e.g. Bike DL 4S 1234" /></label>
      <label class="span-2">Temporary password<input type="password" name="password" minlength="6" required /></label>
      <input type="hidden" name="role" value="delivery" />
      <button class="btn btn--primary btn--block span-2" type="submit">Add to fleet</button>
    </form>
  `);
  document.getElementById('addPersonForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      await api('/users', { method: 'POST', body });
      toast('Delivery person added.', 'success');
      closeGenericModal();
      renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
}

/* ---------------------------------------------------------
   Panel: Track a parcel (inside app, customer convenience)
   --------------------------------------------------------- */
function renderTrackAppPanel() {
  content().innerHTML = `
    <div class="detail-card" style="max-width:520px;">
      <form id="appTrackForm" style="display:flex; gap:10px;">
        <input type="text" id="appTrackInput" placeholder="Enter tracking ID" style="flex:1; padding:11px 14px; border-radius:999px; border:1.5px solid var(--line); font-family:var(--font-mono);" />
        <button class="btn btn--primary" type="submit">Track</button>
      </form>
    </div>
    <div id="appTrackResult" style="margin-top:20px;"></div>
  `;
  document.getElementById('appTrackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('appTrackInput').value.trim();
    if (!id) return;
    document.getElementById('appTrackResult').innerHTML = loadingHtml();
    try {
      const { shipment: s } = await api(`/shipments/track/${encodeURIComponent(id.toUpperCase())}`);
      document.getElementById('appTrackResult').innerHTML = renderTrackCard(s);
    } catch (err) {
      document.getElementById('appTrackResult').innerHTML = `<div class="empty-state"><div class="empty-state__icon">🔎</div><p>${err.message}</p></div>`;
    }
  });
}

function renderTrackCard(s) {
  return `
    <div class="track-result">
      <div class="track-result__head">
        <div>
          <div class="track-result__id">${s.trackingId}</div>
          <div style="color:var(--slate); font-size:13px; margin-top:4px;">Currently at ${escapeHtml(s.currentLocation)}</div>
        </div>
        ${statusStamp(s.status)}
      </div>
      ${buildTimeline(s)}
      <div class="track-result__meta">
        <div><b>From</b>${escapeHtml(s.sender.name)}</div>
        <div><b>To</b>${escapeHtml(s.receiver.name)}</div>
        <div><b>Package</b>${escapeHtml(s.packageType)}, ${s.weightKg}kg</div>
        <div><b>Rider</b>${s.assignedTo ? escapeHtml(s.assignedTo.name) : 'Not yet assigned'}</div>
      </div>
      ${buildHistory(s)}
    </div>`;
}

/* ---------------------------------------------------------
   Public landing tracking form
   --------------------------------------------------------- */
document.getElementById('heroTrackForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('heroTrackInput').value.trim();
  if (!id) return;
  const section = document.getElementById('trackResultSection');
  section.style.display = 'block';
  section.innerHTML = loadingHtml();
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const { shipment: s } = await api(`/shipments/track/${encodeURIComponent(id.toUpperCase())}`);
    section.innerHTML = renderTrackCard(s);
    if (state.socket) state.socket.emit('joinTracking', s.trackingId);
  } catch (err) {
    section.innerHTML = `<div class="empty-state"><div class="empty-state__icon">🔎</div><p>${err.message}</p></div>`;
  }
});

/* ---------------------------------------------------------
   Bootstrap
   --------------------------------------------------------- */
async function bootstrap() {
  if (!state.token) { showLanding(); return; }
  try {
    const { user } = await api('/auth/me');
    state.user = user;
    connectSocket();
    showApp();
  } catch (err) {
    localStorage.removeItem('tx_token');
    state.token = null;
    showLanding();
  }
}
bootstrap();