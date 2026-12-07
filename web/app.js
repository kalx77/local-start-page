'use strict';

const COLS = 12;
const CONFIG_VERSION = 2;
const DEFAULT_CLOCK_SIZE = 100;
const DEFAULT_BG = '#0f0f1a';
const DEFAULT_SEARCH_URL = 'https://www.google.com/search?q=%s';
const DEFAULT_GROUP_W = 3;
const DRAG_THRESHOLD = 4;
const GAP_PX = 16;
const MAX_ROWS = 1000;

const ICONS = {
	chevron: '<path d="m6 9 6 6 6-6"/>',
	edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
	trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/>',
	plus: '<path d="M12 5v14M5 12h14"/>',
	grip: '<circle cx="9" cy="6" r=".6"/><circle cx="15" cy="6" r=".6"/><circle cx="9" cy="12" r=".6"/>'
		+ '<circle cx="15" cy="12" r=".6"/><circle cx="9" cy="18" r=".6"/><circle cx="15" cy="18" r=".6"/>',
};

let state = {
	version: CONFIG_VERSION,
	background: DEFAULT_BG,
	search_url: DEFAULT_SEARCH_URL,
	groups: [],
};

const $ = (id) => document.getElementById(id);
const isEditing = () => document.body.classList.contains('editing');
const isCompact = () => window.matchMedia('(max-width: 900px)').matches;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ── DOM helpers ────────────────────────────────────────────────────────────

function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text != null) node.textContent = text;
	return node;
}

function svgIcon(name) {
	const tmp = document.createElement('span');
	tmp.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
	return tmp.firstChild;
}

function iconButton(icon, label, onClick, extraClass = '') {
	const btn = el('button', `icon-btn ${extraClass}`.trim());
	btn.type = 'button';
	btn.title = label;
	btn.setAttribute('aria-label', label);
	btn.appendChild(svgIcon(icon));
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		onClick();
	});
	return btn;
}

function groupEl(gi) {
	return document.querySelector(`.group[data-gi="${gi}"]`);
}

// ── Toasts ─────────────────────────────────────────────────────────────────

function toast(message, { error = false, action = null, timeout = 5000 } = {}) {
	const node = el('div', error ? 'toast toast--error' : 'toast');
	node.setAttribute('role', error ? 'alert' : 'status');
	node.appendChild(el('span', '', message));
	const dismiss = () => {
		node.classList.add('toast--out');
		setTimeout(() => node.remove(), 200);
	};
	if (action) {
		const btn = el('button', 'toast-action', action.label);
		btn.type = 'button';
		btn.addEventListener('click', () => {
			action.run();
			dismiss();
		});
		node.appendChild(btn);
	}
	$('toasts').appendChild(node);
	setTimeout(dismiss, timeout);
}

// ── API ────────────────────────────────────────────────────────────────────

async function api(path, options = {}) {
	const res = await fetch(path, options);
	if (!res.ok) {
		const text = (await res.text()).trim();
		throw new Error(text || `${res.status} ${res.statusText}`);
	}
	return res;
}

let saveChain = Promise.resolve();
let configETag = null;
let conflict = false;

/** Показывает конфликт версий и останавливает дальнейшие сохранения до перезагрузки страницы. */
function showConflict() {
	if (conflict) return;
	conflict = true;
	toast('The config was changed in another tab or program. Reload to continue editing.', {
		error: true,
		timeout: 120000,
		action: { label: 'Reload', run: () => window.location.reload() },
	});
}

/**
 * Сохранения выстраиваются в очередь, чтобы более старое состояние не перезаписало новое.
 * Каждое сохранение отправляет If-Match с последним известным ETag: чужие изменения не затираются.
 */
function saveConfig() {
	if (conflict) return saveChain;
	const body = JSON.stringify(state);
	saveChain = saveChain
		.then(async () => {
			if (conflict) return;
			const headers = { 'Content-Type': 'application/json' };
			if (configETag) headers['If-Match'] = configETag;
			const res = await fetch('/api/config', { method: 'POST', headers, body });
			if (res.status === 412) {
				showConflict();
				return;
			}
			if (!res.ok) throw new Error((await res.text()).trim() || `${res.status} ${res.statusText}`);
			configETag = res.headers.get('ETag') || configETag;
		})
		.catch((err) => toast(`Could not save: ${err.message}`, { error: true, timeout: 8000 }));
	return saveChain;
}

/** При возвращении на вкладку подтягивает конфиг, если его изменили в другом месте. Ошибки сети игнорируются. */
async function refreshIfChanged() {
	if (document.hidden || conflict || gesture || document.querySelector('dialog[open]')) return;
	await saveChain;
	try {
		const res = await fetch('/api/config', { method: 'HEAD' });
		const etag = res.ok ? res.headers.get('ETag') : null;
		if (etag && configETag && etag !== configETag) await loadConfig();
	} catch {
		return;
	}
}

document.addEventListener('visibilitychange', refreshIfChanged);
window.addEventListener('focus', refreshIfChanged);

function commit() {
	saveConfig();
	render();
}

async function loadConfig() {
	try {
		const res = await api('/api/config');
		configETag = res.headers.get('ETag');
		state = await res.json();
	} catch (err) {
		toast(`Could not load config: ${err.message}`, { error: true, timeout: 15000 });
		return;
	}
	state.groups ||= [];
	state.groups.forEach((g) => {
		g.links ||= [];
		g.name ||= 'Group';
	});
	let changed = normalizeLayout();
	if ((state.version || 0) < 2) {
		if (state.hide_clock) {
			state.hide_time = true;
			state.hide_date = true;
		}
		delete state.hide_clock;
	}
	if (state.version !== CONFIG_VERSION) {
		state.version = CONFIG_VERSION;
		changed = true;
	}
	if (!state.search_url) {
		state.search_url = DEFAULT_SEARCH_URL;
		changed = true;
	}
	applyBackground();
	applyHeader();
	render();
	if (changed) saveConfig();
}

// ── Layout (masonry) ───────────────────────────────────────────────────────

/**
 * Порядок укладки групп. Поле y хранит ранг: группы укладываются по возрастанию y,
 * при равенстве — слева направо.
 */
function layoutOrder() {
	return state.groups
		.map((g, i) => i)
		.sort((a, b) => state.groups[a].y - state.groups[b].y || state.groups[a].x - state.groups[b].x || a - b);
}

function setOrder(order) {
	order.forEach((gi, rank) => { state.groups[gi].y = rank; });
}

/** Приводит x/w к границам сетки и перенумеровывает y в ранги 0..n-1. Возвращает true, если что-то поменялось. */
function normalizeLayout() {
	let changed = false;
	state.groups.forEach((g) => {
		const w = clamp(Number.isInteger(g.w) && g.w > 0 ? g.w : DEFAULT_GROUP_W, 1, COLS);
		const x = clamp(Number.isInteger(g.x) ? g.x : 0, 0, COLS - w);
		const y = Number.isInteger(g.y) && g.y >= 0 ? g.y : MAX_ROWS - 1;
		if (g.w !== w || g.x !== x || g.y !== y) changed = true;
		Object.assign(g, { x, y, w });
	});
	layoutOrder().forEach((gi, rank) => {
		if (state.groups[gi].y !== rank) {
			state.groups[gi].y = rank;
			changed = true;
		}
	});
	return changed;
}

/**
 * Раскладка «столбиками»: каждая группа встаёт под самую низкую из групп в своих колонках с отступом GAP_PX.
 * overrides позволяет подменить x/w отдельных групп (для предпросмотра во время перетаскивания).
 */
function computeLayout(order, heights, overrides = {}) {
	const skyline = new Array(COLS).fill(0);
	const pos = {};
	for (const gi of order) {
		const { x, w } = { ...state.groups[gi], ...overrides[gi] };
		const top = Math.max(...skyline.slice(x, x + w));
		pos[gi] = { x, w, top };
		for (let c = x; c < x + w; c++) skyline[c] = top + heights[gi] + GAP_PX;
	}
	return { pos, skyline, height: Math.max(0, ...skyline.map((v) => v - GAP_PX)) };
}

function columnGeometry() {
	const width = $('groups').clientWidth;
	const colW = (width - GAP_PX * (COLS - 1)) / COLS;
	return { colW, pitch: colW + GAP_PX, spanWidth: (w) => w * colW + (w - 1) * GAP_PX };
}

/** Предпросмотр раскладки во время перетаскивания или ресайза: { order, overrides }. */
let layoutPreview = null;

function measureHeights(nodes) {
	const heights = {};
	nodes.forEach((n) => { heights[Number(n.dataset.gi)] = n.offsetHeight; });
	return heights;
}

/** Расставляет группы на странице. В компактном режиме раскладкой занимается CSS-сетка. */
function layout() {
	const container = $('groups');
	const nodes = [...container.querySelectorAll(':scope > .group')];
	if (isCompact()) {
		nodes.forEach((n) => {
			n.style.left = '';
			n.style.top = '';
			n.style.width = '';
		});
		container.style.height = '';
		return;
	}
	const visible = nodes.filter((n) => !n.classList.contains('search-hidden'));
	const overrides = layoutPreview?.overrides || {};
	const geo = columnGeometry();
	visible.forEach((n) => {
		const gi = Number(n.dataset.gi);
		n.style.width = `${geo.spanWidth({ ...state.groups[gi], ...overrides[gi] }.w)}px`;
	});
	const heights = layoutPreview?.heights || measureHeights(visible);
	const order = (layoutPreview?.order || layoutOrder()).filter((gi) => heights[gi] !== undefined);
	const { pos, height } = computeLayout(order, heights, overrides);
	visible.forEach((n) => {
		const p = pos[Number(n.dataset.gi)];
		n.style.left = `${p.x * geo.pitch}px`;
		n.style.top = `${p.top}px`;
	});
	container.style.height = `${height}px`;
}

let layoutFrame = 0;

function scheduleLayout() {
	if (layoutFrame) return;
	layoutFrame = requestAnimationFrame(() => {
		layoutFrame = 0;
		layout();
	});
}

const groupResizeObserver = new ResizeObserver(scheduleLayout);
window.matchMedia('(max-width: 900px)').addEventListener('change', layout);

/** Колонка для новой группы ширины w: та, где стопка сейчас ниже всего. */
function lowestColumn(w) {
	const nodes = [...document.querySelectorAll('#groups > .group')];
	const { skyline } = computeLayout(layoutOrder(), measureHeights(nodes));
	let best = 0;
	for (let x = 0; x + w <= COLS; x++)
		if (Math.max(...skyline.slice(x, x + w)) < Math.max(...skyline.slice(best, best + w))) best = x;
	return best;
}

// ── Background ─────────────────────────────────────────────────────────────

function applyBackground(value = state.background) {
	const v = (value || '').trim();
	const s = document.body.style;
	s.background = '';
	const isImage = /^url\(/i.test(v);
	if (isImage) {
		s.backgroundImage = v;
		s.backgroundSize = 'cover';
		s.backgroundPosition = 'center';
		s.backgroundAttachment = 'fixed';
	} else if (v && v.toLowerCase() !== DEFAULT_BG) {
		s.background = v;
	}
	document.body.classList.toggle('has-image', isImage || /gradient\(/i.test(v));
}

// ── Clock ──────────────────────────────────────────────────────────────────

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
let clockTimer = null;

function updateClock() {
	const now = new Date();
	const date = dateFormat.format(now);
	$('clock-time').textContent = timeFormat.format(now);
	$('clock-time').dateTime = now.toISOString();
	$('clock-date').textContent = date.charAt(0).toLocaleUpperCase() + date.slice(1);
}

/** Настройки шапки из сохранённого конфига. */
function headerOptions() {
	return {
		search: !state.hide_search,
		time: !state.hide_time,
		date: !state.hide_date,
		size: state.clock_size || DEFAULT_CLOCK_SIZE,
	};
}

/**
 * Применяет настройки шапки: поиск, время, дата и масштаб часов.
 * Обновление часов выравнивается по началу каждой минуты.
 */
function applyHeader(opts = headerOptions()) {
	$('search-box').classList.toggle('hidden', !opts.search);
	if (!opts.search && $('search').value) {
		$('search').value = '';
		applySearch();
	}

	const showClock = opts.time || opts.date;
	$('clock').classList.toggle('hidden', !showClock);
	$('clock-time').classList.toggle('hidden', !opts.time);
	$('clock-date').classList.toggle('hidden', !opts.date);
	$('clock').style.setProperty('--clock-scale', opts.size / 100);
	clearTimeout(clockTimer);
	if (!showClock) return;
	updateClock();
	const tick = () => {
		updateClock();
		clockTimer = setTimeout(tick, 60000 - (Date.now() % 60000) + 50);
	};
	clockTimer = setTimeout(tick, 60000 - (Date.now() % 60000) + 50);
}

document.addEventListener('visibilitychange', () => {
	if (!document.hidden && !$('clock').classList.contains('hidden')) updateClock();
});

// ── Icons ──────────────────────────────────────────────────────────────────

function hostOf(url) {
	try {
		const u = new URL(url);
		return /^https?:$/.test(u.protocol) ? u.hostname : '';
	} catch {
		return '';
	}
}

function hashHue(str) {
	let h = 0;
	for (const ch of str) h = (h * 31 + ch.codePointAt(0)) % 360;
	return h;
}

function letterIcon(link) {
	const seed = hostOf(link.url) || link.name || '?';
	const letter = Array.from((link.name || seed).trim())[0] || '?';
	const node = el('span', 'icon icon--letter', letter.toUpperCase());
	node.style.background = `hsl(${hashHue(seed)} 45% 42%)`;
	node.setAttribute('aria-hidden', 'true');
	return node;
}

/** URL иконок, которые не загрузились: при перерисовке сразу показываем букву, без повторного запроса. */
const brokenIcons = new Set();

function imageIcon(src, link) {
	if (brokenIcons.has(src)) return letterIcon(link);
	const img = el('img', 'icon');
	img.alt = '';
	img.loading = 'lazy';
	img.decoding = 'async';
	img.referrerPolicy = 'no-referrer';
	img.addEventListener('error', () => {
		brokenIcons.add(src);
		img.replaceWith(letterIcon(link));
	}, { once: true });
	img.src = src;
	return img;
}

function iconElement(link) {
	const icon = (link.icon || '').trim();
	if (/^https?:\/\//i.test(icon)) return imageIcon(icon, link);
	if (icon) {
		const glyph = el('span', 'icon', icon);
		glyph.setAttribute('aria-hidden', 'true');
		return glyph;
	}
	const host = hostOf(link.url);
	if (host) return imageIcon(`/api/favicon?domain=${encodeURIComponent(host)}`, link);
	return letterIcon(link);
}

// ── Colors ─────────────────────────────────────────────────────────────────

function hexLuminance(color) {
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((color || '').trim());
	if (!m) return null;
	let hex = m[1];
	if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
	const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// ── Render ─────────────────────────────────────────────────────────────────

/** Элемент, который должен получить фокус после следующей перерисовки (для клавиатурных действий). */
let pendingFocus = null;

/**
 * Перерисовывает группы. Новые узлы стартуют с координат своих предшественников,
 * поэтому анимируются только реальные перемещения, а новые группы появляются сразу на месте.
 */
function render() {
	const container = $('groups');
	const previous = {};
	container.querySelectorAll(':scope > .group').forEach((n) => {
		previous[n.dataset.gi] = { left: n.style.left, top: n.style.top };
	});
	const nodes = state.groups.map(renderGroup);
	nodes.forEach((n) => {
		const prev = previous[n.dataset.gi];
		if (prev) Object.assign(n.style, prev);
		else n.classList.add('no-anim');
	});
	container.replaceChildren(...nodes);
	$('empty').classList.toggle('hidden', state.groups.length > 0);
	applySearch();
	groupResizeObserver.disconnect();
	groupResizeObserver.observe(container);
	container.querySelectorAll(':scope > .group').forEach((n) => groupResizeObserver.observe(n));
	if (!container.classList.contains('animated')) requestAnimationFrame(() => container.classList.add('animated'));
	requestAnimationFrame(() => nodes.forEach((n) => n.classList.remove('no-anim')));
	if (pendingFocus) {
		const { gi, li } = pendingFocus;
		const selector = li == null
			? `.group[data-gi="${gi}"] .group-header`
			: `.link-row[data-gi="${gi}"][data-li="${li}"]`;
		document.querySelector(selector)?.focus();
		pendingFocus = null;
	}
}

function renderGroup(group, gi) {
	const node = el('section', 'group');
	node.dataset.gi = gi;
	node.setAttribute('aria-label', group.name);
	node.classList.toggle('group--collapsed', !!group.collapsed);
	node.classList.toggle('group--tiles', group.view === 'tiles');
	node.style.order = group.y;
	if (group.color) {
		node.classList.add('group--custom');
		node.style.setProperty('--group-bg', group.color);
		const lum = hexLuminance(group.color);
		if (lum !== null) node.style.setProperty('--text', lum > 0.55 ? '#1c1c28' : '#eeeef6');
	}

	const header = el('div', 'group-header');
	const collapse = el('button', 'btn-collapse');
	collapse.type = 'button';
	collapse.setAttribute('aria-expanded', String(!group.collapsed));
	collapse.setAttribute('aria-label', group.collapsed ? 'Expand group' : 'Collapse group');
	collapse.appendChild(svgIcon('chevron'));
	collapse.addEventListener('click', (e) => {
		e.stopPropagation();
		toggleCollapse(gi);
	});

	const tools = el('div', 'edit-btns edit-only');
	tools.append(
		iconButton('edit', 'Edit group', () => openGroupModal(gi)),
		iconButton('trash', 'Delete group', () => deleteGroup(gi), 'danger'),
	);
	header.append(collapse, el('h2', 'group-title', group.name), el('span', 'group-count', group.links.length), tools);
	header.addEventListener('click', (e) => {
		if (suppressClick || e.target.closest('button')) return;
		toggleCollapse(gi);
	});
	header.addEventListener('pointerdown', (e) => startMove(e, gi));
	header.addEventListener('keydown', (e) => onGroupKey(e, gi));
	if (isEditing()) {
		header.tabIndex = 0;
		header.title = 'Alt+arrows: move · Alt+Shift+←/→: width · Enter: edit · Delete: remove';
	}

	const list = el('ul', group.view === 'tiles' ? 'links links--tiles' : 'links');
	list.dataset.gi = gi;
	group.links.forEach((link, li) => list.appendChild(renderLink(link, gi, li)));
	list.addEventListener('dragover', onLinkDragOver);
	list.addEventListener('dragleave', onLinkDragLeave);
	list.addEventListener('drop', onLinkDrop);

	const add = el('button', 'btn-add-link edit-only');
	add.type = 'button';
	add.append(svgIcon('plus'), document.createTextNode('Add link'));
	add.addEventListener('click', () => openLinkModal(gi, null));

	const handle = el('div', 'resize-handle resize-handle--x edit-only');
	handle.title = 'Drag to change width';
	handle.addEventListener('pointerdown', (e) => startResize(e, gi));

	node.append(header, list, add, handle);
	return node;
}

function renderLink(link, gi, li) {
	const row = el('li', 'link-row');
	row.dataset.gi = gi;
	row.dataset.li = li;
	row.draggable = isEditing();
	if (isEditing()) {
		row.tabIndex = 0;
		row.title = 'Drag or Alt+arrows to move · Enter: edit · Delete: remove';
	}
	row.addEventListener('keydown', (e) => onLinkKey(e, gi, li));

	const a = el('a', 'link-anchor');
	if (isEditing()) a.tabIndex = -1;
	a.href = link.url;
	a.target = '_blank';
	a.rel = 'noopener noreferrer';
	a.title = `${link.name}\n${link.url}`;
	a.append(iconElement(link), el('span', 'link-name', link.name));

	const grip = el('span', 'drag-grip edit-only');
	grip.appendChild(svgIcon('grip'));

	const tools = el('div', 'edit-btns edit-only');
	tools.append(
		iconButton('edit', `Edit ${link.name}`, () => openLinkModal(gi, li)),
		iconButton('trash', `Delete ${link.name}`, () => deleteLink(gi, li), 'danger'),
	);

	row.append(grip, a, tools);
	row.addEventListener('dragstart', onLinkDragStart);
	row.addEventListener('dragend', onLinkDragEnd);
	return row;
}

// ── Group move / resize (pointer events) ───────────────────────────────────

let gesture = null;
let suppressClick = false;

function startMove(e, gi) {
	if (!isEditing() || isCompact() || e.button !== 0 || e.target.closest('button')) return;
	const node = groupEl(gi);
	const rect = node.getBoundingClientRect();
	gesture = {
		type: 'move',
		gi,
		node,
		startX: e.clientX,
		startY: e.clientY,
		offsetX: e.clientX - rect.left,
		offsetY: e.clientY - rect.top,
		width: rect.width,
		active: false,
		target: null,
	};
}

function startResize(e, gi) {
	if (!isEditing() || isCompact() || e.button !== 0) return;
	e.preventDefault();
	e.stopPropagation();
	const handle = e.currentTarget;
	handle.classList.add('active');
	document.body.classList.add('gesture');
	gesture = { type: 'resize', gi, node: groupEl(gi), handle, w: state.groups[gi].w, active: true };
	layoutPreview = { overrides: {} };
}

function activateMove() {
	const g = gesture;
	g.active = true;
	g.ghost = g.node.cloneNode(true);
	g.ghost.id = 'drag-ghost';
	g.ghost.removeAttribute('data-gi');
	g.ghost.style.width = `${g.width}px`;
	document.body.appendChild(g.ghost);
	g.heights = measureHeights([...document.querySelectorAll('#groups > .group')]);
	g.node.classList.add('dragging');
	document.body.classList.add('gesture');
}

/**
 * Подбирает место в порядке укладки, при котором перетаскиваемая группа окажется ближе всего
 * к положению «призрака» по вертикали.
 */
function bestInsertion(gi, x, targetTop, heights) {
	const base = layoutOrder().filter((i) => i !== gi);
	let best = null;
	for (let i = 0; i <= base.length; i++) {
		const order = [...base.slice(0, i), gi, ...base.slice(i)];
		const { pos } = computeLayout(order, heights, { [gi]: { x } });
		const dist = Math.abs(pos[gi].top - targetTop);
		if (!best || dist < best.dist - 0.5) best = { order, dist };
	}
	return best.order;
}

function updateMove(e) {
	const g = gesture;
	if (!g.active) {
		if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < DRAG_THRESHOLD) return;
		activateMove();
	}
	const left = e.clientX - g.offsetX;
	const top = e.clientY - g.offsetY;
	g.ghost.style.left = `${left}px`;
	g.ghost.style.top = `${top}px`;

	const group = state.groups[g.gi];
	const rect = $('groups').getBoundingClientRect();
	const x = clamp(Math.round((left - rect.left) / columnGeometry().pitch), 0, COLS - group.w);
	const order = bestInsertion(g.gi, x, top - rect.top, g.heights);
	g.target = { x, order };
	layoutPreview = { order, overrides: { [g.gi]: { x } }, heights: g.heights };
	layout();
}

function updateResize(e) {
	const g = gesture;
	const group = state.groups[g.gi];
	const rect = $('groups').getBoundingClientRect();
	const col = Math.floor((e.clientX - rect.left) / columnGeometry().pitch);
	g.w = clamp(col - group.x + 1, 1, COLS - group.x);
	layoutPreview = { overrides: { [g.gi]: { w: g.w } } };
	layout();
}

function endGesture(apply) {
	const g = gesture;
	gesture = null;
	layoutPreview = null;
	document.body.classList.remove('gesture');
	if (!g || !g.active) return;

	suppressClick = true;
	setTimeout(() => { suppressClick = false; }, 0);

	g.ghost?.remove();
	g.handle?.classList.remove('active');

	const group = state.groups[g.gi];
	let changed = false;
	if (apply && g.type === 'move' && g.target) {
		const before = layoutOrder().join();
		if (g.target.x !== group.x || g.target.order.join() !== before) {
			group.x = g.target.x;
			setOrder(g.target.order);
			changed = true;
		}
	}
	if (apply && g.type === 'resize' && g.w !== group.w) {
		group.w = g.w;
		changed = true;
	}
	if (changed) saveConfig();
	render();
}

document.addEventListener('pointermove', (e) => {
	if (!gesture) return;
	if (gesture.type === 'move') updateMove(e);
	else updateResize(e);
});
document.addEventListener('pointerup', () => endGesture(true));
document.addEventListener('pointercancel', () => endGesture(false));

// ── Link drag and drop ─────────────────────────────────────────────────────

let linkDrag = null;

function onLinkDragStart(e) {
	if (!isEditing()) return;
	const row = e.currentTarget;
	linkDrag = { gi: Number(row.dataset.gi), li: Number(row.dataset.li) };
	e.dataTransfer.effectAllowed = 'move';
	e.dataTransfer.setData('text/plain', state.groups[linkDrag.gi].links[linkDrag.li].url);
	requestAnimationFrame(() => row.classList.add('link-row--dragging'));
}

function onLinkDragEnd(e) {
	e.currentTarget.classList.remove('link-row--dragging');
	clearDropMarkers();
	linkDrag = null;
}

function clearDropMarkers() {
	document.querySelectorAll('.drop-before').forEach((n) => n.classList.remove('drop-before'));
	document.querySelectorAll('.drop-end').forEach((n) => n.classList.remove('drop-end'));
}

/** Индекс вставки по позиции курсора: для списка — по вертикали, для плиток — построчно слева направо. */
function dropIndex(list, clientX, clientY) {
	const rows = [...list.querySelectorAll('.link-row')];
	const tiles = list.classList.contains('links--tiles');
	const idx = rows.findIndex((r) => {
		const rect = r.getBoundingClientRect();
		if (!tiles) return clientY < rect.top + rect.height / 2;
		return clientY < rect.top || (clientY < rect.bottom && clientX < rect.left + rect.width / 2);
	});
	return { rows, idx: idx === -1 ? rows.length : idx };
}

function onLinkDragOver(e) {
	if (!linkDrag) return;
	e.preventDefault();
	e.dataTransfer.dropEffect = 'move';
	const list = e.currentTarget;
	const { rows, idx } = dropIndex(list, e.clientX, e.clientY);
	clearDropMarkers();
	if (idx < rows.length) rows[idx].classList.add('drop-before');
	else list.classList.add('drop-end');
}

function onLinkDragLeave(e) {
	if (!e.currentTarget.contains(e.relatedTarget)) clearDropMarkers();
}

function onLinkDrop(e) {
	if (!linkDrag) return;
	e.preventDefault();
	const list = e.currentTarget;
	const toGi = Number(list.dataset.gi);
	let { idx } = dropIndex(list, e.clientX, e.clientY);
	const { gi: fromGi, li: fromLi } = linkDrag;
	clearDropMarkers();
	linkDrag = null;
	if (fromGi === toGi && (idx === fromLi || idx === fromLi + 1)) return;
	const [link] = state.groups[fromGi].links.splice(fromLi, 1);
	if (fromGi === toGi && idx > fromLi) idx--;
	state.groups[toGi].links.splice(idx, 0, link);
	commit();
}

// ── Keyboard editing ───────────────────────────────────────────────────────

function groupsInVisualOrder() {
	return layoutOrder();
}

/** Сдвигает ссылку на позицию вверх/вниз; на краю группы переносит её в соседнюю группу. */
function moveLinkBy(gi, li, dir) {
	const links = state.groups[gi].links;
	const target = li + dir;
	if (target >= 0 && target < links.length) {
		[links[li], links[target]] = [links[target], links[li]];
		pendingFocus = { gi, li: target };
	} else {
		const order = groupsInVisualOrder();
		const next = order[order.indexOf(gi) + dir];
		if (next === undefined) return;
		const [link] = links.splice(li, 1);
		const dest = state.groups[next];
		dest.collapsed = false;
		if (dir < 0) dest.links.push(link);
		else dest.links.unshift(link);
		pendingFocus = { gi: next, li: dir < 0 ? dest.links.length - 1 : 0 };
	}
	commit();
}

function onLinkKey(e, gi, li) {
	if (!isEditing() || e.target !== e.currentTarget) return;
	if (e.altKey && ARROWS[e.key]) {
		e.preventDefault();
		moveLinkBy(gi, li, e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1);
	} else if (e.key === 'Enter') {
		e.preventDefault();
		openLinkModal(gi, li);
	} else if (e.key === 'Delete' || e.key === 'Backspace') {
		e.preventDefault();
		deleteLink(gi, li);
	}
}

/** Переставляет группу выше/ниже ближайшей группы, делящей с ней хотя бы одну колонку. */
function moveInStack(gi, dir) {
	const g = state.groups[gi];
	const overlaps = (o) => o.x < g.x + g.w && g.x < o.x + o.w;
	const order = layoutOrder();
	const pos = order.indexOf(gi);
	let j = pos + dir;
	while (j >= 0 && j < order.length && !overlaps(state.groups[order[j]])) j += dir;
	if (j < 0 || j >= order.length) return false;
	order.splice(pos, 1);
	order.splice(j, 0, gi);
	setOrder(order);
	return true;
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function onGroupKey(e, gi) {
	if (!isEditing() || e.target !== e.currentTarget) return;
	const g = state.groups[gi];
	if (e.altKey && ARROWS[e.key]) {
		e.preventDefault();
		const [dx, dy] = ARROWS[e.key];
		if (dy !== 0 && e.shiftKey) return;
		if (dy !== 0) {
			if (!moveInStack(gi, dy)) return;
		} else if (e.shiftKey) {
			if (g.w + dx < 1 || g.x + g.w + dx > COLS) return;
			g.w += dx;
		} else {
			if (g.x + dx < 0 || g.x + dx + g.w > COLS) return;
			g.x += dx;
		}
		pendingFocus = { gi };
		commit();
	} else if (e.key === 'Enter') {
		e.preventDefault();
		openGroupModal(gi);
	} else if (e.key === 'Delete' || e.key === 'Backspace') {
		e.preventDefault();
		deleteGroup(gi);
	}
}

// ── Edit mode ──────────────────────────────────────────────────────────────

function setEditing(on) {
	document.body.classList.toggle('editing', on);
	const btn = $('btn-edit');
	btn.textContent = on ? 'Done' : 'Edit';
	btn.setAttribute('aria-pressed', String(on));
	if (on && $('search').value) $('search').value = '';
	render();
}

$('btn-edit').addEventListener('click', () => setEditing(!isEditing()));

// ── Group & link actions ───────────────────────────────────────────────────

function addGroup() {
	state.groups.push({
		name: 'New group', color: '', collapsed: false, links: [],
		x: lowestColumn(DEFAULT_GROUP_W), y: state.groups.length, w: DEFAULT_GROUP_W, h: 1,
	});
	commit();
	openGroupModal(state.groups.length - 1, true);
}

$('btn-add-group').addEventListener('click', addGroup);
$('empty-add').addEventListener('click', () => {
	setEditing(true);
	addGroup();
});

function deleteGroup(gi) {
	const [removed] = state.groups.splice(gi, 1);
	commit();
	toast(`Group “${removed.name}” deleted`, {
		action: {
			label: 'Undo',
			run: () => {
				state.groups.splice(Math.min(gi, state.groups.length), 0, removed);
				normalizeLayout();
				commit();
			},
		},
	});
}

function deleteLink(gi, li) {
	const group = state.groups[gi];
	const [removed] = group.links.splice(li, 1);
	commit();
	toast(`Link “${removed.name}” deleted`, {
		action: {
			label: 'Undo',
			run: () => {
				if (!state.groups.includes(group)) return;
				group.links.splice(Math.min(li, group.links.length), 0, removed);
				commit();
			},
		},
	});
}

function toggleCollapse(gi) {
	state.groups[gi].collapsed = !state.groups[gi].collapsed;
	commit();
}

// ── Dialogs ────────────────────────────────────────────────────────────────

document.querySelectorAll('dialog').forEach((dialog) => {
	dialog.querySelectorAll('[data-close]').forEach((btn) => {
		btn.addEventListener('click', () => dialog.close('cancel'));
	});
	dialog.addEventListener('click', (e) => {
		if (e.target === dialog) dialog.close('cancel');
	});
});

function normalizeUrl(raw) {
	let v = raw.trim();
	if (!v) return null;
	if (/^[\w.-]+:\d+(\/|$)/.test(v) || !/^[a-z][a-z0-9+.-]*:/i.test(v)) {
		const local = /^(localhost|127\.|\[::1\])/i.test(v);
		v = `${local ? 'http' : 'https'}://${v}`;
	}
	try {
		const u = new URL(v);
		if (['javascript:', 'data:', 'vbscript:', 'blob:'].includes(u.protocol)) return null;
		return v;
	} catch {
		return null;
	}
}

let linkCtx = null;

function openLinkModal(gi, li) {
	linkCtx = { gi, li };
	const link = li === null ? { name: '', url: '', icon: '' } : state.groups[gi].links[li];
	$('modal-link-title').textContent = li === null ? 'Add link' : 'Edit link';
	$('link-name').value = link.name;
	$('link-url').value = link.url;
	$('link-icon').value = link.icon || '';
	$('link-url').setCustomValidity('');
	$('modal-link').showModal();
	(li === null ? $('link-url') : $('link-name')).focus();
}

$('link-url').addEventListener('input', () => $('link-url').setCustomValidity(''));

$('form-link').addEventListener('submit', (e) => {
	e.preventDefault();
	const urlInput = $('link-url');
	const url = normalizeUrl(urlInput.value);
	if (!url) {
		urlInput.setCustomValidity('Enter a valid URL, e.g. https://example.com');
		urlInput.reportValidity();
		return;
	}
	const name = $('link-name').value.trim() || hostOf(url).replace(/^www\./, '') || url;
	const link = { name, url, icon: $('link-icon').value.trim() };
	const { gi, li } = linkCtx;
	if (li === null) state.groups[gi].links.push(link);
	else state.groups[gi].links[li] = link;
	$('modal-link').close('saved');
	commit();
});

let groupCtx = null;

function openGroupModal(gi, isNew = false) {
	groupCtx = gi;
	const group = state.groups[gi];
	$('modal-group-title').textContent = isNew ? 'New group' : 'Edit group';
	$('group-name').value = group.name;
	const color = group.color || '';
	$('group-color-value').value = color;
	if (/^#[0-9a-f]{6}$/i.test(color)) $('group-color-picker').value = color;
	const view = group.view === 'tiles' ? 'tiles' : 'list';
	document.querySelector(`input[name="group-view"][value="${view}"]`).checked = true;
	$('modal-group').showModal();
	$('group-name').select();
}

$('group-color-picker').addEventListener('input', (e) => {
	$('group-color-value').value = e.target.value;
});
$('group-color-clear').addEventListener('click', () => {
	$('group-color-value').value = '';
});

$('form-group').addEventListener('submit', (e) => {
	e.preventDefault();
	const name = $('group-name').value.trim();
	if (!name) {
		$('group-name').reportValidity();
		return;
	}
	const group = state.groups[groupCtx];
	group.name = name;
	group.color = $('group-color-value').value.trim();
	group.view = document.querySelector('input[name="group-view"]:checked').value === 'tiles' ? 'tiles' : '';
	$('modal-group').close('saved');
	commit();
});

// ── Settings dialog ────────────────────────────────────────────────────────

let pendingBg = null;

function resetPendingBg() {
	if (pendingBg) URL.revokeObjectURL(pendingBg.previewUrl);
	pendingBg = null;
	$('bg-file').value = '';
}

$('btn-settings').addEventListener('click', () => {
	resetPendingBg();
	const v = state.background || '';
	$('bg-value').value = v;
	$('bg-color-picker').value = /^#[0-9a-f]{6}$/i.test(v) ? v : DEFAULT_BG;
	$('search-url').value = state.search_url || DEFAULT_SEARCH_URL;
	$('search-url').setCustomValidity('');
	const header = headerOptions();
	$('show-search').checked = header.search;
	$('show-time').checked = header.time;
	$('show-date').checked = header.date;
	$('clock-size').value = header.size;
	syncClockSizeControl();
	$('modal-settings').returnValue = '';
	$('modal-settings').showModal();
});

$('bg-color-picker').addEventListener('input', (e) => {
	resetPendingBg();
	$('bg-value').value = e.target.value;
	applyBackground(e.target.value);
});

$('bg-value').addEventListener('input', (e) => {
	resetPendingBg();
	applyBackground(e.target.value);
});

$('bg-file').addEventListener('change', (e) => {
	const file = e.target.files[0];
	if (!file) return;
	if (pendingBg) URL.revokeObjectURL(pendingBg.previewUrl);
	pendingBg = { file, previewUrl: URL.createObjectURL(file) };
	$('bg-value').value = '';
	applyBackground(`url("${pendingBg.previewUrl}")`);
});

$('search-url').addEventListener('input', () => $('search-url').setCustomValidity(''));
/** Настройки шапки из формы — для предпросмотра и сохранения. */
function formHeaderOptions() {
	return {
		search: $('show-search').checked,
		time: $('show-time').checked,
		date: $('show-date').checked,
		size: Number($('clock-size').value) || DEFAULT_CLOCK_SIZE,
	};
}

function syncClockSizeControl() {
	$('clock-size-value').textContent = `${$('clock-size').value}%`;
	$('clock-size').disabled = !$('show-time').checked && !$('show-date').checked;
}

['show-search', 'show-time', 'show-date', 'clock-size'].forEach((id) => {
	$(id).addEventListener('input', () => {
		syncClockSizeControl();
		applyHeader(formHeaderOptions());
	});
});

$('modal-settings').addEventListener('close', () => {
	if ($('modal-settings').returnValue !== 'saved') {
		resetPendingBg();
		applyBackground();
		applyHeader();
	}
});

$('form-settings').addEventListener('submit', async (e) => {
	e.preventDefault();
	const searchInput = $('search-url');
	const searchUrl = searchInput.value.trim() || DEFAULT_SEARCH_URL;
	if (!/^https?:\/\//i.test(searchUrl)) {
		searchInput.setCustomValidity('Must start with http:// or https://');
		searchInput.reportValidity();
		return;
	}
	let background = $('bg-value').value.trim();
	if (pendingBg) {
		try {
			const fd = new FormData();
			fd.append('image', pendingBg.file);
			const res = await api('/api/upload/background', { method: 'POST', body: fd });
			const { url } = await res.json();
			background = `url(${url})`;
		} catch (err) {
			toast(`Upload failed: ${err.message}`, { error: true, timeout: 8000 });
			return;
		}
	}
	state.background = background;
	state.search_url = searchUrl;
	const header = formHeaderOptions();
	state.hide_search = !header.search;
	state.hide_time = !header.time;
	state.hide_date = !header.date;
	state.clock_size = header.size === DEFAULT_CLOCK_SIZE ? 0 : header.size;
	$('modal-settings').returnValue = 'saved';
	$('modal-settings').close('saved');
	resetPendingBg();
	applyBackground();
	applyHeader();
	saveConfig();
});

// ── Search ─────────────────────────────────────────────────────────────────

let searchMatches = [];
let searchActive = 0;

function applySearch() {
	const q = $('search').value.trim().toLowerCase();
	document.body.classList.toggle('searching', q !== '');
	searchMatches = [];
	document.querySelectorAll('.group').forEach((node) => {
		const group = state.groups[node.dataset.gi];
		const groupHit = q !== '' && group.name.toLowerCase().includes(q);
		let any = false;
		node.querySelectorAll('.link-row').forEach((row) => {
			const link = group.links[row.dataset.li];
			const hit = !q || groupHit
				|| link.name.toLowerCase().includes(q)
				|| link.url.toLowerCase().includes(q);
			row.classList.toggle('search-hidden', !hit);
			row.classList.remove('search-active');
			if (q && hit) {
				searchMatches.push({ row, link });
				any = true;
			}
		});
		node.classList.toggle('search-hidden', q !== '' && !any);
	});
	searchActive = clamp(searchActive, 0, Math.max(0, searchMatches.length - 1));
	const active = searchMatches[searchActive];
	if (active) active.row.classList.add('search-active');
	$('search-hint').textContent = !q ? '' : active ? `↵ ${active.link.name}` : '↵ search the web';
	layout();
}

function openUrl(url, newTab) {
	if (newTab) window.open(url, '_blank', 'noopener');
	else window.location.href = url;
}

$('search').addEventListener('input', () => {
	searchActive = 0;
	applySearch();
});

$('search').addEventListener('keydown', (e) => {
	const q = $('search').value.trim();
	if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
		if (!searchMatches.length) return;
		e.preventDefault();
		const step = e.key === 'ArrowDown' ? 1 : -1;
		searchActive = (searchActive + step + searchMatches.length) % searchMatches.length;
		applySearch();
		searchMatches[searchActive]?.row.scrollIntoView({ block: 'nearest' });
	} else if (e.key === 'Enter' && q) {
		e.preventDefault();
		const newTab = e.metaKey || e.ctrlKey;
		const match = searchMatches[searchActive];
		if (match) {
			openUrl(match.link.url, newTab);
		} else {
			const tpl = state.search_url || DEFAULT_SEARCH_URL;
			const encoded = encodeURIComponent(q);
			openUrl(tpl.includes('%s') ? tpl.replaceAll('%s', encoded) : tpl + encoded, newTab);
		}
	} else if (e.key === 'Escape') {
		$('search').value = '';
		applySearch();
		$('search').blur();
	}
});

// ── Global keyboard ────────────────────────────────────────────────────────

document.addEventListener('keydown', (e) => {
	if (document.querySelector('dialog[open]')) return;
	if (e.key === 'Escape' && gesture) {
		endGesture(false);
		return;
	}
	const target = e.target;
	const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
	if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
	if (e.key === 'Escape' && isEditing()) {
		setEditing(false);
	} else if (state.hide_search) {
		return;
	} else if (e.key === '/') {
		e.preventDefault();
		$('search').focus();
	} else if (e.key.length === 1 && !isEditing() && target === document.body) {
		$('search').focus();
	}
});

// ── Init ───────────────────────────────────────────────────────────────────

loadConfig();
