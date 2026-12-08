# D1 Console — миграция для верификации регистрации

Панель: **Cloudflare Dashboard → Workers & Pages → D1 SQL Database → `2020mods-forum` → вкладка Console**.
Консоль D1 выполняет **одну инструкцию за раз**, поэтому блоки ниже вставляй по одному (по порядку), каждый раз нажимая **Execute**.

## Шаг 0 — проверка, что миграция ещё не применена

```sql
SELECT name FROM pragma_table_info('users');
```

Если в списке уже есть `email`, `discord_id`, `verified_by` — миграция применена, дальше ALTER'ы не запускай (они упадут с «duplicate column name»), переходи сразу к проверке в конце.

## Блок 1

```sql
ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';
```

## Блок 2

```sql
ALTER TABLE users ADD COLUMN discord_id TEXT NOT NULL DEFAULT '';
```

## Блок 3

```sql
ALTER TABLE users ADD COLUMN verified_by TEXT NOT NULL DEFAULT '';
```

## Блок 4 — заявки, ожидающие подтверждения

```sql
CREATE TABLE IF NOT EXISTS pending_registrations (
    username TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'email',
    email TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    code_hash TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
```

## Блок 5 — CSRF-состояния Discord

```sql
CREATE TABLE IF NOT EXISTS discord_states (
    state TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
```

## Блок 6 — одноразовые тикеты входа

```sql
CREATE TABLE IF NOT EXISTS login_tickets (
    ticket TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
```

## Блок 7 — индексы

```sql
CREATE INDEX IF NOT EXISTS idx_discord_states_expires ON discord_states(expires_at);
```

```sql
CREATE INDEX IF NOT EXISTS idx_login_tickets_expires ON login_tickets(expires_at);
```

## Шаг 9 — проверка результата

```sql
SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;
```

Ожидаем увидеть дополнительно `pending_registrations`, `discord_states`, `login_tickets` (всего 14 таблиц + служебная `sqlite_sequence`).

```sql
SELECT name, type, "notnull", dflt_value FROM pragma_table_info('users') ORDER BY cid;
```

Ожидаемо в конце списка: `email | TEXT | 1 | ''`, `discord_id | TEXT | 1 | ''`, `verified_by | TEXT | 1 | ''`.

## Что делать с временем

Строки `expires_at` пишет Worker в ISO-формате (`2026-12-08T12:00:00.000Z`), сравнение идёт в JS. Часовой пояс D1 тут не участвует — трогать ничего не нужно.

## Если что-то пошло не так

- `duplicate column name: email` — колонка уже есть, просто пропусти этот блок.
- `table pending_registrations already exists` — то же самое для таблиц (мы используем `IF NOT EXISTS`, так что эта ошибка маловероятна).
- Откат для колонок: `ALTER TABLE users DROP COLUMN email;` (D1 поддерживает `DROP COLUMN`), таблицы удаляются через `DROP TABLE pending_registrations;` и т.д. Удалять нужно только пока там нет данных.

Когда закончишь — напиши, и перейдём к Discord-приложению (Client ID / Secret / redirect `https://2020mods.github.io/forum/`).
