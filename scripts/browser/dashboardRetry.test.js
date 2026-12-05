import assert from 'node:assert/strict'
import test from 'node:test'

import browserFuncModule from '../../dist/browser/BrowserFunc.js'

const BrowserFunc = browserFuncModule.default

const PRIMARY_URL = 'https://rewards.bing.com/api/getuserinfo'
const FLYOUT_URL = 'https://www.bing.com/rewards/panelflyout/getuserinfo?channel=BingFlyout&partnerId=BingRewards'

function response(data) {
    return {
        data,
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {}
    }
}

function flyoutData(balance = 100) {
    return {
        userInfo: {
            isRewardsUser: true,
            balance,
            profile: { attributes: {} }
        },
        flyoutResult: {
            userStatus: {
                isRewardsUser: true,
                availablePoints: balance,
                counters: {}
            }
        }
    }
}

function createBot(request) {
    const logs = []
    const delays = []
    const record =
        level =>
        (...args) =>
            logs.push({ level, args })

    return {
        bot: {
            fingerprint: { headers: {} },
            isMobile: false,
            cookies: { mobile: [], desktop: [] },
            currentAccountEmail: '',
            http: { request },
            logger: {
                debug: record('debug'),
                info: record('info'),
                warn: record('warn'),
                error: record('error')
            },
            utils: {
                wait: async delay => {
                    delays.push(delay)
                }
            }
        },
        logs,
        delays
    }
}

test('retries the primary dashboard and recovers on the third attempt', async () => {
    let attempts = 0
    const { bot, logs, delays } = createBot(async config => {
        assert.equal(config.url, PRIMARY_URL)
        assert.equal(config.timeout, 20000)
        assert.equal(config.retries, 0)
        attempts++
        if (attempts < 3) throw new Error('temporary timeout')
        return response({ dashboard: { userStatus: { counters: {} } } })
    })

    const dashboard = await new BrowserFunc(bot).getDashboardData([])

    assert.ok(dashboard.dashboard)
    assert.equal(attempts, 3)
    assert.equal(delays.length, 2)
    assert.ok(delays[0] >= 1000 && delays[0] < 1250)
    assert.ok(delays[1] >= 2000 && delays[1] < 2250)
    assert.ok(logs.some(entry => entry.level === 'info' && entry.args[2].includes('recovered on attempt 3/3')))
})

test('falls back after three primary failures and retries the flyout endpoint', async () => {
    let primaryAttempts = 0
    let flyoutAttempts = 0
    const { bot, logs, delays } = createBot(async config => {
        if (config.url === PRIMARY_URL) {
            primaryAttempts++
            throw new Error('dashboard missing')
        }
        assert.equal(config.url, FLYOUT_URL)
        assert.equal(config.timeout, 20000)
        assert.equal(config.retries, 0)
        flyoutAttempts++
        if (flyoutAttempts < 3) throw new Error('temporary timeout')
        return response(flyoutData(321))
    })

    const dashboard = await new BrowserFunc(bot).getDashboardData([])

    assert.equal(dashboard.dashboard.userStatus.availablePoints, 321)
    assert.equal(primaryAttempts, 3)
    assert.equal(flyoutAttempts, 3)
    assert.equal(delays.length, 4)
    assert.ok(
        logs.some(
            entry => entry.level === 'warn' && entry.args[2].includes('Primary dashboard unavailable after 3 attempts')
        )
    )
    assert.ok(logs.some(entry => entry.level === 'info' && entry.args[2].includes('recovered on attempt 3/3')))
})

test('stops after three flyout attempts and reports the final failure', async () => {
    let primaryAttempts = 0
    let flyoutAttempts = 0
    const { bot, logs } = createBot(async config => {
        if (config.url === PRIMARY_URL) {
            primaryAttempts++
            throw new Error('primary unavailable')
        }
        flyoutAttempts++
        throw new Error('flyout unavailable')
    })

    await assert.rejects(() => new BrowserFunc(bot).getDashboardData([]), /flyout unavailable/)

    assert.equal(primaryAttempts, 3)
    assert.equal(flyoutAttempts, 3)
    assert.ok(
        logs.some(
            entry =>
                entry.level === 'error' && entry.args[2].includes('Primary dashboard and Bing flyout fallback failed')
        )
    )
})

function browserReadFixture(error = new Error('Request timeout (20000 ms) exceeded.'), data = flyoutData(456)) {
    let httpReads = 0,
        browserReads = 0,
        disposed = 0
    const { bot, logs } = createBot(async config => {
        httpReads++
        if (config.url === PRIMARY_URL) throw new Error('Dashboard data missing from API response')
        throw error
    })
    bot.mainDesktopPage = {
        isClosed: () => false,
        request: {
            get: async (url, options) => {
                browserReads++
                assert.equal(url, FLYOUT_URL)
                assert.equal(options.timeout, 20000)
                assert.equal(options.maxRetries, 0)
                assert.equal(options.headers.Cookie, 'test=account')
                return {
                    ok: () => true,
                    json: async () => data,
                    headersArray: () => [],
                    dispose: async () => {
                        disposed++
                    }
                }
            }
        }
    }
    bot.cookies.desktop = [
        { name: 'test', value: 'account', domain: '.bing.com', path: '/', expires: -1, secure: true }
    ]
    return { bot, logs, counts: () => ({ httpReads, browserReads, disposed }) }
}

test('recovers exhausted transport timeouts with one browser GET and preserves its returned counters', async () => {
    const data = flyoutData(456)
    data.flyoutResult.userStatus.counters = { pcSearch: [{ pointProgress: 48, pointProgressMax: 60 }] }
    const { bot, logs, counts } = browserReadFixture(undefined, data)
    const dashboard = await new BrowserFunc(bot).getDashboardData()
    assert.equal(dashboard.dashboard.userStatus.availablePoints, 456)
    assert.deepEqual(dashboard.dashboard.userStatus.counters.pcSearch, data.flyoutResult.userStatus.counters.pcSearch)
    assert.deepEqual(counts(), { httpReads: 6, browserReads: 1, disposed: 1 })
    assert.ok(logs.some(entry => entry.args[2].includes('recovered through the active browser')))
})

test('does not use browser fallback for HTTP rejections, invalid data, or a closed browser', async () => {
    for (const error of [
        Object.assign(new Error('network rejected'), { status: 403 }),
        new Error('Invalid flyout data')
    ]) {
        const { bot, counts } = browserReadFixture(error)
        await assert.rejects(() => new BrowserFunc(bot).getDashboardData(), error)
        assert.equal(counts().browserReads, 0)
    }
    const { bot, counts } = browserReadFixture()
    bot.mainDesktopPage.isClosed = () => true
    await assert.rejects(() => new BrowserFunc(bot).getDashboardData(), /timeout/)
    assert.equal(counts().browserReads, 0)
})

test('fails after the single browser read fails and never reports a completed dashboard', async () => {
    const { bot, logs } = browserReadFixture()
    let reads = 0
    bot.mainDesktopPage.request.get = async () => {
        reads++
        throw new Error('Browser read timeout')
    }
    await assert.rejects(() => new BrowserFunc(bot).getDashboardData(), /Request timeout/)
    assert.equal(reads, 1)
    assert.ok(logs.some(entry => entry.level === 'error'))
})

test('disposes a malformed browser response and keeps the run failed', async () => {
    const { bot, counts } = browserReadFixture(undefined, {})
    await assert.rejects(() => new BrowserFunc(bot).getDashboardData(), /Request timeout/)
    assert.equal(counts().disposed, 1)
})

test('uses the active mobile session and retains account warnings from browser fallback', async () => {
    const data = flyoutData()
    data.userInfo.profile.attributes = { rbs: '1', SerpBotScore_upd: 'present', AdsBotScore_upd: 'present' }
    data.flyoutResult.userStatus.counters = {
        pcSearch: [{ pointProgressMax: 60 }],
        activityAndQuiz: [{ pointProgressMax: 0 }],
        dailyPoint: [{ pointProgressMax: 60 }]
    }
    const { bot, counts } = browserReadFixture(undefined, data)
    bot.isMobile = true
    bot.mainMobilePage = bot.mainDesktopPage
    bot.mainDesktopPage = undefined
    bot.cookies.mobile = bot.cookies.desktop
    const dashboard = await new BrowserFunc(bot).getDashboardData()
    assert.deepEqual(dashboard.dashboard.userWarnings, [{ name: 'Fraud_UserWarning_BotScore_UX' }])
    assert.equal(counts().browserReads, 1)
})
