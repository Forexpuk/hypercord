# 2026-11-29 — WebSocket fan-out and FCM queue measurements

## Причина и цель
Получить повторяемую базовую оценку существующего WebSocket fan-out и ограниченной FCM-очереди до принятия решений о масштабировании. Изменения не вводят новые delivery semantics, retries или sharding.

## Затронутые компоненты
- `server/internal/ws/hub_benchmark_test.go` — benchmarks для broadcast fan-out, room-sized `SendToUser`, bounded FCM/job queues и cancellation.
- `docs/PLAN-measurement-first-followup.md` — scope, acceptance criteria, environment и residual limitations.

## Измеренная конфигурация
- Linux amd64, Go 1.26.8, Intel Xeon E5-2696 v3, 72 logical CPUs.
- Реальные локальные benchmark-сценарии, а не производственная нагрузка.
- FCM/job queue: 4 workers и 128 queued jobs.
- Fan-out: 10/100/1000 клиентов; slow consumers оставляют буфер заполненным; fast consumers непрерывно читают.
- Room fan-out: 10/100/1000 device-registrations для одного пользователя.

## Повторные измерения
Три последовательных запуска с `-benchtime=500ms -count=3`:

| Сценарий | ns/op диапазон |
|---|---:|
| Broadcast, fast, 10 клиентов | 9.19–9.74 us |
| Broadcast, slow, 10 клиентов | 16.24–17.18 us |
| Broadcast, fast, 100 клиентов | 102.17–155.91 us |
| Broadcast, slow, 100 клиентов | 133.77–143.43 us |
| Broadcast, fast, 1000 клиентов | 706.90 us–1.643 ms |
| Broadcast, slow, 1000 клиентов | 1.368–1.459 ms |
| SendToUser, fast, room 10 | 4.81–5.42 us |
| SendToUser, fast, room 100 | 114.94–131.14 us |
| SendToUser, fast, room 1000 | 1.312–1.853 ms |
| FCM capacity fill + overflow drain | 29.25–32.38 us |
| Generic queue fill + overflow drain | 17.90–20.86 us |
| Worker cancellation | 9.43–10.25 us |

Каждый FCM/generic benchmark deterministically принял ровно 128 jobs и отклонил 129-й. Worker cancellation benchmark подтвердил, что in-flight worker observes context cancellation.

## Проверки
- `go test ./internal/ws ./internal/push` — PASS.
- `go test -race ./internal/ws ./internal/push` — PASS.
- Повторные benchmark-запуски — PASS.
- Существующие deterministic tests подтверждают max concurrency 4, queue capacity 128 и worker shutdown cancellation.

## Ограничения и безопасность
- Benchmarks не измеряют реальную сеть, JSON marshal under concurrency outside the loop, FCM OAuth latency или production SQLite pressure.
- Результаты не являются SLO и не имеют hardcoded pass thresholds.
- Шардинг и delivery retries не реализованы: нет доказательств, оправдывающих изменение semantics или сложность.
