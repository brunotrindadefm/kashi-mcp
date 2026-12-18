import type {
  Category,
  ClassificationMatch,
  ClassificationRule,
  TransactionType,
} from './types.js';

/**
 * Normalizes text by lowercasing, stripping accents, and trimming extra spaces.
 */
export function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts a clean merchant or PIX identifier from a transaction description
 * so that user category selections can be remembered for future notifications.
 */
export function extractMerchantKey(description: string): string {
  const withoutSlashDates = description.replace(/\b\d{2}\/\d{2}\b/g, ' ');
  const normalized = normalizeText(withoutSlashDates);
  const cleaned = normalized
    .replace(
      /^(estorno|pix enviado|pix recebido|compra cartao|debito automatico|pagamento|ted|doc)\s*/g,
      ''
    )
    .replace(/\b(parcela(?:\s*\d+\s*\d*)?|agendado)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return normalizeText(description);
  const tokens = cleaned.split(' ').filter((token) => token.length >= 2);
  return tokens.slice(0, 3).join(' ') || cleaned;
}

/**
 * Built-in default redirect keywords mapped to default category names.
 * User-created/learned rules always take precedence over this dictionary.
 */
export const BUILTIN_KEYWORD_MAP: Record<string, string[]> = {
  Comida: [
    '99food',
    '99 food',
    'uber eats',
    'ubereats',
    'ifood',
    'rappi',
    'keeta',
    'ze delivery',
    'aiqfome',
    'burger king',
    'burger',
    'mcdonalds',
    'mc donalds',
    'bk ',
    'kfc',
    'popeyes',
    'subway',
    'habibs',
    'madero',
    'jeronimo',
    'coco bambu',
    'spoleto',
    'giraffas',
    'bobs',
    'dominos',
    'pizza hut',
    'cacau show',
    'kopenhagen',
    'bacio di latte',
    'restaurante',
    'padaria',
    'panificadora',
    'pao ',
    'lanchonete',
    'hamburgueria',
    'cafeteria',
    'cafe',
    'starbucks',
    'sushi',
    'temakeria',
    'pizzaria',
    'pizza',
    'outback',
    'comida',
    'almoco',
    'jantar',
    'confeitaria',
    'doceria',
    'churrascaria',
    'bistro',
    'sorveteria',
    'acai',
    'marmita',
    'marmitaria',
    'pastelaria',
    'esfiharia',
    'rotisseria',
    'cantina',
  ],
  Mercado: [
    'supernosso',
    'super nosso',
    'supermercados bh',
    'supermercado bh',
    'verdemar',
    'epa supermercado',
    'epa ',
    'mart minas',
    'apoio mineiro',
    'villefort',
    'supermercado',
    'mercado',
    'carrefour',
    'pao de acucar',
    'minuto pao',
    'assai',
    'atacadao',
    'sams club',
    'sam s club',
    'hortifruti',
    'sacolao',
    'acougue',
    'oba ',
    'st marche',
    'angeloni',
    'guanabara',
    'mundial',
    'prezunic',
    'zona sul',
    'bistek',
    'condor',
    'muffato',
    'festval',
    'sonda',
    'hirota',
    'savegnago',
    'tenda atacado',
    'roldao',
    'mateus',
    'nordestao',
    'extrabom',
    'extra ',
    'supermercado dia',
    'dia brasil',
    'zaffari',
    'hipermercado',
    'minimercado',
    'mercearia',
    'emporio',
    'armazem',
    'atacarejo',
    'fort atacadista',
    'bretas',
    'comper',
    'nagumo',
    'shibata',
    'makro',
  ],
  Transporte: [
    'uber',
    '99app',
    '99pop',
    '99 pop',
    '99taxi',
    '99*',
    'cabify',
    'indrive',
    'buser',
    'clickbus',
    'flixbus',
    'blablacar',
    'localiza',
    'movida',
    'unidas',
    'posto',
    'shell',
    'shellbox',
    'ipiranga',
    'abastece ai',
    'petrobras',
    'br mania',
    'combustivel',
    'gasolina',
    'etanol',
    'estacionamento',
    'estapar',
    'sem parar',
    'veloe',
    'conectcar',
    'pedagio',
    'metro',
    'bilhete unico',
    'bhbus',
    'riocard',
    'onibus',
    'rodoviaria',
    'seguro auto',
    'porto seguro',
    'oficina',
    'borracharia',
    'lavajato',
    'lava jato',
    'ipva',
    'detran',
    'licenciamento',
  ],
  Moradia: [
    'aluguel',
    'quintoandar',
    'quinto andar',
    'condominio',
    'iptu',
    'energia',
    'conta de luz',
    'enel',
    'cpfl',
    'cemig',
    'copel',
    'celesc',
    'equatorial',
    'neoenergia',
    'energisa',
    'light',
    'agua',
    'sabesp',
    'copasa',
    'sanepar',
    'cedae',
    'comgas',
    'ultragaz',
    'supergasbras',
    'internet',
    'vivo fibra',
    'claro',
    'oi fibra',
    'tim live',
    'starlink',
    'reforma',
    'leroy merlin',
    'telhanorte',
    'madeiramadeira',
    'tok stok',
    'mobly',
    'camicado',
  ],
  Assinaturas: [
    'netflix',
    'spotify',
    'amazon prime',
    'prime video',
    'disney',
    'hbo',
    'max',
    'globoplay',
    'paramount',
    'crunchyroll',
    'deezer',
    'tidal',
    'apple',
    'icloud',
    'google one',
    'google play',
    'youtube',
    'meli mais',
    'chatgpt',
    'openai',
    'claude',
    'anthropic',
    'cursor',
    'github',
    'notion',
    'figma',
    'adobe',
    'canva',
    'microsoft 365',
    'office 365',
    'dropbox',
    'assinatura',
    'xbox',
    'game pass',
    'playstation',
    'psn',
    'nintendo',
    'steam',
    'audible',
    'duolingo',
    'strava',
  ],
  Saúde: [
    'droga',
    'drogaria',
    'drogaria araujo',
    'araujo',
    'farmacia',
    'raia',
    'drogasil',
    'pacheco',
    'drogaria sao paulo',
    'pague menos',
    'panvel',
    'nissei',
    'venancio',
    'ultrafarma',
    'unimed',
    'amil',
    'hapvida',
    'notredame',
    'intermedica',
    'bradesco saude',
    'sulamerica',
    'plano de saude',
    'consulta',
    'medico',
    'clinica',
    'dentista',
    'odonto',
    'hospital',
    'laboratorio',
    'hermes pardini',
    'fleury',
    'lavoisier',
    'exame',
    'psicologo',
    'terapia',
    'fisioterapia',
    'academia',
    'smart fit',
    'smartfit',
    'bluefit',
    'bodytech',
    'pratique',
    'gympass',
    'wellhub',
    'totalpass',
  ],
  Lazer: [
    'cinema',
    'cinemark',
    'kinoplex',
    'cinepolis',
    'ingresso',
    'sympla',
    'eventim',
    'ticketmaster',
    'show',
    'teatro',
    'bar ',
    'boteco',
    'choperia',
    'cervejaria',
    'pub',
    'balada',
    'viagem',
    'hotel',
    'pousada',
    'airbnb',
    'booking',
    'decolar',
    'latam',
    'azul',
    'gol',
    'parque',
    'festa',
    'livraria',
    'leitura',
  ],
  Compras: [
    'amazon',
    'mercado livre',
    'mercadolivre',
    'mercado pago',
    'mercadopago',
    'shopee',
    'shein',
    'temu',
    'aliexpress',
    'magalu',
    'magazine luiza',
    'casas bahia',
    'ponto frio',
    'fast shop',
    'kabum',
    'pichau',
    'terabyte',
    'renner',
    'zara',
    'riachuelo',
    'c&a',
    'hering',
    'youcom',
    'nike',
    'adidas',
    'centauro',
    'netshoes',
    'decathlon',
    'dafiti',
    'sephora',
    'boticario',
    'natura',
    'shopping',
    'americanas',
    'kalunga',
    'petz',
    'cobasi',
    'petlove',
  ],
  Entradas: [
    'salario',
    'pagamento mensal',
    'folha',
    'holerite',
    'adiantamento',
    'decimo terceiro',
    'ferias',
    'plr',
    'recarga',
    'beneficio',
    'vale alimentacao',
    'vale refeicao',
    'freelance',
    'freela',
    'pix recebido',
    'dividendo',
    'jcp',
    'rendimento',
    'resgate',
    'cashback',
    'comissao',
    'bonus',
    'reembolso',
  ],
};

/**
 * Synonyms for default category names so built-in redirects still resolve
 * even if the user renamed a default category (e.g. "Mercado" -> "Supermercado").
 */
export const CATEGORY_NAME_ALIASES: Record<string, string[]> = {
  comida: ['comida', 'alimentacao', 'restaurante', 'restaurantes', 'delivery', 'refeicao'],
  mercado: ['mercado', 'supermercado', 'supermercados', 'feira', 'mantimentos'],
  transporte: ['transporte', 'mobilidade', 'carro', 'combustivel', 'uber'],
  moradia: ['moradia', 'casa', 'habitacao', 'contas', 'contas de casa'],
  assinaturas: ['assinaturas', 'assinatura', 'streaming', 'servicos', 'apps'],
  saude: ['saude', 'farmacia', 'bem estar', 'academia'],
  lazer: ['lazer', 'entretenimento', 'viagem', 'viagens', 'diversao'],
  compras: ['compras', 'shopping', 'vestuario', 'roupas', 'loja'],
  entradas: ['entradas', 'receitas', 'renda', 'salario', 'ganhos'],
};

function findCategoryForBuiltinGroup(
  targetCategoryName: string,
  categories: Category[]
): Category | undefined {
  const normalizedTarget = normalizeText(targetCategoryName);
  const exact = categories.find((c) => normalizeText(c.name) === normalizedTarget);
  if (exact) return exact;

  const aliases = CATEGORY_NAME_ALIASES[normalizedTarget];
  if (!aliases) return undefined;

  return categories.find((c) => aliases.includes(normalizeText(c.name)));
}

interface CompiledKeywordEntry {
  rawKeyword: string;
  normalizedKw: string;
  endsWithStar: boolean;
  isShort: boolean;
  hasStar: boolean;
  regex?: RegExp;
  noStarRegex?: RegExp;
}

interface CompiledBuiltinGroup {
  categoryName: string;
  entries: CompiledKeywordEntry[];
}

const COMPILED_BUILTIN_GROUPS: CompiledBuiltinGroup[] = Object.entries(
  BUILTIN_KEYWORD_MAP
).map(([categoryName, keywords]) => {
  const entries: CompiledKeywordEntry[] = [];
  for (const kw of keywords) {
    const normalizedKw = normalizeText(kw);
    if (!normalizedKw) continue;

    const endsWithStar = normalizedKw.endsWith('*');
    const isShort = !endsWithStar && normalizedKw.length <= 3;
    const hasStar = normalizedKw.includes('*');
    const escaped = normalizedKw.replace(/\*/g, '\\*');

    let regex: RegExp | undefined;
    let noStarRegex: RegExp | undefined;
    if (endsWithStar) {
      regex = new RegExp(`(?:^|\\s)${escaped}`);
    } else if (isShort) {
      regex = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`);
      if (!hasStar) {
        noStarRegex = new RegExp(`(?:^|\\s)${normalizedKw}(?:$|\\s)`);
      }
    }

    entries.push({
      rawKeyword: kw.trim(),
      normalizedKw,
      endsWithStar,
      isShort,
      hasStar,
      regex,
      noStarRegex,
    });
  }
  return { categoryName, entries };
});

/**
 * Predicts the best category for a transaction description using:
 * 1. User's learned merchant/PIX memory rules (highest priority)
 * 2. Built-in keyword dictionary mapped to user's categories
 * 3. Direct match on custom category names
 * 4. Type-appropriate fallback ("Outros" or first compatible category)
 */
export function classifyTransaction(
  description: string,
  type: TransactionType,
  categories: Category[],
  userRules: ClassificationRule[] = []
): ClassificationMatch {
  const normalizedDesc = normalizeText(description);
  const normalizedDescNoStar = normalizedDesc
    .replace(/\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const merchantKey = extractMerchantKey(description);

  const compatibleCategories = categories.filter(
    (c) => c.type === type || c.type === 'both'
  );
  const pool = compatibleCategories.length > 0 ? compatibleCategories : categories;
  const fallbackCategory =
    pool.find((c) => normalizeText(c.name) === 'outros') ??
    pool[0] ??
    categories[0];

  if (!normalizedDesc) {
    return {
      categoryId: fallbackCategory?.id ?? '',
      categoryName: fallbackCategory?.name ?? 'Outros',
      confidence: 0.2,
      reason: 'fallback',
    };
  }

  // 1. User's learned merchant/PIX memory rules
  const sortedRules = [...userRules].sort((a, b) => b.hitCount - a.hitCount);
  for (const rule of sortedRules) {
    const normalizedRuleKey = normalizeText(rule.keyword);
    const normalizedRuleNoStar = normalizedRuleKey
      .replace(/\*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      normalizedRuleKey.length >= 2 &&
      (normalizedDesc.includes(normalizedRuleKey) ||
        (normalizedRuleNoStar.length >= 2 &&
          normalizedDescNoStar.includes(normalizedRuleNoStar)) ||
        merchantKey === normalizedRuleKey)
    ) {
      const matchedCat = categories.find((c) => c.id === rule.categoryId);
      if (matchedCat) {
        return {
          categoryId: matchedCat.id,
          categoryName: matchedCat.name,
          confidence: 0.98,
          reason: 'memory',
          matchedKeyword: rule.keyword,
        };
      }
    }
  }

  // 2. Built-in keyword dictionary (prefer the most specific / longest matching keyword)
  let bestKeywordMatch:
    | { category: Category; keyword: string; length: number }
    | null = null;

  for (const group of COMPILED_BUILTIN_GROUPS) {
    const category = findCategoryForBuiltinGroup(group.categoryName, categories);
    if (!category) continue;
    // Don't assign an expense-only category to a normal income unless it's a refund
    if (
      type === 'income' &&
      category.type === 'expense' &&
      !normalizedDesc.startsWith('estorno')
    ) {
      continue;
    }

    for (const entry of group.entries) {
      const { normalizedKw } = entry;

      const isMatched = entry.endsWithStar
        ? entry.regex!.test(normalizedDesc)
        : entry.isShort
          ? entry.regex!.test(normalizedDesc) ||
            (entry.noStarRegex !== undefined &&
              entry.noStarRegex.test(normalizedDescNoStar))
          : normalizedDesc.includes(normalizedKw) ||
            (!entry.hasStar && normalizedDescNoStar.includes(normalizedKw));

      if (
        isMatched &&
        (!bestKeywordMatch || normalizedKw.length > bestKeywordMatch.length)
      ) {
        bestKeywordMatch = {
          category,
          keyword: entry.rawKeyword,
          length: normalizedKw.length,
        };
      }
    }
  }

  if (bestKeywordMatch) {
    return {
      categoryId: bestKeywordMatch.category.id,
      categoryName: bestKeywordMatch.category.name,
      confidence: 0.92,
      reason: 'keyword',
      matchedKeyword: bestKeywordMatch.keyword,
    };
  }

  // 3. Direct custom category name match
  for (const category of pool) {
    const normCatName = normalizeText(category.name);
    if (normCatName.length >= 3 && normalizedDesc.includes(normCatName)) {
      return {
        categoryId: category.id,
        categoryName: category.name,
        confidence: 0.85,
        reason: 'keyword',
        matchedKeyword: category.name,
      };
    }
  }

  // 4. Fallback
  return {
    categoryId: fallbackCategory?.id ?? '',
    categoryName: fallbackCategory?.name ?? 'Outros',
    confidence: 0.35,
    reason: 'fallback',
  };
}
