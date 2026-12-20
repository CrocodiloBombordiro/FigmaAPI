import { readFigmaAccessToken } from './env.js';

export class TokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenError';
  }
}

export interface TokenSelection {
  /** Сам токен. Его нельзя выводить в консоль или отчёты. */
  readonly token: string;
  /** Имя аккаунта из секции tokens, если токен взят из конфига. */
  readonly account?: string;
  readonly origin: 'config' | 'env';
}

export interface ResolveTokenOptions {
  readonly tokens?: Readonly<Record<string, string>>;
  readonly defaultToken?: string;
  readonly cliToken?: string;
  readonly env?: NodeJS.ProcessEnv;
}

function normalizeTokens(tokens: Readonly<Record<string, string>>): Map<string, string> {
  const result = new Map<string, string>();
  for (const [rawName, rawToken] of Object.entries(tokens)) {
    const name = rawName.trim();
    const token = rawToken.trim();
    if (name === '') throw new TokenError('Имя токена в секции tokens не должно быть пустым');
    if (token === '') throw new TokenError(`Токен «${name}» не должен быть пустым`);
    if (result.has(name)) throw new TokenError(`Имя токена «${name}» повторяется`);
    result.set(name, token);
  }
  return result;
}

function availableNames(names: readonly string[]): string {
  return names.length > 0 ? names.join(', ') : 'нет';
}

/**
 * Выбирает токен Figma по правилам:
 * --token > defaultToken > единственный токен в конфиге > FIGMA_ACCESS_TOKEN.
 */
export function resolveToken(options: ResolveTokenOptions): TokenSelection {
  const env = options.env ?? process.env;
  const tokens = options.tokens === undefined ? undefined : normalizeTokens(options.tokens);

  if (tokens?.size === 0) {
    throw new TokenError('Секция tokens в конфиге не должна быть пустой');
  }

  const cliName = options.cliToken?.trim();
  if (options.cliToken?.trim() === '') {
    throw new TokenError('Имя токена в --token не должно быть пустым');
  }

  if (tokens === undefined) {
    if (cliName !== undefined) {
      throw new TokenError(
        `В конфиге нет секции tokens, поэтому выбрать токен «${cliName}» нельзя. Добавь секцию tokens в конфиг.`,
      );
    }
    if (options.defaultToken !== undefined) {
      throw new TokenError('В конфиге указан defaultToken, но нет секции tokens');
    }
    return { token: readFigmaAccessToken(env), origin: 'env' };
  }

  const names = [...tokens.keys()];
  const selectedName = cliName ?? options.defaultToken?.trim();

  if (selectedName !== undefined) {
    const token = tokens.get(selectedName);
    if (token === undefined) {
      throw new TokenError(
        `Токен «${selectedName}» не найден в конфиге. Доступны: ${availableNames(names)}.`,
      );
    }
    return { token, account: selectedName, origin: 'config' };
  }

  if (tokens.size === 1) {
    for (const [name, token] of tokens) return { token, account: name, origin: 'config' };
  }

  throw new TokenError(
    `В конфиге несколько токенов: ${availableNames(names)}. Укажи --token <имя> или defaultToken в конфиге.`,
  );
}

/** Скрывает секрет: показывает только последние 4 символа. */
export function maskToken(token: string): string {
  const value = token.trim();
  if (value.length <= 8) return '•'.repeat(value.length);
  return `${'•'.repeat(16)}${value.slice(-4)}`;
}
