import type { EgressGuard } from "./egress-guard.ts";
import { createPinnedFetch } from "./pinned-fetch.ts";
import {
  evaluateHttpAssertions,
  hasHttpAssertions,
  needsAssertionBody,
  readAssertionBody,
  type HttpAssertionConfig,
} from "./http-assertions.ts";

/**
 * The http check, run from inside the customer's network.
 *
 * ## The address rule here is the fleet's, inverted
 *
 * The cloud fleet (`packages/checker`) refuses private addresses, because a
 * customer could otherwise point our probes at our own internals or at someone
 * else's. That reasoning does not transfer: this process runs on hardware the
 * customer owns, was started by the customer, and exists precisely to reach
 * `10.0.3.14:8080`. Blocking private addresses here would block the product.
 *
 * What replaces it is `egress-policy.ts`, which runs the same address
 * arithmetic with the verdict the other way up: a private location refuses
 * PUBLIC space, refuses cloud metadata endpoints unconditionally, and honours
 * an allowlist held on the customer's own machine
 * (`docs/private-probe-locations.md` section 3.3). It arrives here as the
 * optional `egress` argument and is consulted on the first request AND on
 * every redirect hop, because a redirect is a dial at an address the first
 * verdict never saw. A hop that carries a credential is judged with the
 * public-address rule enforced in every mode and is pinned to the approved
 * addresses, so a check URL the server chose can never carry this machine's
 * secret to the internet, by name or by rebinding.
 *
 * Everything else the fleet probe does for its own safety was already here and
 * was never about SSRF:
 *
 * - A hard total deadline, so a stalled target cannot pin a scheduler slot.
 * - The body is never buffered UNLESS a response assertion needs it (Monitor
 *   Phase 4), and even then only up to `MAX_ASSERTION_BODY_BYTES`
 *   (http-assertions.ts) -- never the whole thing. A check with no
 *   assertions configured still never reads the body at all, exact prior
 *   behavior: the status line is all it needs, and a private target's body
 *   is customer data we have no business holding beyond what the customer
 *   explicitly asked this check to look for.
 * - Redirects are followed manually, capped, and only to http/https. An
 *   internal service redirecting to `file:///etc/shadow` is a real shape, and
 *   `fetch` with `redirect: "follow"` would happily chase whatever it got.
 */

export const MAX_REDIRECTS = 3;
export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The up/down rule, behind a mutable holder so `check-http.test.ts` can swap in
 * a broken one and prove the assertion that depends on it actually fails. A
 * bare `const` would be untestable in that way, and a guard nobody has watched
 * fail is decoration. Only consulted when a check has no status-override
 * assertion configured -- see `runHttpCheck`.
 */
export const httpRules = {
  isUp: (status: number): boolean => status >= 200 && status < 300,
};

/** The stored reason for a request that got no response in time, naming the
 * limit. Same wording as the hosted probe (packages/checker/failure-reason.ts). */
function timeoutReason(timeoutMs: number): string {
  const seconds = Math.round(timeoutMs / 100) / 10;
  return `No response within ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

export interface HttpOutcome {
  ok: boolean;
  statusCode?: number;
  latencyMs: number;
  error?: string;
}

export async function runHttpCheck(
  url: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
  /** Response assertions (Monitor Phase 4). Omitted, or a check with no
   * assertion field set, means exact prior behavior: the body is never read
   * and only the status line (via `httpRules.isUp`) decides up/down. */
  assertions?: HttpAssertionConfig,
  /** The egress policy for this location (section 3.3). Omitted means the
   * pre-guard behaviour: dial whatever the URL names. Supplied, it is asked
   * before the first request and again before every redirect hop. */
  egress?: EgressGuard,
  /** Resolved request headers for an authenticated check (private locations
   * phase 3), already built by `secrets.ts`'s `prepareCheckAuth`. Sent on
   * the first request and on any redirect hop to the SAME origin, and never
   * to another origin: a credential configured for `10.0.0.5:8443` is not
   * handed to wherever that service chose to redirect, which is the rule
   * browsers and curl follow for the same reason. */
  authHeaders?: Record<string, string> | null,
): Promise<HttpOutcome> {
  const withAssertions = assertions && hasHttpAssertions(assertions) ? assertions : undefined;
  const started = Date.now();
  // One deadline for the WHOLE chain, not per hop: three redirects each
  // sitting just under a per-hop timeout is the classic way a "10 second"
  // check spends forty.
  const deadline = started + timeoutMs;

  let current = url;
  let credentialOrigin: string | null = null;
  if (authHeaders) {
    try {
      credentialOrigin = new URL(url).origin;
    } catch {
      // Refused as "Invalid URL" on the first hop below.
    }
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { ok: false, latencyMs: Date.now() - started, error: timeoutReason(timeoutMs) };
    }

    let target: URL;
    try {
      target = new URL(current);
    } catch {
      return { ok: false, latencyMs: Date.now() - started, error: "Invalid URL" };
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      const label = hop === 0 ? "Unsupported monitor target" : "Unsupported redirect target";
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: `${label}: ${target.protocol.replace(":", "")} is not http or https`,
      };
    }

    // The credential rides this hop only to the origin it was configured
    // for, which is the rule browsers and curl follow too.
    const sendCredential = authHeaders != null && credentialOrigin !== null && target.origin === credentialOrigin;
    let dial = fetchImpl;
    if (egress) {
      // Per hop, never once per check. A hostname that resolves privately on
      // the first dial and publicly on the second is exactly the DNS-rebinding
      // shape this has to catch, and a redirect is the cheapest way to reach a
      // second host entirely.
      const decision = await egress(target.hostname, portFor(target), { credentialed: sendCredential });
      if (!decision.proceed) {
        return { ok: false, latencyMs: Date.now() - started, error: decision.error };
      }
      // A credentialed hop is pinned to the addresses the guard just
      // approved (pinned-fetch.ts), so the name cannot be re-resolved
      // somewhere else between the verdict and the dial. A caller-supplied
      // fetchImpl is a test seam and is used as given.
      if (sendCredential && fetchImpl === fetch) dial = createPinnedFetch(decision.addresses);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let res: Response;
    try {
      res = await dial(target.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: sendCredential
          ? { ...authHeaders, "user-agent": "RealUptime-Monitor-Agent" }
          : { "user-agent": "RealUptime-Monitor-Agent" },
      });
    } catch (err) {
      const latencyMs = Date.now() - started;
      if (controller.signal.aborted) {
        return { ok: false, latencyMs, error: timeoutReason(timeoutMs) };
      }
      return { ok: false, latencyMs, error: describeFetchError(err) };
    } finally {
      clearTimeout(timer);
    }

    const status = res.status;
    if (status >= 300 && status < 400) {
      const location = res.headers.get("location");
      if (location) {
        // A real redirect hop: never reads the body, assertions or not -- an
        // assertion is evaluated against the FINAL response, not an
        // intermediate hop. The cancel() promise is deliberately NOT
        // awaited -- a server that returns headers and then stalls mid-body
        // would leave that await pending forever, which is the exact stall
        // this whole function is shaped to avoid.
        void res.body?.cancel().catch(() => {});
        if (hop === MAX_REDIRECTS) {
          return { ok: false, statusCode: status, latencyMs: Date.now() - started, error: "Too many redirects" };
        }
        try {
          current = new URL(location, target).toString();
        } catch {
          return {
            ok: false,
            statusCode: status,
            latencyMs: Date.now() - started,
            error: "Invalid redirect location",
          };
        }
        continue;
      }
      // A 3xx with no Location is not a redirect anyone can follow, so it
      // falls through to the terminal handling below, judged on its own
      // merits like any other status -- including, now, its assertions. The
      // body has NOT been cancelled yet at this point.
    }

    // Terminal response (not a redirect, or a 3xx with nowhere to go).
    const nativeOk = httpRules.isUp(status);
    const statusOk =
      withAssertions?.assertionStatusMin != null
        ? status >= withAssertions.assertionStatusMin && status <= (withAssertions.assertionStatusMax as number)
        : nativeOk;
    const readBody = statusOk && withAssertions !== undefined && needsAssertionBody(withAssertions);

    let bodyText: string | null = null;
    let bodyTruncated = false;
    if (readBody) {
      try {
        const result = await readAssertionBody(res, controller);
        bodyText = result.text;
        bodyTruncated = result.truncated;
      } catch (err) {
        // A body the target labelled compressed and then sent bytes that do
        // not decode fails THIS check with a reason. Any other failure (a
        // connection dropped mid-body) is left to reject as before.
        const reason = bodyDecodeFailure(err, res.headers.get("content-encoding"));
        if (reason === null) throw err;
        return { ok: false, statusCode: status, latencyMs: Date.now() - started, error: reason };
      }
    } else {
      void res.body?.cancel().catch(() => {});
    }

    const latencyMs = Date.now() - started;
    if (withAssertions === undefined) {
      // Exact prior behavior: no assertions configured, nothing evaluated.
      return nativeOk
        ? { ok: true, statusCode: status, latencyMs }
        : { ok: false, statusCode: status, latencyMs, error: `Unexpected status ${status}` };
    }

    const evaluated = evaluateHttpAssertions(withAssertions, {
      status,
      nativeOk,
      getHeader: (name) => res.headers.get(name),
      bodyText,
      bodyTruncated,
    });
    if (!evaluated.ok) {
      // evaluated.error is undefined when the default (non-overridden)
      // status rule is what failed -- fall back to this function's own
      // pre-existing status-failure message, unchanged.
      return { ok: false, statusCode: status, latencyMs, error: evaluated.error ?? `Unexpected status ${status}` };
    }
    return { ok: true, statusCode: status, latencyMs };
  }

  return { ok: false, latencyMs: Date.now() - started, error: "Too many redirects" };
}

/** The port this URL will actually dial, which is what the allowlist's port
 * half is a statement about. `URL.port` is empty for a default port, and a
 * policy that only ever saw the explicit ones would let `https://host/` past a
 * rule that names 443. */
function portFor(target: URL): number {
  if (target.port) return Number(target.port);
  return target.protocol === "https:" ? 443 : 80;
}

/**
 * Node's fetch collapses connection and TLS failures into a bare
 * `TypeError: fetch failed`, with the distinguishing code hidden on
 * `err.cause`. Without this the customer sees "fetch failed" for a refused
 * connection, an expired certificate and an unresolvable name alike, which are
 * three completely different things to go fix.
 *
 * Only the error CODE is surfaced, never a message from the target's body.
 */
function describeFetchError(err: unknown): string {
  const cause = (err as { cause?: unknown })?.cause;
  const raw = cause && typeof cause === "object" ? (cause as { code?: unknown }).code : undefined;
  const code = raw === undefined || raw === null ? parserErrorCode(cause) : String(raw);
  const message = err instanceof Error ? err.message : String(err);
  return code ? `${message} (${code})` : message;
}

/**
 * The HTTP parser's code for a malformed response. Node 24's fetch (undici 7)
 * leaves `code` undefined on these errors, where Node 22's set it, so it is
 * recovered from the parser's own fixed reason text; both spell the reasons
 * as matched here. Undefined for anything else.
 */
function parserErrorCode(cause: unknown): string | undefined {
  if (!(cause instanceof Error) || cause.name !== "HTTPParserError") return undefined;
  for (const [reason, code] of PARSER_REASONS) if (reason.test(cause.message)) return code;
  return undefined;
}

const PARSER_REASONS: [RegExp, string][] = [
  [/\(Expected HTTP\//, "HPE_INVALID_CONSTANT"],
  [/\(Invalid (HTTP|major|minor) version\)/, "HPE_INVALID_VERSION"],
  [/\(Invalid (status code|response status)\)/, "HPE_INVALID_STATUS"],
  [/\((Invalid character in Content-Length|Content-Length overflow)\)/, "HPE_INVALID_CONTENT_LENGTH"],
  [/\(Invalid header token\)/, "HPE_INVALID_HEADER_TOKEN"],
];

/** The content codings this agent decodes, as they are named in a reason. */
const DECODED_CODINGS: Record<string, string> = { gzip: "gzip", "x-gzip": "gzip", deflate: "deflate", br: "br" };

/**
 * The reason for a body whose content coding would not decode, or null when
 * `err` is not a decoding failure. zlib reports gzip and deflate failures as
 * `Z_*` codes and brotli failures as `ERR__ERROR_*` codes, on the error itself
 * (pinned-fetch.ts) or on its `cause` (fetch's "terminated"). The coding is
 * named from the response header, never from the decoder's text, so the Go
 * port (agent-go/check_http.go) reports the same words.
 */
export function bodyDecodeFailure(err: unknown, contentEncoding: string | null): string | null {
  const codeOf = (e: unknown): string =>
    e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : "";
  const isDecodeCode = (code: string) => /^Z_/.test(code) || /^ERR__ERROR_/.test(code);
  const cause = (err as { cause?: unknown } | null)?.cause;
  if (!isDecodeCode(codeOf(err)) && !isDecodeCode(codeOf(cause))) return null;
  return bodyDecodeReason(contentEncoding);
}

/** "Response body could not be decoded: corrupt <coding>", naming the
 * outermost coding this agent decodes (the first one undone). */
export function bodyDecodeReason(contentEncoding: string | null): string {
  const codings = (contentEncoding ?? "")
    .split(",")
    .map((c) => DECODED_CODINGS[c.trim().toLowerCase()])
    .filter((c): c is string => c !== undefined);
  const outer = codings.at(-1);
  return outer ? `Response body could not be decoded: corrupt ${outer}` : "Response body could not be decoded";
}
