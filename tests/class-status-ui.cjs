// Run the real control and composer in Chromium. Intercept every request, including the page itself.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { buildSync } = require('esbuild');

const bundle = buildSync({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import ClassStatusControl from './components/admin/ClassStatusControl';
    import { BookingClassRow } from './components/admin/BookingClassRow';
    import UpcomingMultiFilter from './components/admin/UpcomingMultiFilter';
    function Fixture() {
      const [bookingStatus, setBookingStatus] = React.useState('Pending');
      const [statuses, selectStatuses] = React.useState([]);
      const [types, selectTypes] = React.useState([]);
      const [classStatus, setStatus] = React.useState('Confirmed');
      return <>
        <UpcomingMultiFilter label="Class Status" options={['Pending','Confirmed','Cancelled','Unconfirmed']} value={statuses} onChange={selectStatuses} />
        <UpcomingMultiFilter label="Class Type" options={['Physical','Virtual','Hybrid','External']} value={types} onChange={selectTypes} />
        <table><tbody><BookingClassRow onSaved={setBookingStatus} run={{
        booking: { bookingKey: 'class:' + 'a'.repeat(64), startDate: '2027-01-01' },
        displayOnly: 'booking', courseRunId: '', courseTitle: 'Quantum Computing for Beginners', courseCode: 'TGS-2022017591',
        startDate: '2027-01-01', endDate: '2027-01-04', enrolledLearners: 0, provisionalLearners: 1,
        pendingReason: 'No matching scheduled course run.', classStatus: bookingStatus
      }} /></tbody></table><ClassStatusControl mode="both" allowTrainerReset onSaved={setStatus} run={{
        id: '12345678-1234-4234-8234-123456789abc', classStatus, courseRunId: '456', courseTitle: 'Training'
      }} /></>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  ` },
  bundle: true, write: false, define: { 'process.env': '{}' }, tsconfig: 'tsconfig.json',
}).outputFiles[0].text;

async function main() {
  const browser = await chromium.launch({ headless: true, channel: process.env.TEST_BROWSER_CHANNEL || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
    page.setDefaultTimeout(6000);
    const errors = [], writes = [], bookingWrites = [];
    page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== 'http://127.0.0.1:3111') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (url.pathname === '/api/admin/notify-schedule-change' && request.method() === 'GET') {
        return route.fulfill({ json: { success: true, subject: 'Change', html: '', recipients: [
          { email: 'learner@example.test', name: 'Learner', role: 'learner' },
        ] } });
      }
      if (url.pathname === '/api/admin/class-status' && request.method() === 'PUT') {
        const body = request.postDataJSON();
        if (body.bookingKey) {
          bookingWrites.push(body);
          return route.fulfill({ json: { status: body.status, messages: ['Saved'] } });
        }
        writes.push(body);
        if (writes.length === 4) return route.fulfill({ status: 409, json: { error: 'Refresh the class.' } });
        return route.fulfill({ json: { status: writes.length === 2 ? 'Pending' : body.status, messages: [] } });
      }
      errors.push(request.method() + ' ' + url.pathname);
      return route.abort();
    });
    await page.goto('http://127.0.0.1:3111/');
    await page.addScriptTag({ content: bundle });
    const booking = page.getByRole('row');
    const bookingStatus = booking.getByRole('combobox');
    assert.equal(await bookingStatus.inputValue(), 'Pending');
    assert.equal(await bookingStatus.locator('option:disabled').allTextContents().then(x => x.join()), 'Confirmed');
    await booking.getByText('No matching scheduled course run.').waitFor();
    assert.equal(await booking.locator('button, a, input').count(), 0);
    assert.equal(await booking.locator('td').first().textContent(), '—');
    assert.match(await booking.textContent(), /01\/01\/2027.*04\/01\/2027/);
    const button = name => page.getByRole('button', { name, exact: true });
    const status = page.getByRole('combobox', { name: 'Class status for 456' });
    for (const [label, first, second] of [['Class Status', 'Pending', 'Cancelled'], ['Class Type', 'Virtual', 'Physical']]) {
      await button('Filter ' + label + ', All').click();
      await page.getByLabel(first, { exact: true }).check();
      await page.getByLabel(second, { exact: true }).check();
      await button('Done').click();
      await button('Filter ' + label + ', 2 selected').click();
      assert.ok(await page.getByLabel(first, { exact: true }).isChecked());
      await page.getByLabel('All', { exact: true }).check();
      await page.keyboard.press('Escape');
      await button('Filter ' + label + ', All').waitFor();
    }
    for (const next of ['Cancelled', 'Unconfirmed', 'Pending']) {
      const expected = await bookingStatus.inputValue();
      await bookingStatus.selectOption(next);
      const modal = page.getByRole('dialog', { name: 'Change booking status' });
      await modal.waitFor();
      const calendarText = next === 'Cancelled' ? /remove its event from Google Calendar/
        : expected === 'Cancelled' ? /restore the original Google Calendar event/ : /check Google Calendar/;
      assert.match(await modal.textContent(), calendarText);
      assert.match(await modal.textContent(), /No guest notifications/);
      assert.equal(await modal.getByRole('checkbox').count(), 0);
      await button('Save status').click();
      await button('Close').click();
      assert.equal(await bookingStatus.inputValue(), next);
      assert.deepEqual(bookingWrites.at(-1), { bookingKey: 'class:' + 'a'.repeat(64), startDate: '2027-01-01', expected, status: next, confirmed: true });
    }
    const options = page.getByRole('checkbox');
    await button('Cancel Class').click();
    assert.equal(await options.count(), 2);
    for (const option of await options.all()) assert.equal(await option.isChecked(), false);
    await options.first().check();
    await button('Keep class').click();
    assert.equal(writes.length, 0);
    assert.equal(await status.inputValue(), 'Confirmed');
    await status.selectOption('Cancelled');
    await button('Cancel class').click();
    await button('Close').click();
    assert.equal(writes[0].confirmed, true);
    assert.equal(writes[0].cancelEnrolmentsOnTpg, false);
    assert.equal(writes[0].notify, undefined);
    assert.equal(await status.inputValue(), 'Cancelled');
    await button('Reactivate').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
    await button('Close').click();
    assert.equal(await status.inputValue(), 'Pending');
    await button('Cancel Class').click();
    await options.first().check();
    await page.getByLabel('Notify attendees by email').check();
    await button('Cancel class').click();
    await button('Close').click();
    assert.equal(writes[2].cancelEnrolmentsOnTpg, true);
    assert.deepEqual(writes[2].notify.recipients, ['learner@example.test']);
    await status.selectOption('Pending');
    await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
    await page.getByText('Refresh the class.').waitFor();
    await button('Close').click();
    assert.equal(await status.inputValue(), 'Cancelled');
    assert.equal(writes.length, 4);
    assert.deepEqual(errors, []);
    console.log('Class status UI passed, including defaults, rollback, both opt-ins, reactivation and conflict handling.');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
