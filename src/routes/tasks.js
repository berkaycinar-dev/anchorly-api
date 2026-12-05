import { Router } from "express";
import { validate } from "../middleware/validate.js";
import {
  bulkTasksSchema,
  createTaskSchema,
  reorderTasksSchema,
  seriesParams,
  stopSeriesSchema,
  taskIdParams,
  updateTaskSchema,
} from "../schemas/tasks.js";
import {
  bulkTasks,
  createTask,
  deleteTask,
  listTasks,
  reorderTasks,
  stopSeries,
  updateTask,
} from "../services/tasksService.js";

export function createTasksRouter({ db }) {
  const router = Router();

  router.get("/", async (request, response) => {
    response.json(await listTasks(db, request.user.id));
  });

  router.post(
    "/",
    validate({ body: createTaskSchema }),
    async (request, response) => {
      const { task, created } = await createTask(
        db,
        request.user.id,
        request.validated.body,
        request.clientTime,
      );

      response.status(created ? 201 : 200).json(task);
    },
  );

  router.post(
    "/reorder",
    validate({ body: reorderTasksSchema }),
    async (request, response) => {
      await reorderTasks(
        db,
        request.user.id,
        request.validated.body.orderedIds,
        request.clientTime,
      );
      response.status(204).end();
    },
  );

  router.post(
    "/bulk",
    validate({ body: bulkTasksSchema }),
    async (request, response) => {
      const results = await bulkTasks(
        db,
        request.user.id,
        request.validated.body.operations,
        request.clientTime,
      );

      response.json({ results });
    },
  );

  router.post(
    "/series/:repeatGroupId/stop",
    validate({ params: seriesParams, body: stopSeriesSchema }),
    async (request, response) => {
      const result = await stopSeries(
        db,
        request.user.id,
        request.validated.params.repeatGroupId,
        request.validated.body.endDate,
        request.clientTime,
      );

      response.json(result);
    },
  );

  router.patch(
    "/:id",
    validate({ params: taskIdParams, body: updateTaskSchema }),
    async (request, response) => {
      const task = await updateTask(
        db,
        request.user.id,
        request.validated.params.id,
        request.validated.body,
        request.clientTime,
      );

      response.json(task);
    },
  );

  router.delete(
    "/:id",
    validate({ params: taskIdParams }),
    async (request, response) => {
      await deleteTask(
        db,
        request.user.id,
        request.validated.params.id,
        request.clientTime,
      );
      response.status(204).end();
    },
  );

  return router;
}
