import type { FastifyInstance } from "fastify";
import { TodoStore } from "./store.js";
import { CreateTodoRequestSchema, UpdateTodoRequestSchema } from "./types.js";

export function registerTodoRoutes(app: FastifyInstance, store = new TodoStore()): TodoStore {
  app.get("/todos", async () => {
    return store.list();
  });

  app.post("/todos", async (req, reply) => {
    const parsed = CreateTodoRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_REQUEST",
        message: parsed.error.issues[0]?.message ?? "Invalid request body",
      });
    }
    const created = store.create(parsed.data);
    return reply.code(201).send(created);
  });

  app.patch<{ Params: { id: string } }>("/todos/:id", async (req, reply) => {
    const parsed = UpdateTodoRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_REQUEST",
        message: parsed.error.issues[0]?.message ?? "Invalid request body",
      });
    }
    const updated = store.update(req.params.id, parsed.data);
    if (!updated) {
      return reply.code(404).send({
        error: "NOT_FOUND",
        message: `Todo ${req.params.id} not found`,
      });
    }
    return reply.code(200).send(updated);
  });

  app.delete<{ Params: { id: string } }>("/todos/:id", async (req, reply) => {
    const deleted = store.delete(req.params.id);
    if (!deleted) {
      return reply.code(404).send({
        error: "NOT_FOUND",
        message: `Todo ${req.params.id} not found`,
      });
    }
    return reply.code(200).send({ deleted: true as const });
  });

  return store;
}
