'use strict';

/**
 * Сквозной тест стартовой страницы в настоящем браузере (headless Chrome).
 * Запускается через e2e/run.sh: скрипт собирает бинарь, поднимает сервер на временном конфиге и задаёт BASE_URL.
 */

const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const BASE = process.env.BASE_URL || 'http://localhost:1299';
const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'screenshots');
const BG = path.join(ROOT, 'web', 'background-default.png');
const CHROME = process.env.CHROME_PATH || (process.platform === 'darwin'
	? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
	: '/usr/bin/google-chrome');

fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, extra = '') {
	results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = async (page) => page.evaluate(async () => (await fetch('/api/config')).json());

/** Прямоугольники видимых групп относительно контейнера, по индексу группы. */
const groupRects = (page) => page.evaluate(() => {
	const box = document.getElementById('groups').getBoundingClientRect();
	const out = {};
	document.querySelectorAll('#groups > .group').forEach((n) => {
		if (n.offsetParent === null) return;
		const r = n.getBoundingClientRect();
		out[n.dataset.gi] = {
			top: r.top - box.top,
			bottom: r.bottom - box.top,
			left: r.left - box.left,
			right: r.right - box.left,
		};
	});
	return out;
});

function overlaps(rects) {
	const list = Object.entries(rects);
	for (let i = 0; i < list.length; i++)
		for (let j = i + 1; j < list.length; j++) {
			const [a, b] = [list[i][1], list[j][1]];
			if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
				return `${list[i][0]}×${list[j][0]}`;
		}
	return '';
}

const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

(async () => {
	const browser = await puppeteer.launch({
		executablePath: CHROME,
		headless: true,
		args: ['--no-first-run'],
	});
	const page = await browser.newPage();
	await page.setViewport({ width: 1400, height: 900 });
	await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
	const errors = [];
	page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
	page.on('console', (m) => {
		if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push('console: ' + m.text());
	});
	const faviconHits = {};
	let pageLoads = 0;
	page.on('load', () => { pageLoads += 1; });
	page.on('request', (r) => {
		const u = new URL(r.url());
		if (u.pathname === '/api/favicon') {
			const d = u.searchParams.get('domain');
			faviconHits[d] = (faviconHits[d] || 0) + 1;
		}
	});

	await page.goto(BASE, { waitUntil: 'networkidle0' });
	await sleep(1500);

	// Раскладка «столбиками»: группа без координат встаёт прямо под группой своей колонки с отступом 16px
	let c = await cfg(page);
	let rects = await groupRects(page);
	check('orphan group stacks right under the group above', c.groups[2].w === 3 && c.groups[2].x === 0
		&& near(rects[2].top, rects[0].bottom + 16) && !overlaps(rects),
		JSON.stringify({ orphanTop: rects[2].top, devBottom: rects[0].bottom, overlap: overlaps(rects) }));
	check('version and search_url saved', c.version === 2 && c.search_url.includes('%s'));

	// Часы
	const clock = await page.evaluate(() => ({
		hidden: document.getElementById('clock').classList.contains('hidden'),
		time: document.getElementById('clock-time').textContent,
		date: document.getElementById('clock-date').textContent,
	}));
	check('clock shows time and date', !clock.hidden && /^\d{1,2}[:.]\d{2}/.test(clock.time) && clock.date.length > 5,
		`${clock.time} / ${clock.date}`);

	// Фавиконки через локальный прокси, без google.com
	const iconSrcs = await page.$$eval('img.icon', (imgs) => imgs.map((i) => i.src));
	check('no google favicon requests', iconSrcs.every((s) => !s.includes('google.com')), iconSrcs.join(' '));
	const letters = await page.$$eval('.icon--letter', (n) => n.map((x) => x.textContent));
	check('letter fallback for localhost link', letters.includes('L'), letters.join(','));
	await page.screenshot({ path: `${SHOTS}/1-dark.png` });

	// Поиск
	await page.focus('#search');
	await page.keyboard.type('hack');
	await sleep(100);
	const visibleRows = await page.$$eval('.link-row:not(.search-hidden)', (r) => r.map((x) => x.innerText.trim()));
	const hint = await page.$eval('#search-hint', (n) => n.textContent);
	check('search filters links', visibleRows.length === 1 && visibleRows[0].includes('Hacker'), visibleRows.join('|'));
	rects = await groupRects(page);
	check('search compacts visible groups to the top', Object.keys(rects).length === 1 && near(Object.values(rects)[0].top, 0),
		JSON.stringify(rects));
	check('search hint shows match', hint.includes('Hacker News'), hint);
	await page.screenshot({ path: `${SHOTS}/2-search.png` });
	await page.keyboard.press('Escape');
	const allBack = await page.$$eval('.link-row:not(.search-hidden)', (r) => r.length);
	check('escape clears search', allBack === 6, String(allBack));

	await page.focus('#search');
	await page.keyboard.type('zzzz');
	const webHint = await page.$eval('#search-hint', (n) => n.textContent);
	check('no match → web search hint', webHint.includes('search the web'), webHint);
	await page.keyboard.press('Escape');

	// Сворачивание
	await page.click('.group[data-gi="1"] .group-title');
	await sleep(300);
	c = await cfg(page);
	check('collapse via header click', c.groups[1].collapsed === true);
	await page.click('.group[data-gi="1"] .btn-collapse');
	await sleep(300);
	c = await cfg(page);
	check('expand via chevron', c.groups[1].collapsed === false);

	// Режим редактирования: перенос группы
	await page.click('#btn-edit');
	const editLabel = await page.$eval('#btn-edit', (b) => b.textContent);
	check('edit button shows Done', editLabel === 'Done');
	const src = await page.$('.group[data-gi="0"] .group-header');
	const sb = await src.boundingBox();
	const grid = await (await page.$('#groups')).boundingBox();
	await page.mouse.move(sb.x + 40, sb.y + 10);
	await page.mouse.down();
	await page.mouse.move(sb.x + 60, sb.y + 20, { steps: 3 });
	const placeholder = await page.$('#groups > .group.dragging');
	check('drop placeholder appears while dragging', !!placeholder);
	const targetX = grid.x + (grid.width / 12) * 9 + 40;
	await page.mouse.move(targetX, sb.y + 10, { steps: 10 });
	await page.screenshot({ path: `${SHOTS}/3-dragging.png` });
	await page.mouse.up();
	await sleep(400);
	c = await cfg(page);
	rects = await groupRects(page);
	check('group moved to column 9', c.groups[0].x === 9 && near(rects[0].top, 0), JSON.stringify(c.groups[0].x));
	check('drag did not toggle collapse', c.groups[0].collapsed === false);
	check('group below moves up when the one above leaves', near(rects[2].top, 0), String(rects[2].top));

	// Перенос под другую группу: встаёт ровно под ней с отступом
	const newsHeader = await (await page.$('.group[data-gi="1"] .group-header')).boundingBox();
	const devBox = await (await page.$('.group[data-gi="0"]')).boundingBox();
	await page.mouse.move(newsHeader.x + 30, newsHeader.y + 10);
	await page.mouse.down();
	await page.mouse.move(newsHeader.x + 50, newsHeader.y + 20, { steps: 3 });
	await page.mouse.move(devBox.x + 30, devBox.y + devBox.height + 40, { steps: 12 });
	await page.screenshot({ path: `${SHOTS}/3a-stacking.png` });
	await page.mouse.up();
	await sleep(400);
	c = await cfg(page);
	rects = await groupRects(page);
	check('dropped group stacks under another with 16px gap', c.groups[1].x === 9 && near(rects[1].top, rects[0].bottom + 16)
		&& !overlaps(rects), JSON.stringify({ x: c.groups[1].x, top: rects[1].top, above: rects[0].bottom }));

	// Ссылка в верхней группе сдвигает нижнюю
	const newsTopBefore = rects[1].top;
	await page.evaluate(() => {
		state.groups[0].links.push({ name: 'Extra', url: 'https://example.org', icon: '' });
		commit();
	});
	await sleep(400);
	rects = await groupRects(page);
	const newsTopGrown = rects[1].top;
	await page.evaluate(() => {
		state.groups[0].links.pop();
		commit();
	});
	await sleep(400);
	rects = await groupRects(page);
	check('growing upper group pushes the lower one down and back', newsTopGrown > newsTopBefore + 20
		&& near(rects[1].top, newsTopBefore), `${newsTopBefore} → ${newsTopGrown} → ${rects[1].top}`);

	// Изменение ширины
	const handle = await (await page.$('.group[data-gi="1"] .resize-handle--x')).boundingBox();
	await page.mouse.move(handle.x + 4, handle.y + 10);
	await page.mouse.down();
	await page.mouse.move(handle.x - (grid.width / 12) * 1.2, handle.y + 10, { steps: 8 });
	await page.mouse.up();
	await sleep(400);
	c = await cfg(page);
	check('resize width 3 → 2', c.groups[1].w === 2, String(c.groups[1].w));

	// Длинные имена переносятся, а не обрезаются
	const wrapInfo = await page.evaluate(() => {
		const nodes = [...document.querySelectorAll('.group-title, .link-name')];
		const overflowing = nodes.filter((n) => n.scrollWidth > n.clientWidth + 1).map((n) => n.textContent);
		const hn = nodes.find((n) => n.textContent === 'Hacker News');
		return { overflowing, hnLines: hn ? Math.round(hn.getBoundingClientRect().height / 20) : 0 };
	});
	check('names wrap instead of being cut', wrapInfo.overflowing.length === 0 && wrapInfo.hnLines >= 2,
		`overflowing=${wrapInfo.overflowing.join('|')} hnLines=${wrapInfo.hnLines}`);
	await page.screenshot({ path: `${SHOTS}/3b-wrapped-names.png` });

	// Добавление ссылки без схемы и без имени
	await page.click('.group[data-gi="1"] .btn-add-link');
	await page.waitForSelector('#modal-link[open]');
	await page.type('#link-url', 'www.example.com/path');
	await page.keyboard.press('Enter');
	await sleep(400);
	c = await cfg(page);
	const added = c.groups[1].links.at(-1);
	check('link URL normalized and name derived', added.url === 'https://www.example.com/path' && added.name === 'example.com',
		JSON.stringify(added));

	// javascript: отклоняется
	await page.click('.group[data-gi="1"] .btn-add-link');
	await page.waitForSelector('#modal-link[open]');
	await page.type('#link-url', 'javascript:alert(1)');
	await page.keyboard.press('Enter');
	await sleep(200);
	const stillOpen = await page.$('#modal-link[open]');
	check('javascript: URL rejected', !!stillOpen);
	await page.keyboard.press('Escape');
	await sleep(100);

	// Удаление ссылки и отмена
	const before = (await cfg(page)).groups[1].links.length;
	await page.click('.group[data-gi="1"] .link-row:last-child .icon-btn.danger');
	await sleep(300);
	const afterDel = (await cfg(page)).groups[1].links.length;
	await page.screenshot({ path: `${SHOTS}/4-edit-toast.png` });
	await page.click('.toast-action');
	await sleep(400);
	const afterUndo = (await cfg(page)).groups[1].links.length;
	check('delete link + undo', afterDel === before - 1 && afterUndo === before, `${before}/${afterDel}/${afterUndo}`);

	// Перетаскивание ссылки между группами (HTML5 DnD)
	const fromRow = await page.$('.group[data-gi="1"] .link-row');
	const toList = await page.$('.group[data-gi="2"] .links');
	await page.setDragInterception(true);
	await fromRow.dragAndDrop(toList);
	await page.setDragInterception(false);
	await sleep(400);
	c = await cfg(page);
	const movedLink = c.groups[2].links.map((l) => l.name);
	check('link dragged to another group', movedLink.includes('Yandex'), movedLink.join(','));

	// Новая группа
	await page.click('#btn-add-group');
	await page.waitForSelector('#modal-group[open]');
	await page.keyboard.type('Tools');
	await page.keyboard.press('Enter');
	await sleep(400);
	c = await cfg(page);
	const tools = c.groups.at(-1);
	rects = await groupRects(page);
	check('new group added with name', tools.name === 'Tools' && tools.w === 3 && !overlaps(rects),
		JSON.stringify({ x: tools.x, y: tools.y, overlap: overlaps(rects) }));

	// Клавиатура: перестановка ссылки Alt+↓ и фокус остаётся на ней
	c = await cfg(page);
	const firstName = c.groups[0].links[0].name;
	await page.focus('.link-row[data-gi="0"][data-li="0"]');
	await page.keyboard.down('Alt');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.up('Alt');
	await sleep(400);
	c = await cfg(page);
	const focused = await page.evaluate(() => {
		const a = document.activeElement;
		return a && a.classList.contains('link-row') ? `${a.dataset.gi}:${a.dataset.li}` : String(a && a.tagName);
	});
	check('Alt+↓ moves link and keeps focus', c.groups[0].links[1].name === firstName && focused === '0:1',
		`${c.groups[0].links.map((l) => l.name).join(',')} focus=${focused}`);

	// Клавиатура: Alt+↓ ставит группу под соседа по колонке
	await page.focus('.group[data-gi="0"] .group-header');
	await page.keyboard.down('Alt');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.up('Alt');
	await sleep(400);
	rects = await groupRects(page);
	check('Alt+↓ on group header moves it below its neighbour', near(rects[0].top, rects[1].bottom + 16) && near(rects[1].top, 0),
		JSON.stringify({ dev: rects[0].top, news: rects[1].top }));
	await page.keyboard.down('Alt');
	await page.keyboard.press('ArrowUp');
	await page.keyboard.up('Alt');
	await sleep(400);
	rects = await groupRects(page);
	check('Alt+↑ moves it back on top', near(rects[0].top, 0), String(rects[0].top));

	// Клавиатура: Enter открывает редактирование ссылки
	await page.focus('.link-row[data-gi="0"][data-li="0"]');
	await page.keyboard.press('Enter');
	const linkDialog = await page.waitForSelector('#modal-link[open]', { timeout: 2000 }).catch(() => null);
	check('Enter on link row opens edit dialog', !!linkDialog);
	await page.keyboard.press('Escape');
	await sleep(100);

	// Вид плитками
	await page.click('.group[data-gi="0"] .group-header .icon-btn');
	await page.waitForSelector('#modal-group[open]');
	await page.click('#modal-group .segmented label:nth-child(2)');
	await page.click('#form-group .btn-primary');
	await sleep(400);
	c = await cfg(page);
	const tileTops = await page.$$eval('.group[data-gi="0"] .link-row',
		(rows) => rows.map((r) => Math.round(r.getBoundingClientRect().top)));
	check('group switched to tiles', c.groups[0].view === 'tiles' && !!(await page.$('.group--tiles .links--tiles')),
		String(c.groups[0].view));
	check('tiles laid out in a row', tileTops.length > 1 && tileTops.every((t) => t === tileTops[0]), tileTops.join(','));
	const tileFirst = c.groups[0].links[0].name;
	await page.focus('.link-row[data-gi="0"][data-li="0"]');
	await page.keyboard.down('Alt');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.up('Alt');
	await sleep(400);
	c = await cfg(page);
	check('Alt+→ moves tile', c.groups[0].links[1].name === tileFirst, c.groups[0].links.map((l) => l.name).join(','));
	await page.screenshot({ path: `${SHOTS}/4b-tiles-edit.png` });

	// Настройки: предпросмотр и откат
	await page.click('#btn-settings');
	await page.waitForSelector('#modal-settings[open]');
	await page.$eval('#bg-value', (i) => { i.value = '#550000'; i.dispatchEvent(new Event('input')); });
	const preview = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
	await page.keyboard.press('Escape');
	await sleep(200);
	const restored = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
	check('settings preview + cancel restores', preview === 'rgb(85, 0, 0)' && restored !== preview, `${preview} → ${restored}`);

	// Загрузка фона: до Save на сервер ничего не уходит
	await page.click('#btn-settings');
	await page.waitForSelector('#modal-settings[open]');
	const input = await page.$('#bg-file');
	await input.uploadFile(BG);
	await sleep(300);
	const bgBeforeSave = (await cfg(page)).background;
	await page.click('#form-settings .btn-primary');
	await sleep(800);
	c = await cfg(page);
	check('bg not uploaded before save', !bgBeforeSave.startsWith('url('), bgBeforeSave);
	check('bg saved as cache-busted url', /^url\(\/bg\?v=\d+\)$/.test(c.background), c.background);
	const hasImage = await page.evaluate(() => document.body.classList.contains('has-image'));
	check('glass mode enabled', hasImage);

	// Настройки шапки: время, дата, размер часов, поиск
	const openSettings = async () => {
		await page.click('#btn-settings');
		await page.waitForSelector('#modal-settings[open]');
	};
	const saveSettings = async () => {
		await page.click('#form-settings .btn-primary');
		await sleep(400);
	};
	const isHidden = (sel) => page.$eval(sel, (n) => n.classList.contains('hidden') || n.offsetParent === null);
	const setRange = (value) => page.$eval('#clock-size', (n, v) => {
		n.value = v;
		n.dispatchEvent(new Event('input', { bubbles: true }));
	}, value);
	const timeFontSize = () => page.$eval('#clock-time', (n) => parseFloat(getComputedStyle(n).fontSize));

	await openSettings();
	await page.click('#show-time');
	const previewTimeHidden = await isHidden('#clock-time');
	await saveSettings();
	c = await cfg(page);
	check('time can be hidden separately', previewTimeHidden && c.hide_time === true && c.hide_date === false
		&& await isHidden('#clock-time') && !(await isHidden('#clock-date')));

	await openSettings();
	await page.click('#show-date');
	await page.keyboard.press('Escape');
	await sleep(200);
	check('cancel restores date visibility', !(await isHidden('#clock-date')));

	await openSettings();
	await page.click('#show-time');
	await page.click('#show-date');
	const sizeBefore = await timeFontSize();
	await setRange(150);
	const sizeAfter = await timeFontSize();
	const sizeLabel = await page.$eval('#clock-size-value', (n) => n.textContent);
	await page.screenshot({ path: `${SHOTS}/5a-settings.png` });
	await saveSettings();
	c = await cfg(page);
	check('date can be hidden, time shown', c.hide_date === true && c.hide_time === false && await isHidden('#clock-date'));
	check('clock size slider scales the clock', Math.abs(sizeAfter / sizeBefore - 1.5) < 0.05 && sizeLabel === '150%'
		&& c.clock_size === 150, `${sizeBefore} → ${sizeAfter}, ${sizeLabel}, ${c.clock_size}`);

	await openSettings();
	await page.click('#show-search');
	await saveSettings();
	c = await cfg(page);
	await page.keyboard.press('/');
	const searchFocused = await page.evaluate(() => document.activeElement && document.activeElement.id === 'search');
	check('search can be hidden', c.hide_search === true && await isHidden('#search-box') && !searchFocused);

	await openSettings();
	await page.click('#show-search');
	await page.click('#show-date');
	await setRange(100);
	await saveSettings();
	c = await cfg(page);
	check('header restored, default size saved as 0', !c.hide_search && !c.hide_time && !c.hide_date && c.clock_size === 0
		&& !(await isHidden('#search-box')),
		JSON.stringify({ s: c.hide_search, t: c.hide_time, d: c.hide_date, z: c.clock_size }));

	await page.click('#btn-edit');
	await sleep(300);
	await page.screenshot({ path: `${SHOTS}/5-image-glass.png` });

	// Две вкладки: изменение из другой вкладки подтягивается при возврате, устаревшее сохранение не затирает
	const other = await browser.newPage();
	await other.goto(BASE, { waitUntil: 'networkidle0' });
	await other.evaluate(() => {
		state.groups[0].name = 'Renamed elsewhere';
		saveConfig();
	});
	await sleep(400);
	await page.bringToFront();
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await sleep(600);
	const refreshedTitle = await page.$eval('.group[data-gi="0"] .group-title', (n) => n.textContent);
	check('tab picks up changes made elsewhere', refreshedTitle === 'Renamed elsewhere', refreshedTitle);

	await other.evaluate(() => {
		state.groups[0].name = 'Second change';
		saveConfig();
	});
	await sleep(400);
	await page.evaluate(() => {
		state.groups[0].collapsed = !state.groups[0].collapsed;
		saveConfig();
	});
	await sleep(600);
	c = await cfg(page);
	const conflictToast = await page.$eval('#toasts', (n) => n.textContent);
	check('stale save rejected with Reload toast', c.groups[0].name === 'Second change' && conflictToast.includes('Reload'),
		`${c.groups[0].name} / ${conflictToast}`);
	await other.close();

	// Миграция конфига версии 1: hide_clock превращается в hide_time + hide_date
	await page.evaluate(async () => {
		const c = await (await fetch('/api/config')).json();
		c.version = 1;
		c.hide_clock = true;
		c.hide_time = false;
		c.hide_date = false;
		await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
	});
	await page.reload({ waitUntil: 'networkidle0' });
	await sleep(600);
	c = await cfg(page);
	check('legacy hide_clock migrated to v2', c.version === 2 && c.hide_time && c.hide_date && !('hide_clock' in c)
		&& await isHidden('#clock'), JSON.stringify({ v: c.version, t: c.hide_time, d: c.hide_date, hc: c.hide_clock }));
	await page.evaluate(async () => {
		const c = await (await fetch('/api/config')).json();
		c.hide_time = false;
		c.hide_date = false;
		await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
	});

	// Светлая тема (фон без картинки)
	await page.evaluate(async () => {
		const c = await (await fetch('/api/config')).json();
		c.background = '';
		await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
	});
	await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
	await page.reload({ waitUntil: 'networkidle0' });
	await sleep(800);
	await page.screenshot({ path: `${SHOTS}/6-light.png` });

	// Узкий экран
	await page.setViewport({ width: 420, height: 900 });
	await sleep(300);
	const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
	check('no horizontal scroll on mobile', scrollW <= 420, String(scrollW));
	await page.screenshot({ path: `${SHOTS}/7-mobile.png`, fullPage: true });

	const maxHits = Math.max(...Object.values(faviconHits));
	check('favicon requests: at most one per page load', maxHits <= pageLoads,
		`${JSON.stringify(faviconHits)} loads=${pageLoads}`);
	check('no overlapping groups at the end', !overlaps(await groupRects(page)));
	check('no JS errors', errors.length === 0, errors.join(' | '));
	console.log(results.join('\n'));
	await browser.close();
	const failed = results.filter((r) => r.startsWith('FAIL')).length;
	console.log(`\n${results.length - failed}/${results.length} passed, screenshots in ${SHOTS}`);
	process.exit(failed ? 1 : 0);
})().catch((e) => {
	console.log(results.join('\n'));
	console.error('SCRIPT ERROR', e);
	process.exit(1);
});
