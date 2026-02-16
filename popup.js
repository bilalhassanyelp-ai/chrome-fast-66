// Business Finder - Fast Background Scraper
let isScraping = false;
let db = null;

async function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('YelpScraperDB', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      db = request.result;
      resolve(db);
    };
    request.onupgradeneeded = (event) => {
      const database = event.target.result;
      if (!database.objectStoreNames.contains('scrapedBusinesses')) {
        const objectStore = database.createObjectStore('scrapedBusinesses', { keyPath: 'url' });
        objectStore.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };
  });
}

async function isBusinessScraped(url) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['scrapedBusinesses'], 'readonly');
    const objectStore = transaction.objectStore('scrapedBusinesses');
    const request = objectStore.get(url);
    request.onsuccess = () => resolve(!!request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveScrapedBusiness(url) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['scrapedBusinesses'], 'readwrite');
    const objectStore = transaction.objectStore('scrapedBusinesses');
    const data = { url: url, timestamp: Date.now() };
    const request = objectStore.put(data);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function getScrapedCount() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['scrapedBusinesses'], 'readonly');
    const objectStore = transaction.objectStore('scrapedBusinesses');
    const request = objectStore.count();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function clearScrapedData() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['scrapedBusinesses'], 'readwrite');
    const objectStore = transaction.objectStore('scrapedBusinesses');
    const request = objectStore.clear();
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

document.addEventListener('DOMContentLoaded', async function() {
  const scrapeBtn = document.getElementById('scrapeBtn');
  const clearBtn = document.getElementById('clearDbBtn');
  const urlInput = document.getElementById('urlInput');
  const urlCount = document.getElementById('urlCount');
  const logEl = document.getElementById('log');
  const statusEl = document.getElementById('status');

  const log = (msg) => {
    logEl.textContent += msg + '\n';
    logEl.scrollTop = logEl.scrollHeight;
  };

  const clearLog = () => { 
    logEl.textContent = ''; 
  };

  const updateStatus = (msg) => {
    statusEl.textContent = msg;
  };

  // URL counter
  urlInput.addEventListener('input', () => {
    const urls = parseUrls(urlInput.value);
    urlCount.textContent = `${urls.length} URLs`;
    urlCount.style.color = urls.length > 0 ? '#059669' : '#6b7280';
  });

  // Initialize
  try {
    await initDB();
    const totalScraped = await getScrapedCount();
    updateStatus(`Cache: ${totalScraped}`);
  } catch (error) {
    updateStatus('Database error');
    console.error('DB Init Error:', error);
  }

  // Start button
  scrapeBtn.addEventListener('click', async () => {
    if (isScraping) return;
    
    const urlText = urlInput.value.trim();
    
    if (!urlText) {
      alert('Please paste URLs');
      return;
    }

    const urls = parseUrls(urlText);
    
    if (!urls.length) {
      alert('No valid Yelp URLs found. Make sure URLs contain "yelp" and "search"');
      return;
    }
    
    isScraping = true;
    scrapeBtn.disabled = true;
    scrapeBtn.innerHTML = '<span class="spinner"></span>Running...';
    clearLog();

    try {
      await startScraping(urls, log, updateStatus);
    } catch (error) {
      log(`Error: ${error.message}`);
      console.error('Scraping Error:', error);
    } finally {
      isScraping = false;
      scrapeBtn.disabled = false;
      scrapeBtn.textContent = 'Start';
    }
  });

  // Clear button
  clearBtn.addEventListener('click', async () => {
    if (confirm('Clear all cached data?')) {
      try {
        await clearScrapedData();
        clearLog();
        updateStatus('Cleared');
        setTimeout(async () => {
          const count = await getScrapedCount();
          updateStatus(`Cache: ${count}`);
        }, 1000);
      } catch (error) {
        updateStatus('Failed');
      }
    }
  });
});

// Parse URLs from textarea - FIXED VERSION
function parseUrls(text) {
  if (!text || !text.trim()) return [];
  
  const lines = text.split('\n');
  const urls = [];
  
  for (const line of lines) {
    const trimmed = line.trim();
    
    // Check if line contains yelp domain
    if (trimmed && trimmed.includes('yelp.')) {
      // Extract full URL if it starts with http
      if (trimmed.startsWith('http')) {
        urls.push(trimmed);
      }
    }
  }
  
  return urls;
}

// Main scraping function
async function startScraping(searchUrls, log, updateStatus) {
  const PARALLEL_FETCH = 20;
  const PHOTO_BATCH = 300; // Increased batch size
  const PARALLEL_PHOTOS = 30; // Parallel requests within batch
  const REQUEST_TIMEOUT = 15000;
  const BATCH_DELAY = 2000; // 2 second delay between batches
  const RETRY_DELAY = 5000; // 5 seconds wait on 429

  log(`Starting scraping...`);
  log(`URLs: ${searchUrls.length}\n`);
  updateStatus('Fetching...');

  const allBusinessUrls = new Set();
  let fetched = 0;

  // Fetch search pages in parallel
  for (let i = 0; i < searchUrls.length; i += PARALLEL_FETCH) {
    const batch = searchUrls.slice(i, i + PARALLEL_FETCH);
    
    const batchPromises = batch.map(async (searchUrl) => {
      try {
        const response = await fetch(searchUrl, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT),
          cache: 'no-store',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        });

        if (response.ok) {
          const html = await response.text();
          const sponsoredUrls = extractSponsoredFromHTML(html);
          sponsoredUrls.forEach(url => allBusinessUrls.add(url));
        }
        
        fetched++;
        
      } catch (error) {
        fetched++;
        console.error('Fetch error:', error);
      }
    });
    
    await Promise.all(batchPromises);
    updateStatus(`Fetching ${fetched}/${searchUrls.length}...`);
  }

  const urlsArray = [...allBusinessUrls];
  
  if (!urlsArray.length) {
    log('No sponsored ads found');
    updateStatus('No results');
    return;
  }

  log(`Total found: ${urlsArray.length}`);

  // Filter duplicates
  updateStatus('Filtering...');
  const newUrls = [];
  
  for (const url of urlsArray) {
    const alreadyScraped = await isBusinessScraped(url);
    if (!alreadyScraped) {
      newUrls.push(url);
    }
  }

  log(`New: ${newUrls.length} | Cached: ${urlsArray.length - newUrls.length}`);

  if (!newUrls.length) {
    log('All already checked');
    const total = await getScrapedCount();
    updateStatus(`Done - ${total} cache`);
    return;
  }

  // Check photos with intelligent batching and retry
  updateStatus('Checking photos...');
  
  const businessesWithPhotos = [];
  let processed = 0;
  let retryCount = 0;
  const MAX_RETRIES = 3;

  // Helper function to fetch with retry on 429
  async function fetchWithRetry(url, retries = 0) {
    try {
      const photosUrl = url.replace('/biz/', '/biz_photos/');
      
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
      
      const response = await fetch(photosUrl, {
        signal: controller.signal,
        cache: 'no-store'
      });
      
      clearTimeout(timeout);
      
      // Handle 429 - Too Many Requests
      if (response.status === 429) {
        if (retries < MAX_RETRIES) {
          const waitTime = RETRY_DELAY * (retries + 1); // Exponential backoff
          console.log(`429 detected, waiting ${waitTime}ms before retry ${retries + 1}/${MAX_RETRIES}`);
          await new Promise(resolve => setTimeout(resolve, waitTime));
          return fetchWithRetry(url, retries + 1);
        }
        throw new Error('Rate limit exceeded after retries');
      }
      
      if (response.ok) {
        const html = await response.text();
        const hasRecentPhotos = checkRecentPhotos(html);
        return hasRecentPhotos;
      }
      
      return false;
      
    } catch (error) {
      if (error.name === 'AbortError') {
        console.log(`Timeout for ${url}`);
      }
      return false;
    }
  }

  // Process in large batches of 300, but with parallel control
  for (let i = 0; i < newUrls.length; i += PHOTO_BATCH) {
    const largeBatch = newUrls.slice(i, i + PHOTO_BATCH);
    
    // Within each 300-item batch, process in smaller parallel chunks
    for (let j = 0; j < largeBatch.length; j += PARALLEL_PHOTOS) {
      const parallelChunk = largeBatch.slice(j, j + PARALLEL_PHOTOS);
      
      const chunkPromises = parallelChunk.map(async (url) => {
        const hasPhotos = await fetchWithRetry(url);
        
        if (hasPhotos) {
          businessesWithPhotos.push(url);
        }
        
        await saveScrapedBusiness(url);
        processed++;
      });
      
      await Promise.all(chunkPromises);
      updateStatus(`Checking: ${processed}/${newUrls.length}`);
      
      // Small delay between parallel chunks to prevent rate limiting
      if (j + PARALLEL_PHOTOS < largeBatch.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    
    // Delay between large batches to ensure rate limits are respected
    if (i + PHOTO_BATCH < newUrls.length) {
      log(`Batch ${Math.floor(i/PHOTO_BATCH) + 1} done, waiting ${BATCH_DELAY/1000}s...`);
      await new Promise(resolve => setTimeout(resolve, BATCH_DELAY));
    }
  }

  log(`Checked: ${processed}`);
  log(`Active: ${businessesWithPhotos.length}`);
  
  const totalInDb = await getScrapedCount();

  // Download results
  if (businessesWithPhotos.length > 0) {
    const fileContent = businessesWithPhotos.join('\n');
    const blob = new Blob([fileContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    
    chrome.downloads.download({
      url: url,
      filename: `results_${Date.now()}.txt`
    });
    
    log(`Downloaded ${businessesWithPhotos.length} results`);
    updateStatus(`Done - ${totalInDb} cache`);
  } else {
    log('No active businesses found');
    updateStatus(`Done - ${totalInDb} cache`);
  }
}

// Extract sponsored ads from HTML
function extractSponsoredFromHTML(html) {
  const urls = [];
  
  // Pattern for sponsored ad links
  const adPattern = /href="\/adredir\?[^"]*redirect_url=([^&"]+)/g;
  let match;
  
  while ((match = adPattern.exec(html)) !== null) {
    try {
      const url = decodeURIComponent(match[1]);
      if (url.includes('/biz/')) {
        const cleanUrl = url.split('?')[0].split('#')[0];
        urls.push(cleanUrl);
      }
    } catch (e) {
      // Skip invalid
    }
  }
  
  return [...new Set(urls)];
}

// Check for recent photos (last 3 days)
function checkRecentPhotos(html) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  const twoDaysAgo = new Date();
  twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
  twoDaysAgo.setHours(0, 0, 0, 0);

  const dateMatches = html.match(/"uploadDate":"([^"]+)"/g);
  
  if (!dateMatches) return false;
  
  for (const match of dateMatches) {
    const dateStr = match.match(/"uploadDate":"([^"]+)"/)[1];
    const photoDate = new Date(dateStr);
    photoDate.setHours(0, 0, 0, 0);
    
    if (photoDate >= twoDaysAgo && photoDate <= today) {
      return true;
    }
  }
  
  return false;
}
