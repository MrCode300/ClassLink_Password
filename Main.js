
(function () {
    if (window.NetworkMonitor) {
        console.warn("[NetworkMonitor] Already loaded.");
        return;
    }

    const NetworkMonitor = {
        active: false,
        requests: [],
        nextId: 1,

        options: {
            endpoints: [],
            caseSensitive: false
        },

        originals: {},

        format(value) {
            if (value === undefined) return "(none)";
            if (value === null) return "null";

            if (typeof FormData !== "undefined" && value instanceof FormData) {
                const result = {};

                value.forEach((item, key) => {
                    result[key] = item instanceof File
                        ? { file: item.name, type: item.type, size: item.size }
                        : item;
                });

                return JSON.stringify(result, null, 2);
            }

            if (typeof URLSearchParams !== "undefined" &&
                value instanceof URLSearchParams) {
                return value.toString();
            }

            if (typeof value === "string") return value;

            if (value instanceof ArrayBuffer) {
                return "[ArrayBuffer: " + value.byteLength + " bytes]";
            }

            try {
                return JSON.stringify(value, null, 2);
            } catch (e) {
                return String(value);
            }
        },

        getHeaders(headers) {
            const result = {};

            try {
                if (headers instanceof Headers) {
                    headers.forEach((value, key) => {
                        result[key] = value;
                    });
                } else if (Array.isArray(headers)) {
                    headers.forEach(([key, value]) => {
                        result[key] = value;
                    });
                } else if (headers) {
                    Object.assign(result, headers);
                }
            } catch (e) {}

            return result;
        },

        matches(url) {
            const endpoints = this.options.endpoints;

            if (!endpoints.length) return true;

            let target = String(url);

            if (!this.options.caseSensitive) {
                target = target.toLowerCase();
            }

            return endpoints.some(endpoint => {
                let value = String(endpoint);

                if (!this.options.caseSensitive) {
                    value = value.toLowerCase();
                }

                return target.includes(value);
            });
        },

        createRequest(data) {
            const entry = {
                id: this.nextId++,
                timestamp: new Date().toISOString(),
                type: data.type,
                method: data.method,
                url: data.url,
                requestHeaders: data.requestHeaders || {},
                requestPayload: data.requestPayload,
                response: null
            };

            this.requests.push(entry);

            console.groupCollapsed(
                "%c[NetworkMonitor #" + entry.id + "] " +
                entry.method + " " + entry.url,
                "color: #3498db; font-weight: bold;"
            );

            console.log("Request:", {
                method: entry.method,
                url: entry.url,
                headers: entry.requestHeaders,
                payload: entry.requestPayload
            });

            console.groupEnd();

            // Run the custom callback for every matching request.
            try {
                this.onNetworkRequest(entry.requestPayload, entry);
            } catch (error) {
                console.error("[NetworkMonitor] onNetworkRequest error:", error);
            }

            return entry;
        },
        onNetworkRequest(payload, request) {
            console.log(payload)
        },

        async getFetchBody(input, init) {
            if (init && init.body !== undefined) {
                return this.format(init.body);
            }

            try {
                if (input instanceof Request) {
                    return await input.clone().text();
                }
            } catch (e) {
                return "(unable to read request body)";
            }

            return "(none)";
        },

        async captureFetchResponse(entry, response, started) {
            let payload = "(unable to read response)";

            try {
                payload = await response.clone().text();
            } catch (e) {}

            entry.response = {
                status: response.status,
                statusText: response.statusText,
                headers: this.getHeaders(response.headers),
                payload: payload,
                duration: Math.round(performance.now() - started)
            };
        },

        captureFetchError(entry, error, started) {
            entry.response = {
                status: 0,
                statusText: "Network Error",
                headers: {},
                payload: "(none)",
                duration: Math.round(performance.now() - started),
                error: String(error)
            };
        },

        start(options = {}) {
            if (this.active) {
                console.warn("[NetworkMonitor] Already running.");
                return;
            }

            this.options = {
                endpoints: options.endpoints || [],
                caseSensitive: options.caseSensitive || false
            };

            const monitor = this;

            // =========================
            // FETCH INTERCEPTION
            // =========================

            this.originals.fetch = window.fetch;

            window.fetch = function (input, init) {
                const url = input instanceof Request
                    ? input.url
                    : String(input);

                if (!monitor.matches(url)) {
                    return monitor.originals.fetch.apply(this, arguments);
                }

                const method = (
                    init && init.method
                        ? init.method
                        : input instanceof Request
                            ? input.method
                            : "GET"
                ).toUpperCase();

                const headers = monitor.getHeaders(
                    init && init.headers !== undefined
                        ? init.headers
                        : input instanceof Request
                            ? input.headers
                            : null
                );

                const started = performance.now();
                const originalArgs = arguments;
                const originalThis = this;

                // Start the actual request immediately.
                const networkPromise = monitor.originals.fetch.apply(
                    originalThis, originalArgs
                );

                // Read payload and display it when available.
                monitor.getFetchBody(input, init).then(body => {
                    const entry = monitor.createRequest({
                        type: "fetch",
                        method: method,
                        url: url,
                        requestHeaders: headers,
                        requestPayload: body
                    });

                    networkPromise.then(
                        response => {
                            monitor.captureFetchResponse(
                                entry, response, started
                            );
                        },
                        error => {
                            monitor.captureFetchError(
                                entry, error, started
                            );
                        }
                    );
                });

                return networkPromise;
            };

            // =========================
            // XMLHttpRequest INTERCEPTION
            // =========================

            const prototype = XMLHttpRequest.prototype;

            this.originals.xhrOpen = prototype.open;
            this.originals.xhrSend = prototype.send;
            this.originals.xhrSetHeader = prototype.setRequestHeader;

            prototype.open = function (method, url) {
                this._networkMonitorData = {
                    method: String(method).toUpperCase(),
                    url: String(url),
                    headers: {}
                };

                return monitor.originals.xhrOpen.apply(this, arguments);
            };

            prototype.setRequestHeader = function (name, value) {
                if (this._networkMonitorData) {
                    this._networkMonitorData.headers[name] = value;
                }

                return monitor.originals.xhrSetHeader.apply(this, arguments);
            };

            prototype.send = function (body) {
                const xhr = this;
                const data = xhr._networkMonitorData;

                if (!data || !monitor.matches(data.url)) {
                    return monitor.originals.xhrSend.apply(this, arguments);
                }

                const started = performance.now();

                const entry = monitor.createRequest({
                    type: "xhr",
                    method: data.method,
                    url: data.url,
                    requestHeaders: data.headers,
                    requestPayload: monitor.format(body)
                });

                xhr.addEventListener("loadend", function () {
                    let payload = "(unable to read response)";

                    try {
                        if (xhr.responseType === "" ||
                            xhr.responseType === "text") {
                            payload = xhr.responseText;
                        } else {
                            payload = monitor.format(xhr.response);
                        }
                    } catch (e) {}

                    entry.response = {
                        status: xhr.status,
                        statusText: xhr.statusText,
                        headers: monitor.parseXHRHeaders(
                            xhr.getAllResponseHeaders()
                        ),
                        payload: payload,
                        duration: Math.round(
                            performance.now() - started
                        )
                    };
                }, { once: true });

                return monitor.originals.xhrSend.apply(this, arguments);
            };

            this.active = true;

            console.log("[NetworkMonitor] Started.");
            console.log(
                "Endpoint filters:",
                this.options.endpoints.length
                    ? this.options.endpoints
                    : "All endpoints"
            );
        },

        parseXHRHeaders(headers) {
            const result = {};

            if (!headers) return result;

            headers.trim().split(/[\r\n]+/).forEach(line => {
                const index = line.indexOf(":");

                if (index > 0) {
                    result[line.slice(0, index).trim()] =
                        line.slice(index + 1).trim();
                }
            });

            return result;
        },

        getResponses() {
            const completed = this.requests.filter(
                request => request.response !== null
            );

            const pending = this.requests.length - completed.length;

            if (!completed.length) {
                console.log("[NetworkMonitor] No responses available yet.");
                return [];
            }

            completed.forEach(request => {
                const response = request.response;

                console.groupCollapsed(
                    "%c[NetworkMonitor #" + request.id + "] " +
                    response.status + " " + request.method +
                    " " + request.url,
                    "color: " +
                    (response.status >= 400 ? "red" : "green") +
                    "; font-weight: bold;"
                );

                console.log("Status:", response.status, response.statusText);
                console.log("Response headers:", response.headers);
                console.log("Response payload:", response.payload);
                console.log("Duration:", response.duration + " ms");

                if (response.error) {
                    console.error("Error:", response.error);
                }

                console.groupEnd();
            });

            console.log(
                "[NetworkMonitor] Displayed " + completed.length +
                " responses. Pending: " + pending
            );

            return completed.map(request => ({
                id: request.id,
                method: request.method,
                url: request.url,
                ...request.response
            }));
        },

        stop() {
            if (!this.active) {
                console.warn("[NetworkMonitor] Not running.");
                return;
            }

            window.fetch = this.originals.fetch;

            XMLHttpRequest.prototype.open = this.originals.xhrOpen;
            XMLHttpRequest.prototype.send = this.originals.xhrSend;
            XMLHttpRequest.prototype.setRequestHeader =
                this.originals.xhrSetHeader;

            this.active = false;

            console.log("[NetworkMonitor] Stopped.");
        }
    };

    window.NetworkMonitor = NetworkMonitor;

    console.log("[NetworkMonitor] Loaded successfully.");
})();
NetworkMonitor.start({
    endpoints: ["https://auth.apis.classlink.com/v1/login/v3.0/authenticate?resolution=1280x800"]
});
