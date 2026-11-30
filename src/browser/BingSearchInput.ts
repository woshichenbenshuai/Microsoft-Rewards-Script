import type { Page } from 'patchright'
import { withTimeout } from '../util/Async'

/** Type through Chromium's keyboard after focusing the visible Bing input. */
export async function submitBingSearch(page: Page, query: string): Promise<void> {
    const input = page.locator('#sb_form_q')
    await input.waitFor({ state: 'visible', timeout: 15000 })
    await input.scrollIntoViewIfNeeded({ timeout: 10000 })
    await input.focus({ timeout: 10000 })

    // On the CN homepage, locator.fill/pressSequentially can stall inside the
    // injected element action even when this input is visible and editable.
    // Insert the text in one native input event: per-character keyboard.type
    // also stalls on long queries on this page, even after focus succeeds.
    try {
        await withTimeout(
            (async () => {
                await page.keyboard.press('ControlOrMeta+A')
                await page.keyboard.press('Backspace')
                await page.keyboard.insertText(query)
            })(),
            30000,
            'Bing search typing'
        )
        await withTimeout(page.keyboard.press('Enter'), 10000, 'Bing search submission')
    } catch (error) {
        // Keyboard RPCs have no action timeout. Close their target before any
        // recovery so late keystrokes cannot submit a query on a refreshed page.
        await withTimeout(page.close({ runBeforeUnload: false }), 5000, 'Closing stalled search page').catch(() => {})
        throw error
    }
}
