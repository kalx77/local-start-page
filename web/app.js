'use strict';

const COLS = 12;
const CONFIG_VERSION = 2;
const DEFAULT_CLOCK_SIZE = 100;
const DEFAULT_BG = '#0f0f1a';
const DEFAULT_SEARCH_URL = 'https://www.google.com/search?q=%s';
const DEFAULT_GROUP_W = 3;
const DRAG_THRESHOLD = 4;
const MIN_ROW_PX = 120;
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

// ── Layout ─────────────────────────────────────────────────────────────────

function addCells(set, x, y, w, h) {
	for (let dy = 0; dy < h; dy++)
		for (let dx = 0; dx < w; dx++)
			set.add(`${x + dx},${y + dy}`);
}

function occupiedCells(excludeIdx = -1) {
	const cells = new Set();
	state.groups.forEach((g, i) => {
		if (i !== excludeIdx) addCells(cells, g.x, g.y, g.w, g.h);
	});
	return cells;
}

function fits(x, y, w, h, occupied) {
	if (x < 0 || y < 0 || x + w > COLS || y + h > MAX_ROWS) return false;
	for (let dy = 0; dy < h; dy++)
		for (let dx = 0; dx < w; dx++)
			if (occupied.has(`${x + dx},${y + dy}`)) return false;
	return true;
}

function findFreeSlot(w, h, occupied = occupiedCells()) {
	for (let y = 0; y < MAX_ROWS; y++)
		for (let x = 0; x + w <= COLS; x++)
			if (fits(x, y, w, h, occupied)) return { x, y };
	return { x: 0, y: MAX_ROWS - h };
}

/** Приводит размеры к допустимым и раздвигает пересекающиеся группы. Возвращает true, если что-то поменялось. */
function normalizeLayout() {
	const occupied = new Set();
	let changed = false;
	state.groups.forEach((g) => {
		const w = clamp(Number.isInteger(g.w) && g.w > 0 ? g.w : DEFAULT_GROUP_W, 1, COLS);
		const h = clamp(Number.isInteger(g.h) && g.h > 0 ? g.h : 1, 1, MAX_ROWS);
		const x = Number.isInteger(g.x) ? g.x : -1;
		const y = Number.isInteger(g.y) ? g.y : -1;
		if (g.w !== w || g.h !== h) changed = true;
		g.w = w;
		g.h = h;
		if (fits(x, y, w, h, occupied)) {
			g.x = x;
			g.y = y;
		} else {
			const slot = findFreeSlot(w, h, occupied);
			g.x = slot.x;
			g.y = slot.y;
			changed = true;
		}
		addCells(occupied, g.x, g.y, g.w, g.h);
	});
	return changed;
}

function placeGroup(node, g, w = g.w, h = g.h, x = g.x, y = g.y) {
	node.style.setProperty('--col', `${x + 1} / span ${w}`);
	node.style.setProperty('--row', `${y + 1} / span ${h}`);
	node.style.setProperty('--w', w);
	node.style.order = y * COLS + x;
}

function gridMetrics() {
	const grid = $('groups');
	const rect = grid.getBoundingClientRect();
	const cs = getComputedStyle(grid);
	const colGap = parseFloat(cs.columnGap) || 0;
	const rowGap = parseFloat(cs.rowGap) || 0;
	const rows = cs.gridTemplateRows.split(' ').map(parseFloat).filter((n) => !Number.isNaN(n));
	return { rect, rowGap, rows, colPitch: (rect.width + colGap) / COLS };
}

function rowFromY(m, y) {
	let top = m.rect.top;
	for (let i = 0; i < m.rows.length; i++) {
		const bottom = top + m.rows[i];
		if (y < bottom + m.rowGap / 2) return i;
		top = bottom + m.rowGap;
	}
	return m.rows.length + Math.max(0, Math.floor((y - top) / (MIN_ROW_PX + m.rowGap)));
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

function render() {
	const container = $('groups');
	container.replaceChildren(...state.groups.map(renderGroup));
	$('empty').classList.toggle('hidden', state.groups.length > 0);
	applySearch();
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
	placeGroup(node, group);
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
		header.title = 'Alt+arrows: move · Alt+Shift+arrows: resize · Enter: edit · Delete: remove';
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

	const handleX = el('div', 'resize-handle resize-handle--x edit-only');
	handleX.title = 'Drag to change width';
	handleX.addEventListener('pointerdown', (e) => startResize(e, gi, 'x'));
	const handleY = el('div', 'resize-handle resize-handle--y edit-only');
	handleY.title = 'Drag to change height';
	handleY.addEventListener('pointerdown', (e) => startResize(e, gi, 'y'));

	node.append(header, list, add, handleX, handleY);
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

function startResize(e, gi, axis) {
	if (!isEditing() || isCompact() || e.button !== 0) return;
	e.preventDefault();
	e.stopPropagation();
	const g = state.groups[gi];
	const node = groupEl(gi);
	const handle = e.currentTarget;
	handle.classList.add('active');
	document.body.classList.add('gesture');
	gesture = {
		type: axis === 'x' ? 'resize-x' : 'resize-y',
		gi,
		node,
		handle,
		startY: e.clientY,
		startH: g.h,
		rowH: node.getBoundingClientRect().height / g.h,
		w: g.w,
		h: g.h,
		active: true,
	};
}

function activateMove() {
	const g = gesture;
	g.active = true;
	g.ghost = g.node.cloneNode(true);
	g.ghost.id = 'drag-ghost';
	g.ghost.removeAttribute('data-gi');
	g.ghost.style.width = `${g.width}px`;
	document.body.appendChild(g.ghost);
	g.placeholder = el('div', 'drop-placeholder');
	$('groups').appendChild(g.placeholder);
	g.node.classList.add('dragging');
	document.body.classList.add('gesture');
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
	const m = gridMetrics();
	const x = clamp(Math.round((left - m.rect.left) / m.colPitch), 0, COLS - group.w);
	const y = clamp(rowFromY(m, top + 16), 0, MAX_ROWS - group.h);
	const blocked = !fits(x, y, group.w, group.h, occupiedCells(g.gi));
	g.target = { x, y, blocked };
	placeGroup(g.placeholder, group, group.w, group.h, x, y);
	g.placeholder.classList.toggle('blocked', blocked);
}

function updateResizeX(e) {
	const g = gesture;
	const group = state.groups[g.gi];
	const m = gridMetrics();
	const col = Math.floor((e.clientX - m.rect.left) / m.colPitch);
	let w = clamp(col - group.x + 1, 1, COLS - group.x);
	const occupied = occupiedCells(g.gi);
	while (w > 1 && !fits(group.x, group.y, w, group.h, occupied)) w--;
	g.w = w;
	placeGroup(g.node, group, w, group.h);
}

function updateResizeY(e) {
	const g = gesture;
	const group = state.groups[g.gi];
	let h = Math.max(1, Math.round(g.startH + (e.clientY - g.startY) / g.rowH));
	const occupied = occupiedCells(g.gi);
	while (h > 1 && !fits(group.x, group.y, group.w, h, occupied)) h--;
	g.h = h;
	placeGroup(g.node, group, group.w, h);
}

function endGesture(apply) {
	const g = gesture;
	gesture = null;
	document.body.classList.remove('gesture');
	if (!g || !g.active) return;

	suppressClick = true;
	setTimeout(() => { suppressClick = false; }, 0);

	g.ghost?.remove();
	g.placeholder?.remove();
	g.handle?.classList.remove('active');

	const group = state.groups[g.gi];
	let changed = false;
	if (apply && g.type === 'move' && g.target && !g.target.blocked
		&& (g.target.x !== group.x || g.target.y !== group.y)) {
		group.x = g.target.x;
		group.y = g.target.y;
		changed = true;
	}
	if (apply && g.type === 'resize-x' && g.w !== group.w) {
		group.w = g.w;
		changed = true;
	}
	if (apply && g.type === 'resize-y' && g.h !== group.h) {
		group.h = g.h;
		changed = true;
	}
	if (changed) saveConfig();
	render();
}

document.addEventListener('pointermove', (e) => {
	if (!gesture) return;
	if (gesture.type === 'move') updateMove(e);
	else if (gesture.type === 'resize-x') updateResizeX(e);
	else updateResizeY(e);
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
	return state.groups
		.map((g, i) => i)
		.sort((a, b) => state.groups[a].y - state.groups[b].y || state.groups[a].x - state.groups[b].x);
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

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function onGroupKey(e, gi) {
	if (!isEditing() || e.target !== e.currentTarget) return;
	const g = state.groups[gi];
	if (e.altKey && ARROWS[e.key]) {
		e.preventDefault();
		const [dx, dy] = ARROWS[e.key];
		const next = e.shiftKey
			? { x: g.x, y: g.y, w: g.w + dx, h: g.h + dy }
			: { x: g.x + dx, y: g.y + dy, w: g.w, h: g.h };
		if (next.w < 1 || next.h < 1 || !fits(next.x, next.y, next.w, next.h, occupiedCells(gi))) return;
		Object.assign(g, next);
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
	const slot = findFreeSlot(DEFAULT_GROUP_W, 1);
	state.groups.push({
		name: 'New group', color: '', collapsed: false, links: [],
		x: slot.x, y: slot.y, w: DEFAULT_GROUP_W, h: 1,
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
