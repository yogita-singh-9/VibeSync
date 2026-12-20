import { z } from "zod";

export interface TodoItem {
  id: string;
  title: string;
  completed: boolean;
  createdAt: string;
}

export interface CreateTodoRequest {
  title: string;
}

export interface UpdateTodoRequest {
  title?: string;
  completed?: boolean;
}

export interface TodoApiRoutes {
  "GET /todos": { res: TodoItem[] };
  "POST /todos": { body: CreateTodoRequest; res: TodoItem };
  "PATCH /todos/:id": { body: UpdateTodoRequest; res: TodoItem };
  "DELETE /todos/:id": { res: { deleted: true } };
}

export const CreateTodoRequestSchema = z
  .object({
    title: z.string().trim().min(1, "title must be a non-empty string"),
  })
  .strict();

export const UpdateTodoRequestSchema = z
  .object({
    title: z.string().trim().min(1, "title must be a non-empty string").optional(),
    completed: z.boolean().optional(),
  })
  .strict();
