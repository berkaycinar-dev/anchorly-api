import { Router } from "express";
import { validate } from "../middleware/validate.js";
import {
  accessTokenIdParams,
  createAccessTokenSchema,
} from "../schemas/accessTokens.js";
import {
  createAccessToken,
  listAccessTokens,
  revokeAccessToken,
} from "../services/personalAccessTokensService.js";

export function createAccessTokensRouter({ db }) {
  const router = Router();

  router.get("/", async (request, response) => {
    response.json(await listAccessTokens(db, { userId: request.user.id }));
  });

  router.post(
    "/",
    validate({ body: createAccessTokenSchema }),
    async (request, response) => {
      const created = await createAccessToken(db, {
        userId: request.user.id,
        ...request.validated.body,
      });

      response.status(201).set("Cache-Control", "no-store").json(created);
    },
  );

  router.delete(
    "/:id",
    validate({ params: accessTokenIdParams }),
    async (request, response) => {
      await revokeAccessToken(db, {
        userId: request.user.id,
        tokenId: request.validated.params.id,
      });

      response.status(204).end();
    },
  );

  return router;
}
