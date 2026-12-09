
(function () {
    if (window.NetworkLogger) {
        console.log("NetworkLogger is already loaded.");
        return;
    }

    const NetworkLogger = {
        active: false,
        options: {
            endpoints: [],
            caseSensitive: false
        },

        requests: [],

        originalFetch: null,
        originalXHROpen: null,
        originalXHRSend: null,
        originalXHRSetHeader: null,

        // Convert values into readable text.
        format(value) {
            if (value === undefined) return "(none)";
            if (value === null) return "null";

            if (typeof value === "string") {
                return value;
            }

            try {
                return JSON.stringify(value, null, 2);
            } catch (e) {
                return String(value);
            }
        },

        // Convert Headers into an ordinary object.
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

        // Determine whether a URL matches our filters.
        matches(url) {
            const endpoints = this.options.endpoints;

            if (!endpoints || endpoints.length === 0) {
                return true;
            }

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

        // Save and display a captured request.
        log(data) {
            const entry = {
                id: this.requests.length + 1,
                timestamp: new Date().toISOString(),
                ...data
            };

            this.requests.push(entry);

            const failed = !entry.status || entry.status >= 400;

            console.groupCollapsed(
                `%c[NetworkLogger] ${entry.method} ${entry.status || "ERROR"} ${entry.url}`,
                `color: ${failed ? "red" : "green"}; font-weight: bold;`
            );

            console.log("Request:", {
                method: entry.method,
                url: entry.url,
                headers: entry.requestHeaders,
                payload: entry.requestPayload
            });

            console.log("Response:", {
                status: entry.status,
                statusText: entry.statusText,
                headers: entry.responseHeaders,
                payload: entry.responsePayload
            });

            console.log("Duration:", entry.duration + " ms");

            if (entry.error) {
                console.error("Error:", entry.error);
            }

            console.log("Complete request:", entry);

            console.groupEnd();

            return entry;
        },

        // Read a Request body without consuming the original.
        async getRequestBody(input, init) {
            if (init && init.body !== undefined) {
                return this.format(init.body);
            }

            try {
                if (input instanceof Request) {
                    return await input.clone().text();
                }
            } catch (e) {}

            return "(none)";
        },

        start(options = {}) {
            if (this.active) {
                console.warn("NetworkLogger is already running.");
                return;
            }

            this.options = {
                endpoints: options.endpoints || [],
                caseSensitive: options.caseSensitive || false
            };

            // -------------------------
            // FETCH INTERCEPTION
            // -------------------------

            this.originalFetch = window.fetch;

            const logger = this;

            window.fetch = function (input, init) {
                const url = input instanceof Request
                    ? input.url
                    : String(input);

                const method = (
                    init && init.method
                        ? init.method
                        : input instanceof Request
                            ? input.method
                            : "GET"
                ).toUpperCase();

                const headers = logger.getHeaders(
                    init && init.headers !== undefined
                        ? init.headers
                        : input instanceof Request
                            ? input.headers
                            : null
                );

                const shouldLog = logger.matches(url);
                const started = performance.now();

                const promise = logger.originalFetch.apply(this, arguments);

                if (shouldLog) {
                    Promise.all([
                        logger.getRequestBody(input, init),
                        promise.then(async response => {
                            let responseBody;

                            try {
                                responseBody = await response.clone().text();
                            } catch (e) {
                                responseBody = "(unable to read response body)";
                            }

                            return {
                                status: response.status,
                                statusText: response.statusText,
                                headers: logger.getHeaders(response.headers),
                                body: responseBody
                            };
                        })
                    ]).then(([requestBody, response]) => {
                        logger.log({
                            type: "fetch",
                            method,
                            url,
                            requestHeaders: headers,
                            requestPayload: requestBody,
                            status: response.status,
                            statusText: response.statusText,
                            responseHeaders: response.headers,
                            responsePayload: response.body,
                            duration: Math.round(
                                performance.now() - started
                            )
                        });
                    }).catch(error => {
                        logger.log({
                            type: "fetch",
                            method,
                            url,
                            requestHeaders: headers,
                            requestPayload: "(unknown)",
                            status: 0,
                            statusText: "Network Error",
                            responseHeaders: {},
                            responsePayload: "(none)",
                            duration: Math.round(
                                performance.now() - started
                            ),
                            error: String(error)
                        });
                    });
                }

                return promise;
            };

            // -------------------------
            // XMLHttpRequest INTERCEPTION
            // -------------------------

            const prototype = XMLHttpRequest.prototype;

            this.originalXHROpen = prototype.open;
            this.originalXHRSend = prototype.send;
            this.originalXHRSetHeader = prototype.setRequestHeader;

            prototype.open = function (method, url) {
                this._networkLogger = {
                    method: String(method).toUpperCase(),
                    url: String(url),
                    headers: {},
                    started: 0
                };

                return logger.originalXHROpen.apply(this, arguments);
            };

            prototype.setRequestHeader = function (name, value) {
                if (this._networkLogger) {
                    this._networkLogger.headers[name] = value;
                }

                return logger.originalXHRSetHeader.apply(this, arguments);
            };

            prototype.send = function (body) {
                const xhr = this;
                const data = xhr._networkLogger;

                if (!data || !logger.matches(data.url)) {
                    return logger.originalXHRSend.apply(this, arguments);
                }

                data.started = performance.now();

                xhr.addEventListener("loadend", function () {
                    let responseBody;

                    try {
                        if (xhr.responseType === "" ||
                            xhr.responseType === "text") {
                            responseBody = xhr.responseText;
                        } else {
                            responseBody = logger.format(xhr.response);
                        }
                    } catch (e) {
                        responseBody = "(unable to read response body)";
                    }

                    logger.log({
                        type: "xhr",
                        method: data.method,
                        url: data.url,
                        requestHeaders: data.headers,
                        requestPayload: logger.format(body),
                        status: xhr.status,
                        statusText: xhr.statusText,
                        responseHeaders: logger.parseXHRHeaders(
                            xhr.getAllResponseHeaders()
                        ),
                        responsePayload: responseBody,
                        duration: Math.round(
                            performance.now() - data.started
                        )
                    });
                }, { once: true });

                return logger.originalXHRSend.apply(this, arguments);
            };

            this.active = true;

            console.log(
                "[NetworkLogger] Started.",
                "Endpoint filters:",
                this.options.endpoints.length
                    ? this.options.endpoints
                    : "All endpoints"
            );
        },

        // Convert XHR response headers into an object.
        parseXHRHeaders(headers) {
            const result = {};

            if (!headers) return result;

            headers.trim().split(/[\r\n]+/).forEach(line => {
                const index = line.indexOf(":");

                if (index > 0) {
                    const key = line.slice(0, index).trim();
                    const value = line.slice(index + 1).trim();
                    result[key] = value;
                }
            });

            return result;
        },

        stop() {
            if (!this.active) return;

            window.fetch = this.originalFetch;

            XMLHttpRequest.prototype.open = this.originalXHROpen;
            XMLHttpRequest.prototype.send = this.originalXHRSend;
            XMLHttpRequest.prototype.setRequestHeader =
                this.originalXHRSetHeader;

            this.active = false;

            console.log("[NetworkLogger] Stopped.");
        },

        clear() {
            this.requests = [];
            console.clear();
            console.log("[NetworkLogger] Request history cleared.");
        },

        getRequests() {
            return this.requests;
        }
    };

    window.NetworkLogger = NetworkLogger;

    console.log("NetworkLogger loaded successfully.");
    console.log("Use NetworkLogger.start() to begin.");
})();
