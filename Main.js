
(function () {
    if (window.NetworkMonitor) {
        console.log("[NetworkMonitor] Already installed.");
        return;
    }

    var originalFetch = window.fetch;
    var originalXHROpen = XMLHttpRequest.prototype.open;
    var originalXHRSend = XMLHttpRequest.prototype.send;
    var originalXHRSetHeader = XMLHttpRequest.prototype.setRequestHeader;

    var xhrData = new WeakMap();

    function formatPayload(payload) {
        if (payload === undefined || payload === null) {
            return "(empty)";
        }

        if (typeof payload !== "string") {
            try {
                return JSON.stringify(payload, null, 2);
            } catch (e) {
                return String(payload);
            }
        }

        try {
            return JSON.stringify(JSON.parse(payload), null, 2);
        } catch (e) {
            return payload;
        }
    }

    function printRequest(data) {
        console.groupCollapsed(
            "[NetworkMonitor] " + data.method + " " + data.url
        );

        console.log("REQUEST");
        console.log("URL:", data.url);
        console.log("Method:", data.method);
        console.log("Headers:", data.requestHeaders);
        console.log("Payload:", formatPayload(data.requestBody));

        if (data.response) {
            console.log("RESPONSE");
            console.log("Status:", data.response.status);
            console.log("Status Text:", data.response.statusText);
            console.log("Headers:", data.response.headers);
            console.log("Payload:", formatPayload(data.response.body));
        }

        if (data.error) {
            console.error("ERROR:", data.error);
        }

        console.groupEnd();
    }

    // ----------------------------------
    // FETCH MONITOR
    // ----------------------------------

    window.fetch = function (input, init) {
        var url = typeof input === "string" ? input : input.url;

        var method = (
            (init && init.method) ||
            (input instanceof Request ? input.method : "GET")
        ).toUpperCase();

        var headers = {};

        try {
            var requestHeaders = new Headers(
                (init && init.headers) ||
                (input instanceof Request ? input.headers : undefined)
            );

            requestHeaders.forEach(function (value, key) {
                headers[key] = value;
            });
        } catch (e) {}

        var body = init && init.body;

        if (body === undefined && input instanceof Request) {
            try {
                body = input.clone().text();
            } catch (e) {}
        }

        var data = {
            type: "fetch",
            method: method,
            url: url,
            requestHeaders: headers,
            requestBody: body,
            response: null,
            error: null
        };

        function finishRequest() {
            printRequest(data);
        }

        if (body && typeof body.then === "function") {
            body.then(function (value) {
                data.requestBody = value;
            }).catch(function () {});
        }

        return originalFetch.apply(this, arguments)
            .then(function (response) {
                var responseClone = response.clone();

                return responseClone.text().then(function (responseBody) {
                    var responseHeaders = {};

                    response.headers.forEach(function (value, key) {
                        responseHeaders[key] = value;
                    });

                    data.response = {
                        status: response.status,
                        statusText: response.statusText,
                        headers: responseHeaders,
                        body: responseBody
                    };

                    finishRequest();
                    return response;
                }).catch(function () {
                    data.response = {
                        status: response.status,
                        statusText: response.statusText,
                        headers: {},
                        body: "(Could not read response)"
                    };

                    finishRequest();
                    return response;
                });
            })
            .catch(function (error) {
                data.error = error;
                finishRequest();
                throw error;
            });
    };

    // ----------------------------------
    // XMLHttpRequest MONITOR
    // ----------------------------------

    XMLHttpRequest.prototype.open = function (
        method, url, async, username, password
    ) {
        xhrData.set(this, {
            method: method,
            url: url,
            requestHeaders: {},
            requestBody: null
        });

        return originalXHROpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        var data = xhrData.get(this);

        if (data) {
            data.requestHeaders[name] = value;
        }

        return originalXHRSetHeader.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function (body) {
        var xhr = this;
        var data = xhrData.get(xhr);

        if (data) {
            data.requestBody = body;

            xhr.addEventListener("loadend", function () {
                var responseBody;

                try {
                    responseBody = xhr.responseText;
                } catch (e) {
                    try {
                        responseBody = xhr.response;
                    } catch (e2) {
                        responseBody = "(Could not read response)";
                    }
                }

                data.response = {
                    status: xhr.status,
                    statusText: xhr.statusText,
                    headers: xhr.getAllResponseHeaders(),
                    body: responseBody
                };

                printRequest({
                    type: "xhr",
                    method: data.method,
                    url: data.url,
                    requestHeaders: data.requestHeaders,
                    requestBody: data.requestBody,
                    response: data.response,
                    error: xhr.status === 0
                        ? "Request failed or was blocked"
                        : null
                });
            }, { once: true });
        }

        return originalXHRSend.apply(this, arguments);
    };

    // ----------------------------------
    // PUBLIC INTERFACE
    // ----------------------------------

    window.NetworkMonitor = {
        active: true,

        stop: function () {
            if (!this.active) return;

            window.fetch = originalFetch;
            XMLHttpRequest.prototype.open = originalXHROpen;
            XMLHttpRequest.prototype.send = originalXHRSend;
            XMLHttpRequest.prototype.setRequestHeader = originalXHRSetHeader;

            this.active = false;
            console.log("[NetworkMonitor] Stopped.");
        },

        start: function () {
            console.log(
                "[NetworkMonitor] Use a fresh page reload to reinstall."
            );
        }
    };

    console.log("[NetworkMonitor] Installed successfully!");
})();
