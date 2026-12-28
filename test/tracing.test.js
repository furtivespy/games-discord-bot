const { describe, expect, setDefaultTimeout, test } = require("bun:test");

// Each startup test spawns a fresh Bun process, which can take over the 5s
// default when the disk cache is cold.
setDefaultTimeout(30_000);
const path = require("path");

const ROOT = path.join(__dirname, "..");

function childEnv(overrides = {}) {
  const env = { ...process.env, ...overrides };
  if (!Object.prototype.hasOwnProperty.call(overrides, "HONEYCOMB_API_KEY")) {
    delete env.HONEYCOMB_API_KEY;
  }
  if (!Object.prototype.hasOwnProperty.call(overrides, "OTEL_DEBUG_SPANS")) {
    delete env.OTEL_DEBUG_SPANS;
  }
  if (!Object.prototype.hasOwnProperty.call(overrides, "OTEL_NODE_RESOURCE_DETECTORS")) {
    delete env.OTEL_NODE_RESOURCE_DETECTORS;
  }
  return env;
}

async function runTracingChild(env, source) {
  // --no-env-file: Bun auto-loads ./.env from cwd, which would put a developer's
  // real HONEYCOMB_API_KEY back into the child after childEnv() removed it.
  const proc = Bun.spawn(["bun", "--no-env-file", "-e", source], {
    cwd: ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, output: `${stdout}\n${stderr}`, exitCode };
}

const STUB_HONEYCOMB = `
globalThis.fetch = async () => new Response(JSON.stringify({ error: "Unknown API key" }), {
  status: 401,
  headers: { "content-type": "application/json" },
});
const { OTLPTraceExporter } = require("@opentelemetry/exporter-trace-otlp-http");
OTLPTraceExporter.prototype.export = (_spans, resultCallback) => resultCallback({ code: 0 });
`;

function flushAndExitScript(onFlushed = "") {
  return `
const { trace: _trace } = require("@opentelemetry/api");
const _provider = _trace.getTracerProvider().getDelegate();
_provider
  .forceFlush()
  .then(() => _provider.shutdown())
  .then(
    () => {
      ${onFlushed}
      process.exit(0);
    },
    (err) => {
      console.error(err);
      process.exit(1);
    }
  );
`;
}

describe("OpenTelemetry 0.303 packages", () => {
  test("resolved versions match FUR-383", () => {
    expect(require("@opentelemetry/sdk-node/package.json").version).toBe("0.303.0");
    expect(require("@opentelemetry/exporter-trace-otlp-http/package.json").version).toBe(
      "0.303.0"
    );
    expect(require("@opentelemetry/auto-instrumentations-node/package.json").version).toBe(
      "0.85.0"
    );
    expect(require("@opentelemetry/sdk-trace/package.json").version).toBe("3.2.0");
    expect(require("@opentelemetry/api/package.json").version).toMatch(/^1\.10\./);
  });

  test("sdk-trace-base is not installed", () => {
    expect(() => require("@opentelemetry/sdk-trace-base")).toThrow();
  });

  test("sdk-trace exports the processors tracing.js uses", () => {
    const {
      ConsoleSpanExporter,
      SimpleSpanProcessor,
      BatchSpanProcessor,
    } = require("@opentelemetry/sdk-trace");
    expect(typeof ConsoleSpanExporter).toBe("function");
    expect(typeof SimpleSpanProcessor).toBe("function");
    expect(typeof BatchSpanProcessor).toBe("function");
  });

  test("BatchSpanProcessor takes the { exporter } options object", () => {
    const {
      BatchSpanProcessor,
      InMemorySpanExporter,
    } = require("@opentelemetry/sdk-trace");
    const processor = new BatchSpanProcessor({
      exporter: new InMemorySpanExporter(),
    });
    expect(processor).toBeDefined();
    return processor.shutdown();
  });
});

describe("tracing.js startup", () => {
  test("disables tracing when HONEYCOMB_API_KEY is unset", async () => {
    const { output, exitCode } = await runTracingChild(
      childEnv(),
      `require("./tracing"); console.log("loaded-ok");`
    );
    expect(exitCode).toBe(0);
    expect(output).toContain("HONEYCOMB_API_KEY not set — OTel tracing disabled");
    expect(output).not.toContain("OTel started");
  });

  test("starts the SDK when a key is set", async () => {
    const { output, exitCode } = await runTracingChild(
      childEnv({ HONEYCOMB_API_KEY: "test-key-not-real" }),
      `${STUB_HONEYCOMB}
require("./tracing");
${flushAndExitScript('console.log("sdk-started-ok");')}
`
    );
    expect(exitCode).toBe(0);
    expect(output).toContain("OTel started");
    expect(output).toContain("sdk-started-ok");
    expect(output).not.toContain("HONEYCOMB_API_KEY not set");
  });

  test("prints spans through the console exporter when OTEL_DEBUG_SPANS=true", async () => {
    const { output, exitCode } = await runTracingChild(
      childEnv({
        HONEYCOMB_API_KEY: "test-key-not-real",
        OTEL_DEBUG_SPANS: "true",
      }),
      `${STUB_HONEYCOMB}
require("./tracing");
const { trace } = require("@opentelemetry/api");
const span = trace.getTracer("fur-159-test").startSpan("fur-159.console-span");
span.setAttribute("verification", true);
span.end();
${flushAndExitScript()}
`
    );
    expect(exitCode).toBe(0);
    expect(output).toContain("OTEL_DEBUG_SPANS=true — spans will print to console");
    expect(output).toContain("OTel started");
    expect(output).toContain("fur-159.console-span");
    expect(output).toContain("verification: true");
  });

  test("keeps 0.300 resource detectors (no os.* or service.instance.id)", async () => {
    const { output, exitCode } = await runTracingChild(
      childEnv({
        HONEYCOMB_API_KEY: "test-key-not-real",
        OTEL_DEBUG_SPANS: "true",
      }),
      `${STUB_HONEYCOMB}
require("./tracing");
const { trace } = require("@opentelemetry/api");
const span = trace.getTracer("fur-214-test").startSpan("fur-214.resource-span");
span.end();
${flushAndExitScript()}
`
    );
    expect(exitCode).toBe(0);
    expect(output).toContain("OTel started");
    expect(output).toContain("fur-214.resource-span");
    expect(output).toContain('"process.pid"');
    expect(output).not.toContain('"os.type"');
    expect(output).not.toContain('"service.instance.id"');
  });
});
