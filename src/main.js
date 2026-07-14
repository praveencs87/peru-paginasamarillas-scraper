import { armKillSwitch, disarmKillSwitch, shouldStop } from './utils/timeoutManager.js';
import { Actor, log } from 'apify';
import { PlaywrightCrawler } from 'crawlee';

await Actor.init();

try {
    const input = await Actor.getInput();
    const { 
        startUrls = [],
        maxLeads = 100,
        proxyConfiguration 
    } = input || {};

    const proxyConfig = proxyConfiguration
        ? await Actor.createProxyConfiguration(proxyConfiguration)
        : await Actor.createProxyConfiguration({ useApifyProxy: true, countryCode: 'PE' });

    log.info(`Searching Paginas Amarillas (Peru)...`);
    await Actor.charge({ eventName: 'apify-actor-start', count: 1 });

    let extractedCount = 0;

    const crawler = new PlaywrightCrawler({
        proxyConfiguration: proxyConfig,
        maxConcurrency: 1, // Stay under the radar
        maxRequestRetries: 3,
        navigationTimeoutSecs: 60,
        requestHandlerTimeoutSecs: 60,
        headless: true,

        async requestHandler({ page, request, log, enqueueLinks }) {
            if (shouldStop() || extractedCount >= maxLeads) return;

            if (request.label === 'DETAIL') {
                await page.waitForSelector('h1', { timeout: 15000 }).catch(() => {});
                
                const businessName = await page.evaluate(() => document.querySelector('h1')?.textContent?.trim() || '');
                const phone = await page.evaluate(() => {
                    const el = document.querySelector('a[href^="tel:"]') || document.querySelector('.icon-phone')?.parentElement;
                    return el?.textContent?.trim() || '';
                });
                
                const website = await page.evaluate(() => {
                    const els = Array.from(document.querySelectorAll('a[href^="http"]'));
                    for(const el of els) {
                        const h = el.getAttribute('href');
                        if (h && !h.includes('paginasamarillas') && !h.includes('facebook') && !h.includes('instagram')) return h;
                    }
                    return '';
                });

                const address = await page.evaluate(() => {
                    return document.querySelector('[itemprop="streetAddress"]')?.textContent?.trim() 
                        || document.querySelector('.address, .location')?.textContent?.trim() || '';
                });

                if (businessName && businessName.length > 2) {
                    const record = {
                        businessName,
                        industry: '',
                        address: address,
                        phone,
                        website,
                        listingUrl: request.url,
                        country: 'Peru',
                        scrapedAt: new Date().toISOString()
                    };

                    await Actor.pushData(record);
                    await Actor.charge({ eventName: 'lead-extracted', count: 1 });
                    extractedCount++;
                    log.info(`✅ Extracted: ${businessName} (${extractedCount}/${maxLeads})`);
                }
            } else {
                log.info(`Parsing directory page: ${request.url}`);
                
                // Wait for search results
                await page.waitForTimeout(5000); // Give SPA time to load

                const detailLinks = await page.evaluate(() => {
                    return Array.from(document.querySelectorAll('a'))
                        .map(a => a.href)
                        .filter(h => h.includes('/empresa/') || h.includes('/ficha/'));
                });

                if (detailLinks.length > 0) {
                    log.info(`Enqueuing ${detailLinks.length} detail pages...`);
                    const requests = detailLinks.map(url => ({ url, label: 'DETAIL' }));
                    await crawler.addRequests(requests);
                }

                // Pagination logic
                if (!shouldStop() && extractedCount < maxLeads && detailLinks.length > 5) {
                    const nextLink = await page.evaluate(() => {
                        const a = document.querySelector('a.next, a[aria-label="Next"], li.next a');
                        return a ? a.href : null;
                    });
                    if (nextLink) {
                        await enqueueLinks({ urls: [nextLink] });
                    }
                }
            }
        },
        async failedRequestHandler({ request, log }) {
            log.error(`Failed request: ${request.url}`);
        }
    });

    if (startUrls && startUrls.length > 0) {
        for (const req of startUrls) {
            await crawler.addRequests([{ url: typeof req === 'string' ? req : req.url, label: 'SEARCH' }]);
        }
    } else {
        log.warning('No startUrls provided. Using default.');
        await crawler.addRequests([{ url: 'https://www.paginasamarillas.com.pe/servicios/plomeros/lima', label: 'SEARCH' }]);
    }

    armKillSwitch(crawler);
    await crawler.run();
    disarmKillSwitch();

    log.info(`🎉 Done! Extracted ${extractedCount} Peruvian business leads from Paginas Amarillas.`);

} catch (error) {
    console.error('CRASH:', error);
    throw error;
} finally {
    await Actor.exit();
}
