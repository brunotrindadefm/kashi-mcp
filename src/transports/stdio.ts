import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createClient } from '@supabase/supabase-js';
import type { KashiMcpConfig } from '../config.js';
import { DemoRepository } from '../data/demoRepo.js';
import type { KashiRepository } from '../data/repository.js';
import { createSupabaseUserRepository } from '../data/supabaseRepo.js';
import { verifySupabaseBearerToken } from '../security/auth.js';
import { createKashiMcpServer } from '../server.js';

async function resolveStdioRepository(
  config: KashiMcpConfig
): Promise<KashiRepository> {
  if (config.mode === 'demo') {
    return new DemoRepository(config.demoUserEmail);
  }

  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    console.error(
      '[kashi-mcp] SUPABASE_URL e SUPABASE_ANON_KEY são obrigatórios no modo supabase.'
    );
    process.exit(1);
  }

  const accessToken = process.env.KASHI_ACCESS_TOKEN?.trim();
  if (accessToken) {
    const verified = await verifySupabaseBearerToken(
      `Bearer ${accessToken}`,
      config.supabaseUrl,
      config.supabaseAnonKey
    );
    if (!verified.ok) {
      console.error(
        `[kashi-mcp] KASHI_ACCESS_TOKEN inválido ou expirado: ${verified.description}`
      );
      process.exit(1);
    }
    return createSupabaseUserRepository(
      config.supabaseUrl,
      config.supabaseAnonKey,
      verified.accessToken,
      verified.userId,
      verified.email
    );
  }

  const email = process.env.KASHI_EMAIL?.trim();
  const password = process.env.KASHI_PASSWORD;
  if (email && password) {
    const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (error || !data.session || !data.user) {
      console.error(
        '[kashi-mcp] Falha ao autenticar com KASHI_EMAIL/KASHI_PASSWORD:',
        error?.message ?? 'sessão não retornada'
      );
      process.exit(1);
    }
    return createSupabaseUserRepository(
      config.supabaseUrl,
      config.supabaseAnonKey,
      data.session.access_token,
      data.user.id,
      data.user.email ?? email
    );
  }

  console.error(
    '[kashi-mcp] Modo supabase via stdio requer KASHI_ACCESS_TOKEN ou KASHI_EMAIL + KASHI_PASSWORD. ' +
      'Para uso remoto recomendado com OAuth 2.1, conecte-se ao endpoint HTTP /mcp ou use "npx mcp-remote <url>/mcp".'
  );
  process.exit(1);
}

export async function runStdioServer(config: KashiMcpConfig): Promise<void> {
  const repo = await resolveStdioRepository(config);
  const server = createKashiMcpServer(repo, {
    readOnly: config.readOnly,
    confirmationSecret: config.confirmationSecret,
  });
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error(
    `[kashi-mcp] stdio server ready (mode=${config.mode}, readOnly=${config.readOnly})`
  );
}
