import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The installers (REA-181) are served by the website from apps/web/public/agent
 * in the server source tree as byte-identical copies of the files in
 * agent/install, the same hand-kept-duplicate arrangement wire-contract.test.ts
 * pins for json-path.ts. Pinned here, against the copies in server-files (see
 * wire-contract.test.ts), so an edit to one copy without the other fails
 * before it ships a different installer to `curl | sh` than the one reviewed
 * in the agent tree. A few structural properties of the scripts are pinned
 * too: the ones a customer's security reviewer would check first.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_FILES = join(HERE, "server-files");
const WEB_PUBLIC = join(SERVER_FILES, "apps", "web", "public", "agent");

// Without the server's files (the public mirror) the
// byte-identity cross-checks have nothing to compare and skip; the
// structural pins below still run everywhere.
const HAS_SERVER_FILES = existsSync(SERVER_FILES);

describe("installers", () => {
  it.skipIf(!HAS_SERVER_FILES)("the served Linux installer is byte-identical to the reviewed one", () => {
    expect(readFileSync(join(WEB_PUBLIC, "install.sh"), "utf8")).toBe(
      readFileSync(join(HERE, "install", "install.sh"), "utf8"),
    );
  });

  it.skipIf(!HAS_SERVER_FILES)("the served Windows installer is byte-identical to the reviewed one", () => {
    expect(readFileSync(join(WEB_PUBLIC, "install.ps1"), "utf8")).toBe(
      readFileSync(join(HERE, "install", "install-windows.ps1"), "utf8"),
    );
  });

  // REA-454: `curl -fsSL .../install.sh | REALUPTIME_TOKEN=... sh` is only as
  // trustworthy as the checksum a customer can check before piping it into a
  // shell. install.sh.sha256 is checked in next to both copies of the
  // script, so an edit to install.sh without regenerating the checksum (run
  // `sha256sum install.sh > install.sh.sha256` in agent/install, then
  // copy it to apps/web/public/agent in the main repository) fails here instead of shipping a
  // published hash that no longer matches what curl actually fetches.
  it.skipIf(!HAS_SERVER_FILES)("the published SHA256 for the Linux installer matches its actual contents, in both copies", () => {
    const script = readFileSync(join(HERE, "install", "install.sh"));
    const expected = createHash("sha256").update(script).digest("hex");

    const agentSum = readFileSync(join(HERE, "install", "install.sh.sha256"), "utf8").trim();
    const webSum = readFileSync(join(WEB_PUBLIC, "install.sh.sha256"), "utf8").trim();

    expect(agentSum).toBe(`${expected}  install.sh`);
    expect(webSum).toBe(agentSum);
  });

  it("the Linux installer documents how to verify the checksum before piping it into a shell, and carries a version", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    expect(sh).toContain("install.sh.sha256");
    expect(sh).toContain("sha256sum -c");
    expect(sh).toMatch(/INSTALLER_SCRIPT_VERSION="\d+"/);
  });

  it("the Linux installer fails closed, verifies the checksum, and never puts the token on a command line", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    expect(sh).toMatch(/^set -eu$/m);
    expect(sh).toContain("checksum mismatch");
    expect(sh).toContain("refusing to install an unsigned release");
    expect(sh).toContain("openssl dgst -sha256 -verify");
    expect(sh).toContain("cosign verify-blob");
    expect(sh).toContain("--env-file");
    expect(sh).toContain("EnvironmentFile=");
    // The token only ever lands in a 0600 root-owned file or an env file
    // handed to docker; it is never interpolated into a `docker run -e` or
    // an ExecStart line.
    expect(sh).not.toMatch(/-e REALUPTIME_TOKEN=\$TOKEN/);
    expect(sh).not.toMatch(/ExecStart=.*\$TOKEN/);
  });

  // The Docker path refuses an image cosign cannot verify; without cosign
  // (or with one too old to read a sigstore bundle) it says so and runs it.
  it("the Docker install path verifies the image signature with cosign when it is present, and logs honestly when it is not", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    expect(sh).toContain('cosign verify --key "$key"');
    expect(sh).toContain("refusing to run it");
    expect(sh).toMatch(/cosign not found: skipping image signature verification/);
    // The verify call happens before the image is ever run, and the
    // function that does it is called from install_docker.
    const verifyIdx = sh.indexOf("verify_image() {");
    const dockerRunIdx = sh.indexOf("docker run -d --name realuptime-agent");
    expect(verifyIdx).toBeGreaterThan(-1);
    expect(verifyIdx).toBeLessThan(dockerRunIdx);
    expect(sh).toMatch(/verify_image "\$IMAGE"/);
  });

  // REA-780. The installer's Docker path is the one most customers get, and
  // without host networking 127.0.0.1 inside the container is the container:
  // every check pointed at a host-local service is refused forever while the
  // service is healthy (2,819 false failures against 22 successes in a day on
  // our own account). Pinned on the same `docker run` line the signature test
  // above already locates, so the flag cannot be dropped silently.
  it("the Docker install path gives the agent the host's network", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    const runLine = sh
      .split("\n")
      .find((line) => line.includes("docker run -d --name realuptime-agent"));
    expect(runLine).toBeDefined();
    expect(runLine).toContain("--network host");
    expect(sh).toContain("REA-780");
  });

  // Without the host's root at /host the containerized agent reports its own
  // container, and the server refuses those metrics for an agent pinned to
  // "host": a Docker-installed agent then sends no server health at all.
  it("the Docker install path mounts the host read-only so metrics describe the machine", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    const runLine = sh
      .split("\n")
      .find((line) => line.includes("docker run -d --name realuptime-agent"));
    expect(runLine).toContain("--pid host");
    expect(runLine).toContain("-v /:/host:ro");
  });

  // The DaemonSet drops every capability and forbids privilege escalation;
  // the Docker path ran with Docker's default capability set instead.
  it("the Docker install path drops every capability, like the DaemonSet", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    const runLine = sh
      .split("\n")
      .find((line) => line.includes("docker run -d --name realuptime-agent"));
    expect(runLine).toContain("--cap-drop ALL");
    expect(runLine).toContain("--security-opt no-new-privileges:true");
    expect(runLine).toContain("--read-only");
  });

  it("the Linux installer pins the same release key the website serves", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    const pinned = /RELEASE_PUBKEY_PEM="([^"]+)"/.exec(sh)?.[1];
    expect(pinned).toContain("BEGIN PUBLIC KEY");
    const served = join(SERVER_FILES, "apps", "web", "public", ".well-known", "cosign.pub");
    if (HAS_SERVER_FILES) expect(pinned).toBe(readFileSync(served, "utf8").trim());
  });

  it("the Windows installer verifies the checksum and runs the agent as LOCAL SERVICE under Task Scheduler", () => {
    const ps = readFileSync(join(HERE, "install", "install-windows.ps1"), "utf8");
    expect(ps).toContain("checksum mismatch");
    expect(ps).toContain("NT AUTHORITY\\LOCAL SERVICE");
    expect(ps).toContain("Register-ScheduledTask");
    expect(ps).toContain("-AtStartup");
  });

  it("the Windows installer restricts env.json before it writes the token into it", () => {
    const ps = readFileSync(join(HERE, "install", "install-windows.ps1"), "utf8");
    const locked = ps.indexOf("Set-Acl $envFile $acl");
    const written = ps.indexOf("ConvertTo-Json -Compress | Set-Content -Path $envFile");
    expect(locked).toBeGreaterThan(0);
    expect(written).toBeGreaterThan(locked);
  });

  // REA-601: the Linux installer used to resolve "latest" by hitting the
  // PRIVATE monorepo's /releases/latest and reading the tag off the
  // redirect. That repository answers an anonymous request with a bare 404
  // (never a redirect), so every default install died with "could not
  // resolve the latest agent release tag". These pin the fix: resolution
  // comes from the PUBLIC mirror's own release list via the GitHub API,
  // filtered to agent-* tags, with an explicit override, and the old broken
  // pattern is gone for good.
  it("the Linux installer resolves the latest release from the public mirror's API, never the private monorepo's redirect", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    expect(sh).toContain("resolve_agent_tag");
    expect(sh).toContain('MIRROR_REPO="realuptimehq/realuptime-agent"');
    // Pinning the shell variable reference literally, not a JS template.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is shell source, not a JS template string
    expect(sh).toContain("api.github.com/repos/${MIRROR_REPO}");
    expect(sh).toContain("REALUPTIME_AGENT_VERSION");
    expect(sh).toContain("--print-version");
    // The old, broken redirect-based resolution must not come back.
    expect(sh).not.toContain("github.com/realuptimehq/realuptime/releases/latest");
  });

  it("the Linux installer's tag resolver only ever accepts an agent-* tag (mutation guard)", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    // The filter that would catch a mirror answering with the wrong
    // product's release, or a misconfigured REALUPTIME_AGENT_API_BASE
    // pointed at the wrong repository: a matched tag must start with
    // "agent-", and anything else is a hard failure, never a silent accept.
    expect(sh).toMatch(/agent-\[\^"\]\*"/);
    expect(sh).toMatch(/case "\$tag" in\s*\n\s*agent-\*\) printf/);
    expect(sh).toContain("no agent-* release found there");
  });

  it("the Linux installer's systemd path installs the standalone executable when Node.js 22+ is missing", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    // Anchored with a leading newline: "install_systemd() {" is also a
    // substring of "uninstall_systemd() {", defined earlier.
    const fnIdx = sh.indexOf("\ninstall_systemd() {");
    const fnEnd = sh.indexOf("\n}\n", fnIdx);
    const body = sh.slice(fnIdx, fnEnd);
    expect(body).toContain('artifact="realuptime-agent-$version-linux-$arch"');
    expect(body).toContain('artifact="realuptime-agent-$version.tgz"');
    expect(body).toContain('exec_start="$INSTALL_DIR/bin/realuptime-agent"');
    expect(body).toContain("ExecStart=$exec_start");
    // The executable is verified exactly like the tarball, before install.
    const verifyIdx = body.indexOf('verify_release "$work/$artifact"');
    const installIdx = body.indexOf('install -m 0755 "$work/$artifact"');
    expect(verifyIdx).toBeGreaterThan(-1);
    expect(installIdx).toBeGreaterThan(verifyIdx);
  });

  it("the Linux installer's Docker path names a denied pull plainly, with the systemd fallback, not a bare docker error", () => {
    const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");
    expect(sh).toContain("the registry denied the request");
    expect(sh).toContain("install with --method systemd instead");
    expect(sh).toMatch(/\*unauthorized\*/);
  });

  it("the Windows installer resolves the latest release from the same public mirror's API, never the private monorepo's redirect", () => {
    const ps = readFileSync(join(HERE, "install", "install-windows.ps1"), "utf8");
    expect(ps).toContain('$MirrorRepo = "realuptimehq/realuptime-agent"');
    expect(ps).toContain("api.github.com/repos/$MirrorRepo");
    expect(ps).toContain("REALUPTIME_AGENT_VERSION");
    expect(ps).toContain("agent-*");
    expect(ps).not.toContain("github.com/realuptimehq/realuptime/releases/latest");
  });

  it("the DaemonSet reads the node through /host, one token file per node, as a non-root read-only container", () => {
    const yaml = readFileSync(join(HERE, "deploy", "kubernetes", "daemonset.yaml"), "utf8");
    expect(yaml).toContain("kind: DaemonSet");
    expect(yaml).toContain("mountPath: /host");
    expect(yaml).toContain("readOnly: true");
    expect(yaml).toContain("REALUPTIME_TOKEN_FILE");
    expect(yaml).toContain("/etc/realuptime/tokens/$(NODE_NAME)");
    expect(yaml).toContain("REALUPTIME_CLUSTER");
    expect(yaml).toContain("runAsNonRoot: true");
    expect(yaml).toContain("readOnlyRootFilesystem: true");
    expect(yaml).not.toContain("privileged: true");
  });

  it("the DaemonSet's container can read its token file, and other users can't", () => {
    // A Secret's files belong to root. The container's user reads them only
    // through the pod's fsGroup, so without it the agent never starts.
    const yaml = readFileSync(join(HERE, "deploy", "kubernetes", "daemonset.yaml"), "utf8");
    const pod = yaml.slice(yaml.indexOf("\n    spec:\n"));
    const group = pod.match(/\n {6}securityContext:\n {8}fsGroup: (\d+)\n/)?.[1];
    const user = pod.match(/\n {12}runAsUser: (\d+)\n/)?.[1];
    expect(user).toBeDefined();
    expect(user).not.toBe("0");
    expect(group).toBe(user);
    const mode = Number.parseInt(pod.match(/\n {12}defaultMode: (0\d+)\n/)?.[1] ?? "", 8);
    expect(mode & 0o040).toBe(0o040);
    expect(mode & 0o027).toBe(0);
  });
});

/**
 * REA-841: the Docker path is the default whenever Docker is present, and a
 * registry that denies the image pull used to end the install. When Docker
 * was the installer's own pick and Node.js 22 is on the host, it now falls
 * back to the systemd path; an explicit `--method docker` still stops with
 * the explanation. Fake `docker` and `node` on PATH; the systemd path is only
 * followed as far as its first download, which the fake `curl` fails.
 */
describe("install.sh when the agent image cannot be pulled (REA-841)", () => {
  function fakeBin(): string {
    const dir = mkdtempSync(join(tmpdir(), "agent-install-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const write = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    write("docker", 'case "$1" in info) exit 0;; rm) exit 0;; run) echo "Error response from daemon: denied: requested access to the resource is denied" >&2; exit 1;; esac; exit 0');
    write("node", 'echo 22');
    write("curl", "exit 22");
    write("cosign", "exit 0");
    write("uname", "echo Linux");
    return bin;
  }
  function run(args: string[]) {
    return spawnSync("sh", [join(HERE, "install", "install.sh"), "--token", "rua_test", ...args], {
      encoding: "utf8",
      env: { PATH: `${fakeBin()}:/usr/bin:/bin`, HOME: tmpdir() },
    });
  }

  it("falls back to the systemd install when Docker was its own pick", () => {
    const result = run([]);
    expect(result.stdout + result.stderr).toContain("installing as a systemd service instead");
  });

  it("stops with the explanation when the customer asked for Docker", () => {
    const result = run(["--method", "docker"]);
    const out = result.stdout + result.stderr;
    expect(result.status).not.toBe(0);
    expect(out).toContain("could not pull");
    expect(out).not.toContain("installing as a systemd service instead");
  });
});

/**
 * The installer must not choose Docker when the image cannot be pulled. The
 * auto-pick used to look only at whether the docker CLI answered, so a host
 * whose pull would fail (a registry that denies it, an architecture the image
 * does not carry, no route to ghcr.io) was sent down the Docker path and
 * recovered only after `docker run` had failed. Now the pick itself pulls
 * first, and falls back to the release binary with a message that names why.
 * Fake `docker`, `node`, `curl` and `uname` on PATH; the binary path is only
 * followed as far as its first download, which the fake `curl` fails.
 */
describe("install.sh picks a method by what can actually be done", () => {
  function fakeEnv(opts: {
    pull: "ok" | "denied" | "arch" | "offline";
    node?: boolean;
    os?: string;
    /** The container stays up after docker run. */
    up?: boolean;
    systemd?: boolean;
  }) {
    const dir = mkdtempSync(join(tmpdir(), "agent-install-pick-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const ran = join(dir, "docker-run-called");
    const write = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    const pullBody = {
      ok: "exit 0",
      denied: 'echo "Error response from daemon: denied: requested access to the resource is denied" >&2; exit 1',
      arch: 'echo "no matching manifest for linux/arm64/v8 in the manifest list entries" >&2; exit 1',
      offline: 'echo "dial tcp: lookup ghcr.io: no such host" >&2; exit 1',
    }[opts.pull];
    // `docker run` pulls a missing image itself, so it fails exactly when a pull would.
    const runBody =
      opts.pull === "ok"
        ? `: > "${ran}"; echo cid; exit 0`
        : 'echo "Error response from daemon: denied: requested access to the resource is denied" >&2; exit 1';
    write(
      "docker",
      `case "$1" in info) exit 0;; pull) ${pullBody};; rm) exit 0;; run) ${runBody};; inspect) echo "${opts.up === false ? "true 1" : "true 0"}";; logs) echo "exec /usr/local/bin/node: exec format error";; esac; exit 0`,
    );
    write("systemctl", `exit ${opts.systemd === false ? 1 : 0}`);
    write("sleep", "exit 0");
    if (opts.node !== false) write("node", "echo 22");
    write("curl", "exit 22");
    write("cosign", "exit 0");
    write("uname", `echo ${opts.os ?? "Linux"}`);
    write("launchctl", "exit 0");
    write("sudo", 'exec "$@"');
    return { bin, ran };
  }
  function run(env: ReturnType<typeof fakeEnv>, args: string[] = []) {
    const result = spawnSync("sh", [join(HERE, "install", "install.sh"), "--token", "rua_test", ...args], {
      encoding: "utf8",
      env: { PATH: `${env.bin}:/usr/bin:/bin`, HOME: tmpdir() },
    });
    return { out: result.stdout + result.stderr, status: result.status, dockerRan: existsSync(env.ran) };
  }

  it("uses Docker when the image pulls", () => {
    const result = run(fakeEnv({ pull: "ok" }));
    expect(result.dockerRan).toBe(true);
    expect(result.out).toContain("installing with Docker");
    expect(result.status).toBe(0);
  });

  it.each([
    ["a registry that denies the pull", "denied"],
    ["an architecture the image does not carry", "arch"],
    ["no route to the registry", "offline"],
  ] as const)("does not choose Docker for %s, and installs the binary instead", (_label, pull) => {
    const result = run(fakeEnv({ pull }));
    expect(result.dockerRan).toBe(false);
    expect(result.out).not.toContain("installing with Docker");
    expect(result.out).toContain("could not pull ghcr.io/realuptimehq/agent:latest");
    expect(result.out).toContain("installing the release binary instead");
  });

  it("goes on to the standalone executable when the image cannot be pulled and Node.js 22+ is missing", () => {
    const result = run(fakeEnv({ pull: "denied", node: false }));
    expect(result.dockerRan).toBe(false);
    expect(result.out).toContain("could not pull ghcr.io/realuptimehq/agent:latest");
    expect(result.out).toContain("installing the release binary instead");
    expect(result.out).not.toContain("there is no way to install the agent here");
  });

  it("an explicit --method docker still tries Docker and stops with the explanation", () => {
    const result = run(fakeEnv({ pull: "denied" }), ["--method", "docker"]);
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("could not pull");
  });

  // docker run answers with a container id even when the program inside cannot
  // start, for example an image for another CPU (REA-1013).
  it("installs the release instead when the container it picked does not stay running", () => {
    const result = run(fakeEnv({ pull: "ok", up: false }));
    expect(result.dockerRan).toBe(true);
    expect(result.out).toContain("the container did not stay running (exec /usr/local/bin/node: exec format error)");
    expect(result.out).toContain("installing the release without Docker instead");
    expect(result.out).not.toContain("done.");
  });

  it.each([
    ["Docker was asked for", { up: false }, ["--method", "docker"]],
    ["there is no systemd to fall back to", { up: false, systemd: false }, []],
  ] as const)("stops with the container's own message when it does not stay running and %s", (_label, opts, args) => {
    const result = run(fakeEnv({ pull: "ok", ...opts }), [...args]);
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("the container started but did not stay running. Its last message: exec");
    expect(result.out).toContain("docker logs realuptime-agent");
    expect(result.out).not.toContain("done.");
  });

  it("says what to do on a machine with no usable Docker and no systemd", () => {
    const result = run(fakeEnv({ pull: "denied", systemd: false }));
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("this machine does not run systemd");
    expect(result.out).toContain("install Docker, and run this again");
    expect(result.out).not.toContain("missing required command");
  });

  it("on macOS it installs the release binary as a launchd daemon, never Docker", () => {
    const result = run(fakeEnv({ pull: "ok", os: "Darwin" }));
    expect(result.dockerRan).toBe(false);
    expect(result.out).toContain("installing the release binary as a launchd daemon");
  });
});

describe("install.sh on a machine that already runs the agent (ENG-218)", () => {
  function fakeMachine() {
    const dir = mkdtempSync(join(tmpdir(), "agent-reinstall-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const write = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    const script = join(dir, "install.sh");
    writeFileSync(
      script,
      readFileSync(join(HERE, "install", "install.sh"), "utf8")
        .replaceAll('"/opt/realuptime-agent', `"${dir}/opt/realuptime-agent`)
        .replace('"/etc/realuptime-agent"', `"${dir}/etc/realuptime-agent"`)
        .replace('"/etc/systemd/system/', `"${dir}/units/`),
    );
    write("sleep", "exit 0");
    write("uname", 'case "$1" in -m) echo x86_64;; *) echo Linux;; esac');
    const run = (args: string[]) => {
      const result = spawnSync("sh", [script, "--token", "rua_new", ...args], {
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, REALUPTIME_RELEASE_PUBKEY: join(dir, "key.pub") },
      });
      return { out: result.stdout + result.stderr, status: result.status };
    };
    return { dir, write, run };
  }

  describe("with systemd", () => {
    function machine(opts: { newRuns: boolean; cutOffBefore?: "copying" | "checking"; closedFolder?: boolean }) {
      const { dir, write, run } = fakeMachine();
      const program = join(dir, "opt", "realuptime-agent", "bin", "realuptime-agent");
      const envFile = join(dir, "etc", "realuptime-agent", "env");
      const running = join(dir, "running");
      for (const path of [program, envFile, join(dir, "units", "x")]) mkdirSync(dirname(path), { recursive: true });
      writeFileSync(program, "old program");
      writeFileSync(running, "old program");
      writeFileSync(join(dir, "units", "realuptime-agent.service"), "old unit");
      writeFileSync(
        envFile,
        "REALUPTIME_TOKEN=rua_old\nREALUPTIME_URL=https://own.example\nREALUPTIME_CLUSTER=old\n# note\nREALUPTIME_SECRET_X=a=b c\n",
      );
      if (opts.cutOffBefore) {
        const old = join(dir, "opt", "realuptime-agent.previous");
        mkdirSync(join(old, "program", "bin"), { recursive: true });
        writeFileSync(join(old, "program", "bin", "realuptime-agent"), "old program");
        writeFileSync(join(old, "unit"), "old unit");
        writeFileSync(join(old, "env"), "REALUPTIME_TOKEN=rua_old\n");
        writeFileSync(program, opts.cutOffBefore === "copying" ? "half a program" : "newer program");
        if (opts.cutOffBefore === "checking") {
          writeFileSync(join(old, "started"), "");
          writeFileSync(running, "newer program");
        }
      }
      const artifact = "realuptime-agent-go-9.9.9-linux-x64";
      const body = opts.newRuns ? "new program" : "broken program";
      const sum = createHash("sha256").update(body).digest("hex");
      write(
        "curl",
        `case "$4" in *SHA256SUMS) echo "${sum}  ${artifact}" > "$3";; *) printf '%s' '${body}' > "$3";; esac`,
      );
      write("openssl", "exit 0");
      write("id", 'case "$1" in -u) echo 1000;; *) exit 0;; esac');
      const envDir = dirname(envFile);
      write(
        "sudo",
        opts.closedFolder
          ? `mv "${envDir}.closed" "${envDir}"; "$@"; code=$?; mv "${envDir}" "${envDir}.closed"; exit $code`
          : 'exec "$@"',
      );
      if (opts.closedFolder) renameSync(envDir, `${envDir}.closed`);
      write("chown", "exit 0");
      write("journalctl", 'echo "its last words"');
      write("install", 'eval "to=\\${$#}"; while [ $# -gt 2 ]; do shift; done; cp "$1" "$to"');
      write(
        "systemctl",
        `case "$1" in is-active) [ -s "${running}" ] && ! grep -q broken "${running}";; restart) cp "${program}" "${running}";; esac`,
      );
      const read = (path: string) => readFileSync(path, "utf8");
      return {
        run: () => run(["--method", "systemd", "--build", "go", "--version", "9.9.9", "--cluster", "new"]),
        running: () => read(running),
        program: () => read(program),
        env: () => read(opts.closedFolder ? join(`${envDir}.closed`, "env") : envFile),
        unit: () => read(join(dir, "units", "realuptime-agent.service")),
        leftOver: () => existsSync(join(dir, "opt", "realuptime-agent.previous")),
      };
    }

    it("runs the new program, says its version, and keeps the customer's settings", () => {
      const m = machine({ newRuns: true });
      const result = m.run();
      expect(result.out).toContain("done. Agent 9.9.9 is running");
      expect(result.status).toBe(0);
      expect(m.running()).toBe("new program");
      expect(m.env()).toBe(
        "REALUPTIME_TOKEN=rua_new\nREALUPTIME_CLUSTER=new\nREALUPTIME_URL=https://own.example\n# note\nREALUPTIME_SECRET_X=a=b c\n",
      );
      expect(m.leftOver()).toBe(false);
    });

    it("puts the previous agent back when the new one does not stay running", () => {
      const m = machine({ newRuns: false });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("agent 9.9.9 did not stay running. Its last message: its last words");
      expect(result.out).toContain("the previous agent is running again");
      expect(result.out).not.toContain("done.");
      expect(m.running()).toBe("old program");
      expect(m.program()).toBe("old program");
      expect(m.env()).toContain("REALUPTIME_TOKEN=rua_old");
      expect(m.unit()).toBe("old unit");
      expect(m.leftOver()).toBe(false);
    });

    it("keeps the settings in a folder that only root can read", () => {
      const m = machine({ newRuns: true, closedFolder: true });
      expect(m.run().status).toBe(0);
      expect(m.env()).toContain("REALUPTIME_URL=https://own.example\n");
    });

    it("goes back to the agent that an earlier, cut off run had set aside", () => {
      const m = machine({ newRuns: false, cutOffBefore: "copying" });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("the previous agent is running again");
      expect(m.program()).toBe("old program");
      expect(m.running()).toBe("old program");
    });

    it("goes back to the newest agent that ran when an earlier run was cut off after its start", () => {
      const m = machine({ newRuns: false, cutOffBefore: "checking" });
      expect(m.run().out).toContain("the previous agent is running again");
      expect(m.running()).toBe("newer program");
      expect(m.env()).toContain("REALUPTIME_URL=https://own.example\n");
    });
  });

  describe("with Docker", () => {
    function machine(opts: {
      newRuns: boolean;
      pull?: boolean;
      cutOff?: boolean;
      cutOffBefore?: "stopped" | "checking";
      signed?: boolean;
      interruptions?: number;
    }) {
      const { dir, write, run } = fakeMachine();
      const box = join(dir, "containers");
      mkdirSync(box);
      if (opts.cutOffBefore) writeFileSync(join(box, "realuptime-agent-previous"), "old stopped");
      if (opts.cutOffBefore === "checking") writeFileSync(join(box, "realuptime-agent"), "newer restarted");
      if (!opts.cutOffBefore) writeFileSync(join(box, "realuptime-agent"), "old");
      const log = join(dir, "log");
      write("awk", `[ "$LC_ALL" = C ] && exec /usr/bin/awk "$@"; /usr/bin/awk "$@" | sed '/--cpus/s/[.]/,/'`);
      write("cosign", opts.signed === false ? "echo 'GitVersion: v3.0.0'; exit 1" : "exit 0");
      write(
        "docker",
        `echo "$*" >> "${log}"; for last; do :; done
case "$1" in
  pull) ${opts.pull === false ? "echo offline >&2; exit 1" : "exit 0"};;
  stop) ${opts.cutOff ? "kill -TERM $PPID" : `echo "$(cat "${box}/$last") stopped" > "${box}/$last"`};;
  start) [ "$last" = realuptime-agent ] || grep -q "$last" "${box}/realuptime-agent" && sed -i 's/ stopped//' "${box}/realuptime-agent";;
  rm) rm -f "${box}/$last";;
  rename)
    if [ "$3" = realuptime-agent ] && [ "$(cat "${dir}/tries" 2>/dev/null | wc -l)" -lt ${opts.interruptions ?? 0} ]; then
      echo >> "${dir}/tries"; kill -INT $PPID; exit 130
    fi
    [ -e "${box}/$2" ] && mv "${box}/$2" "${box}/$3";;
  run) echo ${opts.newRuns ? "new" : "broken"} > "${box}/realuptime-agent"; while [ $# -gt 0 ]; do [ "$1" = --env-file ] && cp "$2" "${dir}/env"; shift; done;;
  logs) echo "its last words";;
  inspect)
    case "$*" in
      *Config.Env*old-image) echo PATH=/bin;;
      *Config.Env*) printf 'REALUPTIME_TOKEN=rua_old\nPATH=/bin\nREALUPTIME_URL=https://own.example\n';;
      *Memory*) echo "536870912 1073741824 0 500000000 0 100";;
      *Binds*) printf '/:/host:ro\n/etc/my secrets:/secrets:ro\n';;
      *.Image*) echo old-image;;
      *Restarting*) [ -e "${box}/$last" ] && ! grep -q stopped "${box}/$last" && echo "true false";;
      *.Id*) sed 's/ .*//' "${box}/$last";;
      *"-f {{.RestartCount}}"*) echo 0;;
      *RestartCount*) grep -q 'broken\\|restarted' "${box}/$last" && echo "true 1" || echo "true 0";;
      *image.version*) echo 9.9.9;;
      *) [ -e "${box}/$last" ];;
    esac;;
esac`,
      );
      return {
        run: () => run(["--method", "docker"]),
        log: () => readFileSync(log, "utf8"),
        env: () => readFileSync(join(dir, "env"), "utf8"),
        containers: () => readdirSync(box).map((name) => `${name}: ${readFileSync(join(box, name), "utf8").trim()}`),
      };
    }

    it("pulls the image, says the version, and keeps the customer's variables and mounts", () => {
      const m = machine({ newRuns: true });
      const result = m.run();
      expect(result.out).toContain("done. Agent 9.9.9 is running as container");
      expect(result.status).toBe(0);
      expect(m.log()).toContain("pull ghcr.io/realuptimehq/agent:latest");
      expect(m.log()).toContain(
        "-v /etc/my secrets:/secrets:ro --memory=536870912 --memory-swap=1073741824 --cpus=0.500000000 --pids-limit=100 ghcr.io/realuptimehq/agent:latest",
      );
      expect(m.log().match(/ -v \/:\/host:ro /g)).toHaveLength(1);
      expect(m.env()).toBe("REALUPTIME_TOKEN=rua_new\nREALUPTIME_URL=https://own.example\n");
      expect(m.containers()).toEqual(["realuptime-agent: new"]);
    });

    it("puts the previous container back when the new one does not stay running", () => {
      const m = machine({ newRuns: false });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("the new container did not stay running. Its last message: its last words");
      expect(result.out).toContain("the previous agent is running again");
      expect(m.containers()).toEqual(["realuptime-agent: old"]);
    });

    it("keeps the previous container when it is cut off while that one still stops", () => {
      const m = machine({ newRuns: true, cutOff: true });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("the previous agent is running again");
      expect(m.containers()).toEqual(["realuptime-agent: old"]);
    });

    it("still goes back when it is interrupted again on the way back", () => {
      const m = machine({ newRuns: false, interruptions: 3 });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("the previous agent is running again");
      expect(m.containers()).toEqual(["realuptime-agent: old"]);
    });

    it("says so when it cannot pull and uses the image on the machine", () => {
      const result = machine({ newRuns: true, pull: false }).run();
      expect(result.out).toContain("(offline)");
      expect(result.out).toContain("on this machine, which may be older");
      expect(result.status).toBe(0);
    });

    it("promises no local copy when its signature cannot be checked, and leaves the agent alone", () => {
      const m = machine({ newRuns: true, pull: false, signed: false });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("(offline)");
      expect(result.out).not.toContain("using the copy");
      expect(m.containers()).toEqual(["realuptime-agent: old"]);
    });

    it("goes back to the container that an earlier, cut off run had set aside", () => {
      const m = machine({ newRuns: false, cutOffBefore: "stopped" });
      const result = m.run();
      expect(result.status).not.toBe(0);
      expect(result.out).toContain("the previous agent is running again");
      expect(m.containers()).toEqual(["realuptime-agent: old"]);
    });

    it("keeps the newest container that runs, even when Docker once restarted it", () => {
      const m = machine({ newRuns: false, cutOffBefore: "checking" });
      m.run();
      expect(m.containers()).toEqual(["realuptime-agent: newer restarted"]);
    });
  });
});

describe("install.sh on macOS", () => {
  const sh = readFileSync(join(HERE, "install", "install.sh"), "utf8");

  it("runs the daemon as an unprivileged user, with the token in a file only that user can read", () => {
    expect(sh).toContain("io.realuptime.agent");
    expect(sh).toContain("<key>UserName</key>");
    expect(sh).toMatch(/chown nobody/);
    expect(sh).not.toMatch(/<key>REALUPTIME_TOKEN<\/key>/);
  });

  it("checks the release checksum with shasum when sha256sum is absent", () => {
    expect(sh).toContain("shasum -a 256");
  });
});

/**
 * The release signature gate, run for real: a local release signed with a
 * throwaway P-256 key (cosign's detached signature is an ECDSA signature
 * over the file's SHA-256, base64 encoded, so openssl makes one), a fake
 * `curl` that serves it, and fake `id` and `sudo` so the run stops at the
 * first privileged step after verification. REALUPTIME_RELEASE_PUBKEY
 * points the installer at the throwaway key.
 */
describe("install.sh refuses a release it cannot verify", () => {
  const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;

  function release(opts: { sign?: "good" | "none" | "tampered"; go?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "agent-install-sig-"));
    const rel = join(dir, "release", "agent-9.9.9");
    mkdirSync(rel, { recursive: true });
    const key = join(dir, "key.pem");
    const pub = join(dir, "key.pub");
    spawnSync("openssl", ["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", key]);
    spawnSync("openssl", ["ec", "-in", key, "-pubout", "-out", pub]);
    const tgz = join(rel, "realuptime-agent-9.9.9.tgz");
    writeFileSync(tgz, "not really a tarball");
    const sum = createHash("sha256").update(readFileSync(tgz)).digest("hex");
    const sums = join(rel, "SHA256SUMS");
    let listing = `${sum}  realuptime-agent-9.9.9.tgz\n`;
    if (opts.go !== false) {
      const goBin = join(rel, "realuptime-agent-go-9.9.9-linux-x64");
      writeFileSync(goBin, "not really an executable");
      listing += `${createHash("sha256").update(readFileSync(goBin)).digest("hex")}  realuptime-agent-go-9.9.9-linux-x64\n`;
    }
    writeFileSync(sums, listing);
    if (opts.sign !== "none") {
      const der = spawnSync("openssl", ["dgst", "-sha256", "-sign", key, sums]).stdout;
      writeFileSync(join(rel, "SHA256SUMS.sig"), Buffer.from(der).toString("base64"));
    }
    if (opts.sign === "tampered") {
      writeFileSync(sums, `${"0".repeat(64)}  realuptime-agent-9.9.9.tgz\n`);
    }
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const write = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    // curl -fsSL -o OUT URL: serve URL's last two segments from the release dir.
    write(
      "curl",
      `out=""; url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; -*) ;; *) url="$1";; esac; shift; done
f="${dir}/release/$(echo "$url" | awk -F/ '{print $(NF-1)"/"$NF}')"
[ -f "$f" ] || exit 22; cp "$f" "$out"`,
    );
    write("node", "echo 22");
    write("uname", 'case "$1" in -m) echo x86_64;; *) echo Linux;; esac');
    write("systemctl", "exit 0");
    write("id", 'case "$1" in -u) echo 1000;; *) exit 1;; esac');
    write("sudo", "echo SUDO-REACHED; exit 1");
    return { bin, pub };
  }

  // A PATH with every system tool except openssl and cosign.
  function withoutVerifiers(bin: string): string {
    const tools = join(dirname(bin), "tools");
    mkdirSync(tools);
    for (const dir of ["/usr/bin", "/bin"]) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (name === "openssl" || name === "cosign" || existsSync(join(tools, name))) continue;
        symlinkSync(join(dir, name), join(tools, name));
      }
    }
    return `${bin}:${tools}`;
  }

  function run(env: ReturnType<typeof release>, path = `${env.bin}:/usr/bin:/bin`, extra: string[] = ["--method", "systemd"]) {
    const result = spawnSync(
      "sh",
      [join(HERE, "install", "install.sh"), "--token", "rua_test", ...extra, "--version", "9.9.9"],
      {
        encoding: "utf8",
        env: {
          PATH: path,
          HOME: tmpdir(),
          REALUPTIME_RELEASE_BASE: "https://releases.test/download",
          REALUPTIME_RELEASE_PUBKEY: env.pub,
        },
      },
    );
    return { out: result.stdout + result.stderr, status: result.status };
  }

  it.skipIf(!hasOpenssl)("verifies a signed release, then goes on to install it", () => {
    const result = run(release());
    expect(result.out).toContain("verified release signature");
    expect(result.out).toContain("verified SHA256 checksum");
    expect(result.out).toContain("SUDO-REACHED");
  });

  it.skipIf(!hasOpenssl)("refuses a release with no signature", () => {
    const result = run(release({ sign: "none" }));
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("refusing to install an unsigned release");
    expect(result.out).not.toContain("SUDO-REACHED");
  });

  it.skipIf(!hasOpenssl)("refuses SHA256SUMS that no longer matches its signature", () => {
    const result = run(release({ sign: "tampered" }));
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("did not verify");
    expect(result.out).not.toContain("SUDO-REACHED");
  });

  it.skipIf(!hasOpenssl)("refuses when nothing on the machine can check a signature", () => {
    const env = release();
    const result = run(env, withoutVerifiers(env.bin));
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("neither openssl nor cosign is installed");
    expect(result.out).not.toContain("SUDO-REACHED");
  });

  it.skipIf(!hasOpenssl)("--build go verifies and installs the release's Go executable, Node.js or not", () => {
    const env = release();
    rmSync(join(env.bin, "node"));
    const result = run(env, `${env.bin}:/usr/bin:/bin`, ["--build", "go"]);
    expect(result.out).toContain("(realuptime-agent-go-9.9.9-linux-x64)");
    expect(result.out).toContain("verified SHA256 checksum");
    expect(result.out).toContain("SUDO-REACHED");
  });

  it("--build go stops on a release without a Go build, before anything is installed", () => {
    const result = run(release({ go: false }), undefined, ["--build", "go"]);
    expect(result.status).not.toBe(0);
    expect(result.out).toContain("has no Go build for linux");
    expect(result.out).not.toContain("SUDO-REACHED");
  });

  it("--build go refuses the docker method, and an unknown build is refused", () => {
    const env = release();
    const docker = run(env, undefined, ["--build", "go", "--method", "docker"]);
    expect(docker.status).not.toBe(0);
    expect(docker.out).toContain("--build go installs a native service");
    const bogus = run(env, undefined, ["--build", "rust"]);
    expect(bogus.status).not.toBe(0);
    expect(bogus.out).toContain("unknown --build rust");
  });

  it("refuses an image cosign 3 cannot verify, and says so when cosign is too old to read it", () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-install-img-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const write = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    write("docker", 'case "$1" in info) exit 0;; pull) exit 0;; rm) exit 0;; run) echo cid; exit 0;; inspect) echo "true 0";; esac; exit 0');
    write("sleep", "exit 0");
    write("node", "echo 22");
    write("uname", "echo Linux");
    const go = (version: string) => {
      write("cosign", `case "$1" in version) echo "GitVersion:    ${version}";; *) exit 1;; esac`);
      const result = spawnSync("sh", [join(HERE, "install", "install.sh"), "--token", "rua_test", "--method", "docker"], {
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: tmpdir() },
      });
      return { out: result.stdout + result.stderr, status: result.status };
    };
    const v3 = go("v3.1.4");
    expect(v3.status).not.toBe(0);
    expect(v3.out).toContain("refusing to run it");
    const v2 = go("v2.4.3");
    expect(v2.out).toContain("cannot read the signature");
    expect(v2.out).not.toContain("refusing to run it");
  });
});
