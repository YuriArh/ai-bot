# ADR-0013: Пакеты domain, db, env и typescript-config вместо packages/core

## Статус
Принято 2026-12-20 (D43). Дополняет ADR-0012 (Turborepo). Правило D39 (`forGroup`, запрет импорта базы вне её кода) остаётся, меняются только пути.

## Контекст
`packages/core` держал три разные вещи: конфиг env, домен приёма и доступ к базе. Границу «домен не знает о базе» держало только правило Biome. Владелец попросил разделить `core` по принятому в монорепозиториях Turborepo порядку: пакет на роль, общий tsconfig — отдельным пакетом.

## Решение
| Пакет | Что | Зависит от |
|---|---|---|
| `@ai-chat/typescript-config` | `base.json` (был корневой `tsconfig.base.json`) | — |
| `@ai-chat/env` | `loadConfig` | zod |
| `@ai-chat/domain` | типы id, разбор обновлений, `normalize`, жизненный цикл, `ingestUpdate` и интерфейсы хранилища; папка на контекст; `./testing` — поддельные обновления | zod |
| `@ai-chat/db` | схема, `createDb` (`forGroup`, `system`), мигратор, `drizzle.config.ts`, `migrations/` (были в корневом `db/migrations`), `./testing` — тестовые базы | domain, env, drizzle-orm, postgres |

- Домен один пакет с папками по контекстам (ingest, затем labeling и answering), а не пакет на контекст: при одном контексте отдельные пакеты и общее ядро для id — лишние.
- Зависимость направлена внутрь и проверяется структурой: у `domain` нет зависимостей на базу, у сервера нет `drizzle-orm` и `postgres`, `@ai-chat/db` отдаёт только `createDb` и типы. Правило Biome `noRestrictedImports` и `boundary.test.ts` остаются второй проверкой.
- Миграции и правила SQL (`AGENTS.md`) живут в `packages/db`; squawk в lefthook смотрит `packages/db/migrations`. Уже применённые миграции не меняются: drizzle сверяет их по журналу, а не по пути.

## Последствия
- Плюсы: граница слоёв видна в `package.json`; turbo кэширует и запускает пакеты отдельно; в фазе 2 новые контексты ложатся в `domain`, их хранилища — в `db`.
- Минусы: больше `package.json` и `tsconfig.json`; ссылки на `packages/core` в принятых ADR и в плане шага 2 остаются историей и описывают структуру до этого решения.
