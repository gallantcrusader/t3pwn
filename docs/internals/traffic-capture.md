# Traffic capture: in-process MITM, no sidecar

T3Pwn records HTTP(S) traffic by running its own MITM proxy inside the server process, in a
`worker_thread`. The alternative -- shipping go-mitmproxy or mitmproxy as a child process -- was
rejected for M3. This note records the evidence and the constraints that follow from the choice.

## Decision

- Proxy: `node:http` + `node:tls`, no proxy library. The front `http.Server` handles absolute-form
  HTTP and `CONNECT`; TLS ClientHellos are wrapped in a server-side `TLSSocket` and fed to a
  listener-less `http.Server`. Non-TLS CONNECTs and failed interceptions are tunneled raw.
- Certificates: `@peculiar/x509` over Node WebCrypto, loaded with a dynamic `import` only when
  capture starts (it needs the `reflect-metadata` global). ECDSA P-256 leaves share one key;
  the per-host certificate cache is bounded. `node-forge` and the `openssl` CLI were rejected on
  speed and portability (see the spike report).
- Execution: the proxy and its SQLite writer run in a `worker_thread`. In-process on the main loop,
  32 parallel requests kept the loop 91-95% busy and reached 186 MB RSS from buffered bodies.
- Bind: `127.0.0.1`, OS-chosen port, `backlog: 511`. Remote clients read traffic through the T3 API,
  never through the proxy.
- Storage: separate `traffic.sqlite` with FTS5 trigram and content-addressed blobs under the state
  directory. It never shares the orchestration database.

The spike prototype and its exact run log are in `.plans/traffic-spike/` (git-ignored):
`REPORT.md`, `ca.js`, `proxy.js`, and `e2e.sh`.

## Evidence that drove it

- HTTP, HTTPS by hostname and IP SAN, gzip, 10 MB streams, `CONNECT` chaining, upstream chaining,
  `Upgrade` tunnels, and 2000 parallel requests were all captured. Fail-open worked when a client
  rejected the CA: the next request reached the origin certificate through a raw tunnel.
- Overhead on sequential keep-alive requests was about +0.04 ms (0.115 -> 0.140 ms HTTP,
  0.082 -> 0.121 ms HTTPS). mitmdump added about 1 ms and failed a 2000-request concurrency run that
  curl's parallel mode passed.
- A sidecar costs a 13 MB go-mitmproxy binary per platform or an 85 MB mitmproxy app, plus process
  lifecycle, signing, and crash recovery. It wins only on protocol coverage (HTTP/2, WebSocket
  frames).

## Constraints and consequences

- **HTTP/1.1 only.** ALPN offers `http/1.1`; h2-only clients (gRPC) fail the handshake and fall into
  fail-open. `node:http2` can be added behind the same TLS socket later.
- **WebSockets:** the `Upgrade` handshake is recorded, then the connection is tunneled. Frames are
  not captured in M3.
- **Fail-open is sticky and coarse.** A client that rejects the CA puts that `host:port` on the
  passthrough list. The list needs a TTL, diagnostics, and a "retry interception" action. With TLS
  1.3 a rejection can be observed after the server side looks secure, so the trigger is "TLS
  alert/reset before the first request".
- **Pinned and own-trust-store clients** (Go on macOS, Java, Electron) keep working but are not
  recorded.
- **Upstream TLS verification is off** because pentest targets are often self-signed; the exchange
  records the verification result.
- **Large bodies** must spill to blobs past 256 KiB while streaming. The proxy caps captured bodies
  at 4 MiB and records the true length separately.
- **Env injection is not just `HTTPS_PROXY`:**
  - Node clients only honor `HTTP_PROXY`/`HTTPS_PROXY` with `NODE_USE_ENV_PROXY=1`.
  - curl ignores uppercase `HTTP_PROXY` for `http://` URLs; set the lowercase variables too.
  - `SSL_CERT_FILE` replaces OpenSSL's store, so point it at a generated bundle of system roots plus
    our CA, not at `ca.pem` alone. Set `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`,
    `CURL_CA_BUNDLE`, `DENO_CERT`, and `GIT_SSL_CAINFO` too.
  - Go on macOS ignores `SSL_CERT_FILE`; Deno needs `DENO_CERT`.
- **Agent CLI traffic** also goes through the proxy when injected. Intercept only assessment-scope
  hosts, tunnel everything else unrecorded, and put provider API hosts in `NO_PROXY` so a proxy
  failure cannot take down the agent.
- **Adapter coverage:** the Claude adapter receives the per-turn proxy environment. Codex's
  app-server is shared across threads, so its per-thread shell environment needs a separate
  `shell_environment_policy.set` path; that is a follow-up, and ACP providers are best-effort.
  Capture is best-effort: a proxy failure is logged and the agent turn proceeds without it.

## Follow-ups

- HTTP/2 and WebSocket frame capture, behind the same socket.
- A richer passthrough UI with TTL and retry.
- Sidecar remains a documented fallback: a user can point the upstream-proxy setting at mitmproxy
  without changing T3Pwn.
