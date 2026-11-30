import assert from 'node:assert/strict'
import test from 'node:test'
import searchModule from '../../dist/functions/activities/search/BrowserSearch.js'
const Search = searchModule.Search

function fixture(focusFailures = 0) {
    const calls = []
    let closed = false
    const bot = {
        logger: { warn() {} },
        config: {
            searchSettings: {
                scrollRandomResults: false,
                clickRandomResults: false,
                searchDelay: { min: '30sec', max: '1min' }
            }
        },
        utils: { wait: async () => {}, randomDelay: () => 0 },
        browser: { utils: { tryDismissAllMessages: async () => calls.push('dismiss') } }
    }
    const box = {
        waitFor: async options => {
            assert.equal(options.timeout, 15000)
            calls.push('visible')
        },
        scrollIntoViewIfNeeded: async options => {
            assert.equal(options.timeout, 10000)
            calls.push('scroll')
        },
        focus: async options => {
            assert.equal(options.timeout, 10000)
            calls.push('focus')
            if (focusFailures-- > 0) throw Error('Input focus timed out')
        },
        fill: () => {
            throw Error('Stalled element fill entered')
        },
        pressSequentially: () => {
            throw Error('Stalled element typing entered')
        }
    }
    const page = {
        locator: () => box,
        isClosed: () => closed,
        close: async () => {
            closed = true
            calls.push('close')
        },
        goto: async (_url, options) => {
            assert.equal(options.timeout, 30000)
            calls.push('refresh')
        },
        waitForLoadState: async () => {},
        keyboard: {
            type: () => {
                throw Error('Slow per-character keyboard typing entered')
            },
            insertText: async query => {
                calls.push('type:' + query)
            },
            press: async key => {
                calls.push(key)
            }
        }
    }
    return { search: new Search(bot), page, calls }
}

const inputCalls = ['visible', 'scroll', 'focus', 'ControlOrMeta+A', 'Backspace', 'type:query', 'Enter']

test('the tenth search refreshes then types without entering the stalled element APIs', async () => {
    const { search, page, calls } = fixture()
    search.searchCount = 9
    await search.bingSearch(page, 'query', false)
    assert.deepEqual(calls, ['refresh', 'dismiss', ...inputCalls])
})

test('focus failure recovers before typing and submits only once', async () => {
    const { search, page, calls } = fixture(1)
    await search.bingSearch(page, 'query', false)
    assert.deepEqual(calls, ['visible', 'scroll', 'focus', 'refresh', 'dismiss', ...inputCalls])
})

test('five focus failures exit without typing or submitting', async () => {
    const { search, page, calls } = fixture(5)
    await assert.rejects(search.bingSearch(page, 'query', false), /Input focus timed out/)
    assert.equal(calls.filter(v => v === 'focus').length, 5)
    assert.ok(!calls.includes('type:query') && !calls.includes('Enter'))
})

test('stalled native typing closes its target and never retries or submits late', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { search, page, calls } = fixture()
    let releaseTyping
    page.keyboard.insertText = () =>
        new Promise(resolve => {
            releaseTyping = resolve
            calls.push('typing pending')
        })
    const result = assert.rejects(search.bingSearch(page, 'query', false), /Bing search typing timed out/)
    for (let i = 0; i < 20 && !releaseTyping; i++) await Promise.resolve()
    assert.ok(releaseTyping)
    t.mock.timers.tick(30000)
    await result
    releaseTyping()
    await Promise.resolve()
    assert.equal(page.isClosed(), true)
    assert.equal(calls.filter(v => v === 'focus').length, 1)
    assert.ok(!calls.includes('Enter') && !calls.includes('refresh'))
})

test('submission timeout closes the page without issuing a second Enter', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { search, page, calls } = fixture()
    page.keyboard.press = async key => {
        calls.push(key)
        if (key === 'Enter') return new Promise(() => {})
    }
    const result = assert.rejects(search.bingSearch(page, 'query', false), /Bing search submission timed out/)
    for (let i = 0; i < 30 && !calls.includes('Enter'); i++) await Promise.resolve()
    assert.ok(calls.includes('Enter'))
    t.mock.timers.tick(10000)
    await result
    assert.equal(calls.filter(v => v === 'Enter').length, 1)
    assert.equal(page.isClosed(), true)
})
