import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerTodoRoutes, TodoStore, type TodoItem } from "./index.js";

function buildApp() {
  const app = Fastify({ logger: false });
  const store = registerTodoRoutes(app, new TodoStore());
  return { app, store };
}

test("GET /todos returns empty array initially", async () => {
  const { app } = buildApp();
  try {
    const res = await app.inject({ method: "GET", url: "/todos" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), []);
  } finally {
    await app.close();
  }
});

test("POST /todos creates a TodoItem and trims title", async () => {
  const { app } = buildApp();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/todos",
      payload: { title: "  Write T-02 tests  " },
    });
    assert.equal(res.statusCode, 201);
    const created = res.json() as TodoItem;
    assert.equal(typeof created.id, "string");
    assert.ok(created.id.length > 0);
    assert.equal(created.title, "Write T-02 tests");
    assert.equal(created.completed, false);
    assert.ok(!Number.isNaN(Date.parse(created.createdAt)));

    const listRes = await app.inject({ method: "GET", url: "/todos" });
    assert.equal(listRes.statusCode, 200);
    assert.deepEqual(listRes.json(), [created]);
  } finally {
    await app.close();
  }
});

test("POST /todos rejects missing, empty, or whitespace-only title with 400", async () => {
  const { app } = buildApp();
  try {
    for (const payload of [{}, { title: "" }, { title: "   \t\n  " }]) {
      const res = await app.inject({ method: "POST", url: "/todos", payload });
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, "INVALID_REQUEST");
    }
  } finally {
    await app.close();
  }
});

test("PATCH /todos/:id updates title and completed state", async () => {
  const { app } = buildApp();
  try {
    const createRes = await app.inject({
      method: "POST",
      url: "/todos",
      payload: { title: "Initial title" },
    });
    const created = createRes.json() as TodoItem;

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/todos/${created.id}`,
      payload: { title: "  Updated title ", completed: true },
    });
    assert.equal(patchRes.statusCode, 200);
    const updated = patchRes.json() as TodoItem;
    assert.equal(updated.id, created.id);
    assert.equal(updated.title, "Updated title");
    assert.equal(updated.completed, true);
    assert.equal(updated.createdAt, created.createdAt);
  } finally {
    await app.close();
  }
});

test("PATCH /todos/:id validates non-empty title and returns 404 on unknown id", async () => {
  const { app } = buildApp();
  try {
    const createRes = await app.inject({
      method: "POST",
      url: "/todos",
      payload: { title: "Valid" },
    });
    const created = createRes.json() as TodoItem;

    const badRes = await app.inject({
      method: "PATCH",
      url: `/todos/${created.id}`,
      payload: { title: "   " },
    });
    assert.equal(badRes.statusCode, 400);
    assert.equal(badRes.json().error, "INVALID_REQUEST");

    const missingRes = await app.inject({
      method: "PATCH",
      url: "/todos/does-not-exist",
      payload: { completed: true },
    });
    assert.equal(missingRes.statusCode, 404);
    assert.equal(missingRes.json().error, "NOT_FOUND");
  } finally {
    await app.close();
  }
});

test("DELETE /todos/:id deletes existing todo and returns 404 when unknown", async () => {
  const { app } = buildApp();
  try {
    const createRes = await app.inject({
      method: "POST",
      url: "/todos",
      payload: { title: "Disposable" },
    });
    const created = createRes.json() as TodoItem;

    const delRes = await app.inject({ method: "DELETE", url: `/todos/${created.id}` });
    assert.equal(delRes.statusCode, 200);
    assert.deepEqual(delRes.json(), { deleted: true });

    const delAgain = await app.inject({ method: "DELETE", url: `/todos/${created.id}` });
    assert.equal(delAgain.statusCode, 404);
    assert.equal(delAgain.json().error, "NOT_FOUND");

    const listRes = await app.inject({ method: "GET", url: "/todos" });
    assert.deepEqual(listRes.json(), []);
  } finally {
    await app.close();
  }
});
