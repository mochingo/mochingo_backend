# OMS integrations

Nothing is connected in the first release. To add one (WhatsApp, courier, payment notices):

1. Create `integrations/<name>.integration.ts` that subscribes with `onOmsEvent(...)` from `events.ts`.
2. Load what it needs through the services (`orderService.get`, `shippingService.update`, …). Do not write to models directly.
3. Register it from `bootstrap.ts`, behind its own environment variable.

Events are in-process and best effort. An integration that must not lose messages should first store them in its own collection.
