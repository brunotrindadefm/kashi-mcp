# Kashi MCP Server (`kashi-mcp`)

Servidor [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) oficial do **Kashi** para finanças pessoais. Permite que assistentes de IA consultem resumos financeiros, listem transações, identifiquem assinaturas recorrentes e — mediante aprovação explícita do usuário em 2 etapas — criem ou atualizem transações respeitando integralmente o **Row-Level Security (RLS)** do Supabase.

---

## Arquitetura e Segurança

- **Zero privilégios elevados:** O servidor **nunca** usa `SUPABASE_SERVICE_ROLE_KEY`. Todas as consultas e gravações usam apenas `SUPABASE_ANON_KEY` combinada com o JWT OAuth/Bearer do próprio usuário autenticado, garantindo isolamento via RLS do PostgreSQL.
- **Streamable HTTP Stateless (Vercel) + stdio:**
  - **Remoto (`/mcp`):** Transporte `StreamableHTTPServerTransport` stateless pronto para serverless na Vercel (`api/mcp.ts`, `api/oauth-protected-resource.ts`, `api/health.ts`).
  - **Local (`stdio`):** Suporte ao modo `--demo` (dataset sintético em memória) e modo `supabase` via `KASHI_ACCESS_TOKEN` ou `KASHI_EMAIL`/`KASHI_PASSWORD` (apenas desenvolvimento local; para produção use OAuth 2.1 remoto ou `mcp-remote`).
- **OAuth 2.1 + RFC 9728:** Exposição de metadados em `/.well-known/oauth-protected-resource` e desafios `401 Unauthorized` com `WWW-Authenticate: Bearer resource_metadata="..."` apontando para o Supabase Auth como Authorization Server.
- **Aprovação obrigatória em 2 etapas:** Tools de escrita (`create_transaction` e `update_transactions`) exigem confirmação explícita via token HMAC-SHA256 stateless (`KASHI_MCP_CONFIRMATION_SECRET`).
- **Fuso horário:** Cálculos de mês atual, período anterior e data padrão seguem `America/Sao_Paulo`.
- **Modo Read-Only:** Defina `KASHI_MCP_READ_ONLY=true` ou passe `--read-only` para bloquear qualquer escrita.

---

## Tools e Resources Disponíveis

### Tools de Leitura (`readOnlyHint: true`)

1. **`get_spending_summary`**
   Consolida gastos, receitas, saldo, média diária, variação contra o período anterior, quebra por categoria/orçamento e principais estabelecimentos.
   - Parâmetros: `month` (`YYYY-MM`, padrão mês atual em `America/Sao_Paulo`) **ou** `startDate` + `endDate` (`YYYY-MM-DD`), e filtro opcional `sourceApp`.
2. **`list_transactions`**
   Lista e pagina transações individuais com filtros combináveis.
   - Parâmetros: `startDate`, `endDate`, `type` (`expense | income`), `category` (ID ou nome), `search`, `source` (`notification | manual | import`), `sourceApp`, `queue` (`all | pending_review | unreconciled`), `includeIgnored`, `minAmount`, `maxAmount`, `limit` (`1..50`, padrão `20`), `cursor`, `includeRawNotification` (padrão `false`).
3. **`get_recurring_expenses`**
   Detecta assinaturas e gastos recorrentes analisando os últimos meses e estima o total mensal fixo.
   - Parâmetros: `monthsBack` (`1..12`, padrão `3`).
4. **`list_categories`**
   Lista as categorias disponíveis para o usuário com ID, tipo e orçamento mensal.
   - Parâmetros: `type` (`expense | income | both`).

### Tools de Escrita (`readOnlyHint: false`, `idempotentHint: true`)

5. **`create_transaction`**
   Cria uma nova transação (`expense`, `income` ou estorno com `isRefund=true`, que força `type='income'` e prefixa `"Estorno - "`).
   - Parâmetros principais: `description`, `amount`, `type`, `category` (opcional; usa auto-classificação se omitido e `autoClassify=true`), `date` (`YYYY-MM-DD`, padrão hoje em São Paulo), `sourceApp` (padrão `"Kashi MCP"`), `note`, `isRecurring`, `isRefund`, `idempotencyKey`, `confirm` (padrão `false`), `confirmationToken`.
   - Deduplicação idempotente via `externalId` determinístico (`mcp-<sha256_16>`).
6. **`update_transactions`**
   Atualiza em lote de `1` a `25` transações existentes, limpando `pendingCategoryConfirmation: false` e aprendendo regras por comerciante quando `rememberRule=true` e `autoClassify=true`.
   - Parâmetros: `transactionIds` (`1..25`), `patch` (`category`, `description`, `amount`, `type`, `note`, `isRecurring`, `isIgnored`, `confirmCategory`), `rememberRule` (padrão `true`), `confirm` (padrão `false`), `confirmationToken`.

### Resource

- **`kashi://categories`** (`application/json`): Lista atualizada das categorias e orçamentos mensais do usuário.

---

## Fluxo de Aprovação em 2 Etapas (Escrita)

Para impedir alterações silenciosas ou acidentais por agentes de IA:

1. **Etapa 1 (Prévia — `confirm: false`):**
   O cliente chama `create_transaction` ou `update_transactions` sem `confirm=true`. O servidor valida os dados, calcula a prévia ou os `diffs`, gera um `confirmationToken` assinado com HMAC-SHA256 (vinculado à ação, ao `userId`, ao payload canônico e ao prazo de expiração) e retorna `status: "approval_required"`.
2. **Aprovação humana:**
   O assistente exibe o resumo/diff ao usuário e solicita confirmação explícita.
3. **Etapa 2 (Execução — `confirm: true`):**
   Após o "sim" do usuário, o assistente chama novamente a mesma tool com **exatamente os mesmos parâmetros**, `confirm: true` e o `confirmationToken`. O servidor verifica a assinatura HMAC e persiste no banco.

---

## Setup OAuth 2.1 (Supabase + Kashi + Vercel)

### 1. Supabase OAuth 2.1 Server

1. No painel do seu projeto Supabase, habilite o **OAuth 2.1 Server** em **Authentication → OAuth Server**.
2. Configure a **Authorization URL / Consent Screen** apontando para a página de consentimento do app Kashi:
   `https://<seu-dominio-kashi>/oauth/consent`
3. Habilite Dynamic Client Registration (se desejar suporte automático para Claude, Cursor, ChatGPT e `mcp-remote`) ou cadastre os clientes OAuth com os respectivos `redirect_uri`.

### 2. Deploy na Vercel

O repositório já inclui [`vercel.json`](./vercel.json) mapeando:
- `/.well-known/oauth-protected-resource` e `/.well-known/oauth-protected-resource/*` → `/api/oauth-protected-resource`
- `/mcp` → `/api/mcp`
- `/health` → `/api/health`

Configure as variáveis de ambiente na Vercel:

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `KASHI_MCP_MODE` | Sim | `supabase` (produção) ou `demo` |
| `SUPABASE_URL` | Sim (em `supabase`) | URL do projeto Supabase (`https://<ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | Sim (em `supabase`) | Chave pública `anon` / `publishable` do Supabase |
| `KASHI_MCP_CONFIRMATION_SECRET` | Sim (em Vercel `supabase`) | Segredo aleatório (mín. 16 chars; recomendado 64 hex) para tokens HMAC |
| `KASHI_MCP_PUBLIC_URL` | Opcional | URL pública base (ex: `https://mcp.kashi.app`). Na Vercel, usa `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` automaticamente se omitido |
| `KASHI_MCP_READ_ONLY` | Opcional | `true` para desabilitar escrita |
| `KASHI_MCP_CORS_ORIGINS` | Opcional | Origens CORS separadas por vírgula ou `*` (padrão `*`) |

Gere um segredo forte com:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Conectando Clientes MCP

Substitua `https://kashi-mcp.vercel.app/mcp` pela URL do seu deploy.

### Claude (Web / Desktop Connectors) e ChatGPT (Developer Mode / Connectors)

Cadastre como servidor MCP remoto via URL:

```text
https://kashi-mcp.vercel.app/mcp
```

O cliente descobrirá automaticamente `/.well-known/oauth-protected-resource`, iniciará o fluxo OAuth 2.1 no Supabase + `/oauth/consent` do Kashi e enviará o token Bearer em todas as chamadas.

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "kashi": {
      "url": "https://kashi-mcp.vercel.app/mcp"
    }
  }
}
```

### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "kashi": {
      "type": "http",
      "url": "https://kashi-mcp.vercel.app/mcp"
    }
  }
}
```

### Antigravity / Clientes que exigem `stdio` (`mcp-remote`)

```json
{
  "mcpServers": {
    "kashi": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://kashi-mcp.vercel.app/mcp"]
    }
  }
}
```

### Uso Local em Modo Demo (`--demo`)

Ideal para testar sem Supabase usando dados sintéticos em memória:

```bash
npm install
npm run build

# Via stdio (para clientes MCP locais)
node dist/index.js --demo

# Via stdio somente leitura
node dist/index.js --demo --read-only

# Via HTTP local em http://localhost:3001/mcp
node dist/index.js --demo --http
```

Configuração `stdio` em cliente local apontando para o repositório:

```json
{
  "mcpServers": {
    "kashi-demo": {
      "command": "node",
      "args": ["C:/dev/kashi-mcp/dist/index.js", "--demo"]
    }
  }
}
```

---

## Desenvolvimento

```bash
npm run dev:stdio   # Executa src/index.ts --demo via tsx
npm run dev:http    # Executa servidor HTTP local via tsx
npm run verify      # Typecheck + Vitest + Build (tsc)
```
