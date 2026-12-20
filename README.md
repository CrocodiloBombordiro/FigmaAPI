# IconSync

CLI для синхронизации SVG-иконок из Figma с папкой проекта. Исходное ТЗ: [`task1-figma-final (1).docx`](<docs/source/task1-figma-final%20(1).docx>).

## Текущее состояние

Доступны `fetch`, `sync --dry-run` и обычный `sync`. `fetch` выводит список иконок и будущие пути. Dry-run читает локальные файлы и экспортирует SVG в память для отчёта. Обычный `sync` применяет рассчитанный план через Workspace и записывает JSON-отчёт в `.iconsync/logs/`.

```bash
npm run iconsync -- fetch --file-key KEY
npm run iconsync -- sync --file-key KEY --dry-run
npm run iconsync -- sync --file-key KEY
```

По умолчанию SVG сохраняются в `src/assets/icons`. Замените `REPLACE_WITH_FIGMA_FILE_KEY` в [примере конфига](config/iconsync.config.example.json) на ключ своего файла. Поддержаны также URL Figma, library key, фильтры имени и страницы, выбор `outputDir` и `--no-color` для отчёта sync. Удаления выполняются при полном успешном запуске без фильтров, выборки по узлу и ограничений `discovery`.

## Несколько аккаунтов Figma

В конфиге можно хранить несколько токенов и переключаться между аккаунтами:

```json
{
  "tokens": {
    "рабочий": "ВСТАВЬ_ТОКЕН_РАБОЧЕГО_АККАУНТА",
    "личный": "ВСТАВЬ_ТОКЕН_ЛИЧНОГО_АККАУНТА"
  },
  "defaultToken": "рабочий"
}
```

Токен выбирается по первому подходящему правилу: `--token <имя>` → `defaultToken` → единственный токен в секции `tokens` → `FIGMA_ACCESS_TOKEN` из `.env`. Если токенов несколько, а аккаунт не выбран, команда покажет доступные имена и завершится с кодом `2`.

```bash
npm run iconsync -- fetch --config iconsync.config.json --token личный
npm run iconsync -- tokens --config iconsync.config.json
```

Команда `tokens` показывает имена аккаунтов и маскирует секреты. Токены в конфиге — это секрет: храни их в `iconsync.config.local.json` (файл добавлен в `.gitignore`) или в переменных окружения. Старый способ с `.env` и `FIGMA_ACCESS_TOKEN` продолжает работать.

Коды завершения: `0` — успех, `1` — ошибка выполнения, частичный успех или конфликт, `2` — некорректные параметры, источник или конфиг. При ранней ошибке, например недоступном дереве Figma, Workspace не применяет план и лог не создаётся. Повторный запуск без изменений добавляет только игнорируемый Git отчёт.

Правила имён управляются секцией `naming`. По умолчанию удаляются сегмент `Icon` и числовые папки, кириллица транслитерируется, вложенные пути сохраняются. Например, `Icon/24/Navigation/Стрелка Влево` превращается в `navigation/strelka-vlevo.svg`. Если сегмент пути длиннее 255 байт, используется имя на основе ID узла. Укажите `preserveHierarchy: false` для плоских путей. При переходе со старой версии проверьте миграцию через dry-run: уже управляемые пути могут измениться.

```json
{
  "naming": {
    "transliteration": "ru-latin",
    "preserveHierarchy": true,
    "removeSegments": ["Icon"],
    "removeNumericSegments": true
  }
}
```

Подробности в [Spec T4](docs/specs/04-naming.md), [Spec T5–T8](docs/specs/05-08-review-fixes.md) и [Spec T10](docs/specs/10-sync-apply.md).

## Демо

[Запись терминала от 24 ноября 2026 года](docs/demo/iconsync.cast) показывает `fetch → dry-run → sync → повторный sync → частичный сбой → успешное удаление`. Демо использует фиктивные ответы Figma и временную рабочую папку.

```bash
asciinema play docs/demo/iconsync.cast
# Или заново выполнить сценарий без токена Figma
npm run build
node tooling/demo/run.mjs
```

## Use cases

В CLI две команды: `fetch` и `sync`. `--dry-run` — режим `sync`, а не третья команда.

| Сценарий                           | Команда                                                       | Что происходит                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Проверить, какие иконки найдены    | `iconsync fetch --file-key KEY`                               | Читает Figma, показывает node id, имя, страницу и будущий путь. Файлы не скачивает                                |
| Взять часть файла по ссылке        | `iconsync fetch --url "FIGMA_URL"`                            | Извлекает из ссылки file key и `node-id`, ищет иконки только внутри выбранного узла                               |
| Взять опубликованный library asset | `iconsync fetch --library-key KEY`                            | Определяет component/component set, получает его file key и node id                                               |
| Посмотреть полный diff             | `iconsync sync --file-key KEY --dry-run`                      | Экспортирует SVG в память, сравнивает с локальными файлами, показывает add/change/delete/conflict. Диск не меняет |
| Синхронизировать всё               | `iconsync sync --file-key KEY`                                | Выполняет тот же план: записывает новые/изменённые SVG, удаляет устаревшие управляемые файлы, пишет отчёт         |
| Синхронизировать по имени          | `iconsync sync --file-key KEY --filter-name arrow`            | Меняет только иконки, попавшие в фильтр                                                                           |
| Синхронизировать страницу          | `iconsync sync --file-key KEY --filter-page Icons`            | Меняет только выбранную страницу                                                                                  |
| Выбрать папку                      | `iconsync sync --file-key KEY --output-dir src/icons`         | Сохраняет результат в указанную папку                                                                             |
| Работать через конфиг              | `iconsync sync --config iconsync.config.json`                 | Берёт source, output и правила из файла                                                                           |
| Выбрать аккаунт Figma              | `iconsync sync --config iconsync.config.json --token рабочий` | Берёт токен с указанным именем из секции `tokens`                                                                 |
| Посмотреть сохранённые аккаунты    | `iconsync tokens --config iconsync.config.json`               | Показывает имена токенов и скрывает их значения                                                                   |

Отдельный `validate` можно добавить позже. Для требований ТЗ он не нужен: проверка источника и правил уже покрывается `fetch`.

За один запуск передаётся ровно один источник: `--file-key`, `--url` или `--library-key`. В конфиге используются те же три варианта.

## Стек

- Node.js 24 LTS, TypeScript strict, ESM, npm.
- Commander — CLI, Zod — валидация конфига и ответов Figma.
- Встроенные `fetch`, `fs/promises`, `crypto`.
- Vitest, ESLint, Prettier, GitHub Actions.
- `iconsync.config.json` — настройки и, при необходимости, именованные токены; `.env` — секреты.

`.env` **используем** и добавляем в `.gitignore`. В нём лежит `FIGMA_ACCESS_TOKEN`. Отдельный пакет `dotenv` не обязателен: Node 24 умеет загрузить файл сам. Если команде привычнее `dotenv`, его можно добавить без изменения архитектуры.

## Запуск проекта

Локально:

```bash
npm ci
cp .env.example .env
npm run check
npm run iconsync -- --help
```

Через Docker, без локальной установки Node.js:

```bash
cp .env.example .env
docker compose --env-file .env -f infra/docker/compose.yaml build
docker compose --env-file .env -f infra/docker/compose.yaml run --rm iconsync --help
```

Репозиторий примонтирован в `/workspace`, поэтому команда `sync` запишет SVG и manifest на локальный диск разработчика. Если UID/GID пользователя отличаются от `1000`, их нужно изменить в `.env`.

## Где хранится состояние и почему без БД

Это локальный CLI, а не сервер:

```text
Figma                 — источник актуальных иконок
iconsync.config.json  — настройки
.env                   — токен
*.svg                  — результат
.iconsync/manifest.json — список созданных файлов и их hash
```

Manifest нужен, чтобы понимать, какие SVG принадлежат утилите, что изменилось и что можно удалить. БД не даёт пользы, пока нет пользователей, сервера, истории запусков и сложных запросов.

SVG и manifest коммитим в Git. Поэтому Git хранит историю и служит бэкапом, а Figma остаётся исходным источником. Требование «повторный запуск не создаёт Git diff» означает: если в Figma ничего не изменилось, утилита не должна перезаписывать те же файлы.

Варианты:

- **JSON manifest — рекомендую:** просто, читаемо, можно коммитить, достаточно для 500 иконок.
- SQLite: имеет смысл, если нужна история запусков или десятки тысяч записей.
- PostgreSQL: нужен только при появлении общего сервера и нескольких пользователей.

## Примерная архитектура

Это примерная архитектура, которую тимлид хотел бы видеть. Её смысл — разделить слои ответственности между модулями. Конкретные классы, функции и внутренние файлы разработчики определяют при реализации, сохраняя это разделение.

```text
bin/
└── iconsync.js          # исполняемый файл CLI
config/                  # пример пользовательского конфига
docs/                    # backlog, workflow, Spec, ADR и исходное ТЗ
infra/docker/            # Dockerfile и Compose
tooling/                 # TypeScript, ESLint и Prettier
src/
├── cli/                 # команды, аргументы, вывод и exit code
├── application/         # сценарии fetch и sync, orchestration
├── core/                # discovery, naming, фильтры, SyncPlan
├── ports/               # интерфейсы FigmaGateway и Workspace
├── adapters/
│   ├── figma/           # REST API, source resolver, batch, retry
│   ├── workspace/       # SVG, manifest и безопасные операции
│   └── reporting/       # console и JSON-лог
├── config/              # чтение и валидация config/.env
└── composition-root.ts  # сборка зависимостей
test/
├── unit/
├── integration/
└── fixtures/
```

Поток остаётся pipeline, но реализуется в гибридном стиле:

- `application` координирует сценарий и работает через интерфейсы из `ports`;
- `core` содержит чистые правила без HTTP и файловой системы;
- `adapters` подключают Figma, локальные файлы и способы отчётности;
- классы удобны для use cases и adapters, а вычисления в `core` могут оставаться обычными функциями.

### Контракты между модулями

- Модули взаимодействуют через публичные интерфейсы и именованные DTO, чтобы для использования модуля не требовалось читать его реализацию.
- DTO описывают понятные `readonly`-поля. Допустим `ReadonlyArray<IconDto>`, но не `any`, неименованные tuples и массивы с неизвестной структурой.
- Сырой ответ Figma остаётся внутри adapter: внешние данные валидируются Zod и преобразуются во внутренние DTO.
- Публичный контракт экспортируется через точку входа модуля; импорт внутренних файлов другого модуля запрещён.
- Зависимости передаются через интерфейсы, а fake для тестов реализуют тот же контракт.
- DTO обычно остаются TypeScript `type`/`interface`; классы без поведения не обязательны, чистые вычисления могут быть функциями.
- Контракт в задаче ориентировочный: разработчик может уточнить его в Spec или PR, если критерии сохраняются и зависимые модули обновлены.

Утилита живёт внутри репозитория проекта. Один запуск работает с одним разрешённым Figma-файлом или его поддеревом.

В официальном API нет отдельного `library_key`. Мы трактуем термин из ТЗ как key опубликованного `COMPONENT` или `COMPONENT_SET`:

```text
GET /v1/components/:key       ┐
GET /v1/component_sets/:key   ┴─> file_key + node_id
```

Для component set экспортируются дочерние варианты `COMPONENT`, а не общая рамка набора.

Поток данных:

```mermaid
flowchart LR
  CLI["CLI / config"] --> Fetch["Fetch / discovery / naming"]
  Figma["Figma tree gateway"] --> Fetch
  Fetch --> Export["Batch SVG export + SHA-256"]
  Export --> Plan["SyncPlan"]
  Snapshot["Workspace snapshot"] --> Plan
  Plan --> Preview["dry-run: консоль"]
  Plan --> Apply["sync: Workspace.apply"]
  Apply --> Report["Консоль + JSON-отчёт"]
```

Например, узел Figma `{"id":"1:1","name":"Icon/Star","type":"COMPONENT"}` из страницы `Icons` после discovery и naming даёт `{"nodeId":"1:1","name":"Icon/Star","pageName":"Icons","fileName":"star.svg","relativePath":"star.svg"}`. Полный ответ есть в [тестовой фикстуре](test/fixtures/figma-file.json).

Правило частичного успеха:

- если не загрузилось дерево Figma — ничего не меняем;
- если не экспортировались отдельные иконки — сохраняем остальные;
- старые версии проблемных иконок оставляем;
- удаления в частично успешном запуске не выполняем;
- команда возвращает code `1`, печатает ошибки и пишет JSON-лог в игнорируемую Git папку `.iconsync/logs/`.

## Критерии готовности

- [x] `fetch`, `sync` и `sync --dry-run` работают из терминала.
- [x] Источник принимается как file key, Figma URL или key опубликованного library asset.
- [x] Правила naming из T4, включая транслитерацию и настройку иерархии.
- [x] `dry-run` не меняет файловую систему.
- [x] Повторный запуск без изменений не создаёт diff.
- [x] Удаляются только файлы из `.iconsync/manifest.json`.
- [x] Коллизии отображаются и ничего не перезаписывают молча.
- [x] Частичный export сохраняет успешные SVG, но не удаляет файлы и возвращает code `1`.
- [x] Отчёт содержит new/changed/deleted/conflicts/errors.
- [x] Консоль выделяет новые, изменённые и удалённые иконки цветом.
- [x] Фильтры имени и страницы не затрагивают остальное.
- [x] Токен не попадает в Git и логи.
- [x] Ошибки возвращают code `1` или `2`.
- [x] Есть unit-тесты, пример конфига, MIT License и демо.
- [ ] Публичный доступ к GitHub для сдачи.

## Документация Figma

[File endpoints](https://developers.figma.com/docs/rest-api/file-endpoints/), [component endpoints](https://developers.figma.com/docs/rest-api/component-endpoints/), [component types](https://developers.figma.com/docs/rest-api/component-types/), [scopes](https://developers.figma.com/docs/rest-api/scopes/), [rate limits](https://developers.figma.com/docs/rest-api/rate-limits/).
