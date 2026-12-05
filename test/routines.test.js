import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEV_USER } from "../src/constants/devUser.js";
import { routineChecks, routines, users } from "../src/db/schema/index.js";
import { signedInAs } from "./helpers/auth.js";
import { createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const waterId = "88444dfd-8be1-4578-956f-037a0b71e8b7";
const readId = "7ac7256e-fcd5-48f3-afe4-4d0e821f16be";
const exerciseId = "594903e0-17f9-4999-b28a-2812da40123f";
const missingId = "9d1c3b7e-0000-4000-8000-000000000000";
const otherUser = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "other@example.com",
};

describe("/routines", () => {
  const testDatabase = useTestDatabase();
  let app;
  let api;

  beforeEach(async () => {
    app = createTestApp({ database: testDatabase.database });
    api = await signedInAs(app, testDatabase.db);
  });

  function createRoutine(id, title) {
    return api.post("/routines").send({ id, title });
  }

  function setCheck(id, date, checked) {
    return api.put(`/routines/${id}/checks/${date}`).send({ checked });
  }

  async function addOtherUserRoutine(id, title) {
    await testDatabase.db.insert(users).values(otherUser);
    await testDatabase.db
      .insert(routines)
      .values({ userId: otherUser.id, id, title, position: 0 });
  }

  async function readRoutineRow(userId, id) {
    const [row] = await testDatabase.db
      .select()
      .from(routines)
      .where(and(eq(routines.userId, userId), eq(routines.id, id)));

    return row;
  }

  async function readCheckRow(routineId, date) {
    const [row] = await testDatabase.db
      .select()
      .from(routineChecks)
      .where(
        and(
          eq(routineChecks.routineId, routineId),
          eq(routineChecks.date, date),
        ),
      );

    return row;
  }

  describe("GET /", () => {
    it("returns an empty list when the user has no routines", async () => {
      const response = await api.get("/routines");

      expect(response.status).toBe(200);
      expect(response.body).toEqual([]);
    });

    it("lists routines in the order they were added", async () => {
      await createRoutine(waterId, "water");
      await createRoutine(readId, "Read");
      await createRoutine(exerciseId, "Exercise");

      const response = await api.get("/routines");

      expect(response.body).toEqual([
        { id: waterId, title: "water" },
        { id: readId, title: "Read" },
        { id: exerciseId, title: "Exercise" },
      ]);
    });

    it("hides deleted routines and routines of other users", async () => {
      await addOtherUserRoutine(missingId, "Secret");
      await createRoutine(waterId, "water");
      await createRoutine(readId, "Read");
      await api.delete(`/routines/${readId}`);

      const response = await api.get("/routines");

      expect(response.body).toEqual([{ id: waterId, title: "water" }]);
    });
  });

  describe("POST /", () => {
    it("creates a routine at the end of the list", async () => {
      await createRoutine(waterId, "water");

      const response = await createRoutine(readId, "  Read  ");

      expect(response.status).toBe(201);
      expect(response.body).toEqual({ id: readId, title: "Read" });
      expect((await readRoutineRow(DEV_USER.id, readId)).position).toBe(1);
    });

    it("keeps adding after the last position when a routine was deleted", async () => {
      await createRoutine(waterId, "water");
      await createRoutine(readId, "Read");
      await api.delete(`/routines/${readId}`);

      await createRoutine(exerciseId, "Exercise");

      expect((await readRoutineRow(DEV_USER.id, exerciseId)).position).toBe(2);
    });

    it("answers a repeated identical request with the existing routine", async () => {
      await createRoutine(waterId, "water");

      const response = await createRoutine(waterId, "water");

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ id: waterId, title: "water" });
      expect(await testDatabase.db.select().from(routines)).toHaveLength(1);
    });

    it("rejects an existing or deleted id with conflicting data", async () => {
      await createRoutine(waterId, "water");
      await createRoutine(readId, "Read");
      await api.delete(`/routines/${readId}`);

      const differentTitle = await createRoutine(waterId, "Drink water");
      const deletedId = await createRoutine(readId, "Read");

      expect(differentTitle.status).toBe(409);
      expect(deletedId.status).toBe(409);
    });

    it("allows an id that another user already uses", async () => {
      await addOtherUserRoutine(waterId, "water");

      const response = await createRoutine(waterId, "water");

      expect(response.status).toBe(201);
    });

    it("rejects invalid routine data", async () => {
      const cases = [
        { title: "Read" },
        { id: "not-a-uuid", title: "Read" },
        { id: readId, title: "" },
        { id: readId, title: "x".repeat(101) },
        { id: readId, title: "Read", position: 3 },
      ];

      for (const body of cases) {
        const response = await api.post("/routines").send(body);

        expect(response.status).toBe(400);
      }

      expect(await testDatabase.db.select().from(routines)).toEqual([]);
    });
  });

  describe("PATCH /:id", () => {
    it("renames a routine", async () => {
      await createRoutine(waterId, "water");

      const response = await api
        .patch(`/routines/${waterId}`)
        .send({ title: "Drink water" });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ id: waterId, title: "Drink water" });
    });

    it("answers 404 for a missing, deleted or foreign routine", async () => {
      await addOtherUserRoutine(exerciseId, "Secret");
      await createRoutine(readId, "Read");
      await api.delete(`/routines/${readId}`);

      for (const id of [missingId, readId, exerciseId]) {
        const response = await api
          .patch(`/routines/${id}`)
          .send({ title: "Renamed" });

        expect(response.status).toBe(404);
      }

      expect((await readRoutineRow(otherUser.id, exerciseId)).title).toBe(
        "Secret",
      );
    });
  });

  describe("POST /reorder", () => {
    const thirdId = "0f6a3b2c-1d4e-4f5a-8b6c-7d8e9f0a1b2c";

    beforeEach(async () => {
      await createRoutine(waterId, "Water");
      await createRoutine(readId, "Read");
      await createRoutine(exerciseId, "Exercise");
    });

    function reorder(orderedIds) {
      return api.post("/routines/reorder").send({ orderedIds });
    }

    async function listTitles() {
      const response = await api.get("/routines");

      return response.body.map((routine) => routine.title);
    }

    it("lists the routines in the new order", async () => {
      const response = await reorder([exerciseId, waterId, readId]);

      expect(response.status).toBe(204);
      expect(await listTitles()).toEqual(["Exercise", "Water", "Read"]);
    });

    it("puts the routines left out after the listed ones in their old order", async () => {
      await createRoutine(thirdId, "Walk");

      const response = await reorder([readId, thirdId]);

      expect(response.status).toBe(204);
      expect(await listTitles()).toEqual(["Read", "Walk", "Water", "Exercise"]);
    });

    it("adds a new routine after the reordered ones", async () => {
      await reorder([exerciseId, readId, waterId]);
      await createRoutine(thirdId, "Walk");

      expect(await listTitles()).toEqual(["Exercise", "Read", "Water", "Walk"]);
    });

    it("changes nothing when a routine is missing, deleted or foreign", async () => {
      const foreignId = "5b8e2f4a-3c1d-4e6f-9a7b-8c9d0e1f2a3b";

      await addOtherUserRoutine(foreignId, "Secret");
      await api.delete(`/routines/${readId}`);

      for (const extraId of [missingId, readId, foreignId]) {
        const response = await reorder([exerciseId, waterId, extraId]);

        expect(response.status).toBe(404);
      }

      expect(await listTitles()).toEqual(["Water", "Exercise"]);
      expect((await readRoutineRow(otherUser.id, foreignId)).position).toBe(0);
    });

    it("rejects an empty, duplicated or malformed list", async () => {
      const cases = [
        { orderedIds: [] },
        { orderedIds: [waterId, waterId] },
        { orderedIds: ["not-a-uuid"] },
        {},
      ];

      for (const body of cases) {
        const response = await api.post("/routines/reorder").send(body);

        expect(response.status).toBe(400);
      }
    });
  });

  describe("DELETE /:id", () => {
    it("hides the routine but keeps its row", async () => {
      await createRoutine(waterId, "water");

      const response = await api.delete(`/routines/${waterId}`);

      expect(response.status).toBe(204);
      expect(
        (await readRoutineRow(DEV_USER.id, waterId)).deletedAt,
      ).toBeInstanceOf(Date);
    });

    it("answers 404 for a missing, deleted or foreign routine", async () => {
      await addOtherUserRoutine(exerciseId, "Secret");
      await createRoutine(waterId, "water");
      await api.delete(`/routines/${waterId}`);

      for (const id of [missingId, waterId, exerciseId]) {
        const response = await api.delete(`/routines/${id}`);

        expect(response.status).toBe(404);
      }

      expect(
        (await readRoutineRow(otherUser.id, exerciseId)).deletedAt,
      ).toBeNull();
    });
  });

  describe("PUT /:id/checks/:date", () => {
    it("checks a routine for a day", async () => {
      await createRoutine(waterId, "water");

      const response = await setCheck(waterId, "2026-10-28", true);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        routineId: waterId,
        date: "2026-10-28",
        checked: true,
      });
    });

    it("keeps the row as unchecked when a check is removed", async () => {
      await createRoutine(waterId, "water");
      await setCheck(waterId, "2026-10-28", true);
      const before = await readCheckRow(waterId, "2026-10-28");

      const response = await setCheck(waterId, "2026-10-28", false);
      const after = await readCheckRow(waterId, "2026-10-28");

      expect(response.body.checked).toBe(false);
      expect(after.checked).toBe(false);
      expect(after.updatedAt.getTime()).toBeGreaterThan(
        before.updatedAt.getTime(),
      );
      expect(await testDatabase.db.select().from(routineChecks)).toHaveLength(
        1,
      );
    });

    it("answers 404 for a missing, deleted or foreign routine", async () => {
      await addOtherUserRoutine(exerciseId, "Secret");
      await createRoutine(readId, "Read");
      await api.delete(`/routines/${readId}`);

      for (const id of [missingId, readId, exerciseId]) {
        const response = await setCheck(id, "2026-10-28", true);

        expect(response.status).toBe(404);
      }

      expect(await testDatabase.db.select().from(routineChecks)).toEqual([]);
    });

    it("rejects an invalid date or value", async () => {
      await createRoutine(waterId, "water");

      const invalidRequests = [
        () => setCheck(waterId, "2026-02-30", true),
        () => setCheck(waterId, "2026-1-5", true),
        () => setCheck(waterId, "2026-10-28", "true"),
        () => api.put(`/routines/${waterId}/checks/2026-10-28`).send({}),
        () =>
          api
            .put(`/routines/${waterId}/checks/2026-10-28`)
            .send({ checked: true, note: "done" }),
      ];

      for (const send of invalidRequests) {
        const response = await send();

        expect(response.status).toBe(400);
      }

      expect(await testDatabase.db.select().from(routineChecks)).toEqual([]);
    });
  });

  describe("GET /checks", () => {
    it("lists the checks of the user's active routines by date", async () => {
      await addOtherUserRoutine(exerciseId, "Secret");
      await testDatabase.db.insert(routineChecks).values({
        userId: otherUser.id,
        routineId: exerciseId,
        date: "2026-10-27",
        checked: true,
      });
      await createRoutine(waterId, "water");
      await createRoutine(readId, "Read");
      await testDatabase.db.insert(routines).values({
        userId: DEV_USER.id,
        id: exerciseId,
        title: "Exercise",
        position: 2,
      });
      await setCheck(waterId, "2026-10-28", true);
      await setCheck(waterId, "2026-10-26", false);
      await setCheck(exerciseId, "2026-10-27", true);
      await setCheck(readId, "2026-10-27", true);
      await api.delete(`/routines/${readId}`);

      const response = await api.get("/routines/checks");

      expect(response.status).toBe(200);
      expect(response.body).toEqual([
        { routineId: waterId, date: "2026-10-26", checked: false },
        { routineId: exerciseId, date: "2026-10-27", checked: true },
        { routineId: waterId, date: "2026-10-28", checked: true },
      ]);
    });
  });
});
