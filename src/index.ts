#!/usr/bin/env node
import { loadConfig, type McpMode } from './config.js';
import { createHttpServer } from './transports/http.js';
import { runStdioServer } from './transports/stdio.js';

interface CliFlags {
  demo: boolean;
  readOnly: boolean;
  http: boolean;
  port?: number;
}

function parseCliFlags(argv: string[]): CliFlags {
  const flags: CliFlags = {
    demo: false,
    readOnly: false,
    http: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--demo') {
      flags.demo = true;
    } else if (arg === '--read-only') {
      flags.readOnly = true;
    } else if (arg === '--http') {
      flags.http = true;
    } else if (arg.startsWith('--port=')) {
      const value = Number(arg.slice('--port='.length));
      if (Number.isInteger(value) && value > 0) {
        flags.port = value;
      }
    } else if (arg === '--port' && argv[i + 1]) {
      const value = Number(argv[i + 1]);
      if (Number.isInteger(value) && value > 0) {
        flags.port = value;
        i += 1;
      }
    }
  }

  return flags;
}

async function main(): Promise<void> {
  const flags = parseCliFlags(process.argv.slice(2));
  const overrides: Partial<{ mode: McpMode; readOnly: boolean; port: number }> =
    {};

  if (flags.demo) {
    overrides.mode = 'demo';
  }
  if (flags.readOnly) {
    overrides.readOnly = true;
  }
  if (flags.port !== undefined) {
    overrides.port = flags.port;
  }

  const config = loadConfig(process.env, overrides);

  if (flags.http) {
    const server = createHttpServer(config);
    server.listen(config.port, () => {
      console.error(
        `[kashi-mcp] Streamable HTTP server listening on http://localhost:${config.port}/mcp (mode=${config.mode}, readOnly=${config.readOnly})`
      );
    });
    return;
  }

  await runStdioServer(config);
}

main().catch((error) => {
  console.error('[kashi-mcp] Fatal startup error:', error);
  process.exit(1);
});
