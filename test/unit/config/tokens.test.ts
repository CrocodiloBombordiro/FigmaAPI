import { describe, expect, it } from 'vitest';
import { maskToken, resolveToken, TokenError } from '../../../src/config/tokens.js';
import { EnvError } from '../../../src/config/env.js';

describe('resolveToken', () => {
  it('выбирает токен по имени из --token', () => {
    const selected = resolveToken({
      tokens: { рабочий: 'work-token', личный: 'personal-token' },
      defaultToken: 'рабочий',
      cliToken: 'личный',
    });
    expect(selected).toEqual({
      token: 'personal-token',
      account: 'личный',
      origin: 'config',
    });
  });

  it('использует defaultToken, если --token не задан', () => {
    const selected = resolveToken({
      tokens: { рабочий: 'work-token', личный: 'personal-token' },
      defaultToken: 'рабочий',
    });
    expect(selected.token).toBe('work-token');
    expect(selected.account).toBe('рабочий');
  });

  it('сам выбирает единственный токен из конфига', () => {
    const selected = resolveToken({ tokens: { только: 'one-token' } });
    expect(selected).toEqual({ token: 'one-token', account: 'только', origin: 'config' });
  });

  it('падает, если токенов несколько и аккаунт не выбран', () => {
    expect(() =>
      resolveToken({ tokens: { рабочий: 'work-token', личный: 'personal-token' } }),
    ).toThrow(TokenError);
    expect(() =>
      resolveToken({ tokens: { рабочий: 'work-token', личный: 'personal-token' } }),
    ).toThrow('рабочий, личный');
  });

  it('падает с перечнем доступных имён, если выбран неизвестный аккаунт', () => {
    expect(() =>
      resolveToken({
        tokens: { рабочий: 'work-token', личный: 'personal-token' },
        cliToken: 'гость',
      }),
    ).toThrow('Доступны: рабочий, личный');
  });

  it('использует FIGMA_ACCESS_TOKEN, если секции tokens нет', () => {
    const selected = resolveToken({ env: { FIGMA_ACCESS_TOKEN: 'env-token' } });
    expect(selected).toEqual({ token: 'env-token', origin: 'env' });
  });

  it('падает с EnvError, если токена нет нигде', () => {
    expect(() => resolveToken({ env: {} })).toThrow(EnvError);
  });

  it('не даёт выбрать --token, если секции tokens нет', () => {
    expect(() =>
      resolveToken({ cliToken: 'рабочий', env: { FIGMA_ACCESS_TOKEN: 'env-token' } }),
    ).toThrow(TokenError);
  });

  it('отклоняет пустые имена и токены', () => {
    expect(() => resolveToken({ tokens: { ' ': 'token' } })).toThrow(TokenError);
    expect(() => resolveToken({ tokens: { рабочий: '  ' } })).toThrow(TokenError);
    expect(() => resolveToken({ tokens: {}, env: {} })).toThrow(TokenError);
    expect(() => resolveToken({ cliToken: '  ' })).toThrow(TokenError);
  });
});

describe('maskToken', () => {
  it('скрывает токен и оставляет только последние 4 символа', () => {
    const masked = maskToken('figd_secret_value_abcd');
    expect(masked).toBe('••••••••••••••••abcd');
    expect(masked).not.toContain('secret');
  });

  it('не показывает короткие токены целиком', () => {
    expect(maskToken('short')).toBe('•••••');
  });
});
