# ADR-0009: Drizzle ORM и миграции drizzle-kit вместо dbmate

## Статус
Принято 2026-12-20 (D38). Заменяет в ADR-0008 пункт о dbmate; остальное в ADR-0008 действует.

## Контекст
Код целиком на TypeScript. Владелец решил работать с базой через Drizzle ORM. С dbmate схема жила бы в двух местах: в SQL-миграциях и в типах кода.

## Решение
- Drizzle ORM 0.45.4, драйвер postgres.js 4.3, оба — зависимости только `packages/core`. Схема — `packages/core/src/db/schema.ts`.
- `pnpm db:generate` (drizzle-kit 0.31) создаёт SQL-миграцию из схемы в `db/migrations`; файлы коммитятся и проходят squawk. Расширения (`vector`) — пустой миграцией `drizzle-kit generate --custom`, drizzle-kit их сам не создаёт.
- `pnpm db:migrate` применяет миграции своим скриптом (`packages/core/src/db/migrate.ts`): все новые файлы в одной транзакции, `lock_timeout` 5 с и `statement_timeout` 60 с на подключении. Поэтому в файлах тайм-аутов нет, и правила squawk о них выключены.
- Только вперёд: отката нет, ошибка исправляется новой миграцией. Изменения в production — «сначала расширить, потом сузить».
- Переименования drizzle-kit спрашивает интерактивно; их пишем вручную через `--custom`.
- Доступ к данным — только `createDb(url)` → `forGroup(groupId)` и `system` (D39); Biome запрещает драйвер, Drizzle и схему вне `packages/core/src/db/`.

## Рассмотренные варианты
- **dbmate + postgres.js без ORM** — простой SQL, но типы строк пишутся руками и расходятся со схемой.
- **Drizzle 1.0** — на 2026-12-20 только rc.6, не стабилен.
- **drizzle-kit migrate** — не задаёт тайм-ауты подключения.

## Последствия
- Плюсы: схема и типы в одном месте; запросы проверяет компилятор; SQL миграций виден в репозитории.
- Минусы: нет отката; переименования вручную; генерируемый SQL в верхнем регистре и с комментариями `statement-breakpoint`.

## Источники
- Пробный проект 2026-12-20: генерация и применение миграции, `vector(1024)`, генерируемый `tsvector('russian')`, `bigint` как `number`, `on conflict do nothing`, `cosineDistance`, полнотекстовый поиск.
- https://orm.drizzle.team/docs/migrations (прочитано 2026-12-20)
