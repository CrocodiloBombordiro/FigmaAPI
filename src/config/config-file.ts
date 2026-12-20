import { readFile } from 'node:fs/promises';
import { z } from 'zod';

// strictObject запрещает лишние поля (опечатки)
const sourceSchema = z.union([
  z.strictObject({ fileKey: z.string().min(1) }),
  z.strictObject({ url: z.url() }),
  z.strictObject({ libraryKey: z.string().min(1) }),
]);

const discoverySchema = z.strictObject({
  pageNames: z.array(z.string()).optional(),
  namePrefixes: z.array(z.string()).optional(),
});

const tokenSchema = z
  .string()
  .refine((value) => value.trim() !== '', 'Токен не должен быть пустым');
const tokenNameSchema = z
  .string()
  .refine((value) => value.trim() !== '', 'Имя токена не должно быть пустым');

// Все поля необязательны, чтобы конфиг мог быть частичным
export const partialConfigSchema = z
  .strictObject({
    source: sourceSchema.optional(),
    outputDir: z.string().min(1).optional(),
    discovery: discoverySchema.optional(),
    // Именованные токены Figma: имя аккаунта -> токен.
    tokens: z.record(tokenNameSchema, tokenSchema).optional(),
    // Имя токена из tokens, который используется по умолчанию.
    defaultToken: tokenNameSchema.optional(),
    naming: z
      .strictObject({
        transliteration: z.enum(['ru-latin', 'none']).optional(),
        preserveHierarchy: z.boolean().optional(),
        removeSegments: z.array(z.string().trim().min(1)).optional(),
        removeNumericSegments: z.boolean().optional(),
      })
      .optional(),
    filters: z
      .strictObject({ name: z.string().min(1).optional(), page: z.string().min(1).optional() })
      .optional(),
  })
  .superRefine((config, ctx) => {
    if (config.tokens !== undefined && Object.keys(config.tokens).length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['tokens'],
        message: 'Секция tokens не должна быть пустой',
      });
    }
    if (config.tokens !== undefined) {
      const names = Object.keys(config.tokens).map((name) => name.trim());
      const duplicate = names.find((name, index) => names.indexOf(name) !== index);
      if (duplicate !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['tokens'],
          message: `Имя токена ${duplicate} повторяется`,
        });
      }
    }
    if (config.defaultToken !== undefined && config.tokens === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['defaultToken'],
        message: 'defaultToken указан, но секция tokens отсутствует',
      });
    }
    if (
      config.defaultToken !== undefined &&
      config.tokens !== undefined &&
      !Object.keys(config.tokens)
        .map((name) => name.trim())
        .includes(config.defaultToken.trim())
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['defaultToken'],
        message: `Токен ${config.defaultToken} не найден в секции tokens`,
      });
    }
  });

export type PartialConfig = z.infer<typeof partialConfigSchema>;

export class ConfigFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigFileError';
  }
}

export async function readConfigFile(path: string): Promise<PartialConfig> {
  if (path.trim() === '') throw new ConfigFileError('Путь к конфигу не должен быть пустым');
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new ConfigFileError(`Не удалось прочитать конфиг: ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigFileError(`Конфиг ${path} не является валидным JSON`);
  }

  const result = partialConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new ConfigFileError(`Конфиг ${path} не прошёл валидацию: ${issues}`);
  }

  return result.data;
}
