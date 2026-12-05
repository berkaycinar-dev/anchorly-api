import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEV_USER } from "../src/constants/devUser.js";
import { tasks, users } from "../src/db/schema/index.js";
import { signedInAs } from "./helpers/auth.js";
import { createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const groupId = "c0ffee00-0000-4000-8000-000000000001";
const otherGroupId = "c0ffee00-0000-4000-8000-000000000002";
const missingGroupId = "c0ffee00-0000-4000-8000-0000000000ff";
const otherUser = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "other@example.com",
};

// A daily series from 2026-12-01 to 2026-12-08: the 2nd and the 6th are done.
const days = ["01", "02", "03", "04", "05", "06", "07", "08"];
const doneDays = new Set(["02", "06"]);

function seriesId(day, prefix = "aaaaaaaa") {
  return `${prefix}-0000-4000-8000-0000000000${day}`;
}

describe("POST /tasks/series/:repeatGroupId/stop", () => {
  const testDatabase = useTestDatabase();
  let app;
  let api;

  beforeEach(async () => {
    app = createTestApp({ database: testDatabase.database });
    api = await signedInAs(app, testDatabase.db);
    await testDatabase.db.insert(tasks).values([
      ...days.map((day) => ({
        userId: DEV_USER.id,
        id: seriesId(day),
        title: "Stretch",
        date: `2026-12-${day}`,
        position: Number(day),
        repeat: "daily",
        repeatGroupId: groupId,
        completed: doneDays.has(day),
        completedAt: doneDays.has(day) ? `2026-12-${day}` : null,
      })),
      {
        userId: DEV_USER.id,
        id: seriesId("05", "bbbbbbbb"),
        title: "Another series",
        date: "2026-12-05",
        position: 0,
        repeat: "weekly",
        repeatGroupId: otherGroupId,
      },
    ]);
  });

  function stop(endDate, id = groupId) {
    return api.post(`/tasks/series/${id}/stop`).send({ endDate });
  }

  async function readTasks(userId = DEV_USER.id) {
    const rows = await testDatabase.db
      .select()
      .from(tasks)
      .where(eq(tasks.userId, userId));

    return Object.fromEntries(rows.map((row) => [row.id, row]));
  }

  it("removes the unfinished copies after the end date and keeps the rest", async () => {
    const response = await stop("2026-12-04");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      repeatGroupId: groupId,
      endDate: "2026-12-04",
      removedCount: 3,
      keptCount: 5,
      removedIds: expect.arrayContaining([
        seriesId("05"),
        seriesId("07"),
        seriesId("08"),
      ]),
    });

    const rows = await readTasks();

    for (const day of ["05", "07", "08"]) {
      expect(rows[seriesId(day)].deletedAt).not.toBeNull();
    }

    for (const day of ["01", "02", "03", "04", "06"]) {
      expect(rows[seriesId(day)].deletedAt).toBeNull();
    }
  });

  it("keeps the remaining copies in the series but stops them repeating", async () => {
    await stop("2026-12-04");

    const response = await api.get("/tasks");
    const series = response.body.filter(
      (task) => task.repeatGroupId === groupId,
    );

    expect(series.map((task) => task.date).sort()).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-06",
    ]);
    expect(series.every((task) => task.repeat === "none")).toBe(true);
    expect(series.find((task) => task.date === "2026-12-06")).toMatchObject({
      completed: true,
      completedAt: "2026-12-06",
    });
  });

  it("leaves other series untouched", async () => {
    await stop("2026-12-01");

    const rows = await readTasks();
    const other = rows[seriesId("05", "bbbbbbbb")];

    expect(other.deletedAt).toBeNull();
    expect(other.repeat).toBe("weekly");
  });

  it("does not touch another user's series with the same group id", async () => {
    await testDatabase.db.insert(users).values(otherUser);
    await testDatabase.db.insert(tasks).values({
      userId: otherUser.id,
      id: seriesId("08"),
      title: "Secret",
      date: "2026-12-08",
      position: 0,
      repeat: "daily",
      repeatGroupId: groupId,
    });

    await stop("2026-12-01");

    const foreign = (await readTasks(otherUser.id))[seriesId("08")];

    expect(foreign.deletedAt).toBeNull();
    expect(foreign.repeat).toBe("daily");
  });

  it("can be repeated without removing more", async () => {
    await stop("2026-12-04");

    const again = await stop("2026-12-04");

    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ removedCount: 0, keptCount: 5 });
    expect(again.body.removedIds).toEqual([]);
  });

  it("keeps an unfinished copy changed in the app after the request was made", async () => {
    const editedAt = new Date("2026-12-05T10:00:00Z");

    await testDatabase.db
      .update(tasks)
      .set({ updatedAt: new Date("2026-12-01T10:00:00Z") })
      .where(eq(tasks.repeatGroupId, groupId));
    await testDatabase.db
      .update(tasks)
      .set({ updatedAt: editedAt })
      .where(eq(tasks.id, seriesId("08")));

    const response = await api
      .post(`/tasks/series/${groupId}/stop`)
      .set("X-Client-Time", "2026-12-05T09:00:00Z")
      .send({ endDate: "2026-12-04" });

    const rows = await readTasks();

    expect(response.body.removedCount).toBe(2);
    expect(rows[seriesId("08")].deletedAt).toBeNull();
    expect(rows[seriesId("08")].repeat).toBe("none");
  });

  it("answers 404 for a missing, deleted or foreign series", async () => {
    await testDatabase.db.insert(users).values(otherUser);
    await testDatabase.db.insert(tasks).values({
      userId: otherUser.id,
      id: seriesId("01", "cccccccc"),
      title: "Secret",
      position: 0,
      repeat: "daily",
      repeatGroupId: missingGroupId,
    });
    await testDatabase.db
      .update(tasks)
      .set({ deletedAt: new Date() })
      .where(eq(tasks.repeatGroupId, otherGroupId));

    for (const id of [missingGroupId, otherGroupId]) {
      const response = await stop("2026-12-04", id);

      expect(response.status).toBe(404);
    }
  });

  it("rejects an invalid group id or end date", async () => {
    const cases = [
      ["not-a-uuid", { endDate: "2026-12-04" }],
      [groupId, { endDate: "04.12.2026" }],
      [groupId, {}],
      [groupId, { endDate: "2026-12-04", deleteAll: true }],
    ];

    for (const [id, body] of cases) {
      const response = await api.post(`/tasks/series/${id}/stop`).send(body);

      expect(response.status).toBe(400);
    }

    expect(
      Object.values(await readTasks()).every((row) => !row.deletedAt),
    ).toBe(true);
  });
});
