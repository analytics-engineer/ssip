# SSIP dev — прототип планирования на Apache Superset 6.1.0

Демо-прототип бюджетного планирования в духе SAP BW-IP: страница «Планирование» внутри Superset,
данные в отдельном Postgres (DWH). Всё работает в Docker, на хост инструменты не ставятся.

## Запуск

```bash
# первый раз: секреты не в git — создать из шаблонов и задать свои значения
cp .env.example .env
cp docker/.env-local.example.ssip docker/.env-local   # SUPERSET_SECRET_KEY: openssl rand -base64 42
docker compose up -d          # из ssip_dev/; .env задаёт COMPOSE_FILE, TAG=6.1.0, данные DWH
```

- Superset: http://localhost:8088 (admin / admin), страница: http://localhost:8088/planning/
- DWH Postgres: с хоста `localhost:5433`, из контейнеров `dwh:5432`; база/пользователь `dwh`, пароль в `.env`
- Метаданные Superset — Postgres `superset_db` (не наружу)

## Состав

- `docker-compose-image-tag.yml`, `docker/` — официальные файлы с тега 6.1.0, **не менять**.
  Свои изменения: `docker-compose-override.yml`, `docker/.env-local`, `docker/requirements-local.txt`
  (psycopg2 — в lean-образе его нет), `docker/pythonpath_dev/superset_config_docker.py`
  (`ENABLE_EXTENSIONS`, `LOCAL_EXTENSIONS = ["/app/extensions/planning"]`).
- `extensions-dev/` — образ инструментов (Node 22.22.0, CLI apache-superset-extensions-cli 0.1.0rc3).
  `superset-extensions-dev.py` — обёртка `superset-extensions dev`: в CLI баг, на Linux бесконечная
  пересборка из-за событий чтения inotify; обёртка их отбрасывает.
- `extensions/planning/` — одно расширение (создано `superset-extensions init`, publisher `ssip`),
  два направления: «Планирование» (`/planning/`) и «Гибкий отчет» (`/flexrep/`, пока заготовка).
  Бэкенд — `backend/src/ssip/planning/`:
  - `plan/api.py` — REST API `/extensions/ssip/planning/...`
  - `plan/page.py` — страница `/planning/` и пункт меню «Планирование»
    (Flask-AppBuilder view: в 6.1.0 у расширений нет точки для страниц; `views.PAGE_LOCATION`
    есть только в master). Отдаёт HTML с CSRF-токеном и бандлом `page.js`.
  - `flexrep/page.py` — страница `/flexrep/` и пункт меню «Гибкий отчет», бандл `flexrep.js`
  - общее: `entrypoint.py` (регистрация), `bundle.py` (адрес бандла с версией), `roles.py`,
    `db.py` — подключение к DWH (`DWH_SQLALCHEMY_URI` из compose)

  Фронтенд — `frontend/`, React 17 без UI-библиотек:
  - `src/planning/` — `PlanningPage.tsx`, `PeriodFilter.tsx`, `CommentCell.tsx` (ячейка с комментариями)
  - `src/flexrep/` — `FlexReportPage.tsx`
  - `src/shared/layout.tsx` — общая шапка и стили каркаса страницы
  - `webpack.config.js` — два конфига: стандартный MF remote + бандлы страниц `page.js`, `flexrep.js`
    (новую страницу добавить в `entry` и в `clean.keep`)
  - `src/index.tsx` — MF-вход (обязателен по конвенции), ничего не регистрирует
- `dwh/init/*.sql` — схема DWH по порядку, монтируется в `docker-entrypoint-initdb.d`
  (на чистой базе применяется автоматически; на существующей — вручную через psql).

## Разработка

- Фронтенд пересобирается сам (контейнер `ssip_extension_dev`) — достаточно обновить страницу.
- После правок Python: `docker compose restart superset`.
- Новый или переименованный пункт меню: один раз `docker compose exec superset superset init`
  (создаёт право `menu_access`, без него пункт не виден даже admin), затем перезапуск.
- npm-пакеты: `docker compose exec -w /workspace/planning/frontend extension-dev npm install <pkg>`.
- Проверка API из shell: логин формой `/login/` (csrf_token в HTML), CSRF для POST — из
  `<meta name="csrf-token">` страницы `/planning/`.

## Схема данных (schema `planning` в DWH)

- `plan` — одна таблица как DSO: аналитики (period, department, cost_item, `category`) + `amount`
  (дельта) + `comment` + `request_id`, `changed_by`, `changed_at`. Только добавление записей.
  Категории: `plan` «План», `adjustment` «Корректировка». Значение = `SUM(amount)` по категории;
  комментарий общий на ячейку = комментарий последней записи (по обеим категориям).
- `plan_landing` — новые значения из «Сохранить»; дельта «новое − текущее» считается одним SQL
  (`INSERT ... SELECT`), затем строки запроса удаляются. Сохранения сериализуются advisory lock.
- `plan_period_status` — журнал статусов по (period, category) (только добавление);
  текущий статус — view `plan_period_status_current` (последняя строка по changed_at, id).
  Корректировка открыта для ввода, только когда план согласован, а она в работе — у периода
  открыта максимум одна категория.
  Статусы: draft «В работе» → submitted «На согласовании» → approved «Согласовано»;
  submitted → draft («Отклонить»), approved → draft («В работу»). Ввод — только в
  «В работе». closed «Закрыто» — только в старых данных. Права: отправить — `write`,
  согласовать/отклонить/в работу — `approve`.
  Без записей в журнале статус вычисляется: not_started «Не начато»; у плана — draft после
  первого открытия периода (старт процесса, как в календаре SAC). В журнал не пишется.
  Корректировку запускают вручную, когда она нужна (как разовая задача в SAC): «В работу»
  переводит not_started → draft (пишется в журнал), только при согласованном плане.
- `plan_period_lock` — журнал открытия периодов для ввода по (period, category), только добавление;
  текущее — view `plan_period_lock_current`; нет записи = период закрыт. Не зависит от статуса.
  Открывается и закрывается весь период: API пишет строки сразу для обеих категорий.
  В закрытом периоде статусы менять нельзя.
  Ввод в категорию: период открыт для неё И категория «В работе» (корректировка — после
  согласования плана).
- `plan_comment` — комментарии как в SAC (только добавление): лента на значение категории
  (`category` = plan / adjustment) или на всю строку (`category` NULL); автор, время и `value`
  (сохранённое значение категории на момент комментария; у строки NULL) ставит сервер. Сохраняются сразу, без «Сохранить». К значению — только когда категория «В работе»
  или «На согласовании»; к строке — всегда (право `write`). Отдельно от `plan.comment`
  (на странице — «Примечание»).
- `fact` — факт (одна строка на ячейку); `plan_fact` — view план/факт/отклонение.
- `plan_period` — view периодов для фильтра: периоды плана + периоды факта + 1 год.

## Функции страницы

Фильтр периодов (чекбоксы, по умолчанию 01.2027) и кнопка обновления ↻ (фильтр сохраняется).
Строки — иерархия подразделений как в SAC: узел «ООО ГлавПром» (константа на странице) →
подразделения → строки ячеек; узлы сворачиваются и показывают суммы по своим строкам (факт, план,
корректировка, итого — с учётом несохранённых правок), только чтение; ввод — в строках.
Общий итог — корневой узел, отдельной строки «Итого» нет. Узлы — обычный шрифт на светлом фоне.
Колонки: факт прошлого года, план и корректировка
(ввод в открытую категорию), итого, статусы плана и корректировки (бейджи), примечание
(`plan.comment`, сохраняется по «Сохранить»).
Комментарии (`plan_comment`): клик выбирает ячейку плана / корректировки или «Статью» (строка),
кнопка «Комментарий» открывает окно с лентой (`@логин · время · значение`, текст) и полем ввода; у ячеек
с комментариями — синий треугольник в углу, клик по нему открывает то же окно.
Кнопки: Сохранить, Отменить, Копировать факт прошлого года (в план; подставляет значения в ячейки,
в БД — только по «Сохранить»), Комментарий (виден и без `write`) | Статусы: категория (План / Корректировка), Отправить на
согласование, Согласовать, Отклонить, В работу | Периоды: Открыть, Закрыть (для ввода,
весь период — обе категории).
Кнопки статусов и периодов активны, только когда в фильтре выбран ровно один период.
Права (Superset roles): `can read / write / approve / close on SsipPlanning`
(`close` — открытие и закрытие периодов; комментарии — `write` или `approve`).
Роли (`backend/src/ssip/planning/roles.py`, в каждой `read` + меню «Планирование» +
`can content on ExtensionsRestApi` — без него не грузится `page.js`; больше ничего в Superset):
Planning Planner — `write`, Planning Approver — `approve`, Planning Period Admin — `close`. Демо-пользователи (пароль = логин), у обоих ещё Gamma (дашборды и графики Superset):
`planner` — Planner, `director` — Approver + Period Admin. Создать / пересинхронизировать роли и создать недостающих пользователей:
`docker compose exec superset superset shell`, затем
`from ssip.planning.roles import sync_roles, create_demo_users; sync_roles(); create_demo_users()`.
Права проверяет API; кроме того, `page.py` отдаёт их в `<meta name="permissions">` (write approve
close), и страница скрывает кнопки без прав (пустая группа — вместе с разделителем); без `write`
ячейки только для чтения, без `write`/`approve` — комментарии только для чтения.

## Важно

- Миграции существующей БД — только неразрушающие; перед `DROP` сохранить данные и проверить скрипт.
- `csrf_exempt = False` в API обязателен: Flask-AppBuilder по умолчанию снимает CSRF с API.
- Прототип: не продакшн (docker compose Superset не production-ready).
