import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'patchright'
import inputModule from '../../dist/browser/BingSearchInput.js'
const { submitBingSearch } = inputModule

test(
    'real browser replaces existing text and submits each query once using native keyboard events',
    { timeout: 30000 },
    async () => {
        const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] })
        try {
            const page = await browser.newPage()
            await page.setContent(
                '<form data-submissions="[]" onsubmit="event.preventDefault();this.dataset.submissions=JSON.stringify([...JSON.parse(this.dataset.submissions),this.elements.q.value])"><input id="sb_form_q" name="q" value="old query"></form>'
            )
            await submitBingSearch(page, 'Beijing weather', 1)
            await submitBingSearch(page, '北京天气', 1)
            assert.deepEqual(JSON.parse(await page.locator('form').getAttribute('data-submissions')), [
                'Beijing weather',
                '北京天气'
            ])
        } finally {
            await browser.close()
        }
    }
)
