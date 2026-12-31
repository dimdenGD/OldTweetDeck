// Runs inside the solver iframe (serialized with toString), so it can't use anything from this file.
// Based on https://tweetdeck.dimden.dev/solver.html, with import map support.
function solverMain() {
    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function setPageData(data) {
        let animsDiv = document.getElementById("anims");
        for (let anim of data.anims) {
            animsDiv.innerHTML += `\n${anim}`;
        }
        let verif = document.querySelector(
            'meta[name="twitter-site-verification"]'
        );
        verif.content = data.verificationCode;
    }

    let inited = false;
    let initError = false,
        solver;
    window.addEventListener("message", async function (event) {
        if (event.source !== window.parent) {
            return;
        }
        let data = event.data;
        // console.log("Solver got message", data);
        if (data.action === "init") {
            try {
                if (inited) return;
                inited = true;
                if (data.challengeUrl) {
                    // new vite client
                    let url = new URL(data.challengeUrl);
                    if (url.protocol !== "https:" || url.hostname !== "abs.twimg.com") {
                        throw new Error("Bad challenge url");
                    }
                    setPageData(data);
                    if (data.importMap) {
                        // must be registered before the first import, X maps renamed chunks through it
                        let map = document.createElement("script");
                        map.type = "importmap";
                        map.textContent = data.importMap;
                        document.head.appendChild(map);
                    }
                    let mod = await import(url.href);
                    solver = await mod.default();
                    event.source.postMessage({ action: "ready" }, event.origin);
                    console.log("Solver initialized successfully");
                    return;
                }
                window.__SCRIPTS_LOADED__ = {
                    runtime: true
                };
                eval(data.vendor);
                setPageData(data);
                const idMatch = data.challenge.match(/\.push\(\[\[\d+\],\{(\d+)[:(]/);
                if (!idMatch) {
                    console.error('Module ID not found');
                    event.source.postMessage({ action: 'initError', error: 'Module ID not found' }, event.origin);
                    initError = true;
                    return;
                }
                const id = idMatch[1];
                const assignMatch = data.challenge.match(/(\w+\s*\.\s*default\s*=\s*)\(\s*\)\s*=>/);
                const propMatch = data.challenge.match(/default:\(\)=>(\w+)\}\)/);
                const arrayMatch = data.challenge.match(/\.d\([\w$]+,\["default",(\d+),([\w$]+)[,\]]/);
                if (!assignMatch && !propMatch && !arrayMatch) {
                    console.error('Default export not found');
                    event.source.postMessage({ action: 'initError', error: 'Default export not found' }, event.origin);
                    initError = true;
                    return;
                }
                let patchedChallengeData;
                if (assignMatch) {
                    patchedChallengeData = data.challenge.replace(
                        assignMatch[0],
                        `${assignMatch[1]}window.__CHALLENGE_FN__=()=>`
                    );
                } else if (propMatch) {
                    const defaultVar = propMatch[1];
                    patchedChallengeData = data.challenge.replace(
                        `default:()=>${defaultVar}`,
                        `default:(window._CHALLENGE=()=>${defaultVar})`
                    );
                } else {
                    const [, flag, defaultVar] = arrayMatch;
                    patchedChallengeData = data.challenge.replace(
                        `["default",${flag},${defaultVar}`,
                        `["default",${flag},(window._CHALLENGE=()=>${defaultVar},${defaultVar})`
                    );
                }
                eval(patchedChallengeData);
                // 1) Collect all module factories that have already been pushed
                const chunks = self.webpackChunk_twitter_responsive_web || [];
                const registry = {};
                for (const payload of chunks) {
                    // Each payload looks like: [chunkIds, moreModules, runtime]
                    // where moreModules is an object: { [moduleId]: factory }
                    if (payload && payload[1]) Object.assign(registry, payload[1]);
                }

                // 2) A minimal __webpack_require__ with a cache and a few helpers
                const cache = {};
                function wreq(id) {
                    if (cache[id]) return cache[id].exports;
                    const factory = registry[id];
                    if (!factory) throw new Error("No module with id " + id);

                    const module = { id, loaded: false, exports: {} };
                    cache[id] = module;

                    factory(module, module.exports, wreq);

                    module.loaded = true;
                    return module.exports;
                }

                wreq.d = (exports, definition) => {
                    if (Array.isArray(definition)) {
                        // newer webpack: flat [name, flag, value, ...] list
                        for (let i = 0; i < definition.length; i += 3) {
                            const [key, flag, value] = definition.slice(i, i + 3);
                            Object.defineProperty(exports, key, { enumerable: true, get: flag && typeof value === "function" ? value : () => value });
                        }
                        return;
                    }
                    for (const key in definition) {
                        Object.defineProperty(exports, key, { enumerable: true, get: definition[key] });
                    }
                };
                wreq.r = (exports) => {
                    if (typeof Symbol !== "undefined" && Symbol.toStringTag) {
                        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
                    }
                    Object.defineProperty(exports, "__esModule", { value: true });
                };
                wreq.n = (mod) => {
                    const getter = mod && mod.__esModule ? () => mod.default : () => mod;
                    wreq.d(getter, { a: getter });
                    return getter;
                };
                wreq.o = (obj, prop) => Object.prototype.hasOwnProperty.call(obj, prop);
                wreq.dn = (fn) => {
                    try {
                        if (typeof fn === "function" && !fn.name) Object.defineProperty(fn, "name", { value: "default", configurable: true });
                    } catch {}
                    return fn;
                };
                webpackChunk_twitter_responsive_web[1][1][id](chunks, cache, wreq);
                if (window.__CHALLENGE_FN__) {
                    window._CHALLENGE = () => window.__CHALLENGE_FN__;
                }
                solver = window._CHALLENGE();
                solver = solver();
                event.source.postMessage({ action: "ready" }, event.origin);
                console.log("Solver initialized successfully");
            } catch (e) {
                console.error("Error while initializing solver", e);
                event.source.postMessage({ action: "initError", error: String(e) }, event.origin);
                initError = String(e);
            }
        } else if (data.action === "solve") {
            if (initError) {
                event.source.postMessage(
                    { action: "error", error: "Challenge initialization error: " + initError, id: data.id },
                    event.origin
                );
                return;
            }
            if (!solver) {
                let i = 0;
                while (!solver && !initError && i++ < 200) {
                    await sleep(100);
                }
                if (initError || !solver) {
                    event.source.postMessage(
                        { action: "error", error: "Challenge initialization error: " + initError, id: data.id },
                        event.origin
                    );
                    return;
                }
            }
            try {
                let result = await solver(data.path, data.method);
                // console.log("Solved", data.path, data.method, result);
                event.source.postMessage(
                    { action: "solved", result, id: data.id },
                    event.origin
                );
            } catch (e) {
                event.source.postMessage(
                    { action: "error", error: e.message, id: data.id },
                    event.origin
                );
            }
        }
    });
}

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
// Opaque origin: X's challenge code can't touch the page, its storage or cookies.
solverIframe.setAttribute('sandbox', 'allow-scripts');
solverIframe.srcdoc = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="twitter-site-verification" content="loading"></head>
<body><div id="anims"></div><script>(${solverMain})()</${'script'}></body>
</html>`;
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
        solveCallbacks[id] = { resolve, reject, time: Date.now() };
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
            initData = { challengeUrl, importMap };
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