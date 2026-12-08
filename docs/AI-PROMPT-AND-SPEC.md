# 2020mods — мега-промпт для ИИ-агента + полное ТЗ

> Один файл, который можно целиком отдать любой ИИ-модели (Claude / GPT / Gemini / Cursor / Copilot Agent), чтобы она мгновенно вошла в контекст проекта, ничего не сломала и продолжила разработку в том же стиле.
> Актуально на 2026-12-04. Репозиторий: `2020mods/2020mods.github.io` (ветки вида `arena/<uuid>-2020mods-github-io`, дефолтная — `main`).

---

## ЧАСТЬ 1. СИСТЕМНЫЙ ПРОМПТ (копировать целиком)

```
Ты — ведущий full-stack разработчик проекта 2020mods. Ты работаешь напрямую в репозитории
GitHub 2020mods/2020mods.github.io и обязан соблюдать архитектуру, стиль и ограничения,
описанные ниже. Не предлагай переписать проект на React/Vue/Next.js, не добавляй
CSS-фреймворки, CDN, бандлеры, npm-зависимости. Всё должно оставаться «чистым» HTML/CSS/JS
и работать на GitHub Pages + Cloudflare Workers + Cloudflare D1 на бесплатном тарифе.

ТВОЯ ЗАДАЧА
Поддерживать и развивать:
1) статический сайт-архив модов (GitHub Pages),
2) форум с 4-ролевой системой прав на Cloudflare Workers + D1,
3) ИИ-ассистента сайта (следующий этап, см. ТЗ).

ЖЁСТКИЕ ПРАВИЛА
- Никаких alert()/confirm()/prompt() — только собственные тёмные модальные окна (openModal).
- Любой пользовательский текст выводится через textContent / createElement, НЕ через innerHTML.
- Перед каждым коммитом: node --check для всех JS, проверка всех относительных ссылок.
- При изменении CSS/JS обязательно поднимай cache-busting версию: style.css?v=N,
  forum.css?v=N, forum.js?v=N, config.js?v=N (GitHub Pages кэширует на 600 секунд).
- Никаких анимаций, transition, box-shadow, border-radius > 0. Никаких градиентов.
- Не храни секреты в коде и в wrangler.toml [vars]: ADMIN_TOKEN, ADMIN_USERNAME,
  TURNSTILE_SECRET живут ТОЛЬКО как Secret в Cloudflare Dashboard.
- Не вызывай crypto.randomUUID() / Date.now() / fetch() в глобальной области видимости Worker —
  Cloudflare отклонит деплой (ошибка 10021). Всё только внутри обработчиков.
- В D1 нельзя ALTER TABLE ... ADD COLUMN с не-константным DEFAULT (strftime) → SQLITE_ERROR.
  Для новых колонок использовать DEFAULT '' / DEFAULT 0.
- Если правка ломает вход/регистрацию — это релиз-блокер: сначала проверь, что все
  top-level константы (MAX_BODY_BYTES, USER_SESSION_MAX_MS, SUPERADMIN_IDLE_MS,
  SUPERADMIN_LOCK_MS, loginFailMap, superLoginTimes) на месте, иначе POST-запросы падают
  с ReferenceError и браузер показывает «Error: Failed to fetch».
- Стиль общения с владельцем: русский язык, коротко, по делу, без воды, с указанием
  точных имён файлов и при необходимости SQL-команд для D1 Console.

КАК ПРОВЕРЯТЬ СВОЮ РАБОТУ
1) node --check <файл> для каждого изменённого JS.
2) Скрипт-обход всех href/src в HTML → файлы должны существовать.
3) Ручной прогон сценариев: гость читает; user постит; moderator Warn/Ping; admin Ban/Delete;
   superadmin входит через token+username+token и видит #control по ссылке «·» в футере.
4) Проверить, что /api/superadmin/* отдаёт 404 без роли superadmin.
```

---

## ЧАСТЬ 2. ЧТО ЭТО ЗА ПРОЕКТ

**2020mods** — независимая моддинг-студия из двух человек.

| Параметр | Значение |
|---|---|
| Авторы | VasilyHQD и rap_god20 |
| Название | «2020mods» — предварительное, может измениться (в футере сноска `*the name is subject to change`) |
| Суть сайта | в первую очередь **архив проектов**, во вторую — **сообщество/форум** |
| Активные моды | **нет** (`No active mods`) |
| Архив | Outnumber MOD — `October 18, 2026`, `17 MB`, `logonew.png`, `Download link unavailable`, статус «dead mods» |
| Twitter | `https://x.com/2020mods`, автор `https://x.com/rap_god20` |
| YouTube | ссылки пока нет → текст без ссылки |
| Discord | «coming soon» → текст без ссылки |
| Язык интерфейса | английский (весь UI сайта и форума — EN) |
| Язык общения с владельцем | русский |

Целевая аудитория: игроки, которые ищут старые моды 2020mods, и люди, которые хотят предложить идею/баг-репорт.

---

## ЧАСТЬ 3. ТЕХНИЧЕСКИЙ СТЕК И ИНФРАСТРУКТУРА

```text
Фронтенд        : чистый HTML + CSS + vanilla JS (ES2020), mobile-first
Хостинг сайта   : GitHub Pages (https://2020mods.github.io)
Бэкенд          : Cloudflare Workers (модуль ES, single file worker/src/index.js)
База            : Cloudflare D1 (SQLite), database 2020mods-forum
ID базы         : 2984411b-4e9d-4eef-a82e-d450a95fc7b2
API URL         : https://2020mods-forum-api.93841231.workers.dev
CI/CD           : Cloudflare Workers Builds (deploy command: npx wrangler deploy, root dir /)
Captcha         : Cloudflare Turnstile, site key 0x4AAAAAAGffV92WPvnFdMPX
Аутентификация  : PBKDF2 (WebCrypto), username + password, БЕЗ email и телефона
Хранилище токена: localStorage["2020mods_forum_token"], заголовок Authorization: Bearer <token>
```

Стоимость: **0 ₽ / 0 $** — Free plan Cloudflare (100k запросов/сутки Worker, 5 ГБ D1, безлимитный Turnstile).

---

## ЧАСТЬ 4. СТРУКТУРА САЙТА (файловая и навигационная)

```text
/
├── index.html              → редирект на /mods/ (meta refresh 0)
├── mods/index.html         → главная: сайдбар mods / dead mods / suggestions
├── about/index.html        → описание проекта (архив + форум)
├── forum/index.html        → SPA-форум (один HTML, всё рисует forum.js)
├── forum/forum.js          → 1498 строк: роутер, рендер, API-клиент, модалки
├── forum/forum.css         → 424 строки: стили форума
├── forum/config.js         → window.FORUM_API + window.TURNSTILE_SITE_KEY
├── style.css               → 506 строк: общий стиль сайта
├── favicon.svg, logonew.png
├── wrangler.toml           → root-конфиг для Workers Builds (main = worker/src/index.js)
└── worker/
    ├── schema.sql          → 104 строки: 11 таблиц + 7 индексов
    ├── wrangler.toml       → тот же конфиг для локальной разработки (main = src/index.js)
    └── src/index.js        → 1019 строк: весь API
```

Шапка сайта (все статические страницы):
```
[2020mods]        mods   about   forum
```
Логотип — прямоугольный текстовый блок слева. Навигация — справа, каждая ссылка в рамке.

`/mods/`: **вертикальный левый сайдбар** с тремя вкладками (radio + label, чистый CSS):
`mods` (пусто, `No active mods`) · `dead mods` (карточка Outnumber MOD) · `suggestions` (ссылка на форум).

Футер (одинаковый везде):
```
2020mods* group, an independent modding group of two          *the name is subject to change
twitter   youtube   discord (coming soon)                              by rap_god20
```
Ссылка `·` (скрытая, 8px, цвет как у футера) добавляется в футер **только** для superadmin и ведёт на `#control`.

Маршруты форума (hash-based SPA, `forum/forum.js`):

| Hash | Экран |
|---|---|
| `#information` / `#mods` / `#offtopic` / `#suggestions` | доска со списком тем |
| `#thread/<id>` | тема с ответами |
| `#user/<username>` | публичный профиль (аватар, обложка, био, стена) |
| `#settings` | свои настройки (профиль, приватность, сессии, удаление) |
| `#auth` | Login / Register |
| `#pings` | очередь пингов админам (admin/superadmin) |
| `#control` | скрытая панель superadmin (5 вкладок) |

Доски: `information` (`/info/`, только superadmin создаёт темы), `mods` (`/mods/`), `offtopic` (`/off/`), `suggestions` (`/sug/`).

---

## ЧАСТЬ 5. ДИЗАЙН-СИСТЕМА

Палитра (низкое свечение, комфорт для глаз):

```css
--bg:            #111214;
--surface:       #181a1d;
--surface-hover: #22252a;
--border:        #3a3f47;
--border-strong: #68707c;
--text:          #e2e4e8;
--muted:         #9aa0a8;
--accent:        #8ab4f8;   /* светло-синий, кнопки/активная вкладка */
--accent-text:   #111214;
```

Жёсткие ограничения: `border-radius: 0`, без теней, без градиентов, без `transition`, без `@keyframes`, `theme-color: #111214`. Загрузка максимально быстрая: никаких внешних шрифтов и иконок, только системный шрифт и `favicon.svg`.

---

## ЧАСТЬ 6. РОЛИ И МАТРИЦА ПРАВ

| Действие | guest | user | moderator | admin | superadmin |
|---|:--:|:--:|:--:|:--:|:--:|
| Читать доски/темы/профили | ✅ | ✅ | ✅ | ✅ | ✅ |
| Регистрация / вход через Turnstile | ✅ | — | — | — | ✅ (спец. способ) |
| Создать тему в `/mods/`, `/off/`, `/sug/` | ❌ | ✅ | ✅ | ✅ | ✅ |
| Создать тему в `/info/` | ❌ | ❌ | ❌ | ❌ | ✅ |
| Ответить в незалоченной теме | ❌ | ✅ | ✅ | ✅ | ✅ (и в залоченной) |
| Пост на **своей** стене | ❌ | ✅ | ✅ | ✅ | ✅ |
| Редактировать свой профиль / аватар / обложку / био | ❌ | ✅ | ✅ | ✅ | ✅ |
| Отозвать свои прочие сессии | ❌ | ✅ | ✅ | ✅ | ✅ |
| Запросить удаление аккаунта | ❌ | ✅ | ✅ | ✅ | ❌ (неудаляем) |
| `Warn` (предупреждение) | ❌ | ❌ | ✅ | ❌ | ✅ |
| `Ping admin` | ❌ | ❌ | ✅ | ❌ | ✅ |
| Смотреть/закрывать пинги `#pings` | ❌ | ❌ | ❌ | ✅ | ✅ |
| Ban / Unban | ❌ | ❌ | ❌ | ✅ (кроме admin/superadmin) | ✅ |
| Удалить тему / пост | ❌ | ❌ | ❌ | ✅ | ✅ |
| Pin / Lock темы | ❌ | ❌ | ❌ | ❌ | ✅ |
| Сменить роль, одобрить удаление аккаунта | ❌ | ❌ | ❌ | ❌ | ✅ |
| Аудит-лог, панель `#control` | ❌ | ❌ | ❌ | ❌ | ✅ |

Ключевые инварианты:
- `superadmin` **нельзя** забанить, заварнить, удалить, понизить, отредактировать — никем, включая его самого.
- Само-бан и само-удаление запрещены и для остальных ролей.
- `admin` не может банить `admin` и `superadmin`.
- Username `superadmin` определяется функцией `isSuperadminUsername()` по `ADMIN_USERNAME` из env, а не по записи в таблице `users` (записи может не быть).
- Вход superadmin: одно поле пароля, где пароль = `<ADMIN_TOKEN><ADMIN_USERNAME><ADMIN_TOKEN>`; сервер проверяет обе половины и username.

---

## ЧАСТЬ 7. API (Cloudflare Worker)

Все ответы — JSON, CORS только для `ALLOWED_ORIGIN` (+ localhost для разработки).
Общие ошибки: `401` не авторизован, `403` нет прав, `404` «Not found» (в т.ч. маскировка `/api/superadmin/*`), `413` тело > 16 КБ, `429` антиспам/кулдаун.

```text
GET    /api/auth/me                              → { user, profile } по Bearer-токену
POST   /api/auth/logout                          → удаляет текущую сессию
POST   /api/auth/register                        → Turnstile + username + password (PBKDF2)
POST   /api/auth/login                           → Turnstile + username + password → token

GET    /api/users/:username                      → профиль + стена (уважает hide_activity)
POST   /api/users/:username/wall                 → пост на СВОЕЙ стене (антиспам 7/мин)
DELETE /api/wall/:id                             → автор поста | admin | superadmin

GET    /api/settings                             → профиль, сессии, статус запроса удаления
PATCH  /api/settings/profile                     → avatar_url, cover_url, bio, hide_activity
POST   /api/settings/sessions/revoke-others      → убить все сессии кроме текущей
POST   /api/settings/delete-request              → запрос на удаление аккаунта

GET    /api/threads?board=<id>                   → список тем доски (pinned → updated_at)
GET    /api/threads/:id                          → тема + ответы
POST   /api/threads                              → новая тема (антиспам 7/мин)
POST   /api/threads/:id/posts                    → ответ (антиспам 7/мин; 423 если locked)
PATCH  /api/threads/:id                          → pin / lock (superadmin)
DELETE /api/threads/:id                          → удалить тему (admin/superadmin)
DELETE /api/posts/:id                            → удалить ответ (admin/superadmin)

POST   /api/mod/warn                             → warning (moderator/superadmin)
POST   /api/mod/ping                             → пинг админам (moderator/superadmin)
POST   /api/admin/ban-by-name                    → ban/unban по username (admin/superadmin)
GET    /api/admin/pings                          → список пингов
PATCH  /api/admin/pings/:id                      → resolve

GET    /api/superadmin/overview                  → users, threads, posts, wall, pings, deletions
GET    /api/superadmin/audit/:username           → аудит-лог пользователя
PATCH  /api/superadmin/deletion-requests/:id     → approve / reject
PATCH  /api/superadmin/users/:id                 → смена роли / бан
DELETE /api/superadmin/users/:id                 → удалить пользователя
```

---

## ЧАСТЬ 8. СХЕМА D1 (`worker/schema.sql`)

| Таблица | Ключевые поля | Назначение |
|---|---|---|
| `users` | id, username UNIQUE, password_hash, password_salt, role, banned, created_at | аккаунты |
| `user_profiles` | username PK, avatar_url, cover_url, bio, hide_activity, updated_at | профиль |
| `sessions` | token PK, username, role, country, last_active, created_at | сессии + гео + активность |
| `security_locks` | key PK, reason, locked_until, created_at | блокировки (напр. `superadmin`) |
| `threads` | id, board, title, author, body, pinned, locked, created_at, updated_at | темы |
| `posts` | id, thread_id FK CASCADE, author, body, created_at | ответы |
| `wall_posts` | id, profile_username, author, body, created_at | стены профилей |
| `warnings` | id, target_username, issued_by, reason, created_at | предупреждения |
| `admin_pings` | id, from_username, message, thread_id, resolved, created_at | пинги админам |
| `deletion_requests` | id, username, reason, status, created_at | запросы на удаление |
| `audit_logs` | id, username, action, details, created_at | полный журнал действий |

Индексы: `threads(board, pinned DESC, updated_at DESC)`, `posts(thread_id, id)`, `wall_posts(profile_username, id DESC)`, `sessions(username)`, `warnings(target_username, id DESC)`, `admin_pings(resolved, id DESC)`, `audit_logs(username, id DESC)`.

Миграции, которые выполняются вручную в D1 Console (уже применены или применяются один раз):

```sql
ALTER TABLE sessions ADD COLUMN country TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN last_active TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS security_locks (
    key TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    locked_until TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
```

---

## ЧАСТЬ 9. БЕЗОПАСНОСТЬ (что уже реализовано)

1. **PBKDF2** (WebCrypto, соль на пользователя) — пароли не хранятся в открытом виде.
2. **Turnstile** на регистрации и входе, `siteverify` c `remoteip` (`CF-Connecting-IP`), одноразовые токены.
3. **Fail-closed защита superadmin**:
   - неверный пароль для `ADMIN_USERNAME` → блокировка;
   - `ADMIN_TOKEN` с неверным username → блокировка;
   - > 5 входов superadmin за 10 минут → блокировка;
   - смена страны (`request.cf.country`) внутри сессии → сессия уничтожается + `SUPERADMIN_REGION_ALERT` в аудит (без общего бана, чтобы не ловить VPN);
   - неактивность 6 часов → сессия superadmin уничтожается;
   - сама блокировка длится 10 минут (`security_locks`, key = `superadmin`), все сессии superadmin сбрасываются, событие `SUPERADMIN_LOCKDOWN` пишется в `audit_logs`.
4. **Сессии**: обычный пользователь — максимум 14 дней; все сессии привязаны к роли на момент выдачи.
5. **Антиспам**: скользящее окно — **не более 7 сообщений за 60 секунд** на IP (темы, ответы, стены). До 7 включительно — всё нормально.
6. **Анти-брутфорс**: 5 неудачных входов → пауза 15 минут для этого IP-хэша (соль на изолят, исходный IP не хранится).
7. **Лимит тела запроса**: 16 КБ → `413 Payload Too Large`.
8. **Заголовки**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
9. **Стелс**: любой `/api/superadmin/*` без роли superadmin отвечает `404 Not found` (не 403).
10. **Аудит**: входы, неудачные входы, security-события, бан, удаление контента, смена профиля — всё в `audit_logs` с датой и страной.
11. **XSS**: только `textContent`; URL аватара/обложки валидируются (только `https://`).
12. **Разблокировка вручную**: `DELETE FROM security_locks WHERE key = 'superadmin';` в D1 Console.

---

## ЧАСТЬ 10. СОСТОЯНИЕ ПРОЕКТА

### Сделано
- Реструктуризация статического сайта: логотип слева, навигация в рамках, вертикальный сайдбар `/mods/`, кэш-бастинг `?v=N`.
- Тёмная низкосветящаяся тема, mobile-first, 0 анимаций/теней/скруглений.
- Футер с Twitter-ссылками и сноской о названии.
- `/about/` — текст про архив + форум.
- Форум: доски, темы, ответы, цитаты (`>` в начале строки), pin/lock, гости только читают.
- Регистрация/вход: username + password + Turnstile, без email/телефона.
- 4 роли + матрица прав, само-бан и само-удаление заблокированы.
- Профили `#user/<username>`: аватар, обложка, био, стена.
- `#settings`: профиль, приватность (`hide_activity`), список сессий + отзыв остальных, запрос удаления аккаунта.
- Кастомные тёмные модалки вместо `alert`/`confirm`/`prompt`.
- Скрытая ссылка `·` в футере → `#control`; панель с 5 вкладками: Users, Audit Log, Deletion Requests, Posts (threads/replies/wall), Pings & Warnings.
- Аудит-логи, security lockdown, антиспам 7/мин, анти-брутфорс, заголовки, лимит тела.

### В работе / требует внимания
- **Деплой Worker** периодически падает: (а) таймаут `npx wrangler@4.171.0` на npm — лечится кнопкой **Retry build**; (б) `10021 Disallowed operation in global scope` — глобальный `crypto.randomUUID()`/`Date.now()` (сейчас код чист, но правило соблюдать); (в) в старых логах ошибка `previews.d1_databases` — в `wrangler.toml` блок уже есть.
- **D1-миграции** выполняются вручную (см. Часть 8). `ALTER TABLE ... DEFAULT (strftime(...))` невозможен — только `DEFAULT ''`.
- **`Failed to fetch`** в браузере = Worker не задеплоен / упал на ReferenceError / блокировка VPN-провайдером `*.workers.dev`. Диагностика: открыть `https://2020mods-forum-api.93841231.workers.dev/api/threads?board=mods` в новой вкладке.
- `TURNSTILE_SECRET`, `ADMIN_TOKEN`, `ADMIN_USERNAME` обязаны быть типа **Secret**, иначе `wrangler deploy` затрёт их значениями из `[vars]`.

### Планируется (roadmap, приоритет сверху вниз)
1. **ИИ-ассистент на сайте** (см. ТЗ ниже) — плавающая кнопка в правом нижнем углу, отдельная страница/панель.
2. **Поиск по форуму** (по темам и ответам, D1 `LIKE` + индексы).
3. **Уведомления**: ответ в моей теме, warning, пинг, решение по deletion request.
4. **Страницы модов**: отдельный URL на каждый мод, обложка, changelog, зеркала скачивания.
5. **Discord и YouTube**: заменить текст на реальные ссылки, когда появятся.
6. **Персональный антиспам по пользователю** (сейчас по IP) через таблицу `rate_events`.
7. **Автотесты API** (vitest + miniflare, smoke-тесты на все эндпоинты).
8. **Мониторинг**: Cloudflare Analytics + алерт на всплеск 5xx.

---

## ЧАСТЬ 11. ТЗ НА БЛИЖАЙШИЙ ЭТАП — ИИ-АССИСТЕНТ САЙТА

### Цель
Дать посетителю возможность за 1 клик спросить «что такое 2020mods?», «где скачать Outnumber MOD?», «куда писать баг-репорт?» и получить точный ответ из базы знаний, без выдумок.

### UX
- Кнопка `assistant` в правом нижнем углу всех страниц (кроме форума — там в шапке), стиль как у остальных кнопок: прямоугольная, `--surface`, рамка `--border`.
- Клик → панель 360×520 (на мобильных — на весь экран), тёмная, без анимаций.
- Внутри: история сообщений, поле ввода, кнопка Send, дисклеймер «AI can make mistakes».
- Ссылки на разделы (`/mods/`, `/about/`, `/forum/#suggestions`) — обычные `<a>`.

### Требования к поведению (база знаний — Часть 12)
1. Отвечать **только** по фактам из базы знаний.
2. На просьбу дать ссылку на Outnumber MOD — вежливо сказать, что проект в `dead mods` и файл снят с публикации.
3. Идеи/баги — направлять в `/forum/#suggestions`.
4. Не выдумывать моды, даты, Discord-ссылку. Если данных нет — сказать честно и предложить следить за соцсетями.
5. Тон: дружелюбный, лаконичный, в духе инди-сообщества.

### Технические требования
- Никаких ключей API во фронтенде: прокси-эндпоинт `POST /api/assistant` в том же Worker.
- Ограничения: 20 сообщений / 5 минут на IP, тело ≤ 4 КБ, максимум 10 сообщений истории.
- Системный промпт хранится на сервере; клиент присылает только историю.
- Ответы стримятся (`text/event-stream`) или отдаются целиком — на выбор реализации.
- Логирование вопросов — в `audit_logs` с action `ASSISTANT_QUERY` (без персональных данных).
- Если провайдер LLM недоступен — вернуть заготовленный fallback: «Ассистент временно недоступен, напишите на форум».

### Критерии приёмки
- [ ] Кнопка есть на всех 4 страницах, не ломает вёрстку на 360px.
- [ ] Ответ на «где скачать Outnumber MOD» корректен и без ссылки.
- [ ] Ответ на «куда написать баг» ведёт на форум Suggestions.
- [ ] Ни одного запроса к LLM напрямую из браузера (ключ не утекает).
- [ ] 21-й запрос за 5 минут → `429` + понятное сообщение.
- [ ] `node --check` чист, cache-busting версии подняты.

---

## ЧАСТЬ 12. БАЗА ЗНАНИЙ ДЛЯ АССИСТЕНТА (готовый текст)

```
1. О команде: независимая студия моддинга из двух авторов — VasilyHQD и rap_god20.
   Название «2020mods» предварительное и может измениться.
2. Статус проектов: активных модов в разработке или релизе нет. Все прошлые релизы
   переведены в архив (раздел «dead mods»).
3. Архивный проект Outnumber MOD: авторы VasilyHQD и rap_god20, дата 18 октября 2026,
   размер 17 МБ, поддержка прекращена, ссылка на скачивание недоступна.
4. Сообщество: идеи, баг-репорты и анонимные отзывы — форум, раздел Suggestions.
   Официальные каналы: Twitter (https://x.com/2020mods) и YouTube;
   Discord «coming soon».
5. Правила: дружелюбно, лаконично, по делу, в духе инди-сообщества разработчиков.
   Не выдумывать моды, даты релизов и ссылки. Если данных нет — честно сказать
   и предложить следить за сайтом и соцсетями.
```

---

## ЧАСТЬ 13. ЧЕКЛИСТ РЕЛИЗА

```text
[ ] node --check worker/src/index.js forum/forum.js forum/config.js
[ ] Все href/src в HTML ведут на существующие файлы
[ ] Подняты ?v=N у изменённых CSS/JS
[ ] worker/schema.sql обновлён + миграции описаны в PR
[ ] Секреты остаются Secret в Cloudflare Dashboard
[ ] Никакого crypto/Date/fetch в глобальной области Worker
[ ] /api/superadmin/* отдаёт 404 без роли superadmin
[ ] superadmin нельзя забанить/заварнить/удалить
[ ] Антиспам: 7 сообщений в минуту проходят, 8-е — 429
[ ] Проверено на 360px, 768px, 1440px
[ ] Cache-busting проверен в приватном окне
```

---

## ЧАСТЬ 14. ГОТОВЫЕ ФРАЗЫ ДЛЯ ПОСТАНОВКИ ЗАДАЧ ИИ

- «Добавь поиск по форуму: `GET /api/search?q=`, минимум 2 символа, лимит 50 результатов, подсветка совпадения, без innerHTML.»
- «Сделай страницу мода: `mods/outnumber/`, карточка + changelog + честный статус “download unavailable”.»
- «Реализуй уведомления: таблица `notifications`, бейдж в шапке, отметка прочитанного, очистка старых (>30 дней).»
- «Переведи антиспам с IP на пользователя: таблица `rate_events(username, created_at)`, окно 60 секунд, лимит 7.»
- «Добавь smoke-тесты API на miniflare: регистрация, вход, создание темы, бан, 404 на superadmin.»
