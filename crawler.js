const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const MAX_PAGES = Infinity;
const PAGES_PER_DOMAIN = 7;
const CONCURRENCY_LIMIT = 5; // Concurrent requests for speed
const STALE_THRESHOLD_MS = 1000 * 60 * 60 * 24; // 1 day for staleness check

const SEED_DOMAINS = [
  // Global Sites
  'https://www.reddit.com/r/technology/hot/',
  'https://www.bbc.com/news/technology',
  'https://techcrunch.com/category/artificial-intelligence/',
  'https://stackoverflow.com/questions/tagged/javascript',
  'https://www.theverge.com/tech',
  'https://arstechnica.com/science/',
  'https://www.producthunt.com/topics/artificial-intelligence',
  'https://www.reuters.com/technology/',
  'https://www.quora.com/topic/Technology',
  'https://www.nytimes.com/section/technology',
  // Nigerian Sites
  'https://www.vanguardngr.com/category/news/',
  'https://guardian.ng/news',
  'https://www.premiumtimesng.com/news',
  'https://punchng.com/news',
  'https://techcabal.com/category/technology/',
  'https://naijaknowhow.net/category/tech-news/',
  'https://nairaland.com/0',
  'https://legit.ng/nigeria',
  'https://saharareporters.com/articles',
  'https://www.channelstv.com/category/news/'
];

const visited = new Set();
const domainVisitCount = {};
const queue = [...SEED_DOMAINS];
const databaseFile = path.join(__dirname, 'index.json');

// ——————————————————
//  1. URL Canonicalization
// ——————————————————
function normalizeURL(rawUrl, base) {
  if (!rawUrl) return null;
  let abs;
  try {
    abs = new URL(rawUrl, base);
  } catch {
    return null;
  }

  abs.protocol = abs.protocol.toLowerCase();
  abs.hostname = abs.hostname.toLowerCase();
  if (abs.hostname.startsWith('www.')) {
    abs.hostname = abs.hostname.slice(4);
  }
  if ((abs.protocol === 'http:' && abs.port === '80') || (abs.protocol === 'https:' && abs.port === '443')) {
    abs.port = '';
  }
  abs.search = '';
  abs.hash = '';
  if (abs.pathname.length > 1 && abs.pathname.endsWith('/')) {
    abs.pathname = abs.pathname.slice(0, -1);
  }
  return abs.toString();
}

// ——————————————————
//  2. Database I/O & Duplicate Check
// ——————————————————
function loadDatabase() {
  if (!fs.existsSync(databaseFile)) return [];
  try {
    return JSON.parse(fs.readFileSync(databaseFile, 'utf8'));
  } catch {
    console.warn(`⚠️ Failed to load ${databaseFile}. Starting with empty database.`);
    return [];
  }
}

function saveDatabase(db) {
  try {
    fs.writeFileSync(databaseFile, JSON.stringify(db, null, 2), 'utf8');
  } catch (err) {
    console.error(`❌ Failed to save database: ${err.message}`);
  }
}

function findPage(db, url) {
  return db.find(entry => entry.url === url);
}

// ——————————————————
//  3. Keyword Extraction
// ——————————————————
function extractKeywords(text) {
  const words = (text.toLowerCase().match(/\b[a-zA-Z]{4,}\b/g) || []);
  const freq = {};
  for (const w of words) freq[w] = (freq[w] || 0) + 1;
  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([w]) => w);
}

// ——————————————————
//  4. URL Filtering
// ——————————————————
async function shouldIgnore(url) {
  if (url.includes('wikipedia.org') || url.includes('bet9ja.com') || url.includes('betking.com')) {
    console.log(`🚫 Ignoring URL: ${url}`);
    return true;
  }
  if (/%[0-9A-F]{2}/.test(url)) {
    console.log(`🚫 Ignoring URL with encoded UTF characters: ${url}`);
    return true;
  }
  const ext = path.extname(new URL(url).pathname).toLowerCase();
  if (['.pdf', '.jpg', '.jpeg', '.png', '.gif', '.mp4'].includes(ext)) {
    console.log(`🚫 Ignoring non-HTML content: ${url}`);
    return true;
  }
  return false;
}

// ——————————————————
//  5. Concurrent Crawling
// ——————————————————
async function crawlBatch(urls, db) {
  const results = [];
  for (const url of urls) {
    if (!url || visited.has(url)) {
      results.push(null);
      continue;
    }

    if (await shouldIgnore(url)) {
      visited.add(url); // Mark as visited to avoid re-queueing
      results.push(null);
      continue;
    }

    const existing = findPage(db, url);
    if (existing) {
      const now = Date.now();
      const crawledAt = new Date(existing.crawledAt).getTime();
      if (now - crawledAt <= STALE_THRESHOLD_MS) {
        console.log(`⏭️ Skipping fresh URL: ${url}`);
        visited.add(url);
        results.push(null);
        continue;
      }
    }

    const domain = new URL(url).hostname;
    domainVisitCount[domain] = (domainVisitCount[domain] || 0) + 1;
    if (domainVisitCount[domain] > PAGES_PER_DOMAIN) {
      results.push(null);
      continue;
    }

    console.log(`🔍 Crawling: ${url}`);
    try {
      const { data: html } = await axios.get(url, { timeout: 5000 });
      visited.add(url);
      results.push({ url, html });
    } catch (err) {
      console.error(`❌ Fetch failed for ${url}: ${err.message}`);
      visited.add(url); // Mark as visited to avoid retrying failed URLs
      results.push(null);
    }
  }
  return results;
}

async function crawl() {
  let db = loadDatabase();

  // Immediately start crawling with seed domains
  while (queue.length && visited.size < MAX_PAGES) {
    const batch = queue.splice(0, CONCURRENCY_LIMIT);
    const results = await crawlBatch(batch, db);

    for (const result of results) {
      if (!result) continue;

      const { url, html } = result;
      const $ = cheerio.load(html);
      const title = $('title').text().trim();
      const description =
        $('meta[name="description"]').attr('content') ||
        $('meta[property="og:description"]').attr('content') ||
        '';
      const images = $('img')
        .map((i, img) => normalizeURL($(img).attr('src'), url))
        .get()
        .filter(Boolean);
      const paras = $('p').map((i, p) => $(p).text().trim()).get().filter(t => t.length > 50);
      const content = paras.join(' ');
      const keywords = extractKeywords(title + ' ' + description + ' ' + content);
      const crawledAt = new Date().toISOString();

      // Upsert into DB
      const existing = findPage(db, url);
      const pageObj = { url, title, description, images, content, keywords, crawledAt };

      if (existing) {
        Object.assign(existing, pageObj);
        console.log(`♻️ Updated: ${url}`);
      } else {
        db.push(pageObj);
        console.log(`✅ Added: ${url}`);
      }
      saveDatabase(db);

      // Enqueue discovered links
      $('a').each((i, a) => {
        const link = normalizeURL($(a).attr('href'), url);
        if (!link || visited.has(link) || findPage(db, link)) return;
        queue.push(link);
      });
    }

    // Periodic save to avoid data loss
    if (visited.size % 10 === 0) saveDatabase(db);
  }

  // Restart if queue has URLs
  if (queue.length) {
    console.log('🔄 Restarting crawl with remaining queue...');
    await crawl();
  } else {
    console.log('🎉 Crawl complete! Waiting for new URLs...');
    // Keep running to allow manual queue additions or external triggers
    setTimeout(crawl, 60000); // Check queue every minute
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🛑 Caught interrupt signal. Saving database and exiting...');
  saveDatabase(loadDatabase());
  process.exit(0);
});

// Start crawling immediately
(async () => {
  console.log('🚀 Starting crawler with 20 seed domains...');
  await crawl();
})();