import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REQUEST_TIMEOUT_MS } from "./api.ts";
import { FLUSH_BATCH_SIZE, bufferPolicy } from "./buffer.ts";
import { MAX_FILESYSTEMS_PER_SAMPLE } from "./collect-disk.ts";
import { executeCheck } from "./execute.ts";
import { MAX_ASSERTION_BODY_BYTES } from "./http-assertions.ts";
import { METRICS_FLUSH_BATCH_SIZE, metricsBufferPolicy } from "./metrics-buffer.ts";
import { TICK_MS } from "./scheduler.ts";
import { MAX_CONTAINERS_PER_SAMPLE } from "./collect-containers.ts";
import {
  LOG_SNAPSHOT_DEFAULT_LINES,
  LOG_SNAPSHOT_MAX_LINE_BYTES,
  LOG_SNAPSHOT_MAX_LINES,
  LOG_SNAPSHOT_MAX_SOURCES,
} from "./collect-logs.ts";
import { MAX_NETWORK_INTERFACES_PER_SAMPLE } from "./collect-network.ts";
import { MAX_POSTGRES_DATABASES_PER_SAMPLE } from "./collect-postgres.ts";
import { MAX_PROCESSES_PER_SAMPLE } from "./collect-processes.ts";
import { MAX_WATCHED_SERVICES } from "./collect-services.ts";
import {
  WIRE_PROTOCOL_VERSION,
  type AgentCheck,
  type CheckResult,
  type ContainerSample,
  type DiskSample,
  type GpuReading,
  type GpuUnavailable,
  type HostInfo,
  type LogSnapshot,
  type MetricSample,
  type MetricsRequest,
  type MetricsResponse,
  type MetricsVantage,
  type MysqlSample,
  type NetworkInterfaceSample,
  type PollResponse,
  type PostgresDatabaseSample,
  type PostgresSample,
  type ProcessSample,
  type RedisSample,
  type ServiceSample,
} from "./types.ts";

/**
 * The contract this agent was built against, written down as assertions.
 *
 * The server half is built in a different session against the same document.
 * Nothing in a monorepo type system connects the two, so the only thing that
 * can catch a rename is a test that names every field out loud. When one of
 * these fails, the question is not "which side is wrong" but "which side
 * changed the contract without saying so".
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** A server source file these contract tests pin the agent against, from the
 * copies in server-files. The public mirror does not carry that folder, and
 * there the test skips. */
function serverFile(rel: string, ctx: { skip: () => void }): string {
  const root = join(HERE, "server-files");
  if (!existsSync(root)) {
    ctx.skip();
    return "";
  }
  const path = join(root, rel);
  if (!existsSync(path)) throw new Error(`server-files has no ${rel}`);
  return path;
}

describe("wire contract", () => {
  it("names every field of a poll check", () => {
    const check: Required<AgentCheck> = {
      id: "chk_1",
      type: "http",
      url: "http://10.0.0.1/health",
      tcpHost: "db.internal",
      tcpPort: 5432,
      tcpTls: true,
      dnsHostname: "api.internal",
      dnsRecordType: "A",
      dnsExpectedValue: "10.0.0.4",
      pingHost: "router.internal",
      intervalSeconds: 60,
      assertionBodyOp: "contains",
      assertionBodyValue: "Add to cart",
      assertionBodyCaseSensitive: true,
      assertionHeaderName: "content-type",
      assertionHeaderOp: "equals",
      assertionHeaderValue: "application/json",
      assertionStatusMin: 200,
      assertionStatusMax: 204,
      assertionJsonPath: "data.items[0].status",
      assertionJsonOp: "equals",
      assertionJsonValue: "ok",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: ${SECRET:NAME} is the literal wire format of a secret reference, not a template placeholder
      auth: { headers: [{ name: "Authorization", value: "Bearer ${SECRET:TOKEN}" }], userinfo: null },
    };
    expect(Object.keys(check).sort()).toEqual(
      [
        "auth",
        "assertionBodyCaseSensitive",
        "assertionBodyOp",
        "assertionBodyValue",
        "assertionHeaderName",
        "assertionHeaderOp",
        "assertionHeaderValue",
        "assertionJsonOp",
        "assertionJsonPath",
        "assertionJsonValue",
        "assertionStatusMax",
        "assertionStatusMin",
        "dnsExpectedValue",
        "dnsHostname",
        "dnsRecordType",
        "id",
        "intervalSeconds",
        "pingHost",
        "tcpHost",
        "tcpPort",
        "tcpTls",
        "type",
        "url",
      ].sort(),
    );
  });

  it("names every field of a posted result", () => {
    const result: Required<CheckResult> = {
      checkId: "chk_1",
      ok: true,
      statusCode: 200,
      latencyMs: 12,
      error: "",
      checkedAt: new Date(0).toISOString(),
    };
    expect(Object.keys(result).sort()).toEqual(
      ["checkId", "checkedAt", "error", "latencyMs", "ok", "statusCode"].sort(),
    );
  });

  // The metrics half of the contract (the Monitor design notes). This
  // agent does not collect these yet: the server route and the store landed
  // first, and these assertions are what makes the collection change land
  // against a contract instead of a guess. If one of them starts failing
  // before collection exists, the SERVER moved.
  it("names every field of a posted metric sample", () => {
    const sample: Required<MetricSample> = {
      sampledAt: new Date(0).toISOString(),
      cpuUsedRatio: 0.42,
      cpuCores: 8,
      memoryTotalBytes: 16 * 1024 * 1024 * 1024,
      memoryUsedBytes: 9 * 1024 * 1024 * 1024,
      load1: 1.2,
      load5: 0.9,
      load15: 0.7,
      filesystems: [],
      network: [],
      processes: [],
      containers: [],
      services: [],
      postgres: {
        connections: 3,
        maxConnections: 100,
        databases: [],
        cacheHitRatio: 0.9,
        longestQuerySeconds: 0,
        replicationLagSeconds: null,
      },
      redis: {
        usedMemoryBytes: 1_000_000,
        maxMemoryBytes: null,
        connectedClients: 4,
        hitRatio: 0.95,
        evictedKeys: 0,
      },
      mysql: {
        connections: 5,
        maxConnections: 151,
        threadsRunning: 1,
        slowQueries: 0,
        bufferPoolHitRatio: 0.99,
        uptimeSeconds: 86_400,
        replicationLagSeconds: null,
      },
      gpu: [
        {
          index: 0,
          name: "NVIDIA A100-SXM4-40GB",
          utilizationRatio: 0.45,
          memoryUsedBytes: 2 * 1024 * 1024 * 1024,
          memoryTotalBytes: 40 * 1024 * 1024 * 1024,
          temperatureCelsius: 62,
          powerDrawWatts: 150,
          powerLimitWatts: 400,
        },
      ],
      logs: [],
    };
    expect(Object.keys(sample).sort()).toEqual(
      [
        "containers",
        "cpuCores",
        "cpuUsedRatio",
        "filesystems",
        "gpu",
        "load1",
        "load15",
        "load5",
        "logs",
        "memoryTotalBytes",
        "memoryUsedBytes",
        "mysql",
        "network",
        "postgres",
        "processes",
        "redis",
        "sampledAt",
        "services",
      ].sort(),
    );
  });

  // Protocol v2 (REA-181). Every family is additive and optional: a v1
  // server ignores them, a v2 server stores them as a sidecar. The field
  // names are pinned here for the same reason the v1 ones are, and the
  // per-sample caps are pinned to the server's constants
  // (packages/db/server-metrics.ts) by literal, since nothing here imports
  // that package.
  it("names every field of the four v2 families and the host header", () => {
    const net: Required<NetworkInterfaceSample> = {
      name: "eth0",
      rxBytesPerSec: 1,
      txBytesPerSec: 2,
      rxErrors: 0,
      txErrors: 0,
      rxDropped: 0,
      txDropped: 0,
    };
    expect(Object.keys(net).sort()).toEqual(
      [
        "name",
        "rxBytesPerSec",
        "rxDropped",
        "rxErrors",
        "txBytesPerSec",
        "txDropped",
        "txErrors",
      ].sort(),
    );
    const proc: Required<ProcessSample> = { pid: 1, name: "node", cpuRatio: 0.1, memoryBytes: 100 };
    expect(Object.keys(proc).sort()).toEqual(["cpuRatio", "memoryBytes", "name", "pid"].sort());
    // image/state/restartCount/health are REA-440 additions: optional so a
    // pre-REA-440 agent (cgroup-only, no Docker socket enrichment) keeps
    // sending exactly the six fields above and a pre-REA-440 server keeps
    // ignoring whatever unknown fields show up on a newer agent's batch.
    const container: Required<ContainerSample> = {
      id: "abc",
      name: null,
      runtime: "docker",
      cpuRatio: null,
      memoryUsedBytes: 1,
      memoryLimitBytes: null,
      image: "nginx:1.27",
      state: "running",
      restartCount: 0,
      health: "none",
    };
    expect(Object.keys(container).sort()).toEqual(
      [
        "cpuRatio",
        "health",
        "id",
        "image",
        "memoryLimitBytes",
        "memoryUsedBytes",
        "name",
        "restartCount",
        "runtime",
        "state",
      ].sort(),
    );
    const service: Required<ServiceSample> = { name: "nginx", status: "active" };
    expect(Object.keys(service).sort()).toEqual(["name", "status"].sort());
    const host: Required<HostInfo> = {
      hostname: "vps-1",
      os: "linux",
      osVersion: null,
      arch: "x64",
      cluster: null,
      node: null,
      // REA-780. Optional on the wire and null when the agent could not tell;
      // the server coerces an unknown value to null rather than refusing the
      // batch, so a rename here is a silent no-op in production and this
      // assertion is what catches it.
      networkMode: "isolated",
      networkGateway: "172.17.0.1",
    };
    expect(Object.keys(host).sort()).toEqual(
      [
        "arch",
        "cluster",
        "hostname",
        "networkGateway",
        "networkMode",
        "node",
        "os",
        "osVersion",
      ].sort(),
    );
    const poll: Required<PollResponse> = { checks: [], services: [], requestLogSnapshot: false };
    expect(Object.keys(poll).sort()).toEqual(["checks", "requestLogSnapshot", "services"].sort());
  });

  // REA-440, log snapshots phase 1: a small, bounded, one-shot tail,
  // present only when the server asked for one (PollResponse.
  // requestLogSnapshot) and at least one opt-in source is configured.
  it("names every field of the log snapshot family", () => {
    const snapshot: Required<LogSnapshot> = {
      source: "nginx",
      sourceType: "journald",
      capturedAt: new Date(0).toISOString(),
      lines: ["one", "two"],
      truncatedLines: false,
      truncatedBytes: false,
    };
    expect(Object.keys(snapshot).sort()).toEqual(
      ["capturedAt", "lines", "source", "sourceType", "truncatedBytes", "truncatedLines"].sort(),
    );
    const sourceTypes: LogSnapshot["sourceType"][] = ["journald", "docker"];
    expect(sourceTypes).toEqual(["journald", "docker"]);
  });

  // REA-440 phase 3: config-gated, off by default. A single object, not an
  // array like the four REA-181 families above, since one Postgres
  // instance's health is one reading per sample, not a list of them.
  it("names every field of the PostgreSQL family", () => {
    const db: Required<PostgresDatabaseSample> = { name: "appdb", sizeBytes: 500_000_000 };
    expect(Object.keys(db).sort()).toEqual(["name", "sizeBytes"].sort());

    const pg: Required<PostgresSample> = {
      connections: 3,
      maxConnections: 100,
      databases: [db],
      cacheHitRatio: 0.97,
      longestQuerySeconds: 4.2,
      replicationLagSeconds: null,
    };
    expect(Object.keys(pg).sort()).toEqual(
      [
        "cacheHitRatio",
        "connections",
        "databases",
        "longestQuerySeconds",
        "maxConnections",
        "replicationLagSeconds",
      ].sort(),
    );
  });

  // REA-440 phase 3, also config-gated and off by default, and also a
  // single object rather than an array.
  it("names every field of the Redis family", () => {
    const redis: Required<RedisSample> = {
      usedMemoryBytes: 1_000_000,
      maxMemoryBytes: 536_870_912,
      connectedClients: 4,
      hitRatio: 0.95,
      evictedKeys: 12,
    };
    expect(Object.keys(redis).sort()).toEqual(
      ["connectedClients", "evictedKeys", "hitRatio", "maxMemoryBytes", "usedMemoryBytes"].sort(),
    );
  });

  // REA-440 phase 4, also config-gated, off by default, and also a single
  // object rather than an array, same shape as the two families above.
  it("names every field of the MySQL family", () => {
    const mysql: Required<MysqlSample> = {
      connections: 5,
      maxConnections: 151,
      threadsRunning: 1,
      slowQueries: 2,
      bufferPoolHitRatio: 0.995,
      uptimeSeconds: 86_400,
      replicationLagSeconds: 0,
    };
    expect(Object.keys(mysql).sort()).toEqual(
      [
        "bufferPoolHitRatio",
        "connections",
        "maxConnections",
        "replicationLagSeconds",
        "slowQueries",
        "threadsRunning",
        "uptimeSeconds",
      ].sort(),
    );
  });

  // REA-440 phase 5. Unlike the three DB families above, this one is an
  // array (a host can have more than one GPU) OR a `GpuUnavailable` object
  // when nvidia-smi is present but this tick's reading failed, or the
  // configured vendor is not implemented. Absent entirely means no NVIDIA
  // driver was found at all.
  it("names every field of the GPU family", () => {
    const gpu: Required<GpuReading> = {
      index: 0,
      name: "NVIDIA A100-SXM4-40GB",
      utilizationRatio: 0.45,
      memoryUsedBytes: 2 * 1024 * 1024 * 1024,
      memoryTotalBytes: 40 * 1024 * 1024 * 1024,
      temperatureCelsius: 62,
      powerDrawWatts: 150,
      powerLimitWatts: 400,
    };
    expect(Object.keys(gpu).sort()).toEqual(
      [
        "index",
        "memoryTotalBytes",
        "memoryUsedBytes",
        "name",
        "powerDrawWatts",
        "powerLimitWatts",
        "temperatureCelsius",
        "utilizationRatio",
      ].sort(),
    );
    const unavailable: Required<GpuUnavailable> = { error: "nvidia-smi failed: timed out" };
    expect(Object.keys(unavailable).sort()).toEqual(["error"]);
  });

  it("pins the protocol version and the v2 per-sample caps to the server's", () => {
    expect(WIRE_PROTOCOL_VERSION).toBe(2);
    expect(MAX_NETWORK_INTERFACES_PER_SAMPLE).toBe(32);
    expect(MAX_PROCESSES_PER_SAMPLE).toBe(20);
    expect(MAX_CONTAINERS_PER_SAMPLE).toBe(64);
    expect(MAX_WATCHED_SERVICES).toBe(64);
    expect(MAX_POSTGRES_DATABASES_PER_SAMPLE).toBe(20);
  });

  it("names every field of a filesystem reading", () => {
    const disk: Required<DiskSample> = {
      mountPoint: "/",
      totalBytes: 500 * 1024 * 1024 * 1024,
      usedBytes: 431 * 1024 * 1024 * 1024,
    };
    expect(Object.keys(disk).sort()).toEqual(["mountPoint", "totalBytes", "usedBytes"].sort());
  });

  it("names every field of a metrics request and response", () => {
    const request: Required<MetricsRequest> = {
      vantage: "host",
      vantageDetail: null,
      collectorVersion: "0.1.0",
      protocolVersion: 2,
      host: null,
      samples: [],
    };
    expect(Object.keys(request).sort()).toEqual(
      ["collectorVersion", "host", "protocolVersion", "samples", "vantage", "vantageDetail"].sort(),
    );

    const response: Required<MetricsResponse> = {
      accepted: 1,
      rejectedStale: 0,
      rejectedFuture: 0,
      rejectedDuplicate: 0,
    };
    expect(Object.keys(response).sort()).toEqual(
      ["accepted", "rejectedDuplicate", "rejectedFuture", "rejectedStale"].sort(),
    );
  });

  it("pins the two legal vantages", () => {
    // Every value here is a promise the server enforces with a CHECK
    // constraint (migration 068). Adding a third is a schema decision, not a
    // string literal: a collector that reports one the server does not know is
    // refused, which is the intended failure and the reason this is pinned.
    const vantages: MetricsVantage[] = ["host", "container"];
    expect(vantages).toEqual(["host", "container"]);
  });

  it("pins the units a metric sample is expressed in", () => {
    // The one contract detail no field name can carry. CPU is a fraction of
    // TOTAL capacity, so a fully-loaded machine is 1 and not 100, and the
    // server refuses anything above 1: a collector sending percent fails on
    // its first batch instead of drawing a chart wrong by 100x forever.
    const fullyLoaded: MetricSample = {
      sampledAt: new Date(0).toISOString(),
      cpuUsedRatio: 1,
      cpuCores: 4,
      // Bytes, never megabytes and never a percentage: the server derives
      // every percentage from these totals so a chart and an alert threshold
      // cannot disagree about what "90% full" meant.
      memoryTotalBytes: 8_589_934_592,
      memoryUsedBytes: 8_589_934_592,
      filesystems: [{ mountPoint: "/", totalBytes: 1_000_000_000, usedBytes: 900_000_000 }],
    };
    expect(fullyLoaded.cpuUsedRatio).toBeLessThanOrEqual(1);
    expect(fullyLoaded.memoryUsedBytes).toBeLessThanOrEqual(fullyLoaded.memoryTotalBytes);
    // Load is optional as a GROUP. A platform without load averages omits all
    // three; it must never send zeroes, which read as an idle machine.
    expect(fullyLoaded.load1).toBeUndefined();
    expect(fullyLoaded.load5).toBeUndefined();
    expect(fullyLoaded.load15).toBeUndefined();
  });

  it("stamps checkedAt as an ISO 8601 instant", async () => {
    const result = await executeCheck({
      id: "chk_1",
      type: "http",
      url: "not a url",
      intervalSeconds: 60,
    });
    expect(result.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(result.ok).toBe(false);
  });

  it("reports a malformed check as a failed result rather than throwing", async () => {
    // Throwing would kill the tick and take every other check on the machine
    // down with it, over a server-side field the agent cannot fix.
    for (const check of [
      { id: "a", type: "http", intervalSeconds: 60 },
      { id: "b", type: "tcp", tcpHost: "x", intervalSeconds: 60 },
      { id: "c", type: "dns", intervalSeconds: 60 },
    ] as AgentCheck[]) {
      const out = await executeCheck(check);
      expect(out.ok).toBe(false);
      expect(out.error).toContain("missing configuration");
      expect(out.checkId).toBe(check.id);
    }
  });

  it("pins the operating numbers the contract fixes", () => {
    expect(FLUSH_BATCH_SIZE).toBe(100);
    expect(bufferPolicy.max).toBe(1000);
    expect(TICK_MS).toBe(15_000);
    expect(REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  // The metrics collection half (the Monitor design notes). These pin
  // the agent's own batch/mount caps against the server's, which is the same
  // "written down as assertions" reasoning the rest of this file follows:
  // packages/db/server-metrics.ts's MAX_SAMPLES_PER_CALL and
  // MAX_FILESYSTEMS_PER_SAMPLE are not imported (this package imports
  // nothing outside itself), so a server-side change to either number would
  // otherwise show up as silent over-sending instead of a failing test here.
  it("pins the agent's metrics batch and mount caps to the server's", () => {
    expect(METRICS_FLUSH_BATCH_SIZE).toBe(100);
    expect(metricsBufferPolicy.max).toBe(1000);
    expect(MAX_FILESYSTEMS_PER_SAMPLE).toBe(32);
  });

  // REA-440, log snapshots phase 1: caps mirrored on the server
  // (packages/db/server-metrics.ts's MAX_LOG_SOURCES_PER_SAMPLE /
  // MAX_LOG_LINES_PER_SOURCE / MAX_LOG_LINE_BYTES), which re-enforces every
  // one of these itself rather than trusting the agent's own limits.
  it("pins the log snapshot caps to the server's", () => {
    expect(LOG_SNAPSHOT_DEFAULT_LINES).toBe(50);
    expect(LOG_SNAPSHOT_MAX_LINES).toBe(200);
    expect(LOG_SNAPSHOT_MAX_LINE_BYTES).toBe(4096);
    expect(LOG_SNAPSHOT_MAX_SOURCES).toBe(10);
  });

  // Response assertions (Monitor Phase 4): this program's body-read cap
  // mirrors packages/checker/http-assertions.ts's MAX_ASSERTION_BODY_BYTES,
  // which is itself packages/db/outage-feed.ts's existing
  // MAX_FEED_BODY_BYTES reused rather than grown. Neither is importable here
  // (zero workspace imports), so the number is pinned as a literal.
  it("pins the agent's assertion body cap to the checker's", () => {
    expect(MAX_ASSERTION_BODY_BYTES).toBe(262_144);
  });
});

describe("dependency hygiene", () => {
  it("has no runtime dependencies at all", () => {
    // This program runs on customer hardware. Every dependency is something a
    // security reviewer has to read and something a supply-chain attack can
    // arrive through, so the honest number is zero and this test keeps it
    // there. Adding one is a decision, not an npm install.
    const pkg = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(Object.keys(pkg.devDependencies).sort()).toEqual([
      "@types/node",
      "typescript",
      "vitest",
    ]);
  });

  it("never imports another workspace package", () => {
    // Especially not @realuptime/db: dragging the schema, the migration runner
    // and postgres.js into the customer's binary would undo the whole point.
    const sources = readFileSync(join(HERE, "README.md"), "utf8");
    expect(sources).toBeTruthy();
    for (const file of [
      "agent.ts",
      "api.ts",
      "buffer.ts",
      "check-dns.ts",
      "check-http.ts",
      "check-tcp.ts",
      "collect-containers.ts",
      "collect-cpu.ts",
      "collect-darwin.ts",
      "collect-disk.ts",
      "collect-docker.ts",
      "collect-linux.ts",
      "collect-logs.ts",
      "collect-load.ts",
      "collect-memory.ts",
      "collect-metrics.ts",
      "collect-network.ts",
      "collect-postgres.ts",
      "collect-processes.ts",
      "collect-redis.ts",
      "collect-services.ts",
      "collect-windows.ts",
      "config.ts",
      "execute.ts",
      "http-assertions.ts",
      "log.ts",
      "metrics-buffer.ts",
      "address-mask.ts",
      "json-path.ts",
      "platform.ts",
      "runtime.ts",
      "scheduler.ts",
      "secrets.ts",
      "types.ts",
      "vantage.ts",
      "version.ts",
    ]) {
      // Comments are stripped first: this file's own prose quotes strings, and
      // a naive `from "..."` scan happily matches an English sentence.
      const source = readFileSync(join(HERE, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
      for (const specifier of imports) {
        const ok = specifier.startsWith("./") || specifier.startsWith("node:");
        expect(ok, `${file} imports ${specifier}`).toBe(true);
      }
    }
  });
});

/**
 * The other half of the duplicate-module arrangement.
 *
 * `json-path.ts` is a hand-kept copy of `packages/db/json-path.ts`, and
 * `json-path.test.ts` runs a hand-kept copy of that module's vector table
 * against it. The vectors pin BEHAVIOUR, which is the thing that matters, but
 * they can only catch a divergence somebody thought to write a vector for.
 * This pins the TEXT: everything below the header comment must be identical,
 * so a change to one copy that is not mirrored fails here even if no existing
 * vector happens to exercise it.
 *
 * Reading a sibling package's file from a test is not an import and does not
 * violate the dependency-hygiene rule above -- nothing ships from this read,
 * and the agent binary never touches it. `http-assertions.ts` predates this
 * and is deliberately NOT covered: the two copies of that module genuinely
 * differ (the agent's uses camelCase wire names), which is exactly why its
 * shared vectors carry the whole burden there and why this newer module was
 * kept textually identical instead.
 */
describe("json-path duplicate", () => {
  it("is byte-identical to packages/db/json-path.ts below the header", (ctx) => {
    const fleetPath = serverFile("packages/db/json-path.ts", ctx);
    const bodyOf = (source: string) => {
      const end = source.indexOf("*/");
      expect(end, "expected a leading block comment").toBeGreaterThan(-1);
      return source.slice(end + 2).trim();
    };

    const agent = readFileSync(join(HERE, "json-path.ts"), "utf8");
    const fleet = readFileSync(fleetPath, "utf8");

    expect(bodyOf(agent)).toBe(bodyOf(fleet));
  });
});

/**
 * `address-mask.ts` is a copy of the server's module too. Its results are
 * pinned, not its text.
 */
describe("address-mask duplicate", () => {
  it("hides what packages/db/address-mask.ts hides, the same way", async (ctx) => {
    const { hideSignIns: agent } = await import("./address-mask.ts");
    const { hideSignIns: server } = await import(serverFile("packages/db/address-mask.ts", ctx));
    const secrets = [
      "https://ann:PLANTED@shop.example/path?q=1",
      "https://ann:a/bPLANTED@shop.example/path",
      "https://ann%40x:s%3APLANTED%40@shop.example/p",
      "postgres://ann:PLANTED@db.example:5432/app",
      "https%3A%2F%2Fann%3APLANTED%40shop.example%2Fpath",
      "ann:PLANTED@shop.example",
      "Authorization: Bearer PLANTED1234567890PLANTED",
      "Authorization: Basic UExBTlRFRDpQTEFOVEVEMTIzNA==",
      "https://hooks.slack.com/services/T0/B0/abcdefghijklmnopPLANTED",
      "https://discord.com/api/webhooks/123456789012345678/PLANTEDabcdefghijklmnopqrstuvwxyz",
      "https://prod-12.westus.logic.azure.com/workflows/4f1c/triggers/manual/paths/invoke?api-version=1&sig=PLANTED",
    ];
    for (const secret of secrets) {
      expect(server(secret), secret).not.toBe(secret);
      expect(agent(secret), secret).toBe(server(secret));
    }
    for (const plain of ["status is down", "https://shop.example/path?q=1", "mail ann@shop.example", "12:30 @ noon", ""]) {
      expect(agent(plain), plain).toBe(server(plain));
    }
  });
});

// REA-1013: the rules an agent reports egress counts under are the rules the
// server stores. A rule added on one side only would either be refused whole
// by the server's parser or never be counted.
describe("egress rule names", () => {
  it("match the server's list exactly", async (ctx) => {
    const { EGRESS_RULES } = await import("./egress-policy.ts");
    const server = readFileSync(serverFile("packages/db/monitor-agent-egress.ts", ctx), "utf8");
    const start = server.indexOf("export const EGRESS_RULES = [");
    const block = server.slice(start, server.indexOf("] as const;", start));
    const serverRules = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(serverRules).toEqual([...EGRESS_RULES]);
  });
});

// Private locations phase 3: the secret-reference rules the dashboard
// validates against are the rules this agent enforces. A header the server
// accepts and the agent refuses is a monitor that fails on its first probe;
// one the agent accepts and the server refuses is dead code. Both halves hold
// literals rather than imports (this package imports nothing from the
// server), so the text is pinned here.
describe("secret reference rules", () => {
  const serverRel = "packages/db/check-auth-rules.ts";
  const serverList = (source: string, name: string): string[] => {
    const start = source.indexOf(`export const ${name} = [`);
    expect(start, name).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf("] as const;", start));
    return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  };

  it("match the server's header lists, name pattern and capability", async (ctx) => {
    const server = readFileSync(serverFile(serverRel, ctx), "utf8");
    const { BASE_AUTH_HEADER_NAMES, FORBIDDEN_AUTH_HEADER_NAMES, SECRET_NAME_PATTERN } = await import("./secrets.ts");
    const { AGENT_CAPABILITIES } = await import("./version.ts");
    expect(serverList(server, "BASE_AUTH_HEADER_NAMES")).toEqual([...BASE_AUTH_HEADER_NAMES]);
    expect(serverList(server, "FORBIDDEN_AUTH_HEADER_NAMES")).toEqual([...FORBIDDEN_AUTH_HEADER_NAMES]);
    expect(serverList(server, "AGENT_CAPABILITIES")).toEqual([...AGENT_CAPABILITIES]);
    expect(server).toContain(`export const SECRET_NAME_PATTERN = /${SECRET_NAME_PATTERN.source}/;`);
  });

  it("is a version the server admits for authenticated checks", async (ctx) => {
    // The server refuses secret references to any location reporting a
    // version below its minimum (0.3.0 shipped with no secret support). This
    // build declares the capability, so it has to clear that bar too.
    const server = readFileSync(serverFile(serverRel, ctx), "utf8");
    const minimum = /export const SECRET_REFS_MIN_AGENT_VERSION = "(\d+)\.(\d+)\.(\d+)";/.exec(server);
    expect(minimum).not.toBeNull();
    const { AGENT_VERSION } = await import("./version.ts");
    const have = AGENT_VERSION.split(".").map(Number);
    const need = minimum!.slice(1).map(Number);
    const cmp = have[0]! - need[0]! || have[1]! - need[1]! || have[2]! - need[2]!;
    expect(cmp, `${AGENT_VERSION} vs ${minimum![0]}`).toBeGreaterThanOrEqual(0);
  });

  it("pins the auth block's bounds to the server's", async (ctx) => {
    const server = readFileSync(serverFile(serverRel, ctx), "utf8");
    const { parseRules } = await import("./api.ts");
    expect(server).toContain(`export const MAX_AUTH_HEADERS = ${parseRules.maxAuthHeaders};`);
    expect(server).toContain(`export const MAX_AUTH_TEMPLATE_CHARS = ${parseRules.maxAuthTemplateChars};`);
  });
});

