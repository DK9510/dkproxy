// R79 P55 smoke — Collaborator SMTP interactions:
//   (1) the interaction text now stays where you scrolled it: the detail is re-rendered on every poll,
//       which used to rebuild the <pre> and snap scrollTop back to 0 (repro: scroll → wait one poll →
//       scrollTop 0, node replaced);
//   (2) a "Render mail" view button for SMTP: shows only From, To, Subject and the decoded body —
//       Received / ARC-* / DKIM-Signature / Return-Path / MIME headers are hidden (RFC 2047 words and
//       base64 / quoted-printable / multipart bodies decoded).
// Uses a mock Interactsh server (real RSA-OAEP + AES-256-CTR), poll interval 1 s.
const { chromium } = require('C:/Users/DK/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BASE = process.env.UI_BASE || process.argv[2] || 'http://127.0.0.1:19245';
const SHOT_DIR = process.env.SHOT_DIR || 'D:/dkproxy/report/desktop-go-mvp-screenshots';
const MOCK_PORT = Number(process.env.IS_MOCK_PORT || 19388);
const TOKEN = 'tok-smoke-55';
const results = { base: BASE, steps: {}, errors: [] };
function step(n, v) { results.steps[n] = v; console.log('✓ ' + n + ': ' + JSON.stringify(v)); }
async function nav(page, tab) { await page.locator(`#nav-tabs .nav-tab[data-tab="${tab}"]`).click(); await page.waitForTimeout(250); }

// --- the two SMTP messages -------------------------------------------------------------------
const body1 = ['Hello from the out-of-band probe.', '', 'Line 3: the payload was 3scvq5d87h9mboch4s7370t867mhv6mvt.', ''];
for (let i = 1; i <= 30; i++) body1.push(`Body line ${String(i).padStart(2, '0')} — filler text so the mail body is taller than its box and must scroll.`);
body1.push('', 'Regards,', 'DK');
const SMTP_PLAIN = [
  'Received: from mail-yw1-f173.google.com (mail-yw1-f173.google.com. [209.85.128.173])',
  '        by oast.fun (interactsh) with SMTP',
  '        for <test3scvq5d87h9mboch4s7370t867mhv6mvt@oast.fun>; Sun, 27 Dec 2026 09:10:35 +0000 (UTC)',
  'Received: by mail-yw1-f173.google.com with SMTP id 008721157ae62-8b8e3244f6ccs3985979b73.1',
  '        for <test3scvq5d87h9mboch4s7370t867mhv6mvt@oast.fun>; Sun, 27 Dec 2026 01:10:34 -0800 (PST)',
  'ARC-Seal: i=1; a=rsa-sha256; t=1798362633; cv=none;',
  '        d=google.com; s=arc-20260327;',
  '        b=gfFFS/1iSuEpQuScjDoIjz98:8:dMtBMivNSN6DAp9vuhbFArMsh8/k/y1g2xZif',
  'ARC-Message-Signature: i=1; a=rsa-sha256; c=relaxed/relaxed; d=google.com; s=arc-20260327;',
  '        h=to:subject:message-id:date:from:mime-version:dkim-signature;',
  '        bh=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789=; fh=abc123==; b=xyz987==',
  'DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=gmail.com; s=20230601;',
  '        t=1798362634; x=1798967434; dara=google.com;',
  '        h=to:subject:message-id:date:from:mime-version;',
  '        bh=ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210=; b=q1w2e3r4t5y6u7i8o9p0aSdFgHjKlZxCvBnM==',
  'Return-Path: <test.dk95108@gmail.com>',
  'From: "DK Tester" <test.dk95108@gmail.com>',
  'To: test3scvq5d87h9mboch4s7370t867mhv6mvt@oast.fun',
  'Subject: OAST probe subject line',
  'Date: Sun, 27 Dec 2026 09:10:34 +0000',
  'Message-ID: <CABc12345@mail.gmail.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset="UTF-8"',
  'Content-Transfer-Encoding: 8bit',
  '',
  ...body1,
].join('\r\n');
// RFC 2047 subject + multipart/alternative with a base64 text/plain part and an HTML part
const SMTP_SUBJECT_WORD = '=?UTF-8?B?' + Buffer.from('Collabère — OAST report ✅', 'utf8').toString('base64') + '?=';
const SMTP_PLAIN_PART = ['Multipart plain text part.', '', 'Second line of the plain part.', 'Payload: 3scvq5d87h9mboch4s7370t867mhv6mvt'].join('\r\n');
const SMTP_MULTIPART = [
  'Received: from mail.example.test by oast.fun with SMTP; Sun, 27 Dec 2026 09:20:00 +0000',
  'DKIM-Signature: v=1; a=rsa-sha256; d=example.test; b=zzzz==',
  'From: =?UTF-8?Q?Andr=C3=A9_Sender?= <andre@example.test>',
  'To: test99@oast.fun',
  `Subject: ${SMTP_SUBJECT_WORD}`,
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="bnd-55"',
  '',
  '--bnd-55',
  'Content-Type: text/plain; charset="utf-8"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from(SMTP_PLAIN_PART, 'utf8').toString('base64'),
  '--bnd-55',
  'Content-Type: text/html; charset="utf-8"',
  '',
  '<html><body><p>HTML part that must NOT be shown</p></body></html>',
  '--bnd-55--',
].join('\r\n');
// quoted-printable body
const SMTP_QP = [
  'Received: from qp.example.test by oast.fun with SMTP; Sun, 27 Dec 2026 09:30:00 +0000',
  'From: qp@example.test',
  'To: testqp@oast.fun',
  'Subject: QP body',
  'Content-Type: text/plain; charset="utf-8"',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Quoted=2Dprintable caf=C3=A9 line, soft break here =',
  'continued.',
].join('\r\n');

(async () => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // ---- mock Interactsh server (protocol-compatible: /register, /poll, /deregister) ----
  const mock = { pubKey: null, corr: '', secret: '', queue: [], polls: 0 };
  const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => b += d); req.on('end', () => r(b)); });
  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    try {
      if (req.url.startsWith('/register') && req.method === 'POST') {
        if ((req.headers.authorization || '') !== TOKEN) { res.writeHead(401); res.end(); return; }
        const j = JSON.parse(await readBody(req));
        const pemTxt = Buffer.from(j['public-key'], 'base64').toString('utf8');
        const derB64 = pemTxt.split('\n').filter((l) => !l.startsWith('---')).join('');
        mock.pubKey = crypto.createPublicKey({ key: Buffer.from(derB64, 'base64'), format: 'der', type: 'spki' });
        mock.corr = j['correlation-id']; mock.secret = j['secret-key'];
        send(200, { message: 'registration successful' }); return;
      }
      if (req.url.startsWith('/poll')) {
        if ((req.headers.authorization || '') !== TOKEN) { res.writeHead(401); res.end(); return; }
        mock.polls++;
        const items = mock.queue; mock.queue = [];
        const out = { data: [], aes_key: '', extra: [], tlddata: [] };
        if (items.length) {
          const key = crypto.randomBytes(32);
          for (const it of items) { const iv = crypto.randomBytes(16); const c = crypto.createCipheriv('aes-256-ctr', key, iv); out.data.push(Buffer.concat([iv, c.update(Buffer.from(it, 'utf8')), c.final()]).toString('base64')); }
          out.aes_key = crypto.publicEncrypt({ key: mock.pubKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key).toString('base64');
        }
        send(200, out); return;
      }
      if (req.url.startsWith('/deregister')) { send(200, { message: 'ok' }); return; }
      res.writeHead(404); res.end('nope');
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  await new Promise((r) => server.listen(MOCK_PORT, '127.0.0.1', r));

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on('pageerror', (e) => { results.errors.push('pageerror: ' + e.message); console.error('pageerror:', e.message); });
  page.on('console', (m) => { if (m.type() === 'error') { results.errors.push('console: ' + m.text()); console.error('console error:', m.text()); } });
  const projectName = 'collab-smtp-' + Date.now();
  const wire = (protocol, fullId, extra = {}) => JSON.stringify({
    protocol, 'unique-id': mock.corr, 'full-id': fullId, 'remote-address': '209.85.128.173:25',
    timestamp: new Date(Date.now() - 1000).toISOString(), ...extra,
  });
  const pickSmtp = async (fromNeedle, wantRow) => {
    let ok = false;
    for (let i = 0; i < 8 && !ok; i++) {
      for (let j = 0; j < 3; j++) {
        await page.locator('#collab-table tbody tr[data-id]').filter({ has: page.locator('.collab-proto-smtp') }).nth(j).click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(250);
        const t = await page.evaluate(() => (document.querySelector('#collab-mail-view')?.innerText || ''));
        if (t.includes(fromNeedle)) { ok = true; break; }
      }
      if (!ok) await page.waitForTimeout(300);
    }
    if (!ok) throw new Error('could not open the SMTP mail from ' + fromNeedle);
    return page.evaluate((row) => {
      const el = document.querySelector('#collab-mail-view .mail-row:nth-child(' + row + ') .mail-v');
      return el ? el.textContent.trim() : '';
    }, wantRow);
  };
  const detailText = () => page.evaluate(() => (document.querySelector('#collab-detail')?.innerText || '').replace(/\s+/g, ' '));
  const openRow = async (proto) => {
    const rows = page.locator('#collab-table tbody tr[data-id]').filter({ has: page.locator(`.collab-proto-${proto}`) });
    for (let i = 0; i < 8; i++) {
      await rows.first().click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(300);
      const ok = await page.evaluate((p) => {
        const sel = document.querySelector('#collab-table tbody tr.selected');
        const d = document.querySelector('#collab-detail')?.innerText || '';
        return !!sel && !!sel.querySelector('.collab-proto-' + p) && d.includes('Interaction #');
      }, proto);
      if (ok) return;
    }
    throw new Error('could not open the ' + proto + ' interaction detail');
  };
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#project-name', { timeout: 12000 });
    await page.locator('#project-btn').click();
    await page.waitForSelector('#new-project-name', { timeout: 5000 });
    await page.locator('#new-project-name').fill(projectName);
    await page.locator('#btn-new-project').click();
    await page.waitForFunction((n) => document.querySelector('#project-name')?.textContent.trim() === n, projectName, { timeout: 12000 });
    await page.waitForTimeout(600);
    await nav(page, 'collaborator');
    await page.waitForSelector('#collab-tabstrip', { timeout: 10000 });
    await page.locator('.collab-ctab-main').click();
    await page.waitForSelector('#collab-is', { timeout: 8000 });
    if ((await page.locator('#is-status').innerText()).includes('Connected')) {
      await page.locator('#is-disconnect').click();
      await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').trim() === 'Not connected', null, { timeout: 8000 });
    }
    await page.locator('#is-domain').selectOption('custom');
    await page.waitForTimeout(200);
    await page.locator('#is-server').fill('http://127.0.0.1:' + MOCK_PORT);
    await page.locator('#is-token').fill(TOKEN);
    await page.locator('#is-poll').fill('1'); await page.locator('#is-poll').press('Tab');
    await page.locator('#is-connect').click();
    await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').includes('Connected'), null, { timeout: 12000 });
    await page.locator('#is-mint').click();
    await page.waitForFunction(() => document.querySelectorAll('.is-payload').length >= 1, null, { timeout: 8000 });
    const host = await page.locator('.is-payload-host').first().inputValue();
    await page.locator('#collab-tabstrip .collab-ctab .collab-ctab-name').first().click();
    await page.waitForSelector('#collab-tabpane', { timeout: 8000 });

    // queue: one DNS + three SMTP interactions (plain long, multipart + RFC 2047, quoted-printable)
    mock.queue.push(wire('dns', host, { 'q-type': 'A', 'raw-request': `;; opcode: QUERY\n;; QUESTION SECTION:\n;${host}.\tIN\t A\n` }));
    mock.queue.push(wire('smtp', host, { 'smtp-from': 'test.dk95108@gmail.com', 'raw-request': SMTP_PLAIN }));
    mock.queue.push(wire('smtp', host, { 'smtp-from': 'andre@example.test', 'raw-request': SMTP_MULTIPART }));
    mock.queue.push(wire('smtp', host, { 'smtp-from': 'qp@example.test', 'raw-request': SMTP_QP }));
    await page.locator('#collab-refresh').click();
    await page.waitForFunction(() => document.querySelectorAll('#collab-table tbody tr[data-id]').length >= 4, null, { timeout: 12000 });

    // ================= 1. SMTP → Render mail view (default): From / To / Subject + body only =========
    await pickSmtp('test.dk95108', 3);
    await page.locator('#collab-detail .collab-dtab[data-dtab="request"]').click();
    await page.waitForSelector('#collab-mail-view', { timeout: 6000 });
    const mail = await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const rows = Array.from(document.querySelectorAll('#collab-mail-view .mail-row')).map((r) => [r.querySelector('.mail-k').textContent.trim(), r.querySelector('.mail-v').textContent.trim()]);
      return {
        rows,
        body: q('#collab-mail-body')?.textContent || '',
        hidden: q('#collab-mail-hidden')?.textContent.trim() || '',
        buttons: Array.from(document.querySelectorAll('#collab-detail .collab-dview')).map((b) => b.textContent.trim()),
        active: Array.from(document.querySelectorAll('#collab-detail .collab-dview.active')).map((b) => b.textContent.trim()),
        detailText: (q('#collab-detail')?.innerText || '').replace(/\s+/g, ' '),
        visible: (() => { const c = q('#collab-detail').cloneNode(true); const h = c.querySelector('#collab-mail-hidden'); if (h) h.remove(); return (c.textContent || '').replace(/\s+/g, ' '); })(),
      };
    });
    const rowMap = Object.fromEntries(mail.rows);
    if (JSON.stringify(mail.rows.map((r) => r[0])) !== JSON.stringify(['From', 'To', 'Subject'])) throw new Error('rendered mail rows wrong: ' + JSON.stringify(mail.rows));
    if (rowMap.From !== '"DK Tester" <test.dk95108@gmail.com>') throw new Error('From wrong: ' + rowMap.From);
    if (rowMap.To !== 'test3scvq5d87h9mboch4s7370t867mhv6mvt@oast.fun') throw new Error('To wrong: ' + rowMap.To);
    if (rowMap.Subject !== 'OAST probe subject line') throw new Error('Subject wrong: ' + rowMap.Subject);
    if (!mail.body.includes('Hello from the out-of-band probe.') || !mail.body.includes('Body line 30')) throw new Error('body missing lines: ' + mail.body.slice(0, 200));
    if (/Received:|ARC-Seal|DKIM-Signature|Return-Path|Message-ID|MIME-Version|Content-Type/i.test(mail.visible)) throw new Error('transport headers leaked into the rendered mail: ' + mail.visible.slice(0, 400));
    for (const h of ['Received', 'ARC-Seal', 'DKIM-Signature', 'Return-Path', 'Message-ID', 'MIME-Version', 'Content-Type']) {
      if (!mail.hidden.includes(h)) throw new Error('hidden-header note does not mention ' + h + ': ' + mail.hidden);
    }
    if (JSON.stringify(mail.buttons) !== JSON.stringify(['Raw', 'Render mail'])) throw new Error('SMTP view buttons wrong: ' + JSON.stringify(mail.buttons));
    if (JSON.stringify(mail.active) !== JSON.stringify(['Render mail'])) throw new Error('Render mail should be the active SMTP view: ' + JSON.stringify(mail.active));
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p55-smtp-render-mail.png') });
    step('smtpMailView', { rows: mail.rows, bodyLines: mail.body.split('\n').length, hidden: mail.hidden, buttons: mail.buttons, active: mail.active, leakedHeaders: false });

    // ================= 2. RFC 2047 subject, base64 multipart, quoted-printable =================
    // the two other SMTP rows are below the first: pick by unique From
    const smtpRows = await page.locator('#collab-table tbody tr[data-id]').filter({ has: page.locator('.collab-proto-smtp') }).count();
    if (smtpRows !== 3) throw new Error('expected 3 SMTP interactions, got ' + smtpRows);
    const mpFrom = await pickSmtp('andr', 1);
    const mpSubject = await pickSmtp('andr', 3);
    const mpBody = await page.evaluate(() => document.querySelector('#collab-mail-body')?.textContent || '');
    if (mpFrom !== 'André Sender <andre@example.test>') throw new Error('RFC 2047 From not decoded: ' + mpFrom);
    if (mpSubject !== 'Collabère — OAST report ✅') throw new Error('RFC 2047 Subject not decoded: ' + mpSubject);
    if (!mpBody.includes('Multipart plain text part.') || !mpBody.includes('Payload: 3scvq5d87h9mboch4s7370t867mhv6mvt')) throw new Error('base64 multipart text/plain part not decoded: ' + mpBody.slice(0, 200));
    if (/HTML part that must NOT be shown|<html>/i.test(mpBody)) throw new Error('the HTML part leaked into the rendered body: ' + mpBody.slice(0, 200));
    const qpSubject = await pickSmtp('qp@example', 3);
    const qpBody = await page.evaluate(() => document.querySelector('#collab-mail-body')?.textContent || '');
    if (qpSubject !== 'QP body') throw new Error('QP subject wrong: ' + qpSubject);
    if (!qpBody.includes('Quoted-printable café line, soft break here continued.')) throw new Error('quoted-printable body not decoded: ' + JSON.stringify(qpBody));
    step('decoding', { multipartFrom: mpFrom, multipartSubject: mpSubject, multipartBody: mpBody.split('\n')[0], htmlPartHidden: true, qpBody, qpSubject });

    // ================= 3. Raw / Render mail toggle =================
    await pickSmtp('test.dk95108', 3);
    await page.locator('#collab-dview-raw').click();
    await page.waitForFunction(() => (document.querySelector('#collab-detail')?.innerText || '').includes('DKIM-Signature'), null, { timeout: 5000 });
    const rawState = await page.evaluate(() => ({
      hasMail: !!document.querySelector('#collab-mail-view'),
      hasPre: !!document.querySelector('#collab-detail .collab-pre'),
      active: Array.from(document.querySelectorAll('#collab-detail .collab-dview.active')).map((b) => b.textContent.trim()),
      text: (document.querySelector('#collab-detail')?.innerText || '').slice(0, 120),
    }));
    if (rawState.hasMail || !rawState.hasPre) throw new Error('Raw view should show the raw text only: ' + JSON.stringify(rawState));
    if (JSON.stringify(rawState.active) !== JSON.stringify(['Raw'])) throw new Error('Raw should be the active view: ' + JSON.stringify(rawState.active));
    await page.locator('#collab-dview-mail').click();
    await page.waitForSelector('#collab-mail-view', { timeout: 5000 });
    const backToMail = await page.evaluate(() => ({ active: Array.from(document.querySelectorAll('#collab-detail .collab-dview.active')).map((b) => b.textContent.trim()), hasBody: !!document.querySelector('#collab-mail-body') }));
    if (JSON.stringify(backToMail.active) !== JSON.stringify(['Render mail']) || !backToMail.hasBody) throw new Error('Render mail did not switch back: ' + JSON.stringify(backToMail));
    // non-SMTP interactions keep Raw / Pretty
    await openRow('dns');
    const dnsButtons = await page.evaluate(() => Array.from(document.querySelectorAll('#collab-detail .collab-dview')).map((b) => b.textContent.trim()));
    if (JSON.stringify(dnsButtons) !== JSON.stringify(['Raw', 'Pretty'])) throw new Error('DNS view buttons wrong: ' + JSON.stringify(dnsButtons));
    step('viewToggle', { raw: rawState.active, mail: backToMail.active, dns: dnsButtons });

    // ================= 4. the scroll position survives the poll re-render =================
    await pickSmtp('test.dk95108', 3);
    await page.waitForSelector('#collab-mail-body', { timeout: 5000 });
    // (a) rendered mail body
    const mailScroll = await (async () => {
      const box = await page.locator('#collab-mail-body').boundingBox();
      const before = await page.evaluate(() => { const p = document.querySelector('#collab-mail-body'); p.scrollTop = 0; return { clientH: p.clientHeight, scrollH: p.scrollHeight }; });
      if (before.scrollH <= before.clientH) throw new Error('mail body is not taller than its box (cannot test scrolling): ' + JSON.stringify(before));
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 160);
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => { const p = document.querySelector('#collab-mail-body'); window.__mailPre = p; return { top: p.scrollTop }; });
      if (!(after.top > 0)) throw new Error('wheel did not scroll the rendered mail body: ' + JSON.stringify(after));
      const pollsBefore = mock.polls;
      await page.waitForFunction((n) => true, null, { timeout: 100 }).catch(() => {});
      await page.waitForTimeout(2600); // ≥ 2 polls at the 1 s interval
      const kept = await page.evaluate(() => { const p = document.querySelector('#collab-mail-body'); return { top: p.scrollTop, sameNode: window.__mailPre === p }; });
      if (mock.polls <= pollsBefore) throw new Error('no poll happened while waiting');
      if (!(kept.top > 0)) throw new Error('the render-mail body lost its scroll position on the poll re-render: ' + JSON.stringify(kept));
      return { box: before, scrolledTo: after.top, afterPolls: kept, polls: mock.polls - pollsBefore };
    })();
    // (b) raw text of the same interaction
    await page.locator('#collab-dview-raw').click();
    await page.waitForSelector('#collab-detail .collab-pre', { timeout: 5000 });
    const rawScroll = await (async () => {
      const box = await page.locator('#collab-detail .collab-pre').boundingBox();
      const before = await page.evaluate(() => { const p = document.querySelector('#collab-detail .collab-pre'); p.scrollTop = 0; return { clientH: p.clientHeight, scrollH: p.scrollHeight }; });
      if (before.scrollH <= before.clientH) throw new Error('raw interaction text is not taller than its box: ' + JSON.stringify(before));
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 220);
      await page.waitForTimeout(400);
      const after = await page.evaluate(() => { const p = document.querySelector('#collab-detail .collab-pre'); window.__rawPre = p; return { top: p.scrollTop }; });
      if (!(after.top > 0)) throw new Error('wheel did not scroll the raw interaction text: ' + JSON.stringify(after));
      await page.waitForTimeout(2600);
      const kept = await page.evaluate(() => { const p = document.querySelector('#collab-detail .collab-pre'); return { top: p.scrollTop, sameNode: window.__rawPre === p }; });
      if (!(kept.top > 0)) throw new Error('the raw interaction text snapped back to the top on the poll re-render: ' + JSON.stringify(kept));
      if (!kept.sameNode) throw new Error('the raw <pre> was rebuilt even though nothing changed');
      return { box: before, scrolledTo: after.top, afterPolls: kept };
    })();
    await page.screenshot({ path: path.join(SHOT_DIR, 'r79p59-raw-scrolled.png') });
    step('scrollSurvivesPolling', { mailBody: mailScroll, rawText: rawScroll });

    // ================= 5. switching interaction starts at the top of the new one =================
    await page.evaluate(() => { const p = document.querySelector('#collab-detail .collab-pre'); if (p) p.scrollTop = 150; });
    await page.locator('#collab-dview-mail').click();
    await page.waitForSelector('#collab-mail-view', { timeout: 5000 });
    const otherFrom = await (async () => {
      for (let j = 0; j < 3; j++) {
        await page.locator('#collab-table tbody tr[data-id]').filter({ has: page.locator('.collab-proto-smtp') }).nth(j).click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(300);
        const t = await page.evaluate(() => document.querySelector('#collab-mail-view')?.innerText || '');
        if (t.includes('andre@example.test')) return t;
      }
      throw new Error('could not switch to the multipart SMTP mail');
    })();
    const freshTop = await page.evaluate(() => document.querySelector('#collab-mail-body')?.scrollTop ?? -1);
    if (freshTop !== 0) throw new Error('a freshly selected interaction should start at the top: ' + freshTop);
    if (!otherFrom.includes('André Sender')) throw new Error('wrong interaction after switching');
    step('freshSelectionAtTop', { scrollTop: freshTop, from: 'André Sender <andre@example.test>' });

    // R79 P72 — leave the process-wide Interactsh config at its defaults: this smoke points it at a
    // mock server with a 1 s poll, and a later smoke in the same app process
    // (ui-desktop-collaborator-interactsh-smoke) asserts the oast.pro / 5 s defaults.
    try {
      await page.locator('.collab-ctab-main').click();
      await page.waitForSelector('#is-status', { timeout: 8000 });
      if ((await page.locator('#is-status').innerText()).includes('Connected')) {
        await page.locator('#is-disconnect').click();
        await page.waitForFunction(() => (document.querySelector('#is-status')?.textContent || '').trim() === 'Not connected', null, { timeout: 8000 });
      }
      await page.locator('#is-domain').selectOption('custom');
      await page.waitForTimeout(150);
      await page.locator('#is-server').fill('');
      await page.locator('#is-token').fill('');
      await page.locator('#is-domain').selectOption('oast.pro');
      await page.locator('#is-poll').fill('5');
      await page.locator('#is-poll').press('Tab');
      await page.waitForTimeout(200);
      results.steps.configRestored = true;
    } catch (_) { results.steps.configRestored = false; }

    results.ok = results.errors.length === 0;
    if (results.errors.length) throw new Error('console/page errors: ' + results.errors.join('; '));
  } catch (e) {
    results.ok = false; results.failure = e && e.message ? e.message : String(e);
    console.error('R79 P55 SMOKE FAILED:', results.failure);
    if (e && e.stack) console.error(e.stack);
    try { await page.screenshot({ path: path.join(SHOT_DIR, 'r79p55-failure.png') }); } catch (_) {}
  } finally { await browser.close(); server.close(); }
  fs.writeFileSync(path.join(SHOT_DIR, 'r79p55-smoke-result.json'), JSON.stringify(results, null, 2));
  console.log('RESULT_JSON=' + JSON.stringify({ ok: results.ok, failure: results.failure, steps: Object.keys(results.steps), errors: results.errors }));
  process.exit(results.ok ? 0 : 1);
})();
