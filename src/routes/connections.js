import { Router } from "express";
import { validate } from "../middleware/validate.js";
import { connectionIdParams } from "../schemas/oauth.js";
import { listGrants, revokeGrant } from "../services/oauthService.js";

// Apps connected with OAuth, such as Claude custom connectors.
export function createConnectionsRouter({ db }) {
  const router = Router();

  router.get("/", async (request, response) => {
    response.json(await listGrants(db, { userId: request.user.id }));
  });

  router.delete(
    "/:id",
    validate({ params: connectionIdParams }),
    async (request, response) => {
      await revokeGrant(db, {
        userId: request.user.id,
        grantId: request.validated.params.id,
      });

      response.status(204).end();
    },
  );

  return router;
}
