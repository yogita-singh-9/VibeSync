import crypto from "node:crypto";
import type { CreateTodoRequest, TodoItem, UpdateTodoRequest } from "./types.js";

export class TodoStore {
  private readonly items = new Map<string, TodoItem>();

  list(): TodoItem[] {
    return [...this.items.values()].map((item) => ({ ...item }));
  }

  get(id: string): TodoItem | null {
    const item = this.items.get(id);
    return item ? { ...item } : null;
  }

  create(input: CreateTodoRequest): TodoItem {
    const item: TodoItem = {
      id: crypto.randomUUID(),
      title: input.title.trim(),
      completed: false,
      createdAt: new Date().toISOString(),
    };
    this.items.set(item.id, item);
    return { ...item };
  }

  update(id: string, patch: UpdateTodoRequest): TodoItem | null {
    const existing = this.items.get(id);
    if (!existing) return null;

    const updated: TodoItem = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
      ...(patch.completed !== undefined ? { completed: patch.completed } : {}),
    };
    this.items.set(id, updated);
    return { ...updated };
  }

  delete(id: string): boolean {
    return this.items.delete(id);
  }
}
