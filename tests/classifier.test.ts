import { describe, expect, it } from 'vitest';
import { DEFAULT_CATEGORIES } from '../src/domain/defaultCategories.js';
import {
  classifyTransaction,
  extractMerchantKey,
  normalizeText,
} from '../src/domain/classifier.js';
import type { Category, ClassificationRule } from '../src/domain/types.js';

describe('domain/classifier', () => {
  it('normalizes accents, case, punctuation, and extra whitespace while preserving asterisk', () => {
    expect(normalizeText('  PIX Enviado - São Paulo Pão & Café! ')).toBe(
      'pix enviado sao paulo pao cafe'
    );
    expect(normalizeText('IFOOD *BURGER KING')).toBe('ifood *burger king');
  });

  it('extracts clean merchant keys from bank descriptions', () => {
    expect(extractMerchantKey('PIX Enviado - Padaria Pao Dourado')).toBe(
      'padaria pao dourado'
    );
    expect(extractMerchantKey('Estorno - IFOOD *BURGER KING')).toBe(
      'ifood *burger king'
    );
    expect(extractMerchantKey('Compra Cartao Supernosso Savassi Parcela 02/06')).toBe(
      'supernosso savassi'
    );
    expect(extractMerchantKey('Padaria Central 15/03')).toBe('padaria central');
    expect(extractMerchantKey('Droga Raia Filial 12')).toBe('droga raia filial');
  });

  it('classifies built-in Brazilian merchants accurately across categories', () => {
    expect(
      classifyTransaction('iFood *Burger King Delivery', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Comida');
    expect(
      classifyTransaction('99*FOOD BELO HORIZONTE', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Comida');
    expect(
      classifyTransaction('UBER *EATS SAO PAULO', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Comida');
    expect(
      classifyTransaction('SUPERNOSSO SAVASSI', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Mercado');
    expect(
      classifyTransaction('99*CORRIDA BH', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Transporte');
    expect(
      classifyTransaction('Vivo Fibra Residencial', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Moradia');
    expect(
      classifyTransaction('Amazon Prime Mensal', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Assinaturas');
    expect(
      classifyTransaction('DROGARIA ARAUJO FILIAL 08', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Saúde');
    expect(
      classifyTransaction('Cinemark Patio Savassi', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Lazer');
    expect(
      classifyTransaction('Mercado Livre Pedido', 'expense', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Compras');
    expect(
      classifyTransaction('Recarga iFood Benefícios', 'income', DEFAULT_CATEGORIES)
        .categoryName
    ).toBe('Entradas');
  });

  it('prioritizes learned memory rules ordered by hitCount', () => {
    const rules: ClassificationRule[] = [
      {
        id: 'r1',
        keyword: 'padaria',
        categoryId: 'cat-food',
        hitCount: 1,
        updatedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        id: 'r2',
        keyword: 'padaria central',
        categoryId: 'cat-leisure',
        hitCount: 5,
        updatedAt: '2026-03-02T00:00:00.000Z',
      },
    ];

    const match = classifyTransaction(
      'Padaria Central BH',
      'expense',
      DEFAULT_CATEGORIES,
      rules
    );
    expect(match.categoryId).toBe('cat-leisure');
    expect(match.reason).toBe('memory');
    expect(match.confidence).toBe(0.98);
  });

  it('respects income category guard unless description is an estorno', () => {
    const normalIncome = classifyTransaction(
      'Transferência Uber',
      'income',
      DEFAULT_CATEGORIES
    );
    expect(normalIncome.categoryName).toBe('Outros');

    const refundIncome = classifyTransaction(
      'Estorno - iFood *Burger King',
      'income',
      DEFAULT_CATEGORIES
    );
    expect(refundIncome.categoryName).toBe('Comida');
  });

  it('resolves renamed default categories via aliases and matches custom categories', () => {
    const renamed: Category[] = DEFAULT_CATEGORIES.map((c) => {
      if (c.name === 'Mercado') return { ...c, name: 'Supermercado' };
      if (c.name === 'Comida') return { ...c, name: 'Alimentação' };
      return c;
    });
    const custom: Category[] = [
      ...renamed,
      {
        id: 'cat-petshop',
        name: 'Petshop',
        type: 'expense',
        color: '#22c58b',
        icon: 'Tag',
      },
    ];

    expect(
      classifyTransaction('SUPERNOSSO SAVASSI', 'expense', custom).categoryName
    ).toBe('Supermercado');
    expect(
      classifyTransaction('99Food Pedido', 'expense', custom).categoryName
    ).toBe('Alimentação');

    const customMatch = classifyTransaction(
      'Banho e Tosa Petshop Amigo',
      'expense',
      custom
    );
    expect(customMatch.categoryId).toBe('cat-petshop');
    expect(customMatch.confidence).toBe(0.85);
  });

  it('falls back to Outros for unknown or empty descriptions', () => {
    const emptyMatch = classifyTransaction('   ', 'expense', DEFAULT_CATEGORIES);
    expect(emptyMatch.reason).toBe('fallback');
    expect(emptyMatch.confidence).toBe(0.2);

    const unknownMatch = classifyTransaction(
      'Estabelecimento Desconhecido 9988',
      'expense',
      DEFAULT_CATEGORIES
    );
    expect(unknownMatch.reason).toBe('fallback');
    expect(unknownMatch.categoryName).toBe('Outros');
    expect(unknownMatch.confidence).toBe(0.35);
  });
});
