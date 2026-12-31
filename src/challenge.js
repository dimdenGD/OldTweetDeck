let solveId = 0;
let solveCallbacks = {};
let solverErrored = false;
let ready = false;

let solverIframe = document.createElement('iframe');
solverIframe.style.position = 'absolute';
solverIframe.width = '0px';
solverIframe.height = '0px';
solverIframe.style.border = 'none';
solverIframe.style.opacity = 0;
solverIframe.style.pointerEvents = 'none';
solverIframe.tabIndex = -1;
solverIframe.src = "https://tweetdeck.dimden.dev/solver.html?6"; // check source code of that page to make sure its safe if u dont trust it
fetch(solverIframe.src).catch(() => {
    console.error("Cannot load solver iframe");
    solverErrored = true;
    for(let id in solveCallbacks) {
        solveCallbacks[id].reject('Solver errored');
        delete solveCallbacks[id];
    }
});
let injectedBody = document.getElementById('injected-body');
if(injectedBody) injectedBody.appendChild(solverIframe);
else {
    let int = setInterval(() => {
        injectedBody = document.getElementById('injected-body');
        if(injectedBody) {
            clearInterval(int);
            injectedBody.appendChild(solverIframe);
        }
    }, 50);
}

function uuidV4() {
    const uuid = new Array(36);
    for (let i = 0; i < 36; i++) {
      uuid[i] = Math.floor(Math.random() * 16);
    }
    uuid[14] = 4; // set bits 12-15 of time-high-and-version to 0100
    uuid[19] = uuid[19] &= ~(1 << 2); // set bit 6 of clock-seq-and-reserved to zero
    uuid[19] = uuid[19] |= (1 << 3); // set bit 7 of clock-seq-and-reserved to one
    uuid[8] = uuid[13] = uuid[18] = uuid[23] = '-';
    return uuid.map((x) => x.toString(16)).join('');
}

async function readCryptoKey() {
    return new Promise((resolve, reject) => {
        let request = indexedDB.open("localforage");

        request.onerror = function(event) {
            reject(event);
        };

        request.onsuccess = function(event) {
            const db = event.target.result;

            // Open a transaction to access the keyvaluepairs object store
            if (db.objectStoreNames.contains('keyvaluepairs')) {
                const transaction = db.transaction(['keyvaluepairs'], 'readonly');
                const objectStore = transaction.objectStore('keyvaluepairs');
            
                objectStore.openCursor().onsuccess = function(event) {
                    const cursor = event.target.result;
                    if (cursor) {
                        // Check if the key matches the pattern
                        const key = cursor.key;
                        if (key.startsWith('device:rweb.dmCryptoKeys')) {
                            resolve(cursor.value);
                        }
                
                        // Move to the next entry
                        cursor.continue();
                    } else {
                        // No more entries, reject the promise
                        reject("No key found");
                    }
                };
            } else {
                reject("No key found");
            }
        };
    });
}

function findChallengeModuleInHtml(html) {
    let m = html.match(/\[((?:"[\w-]+",?)+)\]\.forEach\(function\(\w+\)\{var href="(https:\/\/abs\.twimg\.com\/[^"]+\/)"\+\w+\+"\.js";[^}]*?createElement\(['"]script['"]\)/);
    if(!m) return null;
    let names = m[1].match(/[\w-]+/g);
    if(names.length !== 1) return null;
    return `${m[2]}${names[0]}.js`;
}

async function findChallengeModule(entryUrl, imports) {
    let queue = [entryUrl];
    let seen = new Set();
    while(queue.length && seen.size < 30) {
        let url = queue.shift();
        url = imports[url] || url;
        if(seen.has(url)) continue;
        seen.add(url);
        let code = await fetch(url).then(res => res.text());
        if(code.includes('x-client-transaction-id')) {
            let m = code.match(/import\(["'`](\.{1,2}\/[\w\/-]+\.js)["'`]\)\.then\(\(?(\w+)\)?=>\2\.default\(\)\)/);
            if(m) return new URL(m[1], url).href;
        }
        for(let imp of code.matchAll(/from\s*["'`](\.{1,2}\/[\w\/-]+\.js)["'`]/g)) {
            queue.push(new URL(imp[1], url).href);
        }
    }
    return null;
}

function solveChallenge(path, method) {
    return new Promise((resolve, reject) => {
        if(solverErrored) {
            reject('Solver errored');
            return;
        }
        let id = solveId++;
        solveCallbacks[id] = { resolve, reject, path, method, time: Date.now() };
        if(!solverIframe.contentWindow) {
            solverIframe.addEventListener('load', () => {
                solverIframe.contentWindow.postMessage({ action: 'solve', id, path, method }, '*');
                setTimeout(() => {
                    if(solveCallbacks[id]) {
                        // try again
                        solverIframe.contentWindow.postMessage({ action: 'solve', id, path, method }, '*');
                    }
                }, 5000);
                setTimeout(() => {
                    if(solveCallbacks[id]) {
                        solveCallbacks[id].reject('Solver timed out');
                        delete solveCallbacks[id];
                    }
                }, 20000);
            });
        } else {
            solverIframe.contentWindow.postMessage({ action: 'solve', id, path, method }, '*');
            setTimeout(() => {
                if(solveCallbacks[id]) {
                    // try again
                    solverIframe.contentWindow.postMessage({ action: 'solve', id, path, method }, '*');
                }
            }, 5000);
            setTimeout(() => {
                if(solveCallbacks[id]) {
                    solveCallbacks[id].reject('Solver timed out');
                    delete solveCallbacks[id];
                }
            }, 20000);
        }
    });
}

window.addEventListener('message', e => {
    if(e.source !== solverIframe.contentWindow) return;
    let data = e.data;
    if(data.action === 'solved') {
        let { id, result } = data;
        if(solveCallbacks[id]) {
            solveCallbacks[id].resolve(result);
            delete solveCallbacks[id];
        }
    } else if(data.action === 'error') {
        let { id, error } = data;
        if(solveCallbacks[id]) {
            solveCallbacks[id].reject(error);
            delete solveCallbacks[id];
        }
    } else if(data.action === 'initError') {
        console.error('Solver init error:', data.error);
        solverErrored = true;
        for(let id in solveCallbacks) {
            solveCallbacks[id].reject('Solver errored');
            delete solveCallbacks[id];
        }
    } else if(data.action === 'ready') {
        ready = true;
    }
});

(async () => {
    try {
        try {
            let cryptoKey = await readCryptoKey();
            if(cryptoKey) {
                localStorage.device_id = cryptoKey.deviceId;
            } else if(!localStorage.device_id) {
                localStorage.device_id = uuidV4();
            }
        } catch(e) {
            console.warn(`Error during device id generation:`, e);
            if(!localStorage.device_id) {
                localStorage.device_id = uuidV4();
            }
        }

        let homepageData = await fetch(`https://${location.hostname}/`).then(res => res.text());
        let dom = new DOMParser().parseFromString(homepageData, 'text/html');
        let anims = Array.from(dom.querySelectorAll('svg[id^="loading-x"]')).map(svg => svg.outerHTML);

        let verificationCode = dom.querySelector('meta[name="twitter-site-verification"]').content;
        let initData;

        let vendorMatch = homepageData.match(/\/vendor\.(\w+)\.js"/);
        let entryMatch = homepageData.match(/https:\/\/abs\.twimg\.com\/[\w\/.-]+\/entry-client-[\w-]+\.js/);
        if(vendorMatch) {
            // webpack
            let vendorCode = vendorMatch[1];
            let challengePos = homepageData.match(/(\d+):"ondemand.s"/)[1];
            let challengeCode = homepageData.match(new RegExp(`${challengePos}:"(\\w+)"`))[1];
            let challengeData = await fetch(`https://abs.twimg.com/responsive-web/client-web/ondemand.s.${challengeCode}a.js`).then(res => res.text());
            console.log(`Successfully fetched challenge data (${challengeCode} / ${challengeData.length})`);
            let vendorData = await fetch(`https://abs.twimg.com/responsive-web/client-web/vendor.${vendorCode}.js`).then(res => res.text());
            console.log(`Successfully fetched vendor data (${vendorCode} / ${vendorData.length})`);
            initData = { challenge: challengeData, vendor: vendorData };
        } else if(entryMatch) {
            // vite
            let importMap = dom.querySelector('script[type="importmap"]')?.textContent;
            let imports = (importMap && JSON.parse(importMap).imports) || {};
            let challengeUrl = findChallengeModuleInHtml(homepageData) || await findChallengeModule(entryMatch[0], imports);
            if(!challengeUrl) throw new Error('Challenge module not found');
            console.log(`Found challenge module (${challengeUrl})`);
            initData = { challengeUrl };
            if(importMap) {
                // import map must be in the solver page itself, sandbox keeps it isolated from x.com
                let solverHtml = await fetch(solverIframe.src).then(res => res.text());
                solverIframe.setAttribute('sandbox', 'allow-scripts');
                solverIframe.srcdoc = solverHtml.replace('<head>', () => `<head><script type="importmap">${importMap}</script>`);
                await new Promise(resolve => solverIframe.addEventListener('load', resolve, { once: true }));
                // requests sent to the previous page are lost
                for(let id in solveCallbacks) {
                    let { path, method } = solveCallbacks[id];
                    solverIframe.contentWindow.postMessage({ action: 'solve', id, path, method }, '*');
                }
            }
        } else {
            throw new Error('Unknown client');
        }

        function sendInit() {
            console.log('Sending init');
            solverIframe.contentWindow.postMessage({
                action: 'init',
                ...initData,
                anims,
                verificationCode,
            }, '*');
        }
        if(solverIframe.contentWindow) {
            sendInit();
            setTimeout(() => {
                if(!ready) {
                    sendInit();
                }
            }, 2500);
        } else {
            setTimeout(() => {
                if(!ready) {
                    sendInit();
                }
            }, 2500);
            solverIframe.addEventListener('load', () => sendInit());
        }
    } catch (e) {
        console.error(`Error during challenge:`);
        console.error(e);
    }
})()