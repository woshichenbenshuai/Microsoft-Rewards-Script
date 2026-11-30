import type { Page } from 'patchright'
import { withTimeout } from '../util/Async'

/** Type through Chromium's keyboard after focusing the visible Bing input. */
export async function submitBingSearch(page: Page, query: string, delay: number): Promise<void> {
    const input = page.locator('#sb_form_q')
    await input.waitFor({ state: 'visible', timeout: 15000 })
    await input.scrollIntoViewIfNeeded({ timeout: 10000 })
    await input.focus({ timeout: 10000 })

    // On the CN homepage, locator.fill/pressSequentially can stall inside the
    // injected element action even when this input is visible and editable.
    // Native keyboard events work on that same page without another DOM action.
    try {
        await withTimeout(
            (async () => {
                await page.keyboard.press('ControlOrMeta+A')
                await page.keyboard.press('Backspace')
                await page.keyboard.type(query, { delay })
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
