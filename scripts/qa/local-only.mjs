// Usage: node scripts/qa/local-only.mjs [--port <number>]... -- command [args...]
//
// Run trusted QA on macOS with direct network access denied to the process tree.
//   node scripts/qa/local-only.mjs -- node --test tests/voice-mcp-path.test.mjs
//   node scripts/qa/local-only.mjs --port 59100 -- node diagnostic.mjs
//
// Each --port grants TCP on loopback only (1024 through 65535). Bind explicitly to
// 127.0.0.1, including in native programs (macOS can permit wildcard binds).
// The first sets QA_PORT. No implicit grants from the environment.
// Use only trusted local receivers. Keep telemetry sinks in memory and assert their
// contents. Start with a clean Node environment. Pass test hooks as command
// arguments since the launcher replaces NODE_OPTIONS for its children.
//
// Requires macOS /usr/bin/sandbox-exec (deprecated) and Node with process.execve.
// No fallback. Dynamic ports, network downloads and some IPC will fail.
// The guard covers accidental direct requests. Local relays, OS services
// and existing browsers are outside it.
import { spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer, connect } from "node:net";
import { guardArgs, isMain, refuse } from "../args.mjs";

const host = "127.0.0.1";

function profile(ports) {
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    '(deny mach-lookup (global-name "com.apple.dnssd.service"))',
    ...ports.flatMap(port => [
      `(allow network-outbound (remote tcp "localhost:${port}"))`,
      `(allow network-bind network-inbound (local tcp "localhost:${port}"))`,
    ]),
  ].join("\n");
}

// Run inside the same sandbox as the command, before loading any Node hooks.
// Only an OS denial counts. A timeout, a closed port or a JS refusal proves nothing.
export async function verifyAndRun(tcpPort, udpPort, command) {
  const timeout = setTimeout(() => { throw Error("Containment probe timed out"); }, 5000);
  const tcp = connect({ host, port: tcpPort });
  const tcpError = await new Promise(resolve => {
    tcp.once("error", resolve);
    tcp.once("connect", () => resolve(null));
  });
  tcp.destroy();
  if (tcpError?.code !== "EPERM" || tcpError.syscall !== "connect") throw Error("TCP containment failed");

  const udp = createSocket("udp4");
  const udpError = await new Promise(resolve => {
    udp.once("error", resolve);
    udp.send("probe", udpPort, host, resolve);
  });
  udp.close();
  if (udpError?.code !== "EPERM") throw Error("UDP containment failed");
  clearTimeout(timeout);

  // Exercise the actual child preload against the same dummy receiver. A missing
  // or inert hook must stop the run even when the kernel would block the request.
  process.env.NODE_OPTIONS = "--import=" + new URL("./local-only-preload.mjs", import.meta.url).href;
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import dns from "node:dns";
    import net from "node:net";
    assert.throws(() => dns.lookup("127.0.0.2", () => {}), { code: "LOCAL_ONLY" });
    assert.throws(() => net.connect(${tcpPort}, "127.0.0.1"), { code: "LOCAL_ONLY" });
    await assert.rejects(fetch("http://127.0.0.1:${tcpPort}/"), { code: "LOCAL_ONLY" });
    console.log("blocked");
  `], { encoding: "utf8", timeout: 5000 });
  if (probe.status !== 0 || probe.stdout !== "blocked\n") throw Error("Node preload check failed");

  console.error("local-only: sandbox denied TCP and UDP, Node blocked fetch. Starting QA.");
  process.execve("/usr/bin/env", ["env", "--", ...command], process.env);
}

async function launch(ports, command) {
  if (process.platform !== "darwin" || typeof process.execve !== "function")
    throw Error("Requires macOS sandbox-exec and Node with process.execve");
  const env = { ...process.env, QA_MODEL_CACHE: "1", TD_LOCAL_PORTS: ports.join(",") };
  if (ports.length) env.QA_PORT = ports[0];
  for (const key of Object.keys(env))
    if (/^(?:NODE_OPTIONS|NODE_USE_ENV_PROXY|(?:https?|all|no)_proxy|npm_config_.*proxy)$/i.test(key)) delete env[key];

  // Keep the receivers outside the sandbox so even the no-ports case can use
  // real destinations. They receive only probes if the policy is broken.
  const tcp = createServer(socket => socket.destroy());
  const udp = createSocket("udp4");
  try {
    tcp.listen(0, host);
    await once(tcp, "listening");
    udp.bind(0, host);
    await once(udp, "listening");
    const port = tcp.address().port;
    if (ports.includes(String(port))) throw Error("Probe port collision. Retry the command.");
    const code = `import { verifyAndRun } from ${JSON.stringify(import.meta.url)};
      await verifyAndRun(${port}, ${udp.address().port}, process.argv.slice(1));`;
    const child = spawn("/usr/bin/sandbox-exec",
      ["-p", profile(ports), process.execPath, "--input-type=module", "-e", code, "--", ...command],
      { env, stdio: "inherit" });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => child.kill(signal));
    const [status, signal] = await once(child, "exit");
    if (signal) throw Error("Sandboxed process stopped by " + signal);
    process.exitCode = status;
  } finally {
    tcp.close();
    udp.close();
  }
}

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const args = process.argv.slice(2), ports = [];
  while (args[0] === "--port") {
    const port = args[1];
    if (!/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
      refuse("Expected a TCP port from 1024 through 65535.", import.meta);
    ports.push(port);
    args.splice(0, 2);
  }
  if (args.shift() !== "--" || !args[0] || args[0].startsWith("-") || args[0].includes("="))
    refuse("Expected -- and a command.", import.meta);
  try { await launch(ports, args); }
  catch (error) {
    console.error("local-only:", error.message);
    process.exitCode = 1;
  }
}
